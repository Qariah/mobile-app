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

/** An inclusive run of global ayah indices (1 = 1:1, 6236 = 114:6). */
export type AyahRange = readonly [number, number];

export type GoalActivity = 'listen' | 'read';

export type GoalUnit = 'minutes' | 'ayahs' | 'pages' | 'juz';

/** The units that each activity can count. */
export const UNITS_FOR_ACTIVITY: Record<GoalActivity, readonly GoalUnit[]> = {
  listen: ['minutes', 'ayahs'],
  read: ['pages', 'ayahs', 'juz'],
};

export interface Goal {
  id: string;
  activity: GoalActivity;
  unit: GoalUnit;
  /** The daily amount, in the unit. Juz may be a fraction (0.5). */
  target: number;
  /** ISO time the goal was made. */
  createdAt: string;
}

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
}

export interface GoalProgress {
  goal: Goal;
  value: number;
  /** 0–1. */
  ratio: number;
  met: boolean;
}

export function emptyDay(day: string): DayActivity {
  return {
    day,
    listen: {ranges: [], seconds: 0},
    read: {ranges: [], seconds: 0, pages: []},
  };
}
