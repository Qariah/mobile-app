// @ai-generated
// Qariah (#1997, #2076): the goal reminder.
//
// At most one quiet notice a day, at `GOAL_REMINDER_HOUR` (19:00 local time).
// The first of these that a day has:
// 1. An invitation to set a Ramadan goal (owner, 2026-12-26): seven days before
//    Ramadan, and the day before it. Not when the person has a Ramadan goal.
//    A person with no goals gets it too.
// 2. The start day of a goal that the person set for later.
// 3. A longer goal that is not met has two days left. One time in a period.
// 4. The daily goals are not all met. The text is a short word of
//    encouragement. It never names a missed day, a lost run or an amount.
//
// How it works:
// - The phone cannot decide at 19:00 (the app may not run then), so the app
//   schedules one notice for each of the next `GOAL_REMINDER_DAYS` days, with
//   the id `goal_reminder:<YYYY-MM-DD>`. A person who does not open the app
//   for a week gets no more reminders.
// - The plan (`planGoalReminders`) is a pure function of the goals, the day
//   records and the other notices. It is made again when the goals or the
//   activity change (`startGoalReminderWatcher`) and at each notification
//   sync (`notificationsSync.ts`: the boot, the return to the app, a
//   permission grant, a switch). When every goal is met, the notice of today
//   goes. When the person made a start, its text changes. Activity needs the
//   app, so a day with no app run has no activity: its text is right too.
// - The native calls run only when the plan changed (`lastPlan`). The first
//   sync of each process always runs them: Android removes the alarms of a
//   force-stopped app, but still lists the notices (TECH_DEBT #330).
//
// One notice a day (TECH_DEBT #328): the goal reminder gives way. It skips a
// Friday with the Al-Kahf reminder on, the day of a "continue listening"
// notice, and a day with a notice of the app. A catalog notice that posts
// before 19:00 cancels the goal reminder of that day
// (`cancelGoalReminderOn`), and one that comes after a goal reminder waits
// for the next check (`goalReminderFiredOn`, `catalogCheck.ts`).
// The invitation (1) does not give way: it comes two times a year. It moves to
// Thursday from a Friday with the Al-Kahf reminder on, and a catalog notice
// waits for the next day.
//
// The flag `goals` off: nothing is scheduled, and a notice that a build with
// the flag on left on the phone is cancelled.
//
// Nothing here throws into its caller.
import {isGoalsOn} from '@/services/goals/goalsSwitch';
import {addDays, dateOfDay, shiftDay} from '@/services/goals/calendar';
import {goalWindow, isDaily, madeDay} from '@/services/goals/period';
import {
  dailyGoalsMet,
  dailyGoalsStarted,
  progress,
} from '@/services/goals/progress';
import {
  hasRamadanGoal,
  RAMADAN_BUTTON_DAYS,
  RAMADANS,
  type Ramadan,
} from '@/services/goals/ramadan';
import type {DayActivity, Goal} from '@/services/goals/types';
import {notificationsStorage} from './catalogDiff';
import {continueNoticeDays} from './continueListeningStore';
import {localDay} from './localDay';
import {isKahfDay} from './scheduler';
import type {
  KeyValueStorage,
  NotificationCandidate,
  NotificationPermissionStatus,
  NotificationPrefsSnapshot,
  NotificationText,
  NotificationTextKey,
  Notifier,
} from './types';

/** The local hour of the reminder. */
export const GOAL_REMINDER_HOUR = 19;

/**
 * The app schedules the reminders of today and the days after it: 7 in total.
 * The Ramadan invitations and the start days can be later.
 */
export const GOAL_REMINDER_DAYS = 7;

/** A time closer than this is not scheduled: a date in the past fails on iOS. */
const MIN_LEAD_MS = 5_000;

/**
 * MMKV (`qariah-notifications`): the local days (JSON array) that have a goal
 * reminder, pending or fired today. Empty or missing: none is scheduled.
 */
export const GOAL_REMINDER_DAYS_KEY = 'goal_reminder_days';

/** The texts of a day with no activity yet. They take turns, one each day. */
const START_BODIES = [
  'qariah:notifications.goalReminder.bodyStart1',
  'qariah:notifications.goalReminder.bodyStart2',
  'qariah:notifications.goalReminder.bodyStart3',
] as const satisfies readonly NotificationTextKey[];

/** The text of today when the person made a start. */
const STARTED_BODY =
  'qariah:notifications.goalReminder.bodyStarted' satisfies NotificationTextKey;

/** A goal of three days or less has no "ends soon" notice. */
const MIN_DAYS_FOR_ENDS_SOON = 4;

/** The Ramadan invitations: the days before Ramadan, and the texts. */
const RAMADAN_INVITES = [
  {
    before: 7,
    title: 'qariah:notifications.goalReminder.ramadanWeekTitle',
    body: 'qariah:notifications.goalReminder.ramadanWeekBody',
  },
  {
    before: 1,
    title: 'qariah:notifications.goalReminder.ramadanDayTitle',
    body: 'qariah:notifications.goalReminder.ramadanDayBody',
  },
] as const satisfies readonly {
  before: number;
  title: NotificationTextKey;
  body: NotificationTextKey;
}[];

export interface GoalReminder {
  /** The local day, `YYYY-MM-DD`. */
  day: string;
  /** Epoch milliseconds. */
  at: number;
  title: NotificationText;
  body: NotificationText;
  /** An invitation to set a Ramadan goal: a tap opens the goal sheet. */
  ramadan?: true;
}

/** The time of the reminder on the local day of `date`. */
export function goalReminderTime(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    GOAL_REMINDER_HOUR,
  ).getTime();
}

export function goalReminderId(day: string): string {
  return `goal_reminder:${day}`;
}

export interface GoalReminderPlanInput {
  now: Date;
  goals: readonly Goal[];
  days: Readonly<Record<string, DayActivity>>;
  /** The Al-Kahf switch is on: Friday has its notice. */
  kahfFridayOn: boolean;
  /** The day of the last notice that the app posted. */
  lastNotifiedDay: string | null;
  /** The days of "continue listening" (`continueNoticeDays`). */
  continueNoticeDays: readonly string[];
}

type Notice = Pick<GoalReminder, 'title' | 'body' | 'ramadan'>;

const words = (title: NotificationTextKey, body: NotificationTextKey) => ({
  title: {key: title},
  body: {key: body},
});

/** The day of an invitation; Thursday when Friday has the Al-Kahf reminder. */
function inviteDay(
  ramadan: Ramadan,
  before: number,
  kahfFridayOn: boolean,
): string {
  const day = addDays(ramadan.start, -before);
  return kahfFridayOn && isKahfDay(dateOfDay(day)) ? addDays(day, -1) : day;
}

/** The invitations of the next Ramadan, by day. */
function ramadanInvites(input: GoalReminderPlanInput): Map<string, Notice> {
  const invites = new Map<string, Notice>();
  const today = localDay(input.now);
  const ramadan = RAMADANS.find(r => r.start > today);
  if (
    !ramadan ||
    addDays(today, RAMADAN_BUTTON_DAYS) < ramadan.start ||
    hasRamadanGoal(input.goals, ramadan)
  ) {
    return invites;
  }
  for (const {before, title, body} of RAMADAN_INVITES) {
    invites.set(inviteDay(ramadan, before, input.kahfFridayOn), {
      ...words(title, body),
      ramadan: true,
    });
  }
  return invites;
}

/** Another notice has this day. */
function isTaken(input: GoalReminderPlanInput, day: string): boolean {
  return (
    (input.kahfFridayOn && isKahfDay(dateOfDay(day))) ||
    day === input.lastNotifiedDay ||
    input.continueNoticeDays.includes(day)
  );
}

/** A goal that the person set for later starts, and has no activity yet. */
function startNotice(input: GoalReminderPlanInput, day: string): Notice | null {
  const goal = input.goals.find(
    g =>
      g.period?.start === day &&
      (madeDay(g) ?? day) < day &&
      progress(g, input.days, day).value === 0,
  );
  if (!goal) return null;
  // Required on first use, as the goals store below.
  const {goalSentenceNow} =
    require('@/services/goals/goalText') as typeof import('@/services/goals/goalText');
  return {
    title: {key: 'qariah:notifications.goalReminder.startsTitle'},
    body: {text: goalSentenceNow(goal)},
  };
}

/** Two days left; the last day when another notice had the day before it. */
function endsSoonNotice(
  input: GoalReminderPlanInput,
  day: string,
): Notice | null {
  let last = false;
  for (const goal of input.goals) {
    if (isDaily(goal)) continue;
    const {window, met} = progress(goal, input.days, day);
    if (
      met ||
      window.phase !== 'active' ||
      window.days < MIN_DAYS_FOR_ENDS_SOON
    ) {
      continue;
    }
    if (window.daysLeft === 2) {
      return words(
        'qariah:notifications.goalReminder.endsTitle',
        'qariah:notifications.goalReminder.endsBody',
      );
    }
    if (window.daysLeft === 1 && isTaken(input, addDays(day, -1))) last = true;
  }
  return last
    ? words(
        'qariah:notifications.goalReminder.endsTitle',
        'qariah:notifications.goalReminder.endsLastBody',
      )
    : null;
}

function dailyNotice(input: GoalReminderPlanInput, day: string): Notice | null {
  const {goals, days} = input;
  if (!goals.some(isDaily) || dailyGoalsMet(goals, days, day)) return null;
  return words(
    'qariah:notifications.goalReminder.title',
    dailyGoalsStarted(goals, days, day)
      ? STARTED_BODY
      : START_BODIES[dateOfDay(day).getDate() % START_BODIES.length],
  );
}

/** The reminders to have in the schedule now, the first day first. */
export function planGoalReminders(
  input: GoalReminderPlanInput,
): GoalReminder[] {
  const {now, goals} = input;
  const today = localDay(now);
  const invites = ramadanInvites(input);
  const near = Array.from({length: GOAL_REMINDER_DAYS}, (_, i) =>
    localDay(shiftDay(now, i)),
  );
  const starts = goals
    .filter(g => goalWindow(g, today).phase === 'future')
    .map(g => g.period?.start ?? today);
  const plan: GoalReminder[] = [];
  for (const day of [
    ...new Set([...near, ...starts, ...invites.keys()]),
  ].sort()) {
    const at = goalReminderTime(dateOfDay(day));
    if (at <= now.getTime() + MIN_LEAD_MS) continue;
    const invite = invites.get(day);
    if (!invite && isTaken(input, day)) continue;
    const notice =
      invite ??
      startNotice(input, day) ??
      (near.includes(day)
        ? (endsSoonNotice(input, day) ?? dailyNotice(input, day))
        : null);
    if (notice) plan.push({day, at, ...notice});
  }
  return plan;
}

/** The notice of one reminder. A tap opens the Goals screen. */
export function goalReminderCandidate(
  reminder: Omit<GoalReminder, 'at'>,
): NotificationCandidate {
  return {
    type: 'goal_reminder',
    title: reminder.title,
    body: reminder.body,
    target: reminder.ramadan ? {kind: 'goals', ramadan: true} : {kind: 'goals'},
    dedupeKey: goalReminderId(reminder.day),
    coveredKeys: [],
  };
}

/** The day can have a Ramadan invitation (with or without the Friday move). */
function isInviteDay(day: string): boolean {
  return RAMADANS.some(r =>
    RAMADAN_INVITES.some(
      ({before}) =>
        day === inviteDay(r, before, true) ||
        day === inviteDay(r, before, false),
    ),
  );
}

function readDays(storage: KeyValueStorage): string[] {
  try {
    const value: unknown = JSON.parse(
      storage.getString(GOAL_REMINDER_DAYS_KEY) ?? '[]',
    );
    return Array.isArray(value)
      ? value.filter((day): day is string => typeof day === 'string')
      : [];
  } catch {
    return [];
  }
}

/** The days with a scheduled invitation: "continue listening" gives way. */
export function scheduledInviteDays(
  storage: KeyValueStorage = notificationsStorage,
): string[] {
  return readDays(storage).filter(isInviteDay);
}

function writeDays(storage: KeyValueStorage, days: readonly string[]): void {
  try {
    if (days.length === 0) storage.remove(GOAL_REMINDER_DAYS_KEY);
    else storage.set(GOAL_REMINDER_DAYS_KEY, JSON.stringify(days));
  } catch {
    // Best effort: the next sync writes it again.
  }
}

/**
 * The day of `now` has its notice: a goal reminder fired, or a Ramadan
 * invitation comes later today and does not give way.
 */
export function goalReminderFiredOn(
  now: Date,
  storage: KeyValueStorage = notificationsStorage,
): boolean {
  const day = localDay(now);
  return (
    readDays(storage).includes(day) &&
    (now.getTime() >= goalReminderTime(now) || isInviteDay(day))
  );
}

/** The plan of the last native calls in this process; `null`: none yet. */
let lastPlan: string | null = null;
/** The permission that the last sync read; `null`: no sync, or the holdout. */
let lastPermission: NotificationPermissionStatus | null = null;

/** The app posted a notice today: the goal reminder of the day goes. */
export async function cancelGoalReminderOn(
  now: Date,
  notifier: Notifier,
  storage: KeyValueStorage = notificationsStorage,
): Promise<void> {
  const day = localDay(now);
  const days = readDays(storage);
  if (
    !days.includes(day) ||
    isInviteDay(day) ||
    now.getTime() >= goalReminderTime(now)
  ) {
    return;
  }
  try {
    await notifier.cancel(goalReminderId(day));
    writeDays(
      storage,
      days.filter(other => other !== day),
    );
    lastPlan = null;
  } catch {
    // Best effort: the next sync cancels it (`lastNotifiedDay`).
  }
}

/** The holdout cancelled every notice of the engine (`notificationsSync.ts`). */
export function forgetGoalReminders(
  storage: KeyValueStorage = notificationsStorage,
): void {
  lastPlan = null;
  lastPermission = null;
  writeDays(storage, []);
}

// Required on first use: the goals store reads the storage when it loads, and
// a build with the flag off never needs it.
function goalsStore(): typeof import('@/services/goals/store').useGoalsStore {
  return (
    require('@/services/goals/store') as typeof import('@/services/goals/store')
  ).useGoalsStore;
}

function storedGoals(): GoalsSnapshot | null {
  const store = goalsStore();
  // Before a read that succeeded, the empty default is not the person's list.
  if (!store.persist.hasHydrated()) return null;
  const {goals, days} = store.getState();
  return {goals, days};
}

export type GoalsSnapshot = Pick<GoalReminderPlanInput, 'goals' | 'days'>;

/**
 * - `scheduled`: the schedule now has the new plan.
 * - `cancelled`: no reminder is wanted, and the pending ones are cancelled.
 * - `off`: no reminder is wanted, and none was pending.
 * - `unchanged`: the plan did not change, or the switches or the goals could
 *   not be read.
 * - `failed`: a native call failed; the next sync tries again.
 */
export type GoalReminderSyncResult =
  | 'scheduled'
  | 'cancelled'
  | 'off'
  | 'unchanged'
  | 'failed';

export interface GoalReminderSyncInput {
  notifier: Notifier;
  permission: NotificationPermissionStatus;
  /** `null`: the switches could not be read; then nothing changes. */
  prefs: NotificationPrefsSnapshot | null;
  storage?: KeyValueStorage;
  /** The parts below are for the tests. */
  now?: () => number;
  isFeatureOn?: () => boolean;
  readGoals?: () => GoalsSnapshot | null;
  /** The first reminder came into the schedule (analytics). */
  onStarted?: () => void;
}

async function runGoalReminderSync(
  input: GoalReminderSyncInput,
): Promise<GoalReminderSyncResult> {
  const storage = input.storage ?? notificationsStorage;
  const hadDays = readDays(storage);
  const featureOn = (input.isFeatureOn ?? (() => isGoalsOn()))();
  if (!featureOn && hadDays.length === 0) return 'off';
  lastPermission = input.permission;

  let plan: GoalReminder[] = [];
  const now = new Date((input.now ?? Date.now)());
  if (featureOn) {
    const {prefs} = input;
    const stored = (input.readGoals ?? storedGoals)();
    if (!prefs || !stored) return 'unchanged';
    if (input.permission === 'granted' && prefs.goal_reminder === true) {
      plan = planGoalReminders({
        now,
        ...stored,
        kahfFridayOn: prefs.kahf_friday === true,
        lastNotifiedDay: prefs.lastNotifiedDay,
        continueNoticeDays: continueNoticeDays(storage),
      });
    }
  }

  const signature = JSON.stringify(plan);
  if (signature === lastPlan) return 'unchanged';
  try {
    const planned = new Set(plan.map(r => goalReminderId(r.day)));
    if (plan.length === 0) {
      await input.notifier.cancelByType('goal_reminder');
    } else {
      const pending = (await input.notifier.listScheduled?.()) ?? [];
      for (const request of pending) {
        if (request.type === 'goal_reminder' && !planned.has(request.id)) {
          await input.notifier.cancel(request.id);
        }
      }
    }
    for (const reminder of plan) {
      // The same id replaces a pending reminder.
      await input.notifier.schedule(goalReminderCandidate(reminder), {
        kind: 'date',
        at: reminder.at,
      });
    }
  } catch {
    lastPlan = null;
    return 'failed';
  }
  lastPlan = signature;

  const today = localDay(now);
  const firedToday =
    hadDays.includes(today) && now.getTime() >= goalReminderTime(now);
  writeDays(storage, [
    ...(firedToday ? [today] : []),
    ...plan.map(reminder => reminder.day),
  ]);
  if (plan.length === 0) return hadDays.length > 0 ? 'cancelled' : 'off';
  // The invitations go to everyone: they are not a start of the reminders.
  const own = (days: readonly string[]) => days.some(day => !isInviteDay(day));
  if (!own(hadDays) && plan.some(reminder => !reminder.ramadan)) {
    (input.onStarted ?? reportStarted)();
  }
  return 'scheduled';
}

/** `notification_scheduled`, once when the reminders start (not each day). */
function reportStarted(): void {
  try {
    const analytics =
      require('./notificationAnalytics') as typeof import('./notificationAnalytics');
    void analytics.trackNotificationScheduled(
      analytics.scheduledProps(
        {type: 'goal_reminder', dedupeKey: 'goal_reminder'},
        'date',
        'sync',
      ),
    );
  } catch {
    // Analytics must not break the sync.
  }
}

let tail: Promise<unknown> = Promise.resolve();

/**
 * Makes the schedule match the plan of now. One at a time: a call during a
 * sync runs after it, with the state of that moment. Never rejects.
 */
export function syncGoalReminders(
  input: GoalReminderSyncInput,
): Promise<GoalReminderSyncResult> {
  const run = tail.then(() =>
    runGoalReminderSync(input).catch((): GoalReminderSyncResult => 'failed'),
  );
  tail = run;
  return run;
}

/**
 * The goals, the activity, or the day of the "continue listening" notice
 * changed. The last sync read the permission. Never rejects.
 */
export async function refreshGoalReminders(): Promise<void> {
  if (lastPermission !== 'granted') return;
  try {
    const {getHydratedNotificationPrefs} =
      require('./prefsStore') as typeof import('./prefsStore');
    const {createExpoNotifier} =
      require('./expoNotifier') as typeof import('./expoNotifier');
    await syncGoalReminders({
      notifier: createExpoNotifier(),
      permission: lastPermission,
      prefs: await getHydratedNotificationPrefs(),
    });
  } catch (error) {
    if (__DEV__) console.warn('[notifications] goal reminder failed', error);
  }
}

let unsubscribe: (() => void) | null = null;

/** Follows the goals store, once in a process. Nothing with the flag off. */
export function startGoalReminderWatcher(
  refresh: () => Promise<void> = refreshGoalReminders,
): void {
  if (unsubscribe || !isGoalsOn()) return;
  unsubscribe = goalsStore().subscribe((state, previous) => {
    if (state.goals !== previous.goals || state.days !== previous.days) {
      void refresh();
    }
  });
}

/** Tests only. */
export function __resetGoalReminderForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  lastPlan = null;
  lastPermission = null;
  tail = Promise.resolve();
}
