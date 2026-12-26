// @ai-generated
/**
 * The app side of the goals sync: the QF SDK call, the sign-in check and the
 * one-minute throttle. The logic is in sync.ts.
 */
import {getQfSdk} from '@/services/auth/sdkClient';
import {loadTokens} from '@/services/auth/tokenStore';
import {
  QfApiError,
  QfAuthRequiredError,
  withQfCall,
} from '@/services/userState/qfErrors';
import {
  runGoalsSync,
  useGoalsSyncStore,
  type ActivityDayBody,
  type GoalsSyncStatus,
  type SyncDeps,
} from './sync';

/** The least time between two automatic syncs. */
const MIN_INTERVAL_MS = 60_000;

type RawOperation = (args: {body: unknown}) => Promise<unknown>;

async function postActivityDay(body: ActivityDayBody): Promise<void> {
  // The SDK has no typed call for activity days: use the raw operation by its
  // operationId (docs/operations/standing-rules/qf-oauth.md).
  const auth = getQfSdk().auth as unknown as {
    raw?: Record<string, RawOperation | undefined>;
  };
  const op = auth.raw?.postV1ActivityDays;
  if (typeof op !== 'function') {
    throw new QfApiError(
      'QF SDK has no postV1ActivityDays',
      0,
      '/activity-days',
    );
  }
  await withQfCall('/activity-days', () => op({body}));
}

export const appSyncDeps: SyncDeps = {
  isSignedIn: async () => (await loadTokens()) !== null,
  post: postActivityDay,
  statusOf: e => (e instanceof QfApiError ? e.status : 0),
  isAuthRequired: e => e instanceof QfAuthRequiredError,
  now: () => new Date(),
};

let inFlight: Promise<GoalsSyncStatus> | null = null;
let lastRunAt = 0;

/**
 * Sends the unsent read activity, unless a sync runs or one ran in the last
 * minute (`force` skips the minute). Never throws.
 */
export function requestGoalsSync(force = false): Promise<GoalsSyncStatus> {
  if (inFlight) return inFlight;
  if (!force && Date.now() - lastRunAt < MIN_INTERVAL_MS) {
    return Promise.resolve(useGoalsSyncStore.getState().status);
  }
  lastRunAt = Date.now();
  inFlight = runGoalsSync(appSyncDeps)
    .catch(e => {
      if (__DEV__) console.warn('[goals] sync failed:', e);
      useGoalsSyncStore.setState({status: 'error'});
      return 'error' as const;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
