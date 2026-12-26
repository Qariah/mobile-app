#!/usr/bin/env bash
# @ai
# scripts/ci-runner-setup.sh — the self-hosted GitHub Actions runners on the Mac.
#
# Owner decision 2026-12-12: PR CI and the small ops jobs run on this Mac, to stop
# the GitHub-hosted minutes (about 2,870 minutes from 2026-12-01 to 12-12).
#
# The runners run as a separate, hidden macOS user (default `qariah-ci`). That user
# cannot read the owner's home: no .env.local, no Keychain, no 1Password, no
# ~/.ssh. A PR and an upstream sync run third-party code (npm install scripts,
# Jest), so the runner must not run as the owner.
#
#   sudo bash scripts/ci-runner-setup.sh install [--count=3]
#   sudo bash scripts/ci-runner-setup.sh uninstall
#   bash scripts/ci-runner-setup.sh status
#   bash scripts/ci-runner-setup.sh check     # download + checksum only, no sudo
#
# `install` runs `gh` as the owner ($SUDO_USER) to get a registration token, so
# run it from a terminal where `gh auth status` passes. The token is never printed.
#
# After install, the workflows still use ubuntu-latest until the repository
# variables are set (docs/operations/ci-runner.md):
#   PR_CI_RUNS_ON = ["self-hosted","macOS","qariah-ci"]
#   OPS_RUNS_ON   = ["self-hosted","macOS","qariah-ci"]
# Delete a variable to go back to GitHub-hosted runners at once.
set -euo pipefail

REPO="${CI_RUNNER_REPO:-omar-zarka/qariah-v2}"
RUNNER_USER="${CI_RUNNER_USER:-qariah-ci}"
LABEL="qariah-ci"
VERSION="2.339.0"
SHA256="663c02b9a236af59c56083952e19e0e8a92db6118f6dd6bb57f65bb40085d1a0"
TARBALL="actions-runner-osx-arm64-${VERSION}.tar.gz"
URL="https://github.com/actions/runner/releases/download/v${VERSION}/${TARBALL}"
PLIST_PREFIX="org.qariah.ci-runner"

cmd="${1:-}"; shift || true
COUNT=3
for a in "$@"; do
  case "$a" in
    --count=*) COUNT="${a#--count=}" ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

die() { echo "ci-runner-setup: $*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "run with sudo"; [ -n "${SUDO_USER:-}" ] || die "run with sudo from the owner account"; }
as_owner() { sudo -u "$SUDO_USER" -H "$@"; }
as_runner() { sudo -u "$RUNNER_USER" -H "$@"; }
runner_home() { dscl . -read "/Users/$RUNNER_USER" NFSHomeDirectory 2>/dev/null | awk '{print $2}'; }

download() { # $1 = target file
  curl -fsSL -o "$1" "$URL"
  got=$(shasum -a 256 "$1" | awk '{print $1}')
  [ "$got" = "$SHA256" ] || die "checksum mismatch for $TARBALL: $got"
}

token() { # $1 = registration-token | remove-token
  as_owner gh api -X POST "repos/$REPO/actions/runners/$1" -q .token
}

case "$cmd" in
  check)
    d=$(mktemp -d "${TMPDIR:-/tmp}/ci-runner-check.XXXXXX")
    download "$d/$TARBALL"
    echo "OK: $TARBALL checksum matches"
    rm -r "$d"
    ;;

  install)
    need_root
    [ "$(uname -m)" = arm64 ] || die "this script installs the osx-arm64 runner"
    case "$COUNT" in ''|*[!0-9]*) die "--count must be a number" ;; esac
    if ! id "$RUNNER_USER" >/dev/null 2>&1; then
      pw=$(openssl rand -base64 32)
      sysadminctl -addUser "$RUNNER_USER" -fullName "Qariah CI runner" -shell /bin/zsh \
        -home "/Users/$RUNNER_USER" -password "$pw" >/dev/null 2>&1
      unset pw
      dscl . -create "/Users/$RUNNER_USER" IsHidden 1
      createhomedir -c -u "$RUNNER_USER" >/dev/null
      echo "created the hidden user $RUNNER_USER"
    fi
    home=$(runner_home); [ -d "$home" ] || die "no home for $RUNNER_USER"
    chmod 700 "$home"
    pkg="$home/$TARBALL"; download "$pkg"; chown "$RUNNER_USER" "$pkg"
    host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
    for i in $(seq 1 "$COUNT"); do
      dir="$home/runner-$i"
      if [ -f "$dir/.runner" ]; then echo "runner-$i is already configured"; else
        as_runner mkdir -p "$dir"
        as_runner tar -xzf "$pkg" -C "$dir"
        tok=$(token registration-token)
        as_runner bash -c 'cd "$1" && ./config.sh --unattended --replace --url "https://github.com/$2" --token "$3" --name "$4" --labels "$5" --work _work >/dev/null' \
          _ "$dir" "$REPO" "$tok" "$host-$LABEL-$i" "$LABEL"
        unset tok
        echo "configured runner-$i"
      fi
      plist="/Library/LaunchDaemons/$PLIST_PREFIX.$i.plist"
      cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$PLIST_PREFIX.$i</string>
  <key>UserName</key><string>$RUNNER_USER</string>
  <key>WorkingDirectory</key><string>$dir</string>
  <key>ProgramArguments</key><array><string>$dir/run.sh</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>$home</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$dir/launchd.log</string>
  <key>StandardErrorPath</key><string>$dir/launchd.log</string>
</dict></plist>
EOF
      chmod 644 "$plist"
      launchctl bootout "system/$PLIST_PREFIX.$i" 2>/dev/null || true
      launchctl bootstrap system "$plist"
      echo "started runner-$i"
    done
    rm "$pkg"
    echo "done. Check: bash scripts/ci-runner-setup.sh status"
    ;;

  uninstall)
    need_root
    home=$(runner_home)
    for plist in /Library/LaunchDaemons/$PLIST_PREFIX.*.plist; do
      [ -f "$plist" ] || continue
      label=$(basename "$plist" .plist)
      launchctl bootout "system/$label" 2>/dev/null || true
      rm "$plist"
    done
    if [ -n "$home" ]; then
      for dir in "$home"/runner-*; do
        [ -f "$dir/.runner" ] || continue
        tok=$(token remove-token)
        as_runner bash -c 'cd "$1" && ./config.sh remove --token "$2" >/dev/null' _ "$dir" "$tok" || true
        unset tok
      done
    fi
    if id "$RUNNER_USER" >/dev/null 2>&1; then sysadminctl -deleteUser "$RUNNER_USER" >/dev/null 2>&1; fi
    echo "removed the runners and the user $RUNNER_USER"
    ;;

  status)
    for plist in /Library/LaunchDaemons/$PLIST_PREFIX.*.plist; do
      [ -f "$plist" ] && echo "launchd: $(basename "$plist" .plist)"
    done
    gh api "repos/$REPO/actions/runners" -q '.runners[] | "\(.name) \(.status) busy=\(.busy)"'
    ;;

  *) sed -n '2,26p' "$0"; exit 2 ;;
esac
