import {AppState} from 'react-native';
import {usePlayerStore} from '../playerStore';
import {
  selectForegroundPlaybackState,
  selectForegroundPosition,
  selectForegroundQueue,
  selectForegroundTrackLoading,
} from '../foregroundPlayerState';

jest.mock('../playerStore', () => {
  const {create} = require('zustand');
  return {
    usePlayerStore: create(() => ({
      playback: {position: 0, state: 'playing'},
      queue: {tracks: [], currentIndex: 0},
      loading: {trackLoading: false},
    })),
  };
});

const setPosition = (position: number) =>
  usePlayerStore.setState(state => ({
    playback: {...state.playback, position},
  }));

const changeAppState = (nextState: string) => {
  (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .forEach(([, listener]) => listener(nextState));
};

describe('selectForegroundPosition', () => {
  it('follows the store while the app is active', () => {
    setPosition(10);
    expect(selectForegroundPosition(usePlayerStore.getState())).toBe(10);
  });

  it('holds the position in the background, and the store stays live', () => {
    setPosition(20);
    changeAppState('background');
    setPosition(90);
    expect(usePlayerStore.getState().playback.position).toBe(90);
    expect(selectForegroundPosition(usePlayerStore.getState())).toBe(20);
    changeAppState('active');
  });

  it('notifies subscribers with the live position on return', () => {
    setPosition(30);
    changeAppState('background');
    setPosition(120);
    const seen: number[] = [];
    const unsubscribe = usePlayerStore.subscribe(state =>
      seen.push(selectForegroundPosition(state)),
    );
    changeAppState('active');
    unsubscribe();
    expect(seen).toEqual([120]);
  });

  it('does not notify on a return with nothing held', () => {
    const listener = jest.fn();
    const unsubscribe = usePlayerStore.subscribe(listener);
    changeAppState('active');
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('selectForegroundQueue', () => {
  const setIndex = (currentIndex: number) =>
    usePlayerStore.setState(state => ({
      queue: {...state.queue, currentIndex},
    }));

  it('holds the queue in the background, and the store stays live', () => {
    setIndex(1);
    changeAppState('background');
    setIndex(2);
    expect(usePlayerStore.getState().queue.currentIndex).toBe(2);
    expect(selectForegroundQueue(usePlayerStore.getState()).currentIndex).toBe(
      1,
    );
    changeAppState('active');
  });

  it('notifies subscribers with the live queue on return', () => {
    setIndex(3);
    changeAppState('background');
    setIndex(4);
    const seen: number[] = [];
    const unsubscribe = usePlayerStore.subscribe(state =>
      seen.push(selectForegroundQueue(state).currentIndex),
    );
    changeAppState('active');
    unsubscribe();
    expect(seen).toEqual([4]);
  });
});

// TECH_DEBT #396 (issue #917): the player buttons read these two values.
describe('selectForegroundPlaybackState and selectForegroundTrackLoading', () => {
  type State = ReturnType<typeof usePlayerStore.getState>['playback']['state'];
  const setTrackChange = (state: State, trackLoading: boolean) =>
    usePlayerStore.setState(s => ({
      playback: {...s.playback, state},
      loading: {...s.loading, trackLoading},
    }));

  it('follow the store while the app is active', () => {
    setTrackChange('loading', true);
    const s = usePlayerStore.getState();
    expect(selectForegroundPlaybackState(s)).toBe('loading');
    expect(selectForegroundTrackLoading(s)).toBe(true);
    setTrackChange('playing', false);
  });

  it('hold both values across a track change in the background', () => {
    setTrackChange('playing', false);
    changeAppState('background');
    const seen: Array<[string, boolean]> = [];
    const unsubscribe = usePlayerStore.subscribe(s =>
      seen.push([
        selectForegroundPlaybackState(s),
        selectForegroundTrackLoading(s),
      ]),
    );
    setTrackChange('loading', true);
    setTrackChange('playing', false);
    setTrackChange('paused', false);
    expect(usePlayerStore.getState().playback.state).toBe('paused');
    expect(seen).toEqual([
      ['playing', false],
      ['playing', false],
      ['playing', false],
    ]);
    changeAppState('active');
    unsubscribe();
    expect(seen[seen.length - 1]).toEqual(['paused', false]);
    setTrackChange('playing', false);
  });
});
