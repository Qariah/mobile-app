// @ai Qariah (#1839) — the internal-beta build switch.
//
// The owner soaks a new feature in the internal beta before it can reach the
// public beta or production (owner, 2026-12-20, for Goals; since 2026-12-26 only
// the Quran Foundation sync of Goals uses it). The archive
// scripts mark an internal-beta build, and only an internal-beta build:
//
//   - iOS: `scripts/qariah-ios-archive.sh` sets
//     `EXPO_PUBLIC_QARIAH_INTERNAL_BETA=1` for the `.beta` variant
//     (`com.qariah.app.beta`, internal TestFlight).
//   - Android: `scripts/android-archive.sh --internal-beta` sets it. The
//     nightly build passes the flag for the Play internal track.
//
// Every other archive sets it empty after it loads `.env.local`: the public
// beta and production archives, the Auditor's Gate 2b store files, and a lab
// APK without `--internal-beta`. A development build does not set it. Expo
// inlines the value when it bundles the JS, so the switch cannot change after
// the build. It fails closed: only the exact value `1` turns it on.
//
// Never make a feature on for all builds through this switch. When the owner
// approves a feature for the public beta, set its flag to `true` in
// `config/qariahFeatureFlags.ts` in a separate PR.

/**
 * True in a build that an archive script marked as an internal beta. The
 * `process.env.EXPO_PUBLIC_*` read is direct, so the bundler inlines it; the
 * read is at the call, so a test can pass a value.
 */
export function isInternalBetaBuild(
  value: string | undefined = process.env.EXPO_PUBLIC_QARIAH_INTERNAL_BETA,
): boolean {
  return value === '1';
}
