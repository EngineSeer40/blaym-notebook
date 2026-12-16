#!/usr/bin/env bash
# Clean install check: installs the built wheels (dist/) plus JupyterLab into a fresh venv,
# checks both extensions are enabled, then starts a real Jupyter server from that venv and
# requires Blaym's API (GET /blaym-jupyter/api/info) to answer 200 with JSON.
#
# Usage:  ci/install-check.sh      (run ci/build.sh first)
#         KEEP=1 ci/install-check.sh   keeps the venv and prints its path
# Tries online first; if that fails it retries --offline from the uv cache and says so.
# Stops only what it started. Ends with INSTALL CHECK OK or exits non-zero.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
SERVER_PID=""
stop_server() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; SERVER_PID=""; fi
}
cleanup() { stop_server; if [ "${KEEP:-}" = "1" ]; then echo "kept: $TMP (venv: $TMP/venv)"; else rm -rf "$TMP"; fi; }
trap cleanup EXIT
fail() { echo "INSTALL CHECK FAILED: $1"; exit 1; }

shopt -s nullglob; WHEELS=("$ROOT"/dist/*.whl); shopt -u nullglob
[ "${#WHEELS[@]}" -gt 0 ] || fail "no wheels in dist/ (run ci/build.sh)"

uv venv --quiet "$TMP/venv" || fail "uv venv"
VPY="$TMP/venv/bin/python"; BIN="$TMP/venv/bin"
PKGS=(jupyterlab "notebook>=7")
if uv pip install --quiet --python "$VPY" "${WHEELS[@]}" "${PKGS[@]}"; then
  echo "packages: online"
elif uv pip install --quiet --offline --python "$VPY" "${WHEELS[@]}" "${PKGS[@]}"; then
  echo "packages: offline (uv cache)"
else
  fail "install (no network and not in the uv cache)"
fi

export JUPYTER_PREFER_ENV_PATH=1
# Keep the user's own config and data out of the check; only this venv's prefix is seen.
export JUPYTER_CONFIG_DIR="$TMP/config" JUPYTER_DATA_DIR="$TMP/data"
mkdir -p "$TMP/config" "$TMP/data"
SRV="$("$BIN/jupyter" server extension list 2>&1)"; echo "$SRV"
grep -i "blaym_jupyter" <<<"$SRV" | grep -qi "enabled" || fail "server extension blaym_jupyter not enabled"
grep -i "blaym_jupyter" <<<"$SRV" | grep -qi "OK" || fail "server extension blaym_jupyter not OK"
LAB="$("$BIN/jupyter" labextension list 2>&1)"; echo "$LAB"
grep -i "blaym-jupyter" <<<"$LAB" | grep -qi "enabled" || fail "labextension blaym-jupyter not enabled"
grep -i "blaym-jupyter" <<<"$LAB" | grep -qi "OK" || fail "labextension blaym-jupyter not OK"

# Start a real server from this venv (by PID) and require Blaym's API to answer on it.
mkdir -p "$TMP/root"
PORT="$("$VPY" -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
TOKEN="$("$VPY" -c 'import secrets; print(secrets.token_hex(16))')"
SRVLOG="$TMP/server.log"
"$BIN/jupyter" server --no-browser --port="$PORT" --ServerApp.port_retries=0 \
  --IdentityProvider.token="$TOKEN" --ServerApp.root_dir="$TMP/root" >"$SRVLOG" 2>&1 &
SERVER_PID=$!
URL="http://127.0.0.1:$PORT/blaym-jupyter/api/info"
OK=""
for _ in $(seq 1 60); do
  kill -0 "$SERVER_PID" 2>/dev/null || break
  BODY="$(curl -sS -m 5 -o "$TMP/info.json" -w '%{http_code}' -H "Authorization: token $TOKEN" "$URL" 2>/dev/null)"
  if [ "$BODY" = "200" ] && "$VPY" -c 'import json,sys; json.load(open(sys.argv[1]))' "$TMP/info.json" 2>/dev/null; then OK=1; break; fi
  sleep 0.5
done
if [ -z "$OK" ]; then tail -30 "$SRVLOG"; fail "GET /blaym-jupyter/api/info did not return 200 with JSON within 30 s"; fi
echo "api: GET /blaym-jupyter/api/info 200: $(head -c 200 "$TMP/info.json")"
stop_server
echo "INSTALL CHECK OK"
