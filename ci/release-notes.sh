#!/usr/bin/env bash
# Prints one version's section from the changelog, for the GitHub Release notes.
#
# Usage:  ci/release-notes.sh <version> [changelog]
#
#   Prints the lines under the "## <version>" heading, up to the next "## " heading or the end
#   of the file, with leading and trailing blank lines trimmed. The changelog defaults to
#   jupyter/CHANGELOG.md in this repo, whatever the working directory.
#   Exits non-zero with a message on stderr if the section is missing or empty.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${1:?usage: ci/release-notes.sh <version> [changelog]}"
CHANGELOG="${2:-$ROOT/jupyter/CHANGELOG.md}"

NOTES="$(awk -v heading="## $VERSION" '
  /^## / { if (on) exit; on = ($0 == heading); next }
  on { lines[++n] = $0 }
  END {
    first = 1; while (first <= n && lines[first] ~ /^[[:space:]]*$/) first++
    last = n; while (last >= first && lines[last] ~ /^[[:space:]]*$/) last--
    for (i = first; i <= last; i++) print lines[i]
  }' "$CHANGELOG")"

if [ -z "$NOTES" ]; then
  echo "release-notes: no section, or an empty one, for $VERSION in $CHANGELOG" >&2
  exit 1
fi
printf '%s\n' "$NOTES"
