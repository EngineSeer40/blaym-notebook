#!/usr/bin/env bash
# Rebuilds everything the browser loads and starts JupyterLab with Blaym on a notebook.
#
# Usage:  jupyter/run-lab.sh [notebook]     (default: fixtures/viewer/demo/scroll_check.ipynb)
#
#   1. core/ts: tsc, then the viewer page (served by the Python service from viewer_static);
#   2. jupyter: tsc and the labextension build (jupyter-builder from the repo .venv);
#   3. makes sure .venv serves that build (a link, not an old copy);
#   4. starts JupyterLab from the notebook's folder, with the blaym_jupyter server extension.
# After it starts, hard-reload any open JupyterLab tab (Ctrl+Shift+R).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="$ROOT/.venv/bin"
NB="${1:-$ROOT/fixtures/viewer/demo/scroll_check.ipynb}"
NB="$(cd "$(dirname "$NB")" && pwd)/$(basename "$NB")"
export PATH="$VENV:$PATH"

echo "== core: tsc and the viewer page"
(cd "$ROOT/core/ts" && npx tsc && node scripts/build-viewer.js)

echo "== jupyter: tsc and the labextension"
(cd "$ROOT/jupyter" && npx tsc --sourceMap && jupyter-builder build --development True .)

LINK="$ROOT/.venv/share/jupyter/labextensions/blaym-jupyter"
if [ ! -L "$LINK" ]; then
  echo "== linking the built labextension into .venv (replaces an installed copy)"
  (cd "$ROOT/jupyter" && jupyter labextension develop --overwrite .)
fi

RUNNING="$(jupyter server list 2>/dev/null | grep -o 'http://[^ ]*' || true)"
if [ -n "$RUNNING" ]; then
  echo "== a Jupyter server is already running; stop it first (Ctrl+C in its terminal), or it keeps serving the old build:"
  echo "$RUNNING"
  exit 1
fi

echo "== starting JupyterLab on $NB (open the http://localhost:8888/lab?token=... link it prints)"
cd "$(dirname "$NB")"
exec jupyter lab "$(basename "$NB")" --no-browser --ServerApp.jpserver_extensions="{'blaym_jupyter': True}"
