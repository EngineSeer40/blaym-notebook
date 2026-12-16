#!/usr/bin/env bash
# Runs the Galata scenario(s) of ui-tests/tests against a real JupyterLab.
#
# Usage:  jupyter/ui-tests/run-galata.sh [extra playwright args]
#         BLAYM_SPEC=<regex> jupyter/ui-tests/run-galata.sh     runs one spec (e.g. BLAYM_SPEC=binding)
#
# What it does:
#   1. builds the extension: `tsc` (lib) and `jupyter-builder build --development True .`
#      (writes blaym_jupyter/labextension, schema included);
#   2. starts `jupyter lab` from the repo's .venv on a free port with a random token, with
#      the blaym_jupyter server extension enabled, in a temporary folder (root dir, Jupyter
#      data dir and Blaym store are all inside it, so nothing of yours is touched), and the
#      built extension linked into that data dir;
#   3. runs `playwright test` (config: ui-tests/playwright.local.config.js) headless;
#   4. stops the server and removes the temporary folder (set BLAYM_KEEP=1 to keep it).
#
# What it needs (the script stops with a message if one is missing):
#   - the repo .venv, from `uv sync` at the repo root (jupyter lab, jupyter-builder, blaym_jupyter)
#   - `cd jupyter/ui-tests && jlpm install`   (@jupyterlab/galata and @playwright/test)
#   - a Playwright Chromium: `npx playwright install chromium`
#       or set BLAYM_CHROMIUM=<path to a Chromium executable> to use another one
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

need() { [ -e "$1" ] || { echo "run-galata.sh: missing $1 ($2)" >&2; exit 2; }; }
need "$ROOT/.venv/bin/jupyter-builder" "run \`uv sync\` at the repo root"
need "$ROOT/.venv/bin/jupyter" "run \`uv sync\` at the repo root"
need "$HERE/node_modules/@jupyterlab/galata" "run \`cd jupyter/ui-tests && jlpm install\`, then \`npx playwright install chromium\`"
need "$HERE/node_modules/.bin/playwright" "run \`cd jupyter/ui-tests && jlpm install\`, then \`npx playwright install chromium\`"
[ -z "${BLAYM_CHROMIUM:-}" ] || need "$BLAYM_CHROMIUM" "BLAYM_CHROMIUM is set but does not exist"

cd "$ROOT/jupyter" || exit 1
(cd "$ROOT/core/ts" && npx tsc) || exit 1
npx tsc --sourceMap || exit 1
PATH="$ROOT/.venv/bin:$PATH" jupyter-builder build --development True . || exit 1

WORK="$(mktemp -d)"
mkdir -p "$WORK/root" "$WORK/data/labextensions" "$WORK/config"
ln -s "$ROOT/jupyter/blaym_jupyter/labextension" "$WORK/data/labextensions/blaym-jupyter"
PY="$ROOT/.venv/bin/python"
export BLAYM_PORT="$("$PY" -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
export BLAYM_TOKEN="$("$PY" -c 'import secrets;print(secrets.token_hex(24))')"
export BLAYM_ROOT="$WORK/root" BLAYM_RESULTS="$WORK/results"
export JUPYTER_DATA_DIR="$WORK/data" JUPYTER_CONFIG_DIR="$WORK/config"
# the venv may hold an older installed copy of the extension: the linked build must win
export JUPYTER_PREFER_ENV_PATH=0

"$ROOT/.venv/bin/jupyter" lab --no-browser --ip=127.0.0.1 --port="$BLAYM_PORT" --port-retries=0 \
  --ServerApp.token="$BLAYM_TOKEN" --ServerApp.root_dir="$WORK/root" --ServerApp.password='' \
  --LabApp.expose_app_in_browser=True \
  --ServerApp.jpserver_extensions="{'blaym_jupyter': True}" >"$WORK/server.log" 2>&1 &
PID=$!
cleanup() {
  kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null
  if [ -n "${BLAYM_KEEP:-}" ]; then echo "kept $WORK"; else rm -rf "$WORK"; fi
}
trap cleanup EXIT
for _ in $(seq 1 100); do
  curl -sf "http://127.0.0.1:$BLAYM_PORT/api/status" -H "Authorization: token $BLAYM_TOKEN" >/dev/null 2>&1 && break
  sleep 0.3
done

cd "$HERE" || exit 1
node_modules/.bin/playwright test -c playwright.local.config.js "$@"
