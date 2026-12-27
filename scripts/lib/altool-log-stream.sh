# shellcheck shell=bash
# @ai
#
# scripts/lib/altool-log-stream.sh — stop the `log stream` process that altool leaves (#2026).
#
# `xcrun altool --upload-app` starts `/usr/bin/log stream --predicate process contains
# "altool" …` and does not stop it. The process keeps its working folder in the tree of the
# run, so `train-tree.mjs end` kept a tree of 9.8 GB on 2026-12-24.
#
# qariah_stop_altool_log_stream <tree> stops a process by its PID, and only when:
#   - its command is `log stream` with the predicate `process contains "altool"`;
#   - its parent is PID 1: the altool that started it ended (a live upload keeps its own);
#   - its working folder is <tree> or a folder in it.
# Never a broad `pkill -f` (hard rule 12). It always returns 0: a leftover process is no
# reason to fail an upload. It works in the macOS bash 3.2.
qariah_stop_altool_log_stream() {
  local tree pid ppid cmd cwd i
  tree="$(CDPATH="" cd "${1:-.}" 2>/dev/null && pwd -P)" || return 0
  [ "$tree" != / ] || return 0
  while read -r pid ppid cmd; do
    [ "$ppid" = 1 ] || continue
    case "$cmd" in
      "/usr/bin/log stream "*'process contains "altool"'*) ;;
      *) continue ;;
    esac
    cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" || true
    case "$cwd/" in
      "$tree/"*) ;;
      *) continue ;;
    esac
    kill "$pid" 2>/dev/null || continue
    for i in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi
    echo "  Stopped the log stream that altool left (PID $pid)"
  done < <(ps -axww -o pid=,ppid=,command= 2>/dev/null)
  return 0
}
