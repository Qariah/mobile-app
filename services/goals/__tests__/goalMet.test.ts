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
      celebrated: {day: '', goalIds: []},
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
});
