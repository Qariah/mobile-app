// @ai-generated
/**
 * When the reader pill gives a haptic (#1997): the read goal is met, or a new
 * page takes the count past a daily goal that is met already. A page before the
 * goal gives none. Nor does a page past a longer goal (#2076): it would give
 * one for each page to the end of the period.
 */
import type {Goal, GoalProgress} from './types';

export interface SeenProgress extends Pick<GoalProgress, 'value' | 'met'> {
  goalId: Goal['id'];
  target: number;
  daily: boolean;
}

export type ReaderMoment = 'met' | 'past';

/**
 * `previous` is the last count that the pill saw; `null` when the reader
 * opened just now. A goal that the person changed gives no moment.
 */
export function readerMoment(
  previous: SeenProgress | null,
  next: SeenProgress,
): ReaderMoment | null {
  if (
    previous === null ||
    previous.goalId !== next.goalId ||
    previous.target !== next.target ||
    next.value <= previous.value ||
    !next.met
  ) {
    return null;
  }
  if (!previous.met) return 'met';
  return next.daily ? 'past' : null;
}
