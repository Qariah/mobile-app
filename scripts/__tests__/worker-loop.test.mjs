// @ai
// The worker loop (owner, 2026-12-12, D1 A): scripts/lib/worker-loop.mjs, the new picker
// skips of scripts/lib/work-priority.mjs, and workerStep / watchdogStep of
// scripts/lib/dispatcher-live.mjs.

import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  LOOP_DEFAULTS,
  emptyLoop,
  failedInARow,
  loopRules,
  parseLoop,
  queueSignature,
  readRuns,
  recordEnd,
  recordIdle,
  recordStart,
  recordStartFailure,
  runningWorkers,
  workerDue,
} from '../lib/worker-loop.mjs';
import {
  heldBy,
  openPrFor,
  orderBundles,
  orderWork,
  pickable,
  startAfterWait,
} from '../lib/work-priority.mjs';
import {
  WATCHDOG_EVERY_MS,
  WORKER_EVERY_MS,
  WORKER_PROMPT,
  watchdogStep,
  workerStep,
} from '../lib/dispatcher-live.mjs';

const MIN = 60000;
const T0 = Date.parse('2026-12-12T12:00:00Z');
const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const Q = [{id: 'bundle:a'}, {id: '#7'}];

test('workerDue: due with work, no worker, budget and switch open', () => {
  const v = workerDue({queue: Q, now: T0});
  assert.equal(v.due, true);
  assert.equal(v.code, 'due');
  assert.match(v.why, /bundle:a/);
});

test('workerDue: each reason in its order', () => {
  const now = T0;
  assert.equal(
    workerDue({queue: Q, now, rules: {...LOOP_DEFAULTS, enabled: false}}).code,
    'off',
  );
  assert.equal(workerDue({queue: Q, now, paused: true}).code, 'paused');
  assert.equal(workerDue({queue: Q, now, budget: 'wait'}).code, 'budget');
  assert.equal(
    workerDue({queue: Q, now, running: [{sessionId: 's1'}]}).code,
    'running',
  );
  assert.equal(workerDue({queue: [], now}).code, 'empty');
});

test('workerDue: a start waits startGraceMinutes for its run, unless the run ended', () => {
  let loop = recordStart(emptyLoop(), {at: iso(T0 - 5 * MIN), job: 'abc'});
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'starting');
  assert.equal(workerDue({queue: Q, loop, now: T0 + 30 * MIN}).code, 'due');
  loop = recordEnd(loop, {at: iso(T0 - 1 * MIN), status: 'DONE'});
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'due');
});

test('workerDue: two FAILED runs in a row stop the loop; a DONE between resets it', () => {
  let loop = emptyLoop();
  loop = recordEnd(loop, {at: iso(T0 - 9 * MIN), status: 'FAILED'});
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'due');
  loop = recordEnd(loop, {at: iso(T0 - 5 * MIN), status: 'FAILED'});
  assert.equal(failedInARow(loop), 2);
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'failing');
  loop = recordEnd(loop, {at: iso(T0 - 1 * MIN), status: 'DONE'});
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'due');
});

test('workerDue: a failed start waits startRetryMinutes', () => {
  const loop = recordStartFailure(emptyLoop(), {
    at: iso(T0 - 10 * MIN),
    error: 'usage limit',
  });
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'start-failing');
  assert.equal(workerDue({queue: Q, loop, now: T0 + 25 * MIN}).code, 'due');
});

test('workerDue: maxStartsPerDay caps the starts of 24 hours', () => {
  let loop = emptyLoop();
  for (let i = 0; i < 12; i++) {
    loop = recordStart(loop, {at: iso(T0 - (100 - i) * MIN), job: `j${i}`});
    loop = recordEnd(loop, {at: iso(T0 - (99 - i) * MIN), status: 'DONE'});
  }
  assert.equal(workerDue({queue: Q, loop, now: T0}).code, 'cap');
  assert.equal(
    workerDue({queue: Q, loop, now: T0 + 24 * 60 * MIN}).code,
    'due',
  );
});

test('workerDue: an idle run stops the loop until the queue changes', () => {
  const loop = recordIdle(emptyLoop(), {
    at: iso(T0),
    signature: queueSignature(Q),
  });
  assert.equal(
    workerDue({queue: [...Q].reverse(), loop, now: T0}).code,
    'idle-same-queue',
  );
  assert.equal(
    workerDue({queue: [...Q, {id: '#9'}], loop, now: T0}).code,
    'due',
  );
  assert.equal(workerDue({queue: [Q[0]], loop, now: T0}).code, 'due');
});

test('loopRules, parseLoop and runningWorkers', () => {
  assert.equal(
    loopRules({workers: {loop: {maxStartsPerDay: 3}}}).maxStartsPerDay,
    3,
  );
  assert.equal(loopRules({}).maxWorkers, 1);
  assert.deepEqual(parseLoop('not json'), emptyLoop());
  const runs = [
    {task: 'worker', startedAt: T0 - 10 * MIN, sessionId: 'a'},
    {task: 'worker', startedAt: T0 - 600 * MIN, sessionId: 'old'},
    {task: 'autoSprint', startedAt: T0 - 10 * MIN, sessionId: 'b'},
  ];
  assert.deepEqual(
    runningWorkers(runs, {now: T0, staleMs: 9 * 3600000}).map(r => r.sessionId),
    ['a'],
  );
});

test('readRuns reads the hook files and skips .last.json and other files', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'worker-loop-')));
  try {
    writeFileSync(
      join(d, 's1.json'),
      JSON.stringify({task: 'worker', startedAt: 5, sessionId: 's1'}),
    );
    writeFileSync(
      join(d, 's1.last.json'),
      JSON.stringify({task: 'worker', startedAt: 1}),
    );
    writeFileSync(join(d, 'worker-loop.state'), '{}');
    writeFileSync(join(d, 'broken.json'), '{');
    assert.deepEqual(
      readRuns(d).map(r => r.sessionId),
      ['s1'],
    );
    assert.deepEqual(readRuns(join(d, 'missing')), []);
  } finally {
    rmSync(d, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// The picker skips (the "no bundle" cause of 2026-12-12).

test('heldBy, openPrFor and startAfterWait', () => {
  assert.equal(
    heldBy({labels: [{name: 'bug'}, {name: 'remediation-drafted'}]}, [
      'remediation-drafted',
    ]),
    'remediation-drafted',
  );
  assert.equal(heldBy({labels: ['bug']}, ['work-order']), null);
  const open = [
    {number: 1578, body: 'Work order: #1561\n'},
    {number: 1024, body: 'Refs #900'},
  ];
  assert.equal(openPrFor(900, open).number, 1024);
  assert.equal(openPrFor(901, open), null);
  assert.equal(startAfterWait('- Start after PR #1024 merges.', open), 1024);
  assert.equal(
    startAfterWait(
      '- Start after the next upstream-sync PR (the PR that resolves issue #1561) merges.',
      open,
    ),
    1578,
  );
  assert.equal(startAfterWait('- Start after PR #1122 merges.', open), null);
  assert.equal(
    startAfterWait(
      'Change: see thebayaan/Bayaan#1024. Start after Bayaan#1024',
      open,
    ),
    null,
  );
  assert.equal(startAfterWait('No gate here. PR #1024', open), null);
});

test('pickable: the new skips run only when the caller gives them', () => {
  const item = {
    number: 5,
    labels: [{name: 'bug'}, {name: 'work-order'}],
    body: '',
  };
  assert.equal(pickable(item).ok, true);
  const p = pickable(item, {holdLabels: ['work-order']});
  assert.equal(p.ok, false);
  assert.match(p.why, /work-order/);
  const linked = pickable(
    {number: 900, labels: [], body: ''},
    {openPrs: [{number: 1, body: 'Refs #900'}]},
  );
  assert.match(linked.why, /PR #1 that links it is open/);
});

test('orderWork and orderBundles skip held and waiting items', () => {
  const issues = [
    {number: 1, labels: [{name: 'bug'}], body: ''},
    {
      number: 2,
      labels: [{name: 'bug'}, {name: 'remediation-drafted'}],
      body: '',
    },
    {
      number: 3,
      labels: [{name: 'scoped'}],
      body: '- Start after PR #10 merges',
    },
  ];
  const opts = {
    openPrs: [{number: 10, body: ''}],
    holdLabels: ['remediation-drafted'],
  };
  const w = orderWork(issues, opts);
  assert.deepEqual(
    w.take.map(i => i.number),
    [1],
  );
  assert.deepEqual(
    w.skip.map(s => s.number),
    [2, 3],
  );
  assert.deepEqual(
    orderBundles(issues, {}, opts).map(b => b.bundle),
    ['#1'],
  );
});

// ---------------------------------------------------------------------------
// The Dispatcher steps.

function world(dir, {due = 3, claude = 'ok'} = {}) {
  const w = {calls: [], logs: [], now: T0, loop: emptyLoop()};
  w.deps = {
    run: (cmd, args, o = {}) => {
      w.calls.push([cmd, ...args, o.timeout]);
      if (cmd === 'claude') {
        if (args[0] === '--bg')
          return claude === 'exit'
            ? {status: 1, stdout: '', stderr: 'usage limit reached'}
            : {status: 0, stdout: 'backgrounded · abcdef12\n', stderr: ''};
        if (args[0] === 'agents')
          return {
            status: 0,
            stdout: JSON.stringify([{id: 'abcdef12', sessionId: 'sid-1'}]),
            stderr: '',
          };
        if (args[0] === 'logs')
          return {status: 0, stdout: '⏺ On it.\n', stderr: ''};
        return {status: 0, stdout: '', stderr: ''};
      }
      const script = args[0].split('/').pop();
      if (script === 'worker-loop.mjs' && args[1] === 'due')
        return {status: w.due ?? due, stdout: '{}', stderr: ''};
      if (script === 'worker-loop.mjs')
        return {status: 0, stdout: 'ok', stderr: ''};
      if (script === 'pipeline-watchdog.mjs')
        return {
          status: 0,
          stdout: JSON.stringify({
            flags: [{key: 'idle:worker'}],
            actions: [],
            errors: [],
          }),
          stderr: '',
        };
      return {status: 2, stdout: '', stderr: 'unknown'};
    },
    now: () => w.now,
    log: l => w.logs.push(l),
    scriptsDir: '/scripts',
    treeDir: '/tree',
    repoDir: '/repo',
    stateDir: dir,
    loopState: () => w.loop,
  };
  w.script = (name, sub) =>
    w.calls.filter(
      c => String(c[1]).endsWith(`/${name}`) && (!sub || c[2] === sub),
    );
  return w;
}

function withDir(fn) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'worker-step-')));
  try {
    return fn(d);
  } finally {
    rmSync(d, {recursive: true, force: true});
  }
}

test('workerStep: every 10 minutes; due starts the worker and records the start', () =>
  withDir(dir => {
    const w = world(dir);
    assert.equal(workerStep(w.deps), 'not-due');
    assert.equal(workerStep(w.deps), 'skip');
    w.now += WORKER_EVERY_MS;
    w.due = 0;
    assert.equal(workerStep(w.deps), 'started');
    const bg = w.calls.find(c => c[0] === 'claude' && c[1] === '--bg');
    assert.equal(bg[2], WORKER_PROMPT);
    assert.match(WORKER_PROMPT, /qariah-scoped-worker/);
    const rec = w.script('worker-loop.mjs', 'started')[0];
    assert.ok(rec.includes('--job=abcdef12'));
    assert.ok(rec.includes('--session=sid-1'));
  }));

test('workerStep: a worker end after the last check skips the 10-minute wait', () =>
  withDir(dir => {
    const w = world(dir);
    assert.equal(workerStep(w.deps), 'not-due');
    w.now += 2 * MIN;
    assert.equal(workerStep(w.deps), 'skip');
    w.loop = recordEnd(emptyLoop(), {at: iso(w.now - MIN), status: 'DONE'});
    w.due = 0;
    assert.equal(workerStep(w.deps), 'started');
  }));

test('workerStep: a failed start is recorded, and nothing else starts', () =>
  withDir(dir => {
    const w = world(dir, {due: 0, claude: 'exit'});
    assert.equal(workerStep(w.deps), 'start-failed');
    assert.equal(w.script('worker-loop.mjs', 'start-failed').length, 1);
    assert.equal(w.script('worker-loop.mjs', 'started').length, 0);
    assert.equal(w.script('owner-queue.mjs').length, 0);
  }));

test('workerStep: an error of `due` keeps the old check time', () =>
  withDir(dir => {
    const w = world(dir, {due: 1});
    assert.equal(workerStep(w.deps), 'error');
    assert.equal(workerStep(w.deps), 'error');
  }));

test('watchdogStep: every 30 minutes, with a 10-minute timeout and the state dir', () =>
  withDir(dir => {
    const w = world(dir);
    assert.equal(watchdogStep(w.deps), 'ran');
    const call = w.script('pipeline-watchdog.mjs', 'run')[0];
    assert.ok(call.includes(`--state-dir=${dir}`));
    assert.equal(call[call.length - 1], 600000);
    assert.match(w.logs.join('\n'), /1 flag\(s\): idle:worker/);
    assert.equal(watchdogStep(w.deps), 'skip');
    w.now += WATCHDOG_EVERY_MS;
    assert.equal(watchdogStep(w.deps), 'ran');
    assert.ok(
      JSON.parse(readFileSync(join(dir, 'watchdog-step.json'), 'utf8'))
        .checkedAt,
    );
  }));
