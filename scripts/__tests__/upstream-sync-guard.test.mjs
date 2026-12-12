#!/usr/bin/env node
// @ai
//
// scripts/__tests__/upstream-sync-guard.test.mjs — node:test suite for
// scripts/lib/upstream-sync-guard.mjs (the guard of .github/workflows/upstream-sync.yml).
// Run:  node --test scripts/__tests__/upstream-sync-guard.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  STALE_DAYS,
  classifySyncPr,
  decideRun,
  isSyncIssue,
  isSyncPr,
  renderDecision,
  staleCloseComment,
} from '../lib/upstream-sync-guard.mjs';

const NOW = '2026-12-14T16:00:00Z';
const syncPr = (number, extra = {}) => ({
  number,
  title: 'chore: upstream-sync 2026-12-07',
  head: {ref: 'chore/upstream-sync-2026-12-07-abc1234'},
  labels: [{name: 'upstream-sync'}],
  created_at: '2026-12-10T16:00:00Z',
  html_url: `https://github.com/o/r/pull/${number}`,
  ...extra,
});

describe('isSyncPr / isSyncIssue', () => {
  it('matches the title, the branch pattern or the label', () => {
    assert.equal(isSyncPr({title: 'chore: upstream-sync 2026-11-25'}), true);
    assert.equal(
      isSyncPr({title: 'x', head: {ref: 'chore/upstream-sync-2026-11-25-29f387a4c'}}),
      true,
    );
    assert.equal(isSyncPr({title: 'x', labels: [{name: 'upstream-sync'}]}), true);
  });
  it('does not match another PR', () => {
    assert.equal(
      isSyncPr({title: 'chore: weekly sync guard', head: {ref: 'chore/weekly-sync-stale-pr'}}),
      false,
    );
    assert.equal(isSyncPr(null), false);
  });
  it('matches only a conflict issue, not a PR from the issues API', () => {
    assert.equal(isSyncIssue({title: 'upstream-sync needed: conflicts (2026-12-11)'}), true);
    assert.equal(isSyncIssue({title: 'upstream-sync needed: x', pull_request: {}}), false);
    assert.equal(isSyncIssue({title: 'other'}), false);
  });
});

describe('classifySyncPr', () => {
  it('is stale when it conflicts with qariah-main, even when it is new', () => {
    const c = classifySyncPr({
      pr: syncPr(1),
      headCommitDate: '2026-12-14T10:00:00Z',
      mergeableState: 'dirty',
      now: NOW,
    });
    assert.equal(c.state, 'stale');
    assert.match(c.reason, /conflicts/);
  });
  it(`is stale after ${STALE_DAYS} days with no new commit`, () => {
    const c = classifySyncPr({
      pr: syncPr(2, {created_at: '2026-12-01T00:00:00Z'}),
      headCommitDate: '2026-12-07T15:00:00Z',
      mergeableState: 'clean',
      now: NOW,
    });
    assert.equal(c.state, 'stale');
    assert.equal(c.ageDays, 7);
  });
  it('is fresh with a commit in the last 7 days', () => {
    const c = classifySyncPr({
      pr: syncPr(3),
      headCommitDate: '2026-12-12T00:00:00Z',
      mergeableState: 'blocked',
      now: NOW,
    });
    assert.equal(c.state, 'fresh');
  });
  it('takes the open date when it is later than the head commit', () => {
    const c = classifySyncPr({
      pr: syncPr(4, {created_at: '2026-12-13T00:00:00Z'}),
      headCommitDate: '2026-11-19T06:07:34Z',
      mergeableState: 'unknown',
      now: NOW,
    });
    assert.equal(c.state, 'fresh');
  });
  it('is held, never stale, with the label needs-decision', () => {
    const c = classifySyncPr({
      pr: syncPr(5, {
        labels: [{name: 'upstream-sync'}, {name: 'needs-decision'}],
        created_at: '2026-10-01T00:00:00Z',
      }),
      headCommitDate: '2026-10-01T00:00:00Z',
      mergeableState: 'dirty',
      now: NOW,
    });
    assert.equal(c.state, 'held');
  });
  it('stays when the age is not known and the PR does not conflict', () => {
    const c = classifySyncPr({pr: {number: 6, title: 'chore: upstream-sync x'}, now: NOW});
    assert.equal(c.state, 'fresh');
    assert.equal(c.ageDays, null);
  });
  it('finds PR #1122 stale as it was at the skipped run of 2026-12-08', () => {
    const c = classifySyncPr({
      pr: syncPr(1122, {created_at: '2026-11-25T01:30:00Z'}),
      headCommitDate: '2026-11-19T06:07:34Z',
      mergeableState: 'dirty',
      now: '2026-12-08T04:49:01Z',
    });
    assert.equal(c.state, 'stale');
  });
});

describe('decideRun', () => {
  it('proceeds and lists a stale PR to close (the #1122 case)', () => {
    const d = decideRun({prs: [{pr: syncPr(1122), mergeableState: 'dirty'}], issues: [], now: NOW});
    assert.equal(d.proceed, true);
    assert.deepEqual(
      d.stale.map(s => s.number),
      [1122],
    );
    assert.equal(d.blocking.length, 0);
    assert.match(renderDecision(d), /stale: #1122/);
  });
  it('skips when a fresh sync PR is open', () => {
    const d = decideRun({
      prs: [{pr: syncPr(7), headCommitDate: '2026-12-13T00:00:00Z', mergeableState: 'clean'}],
      now: NOW,
    });
    assert.equal(d.proceed, false);
    assert.equal(d.blocking[0].kind, 'pr-fresh');
    assert.match(renderDecision(d), /skipping this run/);
  });
  it('skips when a held sync PR is open', () => {
    const pr = syncPr(8, {labels: [{name: 'needs-decision'}]});
    const d = decideRun({prs: [{pr, mergeableState: 'dirty'}], now: NOW});
    assert.equal(d.proceed, false);
    assert.equal(d.blocking[0].kind, 'pr-held');
  });
  it('skips when a conflict issue is open, as before', () => {
    const d = decideRun({
      prs: [],
      issues: [{number: 1561, title: 'upstream-sync needed: conflicts (2026-12-11)'}],
      now: NOW,
    });
    assert.equal(d.proceed, false);
    assert.equal(d.blocking[0].kind, 'issue');
  });
  it('proceeds when nothing is open', () => {
    assert.deepEqual(decideRun({prs: [], issues: [], now: NOW}), {
      proceed: true,
      stale: [],
      blocking: [],
    });
  });
  it('ignores a PR that is not a sync PR', () => {
    const d = decideRun({
      prs: [{pr: {number: 9, title: 'feat: x', head: {ref: 'feat/x'}}, mergeableState: 'dirty'}],
      now: NOW,
    });
    assert.equal(d.proceed, true);
    assert.equal(d.stale.length, 0);
  });
});

describe('staleCloseComment', () => {
  it('names the new PR on a clean run', () => {
    const body = staleCloseComment({
      reason: 'it conflicts with qariah-main',
      result: 'clean',
      newNumber: 1600,
      newUrl: 'https://github.com/o/r/pull/1600',
      upHead: 'e7495f2ed',
      date: '2026-12-14',
    });
    assert.match(body, /stale \(it conflicts with qariah-main\)/);
    assert.match(body, /#1600 https:\/\/github.com\/o\/r\/pull\/1600/);
    assert.match(body, /The branch stays/);
  });
  it('names the conflict issue on a conflict run', () => {
    assert.match(
      staleCloseComment({reason: 'r', result: 'conflict', newNumber: 1561}),
      /filed issue #1561/,
    );
  });
  it('says nothing is left on a no-op run', () => {
    assert.match(staleCloseComment({reason: 'r', result: 'noop'}), /nothing to absorb/);
  });
  it('refuses a failed run, or a clean or conflict run with no new number', () => {
    assert.throws(() => staleCloseComment({reason: 'r', result: ''}), /no close/);
    assert.throws(() => staleCloseComment({reason: 'r', result: 'clean'}), /needs the number/);
    assert.throws(() => staleCloseComment({reason: 'r', result: 'conflict'}), /needs the number/);
  });
});

describe('the workflow uses the guard', () => {
  const yml = readFileSync(
    new URL('../../.github/workflows/upstream-sync.yml', import.meta.url),
    'utf8',
  );
  it('imports the lib in the guard step and in the close step', () => {
    assert.ok((yml.match(/scripts\/lib\/upstream-sync-guard\.mjs/g) || []).length >= 2);
    assert.match(yml, /decideRun\(/);
    assert.match(yml, /staleCloseComment\(/);
  });
  it('closes a stale PR only after a result that names what replaces it', () => {
    assert.match(yml, /steps\.guard\.outputs\.stale != '\[\]'/);
    assert.match(
      yml,
      /contains\(fromJSON\('\["clean","conflict","noop"\]'\), steps\.merge\.outputs\.result\)/,
    );
  });
  it('exposes the number of the new PR and of the new issue', () => {
    assert.match(yml, /id: open_pr/);
    assert.match(yml, /id: open_issue/);
    assert.match(yml, /core\.setOutput\('number'/);
  });
  it('gives the new branch a suffix when the dated branch already exists', () => {
    assert.match(yml, /git ls-remote --exit-code --heads origin "\$BRANCH"/);
  });
});
