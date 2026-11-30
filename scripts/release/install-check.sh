#!/usr/bin/env bash
# Clean install check: installs the built wheels (dist/) plus JupyterLab into a fresh venv,
# checks both extensions are enabled, then runs probes/ui-branch against a Lab from that venv.
#
# Usage:  scripts/release/install-check.sh      (run scripts/release/build.sh first)
#         KEEP=1 scripts/release/install-check.sh   keeps the venv and prints its path
# Tries online first; if that fails it retries --offline from the uv cache and says so.
# Stops only what it started. Ends with INSTALL CHECK OK or exits non-zero.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
cleanup() { if [ "${KEEP:-}" = "1" ]; then echo "kept: $TMP (venv: $TMP/venv)"; else rm -rf "$TMP"; fi; }
trap cleanup EXIT
fail() { echo "INSTALL CHECK FAILED: $1"; exit 1; }

shopt -s nullglob; WHEELS=("$ROOT"/dist/*.whl); shopt -u nullglob
[ "${#WHEELS[@]}" -gt 0 ] || fail "no wheels in dist/ (run scripts/release/build.sh)"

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

# The probe starts and stops its own Lab (by PID) from this venv.
unset JUPYTER_CONFIG_DIR JUPYTER_DATA_DIR JUPYTER_PREFER_ENV_PATH
PROBE="$TMP/probe.log"
JUPYTER="$BIN/jupyter" COOKIE=1 "$ROOT/probes/ui-branch/run.sh" >"$PROBE" 2>&1
RC=$?
grep -E "passed|failed" "$PROBE" | tail -5
[ "$RC" -eq 0 ] || { tail -30 "$PROBE"; fail "probe exit $RC"; }
LOG="$ROOT/probes/ui-branch/results/log.txt"
grep -Eq '^RES 200 \{"branch":' "$LOG" || fail "probe: branch create 200 not seen"
LANES="$(grep 'TREE lane elements' "$LOG" | grep -o '"line:[^"]*"' | wc -l)"
[ "$LANES" -eq 2 ] || fail "probe: expected 2 lanes, saw $LANES"
echo "probe: create 200, $LANES lanes"
echo "INSTALL CHECK OK"
