"""Persistent private records, addressed by the verified app-specific account."""
from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
import time
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

MAX_RECORD_BYTES = 8 * 1024 * 1024


def reject_constant(value):
    raise ValueError(value)


class Records:
    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""
                CREATE TABLE IF NOT EXISTS records (
                    account TEXT NOT NULL,
                    id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    document TEXT,
                    PRIMARY KEY (account, id)
                ) WITHOUT ROWID
            """)
            db.execute("CREATE INDEX IF NOT EXISTS records_recent ON records(account, updated_at DESC) WHERE document IS NOT NULL")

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
        values = (int(time.time() * 1000), document["title"], json.dumps(document, ensure_ascii=False, separators=(",", ":")))
        with self.connect() as db:
            if expected is None:
                result = db.execute("""
                    INSERT INTO records (account, id, revision, updated_at, title, document)
                    VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT (account, id) DO NOTHING
                """, (account, record_id, *values))
            else:
                result = db.execute("""
                    UPDATE records SET revision = revision + 1, updated_at = ?, title = ?, document = ?
                    WHERE account = ? AND id = ? AND revision = ? AND document IS NOT NULL
                """, (*values, account, record_id, expected))
            if result.rowcount != 1:
                current = db.execute("SELECT revision, document FROM records WHERE account = ? AND id = ?",
                                     (account, record_id)).fetchone()
                next_revision = 1 if expected is None else expected + 1
                if current and current["revision"] == next_revision and current["document"] == values[2]:
                    return {"revision": next_revision}
                raise HTTPException(412, "record_changed")
        return {"revision": 1 if expected is None else expected + 1}

    def delete(self, account, record_id, expected):
        with self.connect() as db:
            # Retain only the ID and revision, so a legacy browser cannot reimport a deleted record.
            result = db.execute("""
                UPDATE records SET revision = revision + 1, updated_at = 0, title = '', document = NULL
                WHERE account = ? AND id = ? AND revision = ? AND document IS NOT NULL
            """, (account, record_id, expected))
            if result.rowcount != 1:
                raise HTTPException(412, "record_changed")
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

    @router.put("/{record_id}")
    async def save_game(record_id: UUID, request: Request):
        owner = account(request, write=True)
        expected = revision(request, allow_create=True)
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_RECORD_BYTES:
                raise HTTPException(413, "record_too_large")
            body.extend(chunk)
        try:
            game = json.loads(body, parse_constant=reject_constant)
            if not isinstance(game, dict) or not isinstance(game.get("nodes"), dict):
                raise ValueError()
            if (game.get("id") != str(record_id) or not isinstance(game.get("title"), str) or
                    len(game["title"]) > 200 or not isinstance(game.get("start"), str) or
                    not isinstance(game.get("preferred"), dict) or not isinstance(game.get("evals"), dict) or
                    not isinstance(game.get("current"), str) or game["current"] not in game["nodes"] or
                    not isinstance(game["nodes"].get("root"), dict)):
                raise ValueError()
            # Reject strings that cannot be stored in SQLite's UTF-8 text columns.
            json.dumps(game, ensure_ascii=False).encode()
        except (ValueError, RecursionError):
            raise HTTPException(422, "invalid_record") from None
        # Ownership and revision are exclusively managed by the server.
        game = {key: game[key] for key in ("id", "title", "start", "nodes", "current", "preferred", "evals")}
        return await run_in_threadpool(records.save, owner, str(record_id), game, expected)

    @router.delete("/{record_id}")
    def delete_game(record_id: UUID, request: Request):
        return records.delete(account(request, write=True), str(record_id), revision(request))

    return router
