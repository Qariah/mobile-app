#!/usr/bin/env bash
# @ai
#
# scripts/ios-upload-ipa.sh — upload ONE public-beta IPA that already exists to App Store
# Connect. It builds nothing.
#
#   bash scripts/ios-upload-ipa.sh --public-beta <absolute path of the .ipa> [--dry-run]
#
# Build once (owner, 2026-12-08, D4 A; artifact
# https://claude.ai/artifact/7DoQorKWy9dt6ckhRfZcMe): the Release Auditor builds the public-beta
# IPA at Gate 2b and writes its sha256 in the READY comment. The Promoter uploads that exact
# file with this script. The publish guard admits it only in the plain form above, from the
# main checkout, for the started publish, and only when the path and the sha256 of the file
# equal the READY comment (`owner-reply.mjs promotion verify --artifact=<path>`).
#
# The checks before the upload:
#   - the file exists, ends with -public-beta.ipa, and is under ~/qariah-releases/
#     (QARIAH_RELEASES_DIR, as the archive scripts use);
#   - when plutil is there (macOS): the bundle id is com.qariah.app and the display name is
#     "Qariah PB" (the public-beta variant of scripts/qariah-ios-archive.sh).
# The upload is `xcrun altool --upload-app`, with the App Store Connect key of the environment
# or .env.local (scripts/lib/env.sh), as scripts/ios-archive.sh uploads. Inside the Claude Code
# sandbox altool cannot run, so there scripts/testflight-upload.mjs sends the file (#1643). The script never
# prints a key value. --dry-run runs every check and prints the upload command, and uploads
# nothing.
#
# Exit 0 = uploaded (or a dry run passed), 1 = a check or the upload failed, 2 = usage error.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

usage() {
  echo "usage: bash scripts/ios-upload-ipa.sh --public-beta <absolute path of the .ipa> [--dry-run]" >&2
  exit 2
}

VARIANT=""
IPA=""
DRY=false
for a in "$@"; do
  case "$a" in
    --public-beta) VARIANT=public-beta ;;
    --dry-run) DRY=true ;;
    -*) usage ;;
    *) [ -z "$IPA" ] || usage; IPA="$a" ;;
  esac
done
[ "$VARIANT" = public-beta ] || usage
[ -n "$IPA" ] || usage
case "$IPA" in
  /*) ;;
  *) echo "❌ the path must be absolute: $IPA" >&2; exit 2 ;;
esac

fail() { echo "❌ $1" >&2; exit 1; }

[ -f "$IPA" ] || fail "no file $IPA"
case "$IPA" in
  *-public-beta.ipa) ;;
  *) fail "$IPA is not a public-beta IPA (the name ends with -public-beta.ipa)" ;;
esac
RELEASES_DIR="${QARIAH_RELEASES_DIR:-$HOME/qariah-releases}"
[ -d "$RELEASES_DIR" ] || fail "no directory $RELEASES_DIR"
REL_REAL="$(cd "$RELEASES_DIR" && pwd -P)"
IPA_REAL="$(cd "$(dirname "$IPA")" && pwd -P)/$(basename "$IPA")"
case "$IPA_REAL" in
  "$REL_REAL"/*) ;;
  *) fail "$IPA_REAL is not under $REL_REAL" ;;
esac

# The identity of the IPA (macOS only: plutil reads the binary plist).
if command -v plutil >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
  PLIST_JSON="$(unzip -p "$IPA_REAL" 'Payload/*.app/Info.plist' | plutil -convert json -o - -- - 2>/dev/null)" \
    || fail "cannot read Payload/*.app/Info.plist of $IPA_REAL"
  BUNDLE_ID="$(printf '%s' "$PLIST_JSON" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("CFBundleIdentifier",""))')"
  DISPLAY="$(printf '%s' "$PLIST_JSON" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("CFBundleDisplayName") or d.get("CFBundleName",""))')"
  [ "$BUNDLE_ID" = com.qariah.app ] || fail "the bundle id is $BUNDLE_ID, not com.qariah.app"
  [ "$DISPLAY" = "Qariah PB" ] || fail "the display name is $DISPLAY, not Qariah PB"
  echo "✓ $IPA_REAL: com.qariah.app, Qariah PB"
else
  echo "⚠ plutil or unzip is not there: the bundle id and the display name are not checked"
fi

if [ "$DRY" = true ]; then
  echo "[dry-run] would run: xcrun altool --upload-app --type ios --file $IPA_REAL --apiKey <key id> --apiIssuer <issuer id>"
  exit 0
fi

# shellcheck source=lib/env.sh
. "$REPO_ROOT/scripts/lib/env.sh"
qariah_load_env
[ -n "${APP_STORE_CONNECT_API_KEY_ID:-}" ] && [ -n "${APP_STORE_CONNECT_ISSUER_ID:-}" ] \
  || fail "APP_STORE_CONNECT_API_KEY_ID or APP_STORE_CONNECT_ISSUER_ID is not set (environment or .env.local)"

# altool cannot run in the Claude Code sandbox: there the upload goes through the API (#1643).
# shellcheck source=lib/sandbox.sh
. "$REPO_ROOT/scripts/lib/sandbox.sh"
qariah_sandbox_setup

echo "🚀 Upload of $IPA_REAL to App Store Connect"
if [ "${QARIAH_IOS_UPLOADER:-altool}" = api ]; then
  node "$REPO_ROOT/scripts/testflight-upload.mjs" "$IPA_REAL"
else
  xcrun altool --upload-app \
    --type ios \
    --file "$IPA_REAL" \
    --apiKey "$APP_STORE_CONNECT_API_KEY_ID" \
    --apiIssuer "$APP_STORE_CONNECT_ISSUER_ID"
fi
echo "✓ uploaded $IPA_REAL"
