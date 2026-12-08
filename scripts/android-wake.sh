#!/usr/bin/env bash
# @ai
# scripts/android-wake.sh — wake and unlock an Android test phone, and keep it awake for a run.
#
# Why: on 2026-12-04 the Galaxy A10s screen was off at the start of a Stage 1 block two
# times. Each Maestro flow then failed at its first tap, and the train ran the whole block
# again (evidence: ~/qariah-releases/evidence/train-2026-12-04/android-a10s-cs1272-try1-screen-off/).
# The train runs this before EACH Stage 1 block on each Android phone (qariah-sprint-run,
# Train mode, step 4), and `--restore` at the teardown.
#
# Usage:
#   bash scripts/android-wake.sh --serial=<serial>            wake, unlock, keep awake, check
#   bash scripts/android-wake.sh --serial=<serial> --check    check only (no change)
#   bash scripts/android-wake.sh --serial=<serial> --restore  put back the sleep settings
#
# What it does (no change to the app, no tap in the app):
#   1. Saves `stay_on_while_plugged_in` and `screen_off_timeout` once per device, in
#      "${TMPDIR:-/tmp}/qariah-android-wake-<serial>.env" (the first run of a train keeps the
#      owner's values; `--restore` puts them back and removes the file).
#   2. `svc power stayon usb` and `screen_off_timeout` 30 min: the screen stays on while the
#      phone is on USB, for the whole run.
#   3. `input keyevent KEYCODE_WAKEUP`, then `wm dismiss-keyguard` and KEYCODE_MENU: the test
#      phones have no PIN, so this removes the swipe lock screen.
#   4. Checks: `dumpsys power` says `mWakefulness=Awake`, and the keyguard does not show
#      (`dumpsys window`: `isKeyguardShowing=false` / `mKeyguardShowing=false`, or the focus is
#      not the lock screen). Two tries.
#
# Exit 0 = the phone is awake and unlocked. Exit 1 = it is not (a PIN lock, a dead screen):
# the train records the block as NOT RUN — "the phone did not wake", not as a FAIL of the app.
# Exit 2 = usage error, or no such device.

set -uo pipefail

serial=""
mode="wake"
for a in "$@"; do
  case "$a" in
    --serial=*) serial="${a#--serial=}" ;;
    --check) mode="check" ;;
    --restore) mode="restore" ;;
    -h | --help)
      sed -n '2,32p' "$0"
      exit 0
      ;;
    *)
      echo "android-wake: unknown option '$a'" >&2
      exit 2
      ;;
  esac
done
serial="${serial:-${ANDROID_SERIAL:-}}"
[ -n "$serial" ] || {
  echo "android-wake: give --serial=<serial>" >&2
  exit 2
}
command -v adb >/dev/null 2>&1 || {
  echo "android-wake: adb is not on PATH" >&2
  exit 2
}
[ "$(adb -s "$serial" get-state 2>/dev/null)" = "device" ] || {
  echo "android-wake: device $serial is not attached" >&2
  exit 2
}

sh_() { adb -s "$serial" shell "$@" 2>/dev/null | tr -d '\r'; }
state_dir="${TMPDIR:-/tmp}"
state_file="${state_dir%/}/qariah-android-wake-$serial.env"

# Read the whole dump first, then grep a here-string: `grep -q` at the end of a pipe exits
# at the first match, and with pipefail the SIGPIPE of the writer fails the check.
awake() {
  local p
  p="$(sh_ dumpsys power)"
  grep -q 'mWakefulness=Awake' <<<"$p"
}
locked() {
  local w
  w="$(sh_ dumpsys window)"
  if grep -qE '(isKeyguardShowing|mKeyguardShowing|KeyguardShowing)=true' <<<"$w"; then
    return 0
  fi
  if grep -qE '(isKeyguardShowing|mKeyguardShowing|KeyguardShowing)=false' <<<"$w"; then
    return 1
  fi
  # No keyguard field on this build: the lock screen has the focus when it shows.
  grep -E 'mCurrentFocus=' <<<"$w" | grep -qiE 'keyguard|NotificationShade|StatusBar'
}
report() {
  local a l
  awake && a="awake" || a="ASLEEP"
  locked && l="LOCKED" || l="unlocked"
  echo "android-wake: $serial $a, $l, stayon=$(sh_ settings get global stay_on_while_plugged_in), screen_off_timeout=$(sh_ settings get system screen_off_timeout)"
  [ "$a" = "awake" ] && [ "$l" = "unlocked" ]
}

case "$mode" in
  check)
    report
    exit $?
    ;;
  restore)
    if [ -f "$state_file" ]; then
      # shellcheck disable=SC1090
      . "$state_file"
      sh_ settings put global stay_on_while_plugged_in "${STAYON:-0}" >/dev/null
      sh_ settings put system screen_off_timeout "${TIMEOUT:-30000}" >/dev/null
      rm -f "$state_file"
      echo "android-wake: $serial restored stayon=${STAYON:-0} screen_off_timeout=${TIMEOUT:-30000}"
    else
      echo "android-wake: $serial has no saved settings (nothing to restore)"
    fi
    exit 0
    ;;
esac

if [ ! -f "$state_file" ]; then
  printf 'STAYON=%s\nTIMEOUT=%s\n' \
    "$(sh_ settings get global stay_on_while_plugged_in)" \
    "$(sh_ settings get system screen_off_timeout)" >"$state_file"
fi
sh_ svc power stayon usb >/dev/null
sh_ settings put system screen_off_timeout 1800000 >/dev/null

for try in 1 2; do
  sh_ input keyevent KEYCODE_WAKEUP >/dev/null
  sleep 1
  sh_ wm dismiss-keyguard >/dev/null
  sleep 1
  locked && sh_ input keyevent KEYCODE_MENU >/dev/null && sleep 1
  if report; then
    exit 0
  fi
  echo "android-wake: try $try did not wake and unlock $serial" >&2
done
exit 1
