#!/bin/bash
# dispatcher-shadow-launch.sh — the program of the LaunchAgent org.qariah.dispatcher-shadow.
#
# scripts/install-dispatcher-shadow.sh copies this file to the state folder
# ($QARIAH_DISPATCHER_STATE_DIR, default "$HOME/Library/Application Support/qariah-dispatcher-shadow"),
# and the LaunchAgent runs that copy every 2 minutes. The copy stays the same when a branch
# changes; the Dispatcher itself comes from the task tree.
#
# It runs `node scripts/dispatcher-shadow.mjs cycle` from the task tree ($QARIAH_TASKS_TREE,
# default "$HOME/claude/.qariah-tasks"), never from the main checkout (CLAUDE.md, always-on
# rules). QARIAH_SHADOW=1 makes every GitHub write helper refuse.
# With QARIAH_DISPATCHER_MODE=live (the plist of `install-dispatcher-shadow.sh --live`),
# it runs `cycle --live` with no QARIAH_SHADOW: the live Dispatcher of rollout step 2.
#
# It appends its output to the log ($QARIAH_DISPATCHER_LOG, default
# "$HOME/Library/Logs/qariah-dispatcher-shadow.log"), and moves a log bigger than 5 MB to
# <log>.1 first. When the task tree has no scripts/dispatcher-shadow.mjs yet, it writes one
# line and exits 0. Exit 0 always: launchd must not see a failure loop.
set -uo pipefail

tasks="${QARIAH_TASKS_TREE:-$HOME/claude/.qariah-tasks}"
log="${QARIAH_DISPATCHER_LOG:-$HOME/Library/Logs/qariah-dispatcher-shadow.log}"
mkdir -p "$(dirname "$log")" 2>/dev/null
size="$(wc -c <"$log" 2>/dev/null | tr -d ' ' || true)"
size="${size:-0}"
if [ "$size" -gt 5242880 ]; then mv -f "$log" "$log.1"; fi
exec >>"$log" 2>&1

stamp() { date -u +%FT%TZ; }
script="$tasks/scripts/dispatcher-shadow.mjs"
if [ ! -f "$script" ]; then
  echo "$(stamp) dispatcher-shadow-launch: the task tree $tasks has no scripts/dispatcher-shadow.mjs yet; nothing to do"
  exit 0
fi
node_bin="${QARIAH_DISPATCHER_NODE:-}"
[ -n "$node_bin" ] && [ -x "$node_bin" ] || node_bin="$(command -v node 2>/dev/null || true)"
if [ -z "$node_bin" ]; then
  echo "$(stamp) dispatcher-shadow-launch: no node on PATH ($PATH); run scripts/install-dispatcher-shadow.sh again"
  exit 0
fi
cd "$tasks" || {
  echo "$(stamp) dispatcher-shadow-launch: cannot enter $tasks"
  exit 0
}
if [ "${QARIAH_DISPATCHER_MODE:-shadow}" = live ]; then
  env -u QARIAH_SHADOW "$node_bin" "$script" cycle --live
else
  QARIAH_SHADOW=1 "$node_bin" "$script" cycle
fi
status=$?
[ "$status" -eq 0 ] || echo "$(stamp) dispatcher-shadow-launch: the cycle exited $status"
exit 0
