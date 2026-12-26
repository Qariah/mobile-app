#!/usr/bin/env node
// @ai
//
// scripts/worker-loop.mjs — the worker loop (owner, 2026-12-12, D1 A).
// ---------------------------------------------------------------------------
// When a scoped worker run ends and eligible work remains, the next worker run starts at
// once, until the queue is empty or the Usage Budget says stop. The live Dispatcher
// (scripts/lib/dispatcher-live.mjs workerStep) runs `due`, starts the worker with
// `claude --bg`, and runs `started`. The rules are in scripts/lib/worker-loop.mjs.
//
//   node scripts/worker-loop.mjs queue [--json]     the eligible work (scripts/work-priority.mjs
//                                                   workQueue: scoped bundles, evidence pickups,
//                                                   today's tech-debt rows)
//   node scripts/worker-loop.mjs due [--json]       exit 0 = start a worker now, 3 = not now
//                                                   (the line says why), 1 = a read failed
//   node scripts/worker-loop.mjs running            exit 0 = a worker run is in progress, 3 = none
//   node scripts/worker-loop.mjs started --job=<id> [--session=<id>]
//   node scripts/worker-loop.mjs start-failed --error=<text>
//   node scripts/worker-loop.mjs ended --status=<DONE|SKIPPED|STOPPED-LIMIT|FAILED>
//                                                   (scripts/run-end.sh worker runs it)
//   node scripts/worker-loop.mjs idle               a worker run found no bundle it could take:
//                                                   record the queue, so the loop does not start
//                                                   a worker again until the queue changes
//   node scripts/worker-loop.mjs state [--json]     the loop state
//
// --now=<ISO> sets the clock (tests and dry runs). Only `started`, `start-failed`, `ended`
// and `idle` write, and only the loop state file (<run-state dir>/worker-loop.state).

import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {
  loopPath,
  loopRules,
  queueSignature,
  readLoop,
  readRuns,
  recordEnd,
  recordIdle,
  recordStart,
  recordStartFailure,
  runStateDir,
  runningWorkers,
  workerDue,
  writeLoop,
} from './lib/worker-loop.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The main checkout (the run-state folder lives there): the git common dir's parent. */
export function mainRoot() {
  try {
    const common = execFileSync(
      'git',
      ['-C', HERE, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']},
    ).trim();
    return dirname(common);
  } catch {
    return join(HERE, '..');
  }
}

/** The exit code of a gate script of this tree (pipeline-switch, usage-budget). */
function gate(script, args) {
  const r = spawnSync(process.execPath, [join(HERE, script), ...args], {
    encoding: 'utf8',
    timeout: 60000,
  });
  return r.error ? -1 : r.status;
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

const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function queueNow(policy) {
  const {workQueue} = await import('./work-priority.mjs');
  return workQueue(policy);
}

export async function main(argv = process.argv.slice(2)) {
  const {cmd, flags} = parse(argv);
  const now = flags.now ? Date.parse(flags.now) : Date.now();
  const policy = readPolicy();
  const rules = loopRules(policy);
  const root = mainRoot();
  const dir = runStateDir(root);
  const path = loopPath(root);
  const staleMs = (Number(policy.runLimits?.staleMarkerHours) || 9) * 3600000;
  const running = () => runningWorkers(readRuns(dir), {now, staleMs});
  const write = loop => {
    mkdirSync(dir, {recursive: true});
    writeLoop(path, loop);
  };

  if (cmd === 'running') {
    const r = running();
    console.log(
      r.length
        ? `worker-loop: RUNNING ${r.map(x => x.sessionId).join(', ')}`
        : 'worker-loop: no worker run in progress',
    );
    return r.length ? 0 : 3;
  }
  if (cmd === 'state') {
    const loop = readLoop(path);
    console.log(
      flags.json ? JSON.stringify(loop, null, 2) : JSON.stringify(loop),
    );
    return 0;
  }
  if (cmd === 'started') {
    if (typeof flags.job !== 'string') return usage('started needs --job=<id>');
    write(
      recordStart(readLoop(path), {
        at: iso(now),
        job: flags.job,
        sessionId: typeof flags.session === 'string' ? flags.session : '',
      }),
    );
    console.log(`worker-loop: recorded the start of job ${flags.job}`);
    return 0;
  }
  if (cmd === 'start-failed') {
    write(
      recordStartFailure(readLoop(path), {
        at: iso(now),
        error: typeof flags.error === 'string' ? flags.error : 'unknown',
      }),
    );
    console.log('worker-loop: recorded a failed start');
    return 0;
  }
  if (cmd === 'ended') {
    const status = String(flags.status || '');
    if (!['DONE', 'SKIPPED', 'STOPPED-LIMIT', 'FAILED'].includes(status))
      return usage('ended needs --status=DONE|SKIPPED|STOPPED-LIMIT|FAILED');
    write(recordEnd(readLoop(path), {at: iso(now), status}));
    console.log(
      `worker-loop: recorded the end (${status}); the Dispatcher checks for the next worker in its next cycle`,
    );
    return 0;
  }
  if (cmd === 'queue' || cmd === 'idle') {
    const q = await queueNow(policy);
    if (cmd === 'idle') {
      const signature = queueSignature(q.items);
      write(recordIdle(readLoop(path), {at: iso(now), signature}));
      console.log(
        `worker-loop: recorded an idle run for the queue "${signature}"; the loop starts no worker until the queue changes`,
      );
      return 0;
    }
    if (flags.json) console.log(JSON.stringify(q, null, 2));
    else {
      for (const i of q.items)
        console.log(`${i.id} — ${i.kind}, class ${i.cls}`);
      if (!q.items.length) console.log('worker-loop: no eligible work');
    }
    return 0;
  }
  if (cmd === 'due') {
    const loop = readLoop(path);
    const r = running();
    // The cheap checks first, so a running worker costs no GitHub read.
    let verdict = workerDue({queue: [{id: 'x'}], running: r, loop, rules, now});
    let queue = [];
    if (verdict.due || verdict.code === 'idle-same-queue') {
      const sw = gate('pipeline-switch.mjs', ['worker']);
      const ub = gate('usage-budget.mjs', [
        'worker',
        ...(flags.now ? [`--now=${flags.now}`] : []),
      ]);
      queue = (await queueNow(policy)).items;
      verdict = workerDue({
        queue,
        running: r,
        loop,
        rules,
        now,
        paused: sw === 3,
        budget: ub === 5 ? 'wait' : 'run',
      });
    }
    const out = {...verdict, queue: queue.map(i => i.id)};
    console.log(
      flags.json
        ? JSON.stringify(out)
        : `worker-loop: ${verdict.due ? 'DUE' : 'not due'} (${
            verdict.code
          }) — ${verdict.why}`,
    );
    return verdict.due ? 0 : 3;
  }
  return usage();
}

function usage(msg) {
  if (msg) console.error(`worker-loop: ${msg}`);
  console.error(
    'usage: node scripts/worker-loop.mjs queue|due|running|state [--json] | started --job=<id> [--session=<id>] | start-failed --error=<text> | ended --status=<s> | idle',
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(
    code => process.exit(code),
    e => {
      console.error(`worker-loop: ERROR ${String(e.message).split('\n')[0]}`);
      process.exit(1);
    },
  );
}
