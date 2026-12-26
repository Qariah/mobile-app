// @ai
// The pipeline policy of 2026-12-10 (owner "A B C", then "L3"; plan
// https://claude.ai/artifact/945ScPN7Nn1tR9aNTSab31): bugs first (A), more train slots,
// a red batch holds only the red PR (B, #1432), low-risk merges at once (L3), the guard
// review #1542, and the stale-pickup fixes (#911, #1306).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {trainPathReason} from '../lib/lane-rule.mjs';
import {guardReviewLine, guardRoute, needsGuard} from '../lib/lessons.mjs';
import {CARRY_LABEL, pickChangeSets, redBatchOutcome} from '../lib/train.mjs';
import {
  fixedInLabel,
  linkedIssues,
  mergedPrFor,
  orderBundles,
  orderWork,
  pickable,
  workClass,
} from '../lib/work-priority.mjs';
import {buildLoopQueue} from '../triage-digest.mjs';
import {closeFor, mergedPlan, workOrderOf} from '../work-merged.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const policy = JSON.parse(
  readFileSync(join(ROOT, 'docs/operations/auto-sprint-policy.json'), 'utf8'),
);
// The adoption rules before D1 A (2026-12-12): every kind. The live policy adopts only an
// upstream sync (train.adoptKinds; scripts/__tests__/train.test.mjs).
const trainAllKinds = {...policy.train, adoptKinds: undefined};
const L = (...n) => n.map(name => ({name}));

describe('decision A: the work class', () => {
  it('orders urgent bugs, app bugs, tech debt with an effect, features, pipeline work', () => {
    const c = i => workClass(i, policy).cls;
    assert.equal(c({labels: L('bug', 'severity:high')}), 1);
    assert.equal(c({labels: L('sentry', 'user-impacting')}), 1);
    assert.equal(
      c({labels: L('incident:cold-start-hang', 'severity:critical')}),
      1,
    );
    assert.equal(c({labels: L('bug', 'severity:low')}), 2);
    assert.equal(c({labels: [], branch: 'fix/player-stall'}), 2);
    assert.equal(c({labels: L('scoped', 'user-impacting')}), 3);
    assert.equal(c({labels: L('scoped', 'severity:medium')}), 3);
    assert.equal(c({labels: L('scoped', 'due:2026-12-20')}), 3);
    assert.equal(c({labels: L('enhancement')}), 4);
    assert.equal(c({labels: L('scoped')}), 4);
    assert.equal(c({labels: []}), 4);
    assert.equal(c({labels: L('ops')}), 5);
    assert.equal(c({labels: [], title: 'Guard for L-017: the owner asks'}), 5);
    assert.equal(c({labels: [], branch: 'chore/no-hardcoded-tmp'}), 5);
    // A PR that changes only pipeline paths is pipeline work, also with a bug label.
    assert.equal(
      c({labels: L('bug'), paths: ['scripts/a.mjs', 'docs/b.md']}),
      5,
    );
    assert.equal(
      c({labels: L('bug'), paths: ['scripts/a.mjs', 'services/b.ts']}),
      2,
    );
  });

  it('the policy encodes the five classes', () => {
    assert.match(policy.workPriority._comment, /2026-12-10/);
    assert.deepEqual(policy.workPriority.urgentLabels, [
      'severity:critical',
      'severity:high',
      'user-impacting',
    ]);
    assert.match(policy.train.adoptOrderNote, /bugs first/);
  });

  it('the train takes bugs first, with no count limit', () => {
    const c = [
      {
        number: 10,
        kind: 'lane-train',
        green: true,
        mergeable: true,
        labels: L('enhancement'),
      },
      {
        number: 11,
        kind: 'loop-draft',
        green: true,
        mergeable: true,
        branch: 'chore/x',
        paths: ['scripts/a.mjs'],
      },
      {
        number: 12,
        kind: 'loop-draft',
        green: true,
        mergeable: true,
        linked: [{number: 900, labels: L('bug')}],
      },
      {
        number: 13,
        kind: 'lane-train',
        green: true,
        mergeable: true,
        labels: L('bug', 'severity:high'),
      },
      ...[20, 21, 22, 23, 24, 25, 26].map(number => ({
        number,
        kind: 'lane-train',
        green: true,
        mergeable: true,
        labels: L('enhancement'),
      })),
    ];
    const {take, wait} = pickChangeSets(c, {
      train: trainAllKinds,
      adopt: policy.adopt,
      policy,
    });
    assert.deepEqual(
      take.map(x => x.number),
      [13, 12, 10, 20, 21, 22, 23, 24, 25, 26, 11],
    );
    assert.deepEqual(wait, []);
    assert.ok(take.every(x => x.tier === 'planned'));
  });

  it('a PR with train:carry goes first in line (decision B)', () => {
    const c = [
      {
        number: 13,
        kind: 'lane-train',
        green: true,
        mergeable: true,
        labels: L('bug', 'severity:high'),
      },
      {
        number: 40,
        kind: 'loop-draft',
        green: true,
        mergeable: true,
        labels: L(CARRY_LABEL, 'enhancement'),
      },
    ];
    const {take} = pickChangeSets(c, {
      train: trainAllKinds,
      adopt: policy.adopt,
      policy,
    });
    assert.deepEqual(
      take.map(x => x.number),
      [40, 13],
    );
    assert.equal(take[0].carried, true);
    assert.equal(policy.train.batch.carryLabel, CARRY_LABEL);
  });

  it('the train plan skips a PR whose linked issues all have fixed-in:*', () => {
    const c = [
      {
        number: 50,
        kind: 'loop-draft',
        green: true,
        mergeable: true,
        linked: [{number: 911, labels: L('bug', 'fixed-in:5140')}],
      },
      {
        number: 51,
        kind: 'loop-draft',
        green: true,
        mergeable: true,
        linked: [
          {number: 911, labels: L('fixed-in:5140')},
          {number: 912, labels: L('bug')},
        ],
      },
    ];
    const {take, wait} = pickChangeSets(c, {
      train: trainAllKinds,
      adopt: policy.adopt,
      policy,
    });
    assert.deepEqual(
      take.map(x => x.number),
      [51],
    );
    assert.equal(wait[0].number, 50);
    assert.match(wait[0].why, /#911 fixed-in:5140/);
  });
});

describe('stale pickups: fixed-in:* and a merged PR', () => {
  const merged = [
    {
      number: 1307,
      baseRefName: 'qariah-main',
      body: '### Verification\n\nWork order: #1306\nLane: session',
    },
    {number: 1177, baseRefName: 'qariah-main', body: 'Fixes #800'},
    {number: 1600, baseRefName: 'release/3.2.0', body: 'Closes #801'},
  ];

  it('linkedIssues reads Work order, Closes, Fixes, Refs', () => {
    assert.deepEqual(
      linkedIssues('Work order: #12\nCloses #3, Refs #4\nfixes: #5'),
      [3, 4, 5, 12],
    );
    assert.equal(mergedPrFor(1306, merged).number, 1307);
    assert.equal(mergedPrFor(800, merged).number, 1177);
    assert.deepEqual(linkedIssues('Refs #7\nCloses #8', {refs: false}), [8]);
    assert.equal(
      mergedPrFor(1432, [{number: 1, body: 'Refs #1432'}]),
      null,
      'a Refs link names a part of the work: the issue stays pickable',
    );
    assert.equal(
      mergedPrFor(801, merged),
      null,
      'a release-branch merge does not count',
    );
  });

  it('a picker skips #911 (fixed-in:5140) and #1306 (its PR #1307 merged)', () => {
    assert.equal(
      fixedInLabel({labels: L('bug', 'fixed-in:5140')}),
      'fixed-in:5140',
    );
    assert.equal(
      pickable({number: 911, labels: L('scoped', 'fixed-in:5140')}).ok,
      false,
    );
    assert.match(
      pickable({number: 1306, labels: L('work-order')}, {mergedPrs: merged})
        .why,
      /#1307/,
    );
    const {take, skip} = orderWork(
      [
        {number: 911, labels: L('bug', 'severity:high', 'fixed-in:5140')},
        {number: 1306, labels: L('bug')},
        {number: 1400, labels: L('enhancement')},
        {number: 1401, labels: L('bug')},
      ],
      {policy, mergedPrs: merged},
    );
    assert.deepEqual(
      take.map(i => i.number),
      [1401, 1400],
    );
    assert.deepEqual(skip.map(s => s.number).sort(), [1306, 911]);
  });

  it('the scoped pickup orders bundles by class, then order:<n>, and skips fixed-in:*', () => {
    const issues = [
      {number: 1, labels: L('scoped', 'bundle:a', 'order:1')},
      {number: 2, labels: L('scoped', 'bundle:a', 'order:2')},
      {
        number: 3,
        labels: L('scoped', 'bundle:b', 'order:5', 'bug', 'severity:high'),
      },
      {number: 4, labels: L('scoped', 'bundle:b', 'order:6')},
      {number: 5, labels: L('scoped', 'order:3', 'fixed-in:5140')},
      {number: 6, labels: L('scoped', 'order:4', 'severity:medium')},
    ];
    const b = orderBundles(issues, policy);
    assert.deepEqual(
      b.map(x => [x.bundle, x.issues.map(i => i.number)]),
      [
        ['bundle:b', [3, 4]],
        ['#6', [6]],
        ['bundle:a', [1, 2]],
      ],
    );
  });

  it('the fix loop skips fixed-in:* and orders bugs first, then severity', () => {
    const it0 = (number, labels, severity) => ({
      number,
      labels,
      severity,
      loopEligible: true,
      incident: null,
      pinned: false,
    });
    const q = buildLoopQueue([
      it0(911, ['bug', 'severity:high', 'fixed-in:5140'], 'high'),
      it0(20, ['ops', 'severity:high'], 'high'),
      it0(21, ['bug', 'severity:medium'], 'medium'),
      it0(22, ['bug', 'severity:high'], 'high'),
    ]);
    assert.deepEqual(
      q.map(i => i.number),
      [22, 21, 20],
    );
  });
});

describe('a merged PR ends its work order (#1306)', () => {
  const pr = {
    number: 1307,
    merged: true,
    baseRefName: 'qariah-main',
    body: '## Summary\n\n### Verification\n\nWork order: #1306\nSize: S\nLane: train\n',
  };
  const own = (o = {}) => ({
    number: 1306,
    state: 'open',
    labels: [{name: 'work-order'}],
    body: 'Opened by `node scripts/work-start.mjs`. Close it with `node scripts/work-close.mjs`.',
    comments: [
      {body: '<!-- close-note v1 -->\noutcome: PARTIAL\nprs: #1307\n'},
    ],
    ...o,
  });
  const fake = issue => {
    const calls = [];
    return {
      calls,
      deps: {
        getIssue: () => issue,
        closeIssue: (n, o) => calls.push(['close', n, Boolean(o.comment)]),
        commentOnIssue: n => calls.push(['comment', n]),
        removeIssueLabel: (n, l) => calls.push(['unlabel', n, l]),
      },
    };
  };

  it('reads the work order of the PR', () => {
    assert.equal(workOrderOf(pr.body), 1306);
    assert.equal(
      workOrderOf('### Verification\n\nWork order: records\n'),
      null,
    );
  });

  it('a PARTIAL note before the merge does not keep the order open: the merge closes it with a DONE note', () => {
    const {calls, deps} = fake(own());
    const r = closeFor(pr, {deps});
    assert.equal(r.act, 'closed');
    assert.deepEqual(calls, [['close', 1306, true]]);
  });

  it('an adopted issue gets the DONE note, loses work-order and stays open', () => {
    const {calls, deps} = fake(
      own({body: 'A scoped TECH_DEBT row', labels: L('work-order', 'scoped')}),
    );
    const r = closeFor(pr, {deps});
    assert.equal(r.act, 'noted');
    assert.deepEqual(calls, [
      ['comment', 1306],
      ['unlabel', 1306, 'work-order'],
    ]);
  });

  it('skips an unmerged PR, another base, a closed order, and an order with no label', () => {
    assert.equal(mergedPlan({...pr, merged: false}, own()).act, 'skip');
    assert.equal(
      mergedPlan({...pr, baseRefName: 'release/3.2.0'}, own()).act,
      'skip',
    );
    assert.equal(mergedPlan(pr, own({state: 'closed'})).act, 'skip');
    assert.equal(mergedPlan(pr, own({labels: []})).act, 'skip');
  });

  it('a DONE note for the PR already there: close with no second note', () => {
    const {calls, deps} = fake(
      own({
        comments: [
          {body: '<!-- close-note v1 -->\noutcome: DONE\nprs: #1307\n'},
        ],
      }),
    );
    closeFor(pr, {deps});
    assert.deepEqual(calls, [['close', 1306, false]]);
  });

  it('a workflow runs it on each merge into qariah-main', () => {
    const wf = readFileSync(
      join(ROOT, '.github/workflows/work-order-merged.yml'),
      'utf8',
    );
    assert.match(wf, /types: \[closed\]/);
    assert.match(wf, /merged == true/);
    assert.match(wf, /node scripts\/work-merged\.mjs close --pr="\$PR"/);
  });
});

describe('decision B: a red batch holds only the red PR', () => {
  const prs = [1, 2, 3, 4];
  it('no time to bisect: the PRs with a green Tier 1 go first in line, none is dropped', () => {
    const r = redBatchOutcome({
      prs,
      tier1: {1: true, 2: true, 3: false, 4: true},
    });
    assert.deepEqual(r.carry, [1, 2, 4]);
    assert.deepEqual(r.ship, []);
    assert.deepEqual(r.hold, []);
  });
  it('a bisect names the red PR; a green recheck ships the rest', () => {
    const r = redBatchOutcome({
      prs,
      bisected: true,
      culprit: 2,
      recheck: 'green',
    });
    assert.deepEqual(r.ship, [1, 3, 4]);
    assert.deepEqual(r.hold, [2]);
    assert.deepEqual(r.carry, []);
  });
  it('no time for a recheck: the PRs after the red one are carried, not dropped', () => {
    const r = redBatchOutcome({
      prs,
      bisected: true,
      culprit: 2,
      recheck: 'none',
    });
    assert.deepEqual(r.ship, [1]);
    assert.deepEqual(r.carry, [3, 4]);
    assert.deepEqual(r.hold, [2]);
  });
  it('a red recheck: bisect the rest again', () => {
    const r = redBatchOutcome({
      prs,
      bisected: true,
      culprit: 2,
      recheck: 'red',
    });
    assert.deepEqual(r.rebisect, [3, 4]);
    assert.deepEqual(r.hold, [2]);
  });
  it('the policy encodes it', () => {
    assert.match(policy.train.batch.redBatchNote, /#1432/);
  });
});

describe('L3: the train paths', () => {
  it('only native code, config plugins, dependencies and lock files', () => {
    for (const p of [
      'ios/a.swift',
      'android/app/build.gradle',
      'modules/x/ios/X.m',
      'plugins/a.js',
      'yarn.lock',
      'package-lock.json',
    ])
      assert.ok(trainPathReason(p), p);
    for (const p of [
      'config/featureFlags.ts',
      'services/auth/x.ts',
      'assets/data/catalog.json',
      'app/(tabs)/index.tsx',
      'modules/qariah-memory/index.ts',
      'package.json',
    ])
      assert.equal(trainPathReason(p), null, p);
    assert.match(policy.lanes._comment, /L3/);
  });
});

describe('the guard review #1542', () => {
  const lesson = {
    id: 'L-099',
    title: 'A test lesson',
    status: 'sentence',
    occurrences: [
      {date: '2026-12-01', evidence: 'a'},
      {date: '2026-12-02', evidence: 'b'},
    ],
    metric: 'echo 0',
  };
  it('while #1542 is open, a guard is a line on it, not a work order', () => {
    assert.equal(needsGuard(lesson), true);
    assert.equal(guardRoute({number: 1542, state: 'open'}).route, 'review');
    assert.equal(guardRoute({number: 1542, state: 'closed'}).route, 'order');
    assert.equal(guardRoute(null).route, 'order');
    const line = guardReviewLine(lesson);
    assert.match(line, /<!-- lesson-guard L-099 -->/);
    assert.match(
      line,
      /L-099 — A test lesson \(2 occurrences, the last on 2026-12-02\)/,
    );
    // After the line, guardOrder points to the review, so the lesson no longer needs a guard.
    assert.equal(needsGuard({...lesson, guardOrder: '#1542'}), false);
    assert.equal(policy.lessons.guardReview.issue, 1542);
  });
});
