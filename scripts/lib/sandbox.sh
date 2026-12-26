# shellcheck shell=bash
# @ai
#
# scripts/lib/sandbox.sh — the settings that a native build needs inside the Claude Code
# sandbox (#1643). With no sandbox, qariah_sandbox_setup changes nothing.
#
# Claude Code runs a Bash command in a macOS sandbox (Seatbelt) when the owner turns it on.
# Four things then differ for a build:
#   1. macOS refuses a sandbox in a sandbox (`sandbox_apply: Operation not permitted`). Xcode
#      starts its own for each Swift macro. The overlay scripts/xcode-sandbox.xcconfig turns
#      only that inner one off; the outer sandbox still holds the whole build. The nested
#      package build of expo-modules-jsi has the same problem with its Package.swift: see
#      patches/expo-modules-jsi+*.patch.
#   2. `/usr/libexec/java_home` finds no Java (scripts/android-archive.sh → qariah_java_21).
#   3. A network call must go through the proxy of the sandbox. Node reads HTTPS_PROXY only
#      with NODE_USE_ENV_PROXY=1, and Java does not read it: Gradle gets -D options.
#   4. `altool` cannot run there. The upload goes through scripts/testflight-upload.mjs
#      (QARIAH_IOS_UPLOADER=api).
#
# It works in the macOS bash 3.2. Nothing prints a value of the proxy: it holds a password.

_qariah_sandbox_here="$(CDPATH="" cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# True when an outer sandbox is on: macOS then refuses to start a second one, also one that
# allows everything. (An outer sandbox that denies nothing does not count. It stops nothing.)
# QARIAH_SANDBOX=1 or 0 replaces the test (the unit tests).
qariah_in_sandbox() {
  case "${QARIAH_SANDBOX:-}" in
    1) return 0 ;;
    0) return 1 ;;
  esac
  [ -x /usr/bin/sandbox-exec ] || return 1
  ! /usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true 2>/dev/null
}

# The -D options that make a JVM use the proxy of HTTPS_PROXY (http://user:password@host:port).
# Prints nothing when there is no proxy. The two empty jdk.http.auth options let Java send the
# password of the proxy for an https:// address, which it refuses by default.
qariah_java_proxy_options() {
  local url="${HTTPS_PROXY:-${https_proxy:-}}" cred="" host port s
  [ -n "$url" ] || return 0
  url="${url#*://}"
  url="${url%%/*}"
  case "$url" in *@*) cred="${url%@*}" ;; esac
  url="${url##*@}"
  host="${url%:*}"
  port="${url##*:}"
  [ -n "$host" ] && [ "$host" != "$url" ] || return 0
  for s in http https; do
    printf -- '-D%s.proxyHost=%s -D%s.proxyPort=%s ' "$s" "$host" "$s" "$port"
    [ -z "$cred" ] || printf -- '-D%s.proxyUser=%s -D%s.proxyPassword=%s ' "$s" "${cred%%:*}" "$s" "${cred#*:}"
  done
  printf -- '-Djdk.http.auth.tunneling.disabledSchemes= -Djdk.http.auth.proxying.disabledSchemes='
}

# The home of a Java 21: java_home, else a JAVA_HOME that is a Java 21, else a JDK 21 in the
# standard folders. Prints nothing and returns 1 when there is none.
# QARIAH_JVM_DIRS (a `:`-separated list) replaces the standard folders.
qariah_java_21() {
  local home dir old_ifs="$IFS"
  if [ -z "${QARIAH_JVM_DIRS+x}" ] && home="$(/usr/libexec/java_home -v 21 2>/dev/null)"; then
    printf '%s\n' "$home"
    return 0
  fi
  if [ -n "${JAVA_HOME:-}" ] && _qariah_is_java_21 "$JAVA_HOME"; then
    printf '%s\n' "$JAVA_HOME"
    return 0
  fi
  IFS=:
  for dir in ${QARIAH_JVM_DIRS-/Library/Java/JavaVirtualMachines:$HOME/Library/Java/JavaVirtualMachines}; do
    IFS="$old_ifs"
    for home in "$dir"/*/Contents/Home; do
      if _qariah_is_java_21 "$home"; then
        printf '%s\n' "$home"
        return 0
      fi
    done
  done
  IFS="$old_ifs"
  return 1
}

_qariah_is_java_21() {
  [ -x "$1/bin/java" ] && grep -Eq '^JAVA_VERSION="21[."]' "$1/release" 2>/dev/null
}

# Export the settings for a build inside the sandbox. A value that the caller set wins.
qariah_sandbox_setup() {
  qariah_in_sandbox || return 0
  export XCODE_XCCONFIG_FILE="${XCODE_XCCONFIG_FILE:-$(dirname "$_qariah_sandbox_here")/xcode-sandbox.xcconfig}"
  export NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-1}"
  export QARIAH_IOS_UPLOADER="${QARIAH_IOS_UPLOADER:-api}"
  local proxy
  proxy="$(qariah_java_proxy_options)"
  case " ${GRADLE_OPTS:-} " in
    *proxyHost=*) ;;
    *) [ -z "$proxy" ] || export GRADLE_OPTS="${GRADLE_OPTS:+$GRADLE_OPTS }$proxy" ;;
  esac
  echo "  Sandbox:   on (no inner Xcode sandbox; upload through the API)"
}

# Stop an iPhone command inside the sandbox, with the reason. Apple's test runner opens a
# terminal device, and its install service must read the app; the sandbox has no setting for
# the two. So the owner's settings run these commands outside it (`excludedCommands`), and that
# works only for a command with no pipe and no redirection (tested with Claude Code 2.1.351).
qariah_iphone_needs_no_sandbox() {
  qariah_in_sandbox || return 0
  {
    echo "❌ The iPhone tools cannot run inside the Claude Code sandbox (#1643)."
    echo "   Send the command again with no pipe (|), no redirection (>) and no second command"
    echo "   after it. The settings then run it outside the sandbox."
  } >&2
  return 2
}
