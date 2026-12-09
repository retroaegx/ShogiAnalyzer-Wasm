import os
from urllib.parse import urlencode

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from google.auth.exceptions import GoogleAuthError
from requests import RequestException

from .auth import GoogleLogin, AUTHORIZE, FLOW_AGE, SESSION_AGE
from .config import RECORDS, ROOT, RUNTIME, load
from .models import download_urls
from .records import Records, make_router

WEB = ROOT / "web"
SESSION = "shogi_session"
FLOW = "shogi_google_flow"


def create_app(config=None, records_path=RECORDS):
    config = config or load()
    auth = GoogleLogin(config)
    secure = config["origin"].startswith("https://")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def user(request):
        return auth.unseal("session", request.cookies.get(SESSION))

    app.include_router(make_router(Records(records_path), user, config["origin"]))

    def cookie(response, name, value, age):
        response.set_cookie(name, value, max_age=age, httponly=True, secure=secure, samesite="lax")

    @app.middleware("http")
    async def headers(request, call_next):
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        path = request.url.path
        if path.startswith(("/auth/", "/api/")) or path in ("/", "/index.html", "/login"):
            response.headers["Cache-Control"] = "no-store"
        if path not in ("/login", "/healthz") and not path.startswith("/auth/"):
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
                "engineReady": (RUNTIME / "yaneuraou.wasm").is_file()}

    @app.get("/api/model/downloads")
    def model_downloads(request: Request):
        if not user(request):
            return JSONResponse({"error": "sign_in_required"}, status_code=401)
        token = os.environ.get("SHOGI_MODEL_GITHUB_TOKEN") or config.get("model_github_token")
        if not token:
            return JSONResponse({"error": "model_download_unconfigured"}, status_code=503)
        try:
            return download_urls(token)
        except (RequestException, ValueError):
            return JSONResponse({"error": "model_download_unavailable"}, status_code=502)

    @app.get("/")
    @app.get("/index.html")
    def home(request: Request):
        return FileResponse(WEB / "index.html") if user(request) else RedirectResponse("/login", 303)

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
                 "COPYING": "text/plain", "source.tar.gz": "application/gzip"}
        if name not in types or not (RUNTIME / name).is_file():
            return PlainTextResponse("Not found", 404)
        if name not in ("COPYING", "source.tar.gz") and not user(request):
            return PlainTextResponse("Unauthorized", 401)
        return FileResponse(RUNTIME / name, media_type=types[name], headers={"Cache-Control": "no-cache"})

    for directory in ("js", "icons", "board-theme"):
        app.mount("/" + directory, StaticFiles(directory=WEB / directory), name=directory)

    @app.get("/style.css")
    def style():
        return FileResponse(WEB / "style.css")

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        return FileResponse(WEB / "icons" / "favicon-32.webp")

    return app
