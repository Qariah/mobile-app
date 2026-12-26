// @ai-generated
/**
 * The units and the progress of goals: pure functions of the day records.
 * No network, no timers, no storage.
 */
import {juzOfPage, pagesInJuz} from './quranIndex';
import {countAyahs} from './ranges';
import {
  emptyDay,
  type DayActivity,
  type Goal,
  type GoalActivity,
  type GoalProgress,
  type GoalUnit,
} from './types';

/** The amount of one activity on one day, in one unit. */
export function unitValue(
  day: DayActivity,
  activity: GoalActivity,
  unit: GoalUnit,
): number {
  const side = activity === 'listen' ? day.listen : day.read;
  switch (unit) {
    case 'minutes':
      return Math.floor(side.seconds / 60);
    case 'ayahs':
      return countAyahs(side.ranges);
    case 'pages':
      return activity === 'read' ? new Set(day.read.pages).size : 0;
    case 'juz': {
      if (activity !== 'read') return 0;
      let total = 0;
      for (const page of new Set(day.read.pages)) {
        total += 1 / pagesInJuz(juzOfPage(page));
      }
      // Two decimals is enough for a 20-page juz; it also hides float noise.
      return Math.round(total * 100) / 100;
    }
    default:
      return 0;
  }
}

export function progress(goal: Goal, day: DayActivity): GoalProgress {
  const value = unitValue(day, goal.activity, goal.unit);
  const target = goal.target > 0 ? goal.target : 1;
  const ratio = Math.max(0, Math.min(1, value / target));
  return {goal, value, ratio, met: value >= target};
}

/** True when the person has goals and met every one of them on the day. */
export function dayMet(goals: readonly Goal[], day: DayActivity): boolean {
  if (goals.length === 0) return false;
  return goals.every(g => progress(g, day).met);
}

/** The mean ratio of the goals on a day (0 with no goals). */
export function dayRatio(goals: readonly Goal[], day: DayActivity): number {
  if (goals.length === 0) return 0;
  const sum = goals.reduce((n, g) => n + progress(g, day).ratio, 0);
  return sum / goals.length;
}

/** 'YYYY-MM-DD' of a local date. */
export function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The local day `offset` days from `date` (negative = earlier). */
export function shiftDay(date: Date, offset: number): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + offset);
  return d;
}

export interface WeekDay {
  day: string;
  /** The local weekday, 0 = Sunday. */
  weekday: number;
  met: boolean;
  ratio: number;
  isToday: boolean;
}

/** The last seven days, oldest first, ending today. */
export function lastSevenDays(
  goals: readonly Goal[],
  days: Readonly<Record<string, DayActivity>>,
  today: Date,
): WeekDay[] {
  const out: WeekDay[] = [];
  for (let i = 6; i >= 0; i--) {
    const date = shiftDay(today, -i);
    const key = dayKey(date);
    const record = days[key] ?? emptyDay(key);
    out.push({
      day: key,
      weekday: date.getDay(),
      met: dayMet(goals, record),
      ratio: dayRatio(goals, record),
      isToday: i === 0,
    });
  }
  return out;
}

/**
 * Days in a row with every goal met (decision 4A: a quiet number, never a loss
 * message). Today counts when it is already met. When today is not met yet,
 * the run that ended yesterday still shows: the day is not over.
 */
export function daysInARow(
  goals: readonly Goal[],
  days: Readonly<Record<string, DayActivity>>,
  today: Date,
  maxDays = 366,
): number {
  if (goals.length === 0) return 0;
  const todayKey = dayKey(today);
  let count = dayMet(goals, days[todayKey] ?? emptyDay(todayKey)) ? 1 : 0;
  for (let i = 1; i < maxDays; i++) {
    const key = dayKey(shiftDay(today, -i));
    const record = days[key];
    if (!record || !dayMet(goals, record)) break;
    count += 1;
  }
  return count;
}
