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
  dayKey,
  dayMet,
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
    expect(progress(goal({target: 10}), day)).toMatchObject({
      value: 10,
      ratio: 1,
      met: true,
    });
    expect(progress(goal({target: 20}), day)).toMatchObject({
      value: 10,
      ratio: 0.5,
      met: false,
    });
  });

  it('meets the day only when every goal is met', () => {
    const goals = [
      goal({id: 'a', target: 10}),
      goal({id: 'b', activity: 'read', unit: 'pages', target: 3}),
    ];
    expect(dayMet(goals, day)).toBe(false);
    expect(dayMet([goals[0]], day)).toBe(true);
    expect(dayMet([], day)).toBe(false);
  });
});

describe('week and days in a row', () => {
  const goals = [goal({target: 5})];
  const today = new Date(2026, 11, 19, 15, 0, 0);
  const met = (key: string): DayActivity => ({
    ...emptyDay(key),
    listen: {seconds: 600, ranges: []},
  });

  it('lists the last seven days, today last', () => {
    const week = lastSevenDays(goals, {}, today);
    expect(week).toHaveLength(7);
    expect(week[6]).toMatchObject({day: '2026-12-19', isToday: true});
    expect(week[0].day).toBe('2026-12-13');
  });

  it('counts a run that ends today', () => {
    const days = {
      '2026-12-17': met('2026-12-17'),
      '2026-12-18': met('2026-12-18'),
      '2026-12-19': met('2026-12-19'),
    };
    expect(daysInARow(goals, days, today)).toBe(3);
  });

  it('keeps yesterday’s run while today is not met yet', () => {
    const days = {
      '2026-12-17': met('2026-12-17'),
      '2026-12-18': met('2026-12-18'),
    };
    expect(daysInARow(goals, days, today)).toBe(2);
  });

  it('stops at a missed day and is 0 with no goals', () => {
    const days = {
      '2026-12-16': met('2026-12-16'),
      '2026-12-18': met('2026-12-18'),
    };
    expect(daysInARow(goals, days, today)).toBe(1);
    expect(daysInARow([], days, today)).toBe(0);
  });

  it('formats local day keys', () => {
    expect(dayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});
