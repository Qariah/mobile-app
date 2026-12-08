// @ai RFC-027: the age band that the store reported, on the device only.
//
// The band, the status and the check time never go to PostHog, Sentry or a
// server: the Play Age Signals terms forbid analytics use.
//
// The store is a synchronous MMKV read, so Sentry.init can read the saved band
// before the first render (the session replay is an init-time setting). The
// MMKV handle is lazy and guarded, as in services/diagnostics/analyticsStore.ts:
// a failed open means "no saved band", and nothing throws into the caller.

import {create} from 'zustand';
import type {MMKV} from 'react-native-mmkv';

export interface AgeSignalState {
  lowerBound: number | null;
  upperBound: number | null;
  /** The store's status, for example 'SHARED'; null on iOS. */
  status: string | null;
  checkedAt: number | null;
}

const KEY = 'age-signal-state';
const EMPTY: AgeSignalState = {
  lowerBound: null,
  upperBound: null,
  status: null,
  checkedAt: null,
};

let mmkv: MMKV | null | undefined; // undefined = not tried; null = failed

function storage(): MMKV | null {
  if (mmkv !== undefined) return mmkv;
  try {
    const {createMMKV} =
      require('react-native-mmkv') as typeof import('react-native-mmkv');
    mmkv = createMMKV({id: 'age-signals'});
  } catch {
    mmkv = null;
  }
  return mmkv;
}

function asBound(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The saved state, or the empty state when nothing is saved or the read fails. */
export function readSavedAgeSignal(): AgeSignalState {
  try {
    const raw = storage()?.getString(KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<AgeSignalState>;
    return {
      lowerBound: asBound(parsed.lowerBound),
      upperBound: asBound(parsed.upperBound),
      status: typeof parsed.status === 'string' ? parsed.status : null,
      checkedAt: asBound(parsed.checkedAt),
    };
  } catch {
    return EMPTY;
  }
}

interface AgeSignalStore extends AgeSignalState {
  save: (next: AgeSignalState) => void;
}

export const useAgeSignalStore = create<AgeSignalStore>()(set => ({
  ...readSavedAgeSignal(),
  save: next => {
    try {
      storage()?.set(KEY, JSON.stringify(next));
    } catch {
      // The band stays in memory for this process only.
    }
    set(next);
  },
}));

/** Test seam: forget the MMKV handle and reload the store from it. */
export function __resetAgeSignalStoreForTests(): void {
  mmkv = undefined;
  useAgeSignalStore.setState(readSavedAgeSignal());
}
