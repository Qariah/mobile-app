// @ai
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  SLIM_WEIGHT,
  daysInMonth,
  isSlim,
  jobCount,
  jobsMinutes,
  monthEstimate,
  needsJobs,
  paceLine,
  runMinutes,
  runWeight,
} from '../lib/actions-minutes.mjs';

const run = (o = {}) => ({
  id: 1,
  name: 'Test',
  path: '.github/workflows/test.yml',
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-10T10:00:00Z',
  run_started_at: '2026-12-10T10:00:05Z',
  updated_at: '2026-12-10T10:06:10Z',
  ...o,
});

test('jobCount: counts the two-space keys under jobs:, and stops at the next top-level key', () => {
  const wf = 'on: push\njobs:\n  decide:\n    runs-on: x\n  test:\n    needs: decide\n    uses: ./a.yml\n\n  lint: # note\n    uses: ./b.yml\n';
  assert.equal(jobCount(wf), 3);
  assert.equal(jobCount('on: push\njobs:\n  one:\n    runs-on: x\nenv:\n  A: 1\n'), 1);
  assert.equal(jobCount('on: push\n'), 0);
});

test('isSlim: every runs-on line must name ubuntu-slim', () => {
  assert.equal(isSlim(`jobs:\n  a:\n    runs-on: \${{ fromJSON(vars.X || '"ubuntu-slim"') }}\n`), true);
  assert.equal(isSlim('jobs:\n  a:\n    runs-on: ubuntu-slim\n  b:\n    runs-on: ubuntu-latest\n'), false);
  assert.equal(isSlim('jobs:\n  a:\n    uses: ./x.yml\n'), false);
});

test('runMinutes: rounds a finished run up, and a skipped or open run costs 0', () => {
  assert.equal(runMinutes(run()), 7); // 6 min 5 s
  assert.equal(runMinutes(run({updated_at: '2026-12-10T10:01:05Z'})), 1); // exactly 60 s
  assert.equal(runMinutes(run({conclusion: 'skipped'})), 0);
  assert.equal(runMinutes(run({status: 'in_progress'})), 0);
  assert.equal(runMinutes(run({updated_at: '2026-12-10T10:00:00Z'})), 0);
  assert.equal(runMinutes(run({conclusion: 'startup_failure'})), 0);
  // A run cancelled in a few seconds had no job on a runner.
  assert.equal(runMinutes(run({conclusion: 'cancelled', updated_at: '2026-12-10T10:00:08Z'})), 0);
});

test('needsJobs: a multi-job workflow, or a cancelled run of 10 s or more', () => {
  const multi = new Set(['.github/workflows/main-check.yml']);
  assert.equal(needsJobs(run({path: '.github/workflows/main-check.yml'}), multi), true);
  assert.equal(needsJobs(run({path: '.github/workflows/main-check.yml', conclusion: 'skipped'}), multi), false);
  assert.equal(needsJobs(run({conclusion: 'cancelled'}), multi), true);
  assert.equal(needsJobs(run({conclusion: 'cancelled', updated_at: '2026-12-10T10:00:09Z'}), multi), false);
  assert.equal(needsJobs(run(), multi), false);
});

test('runWeight: a run of a slim workflow weighs 1/3 only from the time it became slim', () => {
  const since = {'.github/workflows/test.yml': '2026-12-14T12:00:00Z'};
  assert.equal(runWeight(run(), since), 1);
  assert.equal(runWeight(run({created_at: '2026-12-14T12:00:00Z'}), since), SLIM_WEIGHT);
  assert.equal(runWeight(run(), {}), 1);
});

test('jobsMinutes: each job rounded up; slim at 1/3; self-hosted and unfinished jobs cost 0', () => {
  const j = (s, e, labels) => ({started_at: s, completed_at: e, labels});
  const m = jobsMinutes([
    j('2026-12-10T10:00:00Z', '2026-12-10T10:00:20Z', ['ubuntu-slim']), // 1/3
    j('2026-12-10T10:00:00Z', '2026-12-10T10:05:01Z', ['ubuntu-latest']), // 6
    j('2026-12-10T10:00:00Z', '2026-12-10T10:30:00Z', ['self-hosted', 'macOS']), // 0
    j('2026-12-10T10:00:00Z', null, ['ubuntu-latest']), // 0
  ]);
  assert.ok(Math.abs(m - (6 + 1 / 3)) < 1e-9);
});

test('daysInMonth', () => {
  assert.equal(daysInMonth('2026-12'), 31);
  assert.equal(daysInMonth('2027-02'), 28);
});

test('monthEstimate: projects the month, uses the jobs of a multi-job run, and says the pace', () => {
  const runs = [
    run({id: 1}), // 7
    run({id: 2, conclusion: 'skipped'}), // 0
    run({id: 3, name: 'Main check', path: '.github/workflows/main-check.yml'}), // jobs: 14
    run({id: 4, name: 'Main check', path: '.github/workflows/main-check.yml'}), // jobs not read
    run({id: 5, conclusion: 'cancelled', updated_at: '2026-12-10T10:00:07Z'}), // no job: 0
  ];
  const e = monthEstimate({
    runs,
    multiJob: new Set(['.github/workflows/main-check.yml']),
    jobsByRun: {3: 14},
    month: '2026-12',
    days: 1,
  });
  assert.equal(e.used, 21);
  assert.equal(e.projected, 21 * 31);
  assert.equal(e.pace, 'under');
  assert.equal(e.missingJobs, 1);
  assert.deepEqual(e.byWorkflow, {Test: 7, 'Main check': 14});
  const over = monthEstimate({runs: [run({updated_at: '2026-12-10T11:45:00Z'})], month: '2026-12', days: 1});
  assert.equal(over.pace, 'over'); // 105 a day = 3,255 a month
  assert.equal(monthEstimate({runs: [], month: '2026-12', days: 0}).pace, 'unknown');
});

test('paceLine: one line for the retro, with the source', () => {
  const e = monthEstimate({runs: [run()], month: '2026-12', days: 13});
  assert.equal(
    paceLine(e),
    'actions-minutes month=2026-12 days=13/31 used=7 projected=17 plan=3000 pace=under source=runs-estimate',
  );
});
