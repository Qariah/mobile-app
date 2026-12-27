// @ai-generated
/**
 * The units and the progress of goals: pure functions of the day records.
 * No network, no timers, no storage.
 */
import {addDays, dateOfDay, dayKey, shiftDay} from './calendar';
import {UNIT_OPTIONS} from './goalOptions';
import {
  goalWindow,
  isDaily,
  isEnded,
  madeDay,
  MAX_START_PAST,
  periodAt,
  type GoalWindow,
} from './period';
import {juzOfPage, pagesInJuz} from './quranIndex';
import {countAyahs} from './ranges';
import {
  emptyDay,
  type DayActivity,
  type Goal,
  type GoalActivity,
  type GoalPace,
  type GoalProgress,
  type GoalSpec,
  type GoalUnit,
} from './types';

export {dayKey, shiftDay};

type Days = Readonly<Record<string, DayActivity>>;

/** The amount of one day, not rounded: a longer goal adds the days first. */
function rawValue(
  day: DayActivity,
  activity: GoalActivity,
  unit: GoalUnit,
): number {
  const side = activity === 'listen' ? day.listen : day.read;
  switch (unit) {
    case 'minutes':
      return side.seconds / 60;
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
      return total;
    }
    default:
      return 0;
  }
}

function roundValue(unit: GoalUnit, value: number): number {
  // Two decimals is enough for a 20-page juz; it also hides float noise.
  if (unit === 'juz') return Math.round(value * 100) / 100;
  return Math.floor(value);
}

/** The amount of one activity on one day, in one unit. */
export function unitValue(
  day: DayActivity,
  activity: GoalActivity,
  unit: GoalUnit,
): number {
  return roundValue(unit, rawValue(day, activity, unit));
}

/** The sum of the days from `start` to `end`. A page counts once a day. */
function sumOfDays(
  spec: Pick<GoalSpec, 'activity' | 'unit'>,
  days: Days,
  start: string,
  end: string,
): number {
  let total = 0;
  for (let key = start; key <= end; key = addDays(key, 1)) {
    const day = days[key];
    if (day) total += rawValue(day, spec.activity, spec.unit);
  }
  return roundValue(spec.unit, total);
}

function score(
  target: number,
  value: number,
): {value: number; ratio: number; met: boolean} {
  const goal = target > 0 ? target : 1;
  const ratio = Math.max(0, Math.min(1, value / goal));
  return {value, ratio, met: value >= goal};
}

/** The on-track place of a longer goal at the end of today, or null. */
function paceOf(goal: Goal, window: GoalWindow, value: number): GoalPace {
  const {step} = UNIT_OPTIONS[goal.unit];
  const exact = (goal.target * window.dayNumber) / window.days;
  // Up to the next step of the unit. The small part drops the float noise.
  const place = Math.min(goal.target, Math.ceil(exact / step - 1e-9) * step);
  const behind = Math.max(0, Math.round((place - value) * 100) / 100);
  return {
    ratio: place / goal.target,
    behind,
    today: behind <= (2 * goal.target) / window.days,
  };
}

/** The progress of a goal in the period that `today` is in. */
export function progress(goal: Goal, days: Days, today: string): GoalProgress {
  const window = goalWindow(goal, today);
  const value =
    window.phase === 'future'
      ? 0
      : sumOfDays(goal, days, window.start, window.end);
  const result = score(goal.target, value);
  return {
    goal,
    window,
    ...result,
    pace:
      isDaily(goal) || window.phase !== 'active' || result.met
        ? null
        : paceOf(goal, window, value),
  };
}

/** The part of each goal that a day record keeps. An ended goal is not kept. */
export function goalSpecs(goals: readonly Goal[], today: string): GoalSpec[] {
  return goals
    .filter(g => !isEnded(g, today))
    .map(g => ({
      activity: g.activity,
      unit: g.unit,
      target: g.target,
      ...(g.period ? {every: g.period.kind} : {}),
    }));
}

/** The spec of this goal in the record of a day, when the record has one. */
function keptSpec(
  goal: Goal,
  record: DayActivity | undefined,
): GoalSpec | undefined {
  return record?.goals?.find(
    s =>
      s.activity === goal.activity &&
      s.unit === goal.unit &&
      s.every === goal.period?.kind,
  );
}

/**
 * - `met`: the full amount.
 * - `partial`: a part of it.
 * - `missed`: a day that is over, with the goal set and nothing done.
 * - `none`: today with nothing done yet, or a day with no such goal.
 */
export type DayMark = 'met' | 'partial' | 'missed' | 'none';

export interface GoalDay {
  day: string;
  /** The local weekday, 0 = Sunday. */
  weekday: number;
  mark: DayMark;
  isToday: boolean;
}

/**
 * One day of a daily goal. Today uses the goal of now. A past day uses the
 * amount that its record kept (#1997); a record from before #1997 kept none.
 */
function dayMark(goal: Goal, days: Days, key: string, today: string): DayMark {
  const record = days[key];
  const kept = keptSpec(goal, record);
  const isToday = key === today;
  if (!isToday && record?.goals && !kept) return 'none';
  const target = isToday ? goal.target : (kept?.target ?? goal.target);
  const {met, ratio} = score(
    target,
    unitValue(record ?? emptyDay(key), goal.activity, goal.unit),
  );
  if (met) return 'met';
  if (ratio > 0) return 'partial';
  if (isToday) return 'none';
  // The day that the person made the goal is not missed: it can be late in
  // the evening. A day before it had this goal only when its record says so.
  const made = madeDay(goal);
  const had = made !== null && key >= made ? key > made : kept !== undefined;
  return had ? 'missed' : 'none';
}

/** The last seven days of a daily goal, oldest first, ending today. */
export function lastSevenDays(
  goal: Goal,
  days: Days,
  today: string,
): GoalDay[] {
  return [6, 5, 4, 3, 2, 1, 0].map(ago => {
    const day = addDays(today, -ago);
    return {
      day,
      weekday: dateOfDay(day).getDay(),
      mark: dayMark(goal, days, day, today),
      isToday: ago === 0,
    };
  });
}

/**
 * Days in a row with a daily goal met (decision 4A: a quiet number, never a
 * loss message). Today counts when it is already met. When today is not met
 * yet, the run that ended yesterday still shows: the day is not over.
 */
export function daysInARow(goal: Goal, days: Days, today: string): number {
  let count = dayMark(goal, days, today, today) === 'met' ? 1 : 0;
  for (let ago = 1; ; ago++) {
    const key = addDays(today, -ago);
    if (!days[key] || dayMark(goal, days, key, today) !== 'met') return count;
    count += 1;
  }
}

/** The most past periods that a goal card shows. */
export const PAST_PERIODS = 4;

/**
 * The past periods of a longer goal that repeats, the oldest first: true when
 * the period was met. No period before the one in which the person made the
 * goal. A period uses the amount that its last day record kept.
 */
export function pastPeriods(goal: Goal, days: Days, today: string): boolean[] {
  const {period} = goal;
  if (!period?.repeat) return [];
  const {index: now, phase} = goalWindow(goal, today);
  if (phase !== 'active') return [];
  const made = madeDay(goal);
  const first = made ? goalWindow(goal, made).index : 0;
  const oldest = addDays(today, -MAX_START_PAST);
  const out: boolean[] = [];
  for (let i = Math.max(first, now - PAST_PERIODS); i < now; i++) {
    const {start, end} = periodAt(period, i);
    // The store does not have all the days of this period now.
    if (start < oldest) continue;
    let {target} = goal;
    for (let ago = 0; ago < period.days; ago++) {
      const kept = keptSpec(goal, days[addDays(end, -ago)]);
      if (kept) {
        target = kept.target;
        break;
      }
    }
    out.push(score(target, sumOfDays(goal, days, start, end)).met);
  }
  return out;
}

/** True when the person has daily goals and met every one of them today. */
export function dailyGoalsMet(
  goals: readonly Goal[],
  days: Days,
  today: string,
): boolean {
  const daily = goals.filter(isDaily);
  return daily.length > 0 && daily.every(g => progress(g, days, today).met);
}

/** True when the person started one of the daily goals today. */
export function dailyGoalsStarted(
  goals: readonly Goal[],
  days: Days,
  today: string,
): boolean {
  return goals.some(g => isDaily(g) && progress(g, days, today).ratio > 0);
}
