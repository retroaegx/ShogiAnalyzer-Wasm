"""Short-lived stateless login and an app-specific pseudonymous account key."""
import base64
import hashlib
import hmac
import json
import secrets
import time

from google.auth.transport.requests import Request
from google.oauth2.id_token import verify_oauth2_token
import requests

AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SESSION_AGE = 8 * 60 * 60
FLOW_AGE = 600


def b64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


class GoogleLogin:
    def __init__(self, config):
        self.config = config
        self.key = bytes.fromhex(config["key"])

    def digest(self, purpose, value):
        return b64(hmac.digest(self.key, purpose.encode() + b"\0" + value.encode(), "sha256"))

    def seal(self, purpose, data, age):
        value = b64(json.dumps({**data, "exp": int(time.time()) + age}, separators=(",", ":")).encode())
        return value + "." + self.digest(purpose, value)

    def unseal(self, purpose, token):
        try:
            value, signature = (token or "").split(".", 1)
            if not hmac.compare_digest(signature, self.digest(purpose, value)):
                return None
            data = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
            if data["exp"] > time.time():
                return data
        except (ValueError, TypeError, KeyError):
            pass
        return None

    @property
    def callback(self):
        return self.config["origin"] + "/auth/callback"

    def start(self):
        challenge = {key: secrets.token_urlsafe(32) for key in ("state", "nonce", "verifier")}
        params = dict(client_id=self.config["client_id"], redirect_uri=self.callback,
                      response_type="code", scope="openid email", prompt="select_account",
                      state=challenge["state"], nonce=challenge["nonce"],
                      code_challenge_method="S256",
                      code_challenge=b64(hashlib.sha256(challenge["verifier"].encode()).digest()))
        return params, self.seal("flow", challenge, FLOW_AGE)

    def finish(self, challenge, state, code):
        if not challenge or not code or not hmac.compare_digest(challenge["state"], state or ""):
            raise ValueError("login state")
        response = requests.post(TOKEN_URL, timeout=12, data=dict(
            code=code, client_id=self.config["client_id"], client_secret=self.config["client_secret"],
            redirect_uri=self.callback, grant_type="authorization_code", code_verifier=challenge["verifier"],
        ))
        response.raise_for_status()
        claims = verify_oauth2_token(response.json()["id_token"], Request(), self.config["client_id"])
        if claims.get("nonce") != challenge["nonce"] or not isinstance(claims.get("sub"), str) or not claims["sub"]:
            raise ValueError("login claims")
        account = self.digest("account", "https://accounts.google.com\0" + claims["sub"])
        # Profile, Google ID and Google credentials are discarded here.
        return self.seal("session", {"account": account}, SESSION_AGE)
