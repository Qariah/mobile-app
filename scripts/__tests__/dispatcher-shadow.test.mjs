#!/usr/bin/env node
// @ai
//
// scripts/__tests__/dispatcher-shadow.test.mjs
// --------------------------------------------
// The shadow Dispatcher (scripts/dispatcher-shadow.mjs): the lock, the dispatch id,
// the ledger dedupe, the rebuild from the dispatch markers, the conditional request,
// `compare`, the heartbeat gap, the shared pending read, the install script and the
// launcher. No GitHub call.
//
// Run:  node --test scripts/__tests__/dispatcher-shadow.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  acquireLock,
  appendLedger,
  compareReport,
  compareRuns,
  conditionalGet,
  dispatchId,
  heartbeatGaps,
  newRows,
  parseIncluded,
  pollPath,
  readLedger,
  rebuildRows,
  releaseLock,
  wouldDispatchLine,
} from '../dispatcher-shadow.mjs';
import {markersFrom, pendingFrom} from '../lib/dispatcher-pending.mjs';
import {dispatchMarker} from '../lib/owner-queue.mjs';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () =>
  realpathSync(mkdtempSync(join(tmpdir(), 'dispatcher-shadow-')));
const S = 'local_9bb21bbe-bbe8-4fbb-8d9c-9d97ba99a4dd';
const T = 'local_11111111-2222-4333-8444-555555555555';
const NOW = Date.parse('2026-12-03T12:00:00Z');

function withDir(fn) {
  const d = tmp();
  try {
    return fn(d);
  } finally {
    rmSync(d, {recursive: true, force: true});
  }
}

// --- the lock ---------------------------------------------------------------

test('lock: the first holder gets it, a live holder blocks a second one', () =>
  withDir(d => {
    const p = join(d, 'cycle.lock');
    assert.deepEqual(acquireLock(p, {pid: 111, isAlive: () => true}), {
      ok: true,
    });
    assert.deepEqual(acquireLock(p, {pid: 222, isAlive: () => true}), {
      ok: false,
      holder: 111,
    });
    releaseLock(p, {pid: 222});
    assert.ok(existsSync(p), 'a process that does not hold the lock leaves it');
    releaseLock(p, {pid: 111});
    assert.equal(existsSync(p), false);
  }));

test('lock: a lock of a dead PID is stale and is taken over', () =>
  withDir(d => {
    const p = join(d, 'cycle.lock');
    writeFileSync(p, '99999\n');
    const r = acquireLock(p, {pid: 333, isAlive: pid => pid !== 99999});
    assert.deepEqual(r, {ok: true, takenOver: 99999});
    assert.equal(readFileSync(p, 'utf8').trim(), '333');
    assert.deepEqual(
      readdirSync(d).sort(),
      ['cycle.lock'],
      'no temp or stale file stays',
    );
  }));

test('lock: a stale lock that another cycle took over first is not taken', () =>
  withDir(d => {
    const p = join(d, 'cycle.lock');
    writeFileSync(p, '99999\n');
    // The check of the stale PID is the moment another cycle (pid 777) takes
    // the lock over; this cycle then moves a live lock aside, and must put it back.
    const r = acquireLock(p, {
      pid: 888,
      isAlive: pid => {
        if (pid === 99999) {
          writeFileSync(p, '777\n');
          return false;
        }
        return pid === 777;
      },
    });
    assert.deepEqual(r, {ok: false, holder: 777});
    assert.equal(readFileSync(p, 'utf8').trim(), '777');
    assert.deepEqual(readdirSync(d), ['cycle.lock']);
  }));

test('lock: an empty lock file is stale too', () =>
  withDir(d => {
    const p = join(d, 'cycle.lock');
    writeFileSync(p, '');
    assert.deepEqual(acquireLock(p, {pid: 444, isAlive: () => true}), {
      ok: true,
      takenOver: 0,
    });
  }));

test('lock: the real process check sees this process as alive', () =>
  withDir(d => {
    const p = join(d, 'cycle.lock');
    writeFileSync(p, `${process.pid}\n`);
    assert.equal(acquireLock(p, {pid: 555}).ok, false);
  }));

// --- the dispatch id ---------------------------------------------------------

test('dispatch id: stable, 16 hex characters, different for each issue and comment', () => {
  const a = dispatchId(1159, 3001);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(dispatchId('1159', '3001'), a);
  assert.notEqual(dispatchId(1159, 3002), a);
  assert.notEqual(dispatchId(1160, 3001), a);
  // "1:23" and "12:3" must not collide.
  assert.notEqual(dispatchId(1, 23), dispatchId(12, 3));
});

// --- the ledger dedupe ---------------------------------------------------------

const pendingItem = (number, ids, target = S) => ({
  number,
  session: S,
  target,
  answers: ids.map(id => ({id})),
});

test('ledger: one item seen twice gives one row and one line', () =>
  withDir(d => {
    const path = join(d, 'ledger.ndjson');
    assert.equal(readLedger(path), null, 'a missing ledger is null');
    writeFileSync(path, '');
    const pending = [pendingItem(1159, [3001])];
    const lines = [];
    for (let cycle = 0; cycle < 2; cycle++) {
      const rows = newRows(
        pending,
        readLedger(path).map(r => r.id),
        {now: NOW},
      );
      appendLedger(path, rows);
      lines.push(...rows.map(wouldDispatchLine));
    }
    const rows = readLedger(path);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, dispatchId(1159, 3001));
    assert.equal(rows[0].source, 'shadow');
    assert.deepEqual(lines, [
      `would-dispatch ${dispatchId(1159, 3001)} #1159 -> ${S}`,
    ]);
  }));

test('ledger: the same answer twice in one list gives one row; a new answer one more', () => {
  const rows = newRows([pendingItem(7, [1, 1]), pendingItem(7, [1])], []);
  assert.equal(rows.length, 1);
  const more = newRows(
    [pendingItem(7, [1, 2])],
    rows.map(r => r.id),
  );
  assert.deepEqual(
    more.map(r => r.comment),
    [2],
  );
});

test('ledger: a torn last line is skipped', () =>
  withDir(d => {
    const path = join(d, 'ledger.ndjson');
    writeFileSync(path, `${JSON.stringify({id: 'aa'})}\n{"id": "b`);
    assert.deepEqual(readLedger(path), [{id: 'aa'}]);
    appendLedger(path, [{id: 'cc'}]);
    assert.deepEqual(
      readLedger(path),
      [{id: 'aa'}, {id: 'cc'}],
      'a row after a torn line stays whole',
    );
  }));

test('would-dispatch names the target session, or new-session for an owner item', () => {
  assert.match(
    wouldDispatchLine({id: 'x', issue: 5, target: T}),
    / #5 -> local_1111/,
  );
  assert.match(
    wouldDispatchLine({id: 'x', issue: 5, target: '#9'}),
    / #5 -> new-session$/,
  );
});

// --- the rebuild ---------------------------------------------------------------

test('rebuild: one row for each answer id that a marker names, no duplicate', () => {
  const rows = rebuildRows([
    {
      issue: 1159,
      ids: [3001, 3002],
      session: S,
      mode: 'delivered',
      to: S,
      at: 't1',
    },
    {issue: 1159, ids: [3002], session: S, mode: 'resumed', to: S, at: 't2'},
    {
      issue: 1167,
      ids: [4001],
      session: S,
      mode: 'owner-item',
      to: '#1200',
      at: 't3',
    },
  ]);
  assert.deepEqual(
    rows.map(r => [r.issue, r.comment, r.source]),
    [
      [1159, 3001, 'rebuild'],
      [1159, 3002, 'rebuild'],
      [1167, 4001, 'rebuild'],
    ],
  );
  // A rebuilt ledger stops a second would-dispatch of a delivered answer.
  assert.equal(
    newRows(
      [pendingItem(1159, [3001])],
      rows.map(r => r.id),
    ).length,
    0,
  );
});

test('rebuild reads the markers that dispatcher.mjs mark writes', () => {
  const issue = {number: 42, title: 'Q', body: `- session: ${S}\n`, labels: []};
  const body = dispatchMarker({
    ids: [7001],
    session: S,
    mode: 'delivered',
    to: S,
    at: '2026-12-03T10:00:00Z',
  });
  const api = () => [
    {
      id: 7001,
      body: 'yes, ship it',
      user: {login: 'omar-zarka'},
      created_at: '2026-12-03T09:00:00Z',
    },
    {
      id: 7002,
      body,
      user: {login: 'omar-zarka'},
      created_at: '2026-12-03T10:00:00Z',
    },
  ];
  const markers = markersFrom([issue], {owner: 'omar-zarka', api});
  assert.equal(markers.length, 1);
  assert.deepEqual(
    rebuildRows(markers).map(r => r.id),
    [dispatchId(42, 7001)],
  );
  // The shared pending read: the marked answer is not pending.
  assert.deepEqual(pendingFrom([issue], {owner: 'omar-zarka', api}), []);
});

test('pendingFrom: the shape of dispatcher.mjs pending --json; a pull request is skipped', () => {
  const issue = {
    number: 43,
    title: 'Q',
    body: `- session: ${S}\n`,
    labels: [],
    html_url: 'u',
  };
  const api = () => [
    {
      id: 8001,
      body: 'go',
      user: {login: 'omar-zarka'},
      created_at: '2026-12-03T09:00:00Z',
    },
  ];
  const out = pendingFrom([issue, {...issue, number: 44, pull_request: {}}], {
    owner: 'omar-zarka',
    api,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].number, 43);
  assert.equal(out[0].target, S);
  assert.equal(out[0].ids, '8001');
});

// --- the conditional request -------------------------------------------------------

test('conditional request: 304 reads nothing; 200 gives the ETag and the rows', () => {
  const calls = [];
  const run304 = (path, etag) => {
    calls.push(etag);
    return 'HTTP/2.0 304 Not Modified\r\nEtag: "abc"\r\n\r\n';
  };
  assert.deepEqual(conditionalGet('p', 'W/"abc"', run304), {status: 304});
  assert.deepEqual(calls, ['W/"abc"']);
  const run200 = () =>
    'HTTP/2.0 200 OK\nEtag: W/"def"\nX-Other: 1\n\n[{"number":1}]';
  assert.deepEqual(conditionalGet('p', undefined, run200), {
    status: 200,
    etag: 'W/"def"',
    rows: [{number: 1}],
  });
  assert.throws(
    () => conditionalGet('p', '', () => 'HTTP/2.0 500 Oops\n\n'),
    /HTTP 500/,
  );
  assert.equal(parseIncluded('').status, 0);
});

test('poll path: the same URL for the whole UTC day', () => {
  const a = pollPath(Date.parse('2026-12-03T00:01:00Z'), {repo: 'o/r'});
  const b = pollPath(Date.parse('2026-12-03T23:59:00Z'), {repo: 'o/r'});
  assert.equal(a, b);
  assert.match(
    a,
    /^repos\/o\/r\/issues\?labels=from%3Asession&state=all&per_page=100&since=2026-11-19T00:00:00Z$/,
  );
});

// --- compare and the heartbeat ---------------------------------------------------------

const FROM = NOW - 6 * 3600000;
const at = minAgo => new Date(NOW - minAgo * 60000).toISOString();
const shadowRow = (issue, comment, minAgo) => ({
  id: dispatchId(issue, comment),
  issue,
  comment,
  at: at(minAgo),
  source: 'shadow',
});
const marker = (issue, ids, minAgo) => ({
  issue,
  ids,
  session: S,
  mode: 'delivered',
  to: S,
  at: at(minAgo),
});

test('compare: the same dispatch list is a MATCH', () => {
  const res = compareRuns({
    ledger: [shadowRow(1, 10, 120), shadowRow(2, 20, 90)],
    markers: [marker(1, [10], 100), marker(2, [20], 60)],
    pendingIds: new Set(),
    fromMs: FROM,
    nowMs: NOW,
    graceMs: 3600000,
  });
  assert.equal(res.match, true);
  assert.equal(res.matched.length, 2);
});

test('compare: a difference on each side; a young pending row only waits', () => {
  const res = compareRuns({
    ledger: [
      shadowRow(1, 10, 120), // the old Dispatcher never marked it
      shadowRow(3, 30, 5), // still pending, 5 minutes old: waiting
      {...shadowRow(4, 40, 0), at: at(400), source: 'rebuild'},
    ],
    markers: [
      marker(2, [20], 60), // the shadow never saw it
      marker(4, [40], 400), // before the window: not compared
    ],
    pendingIds: new Set([dispatchId(3, 30)]),
    fromMs: FROM,
    nowMs: NOW,
    graceMs: 3600000,
  });
  assert.equal(res.match, false);
  assert.deepEqual(
    res.onlyShadow.map(r => r.issue),
    [1],
  );
  assert.deepEqual(
    res.onlyOld.map(r => r.issue),
    [2],
  );
  assert.deepEqual(
    res.waiting.map(r => r.issue),
    [3],
  );
  const rep = compareReport(
    res,
    {beats: 3, errors: 0, largestMs: 120000, at: null},
    {fromMs: FROM},
  );
  assert.equal(rep.ok, false);
  assert.match(rep.text, /dispatch list: DIFFERENT/);
  assert.match(rep.text, /only-shadow .* #1 /);
  assert.match(rep.text, /only-old .* #2 /);
  assert.match(rep.text, /\nDIFFERENCES$/);
});

test('heartbeat: the largest gap, the tail gap to now, and the 10-minute limit', () => {
  const beats = [at(30), at(28), at(14), at(12), at(10)].map(a => ({
    at: a,
    status: 'ok',
  }));
  beats.push({at: at(8), status: 'error'});
  const g = heartbeatGaps(beats, {fromMs: FROM, nowMs: NOW});
  assert.equal(g.beats, 6);
  assert.equal(g.errors, 1);
  assert.equal(g.largestMs, 14 * 60000);
  assert.equal(g.at, at(28).replace(/\.\d{3}Z$/, 'Z'));
  const res = {
    match: true,
    matched: [],
    onlyShadow: [],
    onlyOld: [],
    waiting: [],
  };
  const rep = compareReport(res, g, {fromMs: FROM});
  assert.equal(rep.ok, false);
  assert.match(rep.text, /heartbeat: MISSED .* largest gap 14 min/);
  const tail = heartbeatGaps([{at: at(30)}], {fromMs: FROM, nowMs: NOW});
  assert.equal(
    tail.largestMs,
    30 * 60000,
    'a stopped Dispatcher shows as a gap to now',
  );
  const ok = compareReport(
    res,
    heartbeatGaps([{at: at(3)}, {at: at(1)}], {fromMs: FROM, nowMs: NOW}),
    {fromMs: FROM},
  );
  assert.equal(ok.ok, true);
  assert.match(ok.text, /\nMATCH$/);
  assert.equal(
    compareReport(res, heartbeatGaps([], {nowMs: NOW}), {fromMs: FROM}).ok,
    false,
    'no beat is a miss',
  );
});

// --- the install script and the launcher -------------------------------------------------

function installEnv(base, tasks) {
  const env = {
    ...process.env,
    HOME: join(base, 'home'),
    QARIAH_LAUNCH_AGENTS_DIR: join(base, 'agents'),
    QARIAH_DISPATCHER_STATE_DIR: join(base, 'state'),
    QARIAH_DISPATCHER_LOG: join(base, 'logs', 'dispatcher.log'),
    QARIAH_TASKS_TREE: tasks,
  };
  // A worker that the live Dispatcher starts has QARIAH_DISPATCHER_MODE=live in its
  // environment. These tests check the shadow default, so they must not inherit it.
  delete env.QARIAH_DISPATCHER_MODE;
  return env;
}

test('install-dispatcher-shadow.sh: a valid plist every 120 s from the task tree, --uninstall', () =>
  withDir(base => {
    const tasks = join(base, 'tasks');
    mkdirSync(tasks, {recursive: true});
    const env = installEnv(base, tasks);
    const sh = join(SCRIPTS, 'install-dispatcher-shadow.sh');
    for (let i = 0; i < 2; i++) {
      const r = spawnSync('bash', [sh, '--no-load'], {encoding: 'utf8', env});
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
    const plist = join(base, 'agents', 'org.qariah.dispatcher-shadow.plist');
    if (process.platform === 'darwin')
      assert.equal(spawnSync('plutil', ['-lint', plist]).status, 0);
    const text = readFileSync(plist, 'utf8');
    assert.match(text, /<string>org\.qariah\.dispatcher-shadow<\/string>/);
    assert.match(text, /<key>StartInterval<\/key>\s*<integer>120<\/integer>/);
    assert.match(
      text,
      new RegExp(`<key>QARIAH_TASKS_TREE</key>\\s*<string>${tasks}</string>`),
    );
    assert.match(
      text,
      new RegExp(
        `<key>QARIAH_DISPATCHER_STATE_DIR</key>\\s*<string>${join(
          base,
          'state',
        )}</string>`,
      ),
    );
    assert.equal(/@[A-Z_]+@/.test(text), false, 'each field is filled');
    assert.ok(existsSync(join(base, 'state', 'launch.sh')));
    const u = spawnSync('bash', [sh, '--uninstall', '--no-load'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(u.status, 0, u.stderr);
    assert.equal(existsSync(plist), false);
  }));

test('the launcher: one line with no script; else it runs `cycle` in shadow mode and exits 0', () =>
  withDir(base => {
    const tasks = join(base, 'tasks');
    mkdirSync(join(tasks, 'scripts'), {recursive: true});
    const env = {
      ...installEnv(base, tasks),
      QARIAH_DISPATCHER_NODE: process.execPath,
    };
    const launcher = join(SCRIPTS, 'dispatcher-shadow-launch.sh');
    const log = join(base, 'logs', 'dispatcher.log');
    let r = spawnSync('bash', [launcher], {encoding: 'utf8', env});
    assert.equal(r.status, 0);
    assert.match(
      readFileSync(log, 'utf8'),
      /has no scripts\/dispatcher-shadow\.mjs yet/,
    );
    writeFileSync(
      join(tasks, 'scripts', 'dispatcher-shadow.mjs'),
      "console.log('fake ' + process.argv.slice(2).join(' ') + ' shadow=' + process.env.QARIAH_SHADOW);\nprocess.exit(3);\n",
    );
    r = spawnSync('bash', [launcher], {encoding: 'utf8', env});
    assert.equal(r.status, 0, 'the launcher exits 0 when the cycle fails');
    const text = readFileSync(log, 'utf8');
    assert.match(text, /fake cycle shadow=1/);
    assert.match(text, /the cycle exited 3/);
  }));
