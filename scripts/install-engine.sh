#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
build="$root/.build"
mkdir -p "$build"
if ! command -v em++ >/dev/null; then
  sdk="$build/emsdk"
  sdk_version=3.1.43
  sdk_revision=d9c66fa2c2cd78daeb672967b2ef12bf18adf842
  if [[ ! -d "$sdk/.git" ]]; then
    git init -q "$sdk"
  fi
  if ! git -C "$sdk" cat-file -e "$sdk_revision^{commit}" 2>/dev/null; then
    git -C "$sdk" fetch --depth 1 https://github.com/emscripten-core/emsdk.git "$sdk_revision"
  fi
  git -C "$sdk" checkout -q --detach "$sdk_revision"
  if ! git -C "$sdk" diff --quiet "$sdk_revision" --; then
    printf '%s\n' 'The Emscripten SDK contains local changes in tracked files.' >&2
    exit 1
  fi
  "$sdk/emsdk" install "$sdk_version"
  "$sdk/emsdk" activate "$sdk_version" --embedded
  export EMSDK_QUIET=1
  # shellcheck source=/dev/null
  source "$sdk/emsdk_env.sh"
fi
python3 "$root/scripts/build-engine.py"
