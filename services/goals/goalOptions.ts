// @ai-generated
/**
 * The presets, limits and steps of each goal unit (design-spec.md §3), and
 * the parse of a typed amount. The store and the goal sheet read them.
 */
import {TOTAL_AYAHS, TOTAL_PAGES} from './quranData';
import type {Goal, GoalActivity, GoalPeriodKind, GoalUnit} from './types';

type Presets = readonly [number, number, number, number];

export interface UnitOptions {
  /** The presets of a daily goal. */
  presets: Presets;
  /** The limits of one day; a longer goal takes `max` times its days. */
  min: number;
  max: number;
  step: number;
}

export const UNIT_OPTIONS: Record<GoalUnit, UnitOptions> = {
  minutes: {presets: [10, 20, 30, 60], min: 1, max: 600, step: 1},
  ayahs: {presets: [10, 20, 40, 100], min: 1, max: TOTAL_AYAHS, step: 1},
  pages: {presets: [2, 5, 10, 20], min: 1, max: TOTAL_PAGES, step: 1},
  juz: {presets: [0.25, 0.5, 1, 2], min: 0.25, max: 30, step: 0.25},
};

/** The presets of a longer goal (#2076). */
const PERIOD_PRESETS: Record<GoalPeriodKind, Record<GoalUnit, Presets>> = {
  weekly: {
    minutes: [60, 120, 180, 300],
    ayahs: [50, 100, 200, 500],
    pages: [10, 20, 50, 100],
    juz: [1, 2, 5, 7],
  },
  custom: {
    minutes: [300, 600, 900, 1800],
    ayahs: [500, 1000, 3000, TOTAL_AYAHS],
    pages: [100, 200, 300, TOTAL_PAGES],
    juz: [5, 10, 15, 30],
  },
};

export function presetsFor(unit: GoalUnit, every?: GoalPeriodKind): Presets {
  return every ? PERIOD_PRESETS[every][unit] : UNIT_OPTIONS[unit].presets;
}

/** The order in which a new goal picks its first free kind and unit (§3). */
export const NEW_GOAL_ORDER: ReadonlyArray<{
  activity: GoalActivity;
  unit: GoalUnit;
  target: number;
}> = [
  {activity: 'listen', unit: 'minutes', target: 20},
  {activity: 'read', unit: 'pages', target: 10},
  {activity: 'listen', unit: 'ayahs', target: 20},
  {activity: 'read', unit: 'juz', target: 0.5},
  {activity: 'read', unit: 'ayahs', target: 20},
];

/** The first kind and unit that no daily goal has yet. */
export function firstFreeGoal(goals: readonly Goal[]): {
  activity: GoalActivity;
  unit: GoalUnit;
  target: number;
} {
  return (
    NEW_GOAL_ORDER.find(
      o =>
        !goals.some(
          g => !g.period && g.activity === o.activity && g.unit === o.unit,
        ),
    ) ?? NEW_GOAL_ORDER[0]
  );
}

/** The largest amount of a goal of `days` days. */
export function maxAmount(unit: GoalUnit, days = 1): number {
  return UNIT_OPTIONS[unit].max * days;
}

/** A value clamped to the limits of the unit and rounded to its step. */
export function clampAmount(unit: GoalUnit, value: number, days = 1): number {
  const {min, step} = UNIT_OPTIONS[unit];
  const max = maxAmount(unit, days);
  if (!Number.isFinite(value)) return min;
  const stepped = Math.round(value / step) * step;
  return Math.min(max, Math.max(min, Math.round(stepped * 100) / 100));
}

const DIGIT_BASES = [0x0660, 0x06f0]; // Arabic-Indic, Extended Arabic-Indic

/**
 * A typed amount: ASCII, Arabic-Indic or Extended Arabic-Indic digits, with
 * ".", "," or the Arabic decimal mark. NaN when it is not a number.
 */
export function parseAmount(text: string): number {
  let ascii = '';
  for (const ch of text.trim()) {
    const code = ch.codePointAt(0) ?? 0;
    const base = DIGIT_BASES.find(b => code >= b && code <= b + 9);
    if (base !== undefined) ascii += String(code - base);
    else if (ch === '٫' || ch === ',' || ch === '.') ascii += '.';
    else if (ch === '٬' || ch === ' ') continue;
    else ascii += ch;
  }
  if (!/^\d*\.?\d*$/.test(ascii) || ascii === '' || ascii === '.') return NaN;
  return Number(ascii);
}
