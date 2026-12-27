// @ai-generated
import {cleanGoalInput, MAX_GOALS, useGoalsStore} from '../store';
import {
  runGoalsSync,
  unsentBody,
  useGoalsSyncStore,
  type SyncDeps,
} from '../sync';
import {emptyDay, type DayActivity} from '../types';

// @ai Qariah (#1839, #2168): an internal-beta build has Goals and its sync on
// (services/goals/goalsSwitch.ts). These tests run as one.
jest.mock('@/services/goals/goalsSwitch', () => ({
  isGoalsOn: () => true,
  isGoalsSyncOn: () => true,
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

beforeEach(() => {
  useGoalsStore.setState({
    goals: [],
    days: {},
    metIn: {},
    cardHidden: false,
  });
});

describe('goal input', () => {
  it('refuses a unit that does not fit the activity', () => {
    expect(
      cleanGoalInput({activity: 'listen', unit: 'pages', target: 2}),
    ).toBeNull();
    expect(
      cleanGoalInput({activity: 'read', unit: 'minutes', target: 2}),
    ).toBeNull();
  });

  it('rounds the target: whole numbers, juz in quarters', () => {
    expect(
      cleanGoalInput({activity: 'listen', unit: 'minutes', target: 12.6}),
    ).toEqual({
      activity: 'listen',
      unit: 'minutes',
      target: 13,
    });
    expect(
      cleanGoalInput({activity: 'read', unit: 'juz', target: 0.6}),
    ).toMatchObject({
      target: 0.5,
    });
    expect(
      cleanGoalInput({activity: 'read', unit: 'pages', target: 0}),
    ).toBeNull();
  });
});

describe('goals store', () => {
  it('adds, updates and removes goals, up to MAX_GOALS', () => {
    const st = () => useGoalsStore.getState();
    const g = st().addGoal({activity: 'listen', unit: 'minutes', target: 10});
    expect(g).not.toBeNull();
    st().updateGoal(g!.id, {activity: 'listen', unit: 'minutes', target: 15});
    expect(st().goals[0].target).toBe(15);
    st().addGoal({activity: 'read', unit: 'pages', target: 5});
    st().addGoal({activity: 'read', unit: 'ayahs', target: 20});
    expect(MAX_GOALS).toBe(3);
    expect(
      st().addGoal({activity: 'listen', unit: 'ayahs', target: 9}),
    ).toBeNull();
    st().removeGoal(g!.id);
    expect(st().goals).toHaveLength(MAX_GOALS - 1);
  });

  it('changes the amount of a goal with the same activity and unit', () => {
    const st = () => useGoalsStore.getState();
    const a = st().addGoal({activity: 'read', unit: 'pages', target: 5});
    const b = st().addGoal({activity: 'read', unit: 'pages', target: 8});
    expect(b?.id).toBe(a?.id);
    expect(st().goals).toEqual([expect.objectContaining({target: 8})]);
  });

  it('keeps the period of the last note, and drops it with the goal', () => {
    const st = () => useGoalsStore.getState();
    const g = st().addGoal({activity: 'read', unit: 'pages', target: 5})!;
    st().markMet({[g.id]: '2026-12-19'});
    st().markMet({[g.id]: '2026-12-20', b: '2026-12-20'});
    expect(st().metIn).toEqual({[g.id]: '2026-12-20', b: '2026-12-20'});
    st().removeGoal(g.id);
    expect(st().metIn).toEqual({b: '2026-12-20'});
  });

  describe('longer goals (#2076)', () => {
    const st = () => useGoalsStore.getState();
    const juz = {activity: 'read', unit: 'juz'} as const;
    const custom = (start: string, days: number, repeat = false) =>
      ({kind: 'custom', start, days, repeat}) as const;
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(2026, 11, 26, 12));
    });
    afterEach(() => jest.useRealTimers());

    it('cleans the period: a week has 7 days and repeats; 2 to 90 days', () => {
      expect(
        cleanGoalInput({
          ...juz,
          target: 2,
          period: {kind: 'weekly', start: '2026-12-21', days: 3, repeat: false},
        })?.period,
      ).toEqual({kind: 'weekly', start: '2026-12-21', days: 7, repeat: true});
      const days = (n: number) =>
        cleanGoalInput({...juz, target: 2, period: custom('2026-12-21', n)})
          ?.period?.days;
      expect([days(1), days(29), days(400)]).toEqual([2, 29, 90]);
      expect(
        cleanGoalInput({...juz, target: 2, period: custom('2026-02-31', 9)}),
      ).toBeNull();
    });

    it('the largest amount is the largest day times the days', () => {
      const amount = (target: number) =>
        cleanGoalInput({
          activity: 'listen',
          unit: 'minutes',
          target,
          period: custom('2026-12-21', 30),
        })?.target;
      expect(amount(1800)).toBe(1800);
      expect(amount(99999)).toBe(18000);
    });

    it('a daily, a weekly and a custom goal of one kind can exist together', () => {
      const day = st().addGoal({...juz, target: 1});
      const month = st().addGoal({
        ...juz,
        target: 30,
        period: custom('2027-02-08', 29),
      });
      expect(st().goals).toHaveLength(2);
      const again = st().addGoal({
        ...juz,
        target: 15,
        period: custom('2027-02-08', 29),
      });
      expect(again?.id).toBe(month?.id);
      expect(again?.id).not.toBe(day?.id);
      expect(st().goals.map(g => g.target)).toEqual([1, 15]);
    });

    it('a goal that ended does not count in the 3, and does not block its kind', () => {
      const old = st().addGoal({
        ...juz,
        target: 3,
        period: custom('2026-12-20', 7),
      });
      jest.setSystemTime(new Date(2026, 11, 28, 12));
      st().addGoal({...juz, target: 1});
      st().addGoal({activity: 'read', unit: 'pages', target: 5});
      const next = st().addGoal({
        ...juz,
        target: 30,
        period: custom('2027-02-08', 29),
      });
      expect(next).not.toBeNull();
      expect(next?.id).not.toBe(old?.id);
      // A goal that starts later counts.
      expect(
        st().addGoal({activity: 'read', unit: 'ayahs', target: 5}),
      ).toBeNull();
      expect(st().goals).toHaveLength(4);
    });

    it('scores the past again only when the goal counts another thing', () => {
      const goal = st().addGoal({
        ...juz,
        target: 3,
        period: {kind: 'weekly', start: '2026-12-21', days: 7, repeat: true},
      })!;
      jest.setSystemTime(new Date(2027, 0, 6, 12));
      const input = {...juz, target: 5};
      // The sheet shows the week of now: the same weeks, so the same goal.
      st().updateGoal(goal.id, {
        ...input,
        period: {kind: 'weekly', start: '2027-01-04', days: 7, repeat: true},
      });
      expect(st().goals[0]).toEqual({...goal, target: 5});
      st().updateGoal(goal.id, {
        ...input,
        period: {kind: 'weekly', start: '2027-01-05', days: 7, repeat: true},
      });
      expect(st().goals[0].createdAt).toBe(new Date().toISOString());
      st().updateGoal(goal.id, input);
      expect(st().goals[0]).not.toHaveProperty('period');
    });

    it('keeps the period kind in the day records', () => {
      st().addGoal({...juz, target: 1});
      st().addGoal({...juz, target: 30, period: custom('2026-12-20', 29)});
      st().recordRead('2026-12-26', {seconds: 20, ranges: [], pages: [2]});
      expect(st().days['2026-12-26'].goals).toEqual([
        {...juz, target: 1},
        {...juz, target: 30, every: 'custom'},
      ]);
    });
  });

  it('adds activity to a day and merges ranges and pages', () => {
    const st = useGoalsStore.getState();
    st.recordListen('2026-12-19', {seconds: 30, ranges: [[1, 3]]});
    st.recordListen('2026-12-19', {seconds: 30, ranges: [[3, 7]]});
    st.recordRead('2026-12-19', {seconds: 40, ranges: [[8, 12]], pages: [2]});
    st.recordRead('2026-12-19', {seconds: 20, ranges: [], pages: [2, 3]});
    const day = useGoalsStore.getState().days['2026-12-19'];
    expect(day.listen).toEqual({seconds: 60, ranges: [[1, 7]]});
    expect(day.read).toEqual({seconds: 60, ranges: [[8, 12]], pages: [2, 3]});
  });

  it('keeps the goals of the day in each record it writes (#1997)', () => {
    const st = useGoalsStore.getState();
    st.addGoal({activity: 'listen', unit: 'minutes', target: 10});
    st.recordListen('2026-12-19', {seconds: 30, ranges: []});
    expect(useGoalsStore.getState().days['2026-12-19'].goals).toEqual([
      {activity: 'listen', unit: 'minutes', target: 10},
    ]);
  });

  it('changes the kept goals of today only (#1997)', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 19, 12, 0, 0));
    try {
      const st = useGoalsStore.getState();
      const g = st.addGoal({activity: 'listen', unit: 'minutes', target: 10});
      st.recordListen('2026-12-18', {seconds: 30, ranges: []});
      st.recordListen('2026-12-19', {seconds: 30, ranges: []});
      useGoalsStore
        .getState()
        .updateGoal(g!.id, {activity: 'listen', unit: 'minutes', target: 25});
      useGoalsStore
        .getState()
        .addGoal({activity: 'read', unit: 'pages', target: 2});
      const days = useGoalsStore.getState().days;
      expect(days['2026-12-18'].goals).toEqual([
        {activity: 'listen', unit: 'minutes', target: 10},
      ]);
      expect(days['2026-12-19'].goals).toEqual([
        {activity: 'listen', unit: 'minutes', target: 25},
        {activity: 'read', unit: 'pages', target: 2},
      ]);
      useGoalsStore.getState().removeGoal(g!.id);
      expect(useGoalsStore.getState().days['2026-12-19'].goals).toEqual([
        {activity: 'read', unit: 'pages', target: 2},
      ]);
      // No record today: a goal change makes none.
      useGoalsStore.setState({days: {}});
      useGoalsStore
        .getState()
        .addGoal({activity: 'listen', unit: 'ayahs', target: 20});
      expect(useGoalsStore.getState().days).toEqual({});
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops days older than the keep window', () => {
    const st = useGoalsStore.getState();
    st.recordListen('2026-01-01', {seconds: 30, ranges: []});
    st.recordListen('2026-12-19', {seconds: 30, ranges: []});
    expect(Object.keys(useGoalsStore.getState().days)).toEqual(['2026-12-19']);
  });
});

describe('unsentBody', () => {
  const day: DayActivity = {
    ...emptyDay('2026-12-19'),
    read: {seconds: 125.6, ranges: [[1, 12]], pages: [1, 2]},
  };

  it('sends everything the first time', () => {
    expect(unsentBody(day)).toEqual({
      type: 'QURAN',
      date: '2026-12-19',
      mushafId: 5,
      seconds: 125,
      ranges: ['1:1-1:7', '2:1-2:5'],
    });
  });

  it('sends only the new part after a sync', () => {
    expect(
      unsentBody({...day, sent: {seconds: 100, ranges: [[1, 7]]}}),
    ).toEqual({
      type: 'QURAN',
      date: '2026-12-19',
      mushafId: 5,
      seconds: 25,
      ranges: ['2:1-2:5'],
    });
    expect(
      unsentBody({...day, sent: {seconds: 125, ranges: [[1, 12]]}}),
    ).toBeNull();
  });

  it('sends nothing for a listen-only day', () => {
    expect(
      unsentBody({
        ...emptyDay('2026-12-19'),
        listen: {seconds: 600, ranges: [[1, 7]]},
      }),
    ).toBeNull();
  });
});

describe('runGoalsSync', () => {
  const now = new Date(2026, 11, 19, 12);

  function deps(over: Partial<SyncDeps> = {}): SyncDeps & {bodies: unknown[]} {
    const bodies: unknown[] = [];
    return {
      bodies,
      isSignedIn: async () => true,
      post: async b => {
        bodies.push(b);
      },
      statusOf: () => 0,
      isAuthRequired: () => false,
      now: () => now,
      ...over,
    };
  }

  beforeEach(() => {
    useGoalsSyncStore.setState({
      status: 'idle',
      syncing: false,
      lastSyncedAt: null,
      failures: 0,
    });
    useGoalsStore
      .getState()
      .recordRead('2026-12-18', {seconds: 60, ranges: [[1, 7]], pages: [1]});
    useGoalsStore
      .getState()
      .recordRead('2026-12-19', {seconds: 30, ranges: [[8, 12]], pages: [2]});
  });

  it('says offline for a network error, and error after three', async () => {
    const d = deps({
      post: async () => {
        throw new Error('network');
      },
    });
    expect(await runGoalsSync(d)).toBe('offline');
    expect(await runGoalsSync(d)).toBe('offline');
    expect(await runGoalsSync(d)).toBe('error');
    expect(useGoalsSyncStore.getState().failures).toBe(3);
  });

  it('says error at once for an HTTP error', async () => {
    const d = deps({
      post: async () => {
        throw new Error('500');
      },
      statusOf: () => 500,
    });
    expect(await runGoalsSync(d)).toBe('error');
    expect(useGoalsSyncStore.getState().syncing).toBe(false);
  });

  it('posts each unsent day once, oldest first, and records it', async () => {
    const d = deps();
    expect(await runGoalsSync(d)).toBe('ok');
    expect(d.bodies.map(b => (b as {date: string}).date)).toEqual([
      '2026-12-18',
      '2026-12-19',
    ]);
    expect(useGoalsStore.getState().days['2026-12-19'].sent).toEqual({
      seconds: 30,
      ranges: [[8, 12]],
    });
    const again = deps();
    expect(await runGoalsSync(again)).toBe('ok');
    expect(again.bodies).toEqual([]);
    expect(useGoalsSyncStore.getState().status).toBe('ok');
  });

  it('says signedOut when nobody is signed in', async () => {
    const d = deps({isSignedIn: async () => false});
    expect(await runGoalsSync(d)).toBe('signedOut');
    expect(d.bodies).toEqual([]);
  });

  it('asks for a new sign-in on a 403 and keeps the day unsent', async () => {
    const d = deps({
      post: async () => {
        throw new Error('403');
      },
      statusOf: () => 403,
    });
    expect(await runGoalsSync(d)).toBe('needsSignIn');
    expect(useGoalsStore.getState().days['2026-12-18'].sent).toBeUndefined();
  });

  it('sends the later days when QF refuses one day', async () => {
    let n = 0;
    const d = deps({
      post: async () => {
        n += 1;
        if (n === 1) throw new Error('422');
      },
      statusOf: () => 422,
    });
    expect(await runGoalsSync(d)).toBe('error');
    expect(useGoalsStore.getState().days['2026-12-18'].sent).toBeUndefined();
    expect(useGoalsStore.getState().days['2026-12-19'].sent).toBeDefined();
  });

  it('stops at a network error and keeps the rest', async () => {
    let n = 0;
    const d = deps({
      post: async () => {
        n += 1;
        if (n === 2) throw new Error('network');
      },
    });
    expect(await runGoalsSync(d)).toBe('offline');
    expect(useGoalsStore.getState().days['2026-12-18'].sent).toBeDefined();
    expect(useGoalsStore.getState().days['2026-12-19'].sent).toBeUndefined();
  });
});
