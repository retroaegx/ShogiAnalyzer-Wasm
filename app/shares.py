import base64
from hashlib import sha256
from html import escape
from io import BytesIO
import json
from pathlib import Path
import re
import secrets
import time

from fastapi import HTTPException
from fastapi.responses import HTMLResponse, Response
from PIL import Image

from .record_validation import checked_evaluations, valid_move, valid_sfen

SHARE_ID = re.compile(r"[A-Za-z0-9_-]{22}")
MAX_SHARE_REQUEST = 8 * 1024 * 1024
MAX_SHARES_PER_ACCOUNT = 30
KEEP_SHARES = 300
CARD_SIZE = (1200, 628)
PUBLIC_HEADERS = {"Cache-Control": "no-store, no-transform", "X-Robots-Tag": "noindex"}
CARD_HEADERS = {"Cache-Control": "public, max-age=300, no-transform", "X-Robots-Tag": "noindex"}
WEB = Path(__file__).resolve().parents[1] / "web"


def checked_replay(replay, sfen):
    if not isinstance(replay, dict):
        raise ValueError
    start, moves, ply = replay["start"], replay["moves"], replay["ply"]
    if (not valid_sfen(start) or not isinstance(moves, list) or len(moves) >= 20_000
            or not all(valid_move(move) for move in moves)
            or type(ply) is not int or not 0 <= ply <= len(moves) or (ply == 0 and start != sfen)):
        raise ValueError
    result = dict(start=start, moves=moves, ply=ply)
    if "evals" in replay:
        scores = checked_evaluations(replay["evals"], {str(i): None for i in range(len(moves) + 1)})
        for lines in scores.values():
            for line in lines:
                line["pv"] = line["pv"][:14]
        if scores:
            result["evals"] = scores
    return result


def create_share(records, account, body):
    try:
        data = json.loads(body)
        if not isinstance(data, dict) or not valid_sfen(data.get("sfen")):
            raise ValueError
        title, evaluation = data["title"], data["evaluation"]
        if not all(isinstance(text, str) and len(text) <= 120 for text in (title, evaluation)):
            raise ValueError
        last = data["lastMove"]
        if type(data["flipped"]) is not bool or last is not None and not valid_move(last):
            raise ValueError
        theme = data["theme"]
        keys = ("uiTheme", "boardTheme", "pieceTheme", "coords")
        if not isinstance(theme, dict) or any(
            not isinstance(theme.get(key), str) or not re.fullmatch(r"[a-z0-9_-]{1,48}", theme[key])
            for key in keys
        ) or theme["coords"] not in ("overlay", "outside", "off"):
            raise ValueError
        metadata = dict(sfen=data["sfen"], flipped=data["flipped"], lastMove=last, title=title, evaluation=evaluation,
                        theme={key: theme[key] for key in keys})
        metadata["replay"] = checked_replay(data["replay"], data["sfen"])
        document = json.dumps(metadata, ensure_ascii=False).encode("utf-8")
        encoded = data["image"]
        if not isinstance(encoded, str):
            raise ValueError
        jpeg = base64.b64decode(encoded, validate=True)
        with Image.open(BytesIO(jpeg), formats=["JPEG"]) as source:
            if not (320 <= source.width <= 1400 and 240 <= source.height <= 1000):
                raise ValueError
            source.load()
            im = source.convert("RGB")
        # Re-encode the scaled preview and strip all source metadata.
        card = Image.new("RGB", CARD_SIZE, im.getpixel((0, 0)))
        im.thumbnail(CARD_SIZE, Image.Resampling.LANCZOS)
        card.paste(im, ((card.width - im.width) // 2, (card.height - im.height) // 2))
        result = BytesIO()
        card.save(result, "JPEG", quality=88, optimize=True)
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError, OSError, Image.DecompressionBombError):
        raise HTTPException(422, "invalid_share") from None

    thumbnail = result.getvalue()
    fingerprint = sha256(document + thumbnail).digest()
    with records.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute("SELECT id FROM shares WHERE account = ? AND fingerprint = ?",
                              (account, fingerprint)).fetchone()
        if existing:
            return {"path": "/s/" + existing["id"]}
        sid = secrets.token_urlsafe(16)
        db.execute("INSERT INTO shares VALUES (?, ?, ?, ?, ?, ?)",
                   (sid, account, int(time.time() * 1000), fingerprint, document.decode("utf-8"), thumbnail))
        db.execute("""DELETE FROM shares WHERE id IN (
            SELECT id FROM shares WHERE account = ? ORDER BY created DESC, id DESC LIMIT -1 OFFSET ?
        )""", (account, MAX_SHARES_PER_ACCOUNT))
        db.execute("""DELETE FROM shares WHERE id IN (
            SELECT id FROM shares ORDER BY created DESC, id DESC LIMIT -1 OFFSET ?
        )""", (KEEP_SHARES,))
    return {"path": "/s/" + sid}


def get_share(records, sid, *, card=False):
    if not SHARE_ID.fullmatch(sid):
        raise HTTPException(404, "share_not_found", headers=PUBLIC_HEADERS)
    with records.connect() as db:
        if card:
            row = db.execute("SELECT card FROM shares WHERE id = ?", (sid,)).fetchone()
        else:
            row = db.execute("SELECT document FROM shares WHERE id = ?", (sid,)).fetchone()
    if row is None:
        raise HTTPException(404, "share_not_found", headers=PUBLIC_HEADERS)
    return row[0]


def share_page(records, origin, sid):
    document = get_share(records, sid)
    data = json.loads(document)
    title = escape(data["title"] or "共有局面", quote=True)
    action = "リンクを開くと、棋譜を最初から再生できます。" if data.get("replay") else "リンクを開いて駒を動かせます。"
    description = escape(" ".join(filter(None, (data["evaluation"], action))), quote=True)
    url = escape(f"{origin}/s/{sid}", quote=True)
    card = f"{url}/card.jpg"
    meta = f"""
        <title>{title} | ShogiAnalyzer Wasm</title>
        <link rel="canonical" href="{url}">
        <meta property="og:type" content="website">
        <meta property="og:site_name" content="ShogiAnalyzer Wasm">
        <meta property="og:url" content="{url}">
        <meta property="og:title" content="{title}">
        <meta property="og:description" content="{description}">
        <meta property="og:image" content="{card}">
        <meta property="og:image:secure_url" content="{card}">
        <meta property="og:image:type" content="image/jpeg">
        <meta property="og:image:width" content="{CARD_SIZE[0]}">
        <meta property="og:image:height" content="{CARD_SIZE[1]}">
        <meta name="twitter:card" content="summary_large_image">
        <meta name="twitter:title" content="{title}">
        <meta name="twitter:description" content="{description}">
        <meta name="twitter:image" content="{card}">
        <meta name="twitter:image:alt" content="{title}の将棋盤">
        """
    app = (WEB / "index.html").read_text(encoding="utf-8")
    viewer = (WEB / "shared-position.html").read_text(encoding="utf-8")
    # The signed-in app owns the markup of the board and move controls.
    for name in ("BOARD_STAGE", "PLY_NAV", "KIFU_COPY", "DISPLAY_SETTINGS", "EVAL_SUMMARY"):
        component = app.split(f"<!-- {name}_START -->", 1)[1].split(f"<!-- {name}_END -->", 1)[0]
        if name == "PLY_NAV":
            before, drawer = component.split("<!-- KIFU_DRAWER_START -->", 1)
            component = before + drawer.split("<!-- KIFU_DRAWER_END -->", 1)[1]
        viewer = viewer.replace(f"<!-- {name} -->", component)
    viewer = viewer.replace("<!-- SHARE_META -->", meta).replace(
        "<!-- SHARE_DATA -->", f'<div id="sharedData" hidden>{escape(document)}</div>')
    return HTMLResponse(viewer, headers=CARD_HEADERS)


def share_card(records, sid):
    return Response(get_share(records, sid, card=True), media_type="image/jpeg",
                    headers={**CARD_HEADERS, "Cross-Origin-Resource-Policy": "cross-origin"})
