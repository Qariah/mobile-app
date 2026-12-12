// @ai
// Close when done (owner, 2026-12-10): scripts/lib/auto-close.mjs, scripts/auto-close.mjs,
// and the close paths that follow the rule (work-merged, work-close, the picker, prod-close).
// Owner rule: "I want the graph and pipeline to automatically mark things as closed once
// they're completed. And if I find out that it's not done correctly, I will just have it
// reopen or open a new one."

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  AUTO_CLOSE_RE,
  RULES,
  autoCloseNote,
  closesByItself,
  dispatchIssueOf,
  freshDoneNote,
  isFresh,
  planAutoClose,
  prsNamedBy,
  ruleFor,
  staleBefore,
  staleFixedIn,
  wasReopened,
} from '../lib/auto-close.mjs';
import {sweep} from '../auto-close.mjs';
import {
  adoptedCloseLine,
  changesAppPaths,
  closeFor,
  mergedPlan,
} from '../work-merged.mjs';
import {pickable, reopenLine} from '../lib/work-priority.mjs';
import {digestReplyLine, needsYouLines} from '../lib/owner-queue.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSION = 'local_11111111-2222-3333-4444-555555555555';
const note = (outcome, prs = '#1') =>
  `<!-- close-note v1 -->\noutcome: ${outcome}\nprs: ${prs}\nwent-wrong: none\nowner-interventions: 0 — none\nlesson: none\n`;

describe('the stale line: reopen = redo', () => {
  it('an open issue with closed_at was reopened; evidence before it is stale', () => {
    const i = {state: 'open', closedAt: '2026-12-10T10:00:00Z'};
    assert.equal(wasReopened(i), true);
    assert.equal(staleBefore(i), Date.parse('2026-12-10T10:00:00Z'));
    assert.equal(isFresh('2026-12-10T09:59:59Z', i), false);
    assert.equal(isFresh('2026-12-10T10:00:00Z', i), false);
    assert.equal(isFresh('2026-12-10T10:00:01Z', i), true);
  });
  it('a never-closed issue and a closed issue have no stale line', () => {
    assert.equal(wasReopened({state: 'open'}), false);
    assert.equal(
      wasReopened({state: 'closed', closedAt: '2026-12-10T10:00:00Z'}),
      false,
    );
    assert.equal(isFresh('2020-01-01T00:00:00Z', {state: 'open'}), true);
    assert.equal(isFresh('', {state: 'open'}), false);
  });
  it('a DONE close note before the reopen does not count', () => {
    const i = {state: 'open', closedAt: '2026-12-10T10:00:00Z'};
    const comments = [
      {body: note('DONE'), createdAt: '2026-12-10T09:59:00Z'},
      {body: note('PARTIAL'), createdAt: '2026-12-10T11:00:00Z'},
    ];
    assert.equal(freshDoneNote(comments, i), null);
    comments.push({
      body: note('DONE', '#7'),
      createdAt: '2026-12-10T12:00:00Z',
    });
    assert.deepEqual(freshDoneNote(comments, i).note.prs, [7]);
  });
  it('a fixed-in label from before the reopen is stale; one after it is not', () => {
    const closedAt = '2026-12-10T10:00:00Z';
    assert.equal(
      staleFixedIn({closedAt, stampedAt: Date.parse('2026-12-09T00:00:00Z')}),
      true,
    );
    assert.equal(staleFixedIn({closedAt, stampedAt: null}), true);
    assert.equal(
      staleFixedIn({closedAt, stampedAt: Date.parse('2026-12-11T00:00:00Z')}),
      false,
    );
    assert.equal(staleFixedIn({closedAt: null, stampedAt: null}), false);
  });
});

describe('the rule of an item', () => {
  it('names the PRs of the reply, the title and the do line; never an upstream item', () => {
    assert.deepEqual(
      prsNamedBy({reply: 'merged #1443', title: 'Finish the retro PR #1443'}),
      [1443],
    );
    assert.deepEqual(
      prsNamedBy({
        title: 'x',
        do: 'Review https://github.com/omar-zarka/qariah-v2/pull/12 and PR #13',
      }),
      [12, 13],
    );
    assert.deepEqual(
      prsNamedBy({key: 'upstream-review-551', title: 'Bayaan PR #551'}),
      [],
    );
    assert.deepEqual(prsNamedBy({title: 'Anomaly #1504', reply: 'done'}), []);
  });
  it('picks the rule from the key first, then the PR, then the session', () => {
    assert.equal(
      ruleFor({key: 'dispatcher-heartbeat', title: 'PR #1'}),
      'heartbeat-fresh',
    );
    assert.equal(ruleFor({key: 'dispatch-1200'}), 'answer-delivered');
    assert.equal(ruleFor({key: 'dispatch-failed-1200'}), 'answer-delivered');
    assert.equal(dispatchIssueOf('dispatch-failed-1200'), 1200);
    assert.equal(ruleFor({key: 'x', reply: 'merged #9'}), 'pr-merged');
    assert.equal(
      ruleFor({key: 'x', kind: 'action', session: SESSION}),
      'session-done',
    );
    assert.equal(ruleFor({key: 'x', kind: 'decision', session: SESSION}), null);
    assert.equal(ruleFor({key: 'x', kind: 'action'}), null);
  });
  it('says in one line how the item closes', () => {
    assert.equal(
      closesByItself({key: 'x', reply: 'merged #1443'}),
      'closes by itself when #1443 merges',
    );
    assert.match(closesByItself({key: 'dispatcher-heartbeat'}), /heartbeat/);
    assert.equal(closesByItself({key: 'x', kind: 'action'}), '');
  });
});

describe('planAutoClose', () => {
  const open = (o = {}) => ({
    number: 1,
    state: 'open',
    key: 'x',
    kind: 'action',
    asked: '2026-12-10T00:00:00Z',
    comments: [],
    ...o,
  });

  it('pr-merged: closes when every named PR merged; names each PR', () => {
    const item = open({reply: 'merged #1443', title: 'Finish PR #1443'});
    const p = planAutoClose(item, {
      prs: {
        1443: {
          merged: true,
          mergedAt: '2026-12-10T05:00:00Z',
          base: 'qariah-main',
        },
      },
    });
    assert.equal(p.close, true);
    assert.equal(p.rule, 'pr-merged');
    assert.match(
      p.checked,
      /PR #1443 merged into qariah-main at 2026-12-10T05:00:00Z/,
    );
  });
  it('pr-merged: keeps an item whose PR is open, closed unmerged, or not read', () => {
    const item = open({reply: 'merged #5'});
    assert.equal(
      planAutoClose(item, {prs: {5: {merged: false, state: 'open'}}}).close,
      false,
    );
    assert.match(
      planAutoClose(item, {prs: {5: {merged: false, state: 'closed'}}}).why,
      /closed, not merged/,
    );
    assert.match(planAutoClose(item, {prs: {}}).why, /#5 not read/);
  });
  it('pr-merged: a PR that merged before the reopen does not close it again', () => {
    const item = open({reply: 'merged #5', closedAt: '2026-12-10T06:00:00Z'});
    const p = planAutoClose(item, {
      prs: {5: {merged: true, mergedAt: '2026-12-10T05:00:00Z'}},
    });
    assert.equal(p.close, false);
    assert.match(p.why, /before the reopen/);
  });
  it('heartbeat-fresh: closes on a fresh heartbeat; keeps on a stale one or one before the reopen', () => {
    const item = open({key: 'dispatcher-heartbeat', kind: 'info'});
    const ok = {ok: true, at: '2026-12-10T08:00:00Z', ageMin: 4};
    assert.equal(planAutoClose(item, {heartbeat: ok}).close, true);
    assert.match(planAutoClose(item, {heartbeat: ok}).checked, /4 minutes old/);
    assert.equal(
      planAutoClose(item, {
        heartbeat: {ok: false, at: '2026-12-10T05:00:00Z', ageMin: 190},
      }).close,
      false,
    );
    assert.equal(
      planAutoClose(
        {...item, closedAt: '2026-12-10T09:00:00Z'},
        {heartbeat: ok},
      ).close,
      false,
    );
    assert.equal(planAutoClose(item, {}).close, false);
  });
  it('answer-delivered: closes when no answer waits and a session got it after the ask', () => {
    const item = open({key: 'dispatch-1200', kind: 'action'});
    const got = {mode: 'new-session', to: 'cli_x', at: '2026-12-10T02:00:00Z'};
    assert.equal(
      planAutoClose(item, {dispatch: {pending: 0, markers: [got]}}).close,
      true,
    );
    assert.equal(
      planAutoClose(item, {dispatch: {pending: 1, markers: [got]}}).close,
      false,
    );
    assert.equal(
      planAutoClose(item, {
        dispatch: {
          pending: 0,
          markers: [{...got, mode: 'owner-item', to: '#9'}],
        },
      }).close,
      false,
      'the marker of this item itself is not a delivery',
    );
    assert.equal(
      planAutoClose(item, {
        dispatch: {pending: 0, markers: [{...got, at: '2026-12-09T00:00:00Z'}]},
      }).close,
      false,
      'a delivery before the ask is not this one',
    );
  });
  it('session-done: closes when the work order of the session has a DONE note after the ask', () => {
    const item = open({kind: 'action', session: SESSION});
    const orders = [
      {
        number: 77,
        comments: [
          {body: note('DONE', '#78'), createdAt: '2026-12-10T03:00:00Z'},
        ],
      },
    ];
    const p = planAutoClose(item, {orders});
    assert.equal(p.close, true);
    assert.match(p.checked, /work order #77 with outcome DONE/);
    assert.ok(p.evidence.includes('PR #78'));
    assert.equal(
      planAutoClose(item, {
        orders: [
          {
            number: 77,
            comments: [
              {body: note('PARTIAL'), createdAt: '2026-12-10T03:00:00Z'},
            ],
          },
        ],
      }).close,
      false,
    );
  });
  it('a DONE close note on the item itself closes any kind', () => {
    const item = open({
      kind: 'decision',
      comments: [{body: note('DONE', '#5'), createdAt: '2026-12-10T01:00:00Z'}],
    });
    const p = planAutoClose(item, {});
    assert.equal(p.close, true);
    assert.equal(p.rule, 'session-done');
  });
  it('no rule: the item stays for the Steward', () => {
    assert.equal(
      planAutoClose(open({title: 'Clear the under-13 groups'}), {}).close,
      false,
    );
  });
});

describe('the close note', () => {
  it('names the rule, the check and the evidence, and says how to undo it', () => {
    const t = autoCloseNote({
      rule: 'pr-merged',
      checked: 'PR #5 merged into qariah-main at 2026-12-10T05:00:00Z',
      evidence: ['PR #5'],
      at: '2026-12-10T06:00:00Z',
    });
    assert.match(t, AUTO_CLOSE_RE);
    assert.equal(t.match(AUTO_CLOSE_RE)[1], 'pr-merged');
    assert.match(t, /- Checked: PR #5 merged/);
    assert.match(t, /- Evidence: PR #5\./);
    assert.match(t, /Reopen this issue/);
    assert.throws(() => autoCloseNote({rule: 'guess', checked: 'x'}));
  });
});

describe('the sweep', () => {
  const issues = () => [
    {
      number: 10,
      title: 'Review and merge PR #5',
      state: 'open',
      body: '<!-- owner-queue:proposal-pr-5 -->\n\n- kind: action\n- asked: 2026-12-10T00:00:00Z\n\n## Reply\n\nmerged #5\n',
      labels: [{name: 'owner-queue'}, {name: 'action'}],
      createdAt: '2026-12-10T00:00:00Z',
      closedAt: null,
    },
    {
      number: 11,
      title: 'Clear the age groups in Play Console',
      state: 'open',
      body: '<!-- owner-queue:play-age -->\n\n- kind: action\n\n## Reply\n\ndone\n',
      labels: [{name: 'owner-queue'}, {name: 'action'}],
      createdAt: '2026-12-10T00:00:00Z',
      closedAt: null,
    },
  ];
  const reads = {
    comments: () => [],
    pr: () => ({
      merged: true,
      mergedAt: '2026-12-10T05:00:00Z',
      state: 'closed',
      base: 'qariah-main',
    }),
  };
  it('closes only the item whose check passes, with the note', async () => {
    const closed = [];
    const rows = await sweep({
      issues,
      reads,
      close: (n, t) => closed.push([n, t]),
      now: () => Date.parse('2026-12-10T06:00:00Z'),
    });
    assert.deepEqual(
      rows.map(r => [r.number, r.close]),
      [
        [10, true],
        [11, false],
      ],
    );
    assert.equal(closed.length, 1);
    assert.equal(closed[0][0], 10);
    assert.match(closed[0][1], /rule=pr-merged at=2026-12-10T06:00:00Z/);
  });
  it('a dry run closes nothing', async () => {
    const closed = [];
    await sweep({issues, reads, close: n => closed.push(n), dry: true});
    assert.deepEqual(closed, []);
  });
  it('a failed read keeps the item and says why', async () => {
    const rows = await sweep({
      issues: () => [issues()[0]],
      reads: {
        ...reads,
        pr: () => {
          throw new Error('HTTP 502');
        },
      },
      close: () => assert.fail('no close'),
    });
    assert.equal(rows[0].close, false);
  });
});

describe('work-merged: close when done, reopen = redo', () => {
  const pr = {
    number: 20,
    merged: true,
    mergedAt: '2026-12-10T05:00:00Z',
    baseRefName: 'qariah-main',
    body: '### Verification\n\nWork order: #30\n',
  };
  const L = (...n) => n.map(name => ({name}));
  const adopted = (o = {}) => ({
    number: 30,
    state: 'open',
    body: 'A scoped TECH_DEBT row',
    labels: L('work-order', 'scoped'),
    comments: [],
    ...o,
  });
  it('pipeline paths are not app paths', () => {
    assert.equal(
      changesAppPaths(['scripts/a.mjs', 'docs/b.md', '.github/c.yml']),
      false,
    );
    assert.equal(changesAppPaths(['scripts/a.mjs', 'app/index.tsx']), true);
  });
  it('an adopted issue whose PR changes no app file closes', () => {
    const p = mergedPlan(pr, adopted(), {paths: ['scripts/a.mjs']});
    assert.equal(p.keepOpen, false);
    assert.equal(p.adopted, true);
  });
  it('an adopted issue whose PR changes app files waits for production', () => {
    assert.equal(
      mergedPlan(pr, adopted(), {paths: ['app/x.tsx']}).keepOpen,
      true,
    );
    assert.equal(mergedPlan(pr, adopted(), {paths: null}).keepOpen, true);
  });
  it('an adopted owner-queue item closes; one with not-before waits', () => {
    const q = adopted({labels: L('work-order', 'owner-queue')});
    assert.equal(mergedPlan(pr, q, {paths: ['app/x.tsx']}).keepOpen, false);
    assert.equal(
      mergedPlan(pr, {...q, body: '- kind: info\n- not-before: build>5300\n'})
        .keepOpen,
      true,
    );
  });
  it('an issue reopened after the merge is skipped: a reopen asks for new work', () => {
    const p = mergedPlan(pr, adopted({closedAt: '2026-12-10T06:00:00Z'}), {
      paths: ['scripts/a.mjs'],
    });
    assert.equal(p.act, 'skip');
    assert.match(p.why, /reopened/);
    assert.equal(
      mergedPlan(
        {...pr, mergedAt: '2026-12-10T07:00:00Z'},
        adopted({closedAt: '2026-12-10T06:00:00Z'}),
        {
          paths: ['scripts/a.mjs'],
        },
      ).act,
      'close',
      'a merge after the reopen is new work',
    );
  });
  it('closeFor closes an adopted issue with the DONE note and the close line', () => {
    const calls = [];
    const r = closeFor(pr, {
      deps: {
        getIssue: () => adopted(),
        prPaths: () => ['scripts/a.mjs'],
        policy: () => ({}),
        closeIssue: (n, o) => calls.push(['close', n, o.comment]),
        commentOnIssue: n => calls.push(['comment', n]),
        removeIssueLabel: (n, l) => calls.push(['unlabel', n, l]),
      },
    });
    assert.equal(r.act, 'closed');
    assert.equal(calls[0][0], 'close');
    assert.match(calls[0][2], /outcome: DONE/);
    assert.match(calls[0][2], /Closed by itself: PR #20 merged/);
    assert.deepEqual(calls[1], ['unlabel', 30, 'work-order']);
    assert.match(adoptedCloseLine(20, 'x'), /Reopen this issue/);
  });
});

describe('the picker takes a reopened issue again', () => {
  const merged = [
    {number: 1177, body: 'Fixes #911', mergedAt: '2026-12-01T00:00:00Z'},
  ];
  const L = (...n) => n.map(name => ({name}));
  it('an old PR and an old fixed-in label do not skip a reopened issue', () => {
    const i = {
      number: 911,
      state: 'OPEN',
      closedAt: '2026-12-05T00:00:00Z',
      labels: L('scoped', 'fixed-in:5140'),
    };
    assert.ok(reopenLine(i) > -Infinity);
    const p = pickable(i, {mergedPrs: merged});
    assert.equal(p.ok, true);
    assert.match(p.why, /reopened/);
  });
  it('a PR that merged after the reopen still skips it', () => {
    const i = {
      number: 911,
      state: 'open',
      closedAt: '2026-11-30T00:00:00Z',
      labels: [],
    };
    assert.equal(pickable(i, {mergedPrs: merged}).ok, false);
  });
  it('an issue never closed keeps the old rules', () => {
    assert.equal(pickable({number: 911, labels: L('fixed-in:5140')}).ok, false);
    assert.equal(
      pickable({number: 911, labels: []}, {mergedPrs: merged}).ok,
      false,
    );
  });
});

describe('the owner sees no reply line for an item that closes by itself', () => {
  const item = o => ({
    number: 1444,
    title: 'Finish the retro PR #1443',
    key: 'retro-pr-2026-w49',
    kind: 'action',
    priority: 'P2',
    reply: 'merged #1443',
    createdAt: '2026-12-10T00:00:00Z',
    ...o,
  });
  it('the digest and the card say how it closes', () => {
    assert.equal(
      digestReplyLine(item()),
      '(no reply needed: it closes by itself when #1443 merges)',
    );
    assert.match(
      needsYouLines([item()])[0],
      /— no reply needed: it closes by itself when #1443 merges$/,
    );
    assert.equal(
      digestReplyLine(
        item({title: 'x', reply: 'Nothing to reply. It closes by itself.'}),
      ),
      '(no reply needed: Nothing to reply. It closes by itself.)',
    );
  });
});

describe('the policy, the docs and the workflow carry the rule', () => {
  const policy = JSON.parse(
    readFileSync(join(ROOT, 'docs/operations/auto-sprint-policy.json'), 'utf8'),
  );
  it('the policy has the owner quote, the date and every rule', () => {
    assert.match(
      policy.autoClose.ownerQuote,
      /automatically mark things as closed/,
    );
    assert.equal(policy.autoClose.decidedOn, '2026-12-10');
    assert.equal(policy.autoClose.reopenMeansRedo, true);
    for (const r of RULES) assert.ok(policy.autoClose.rules[r], r);
  });
  it('graph-v2 has the section', () => {
    const doc = readFileSync(join(ROOT, 'docs/operations/graph-v2.md'), 'utf8');
    assert.match(doc, /### Close when done \(owner, 2026-12-10\)/);
  });
  it('a workflow runs the sweep every hour and after each merge', () => {
    const wf = readFileSync(
      join(ROOT, '.github/workflows/auto-close.yml'),
      'utf8',
    );
    assert.match(wf, /cron: '41 \* \* \* \*'/);
    assert.match(wf, /types: \[closed\]/);
    assert.match(wf, /merged == true/);
    assert.match(wf, /node scripts\/auto-close\.mjs sweep/);
  });
});

describe('the close-note copy in scripts/lib/auto-close.mjs', () => {
  it('reads the outcome and the PRs as scripts/work-lib.mjs does', async () => {
    const {parseCloseNote} = await import('../lib/auto-close.mjs');
    const lib = await import('../work-lib.mjs');
    const t = lib.renderCloseNote({outcome: 'DONE', prs: [5, 6]});
    assert.deepEqual(parseCloseNote(t), {
      outcome: lib.parseCloseNote(t).outcome,
      prs: lib.parseCloseNote(t).prs,
    });
    assert.equal(parseCloseNote('no note'), null);
  });
});
