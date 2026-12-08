#!/usr/bin/env bash
# @ai
# scripts/android-evidence-install.sh
# -----------------------------------
# Record the Qariah build that is installed on an Android device, in the
# evidence directory of a run. Run it after you install the APK and before
# the flows run. Without this file, a stale install can look like a PASS
# (issue #832): the Maestro XML and the dumpsys logs carry no build number.
#
# Usage:
#   scripts/android-evidence-install.sh --serial=<serial> --device=<slug> --dir=<evidence dir> [--change-set=<N>]
#
#   --serial  the adb serial (Pixel 3: 8BNX1CU9Z, Galaxy A10s: R9AR20A7FPJ,
#             the emulator qariah_pixel_7: emulator-5554).
#   --device  the slug in the evidence file names: pixel3, a10s, emulator.
#             A change set of the train puts its slug in the name too
#             (cs1210-android-pixel3-…): see "Change sets" below.
#   --dir     the evidence directory, for example
#             "${QARIAH_RELEASES_DIR:-$HOME/qariah-releases}/evidence/auto-<date>".
#   --change-set  the PR number of a change set of the train (#1498). The
#             script then writes <dir>/android-<device>-cs<N>-install.txt and
#             never the plain file of the head.
#
# It writes <dir>/android-<device>-install.txt (with --change-set:
# android-<device>-cs<N>-install.txt):
#   the serial, the model, the UTC time, and the versionCode/versionName lines
#   of `dumpsys package com.qariah.app`.
# `node scripts/release-audit.mjs sample --kind=artifacts` prints this file for
# each Android claim.
#
# A PR evidence run on the emulator (evidence/pr-<n>-emulator/, #1439) runs this
# script too, with --serial=emulator-5554 --device=emulator. Its claims use the
# device name "android-emulator qariah_pixel_7"; the Auditor reads
# android-emulator-install.txt for them.
#
# Change sets: the Auditor reads the install file of a change set before the
# plain file of the head (#1394, #1440). For an artifact
# cs<N>-android-<slug>-… it reads cs<N>-android-<slug>-install.txt; for
# android-<slug>-cs<N>-… it reads android-<slug>-cs<N>-install.txt; for an
# artifact in a sub-directory (train-<date>/cs-<N>/) it reads the install file
# in that sub-directory. Run a change set with --change-set=<N>, or give it
# its own --dir. Never write the plain file in a change-set step, and never
# copy it to the cs<N> name: the plain file is the proof of the head build.
# On train 2026-12-05 the change-set step of #1210 wrote the plain file too,
# so the head claims of 5368 named build 5373 (audit 5461 F1, #1498).
# A batch of the train (owner, 2026-12-05, "batch A") writes its evidence in
# <evidence dir>/batch/ (then batch-2/) with --dir set to it, and names its
# artifacts batch-android-<slug>-…: the Auditor reads
# batch-android-<slug>-install.txt first, then the plain file in that directory.
#
# Exit 0 = written. Exit 1 = the app is not installed, or adb failed.
# Exit 2 = usage error.

set -uo pipefail

PKG=com.qariah.app
SERIAL="" DEVICE="" DIR="" CHANGE_SET=""
for a in "$@"; do
  case "$a" in
    --serial=*) SERIAL="${a#--serial=}" ;;
    --device=*) DEVICE="${a#--device=}" ;;
    --dir=*) DIR="${a#--dir=}" ;;
    --change-set=*) CHANGE_SET="${a#--change-set=}" ;;
    *) echo "❌ unknown argument: $a" >&2; exit 2 ;;
  esac
done
if [ -z "$SERIAL" ] || [ -z "$DEVICE" ] || [ -z "$DIR" ]; then
  echo "usage: $0 --serial=<serial> --device=<slug> --dir=<evidence dir> [--change-set=<N>]" >&2
  exit 2
fi
if ! printf %s "$DEVICE" | grep -Eq '^[a-z0-9]+$'; then
  echo "❌ --device must be a lower-case slug such as pixel3 or a10s" >&2
  exit 2
fi

if [ -n "$CHANGE_SET" ] && ! printf %s "$CHANGE_SET" | grep -Eq '^[0-9]+$'; then
  echo "❌ --change-set must be a PR number such as 1210" >&2
  exit 2
fi

mkdir -p "$DIR" || exit 1
if [ -n "$CHANGE_SET" ]; then
  OUT="$DIR/android-$DEVICE-cs$CHANGE_SET-install.txt"
else
  OUT="$DIR/android-$DEVICE-install.txt"
fi

VERSIONS="$(adb -s "$SERIAL" shell dumpsys package "$PKG" | grep -E 'versionCode|versionName')"
if [ -z "$VERSIONS" ]; then
  echo "❌ $PKG is not installed on $SERIAL, or adb failed. Nothing written." >&2
  exit 1
fi
MODEL="$(adb -s "$SERIAL" shell getprop ro.product.model | tr -d '\r')"

{
  echo "package: $PKG"
  echo "serial: $SERIAL"
  echo "model: $MODEL"
  echo "recorded: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '%s\n' "$VERSIONS" | tr -d '\r'
} > "$OUT" || exit 1

echo "✓ $OUT"
cat "$OUT"
