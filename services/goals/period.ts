// @ai-generated
/**
 * The period of a goal (#2076; planning/ux/goals-periods/): each day, each
 * week, or a number of days from a start day. A goal with no `period` is a
 * daily goal, as every goal was before #2076.
 */
import {addDays, dayKey, daysBetween, isDayKey} from './calendar';
import type {Goal, GoalPeriod, GoalPeriodKind} from './types';

export const WEEK_DAYS = 7;
export const MIN_PERIOD_DAYS = 2;
export const MAX_PERIOD_DAYS = 90;
/** The length of a new custom goal. */
export const DEFAULT_PERIOD_DAYS = 30;
/** A custom goal can start this many days ago (`KEEP_DAYS` of the store). */
export const MAX_START_PAST = 120;
export const MAX_START_FUTURE = 365;
/** The Goals screen shows an ended goal for this many days. */
export const ENDED_DAYS_SHOWN = 7;

export interface GoalWindow {
  phase: 'future' | 'active' | 'ended';
  /** 0 = the first period from the start day. */
  index: number;
  start: string;
  /** The last day of the period. */
  end: string;
  days: number;
  /** Today in the period, from 1. */
  dayNumber: number;
  /** The days left, today included. */
  daysLeft: number;
}

export function isDaily(goal: Pick<Goal, 'period'>): boolean {
  return !goal.period;
}

/** The first and the last day of the period `index`. */
export function periodAt(
  period: GoalPeriod,
  index: number,
): {start: string; end: string} {
  const start = addDays(period.start, index * period.days);
  return {start, end: addDays(start, period.days - 1)};
}

/** The period that `today` is in; the first one before the start day. */
export function goalWindow(
  goal: Pick<Goal, 'period'>,
  today: string,
): GoalWindow {
  const {period} = goal;
  if (!period) {
    return {
      phase: 'active',
      index: 0,
      start: today,
      end: today,
      days: 1,
      dayNumber: 1,
      daysLeft: 1,
    };
  }
  const {days} = period;
  const since = daysBetween(period.start, today);
  const index = since > 0 && period.repeat ? Math.floor(since / days) : 0;
  const dayNumber = since - index * days + 1;
  return {
    phase: since < 0 ? 'future' : dayNumber > days ? 'ended' : 'active',
    index,
    ...periodAt(period, index),
    days,
    dayNumber: Math.min(days, Math.max(1, dayNumber)),
    daysLeft: Math.min(days, Math.max(0, days - dayNumber + 1)),
  };
}

export function isEnded(goal: Pick<Goal, 'period'>, today: string): boolean {
  return goalWindow(goal, today).phase === 'ended';
}

/** An ended goal leaves the Goals screen `ENDED_DAYS_SHOWN` days after its end. */
export function isGone(goal: Pick<Goal, 'period'>, today: string): boolean {
  const window = goalWindow(goal, today);
  return (
    window.phase === 'ended' &&
    daysBetween(window.end, today) > ENDED_DAYS_SHOWN
  );
}

/** True when the two periods have the same days now. */
export function samePeriod(
  a: GoalPeriod | undefined,
  b: GoalPeriod | undefined,
  today: string,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.kind === b.kind &&
    a.days === b.days &&
    a.repeat === b.repeat &&
    goalWindow({period: a}, today).start ===
      goalWindow({period: b}, today).start
  );
}

/** The first and the last day that a goal can start on. */
export function startLimits(
  kind: GoalPeriodKind,
  days: number,
  repeat: boolean,
  today: string,
): {min: string; max: string} {
  const past =
    kind === 'weekly'
      ? WEEK_DAYS - 1
      : repeat
        ? MAX_START_PAST
        : // The last day of a goal that does not repeat is today or later.
          Math.min(MAX_START_PAST, days - 1);
  return {min: addDays(today, -past), max: addDays(today, MAX_START_FUTURE)};
}

/** The shortest period of a goal that started on `start`. */
export function minDays(start: string, repeat: boolean, today: string): number {
  if (repeat) return MIN_PERIOD_DAYS;
  return Math.max(MIN_PERIOD_DAYS, daysBetween(start, today) + 1);
}

/** A valid period, or null. A week has seven days and always repeats. */
export function cleanPeriod(period: GoalPeriod): GoalPeriod | null {
  if (!isDayKey(period.start)) return null;
  if (period.kind === 'weekly') {
    return {
      kind: 'weekly',
      start: period.start,
      days: WEEK_DAYS,
      repeat: true,
    };
  }
  if (period.kind !== 'custom' || !Number.isFinite(period.days)) return null;
  return {
    kind: 'custom',
    start: period.start,
    days: Math.min(
      MAX_PERIOD_DAYS,
      Math.max(MIN_PERIOD_DAYS, Math.round(period.days)),
    ),
    repeat: period.repeat === true,
  };
}

/** The local day on which the person made the goal, or changed what it counts. */
export function madeDay(goal: Pick<Goal, 'createdAt'>): string | null {
  const made = new Date(goal.createdAt);
  return Number.isNaN(made.getTime()) ? null : dayKey(made);
}
