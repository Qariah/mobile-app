// @ai Qariah (#1871) — was the app in front when it started, and is it now?
//
// iOS launches the app in the background for the catalog task
// (`expo-background-task`), and that launch runs the whole boot. Nobody sees
// its splash. These two values on the start events tell such a boot from a
// start that a person sees:
//
//   launch_state  the AppState at JS start
//   app_state     the AppState when the event fires
//
// READ BOTH. `launch_state` alone does not prove a background launch. React
// Native 0.88 reports at JS start:
//   - Android: `active` only when the host resume has already reached the
//     React context, else `background` (AppStateModule.kt). A normal launch can
//     thus read `background`, and `active` follows. `inactive` does not exist.
//   - iOS: the live UIApplication state (RCTAppState.mm): `background` for a
//     background launch, and `background`, `inactive` or `active` for a normal
//     one, by how far the scene is. `active` follows.
// A start that a person saw has at least one value that is not `background`.

import {AppState, TurboModuleRegistry, type TurboModule} from 'react-native';

/** The AppState that React Native holds now; 'unknown' when it has none. */
export function currentAppState(): string {
  const state: unknown = AppState.currentState;
  return typeof state === 'string' ? state : 'unknown';
}

/**
 * The AppState at JS start. `entry.ts` imports this module for its side effect,
 * before the router: with `inlineRequires`, a normal import would run it at the
 * first use, which is after the boot.
 */
export const launchState = currentAppState();

export interface LaunchStateProps {
  /** The AppState at JS start. Read it together with `app_state`. */
  launch_state: string;
  /** The AppState when the event fires. */
  app_state: string;
}

/** The two values, for an event or for Sentry tags. */
export function launchStateProps(
  appState: string = currentAppState(),
): LaunchStateProps {
  return {launch_state: launchState, app_state: appState};
}

/**
 * True when a person can see the app. Only `background` says that nobody can:
 * `inactive` is still on screen (a system alert, Control Center), and an
 * unknown state counts as in front, so the splash watchdog never waits for a
 * report that does not come.
 */
export function isInFront(state: string): boolean {
  return state !== 'background';
}

interface AppStateNativeModule extends TurboModule {
  getCurrentAppState(
    onState: (data: {app_state: string}) => void,
    onError: () => void,
  ): void;
}

/**
 * Asks the platform for the state now. `AppState.currentState` is a copy that
 * changes only with an event, and Android drops an event that comes while the
 * React instance starts (AppStateModule.kt `sendEvent`). `done` gets 'unknown'
 * when the platform cannot answer.
 */
export function readNativeAppState(done: (state: string) => void): void {
  let native: AppStateNativeModule | null | undefined;
  try {
    native = TurboModuleRegistry.get<AppStateNativeModule>('AppState');
  } catch {
    // No module: 'unknown', below.
  }
  if (!native) {
    done('unknown');
    return;
  }
  native.getCurrentAppState(
    data => done(data?.app_state ?? 'unknown'),
    () => done('unknown'),
  );
}
