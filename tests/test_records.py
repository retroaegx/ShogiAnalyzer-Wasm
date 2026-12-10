from base64 import b64encode
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from app.auth import GoogleLogin, SESSION_AGE
from app.kifu_core.kifu_common import format_bod
from app.main import create_app, SESSION
from test_auth import CONFIG

START = "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1"


class RecordTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "records.sqlite3"
        self.id = str(uuid4())
        self.url = "/api/games/" + self.id
        self.game = {
            "id": self.id, "title": "テスト棋譜", "start": START, "current": "root",
            "nodes": {"root": dict(id="root", parent=None, sfen=START, move=None, children=[], comment="")},
            "preferred": {}, "evals": {"root": [dict(index=1, depth=12, type="cp", value=120, pv=["7g7f"])]},
        }

    def client(self, account=None, expected_account=None):
        client = TestClient(create_app(CONFIG, self.path), base_url=CONFIG["origin"])
        if account:
            token = GoogleLogin(CONFIG).seal("session", {"account": account}, SESSION_AGE)
            client.cookies.set(SESSION, token)
            client.headers["X-Shogi-Account"] = expected_account or account
        client.headers["Origin"] = CONFIG["origin"]
        return client

    def test_records_persist_and_are_isolated_by_signed_account(self):
        alice, bob = self.client("alice"), self.client("bob")
        self.assertEqual(self.client().get("/api/games").status_code, 401)
        self.assertEqual(alice.put(self.url, json={**self.game, "account": "bob"},
                                   headers={"If-None-Match": "*"}).status_code, 200)
        self.assertEqual(bob.get("/api/games").json(), [])
        self.assertEqual(bob.get(self.url).status_code, 404)
        self.assertEqual(bob.delete(self.url, headers={"If-Match": '"1"'}).status_code, 412)
        self.assertEqual(self.client("bob", "alice").get(self.url).status_code, 403)
        self.assertEqual(self.client("bob", "alice").put(self.url, json=self.game,
                         headers={"If-None-Match": "*"}).status_code, 403)
        other_device = self.client("alice")
        self.assertEqual(other_device.get(self.url).json(), {"game": self.game, "revision": 1})
        self.assertEqual(other_device.get("/api/games").json()[0]["id"], self.id)

    def test_kifu_import_uses_original_formats_without_writing_saved_records(self):
        owner = self.client("alice")
        path = "/api/import"
        ki2 = {"text": "#KI2\n▲７六歩 △３四歩", "filename": "サンプル"}
        self.assertEqual(self.client().post(path, json=ki2).status_code, 401)
        self.assertEqual(owner.post(path, json=ki2, headers={"Origin": "https://example.com"}).status_code, 403)
        result = owner.post(path, json=ki2).json()
        self.assertEqual(result["format"], "kif2")
        game = result["game"]
        self.assertEqual(game["title"], "サンプル")
        self.assertEqual(game["nodes"][game["current"]]["move"], "3c3d")
        handicap = owner.post(path, json={"text": "手合割：飛車落ち\n手数----指手---------消費時間--\n1 ３四歩(33)"})
        self.assertEqual(handicap.status_code, 200, handicap.text)
        self.assertIn(" w ", handicap.json()["game"]["start"])
        diagram_start = "4k4/9/9/9/9/9/9/9/4K4 b - 1"
        diagram = "#KIF\n" + "\n".join(format_bod(diagram_start)) + "\n手数----指手---------消費時間--"
        response = owner.post(path, json={"text": diagram})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["game"]["start"], diagram_start)
        branched = owner.post(path, json={"text": "表題：変化\n手合割：平手\n手数----指手---------消費時間--\n1 ７六歩(77)\n*前進\n2 ３四歩(33)\n変化：2手\n2 ８四歩(83)"})
        tree = branched.json()["game"]
        first = tree["nodes"][tree["nodes"]["root"]["children"][0]]
        self.assertEqual(first["comment"], "前進")
        self.assertEqual(len(first["children"]), 2)
        for text in ("sfen " + START, START, "position startpos moves 7g7f", "7g7f 3c3d"):
            self.assertEqual(owner.post(path, json={"text": text}).status_code, 200, text)
        for text in ("position startpos moves 7g7e", "sfen 9/9/9/9/9/9/9/9/9 b 200P 1", "無関係なテキスト"):
            self.assertEqual(owner.post(path, json={"text": text}).status_code, 422, text)
        self.assertEqual(owner.get("/api/games").json(), [])

    def test_preferences_are_private_and_merge_only_changed_fields(self):
        url = "/api/preferences"
        alice, bob = self.client("alice"), self.client("bob")
        self.assertEqual(self.client().get(url).status_code, 401)
        self.assertEqual(self.client("bob", "alice").get(url).status_code, 403)
        self.assertEqual(self.client("bob", "alice").patch(url, json={"engine": {"batchSeconds": 4}}).status_code, 403)
        self.assertEqual(alice.patch(url, headers={"Origin": "https://example.org"},
                                     json={"engine": {"batchSeconds": 4}}).status_code, 403)
        for seconds in (False, 0, 1.3, 121):
            self.assertEqual(alice.patch(url, json={"engine": {"batchSeconds": seconds}}).status_code, 422)
        self.assertEqual(alice.patch(url, json={"display": {"showLegal": "false"}}).status_code, 422)
        self.assertEqual(alice.get(url).json(), {})
        self.assertEqual(alice.patch(url, json={"engine": {"batchSeconds": 2.5}}).status_code, 200)
        self.assertEqual(alice.patch(url, json={"engine": {"multipv": 3},
                                                "display": {"uiTheme": "sakura", "coords": "off"}}).status_code, 200)
        self.assertEqual(alice.patch(url, json={"display": {"coords": "outside"}}).status_code, 200)
        self.assertEqual(self.client("alice").get(url).json(),
                         {"engine": {"batchSeconds": 2.5, "multipv": 3},
                          "display": {"uiTheme": "sakura", "coords": "outside"}})
        self.assertEqual(bob.get(url).json(), {})

    def test_revisions_protect_newer_saves_and_deletion_from_stale_clients(self):
        client = self.client("alice")
        self.assertEqual(client.put(self.url, json=self.game).status_code, 428)
        self.assertEqual(client.put(self.url, json=self.game, headers={"If-None-Match": "*",
                         "Origin": "https://other.example"}).status_code, 403)
        self.assertEqual(client.put(self.url, json=self.game, headers={"If-None-Match": "*"}).json(),
                         {"revision": 1})
        self.assertEqual(client.put(self.url, json=self.game, headers={"If-None-Match": "*"}).json(), {"revision": 1})
        changed = {**self.game, "title": "new"}
        self.assertEqual(client.put(self.url, json=changed, headers={"If-Match": '"1"'}).json(), {"revision": 2})
        self.assertEqual(client.put(self.url, json=self.game, headers={"If-Match": '"1"'}).status_code, 412)
        self.assertEqual(client.get(self.url).json()["game"]["title"], "new")
        self.assertEqual(client.delete(self.url, headers={"If-Match": '"2"'}).status_code, 200)
        self.assertEqual(client.get("/api/games").json(), [])
        self.assertEqual(client.put(self.url, json=self.game, headers={"If-None-Match": "*"}).status_code, 412)

    def test_rejects_invalid_record_and_enforces_storage_after_retries(self):
        client = self.client("alice")
        create = {"If-None-Match": "*"}
        self.assertEqual(client.put(self.url, content="{}", headers=create).status_code, 415)
        self.assertEqual(client.put(self.url, json={**self.game, "preferred": {"root": "root"}},
                                    headers=create).status_code, 422)
        child = str(uuid4())
        nodes = {**self.game["nodes"],
                 child: dict(id=child, parent=child, sfen=START, move="7g7f", children=[child], comment="")}
        self.assertEqual(client.put(self.url, json={**self.game, "nodes": nodes}, headers=create).status_code, 422)
        with patch("app.records.MAX_ACCOUNT_BYTES", 600):
            self.assertEqual(client.put(self.url, json=self.game, headers=create).status_code, 200)
            self.assertEqual(client.put(self.url, json=self.game, headers=create).status_code, 200)
            new_id = str(uuid4())
            new_url = "/api/games/" + new_id
            new_game = {**self.game, "id": new_id}
            self.assertEqual(client.put(new_url, json=new_game, headers=create).status_code, 507)
            self.assertEqual(client.delete(self.url, headers={"If-Match": '"1"'}).status_code, 200)
            self.assertEqual(client.put(new_url, json=new_game, headers=create).status_code, 200)

    def test_existing_database_is_migrated_and_still_counted_in_quota(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("""
                CREATE TABLE records (account TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
                  updated_at INTEGER NOT NULL, title TEXT NOT NULL, document TEXT, PRIMARY KEY (account, id))
            """)
            db.execute("INSERT INTO records VALUES (?, ?, 1, 0, ?, ?)",
                       ("alice", self.id, self.game["title"], json.dumps(self.game, ensure_ascii=False)))
        client = self.client("alice")
        self.assertEqual(client.get(self.url).json(), {"game": self.game, "revision": 1})
        with patch("app.records.MAX_ACCOUNT_BYTES", 1):
            self.assertEqual(client.put(self.url, json={**self.game, "title": "longer " * 20},
                                        headers={"If-Match": '"1"'}).status_code, 507)
        self.assertEqual(client.get(self.url).json()["revision"], 1)

    def test_workspace_is_private_and_does_not_create_or_change_saved_records(self):
        alice, bob = self.client("alice"), self.client("bob")
        workspace = "/api/workspace"
        state = dict(game=self.game, version=0, writer=str(uuid4()), sequence=1,
                     revision=None, flipped=True, multipv=3)
        self.assertEqual(self.client().get(workspace).status_code, 401)
        self.assertEqual(alice.put(workspace, json=state, headers={"Origin": "https://other.example"}).status_code, 403)
        self.assertEqual(alice.put(workspace, json={**state, "multipv": 9}).status_code, 422)
        self.assertEqual(alice.put(workspace, json=state).json(), {"version": 1})
        self.assertEqual(bob.get(workspace).json(), {"version": 0, "state": None})
        self.assertEqual(alice.get("/api/games").json(), [])
        self.assertEqual(alice.put(self.url, json=self.game, headers={"If-None-Match": "*"}).status_code, 200)
        changed = {**state, "sequence": 3, "game": {**self.game, "title": "作業中の変更"}, "revision": 1}
        self.assertEqual(alice.put(workspace, json=changed).json(), {"version": 2})
        self.assertEqual(alice.put(workspace, json={**state, "sequence": 2}).json(), {"version": 2})
        self.assertEqual(alice.put(workspace, json={**state, "writer": str(uuid4())}).status_code, 412)
        self.assertEqual(alice.get(workspace).json()["state"]["game"], changed["game"])
        self.assertEqual(alice.get(self.url).json()["game"], self.game)
        self.assertEqual(alice.delete(self.url, headers={"If-Match": '"1"'}).status_code, 200)
        self.assertEqual(alice.get(workspace).json(), {"version": 3, "state": None})
        self.assertEqual(alice.put(workspace, json={**changed, "sequence": 4}).status_code, 412)


    def test_share_requires_replay_and_legacy_snapshot_remains_public(self):
        image = BytesIO()
        Image.new("RGB", (1160, 872), "#112721").save(image, "JPEG")
        body = dict(sfen=START, flipped=False, lastMove=None, title='<script>alert("share")</script>',
                    evaluation="評価値 +120", image=b64encode(image.getvalue()).decode(),
                    theme=dict(uiTheme="emerald", boardTheme="kaya_sansui", pieceTheme="mokume", coords="overlay"),
                    comment="private-comment", account="private-account",
                    replay=dict(start=START, moves=["7g7f", "3c3d"], ply=0, comment="private-replay-comment",
                                evals={"0": [dict(index=1, depth=17, type="cp", value=122, pv=["7g7f"],
                                                  comment="private-analysis-comment")]}))
        owner = self.client("alice")
        self.assertEqual(self.client().post("/api/shares", json=body).status_code, 401)
        self.assertEqual(self.client("bob", "alice").post("/api/shares", json=body).status_code, 403)
        self.assertEqual(owner.post("/api/shares", json=body, headers={"Origin": "https://example.com"}).status_code, 403)
        self.assertEqual(owner.post("/api/shares", json={**body, "image": "not-an-image"}).status_code, 422)
        self.assertEqual(owner.post("/api/shares", json={**body, "sfen": "invalid"}).status_code, 422)
        self.assertEqual(owner.post("/api/shares", json={key: value for key, value in body.items() if key != "replay"}).status_code, 422)
        for bad in ({"ply": True}, {"ply": -1}, {"ply": 3}, {"moves": ["_invalid_"]}, {"evals": {"3": []}}):
            payload = {**body, "replay": {**body["replay"], **bad}}
            self.assertEqual(owner.post("/api/shares", json=payload).status_code, 422)
        result = owner.post("/api/shares", json=body)
        self.assertEqual(result.status_code, 201)
        path = result.json()["path"]
        self.assertEqual(owner.post("/api/shares", json=body).json()["path"], path)

        public = self.client()
        page = public.get(path)
        self.assertEqual(page.status_code, 200)
        self.assertIn("public, max-age=300", page.headers["Cache-Control"])
        self.assertNotIn("Cross-Origin-Embedder-Policy", page.headers)
        self.assertIn("summary_large_image", page.text)
        self.assertIn(CONFIG["origin"] + path + "/card.jpg", page.text)
        self.assertIn("noindex", page.headers["X-Robots-Tag"])
        self.assertNotIn('<script>alert("share")</script>', page.text)
        self.assertNotIn("private-comment", page.text)
        self.assertNotIn("private-account", page.text)
        self.assertNotIn("private-replay-comment", page.text)
        self.assertNotIn("private-analysis-comment", page.text)
        self.assertIn("&quot;value&quot;: 122", page.text)
        self.assertIn("7g7f", page.text)
        self.assertIn('id="btnStart"', page.text)
        self.assertIn('id="boardStage"', page.text)
        card = public.get(path + "/card.jpg")
        self.assertEqual(card.headers["Content-Type"], "image/jpeg")
        self.assertIn("public, max-age=300", card.headers["Cache-Control"])
        self.assertEqual(Image.open(BytesIO(card.content)).size, (1200, 628))
        for resource in (path, path + "/card.jpg"):
            self.assertEqual(public.head(resource, headers={"User-Agent": "Twitterbot/1.0"}).status_code, 200)

        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute("UPDATE shares SET document = json_remove(document, '$.replay')")
        legacy = public.get(path)
        self.assertEqual(legacy.status_code, 200)
        self.assertNotIn("7g7f", legacy.text)
        self.assertEqual(public.get(path + "/card.jpg").content, card.content)
