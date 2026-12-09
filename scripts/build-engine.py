"""Fetch and compile the separate GPL engine, publishing its exact build inputs."""
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = "https://github.com/yaneurao/YaneuraOu.git"
REVISION = "40e267631e1b94b42bfd85c99317afc15d6c4562"
EDITION = "YANEURAOU_ENGINE_SFNN_ka2_2048_8_64_progress8"
FILES = ("yaneuraou.js", "yaneuraou.wasm", "yaneuraou.worker.js", "yaneuraou-single.js",
         "yaneuraou-single.wasm", "usi-worker.js", "COPYING", "source.tar.gz")
PATCHES = ("browser-workers.patch", "browser-single-thread.patch")


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


def main():
    if not shutil.which("em++"):
        raise SystemExit("em++ is required. Run scripts/install-engine.sh.")
    runtime = ROOT / ".runtime"
    build = ROOT / ".build"
    build.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="engine-", dir=build) as temporary:
        temp = Path(temporary)
        source = temp / "source"
        output = temp / "output"
        output.mkdir()
        run("git", "init", "-q", str(source))
        run("git", "fetch", "--depth", "1", UPSTREAM, REVISION, cwd=source)
        run("git", "checkout", "-q", "--detach", REVISION, cwd=source)
        shutil.copy2(ROOT / "scripts" / "usi-worker.js", output)
        shutil.copy2(source / "LICENSE", output / "COPYING")
        with tarfile.open(output / "source.tar.gz", "w:gz") as archive:
            for path in source.iterdir():
                if path.name != ".git":
                    archive.add(path, arcname="source/" + path.name)
            for name in ("install-engine.sh", "build-engine.py", "usi-worker.js", *PATCHES):
                archive.add(ROOT / "scripts" / name, arcname="scripts/" + name)
            archive.add(ROOT / "licenses" / "ENGINE-BUILD.md", arcname="ENGINE-BUILD.md")
        for patch in PATCHES:
            run("git", "apply", str(ROOT / "scripts" / patch), cwd=source)
        for name, single in (("yaneuraou-single", "1"), ("yaneuraou", "0")):
            run("make", "-j" + str(min(os.cpu_count() or 1, 6)), "normal", "COMPILER=em++",
                "PYTHON=python3", "TARGET_CPU=WASM", "YANEURAOU_EDITION=" + EDITION,
                "EVAL_EMBEDDING=OFF", "EM_INITIAL_MEMORY_SIZE=67108864", "WASM_SINGLE_THREAD=" + single,
                "OBJDIR=" + str(temp / name), "TARGET=" + str(output / (name + ".js")), cwd=source / "source")
        if not all((output / name).is_file() for name in FILES):
            raise RuntimeError("Emscripten did not produce the complete engine.")
        runtime.mkdir(exist_ok=True)
        for name in FILES:
            os.replace(output / name, runtime / name)
            print(f"{name}: {(runtime / name).stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
