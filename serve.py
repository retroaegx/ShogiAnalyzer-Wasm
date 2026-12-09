import argparse
import uvicorn

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=31478)
    args = parser.parse_args()
    # OAuth callback URLs may include authorization codes. Keep access logs off.
    uvicorn.run("app.main:create_app", factory=True, host=args.host, port=args.port,
                access_log=False, limit_concurrency=64, ws="none")
