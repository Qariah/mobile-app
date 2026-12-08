// @ai Qariah (#1068, owner answer 2a on #1069): Qariah's own defaults for a minor,
// on top of the RFC-027 analytics rule (services/analytics/AnalyticsService.ts).
//
// - Sentry session replay: off. It is an init-time setting, so
//   qariahSentryOptions() reads the saved band (isMinor()); a band that
//   arrives later pauses the running replay, and an adult band resumes it.
// - Anonymous analytics: re-apply the consent when the band changes, so the
//   live PostHog instance follows at once.
// - The QuranReflect publish action: components/notes reads useIsMinor().
//
// Nothing here sends the band anywhere.

import * as Sentry from '@sentry/react-native';
import {analyticsService} from '@/services/analytics/AnalyticsService';
import {useAnalyticsConsentStore} from '@/store/analyticsConsentStore';
import {onMinorChange} from './minor';

function applyReplay(minor: boolean): void {
  try {
    const replay = Sentry.getReplay();
    if (!replay) return;
    if (minor) replay.pause();
    else replay.resume();
  } catch {
    // Best effort: the next launch reads the saved band at init.
  }
}

let stop: (() => void) | null = null;

/** Follow band changes for the rest of the process. Safe to call more than once. */
export function installMinorDefaults(): void {
  if (stop) return;
  stop = onMinorChange(minor => {
    applyReplay(minor);
    try {
      analyticsService.applyConsent(
        useAnalyticsConsentStore.getState().analyticsEnabled,
      );
    } catch {
      // The next consent change or launch applies it.
    }
  });
}

/** Test seam. */
export function __resetMinorDefaultsForTests(): void {
  stop?.();
  stop = null;
}
