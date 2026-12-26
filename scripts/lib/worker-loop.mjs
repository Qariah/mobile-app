// @ai
//
// scripts/lib/worker-loop.mjs — the rules of the worker loop (owner, 2026-12-12, D1 A).
// ---------------------------------------------------------------------------
// Before 2026-12-12 the scoped worker took ONE bundle a run, and the next firing (07:30 or
// 11:30 PT) took the next one. Now the live Dispatcher (scripts/dispatcher-shadow.mjs
// `cycle --live`, scripts/lib/dispatcher-live.mjs workerStep) starts the next worker run as
// soon as the last one ends, while eligible work remains, the pause switch is off and the
// Usage Budget lets the worker run. One worker runs at a time.
//
// The loop state is one JSON file, <run-state dir>/worker-loop.state (not `.json`, so that
// the stale-file sweep of scripts/run-start.sh keeps it):
//   {starts: [{at, job, sessionId}], startFailures: [{at, error}], ends: [{at, status}],
//    idle: {at, signature} | null}
// scripts/worker-loop.mjs writes it: `started` (the Dispatcher, after a start), `ended`
// (scripts/run-end.sh worker), `idle` (a worker run that found no bundle it could take).
//
// Every function here is pure, except the two small file helpers at the end.

import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

/** The defaults of `workers.loop` in docs/operations/auto-sprint-policy.json. */
export const LOOP_DEFAULTS = {
  enabled: true,
  maxWorkers: 1,
  maxStartsPerDay: 12,
  startGraceMinutes: 20,
  checkEveryMinutes: 10,
  stopAfterFailedRuns: 2,
  startRetryMinutes: 30,
};

/** The rules: `workers.loop` of the policy over the defaults. */
export function loopRules(policy = {}) {
  return {...LOOP_DEFAULTS, ...((policy.workers || {}).loop || {})};
}

const KEEP = 50;
const ms = t => Date.parse(t || '') || 0;
const last = list => (list && list.length ? list[list.length - 1] : null);

/** The empty loop state. */
export function emptyLoop() {
  return {starts: [], startFailures: [], ends: [], idle: null};
}

/** A loop state read from text; a broken or missing file is the empty state. */
export function parseLoop(text) {
  try {
    const j = JSON.parse(text);
    return {...emptyLoop(), ...(j && typeof j === 'object' ? j : {})};
  } catch {
    return emptyLoop();
  }
}

const push = (list, row) => [...(list || []), row].slice(-KEEP);

export function recordStart(loop, {at, job = '', sessionId = ''}) {
  return {...loop, starts: push(loop.starts, {at, job, sessionId})};
}

export function recordStartFailure(loop, {at, error = ''}) {
  return {
    ...loop,
    startFailures: push(loop.startFailures, {
      at,
      error: String(error).slice(0, 300),
    }),
  };
}

export function recordEnd(loop, {at, status}) {
  return {...loop, ends: push(loop.ends, {at, status})};
}

/** A worker run found nothing it could take in this queue (its signature). */
export function recordIdle(loop, {at, signature}) {
  return {...loop, idle: {at, signature}};
}

/**
 * The signature of a queue: its item ids, sorted. A worker that found nothing in a queue
 * with this signature finds nothing in it again; a new item or a gone item changes it.
 */
export function queueSignature(items = []) {
  return [...new Set((items || []).map(i => String(i.id)))].sort().join(',');
}

/**
 * The worker runs that are in progress: the run-state files of the run-limits hook
 * (<run-state dir>/<session id>.json, task `worker`) younger than staleMs.
 * runs = [{task, startedAt, sessionId}]
 */
export function runningWorkers(runs = [], {now, staleMs}) {
  return (runs || []).filter(
    r =>
      r &&
      r.task === 'worker' &&
      Number.isFinite(Number(r.startedAt)) &&
      now - Number(r.startedAt) < staleMs,
  );
}

/** The FAILED worker runs at the end of the list, in a row. */
export function failedInARow(loop) {
  let n = 0;
  for (const e of [...(loop.ends || [])].reverse()) {
    if (e.status !== 'FAILED') break;
    n++;
  }
  return n;
}

/** The starts in the 24 hours before now. */
export function startsInADay(loop, now) {
  return (loop.starts || []).filter(s => now - ms(s.at) < 86400000).length;
}

/**
 * May the Dispatcher start a worker run now? The order of the checks is the order of the
 * reasons. → {due, code, why}. The codes:
 *   due             start one now
 *   off             workers.loop.enabled is false
 *   paused          the pause switch (`pipeline-paused`, `off:worker`) stops the worker
 *   budget          the Usage Budget gives this window to the train or the Auditor
 *   running         a worker run is in progress
 *   starting        the Dispatcher started one less than startGraceMinutes ago, and its
 *                   run has not started or ended yet
 *   failing         the last stopAfterFailedRuns worker runs FAILED (the watchdog flags it)
 *   start-failing   the last start failed less than startRetryMinutes ago
 *   cap             maxStartsPerDay starts in the last 24 hours
 *   empty           no eligible work
 *   idle-same-queue the last worker found nothing it could take in this same queue
 */
export function workerDue({
  queue = [],
  running = [],
  loop = emptyLoop(),
  budget = 'run',
  paused = false,
  rules = LOOP_DEFAULTS,
  now,
}) {
  const out = (due, code, why) => ({due, code, why});
  if (!rules.enabled) return out(false, 'off', 'workers.loop.enabled is false');
  if (paused) return out(false, 'paused', 'the pause switch stops the worker');
  if (budget === 'wait')
    return out(
      false,
      'budget',
      'the Usage Budget gives this window to another run',
    );
  if (running.length >= rules.maxWorkers)
    return out(
      false,
      'running',
      `a worker run is in progress (${running
        .map(r => r.sessionId || '?')
        .join(', ')})`,
    );
  const start = last(loop.starts);
  const end = last(loop.ends);
  if (
    start &&
    now - ms(start.at) < rules.startGraceMinutes * 60000 &&
    !(end && ms(end.at) >= ms(start.at))
  )
    return out(
      false,
      'starting',
      `the Dispatcher started a worker at ${start.at} (job ${
        start.job || '?'
      }); its run has not started yet`,
    );
  const failed = failedInARow(loop);
  if (failed >= rules.stopAfterFailedRuns)
    return out(
      false,
      'failing',
      `the last ${failed} worker runs FAILED; the loop waits for a repair`,
    );
  const fail = last(loop.startFailures);
  if (
    fail &&
    now - ms(fail.at) < rules.startRetryMinutes * 60000 &&
    !(start && ms(start.at) > ms(fail.at))
  )
    return out(
      false,
      'start-failing',
      `the last start failed at ${fail.at} (${fail.error}); the next try is after ${rules.startRetryMinutes} minutes`,
    );
  if (startsInADay(loop, now) >= rules.maxStartsPerDay)
    return out(
      false,
      'cap',
      `${rules.maxStartsPerDay} starts in the last 24 hours (workers.loop.maxStartsPerDay)`,
    );
  if (!queue.length) return out(false, 'empty', 'no eligible work');
  const sig = queueSignature(queue);
  if (loop.idle && loop.idle.signature === sig)
    return out(
      false,
      'idle-same-queue',
      `the worker run of ${loop.idle.at} found nothing it could take in this same queue (${sig})`,
    );
  return out(
    true,
    'due',
    `${queue.length} eligible item(s): ${queue
      .slice(0, 5)
      .map(i => i.id)
      .join(', ')}`,
  );
}

// ---------------------------------------------------------------------------
// Files.

/** The run-state folder: $QARIAH_RUN_STATE_DIR, else <main checkout>/.claude/.run-state. */
export function runStateDir(root, env = process.env) {
  return env.QARIAH_RUN_STATE_DIR || join(root, '.claude', '.run-state');
}

export function loopPath(root, env = process.env) {
  return join(runStateDir(root, env), 'worker-loop.state');
}

export function readLoop(path) {
  return existsSync(path) ? parseLoop(readFileSync(path, 'utf8')) : emptyLoop();
}

export function writeLoop(path, loop) {
  writeFileSync(path, JSON.stringify(loop, null, 1) + '\n');
}

/**
 * The run-state files of the run-limits hook: <dir>/<session id>.json (not `.last.json`).
 * → [{task, startedAt, sessionId, file}]
 */
export function readRuns(dir) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json') || n.endsWith('.last.json')) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, n), 'utf8'));
      if (j && j.task && j.startedAt)
        out.push({
          task: j.task,
          startedAt: Number(j.startedAt),
          sessionId: j.sessionId || n.replace(/\.json$/, ''),
          file: join(dir, n),
        });
    } catch {
      // A file that another process writes now: the next check reads it.
    }
  }
  return out;
}
