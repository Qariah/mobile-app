#!/usr/bin/env node
// @ai
//
// scripts/ops-email-start.mjs — start the daily ops email at 06:00 in Los Angeles.
// ---------------------------------------------------------------------------
// GitHub starts a scheduled workflow hours late: in December 2026 the 06:00 health note
// arrived between 10 AM and 11 PM. The first ops email arrived at 2 PM, after the triage run
// that must read its issues (#1866). A run that somebody starts by hand begins at once.
//
//   node scripts/ops-email-start.mjs run          # start today's email, if none ran today
//   node scripts/ops-email-start.mjs sent-today   # print true or false (the workflow asks)
//
// WHO RUNS IT. `run`: the live Dispatcher on the Mac, once a day from 06:00
// (opsEmailStep in scripts/lib/dispatcher-live.mjs). `sent-today`: the workflow, on its own
// GitHub cron. That cron is the backup: it sends when the Mac was off.
//
// THE RULE. One email for each day in Los Angeles. A run that is not a test and did not fail
// is today's email. A test run has "(test)" in its name (`run-name` in the workflow).
//
// Shadow mode starts nothing. Exit 0 = done (also "already sent"), 1 = GitHub did not answer.

import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {laDate} from './signals/lib/rules.mjs';

export const WORKFLOW = 'ops-daily-email.yml';
const REPO = process.env.GH_REPO || 'omar-zarka/qariah-v2';

const gh = args =>
  execFileSync('gh', args, {encoding: 'utf8', timeout: 60000}).trim();

/** The run that is today's email, or null. `self` is the run that asks. */
export function todaysRun(runs, nowMs, self = '') {
  const today = laDate(new Date(nowMs));
  return (
    runs.find(
      r =>
        String(r.databaseId) !== String(self) &&
        !/\(test\)/.test(r.displayTitle) &&
        laDate(new Date(r.createdAt)) === today &&
        (r.status !== 'completed' || r.conclusion === 'success'),
    ) ?? null
  );
}

const readRuns = call =>
  JSON.parse(
    call([
      'run',
      'list',
      `--repo=${REPO}`,
      `--workflow=${WORKFLOW}`,
      '--limit=30',
      '--json=databaseId,displayTitle,createdAt,status,conclusion',
    ]),
  );

export function main(
  argv = process.argv.slice(2),
  {call = gh, now = Date.now, env = process.env, log = console.log} = {},
) {
  const [command, ...rest] = argv;
  if (rest.length || !['run', 'sent-today'].includes(command)) {
    console.error('usage: node scripts/ops-email-start.mjs run|sent-today');
    return 2;
  }
  try {
    const found = todaysRun(readRuns(call), now(), env.GITHUB_RUN_ID);
    if (command === 'sent-today') log(String(Boolean(found)));
    else if (found) log(`ops-email-start: run ${found.databaseId} is today's`);
    else if (env.QARIAH_SHADOW === '1') log('ops-email-start: would start it');
    else {
      call([
        'workflow',
        'run',
        WORKFLOW,
        `--repo=${REPO}`,
        '--ref=qariah-main',
        '--raw-field=test=false',
      ]);
      log("ops-email-start: started today's email");
    }
    return 0;
  } catch (e) {
    console.error(`ops-email-start: ${String(e.message).split('\n')[0]}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href)
  process.exitCode = main();
