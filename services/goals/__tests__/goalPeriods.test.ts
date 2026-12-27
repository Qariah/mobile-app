// @ai-generated
// Weekly, custom and Ramadan goals (#2076): the periods, the pace, the past.
import {addDays, daysBetween, isDayKey} from '../calendar';
import {
  goalWindow,
  isEnded,
  isGone,
  minDays,
  samePeriod,
  startLimits,
} from '../period';
import {pastPeriods, progress} from '../progress';
import {
  hasRamadanGoal,
  RAMADANS,
  ramadanEnd,
  ramadanForButton,
  ramadanOfPeriod,
  ramadanPeriod,
} from '../ramadan';
import {
  emptyDay,
  type DayActivity,
  type Goal,
  type GoalPeriod,
  type GoalSpec,
} from '../types';

const weekly = (start: string): GoalPeriod => ({
  kind: 'weekly',
  start,
  days: 7,
  repeat: true,
});
const custom = (start: string, days: number, repeat = false): GoalPeriod => ({
  kind: 'custom',
  start,
  days,
  repeat,
});
const goal = (period: GoalPeriod, over: Partial<Goal> = {}): Goal => ({
  id: 'g',
  activity: 'listen',
  unit: 'minutes',
  target: 180,
  createdAt: new Date(2026, 10, 1, 9).toISOString(),
  period,
  ...over,
});
const listened = (
  day: string,
  minutes: number,
  goals?: GoalSpec[],
): DayActivity => ({
  ...emptyDay(day),
  listen: {seconds: minutes * 60, ranges: []},
  ...(goals ? {goals} : {}),
});
const of = (...records: DayActivity[]) =>
  Object.fromEntries(records.map(d => [d.day, d]));

describe('calendar days', () => {
  it('counts days over a month, a year and a clock change', () => {
    expect(daysBetween('2026-12-26', '2027-02-08')).toBe(44);
    // The clock changes on March 14 and November 1, 2026 in the USA.
    expect(daysBetween('2026-03-13', '2026-03-16')).toBe(3);
    expect(daysBetween('2026-11-02', '2026-10-31')).toBe(-2);
    expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
    expect(addDays('2026-03-15', -1)).toBe('2026-03-14');
  });

  it('knows a real day', () => {
    expect(isDayKey('2028-02-29')).toBe(true);
    expect(isDayKey('2027-02-29')).toBe(false);
    expect(isDayKey('2027-2-9')).toBe(false);
    expect(isDayKey(undefined)).toBe(false);
  });
});

describe('goalWindow', () => {
  it('a daily goal is today', () => {
    expect(goalWindow({}, '2026-12-26')).toMatchObject({
      phase: 'active',
      start: '2026-12-26',
      end: '2026-12-26',
      daysLeft: 1,
    });
  });

  it('a week starts on its own weekday, and today counts as a day left', () => {
    // Monday, December 21. Saturday is day 6 of 7.
    expect(goalWindow({period: weekly('2026-12-21')}, '2026-12-26')).toEqual({
      phase: 'active',
      index: 0,
      start: '2026-12-21',
      end: '2026-12-27',
      days: 7,
      dayNumber: 6,
      daysLeft: 2,
    });
    expect(
      goalWindow({period: weekly('2026-12-21')}, '2026-12-28'),
    ).toMatchObject({index: 1, start: '2026-12-28', dayNumber: 1, daysLeft: 7});
  });

  it('a custom goal: before, in and after its days', () => {
    const period = custom('2027-02-08', 29);
    expect(goalWindow({period}, '2027-02-07').phase).toBe('future');
    expect(goalWindow({period}, '2027-02-08')).toMatchObject({
      phase: 'active',
      dayNumber: 1,
      daysLeft: 29,
    });
    expect(goalWindow({period}, '2027-03-08')).toMatchObject({
      phase: 'active',
      daysLeft: 1,
    });
    expect(goalWindow({period}, '2027-03-09')).toMatchObject({
      phase: 'ended',
      end: '2027-03-08',
      daysLeft: 0,
    });
    expect(isEnded({period}, '2027-03-09')).toBe(true);
    expect(isGone({period}, '2027-03-15')).toBe(false);
    expect(isGone({period}, '2027-03-16')).toBe(true);
  });

  it('a goal that repeats never ends', () => {
    const period = custom('2026-12-01', 10, true);
    expect(goalWindow({period}, '2027-06-01').phase).toBe('active');
    expect(isEnded({period}, '2027-06-01')).toBe(false);
  });

  it('the same weeks from another start are the same period', () => {
    const today = '2026-12-26';
    const same = (a?: GoalPeriod, b?: GoalPeriod) => samePeriod(a, b, today);
    expect(same(weekly('2026-11-02'), weekly('2026-12-21'))).toBe(true);
    expect(same(weekly('2026-11-02'), weekly('2026-12-22'))).toBe(false);
    expect(same(custom('2026-12-21', 7, true), weekly('2026-12-21'))).toBe(
      false,
    );
    expect(same(undefined, undefined)).toBe(true);
    expect(same(undefined, weekly('2026-12-21'))).toBe(false);
  });
});

describe('the start day and the length', () => {
  const today = '2026-12-26';
  it('a week starts on one of the last 7 days, or in the next year', () => {
    expect(startLimits('weekly', 30, false, today)).toEqual({
      min: '2026-12-20',
      max: '2027-12-26',
    });
  });

  it('a one-time goal ends today or later', () => {
    expect(startLimits('custom', 30, false, today).min).toBe('2026-11-27');
    expect(startLimits('custom', 30, true, today).min).toBe('2026-08-28');
    expect(minDays('2026-12-21', false, today)).toBe(6);
    expect(minDays('2026-12-21', true, today)).toBe(2);
    expect(minDays('2027-02-08', false, today)).toBe(2);
  });
});

describe('the progress and the pace of a longer goal', () => {
  const week = goal(weekly('2026-12-21'));

  it('adds the days of the period, seconds first', () => {
    const days = of(
      listened('2026-12-20', 500), // the week before
      listened('2026-12-21', 60.5),
      listened('2026-12-24', 69.5),
    );
    expect(progress(week, days, '2026-12-26')).toMatchObject({
      value: 130,
      met: false,
      // Day 6 of 7: 180 × 6 / 7 = 154.3, so 155 minutes at the end of today.
      pace: {ratio: 155 / 180, behind: 25, today: true},
    });
  });

  it('on track: nothing more to do', () => {
    const days = of(listened('2026-12-21', 155));
    expect(progress(week, days, '2026-12-26').pace?.behind).toBe(0);
  });

  it('a gap of more than two days of the goal is not for today', () => {
    // Two days of the goal are 51.4 minutes.
    const gap = (minutes: number) =>
      progress(week, of(listened('2026-12-21', minutes)), '2026-12-26').pace;
    expect(gap(104)).toMatchObject({behind: 51, today: true});
    expect(gap(103)).toMatchObject({behind: 52, today: false});
  });

  it('no pace for a met goal, before the start and after the end', () => {
    const met = progress(week, of(listened('2026-12-21', 200)), '2026-12-26');
    expect(met).toMatchObject({met: true, ratio: 1, pace: null});
    const later = goal(custom('2027-02-08', 29));
    expect(
      progress(later, of(listened('2026-12-26', 60)), '2026-12-26'),
    ).toMatchObject({value: 0, pace: null});
    const ended = goal(custom('2026-12-01', 5));
    expect(
      progress(ended, of(listened('2026-12-03', 60)), '2026-12-08'),
    ).toMatchObject({value: 60, pace: null});
  });

  it('juz: a quarter is the step, and a page counts once a day', () => {
    const ramadan = goal(custom('2027-02-08', 29), {
      activity: 'read',
      unit: 'juz',
      target: 30,
    });
    // Day 13 of 29: 13.45 juz, so 13.5.
    expect(progress(ramadan, {}, '2027-02-20').pace).toEqual({
      ratio: 13.5 / 30,
      behind: 13.5,
      today: false,
    });
    const page = (day: string): DayActivity => ({
      ...emptyDay(day),
      read: {seconds: 0, ranges: [], pages: [22, 22, 23]},
    });
    const pages = {...ramadan, unit: 'pages' as const, target: 100};
    expect(
      progress(pages, of(page('2027-02-08'), page('2027-02-09')), '2027-02-10')
        .value,
    ).toBe(4);
  });
});

describe('the last periods of a goal', () => {
  const today = '2026-12-26';
  const week = goal(weekly('2026-11-02'));
  const spec: GoalSpec = {
    activity: 'listen',
    unit: 'minutes',
    target: 60,
    every: 'weekly',
  };

  it('shows at most 4, the oldest first, and not the period of now', () => {
    const days = of(
      listened('2026-11-25', 180),
      listened('2026-12-08', 200),
      listened('2026-12-21', 500),
    );
    expect(pastPeriods(week, days, today)).toEqual([true, false, true, false]);
  });

  it('starts with the period in which the person made the goal', () => {
    const made = {...week, createdAt: new Date(2026, 11, 10, 9).toISOString()};
    expect(pastPeriods(made, {}, today)).toEqual([false, false]);
    const now = {...week, createdAt: new Date(2026, 11, 22, 9).toISOString()};
    expect(pastPeriods(now, {}, today)).toEqual([]);
  });

  it('uses the amount that the period had at its end', () => {
    const days = of(
      listened('2026-12-14', 30, [{...spec, target: 500}]),
      listened('2026-12-17', 40, [spec]),
    );
    expect(pastPeriods(week, days, today)).toEqual([false, false, false, true]);
    // The record of a daily goal of the same kind says nothing.
    const daily = of(listened('2026-12-17', 70, [{...spec, every: undefined}]));
    expect(pastPeriods(week, daily, today)[3]).toBe(false);
  });

  it('has none for a one-time goal, a daily goal and a goal of later', () => {
    expect(pastPeriods(goal(custom('2026-12-01', 5)), {}, today)).toEqual([]);
    expect(pastPeriods({...week, period: undefined}, {}, today)).toEqual([]);
    expect(pastPeriods(goal(weekly('2027-01-04')), {}, today)).toEqual([]);
  });

  it('leaves out a period that is older than the day records', () => {
    const long = goal(custom('2026-01-01', 90, true), {
      createdAt: new Date(2026, 0, 1).toISOString(),
    });
    // The period of now is Sep 28 to Dec 26. The one before starts on June 30.
    expect(pastPeriods(long, {}, today)).toEqual([]);
  });
});

describe('Ramadan', () => {
  it('has the dates of 2027: February 8 to March 8', () => {
    const [first] = RAMADANS;
    expect(first).toEqual({start: '2027-02-08', days: 29});
    expect(ramadanEnd(first)).toBe('2027-03-08');
  });

  // The table must match the calendar that it comes from.
  it('is the Umm al-Qura calendar of Node', () => {
    const month = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC',
    });
    const hijri = (day: string) =>
      month
        .formatToParts(new Date(`${day}T12:00:00Z`))
        .filter(p => p.type !== 'literal')
        .slice(0, 2)
        .map(p => p.value);
    for (const r of RAMADANS) {
      expect(hijri(r.start)).toEqual(['9', '1']);
      expect(hijri(addDays(ramadanEnd(r), 1))).toEqual(['10', '1']);
    }
  });

  it('has the dates of the next year too (add rows when this fails)', () => {
    const last = RAMADANS[RAMADANS.length - 1];
    const inAYear = addDays(new Date().toISOString().slice(0, 10), 365);
    expect(last.start > inAYear).toBe(true);
  });

  it('shows the button from 90 days before to the last day', () => {
    const on = (day: string) => ramadanForButton(day)?.start;
    expect(on('2026-11-09')).toBeUndefined();
    expect(on('2026-11-10')).toBe('2027-02-08');
    expect(on('2027-03-08')).toBe('2027-02-08');
    expect(on('2027-03-09')).toBeUndefined();
  });

  it('knows a Ramadan goal: each end within 2 days, one time', () => {
    const is = (start: string, days: number, repeat = false) =>
      ramadanOfPeriod(custom(start, days, repeat)) !== null;
    expect(is('2027-02-08', 29)).toBe(true);
    expect(is('2027-02-10', 29)).toBe(true); // 2 days late, 2 days longer
    expect(is('2027-02-06', 33)).toBe(true);
    expect(is('2027-02-11', 26)).toBe(false);
    expect(is('2027-02-08', 32)).toBe(false);
    expect(is('2027-02-08', 29, true)).toBe(false);
    expect(ramadanOfPeriod(weekly('2027-02-08'))).toBeNull();
    expect(ramadanOfPeriod(undefined)).toBeNull();
    const [first, second] = RAMADANS;
    const mine = [goal(ramadanPeriod(first))];
    expect(hasRamadanGoal(mine, first)).toBe(true);
    expect(hasRamadanGoal(mine, second)).toBe(false);
  });
});
