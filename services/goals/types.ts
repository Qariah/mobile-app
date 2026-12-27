// @ai-generated
/**
 * The goals model (Qariah only; planning/ux/gamified-goals/).
 *
 * The phone stores one fact for each day: the ayah ranges and the seconds of
 * listen and read activity. That is the shape of a Quran Foundation activity
 * day, so sync needs no conversion. Minutes, ayahs, pages and juz are
 * calculated from it (units.ts), and progress is calculated, never stored
 * (progress.ts): a changed goal needs no data migration.
 */

import type {GoalWindow} from './period';

/** An inclusive run of global ayah indices (1 = 1:1, 6236 = 114:6). */
export type AyahRange = readonly [number, number];

export type GoalActivity = 'listen' | 'read';

export type GoalUnit = 'minutes' | 'ayahs' | 'pages' | 'juz';

/** The units that each activity can count. */
export const UNITS_FOR_ACTIVITY: Record<GoalActivity, readonly GoalUnit[]> = {
  listen: ['minutes', 'ayahs'],
  read: ['pages', 'ayahs', 'juz'],
};

export type GoalPeriodKind = 'weekly' | 'custom';

/** The days of a longer goal (#2076; period.ts). */
export interface GoalPeriod {
  kind: GoalPeriodKind;
  /** The first day, 'YYYY-MM-DD': in the past, today or in the future. */
  start: string;
  days: number;
  /** A new period starts when one ends. A weekly goal always repeats. */
  repeat: boolean;
}

export interface Goal {
  id: string;
  activity: GoalActivity;
  unit: GoalUnit;
  /** The amount of one period, in the unit. Juz may be a fraction (0.5). */
  target: number;
  /**
   * ISO time the goal was made, or last changed to count another thing (the
   * activity, the unit or the period; not the amount).
   */
  createdAt: string;
  /** Absent: a daily goal. */
  period?: GoalPeriod;
}

/** What a goal asks for, with no identity: the part that scores the past. */
export type GoalSpec = Pick<Goal, 'activity' | 'unit' | 'target'> & {
  /** Absent: a daily goal. */
  every?: GoalPeriodKind;
};

export interface ListenActivity {
  ranges: AyahRange[];
  seconds: number;
}

export interface ReadActivity {
  ranges: AyahRange[];
  seconds: number;
  /** The Mushaf pages read (1–604), each once. */
  pages: number[];
}

/** What the phone already sent to Quran Foundation for one day. */
export interface DaySyncState {
  seconds: number;
  ranges: AyahRange[];
}

export interface DayActivity {
  /** The local calendar day, 'YYYY-MM-DD'. */
  day: string;
  listen: ListenActivity;
  read: ReadActivity;
  /** Read activity already sent to Quran Foundation (absent: nothing sent). */
  sent?: DaySyncState;
  /**
   * The goals in effect at the end of the day, so a later change of an amount
   * does not score the past again (#1997). Absent on a record from before #1997:
   * the day then uses the current goals. Local only: sync never sends it.
   */
  goals?: GoalSpec[];
}

/** Where the person is at the end of today when the goal is on track. */
export interface GoalPace {
  /** 0–1. */
  ratio: number;
  /** The amount from now to there, in the unit. 0: on track. */
  behind: number;
  /** One day can close the gap: it is at most two days of the goal. */
  today: boolean;
}

export interface GoalProgress {
  goal: Goal;
  window: GoalWindow;
  value: number;
  /** 0–1. */
  ratio: number;
  met: boolean;
  /** Null for a daily goal, a met goal, and before or after the period. */
  pace: GoalPace | null;
}

export function emptyDay(day: string): DayActivity {
  return {
    day,
    listen: {ranges: [], seconds: 0},
    read: {ranges: [], seconds: 0, pages: []},
  };
}
