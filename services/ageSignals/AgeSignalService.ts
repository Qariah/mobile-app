// @ai RFC-027 (thebayaan/Bayaan#561): ask the store for the age band at launch,
// only where a law makes the signal apply.
//
//   Android: getApplicableAgeFeatures() holds MANDATORY_SHARING
//            → requestAgeSignalsAccess() → requestAgeRange() when SHARED.
//   iOS 26.2+: isEligibleForAgeFeatures() is true → requestAgeRange().
//
// Everywhere else: no native prompt, no change. A retryable error gets at
// most two more tries. Any other error keeps the last saved band, and the app
// works as before. Nothing here may throw into the caller.
//
// The band never goes to analytics or Sentry (the Play Age Signals terms).
// Owner answers on #1069: 1a 2a 3a 4a 5a (`age A N1 F1`, 2026-12-05).

import {Platform} from 'react-native';
import {ageSignals, type AgeSignalsConfig} from '@/config/ageSignals';
import {useAgeSignalStore, type AgeSignalState} from './ageSignalStore';

export const AGE_THRESHOLDS = {
  threshold1: 13,
  threshold2: 16,
  threshold3: 18,
} as const;

export const MANDATORY_SHARING = 'MANDATORY_SHARING';

/** Error codes that a retry cannot fix: the user said no, or the API is absent. */
const FINAL_ERROR_CODES = new Set([
  'ERR_AGE_RANGE_USER_DECLINED',
  'ERR_AGE_RANGE_NOT_AVAILABLE',
  'ERR_AGE_RANGE_INVALID_REQUEST',
]);

const RETRY_DELAYS_MS = [1000, 3000];

type Band = {lowerBound: number | null; upperBound: number | null};

/** The native calls. The default is the real modules; tests pass fakes. */
export interface AgeSignalNative {
  os: string;
  getApplicableAgeFeaturesAsync: () => Promise<string[] | null>;
  requestAgeSignalsAccessAsync: () => Promise<string | null>;
  isEligibleForAgeFeaturesAsync: () => Promise<boolean | null>;
  requestAgeRangeAsync: (options: typeof AGE_THRESHOLDS) => Promise<Band>;
}

export interface CheckOptions {
  native?: AgeSignalNative;
  config?: AgeSignalsConfig;
  save?: (state: AgeSignalState) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type CheckResult =
  | 'disabled'
  | 'not-applicable'
  | 'not-shared'
  | 'saved'
  | 'error';

function realNative(): AgeSignalNative {
  const ageRange = require('expo-age-range') as typeof import('expo-age-range');
  const features =
    require('../../modules/qariah-age-features') as typeof import('../../modules/qariah-age-features');
  return {
    os: Platform.OS,
    getApplicableAgeFeaturesAsync: features.getApplicableAgeFeaturesAsync,
    requestAgeSignalsAccessAsync: ageRange.requestAgeSignalsAccessAsync,
    isEligibleForAgeFeaturesAsync: ageRange.isEligibleForAgeFeaturesAsync,
    requestAgeRangeAsync: ageRange.requestAgeRangeAsync,
  };
}

function errorCode(error: unknown): string | undefined {
  const code = (error as {code?: unknown} | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

async function withRetry<T>(
  call: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const code = errorCode(error);
      if (
        attempt >= RETRY_DELAYS_MS.length ||
        (code && FINAL_ERROR_CODES.has(code))
      ) {
        throw error;
      }
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
}

const defaultSleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

/** Run the check once. Never throws. */
export async function checkAgeSignals(
  options: CheckOptions = {},
): Promise<CheckResult> {
  const config = options.config ?? ageSignals;
  if (!config.enabled) return 'disabled';
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const save = options.save ?? useAgeSignalStore.getState().save;
  try {
    const native = options.native ?? realNative();
    let status: string | null = null;
    if (native.os === 'android') {
      const features = await withRetry(
        native.getApplicableAgeFeaturesAsync,
        sleep,
      );
      if (!features?.includes(MANDATORY_SHARING)) return 'not-applicable';
      status = await withRetry(native.requestAgeSignalsAccessAsync, sleep);
      if (status !== 'SHARED') {
        // Keep the status, but no band: the app keeps its current behaviour.
        save({lowerBound: null, upperBound: null, status, checkedAt: now()});
        return 'not-shared';
      }
    } else if (native.os === 'ios') {
      const eligible = await withRetry(
        native.isEligibleForAgeFeaturesAsync,
        sleep,
      );
      if (eligible !== true) return 'not-applicable';
    } else {
      return 'not-applicable';
    }
    const band = await withRetry(
      () => native.requestAgeRangeAsync(AGE_THRESHOLDS),
      sleep,
    );
    save({
      lowerBound: band.lowerBound ?? null,
      upperBound: band.upperBound ?? null,
      status,
      checkedAt: now(),
    });
    return 'saved';
  } catch {
    // No report to Sentry: an error message could carry the band or the
    // status. The last saved band stays.
    return 'error';
  }
}

let started = false;

/** Run the check once per process. Safe to call more than once. */
export function startAgeSignalCheck(options?: CheckOptions): void {
  if (started) return;
  started = true;
  void checkAgeSignals(options);
}

/** Test seam. */
export function __resetAgeSignalCheckForTests(): void {
  started = false;
}
