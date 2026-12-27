// @ai-generated
// Qariah (#1997): the plan and the sync of the daily goal reminder.
import enQariah from '@/i18n/locales/en/qariah.json';
import {emptyDay, type DayActivity, type Goal} from '@/services/goals/types';
import {
  GOAL_REMINDER_DAYS_KEY,
  GOAL_REMINDER_HOUR,
  __resetGoalReminderForTests,
  cancelGoalReminderOn,
  goalReminderCandidate,
  goalReminderFiredOn,
  planGoalReminders,
  scheduledInviteDays,
  startGoalReminderWatcher,
  syncGoalReminders,
  type GoalReminderPlanInput,
  type GoalReminderSyncInput,
} from '../goalReminder';
import {continueNoticeTime} from '../scheduler';
import {useGoalsStore} from '@/services/goals/store';
import {DEFAULT_NOTIFICATION_TYPE_PREFS} from '../prefsStore';
import type {KeyValueStorage, NotificationPrefsSnapshot} from '../types';

// Goals is fixed for the process (#2168): the tests of #1997 change this value.
let mockGoalsOn = false;
jest.mock('@/services/goals/goalsSwitch', () => ({
  isGoalsOn: () => mockGoalsOn,
  isGoalsSyncOn: () => false,
}));

jest.mock('@sentry/react-native', () => ({
  captureMessage: jest.fn(),
  addBreadcrumb: jest.fn(),
}));

const LISTEN: Goal = {
  id: 'l',
  activity: 'listen',
  unit: 'minutes',
  target: 10,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const READ: Goal = {
  ...LISTEN,
  id: 'r',
  activity: 'read',
  unit: 'pages',
  target: 2,
};

// Thursday 2026-12-24, 10:00 local. Friday is 2026-12-25.
const NOW = new Date(2026, 11, 24, 10, 0);
const TODAY = '2026-12-24';

const listened = (day: string, minutes: number): DayActivity => ({
  ...emptyDay(day),
  listen: {seconds: minutes * 60, ranges: []},
});

/** Every notice, with the invitations to a Ramadan goal. */
const fullPlan = (overrides: Partial<GoalReminderPlanInput> = {}) =>
  planGoalReminders({
    now: NOW,
    goals: [LISTEN],
    days: {},
    kahfFridayOn: false,
    lastNotifiedDay: null,
    continueNoticeDays: [],
    ...overrides,
  });
const plan = (overrides: Partial<GoalReminderPlanInput> = {}) =>
  fullPlan(overrides).filter(r => !r.ramadan);

/** The daily reminders in the schedule of now: today and 6 days. */
const DAILY = 7;
const INVITES = ['2027-02-01', '2027-02-07'];

/** The key of a text, without its namespace. */
const keyOf = (text: object) =>
  'key' in text
    ? String(text.key).replace('qariah:notifications.goalReminder.', '')
    : text;

describe('planGoalReminders', () => {
  it('one reminder at 19:00 for today and each of the next 6 days', () => {
    const reminders = plan();
    expect(reminders.map(r => r.day)).toEqual([
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
    ]);
    for (const r of reminders) {
      expect(new Date(r.at).getHours()).toBe(GOAL_REMINDER_HOUR);
      expect(new Date(r.at).getMinutes()).toBe(0);
    }
    // The three texts take turns.
    expect(new Set(reminders.map(r => JSON.stringify(r.body))).size).toBe(3);
  });

  it('nothing without a goal', () => {
    expect(plan({goals: []})).toEqual([]);
  });

  it('skips today when every goal is met, and when 19:00 is past', () => {
    const met = plan({days: {[TODAY]: listened(TODAY, 10)}});
    expect(met[0].day).toBe('2026-12-25');
    const evening = plan({now: new Date(2026, 11, 24, 19, 0)});
    expect(evening[0].day).toBe('2026-12-25');
  });

  it('today changes its text when the person made a start', () => {
    const some = plan({days: {[TODAY]: listened(TODAY, 3)}});
    expect(some[0]).toMatchObject({
      day: TODAY,
      body: {key: 'qariah:notifications.goalReminder.bodyStarted'},
    });
    expect(some[1].body).not.toEqual(some[0].body);
    // One goal of two is met: still a start, not a full day.
    const partial = plan({
      goals: [LISTEN, READ],
      days: {[TODAY]: listened(TODAY, 10)},
    });
    expect(partial[0].body).toEqual(some[0].body);
  });

  it('gives way to every other notice (one a day)', () => {
    const days = plan({
      kahfFridayOn: true,
      lastNotifiedDay: TODAY,
      continueNoticeDays: ['2026-12-27'],
    }).map(r => r.day);
    expect(days).toEqual([
      '2026-12-26',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
    ]);
  });
});

describe('the invitation to a Ramadan goal (#2076)', () => {
  const RAMADAN: Goal = {
    ...READ,
    unit: 'juz',
    target: 30,
    period: {kind: 'custom', start: '2027-02-08', days: 29, repeat: false},
  };
  const invites = (overrides: Partial<GoalReminderPlanInput> = {}) =>
    fullPlan({goals: [], ...overrides}).map(r => [
      r.day,
      keyOf(r.title),
      keyOf(r.body),
    ]);

  it('comes on February 1 and February 7 at 19:00, also with no goals', () => {
    expect(invites()).toEqual([
      ['2027-02-01', 'ramadanWeekTitle', 'ramadanWeekBody'],
      ['2027-02-07', 'ramadanDayTitle', 'ramadanDayBody'],
    ]);
    for (const reminder of fullPlan({goals: []})) {
      expect(new Date(reminder.at).getHours()).toBe(19);
      expect(goalReminderCandidate(reminder).target).toEqual({
        kind: 'goals',
        ramadan: true,
      });
    }
  });

  it('a Ramadan goal stops both; set after February 1, it stops the second', () => {
    const days = (goals: Goal[], now = NOW) =>
      fullPlan({goals, now})
        .filter(r => r.ramadan)
        .map(r => r.day);
    expect(days([RAMADAN])).toEqual([]);
    expect(days([LISTEN])).toEqual(INVITES);
    const evening = new Date(2027, 1, 1, 20);
    expect(days([], evening)).toEqual(['2027-02-07']);
    expect(days([RAMADAN], evening)).toEqual([]);
    expect(days([], new Date(2027, 1, 7, 20))).toEqual([]);
  });

  it('takes the day from the daily reminder and from the other notices', () => {
    const now = new Date(2027, 1, 1, 9);
    const [first, second] = fullPlan({
      now,
      lastNotifiedDay: '2027-02-01',
      continueNoticeDays: ['2027-02-01', '2027-02-07'],
    });
    expect([first.day, first.ramadan]).toEqual(['2027-02-01', true]);
    expect([second.day, second.ramadan]).toEqual(['2027-02-02', undefined]);
    expect(fullPlan({now}).filter(r => r.day === '2027-02-07')).toEqual([
      expect.objectContaining({ramadan: true}),
    ]);
  });

  it('waits until 90 days before Ramadan', () => {
    expect(invites({now: new Date(2026, 10, 9, 9)})).toEqual([]);
    expect(invites({now: new Date(2026, 10, 10, 9)})).toHaveLength(2);
    // After Ramadan 2027 begins, the next one is far away.
    expect(invites({now: new Date(2027, 1, 8, 9)})).toEqual([]);
  });

  it('moves from a Friday with the Al-Kahf reminder to Thursday', () => {
    // Ramadan 2028 starts on Friday, January 28: 7 days before is a Friday.
    const now = new Date(2028, 0, 2, 9);
    const days = (kahfFridayOn: boolean) =>
      invites({now, kahfFridayOn}).map(([day]) => day);
    expect(days(false)).toEqual(['2028-01-21', '2028-01-27']);
    expect(days(true)).toEqual(['2028-01-20', '2028-01-27']);
  });

  it('the first day of the goal has its own notice', () => {
    const reminders = fullPlan({goals: [RAMADAN]});
    expect(reminders).toEqual([
      expect.objectContaining({
        day: '2027-02-08',
        title: {key: 'qariah:notifications.goalReminder.startsTitle'},
        body: {text: expect.any(String)},
      }),
    ]);
    // Read a page on the first day: no "starts today" any more.
    const now = new Date(2027, 1, 8, 9);
    const read: DayActivity = {
      ...emptyDay('2027-02-08'),
      read: {seconds: 20, ranges: [], pages: [2]},
    };
    expect(plan({goals: [RAMADAN], now})).toHaveLength(1);
    expect(plan({goals: [RAMADAN], now, days: {'2027-02-08': read}})).toEqual(
      [],
    );
  });
});

describe('a longer goal ends soon (#2076)', () => {
  const week = (start: string, target = 60): Goal => ({
    ...LISTEN,
    target,
    period: {kind: 'weekly', start, days: 7, repeat: true},
  });
  const soon = (overrides: Partial<GoalReminderPlanInput>) =>
    plan(overrides).map(r => [r.day, keyOf(r.title), keyOf(r.body)]);

  it('one notice in a period, when two days are left', () => {
    // Monday, December 21 to Sunday, December 27.
    expect(soon({goals: [week('2026-12-21')]})).toEqual([
      ['2026-12-26', 'endsTitle', 'endsBody'],
    ]);
  });

  it('none when the goal is met', () => {
    const days = {[TODAY]: listened(TODAY, 60)};
    expect(soon({goals: [week('2026-12-21')], days})).toEqual([]);
  });

  it('comes on the last day when Al-Kahf has the day before', () => {
    // Sunday to Saturday: Friday is the day with two days left.
    const goals = [week('2026-12-20')];
    expect(soon({goals, kahfFridayOn: true})).toEqual([
      ['2026-12-26', 'endsTitle', 'endsLastBody'],
    ]);
    expect(soon({goals})).toEqual([['2026-12-25', 'endsTitle', 'endsBody']]);
  });

  it('takes the day from the daily reminder', () => {
    const texts = soon({goals: [LISTEN, week('2026-12-21')]});
    expect(texts).toHaveLength(7);
    expect(texts[2]).toEqual(['2026-12-26', 'endsTitle', 'endsBody']);
  });

  it('none for a goal of three days or less, or after the end', () => {
    const custom = (start: string, days: number): Goal => ({
      ...LISTEN,
      period: {kind: 'custom', start, days, repeat: false},
    });
    expect(soon({goals: [custom('2026-12-23', 3)]})).toEqual([]);
    expect(soon({goals: [custom('2026-12-23', 4)]})).toEqual([
      ['2026-12-25', 'endsTitle', 'endsBody'],
    ]);
    expect(soon({goals: [custom('2026-12-10', 5)]})).toEqual([]);
  });
});

function memoryStorage(): KeyValueStorage & {values: Map<string, string>} {
  const values = new Map<string, string>();
  return {
    values,
    getString: key => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    remove: key => {
      values.delete(key);
    },
  };
}

function device() {
  const scheduled = new Map<
    string,
    {type: string; at: number; body: unknown}
  >();
  const notifier = {
    schedule: jest.fn(async (c: any, trigger: any) => {
      scheduled.set(c.dedupeKey, {type: c.type, at: trigger.at, body: c.body});
      return c.dedupeKey as string;
    }),
    cancel: jest.fn(async (id: string) => {
      scheduled.delete(id);
    }),
    cancelByType: jest.fn(async (type: string) => {
      for (const [id, n] of scheduled)
        if (n.type === type) scheduled.delete(id);
    }),
    getPermission: jest.fn(async () => 'granted' as const),
    listScheduled: jest.fn(async () =>
      [...scheduled].map(([id, n]) => ({id, type: n.type})),
    ),
  };
  const storage = memoryStorage();
  const onStarted = jest.fn();
  const prefs = (
    overrides: Partial<NotificationPrefsSnapshot> = {},
  ): NotificationPrefsSnapshot => ({
    ...DEFAULT_NOTIFICATION_TYPE_PREFS,
    kahf_friday: false,
    lastNotifiedDay: null,
    ...overrides,
  });
  const sync = (overrides: Partial<GoalReminderSyncInput> = {}) =>
    syncGoalReminders({
      notifier: notifier as never,
      permission: 'granted',
      prefs: prefs(),
      storage,
      now: () => NOW.getTime(),
      isFeatureOn: () => true,
      readGoals: () => ({goals: [LISTEN], days: {}}),
      onStarted,
      ...overrides,
    });
  return {scheduled, notifier, storage, onStarted, prefs, sync};
}

beforeEach(() => __resetGoalReminderForTests());

describe('syncGoalReminders', () => {
  it('schedules the plan once; the same plan makes no native call', async () => {
    const d = device();
    await expect(d.sync()).resolves.toBe('scheduled');
    expect(d.scheduled.size).toBe(DAILY + 2);
    expect([...d.scheduled.keys()][0]).toBe('goal_reminder:2026-12-24');
    expect(d.onStarted).toHaveBeenCalledTimes(1);
    d.notifier.schedule.mockClear();
    await expect(d.sync()).resolves.toBe('unchanged');
    expect(d.notifier.schedule).not.toHaveBeenCalled();
  });

  it('the first sync of a process schedules again (a force-stop loses the alarms)', async () => {
    const d = device();
    await d.sync();
    __resetGoalReminderForTests();
    await expect(d.sync()).resolves.toBe('scheduled');
    expect(d.notifier.schedule).toHaveBeenCalledTimes(2 * (DAILY + 2));
    expect(d.scheduled.size).toBe(DAILY + 2);
    // Not a new start: no second analytics event.
    expect(d.onStarted).toHaveBeenCalledTimes(1);
  });

  it('the goals met: only the reminder of today goes', async () => {
    const d = device();
    await d.sync();
    await d.sync({
      readGoals: () => ({
        goals: [LISTEN],
        days: {[TODAY]: listened(TODAY, 12)},
      }),
    });
    expect(d.scheduled.has('goal_reminder:2026-12-24')).toBe(false);
    expect(d.scheduled.size).toBe(DAILY + 1);
  });

  it.each([
    ['the switch is off', {off: true}],
    ['there is no permission', {permission: 'denied' as const}],
    ['the flag is off', {isFeatureOn: () => false}],
  ])('cancels all when %s', async (_label, change) => {
    const d = device();
    await d.sync();
    const {off, ...rest} = change as {off?: boolean};
    await expect(
      d.sync({
        ...rest,
        ...(off ? {prefs: d.prefs({goal_reminder: false})} : {}),
      }),
    ).resolves.toBe('cancelled');
    expect(d.scheduled.size).toBe(0);
    expect(d.storage.values.has(GOAL_REMINDER_DAYS_KEY)).toBe(false);
  });

  it('the last goal deleted: only the two invitations stay', async () => {
    const d = device();
    await d.sync();
    await d.sync({readGoals: () => ({goals: [], days: {}})});
    expect([...d.scheduled.keys()]).toEqual(
      INVITES.map(day => `goal_reminder:${day}`),
    );
  });

  it('the invitations alone are no start of the reminders (analytics)', async () => {
    const d = device();
    const none = {readGoals: () => ({goals: [], days: {}})};
    await expect(d.sync(none)).resolves.toBe('scheduled');
    expect(d.onStarted).not.toHaveBeenCalled();
    await d.sync();
    expect(d.onStarted).toHaveBeenCalledTimes(1);
  });

  it('a build with the flag off (never on) touches nothing', async () => {
    const d = device();
    await expect(d.sync({isFeatureOn: () => false})).resolves.toBe('off');
    expect(d.notifier.cancelByType).not.toHaveBeenCalled();
    expect(d.notifier.listScheduled).not.toHaveBeenCalled();
  });

  it('changes nothing when the switches or the goals are not read', async () => {
    const d = device();
    await d.sync();
    await expect(d.sync({prefs: null})).resolves.toBe('unchanged');
    await expect(d.sync({readGoals: () => null})).resolves.toBe('unchanged');
    expect(d.scheduled.size).toBe(DAILY + 2);
  });

  it('a failed native call: failed, then the next sync tries again', async () => {
    const d = device();
    d.notifier.schedule.mockRejectedValueOnce(new Error('native'));
    await expect(d.sync()).resolves.toBe('failed');
    await expect(d.sync()).resolves.toBe('scheduled');
    expect(d.scheduled.size).toBe(DAILY + 2);
  });
});

describe('the other notices of the day', () => {
  it('goalReminderFiredOn: only after 19:00 on a day that had a reminder', async () => {
    const d = device();
    await d.sync();
    expect(goalReminderFiredOn(NOW, d.storage)).toBe(false);
    const evening = new Date(2026, 11, 24, 20, 0);
    expect(goalReminderFiredOn(evening, d.storage)).toBe(true);
    // A sync after 19:00 keeps the day.
    await d.sync({now: () => evening.getTime()});
    expect(goalReminderFiredOn(evening, d.storage)).toBe(true);
  });

  it('cancelGoalReminderOn: a notice of the app takes the day', async () => {
    const d = device();
    await d.sync();
    await cancelGoalReminderOn(NOW, d.notifier as never, d.storage);
    expect(d.scheduled.has('goal_reminder:2026-12-24')).toBe(false);
    expect(d.scheduled.size).toBe(DAILY + 1);
    // The next sync does not bring it back.
    await d.sync({prefs: d.prefs({lastNotifiedDay: TODAY})});
    expect(d.scheduled.has('goal_reminder:2026-12-24')).toBe(false);
  });
});

describe('the day of an invitation (#2076)', () => {
  const morning = new Date(2027, 1, 1, 9);
  it('a catalog notice waits all day, and does not cancel the invitation', async () => {
    const d = device();
    await d.sync({now: () => morning.getTime()});
    expect(goalReminderFiredOn(morning, d.storage)).toBe(true);
    await cancelGoalReminderOn(morning, d.notifier as never, d.storage);
    expect(d.scheduled.has('goal_reminder:2027-02-01')).toBe(true);
  });

  it('"continue listening" moves to the next day', async () => {
    const d = device();
    await d.sync();
    const inviteDays = scheduledInviteDays(d.storage);
    expect(inviteDays).toEqual(INVITES);
    const rules = {kahfFridayOn: true, lastNotifiedDay: null, inviteDays};
    const at = (day: number) => new Date(2027, 1, day, 17).getTime();
    expect(continueNoticeTime(at(1), rules)).toBe(at(2));
    expect(continueNoticeTime(at(2), rules)).toBe(at(2));
    // Friday has the Al-Kahf reminder, and the next day is free.
    expect(continueNoticeTime(at(5), rules)).toBe(at(6));
    expect(continueNoticeTime(at(7), rules)).toBe(at(8));
  });

  it('with no notice in the schedule, the day is free', () => {
    expect(goalReminderFiredOn(morning, device().storage)).toBe(false);
  });
});

describe('startGoalReminderWatcher', () => {
  it('follows the goals and the activity, and nothing with the flag off', () => {
    const refresh = jest.fn(async () => undefined);
    startGoalReminderWatcher(refresh);
    useGoalsStore.getState().recordListen(TODAY, {seconds: 60, ranges: []});
    expect(refresh).not.toHaveBeenCalled();

    mockGoalsOn = true;
    try {
      startGoalReminderWatcher(refresh);
      useGoalsStore.getState().recordListen(TODAY, {seconds: 60, ranges: []});
      expect(refresh).toHaveBeenCalledTimes(1);
      useGoalsStore.getState().markMet({l: TODAY});
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      mockGoalsOn = false;
    }
  });
});

describe('the texts', () => {
  it('say the hour of the reminder', () => {
    expect(GOAL_REMINDER_HOUR).toBe(19);
    expect(enQariah.goals.reminder.desc).toContain('7:00 PM');
    expect(enQariah.settings.notifications.goalReminderDesc).toContain(
      '7:00 PM',
    );
  });

  it('never name a missed day, a streak or a loss', () => {
    const texts = Object.values(enQariah.notifications.goalReminder).join(' ');
    expect(texts).not.toMatch(/miss|streak|lost|lose|fail|behind|!/i);
  });
});
