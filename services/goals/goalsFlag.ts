// @ai-generated
/**
 * Listens to the PostHog flag `goals_enabled` and keeps its last good answer
 * for the next cold start (#2168). The rules are in goalsSwitch.ts.
 *
 * services/analytics/qariahPostHogClient.ts attaches it once, right after it
 * creates the client. It runs at boot, so it imports no goals code except the
 * switch.
 */
import {isMinor} from '@/services/ageSignals/minor';
import {
  readFlagResolution,
  type FlagClientLike,
} from '@/services/bootSplash/bootSplashExperiment';
import {useAnalyticsConsentStore} from '@/store/analyticsConsentStore';
import {GOALS_FLAG, saveGoalsAnswer} from './goalsSwitch';

type FlagClient = Pick<FlagClientLike, 'getFeatureFlag' | 'onFeatureFlags'>;

/** Never throws. Returns the function that stops it. */
export function attachGoalsFlag(client: FlagClient): () => void {
  /** The last good answer in this process. */
  let answer: boolean | null = null;

  const apply = (): void => {
    try {
      const consent = useAnalyticsConsentStore;
      // The saved choice is not known yet: change nothing.
      if (!consent.persist.hasHydrated()) return;
      if (!consent.getState().analyticsEnabled || isMinor()) {
        saveGoalsAnswer(false);
      } else if (answer !== null) {
        saveGoalsAnswer(answer);
      }
    } catch {
      /* the stored answer stays */
    }
  };

  const stops: (() => void)[] = [];
  try {
    stops.push(
      client.onFeatureFlags(() => {
        const {value, requestFailed} = readFlagResolution(client, GOALS_FLAG);
        if (requestFailed) return;
        answer = value === true;
        apply();
      }),
      useAnalyticsConsentStore.subscribe(apply),
      useAnalyticsConsentStore.persist.onFinishHydration(apply),
    );
    apply();
  } catch {
    /* never throw into the app */
  }
  return () => stops.forEach(stop => stop());
}
