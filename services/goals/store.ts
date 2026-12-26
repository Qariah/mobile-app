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
import {clampAmount} from './goalOptions';
import {
  emptyDay,
  UNITS_FOR_ACTIVITY,
  type AyahRange,
  type DayActivity,
  type DaySyncState,
  type Goal,
  type GoalActivity,
  type GoalUnit,
} from './types';

export const GOALS_STORE_NAME = 'qariah-goals-store';

/** Days older than this go at the next write (the week view needs 7). */
export const KEEP_DAYS = 120;

/**
 * The most goals a person can have at one time. The Today card shows each
 * goal, and each goal makes "all goals met" harder (critique.md, 31).
 */
export const MAX_GOALS = 3;

export interface GoalInput {
  activity: GoalActivity;
  unit: GoalUnit;
  target: number;
}

interface GoalsState {
  goals: Goal[];
  days: Record<string, DayActivity>;
  /** The goals whose "Goal met" note showed (or was skipped) on `day`. */
  celebrated: {day: string; goalIds: string[]};
  /** The person hid the first-run card on the Listen tab. */
  cardHidden: boolean;
  addGoal: (input: GoalInput) => Goal | null;
  updateGoal: (id: string, patch: Partial<GoalInput>) => void;
  removeGoal: (id: string) => void;
  recordListen: (
    day: string,
    add: {seconds: number; ranges: readonly AyahRange[]},
  ) => void;
  recordRead: (
    day: string,
    add: {seconds: number; ranges: readonly AyahRange[]; pages: number[]},
  ) => void;
  markSent: (day: string, sent: DaySyncState) => void;
  markCelebrated: (day: string, goalIds: readonly string[]) => void;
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
  // Rounded to the step of the unit (juz: 0.25) and held to its limits.
  return {
    activity: input.activity,
    unit: input.unit,
    target: clampAmount(input.unit, target),
  };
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

export const useGoalsStore = create<GoalsState>()(
  persist(
    (set, get) => ({
      goals: [],
      days: {},
      celebrated: {day: '', goalIds: []},
      cardHidden: false,
      addGoal: input => {
        const clean = cleanGoalInput(input);
        if (!clean) return null;
        // One goal for each activity and unit: a second one changes the
        // amount of the goal that exists (critique.md, 32).
        const same = get().goals.find(
          g => g.activity === clean.activity && g.unit === clean.unit,
        );
        if (same) {
          const changed = {...same, target: clean.target};
          set(s => ({
            goals: s.goals.map(g => (g.id === same.id ? changed : g)),
          }));
          return changed;
        }
        if (get().goals.length >= MAX_GOALS) return null;
        const goal: Goal = {
          id: newId(),
          ...clean,
          createdAt: new Date().toISOString(),
        };
        set(s => ({goals: [...s.goals, goal]}));
        return goal;
      },
      updateGoal: (id, patch) =>
        set(s => ({
          goals: s.goals.map(g => {
            if (g.id !== id) return g;
            const clean = cleanGoalInput({
              activity: patch.activity ?? g.activity,
              unit: patch.unit ?? g.unit,
              target: patch.target ?? g.target,
            });
            return clean ? {...g, ...clean} : g;
          }),
        })),
      removeGoal: id => set(s => ({goals: s.goals.filter(g => g.id !== id)})),
      recordListen: (day, add) => {
        if (add.seconds <= 0 && add.ranges.length === 0) return;
        set(s => {
          const prev = s.days[day] ?? emptyDay(day);
          const next: DayActivity = {
            ...prev,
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
      markCelebrated: (day, goalIds) =>
        set(s => {
          const prev = s.celebrated.day === day ? s.celebrated.goalIds : [];
          const next = Array.from(new Set([...prev, ...goalIds]));
          if (s.celebrated.day === day && next.length === prev.length) return s;
          return {celebrated: {day, goalIds: next}};
        }),
      setCardHidden: hidden => set({cardHidden: hidden}),
    }),
    {
      name: GOALS_STORE_NAME,
      storage: persistStorage(),
      version: 1,
      partialize: s => ({
        goals: s.goals,
        days: s.days,
        celebrated: s.celebrated,
        cardHidden: s.cardHidden,
      }),
    },
  ),
);
