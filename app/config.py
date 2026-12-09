import json
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "instance" / "config.json"
RECORDS = CONFIG.with_name("records.sqlite3")
RUNTIME = ROOT / ".runtime"


def validate_origin(value):
    url = urlsplit(value)
    if (not url.hostname or url.username or url.password or url.path or url.query or url.fragment
            or any(c.isspace() or c in "*\\@" for c in value)):
        raise ValueError("公開URLには https://example.com のようにサイトの先頭部分だけ入力してください。")
    if url.scheme != "https" and not (url.scheme == "http" and url.hostname == "localhost"):
        raise ValueError("https を使ってください。開発用の http://localhost は例外です。")
    port = url.port
    host = url.hostname
    if ":" in host:
        host = "[" + host + "]"
    if port and (url.scheme, port) not in {("https", 443), ("http", 80)}:
        host += ":" + str(port)
    return url.scheme + "://" + host


def load():
    if not CONFIG.is_file():
        raise RuntimeError("先にセットアップを実行してください。")
    return json.loads(CONFIG.read_text(encoding="utf-8"))
