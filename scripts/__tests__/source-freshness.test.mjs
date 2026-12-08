// @ai
// Unit tests for scripts/lib/source-freshness.mjs (the SOURCES block of the daily card).
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  activeSources,
  collectorKey,
  evaluate,
  heartbeatFromBodies,
  freshnessLines,
  lastGreenRuns,
  matchesSource,
  newestItem,
  parseFailedSteps,
  queuePlan,
  quietBody,
  quietTitle,
  shortDate,
} from '../lib/source-freshness.mjs';

// 2026-12-01 21:00 UTC = 13:00 PT on 12-01.
const NOW = Date.parse('2026-12-01T21:00:00Z');
const dAgo = d => new Date(NOW - d * 86_400_000).toISOString();
const TZ = 'America/Los_Angeles';

const POLICY = {
  collectorGreenDays: 2,
  sources: [
    {
      id: 'sentry',
      name: 'Sentry',
      labels: ['sentry'],
      title: '^\\[Sentry ',
      step: 'sentry',
      quietDays: 7,
    },
    {
      id: 'play-reviews',
      name: 'Play reviews',
      labels: ['play-store', 'user-review'],
      step: 'play-reviews',
      quietDays: 21,
    },
    {
      id: 'tf-shot',
      name: 'TF screenshot',
      labels: ['testflight'],
      excludeLabels: ['crash'],
      step: 'testflight-feedback',
      quietDays: 21,
    },
    {
      id: 'support-mail',
      name: 'Support mail',
      labels: ['support-mail'],
      step: null,
      quietDays: 21,
      enabled: false,
    },
  ],
};

describe('the policy block', () => {
  it('the real policy has a limit and labels for each source', () => {
    const p = JSON.parse(
      readFileSync(
        new URL(
          '../../docs/operations/auto-sprint-policy.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ).sourceFreshness;
    assert.ok(p.collectorGreenDays > 0);
    const ids = activeSources(p).map(s => s.id);
    for (const id of [
      'sentry',
      'posthog',
      'play-vitals',
      'play-reviews',
      'appstore-reviews',
      'testflight-screenshot',
      'testflight-crash',
    ])
      assert.ok(ids.includes(id), id);
    for (const s of p.sources) {
      assert.ok(s.quietDays > 0, s.id);
      assert.ok(s.labels.length, s.id);
      assert.ok(s._why, s.id);
      assert.ok((s.name || '').length <= 13, s.id);
      if (s.title) new RegExp(s.title);
    }
  });

  it('a source with enabled: false is left out', () => {
    assert.deepEqual(
      activeSources(POLICY).map(s => s.id),
      ['sentry', 'play-reviews', 'tf-shot'],
    );
  });
});

describe('matchesSource and newestItem', () => {
  const issues = [
    {
      number: 1,
      title: '[Sentry X-1] a',
      labels: [{name: 'sentry'}],
      createdAt: dAgo(3),
    },
    {
      number: 2,
      title: '[Sentry X-2] b',
      labels: ['sentry'],
      createdAt: dAgo(1),
    },
    {
      number: 3,
      title: 'Children privacy',
      labels: ['sentry', 'posthog'],
      createdAt: dAgo(0),
    },
    {
      number: 4,
      title: '[TestFlight crash] c',
      labels: ['testflight', 'crash'],
      createdAt: dAgo(0),
    },
    {
      number: 5,
      title: '[TestFlight screenshot] d',
      labels: ['testflight', 'feedback'],
      createdAt: dAgo(5),
    },
  ];
  it('the title pattern drops an issue that only carries the label', () => {
    assert.equal(newestItem(issues, POLICY.sources[0]).number, 2);
  });
  it('an excluded label drops the issue', () => {
    assert.equal(newestItem(issues, POLICY.sources[2]).number, 5);
    assert.equal(matchesSource(issues[3], POLICY.sources[2]), false);
  });
  it('every label of the source must be on the issue', () => {
    assert.equal(newestItem(issues, POLICY.sources[1]), null);
  });
});

describe('parseFailedSteps', () => {
  it('reads the step ids of the annotation', () => {
    const s = parseFailedSteps([
      'Process completed with exit code 1.',
      'Failed steps: appstore-reviews=failure sentry=cancelled ',
    ]);
    assert.deepEqual([...s], ['appstore-reviews', 'sentry']);
  });
  it('null when no annotation has that form', () => {
    assert.equal(
      parseFailedSteps(['Process completed with exit code 1.']),
      null,
    );
  });
});

describe('lastGreenRuns', () => {
  const steps = ['sentry', 'appstore-reviews'];
  it('a red run is green for the steps that did not fail', () => {
    const g = lastGreenRuns(
      [
        {
          created_at: dAgo(0),
          status: 'completed',
          conclusion: 'failure',
          failedSteps: new Set(['appstore-reviews']),
        },
        {created_at: dAgo(2), status: 'completed', conclusion: 'success'},
      ],
      steps,
    );
    assert.equal(g.get('sentry'), dAgo(0));
    assert.equal(g.get('appstore-reviews'), dAgo(2));
  });
  it('a red run with unknown failed steps is green for no step', () => {
    const g = lastGreenRuns(
      [
        {
          created_at: dAgo(0),
          status: 'completed',
          conclusion: 'failure',
          failedSteps: null,
        },
      ],
      steps,
    );
    assert.equal(g.get('sentry'), null);
  });
  it('a run that is not completed does not count', () => {
    const g = lastGreenRuns(
      [{created_at: dAgo(0), status: 'in_progress', conclusion: null}],
      steps,
    );
    assert.equal(g.get('sentry'), null);
  });
});

describe('evaluate', () => {
  const green = new Map([
    ['sentry', dAgo(0.2)],
    ['play-reviews', dAgo(0.2)],
    ['testflight-feedback', dAgo(3)],
  ]);
  const items = new Map([
    ['sentry', {at: dAgo(1), number: 2}],
    ['play-reviews', {at: dAgo(165), number: 211}],
    ['tf-shot', {at: dAgo(5), number: 5}],
  ]);
  const rows = evaluate({now: NOW, policy: POLICY, items, green});
  const by = id => rows.find(r => r.id === id);

  it('a fresh item and a green run = OK', () => {
    assert.equal(by('sentry').quiet, false);
  });
  it('an item older than the limit = QUIET, also with a green collector', () => {
    assert.equal(by('play-reviews').itemQuiet, true);
    assert.equal(by('play-reviews').collectorDown, false);
    assert.match(
      by('play-reviews').why,
      /no new item for 165 d \(limit 21 d\)/,
    );
  });
  it('no green collector run for 2 days = QUIET, also with a fresh item', () => {
    assert.equal(by('tf-shot').itemQuiet, false);
    assert.equal(by('tf-shot').collectorDown, true);
    assert.equal(by('tf-shot').quiet, true);
  });
  it('a source with no item at all is QUIET', () => {
    const r = evaluate({now: NOW, policy: POLICY, items: new Map(), green})[0];
    assert.equal(r.quiet, true);
    assert.equal(r.why, 'no item found');
  });
});

describe('freshnessLines', () => {
  it('shows the run date only when it differs from the item date', () => {
    const rows = evaluate({
      now: NOW,
      policy: POLICY,
      items: new Map([
        ['sentry', {at: dAgo(0.1), number: 2}],
        ['play-reviews', {at: '2026-06-19T10:00:00Z', number: 211}],
        ['tf-shot', {at: '2026-11-12T10:00:00Z', number: 881}],
      ]),
      green: new Map([
        ['sentry', dAgo(0.1)],
        ['play-reviews', dAgo(0.1)],
        ['testflight-feedback', dAgo(0.1)],
      ]),
    });
    const L = freshnessLines(rows, NOW, TZ);
    assert.deepEqual(L, [
      'Sentry        OK    item today',
      'Play reviews  QUIET item 06-19 · run today',
      'TF screenshot OK    item 11-12 · run today',
      'QUIET: an info item goes to the Steward.',
    ]);
    for (const l of L) assert.ok(l.length <= 42, l);
  });
  it('the owner date, not the UTC date', () => {
    // 05:44 UTC on 12-02 is 21:44 PT on 12-01.
    assert.equal(
      shortDate('2026-12-02T05:44:49Z', Date.parse('2026-12-02T06:00:00Z'), TZ),
      'today',
    );
    assert.equal(shortDate(null, NOW, TZ), 'none');
  });
});

describe('queuePlan', () => {
  const rows = [
    {id: 'sentry', quiet: false},
    {id: 'play-reviews', quiet: true},
    {id: 'tf-shot', quiet: true},
  ];
  it('asks for a QUIET source with no open item, once', () => {
    const p = queuePlan(rows, [{number: 9, key: 'quiet-tf-shot'}]);
    assert.deepEqual(
      p.ask.map(r => r.id),
      ['play-reviews'],
    );
    assert.deepEqual(p.answer, []);
  });
  it('answers the open item of a source that is fresh again', () => {
    const p = queuePlan(rows, [
      {number: 7, key: 'quiet-sentry'},
      {number: 8, key: 'brief-12'},
    ]);
    assert.deepEqual(
      p.answer.map(a => a.number),
      [7],
    );
  });
});

describe('the item text', () => {
  const r = {
    id: 'play-reviews',
    name: 'Play reviews',
    quietDays: 21,
    step: 'play-reviews',
    item: {at: '2026-06-19T10:00:00Z', number: 211},
    lastGreen: dAgo(0.1),
    why: 'no new item for 165 d (limit 21 d)',
  };
  it('the title gives both dates', () => {
    assert.equal(
      quietTitle(r, NOW, TZ),
      'Play reviews is quiet: last item 06-19, last good run today',
    );
  });
  it('the body names the issue, the step and the limit', () => {
    const b = quietBody(r, {repo: 'o/r'});
    assert.match(b, /#211/);
    assert.match(b, /step `play-reviews`/);
    assert.match(b, /Limit: 21 d/);
  });
});

describe('a heartbeat collector (the Mac support-mail collector)', () => {
  const policy = {
    collectorGreenDays: 2,
    sources: [
      {
        id: 'support-mail',
        name: 'Support mail',
        labels: ['support-mail'],
        step: null,
        heartbeat: 'support-mail-state',
        greenDays: 4,
        quietDays: 180,
      },
    ],
  };
  const body = at =>
    `state\n<!-- support-mail-state ${JSON.stringify({
      cursor: 1,
      lastGreen: at,
    })} -->`;
  const row = (lastGreen, itemAge = 40) =>
    evaluate({
      now: NOW,
      policy,
      items: new Map([['support-mail', {at: dAgo(itemAge), number: 9}]]),
      green: new Map([[collectorKey(policy.sources[0]), lastGreen]]),
    })[0];

  it('reads lastGreen from the state issue bodies, the newest wins', () => {
    assert.equal(
      heartbeatFromBodies(
        ['x', body(dAgo(3)), body(dAgo(1))],
        'support-mail-state',
      ),
      dAgo(1),
    );
    assert.equal(
      heartbeatFromBodies(
        ['<!-- support-mail-state {bad} -->'],
        'support-mail-state',
      ),
      null,
    );
    assert.equal(heartbeatFromBodies([], 'support-mail-state'), null);
  });
  it('the key is the step, or heartbeat:<marker>', () => {
    assert.equal(collectorKey({step: 'sentry'}), 'sentry');
    assert.equal(collectorKey({heartbeat: 'h'}), 'heartbeat:h');
    assert.equal(collectorKey({step: null}), null);
  });
  it('a rare source with an old item and a good run is OK', () => {
    const r = row(dAgo(1));
    assert.equal(r.quiet, false);
    assert.equal(r.collector, true);
  });
  it('no good run for more than greenDays is QUIET, before the long item limit', () => {
    const r = row(dAgo(5));
    assert.equal(r.collectorDown, true);
    assert.equal(r.itemQuiet, false);
    assert.match(r.why, /limit 4 d/);
    assert.match(quietBody(r), /Mac collector/);
    assert.match(freshnessLines([r], NOW, TZ)[0], /QUIET item .* · run /);
  });
  it('the real policy turns the support-mail line on with a heartbeat', () => {
    const p = JSON.parse(
      readFileSync(
        new URL(
          '../../docs/operations/auto-sprint-policy.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const s = activeSources(p.sourceFreshness).find(
      x => x.id === 'support-mail',
    );
    assert.ok(s, 'support-mail is active');
    assert.equal(s.heartbeat, 'support-mail-state');
    assert.ok(s.quietDays >= 90 && s.greenDays >= 2);
    assert.ok(p.supportMail && p.supportMail.supportAddress);
  });
});
