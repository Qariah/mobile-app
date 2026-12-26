#!/usr/bin/env node
// @ai
//
// scripts/pipeline-watchdog.mjs — the pipeline watchdog (owner, 2026-12-12, D3 A).
// ---------------------------------------------------------------------------
// The rules are in scripts/lib/pipeline-watchdog.mjs. The live Dispatcher runs `run` at most
// every `watchdog.everyMinutes` (scripts/lib/dispatcher-live.mjs watchdogStep).
//
//   node scripts/pipeline-watchdog.mjs check [--json]
//       Read only: the flags that are open now. Exit 0 = no flag, 3 = flags, 1 = a read failed.
//   node scripts/pipeline-watchdog.mjs run [--dry-run] [--force] [--json] [--state-dir=<dir>]
//       Collect, decide and act: a repair session for a new flag (`claude --bg`), one
//       owner-queue item (label `stalled`) for a flag that the repair did not clear. With
//       --dry-run it prints the actions, and starts, files and saves nothing. A run less than
//       `watchdog.everyMinutes` after the last one does nothing, unless --force or --dry-run.
//
// The state folder is --state-dir, else the Dispatcher's ($QARIAH_DISPATCHER_STATE_DIR, default
// "$HOME/Library/Application Support/qariah-dispatcher-shadow").

import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {defaultRun} from './lib/dispatcher-live.mjs';
import {
  collectFlags,
  readEnded,
  readMarker,
  readState,
  runWatchdog,
} from './lib/pipeline-watchdog.mjs';
import {readRuns, runStateDir} from './lib/worker-loop.mjs';
import {parseRunHealthLine} from './lib/run-health.mjs';
import {
  DAILY_CARD_TITLE,
  GH_REPO,
  addIssueLabels,
  ghApi,
  listIssues,
  upsertLabel,
} from './lib/triage-common.mjs';
import {mainRoot} from './worker-loop.mjs';
import {
  liveDeps,
  stateDir as dispatcherStateDir,
} from './dispatcher-shadow.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * @ai The run-health lines on the pinned issue "Daily card" since `since` (ISO), parsed
 * (scripts/lib/run-health.mjs). null when the issue does not exist. A failed read throws.
 */
export function readCardLines(since) {
  const card = listIssues({state: 'open', labels: 'ops'}).find(
    i => i.title === DAILY_CARD_TITLE,
  );
  if (!card) return null;
  return ghApi(`repos/${GH_REPO}/issues/${card.number}/comments`, {
    query: {since},
    paginate: true,
  })
    .map(c => ({...parseRunHealthLine(c.body), createdAt: c.created_at}))
    .filter(l => l.task && l.date);
}

export function realDeps(flags = {}, env = process.env) {
  const root = env.QARIAH_REPO_DIR || mainRoot();
  const dir =
    typeof flags['state-dir'] === 'string'
      ? flags['state-dir']
      : dispatcherStateDir(env);
  mkdirSync(dir, {recursive: true});
  return {
    policy: readPolicy(),
    now: () => (flags.now ? Date.parse(flags.now) : Date.now()),
    run: defaultRun,
    log: l => console.error(l),
    readRuns: () => readRuns(runStateDir(root, env)),
    readEnded: () => readEnded(runStateDir(root, env)),
    readCardLines,
    readMarker: () => readMarker(root),
    label: (n, name) => {
      upsertLabel(
        name,
        'b60205',
        'A pipeline stage stopped (scripts/pipeline-watchdog.mjs)',
      );
      addIssueLabels(n, [name]);
    },
    scriptsDir: HERE,
    treeDir: dirname(HERE),
    repoDir: root,
    stateDir: dir,
    claudeBin: env.QARIAH_CLAUDE_BIN || 'claude',
    childEnv: env,
    sleep: liveDeps({env, dir}).sleep,
    verifyMs: Number(env.QARIAH_DISPATCHER_VERIFY_MS || 20000),
  };
}

function parse(argv) {
  const flags = {};
  const pos = [];
  for (const a of argv) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (m) flags[m[1]] = m[2] ?? true;
    else pos.push(a);
  }
  return {cmd: pos[0], flags};
}

export function main(argv = process.argv.slice(2)) {
  const {cmd, flags} = parse(argv);
  if (cmd === 'check') {
    const deps = realDeps(flags);
    const {flags: list, errors} = collectFlags(deps, readState(deps.stateDir));
    if (flags.json) console.log(JSON.stringify({flags: list, errors}, null, 2));
    else {
      for (const f of list) console.log(`FLAG ${f.key} — ${f.detail}`);
      for (const e of errors) console.log(`WARN ${e}`);
      if (!list.length) console.log('pipeline-watchdog: no flag');
    }
    if (errors.length && !list.length) return 1;
    return list.length ? 3 : 0;
  }
  if (cmd === 'run') {
    const deps = realDeps(flags);
    const res = runWatchdog(deps, {
      dryRun: !!flags['dry-run'],
      force: !!flags['dry-run'] || !!flags.force,
    });
    if (flags.json) console.log(JSON.stringify(res));
    else {
      for (const f of res.flags) console.log(`FLAG ${f.key} — ${f.detail}`);
      for (const a of res.actions)
        console.log(
          `${flags['dry-run'] ? 'WOULD ' : ''}${a.type.toUpperCase()} ${
            a.key
          } — ${a.why}`,
        );
      for (const e of res.errors) console.log(`WARN ${e}`);
      if (res.skipped)
        console.log(`pipeline-watchdog: skipped: ${res.skipped}`);
      else if (!res.flags.length) console.log('pipeline-watchdog: no flag');
    }
    return 0;
  }
  console.error(
    'usage: node scripts/pipeline-watchdog.mjs check [--json] | run [--dry-run] [--json] [--state-dir=<dir>]',
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(
      `pipeline-watchdog: ERROR ${String(e.message).split('\n')[0]}`,
    );
    process.exit(1);
  }
}
