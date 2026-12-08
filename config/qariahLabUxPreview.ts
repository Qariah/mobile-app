// @ai Qariah (#1239, #1277, #1278) — the lab UX preview switch.
//
// The Release Auditor tests a RELEASE build on the lab phones, and it may not
// write R2. So it cannot see three screens that need live data or an upgrade:
//   - the update card (`components/UpdateAvailableCard.tsx`): it needs a live
//     `app-update.json`, or `EXPO_PUBLIC_APP_UPDATE_TEST_BUILD` in a
//     development build;
//   - the update pages of the current release (`data/qariahReleasePages.ts`):
//     a fresh install never shows them;
//   - the Follow Along row of the Listen tab: it needs 3 qariahs with follow
//     along, and the live registry can have fewer.
//
// A lab build turns on all three with one build-time switch:
//
//   EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW=1 EXPO_PUBLIC_APP_UPDATE_TEST_BUILD=999999 \
//     scripts/android-archive.sh --lab
//
// Expo inlines the variable when it bundles the JS. A store build never gets
// it: `scripts/android-archive.sh` (without `--lab`) and
// `scripts/qariah-ios-archive.sh` set it empty after they source `.env.local`.
// Only the exact value `1` turns it on. As a second guard, it stays off in a
// build with a telemetry key: `--lab` sets `EXPO_PUBLIC_SENTRY_DSN` and
// `EXPO_PUBLIC_POSTHOG_API_KEY` empty, and a store build always has them (the
// same guard as `EXPO_PUBLIC_FOLLOW_ALONG_PREVIEW`,
// `utils/followAlongCoverage.ts`).
//
// A lab preview build can also fix the app language (#1479). The update pages
// show only at the first open, and a language change needs a restart, so the
// Auditor cannot see the Arabic pages any other way (Android 11 and 12 have no
// per-app language, and the audit may not change a device setting):
//
//   EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW=1 EXPO_PUBLIC_QARIAH_LAB_LANGUAGE=ar …
//
// `i18n/language.ts` reads it before the first render. It has no effect
// without the lab preview switch, so a normal build ignores it.

import {isAppLanguage, type AppLanguage} from '@/i18n/languages';

/**
 * True in a lab preview build. Each `process.env.EXPO_PUBLIC_*` is a direct
 * read, so the bundler inlines it; the read is at the call (the tests set it).
 */
export function isLabUxPreview(
  value: string | undefined = process.env.EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW,
  telemetryKeys: readonly (string | undefined)[] = [
    process.env.EXPO_PUBLIC_SENTRY_DSN,
    process.env.EXPO_PUBLIC_POSTHOG_API_KEY,
  ],
): boolean {
  return value === '1' && telemetryKeys.every(key => !key);
}

/**
 * The app language that a lab preview build fixes for each launch, or `null`
 * when the normal rule applies (not a lab preview build, no value, or not an
 * app language). The language picker has no effect while it is set.
 */
export function labUxPreviewLanguage(
  value: string | undefined = process.env.EXPO_PUBLIC_QARIAH_LAB_LANGUAGE,
  labPreview: boolean = isLabUxPreview(),
): AppLanguage | null {
  if (!labPreview || !isAppLanguage(value)) return null;
  return value;
}

/** In a lab preview build, the Follow Along row shows from this many qariahs. */
export const LAB_UX_PREVIEW_FOLLOW_ALONG_MIN_QARIAHS = 1;

/**
 * The What's New pages of a fresh install in a lab preview build: the pages
 * that a user who upgrades from the previous release sees. These are the
 * `updateOnly` pages of the newest release set in this app (the feedback page
 * has the same `minVersion`, so it is included). Returns `null` when the
 * normal rule applies (not a lab preview build, or not a fresh install).
 */
export function labUxPreviewPages<
  T extends {minVersion: string; updateOnly?: boolean},
>(
  pages: readonly T[],
  lastSeenVersion: string | null,
  labPreview: boolean = isLabUxPreview(),
): T[] | null {
  if (!labPreview || lastSeenVersion) return null;
  const updatePages = pages.filter(page => page.updateOnly === true);
  if (updatePages.length === 0) return null;
  const newest = updatePages.reduce((best, page) =>
    compareVersions(page.minVersion, best.minVersion) > 0 ? page : best,
  ).minVersion;
  return updatePages.filter(
    page => compareVersions(page.minVersion, newest) === 0,
  );
}

/** Compares two dotted numeric versions ('3.2.5' > '3.2'). */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(part => Number.parseInt(part, 10) || 0);
  const pb = b.split('.').map(part => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
