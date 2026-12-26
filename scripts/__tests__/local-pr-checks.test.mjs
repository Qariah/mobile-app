#!/usr/bin/env node
// @ai
//
// scripts/__tests__/local-pr-checks.test.mjs
// Run:  node --test scripts/__tests__/local-pr-checks.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  changedPaths,
  classifyCheck,
  globToRegExp,
  ignoredByPaths,
  judgePr,
  newestChecks,
  parseWorkflowFilters,
  readPathsIgnore,
} from '../local-pr-checks.mjs';
import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const ADVISORY = new Set(['Claude Code Review', 'EAS Update Preview']);
const policy = {adopt: {advisoryWorkflows: [...ADVISORY]}};
const gate = {
  workflowName: 'Branding Conformance',
  name: 'No hardcoded Bayaan brand strings',
};

describe('classifyCheck', () => {
  it('passes success and skipped', () => {
    assert.equal(
      classifyCheck({...gate, conclusion: 'SUCCESS'}, ADVISORY).verdict,
      'ok',
    );
    assert.equal(
      classifyCheck({...gate, conclusion: 'SKIPPED'}, ADVISORY).verdict,
      'ok',
    );
  });
  it('marks a failed gate as fail', () => {
    assert.equal(
      classifyCheck({...gate, conclusion: 'FAILURE'}, ADVISORY).verdict,
      'fail',
    );
  });
  it('marks a failed advisory workflow as advisory-fail', () => {
    const c = {
      workflowName: 'Claude Code Review',
      name: 'claude-review',
      conclusion: 'FAILURE',
    };
    assert.equal(classifyCheck(c, ADVISORY).verdict, 'advisory-fail');
  });
  it('treats a running check as pending', () => {
    assert.equal(
      classifyCheck(
        {...gate, conclusion: null, status: 'IN_PROGRESS'},
        ADVISORY,
      ).verdict,
      'pending',
    );
  });
});

describe('judgePr', () => {
  const pr = (mergeable, rollup) => ({
    number: 1,
    headRefOid: 'abcdef012345',
    headRefName: 'qariah/fix-x',
    mergeable,
    statusCheckRollup: rollup,
  });
  it('green when mergeable and every gate passes', () => {
    assert.equal(
      judgePr(pr('MERGEABLE', [{...gate, conclusion: 'SUCCESS'}]), policy)
        .green,
      true,
    );
  });
  it('an advisory failure does not block', () => {
    const r = judgePr(
      pr('MERGEABLE', [
        {...gate, conclusion: 'SUCCESS'},
        {workflowName: 'Claude Code Review', name: 'r', conclusion: 'FAILURE'},
      ]),
      policy,
    );
    assert.equal(r.green, true);
  });
  it('a gate failure, a running check or a conflict blocks', () => {
    assert.equal(
      judgePr(pr('MERGEABLE', [{...gate, conclusion: 'FAILURE'}]), policy)
        .green,
      false,
    );
    assert.equal(
      judgePr(pr('MERGEABLE', [{...gate, conclusion: null}]), policy).green,
      false,
    );
    assert.deepEqual(judgePr(pr('CONFLICTING', []), policy).reasons, [
      'mergeable=CONFLICTING',
    ]);
  });
  it('a required gate with no check run blocks', () => {
    const strict = {
      adopt: {
        advisoryWorkflows: [...ADVISORY],
        requiredWorkflows: ['Branding Conformance', 'Test'],
      },
    };
    const r = judgePr(
      pr('MERGEABLE', [{...gate, conclusion: 'SUCCESS'}]),
      strict,
    );
    assert.equal(r.green, false);
    assert.deepEqual(r.reasons, [
      'Test: no check run (the gate did not start)',
    ]);
    assert.equal(judgePr(pr('MERGEABLE', []), strict).green, false);
  });
  it('a PR into a release branch is not held to the required gates', () => {
    const strict = {
      adopt: {
        advisoryWorkflows: [...ADVISORY],
        requiredWorkflows: ['Branding Conformance', 'Test'],
      },
    };
    const r = judgePr(
      {...pr('MERGEABLE', []), baseRefName: 'release/3.2.0-pre-sdk56'},
      strict,
    );
    assert.equal(r.green, true);
  });
});

// @ai A gate that paths-ignore skips for every changed file is not required (#1255).
describe('judgePr and paths-ignore', () => {
  const DOCS = ['planning/**', '**/*.md', 'docs/**/*.html'];
  const pathsIgnore = {
    'Lint & Typecheck': DOCS,
    Test: DOCS,
    'Qariah checks': DOCS,
  };
  const gates = {
    adopt: {
      advisoryWorkflows: [...ADVISORY],
      requiredWorkflows: [
        'Lint & Typecheck',
        'Test',
        'Qariah checks',
        'PR contract',
      ],
    },
  };
  const contract = {
    workflowName: 'PR contract',
    name: 'pr-contract',
    conclusion: 'SUCCESS',
  };
  const pr = (files, rollup) => ({
    number: 1209,
    headRefOid: 'abcdef012345',
    headRefName: 'digest/2026-11-27',
    baseRefName: 'qariah-main',
    mergeable: 'MERGEABLE',
    statusCheckRollup: rollup,
    files,
    changedFiles: files.length,
  });

  it('a digest-only PR does not need the three ignored gates', () => {
    const r = judgePr(
      pr(['planning/digests/2026-11-27.md'], [contract]),
      gates,
      {
        pathsIgnore,
      },
    );
    assert.equal(r.green, true, JSON.stringify(r.reasons));
    assert.deepEqual(r.notRequired, [
      'Lint & Typecheck',
      'Test',
      'Qariah checks',
    ]);
  });
  it('a digest-only PR still needs the PR contract', () => {
    const r = judgePr(pr(['planning/digests/2026-11-27.md'], []), gates, {
      pathsIgnore,
    });
    assert.equal(r.green, false);
    assert.deepEqual(r.reasons, [
      'PR contract: no check run (the gate did not start)',
    ]);
  });
  it('a mixed PR needs every gate', () => {
    const r = judgePr(
      pr(['planning/digests/2026-11-27.md', 'scripts/digest.mjs'], [contract]),
      gates,
      {pathsIgnore},
    );
    assert.equal(r.green, false);
    assert.deepEqual(r.notRequired, []);
    assert.deepEqual(r.reasons, [
      'Lint & Typecheck: no check run (the gate did not start)',
      'Test: no check run (the gate did not start)',
      'Qariah checks: no check run (the gate did not start)',
    ]);
  });
  it('a docs-only PR whose gate ran and failed is not green', () => {
    const r = judgePr(
      pr(
        ['docs/operations/x.md'],
        [contract, {workflowName: 'Test', name: 'Jest', conclusion: 'FAILURE'}],
      ),
      gates,
      {pathsIgnore},
    );
    assert.equal(r.green, false);
    assert.deepEqual(r.reasons, ['Test / Jest: failed']);
  });
  it('an incomplete file list exempts nothing', () => {
    const r = judgePr(
      {...pr(['planning/digests/2026-11-27.md'], [contract]), changedFiles: 2},
      gates,
      {pathsIgnore},
    );
    assert.equal(r.green, false);
    assert.equal(r.notRequired.length, 0);
  });
  it('a PR with no file list keeps every gate required', () => {
    const noFiles = pr([], [contract]);
    delete noFiles.files;
    const r = judgePr(noFiles, gates, {pathsIgnore});
    assert.equal(r.green, false);
    assert.equal(r.reasons.length, 3);
  });
});

describe('globToRegExp and ignoredByPaths', () => {
  it('matches GitHub filter patterns', () => {
    assert.ok(globToRegExp('**/*.md').test('README.md'));
    assert.ok(globToRegExp('**/*.md').test('a/b/c.md'));
    assert.ok(globToRegExp('planning/**').test('planning/digests/x.md'));
    assert.ok(!globToRegExp('planning/**').test('scripts/planning.mjs'));
    assert.ok(globToRegExp('docs/**/*.html').test('docs/operations/x.html'));
    assert.ok(!globToRegExp('docs/*.html').test('docs/a/x.html'));
    assert.ok(!globToRegExp('**/*.md').test('a.mdx'));
  });
  it('gives up on a pattern it cannot read', () => {
    assert.equal(globToRegExp('!planning/keep.md'), null);
    assert.equal(ignoredByPaths(['a.md'], ['**/*.md', '{a,b}'], 1), false);
  });
});

describe('readPathsIgnore', () => {
  it('reads the docs-only gate from the workflow files, not PR contract', () => {
    const m = readPathsIgnore();
    assert.ok(
      m['Qariah checks']?.includes('planning/**'),
      JSON.stringify(m['Qariah checks']),
    );
    assert.equal(m['PR contract'], undefined);
    // #1843: Test and Lint & Typecheck do not run on a pull request any more.
    assert.equal(m['Lint & Typecheck'], undefined);
    assert.equal(m.Test, undefined);
  });
});

// @ai The review finding of #1271: a rename into planning/ must keep its old path.
describe('changedPaths', () => {
  it('keeps the old path of a renamed file', () => {
    const files = [
      {filename: 'planning/x.md', previous_filename: 'services/x.ts'},
      {filename: 'planning/digests/2026-11-29.md'},
    ];
    assert.deepEqual(changedPaths(files, 2), [
      'planning/x.md',
      'services/x.ts',
      'planning/digests/2026-11-29.md',
    ]);
  });

  it('gives [] for an incomplete list, so no gate is exempt', () => {
    assert.deepEqual(changedPaths([{filename: 'planning/x.md'}], 2), []);
    assert.deepEqual(changedPaths(undefined, 1), []);
  });

  it('a rename from code into planning/ keeps the gates required', () => {
    const pr = {
      number: 9,
      headRefOid: 'abc',
      headRefName: 'b',
      baseRefName: 'qariah-main',
      mergeable: 'MERGEABLE',
      statusCheckRollup: [],
      files: changedPaths(
        [{filename: 'planning/x.md', previous_filename: 'services/x.ts'}],
        1,
      ),
    };
    const r = judgePr(
      pr,
      {adopt: {requiredWorkflows: ['Test']}},
      {pathsIgnore: {Test: ['planning/**', '**/*.md']}},
    );
    assert.equal(r.green, false);
    assert.deepEqual(r.notRequired, []);
  });
});

// @ai Fix 1 of the 2026-11-30 pipeline proposal: only the newest run of each check counts.
describe('newestChecks', () => {
  const run = (wf, name, conclusion, runId, jobId, startedAt) => ({
    workflowName: wf,
    name,
    status: 'COMPLETED',
    conclusion,
    startedAt,
    detailsUrl: `https://github.com/o/r/actions/runs/${runId}/job/${jobId}`,
  });
  // The rollup of #1268 on 2026-11-30: two CANCELLED pr-contract runs, then two that passed.
  const rollup1268 = [
    run(
      'PR contract',
      'pr-contract',
      'CANCELLED',
      101,
      9001,
      '2026-11-28T18:25:35Z',
    ),
    run(
      'PR contract',
      'pr-contract',
      'CANCELLED',
      102,
      9002,
      '2026-11-28T18:25:47Z',
    ),
    run('Test', 'Jest', 'SKIPPED', 100, 9010, '2026-11-28T18:24:44Z'),
    run(
      'PR contract',
      'pr-contract',
      'SUCCESS',
      99,
      8999,
      '2026-11-28T18:24:45Z',
    ),
    run(
      'PR contract',
      'pr-contract',
      'SUCCESS',
      103,
      9003,
      '2026-11-28T18:25:50Z',
    ),
    run('Test', 'Jest', 'SUCCESS', 104, 9004, '2026-11-28T18:25:50Z'),
  ];
  const pr = rollup => ({
    number: 1268,
    headRefOid: 'abc',
    headRefName: 'qariah/lite-audio-app',
    baseRefName: 'qariah-main',
    mergeable: 'MERGEABLE',
    statusCheckRollup: rollup,
  });
  const req = {adopt: {requiredWorkflows: ['PR contract', 'Test']}};

  it('keeps one run per check: the newest workflow run', () => {
    const out = newestChecks(rollup1268);
    assert.equal(out.length, 2);
    assert.deepEqual(out.map(c => `${c.workflowName}:${c.conclusion}`).sort(), [
      'PR contract:SUCCESS',
      'Test:SUCCESS',
    ]);
  });

  it('an old cancelled run no longer keeps the PR not green (#1268)', () => {
    assert.equal(judgePr(pr(rollup1268), req, {pathsIgnore: {}}).green, true);
  });

  it('a newer failed run still fails the PR', () => {
    const r = judgePr(
      pr([
        ...rollup1268,
        run('Test', 'Jest', 'FAILURE', 105, 9005, '2026-11-29T10:00:00Z'),
      ]),
      req,
      {pathsIgnore: {}},
    );
    assert.equal(r.green, false);
    assert.match(r.reasons.join(' '), /Test \/ Jest: failed/);
  });

  it('the run id wins over a higher job id of an older run', () => {
    const out = newestChecks([
      run('Test', 'Jest', 'SUCCESS', 200, 10, '2026-11-28T10:00:00Z'),
      run('Test', 'Jest', 'SKIPPED', 199, 99, '2026-11-28T10:00:01Z'),
    ]);
    assert.equal(out[0].conclusion, 'SUCCESS');
  });

  it('a queued run with no rank counts as the newest', () => {
    const out = newestChecks([
      run('Test', 'Jest', 'SUCCESS', 200, 10, '2026-11-28T10:00:00Z'),
      {workflowName: 'Test', name: 'Jest', status: 'QUEUED', conclusion: ''},
    ]);
    assert.equal(out[0].status, 'QUEUED');
  });

  it('keeps a commit status by its context', () => {
    const out = newestChecks([
      {context: 'ci/x', state: 'FAILURE', createdAt: '2026-11-28T10:00:00Z'},
      {context: 'ci/x', state: 'SUCCESS', createdAt: '2026-11-28T11:00:00Z'},
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].state, 'SUCCESS');
  });
});

// @ai #1344 / #1348: a cloud session has no node_modules, so the read must work
// without js-yaml. The fallback gives the same keys as js-yaml for every workflow.
describe('parseWorkflowFilters (no js-yaml)', () => {
  const dir = fileURLToPath(
    new URL('../../.github/workflows/', import.meta.url),
  );
  const pick = d => ({
    name: d?.name,
    paths: d?.on?.pull_request?.paths,
    ignore: d?.on?.pull_request?.['paths-ignore'],
  });
  let load = null;
  try {
    load = createRequire(import.meta.url)('js-yaml').load;
  } catch {
    // no js-yaml here: the comparison below is skipped
  }
  it('matches js-yaml on each workflow of this checkout', {skip: !load}, () => {
    for (const f of readdirSync(dir).filter(x => /\.ya?ml$/.test(x))) {
      const text = readFileSync(`${dir}/${f}`, 'utf8');
      assert.deepEqual(pick(parseWorkflowFilters(text)), pick(load(text)), f);
    }
  });
  it('reads the pull_request lists and skips the push lists', () => {
    const d = parseWorkflowFilters(
      [
        'name: Test',
        'on:',
        '  push:',
        '    paths-ignore:',
        "      - 'push-only/**'",
        '  pull_request:',
        '    types: [opened]',
        '    paths-ignore:',
        '      # a comment',
        "      - 'planning/**'",
        '      - "**/*.md"',
        'jobs:',
        '  x:',
        '    paths-ignore:',
        '      - nope',
      ].join('\n'),
    );
    assert.equal(d.name, 'Test');
    assert.deepEqual(d.on.pull_request['paths-ignore'], [
      'planning/**',
      '**/*.md',
    ]);
    assert.equal(d.on.pull_request.paths, undefined);
  });
  it('sees a flow `paths` list beside a block `paths-ignore`', () => {
    const d = parseWorkflowFilters(
      "name: X\non:\n  pull_request:\n    paths: ['src/**']\n    paths-ignore:\n      - 'a/**'\n",
    );
    assert.ok(d.on.pull_request.paths);
  });
  it('gives no list for a flow list, so the gate stays required', () => {
    const d = parseWorkflowFilters(
      "name: X\non:\n  pull_request:\n    paths-ignore: ['a/**']\n",
    );
    assert.equal(d.on.pull_request['paths-ignore'], undefined);
  });
});
