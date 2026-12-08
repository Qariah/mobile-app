#!/usr/bin/env bash
# @ai
# scripts/qf-prelive-signin.sh — run AUTH-01..AUTH-04 with the QF prelive test account, unattended.
#
# Owner, 2026-12-04: "I don't want trains stuck on human testing" — use the QF test
# credentials for sign-in. Before this, the train held every change set with an AUTH P0 case
# (#1143, #1341; owner-queue #1376).
#
# Usage:
#   bash scripts/qf-prelive-signin.sh --platform=android --serial=<serial> --out=<dir>
#   bash scripts/qf-prelive-signin.sh --platform=ios-sim --udid=<simulator udid> --out=<dir>
#
# The flow (.maestro/flows/train/qf-prelive-signin.yaml):
#   AUTH-01  Settings → "Sign in to Qariah" → "Sign in with Quran Foundation"; the QF prelive
#            sign-in page; ACCOUNT shows "Signed in".
#   AUTH-02  force-quit, open, wait; still "Signed in".
#   AUTH-03  "Sign out" → "Sign out"; ACCOUNT shows "Sign in to Qariah".
#   AUTH-04  sign in again; "Signed in".
#
# The credentials:
#   - QA_TEST_EMAIL and QA_TEST_PASSWORD from the environment, else from .env.local of the
#     main checkout. The source of truth is 1Password ("Qariah Automation" vault, item
#     "qariah-v2 env"; mapped in ~/.config/qariah/env.op). An unattended run reads them with the
#     read-only service account, no Touch ID:
#       ~/.claude/bin/op-auto run --env-file="$HOME/.config/qariah/env.op" -- \
#         bash scripts/qf-prelive-signin.sh --platform=… --out=…
#     One QF login works on prelive and production; this script signs in on prelive only.
#   - They go to Maestro as MAESTRO_QF_EMAIL and MAESTRO_QF_PASSWORD in the environment of the
#     Maestro process only (never on a command line, so `ps` does not show them).
#   - The script never prints them. After the run it deletes every screenshot and video of the
#     output directory, replaces each copy of either value in the text files with
#     "<redacted>", and deletes the directory when a copy stays. Never commit the output.
#
# The host guard: the flow stops before it types when the sign-in page does not show the
# prelive host "prelive.auth.quran.com" (prelive-oauth2.quran.foundation sends the browser there) (the build uses QF prelive:
# EXPO_PUBLIC_QF_ENV=prelive). It never types into the QF production sign-in page.
#
# Exit 0 = AUTH-01..04 PASS. Exit 1 = a step failed (the app, or the QF page). Exit 2 = usage,
# no credentials, or no device. Exit 3 = the host guard stopped the flow (not prelive).
# Exit 4 = NOT RUN (Android only): Chrome has no QF prelive session, and the Chrome form
# fields have no text or hint for a selector, so the flow does not type. Record the AUTH cases
# of that phone `NOT RUN — no QF prelive session in Chrome` (a gap). Sign in once by hand in
# Chrome on the phone (prelive.auth.quran.com) to give it a session; the session then serves
# every train.

set -uo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
platform=""
serial=""
udid=""
out=""
for a in "$@"; do
  case "$a" in
    --platform=*) platform="${a#--platform=}" ;;
    --serial=*) serial="${a#--serial=}" ;;
    --udid=*) udid="${a#--udid=}" ;;
    --out=*) out="${a#--out=}" ;;
    -h | --help)
      sed -n '2,36p' "$0"
      exit 0
      ;;
    *)
      echo "qf-prelive-signin: unknown option '$a'" >&2
      exit 2
      ;;
  esac
done
case "$platform" in
  android) device="$serial" ;;
  ios-sim) device="$udid" ;;
  *)
    echo "qf-prelive-signin: give --platform=android|ios-sim" >&2
    exit 2
    ;;
esac
[ -n "$device" ] || {
  echo "qf-prelive-signin: give --serial=<serial> (android) or --udid=<udid> (ios-sim)" >&2
  exit 2
}
[ -n "$out" ] || {
  echo "qf-prelive-signin: give --out=<dir>" >&2
  exit 2
}
mkdir -p "$out" || exit 2

# The main checkout holds .env.local (a worktree may have a copy from bootstrap-worktree.sh).
main="$(dirname "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)")"
read_env() {
  local key="$1" f
  for f in "$ROOT/.env.local" "$main/.env.local"; do
    [ -f "$f" ] || continue
    local v
    v="$(grep -E "^${key}=" "$f" | tail -1 | cut -d= -f2-)"
    v="${v%\"}"
    v="${v#\"}"
    if [ -n "$v" ]; then
      printf '%s' "$v"
      return 0
    fi
  done
  return 1
}
email="${QA_TEST_EMAIL:-$(read_env QA_TEST_EMAIL || true)}"
password="${QA_TEST_PASSWORD:-$(read_env QA_TEST_PASSWORD || true)}"
if [ -z "$email" ] || [ -z "$password" ]; then
  echo "qf-prelive-signin: QA_TEST_EMAIL or QA_TEST_PASSWORD is empty (environment and .env.local)" >&2
  exit 2
fi

flow="$ROOT/.maestro/flows/train/qf-prelive-signin.yaml"
log="$out/maestro.log"
echo "qf-prelive-signin: $platform $device; flow $(basename "$flow"); output $out"
(
  cd "$ROOT/.maestro" || exit 2
  MAESTRO_QF_EMAIL="$email" MAESTRO_QF_PASSWORD="$password" \
    maestro --device "$device" test --debug-output="$out/debug" \
    --format=junit --output="$out/report.xml" "$flow"
) >"$log" 2>&1
rc=$?

# A screenshot or a video can show a typed value, and no text redaction reaches it: delete
# every image and video of the run (2026-12-04: a debug screenshot showed the password in the
# email field). Then redact every copy of the two values in the text files, and prove that
# none stays.
find "$out" -type f \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.mp4' -o -iname '*.mov' -o -iname '*.gif' \) -delete
# The values go to perl in its own environment (a prefix on `find` would not reach it).
find "$out" -type f -print0 |
  QF_E="$email" QF_P="$password" xargs -0 perl -pi -e '
    BEGIN { $e = $ENV{QF_E}; $p = $ENV{QF_P}; die "empty value\n" unless length $e && length $p }
    s/\Q$p\E/<redacted>/g; s/\Q$e\E/<redacted-email>/g' 2>/dev/null
left="$(grep -rlF -e "$password" -e "$email" "$out" 2>/dev/null | head -1)"
if [ -n "$left" ]; then
  echo "qf-prelive-signin: FAIL a copy of a credential stays in $left; deleting $out" >&2
  rm -rf "$out"
  exit 1
fi

if [ "$rc" -eq 0 ]; then
  echo "qf-prelive-signin: PASS AUTH-01 AUTH-02 AUTH-03 AUTH-04 ($platform $device)"
  exit 0
fi
# Maestro names a failed assertion by its text, not by its label.
if grep -q 'Assertion is false: "qariah-no-qf-session-in-chrome"' "$log"; then
  echo "qf-prelive-signin: NOT RUN Chrome on $device has no QF prelive session, and the Android form fields have no label to type into; nothing was typed" >&2
  exit 4
fi
if grep -qF 'Assertion is false: ".*prelive\.auth' "$log"; then
  echo "qf-prelive-signin: STOP the sign-in form is not on prelive.auth.quran.com; nothing was typed" >&2
  exit 3
fi
echo "qf-prelive-signin: FAIL (maestro exit $rc); log $log" >&2
tail -15 "$log" >&2
exit 1
