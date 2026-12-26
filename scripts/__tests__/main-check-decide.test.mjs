#!/usr/bin/env node
// @ai
//
// scripts/__tests__/main-check-decide.test.mjs
// Run:  node --test scripts/__tests__/main-check-decide.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  DECIDE_JOB,
  FULL_RUN_DAYS,
  NIGHTLY_TIER1_FROM,
  dayBefore,
  decide,
  nightlyTag,
  tested,
} from '../main-check-decide.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const run = (
  id,
  sha,
  conclusion,
  {status = 'completed', tested = true, created_at} = {},
) => ({
  id,
  head_sha: sha,
  status,
  conclusion,
  tested,
  created_at,
  html_url: `https://github.com/o/r/actions/runs/${id}`,
});

describe('main-check decide', () => {
  it('always checks on a manual run', () => {
    const d = decide({
      event: 'workflow_dispatch',
      sha: HEAD,
      runId: 9,
      runs: [run(8, HEAD, 'success')],
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
  });

  it('checks when no earlier run exists', () => {
    const d = decide({event: 'schedule', sha: HEAD, runId: 9, runs: []});
    assert.deepEqual([d.run, d.fail], [true, false]);
  });

  it('checks when the head changed since the last tested run', () => {
    const d = decide({
      event: 'schedule',
      sha: HEAD,
      runId: 9,
      runs: [run(8, OLD, 'success')],
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
  });

  it('passes without a check when the head passed before', () => {
    const d = decide({
      event: 'schedule',
      sha: HEAD,
      runId: 9,
      runs: [run(8, HEAD, 'success'), run(7, OLD, 'failure')],
    });
    assert.deepEqual([d.run, d.fail], [false, false]);
  });

  it('fails again without a check when the head failed before', () => {
    const d = decide({
      event: 'schedule',
      sha: HEAD,
      runId: 9,
      runs: [run(8, HEAD, 'failure')],
    });
    assert.deepEqual([d.run, d.fail], [false, true]);
    assert.match(d.note, /actions\/runs\/8/);
  });

  it('ignores this run and cancelled runs', () => {
    const d = decide({
      event: 'schedule',
      sha: HEAD,
      runId: 9,
      runs: [
        run(9, HEAD, 'success'),
        run(8, HEAD, 'cancelled'),
        run(7, OLD, 'success'),
      ],
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
  });

  it('ignores a run that tested nothing (GitHub did not start the jobs)', () => {
    const d = decide({
      event: 'schedule',
      sha: HEAD,
      runId: 9,
      runs: [run(8, HEAD, 'failure', {tested: false})],
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
  });

  it('looks past a repeated failure to the run that tested', () => {
    const d = decide({
      event: 'schedule',
      sha: HEAD,
      runId: 9,
      runs: [run(8, HEAD, 'failure', {tested: false}), run(7, HEAD, 'failure')],
    });
    assert.deepEqual([d.run, d.fail], [false, true]);
    assert.match(d.note, /actions\/runs\/7/);
  });
});

// #1843 (owner, 2026-12-19, on #1827): the nightly build runs Tier 1 on the commit that it
// builds, and only a green build gets a train-green/<date> tag. Main check does not run the
// full suite a second time on that work.
describe('main-check decide with the nightly build', () => {
  const NOW = Date.parse('2026-12-24T15:05:00Z');
  const daysAgo = d => new Date(NOW - d * 86_400_000).toISOString();
  const TAG = 'c'.repeat(40);
  const lastNight = {
    tag: 'train-green/2026-12-23',
    sha: TAG,
    date: '2026-12-23',
  };
  const base = {event: 'schedule', sha: HEAD, runId: 9, now: NOW};

  it('passes with no check when the head is the commit of the newest green tag', () => {
    const d = decide({
      ...base,
      sha: TAG,
      runs: [run(8, OLD, 'failure', {created_at: daysAgo(2)})],
      train: lastNight,
    });
    assert.deepEqual([d.run, d.fail], [false, false]);
    assert.match(d.note, /train-green\/2026-12-23 ran Tier 1 .* exact commit/);
  });

  it('passes with no check when the nightly build was green last night', () => {
    const d = decide({
      ...base,
      runs: [run(8, OLD, 'success', {created_at: daysAgo(3)})],
      train: lastNight,
    });
    assert.deepEqual([d.run, d.fail], [false, false]);
    assert.match(d.note, /next nightly build runs it on the newer commits/);
    // A tag of today counts too (a run that GitHub started late).
    const today = {
      ...lastNight,
      tag: 'train-green/2026-12-24',
      date: '2026-12-24',
    };
    assert.equal(
      decide({
        ...base,
        runs: [run(8, OLD, 'success', {created_at: daysAgo(1)})],
        train: today,
      }).run,
      false,
    );
  });

  it('checks when the last green nightly build is older than last night', () => {
    const old = {
      ...lastNight,
      tag: 'train-green/2026-12-22',
      date: '2026-12-22',
    };
    const d = decide({
      ...base,
      runs: [run(8, OLD, 'success', {created_at: daysAgo(1)})],
      train: old,
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
    assert.match(
      d.note,
      /the last green nightly build is train-green\/2026-12-22, before last night/,
    );
    const none = decide({
      ...base,
      runs: [run(8, OLD, 'success', {created_at: daysAgo(1)})],
      train: null,
    });
    assert.equal(none.run, true);
    assert.match(
      none.note,
      /no green nightly build with Tier 1 since 2026-12-22/,
    );
  });

  it('checks again while the last full run failed, also after a green night', () => {
    const d = decide({
      ...base,
      runs: [run(8, OLD, 'failure', {created_at: daysAgo(1)})],
      train: lastNight,
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
  });

  it(`runs the weekly full run when the last full run is ${FULL_RUN_DAYS} days old`, () => {
    const d = decide({
      ...base,
      runs: [run(8, OLD, 'success', {created_at: daysAgo(FULL_RUN_DAYS)})],
      train: lastNight,
    });
    assert.deepEqual([d.run, d.fail], [true, false]);
    assert.match(d.note, /weekly full run/);
  });

  it('still repeats the result of a tested run on the same head first', () => {
    const d = decide({
      ...base,
      sha: TAG,
      runs: [run(8, TAG, 'failure', {created_at: daysAgo(1)})],
      train: lastNight,
    });
    assert.deepEqual([d.run, d.fail], [false, true]);
  });

  it('always checks on a manual run', () => {
    const d = decide({
      ...base,
      event: 'workflow_dispatch',
      sha: TAG,
      runs: [],
      train: lastNight,
    });
    assert.equal(d.run, true);
  });

  it('dayBefore crosses a month', () => {
    assert.equal(dayBefore('2027-01-01'), '2026-12-31');
  });
});

describe('main-check nightlyTag', () => {
  const ref = (name, sha) => ({
    ref: `refs/tags/${name}`,
    object: {sha, type: 'commit'},
  });
  it('takes the newest train-green tag from NIGHTLY_TIER1_FROM on; a later run of a day is newer', () => {
    assert.equal(NIGHTLY_TIER1_FROM, '2026-12-22');
    const t = nightlyTag([
      ref('train-green/2026-12-18', '1'.repeat(40)),
      ref('train-green/2026-12-23', '2'.repeat(40)),
      ref('train-green/2026-12-23-2', '3'.repeat(40)),
      ref('train-greenish/2026-12-30', '4'.repeat(40)),
    ]);
    assert.deepEqual(t, {
      tag: 'train-green/2026-12-23-2',
      sha: '3'.repeat(40),
      date: '2026-12-23',
    });
  });

  it('is null when every tag is older than the first nightly build with Tier 1', () => {
    assert.equal(
      nightlyTag([ref('train-green/2026-12-18', '1'.repeat(40))]),
      null,
    );
    assert.equal(nightlyTag([]), null);
    assert.equal(nightlyTag(undefined), null);
  });
});

describe('main-check tested', () => {
  it('is false when only the decide job ran', () => {
    assert.equal(
      tested([
        {name: DECIDE_JOB, conclusion: 'failure'},
        {name: 'test', conclusion: 'skipped'},
        {name: 'lint', conclusion: 'skipped'},
      ]),
      false,
    );
  });

  it('is true when a test job passed or failed', () => {
    assert.equal(
      tested([
        {name: DECIDE_JOB, conclusion: 'success'},
        {name: 'test / Jest', conclusion: 'failure'},
      ]),
      true,
    );
  });

  it('is false for no jobs', () => {
    assert.equal(tested(undefined), false);
  });
});
