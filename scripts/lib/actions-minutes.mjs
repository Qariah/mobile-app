// @ai
//
// scripts/lib/actions-minutes.mjs — the GitHub Actions cost of one month, in standard minutes.
// ---------------------------------------------------------------------------------------
// Lesson 15 of the thread retro (planning/retro-thread-2026-11-26-graph-v2.md): the weekly
// retro writes the Actions minutes of the month against the plan, and files one owner-queue
// decision item when the month runs above the pace of the plan.
//
// The included Actions quota is a dollar amount ($18 a month). One STANDARD MINUTE is one
// billed minute on `ubuntu-latest` ($0.006), so the plan is 3,000 standard minutes. A minute
// on `ubuntu-slim` ($0.002) is one third of a standard minute. GitHub rounds each job up to a
// whole minute (docs.github.com, "Actions runner pricing").
//
// The rules here are pure. scripts/actions-minutes.mjs does the reads.

export const PLAN_MINUTES = 3000;
export const SLIM_WEIGHT = 1 / 3;

/** Pure: the number of jobs in a workflow file (the two-space keys under `jobs:`). */
export function jobCount(text) {
  const lines = String(text || '').split('\n');
  const start = lines.findIndex(l => /^jobs:\s*(#.*)?$/.test(l));
  if (start < 0) return 0;
  let n = 0;
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l)) break; // the next top-level key
    if (/^ {2}[A-Za-z0-9_-]+:\s*(#.*)?$/.test(l)) n++;
  }
  return n;
}

/** Pure: true when the file has a `runs-on:` line and each one names `ubuntu-slim`. */
export function isSlim(text) {
  const lines = String(text || '')
    .split('\n')
    .filter(l => /^\s+runs-on:/.test(l));
  return lines.length > 0 && lines.every(l => l.includes('ubuntu-slim'));
}

/**
 * Pure: the billed minutes of one finished run of a ONE-job workflow, from the run itself:
 * the time from `run_started_at` to `updated_at`, rounded up. A skipped, a cancelled-before-
 * start or an unfinished run costs 0. A rerun shows only its last attempt, so an older
 * attempt is not counted (the estimate is low by that much).
 */
export function runMinutes(run) {
  if (!run || run.status !== 'completed') return 0;
  if (NO_JOB.has(run.conclusion)) return 0;
  const s = runSeconds(run);
  if (!(s > 0)) return 0;
  if (run.conclusion === 'cancelled' && s < CANCELLED_NO_JOB_SECONDS) return 0;
  return Math.ceil(s / 60);
}

// Conclusions of a run whose jobs did not run on a runner.
const NO_JOB = new Set(['skipped', 'startup_failure', 'action_required', 'stale']);

// A run that a newer run of its concurrency group cancelled within a few seconds had no job
// on a runner (2026-12-12: 8 of 8 sampled Pipeline status runs under 4 s had no job, or a
// job of 0 s). A longer cancelled run reads its jobs (needsJobs).
export const CANCELLED_NO_JOB_SECONDS = 10;

function runSeconds(run) {
  const a = Date.parse(run.run_started_at || '');
  const b = Date.parse(run.updated_at || '');
  return Number.isFinite(a) && Number.isFinite(b) ? (b - a) / 1000 : 0;
}

/**
 * Pure: true when the run's own times cannot give its cost, so the caller reads its jobs:
 * a workflow with more than one job, or a cancelled run of 10 s or more (its job may have
 * stopped early, or never started).
 */
export function needsJobs(run, multiJob = new Set()) {
  if (!run || run.status !== 'completed' || NO_JOB.has(run.conclusion)) return false;
  if (multiJob.has(run.path)) return true;
  return run.conclusion === 'cancelled' && runSeconds(run) >= CANCELLED_NO_JOB_SECONDS;
}

/**
 * Pure: the weight of a run. `slimSince` maps a workflow path to the ISO time from which it
 * runs on `ubuntu-slim` (null when it does not). A run created at or after that time weighs
 * 1/3; any other run weighs 1.
 */
export function runWeight(run, slimSince = {}) {
  const since = slimSince[run && run.path];
  if (!since) return 1;
  return Date.parse(run.created_at) >= Date.parse(since) ? SLIM_WEIGHT : 1;
}

/** Pure: the standard minutes of the jobs of one run (the jobs API), each rounded up. */
export function jobsMinutes(jobs) {
  let sum = 0;
  for (const j of jobs || []) {
    if (!j.started_at || !j.completed_at) continue;
    const labels = j.labels || [];
    if (labels.includes('self-hosted')) continue; // no GitHub-hosted minutes
    const s = (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 1000;
    if (!(s > 0)) continue;
    sum += Math.ceil(s / 60) * (labels.includes('ubuntu-slim') ? SLIM_WEIGHT : 1);
  }
  return sum;
}

/** Pure: the number of days in the month `YYYY-MM`. */
export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Pure: the month estimate.
 *   runs        every run created in the window (the runs API objects)
 *   multiJob    the workflow paths with more than one job
 *   jobsByRun   run id -> standard minutes from the jobs API, for each run that needsJobs
 *   slimSince   see runWeight
 *   days        the number of whole days in the window (from day 1 of the month)
 */
export function monthEstimate({runs, multiJob = new Set(), jobsByRun = {}, slimSince = {}, month, days, plan = PLAN_MINUTES}) {
  const byWorkflow = {};
  let used = 0;
  let missingJobs = 0;
  for (const r of runs || []) {
    let m;
    if (needsJobs(r, multiJob)) {
      if (!(r.id in jobsByRun)) {
        missingJobs++;
        continue;
      }
      m = jobsByRun[r.id];
    } else {
      m = runMinutes(r) * runWeight(r, slimSince);
    }
    if (!m) continue;
    used += m;
    byWorkflow[r.name] = (byWorkflow[r.name] || 0) + m;
  }
  const dim = daysInMonth(month);
  const projected = days > 0 ? (used / days) * dim : null;
  const pace = projected == null ? 'unknown' : projected > plan ? 'over' : 'under';
  return {month, days, daysInMonth: dim, used, projected, plan, pace, missingJobs, byWorkflow};
}

/** Pure: the one line that the weekly retro copies. */
export function paceLine(e) {
  const r = n => (n == null ? 'unknown' : String(Math.round(n)));
  return (
    `actions-minutes month=${e.month} days=${e.days}/${e.daysInMonth} used=${r(e.used)} ` +
    `projected=${r(e.projected)} plan=${e.plan} pace=${e.pace} source=runs-estimate` +
    (e.missingJobs ? ` missingJobs=${e.missingJobs}` : '')
  );
}
