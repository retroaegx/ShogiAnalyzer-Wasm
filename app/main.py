from hashlib import sha256
from urllib.parse import urlencode, urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from google.auth.exceptions import GoogleAuthError
from requests import RequestException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .auth import GoogleLogin, AUTHORIZE, FLOW_AGE, SESSION_AGE
from .config import RECORDS, ROOT, RUNTIME, load, validate_origin
from .records import Records, make_router

WEB = ROOT / "web"
SESSION = "shogi_session"
FLOW = "shogi_google_flow"
PAGE_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; "
    "img-src 'self' blob:; font-src 'self'; connect-src 'self' https://raw.githubusercontent.com; "
    "worker-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
)
ENGINE_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'"


def create_app(config=None, records_path=RECORDS):
    config = config or load()
    origin = validate_origin(config["origin"])
    config = {**config, "origin": origin}
    auth = GoogleLogin(config)
    secure = origin.startswith("https://")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[urlsplit(origin).hostname], www_redirect=False)
    records = Records(records_path)

    def session_cookie(request):
        token = request.cookies.get(SESSION)
        data = auth.unseal("session", token)
        return (data, sha256(token.encode()).digest()) if data else (None, None)

    def user(request):
        data, signature = session_cookie(request)
        return data if data and not records.session_revoked(signature) else None

    app.include_router(make_router(records, user, origin))

    def cookie(response, name, value, age):
        response.set_cookie(name, value, max_age=age, httponly=True, secure=secure, samesite="lax")

    @app.middleware("http")
    async def headers(request, call_next):
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        if secure:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        path = request.scope["path"]
        if response.headers.get("content-type", "").startswith("text/html"):
            response.headers["Content-Security-Policy"] = PAGE_CSP
        if path in ("/engine/usi-worker.js", "/engine/yaneuraou.worker.js"):
            response.headers["Content-Security-Policy"] = ENGINE_CSP
        if path.startswith(("/auth/", "/api/")) or path in ("/", "/index.html", "/login"):
            response.headers["Cache-Control"] = "no-store, no-transform"
        elif path.startswith(("/js/", "/wasm-ui/", "/css/")) or path in ("/app.css", "/style.css", "/manifest.webmanifest", "/terms", "/privacy", "/license"):
            response.headers["Cache-Control"] = "no-cache"
        if path not in ("/login", "/healthz") and not path.startswith(("/auth/", "/s/")):
            response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
            response.headers["Cross-Origin-Embedder-Policy"] = "require-corp"
        return response

    @app.get("/healthz")
    def health():
        return {"ok": True}

    @app.get("/login")
    def login(request: Request):
        return RedirectResponse("/", 303) if user(request) else FileResponse(WEB / "login.html")

    @app.get("/auth/google")
    def start(request: Request):
        if user(request):
            return RedirectResponse("/", 303)
        params, flow = auth.start()
        response = RedirectResponse(AUTHORIZE + "?" + urlencode(params), 303)
        cookie(response, FLOW, flow, FLOW_AGE)
        return response

    @app.get("/auth/callback")
    def callback(request: Request):
        flow = auth.unseal("flow", request.cookies.get(FLOW))
        try:
            session = auth.finish(flow, request.query_params.get("state"), request.query_params.get("code"))
        except (ValueError, KeyError, RequestException, GoogleAuthError):
            response = RedirectResponse("/login?failed=1", 303)
        else:
            response = RedirectResponse("/", 303)
            cookie(response, SESSION, session, SESSION_AGE)
        response.delete_cookie(FLOW, secure=secure, httponly=True, samesite="lax")
        return response

    @app.post("/auth/logout")
    def logout(request: Request):
        if request.headers.get("origin") != config["origin"]:
            return PlainTextResponse("Forbidden", 403)
        data, signature = session_cookie(request)
        if data:
            records.revoke_session(signature, data["exp"])
        response = JSONResponse({"ok": True})
        for name in (SESSION, FLOW):
            response.delete_cookie(name, secure=secure, httponly=True, samesite="lax")
        return response

    @app.get("/api/session")
    def session(request: Request):
        current = user(request)
        if not current:
            return JSONResponse({"error": "sign_in_required"}, status_code=401)
        return {"account": current["account"], "expiresAt": current["exp"] * 1000,
                "engineReady": (RUNTIME / "yaneuraou.wasm").is_file(),
                "singleThreadReady": (RUNTIME / "yaneuraou-single.wasm").is_file()}

    @app.get("/")
    @app.get("/index.html")
    def home(request: Request):
        return FileResponse(WEB / "index.html") if user(request) else RedirectResponse("/login", 303)

    @app.get("/terms")
    def terms():
        return FileResponse(WEB / "terms.html")

    @app.get("/privacy")
    def privacy():
        return FileResponse(WEB / "privacy.html")

    @app.get("/license")
    def licenses():
        return FileResponse(WEB / "license.html")

    @app.get("/license/mit.txt")
    def mit_license():
        return FileResponse(ROOT / "LICENSE", media_type="text/plain")

    @app.get("/license/model.txt")
    def model_license():
        return FileResponse(ROOT / "licenses" / "TSUYOURAOU-MIT.txt", media_type="text/plain")

    @app.get("/engine/{name}")
    def engine(name: str, request: Request):
        types = {"yaneuraou.js": "application/javascript", "yaneuraou.worker.js": "application/javascript",
                 "usi-worker.js": "application/javascript", "yaneuraou.wasm": "application/wasm",
                 "yaneuraou-single.js": "application/javascript", "yaneuraou-single.wasm": "application/wasm",
                 "COPYING": "text/plain", "source.tar.gz": "application/gzip"}
        if name not in types or not (RUNTIME / name).is_file():
            return PlainTextResponse("Not found", 404)
        public = name in ("COPYING", "source.tar.gz")
        if not public and not user(request):
            return PlainTextResponse("Unauthorized", 401)
        cache = "no-cache" if public else "private, no-store"
        return FileResponse(RUNTIME / name, media_type=types[name], headers={"Cache-Control": cache})

    for directory in ("js", "icons", "board-theme", "css", "img"):
        app.mount("/" + directory, StaticFiles(directory=WEB / directory), name=directory)
    app.mount("/wasm-ui", StaticFiles(directory=WEB / "js"), name="wasm_ui")

    @app.get("/style.css")
    def style():
        return FileResponse(WEB / "style.css")

    @app.get("/app.css")
    def app_style():
        return FileResponse(WEB / "app.css")

    @app.get("/manifest.webmanifest")
    def app_manifest():
        return FileResponse(WEB / "manifest.webmanifest", media_type="application/manifest+json")

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        return FileResponse(WEB / "icons" / "favicon-32.webp")

    return app
