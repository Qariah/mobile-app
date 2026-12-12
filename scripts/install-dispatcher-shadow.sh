#!/usr/bin/env bash
# install-dispatcher-shadow.sh — install (or remove) the LaunchAgent of the shadow Dispatcher.
#
# Usage:
#   bash scripts/install-dispatcher-shadow.sh               install, or install again (idempotent)
#   bash scripts/install-dispatcher-shadow.sh --live        install in LIVE mode (rollout step 2: the script
#                                                           delivers; turn the old task qariah-dispatcher off first)
#   bash scripts/install-dispatcher-shadow.sh --uninstall   stop the LaunchAgent and remove its files
#   --no-load   write the files, but do not call launchctl (the tests use it)
#
# The LaunchAgent org.qariah.dispatcher-shadow runs every 120 seconds and runs
# `node scripts/dispatcher-shadow.mjs cycle` from the task tree (rollout step 1 of "Qariah
# pipeline on GitHub": shadow only, no GitHub write). It never runs from the main checkout
# (CLAUDE.md, always-on rules): this script refuses a task tree that is the main checkout or
# inside it. The Disk Janitor is installed the same way (scripts/install-disk-janitor.sh).
#
# It writes:
#   $QARIAH_LAUNCH_AGENTS_DIR/org.qariah.dispatcher-shadow.plist  (default ~/Library/LaunchAgents)
#   $QARIAH_DISPATCHER_STATE_DIR/launch.sh  (default ~/Library/Application Support/qariah-dispatcher-shadow)
# The log is $QARIAH_DISPATCHER_LOG (default ~/Library/Logs/qariah-dispatcher-shadow.log).
# --uninstall keeps the log and the state (the ledger, the heartbeats): delete them by hand if you want.
# Every path comes from $HOME and the environment, so the script runs on each account.
# Exit 0 = done, 1 = refused or failed, 2 = usage error.
set -uo pipefail

label="org.qariah.dispatcher-shadow"
interval_s=120
mode=install
load=1
dispatch_mode=shadow
for a in "$@"; do
  case "$a" in
    --uninstall) mode=uninstall ;;
    --live) dispatch_mode=live ;;
    --no-load) load=0 ;;
    *)
      echo "usage: bash scripts/install-dispatcher-shadow.sh [--live] [--uninstall] [--no-load]" >&2
      exit 2
      ;;
  esac
done

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tree="$(cd "$here/.." && pwd)"
agents="${QARIAH_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
state="${QARIAH_DISPATCHER_STATE_DIR:-$HOME/Library/Application Support/qariah-dispatcher-shadow}"
log="${QARIAH_DISPATCHER_LOG:-$HOME/Library/Logs/qariah-dispatcher-shadow.log}"
tasks="${QARIAH_TASKS_TREE:-$HOME/claude/.qariah-tasks}"
plist="$agents/$label.plist"
launcher="$state/launch.sh"
domain="gui/$(id -u)"

if [ "$mode" = uninstall ]; then
  if [ "$load" -eq 1 ]; then
    launchctl bootout "$domain/$label" 2>/dev/null && echo "install-dispatcher-shadow: stopped $label"
  fi
  rm -f "$plist" "$launcher"
  echo "install-dispatcher-shadow: removed $plist and $launcher (the log $log and the state in $state stay)"
  exit 0
fi

# The task tree must not be the main checkout or a folder inside it.
common="$(git -C "$tree" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
main_checkout="$(dirname "${common:-/nonexistent/.git}")"
tasks_real="$(cd "$tasks" 2>/dev/null && pwd -P || printf '%s' "$tasks")"
main_real="$(cd "$main_checkout" 2>/dev/null && pwd -P || printf '%s' "$main_checkout")"
case "$tasks_real/" in
  "$main_real/"*)
    echo "install-dispatcher-shadow: REFUSED: the task tree $tasks is the main checkout or inside it. Set QARIAH_TASKS_TREE to the detached task worktree (default \$HOME/claude/.qariah-tasks)." >&2
    exit 1
    ;;
esac
if [ ! -d "$tasks" ]; then
  echo "install-dispatcher-shadow: WARN the task tree $tasks does not exist; each run writes one line and does nothing until it exists"
elif [ ! -f "$tasks/scripts/dispatcher-shadow.mjs" ]; then
  echo "install-dispatcher-shadow: NOTE the task tree has no scripts/dispatcher-shadow.mjs yet. Move the task tree to origin/qariah-main after the merge. Until then each run writes one line and does nothing."
fi

node_bin="$(command -v node 2>/dev/null || true)"
if [ -z "$node_bin" ]; then
  echo "install-dispatcher-shadow: FAIL no node on PATH" >&2
  exit 1
fi
# The PATH of the LaunchAgent: the folders of node, gh and git, then the system folders.
path_dirs=""
for tool in node gh git claude; do
  t="$(command -v "$tool" 2>/dev/null || true)"
  [ -n "$t" ] || continue
  d="$(dirname "$t")"
  case ":$path_dirs:" in *":$d:"*) ;; *) path_dirs="${path_dirs:+$path_dirs:}$d" ;; esac
done
agent_path="$path_dirs:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"


mkdir -p "$agents" "$state" "$(dirname "$log")" || {
  echo "install-dispatcher-shadow: FAIL cannot make $agents, $state or the log folder" >&2
  exit 1
}
cp "$here/dispatcher-shadow-launch.sh" "$launcher.new" && chmod 0755 "$launcher.new" && mv -f "$launcher.new" "$launcher" || {
  echo "install-dispatcher-shadow: FAIL cannot write $launcher" >&2
  exit 1
}

# Fill the template. node does the XML escape, so a path with & or < stays valid.
tmp_plist="$plist.new"
LABEL="$label" LAUNCHER="$launcher" AGENT_PATH="$agent_path" TASKS_TREE="$tasks" LOG="$log" \
  STATE_DIR="$state" NODE="$node_bin" INTERVAL_SECONDS="$interval_s" MODE="$dispatch_mode" \
  "$node_bin" -e '
    const fs = require("fs");
    const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const map = {LABEL: "LABEL", LAUNCHER: "LAUNCHER", PATH: "AGENT_PATH", TASKS_TREE: "TASKS_TREE",
      LOG: "LOG", STATE_DIR: "STATE_DIR", NODE: "NODE", INTERVAL_SECONDS: "INTERVAL_SECONDS", MODE: "MODE"};
    let t = fs.readFileSync(process.argv[1], "utf8");
    t = t.replace(/@([A-Z_]+)@/g, (m, k) => (k in map ? esc(process.env[map[k]]) : m));
    if (/@[A-Z_]+@/.test(t)) { console.error("a field of the template has no value"); process.exit(1); }
    fs.writeFileSync(process.argv[2], t);
  ' "$here/dispatcher-shadow.plist.template" "$tmp_plist" || {
  echo "install-dispatcher-shadow: FAIL cannot fill the template" >&2
  rm -f "$tmp_plist"
  exit 1
}
# plutil exists only on macOS. The LaunchAgent runs only on macOS, so another system
# (the Linux CI runner) skips the lint and says so.
if command -v plutil >/dev/null 2>&1; then
  if ! plutil -lint "$tmp_plist" >/dev/null; then
    echo "install-dispatcher-shadow: FAIL the plist is not valid:" >&2
    plutil -lint "$tmp_plist" >&2
    rm -f "$tmp_plist"
    exit 1
  fi
else
  echo "install-dispatcher-shadow: NOTE plutil is not on this system, so the plist is not linted"
fi
mv -f "$tmp_plist" "$plist"
echo "install-dispatcher-shadow: wrote $plist (every ${interval_s} s; the task tree $tasks; mode $dispatch_mode)"
echo "install-dispatcher-shadow: wrote $launcher; the log is $log"

if [ "$load" -eq 1 ]; then
  # bootout returns before launchd has removed the job; a bootstrap at once can
  # fail with "Input/output error". Wait up to 10 s for the old job to go.
  if launchctl bootout "$domain/$label" 2>/dev/null; then
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      launchctl print "$domain/$label" >/dev/null 2>&1 || break
      sleep 1
    done
  fi
  if ! launchctl bootstrap "$domain" "$plist"; then
    echo "install-dispatcher-shadow: FAIL launchctl bootstrap $domain $plist" >&2
    exit 1
  fi
  echo "install-dispatcher-shadow: loaded $label in $domain:"
  launchctl list | grep -F "$label" || {
    echo "install-dispatcher-shadow: FAIL launchctl list does not show $label" >&2
    exit 1
  }
fi
exit 0
