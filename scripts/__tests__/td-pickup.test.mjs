// @ai
//
// scripts/__tests__/td-pickup.test.mjs
// ------------------------------------
// Tests for the daily tech-debt pickup (owner, 2026-12-12, "go 4"): scripts/lib/td-scope.mjs
// (pickupCandidates, pickupPlan, pickedToday, the --pickup cap of fileProblems) and
// pendingBugs of scripts/work-priority.mjs. The policy block `techDebtPickup` holds the number.
//
// Run:  node --test scripts/__tests__/td-pickup.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DEFAULT_TD_PICKUP,
  MARKER,
  PICKUP_MARKER,
  fileProblems,
  filedThisWeek,
  laDay,
  pickedToday,
  pickupCandidates,
  pickupPlan,
  tdPickupRules,
} from '../lib/td-scope.mjs';
import {checkScope} from '../lib/scope-block.mjs';
import {pendingBugs} from '../work-priority.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const POLICY = JSON.parse(
  readFileSync(join(ROOT, 'docs/operations/auto-sprint-policy.json'), 'utf8'),
);

const MD = [
  '| # | Item | Source | Cost-of-delay | Status |',
  '|---|---|---|---|---|',
  '| 10 | **Plain JS.** Fix path: move the helper to `utils/`. | src | Low | OPEN |',
  '| 11 | **Under way.** A store helper is slow. | src | Low | IN PROGRESS — half done |',
  '| 12 | **Vendor.** | src | Low | REPORTED — filed with the vendor |',
  '| 13 | **Native.** Edit `modules/qariah-anr/ios/Watch.swift`. | src | Low | OPEN |',
  '| 14 | **Dependency.** Upgrade `lodash` in package.json. | src | Low | OPEN |',
  '| 15 | **Upstream.** Posted as thebayaan/Bayaan#564. | src | Low | OPEN |',
  '| 16 | **Owner.** The owner decides the copy first. | src | Low | OPEN |',
  '| 17 | **R2.** Rewrite catalog-v1.json in R2. | src | Low | OPEN |',
  '| 18 | **Waits.** | src | Low | OPEN — review-by 2027-01-15 |',
  '| 19 | **Already scoped.** | src | Low | OPEN |',
  '| 20 | **Done.** | src | Low | RESOLVED 2026-11-14 |',
  '| 21 | **No status column.** A list helper leaks. | src | Low | N | B |',
  '| 22 | **Drafted.** FIX DRAFTED in PR #1143. | src | Low | OPEN |',
  '| 23 | **Ops console.** Change the row in the ops console. | src | Low | OPEN |',
].join('\n');

const scoped19 = [{number: 900, body: 'Source: TECH_DEBT #19', labels: []}];

describe('the policy holds the number', () => {
  it('techDebtPickup.perDay is 2, and the code reads it from the policy', () => {
    assert.equal(POLICY.techDebtPickup.perDay, 2);
    assert.equal(tdPickupRules(POLICY).perDay, 2);
    assert.equal(tdPickupRules({techDebtPickup: {perDay: 5}}).perDay, 5);
    assert.equal(tdPickupRules({}).perDay, DEFAULT_TD_PICKUP.perDay);
  });

  it('adds no train count cap back (decision B)', () => {
    assert.equal(POLICY.train.maxChangeSets ?? null, null);
    assert.ok(!('max' in (POLICY.train || {})));
  });
});

describe('pickupCandidates', () => {
  const {take, skip} = pickupCandidates(MD, scoped19, POLICY);
  const why = id => skip.find(s => s.id === id)?.why || '';

  it('takes only L3-safe rows that nothing holds', () => {
    assert.deepEqual(
      take.map(t => t.id),
      [11, 10, 21],
    );
  });

  it('ranks IN PROGRESS first, then a row with a plan, then the register order', () => {
    assert.equal(take[0].id, 11);
    assert.equal(take[0].inProgress, true);
    assert.equal(take[1].plan, true);
  });

  it('counts a row with no status word as OPEN', () => {
    assert.equal(take.find(t => t.id === 21).status, 'OPEN');
  });

  it('says why it skips each other row', () => {
    assert.match(why(12), /status "REPORTED/);
    assert.match(why(13), /native code/);
    assert.match(why(14), /dependency/);
    assert.match(why(15), /upstream/);
    assert.match(why(16), /owner/);
    assert.match(why(17), /protected: the catalog in R2/);
    assert.match(why(18), /class 3 \(date\)/);
    assert.match(why(19), /scoped issue #900/);
    assert.match(why(20), /status "RESOLVED/);
    assert.match(why(22), /already in a PR/);
    assert.match(why(23), /external state/);
  });

  it('reads the real register without an error', () => {
    const md = readFileSync(join(ROOT, 'TECH_DEBT.md'), 'utf8');
    const r = pickupCandidates(md, [], POLICY);
    assert.ok(r.take.length + r.skip.length > 0);
    for (const t of r.take) assert.match(t.status, /^(OPEN|IN\s+PROGRESS)/i);
  });
});

describe('pickupPlan', () => {
  const candidates = pickupCandidates(MD, scoped19, POLICY).take;
  const base = {candidates, minutesLeft: 200, policy: POLICY};

  it('takes up to perDay rows when no bug waits', () => {
    const p = pickupPlan(base);
    assert.deepEqual(
      p.take.map(t => t.id),
      [11, 10],
    );
  });

  it('lets the bugs go first', () => {
    const p = pickupPlan({...base, pendingBugs: [{number: 1537}]});
    assert.equal(p.take.length, 0);
    assert.match(p.why, /bugs go first: take #1537/);
  });

  it('takes the rows after the bug of this run', () => {
    const p = pickupPlan({
      ...base,
      pendingBugs: [{number: 1537}],
      bugTaken: true,
    });
    assert.equal(p.take.length, 2);
    assert.match(p.why, /after the bug of this run/);
  });

  it('takes none when the run time does not allow it', () => {
    assert.match(pickupPlan({...base, minutesLeft: 60}).why, /60 min left/);
    assert.match(
      pickupPlan({...base, minutesLeft: null}).why,
      /give --minutes-left/,
    );
  });

  it('takes only the rest of the day', () => {
    assert.equal(pickupPlan({...base, takenToday: 1}).take.length, 1);
    assert.equal(pickupPlan({...base, takenToday: 2}).take.length, 0);
    const off = {techDebtPickup: {...POLICY.techDebtPickup, perDay: 0}};
    assert.equal(pickupPlan({...base, policy: off}).take.length, 0);
  });
});

describe('the daily count', () => {
  const now = new Date('2026-12-12T20:00:00Z'); // 12:00 in Los Angeles
  it('counts the pickup issues of the Los Angeles day', () => {
    assert.equal(laDay('2026-12-13T07:30:00Z'), '2026-12-12');
    const issues = [
      {labels: [{name: 'td-pickup'}], createdAt: '2026-12-12T17:00:00Z'},
      {labels: [], body: PICKUP_MARKER, createdAt: '2026-12-13T07:00:00Z'},
      {labels: [{name: 'td-pickup'}], createdAt: '2026-12-11T17:00:00Z'},
      {labels: [{name: 'scoped'}], createdAt: '2026-12-12T17:00:00Z'},
    ];
    assert.equal(pickedToday(issues, POLICY, now), 2);
  });

  it('keeps the pickup out of the weekly cap of the Monday lane', () => {
    const issues = [
      {
        body: `x\n${MARKER}\n${PICKUP_MARKER}`,
        createdAt: '2026-12-12T17:00:00Z',
      },
      {body: `x\n${MARKER}`, createdAt: '2026-12-12T17:00:00Z'},
    ];
    assert.equal(filedThisWeek(issues, now), 1);
  });

  it('refuses a third pickup file in one day', () => {
    const body = [
      '### Scope',
      '- Source: TECH_DEBT #10',
      '- Kind: tech-debt',
      '- Goal: The helper moves.',
      '- Change: (1) move it.',
      '- Files: utils/helper.ts',
      '- Acceptance: one copy.',
      '- Test: jest utils/__tests__/helper.test.ts',
      '- Size: S',
      '- Risk: low',
      '- Platform: none',
    ].join('\n');
    const picked = [1, 2].map(n => ({
      number: n,
      labels: [{name: 'td-pickup'}],
      createdAt: '2026-12-12T17:00:00Z',
    }));
    const args = {
      td: 10,
      check: checkScope(body),
      issues: [],
      now,
      policy: POLICY,
    };
    assert.deepEqual(
      fileProblems({...args, pickup: true, picked: picked.slice(0, 1)}),
      [],
    );
    const p = fileProblems({...args, pickup: true, picked});
    assert.equal(p.length, 1);
    assert.match(p[0], /techDebtPickup.perDay 2/);
  });
});

describe('pendingBugs (scripts/work-priority.mjs)', () => {
  it('names a bug that nobody works, and skips one with a hold label', () => {
    const actionable = [
      {number: 1, title: 'x', labels: [{name: 'bug'}], state: 'open'},
      {
        number: 2,
        title: 'y',
        labels: [{name: 'bug'}, {name: 'remediation-drafted'}],
        state: 'open',
      },
      {
        number: 3,
        title: 'z',
        labels: [{name: 'bug'}, {name: 'fixed-in:5000'}],
        state: 'open',
      },
    ];
    const scoped = [
      {
        number: 4,
        title: 'a',
        labels: [{name: 'scoped'}, {name: 'bundle:x'}],
        state: 'open',
      },
      {
        number: 5,
        title: 'b',
        labels: [{name: 'scoped'}, {name: 'crash'}],
        state: 'open',
      },
    ];
    const bugs = pendingBugs({scoped, actionable, merged: [], policy: POLICY});
    assert.deepEqual(bugs.map(b => b.number).sort(), [1, 5]);
  });
});
