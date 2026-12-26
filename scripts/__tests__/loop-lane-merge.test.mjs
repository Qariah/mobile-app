#!/usr/bin/env node
// @ai
//
// scripts/__tests__/loop-lane-merge.test.mjs — D2 A (owner, 2026-11-30): a loop draft that
// changes only scripts/, docs/ or .github/ merges in the session lane when CI passes.
// Run:  node --test scripts/__tests__/loop-lane-merge.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  checksVerdict,
  laneOf,
  laneReasons,
  line,
  reviewVerdict,
  run,
} from '../loop-lane-merge.mjs';

const policy = {
  adopt: {
    label: 'remediation-drafted',
    branchPatterns: ['^qariah/fix-'],
    requiredWorkflows: ['Test', 'PR contract'],
    advisoryWorkflows: [],
  },
};

const BODY = `### Verification

Work order: #1270
Size: S
Lane: session

## What does this PR do?

Fixes a script.

## Two-stage review

- Pass 1: REWORK. Fixed.
- Pass 2: SHIP. Minor notes.

## Checklist

- AI assistance used: yes
`;

const job = (wf, name, conclusion, runId) => ({
  workflowName: wf,
  name,
  status: 'COMPLETED',
  conclusion,
  startedAt: '2026-11-30T10:00:00Z',
  detailsUrl: `https://github.com/o/r/actions/runs/${runId}/job/${runId * 10}`,
});

const basePr = over => ({
  number: 1271,
  state: 'OPEN',
  isDraft: false,
  headRefOid: 'c98f16921abc',
  headRefName: 'qariah/fix-1255-paths-ignore-gates',
  baseRefName: 'qariah-main',
  mergeable: 'MERGEABLE',
  body: BODY,
  labels: [{name: 'remediation-drafted'}],
  statusCheckRollup: [
    job('Test', 'Jest', 'SUCCESS', 20),
    job('PR contract', 'pr-contract', 'SUCCESS', 21),
  ],
  paths: ['scripts/local-pr-checks.mjs', 'scripts/__tests__/x.test.mjs'],
  files: ['scripts/local-pr-checks.mjs', 'scripts/__tests__/x.test.mjs'],
  ...over,
});

const fakeDeps = pr => {
  const calls = [];
  return {
    calls,
    deps: {
      readPr: () => pr,
      ready: n => calls.push(['ready', n]),
      merge: (n, sha) => calls.push(['merge', n, sha]),
    },
  };
};

describe('reviewVerdict and laneOf', () => {
  it('takes the last verdict of the review section', () => {
    assert.equal(reviewVerdict(BODY), 'SHIP');
    assert.equal(
      reviewVerdict('## Two-stage review\n\nVerdict **SHIP** (reviewer).\n'),
      'SHIP',
    );
    assert.equal(
      reviewVerdict(
        '## Two-stage review\n\n- Pass 1: SHIP\n- Pass 2: REWORK\n',
      ),
      'REWORK',
    );
    assert.equal(reviewVerdict('## Testing\n\nSHIP it\n'), null);
  });

  it('a SHIP outside the review section does not count', () => {
    assert.equal(
      reviewVerdict(
        '## Two-stage review\n\nPass 1: REWORK\n\n## Notes\n\nSHIP later\n',
      ),
      'REWORK',
    );
  });

  it('reads Lane', () => {
    assert.equal(laneOf(BODY), 'session');
    assert.equal(laneOf('Lane: train\n'), 'train');
    assert.equal(laneOf('no lane'), '');
  });
});

describe('laneReasons', () => {
  it('a scripts-only loop draft with SHIP and Lane: session is in the session lane', () => {
    const pr = basePr();
    assert.deepEqual(laneReasons(pr, pr.paths, policy), []);
  });

  it('docs/ and .github/ are in the session lane too', () => {
    const pr = basePr();
    assert.deepEqual(
      laneReasons(
        pr,
        ['docs/operations/x.md', '.github/workflows/y.yml'],
        policy,
      ),
      [],
    );
  });

  it('L3 (2026-12-10): app code, .maestro/ and planning/ are in the session lane', () => {
    const pr = basePr();
    for (const p of [
      'services/audio/x.ts',
      'components/player/Foo.tsx',
      'config/featureFlags.ts',
      '.maestro/flows/smoke/a.yaml',
      'planning/x.md',
      'modules/qariah-memory/index.ts',
    ])
      assert.deepEqual(laneReasons(pr, ['scripts/a.mjs', p], policy), [], p);
  });

  it('D1 A: native code, config plugins, package.json and lock files take the session lane too', () => {
    const pr = basePr();
    for (const p of [
      'ios/Podfile.lock',
      'android/app/build.gradle',
      'modules/bayaan-car/ios/BayaanCar.swift',
      'modules/x/android/src/main/AndroidManifest.xml',
      'plugins/withQariahLeanStart.js',
      'package.json',
      'package-lock.json',
      'yarn.lock',
      'ios/Qariah/x.swift',
    ])
      assert.deepEqual(laneReasons(pr, ['scripts/a.mjs', p], policy), [], p);
  });

  it('D1 A: a ledger PR merges with no Lane line and no review verdict', () => {
    const lp = {
      ...policy,
      adopt: {
        ...policy.adopt,
        branchPatterns: [...policy.adopt.branchPatterns, '^ops/triage-ledger-'],
        ledgerOnlyPaths: ['docs/operations/triage-state.md'],
      },
    };
    const ledger = basePr({
      headRefName: 'ops/triage-ledger-2026-12-12',
      labels: [],
      body: 'Ledger update.',
    });
    assert.deepEqual(
      laneReasons(ledger, ['docs/operations/triage-state.md'], lp),
      [],
    );
    // Another path: the normal rules (Lane line, review verdict) apply.
    assert.ok(
      laneReasons(
        ledger,
        ['docs/operations/triage-state.md', 'scripts/a.mjs'],
        lp,
      ).length > 0,
    );
  });

  it('an incomplete file list, a non-SHIP review, Lane: train, or not a loop draft refuse', () => {
    assert.match(laneReasons(basePr(), [], policy).join(), /not complete/);
    assert.match(
      laneReasons(
        basePr({body: BODY.replace('Pass 2: SHIP', 'Pass 2: REWORK')}),
        ['scripts/a.mjs'],
        policy,
      ).join(),
      /verdict is REWORK/,
    );
    assert.match(
      laneReasons(
        basePr({body: BODY.replace('Lane: session', 'Lane: train')}),
        ['scripts/a.mjs'],
        policy,
      ).join(),
      /Lane: session/,
    );
    assert.match(
      laneReasons(
        basePr({labels: [], headRefName: 'worker/x'}),
        ['scripts/a.mjs'],
        policy,
      ).join(),
      /not a loop draft/,
    );
    assert.match(
      laneReasons(
        basePr({
          labels: [{name: 'remediation-drafted'}, {name: 'needs-decision'}],
        }),
        ['scripts/a.mjs'],
        policy,
      ).join(),
      /not a loop draft/,
    );
  });
});

describe('checksVerdict', () => {
  const judged = {reasons: [], notRequired: []};
  it('merge when each required workflow has a SUCCESS run', () => {
    assert.equal(
      checksVerdict(judged, basePr().statusCheckRollup, ['Test', 'PR contract'])
        .verdict,
      'merge',
    );
  });

  it('wait when the newest run of a gate is the skipped run of the draft', () => {
    const c = checksVerdict(
      judged,
      [
        job('Test', 'Jest', 'SKIPPED', 20),
        job('PR contract', 'pr-contract', 'SUCCESS', 21),
      ],
      ['Test', 'PR contract'],
    );
    assert.equal(c.verdict, 'wait');
    assert.match(c.reasons.join(), /Test: no SUCCESS run/);
  });

  it('a gate that paths-ignore exempts needs no run', () => {
    const c = checksVerdict(
      {reasons: [], notRequired: ['Test']},
      [job('PR contract', 'pr-contract', 'SUCCESS', 21)],
      ['Test', 'PR contract'],
    );
    assert.equal(c.verdict, 'merge');
  });

  it('hold on a failed check', () => {
    const c = checksVerdict(
      {reasons: ['Test / Jest: failed'], notRequired: []},
      [job('Test', 'Jest', 'FAILURE', 20)],
      ['Test'],
    );
    assert.equal(c.verdict, 'hold');
  });
});

describe('run', () => {
  it('readies a draft in the session lane', () => {
    const {calls, deps} = fakeDeps(basePr({isDraft: true}));
    const [r] = run([1271], {policy, dry: false, deps});
    assert.equal(r.verdict, 'readied');
    assert.deepEqual(calls, [['ready', 1271]]);
  });

  it('merges a green ready PR at the checked head', () => {
    const {calls, deps} = fakeDeps(basePr());
    const [r] = run([1271], {policy, dry: false, deps});
    assert.equal(r.verdict, 'merged');
    assert.deepEqual(calls, [['merge', 1271, 'c98f16921abc']]);
    assert.match(line(r), /^loop-lane-merge: MERGED #1271 qariah\/fix-1255/);
  });

  it('merges a green PR that changes native code (D1 A, 2026-12-12)', () => {
    const {calls, deps} = fakeDeps(
      basePr({
        paths: ['scripts/a.mjs', 'ios/Qariah/b.swift'],
        files: ['scripts/a.mjs', 'ios/Qariah/b.swift'],
      }),
    );
    const [r] = run([1271], {policy, dry: false, deps});
    assert.equal(r.verdict, 'merged');
    assert.deepEqual(calls, [['merge', 1271, 'c98f16921abc']]);
  });

  it('does not merge when a check failed', () => {
    const {calls, deps} = fakeDeps(
      basePr({
        statusCheckRollup: [
          job('Test', 'Jest', 'FAILURE', 20),
          job('PR contract', 'pr-contract', 'SUCCESS', 21),
        ],
      }),
    );
    const [r] = run([1271], {policy, dry: false, deps});
    assert.equal(r.verdict, 'held');
    assert.deepEqual(calls, []);
  });

  it('--dry-run changes nothing', () => {
    const {calls, deps} = fakeDeps(basePr());
    const [r] = run([1271], {policy, dry: true, deps});
    assert.equal(r.verdict, 'would-merge');
    assert.deepEqual(calls, []);
  });

  it('a read error is one ERROR row, not a crash', () => {
    const deps = {
      readPr: () => {
        throw new Error('gh: not found');
      },
    };
    const [r] = run([9], {policy, dry: false, deps});
    assert.equal(r.verdict, 'error');
  });
});

// @ai The review findings of #1334.
describe('review findings', () => {
  it('a sub-heading after the review section does not give the verdict', () => {
    assert.equal(
      reviewVerdict(
        '## Two-stage review\n\n- Pass 2: REWORK\n\n### Notes\n\ncan SHIP after CI\n',
      ),
      'REWORK',
    );
    assert.equal(
      reviewVerdict(
        '### Two-stage review\n\nPass 1: REWORK\n\n### Next\n\nSHIP\n',
      ),
      'REWORK',
    );
  });

  it('two Lane lines that disagree give no lane', () => {
    assert.equal(laneOf('Lane: session\n\nLane: train\n'), '');
    assert.equal(laneOf('Lane: session\nLane: session\n'), 'session');
  });

  it('a PR into a release branch is never in the session lane', () => {
    const pr = basePr({baseRefName: 'hotfix/3.2.3-ios-hang'});
    assert.match(
      laneReasons(pr, ['scripts/a.mjs'], policy).join(),
      /base is not qariah-main/,
    );
  });
});
