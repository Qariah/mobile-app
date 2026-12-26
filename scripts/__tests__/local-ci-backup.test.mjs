#!/usr/bin/env node
// @ai
//
// scripts/__tests__/local-ci-backup.test.mjs — the local CI backup for a billing stop
// (owner, 2026-12-21: "Make local ci a perm backup").
// Run:  node --test scripts/__tests__/local-ci-backup.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  BILLING_RE,
  COVERED,
  checkRunId,
  hasLocalCi,
  withLocalCi,
} from '../lib/local-ci-backup.mjs';
import {readPolicy} from '../lib/auto-sprint-policy.mjs';
import {attestReasons} from '../ci-local.mjs';
import {
  GH_MAX_BUFFER,
  classifyCheck,
  judgePr,
  readAnnotation,
} from '../local-pr-checks.mjs';
import {checksVerdict} from '../loop-lane-merge.mjs';
import {readPr} from '../records-pr-merge.mjs';

// The annotation of run 50984721732, 2026-12-22.
const STOP =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";
const policy = {
  adopt: {
    requiredWorkflows: ['Qariah checks', 'PR contract'],
    advisoryWorkflows: ['Claude Code Review'],
  },
};
const run = (workflowName, conclusion = 'FAILURE', id = 1) => ({
  __typename: 'CheckRun',
  workflowName,
  name: `${workflowName} job`,
  conclusion,
  detailsUrl: `https://github.com/o/r/actions/runs/${id}/job/${id}0`,
});
const status = {
  __typename: 'StatusContext',
  context: 'local-ci',
  state: 'SUCCESS',
};
const pr = rollup => ({
  number: 1900,
  headRefOid: 'abc',
  headRefName: 'qariah/x',
  baseRefName: 'qariah-main',
  mergeable: 'MERGEABLE',
  statusCheckRollup: rollup,
});
const blocked = [
  run('Qariah checks'),
  run('PR contract'),
  run('URL Leak Guard'),
];
const judge = (rollup, annotationOf = () => STOP) =>
  judgePr(pr(withLocalCi(rollup, annotationOf)), policy);

describe('the local-ci status stands in for a check that a billing stop ended', () => {
  it('all gates blocked, with the status: green, and it says why', () => {
    const j = judge([...blocked, status]);
    assert.equal(j.green, true);
    assert.deepEqual(
      j.checks.map(c => c.verdict),
      ['local-ci', 'local-ci', 'local-ci', 'ok'],
    );
  });

  it('all gates blocked, no status: not green, and the reason has the command', () => {
    const j = judge(blocked);
    assert.equal(j.green, false);
    assert.equal(j.reasons.length, 3);
    for (const r of j.reasons)
      assert.match(r, /did not start .*ci-local\.mjs --attest/);
  });

  it('a real failure stays a failure, also with the status', () => {
    const j = judge([...blocked, status], c =>
      c.workflowName === 'Qariah checks'
        ? 'Process completed with exit 1.'
        : STOP,
    );
    assert.equal(j.green, false);
    assert.deepEqual(j.reasons, ['Qariah checks / Qariah checks job: failed']);
  });

  it('an annotation that cannot be read is a failure', () => {
    assert.equal(judge([...blocked, status], () => '').green, false);
  });

  it('a workflow that local CI does not run is not covered', () => {
    const j = judge([...blocked, run('Simulator builds'), status]);
    assert.equal(j.green, false);
    assert.match(j.reasons[0], /does not cover this workflow/);
  });

  it('only a successful status counts, and a check run with that name does not', () => {
    assert.equal(hasLocalCi([{...status, state: 'PENDING'}]), false);
    assert.equal(hasLocalCi([{...status, state: 'FAILURE'}]), false);
    assert.equal(
      hasLocalCi([
        {workflowName: 'X', name: 'local-ci', conclusion: 'SUCCESS'},
      ]),
      false,
    );
  });

  it('the status alone does not stand in for a gate with no run', () => {
    const j = judge([status]);
    assert.equal(j.green, false);
    assert.match(j.reasons[0], /no check run/);
  });

  it('the message pattern does not match another failure', () => {
    assert.match(STOP, BILLING_RE);
    assert.doesNotMatch(
      'The job was not started because it was cancelled',
      BILLING_RE,
    );
  });

  it('covers each required workflow of the policy', () => {
    for (const wf of readPolicy().adopt.requiredWorkflows)
      assert.ok(COVERED.has(wf), `${wf} is required and not covered`);
  });
});

describe('the merge scripts', () => {
  it('loop-lane-merge: merge with the status, wait without it', () => {
    const verdict = rollup => {
      const r = withLocalCi(rollup, () => STOP);
      return checksVerdict(
        judgePr(pr(r), policy),
        r,
        policy.adopt.requiredWorkflows,
      ).verdict;
    };
    assert.equal(verdict([...blocked, status]), 'merge');
    assert.equal(verdict(blocked), 'wait');
  });

  it('records-pr-merge: reads the annotation and the status from REST', () => {
    const paths = [];
    const suite = {id: 7};
    const api = path => {
      paths.push(path);
      if (path.endsWith('/annotations')) return [{message: STOP}];
      if (path.endsWith('/check-runs'))
        return {
          total_count: 1,
          check_runs: [
            {
              id: 55,
              name: 'pr-contract',
              status: 'completed',
              conclusion: 'failure',
              check_suite: suite,
            },
          ],
        };
      if (path.endsWith('/actions/runs'))
        return {
          total_count: 1,
          workflow_runs: [{id: 9, check_suite_id: 7, name: 'PR contract'}],
        };
      if (path.endsWith('/status'))
        return {statuses: [{context: 'local-ci', state: 'success'}]};
      if (path.endsWith('/files')) return [];
      return {number: 1, head: {sha: 'abc'}};
    };
    const {rollup} = readPr(1, {api});
    assert.equal(rollup[0].conclusion, 'SUCCESS');
    assert.equal(rollup[0].localCi, true);
    assert.ok(paths.some(p => p.endsWith('/check-runs/55/annotations')));
  });

  it('readAnnotation: a read error gives no text', () => {
    assert.equal(checkRunId(run('X', 'FAILURE', 4)), '40');
    const boom = () => {
      throw new Error('HTTP 500');
    };
    assert.equal(readAnnotation(run('X'), boom), '');
    assert.equal(readAnnotation({name: 'X'}, boom), '');
  });

  it('a blocked advisory check stays advisory', () => {
    assert.equal(
      classifyCheck(
        {...run('Claude Code Review'), billing: true},
        new Set(policy.adopt.advisoryWorkflows),
      ).verdict,
      'advisory-fail',
    );
  });

  it('reads the file list of a large sync PR (#1744)', () => {
    assert.ok(GH_MAX_BUFFER >= 64 * 1024 * 1024);
  });
});

describe('ci-local --attest', () => {
  const ok = {
    head: 'abc',
    dirty: '',
    pr: {number: 1, headRefOid: 'abc', state: 'OPEN'},
  };
  it('needs a clean checkout of the pushed head of an open PR, and every gate', () => {
    assert.deepEqual(attestReasons(ok), []);
    assert.match(
      attestReasons({...ok, dirty: ' M a.ts'})[0],
      /not in the commit/,
    );
    assert.match(attestReasons({...ok, pr: null})[0], /no open PR/);
    assert.match(
      attestReasons({...ok, pr: {...ok.pr, state: 'MERGED'}})[0],
      /no open PR/,
    );
    assert.match(attestReasons({...ok, head: 'def'})[0], /push first/);
    assert.match(attestReasons({...ok, only: ['Jest']})[0], /--only/);
  });
});
