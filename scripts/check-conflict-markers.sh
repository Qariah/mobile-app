#!/usr/bin/env bash
# check-conflict-markers.sh - fail when a tracked text file has a git conflict marker.
#
# A bad merge can leave `<<<<<<< `, `=======` and `>>>>>>> ` lines in a file.
# The other gates skip a Markdown-only change, so a marker in a doc passed CI.
# This check runs on every pull request (.github/workflows/url-leak-guard.yml,
# which has no paths-ignore) and in `node scripts/ci-local.mjs` (issue #1203).
#
# Rules:
#   - A line that starts with `<<<<<<< ` or `>>>>>>> ` is a marker.
#   - A line that is exactly `=======` is a marker only inside an open block
#     (after `<<<<<<< `, before `>>>>>>> `). A Markdown setext heading or a
#     rule of `=======` outside a block is not a marker.
#   - `git grep -I` skips binary files. It reads tracked files only.
#
# ALLOW: tracked paths that hold a marker on purpose (one per line, exact path).
# The list is empty: no tracked file needs it on 2026-11-29. The test
# fixtures build their markers at run time in a temporary repository.
#
# Exit 0 and no output = clean. Exit 1 = a marker found (file:line printed).
# Works with bash 3.2 and BSD tools.

set -euo pipefail

ALLOW=(
)

cd "$(git rev-parse --show-toplevel)"

allow_file="$(mktemp "${TMPDIR:-/tmp}/conflict-allow.XXXXXX")"
trap 'rm -f "$allow_file"' EXIT
if [ "${#ALLOW[@]}" -gt 0 ]; then
  printf '%s\n' "${ALLOW[@]}" > "$allow_file"
fi

# git grep exits 1 when it finds nothing: that is a pass.
hits="$(git grep -nI -E '^(<<<<<<< |>>>>>>> |=======[[:space:]]*$)' || true)"
[ -n "$hits" ] || exit 0

# Input lines are `path:line:text`. They arrive sorted by path, then by line.
printf '%s\n' "$hits" | awk -v allow="$allow_file" '
  BEGIN {
    while ((getline a < allow) > 0) skip[a] = 1
  }
  {
    i = index($0, ":"); path = substr($0, 1, i - 1); rest = substr($0, i + 1)
    j = index(rest, ":"); line = substr(rest, 1, j - 1); text = substr(rest, j + 1)
    sub(/\r$/, "", text)
    if (path != cur) { cur = path; open = 0 }
    if (path in skip) next
    if (text ~ /^<<<<<<< /) { open = 1; print path ":" line ": " text; bad = 1 }
    else if (text ~ /^>>>>>>> /) { open = 0; print path ":" line ": " text; bad = 1 }
    else if (text ~ /^=======[ \t]*$/ && open) { print path ":" line ": " text; bad = 1 }
  }
  END {
    if (bad) {
      print "ERROR: git conflict marker in a tracked file. Resolve the conflict and remove the marker lines." > "/dev/stderr"
      exit 1
    }
  }
'
