"""Configure a deployment without recording any user's Google token."""
import getpass
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

from app.config import CONFIG, validate_origin


def install_engine():
    script = Path(__file__).resolve().parent / "scripts" / "install-engine.sh"
    if os.name == "nt":
        script_linux = subprocess.check_output(["wsl.exe", "--", "wslpath", "-a", script.as_posix()], text=True,
                                               encoding="utf-8").strip()
        command = ["wsl.exe", "--", "bash", script_linux]
    else:
        command = ["bash", str(script)]
    subprocess.run(command, check=True)


def main():
    previous = json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.is_file() else {}
    public = validate_origin(input("公開URL（例 https://shogi.example.com、開発は http://localhost:31478）: ").strip().rstrip("/"))
    client = input("Google OAuth ウェブクライアント ID: ").strip()
    if not client.endswith(".apps.googleusercontent.com") or any(c.isspace() for c in client):
        raise ValueError("Google Cloudで発行したウェブクライアントIDを入力してください。")
    secret = getpass.getpass("Google OAuth クライアント シークレット: ").strip()
    if not secret:
        raise ValueError("クライアント シークレットが必要です。")
    model_token = previous.get("model_github_token")
    if not os.environ.get("SHOGI_MODEL_GITHUB_TOKEN"):
        model_token = getpass.getpass(
            "評価関数ダウンロード用のGitHub読み取りトークン（空欄で既存の設定を維持）: "
        ).strip() or model_token
    config = dict(origin=public, client_id=client, client_secret=secret,
                  key=previous.get("key") or secrets.token_hex(32))
    if model_token:
        config["model_github_token"] = model_token
    CONFIG.parent.mkdir(mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=CONFIG.parent, delete=False, mode="w", encoding="utf-8") as output:
        json.dump(config, output, indent=2)
        temporary = output.name
    try:
        os.replace(temporary, CONFIG)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    print("Google Cloudの「承認済みのリダイレクト URI」に次を登録してください。")
    print(public + "/auth/callback")
    print("保存先: " + str(CONFIG))
    runtime = CONFIG.parent.parent / ".runtime"
    if not (runtime / "source.tar.gz").is_file() or not (runtime / "yaneuraou.wasm").is_file():
        print("やねうら王のソースを取得し、この環境でブラウザ用にコンパイルします。", flush=True)
        install_engine()


if __name__ == "__main__":
    main()
