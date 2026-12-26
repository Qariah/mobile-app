#!/usr/bin/env node
// @ai
//
// scripts/main-check-decide.mjs
// -----------------------------
// The first job of .github/workflows/main-check.yml. It decides whether the
// scheduled run checks the qariah-main head again (the full suite: Test with the
// *.alldbs suites, Lint & Typecheck, Qariah checks).
//
//   - A manual run (workflow_dispatch) always checks.
//   - When the newest earlier run that tested (its Test or Lint job passed or
//     failed) has the same head, the run gives its result: it passes after a
//     pass, and it fails after a failure.
//   - Since #1843 (owner, 2026-12-19, on #1827: "fewer test runs is fine, but
//     every build must get one full test run"), the nightly build runs Tier 1
//     (`node scripts/ci-local.mjs`, the same full suite) on the commit that it
//     builds, before the build, and only a green build gets a `train-green/<date>`
//     tag (qariah-sprint-run, Train mode, steps 4 and 6). So:
//       - the head is the commit of the newest green tag: pass, no check. The
//         nightly build ran the full suite on this exact commit;
//       - the last tested run failed: check (a red trunk stays checked here
//         until a run passes);
//       - the last tested run is 6 days old or older: check (a full run on
//         GitHub's Linux runner once a week; it also runs the advisory Prettier
//         and ESLint and saves the Jest cache for pull requests);
//       - the newest green tag is from last night or today: pass, no check. The
//         head has newer commits, and the next nightly build runs the full suite
//         on them before it ships them;
//       - else (no green nightly build last night): check.
//     A tag counts only from NIGHTLY_TIER1_FROM: an older nightly build ran no
//     Tier 1.
//   So the newest run of the workflow always shows the state of the newest
//   commit of qariah-main that had a full run (here or in the nightly build), and
//   scripts/check-ci-health.mjs reads that state from one run.
//
// A run that tested nothing does not count as a tested run: a run that only
// repeated a result or passed on a tag, or a run whose jobs GitHub did not start
// (on 2026-10-25 the spending limit stopped every job). Without this rule, one
// such failure would repeat until the next commit.
//
// The job writes `run=true` or `run=false` to $GITHUB_OUTPUT and exits 1 to
// repeat a failure. Env: GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_EVENT_NAME,
// GITHUB_RUN_ID, GITHUB_OUTPUT, GH_TOKEN (the `gh` CLI reads it).

import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {newestGreenTag} from './lib/train.mjs';

const WORKFLOW_FILE = 'main-check.yml';
// The name of the decide job in main-check.yml. Every other job is a test job.
export const DECIDE_JOB = 'New commits since the last check?';
const COUNTED = new Set(['success', 'failure']);
// The first nightly build whose green tag this script trusts (#1843): a train of
// an earlier date ran no Tier 1. Move it to the day after the merge of #1843 when
// that merge comes later than this date.
export const NIGHTLY_TIER1_FROM = '2026-12-22';
// A full run here at least this often, also when the nightly build vouches.
export const FULL_RUN_DAYS = 6;
const TAG_PREFIX = 'train-green/';

/** Pure: did this run's Test or Lint job run to a pass or a failure? */
export function tested(jobs) {
  return (jobs || []).some(
    j => j.name !== DECIDE_JOB && COUNTED.has(j.conclusion),
  );
}

/** Pure: 'YYYY-MM-DD' one day before `day`. */
export function dayBefore(day) {
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/**
 * Pure: the newest green nightly build that ran Tier 1, from the answer of
 * `git/matching-refs/tags/train-green` ([{ref, object: {sha}}], with each
 * annotated tag already peeled to its commit) → {tag, sha, date} or null. A tag
 * dated before `from` does not count.
 */
export function nightlyTag(refs, from = NIGHTLY_TIER1_FROM) {
  const rows = (refs || [])
    .map(r => ({
      tag: String((r && r.ref) || '').replace(/^refs\/tags\//, ''),
      sha: r && r.object && r.object.sha,
    }))
    .filter(r => r.tag.startsWith(TAG_PREFIX) && r.sha)
    .map(r => ({...r, date: (/(\d{4}-\d{2}-\d{2})/.exec(r.tag) || [])[1]}))
    .filter(r => r.date && r.date >= from);
  const top = newestGreenTag(rows);
  return top ? {tag: top.tag, sha: top.sha, date: top.date} : null;
}

/**
 * Pure: {event, sha, runId, runs, train, now} → {run, fail, note}. `runs` are the
 * runs of this workflow on qariah-main, newest first, as the Actions API gives
 * them, each with `tested` (see tested()) for the runs that the caller read.
 * `train` = nightlyTag() or null; `now` = ms (Date.now()).
 */
export function decide({
  event,
  sha,
  runId,
  runs,
  train = null,
  now = Date.now(),
}) {
  if (event !== 'schedule')
    return {run: true, fail: false, note: `${event}: check the head`};
  const prev = (runs || []).find(
    r =>
      String(r.id) !== String(runId) &&
      r.status === 'completed' &&
      COUNTED.has(r.conclusion) &&
      r.tested === true,
  );
  if (prev && prev.head_sha === sha) {
    if (prev.conclusion === 'failure')
      return {
        run: false,
        fail: true,
        note: `no new commit since the failed run ${prev.html_url}`,
      };
    return {
      run: false,
      fail: false,
      note: `no new commit since the passed run ${prev.html_url}`,
    };
  }
  if (train && train.sha === sha)
    return {
      run: false,
      fail: false,
      note: `the nightly build ${train.tag} ran Tier 1 (node scripts/ci-local.mjs, the full suite) on this exact commit`,
    };
  if (!prev)
    return {
      run: true,
      fail: false,
      note: 'no earlier tested run: check the head',
    };
  if (prev.conclusion === 'failure')
    return {
      run: true,
      fail: false,
      note: `new commits since the failed run ${prev.html_url}: check the head`,
    };
  const age = (now - Date.parse(prev.created_at || '')) / 86_400_000;
  if (age >= FULL_RUN_DAYS)
    return {
      run: true,
      fail: false,
      note: `the last full run here is ${Math.floor(
        age,
      )} days old: the weekly full run`,
    };
  const today = new Date(now).toISOString().slice(0, 10);
  if (train && train.date >= dayBefore(today))
    return {
      run: false,
      fail: false,
      note: `the nightly build ${train.tag} ran Tier 1 on ${train.sha.slice(
        0,
        8,
      )}; the next nightly build runs it on the newer commits before it ships them`,
    };
  const last = train
    ? `the last green nightly build is ${train.tag}, before last night`
    : `no green nightly build with Tier 1 since ${NIGHTLY_TIER1_FROM}`;
  return {
    run: true,
    fail: false,
    note: `new commits since ${prev.head_sha.slice(
      0,
      8,
    )}, and ${last}: check the head`,
  };
}

const gh = path => JSON.parse(execFileSync('gh', ['api', path]).toString());

/**
 * The newest green nightly build tag on origin (nightlyTag), or null. A failed
 * read is null: the run then checks the head, as before #1843.
 */
function readNightlyTag(repo) {
  try {
    // No trailing slash: a plain prefix match, filtered in nightlyTag().
    const refs = gh(`repos/${repo}/git/matching-refs/tags/train-green`);
    for (const r of refs) {
      if (r && r.object && r.object.type === 'tag')
        r.object.sha = gh(`repos/${repo}/git/tags/${r.object.sha}`).object.sha;
    }
    return nightlyTag(refs);
  } catch (e) {
    console.log(
      `the train-green tags were not read (${
        String(e.message || e).split('\n')[0]
      })`,
    );
    return null;
  }
}

function main() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY;
  const runs = gh(
    `repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?branch=qariah-main&status=completed&per_page=20`,
  ).workflow_runs;
  // Read the jobs of each run, newest first, up to the first run that tested.
  for (const r of runs) {
    if (
      String(r.id) === String(env.GITHUB_RUN_ID) ||
      !COUNTED.has(r.conclusion)
    )
      continue;
    r.tested = tested(gh(`repos/${repo}/actions/runs/${r.id}/jobs`).jobs);
    if (r.tested) break;
  }
  const d = decide({
    event: env.GITHUB_EVENT_NAME,
    sha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runs,
    train: env.GITHUB_EVENT_NAME === 'schedule' ? readNightlyTag(repo) : null,
  });
  console.log(d.note);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `run=${d.run}\n`);
  if (d.fail) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
