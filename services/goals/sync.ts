// @ai-generated
/**
 * Quran Foundation sync of read activity (the goalsSync flag).
 *
 * QF stores activity as ayah ranges and seconds for each day
 * (POST /auth/v1/activity-days, type QURAN), and each write ADDS to the day.
 * So the phone sends only what it did not send before: the new ranges, and
 * the seconds since the last write. Ranges are safe to send again; seconds
 * are not, so the phone records what QF accepted (`sent`) and never sends the
 * same seconds twice.
 *
 * Listen activity stays on the phone: QF has no listen activity type.
 * Qariah never changes the person's Quran.com reading goal (decision 6A).
 *
 * A token from before this build has no `activity_day` permission: QF answers
 * 403, and the Goals screen asks the person to sign in again.
 */
import {create} from 'zustand';
import {isQariahFeatureEnabled} from '@/config/qariahFeatureFlags';
import {subtractRanges, toQfRanges} from './ranges';
import {useGoalsStore} from './store';
import type {DayActivity} from './types';

/** Quran.com's default Mushaf (KFGQPC Hafs, 604 Madani pages). */
export const QF_MUSHAF_ID = 5;
/** Days older than this are not sent. */
export const SYNC_WINDOW_DAYS = 14;

export type GoalsSyncStatus =
  | 'off'
  | 'signedOut'
  | 'idle'
  | 'syncing'
  | 'ok'
  | 'needsSignIn'
  /** No connection: not an error (design-spec.md §4). */
  | 'offline'
  | 'error';

interface GoalsSyncState {
  /** The result of the last sync. 'syncing' only before the first result. */
  status: GoalsSyncStatus;
  /** A sync runs now. The screen shows no spinner for it (§2). */
  syncing: boolean;
  lastSyncedAt: number | null;
  /** Failed syncs in a row. The error state shows from 3 (§4). */
  failures: number;
}

/** Network failures in a row before the row says "Could not sync". */
export const OFFLINE_FAILURES_BEFORE_ERROR = 3;

export const useGoalsSyncStore = create<GoalsSyncState>(() => ({
  status:
    isQariahFeatureEnabled('goals') && isQariahFeatureEnabled('goalsSync')
      ? 'idle'
      : 'off',
  syncing: false,
  lastSyncedAt: null,
  failures: 0,
}));

export interface ActivityDayBody {
  type: 'QURAN';
  date: string;
  mushafId: number;
  seconds?: number;
  ranges?: string[];
}

/** The body for the unsent part of a day, or null when nothing is new. */
export function unsentBody(day: DayActivity): ActivityDayBody | null {
  const sentSeconds = day.sent?.seconds ?? 0;
  const seconds = Math.floor(day.read.seconds - sentSeconds);
  const ranges = subtractRanges(day.read.ranges, day.sent?.ranges ?? []);
  if (seconds < 1 && ranges.length === 0) return null;
  const body: ActivityDayBody = {
    type: 'QURAN',
    date: day.day,
    mushafId: QF_MUSHAF_ID,
  };
  if (seconds >= 1) body.seconds = seconds;
  if (ranges.length > 0) body.ranges = toQfRanges(ranges);
  return body;
}

export interface SyncDeps {
  isSignedIn: () => Promise<boolean>;
  post: (body: ActivityDayBody) => Promise<void>;
  /** The HTTP status of a failed post (0 = network). */
  statusOf: (error: unknown) => number;
  isAuthRequired: (error: unknown) => boolean;
  now: () => Date;
}

function windowStart(now: Date): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - SYNC_WINDOW_DAYS);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

/** Sends the unsent read activity. Never throws. */
export async function runGoalsSync(deps: SyncDeps): Promise<GoalsSyncStatus> {
  const set = (status: GoalsSyncStatus) => {
    useGoalsSyncStore.setState(s => {
      const failed = status === 'offline' || status === 'error';
      const failures = failed ? s.failures + 1 : 0;
      return {
        status:
          status === 'offline' && failures >= OFFLINE_FAILURES_BEFORE_ERROR
            ? 'error'
            : status,
        syncing: false,
        failures,
        lastSyncedAt: status === 'ok' ? deps.now().getTime() : s.lastSyncedAt,
      };
    });
    return useGoalsSyncStore.getState().status;
  };
  if (
    !isQariahFeatureEnabled('goals') ||
    !isQariahFeatureEnabled('goalsSync')
  ) {
    set('off');
    return 'off';
  }
  try {
    if (!(await deps.isSignedIn())) {
      set('signedOut');
      return 'signedOut';
    }
  } catch {
    return set('error');
  }
  useGoalsSyncStore.setState({syncing: true});
  const from = windowStart(deps.now());
  const days = Object.values(useGoalsStore.getState().days)
    .filter(d => d.day >= from)
    .sort((a, b) => a.day.localeCompare(b.day));
  // A day that QF refuses (an HTTP error) must not block the later days.
  let refused = false;
  for (const day of days) {
    const body = unsentBody(day);
    if (!body) continue;
    try {
      await deps.post(body);
      // Record what QF now holds: the totals at the time of this body.
      useGoalsStore.getState().markSent(day.day, {
        seconds: (day.sent?.seconds ?? 0) + (body.seconds ?? 0),
        ranges: day.read.ranges,
      });
    } catch (e) {
      if (deps.isAuthRequired(e)) return set('signedOut');
      const status = deps.statusOf(e);
      if (status === 401 || status === 403) return set('needsSignIn');
      // No HTTP status: no connection, so the later days fail too.
      if (status === 0) return set('offline');
      refused = true;
    }
  }
  return set(refused ? 'error' : 'ok');
}
