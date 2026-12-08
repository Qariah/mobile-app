#!/usr/bin/env bash
# @ai
# scripts/ipad-sim-case.sh — run an iPad catalog case on the iPad simulator with Maestro.
#
# Owner, 2026-12-04: "use an iPad simulator for iPad cases". Maestro 2.6.1 drives the iOS
# simulator on Xcode 27.2 (`maestro hierarchy` and a flow on the iPad Pro 11-inch (M5),
# iOS 27.2, 2026-12-04). TECH_DEBT #407 ("no UI driver starts on an iOS simulator") was true
# for Xcode 26.6 only.
#
# Usage:
#   bash scripts/ipad-sim-case.sh <CASE-ID> --app=<Release simulator Qariah.app> --out=<dir>
#        [--udid=<iPad simulator udid>]
#
# Cases: ROT-04 (.maestro/flows/ipad/rot-04-page-after-rotation.yaml).
# Build the app as a Release simulator build, signed CODE_SIGN_STYLE=Manual
# CODE_SIGN_IDENTITY=- (docs/operations/standing-rules/verification-testing.md), with
# EXPO_PUBLIC_SENTRY_DSN= and EXPO_PUBLIC_POSTHOG_API_KEY= (no telemetry).
# The default simulator is the first available "iPad Pro 11-inch (M5)" on the newest iOS.
# The script boots it when it is off, and shuts it down at the end only when it booted it.
#
# Exit 0 = PASS. Exit 1 = FAIL. Exit 2 = usage error, no simulator, or no app.

set -uo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
case_id=""
app=""
out=""
udid=""
for a in "$@"; do
  case "$a" in
    --app=*) app="${a#--app=}" ;;
    --out=*) out="${a#--out=}" ;;
    --udid=*) udid="${a#--udid=}" ;;
    -h | --help)
      sed -n '2,22p' "$0"
      exit 0
      ;;
    -*)
      echo "ipad-sim-case: unknown option '$a'" >&2
      exit 2
      ;;
    *) case_id="$a" ;;
  esac
done
case "$case_id" in
  ROT-04) flow="$ROOT/.maestro/flows/ipad/rot-04-page-after-rotation.yaml" ;;
  *)
    echo "ipad-sim-case: no iPad flow for '$case_id' (ROT-04)" >&2
    exit 2
    ;;
esac
[ -d "$app" ] || {
  echo "ipad-sim-case: give --app=<Release simulator Qariah.app>" >&2
  exit 2
}
[ -n "$out" ] || {
  echo "ipad-sim-case: give --out=<dir>" >&2
  exit 2
}
mkdir -p "$out" || exit 2

if [ -z "$udid" ]; then
  udid="$(xcrun simctl list devices available -j | node -e '
    const d = JSON.parse(require("fs").readFileSync(0, "utf8")).devices;
    const rows = Object.entries(d)
      .filter(([rt]) => /iOS/.test(rt))
      .sort(([a], [b]) => b.localeCompare(a, undefined, {numeric: true}));
    for (const [, list] of rows) {
      const hit = list.find(x => x.name === "iPad Pro 11-inch (M5)");
      if (hit) { process.stdout.write(hit.udid); break; }
    }')"
fi
[ -n "$udid" ] || {
  echo "ipad-sim-case: no iPad Pro 11-inch (M5) simulator" >&2
  exit 2
}

booted_here=""
if ! xcrun simctl list devices | grep -q "$udid) (Booted)"; then
  xcrun simctl boot "$udid" || exit 2
  booted_here=1
fi
xcrun simctl bootstatus "$udid" -b >/dev/null 2>&1
finish() {
  [ -n "$booted_here" ] && xcrun simctl shutdown "$udid" >/dev/null 2>&1
}
trap finish EXIT

xcrun simctl install "$udid" "$app" || exit 2
echo "ipad-sim-case: $case_id on $udid; app $(defaults read "$app/Info" CFBundleShortVersionString 2>/dev/null) ($(defaults read "$app/Info" CFBundleVersion 2>/dev/null))"
(
  cd "$ROOT/.maestro" || exit 2
  maestro --device "$udid" test --debug-output="$out/debug" "$flow"
) >"$out/maestro.log" 2>&1
rc=$?
xcrun simctl io "$udid" screenshot "$out/end.png" >/dev/null 2>&1
if [ "$rc" -eq 0 ]; then
  echo "ipad-sim-case: PASS $case_id"
  exit 0
fi
echo "ipad-sim-case: FAIL $case_id (maestro exit $rc); log $out/maestro.log" >&2
tail -15 "$out/maestro.log" >&2
exit 1
