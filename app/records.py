"""Persistent private records, addressed by the verified app-specific account."""
from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
import time
from uuid import UUID

from anyio import fail_after
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from .kifu_import import MAX_IMPORT_BYTES, parse_kifu
from .record_validation import parse_preferences, parse_record, parse_workspace
from .shares import MAX_SHARE_REQUEST, create_share, share_card, share_page

MAX_RECORD_BYTES = 8 * 1024 * 1024
MAX_ACCOUNT_BYTES = 128 * 1024 * 1024
MAX_ACCOUNT_IDS = 20_000
UPLOAD_TIMEOUT = 30


class Records:
    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("BEGIN IMMEDIATE")
            db.execute("""
                CREATE TABLE IF NOT EXISTS records (
                    account TEXT NOT NULL,
                    id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    document TEXT,
                    storage_bytes INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (account, id)
                ) WITHOUT ROWID
            """)
            if "storage_bytes" not in {column["name"] for column in db.execute("PRAGMA table_info(records)")}:
                db.execute("ALTER TABLE records ADD COLUMN storage_bytes INTEGER NOT NULL DEFAULT 0")
                db.execute("UPDATE records SET storage_bytes = length(CAST(document AS BLOB)) WHERE document IS NOT NULL")
            db.execute("CREATE INDEX IF NOT EXISTS records_recent ON records(account, updated_at DESC) WHERE document IS NOT NULL")
            db.execute("CREATE INDEX IF NOT EXISTS records_storage ON records(account, storage_bytes)")
            db.execute("""
                CREATE TABLE IF NOT EXISTS revoked_sessions (
                    signature BLOB PRIMARY KEY, expires_at INTEGER NOT NULL
                ) WITHOUT ROWID
            """)
            db.execute("CREATE INDEX IF NOT EXISTS revoked_sessions_expiry ON revoked_sessions(expires_at)")
            db.execute("""
                CREATE TABLE IF NOT EXISTS workspaces (
                    account TEXT PRIMARY KEY, version INTEGER NOT NULL, writer TEXT NOT NULL,
                    sequence INTEGER NOT NULL, document TEXT NOT NULL
                ) WITHOUT ROWID
            """)

            db.execute("""
                CREATE TABLE IF NOT EXISTS preferences (
                    account TEXT PRIMARY KEY, document TEXT NOT NULL
                ) WITHOUT ROWID
            """)

            db.execute("""
                CREATE TABLE IF NOT EXISTS shares (
                    id TEXT PRIMARY KEY, account TEXT NOT NULL, created INTEGER NOT NULL,
                    fingerprint BLOB NOT NULL, document TEXT NOT NULL, card BLOB NOT NULL
                ) WITHOUT ROWID
            """)
            db.execute("CREATE INDEX IF NOT EXISTS shares_account_created ON shares(account, created DESC)")
            db.execute("CREATE UNIQUE INDEX IF NOT EXISTS shares_account_content ON shares(account, fingerprint)")
            db.execute("CREATE INDEX IF NOT EXISTS shares_created ON shares(created DESC)")

    @staticmethod
    def read_preferences(db, account):
        row = db.execute("SELECT document FROM preferences WHERE account = ?", (account,)).fetchone()
        return json.loads(row["document"]) if row else {}

    def preferences(self, account):
        with self.connect() as db:
            return self.read_preferences(db, account)

    def save_preferences(self, account, changes):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            preferences = self.read_preferences(db, account)
            for group, fields in changes.items():
                preferences.setdefault(group, {}).update(fields)
            db.execute("""
                INSERT INTO preferences VALUES (?, ?)
                ON CONFLICT(account) DO UPDATE SET document=excluded.document
            """, (account, json.dumps(preferences, separators=(",", ":"))))
        return preferences

    def session_revoked(self, signature):
        with self.connect() as db:
            return db.execute("SELECT 1 FROM revoked_sessions WHERE signature = ?", (signature,)).fetchone() is not None

    def workspace(self, account):
        with self.connect() as db:
            row = db.execute("SELECT * FROM workspaces WHERE account = ?", (account,)).fetchone()
        if row is None:
            return {"version": 0, "state": None}
        state = json.loads(row["document"])
        if state is None:
            return {"version": row["version"], "state": None}
        return {"version": row["version"], "state": {**state, "writer": row["writer"], "sequence": row["sequence"]}}

    def save_workspace(self, account, state):
        writer, sequence, base = (state.pop(key) for key in ("writer", "sequence", "version"))
        payload = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
        if len(payload.encode()) > MAX_RECORD_BYTES:
            raise HTTPException(413, "record_too_large")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT version, writer, sequence FROM workspaces WHERE account = ?", (account,)).fetchone()
            version = current["version"] if current else 0
            if current and current["writer"] == writer:
                if sequence <= current["sequence"]:
                    return {"version": version}
            elif base != version:
                raise HTTPException(412, "workspace_changed")
            if db.execute("SELECT 1 FROM records WHERE account = ? AND id = ? AND document IS NULL",
                          (account, state["game"]["id"])).fetchone():
                raise HTTPException(412, "record_deleted")
            version += 1
            db.execute("""
                INSERT INTO workspaces VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (account) DO UPDATE SET version=excluded.version, writer=excluded.writer,
                    sequence=excluded.sequence, document=excluded.document
            """, (account, version, writer, sequence, payload))
        return {"version": version}

    def revoke_session(self, signature, expires_at):
        with self.connect() as db:
            db.execute("DELETE FROM revoked_sessions WHERE expires_at <= ?", (int(time.time()),))
            db.execute("INSERT OR IGNORE INTO revoked_sessions VALUES (?, ?)", (signature, expires_at))

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def list(self, account):
        with self.connect() as db:
            return [dict(row) for row in db.execute("""
                SELECT id, title, revision, updated_at FROM records
                WHERE account = ? AND document IS NOT NULL ORDER BY updated_at DESC, id
            """, (account,))]

    def get(self, account, record_id):
        with self.connect() as db:
            row = db.execute("""
                SELECT document, revision FROM records WHERE account = ? AND id = ? AND document IS NOT NULL
            """, (account, record_id)).fetchone()
        if not row:
            raise HTTPException(404, "record_not_found")
        return {"game": json.loads(row["document"]), "revision": row["revision"]}

    def save(self, account, record_id, document, expected):
        payload = json.dumps(document, ensure_ascii=False, separators=(",", ":"))
        size = len(payload.encode())
        if size > MAX_RECORD_BYTES:
            raise HTTPException(413, "record_too_large")
        values = (int(time.time() * 1000), document["title"], payload, size)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT revision, document, storage_bytes FROM records WHERE account = ? AND id = ?",
                                 (account, record_id)).fetchone()
            next_revision = 1 if expected is None else expected + 1
            if current and current["revision"] == next_revision and current["document"] == payload:
                return {"revision": next_revision}
            if (expected is None and current is not None or
                    expected is not None and (not current or current["revision"] != expected or current["document"] is None)):
                raise HTTPException(412, "record_changed")
            bytes_added = size - (current["storage_bytes"] if current else 0)
            if bytes_added > 0:
                totals = db.execute("SELECT COUNT(*) AS ids, COALESCE(SUM(storage_bytes), 0) AS bytes "
                                    "FROM records WHERE account = ?", (account,)).fetchone()
                if (totals["bytes"] + bytes_added > MAX_ACCOUNT_BYTES or
                        current is None and totals["ids"] >= MAX_ACCOUNT_IDS):
                    raise HTTPException(507, "account_storage_limit")
            if expected is None:
                db.execute("""
                    INSERT INTO records (account, id, revision, updated_at, title, document, storage_bytes)
                    VALUES (?, ?, 1, ?, ?, ?, ?)
                """, (account, record_id, *values))
            else:
                db.execute("""
                    UPDATE records SET revision = ?, updated_at = ?, title = ?, document = ?, storage_bytes = ?
                    WHERE account = ? AND id = ?
                """, (next_revision, *values, account, record_id))
        return {"revision": next_revision}

    def delete(self, account, record_id, expected):
        with self.connect() as db:
            # Retain only the ID and revision, so a legacy browser cannot reimport a deleted record.
            result = db.execute("""
                UPDATE records SET revision = revision + 1, updated_at = 0, title = '', document = NULL, storage_bytes = 0
                WHERE account = ? AND id = ? AND revision = ? AND document IS NOT NULL
            """, (account, record_id, expected))
            if result.rowcount != 1:
                raise HTTPException(412, "record_changed")
            db.execute("""
                UPDATE workspaces SET version = version + 1, document = 'null'
                WHERE account = ? AND json_extract(document, '$.game.id') = ?
            """, (account, record_id))
        return {"ok": True}


def make_router(records, user, origin):
    router = APIRouter(prefix="/api/games")

    def account(request, *, write=False):
        current = user(request)
        if not current:
            raise HTTPException(401, "sign_in_required")
        if request.headers.get("x-shogi-account") != current["account"]:
            raise HTTPException(403, "account_changed")
        if write and request.headers.get("origin") != origin:
            raise HTTPException(403, "origin_mismatch")
        return current["account"]

    def revision(request, allow_create=False):
        match = request.headers.get("if-match")
        if allow_create and request.headers.get("if-none-match") == "*" and match is None:
            return None
        if match and match.startswith('"') and match.endswith('"') and len(match) <= 18:
            value = match[1:-1]
            if value.isascii() and value.isdigit() and int(value) > 0:
                return int(value)
        raise HTTPException(428, "revision_required")

    @router.get("")
    def list_games(request: Request):
        return records.list(account(request))

    @router.get("/{record_id}")
    def get_game(record_id: UUID, request: Request):
        return records.get(account(request), str(record_id))

    async def read_json_body(request, limit):
        if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
            raise HTTPException(415, "json_required")
        size = request.headers.get("content-length")
        if size and (len(size) > 10 or not size.isascii() or not size.isdigit() or int(size) > limit):
            raise HTTPException(413, "record_too_large")
        body = bytearray()
        try:
            with fail_after(UPLOAD_TIMEOUT):
                async for chunk in request.stream():
                    if len(body) + len(chunk) > limit:
                        raise HTTPException(413, "record_too_large")
                    body.extend(chunk)
        except TimeoutError:
            raise HTTPException(408, "upload_timeout") from None
        except ClientDisconnect:
            raise HTTPException(400, "upload_disconnected") from None
        return body

    @router.put("/{record_id}")
    async def save_game(record_id: UUID, request: Request):
        owner = await run_in_threadpool(lambda: account(request, write=True))
        expected = revision(request, allow_create=True)
        body = await read_json_body(request, MAX_RECORD_BYTES)

        def save_record():
            game = parse_record(body, str(record_id))
            return records.save(owner, str(record_id), game, expected)

        return await run_in_threadpool(save_record)

    @router.delete("/{record_id}")
    def delete_game(record_id: UUID, request: Request):
        return records.delete(account(request, write=True), str(record_id), revision(request))

    routes = APIRouter()

    @routes.get("/api/workspace")
    def get_workspace(request: Request):
        return records.workspace(account(request))

    @routes.put("/api/workspace")
    async def put_workspace(request: Request):
        owner = await run_in_threadpool(lambda: account(request, write=True))
        body = await read_json_body(request, MAX_RECORD_BYTES + 1024)
        return await run_in_threadpool(lambda: records.save_workspace(owner, parse_workspace(body)))

    @routes.get("/api/preferences")
    def get_preferences(request: Request):
        return records.preferences(account(request))

    @routes.patch("/api/preferences")
    async def patch_preferences(request: Request):
        owner = await run_in_threadpool(lambda: account(request, write=True))
        body = await read_json_body(request, 2048)
        return await run_in_threadpool(lambda: records.save_preferences(owner, parse_preferences(body)))

    @routes.post("/api/import")
    async def import_game(request: Request):
        await run_in_threadpool(lambda: account(request, write=True))
        body = await read_json_body(request, MAX_IMPORT_BYTES)
        return await run_in_threadpool(parse_kifu, body)

    @routes.post("/api/shares", status_code=201)
    async def publish_share(request: Request):
        owner = await run_in_threadpool(lambda: account(request, write=True))
        body = await read_json_body(request, MAX_SHARE_REQUEST)
        return await run_in_threadpool(create_share, records, owner, body)

    @routes.api_route("/s/{sid}", methods=["GET", "HEAD"])
    def shared_position(sid: str):
        return share_page(records, origin, sid)

    @routes.api_route("/s/{sid}/card.jpg", methods=["GET", "HEAD"])
    def shared_card(sid: str):
        return share_card(records, sid)

    routes.include_router(router)
    return routes
