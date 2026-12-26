// @ai-generated
// Qariah (#301, #1187): stop the reader launch-death loop.
//
// Sentry QARIAHV2-1Z showed a loop on iOS. A launch restores the Mushaf
// reader, the process dies 0.3 to 2 s after the reader mounts, and the next
// launch restores the reader again. One user died 6 times in 46 s.
//
// The guard keeps one mark:
//   - Each launch sets the mark before the restore decision (beginLaunch).
//   - The launch "survives" when the app leaves the foreground (iOS
//     'inactive' or 'background'), or when LAUNCH_SURVIVAL_MS pass after the
//     boot ends. Then the mark goes (markLaunchSurvived). A person who
//     force-quits opens the app switcher first, and iOS sends 'inactive'
//     then, so a force-quit keeps the restore. A jetsam or watchdog kill
//     sends no event.
//   - If the mark is still set when the next launch starts, the previous
//     launch did not survive. That launch does not restore the reader.
//
// The user loses the reader place one time. A normal launch still restores.
//
// The boot sentinel (services/diagnostics/bootSentinel.ts) is not this mark:
// it clears at the boot's 'ready', before the reader mounts and dies.
//
// The mark lives in the lazy, guarded 'analytics' MMKV store: a storage error
// must never throw into the launch. With no store, the guard does nothing and
// the restore works as before.
import {useEffect} from 'react';
import {AppState} from 'react-native';
import * as Sentry from '@sentry/react-native';
import {analyticsStore} from '@/services/diagnostics/analyticsStore';

const KEY = 'readerGuard:launchInFlight';

/**
 * A launch survives this long after the boot ends. Why 20 s:
 *   - QARIAHV2-1Z: most launch deaths came 1.5 to 6 s into the session, each
 *     one 0.3 to 2 s after the reader mounted. 48 of 84 events had a session
 *     under 20 s.
 *   - QARIAHV2-2F (the Skia hang): 5 to 10 s after the launch.
 *   - The restore waits at most RESTORE_SAFETY_LIMIT_MS (15 s) after the push
 *     (hooks/readerRestoreState.ts). 20 s covers that window with a margin.
 * A longer value makes a fast force-quit skip one restore. A shorter value
 * lets a slow death loop again.
 */
export const LAUNCH_SURVIVAL_MS = 20000;

// One answer for each process. React can call the layout initializer twice.
let previousLaunchDied: boolean | null = null;

/**
 * Starts the guard of this launch. It returns true when the previous launch
 * did not survive. The first call reads and sets the mark. Later calls in the
 * same process return the same answer.
 */
export function beginLaunch(): boolean {
  if (previousLaunchDied !== null) return previousLaunchDied;
  let died = false;
  const mmkv = analyticsStore();
  if (mmkv) {
    try {
      died = mmkv.getBoolean(KEY) ?? false;
      mmkv.set(KEY, true);
    } catch {
      died = false; // a storage error never blocks the restore
    }
  }
  previousLaunchDied = died;
  return died;
}

/** This launch reached a stable point. The next launch may restore. */
export function markLaunchSurvived(): void {
  const mmkv = analyticsStore();
  if (!mmkv) return;
  try {
    mmkv.remove(KEY);
  } catch {
    // The next launch skips one restore at most.
  }
}

/**
 * The decision of the root layout for this launch: true when it may push the
 * reader. Call it once, before any route mounts. It always starts the guard,
 * so a launch with no restore also sets the mark.
 *
 * When the reader was open and the previous launch did not survive, it clears
 * the reader flag (so a later launch does not restore either) and tags the
 * Sentry scope, so a death in this launch shows that the guard acted.
 */
export function readerRestoreAllowed(
  lastScreenWasReader: boolean,
  clearReaderFlag: () => void,
): boolean {
  const died = beginLaunch();
  if (!lastScreenWasReader) return false;
  if (!died) return true;
  clearReaderFlag();
  try {
    Sentry.setTag('reader_restore_skipped', 'prev_launch_died');
    Sentry.addBreadcrumb({
      category: 'diag',
      level: 'info',
      message: 'reader restore skipped: the previous launch did not survive',
    });
  } catch {
    // Diagnostics only.
  }
  return false;
}

/**
 * Clears the mark when this launch reaches a stable point: the app leaves the
 * foreground, or LAUNCH_SURVIVAL_MS pass after the boot ends (bootDone).
 * The root layout calls it.
 */
export function useLaunchSurvivalMark(bootDone: boolean): void {
  useEffect(() => {
    // A launch in the background is not a launch into the reader.
    if (AppState.currentState === 'background') {
      markLaunchSurvived();
      return;
    }
    const sub = AppState.addEventListener('change', state => {
      if (state === 'inactive' || state === 'background') markLaunchSurvived();
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!bootDone) return;
    const id = setTimeout(markLaunchSurvived, LAUNCH_SURVIVAL_MS);
    return () => clearTimeout(id);
  }, [bootDone]);
}

/** Tests only: forget the answer of this process. */
export function __resetReaderLaunchGuardForTests(): void {
  previousLaunchDied = null;
}
