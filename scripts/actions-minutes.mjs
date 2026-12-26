#!/usr/bin/env node
// @ai
//
// scripts/actions-minutes.mjs — the GitHub Actions cost of a month against the plan.
// ----------------------------------------------------------------------------------
// The weekly retro (.claude/routines/qariah-weekly-retro.md) copies its line into "The
// numbers", and files one owner-queue decision item when the line says `pace=over`
// (lesson 15 of planning/retro-thread-2026-11-26-graph-v2.md). The rules are in
// scripts/lib/actions-minutes.mjs.
//
//   node scripts/actions-minutes.mjs                  # this month, day 1 to yesterday (UTC)
//   node scripts/actions-minutes.mjs --month=2026-12  # a past month: all its days
//   node scripts/actions-minutes.mjs --json
//
// The source is the runs API, not the billing API: the tokens of the Mac and of the cloud
// routines have no `user` scope, so they cannot read billing. The runs API returns at most
// 1,000 runs for one query, so the script asks for one day at a time. A one-job run counts
// from the run's own times; a run of a workflow with more than one job (main-check), and a
// cancelled run of 10 s or more, read their jobs. The line says `source=runs-estimate`; the billing page of the account is the
// exact number.
//
// Exit 0 = printed. Exit 1 = a read failed: it prints `not read (<why>)`, never 0 minutes.

import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isSlim, jobCount, jobsMinutes, monthEstimate, needsJobs, paceLine} from './lib/actions-minutes.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = process.env.GH_REPO || 'omar-zarka/qariah-v2';
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);

function gh(path) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const out = execFileSync('gh', ['api', path], {
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
        timeout: 60000,
        killSignal: 'SIGKILL',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return JSON.parse(out);
    } catch (e) {
      last = e;
    }
  }
  const why = String((last && (last.stderr || last.message)) || last).split('\n')[0];
  throw new Error(`gh api ${path.split('?')[0]}: ${why.slice(0, 200)}`);
}

function git(argv) {
  return execFileSync('git', argv, {cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}

/** The workflow files: the multi-job set and, for each slim file, the time it became slim. */
function readWorkflows() {
  const dir = join(ROOT, '.github/workflows');
  const multiJob = new Set();
  const slimSince = {};
  let unknown = 0;
  for (const f of readdirSync(dir).filter(n => /\.ya?ml$/.test(n))) {
    const path = `.github/workflows/${f}`;
    const text = readFileSync(join(dir, f), 'utf8');
    if (jobCount(text) > 1) multiJob.add(path);
    if (!isSlim(text)) continue;
    // The oldest first-parent commit that changed the count of `ubuntu-slim`: on qariah-main
    // that is the merge commit, so its time is the time the scheduled runs became slim.
    let since = '';
    try {
      since = git(['log', '--first-parent', '--format=%cI', '-S', 'ubuntu-slim', '--', path]).split('\n').pop();
    } catch {
      since = '';
    }
    if (!since) unknown++;
    slimSince[path] = since || '1970-01-01T00:00:00Z'; // git cannot tell: slim for the whole window
  }
  return {multiJob, slimSince, unknown};
}

function addDays(d, n) {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

function main() {
  const today = new Date().toISOString().slice(0, 10);
  const month = args.month || today.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('--month=YYYY-MM');
  const first = `${month}-01`;
  const next = `${addDays(first, 31).slice(0, 7)}-01`; // day 1 of the next month
  const end = today < next ? today : next; // exclusive: today is not a whole day yet
  const {multiJob, slimSince, unknown} = readWorkflows();
  const runs = [];
  const jobsByRun = {};
  let days = 0;
  for (let d = first; d < end; d = addDays(d, 1)) {
    days++;
    for (let page = 1; ; page++) {
      const j = gh(`repos/${REPO}/actions/runs?created=${d}&per_page=100&page=${page}`);
      const got = j.workflow_runs || [];
      runs.push(...got);
      if (got.length < 100) break;
    }
  }
  for (const r of runs) {
    if (!needsJobs(r, multiJob)) continue;
    const jobs = [];
    for (let page = 1; ; page++) {
      const j = gh(`repos/${REPO}/actions/runs/${r.id}/jobs?filter=all&per_page=100&page=${page}`);
      jobs.push(...(j.jobs || []));
      if ((j.jobs || []).length < 100) break;
    }
    jobsByRun[r.id] = jobsMinutes(jobs);
  }
  const e = monthEstimate({runs, multiJob, jobsByRun, slimSince, month, days});
  if (args.json) return console.log(JSON.stringify({...e, runs: runs.length, slimSinceUnknown: unknown}, null, 2));
  console.log(paceLine(e) + (unknown ? ` slimSince=unknown(${unknown})` : ''));
  console.log(`\n| Workflow | Standard minutes |\n|---|---|`);
  for (const [k, v] of Object.entries(e.byWorkflow).sort((a, b) => b[1] - a[1]))
    console.log(`| ${k} | ${Math.round(v)} |`);
}

try {
  main();
} catch (err) {
  console.log(`actions-minutes month=${args.month || new Date().toISOString().slice(0, 7)} not read (${err.message})`);
  process.exit(1);
}
