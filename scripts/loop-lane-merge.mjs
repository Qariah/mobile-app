#!/usr/bin/env node
// @ai
//
// scripts/loop-lane-merge.mjs — the session lane for a low-risk loop draft
// ------------------------------------------------------------------------
// Owner decision D2 A ("pipeline: go · D1 A · D2 A", 2026-11-30): a loop draft that changes
// only scripts/, docs/ or .github/ merges in the session lane when CI passes. Why: #1271 and
// #1322 changed only scripts and CI, and they waited days behind a red iPhone case.
// Owner decision L3 (2026-12-10, plan https://claude.ai/artifact/945ScPN7Nn1tR9aNTSab31):
// the session lane takes ANY loop draft with no native change and no dependency change
// (scripts/lib/lane-rule.mjs). A draft that changes ios/, android/, native code under
// modules/, plugins/, package.json or a lock file still goes through the train. The loop lane
// cannot compare the dependency keys, so any package.json change goes to the train; the PR
// contract judges the same PR with the full rule. The next train's head build tests a draft
// that merged here; a red head bisects and reverts as before.
// Owner decision D1 A (2026-12-12, proposal https://claude.ai/artifact/LnEWkVHLS3J3LzUu5UkaCs):
// a PR merges when CI passes, and the train no longer adopts PRs. So a native or dependency
// change no longer keeps a loop draft out of the session lane: the nightly build of the
// head tests it, and a red nightly build bisects and reverts. The other conditions stay.
//
// A loop draft is an open PR that scripts/lib/train.mjs classifyPr calls 'loop-draft' (the
// label `remediation-drafted` or a loop branch; no label needs-decision or blocked).
// It is in the session lane when ALL of these are true (laneReasons gives [] ):
//   - the file list is complete (since D1 A a native path no longer refuses it);
//   - its base is qariah-main, and its body says `Lane: session` (one Lane line only);
//   - the last verdict of its "Two-stage review" section is SHIP.
//   A ledger PR (ops/triage-ledger-*, only adopt.ledgerOnlyPaths) needs neither of the last
//   two (D1 A, 2026-12-12: the train no longer adopts it).
// Then:
//   - a draft → `gh pr ready` (a draft skips the push checks; ready starts them);
//   - a ready PR → a merge commit at the checked head (`gh pr merge --merge
//     --match-head-commit <sha>`), only when scripts/local-pr-checks.mjs judges it green AND
//     each required workflow that applies has a SUCCESS run (a skipped check is not a pass);
//   - a check that still runs → WAITING; a failed check → HELD (the train or a session takes
//     it, as before D2 A).
//
// Usage:
//   node scripts/loop-lane-merge.mjs [--pr=<n> ...] [--wait-minutes=<m>] [--dry-run] [--json]
// The daily fix loop runs it at the end of Step 3.5 (`--wait-minutes=9`). With no --pr it
// reads every open loop draft. --wait-minutes (at most 9) reads again every 30 s while a
// PR waits for its checks.
// Exit: 0 = the list was read (each line says what happened), 1 = a read error, 2 = usage.

import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {
  GH_MAX_BUFFER,
  changedPaths,
  judgePr,
  newestChecks,
  readAnnotation,
} from './local-pr-checks.mjs';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {withLocalCi} from './lib/local-ci-backup.mjs';
import {trainPathReason} from './lib/lane-rule.mjs';
import {classifyPr} from './lib/train.mjs';
/* global SharedArrayBuffer, Atomics -- Node globals; the shared ESLint env is the RN app's */

const REPO = 'omar-zarka/qariah-v2';
/** The D2 A lane (2026-11-30). Since L3 (2026-12-10) these are not the only paths. */
export const SESSION_LANE_PREFIXES = ['scripts/', 'docs/', '.github/'];

/** Why one path keeps a loop draft out of the session lane (L3), or null. */
export function loopTrainPath(p, policy = {}) {
  if (p === 'package.json' || p.endsWith('/package.json'))
    return `${p} (package.json: the loop lane cannot judge its dependencies)`;
  return trainPathReason(p, policy);
}
export const MAX_WAIT_MINUTES = 9;

/**
 * The last verdict word of the "Two-stage review" section, or null. The section ends at
 * the next heading of any level, so a later sub-section does not count (a sub-heading
 * inside the review gives a missing verdict: the PR then goes to the train).
 */
export function reviewVerdict(body) {
  const text = String(body || '');
  const head = /^(#{1,6})\s*Two-stage review\s*$/im.exec(text);
  if (!head) return null;
  const rest = text.slice(head.index + head[0].length);
  const end = /^#{1,6}\s/m.exec(rest);
  const section = end ? rest.slice(0, end.index) : rest;
  const words = section.match(/\b(SHIP|REWORK|BLOCK|REJECT)\b/g);
  return words ? words[words.length - 1] : null;
}

/** The value of `Lane:`, or '' when there is none or two lines disagree. */
export function laneOf(body) {
  const values = [
    ...String(body || '').matchAll(/^\s*Lane:\s*([a-z]+)\s*$/gim),
  ].map(m => m[1].toLowerCase());
  return new Set(values).size === 1 ? values[0] : '';
}

/** True for a ledger PR: an ops/triage-ledger-* branch that changes only the ledger paths. */
export function isLedgerPr(pr, paths, policy = {}) {
  const only = policy?.adopt?.ledgerOnlyPaths || [];
  return (
    /^ops\/triage-ledger-/.test(String(pr.headRefName || '')) &&
    only.length > 0 &&
    paths.length > 0 &&
    paths.every(p => only.includes(p))
  );
}

/**
 * Why this PR is NOT in the session lane ([] = it is). `paths` comes from changedPaths
 * (it is [] when the file list is not complete).
 */
export function laneReasons(pr, paths, policy = {}) {
  const out = [];
  if (classifyPr(pr, policy) !== 'loop-draft') out.push('not a loop draft');
  // A PR into a release branch has no required gates here: never the session lane.
  if (pr.baseRefName !== 'qariah-main') out.push('the base is not qariah-main');
  if (!paths.length) out.push('the file list is empty or not complete');
  // D1 A (owner, 2026-12-12): a native or dependency path no longer refuses the lane
  // loopTrainPath stays exported, but this rule no longer calls it.
  // D1 A (owner, 2026-12-12): the train no longer adopts a ledger PR, so a ledger PR (an
  // ops/triage-ledger-* branch that changes only adopt.ledgerOnlyPaths) merges here on green
  // CI. It has no code to review, so it needs no Lane line and no review verdict.
  if (isLedgerPr(pr, paths, policy)) return out;
  if (laneOf(pr.body) !== 'session')
    out.push('its body does not say Lane: session');
  const v = reviewVerdict(pr.body);
  if (v !== 'SHIP')
    out.push(`the two-stage review verdict is ${v || 'missing'}, not SHIP`);
  return out;
}

/**
 * The checks verdict of a ready PR: 'merge', 'wait' or 'hold', with reasons.
 * `judged` = judgePr(pr, policy); `rollup` = pr.statusCheckRollup.
 * A required workflow that applies to the PR must have a SUCCESS run: right after
 * `gh pr ready`, the newest run of a gate can still be the skipped run of the draft.
 */
export function checksVerdict(judged, rollup, required) {
  const reasons = [...judged.reasons];
  const newest = newestChecks(rollup);
  for (const wf of required) {
    if ((judged.notRequired || []).includes(wf)) continue;
    const runs = newest.filter(c => (c.workflowName || c.name) === wf);
    if (
      runs.length &&
      !runs.some(c => String(c.conclusion || '').toUpperCase() === 'SUCCESS')
    )
      reasons.push(
        `${wf}: no SUCCESS run on the head commit (skipped is not a pass)`,
      );
  }
  if (!reasons.length) return {verdict: 'merge', reasons};
  const waits = reasons.every(r =>
    /still running|did not start|no SUCCESS run|mergeable=UNKNOWN/.test(r),
  );
  return {verdict: waits ? 'wait' : 'hold', reasons};
}

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: GH_MAX_BUFFER, // @ai #1744
  });
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readPr(n) {
  const pr = JSON.parse(
    gh([
      'pr',
      'view',
      String(n),
      '-R',
      REPO,
      '--json',
      'number,state,isDraft,headRefOid,headRefName,baseRefName,mergeable,body,labels,statusCheckRollup,changedFiles',
    ]),
  );
  const rest = JSON.parse(
    gh([
      'api',
      '--paginate',
      '--slurp',
      `repos/${REPO}/pulls/${n}/files?per_page=100`,
    ]),
  ).flat();
  // @ai A billing stop: the `local-ci` status can stand in (owner, 2026-12-21).
  pr.statusCheckRollup = withLocalCi(
    newestChecks(pr.statusCheckRollup),
    readAnnotation,
  );
  pr.paths = changedPaths(rest, pr.changedFiles);
  pr.files = pr.paths; // for the paths-ignore rule of judgePr
  delete pr.changedFiles; // changedPaths checked the count
  return pr;
}

function openLoopDrafts(policy) {
  const list = JSON.parse(
    gh([
      'pr',
      'list',
      '-R',
      REPO,
      '--state',
      'open',
      '--base',
      'qariah-main',
      '--limit',
      '200',
      '--json',
      'number,isDraft,headRefName,body,labels',
    ]),
  );
  return list
    .filter(p => classifyPr(p, policy) === 'loop-draft')
    .map(p => p.number);
}

/** One pass over one PR. Returns a row {pr, verdict, reasons, head?, mergeCommit?}. */
export function stepOne(n, {policy, dry, deps}) {
  const pr = deps.readPr(n);
  const row = {pr: n, branch: pr.headRefName, head: pr.headRefOid};
  if (pr.state && pr.state !== 'OPEN')
    return {...row, verdict: 'skip', reasons: [`the PR is ${pr.state}`]};
  const lane = laneReasons(pr, pr.paths, policy);
  if (lane.length) return {...row, verdict: 'train', reasons: lane};
  if (pr.isDraft) {
    if (!dry) deps.ready(n);
    return {
      ...row,
      verdict: dry ? 'would-ready' : 'readied',
      reasons: ['the push checks start now'],
    };
  }
  const required =
    pr.baseRefName === 'qariah-main'
      ? policy?.adopt?.requiredWorkflows || []
      : [];
  const judged = judgePr(pr, policy);
  const c = checksVerdict(judged, pr.statusCheckRollup, required);
  if (c.verdict !== 'merge')
    return {
      ...row,
      verdict: c.verdict === 'wait' ? 'waiting' : 'held',
      reasons: c.reasons,
    };
  if (dry) return {...row, verdict: 'would-merge', reasons: []};
  deps.merge(n, pr.headRefOid);
  return {...row, verdict: 'merged', reasons: []};
}

const WORD = {
  merged: 'MERGED',
  'would-merge': 'WOULD MERGE',
  readied: 'READIED',
  'would-ready': 'WOULD READY',
  waiting: 'WAITING',
  held: 'HELD',
  train: 'TRAIN',
  skip: 'SKIP',
  error: 'ERROR',
};

export function line(r) {
  const at = r.head ? ` ${r.branch} at ${String(r.head).slice(0, 9)}` : '';
  const tail = r.reasons && r.reasons.length ? `: ${r.reasons.join('; ')}` : '';
  return `loop-lane-merge: ${WORD[r.verdict] || r.verdict} #${
    r.pr
  }${at}${tail}`;
}

const ghDeps = {
  readPr,
  ready: n => gh(['pr', 'ready', String(n), '-R', REPO]),
  merge: (n, sha) =>
    gh([
      'pr',
      'merge',
      String(n),
      '-R',
      REPO,
      '--merge',
      '--match-head-commit',
      sha,
    ]),
};

/** Run the passes: each PR once, then again every 30 s while one waits, until the deadline. */
export function run(numbers, {policy, dry, waitMinutes = 0, deps = ghDeps}) {
  const deadline = Date.now() + Math.min(waitMinutes, MAX_WAIT_MINUTES) * 60000;
  const rows = new Map();
  let todo = [...numbers];
  for (;;) {
    for (const n of todo) {
      try {
        rows.set(n, stepOne(n, {policy, dry, deps}));
      } catch (e) {
        rows.set(n, {
          pr: n,
          verdict: 'error',
          reasons: [e.message.split('\n')[0]],
        });
      }
    }
    todo = [...rows.values()]
      .filter(r => r.verdict === 'waiting' || r.verdict === 'readied')
      .map(r => r.pr);
    if (!todo.length || dry || Date.now() + 30000 > deadline) break;
    sleep(30000);
  }
  return numbers.map(n => rows.get(n));
}

function main() {
  const argv = process.argv.slice(2);
  const prs = argv
    .filter(a => a.startsWith('--pr='))
    .flatMap(a => a.slice(5).split(','))
    .filter(Boolean);
  const waitArg = argv.find(a => a.startsWith('--wait-minutes='));
  const known = a =>
    a.startsWith('--pr=') ||
    a === waitArg ||
    ['--dry-run', '--json'].includes(a);
  const wait = waitArg ? Number(waitArg.split('=')[1]) : 0;
  if (
    argv.some(a => !known(a)) ||
    prs.some(n => !/^\d+$/.test(n)) ||
    !Number.isFinite(wait) ||
    wait < 0
  ) {
    console.error(
      'usage: node scripts/loop-lane-merge.mjs [--pr=<n> ...] [--wait-minutes=<m>] [--dry-run] [--json]',
    );
    process.exit(2);
  }
  let rows;
  try {
    const policy = readPolicy();
    const numbers = prs.length ? prs.map(Number) : openLoopDrafts(policy);
    if (!numbers.length) console.log('loop-lane-merge: no open loop draft');
    rows = run(numbers, {
      policy,
      dry: argv.includes('--dry-run'),
      waitMinutes: wait,
    });
  } catch (e) {
    console.error(`loop-lane-merge: ERROR ${e.message}`);
    process.exit(1);
  }
  if (argv.includes('--json')) console.log(JSON.stringify(rows, null, 2));
  else for (const r of rows) console.log(line(r));
  process.exit(rows.some(r => r.verdict === 'error') ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
