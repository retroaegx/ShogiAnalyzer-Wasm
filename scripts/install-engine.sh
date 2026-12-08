#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
build="$root/.build"
mkdir -p "$build"
if ! command -v em++ >/dev/null; then
  sdk="$build/emsdk"
  if [[ ! -d "$sdk/.git" ]]; then
    git clone --depth 1 --branch 3.1.43 https://github.com/emscripten-core/emsdk.git "$sdk"
  fi
  "$sdk/emsdk" install 3.1.43
  "$sdk/emsdk" activate 3.1.43 --embedded
  export EMSDK_QUIET=1
  # shellcheck source=/dev/null
  source "$sdk/emsdk_env.sh"
fi
python3 "$root/scripts/build-engine.py"
