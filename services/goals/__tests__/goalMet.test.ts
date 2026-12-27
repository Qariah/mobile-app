// @ai-generated
import {AppState} from 'react-native';
import {useGoalsStore} from '../store';
import {dayKey} from '../progress';
import {startGoalMetWatcher, stopGoalMetWatcher} from '../goalMet';

const mockShowToast = jest.fn();
jest.mock('@/utils/toastUtils', () => ({
  showToast: (...a: unknown[]) => mockShowToast(...a),
}));
jest.mock('@/utils/haptics', () => ({mediumHaptics: jest.fn()}));

describe('goal met note', () => {
  beforeEach(() => {
    mockShowToast.mockClear();
    Object.defineProperty(AppState, 'currentState', {
      value: 'active',
      configurable: true,
    });
    useGoalsStore.setState({
      goals: [],
      days: {},
      metIn: {},
    });
  });
  afterEach(() => stopGoalMetWatcher());

  it('shows a note when listening meets a goal', () => {
    const today = dayKey(new Date());
    useGoalsStore.getState().addGoal({
      activity: 'listen',
      unit: 'minutes',
      target: 1,
    });
    startGoalMetWatcher();
    useGoalsStore.getState().recordListen(today, {seconds: 61, ranges: []});
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    useGoalsStore.getState().recordListen(today, {seconds: 30, ranges: []});
    expect(mockShowToast).toHaveBeenCalledTimes(1); // once each day
  });

  it('shows no note for a new goal that is met already', () => {
    const today = dayKey(new Date());
    useGoalsStore.getState().recordListen(today, {seconds: 600, ranges: []});
    startGoalMetWatcher();
    useGoalsStore.getState().addGoal({
      activity: 'listen',
      unit: 'minutes',
      target: 5,
    });
    expect(mockShowToast).not.toHaveBeenCalled();
    // The goal is marked: more listening gives no late note.
    useGoalsStore.getState().recordListen(today, {seconds: 30, ranges: []});
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  describe('a longer goal (#2076)', () => {
    const at = (day: number, hour = 12) =>
      jest.setSystemTime(new Date(2026, 11, day, hour));
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const listen = (seconds: number) =>
      useGoalsStore
        .getState()
        .recordListen(dayKey(new Date()), {seconds, ranges: []});

    it('gives one note in each period, not each day', () => {
      at(7);
      useGoalsStore.getState().addGoal({
        activity: 'listen',
        unit: 'minutes',
        target: 60,
        period: {kind: 'weekly', start: '2026-12-07', days: 7, repeat: true},
      });
      startGoalMetWatcher();
      listen(40 * 60);
      expect(mockShowToast).not.toHaveBeenCalled();
      at(9);
      listen(20 * 60);
      expect(mockShowToast).toHaveBeenCalledTimes(1);
      at(10);
      listen(90 * 60);
      expect(mockShowToast).toHaveBeenCalledTimes(1);
      at(14); // The next week.
      listen(60 * 60);
      expect(mockShowToast).toHaveBeenCalledTimes(2);
    });

    it('a period that already has the amount gives no note', () => {
      at(9);
      listen(60 * 60);
      startGoalMetWatcher();
      useGoalsStore.getState().addGoal({
        activity: 'listen',
        unit: 'minutes',
        target: 60,
        period: {kind: 'weekly', start: '2026-12-07', days: 7, repeat: true},
      });
      listen(60);
      expect(mockShowToast).not.toHaveBeenCalled();
    });

    it('removes a goal that ended more than 7 days ago at the start', () => {
      at(1);
      const add = (unit: 'minutes' | 'ayahs', days: number) =>
        useGoalsStore.getState().addGoal({
          activity: 'listen',
          unit,
          target: 60,
          period: {kind: 'custom', start: '2026-12-01', days, repeat: false},
        });
      add('minutes', 2);
      add('ayahs', 3);
      at(10); // December 2 is 8 days ago, December 3 is 7.
      startGoalMetWatcher();
      expect(useGoalsStore.getState().goals.map(g => g.unit)).toEqual([
        'ayahs',
      ]);
    });
  });
});
