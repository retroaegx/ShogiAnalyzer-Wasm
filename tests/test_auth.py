from http.cookies import SimpleCookie
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from app.auth import GoogleLogin, SESSION_AGE
from app.main import create_app, FLOW, SESSION

CONFIG = dict(origin="https://app.example", client_id="test.apps.googleusercontent.com",
              client_secret="not-a-real-secret", key="a2" * 32)


class GoogleLoginTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.client = TestClient(create_app(CONFIG, Path(folder.name) / "records.sqlite3"),
                                 base_url=CONFIG["origin"], follow_redirects=False)
        self.auth = GoogleLogin(CONFIG)

    def test_protected_resource_and_logout(self):
        self.assertEqual(self.client.get("/").headers["location"], "/login")
        self.assertEqual(self.client.get("/api/session").status_code, 401)
        token = self.auth.seal("session", {"account": "user-a"}, SESSION_AGE)
        self.client.cookies.set(SESSION, token)
        self.assertEqual(self.client.get("/api/session").json()["account"], "user-a")
        self.assertEqual(self.client.post("/auth/logout", headers={"origin": "https://other.example"}).status_code, 403)
        response = self.client.post("/auth/logout", headers={"origin": CONFIG["origin"]})
        self.assertEqual(response.status_code, 200)
        self.assertIn("Max-Age=0", response.headers["set-cookie"])
        self.client.cookies.set(SESSION, token)
        self.assertEqual(self.client.get("/api/session").status_code, 401)
        self.client.cookies.set(SESSION, self.auth.seal("session", {"account": "user-a", "sid": "other"}, SESSION_AGE))
        self.assertEqual(self.client.get("/api/session").status_code, 200)
        self.assertEqual(self.client.get("/").headers["cross-origin-embedder-policy"], "require-corp")

    def test_tampered_and_expired_sessions(self):
        valid = self.auth.seal("session", {"account": "a"}, SESSION_AGE)
        for token in (valid[:-5], self.auth.seal("session", {"account": "a"}, -1)):
            self.client.cookies.set(SESSION, token)
            self.assertEqual(self.client.get("/api/session").status_code, 401)

    def test_google_login_discards_identity_fields_and_uses_stable_account(self):
        def complete(subject, email):
            self.client.cookies.clear()
            start = self.client.get("/auth/google")
            self.assertIn("HttpOnly", start.headers["set-cookie"])
            params = parse_qs(urlsplit(start.headers["location"]).query)
            self.assertEqual(params["redirect_uri"], [CONFIG["origin"] + "/auth/callback"])
            self.assertEqual(params["code_challenge_method"], ["S256"])
            self.assertEqual(params["scope"], ["openid"])
            token_response = Mock()
            token_response.status_code = 200
            token_response.json.return_value = {"id_token": "ephemeral-jwt", "access_token": "ephemeral-access"}
            claims = dict(sub=subject, email=email, name="test person", nonce=params["nonce"][0])
            with patch("app.auth.requests.post", return_value=token_response), \
                 patch("app.auth.verify_oauth2_token", return_value=claims) as verify:
                finish = self.client.get("/auth/callback", params={"state": params["state"][0], "code": "test-code"})
                verify.assert_called_once()
            self.assertEqual(finish.headers["location"], "/")
            self.assertEqual(self.client.cookies.get(FLOW), None)
            cookie = self.auth.unseal("session", self.client.cookies.get(SESSION))
            self.assertEqual(set(cookie), {"account", "exp", "sid"})
            session_header = next(header for header in finish.headers.get_list("set-cookie") if header.startswith(SESSION + "="))
            session_cookie = SimpleCookie(session_header)[SESSION]
            self.assertEqual(int(session_cookie["max-age"]), 30 * 24 * 60 * 60)
            with patch("app.auth.time.time", return_value=cookie["exp"] - 24 * 60 * 60):
                self.assertEqual(self.client.get("/api/session").json()["expiresAt"], cookie["exp"] * 1000)
            with patch("app.auth.time.time", return_value=cookie["exp"]):
                self.assertEqual(self.client.get("/api/session").status_code, 401)
            return cookie["account"]

        first = complete("first-account", "old@example.com")
        self.assertEqual(complete("first-account", "new@example.com"), first)
        self.assertNotEqual(complete("other-account", "old@example.com"), first)

    def test_callback_rejects_mismatched_state_without_exchanging_code(self):
        self.client.get("/auth/google")
        with patch("app.auth.requests.post") as exchange:
            result = self.client.get("/auth/callback?state=wrong&code=code")
            exchange.assert_not_called()
        self.assertEqual(result.headers["location"], "/login?failed=1")

    def test_host_and_browser_protection(self):
        self.assertEqual(self.client.get("/login", headers={"Host": "other.example"}).status_code, 400)
        headers = self.client.get("/login").headers
        self.assertEqual(headers["strict-transport-security"], "max-age=31536000")
        self.assertEqual(headers["x-frame-options"], "DENY")
        self.assertIn("frame-ancestors 'none'", headers["content-security-policy"])
        self.assertEqual(headers["cache-control"], "no-store, no-transform")

    def test_only_engine_build_inputs_are_public(self):
        with TemporaryDirectory() as folder:
            runtime = Path(folder)
            (runtime / "yaneuraou.wasm").write_bytes(b"wasm")
            (runtime / "yaneuraou-single.wasm").write_bytes(b"single")
            (runtime / "source.tar.gz").write_bytes(b"source")
            (runtime / "private.txt").write_text("private")
            with patch("app.main.RUNTIME", runtime):
                self.assertEqual(self.client.get("/engine/yaneuraou.wasm").status_code, 401)
                self.assertEqual(self.client.get("/engine/yaneuraou-single.wasm").status_code, 401)
                self.assertEqual(self.client.get("/engine/source.tar.gz").status_code, 200)
                self.assertEqual(self.client.get("/engine/private.txt").status_code, 404)
                self.client.cookies.set(SESSION, self.auth.seal("session", {"account": "a"}, SESSION_AGE))
                self.assertTrue(self.client.get("/api/session").json()["singleThreadReady"])
                self.assertEqual(self.client.get("/engine/yaneuraou-single.wasm").content, b"single")
                self.assertEqual(self.client.get("/engine/yaneuraou.wasm").headers["cache-control"],
                                 "private, no-store")
