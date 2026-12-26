// @ai-generated
/**
 * Goals state that is not stored: what the counters know now. The Today
 * card and the Goals screen read it.
 */
import {create} from 'zustand';

/**
 * Whether the recitation in the player has ayah timings. 'no' means that
 * an ayah goal moves only when a surah plays to the end (decision 5A), and
 * the card says so (critique.md, 37).
 */
export type ListenTimings = 'unknown' | 'yes' | 'no';

interface GoalsLiveState {
  listenTimings: ListenTimings;
}

export const useGoalsLiveStore = create<GoalsLiveState>(() => ({
  listenTimings: 'unknown',
}));

export function setListenTimings(value: ListenTimings): void {
  if (useGoalsLiveStore.getState().listenTimings !== value) {
    useGoalsLiveStore.setState({listenTimings: value});
  }
}
