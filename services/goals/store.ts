// @ai-generated
/**
 * The persisted goals store (Qariah only): the goal list and one activity
 * record for each local day. Progress is not stored (progress.ts).
 *
 * The trackers (listenTracker.ts, readTracker.ts) add activity in batches, not
 * on each position tick, so a write to storage happens a few times a minute
 * at most.
 */
import {create} from 'zustand';
import {persist} from 'zustand/middleware';
import {persistStorage} from '@/utils/storage';
import {addRanges} from './ranges';
import {dayKey} from './calendar';
import {clampAmount} from './goalOptions';
import {
  cleanPeriod,
  isEnded,
  isGone,
  MAX_START_PAST,
  samePeriod,
} from './period';
import {goalSpecs} from './progress';
import {
  emptyDay,
  UNITS_FOR_ACTIVITY,
  type AyahRange,
  type DayActivity,
  type DaySyncState,
  type Goal,
  type GoalActivity,
  type GoalPeriod,
  type GoalUnit,
} from './types';

export const GOALS_STORE_NAME = 'qariah-goals-store';

/** Days older than this go at the next write (a custom goal needs 120). */
export const KEEP_DAYS = MAX_START_PAST;

/**
 * The most goals a person can have at one time: the Today card shows each
 * goal (critique.md, 31). A goal that starts later counts; an ended one does
 * not (#2076).
 */
export const MAX_GOALS = 3;

export interface GoalInput {
  activity: GoalActivity;
  unit: GoalUnit;
  target: number;
  /** Absent: a daily goal. */
  period?: GoalPeriod;
}

interface GoalsState {
  goals: Goal[];
  days: Record<string, DayActivity>;
  /**
   * For each goal, the first day of the period whose "Goal met" note showed
   * (or was skipped). One note for each goal in each period.
   */
  metIn: Record<string, string>;
  /** The person hid the first-run card on the Listen tab. */
  cardHidden: boolean;
  addGoal: (input: GoalInput) => Goal | null;
  /** Replaces what the goal asks for. */
  updateGoal: (id: string, input: GoalInput) => void;
  removeGoal: (id: string) => void;
  /** Removes the goals that ended long ago (period.ts, `isGone`). */
  removeGoneGoals: () => void;
  recordListen: (
    day: string,
    add: {seconds: number; ranges: readonly AyahRange[]},
  ) => void;
  recordRead: (
    day: string,
    add: {seconds: number; ranges: readonly AyahRange[]; pages: number[]},
  ) => void;
  markSent: (day: string, sent: DaySyncState) => void;
  markMet: (periods: Record<string, string>) => void;
  setCardHidden: (hidden: boolean) => void;
}

function newId(): string {
  return `g-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

/** A valid goal input, or null: the unit must fit the activity. */
export function cleanGoalInput(input: GoalInput): GoalInput | null {
  if (!UNITS_FOR_ACTIVITY[input.activity]?.includes(input.unit)) return null;
  const target = Number(input.target);
  if (!Number.isFinite(target) || target <= 0) return null;
  const period = input.period ? cleanPeriod(input.period) : undefined;
  if (period === null) return null;
  // Rounded to the step of the unit (juz: 0.25) and held to its limits.
  return {
    activity: input.activity,
    unit: input.unit,
    target: clampAmount(input.unit, target, period?.days),
    ...(period ? {period} : {}),
  };
}

/**
 * The goal that a new goal would double: one goal for each activity, unit and
 * period (critique.md, 32; #2076). An ended goal does not count.
 */
export function findSameGoal(
  goals: readonly Goal[],
  input: Pick<GoalInput, 'activity' | 'unit' | 'period'>,
  today: string,
  exceptId?: string,
): Goal | undefined {
  return goals.find(
    g =>
      g.id !== exceptId &&
      g.activity === input.activity &&
      g.unit === input.unit &&
      g.period?.kind === input.period?.kind &&
      !isEnded(g, today),
  );
}

/** The goals that count toward `MAX_GOALS`. */
export function openGoals(goals: readonly Goal[], today: string): Goal[] {
  return goals.filter(g => !isEnded(g, today));
}

/**
 * The goal with a new input. The days before now do not score a goal that
 * counted another thing, so `createdAt` starts again when more than the
 * amount changed.
 */
function changedGoal(goal: Goal, input: GoalInput, now: Date): Goal {
  const same =
    goal.activity === input.activity &&
    goal.unit === input.unit &&
    samePeriod(goal.period, input.period, dayKey(now));
  if (same) return {...goal, target: input.target};
  const {period: _, ...rest} = goal;
  return {...rest, ...input, createdAt: now.toISOString()};
}

function pruneDays(
  days: Record<string, DayActivity>,
  keepFrom: string,
): Record<string, DayActivity> {
  const out: Record<string, DayActivity> = {};
  for (const [key, value] of Object.entries(days)) {
    if (key >= keepFrom) out[key] = value;
  }
  return out;
}

function keepFromKey(today: string): string {
  const [y, m, d] = today.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  date.setDate(date.getDate() - KEEP_DAYS);
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Today's record keeps the goals now in effect, so tomorrow the day keeps its
 * result when the goals change (#1997). With no record today there is no
 * activity to score, so there is nothing to keep.
 */
function keepTodayGoals(
  days: Record<string, DayActivity>,
  goals: readonly Goal[],
): Record<string, DayActivity> {
  const key = dayKey(new Date());
  const record = days[key];
  if (!record) return days;
  return {...days, [key]: {...record, goals: goalSpecs(goals, key)}};
}

export const useGoalsStore = create<GoalsState>()(
  persist(
    (set, get) => ({
      goals: [],
      days: {},
      metIn: {},
      cardHidden: false,
      addGoal: input => {
        const clean = cleanGoalInput(input);
        if (!clean) return null;
        const today = dayKey(new Date());
        const same = findSameGoal(get().goals, clean, today);
        if (same) {
          get().updateGoal(same.id, clean);
          return get().goals.find(g => g.id === same.id) ?? null;
        }
        if (openGoals(get().goals, today).length >= MAX_GOALS) return null;
        const goal: Goal = {
          id: newId(),
          ...clean,
          createdAt: new Date().toISOString(),
        };
        set(s => {
          const goals = [...s.goals, goal];
          return {goals, days: keepTodayGoals(s.days, goals)};
        });
        return goal;
      },
      updateGoal: (id, input) => {
        const clean = cleanGoalInput(input);
        if (!clean) return;
        set(s => {
          const goals = s.goals.map(g =>
            g.id === id ? changedGoal(g, clean, new Date()) : g,
          );
          // The changed goal can be met again (goalMet.ts marks it at once
          // when it is met already).
          const {[id]: _, ...metIn} = s.metIn;
          return {goals, metIn, days: keepTodayGoals(s.days, goals)};
        });
      },
      removeGoal: id =>
        set(s => {
          const goals = s.goals.filter(g => g.id !== id);
          const {[id]: _, ...metIn} = s.metIn;
          return {goals, metIn, days: keepTodayGoals(s.days, goals)};
        }),
      removeGoneGoals: () => {
        const today = dayKey(new Date());
        for (const goal of get().goals) {
          if (isGone(goal, today)) get().removeGoal(goal.id);
        }
      },
      recordListen: (day, add) => {
        if (add.seconds <= 0 && add.ranges.length === 0) return;
        set(s => {
          const prev = s.days[day] ?? emptyDay(day);
          const next: DayActivity = {
            ...prev,
            goals: goalSpecs(s.goals, day),
            listen: {
              seconds: prev.listen.seconds + Math.max(0, add.seconds),
              ranges: addRanges(prev.listen.ranges, add.ranges),
            },
          };
          return {days: pruneDays({...s.days, [day]: next}, keepFromKey(day))};
        });
      },
      recordRead: (day, add) => {
        if (
          add.seconds <= 0 &&
          add.ranges.length === 0 &&
          add.pages.length === 0
        )
          return;
        set(s => {
          const prev = s.days[day] ?? emptyDay(day);
          const pages = Array.from(
            new Set([...prev.read.pages, ...add.pages]),
          ).sort((a, b) => a - b);
          const next: DayActivity = {
            ...prev,
            goals: goalSpecs(s.goals, day),
            read: {
              seconds: prev.read.seconds + Math.max(0, add.seconds),
              ranges: addRanges(prev.read.ranges, add.ranges),
              pages,
            },
          };
          return {days: pruneDays({...s.days, [day]: next}, keepFromKey(day))};
        });
      },
      markSent: (day, sent) =>
        set(s => {
          const prev = s.days[day];
          if (!prev) return s;
          return {days: {...s.days, [day]: {...prev, sent}}};
        }),
      markMet: periods => set(s => ({metIn: {...s.metIn, ...periods}})),
      setCardHidden: hidden => set({cardHidden: hidden}),
    }),
    {
      name: GOALS_STORE_NAME,
      storage: persistStorage(),
      version: 1,
      partialize: s => ({
        goals: s.goals,
        days: s.days,
        metIn: s.metIn,
        cardHidden: s.cardHidden,
      }),
    },
  ),
);
