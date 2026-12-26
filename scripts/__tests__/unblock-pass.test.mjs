// @ai
//
// scripts/__tests__/unblock-pass.test.mjs
// ---------------------------------------
// Tests for scripts/lib/unblock-pass.mjs (the weekly unblock pass, owner 2026-12-12, D4 A),
// and a read of the real TECH_DEBT.md and policy file, so that a change of their shape fails
// here and not in the weekly run.
//
// Run:  node --test scripts/__tests__/unblock-pass.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkScope} from '../lib/scope-block.mjs';
import {
  FLOW_GROUPS,
  MARKER,
  WAIT_GROUPS,
  bayaanRefs,
  classifyIssue,
  classifyRow,
  collectEntries,
  deviceScopeBody,
  devicesIn,
  groupEntries,
  ownerItem,
  ownerWaits,
  planActions,
  productionBuildIn,
  recheckScopeBody,
  staleCheck,
  summaryLines,
  unblockRules,
  waitDates,
  weekOf,
} from '../lib/unblock-pass.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const row = (id, item, notes, status = 'OPEN') => ({
  id,
  item,
  status,
  text: `| ${id} | ${item} | ${status} | ${notes} |`,
});
const issue = (number, labels = [], extra = {}) => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state: 'open',
  labels: labels.map(name => ({name})),
  ...extra,
});

describe('the parsers', () => {
  it('finds devices, Bayaan refs, dates and builds', () => {
    assert.deepEqual(
      devicesIn('on the Pixel 3 and the Galaxy A10s').map(d => d.name),
      ['Galaxy A10s', 'Pixel 3'],
    );
    assert.equal(devicesIn('on the test iPhone')[0].platform, 'ios');
    assert.deepEqual(
      bayaanRefs('thebayaan/Bayaan#562 and Bayaan #525, Bayaan PR #12'),
      [12, 525, 562],
    );
    assert.deepEqual(
      waitDates('review-by 2027-01-15; Re-check by 2027-02-07'),
      ['2027-01-15', '2027-02-07'],
    );
    assert.equal(
      productionBuildIn('until production build 5503 or later'),
      5503,
    );
    assert.equal(productionBuildIn('no build here'), null);
  });
});

describe('classifyRow', () => {
  it('maps the td-scope classes to the wait groups', () => {
    assert.equal(
      classifyRow(row(1, 'x', 'close the row when thebayaan/Bayaan#5 merges'))
        .group,
      'upstream',
    );
    assert.equal(classifyRow(row(2, 'x', 'the owner decides')).group, 'owner');
    assert.equal(
      classifyRow(row(3, 'x', 'review-by 2027-01-15')).group,
      'date',
    );
    assert.equal(
      classifyRow(
        row(4, 'x', 'when production build 5503 or later reaches production'),
      ).group,
      'production',
    );
    const dev = classifyRow(
      row(5, 'x', 'pending the device check on the Pixel 3'),
    );
    assert.equal(dev.group, 'device');
    assert.equal(dev.detail, 'Pixel 3');
  });

  it('splits class 1 by the pickup rules', () => {
    assert.equal(
      classifyRow(row(6, 'x', 'change the Swift file')).group,
      'native',
    );
    assert.equal(
      classifyRow(row(7, 'x', 'touches services/auth/ token')).group,
      'owner',
    );
    assert.equal(
      classifyRow(row(8, 'x', 'fix: a plain JS change')).group,
      'ready',
    );
    assert.equal(
      classifyRow(row(9, 'x', 'fix: a JS change'), {scoped: [44]}).group,
      'scoped',
    );
  });

  it('marks a RESOLVED row as other', () => {
    const e = classifyRow(row(10, 'x', 'done', 'RESOLVED'));
    assert.equal(e.group, 'other');
    assert.match(e.detail, /archive/);
  });
});

describe('classifyIssue', () => {
  it('groups a bug by its labels', () => {
    assert.equal(
      classifyIssue(issue(1, ['bug', 'work-order'])).group,
      'in-progress',
    );
    const p = classifyIssue(issue(2, ['bug', 'fixed-in:5503', 'android']));
    assert.equal(p.group, 'production');
    assert.equal(p.fixedIn, 5503);
    assert.equal(p.platform, 'android');
    assert.equal(
      classifyIssue(issue(3, ['bug', 'needs-decision'])).group,
      'owner',
    );
    assert.equal(
      classifyIssue(issue(4, ['bug', 'upstream'])).group,
      'upstream',
    );
    assert.equal(
      classifyIssue(issue(5, ['bug', 'remediation-drafted'])).group,
      'fix-in-pr',
    );
    assert.equal(
      classifyIssue(issue(6, ['bug', 'loop-actionable'])).group,
      'ready',
    );
    assert.equal(
      classifyIssue(issue(7, ['bug', 'investigate'])).group,
      'triage',
    );
  });

  it('ignores a fixed-in label from before a reopen', () => {
    const e = classifyIssue(
      issue(8, ['bug', 'fixed-in:5000', 'loop-actionable'], {
        closedAt: '2026-12-01T00:00:00Z',
      }),
    );
    assert.equal(e.group, 'ready');
  });

  it('sees a merged PR that links the issue', () => {
    const prs = [
      {number: 90, body: 'Work order: #9', mergedAt: '2026-12-05T00:00:00Z'},
    ];
    const e = classifyIssue(issue(9, ['bug']), {prs});
    assert.equal(e.group, 'other');
    assert.deepEqual(e.linkedBy, [90]);
    // A PR that merged before the reopen does not count.
    const r = classifyIssue(
      issue(9, ['bug', 'loop-actionable'], {closedAt: '2026-12-06T00:00:00Z'}),
      {prs},
    );
    assert.equal(r.group, 'ready');
  });

  it('groups scoped issues and enhancements', () => {
    assert.equal(
      classifyIssue(issue(10, ['scoped', 'bundle:device-android']), {
        kind: 'scoped',
      }).group,
      'device',
    );
    assert.equal(
      classifyIssue(issue(11, ['scoped']), {kind: 'scoped'}).group,
      'scoped',
    );
    assert.equal(
      classifyIssue(issue(12, ['enhancement']), {kind: 'enhancement'}).group,
      'owner',
    );
    assert.equal(
      classifyIssue(issue(13, ['enhancement', 'brief:approved']), {
        kind: 'enhancement',
      }).group,
      'ready',
    );
  });
});

describe('staleCheck', () => {
  const facts = {
    today: '2026-12-14',
    bayaan: {
      5: {state: 'closed', merged: true},
      6: {state: 'open', merged: false},
    },
    production: {android: 4924, ios: 3774},
  };

  it('re-checks a row whose Bayaan PRs all closed, never closes it', () => {
    const e = classifyRow(
      row(1, 'x', 'close the row when thebayaan/Bayaan#5 merges'),
    );
    const s = staleCheck(e, facts);
    assert.equal(s.stale, true);
    assert.equal(s.action, 'recheck');
  });

  it('keeps a row with one open or unread Bayaan PR', () => {
    const open = classifyRow(
      row(
        2,
        'x',
        'close the row when thebayaan/Bayaan#5 merges; also thebayaan/Bayaan#6',
      ),
    );
    assert.equal(staleCheck(open, facts).stale, false);
    const unread = classifyRow(
      row(3, 'x', 'close the row when thebayaan/Bayaan#7 merges'),
    );
    assert.equal(staleCheck(unread, facts).stale, false);
  });

  it('re-checks a passed date and a RESOLVED row', () => {
    assert.equal(
      staleCheck(classifyRow(row(4, 'x', 'review-by 2026-12-01')), facts).stale,
      true,
    );
    assert.equal(
      staleCheck(classifyRow(row(5, 'x', 'review-by 2027-01-15')), facts).stale,
      false,
    );
    assert.equal(
      staleCheck(classifyRow(row(6, 'x', 'ok', 'RESOLVED')), facts).action,
      'recheck',
    );
  });

  it('sends an issue whose fixed-in build production carries to prod-close', () => {
    const a = classifyIssue(issue(7, ['bug', 'fixed-in:4924', 'android']));
    assert.equal(staleCheck(a, facts).action, 'prod-close');
    const i = classifyIssue(issue(8, ['bug', 'fixed-in:4924', 'ios']));
    assert.equal(staleCheck(i, facts).stale, false);
    const b = classifyIssue(issue(9, ['bug', 'fixed-in:5503']));
    assert.equal(staleCheck(b, facts).stale, false);
  });

  it('comments on an issue that a merged PR links', () => {
    const prs = [
      {number: 90, body: 'Fixes #10', mergedAt: '2026-12-05T00:00:00Z'},
    ];
    const e = classifyIssue(issue(10, ['bug']), {prs});
    assert.equal(staleCheck(e, facts).action, 'comment');
  });
});

describe('the generated Scope blocks', () => {
  it('pass checkScope', () => {
    const e = classifyRow(
      row(
        260,
        'uiautomator cannot see',
        'pending the device check on the Pixel 3',
      ),
    );
    assert.equal(checkScope(deviceScopeBody(e, e.devices[0])).ok, true);
    assert.equal(checkScope(recheckScopeBody(e, 'the date passed')).ok, true);
  });

  it('stay valid when the row names a protected area', () => {
    const e = classifyRow(
      row(261, 'R2 rollout', 'pending the device check on the Pixel 3'),
    );
    assert.equal(checkScope(deviceScopeBody(e, e.devices[0])).ok, true);
  });
});

describe('planActions', () => {
  const facts = {
    today: '2026-12-14',
    bayaan: {},
    production: {android: 4924, ios: 3774},
  };

  it('files stale re-checks first, then device checks, inside the caps', () => {
    const entries = [
      classifyRow(row(1, 'a', 'pending the device check on the Pixel 3')),
      classifyRow(row(2, 'b', 'pending the device check on the Galaxy A10s')),
      classifyRow(row(3, 'c', 'pending the device check on the test iPhone')),
      ...[4, 5, 6, 7, 8].map(id => classifyRow(row(id, 'r', 'ok', 'RESOLVED'))),
    ];
    const p = planActions(entries, facts);
    assert.deepEqual(
      p.files.map(f => `${f.type}:${f.td}`),
      [
        'recheck:4',
        'recheck:5',
        'recheck:6',
        'recheck:7',
        'device:1',
        'device:2',
      ],
    );
    assert.equal(p.files[5].bundle, 'device-android');
    assert.equal(p.skipped.length, 2);
  });

  it('uses the ios bundle for an iPhone check, and skips a row with no device', () => {
    const p = planActions(
      [
        classifyRow(row(1, 'a', 'pending the device check on the test iPhone')),
        classifyRow(row(2, 'b', 'pending the device check')),
      ],
      facts,
    );
    assert.equal(p.files[0].bundle, 'device-ios');
    assert.match(p.skipped[0].why, /no device/);
  });

  it('never plans a close', () => {
    const p = planActions(
      [classifyIssue(issue(7, ['bug', 'fixed-in:4924', 'android']))],
      facts,
    );
    assert.equal(p.prodClose.length, 1);
    assert.equal(p.files.length + p.comments.length, 0);
    assert.equal(Object.keys(p).includes('close'), false);
  });
});

describe('the owner item', () => {
  it('is null with no owner wait', () => {
    assert.equal(ownerItem([], {week: '2026-12-14'}), null);
  });

  it('holds every owner wait as a numbered list with one key', () => {
    const groups = groupEntries([
      classifyIssue(issue(3, ['bug', 'needs-decision'])),
      classifyRow(row(53, 'QF client', 'the owner decides')),
    ]);
    const o = ownerItem(ownerWaits(groups), {week: '2026-12-14'});
    assert.equal(o.key, 'weekly-unblock');
    assert.match(o.title, /2 owner waits/);
    assert.match(o.body, /^1\. \*\*TECH_DEBT #53\*\*/m);
    assert.match(o.body, /^2\. \*\*#3\*\*/m);
    assert.match(o.body, /A go \/ B wait \/ C drop/);
    assert.ok(o.body.startsWith(MARKER));
    assert.match(o.reply, /1A 2B 3C/);
  });

  it('uses the policy key', () => {
    const o = ownerItem([classifyRow(row(1, 'x', 'the owner decides'))], {
      week: 'w',
      policy: {unblockPass: {ownerKey: 'other-key'}},
    });
    assert.equal(o.key, 'other-key');
  });
});

describe('the summary and the helpers', () => {
  it('prints every group with its count', () => {
    const lines = summaryLines(
      groupEntries([classifyRow(row(1, 'x', 'the owner decides'))]),
    );
    assert.match(lines[0], /^UNBLOCK: 1 items — 1 wait, 0 do not wait/);
    for (const g of [...WAIT_GROUPS, ...FLOW_GROUPS])
      assert.ok(
        lines.some(l => l.startsWith(`${g}: `)),
        g,
      );
  });

  it('gives the Monday of the week', () => {
    assert.equal(weekOf(new Date('2026-12-12T12:00:00Z')), '2026-12-07');
    assert.equal(weekOf(new Date('2026-12-14T12:00:00Z')), '2026-12-14');
  });
});

describe('the real register and policy', () => {
  it('classify every open row into a known group', () => {
    const md = readFileSync(join(ROOT, 'TECH_DEBT.md'), 'utf8');
    const entries = collectEntries({md, issuesByLabel: {scoped: [], bug: []}});
    assert.ok(entries.length > 10);
    const known = new Set([...WAIT_GROUPS, ...FLOW_GROUPS]);
    for (const e of entries)
      assert.ok(known.has(e.group), `${e.ref} ${e.group}`);
  });

  it('read the unblockPass block of the policy', () => {
    const policy = JSON.parse(
      readFileSync(
        join(ROOT, 'docs/operations/auto-sprint-policy.json'),
        'utf8',
      ),
    );
    const cfg = unblockRules(policy);
    assert.equal(typeof cfg.ownerKey, 'string');
    assert.ok(cfg.maxRechecksPerRun >= 0);
    assert.ok(cfg.maxDeviceChecksPerRun >= 0);
    assert.ok(Array.isArray(cfg.issueLabels));
  });
});
