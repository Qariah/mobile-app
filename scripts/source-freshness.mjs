#!/usr/bin/env node
// @ai
//
// scripts/source-freshness.mjs
// ----------------------------
// The SOURCES block of the daily card, and its owner-queue items. The rules
// are in scripts/lib/source-freshness.mjs; this file reads GitHub.
//
//   node scripts/source-freshness.mjs              # print the lines
//   node scripts/source-freshness.mjs --json       # the rows
//   node scripts/source-freshness.mjs --sync [--dry-run]
//        # also file one `info` item for each QUIET source (key quiet-<id>),
//        # and answer the item of a source that is fresh again
//
// scripts/daily-card.mjs imports readFreshness() for its SOURCES block, and
// runs syncQuietQueue() when it posts the card (--post-issue).
//
// Cost: one issues page for each source, one page of Diagnostics Watch runs,
// one page of `collector-state` issues when a source has a `heartbeat`,
// and two calls for each red run until each collector has a green run (at
// most MAX_RED_RUNS). REST only (scripts/lib/triage-common.mjs), so it works
// on the Mac and in a cloud session.

import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {GH_REPO, ghApi, isShadowRun, listIssues} from './lib/triage-common.mjs';
import {LABEL as QUEUE_LABEL, keyOf} from './lib/owner-queue.mjs';
import {
  activeSources,
  collectorKey,
  evaluate,
  heartbeatFromBodies,
  freshnessLines,
  lastGreenRuns,
  newestItem,
  parseFailedSteps,
  queuePlan,
  quietBody,
  quietKey,
  quietTitle,
  shortDate,
} from './lib/source-freshness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const POLICY = join(ROOT, 'docs/operations/auto-sprint-policy.json');
const OWNER_TZ = process.env.QARIAH_TZ || 'America/Los_Angeles';
const MAX_RED_RUNS = 6;

export function loadPolicy() {
  return JSON.parse(readFileSync(POLICY, 'utf8')).sourceFreshness || {};
}

// The newest 100 issues (any state) with all the labels of the source.
function newestIssues(labels) {
  return (
    ghApi(`repos/${GH_REPO}/issues`, {
      query: {
        state: 'all',
        labels: labels.join(','),
        sort: 'created',
        direction: 'desc',
        per_page: 100,
      },
    }) || []
  ).map(i => ({
    number: i.number,
    title: i.title,
    labels: i.labels,
    createdAt: i.created_at,
    pull_request: i.pull_request,
  }));
}

// The steps that failed in a red run, from the error annotation of its last step.
function failedStepsOf(runId) {
  const jobs =
    (ghApi(`repos/${GH_REPO}/actions/runs/${runId}/jobs`) || {}).jobs || [];
  const msgs = [];
  for (const j of jobs) {
    const a = ghApi(`repos/${GH_REPO}/check-runs/${j.id}/annotations`) || [];
    msgs.push(...a.map(x => x.message));
  }
  return parseFailedSteps(msgs);
}

function readRuns(steps) {
  const runs = (
    (
      ghApi(`repos/${GH_REPO}/actions/workflows/diagnostics-watch.yml/runs`, {
        query: {per_page: 30},
      }) || {}
    ).workflow_runs || []
  ).filter(r => r.status === 'completed');
  // Read the failed steps of a red run only while a step has no green run yet.
  let red = 0;
  const out = [];
  for (const r of runs) {
    const run = {
      created_at: r.created_at,
      status: r.status,
      conclusion: r.conclusion,
    };
    if (r.conclusion === 'failure') {
      const green = lastGreenRuns(out, steps);
      if ([...green.values()].some(v => !v) && red < MAX_RED_RUNS) {
        red++;
        try {
          run.failedSteps = failedStepsOf(r.id);
        } catch {
          run.failedSteps = null;
        }
      }
    }
    out.push(run);
  }
  return out;
}

/** The rows of the SOURCES block (scripts/lib/source-freshness.mjs evaluate). */
export function readFreshness({now = Date.now(), policy = loadPolicy()} = {}) {
  const sources = activeSources(policy);
  const items = new Map();
  const pages = new Map();
  for (const s of sources) {
    const k = s.labels.join(',');
    if (!pages.has(k)) pages.set(k, newestIssues(s.labels));
    items.set(s.id, newestItem(pages.get(k), s));
  }
  const steps = [...new Set(sources.map(s => s.step).filter(Boolean))];
  const green = lastGreenRuns(readRuns(steps), steps);
  // A collector outside Diagnostics Watch (the Mac support-mail collector)
  // writes its last green run into a state issue (label collector-state).
  const beats = sources.filter(s => s.heartbeat);
  if (beats.length) {
    const bodies = (
      ghApi(`repos/${GH_REPO}/issues`, {
        query: {state: 'all', labels: 'collector-state', per_page: 100},
      }) || []
    ).map(i => i.body);
    for (const s of beats)
      green.set(collectorKey(s), heartbeatFromBodies(bodies, s.heartbeat));
  }
  return evaluate({now, policy, items, green});
}

/** The card lines of the SOURCES block. */
export function sourceLines(rows, now = Date.now()) {
  return freshnessLines(rows, now, OWNER_TZ);
}

function queueCli(args) {
  return execFileSync(
    process.execPath,
    [join(ROOT, 'scripts/owner-queue.mjs'), ...args],
    {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']},
  );
}

/**
 * File one `info` item for each QUIET source with no open item, and answer
 * the open item of a source that is fresh again. Returns the log lines.
 */
export function syncQuietQueue(rows, {now = Date.now(), dryRun = false} = {}) {
  if (isShadowRun() && !dryRun)
    return ['source-freshness: shadow mode — no owner-queue write'];
  const open = listIssues({state: 'open', labels: QUEUE_LABEL, limit: 500}).map(
    i => ({number: i.number, key: keyOf(i.body)}),
  );
  const plan = queuePlan(rows, open);
  const log = [];
  const dir = mkdtempSync(join(tmpdir(), 'source-freshness-'));
  const dry = dryRun ? ['--dry-run'] : [];
  try {
    for (const r of plan.ask) {
      const f = join(dir, `${r.id}.md`);
      writeFileSync(f, quietBody(r, {repo: GH_REPO}));
      const out = queueCli([
        'ask',
        '--kind=info',
        `--key=${quietKey(r.id)}`,
        `--title=${quietTitle(r, now, OWNER_TZ)}`,
        `--body-file=${f}`,
        '--run=triage',
        '--blocks=collect',
        `--do=Find why ${r.name} is quiet, and fix the collector or record that the source is really quiet.`,
        ...dry,
      ]);
      log.push(
        `asked ${quietKey(r.id)}: ${
          dryRun ? 'DRY RUN, nothing filed' : out.trim().split('\n').pop()
        }`,
      );
    }
    for (const {row, number} of plan.answer) {
      const f = join(dir, `${row.id}-answer.md`);
      writeFileSync(
        f,
        `${row.name} is fresh again: last item ${shortDate(
          row.item && row.item.at,
          now,
          OWNER_TZ,
        )}, last good run ${
          row.step ? shortDate(row.lastGreen, now, OWNER_TZ) : 'n/a'
        }. The daily card closes this item.`,
      );
      queueCli([
        'answer',
        String(number),
        '--by=steward',
        `--text-file=${f}`,
        ...dry,
      ]);
      log.push(`answered #${number} (${quietKey(row.id)})`);
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
  if (!log.length) log.push('source-freshness: owner queue up to date');
  return log;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  try {
    const now = Date.now();
    const rows = readFreshness({now});
    if (args.has('--json')) console.log(JSON.stringify(rows, null, 2));
    else console.log(['SOURCES', ...sourceLines(rows, now)].join('\n  '));
    if (args.has('--sync'))
      for (const l of syncQuietQueue(rows, {
        now,
        dryRun: args.has('--dry-run'),
      }))
        console.error(l);
  } catch (e) {
    console.error(`❌ ${e.message}`);
    process.exit(1);
  }
}
