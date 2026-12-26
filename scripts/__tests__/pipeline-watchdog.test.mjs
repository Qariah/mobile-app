// @ai
// The pipeline watchdog (owner, 2026-12-12, D3 A): scripts/lib/pipeline-watchdog.mjs.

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
  WATCHDOG_DEFAULTS,
  applyResult,
  autoSoakHours,
  decide,
  emptyState,
  macHeld,
  markerTask,
  overrunFlags,
  promotionFlags,
  readEnded,
  repairPrompt,
  runWatchdog,
  slotFlags,
  watchdogRules,
  workerFlags,
} from '../lib/pipeline-watchdog.mjs';

const MIN = 60000;
const T0 = Date.parse('2026-12-12T12:00:00Z');
const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const LIMITS = {
  autoSprint: {maxWallMinutes: 480},
  worker: {maxWallMinutes: 240},
};

test('overrun: a run older than its limit plus the grace flags; a run inside it does not', () => {
  const runs = [
    {task: 'autoSprint', startedAt: T0 - 500 * MIN, sessionId: 'train'},
    {task: 'worker', startedAt: T0 - 250 * MIN, sessionId: 'w-ok'},
    {task: 'triage', startedAt: T0 - 9999 * MIN, sessionId: 'no-limit'},
  ];
  const f = overrunFlags({runs, limits: LIMITS, now: T0, graceMinutes: 15});
  assert.deepEqual(
    f.map(x => x.key),
    ['overrun:autoSprint:train'],
  );
  assert.match(f[0].detail, /500 minutes.*480 minutes/);
});

test('overrun: the .autonomous-run marker of its task', () => {
  assert.equal(markerTask(''), 'autoSprint');
  assert.equal(markerTask('auditor\n'), 'auditor');
  const f = overrunFlags({
    marker: {task: 'autoSprint', mtimeMs: T0 - 8.5 * 60 * MIN},
    limits: LIMITS,
    now: T0,
    graceMinutes: 15,
  });
  assert.deepEqual(
    f.map(x => x.kind),
    ['overrun:autoSprint'],
  );
});

const cand = (state, extra = {}) => ({
  action: 'public-beta',
  build: '5600',
  state,
  reason: 'r',
  ready: {at: iso(T0 - 6 * 60 * MIN)},
  approval: {at: iso(T0 - 30 * MIN)},
  ...extra,
});

test('promotion: an approved public beta with no Promoter in 60 minutes flags', () => {
  assert.equal(
    promotionFlags({candidates: [cand('approved')], now: T0, idleMinutes: 60})
      .length,
    0,
  );
  const f = promotionFlags({
    candidates: [cand('approved')],
    now: T0 + 31 * MIN,
    idleMinutes: 60,
  });
  assert.deepEqual(
    f.map(x => x.key),
    ['idle:promoter:5600'],
  );
  // An auto public beta counts from READY + soakHours (READY 26 h ago, soak 24 h: 2 h ago).
  const a = promotionFlags({
    candidates: [
      cand('approved', {mode: 'auto', ready: {at: iso(T0 - 26 * 60 * MIN)}}),
    ],
    soakHours: 24,
    now: T0,
    idleMinutes: 60,
  });
  assert.equal(a.length, 1);
  assert.equal(
    autoSoakHours({promotion: {publicBetaAuto: {holdHours: 4}}}),
    24,
  );
  assert.equal(
    autoSoakHours({promotion: {publicBetaAuto: {soakHours: 48}}}),
    48,
  );
  assert.equal(
    promotionFlags({
      candidates: [cand('in-progress'), cand('waiting'), cand('done')],
      now: T0 + 999 * MIN,
      idleMinutes: 60,
    }).length,
    0,
  );
  assert.deepEqual(
    promotionFlags({candidates: [cand('stale')], now: T0, idleMinutes: 60}).map(
      x => x.kind,
    ),
    ['overrun:promoter'],
  );
});

// @ai #1757: on 2026-12-17 the Promoter skipped 5686, because the nightly build held the Mac.
test('promotion: the time in which another run holds the Mac is not idle', () => {
  const hour = 60 * MIN;
  const at = h => ({task: 'auditor', mtimeMs: T0 - h * hour});
  assert.equal(macHeld(null, {now: T0, staleHours: 9}), false);
  assert.equal(macHeld(at(8), {now: T0, staleHours: 9}), true);
  assert.equal(macHeld(at(9), {now: T0, staleHours: 9}), false);
  const flagsOf = o =>
    promotionFlags({
      candidates: [cand('approved', {approval: {at: iso(T0 - 5 * hour)}})],
      now: T0,
      idleMinutes: 60,
      ...o,
    }).length;
  assert.equal(flagsOf({}), 1);
  assert.equal(flagsOf({held: true}), 0);
  assert.equal(flagsOf({heldAt: iso(T0 - 59 * MIN)}), 0);
  assert.equal(flagsOf({heldAt: iso(T0 - 60 * MIN)}), 1);
});

test('runWatchdog: the idle clock of the Promoter starts when the Mac is free', () =>
  withDir(dir => {
    const w = fakeDeps(dir);
    const run = w.deps.run;
    w.deps.readRuns = () => [];
    w.deps.policy.watchdog = {slots: {}};
    w.deps.run = (cmd, args) =>
      String(args[0]).endsWith('owner-reply.mjs')
        ? {
            status: 0,
            stdout: JSON.stringify({
              candidates: [
                cand('approved', {approval: {at: iso(T0 - 300 * MIN)}}),
              ],
            }),
            stderr: '',
          }
        : run(cmd, args);
    w.deps.readMarker = () => ({task: 'auditor', mtimeMs: T0 - 10 * MIN});
    assert.equal(runWatchdog(w.deps).flags.length, 0);
    w.deps.readMarker = () => null;
    w.now = T0 + 30 * MIN;
    assert.equal(runWatchdog(w.deps).flags.length, 0);
    w.now = T0 + 61 * MIN;
    assert.deepEqual(
      runWatchdog(w.deps).flags.map(f => f.key),
      ['idle:promoter:5600'],
    );
  }));

test('worker: due for 60 minutes flags; a start resets the clock; failing flags at once', () => {
  let r = workerFlags({
    verdict: {code: 'due', why: 'w'},
    watch: {},
    now: T0,
    idleMinutes: 60,
  });
  assert.equal(r.flags.length, 0);
  assert.equal(r.watch.since, iso(T0));
  r = workerFlags({
    verdict: {code: 'due', why: 'w'},
    watch: r.watch,
    now: T0 + 60 * MIN,
    idleMinutes: 60,
  });
  assert.deepEqual(
    r.flags.map(x => x.key),
    ['idle:worker'],
  );
  r = workerFlags({
    verdict: {code: 'running', why: 'w'},
    watch: r.watch,
    now: T0 + 61 * MIN,
    idleMinutes: 60,
  });
  assert.equal(r.watch.since, null);
  r = workerFlags({
    verdict: {code: 'failing', why: '2 FAILED'},
    watch: {},
    now: T0,
    idleMinutes: 60,
  });
  assert.deepEqual(
    r.flags.map(x => x.key),
    ['failed:worker'],
  );
  assert.equal(
    workerFlags({
      verdict: {code: 'budget'},
      watch: {since: iso(T0)},
      now: T0,
      idleMinutes: 60,
    }).watch.since,
    null,
  );
});

// @ai (c) The missed slot of the nightly build (thread retro 2026-12-13, lesson 13).
// The slot is 15:00 America/Los_Angeles: 23:00 UTC in winter (PST), 22:00 UTC in summer.
const SLOT = Date.parse('2026-12-12T23:00:00Z');
const SLOTS = {autoSprint: '15:00'};
const line = (date, status = 'DONE') => ({task: 'autoSprint', date, status});
const slot = (o = {}) =>
  slotFlags({
    slots: SLOTS,
    idleMinutes: 60,
    graceMinutes: 15,
    lines: [line('2026-12-11')],
    ...o,
  });

test('slot: the nightly build with no run-start 60 minutes after 15:00 PT flags', () => {
  assert.equal(watchdogRules({}).slots.autoSprint, '15:00');
  // 59 minutes after the slot: the newest date to check is still 2026-12-11 (it has a line).
  assert.deepEqual(slot({now: SLOT + 59 * MIN}), []);
  const f = slot({now: SLOT + 60 * MIN});
  assert.deepEqual(
    f.map(x => x.key),
    ['missed:autoSprint:2026-12-12'],
  );
  assert.equal(f[0].kind, 'missed:autoSprint');
  assert.ok(f[0].ownerNow);
  assert.match(f[0].detail, /not in progress and left no end record/);
  assert.match(f[0].detail, /task=autoSprint date=2026-12-12/);
  // The day after, before its own slot, the missed run of 2026-12-12 still flags.
  assert.deepEqual(
    slot({now: SLOT + 20 * 60 * MIN}).map(x => x.key),
    ['missed:autoSprint:2026-12-12'],
  );
  // Summer time: the slot is 22:00 UTC.
  const summer = Date.parse('2026-07-01T22:00:00Z');
  const lines = [line('2026-06-30')];
  assert.deepEqual(slot({now: summer + 59 * MIN, lines}), []);
  assert.deepEqual(
    slot({now: summer + 60 * MIN, lines}).map(x => x.key),
    ['missed:autoSprint:2026-07-01'],
  );
});

test('slot: a run in progress, a posted line (any status) or no slot does not flag', () => {
  const now = SLOT + 90 * MIN;
  // The scheduler fires up to 10 minutes late (15:08 PT on 2026-12-13).
  const runs = [{task: 'autoSprint', startedAt: SLOT + 8 * MIN}];
  assert.deepEqual(slot({now, runs}), []);
  // A run of another task, or a nightly run of the day before, does not count.
  assert.equal(
    slot({
      now,
      runs: [
        {task: 'worker', startedAt: SLOT + 8 * MIN},
        {task: 'autoSprint', startedAt: SLOT - 24 * 60 * MIN},
      ],
    }).length,
    1,
  );
  const lines = [line('2026-12-11'), line('2026-12-12', 'FAILED')];
  assert.deepEqual(slot({now, lines}), []);
  assert.deepEqual(slot({now, slots: {}}), []);
  assert.deepEqual(slot({now, slots: {autoSprint: 'soon'}}), []);
});

test('slot: a run that ended and posted no line flags after the grace (the 2026-12-12 case)', () => {
  // 2026-12-12: the run started at 15:10 PT, failed in run-start.sh after 17 s, and
  // run-end.sh could not post its line ("the REST issue list failed").
  const ended = [
    {
      task: 'autoSprint',
      startedAt: SLOT + 10 * MIN,
      endedAt: SLOT + 10 * MIN + 17000,
    },
  ];
  const f = slot({now: SLOT + 60 * MIN, ended});
  assert.deepEqual(
    f.map(x => x.key),
    ['missed:autoSprint:2026-12-12'],
  );
  assert.match(f[0].detail, /started at 2026-12-12T23:10:00Z/);
  assert.match(f[0].detail, /could not reach GitHub/);
  // A run that ended less than 15 minutes ago gets time to post its line.
  const late = [
    {task: 'autoSprint', startedAt: SLOT + 10 * MIN, endedAt: SLOT + 55 * MIN},
  ];
  assert.deepEqual(slot({now: SLOT + 60 * MIN, ended: late}), []);
  assert.equal(slot({now: SLOT + 71 * MIN, ended: late}).length, 1);
});

test('readEnded reads the .last.json files of the run-limits hook', () =>
  withDir(dir => {
    writeFileSync(
      join(dir, 'abc.last.json'),
      JSON.stringify({
        task: 'autoSprint',
        sessionId: 'abc',
        startedAt: SLOT,
        endedAt: SLOT + 17000,
      }),
    );
    writeFileSync(
      join(dir, 'live.json'),
      JSON.stringify({task: 'worker', startedAt: SLOT}),
    );
    writeFileSync(join(dir, 'bad.last.json'), '{');
    assert.deepEqual(readEnded(dir), [
      {
        task: 'autoSprint',
        startedAt: SLOT,
        endedAt: SLOT + 17000,
        sessionId: 'abc',
      },
    ]);
    assert.deepEqual(readEnded(join(dir, 'missing')), []);
  }));

const F = (key, kind = key.split(':').slice(0, 2).join(':')) => ({
  key,
  kind,
  detail: `d ${key}`,
});

test('decide: a new flag gets a repair; the same flag is not repaired twice', () => {
  const rules = WATCHDOG_DEFAULTS;
  let {actions, state} = decide({
    flags: [F('idle:worker')],
    state: emptyState(),
    now: T0,
    rules,
  });
  assert.deepEqual(
    actions.map(a => a.type),
    ['repair'],
  );
  state = applyResult(state, actions[0], {ok: true, job: 'j1'}, T0);
  ({actions, state} = decide({
    flags: [F('idle:worker')],
    state,
    now: T0 + 30 * MIN,
    rules,
  }));
  assert.deepEqual(actions, []);
  // Still there after repairWaitMinutes: ONE owner item.
  ({actions, state} = decide({
    flags: [F('idle:worker')],
    state,
    now: T0 + 120 * MIN,
    rules,
  }));
  assert.deepEqual(
    actions.map(a => a.type),
    ['owner'],
  );
  assert.match(actions[0].why, /did not clear the flag/);
  state = applyResult(state, actions[0], {ok: true, item: 77}, T0 + 120 * MIN);
  ({actions} = decide({
    flags: [F('idle:worker')],
    state,
    now: T0 + 999 * MIN,
    rules,
  }));
  assert.deepEqual(actions, []);
});

test('decide: a cleared flag is forgotten; a second flag of the kind in 24 h goes to the owner', () => {
  const rules = WATCHDOG_DEFAULTS;
  let {actions, state} = decide({
    flags: [F('overrun:autoSprint:s1')],
    state: emptyState(),
    now: T0,
    rules,
  });
  state = applyResult(state, actions[0], {ok: true, job: 'j'}, T0);
  ({state} = decide({flags: [], state, now: T0 + 10 * MIN, rules}));
  assert.deepEqual(state.flags, {});
  ({actions} = decide({
    flags: [F('overrun:autoSprint:s2')],
    state,
    now: T0 + 60 * MIN,
    rules,
  }));
  assert.deepEqual(
    actions.map(a => a.type),
    ['owner'],
  );
  assert.match(actions[0].why, /second flag/);
  ({actions} = decide({
    flags: [F('overrun:autoSprint:s3')],
    state,
    now: T0 + 25 * 60 * MIN,
    rules,
  }));
  assert.deepEqual(
    actions.map(a => a.type),
    ['repair'],
  );
});

test('decide: at most maxStartsPerRun repairs in one run', () => {
  const {actions} = decide({
    flags: [F('idle:worker'), F('idle:promoter:1'), F('overrun:worker:x')],
    state: emptyState(),
    now: T0,
    rules: watchdogRules({watchdog: {maxStartsPerRun: 2}}),
  });
  assert.equal(actions.length, 2);
});

test('repairPrompt names the flag and forbids a publish', () => {
  const p = repairPrompt(F('idle:worker'));
  assert.match(p, /idle:worker/);
  assert.match(p, /Do not upload a build and do not publish/);
});

function fakeDeps(dir, o = {}) {
  const w = {calls: [], labels: [], logs: []};
  w.deps = {
    policy: {
      runLimits: LIMITS,
      promotion: {publicBetaAuto: {holdHours: 4}},
      watchdog: {},
    },
    now: () => w.now ?? T0,
    run: (cmd, args) => {
      w.calls.push([cmd, ...args]);
      if (cmd === 'claude') {
        if (args[0] === '--bg')
          return o.claude === 'exit'
            ? {status: 1, stdout: '', stderr: 'usage limit reached'}
            : {status: 0, stdout: 'backgrounded · beef1234\n', stderr: ''};
        if (args[0] === 'agents')
          return {
            status: 0,
            stdout: JSON.stringify([{id: 'beef1234', sessionId: 's'}]),
            stderr: '',
          };
        if (args[0] === 'logs')
          return {status: 0, stdout: '⏺ ok\n', stderr: ''};
        return {status: 0, stdout: '', stderr: ''};
      }
      const script = args[0].split('/').pop();
      if (script === 'owner-reply.mjs')
        return {
          status: 0,
          stdout: JSON.stringify({candidates: []}),
          stderr: '',
        };
      if (script === 'worker-loop.mjs')
        return {
          status: 3,
          stdout: JSON.stringify({code: 'running', why: 'r'}),
          stderr: '',
        };
      if (script === 'owner-queue.mjs')
        return {status: 0, stdout: '✓ filed #901 u\n#901\n', stderr: ''};
      return {status: 2, stdout: '', stderr: ''};
    },
    log: l => w.logs.push(l),
    readRuns: () => [
      {task: 'autoSprint', startedAt: T0 - 600 * MIN, sessionId: 'train'},
    ],
    readMarker: () => null,
    readEnded: () => o.ended || [],
    readCardLines: () => {
      if (o.cardError) throw new Error('error connecting to api.github.com');
      return o.lines || [];
    },
    label: (n, name) => w.labels.push([n, name]),
    scriptsDir: '/scripts',
    treeDir: '/tree',
    repoDir: '/repo',
    stateDir: dir,
  };
  return w;
}

function withDir(fn) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'watchdog-')));
  try {
    return fn(d);
  } finally {
    rmSync(d, {recursive: true, force: true});
  }
}

test('runWatchdog: a dry run starts, files and saves nothing', () =>
  withDir(dir => {
    const w = fakeDeps(dir);
    const r = runWatchdog(w.deps, {dryRun: true});
    assert.deepEqual(
      r.flags.map(f => f.key),
      ['overrun:autoSprint:train'],
    );
    assert.equal(r.actions[0].type, 'repair');
    assert.equal(w.calls.filter(c => c[0] === 'claude').length, 0);
    assert.throws(() => readFileSync(join(dir, 'watchdog.json')));
  }));

test('runWatchdog: repair, then after 2 hours one owner item with the label stalled', () =>
  withDir(dir => {
    const w = fakeDeps(dir);
    let r = runWatchdog(w.deps);
    assert.equal(r.actions[0].type, 'repair');
    assert.equal(r.actions[0].result.job, 'beef1234');
    w.now = T0 + 30 * MIN;
    r = runWatchdog(w.deps);
    assert.equal(r.actions.length, 0);
    w.now = T0 + 121 * MIN;
    r = runWatchdog(w.deps);
    assert.equal(r.actions[0].type, 'owner');
    assert.equal(r.actions[0].result.item, 901);
    assert.deepEqual(w.labels, [[901, 'stalled']]);
    const ask = w.calls.find(c => String(c[1]).endsWith('owner-queue.mjs'));
    assert.ok(ask.includes('--key=stalled-overrun-autosprint'));
    assert.ok(ask.includes('--kind=action'));
    assert.ok(ask.includes('--priority=P2'));
    w.now = T0 + 300 * MIN;
    assert.equal(runWatchdog(w.deps).actions.length, 0);
  }));

test('runWatchdog: a repair that cannot start files the owner item at once', () =>
  withDir(dir => {
    const w = fakeDeps(dir, {claude: 'exit'});
    const r = runWatchdog(w.deps);
    const owner = r.actions.find(a => a.type === 'owner');
    assert.ok(owner && owner.result.ok);
    assert.match(owner.why, /could not start/);
    w.now = T0 + 30 * MIN;
    assert.equal(runWatchdog(w.deps).actions.length, 0);
  }));

test('runWatchdog: a run inside everyMinutes, or with enabled false, does nothing', () =>
  withDir(dir => {
    const w = fakeDeps(dir);
    runWatchdog(w.deps);
    w.now = T0 + 10 * MIN;
    const r = runWatchdog(w.deps);
    assert.match(r.skipped, /every 30 minutes/);
    assert.equal(runWatchdog(w.deps, {force: true}).flags.length, 1);
    w.deps.policy.watchdog = {enabled: false};
    assert.match(
      runWatchdog(w.deps, {force: true}).skipped,
      /enabled is false/,
    );
  }));

// @ai L13 a: the missed nightly build files the `stalled` owner-queue item at once.
test('runWatchdog: a nightly build with no run-start 60 minutes after its slot files one stalled item at once', () =>
  withDir(dir => {
    const w = fakeDeps(dir, {lines: [line('2026-12-11')]});
    w.deps.readRuns = () => [];
    w.now = SLOT + 59 * MIN;
    assert.equal(runWatchdog(w.deps, {force: true}).actions.length, 0);
    w.now = SLOT + 60 * MIN;
    let r = runWatchdog(w.deps, {force: true});
    assert.deepEqual(
      r.flags.map(f => f.key),
      ['missed:autoSprint:2026-12-12'],
    );
    assert.equal(r.actions.length, 1);
    assert.equal(r.actions[0].type, 'owner');
    assert.equal(r.actions[0].result.item, 901);
    assert.match(r.actions[0].why, /no result 60 minutes after its slot/);
    assert.deepEqual(w.labels, [[901, 'stalled']]);
    // No repair session: it may not run the nightly build again.
    assert.equal(w.calls.filter(c => c[0] === 'claude').length, 0);
    const ask = w.calls.find(c => String(c[1]).endsWith('owner-queue.mjs'));
    assert.ok(ask.includes('--key=stalled-missed-autosprint'));
    assert.ok(ask.includes('--kind=action'));
    assert.ok(ask.includes('--title=Pipeline stalled: missed:autoSprint'));
    // The next run files nothing more for the same date.
    w.now = SLOT + 90 * MIN;
    r = runWatchdog(w.deps);
    assert.equal(r.flags.length, 1);
    assert.equal(r.actions.length, 0);
    // A line for 2026-12-12 (an owner re-run, for example) clears the flag.
    w.deps.readCardLines = () => [line('2026-12-11'), line('2026-12-12')];
    w.now = SLOT + 120 * MIN;
    r = runWatchdog(w.deps);
    assert.equal(r.flags.length, 0);
    const saved = JSON.parse(readFileSync(join(dir, 'watchdog.json'), 'utf8'));
    assert.deepEqual(saved.flags, {});
  }));

test('runWatchdog: the 2026-12-12 case (started, failed, no line) files the stalled item', () =>
  withDir(dir => {
    const w = fakeDeps(dir, {
      lines: [line('2026-12-11')],
      ended: [
        {
          task: 'autoSprint',
          startedAt: SLOT + 10 * MIN,
          endedAt: SLOT + 10 * MIN + 17000,
        },
      ],
    });
    w.deps.readRuns = () => [];
    w.now = SLOT + 70 * MIN;
    const r = runWatchdog(w.deps, {force: true});
    assert.equal(r.actions[0].type, 'owner');
    assert.deepEqual(w.labels, [[901, 'stalled']]);
    const body = w.calls.find(c => String(c[1]).endsWith('owner-queue.mjs'));
    assert.ok(body.some(a => /^--body-file=/.test(a)));
  }));

test('runWatchdog: a failed Daily card read flags no missed slot and says why', () =>
  withDir(dir => {
    const w = fakeDeps(dir, {cardError: true});
    w.deps.readRuns = () => [];
    w.now = SLOT + 60 * MIN;
    const r = runWatchdog(w.deps, {force: true});
    assert.equal(r.flags.length, 0);
    assert.ok(r.errors.some(e => /Daily card read failed/.test(e)));
  }));
