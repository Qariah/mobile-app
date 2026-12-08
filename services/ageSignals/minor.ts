// @ai RFC-027: isMinor() and useIsMinor(), the one hook for the forks.
//
// True only when the store reported a band and its upper bound is below
// `minorBelow`. No band means "not known", and the app keeps its current
// behaviour.

import {ageSignals} from '@/config/ageSignals';
import {useAgeSignalStore, type AgeSignalState} from './ageSignalStore';

export function isMinorBand(
  state: Pick<AgeSignalState, 'upperBound'>,
  minorBelow: number = ageSignals.minorBelow,
): boolean {
  return state.upperBound !== null && state.upperBound < minorBelow;
}

/** The current answer, for code outside React. */
export function isMinor(): boolean {
  return isMinorBand(useAgeSignalStore.getState());
}

/** The current answer, for a component; it re-renders when the band changes. */
export function useIsMinor(): boolean {
  return useAgeSignalStore(state => isMinorBand(state));
}

/** Calls `listener` each time the answer of isMinor() changes. */
export function onMinorChange(listener: (minor: boolean) => void): () => void {
  let last = isMinor();
  return useAgeSignalStore.subscribe(state => {
    const next = isMinorBand(state);
    if (next === last) return;
    last = next;
    listener(next);
  });
}
