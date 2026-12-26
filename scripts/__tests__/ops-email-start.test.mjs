// @ai
//
// The 06:00 start of the daily ops email: the Dispatcher step, the rule "one email for
// each day in Los Angeles", and the workflow that is the backup.
//
// Run:  node --test scripts/__tests__/ops-email-start.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {opsEmailStep} from '../lib/dispatcher-live.mjs';
import {main, todaysRun} from '../ops-email-start.mjs';

const MIN = 60000;
const NOW = Date.parse('2026-12-22T14:00:00Z'); // 06:00 in Los Angeles
const run = (o = {}) => ({
  databaseId: 1,
  displayTitle: 'Daily ops email',
  createdAt: '2026-12-22T14:00:00Z',
  status: 'completed',
  conclusion: 'success',
  ...o,
});

test('todaysRun: a run of today that is not a test and did not fail', () => {
  assert.equal(todaysRun([run()], NOW)?.databaseId, 1);
  assert.ok(todaysRun([run({status: 'queued', conclusion: ''})], NOW));
  assert.equal(todaysRun([], NOW), null);
  assert.equal(
    todaysRun([run({displayTitle: 'Daily ops email (test)'})], NOW),
    null,
  );
  assert.equal(todaysRun([run({conclusion: 'failure'})], NOW), null);
  // 23:59 yesterday in Los Angeles, and today's date in UTC.
  assert.equal(
    todaysRun([run({createdAt: '2026-12-22T07:59:00Z'})], NOW),
    null,
  );
  // The backup cron does not find itself.
  assert.equal(todaysRun([run()], NOW, '1'), null);
});

const call =
  (runs, calls = []) =>
  args => {
    calls.push(args);
    return args[0] === 'run' ? JSON.stringify(runs) : '';
  };
const quiet = {now: () => NOW, env: {}, log: () => undefined};

test('run: starts the real email once', () => {
  const calls = [];
  assert.equal(main(['run'], {...quiet, call: call([], calls)}), 0);
  assert.deepEqual(calls[1].slice(0, 3), [
    'workflow',
    'run',
    'ops-daily-email.yml',
  ]);
  assert.ok(calls[1].includes('--raw-field=test=false'));

  const again = [];
  main(['run'], {...quiet, call: call([run()], again)});
  const shadow = [];
  main(['run'], {
    ...quiet,
    env: {QARIAH_SHADOW: '1'},
    call: call([], shadow),
  });
  assert.equal(again.length, 1);
  assert.equal(shadow.length, 1);
});

test('sent-today: true or false, and exit 1 when GitHub does not answer', () => {
  const out = [];
  const o = {...quiet, log: l => out.push(l)};
  main(['sent-today'], {...o, call: call([run()])});
  main(['sent-today'], {...o, call: call([])});
  assert.deepEqual(out, ['true', 'false']);
  const error = console.error;
  console.error = () => undefined;
  try {
    const fail = () => {
      throw new Error('HTTP 502');
    };
    assert.equal(main(['sent-today'], {...o, call: fail}), 1);
    assert.equal(main(['send'], o), 2);
  } finally {
    console.error = error;
  }
});

test('the Dispatcher step: once a day from 06:00 to noon, and again after a failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ops-email-step-'));
  try {
    const s = {now: NOW - 1, status: 0, runs: 0, asks: 0};
    const deps = {
      now: () => s.now,
      log: () => undefined,
      scriptsDir: '/scripts',
      treeDir: '/tree',
      stateDir: dir,
      run: (_cmd, args) => {
        if (args[0].endsWith('/owner-queue.mjs')) {
          s.asks++;
          return {status: 0, stdout: '#9\n'};
        }
        s.runs++;
        assert.deepEqual(args, ['/scripts/ops-email-start.mjs', 'run']);
        return {status: s.status, stdout: 'x\n'};
      },
    };
    assert.equal(opsEmailStep(deps), 'skip'); // 05:59
    s.now = NOW;
    assert.equal(opsEmailStep(deps), 'ok');
    s.now += 2 * MIN;
    assert.equal(opsEmailStep(deps), 'skip');

    s.now = NOW + 24 * 60 * MIN;
    s.status = 1;
    for (let i = 0; i < 5; i++) {
      opsEmailStep(deps);
      s.now += 2 * MIN;
    }
    // Three tries, then one each 10 minutes, and one owner item.
    assert.equal(s.runs, 4);
    assert.equal(s.asks, 1);
    s.now += 10 * MIN;
    s.status = 0;
    assert.equal(opsEmailStep(deps), 'ok');

    s.now = NOW + 54 * 60 * MIN; // noon of the next day
    assert.equal(opsEmailStep(deps), 'skip');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('the workflow: a test run says so, and the cron asks before it sends', () => {
  const yml = readFileSync(
    new URL('../../.github/workflows/ops-daily-email.yml', import.meta.url),
    'utf8',
  );
  assert.match(yml, /run-name: .*inputs\.test && ' \(test\)'/);
  assert.match(yml, /ops-email-start\.mjs sent-today\) \|\| sent=unknown/);
  assert.match(yml, /actions: read/);
  assert.equal(yml.match(/- cron:/g).length, 1);
});
