// @ai
// Unit tests for scripts/lib/digest-freshness.mjs (Steward section 1c): the lost-run
// cases. A missed digest is fired again; a fire that did not help escalates; a missed
// Mac task becomes an owner-queue item; a proposal that waits 48 hours escalates.
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  freshness,
  isoWeekMonday,
  newestKey,
  parseFires,
  proposalRot,
  RECORDS,
  waitingPrs,
} from '../lib/digest-freshness.mjs';

const H = 3600000;
const byName = vs => Object.fromEntries(vs.map(v => [v.name, v]));
const paths = [
  'planning/digests/2026-12-01.md',
  'planning/digests/2026-11-30.md',
  'planning/retro-week-2026-W48.md',
  'planning/dreams/2026-11-29.md',
  'planning/retro-sprint-52.md',
];

describe('the dates', () => {
  it('isoWeekMonday', () => {
    assert.equal(isoWeekMonday(2026, 48), '2026-11-23');
    assert.equal(isoWeekMonday(2026, 1), '2025-12-29');
  });
  it('newestKey reads only the files of the record', () => {
    assert.equal(newestKey(RECORDS[0], paths), '2026-12-01');
    assert.equal(newestKey(RECORDS[1], paths), '2026-W48');
    assert.equal(newestKey(RECORDS[2], paths), '2026-11-29');
  });
  it('the retro of W48 makes the next one due on Saturday 2026-12-05 08:00 PST', () => {
    assert.equal(
      new Date(RECORDS[1].due('2026-W48')).toISOString(),
      '2026-12-05T16:00:00.000Z',
    );
  });
});

describe('freshness: the lost-run cases', () => {
  // The page of 12-01 makes the page of 12-02 due on 12-03 07:00 PST = 15:00Z; late at 19:00Z.
  it('on time: nothing to do', () => {
    const v = byName(
      freshness({paths, now: Date.parse('2026-12-03T18:00:00Z')}),
    );
    assert.equal(v.digest.action, 'none');
    assert.equal(v.retro.action, 'none');
    assert.equal(v.dream.action, 'none');
  });
  it('a missed digest is fired again', () => {
    const v = byName(
      freshness({paths, now: Date.parse('2026-12-03T19:30:00Z')}),
    );
    assert.equal(v.digest.late, true);
    assert.equal(v.digest.action, 'fire');
    assert.equal(v.digest.routine, 'qariah-daily-digest');
  });
  it('a missed digest that was fired in the last 24 h escalates; it is not fired again', () => {
    const now = Date.parse('2026-12-03T23:30:00Z');
    const v = byName(freshness({paths, now, fires: {digest: now - 4 * H}}));
    assert.equal(v.digest.action, 'escalate');
  });
  it('an old fire (more than 24 h) is fired again', () => {
    const now = Date.parse('2026-12-04T23:30:00Z');
    assert.equal(
      byName(freshness({paths, now, fires: {digest: now - 30 * H}})).digest
        .action,
      'fire',
    );
  });
  it('a dream pass waits for its Monday and Tuesday retries before it is late', () => {
    // Due 12-06 17:00Z. On Monday 12-07 and on Tuesday 12-08 16:00 PST it is not late yet.
    for (const now of ['2026-12-07T18:00:00Z', '2026-12-09T00:30:00Z']) {
      const v = byName(freshness({paths, now: Date.parse(now)}));
      assert.equal(v.dream.action, 'none', now);
    }
  });
  it('a missed Mac dream pass becomes an owner-queue item, never a fire', () => {
    // The dream of 11-29 makes the next due 12-06 09:00 PST = 17:00Z, late 56 h later
    // (12-09 01:00Z, after the Monday and Tuesday retries).
    const v = byName(
      freshness({paths, now: Date.parse('2026-12-09T02:00:00Z')}),
    );
    assert.equal(v.dream.action, 'owner-item');
    assert.equal(v.dream.task, 'claude-dream-pass');
  });
  it('a record that never ran is late from its bootstrap time', () => {
    const v = byName(
      freshness({
        paths: [],
        now: Date.parse('2026-11-28T20:00:00Z'),
        bootstrap: {digest: '2026-11-28T15:00:00Z'},
      }),
    );
    assert.equal(v.digest.action, 'fire');
    assert.equal(v.retro.action, 'none');
  });
  it('parseFires keeps the newest fire of each record', () => {
    const f = parseFires([
      {body: 'catch-up fired record=digest at=2026-12-03T19:00:00Z trigger=t'},
      {body: 'catch-up fired record=digest at=2026-12-03T23:00:00Z trigger=t'},
      {body: 'run-health task=triage'},
    ]);
    assert.equal(f.digest, Date.parse('2026-12-03T23:00:00Z'));
  });
});

describe('proposalRot: a proposal never rots', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const item = o => ({
    number: 1,
    title: 'x',
    run: 'triage',
    escalated: false,
    createdAt: '2026-11-30T00:00:00Z',
    ...o,
  });
  it('escalates a retro item that waits 48 hours', () => {
    const r = proposalRot({items: [item({run: 'retro'})], prs: [], now});
    assert.deepEqual(
      r.escalate.map(e => e.number),
      [1],
    );
  });
  it('escalates an item that names a PR; not an escalated or a young item, not a plain finding', () => {
    const r = proposalRot({
      items: [
        item({number: 2, title: 'Review and merge PR #929'}),
        item({number: 3, run: 'retro', escalated: true}),
        item({number: 4, run: 'retro', createdAt: '2026-12-02T12:00:00Z'}),
        item({number: 5, title: 'Auditor 5020: 11 GB free'}),
      ],
      prs: [],
      now,
    });
    assert.deepEqual(
      r.escalate.map(e => e.number),
      [2],
    );
  });
  it('files an item for an old retro PR that no item names', () => {
    const prs = [
      {
        number: 929,
        state: 'open',
        title: 'retro',
        head: {ref: 'retro/week-2026-W46'},
        created_at: '2026-11-14T00:00:00Z',
      },
      {
        number: 930,
        state: 'open',
        title: 'retro',
        head: {ref: 'retro/week-2026-W47'},
        created_at: '2026-11-14T00:00:00Z',
      },
      {
        number: 931,
        state: 'open',
        title: 'feature',
        head: {ref: 'qariah/x'},
        created_at: '2026-11-14T00:00:00Z',
      },
    ];
    const r = proposalRot({
      items: [item({title: 'Review and merge the pipeline retro PR #930'})],
      prs,
      now,
    });
    assert.deepEqual(
      r.file.map(f => f.number),
      [929],
    );
  });
});

// @ai #1317 and #1328 (2026-11-30): the digest routine ran at 07:10 PT, SUCCEEDED and opened PR
// #1312 (digest/2026-11-29). The record was late on qariah-main only because #1312 did not merge,
// and the Steward asked the owner to press "Run now". A run that opened a records PR is not late.
describe('freshness: a records PR that waits to merge (merge-waits)', () => {
  const main = [
    'planning/digests/2026-11-28.md',
    'planning/retro-week-2026-W48.md',
    'planning/dreams/2026-11-29.md',
  ];
  const pr = (number, ref, o = {}) => ({
    number,
    state: 'open',
    title: ref,
    head: {ref},
    created_at: '2026-11-30T15:10:44Z',
    html_url: `https://github.com/o/r/pull/${number}`,
    ...o,
  });
  const now = Date.parse('2026-12-01T01:04:23Z'); // the Steward run that filed #1328

  it('the #1312 case: the late digest names the PR; it is not a fire, not an escalation', () => {
    const v = byName(
      freshness({paths: main, now, prs: [pr(1312, 'digest/2026-11-29')]}),
    );
    assert.equal(v.digest.late, true);
    assert.equal(v.digest.action, 'merge-waits');
    assert.equal(v.digest.pr.number, 1312);
    assert.equal(v.digest.pr.branch, 'digest/2026-11-29');
    assert.equal(v.digest.trigger, undefined);
    assert.match(v.digest.why, /PR #1312/);
    assert.match(v.digest.why, /merge waits/);
  });
  it('without the PR the same digest is fired (the old rule still holds for a real miss)', () => {
    assert.equal(
      byName(freshness({paths: main, now, prs: []})).digest.action,
      'fire',
    );
  });
  it('a catch-up fire in the last 24 h does not turn a waiting PR into an escalation', () => {
    const v = byName(
      freshness({
        paths: main,
        now,
        fires: {digest: now - 4 * H},
        prs: [pr(1312, 'digest/2026-11-29')],
      }),
    );
    assert.equal(v.digest.action, 'merge-waits');
  });
  it('a PR whose record is not newer than qariah-main does not count', () => {
    const v = byName(
      freshness({
        paths: main,
        now,
        prs: [pr(1241, 'digest/2026-11-27'), pr(1284, 'digest/2026-11-28')],
      }),
    );
    assert.equal(v.digest.action, 'fire');
    assert.equal(v.digest.waiting, undefined);
  });
  it('a closed PR, or a PR of another branch, does not count', () => {
    const v = byName(
      freshness({
        paths: main,
        now,
        prs: [
          pr(1312, 'digest/2026-11-29', {state: 'closed'}),
          pr(1313, 'qariah/digest-2026-11-29'),
        ],
      }),
    );
    assert.equal(v.digest.action, 'fire');
  });
  it('a run that is late even with its waiting PR keeps its action and lists the PR', () => {
    // The 11-29 page waits in #1312, but the 11-30 page was due 12-01 07:00 PST = 15:00Z (+4 h).
    const late = Date.parse('2026-12-01T20:00:00Z');
    const v = byName(
      freshness({paths: main, now: late, prs: [pr(1312, 'digest/2026-11-29')]}),
    );
    assert.equal(v.digest.action, 'fire');
    assert.deepEqual(
      v.digest.waiting.map(w => w.number),
      [1312],
    );
  });
  it('two waiting PRs: the oldest is the one that holds the next record', () => {
    const late = Date.parse('2026-12-01T20:00:00Z');
    const v = byName(
      freshness({
        paths: main,
        now: late,
        prs: [pr(1340, 'digest/2026-11-30'), pr(1312, 'digest/2026-11-29')],
      }),
    );
    assert.equal(v.digest.action, 'merge-waits');
    assert.equal(v.digest.pr.number, 1312);
    assert.deepEqual(
      v.digest.waiting.map(w => w.number),
      [1312, 1340],
    );
  });
  it('a Mac dream pass with a waiting PR is not an owner item', () => {
    const late = Date.parse('2026-12-09T02:00:00Z');
    const v = byName(
      freshness({paths: main, now: late, prs: [pr(1400, 'dream/2026-12-06')]}),
    );
    assert.equal(v.dream.action, 'merge-waits');
    assert.equal(v.dream.task, undefined);
  });
  it('a retro PR on its week branch counts', () => {
    // W48 makes W49 due on Saturday 2026-12-05 08:00 PST = 16:00Z, late at 22:00Z.
    const late = Date.parse('2026-12-05T23:00:00Z');
    const v = byName(
      freshness({
        paths: main,
        now: late,
        prs: [pr(1401, 'retro/week-2026-W49')],
      }),
    );
    assert.equal(v.retro.action, 'merge-waits');
    assert.equal(v.retro.pr.key, '2026-W49');
  });
  it('waitingPrs reads only the branch of the record, oldest first', () => {
    const prs = [
      pr(3, 'digest/2026-12-01'),
      pr(2, 'digest/2026-11-30'),
      pr(4, 'dream/2026-12-01'),
      pr(5, 'retro/week-2026-W49'),
    ];
    assert.deepEqual(
      waitingPrs(RECORDS[0], '2026-11-29', prs).map(w => [w.number, w.key]),
      [
        [2, '2026-11-30'],
        [3, '2026-12-01'],
      ],
    );
    assert.deepEqual(
      waitingPrs(RECORDS[1], '2026-W48', prs).map(w => w.number),
      [5],
    );
    assert.deepEqual(waitingPrs(RECORDS[0], null, prs).length, 2);
  });
});
