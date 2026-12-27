// @ai-generated
/**
 * The one reader of "is Goals on" (#2168). Every place that shows Goals, counts
 * for it or schedules a reminder calls `isGoalsOn()`. No other file reads the
 * build flag `goals` (config/__tests__/goalsFlagReaders.test.ts).
 *
 * Goals shows only when both are on:
 * 1. The build flag `goals` (config/qariahFeatureFlags.ts): the hard off.
 * 2. The PostHog flag `goals_enabled`, which targets the exact build number of
 *    the public beta (scripts/goals-flag.mjs). Production does not get Goals.
 *
 * It fails closed. This file keeps the last good answer in MMKV, with the build
 * that got it. The app uses the answer from the next cold start, so no screen
 * changes while a person uses it:
 * - No answer yet (a first launch, offline): off.
 * - A failed, partial or quota-limited request: the stored answer stays.
 * - An answer that another build got: off. Android production is the same file
 *   as an older public beta, so an answer must not follow an update.
 * - Analytics off, or a minor: the stored answer becomes "off".
 *
 * An internal beta has Goals on without PostHog. A test build with no telemetry
 * turns it on with `EXPO_PUBLIC_QARIAH_LAB_GOALS=on` (the archive scripts clear
 * the value in each store build).
 */
import type {MMKV} from 'react-native-mmkv';
import {isQariahFeatureEnabled} from '@/config/qariahFeatureFlags';
import {isInternalBetaBuild} from '@/config/qariahInternalBeta';

/** The PostHog flag. Boolean, no payload. Only `true` turns Goals on. */
export const GOALS_FLAG = 'goals_enabled';

const ANSWER_KEY = 'goals:remote';

interface StoredAnswer {
  /** The build that got the answer. */
  build: string;
  on: boolean;
}

// MMKV opens lazily and never throws into the boot path (services/lite/
// liteMode.ts). Without a store, Goals is off.
let store: MMKV | null | undefined;
function answerStore(): MMKV | null {
  if (store !== undefined) return store;
  try {
    const {createMMKV} =
      require('react-native-mmkv') as typeof import('react-native-mmkv');
    store = createMMKV({id: 'qariah-goals-switch'});
  } catch {
    store = null;
  }
  return store;
}

/** The native build number: the value that PostHog gets as `$app_build`. */
function currentBuild(): string | null {
  try {
    const app =
      require('expo-application') as typeof import('expo-application');
    return app.nativeBuildVersion || null;
  } catch {
    return null;
  }
}

/** The test override from the build environment: true, false, or none. */
export function labGoalsOverride(
  value: string | undefined = process.env.EXPO_PUBLIC_QARIAH_LAB_GOALS,
): boolean | undefined {
  if (value === 'on') return true;
  if (value === 'off') return false;
  return undefined;
}

/** True when the last good answer is "on" and this build got it. */
function storedAnswerIsOn(): boolean {
  try {
    const raw = answerStore()?.getString(ANSWER_KEY);
    const build = currentBuild();
    if (!raw || !build) return false;
    const answer = JSON.parse(raw) as Partial<StoredAnswer> | null;
    return answer?.on === true && answer.build === build;
  } catch {
    return false;
  }
}

/** Keeps an answer for the next cold start. Never throws. */
export function saveGoalsAnswer(on: boolean): void {
  // This process uses the answer from before: read it now, if nothing did.
  isGoalsOn();
  try {
    const build = currentBuild();
    if (!build) return;
    const answer: StoredAnswer = {build, on};
    answerStore()?.set(ANSWER_KEY, JSON.stringify(answer));
  } catch {
    /* the old answer stays */
  }
}

let resolved: boolean | null = null;

/** True when this process has Goals. Fixed for the process. */
export function isGoalsOn(): boolean {
  if (!isQariahFeatureEnabled('goals')) return false;
  if (resolved === null) {
    resolved =
      labGoalsOverride() ?? (isInternalBetaBuild() || storedAnswerIsOn());
  }
  return resolved;
}

/** True when this process sends read activity to Quran Foundation. */
export function isGoalsSyncOn(): boolean {
  return isGoalsOn() && isQariahFeatureEnabled('goalsSync');
}
