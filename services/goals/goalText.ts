// @ai-generated
/**
 * The words of a goal (Goals MVP, #1839): its name, its sentence and its
 * short amount. One place, so that the card, the screen, the sheet, the
 * reader pill and the "Goal met" toast say the same thing.
 */
import type {TFunction} from 'i18next';
import i18n from 'i18next';
import branding from '@/config/branding';
import {decimalSeparator, localizeDigits} from '@/i18n/format';
import {currentLanguage} from '@/i18n/language';
import {dateOfDay} from '@/services/goals/calendar';
import type {GoalWindow} from '@/services/goals/period';
import {ramadanOfPeriod} from '@/services/goals/ramadan';
import type {
  Goal,
  GoalActivity,
  GoalProgress,
  GoalUnit,
} from '@/services/goals/types';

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

/**
 * "Read 5 pages each day", "Listen 180 minutes each week", "Read 15 juz every
 * 30 days", "Read 15 juz in 30 days", "Read 30 juz in Ramadan".
 */
export function goalSentence(
  t: T,
  goal: Pick<Goal, 'activity' | 'unit' | 'target' | 'period'>,
): string {
  const tt = t as typeof i18n.t;
  const name = goalName(t, goal);
  const {period} = goal;
  if (!period) return tt('qariah:goals.sentence', {goal: name});
  if (period.kind === 'weekly') {
    return tt('qariah:goals.sentenceWeek', {goal: name});
  }
  if (ramadanOfPeriod(period)) {
    return tt('qariah:goals.sentenceRamadan', {goal: name});
  }
  return period.repeat
    ? tt('qariah:goals.sentenceEvery', {goal: name, count: period.days})
    : tt('qariah:goals.sentenceIn', {goal: name, count: period.days});
}

/** The sentence in the app language, for a caller with no `t` (a notice). */
export function goalSentenceNow(goal: Parameters<typeof goalSentence>[1]) {
  return goalSentence(i18n.t, goal);
}

const DATE_STYLES = {
  /** "Monday, February 8" */
  full: {weekday: 'long', month: 'long', day: 'numeric'},
  /** "February 8" */
  long: {month: 'long', day: 'numeric'},
  /** "Mon, Dec 21" */
  row: {weekday: 'short', month: 'short', day: 'numeric'},
  /** "Feb 8" */
  short: {month: 'short', day: 'numeric'},
  /** "Monday" */
  weekday: {weekday: 'long'},
  /** "M" */
  letter: {weekday: 'narrow'},
  /** "December 2026" */
  month: {month: 'long', year: 'numeric'},
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** A day in the app language. The key itself when `Intl` fails. */
export function goalDate(key: string, style: keyof typeof DATE_STYLES): string {
  try {
    // `Intl` gives Latin or Arabic digits for `ar`, by the phone.
    return localizeDigits(
      new Intl.DateTimeFormat(currentLanguage, DATE_STYLES[style]).format(
        dateOfDay(key),
      ),
    );
  } catch {
    return key;
  }
}

/** "2 days left", "last day". */
export function timeLeft(t: T, window: GoalWindow): string {
  const tt = t as typeof i18n.t;
  return window.daysLeft === 1
    ? tt('qariah:goals.lastDay')
    : tt('qariah:goals.left', {count: window.daysLeft});
}

/**
 * The line under the bar of a goal card: "6 of 10 pages today", "130 of 180
 * min · 2 days left", "Starts on Monday, February 8", "Ended on March 8 · 26
 * of 30 juz".
 */
export function progressLine(t: T, progress: GoalProgress): string {
  const tt = t as typeof i18n.t;
  const {goal, window} = progress;
  const amounts = {
    value: formatGoalNumber(progress.value),
    target: shortAmount(t, goal.unit, goal.target),
  };
  if (!goal.period) return tt('qariah:goals.progress', amounts);
  if (window.phase === 'future') {
    return tt('qariah:goals.starts', {date: goalDate(window.start, 'full')});
  }
  const done = tt('qariah:goals.periodProgress', amounts);
  return window.phase === 'ended'
    ? `${tt('qariah:goals.ended', {date: goalDate(window.end, 'long')})} · ${done}`
    : `${done} · ${timeLeft(t, window)}`;
}

/** "25 min more today to be on track", "On track"; null with no pace. */
export function paceLine(t: T, {goal, pace}: GoalProgress): string | null {
  const tt = t as typeof i18n.t;
  if (!pace) return null;
  if (pace.behind === 0) return tt('qariah:goals.onTrack');
  const amount = shortAmount(t, goal.unit, pace.behind);
  return pace.today
    ? tt('qariah:goals.moreToday', {amount})
    : tt('qariah:goals.moreToTrack', {amount});
}

/** The short line under a ring of the Listen card. */
export function ringLine(t: T, {goal, window, pace}: GoalProgress): string {
  const tt = t as typeof i18n.t;
  if (!goal.period) return tt('qariah:goals.card.title');
  if (window.phase === 'future') {
    return tt('qariah:goals.card.starts', {
      date: goalDate(window.start, 'short'),
    });
  }
  if (pace && pace.behind > 0) {
    return tt('qariah:goals.card.more', {
      amount: shortAmount(t, goal.unit, pace.behind),
    });
  }
  return window.daysLeft === 1
    ? tt('qariah:goals.card.lastDay')
    : timeLeft(t, window);
}

/** "Met 2 of the last 3 weeks", "Last week". */
export function pastLine(t: T, goal: Goal, past: readonly boolean[]): string {
  const tt = t as typeof i18n.t;
  const weekly = goal.period?.kind === 'weekly';
  if (past.length === 1) {
    return weekly ? tt('qariah:goals.lastWeek') : tt('qariah:goals.lastPeriod');
  }
  const counts = {
    count: past.length,
    num: formatGoalNumber(past.filter(Boolean).length),
  };
  return weekly
    ? tt('qariah:goals.pastWeeks', counts)
    : tt('qariah:goals.pastPeriods', counts);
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
