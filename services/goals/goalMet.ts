// @ai-generated
/**
 * The "Goal met" note: one toast for each goal, one time in each period (a
 * day, a week or a number of days), and only when the goal is met while the app is in front (critique.md, 25 and 35).
 * A goal met with the screen off, or before this start, gets no late toast:
 * the card shows the met state.
 */
import {AppState} from 'react-native';
import i18n from 'i18next';
import {goalName, goalSentence} from './goalText';
import {isDaily} from './period';
import {dayKey, progress} from './progress';
import {useGoalsStore} from './store';
import type {Goal} from './types';

let unsubscribe: (() => void) | null = null;

function check(showNote: boolean): void {
  const state = useGoalsStore.getState();
  const today = dayKey(new Date());
  const met: Goal[] = [];
  const periods: Record<string, string> = {};
  for (const goal of state.goals) {
    const now = progress(goal, state.days, today);
    if (
      now.met &&
      now.window.phase === 'active' &&
      state.metIn[goal.id] !== now.window.start
    ) {
      met.push(goal);
      periods[goal.id] = now.window.start;
    }
  }
  if (met.length === 0) return;
  state.markMet(periods);
  if (!showNote || AppState.currentState !== 'active' || readerOpen) return;
  // Two goals met in the same moment: one toast, for the first
  // (design-spec.md §7). The reader shows its pill instead.
  // Required here, not imported: the boot imports this file, and the toast
  // and haptic modules are not needed before a goal is met.
  const {showToast} =
    require('@/utils/toastUtils') as typeof import('@/utils/toastUtils');
  const {mediumHaptics} =
    require('@/utils/haptics') as typeof import('@/utils/haptics');
  const words = isDaily(met[0]) ? goalName : goalSentence;
  showToast(i18n.t('qariah:goals.met'), words(i18n.t, met[0]));
  mediumHaptics();
}

let readerOpen = false;

/** The Mushaf reader is open: no toast there (design-spec.md §7). */
export function setGoalsReaderOpen(open: boolean): void {
  readerOpen = open;
}

/** Starts the watcher once, after the stored goals load. */
export function startGoalMetWatcher(): void {
  if (unsubscribe) return;
  const begin = () => {
    useGoalsStore.getState().removeGoneGoals();
    // The goals already met at this start get no note.
    check(false);
    unsubscribe = useGoalsStore.subscribe((state, prev) => {
      try {
        // A note only when new activity met a goal. A goal that the person
        // adds or changes, and that is met already, gets no note.
        check(state.days !== prev.days && state.goals === prev.goals);
      } catch (e) {
        if (__DEV__) console.warn('[goals] goal-met check failed:', e);
      }
    });
  };
  if (useGoalsStore.persist.hasHydrated()) begin();
  else {
    const off = useGoalsStore.persist.onFinishHydration(() => {
      off();
      begin();
    });
  }
}

/** For tests. */
export function stopGoalMetWatcher(): void {
  unsubscribe?.();
  unsubscribe = null;
}
