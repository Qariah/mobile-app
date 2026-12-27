// @ai-generated
/**
 * The dates of Ramadan (#2076), from the Umm al-Qura calendar. A table: the
 * Hermes `Intl` has no sure support for the Islamic calendars. The first day
 * can differ by a day or two where a person is, so the app says that, and the
 * person can change the dates. Add the next years before the table ends (a
 * test fails one year before).
 */
import {addDays, daysBetween} from './calendar';
import type {Goal, GoalPeriod} from './types';

export interface Ramadan {
  start: string;
  days: number;
}

export const RAMADANS: readonly Ramadan[] = [
  {start: '2027-02-08', days: 29},
  {start: '2028-01-28', days: 29},
  {start: '2029-01-16', days: 29},
  {start: '2030-01-05', days: 30},
  {start: '2030-12-26', days: 29},
  {start: '2031-12-16', days: 29},
  {start: '2032-12-04', days: 30},
  {start: '2033-11-23', days: 30},
];

/** The Ramadan button shows from this many days before Ramadan. */
export const RAMADAN_BUTTON_DAYS = 90;
/** A goal is a Ramadan goal while its first and last day are this near. */
const NEAR_DAYS = 2;

export function ramadanEnd(ramadan: Ramadan): string {
  return addDays(ramadan.start, ramadan.days - 1);
}

/** The Ramadan of the button: 90 days before its first day to its last day. */
export function ramadanForButton(today: string): Ramadan | null {
  return (
    RAMADANS.find(
      r =>
        daysBetween(today, r.start) <= RAMADAN_BUTTON_DAYS &&
        today <= ramadanEnd(r),
    ) ?? null
  );
}

export function ramadanPeriod(ramadan: Ramadan): GoalPeriod {
  return {
    kind: 'custom',
    start: ramadan.start,
    days: ramadan.days,
    repeat: false,
  };
}

/** The Ramadan that a one-time period covers, or null. */
export function ramadanOfPeriod(
  period: GoalPeriod | undefined,
): Ramadan | null {
  if (!period || period.kind !== 'custom' || period.repeat) return null;
  const end = addDays(period.start, period.days - 1);
  return (
    RAMADANS.find(
      r =>
        Math.abs(daysBetween(r.start, period.start)) <= NEAR_DAYS &&
        Math.abs(daysBetween(ramadanEnd(r), end)) <= NEAR_DAYS,
    ) ?? null
  );
}

/** True when one of the goals is for this Ramadan. */
export function hasRamadanGoal(
  goals: readonly Pick<Goal, 'period'>[],
  ramadan: Ramadan,
): boolean {
  return goals.some(g => ramadanOfPeriod(g.period)?.start === ramadan.start);
}
