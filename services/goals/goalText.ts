// @ai-generated
/**
 * The words of a goal (Goals MVP, #1839): its name, its sentence and its
 * short amount. One place, so that the card, the screen, the sheet, the
 * reader pill and the "Goal met" toast say the same thing.
 */
import type {TFunction} from 'i18next';
import i18n from 'i18next';
import branding from '@/config/branding';
import {decimalSeparator} from '@/i18n/format';
import type {Goal, GoalActivity, GoalUnit} from '@/services/goals/types';

type T = TFunction<['qariah']> | typeof i18n.t;

/**
 * A goal amount: a whole number, or up to two decimals (juz) with the
 * decimal mark of the language. The digits stay ASCII: `t()` localizes them
 * (i18n/index.ts, `localizedDigits`).
 */
export function formatGoalNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  const text = String(Math.round(value * 100) / 100);
  return text.replace('.', decimalSeparator());
}

/** "20 min", "5 pages", "0.5 juz". */
export function shortAmount(t: T, unit: GoalUnit, value: number): string {
  const tt = t as typeof i18n.t;
  switch (unit) {
    case 'minutes':
      return tt('qariah:goals.short.minutes', {count: Math.floor(value)});
    case 'ayahs':
      return tt('qariah:goals.short.ayahs', {count: Math.floor(value)});
    case 'pages':
      return tt('qariah:goals.short.pages', {count: Math.floor(value)});
    case 'juz':
      return tt('qariah:goals.short.juz', {num: formatGoalNumber(value)});
  }
}

/** "Listen 20 minutes", "Read 5 pages". */
export function goalName(
  t: T,
  goal: Pick<Goal, 'activity' | 'unit' | 'target'>,
): string {
  const tt = t as typeof i18n.t;
  const count = goal.target;
  if (goal.activity === 'listen') {
    return goal.unit === 'ayahs'
      ? tt('qariah:goals.name.listenAyahs', {count})
      : tt('qariah:goals.name.listenMinutes', {count});
  }
  if (goal.unit === 'juz') {
    return tt('qariah:goals.name.readJuz', {num: formatGoalNumber(count)});
  }
  return goal.unit === 'ayahs'
    ? tt('qariah:goals.name.readAyahs', {count})
    : tt('qariah:goals.name.readPages', {count});
}

/** "Read 5 pages each day". */
export function goalSentence(
  t: T,
  goal: Pick<Goal, 'activity' | 'unit' | 'target'>,
): string {
  return (t as typeof i18n.t)('qariah:goals.sentence', {
    goal: goalName(t, goal),
  });
}

/** "14 / 20 min". */
export function goalCell(t: T, goal: Goal, value: number): string {
  return (t as typeof i18n.t)('qariah:goals.cell', {
    value: formatGoalNumber(value),
    target: shortAmount(t, goal.unit, goal.target),
  });
}

/** "Listen" or "Read". */
export function kindLabel(t: T, activity: GoalActivity): string {
  const tt = t as typeof i18n.t;
  return activity === 'listen'
    ? tt('qariah:goals.kind.listen')
    : tt('qariah:goals.kind.read');
}

/** The options that make `{{appName}}` the language's app name. */
export const APP_NAME = {appName: branding.appName} as const;

/** "just now", "5m ago", "yesterday" (the keys of the Continue Reading row). */
export function relativeTime(t: T, ts: number, now = Date.now()): string {
  const tt = t as typeof i18n.t;
  const min = Math.floor((now - ts) / 60_000);
  if (min < 1) return tt('qariah:recent.justNow');
  if (min < 60) return tt('qariah:recent.minutesAgo', {count: min});
  const hr = Math.floor(min / 60);
  if (hr < 24) return tt('qariah:recent.hoursAgo', {count: hr});
  const day = Math.floor(hr / 24);
  if (day === 1) return tt('qariah:recent.yesterday');
  if (day < 7) return tt('qariah:recent.daysAgo', {count: day});
  const wk = Math.floor(day / 7);
  if (wk < 5) return tt('qariah:recent.weeksAgo', {count: wk});
  return tt('qariah:recent.longAgo');
}
