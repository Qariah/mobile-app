#!/bin/bash
# support-mail-launch.sh — the program of the LaunchAgent org.qariah.support-mail.
#
# scripts/install-support-mail.sh copies this file to the state folder
# ($QARIAH_SUPPORT_MAIL_STATE_DIR, default "$HOME/Library/Application Support/qariah-support-mail"),
# and the LaunchAgent runs that copy every 2 hours. The collector itself comes from the
# task tree ($QARIAH_TASKS_TREE, default "$HOME/claude/.qariah-tasks"), never from the main
# checkout: a branch switch there must not change the program of an unattended job
# (CLAUDE.md, always-on rules).
#
# It is plain Node, no Claude session: it keeps running when the usage limit stops the
# Claude tasks. It reads Gmail with the token of the google-qariah MCP server
# (scripts/lib/gmail-client.mjs) and writes GitHub with the `gh` login of this Mac.
#
# It appends its output to the log ($QARIAH_SUPPORT_MAIL_LOG, default
# "$HOME/Library/Logs/qariah-support-mail.log"), and moves a log bigger than 2 MB to
# <log>.1 first. A failed run writes its error into the state issue, and the daily card
# shows the source QUIET after 4 days with no good run.
# Exit 0 always: launchd must not see a failure loop.
set -uo pipefail

tasks="${QARIAH_TASKS_TREE:-$HOME/claude/.qariah-tasks}"
log="${QARIAH_SUPPORT_MAIL_LOG:-$HOME/Library/Logs/qariah-support-mail.log}"
mkdir -p "$(dirname "$log")" 2>/dev/null
size="$(wc -c <"$log" 2>/dev/null | tr -d ' ' || true)"
size="${size:-0}"
if [ "$size" -gt 2097152 ]; then mv -f "$log" "$log.1"; fi
# A log that cannot be opened: stop quietly (exit 0), launchd must not loop.
{ : >>"$log"; } 2>/dev/null || exit 0
exec >>"$log" 2>&1

stamp() { date -u +%FT%TZ; }
script="$tasks/scripts/support-mail-triage.mjs"
if [ ! -f "$script" ]; then
  echo "support-mail-launch: $(stamp) the task tree $tasks has no scripts/support-mail-triage.mjs yet; nothing to do"
  exit 0
fi
node_bin="${QARIAH_SUPPORT_MAIL_NODE:-}"
[ -n "$node_bin" ] && [ -x "$node_bin" ] || node_bin="$(command -v node 2>/dev/null || true)"
if [ -z "$node_bin" ]; then
  echo "support-mail-launch: $(stamp) no node on PATH ($PATH); run scripts/install-support-mail.sh again"
  exit 0
fi
cd "$tasks" || {
  echo "support-mail-launch: $(stamp) cannot enter $tasks"
  exit 0
}
echo "support-mail-launch: $(stamp) start"
"$node_bin" --dns-result-order=ipv4first "$script"
status=$?
[ "$status" -eq 0 ] || echo "support-mail-launch: $(stamp) the collector exited $status"
exit 0
