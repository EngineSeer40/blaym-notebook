#!/usr/bin/env bash
# Builds the three release packages (wheel and sdist each) into dist/ and checks their contents.
#
# Usage:  scripts/release/build.sh
#
#   1. core/ts: tsc, then the viewer page into core/python/blaym_notebook/viewer_static;
#   2. jupyter: tsc and the production labextension build (jupyter-builder from the repo .venv);
#   3. uv build per package (blaym-notebook-types comes from ../blaym-notebook-types);
#   4. prints the contents checks. Exits non-zero if one fails.
# Needs the repo .venv, node_modules and a cached or reachable build backend (hatchling).
# Publishing is not done here (see RELEASE.md).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$ROOT/.venv/bin:$PATH"
DIST="$ROOT/dist"
TYPES="$(cd "$ROOT/../blaym-notebook-types" && pwd)"

echo "== core: tsc and the viewer page"
(cd "$ROOT/core/ts" && npx tsc && node scripts/build-viewer.js)

echo "== jupyter: tsc and the production labextension"
(cd "$ROOT/jupyter" && npx tsc && jupyter-builder build .)

# Offline unless CI sets UV_OFFLINE=0 (then the build backend is fetched).
OFFLINE=""; if [ "${UV_OFFLINE:-1}" = "1" ]; then OFFLINE="--offline"; fi
echo "== uv build"
rm -rf "$DIST"
mkdir -p "$DIST"
uv build $OFFLINE --out-dir "$DIST" "$TYPES"
uv build $OFFLINE --out-dir "$DIST" "$ROOT/core/python"
uv build $OFFLINE --out-dir "$DIST" "$ROOT/jupyter"

echo "== contents checks"
fail=0
check() { # check <wheel glob> <path fragment>
  local whl; whl="$(ls "$DIST"/$1)"
  if grep -q "$2" <<<"$(unzip -l "$whl")"; then echo "OK   $(basename "$whl"): $2"
  else echo "FAIL $(basename "$whl"): $2 missing"; fail=1; fi
}
check 'blaym_notebook-*.whl' 'blaym_notebook/viewer_static/index.html'
check 'blaym_notebook-*.whl' 'blaym_notebook/viewer_static/viewer.js'
check 'blaym_notebook-*.whl' 'blaym_notebook/recording/metadata-policy.json'
check 'blaym_notebook_types-*.whl' 'blaym_notebook_types/schema/blaym-jupyter-contracts.schema.json'
check 'blaym_jupyter-*.whl' 'labextensions/blaym-jupyter/package.json'
check 'blaym_jupyter-*.whl' 'labextensions/blaym-jupyter/static/third-party-licenses.json'
check 'blaym_jupyter-*.whl' 'jupyter_server_config.d/blaym_jupyter.json'
for w in "$DIST"/*.whl; do
  if grep -q "LICENSE" <<<"$(unzip -l "$w")"; then echo "OK   $(basename "$w"): LICENSE"
  else echo "FAIL $(basename "$w"): LICENSE missing"; fail=1; fi
done
echo "== dist"
ls -l "$DIST"
exit "$fail"
