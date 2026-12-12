// @ai Qariah (#918, TECH_DEBT #398): hold what a screen reads from a store
// while the app is in the background.
//
// While the app is in the background, Android holds every UI change that JS
// sends and applies all of them in one frame on return. The store stays live
// (the audio, the lock screen and the widgets read it). A screen reads it
// through a held selector instead: in the background the selector reads the
// state of the moment the app left, so a store change makes no render; on
// return the subscribers read the live state once.
//
// The same idea as foregroundPlayerState.ts, for any zustand store. Android
// only: iOS applies no queue of UI changes on return.
import {AppState, Platform} from 'react-native';

interface HoldableStore<S> {
  getState(): S;
  setState(partial: Partial<S>): void;
}

export type ForegroundHold<S> = <T>(
  selector: (state: S) => T,
) => (state: S) => T;

export function createForegroundHold<S>(
  store: HoldableStore<S>,
  platform: string = Platform.OS,
): ForegroundHold<S> {
  if (platform !== 'android') return selector => selector;

  let held: S | null =
    AppState.currentState === 'background' ? store.getState() : null;

  AppState.addEventListener('change', nextState => {
    if (nextState === 'background') {
      held = store.getState();
    } else if (nextState === 'active' && held !== null) {
      held = null;
      // A new state object makes each subscribed selector read the live state.
      store.setState({});
    }
  });

  return selector => state => selector(held ?? state);
}

const holds = new WeakMap<object, unknown>();

/**
 * The one hold of `store`: every screen that wraps its selectors with it
 * shares one snapshot and one release on return.
 */
export function foregroundHoldOf<S>(
  store: HoldableStore<S>,
): ForegroundHold<S> {
  let hold = holds.get(store) as ForegroundHold<S> | undefined;
  if (!hold) {
    hold = createForegroundHold(store);
    holds.set(store, hold);
  }
  return hold;
}
