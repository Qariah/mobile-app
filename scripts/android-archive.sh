#!/bin/bash

# Android Release Archive Script
# Usage: ./scripts/android-archive.sh [--bundle] [--clean]
#
# Builds a signed Android Release APK (and optionally an AAB for the Play
# Store). Mirrors scripts/ios-archive.sh's self-sufficiency pattern so that
# a release build "just works" from a clean checkout without the caller
# having to remember to source .env.local or export SENTRY_ALLOW_FAILURE.
#
# Why this wrapper exists — `cd android && ./gradlew assembleRelease` fails
# twice on a bare invocation:
#   1. The Sentry source-map upload task (createBundleReleaseJsAndAssets_
#      SentryUpload_*) errors on any transient network failure unless
#      SENTRY_ALLOW_FAILURE=true is exported.
#   2. :app:packageRelease aborts with "SigningConfig 'release' is missing
#      required property 'storePassword'" — the keystore passwords
#      (QARIAH_UPLOAD_STORE_PASSWORD / _KEY_PASSWORD / _KEY_ALIAS) live in
#      .env.local (gitignored) and android/app/build.gradle's
#      signingConfigs.release reads them via System.getenv(...).
#      QARIAH_UPLOAD_STORE_FILE itself is a project property in
#      ~/.gradle/gradle.properties.
#
# The script also copies the widget fonts (scripts/sync-widget-fonts.js) before
# Gradle, and fails when the APK or the AAB lacks them (scripts/check-widget-fonts.mjs).
# It deletes the failed build. Git ignores the font copies, so a fresh checkout
# has none (Sprint 51). SKIP_WIDGET_FONT_CHECK=1 turns the check off (a WARNING).
#
# Before the build, it applies patches/ to node_modules (scripts/apply-patches.sh)
# and stops when a patch does not apply (TECH_DEBT #401).
#
# Branch-driven QF environment (mirrors scripts/ios-archive.sh):
#   - On `qariah-main` → QF production (EXPO_PUBLIC_QF_* sourced from
#     .env.local's QF_PROD_*). This is the build that represents the
#     shipping app.
#   - On any other branch / detached HEAD → QF prelive (the .env.local
#     default). Testers' data lives in QF's staging instance.
#   - `--prod` / `--prelive` override the auto-detection explicitly.
# NOTE: Android's applicationId is always `com.qariah.app` regardless of
# branch — there is no `.beta` bundle-id variant on Android (unlike iOS).
# Branch only switches the QF backend the JS bundle is baked against.
#
# Flags:
#   --bundle    also build the Play Store AAB (./gradlew bundleRelease)
#   --clean     run ./gradlew clean before the release build
#   --prod      force QF production env
#   --prelive   force QF prelive env
#   --lab       telemetry off: empty EXPO_PUBLIC_SENTRY_DSN and
#               EXPO_PUBLIC_POSTHOG_API_KEY, no Sentry source-map upload.
#               For a physical lab phone whose model real users also own
#               (the Samsung A10s, SM-A107F), so lab runs never count as
#               users (TECH_DEBT #222). The archive gets a "-lab" suffix.
#               A store candidate keeps its telemetry: lab-exclusion.mjs
#               drops SM-A107F by name for those runs (#854).
#               Not with --bundle or --upload: a store build keeps telemetry.
#               EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW=1 in the environment adds the
#               UX preview (config/qariahLabUxPreview.ts), and
#               EXPO_PUBLIC_QARIAH_LAB_LANGUAGE=ar fixes the app language (#1479).
#               Every build without --lab sets both variables empty.
#   --internal-beta  mark the build as an internal beta (#1839): it sets
#               EXPO_PUBLIC_QARIAH_INTERNAL_BETA=1, so the features that soak
#               in the internal beta (config/qariahInternalBeta.ts, Goals) are
#               on. The nightly build passes it for the Play internal track.
#               Not with --prod or --upload=alpha|beta: those builds can reach
#               real users. --upload=internal implies it. Every other build sets
#               the variable empty. The archived files get an "-internal" suffix,
#               and android-upload-play.sh sends such an AAB to the internal track only.
#
# Output:
#   APK → android/app/build/outputs/apk/release/app-release.apk
#   AAB → android/app/build/outputs/bundle/release/app-release.aab  (--bundle)

set -e
set -o pipefail

# CWD-independent anchor — resolve the repo root from this script's location
# so the script works whether invoked from the repo root, a subdir, or via
# an absolute path. Mirrors ios-archive.sh's SCRIPT_DIR pattern.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Refuse to run from a shell whose cwd is inside a DIFFERENT git checkout
# (2026-09-27). An Android AAB build for one worktree, started from the main
# checkout, derived the main checkout's commit count and wrote versionCode
# 2428 / versionName 3.2.2 where 2027 / 3.2.1 was correct. generate-version.js
# now runs git with `-C <its own repo>`, so the number no longer depends on
# cwd; this guard stops the operator confusion that caused the mix-up. A cwd
# outside any git checkout is allowed, because no other tree can be meant.
SCRIPT_REPO_TOP="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
CWD_REPO_TOP="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -n "$CWD_REPO_TOP" ] && [ "$CWD_REPO_TOP" != "$SCRIPT_REPO_TOP" ]; then
    echo "FATAL: the shell is in a different checkout from this script." >&2
    echo "  cwd checkout:    $CWD_REPO_TOP" >&2
    echo "  script checkout: $SCRIPT_REPO_TOP" >&2
    echo "  Run it from the checkout you want to build:" >&2
    echo "    cd \"$SCRIPT_REPO_TOP\" && bash scripts/$(basename "${BASH_SOURCE[0]}") ..." >&2
    exit 1
fi

# Don't fail the build when Sentry source-map upload hits a transient
# network error (DNS, SSL_read, etc). Symbolication is best-effort; a
# flaky upload should not block a release build. Same guard as ios-archive.sh.
export SENTRY_ALLOW_FAILURE=true

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Parse arguments
BUNDLE=false
CLEAN=false
PROD_OVERRIDE=false
PRELIVE_OVERRIDE=false
LAB=false
INTERNAL_BETA=false
UPLOAD_TRACK=""
for arg in "$@"; do
    case $arg in
        --bundle)
            BUNDLE=true
            ;;
        --clean)
            CLEAN=true
            ;;
        --prod)
            PROD_OVERRIDE=true
            ;;
        --prelive)
            PRELIVE_OVERRIDE=true
            ;;
        --lab)
            LAB=true
            ;;
        --internal-beta)
            INTERNAL_BETA=true
            ;;
        --upload=*)
            # Auto-invoke scripts/android-upload-play.sh after a successful
            # build. Implies --bundle (Play Console only accepts AABs).
            UPLOAD_TRACK="${arg#*=}"
            BUNDLE=true
            ;;
        *)
            echo -e "${RED}❌ Unknown argument: $arg${NC}"
            echo "Usage: ./scripts/android-archive.sh [--bundle] [--clean] [--prod|--prelive] [--lab] [--internal-beta] [--upload=<internal|alpha|beta>]"
            exit 1
            ;;
    esac
done

if [ -n "$UPLOAD_TRACK" ]; then
    case "$UPLOAD_TRACK" in
        internal|alpha|beta) ;;
        production)
            # The uploader refuses production without an explicit --status, and
            # this script cannot pass one. Refuse here, before a long build.
            echo -e "${RED}❌ --upload=production is not supported: a production upload needs an explicit rollout status.${NC}"
            echo -e "${RED}   Build against the production backend, then upload:${NC}"
            echo -e "${RED}   ./scripts/android-archive.sh --bundle --prod${NC}"
            echo -e "${RED}   ./scripts/android-upload-play.sh --track=production --status=draft${NC}"
            echo -e "${RED}   (or --status=inProgress --user-fraction=0.01 for a staged rollout).${NC}"
            echo -e "${RED}   Without --prod, a branch other than qariah-main builds against QF prelive.${NC}"
            exit 1
            ;;
        *)
            echo -e "${RED}❌ --upload track must be one of: internal | alpha | beta (got: $UPLOAD_TRACK)${NC}"
            exit 1
            ;;
    esac
fi

if [ "$PROD_OVERRIDE" = true ] && [ "$PRELIVE_OVERRIDE" = true ]; then
    echo -e "${RED}❌ --prod and --prelive are mutually exclusive.${NC}"
    exit 1
fi

# @ai Qariah (#1839): an AAB for the internal track is an internal beta. An internal-beta
# build must not be one that can reach real users: --prod is the public-beta and
# production shape; alpha and beta are open tracks.
[ "$UPLOAD_TRACK" = internal ] && INTERNAL_BETA=true
if [ "$INTERNAL_BETA" = true ]; then
    if [ "$PROD_OVERRIDE" = true ]; then
        echo -e "${RED}❌ --internal-beta and --prod are mutually exclusive: a --prod build is a public-beta or production build.${NC}"
        exit 1
    fi
    case "$UPLOAD_TRACK" in
        alpha|beta)
            echo -e "${RED}❌ --internal-beta cannot upload to the $UPLOAD_TRACK track. Use --upload=internal, or no upload.${NC}"
            exit 1
            ;;
    esac
fi

if [ "$LAB" = true ] && [ "$BUNDLE" = true ]; then
    echo -e "${RED}❌ --lab builds a sideload APK only. A store build (--bundle / --upload) keeps telemetry.${NC}"
    exit 1
fi

# Branch-driven QF environment selection. qariah-main is the protected
# production branch — building from there bakes the JS bundle against QF
# production. Anywhere else → prelive. Explicit flags override.
CURRENT_BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
QF_PROD=false
if [ "$PROD_OVERRIDE" = true ]; then
    QF_PROD=true
    QF_REASON="explicit --prod override"
elif [ "$PRELIVE_OVERRIDE" = true ]; then
    QF_REASON="explicit --prelive override"
elif [ "$CURRENT_BRANCH" = "qariah-main" ]; then
    QF_PROD=true
    QF_REASON="auto-detect: on qariah-main → QF production"
else
    QF_REASON="auto-detect: branch '$CURRENT_BRANCH' is not qariah-main → QF prelive"
fi

# @ai Qariah (#1763): the internal-beta AAB gets its own Play version code. Play keeps one file
# for each code, and the release audit builds the public-beta AAB of the same commit. The
# public beta keeps the number of the commit; the internal AAB takes the next one on a head of
# qariah-main (the rule: scripts/lib/play-version-code.mjs). An AAB is internal when it has QF
# prelive, or when --internal-beta marks it (#1839). A caller's BUILD_NUMBER wins.
INTERNAL_CODE=""
if [ "$BUNDLE" = true ] && [ -z "${BUILD_NUMBER:-}" ] &&
    { [ "$QF_PROD" = false ] || [ "${INTERNAL_BETA:-false}" = true ]; }; then
    if ! INTERNAL_CODE="$(node "$SCRIPT_DIR/play-version-code.mjs" internal)"; then
        echo -e "${RED}❌ Cannot derive the version code of the internal AAB (see above). No build ran.${NC}"
        exit 1
    fi
fi

echo -e "${YELLOW}🤖 Android Release Archive Script${NC}"
echo "===================================="
echo -e "  Branch:    ${GREEN}$CURRENT_BRANCH${NC}"

# Apply patches/ to node_modules before the build (TECH_DEBT #401). A
# node_modules from an older install can lack a new or changed patch, and the
# build then ships the old native code with no error. Stop when one fails.
echo -e "\n${YELLOW}🩹 Checking patches/ against node_modules...${NC}"
if ! bash "$SCRIPT_DIR/apply-patches.sh" "$REPO_ROOT"; then
    echo -e "${RED}❌ patch-package failed (see above). No build ran.${NC}"
    exit 1
fi

# Pin Java 21 — Gradle + AGP in this project require Java 21 (NOT 25).
# Mirrors package.json's "android" script. qariah_java_21 (scripts/lib/sandbox.sh) asks
# java_home first; inside the Claude Code sandbox java_home finds nothing, so it then takes
# a JAVA_HOME that is a Java 21, or a JDK 21 in the standard folders (#1643). No Java 21:
# the build stops, which is the correct behavior.
# shellcheck source=lib/sandbox.sh
. "$REPO_ROOT/scripts/lib/sandbox.sh"
if JAVA_HOME_21="$(qariah_java_21)"; then
    export JAVA_HOME="$JAVA_HOME_21"
    export PATH="$JAVA_HOME/bin:$PATH"
    echo -e "  Java:      ${GREEN}$JAVA_HOME${NC}"
else
    echo -e "${RED}❌ Java 21 not found. Install it (e.g. 'brew install --cask temurin@21').${NC}"
    exit 1
fi
# The proxy of the sandbox for Gradle and Node. No sandbox: no change.
qariah_sandbox_setup

# Load the settings so signingConfigs.release can read the keystore passwords
# via System.getenv(...). The one loader exports each name: a value in the
# environment wins, else .env.local of this checkout, else of the main
# checkout (scripts/lib/env.sh).
# shellcheck source=lib/env.sh
. "$REPO_ROOT/scripts/lib/env.sh"
qariah_load_env
echo -e "  Env:       ${GREEN}the environment + ${QARIAH_ENV_READ:-no .env.local}${NC}"

# Pre-flight: the release keystore must be reachable. QARIAH_UPLOAD_STORE_FILE
# is a project property in ~/.gradle/gradle.properties; if it's unset or the
# file is missing, build.gradle silently falls back to debug signing — which
# produces an APK that can't be uploaded to the Play Store. Fail loud instead.
GRADLE_PROPS="$HOME/.gradle/gradle.properties"
STORE_FILE="$(grep -E '^QARIAH_UPLOAD_STORE_FILE=' "$GRADLE_PROPS" 2>/dev/null | head -1 | cut -d= -f2-)"
if [ -z "$STORE_FILE" ]; then
    echo -e "${RED}❌ QARIAH_UPLOAD_STORE_FILE not set in $GRADLE_PROPS.${NC}"
    echo -e "${RED}   Release build would fall back to debug signing.${NC}"
    exit 1
fi
if [ ! -f "$STORE_FILE" ]; then
    echo -e "${RED}❌ Release keystore not found at: $STORE_FILE${NC}"
    exit 1
fi
echo -e "  Keystore:  ${GREEN}$STORE_FILE${NC}"

if [ -z "${QARIAH_UPLOAD_STORE_PASSWORD:-}" ] || [ -z "${QARIAH_UPLOAD_KEY_PASSWORD:-}" ]; then
    echo -e "${RED}❌ QARIAH_UPLOAD_STORE_PASSWORD / _KEY_PASSWORD not found in the environment or .env.local.${NC}"
    _main="$(git -C "$REPO_ROOT" worktree list --porcelain | awk '/^worktree /{print $2; exit}')"
    echo -e "${RED}   Run it through ~/.claude/bin/qariah-run -C \"$REPO_ROOT\" (the 1Password vault), or restore the main checkout's file:${NC}"
    echo -e "${RED}   node scripts/env-drift.mjs --restore=${_main:-$REPO_ROOT}/.env.local${NC}"
    exit 1
fi

# QF environment switching. .env.local seeds the prelive client as the
# default; a prod build swaps in QF_PROD_* before the Gradle build so the
# release JS bundle (createBundleReleaseJsAndAssets) is baked against QF
# production. Metro reads EXPO_PUBLIC_* from this process's env at bundle
# time, so exporting before ./gradlew is enough — no .env.local rewrite.
if [ "$QF_PROD" = true ]; then
    if [ -n "$QF_PROD_CLIENT_ID" ] && [ -n "$QF_PROD_SECRET" ]; then
        export EXPO_PUBLIC_QF_ENV=production
        export EXPO_PUBLIC_QF_CLIENT_ID="$QF_PROD_CLIENT_ID"
        export EXPO_PUBLIC_QF_CLIENT_SECRET="$QF_PROD_SECRET"
        echo -e "  QF env:    ${GREEN}production${NC} (client ${EXPO_PUBLIC_QF_CLIENT_ID})"
        echo -e "             ${YELLOW}$QF_REASON${NC}"
    else
        echo -e "${RED}❌ Prod build requires QF_PROD_CLIENT_ID + QF_PROD_SECRET in .env.local.${NC}"
        exit 1
    fi
else
    echo -e "  QF env:    ${YELLOW}prelive${NC} (client ${EXPO_PUBLIC_QF_CLIENT_ID:-<unset>}) — staging data, not production"
    echo -e "             ${YELLOW}$QF_REASON${NC}"
fi

# Lab build: clear the telemetry keys AFTER .env.local is sourced, because
# `set -a; source` above overwrites any value the caller's shell set. Metro
# reads the empty values at bundle time, so Sentry and PostHog stay off.
if [ "$LAB" = true ]; then
    export EXPO_PUBLIC_SENTRY_DSN=
    export EXPO_PUBLIC_POSTHOG_API_KEY=
    export SENTRY_DISABLE_AUTO_UPLOAD=true
    # BuildConfig.QARIAH_LAB: the launch extra qariah_lab_nonblocking_splash
    # picks the splash arm (control/treatment) for an A/B in one build.
    # Without the extra, the build behaves as production.
    export ORG_GRADLE_PROJECT_qariahLab=true
    echo -e "  Telemetry: ${YELLOW}OFF (--lab)${NC} — no Sentry, no PostHog, no source-map upload; splash A/B extra on"
    if [ "${EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW:-}" = "1" ]; then
        echo -e "  UX preview: ${YELLOW}ON${NC} — update card (EXPO_PUBLIC_APP_UPDATE_TEST_BUILD=${EXPO_PUBLIC_APP_UPDATE_TEST_BUILD:-<unset>}), update pages, Follow Along row from 1 qariah"
        # @ai Qariah (#1479): the lab language switch (config/qariahLabUxPreview.ts).
        echo -e "  Lab language: ${YELLOW}${EXPO_PUBLIC_QARIAH_LAB_LANGUAGE:-<unset: the device language>}${NC}"
    fi
else
    # @ai Qariah (#1239): the lab UX preview switch is for a --lab APK only.
    # Set it empty (not unset: Expo would load it again from .env.local), so
    # a stray value in the shell or in .env.local never reaches a store build.
    if [ -n "${EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW:-}" ]; then
        echo -e "${YELLOW}⚠️  EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW is set, but this is not a --lab build. The build ignores it.${NC}"
    fi
    export EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW=
    # @ai Qariah (#1479): the lab language switch is for a --lab APK only too.
    export EXPO_PUBLIC_QARIAH_LAB_LANGUAGE=
    # @ai Qariah (#2168): the test switch of Goals (services/goals/goalsSwitch.ts) too.
    export EXPO_PUBLIC_QARIAH_LAB_GOALS=
fi

# @ai Qariah (#1839): the internal-beta build switch (config/qariahInternalBeta.ts).
# Set after .env.local is sourced. Without --internal-beta it is empty (not unset:
# Expo would load it again from .env.local), so a store build never gets it.
if [ "$INTERNAL_BETA" = true ]; then
    export EXPO_PUBLIC_QARIAH_INTERNAL_BETA=1
    echo -e "  Internal beta: ${YELLOW}ON${NC} (--internal-beta) — internal-beta features such as Goals are on"
else
    export EXPO_PUBLIC_QARIAH_INTERNAL_BETA=
    echo -e "  Internal beta: ${GREEN}OFF${NC} — internal-beta features such as Goals are off"
fi

# Assert version sync (app.config.js source-of-truth vs Info.plist +
# android/app/build.gradle) BEFORE the expensive build. --fix auto-patches
# the working tree on drift. Same step ios-archive.sh runs.
echo -e "\n${YELLOW}🔍 Verifying version sync (auto-fix on drift)...${NC}"
node "$SCRIPT_DIR/verify-version-sync.js" --fix || {
    echo -e "${RED}❌ Version sync patch failed — manual fix needed (see output above).${NC}"
    exit 1
}

# The internal AAB (#1763): stamp only the Android files with its code. The step above gave the
# iOS files the number of the commit, which the iOS archive of this tree needs. The export
# reaches Gradle and app.config.js, so the app shows the same number.
if [ -n "$INTERNAL_CODE" ]; then
    export BUILD_NUMBER="$INTERNAL_CODE"
    echo -e "  Play code: ${GREEN}$INTERNAL_CODE${NC} (the internal AAB; the public beta of this commit keeps its own number)"
    node "$SCRIPT_DIR/verify-version-sync.js" --platform=android --fix || {
        echo -e "${RED}❌ Version sync patch failed for the internal version code.${NC}"
        exit 1
    }
fi

# Bundled fallback catalog freshness. The app shows assets/data/catalog.json on
# a first launch with an empty cache; the ops console writes only the live R2
# catalog, so the bundle goes stale unless it is refreshed before a release.
# Warning only: an offline build still runs.
echo -e "\n${YELLOW}🔍 Checking the bundled catalog against the live catalog...${NC}"
if ! node "$SCRIPT_DIR/sync-bundled-catalog.mjs" --check; then
    echo -e "${YELLOW}⚠️  assets/data/catalog.json is not the live catalog, or the check could not run (see above).${NC}"
    echo -e "${YELLOW}   Before a release build: node scripts/sync-bundled-catalog.mjs --apply, then commit it.${NC}"
fi

# Ensure android/local.properties points at the Android SDK. Gradle needs
# this before any build; the file is gitignored, so fresh worktrees don't
# carry it. The bootstrap script is a no-op if the file already exists.
echo -e "\n${YELLOW}🔧 Ensuring android/local.properties...${NC}"
node "$SCRIPT_DIR/bootstrap-android-local-properties.js"
if [ ! -f "$REPO_ROOT/android/local.properties" ]; then
    echo -e "${RED}❌ android/local.properties still missing — set ANDROID_HOME and retry.${NC}"
    exit 1
fi

# Copy the widget fonts into the widget module (Sprint 51). Git ignores these
# copies, and only `npm run prebuild` made them before. A build without them
# has no Quran font in the Home Screen widgets (the builds 3490 and 3506).
echo -e "\n${YELLOW}🔤 Copying the widget fonts...${NC}"
node "$SCRIPT_DIR/sync-widget-fonts.js"

cd "$REPO_ROOT/android"

if [ "$CLEAN" = true ]; then
    echo -e "\n${YELLOW}🧹 Cleaning...${NC}"
    ./gradlew clean
fi

# Force the JS bundle to re-bake. Gradle up-to-date-checks the
# createBundleReleaseJsAndAssets task on JS *source files* only — it does
# NOT track EXPO_PUBLIC_* env vars. Without this, a QF-prod build can
# silently ship a stale prelive-baked bundle (or vice versa) left over
# from an earlier build, since the QF env switch above changes only env
# vars and not any file Gradle watches. Deleting the bundle output forces
# a fresh Metro bake against the QF env resolved above. Confirmed
# 2026-05-22 — a --prod build shipped a prelive-baked AAB without this.
echo -e "\n${YELLOW}♻️  Forcing JS bundle rebuild (QF env is not a Gradle input)...${NC}"
rm -rf app/build/generated/assets/react/release
rm -rf app/build/generated/sourcemaps/react/release

# Sprint 30 (B4) — trim the sideload APK to phone-only ABIs. The universal
# APK shipped all 4 ABIs (~128 MB of native libs); x86/x86_64 are emulator-only
# (~72 MB of pure dead weight on a sideload artifact). Real devices are
# arm64-v8a / armeabi-v7a. The Play AAB (bundleRelease below) is left untouched
# so Google still splits per-ABI for the store. Override with SIDELOAD_ARCHS.
SIDELOAD_ARCHS="${SIDELOAD_ARCHS:-armeabi-v7a,arm64-v8a}"
echo -e "\n${YELLOW}📦 Building Release APK (assembleRelease, ABIs=${SIDELOAD_ARCHS})...${NC}"
./gradlew assembleRelease -PreactNativeArchitectures="${SIDELOAD_ARCHS}"

APK_PATH="$REPO_ROOT/android/app/build/outputs/apk/release/app-release.apk"
if [ ! -f "$APK_PATH" ]; then
    echo -e "${RED}❌ Build succeeded but APK not found at $APK_PATH${NC}"
    exit 1
fi
echo -e "${GREEN}✅ Signed APK: $APK_PATH${NC}"

# Stop when the APK has no widget fonts. This runs before the durable archive
# copy and before the AAB build (Sprint 51). --root: this tree holds the widget
# module, so the APK must hold the widget assets too. The failed APK is deleted:
# android-upload-play.sh and a person who sideloads look at the default path.
if ! node "$SCRIPT_DIR/check-widget-fonts.mjs" --root "$REPO_ROOT" "$APK_PATH"; then
    rm -f "$APK_PATH"
    echo -e "${RED}❌ The APK has no widget fonts. Deleted $APK_PATH. Not archiving.${NC}"
    exit 1
fi

if [ "$BUNDLE" = true ]; then
    echo -e "\n${YELLOW}📦 Building Release AAB (bundleRelease)...${NC}"
    ./gradlew bundleRelease
    AAB_PATH="$REPO_ROOT/android/app/build/outputs/bundle/release/app-release.aab"
    if [ ! -f "$AAB_PATH" ]; then
        echo -e "${RED}❌ Bundle succeeded but AAB not found at $AAB_PATH${NC}"
        exit 1
    fi
    echo -e "${GREEN}✅ Signed AAB: $AAB_PATH${NC}"
    # Stop before the upload when the AAB has no widget fonts (Sprint 51). The
    # failed AAB is deleted, because a later run of only android-upload-play.sh
    # would take it from this default path.
    if ! node "$SCRIPT_DIR/check-widget-fonts.mjs" --root "$REPO_ROOT" "$AAB_PATH"; then
        rm -f "$AAB_PATH"
        echo -e "${RED}❌ The AAB has no widget fonts. Deleted $AAB_PATH. Not uploading.${NC}"
        exit 1
    fi
    # @ai Qariah (#1839): a mark file beside the tree's AAB says that it is an internal
    # beta. android-upload-play.sh takes this AAB by default, and it refuses to send a
    # marked AAB to any track but internal. Each build writes or removes the mark.
    if [ "$INTERNAL_BETA" = true ]; then
        echo "EXPO_PUBLIC_QARIAH_INTERNAL_BETA=1" > "$AAB_PATH.internal-beta"
    else
        rm -f -- "$AAB_PATH.internal-beta"
    fi
fi

# Sprint 34 (S34.4, TECH_DEBT #141) — durable archive of every release APK.
# The 2026-06-11 pre-B3 A/B was only possible because old APKs happened to
# survive in volatile /private/tmp; the 1305 diagnostic APK did NOT (it was
# purged), blocking the #139 tester repro. Copy each release APK to a stable,
# versioned location so a build is always recoverable for later A/B / tester /
# diagnostic use. Named versionName-versionCode-sha so a rebuild of the same
# commit overwrites rather than accumulates, and distinct commits at the same
# versionCode stay separable.
#
# The version pair is read from the BUILT APK, not from build.gradle. The
# comment here used to claim build.gradle was "what gradle actually baked";
# it isn't. build.gradle carries a committed literal that lags the number
# generate-version.js derives (`git rev-list --count HEAD` + VERSION_CODE_
# OFFSET), and a `BUILD_NUMBER=` override diverges from both. That produced
# `qariah-3.2.0-1705-5b7aead5.apk` containing versionCode 1716 — a filename
# matching neither the natural number (1717) nor the baked one. A misnamed
# archive is an upload hazard: these files are exactly what you reach for
# months later to sideload or promote, when nothing else remembers.
# aapt2 reads the binary manifest, so it cannot disagree with the artifact.
# Falls back to build.gradle only if aapt2 is unavailable.
# Non-fatal: a failed copy must never fail the build. Override dir with
# QARIAH_RELEASES_DIR.
RELEASES_DIR="${QARIAH_RELEASES_DIR:-$HOME/qariah-releases}"
ARCHIVE_AAPT2=$(ls "$HOME"/Library/Android/sdk/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1)
ARCHIVE_VN=""
ARCHIVE_VC=""
if [ -n "$ARCHIVE_AAPT2" ] && [ -x "$ARCHIVE_AAPT2" ]; then
    # NOT `aapt2 dump badging | head -1`. This script runs under `set -e -o
    # pipefail`, so head closing the pipe after one line kills aapt2 with
    # SIGPIPE, the pipeline reports 141, and the whole script dies AFTER the
    # APK and AAB are already built — a silent loss of the archive step with a
    # successful-looking build above it. Same trap as TECH_DEBT #27 (xcpretty).
    # Capture whole (badging is a few dozen lines) and match the single
    # `package:` line, so no early pipe close exists to trip over.
    ARCHIVE_BADGING=$("$ARCHIVE_AAPT2" dump badging "$APK_PATH" 2>/dev/null || true)
    ARCHIVE_VN=$(printf '%s\n' "$ARCHIVE_BADGING" | sed -nE "s/^package:.*versionName='([^']+)'.*/\1/p")
    ARCHIVE_VC=$(printf '%s\n' "$ARCHIVE_BADGING" | sed -nE "s/^package:.*versionCode='([0-9]+)'.*/\1/p")
fi
if [ -z "$ARCHIVE_VC" ]; then
    echo -e "${YELLOW}⚠ aapt2 unavailable — naming archive from build.gradle, which may lag the baked versionCode.${NC}"
    ARCHIVE_VN=$(grep -E '^[[:space:]]*versionName ' "$REPO_ROOT/android/app/build.gradle" | head -1 | sed -E 's/.*versionName "([^"]+)".*/\1/')
    ARCHIVE_VC=$(grep -E '^[[:space:]]*versionCode ' "$REPO_ROOT/android/app/build.gradle" | head -1 | sed -E 's/.*versionCode ([0-9]+).*/\1/')
fi
ARCHIVE_SHA=$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo nogit)
if mkdir -p "$RELEASES_DIR" 2>/dev/null; then
    ARCHIVE_SUFFIX=""
    [ "$LAB" = true ] && ARCHIVE_SUFFIX="-lab"
    # @ai Qariah (#1839): an internal-beta build never has the name of a store candidate.
    [ "$INTERNAL_BETA" = true ] && ARCHIVE_SUFFIX="${ARCHIVE_SUFFIX}-internal"
    ARCHIVED_APK="$RELEASES_DIR/qariah-${ARCHIVE_VN:-unknown}-${ARCHIVE_VC:-0}-${ARCHIVE_SHA}${ARCHIVE_SUFFIX}.apk"
    if cp "$APK_PATH" "$ARCHIVED_APK" 2>/dev/null; then
        echo -e "${GREEN}🗄  Durable archive: $ARCHIVED_APK${NC}"
    else
        echo -e "${YELLOW}⚠ Could not archive APK to $RELEASES_DIR (non-fatal).${NC}"
    fi
    # Keep the AAB too, with the same name (owner, 2026-12-08, D4 A: the Promoter uploads
    # the exact AAB that the Release Auditor built at Gate 2, and checks its sha256). An APFS
    # clone (cp -c) uses no new space.
    if [ "$BUNDLE" = true ] && [ -f "${AAB_PATH:-}" ]; then
        ARCHIVED_AAB="${ARCHIVED_APK%.apk}.aab"
        if cp -c "$AAB_PATH" "$ARCHIVED_AAB" 2>/dev/null || cp "$AAB_PATH" "$ARCHIVED_AAB" 2>/dev/null; then
            echo -e "${GREEN}🗄  Durable archive: $ARCHIVED_AAB${NC}"
        else
            echo -e "${YELLOW}⚠ Could not archive AAB to $RELEASES_DIR (non-fatal).${NC}"
        fi
    fi
else
    echo -e "${YELLOW}⚠ Could not create $RELEASES_DIR (non-fatal).${NC}"
fi

# @ai Qariah (#1751): keep the JS source map beside the APK, and print one WARNING line
# when Sentry does not have it (SENTRY_ALLOW_FAILURE hides a failed upload). Never fatal.
if [ "${SENTRY_DISABLE_AUTO_UPLOAD:-}" != "true" ]; then
    echo -e "\n${YELLOW}🔎 Checking the symbols in Sentry...${NC}"
    node "$SCRIPT_DIR/sentry-symbols.mjs" after-build --platform=android \
        --release="com.qariah.app@${ARCHIVE_VN:-unknown}+${ARCHIVE_VC:-0}" --dist="${ARCHIVE_VC:-0}" \
        --map="$REPO_ROOT/android/app/build/generated/sourcemaps/react/release/index.android.bundle.map" \
        --keep="$RELEASES_DIR/qariah-${ARCHIVE_VN:-unknown}-${ARCHIVE_VC:-0}-${ARCHIVE_SHA}.android.map.gz" || true
fi

echo -e "\n${GREEN}🎉 Build done!${NC}"
echo -e "  APK: $APK_PATH"
if [ "$BUNDLE" = true ]; then
    echo -e "  AAB: $AAB_PATH"
fi

# Auto-upload to Play Console if --upload=<track> was passed. Mirrors
# scripts/ios-archive.sh's --upload pattern; delegated to a dedicated
# script so the upload logic is testable + reusable in cron contexts.
if [ -n "$UPLOAD_TRACK" ]; then
    echo -e "\n${YELLOW}🚀 Auto-uploading to Play Console (track: $UPLOAD_TRACK)…${NC}"
    "$SCRIPT_DIR/android-upload-play.sh" --track="$UPLOAD_TRACK" "$AAB_PATH"
fi
