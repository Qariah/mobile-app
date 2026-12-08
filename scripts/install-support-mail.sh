#!/usr/bin/env bash
# install-support-mail.sh — install (or remove) the LaunchAgent of the support-mail collector.
#
# Usage:
#   bash scripts/install-support-mail.sh               install, or install again (idempotent)
#   bash scripts/install-support-mail.sh --uninstall   stop the LaunchAgent and remove its files
#   --no-load   write the files, but do not call launchctl (the tests use it)
#
# The LaunchAgent org.qariah.support-mail runs `node scripts/support-mail-triage.mjs` from the
# task tree every 2 hours, and once at load (docs/operations/support-mail.md). It is plain
# Node, so it runs when the usage limit stops the Claude tasks. It refuses a task tree that is
# the main checkout or inside it (CLAUDE.md, always-on rules).
#
# It writes:
#   $QARIAH_LAUNCH_AGENTS_DIR/org.qariah.support-mail.plist   (default ~/Library/LaunchAgents)
#   $QARIAH_SUPPORT_MAIL_STATE_DIR/launch.sh   (default ~/Library/Application Support/qariah-support-mail)
# The log is $QARIAH_SUPPORT_MAIL_LOG (default ~/Library/Logs/qariah-support-mail.log).
# The collector state (cursor, last good run) is a GitHub issue, not a local file.
# Every path comes from $HOME and the environment, so the script runs on each account.
# Exit 0 = done, 1 = refused or failed, 2 = usage error.
set -uo pipefail

label="org.qariah.support-mail"
interval_s=7200
mode=install
load=1
for a in "$@"; do
  case "$a" in
    --uninstall) mode=uninstall ;;
    --no-load) load=0 ;;
    *)
      echo "usage: bash scripts/install-support-mail.sh [--uninstall] [--no-load]" >&2
      exit 2
      ;;
  esac
done

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tree="$(cd "$here/.." && pwd)"
agents="${QARIAH_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
state="${QARIAH_SUPPORT_MAIL_STATE_DIR:-$HOME/Library/Application Support/qariah-support-mail}"
log="${QARIAH_SUPPORT_MAIL_LOG:-$HOME/Library/Logs/qariah-support-mail.log}"
tasks="${QARIAH_TASKS_TREE:-$HOME/claude/.qariah-tasks}"
plist="$agents/$label.plist"
launcher="$state/launch.sh"
domain="gui/$(id -u)"

if [ "$mode" = uninstall ]; then
  if [ "$load" -eq 1 ]; then
    launchctl bootout "$domain/$label" 2>/dev/null && echo "install-support-mail: stopped $label"
  fi
  rm -f "$plist" "$launcher"
  rmdir "$state" 2>/dev/null
  echo "install-support-mail: removed $plist and $launcher (the log $log stays)"
  exit 0
fi

# The task tree must not be the main checkout or a folder inside it.
common="$(git -C "$tree" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
main_checkout="$(dirname "${common:-/nonexistent/.git}")"
tasks_real="$(cd "$tasks" 2>/dev/null && pwd -P || printf '%s' "$tasks")"
main_real="$(cd "$main_checkout" 2>/dev/null && pwd -P || printf '%s' "$main_checkout")"
case "$tasks_real/" in
  "$main_real/"*)
    echo "install-support-mail: REFUSED: the task tree $tasks is the main checkout or inside it. Set QARIAH_TASKS_TREE to the detached task worktree (default \$HOME/claude/.qariah-tasks)." >&2
    exit 1
    ;;
esac
if [ ! -d "$tasks" ]; then
  echo "install-support-mail: WARN the task tree $tasks does not exist; each run writes one line and does nothing until it exists"
elif [ ! -f "$tasks/scripts/support-mail-triage.mjs" ]; then
  echo "install-support-mail: NOTE the task tree has no scripts/support-mail-triage.mjs yet. It arrives when the collector merges and run-start.sh moves the task tree to origin/qariah-main. Until then each run writes one line and does nothing."
fi

node_bin="$(command -v node 2>/dev/null || true)"
if [ -z "$node_bin" ]; then
  echo "install-support-mail: FAIL no node on PATH" >&2
  exit 1
fi
# The PATH of the LaunchAgent: the folders of node, gh and git, then the system folders.
path_dirs=""
for tool in node gh git; do
  t="$(command -v "$tool" 2>/dev/null || true)"
  [ -n "$t" ] || continue
  d="$(dirname "$t")"
  case ":$path_dirs:" in *":$d:"*) ;; *) path_dirs="${path_dirs:+$path_dirs:}$d" ;; esac
done
agent_path="$path_dirs:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

mkdir -p "$agents" "$state" "$(dirname "$log")" || {
  echo "install-support-mail: FAIL cannot make $agents, $state or the log folder" >&2
  exit 1
}
cp "$here/support-mail-launch.sh" "$launcher.new" && chmod 0755 "$launcher.new" && mv -f "$launcher.new" "$launcher" || {
  echo "install-support-mail: FAIL cannot write $launcher" >&2
  exit 1
}

# Fill the template. node does the XML escape, so a path with & or < stays valid.
tmp_plist="$plist.new"
LABEL="$label" LAUNCHER="$launcher" AGENT_PATH="$agent_path" TASKS_TREE="$tasks" LOG="$log" \
  NODE="$node_bin" INTERVAL_SECONDS="$interval_s" \
  "$node_bin" -e '
    const fs = require("fs");
    const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const map = {LABEL: "LABEL", LAUNCHER: "LAUNCHER", PATH: "AGENT_PATH", TASKS_TREE: "TASKS_TREE",
      LOG: "LOG", NODE: "NODE", INTERVAL_SECONDS: "INTERVAL_SECONDS"};
    let t = fs.readFileSync(process.argv[1], "utf8");
    t = t.replace(/@([A-Z_]+)@/g, (m, k) => (k in map ? esc(process.env[map[k]]) : m));
    if (/@[A-Z_]+@/.test(t)) { console.error("a field of the template has no value"); process.exit(1); }
    fs.writeFileSync(process.argv[2], t);
  ' "$here/support-mail.plist.template" "$tmp_plist" || {
  echo "install-support-mail: FAIL cannot fill the template" >&2
  rm -f "$tmp_plist"
  exit 1
}
if command -v plutil >/dev/null 2>&1; then
  if ! plutil -lint "$tmp_plist" >/dev/null; then
    echo "install-support-mail: FAIL the plist is not valid:" >&2
    plutil -lint "$tmp_plist" >&2
    rm -f "$tmp_plist"
    exit 1
  fi
else
  echo "install-support-mail: NOTE plutil is not on this system, so the plist is not linted"
fi
mv -f "$tmp_plist" "$plist"
echo "install-support-mail: wrote $plist (every $((interval_s / 60)) min; the task tree $tasks)"
echo "install-support-mail: wrote $launcher; the log is $log"

if [ "$load" -eq 1 ]; then
  launchctl bootout "$domain/$label" 2>/dev/null
  if ! launchctl bootstrap "$domain" "$plist"; then
    echo "install-support-mail: FAIL launchctl bootstrap $domain $plist" >&2
    exit 1
  fi
  echo "install-support-mail: loaded $label in $domain:"
  launchctl list | grep -F "$label" || {
    echo "install-support-mail: FAIL launchctl list does not show $label" >&2
    exit 1
  }
fi
exit 0
