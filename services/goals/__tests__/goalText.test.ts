// @ai-generated
// The words of a goal (#2076).
import i18n from 'i18next';
import '@/i18n';
import {
  goalSentence,
  paceLine,
  pastLine,
  progressLine,
  ringLine,
} from '../goalText';
import {pastPeriods, progress} from '../progress';
import {ramadanPeriod, RAMADANS} from '../ramadan';
import {emptyDay, type Goal, type GoalPeriod} from '../types';

const TODAY = '2026-12-26';
const goal = (period?: GoalPeriod, over: Partial<Goal> = {}): Goal => ({
  id: 'g',
  activity: 'listen',
  unit: 'minutes',
  target: 180,
  createdAt: new Date(2026, 10, 1, 9).toISOString(),
  ...(period ? {period} : {}),
  ...over,
});
const week: GoalPeriod = {
  kind: 'weekly',
  start: '2026-12-21',
  days: 7,
  repeat: true,
};
const custom = (start: string, days: number, repeat = false): GoalPeriod => ({
  kind: 'custom',
  start,
  days,
  repeat,
});
const juz = {activity: 'read', unit: 'juz', target: 30} as const;
const listened = (minutes: number) => ({
  '2026-12-21': {
    ...emptyDay('2026-12-21'),
    listen: {seconds: minutes * 60, ranges: []},
  },
});
const t = i18n.t;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('the sentence of a goal', () => {
  it.each<[Goal, string]>([
    [goal(), 'Listen 180 minutes each day'],
    [goal(week), 'Listen 180 minutes each week'],
    [goal(custom(TODAY, 30), juz), 'Read 30 juz in 30 days'],
    [goal(custom(TODAY, 30, true), juz), 'Read 30 juz every 30 days'],
    [goal(ramadanPeriod(RAMADANS[0]), juz), 'Read 30 juz in Ramadan'],
  ])('sentence %#', (g, text) => {
    expect(goalSentence(t, g)).toBe(text);
  });
});

describe('the lines of a goal card', () => {
  const at = (g: Goal, minutes = 0, today = TODAY) =>
    progress(g, listened(minutes), today);

  it('a week that is less than on track', () => {
    const p = at(goal(week), 130);
    expect(progressLine(t, p)).toBe('130 of 180 min · 2 days left');
    expect(paceLine(t, p)).toBe('25 min more today to be on track');
    expect(ringLine(t, p)).toBe('25 min more');
  });

  it('a large gap has no "today"', () => {
    expect(paceLine(t, at(goal(week), 20))).toBe('135 min to be on track');
  });

  it('on track, on the last day, and met', () => {
    expect(paceLine(t, at(goal(week), 160))).toBe('On track');
    const last = at(goal(week), 100, '2026-12-27');
    expect(progressLine(t, last)).toBe('100 of 180 min · last day');
    expect(paceLine(t, at(goal(week), 200))).toBeNull();
    expect(ringLine(t, at(goal(week), 200, '2026-12-27'))).toBe('Last day');
  });

  it('before the start and after the end', () => {
    const later = at(goal(custom('2027-02-08', 29), juz));
    expect(progressLine(t, later)).toBe('Starts on Monday, February 8');
    expect(ringLine(t, later)).toBe('Starts Feb 8');
    expect(progressLine(t, at(goal(custom('2026-12-20', 4)), 26))).toBe(
      'Ended on December 23 · 26 of 180 min',
    );
  });

  it('the last periods: one has its name, more have a count', () => {
    const g = goal(week, {
      createdAt: new Date(2026, 11, 15, 9).toISOString(),
      period: {...week, start: '2026-12-14'},
    });
    expect(pastLine(t, g, pastPeriods(g, {}, TODAY))).toBe('Last week');
    expect(pastLine(t, g, [true, false, true])).toBe(
      'Met 2 of the last 3 weeks',
    );
    expect(pastLine(t, goal(custom(TODAY, 9, true)), [true, true])).toBe(
      'Met 2 of the last 2 periods',
    );
  });
});

describe('Arabic', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('ar');
  });
  afterAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('has every sentence, with no English and no key', () => {
    const goals = [
      goal(),
      goal(week),
      goal(custom(TODAY, 30), juz),
      goal(custom(TODAY, 30, true), juz),
      goal(ramadanPeriod(RAMADANS[0]), juz),
    ];
    const texts = goals.flatMap(g => {
      const p = progress(g, listened(130), TODAY);
      return [
        goalSentence(i18n.t, g),
        paceLine(i18n.t, p),
        // The date of a future goal has the language of the app start (`en` here).
        p.window.phase === 'future' ? null : ringLine(i18n.t, p),
      ];
    });
    for (const text of texts) {
      if (text) expect(text).not.toMatch(/[A-Za-z{}]/);
    }
  });
});
