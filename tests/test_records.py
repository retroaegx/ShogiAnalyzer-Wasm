from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from uuid import uuid4

from fastapi.testclient import TestClient

from app.auth import GoogleLogin, SESSION_AGE
from app.main import create_app, SESSION
from test_auth import CONFIG


class RecordTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "records.sqlite3"
        self.id = str(uuid4())
        self.url = "/api/games/" + self.id
        self.game = {
            "id": self.id, "title": "テスト棋譜", "start": "test", "current": "root",
            "nodes": {"root": {}}, "preferred": {}, "evals": {"root": [{"value": 120}]},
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
