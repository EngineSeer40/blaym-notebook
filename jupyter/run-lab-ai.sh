#!/usr/bin/env bash
# JupyterLab with Blaym from the working tree, plus Jupyter AI and Claude, for checking AI chat
# recording. Uses its own environment, .venv-ai, so .venv and run-lab.sh stay without Jupyter AI.
#
#   jupyter/run-lab-ai.sh [NOTEBOOK]
#
# Default notebook: .venv-ai/work/ai_check.ipynb (created empty). Create the chat in the
# notebook's folder: Blaym finds chats in the server's root and in recorded notebooks' folders.
# The first run creates .venv-ai: Python 3.13, Blaym editable (types, core, jupyter), Jupyter AI
# at the version below with the packages it pins, and Claude's ACP adapter (npm, inside
# .venv-ai/agent). Claude uses Claude Code's sign-in on this machine; on an authentication error
# run `claude /login`. Delete .venv-ai to start again. The Go kernel wrapper is not installed.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AI="$ROOT/.venv-ai"
TYPES="$(cd "$ROOT/../blaym-notebook-types" && pwd)"
JUPYTER_AI_VERSION="3.2.0"
CLAUDE_ACP_VERSION="0.23.1"

if [ ! -x "$AI/bin/python" ]; then
  echo "== creating $AI (first run only)"
  uv venv --python 3.13 "$AI"
  uv pip install --python "$AI/bin/python" \
    -e "$TYPES" -e "$ROOT/core/python" -e "$ROOT/jupyter" "jupyter-ai==$JUPYTER_AI_VERSION"
fi
if [ ! -x "$AI/agent/node_modules/.bin/claude-agent-acp" ]; then
  echo "== installing Claude's ACP adapter into $AI/agent"
  npm install --prefix "$AI/agent" --no-save "@zed-industries/claude-agent-acp@$CLAUDE_ACP_VERSION"
fi
export PATH="$AI/bin:$AI/agent/node_modules/.bin:$PATH"

NB="${1:-$AI/work/ai_check.ipynb}"
mkdir -p "$(dirname "$NB")"
if [ ! -f "$NB" ]; then
  printf '%s\n' '{"cells": [], "metadata": {}, "nbformat": 4, "nbformat_minor": 5}' > "$NB"
fi
NB="$(cd "$(dirname "$NB")" && pwd)/$(basename "$NB")"

echo "== core: tsc and the viewer page"
(cd "$ROOT/core/ts" && npx tsc && node scripts/build-viewer.js)

echo "== jupyter: tsc and the labextension"
(cd "$ROOT/jupyter" && npx tsc --sourceMap && jupyter-builder build --development True .)

LINK="$AI/share/jupyter/labextensions/blaym-jupyter"
if [ ! -L "$LINK" ]; then
  echo "== linking the built labextension into .venv-ai"
  (cd "$ROOT/jupyter" && jupyter labextension develop --overwrite .)
fi

RUNNING="$(jupyter server list 2>/dev/null | grep -o 'http://[^ ]*' || true)"
if [ -n "$RUNNING" ]; then
  echo "== a Jupyter server is already running; stop it first (Ctrl+C in its terminal):"
  echo "$RUNNING"
  exit 1
fi

echo "== starting JupyterLab with Jupyter AI on $NB (open the http://localhost:8888/lab?token=... link it prints)"
cd "$(dirname "$NB")"
exec jupyter lab "$(basename "$NB")" --no-browser
