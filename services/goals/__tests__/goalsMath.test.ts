// @ai-generated
import {
  ayahIndex,
  ayahOfIndex,
  juzOfPage,
  pageRange,
  pagesInJuz,
  surahRange,
} from '../quranIndex';
import {
  addRanges,
  countAyahs,
  normalizeRanges,
  subtractRanges,
  toQfRanges,
} from '../ranges';
import {
  dailyGoalsMet,
  dailyGoalsStarted,
  dayKey,
  daysInARow,
  lastSevenDays,
  progress,
  unitValue,
} from '../progress';
import {emptyDay, type DayActivity, type Goal} from '../types';

function goal(partial: Partial<Goal>): Goal {
  return {
    id: 'g1',
    activity: 'listen',
    unit: 'minutes',
    target: 10,
    createdAt: '2026-12-19T00:00:00.000Z',
    ...partial,
  };
}

describe('quranIndex', () => {
  it('maps verse keys to global indices and back', () => {
    expect(ayahIndex(1, 1)).toBe(1);
    expect(ayahIndex(1, 7)).toBe(7);
    expect(ayahIndex(2, 1)).toBe(8);
    expect(ayahIndex(114, 6)).toBe(6236);
    expect(ayahIndex(1, 8)).toBeNull();
    expect(ayahIndex(0, 1)).toBeNull();
    expect(ayahOfIndex(8)).toEqual([2, 1]);
    expect(ayahOfIndex(6236)).toEqual([114, 6]);
    expect(ayahOfIndex(6237)).toBeNull();
  });

  it('gives the ayahs of a page and a surah', () => {
    expect(pageRange(1)).toEqual([1, 7]); // al-Fatihah
    expect(pageRange(2)).toEqual([8, 12]); // al-Baqarah 1–5
    expect(pageRange(604)?.[1]).toBe(6236);
    expect(pageRange(605)).toBeNull();
    expect(surahRange(112)).toEqual([ayahIndex(112, 1), ayahIndex(112, 4)]);
  });

  it('knows the juz of a page and the pages of a juz', () => {
    expect(juzOfPage(1)).toBe(1);
    expect(juzOfPage(21)).toBe(1);
    expect(juzOfPage(22)).toBe(2);
    expect(juzOfPage(604)).toBe(30);
    expect(pagesInJuz(1)).toBe(21);
    expect(pagesInJuz(2)).toBe(20);
    expect(pagesInJuz(30)).toBe(23);
  });
});

describe('ranges', () => {
  it('merges overlapping and touching ranges', () => {
    expect(
      normalizeRanges([
        [5, 9],
        [1, 3],
        [4, 4],
        [20, 21],
      ]),
    ).toEqual([
      [1, 9],
      [20, 21],
    ]);
    expect(addRanges([[1, 2]], [[2, 5]])).toEqual([[1, 5]]);
  });

  it('counts distinct ayahs', () => {
    expect(
      countAyahs([
        [1, 7],
        [3, 9],
      ]),
    ).toBe(9);
  });

  it('subtracts ranges', () => {
    expect(subtractRanges([[1, 10]], [[3, 4]])).toEqual([
      [1, 2],
      [5, 10],
    ]);
    expect(subtractRanges([[1, 10]], [[1, 10]])).toEqual([]);
    expect(subtractRanges([[1, 10]], [])).toEqual([[1, 10]]);
  });

  it('writes Quran Foundation range strings split at each surah', () => {
    expect(toQfRanges([[1, 7]])).toEqual(['1:1-1:7']);
    expect(toQfRanges([[6, 9]])).toEqual(['1:6-1:7', '2:1-2:2']);
  });
});

describe('progress', () => {
  const day: DayActivity = {
    day: '2026-12-19',
    listen: {seconds: 610, ranges: [[1, 7]]},
    read: {seconds: 120, ranges: [[1, 12]], pages: [1, 2, 2]},
  };

  it('computes each unit', () => {
    expect(unitValue(day, 'listen', 'minutes')).toBe(10);
    expect(unitValue(day, 'listen', 'ayahs')).toBe(7);
    expect(unitValue(day, 'read', 'pages')).toBe(2);
    expect(unitValue(day, 'read', 'ayahs')).toBe(12);
    // Juz 1 has 21 pages: 2 pages = 0.0952…
    expect(unitValue(day, 'read', 'juz')).toBe(0.1);
    expect(unitValue(day, 'listen', 'pages')).toBe(0);
  });

  it('caps the ratio and says when a goal is met', () => {
    const days = {[day.day]: day};
    expect(progress(goal({target: 10}), days, day.day)).toMatchObject({
      value: 10,
      ratio: 1,
      met: true,
    });
    expect(progress(goal({target: 20}), days, day.day)).toMatchObject({
      value: 10,
      ratio: 0.5,
      met: false,
    });
  });

  it('meets the day only when every daily goal is met', () => {
    const days = {[day.day]: day};
    const met = goal({id: 'a', target: 10});
    const pages = goal({id: 'b', activity: 'read', unit: 'pages', target: 3});
    const week = goal({
      id: 'c',
      target: 500,
      period: {kind: 'weekly', start: day.day, days: 7, repeat: true},
    });
    expect(dailyGoalsMet([met, pages], days, day.day)).toBe(false);
    expect(dailyGoalsMet([met], days, day.day)).toBe(true);
    expect(dailyGoalsMet([], days, day.day)).toBe(false);
    // A longer goal does not hold back the day, and is not a daily goal.
    expect(dailyGoalsMet([met, week], days, day.day)).toBe(true);
    expect(dailyGoalsMet([week], days, day.day)).toBe(false);
    expect(dailyGoalsStarted([pages], days, day.day)).toBe(true);
    expect(dailyGoalsStarted([week], days, day.day)).toBe(false);
    expect(dailyGoalsStarted([met], {}, day.day)).toBe(false);
  });
});

describe('the last seven days of a daily goal (#2076)', () => {
  const today = '2026-12-19';
  const OLD = '2026-11-01T12:00:00.000Z';
  const listen5 = goal({target: 5, createdAt: OLD});
  const record = (
    key: string,
    minutes: number,
    kept?: DayActivity['goals'],
  ): DayActivity => ({
    ...emptyDay(key),
    listen: {seconds: minutes * 60, ranges: []},
    ...(kept ? {goals: kept} : {}),
  });
  const of = (...records: DayActivity[]) =>
    Object.fromEntries(records.map(d => [d.day, d]));
  const marks = (g: Goal, days: Record<string, DayActivity>) =>
    lastSevenDays(g, days, today).map(d => d.mark);
  const spec = (target: number) => ({
    activity: 'listen' as const,
    unit: 'minutes' as const,
    target,
  });

  it('lists the days with today last', () => {
    const week = lastSevenDays(listen5, {}, today);
    expect(week).toHaveLength(7);
    expect(week[0]).toMatchObject({day: '2026-12-13', weekday: 0});
    expect(week[6]).toMatchObject({day: today, weekday: 6, isToday: true});
  });

  it('marks each day: met, in part, missed; today with nothing is not missed', () => {
    const days = of(record('2026-12-16', 5), record('2026-12-18', 2));
    expect(marks(listen5, days)).toEqual([
      'missed',
      'missed',
      'missed',
      'met',
      'missed',
      'partial',
      'none',
    ]);
    expect(marks(listen5, of(record(today, 1)))[6]).toBe('partial');
    expect(marks(listen5, of(record(today, 6)))[6]).toBe('met');
  });

  it('scores each goal by itself', () => {
    const pages = goal({
      id: 'r',
      activity: 'read',
      unit: 'pages',
      target: 2,
      createdAt: OLD,
    });
    const days = of(record('2026-12-18', 10));
    expect(marks(listen5, days)[5]).toBe('met');
    expect(marks(pages, days)[5]).toBe('missed');
  });

  it('does not mark the day that made the goal, or a day before it', () => {
    const made = goal({
      target: 5,
      createdAt: new Date(2026, 11, 17, 23, 30).toISOString(),
    });
    expect(marks(made, {})).toEqual([
      'none',
      'none',
      'none',
      'none',
      'none',
      'missed',
      'none',
    ]);
    expect(marks(goal({createdAt: 'bad'}), {})).toEqual(Array(7).fill('none'));
  });

  it('scores a past day against the amount that its record kept', () => {
    const days = of(
      record('2026-12-17', 10, [spec(20)]),
      record('2026-12-18', 10, [spec(5)]),
      // Today always has the amount of now.
      record(today, 10, [spec(20)]),
    );
    expect(marks(listen5, days).slice(4)).toEqual(['partial', 'met', 'met']);
  });

  it('a day whose record has no such goal is empty', () => {
    const other = {...spec(5), every: 'weekly' as const};
    const days = of(
      record('2026-12-16', 10, []),
      record('2026-12-17', 10, [{...spec(20), unit: 'ayahs'}]),
      record('2026-12-18', 10, [other]),
    );
    expect(marks(listen5, days).slice(3, 6)).toEqual(['none', 'none', 'none']);
  });

  it('a day before the goal was changed counts when its record has the goal', () => {
    const fresh = goal({
      target: 5,
      createdAt: new Date(2026, 11, 18, 9).toISOString(),
    });
    const days = of(
      record('2026-12-16', 0, [spec(5)]),
      record('2026-12-15', 0),
    );
    expect(marks(fresh, days).slice(2, 4)).toEqual(['none', 'missed']);
  });

  it('counts the days in a row, and keeps the run while today is open', () => {
    const three = ['2026-12-16', '2026-12-17', '2026-12-18'];
    const days = of(...three.map(d => record(d, 6)));
    expect(daysInARow(listen5, days, today)).toBe(3);
    const withToday = {...days, ...of(record(today, 6))};
    expect(daysInARow(listen5, withToday, today)).toBe(4);
    // The amount of now is larger; the kept amounts of the past still count.
    const kept = of(...three.map(d => record(d, 6, [spec(5)])));
    expect(daysInARow(goal({target: 20}), kept, today)).toBe(3);
  });

  it('the run stops at a day in part and at a missed day', () => {
    const days = of(
      record('2026-12-16', 6),
      record('2026-12-17', 2),
      record('2026-12-18', 6),
    );
    expect(daysInARow(listen5, days, today)).toBe(1);
    expect(daysInARow(listen5, {}, today)).toBe(0);
  });

  it('formats local day keys', () => {
    expect(dayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});
