// @ai Qariah: the playback position and the queue that the UI reads.
//
// While the app is in the background, Android holds every UI change that JS
// sends and applies all of them in one frame on return. A long listen then
// freezes the return, up to an ANR. A track change costs the most, because the
// full player mounts a new verse list for it. The store stays live for the car,
// the widgets and session restore. The UI reads it through these selectors,
// which hold each value until the app is active again.
//
// TECH_DEBT #396 (issue #917): the player buttons also read the playback state
// and the track-loading flag. Each track change sets both two times (loading,
// then playing), so they are held here too.
import {AppState} from 'react-native';
import {usePlayerStore} from './playerStore';

type StoreState = ReturnType<typeof usePlayerStore.getState>;
type PlayerQueue = StoreState['queue'];
type PlaybackState = StoreState['playback']['state'];

let held: {
  position: number;
  queue: PlayerQueue;
  state: PlaybackState;
  trackLoading: boolean;
} | null = null;

AppState.addEventListener('change', nextState => {
  if (nextState === 'background') {
    const {playback, queue, loading} = usePlayerStore.getState();
    held = {
      position: playback.position,
      queue,
      state: playback.state,
      trackLoading: loading.trackLoading,
    };
  } else if (nextState === 'active' && held !== null) {
    held = null;
    // A new state makes each subscribed selector read the live values now.
    usePlayerStore.setState(state => ({playback: {...state.playback}}));
  }
});

export function selectForegroundPosition(state: {
  playback: {position: number};
}): number {
  return held ? held.position : state.playback.position;
}

export function selectForegroundQueue(state: {
  queue: PlayerQueue;
}): PlayerQueue {
  return held ? held.queue : state.queue;
}

export function selectForegroundPlaybackState(state: {
  playback: {state: PlaybackState};
}): PlaybackState {
  return held ? held.state : state.playback.state;
}

export function selectForegroundTrackLoading(state: {
  loading: {trackLoading: boolean};
}): boolean {
  return held ? held.trackLoading : state.loading.trackLoading;
}
