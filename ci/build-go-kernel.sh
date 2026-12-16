#!/usr/bin/env bash
# Builds the blaym-kernel wheel (Go proxy inside; Linux x86_64 only) into OUTDIR (default dist/).
#
# Usage:  ci/build-go-kernel.sh [OUTDIR]
#
#   1. reads the version from go-kernel/python/pyproject.toml;
#   2. cross-compiles the static binary into the Python package;
#   3. builds the wheel and retags it manylinux_2_17_x86_64;
#   4. copies only that wheel into OUTDIR (nothing there is deleted) and prints its path.
# Needs go, uv and the `wheel` module (the repo .venv has it). Publishing: see jupyter/RELEASE.md.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$ROOT/.venv/bin:$PATH"
OUTDIR="$(mkdir -p "${1:-$ROOT/dist}" && cd "${1:-$ROOT/dist}" && pwd)"
PKG="$ROOT/go-kernel/python"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$PKG/pyproject.toml" | head -1)"
[ -n "$VERSION" ] || { echo "no version in $PKG/pyproject.toml" >&2; exit 1; }

echo "== go build $VERSION"
mkdir -p "$PKG/blaym_kernel/bin"
(cd "$ROOT/go-kernel" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath \
  -ldflags "-s -w -X main.version=$VERSION" \
  -o python/blaym_kernel/bin/blaym-kernel ./cmd/blaym-kernel)

echo "== wheel"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
OFFLINE=""; if [ "${UV_OFFLINE:-1}" = "1" ]; then OFFLINE="--offline"; fi
uv build $OFFLINE --wheel --out-dir "$TMP" "$PKG"
python -m wheel tags --platform-tag manylinux_2_17_x86_64 --remove "$TMP"/blaym_kernel-*.whl
cp "$TMP"/blaym_kernel-*.whl "$OUTDIR/"
ls "$TMP"/blaym_kernel-*.whl | while read -r w; do echo "wheel: $OUTDIR/$(basename "$w")"; done
