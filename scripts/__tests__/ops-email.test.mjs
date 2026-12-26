#!/usr/bin/env node
// @ai
//
// scripts/__tests__/ops-email.test.mjs
// ------------------------------------
// The daily ops email (scripts/signals/ops-email.mjs): the limits, the rule that
// files one issue for each problem, where an issue stands, and the text.
//
// Run:  node --test scripts/__tests__/ops-email.test.mjs
//
// No test calls a network service.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildModel, renderHtml, renderText} from '../signals/ops-email.mjs';
import {
  ROWS,
  collect,
  judge,
  newestAndroid,
  requestsFailed,
  shapePlay,
  MIN_OPENED,
  posthogQuery,
  shapePosthog,
  windowsTo,
} from '../signals/lib/ops-rows.mjs';
import {
  agentLine,
  decide,
  fileFlagged,
  issueText,
  readIssues,
  standing,
  step,
} from '../signals/lib/ops-issues.mjs';

const NOW = Date.parse('2026-12-21T14:10:00Z');
const row = (key, values, extra = {}) => {
  const r = {...ROWS.find(x => x.key === key), values, ...extra};
  return {...r, ...judge(r)};
};
const issue = o => ({
  number: 10,
  title: '[Anomaly] Slow starts on iPhone',
  url: 'https://example.test/10',
  body: '<!-- anomaly:ops.slow-start-ios -->\n<!-- ops-reading:0.04 -->',
  state: 'open',
  stateReason: null,
  labels: ['anomaly', 'investigate', 'ops-email'],
  createdAt: '2026-12-21T14:00:00Z',
  closedAt: null,
  comments: [],
  pulls: [],
  ...o,
});

test('five windows of 7 days end on the last full day', () => {
  const w = windowsTo('2026-12-20');
  assert.equal(w.length, 5);
  assert.deepEqual(w.at(-1), {from: '2026-12-14', to: '2026-12-20'});
  assert.deepEqual(w[0], {from: '2026-11-16', to: '2026-11-22'});
});

test('the ANR score: 0.47% is inside the limit, 0.48% is over it', () => {
  assert.equal(row('google-anr', [0, 0, 0, 0, 0.0047]).level, 'ok');
  assert.equal(row('google-anr', [0, 0, 0, 0, 0.0048]).level, 'over');
  assert.equal(
    row('google-anr', [0, 0, 0, 0, 0.0064]).why,
    '0.64%. The limit is 0.47%.',
  );
});

test('crash-free people: under the goal is over the limit, a fall is a check', () => {
  assert.equal(
    row('crash-free', [0.997, 0.997, 0.997, 0.997, 0.9895]).level,
    'over',
  );
  assert.equal(
    row('crash-free', [0.998, 0.998, 0.998, 0.998, 0.9945]).level,
    'check',
  );
  assert.equal(
    row('crash-free', [0.995, 0.998, 0.997, 0.999, 0.9984]).level,
    'ok',
  );
});

test('a small count never fires, also when the share is high', () => {
  const v = [0.01, 0.01, 0.01, 0.01, 0.2];
  assert.equal(row('slow-start-ios', v, {hits: [1, 1, 1, 1, 19]}).level, 'ok');
  assert.equal(
    row('slow-start-ios', v, {hits: [1, 1, 1, 1, 20]}).level,
    'over',
  );
});

test('a rise under the limit is a check', () => {
  const r = row('slow-start-ios', [0.01, 0.01, 0.012, 0.014, 0.025], {
    hits: [20, 20, 22, 25, 45],
  });
  assert.equal(r.level, 'check');
  assert.equal(r.why, '2.5%. It was 1.1% before.');
});

test('no number: no verdict', () => {
  assert.equal(row('google-anr', [0, 0, 0, 0, null]).level, 'none');
});

test('failed requests: the count shows, the share of all requests decides', async () => {
  const day = (date, requests, failed) => ({
    dimensions: {date},
    sum: {
      requests,
      responseStatusMap: [
        {edgeResponseStatus: 200, requests: requests - failed},
        {edgeResponseStatus: 503, requests: failed},
      ],
    },
  });
  const days = windowsTo('2026-12-20').map((w, i) =>
    day(w.to, 300000, [53, 11, 20, 2, 350][i]),
  );
  const env = {OPS_CF_ANALYTICS_TOKEN: 't', OPS_CF_ZONE_ID: 'z'};
  const reply = {data: {viewer: {zones: [{httpRequests1dGroups: days}]}}};
  const d = await requestsFailed(windowsTo('2026-12-20'), env, async () => ({
    ok: true,
    status: 200,
    json: async () => reply,
  }));
  assert.deepEqual(d.values, [53, 11, 20, 2, 350]);
  const r = row('requests-failed', d.values, d);
  assert.equal(r.level, 'over');
  assert.equal(r.why, '350. The limit is 0.1% of the requests.');
  await assert.rejects(
    requestsFailed(windowsTo('2026-12-20'), {}),
    /no Cloudflare key/,
  );
});

test('the PostHog rows: iPhone and Android apart, all platforms for the sound', () => {
  const d = shapePosthog([
    [4, 'iOS', 1891, 71, 1206, 10],
    [4, 'Android', 1457, 21, 1108, 53],
    [4, 'iPadOS', 140, 0, 50, 3],
    [0, 'iOS', 1845, 20, 1646, 12],
  ]);
  assert.equal(d['slow-start-ios'].hits[4], 71);
  assert.equal(d['slow-start-ios'].values[4], 71 / 1891);
  assert.equal(d['slow-start-ios'].values[1], null);
  assert.equal(d['no-sound'].values[4], 66 / 2364);
});

test('slow starts: the query counts only the starts that a person sees (#1871)', () => {
  const q = posthogQuery(windowsTo('2026-12-20'), '1=1');
  const seen =
    "if(isNotNull(properties.app_state), toString(properties.launch_state) != 'background' OR toString(properties.app_state) != 'background', properties.$os_name = 'Android')";
  // The same condition for the people who waited and for the people who opened.
  assert.equal(q.split(seen).length - 1, 2);
  assert.match(q, /AS everyone,/);
  assert.match(q, /AS told\n/);
});

test('slow starts, iPhone: old builds are not measured, and the row says so (#1871)', () => {
  // [window, os, opened, slow, plays, silent, everyone, told]
  const d = shapePosthog([
    [3, 'iOS', 0, 0, 1567, 10, 1961, 0],
    [4, 'iOS', 0, 0, 1211, 10, 1899, 0],
    [4, 'Android', 1466, 21, 1116, 53, 1466, 0],
  ]);
  const ios = d['slow-start-ios'];
  assert.deepEqual(ios.values, [null, null, null, null, null]);
  assert.match(ios.error, /^the app of 1,899 of 1,899 people is too old/);
  assert.equal(row('slow-start-ios', ios.values, ios).level, 'none');
  // An old Android build still counts.
  assert.equal(d['slow-start-android'].values[4], 21 / 1466);
  assert.equal(d['slow-start-android'].error, undefined);
});

test('slow starts, iPhone: a share needs enough people, and names the rest (#1871)', () => {
  const at = (opened, slow, everyone, told) =>
    shapePosthog([[4, 'iOS', opened, slow, 0, 0, everyone, told]])[
      'slow-start-ios'
    ];
  const few = at(MIN_OPENED - 1, 9, 1900, MIN_OPENED + 5);
  assert.equal(few.values[4], null);
  assert.match(few.error, /^the app of 1,795 of 1,900 people is too old/);
  const part = at(600, 30, 1900, 640);
  assert.equal(part.values[4], 0.05);
  assert.equal(part.error, undefined);
  assert.match(part.sub, /not counted: 1,260 of 1,900 people/);
  assert.equal(row('slow-start-ios', part.values, part).level, 'over');
  const all = at(1800, 9, 1900, 1900);
  assert.equal(all.sub, undefined);
  assert.equal(all.error, undefined);
  assert.match(at(3, 0, 3, 3).error, /^under 100 people/);
});

test('the Play rate is the 7-day rate on the last day of each window', () => {
  const d = shapePlay({
    date: '2026-12-19',
    d7ByDate: {'2026-12-19': 0.0064, '2026-12-12': 0.0034},
  });
  assert.deepEqual(d.values, [null, null, null, 0.0034, 0.0064]);
  assert.throws(() => shapePlay({error: 'quota'}), /quota/);
  assert.throws(() => shapePlay(null), /no Play key/);
});

test('the newest Android build: a build in a ramp wins', () => {
  const cfg = {
    active: false,
    build: 5534,
    productionBuilds: {android: {versionCode: 4924}},
    androidMirror: {androidVersionCode: 4924},
  };
  assert.equal(newestAndroid(cfg), 4924);
  assert.equal(newestAndroid({...cfg, active: true}), 5534);
  assert.equal(newestAndroid({}), null);
});

test('collect: a source without a key does not stop the other rows', async () => {
  const {rows} = await collect({
    dataThrough: '2026-12-20',
    cfg: {},
    env: {},
    asOfSQL: '1=1',
    hogql: async () => [[4, 'Android', 1000, 50, 100, 2]],
    sentry: () => null,
    playToken: async () => {
      throw new Error('Play auth failed');
    },
  });
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.equal(by['slow-start-android'].level, 'over');
  assert.match(by['google-anr'].error, /Play auth failed/);
  assert.match(by['crash-free'].error, /no Sentry key/);
  assert.match(by['requests-failed'].error, /no Cloudflare key/);
});

test('decide: one issue for each problem', () => {
  const r = v =>
    row('slow-start-ios', [0, 0, 0, 0, v], {hits: [0, 0, 0, 0, 80]});
  assert.equal(decide(r(0.04), [], NOW).action, 'file');
  // Open: silent, until the number is 25% worse than the worst reading.
  assert.equal(decide(r(0.049), [issue()], NOW).action, 'none');
  assert.equal(decide(r(0.05), [issue()], NOW).action, 'comment');
  const told = issue({comments: ['<!-- ops-reading:0.05 -->']});
  assert.equal(decide(r(0.05), [told], NOW).action, 'none');
  // Closed: the answer holds for 14 days, unless the number gets worse.
  const closed = at => issue({state: 'closed', closedAt: at});
  assert.equal(
    decide(r(0.04), [closed('2026-12-10T00:00:00Z')], NOW).action,
    'none',
  );
  assert.equal(
    decide(r(0.05), [closed('2026-12-10T00:00:00Z')], NOW).action,
    'file',
  );
  assert.equal(
    decide(r(0.04), [closed('2026-12-01T00:00:00Z')], NOW).action,
    'file',
  );
  // An issue of another number does not count.
  assert.equal(
    decide(row('google-anr', [0, 0, 0, 0, 0.006]), [issue()], NOW).action,
    'file',
  );
});

test('decide: crash-free people gets worse when it falls', () => {
  const known = issue({
    body: '<!-- anomaly:ops.crash-free -->\n<!-- ops-reading:0.012 -->',
  });
  const r = v => row('crash-free', [1, 1, 1, 1, v]);
  assert.equal(decide(r(0.988), [known], NOW).action, 'none');
  assert.equal(decide(r(0.98), [known], NOW).action, 'comment');
});

test('the issue names the triage labels, the marker and the snapshot date', () => {
  const r = row('google-anr', [0.01, 0.01, 0.01, 0.003, 0.0064], {
    through: '2026-12-19',
  });
  const t = issueText(r, {
    date: '2026-12-21',
    through: '2026-12-20',
    earlier: 7,
  });
  assert.deepEqual(t.labels, [
    'anomaly',
    'investigate',
    'ops-email',
    'android',
  ]);
  assert.match(t.body, /^<!-- anomaly:ops\.google-anr -->/);
  assert.match(t.body, /Snapshot 2026-12-21, 7 days through 2026-12-19/);
  assert.match(t.body, /#7/);
  // The text of our own issue is not a status line.
  assert.equal(agentLine([]), '');
});

test('a dry run writes nothing, and an inside row files nothing', () => {
  const log = console.log;
  const seen = [];
  console.log = x => seen.push(x);
  try {
    const filed = fileFlagged(
      [
        row('google-anr', [0, 0, 0, 0, 0.0064]),
        row('newest-anr', [0, 0, 0, 0, 0.002]),
      ],
      [],
      {date: '2026-12-21', through: '2026-12-20', nowMs: NOW, dryRun: true},
    );
    assert.deepEqual(filed, []);
  } finally {
    console.log = log;
  }
  assert.equal(seen.length, 1);
  assert.match(seen[0], /google-anr: WOULD FILE/);
});

test('a new issue is in the email of the same run', () => {
  const log = console.log;
  console.log = () => {};
  let filed;
  try {
    filed = fileFlagged([row('google-anr', [0, 0, 0, 0, 0.0064])], [], {
      date: '2026-12-21',
      through: '2026-12-20',
      nowMs: NOW,
      create: it => ({number: 77, url: `https://example.test/${it.title}`}),
    });
  } finally {
    console.log = log;
  }
  const [line] = standing(filed, NOW);
  assert.equal(line.number, 77);
  assert.equal(line.title, 'Google’s ANR score is over the limit');
  assert.match(line.step, /^New\. The next triage run takes it/);
  // The next run finds it by its marker, and files no copy.
  const again = row('google-anr', [0, 0, 0, 0, 0.0064]);
  assert.equal(decide(again, filed, NOW).action, 'none');
});

test('step: each stage of the pipeline has its own sentence', () => {
  const s = o => step(issue(o), NOW);
  assert.match(s({}), /^New\. The next triage run takes it/);
  assert.equal(
    s({createdAt: '2026-12-18T14:00:00Z'}),
    'No agent has looked at it since Dec 18.',
  );
  assert.equal(
    s({comments: ['### Evidence\n\nfound']}),
    'Investigated. No fix yet.',
  );
  assert.match(s({labels: ['loop-actionable']}), /^Cause found/);
  assert.match(s({labels: ['needs-decision']}), /your decision/);
  assert.match(s({pulls: [{number: 5, state: 'open'}]}), /in review \(#5\)/);
  assert.match(s({pulls: [{number: 5, state: 'merged'}]}), /merged \(#5\)/);
  assert.match(
    s({labels: ['fixed-in:5534'], pulls: [{number: 5, state: 'merged'}]}),
    /Fixed in build 5534/,
  );
  const closed = {state: 'closed', closedAt: '2026-12-20T21:00:00Z'};
  assert.equal(
    s({...closed, stateReason: 'not_planned'}),
    'Closed Dec 20 with no fix.',
  );
  assert.equal(
    s({...closed, stateReason: 'completed'}),
    'Fixed and closed Dec 20.',
  );
});

test('agentLine: the newest status line, else the finding', () => {
  assert.equal(
    agentLine([
      'Ops status: old.',
      'text\n**Ops status:** iOS 27 causes it.\n',
    ]),
    'iOS 27 causes it.',
  );
  assert.equal(
    agentLine(['### Evidence\n**Finding: older builds cause it.**\n- more']),
    'older builds cause it.',
  );
  assert.equal(agentLine(['nothing here']), '');
});

test('readIssues: only a pull request that claims the issue counts', () => {
  const api = path =>
    path.endsWith('/timeline')
      ? [
          {event: 'commented', body: 'Ops status: a fix is ready.'},
          {
            event: 'cross-referenced',
            source: {
              issue: {
                number: 50,
                state: 'closed',
                body: 'Refs #10',
                pull_request: {merged_at: '2026-12-20T00:00:00Z'},
              },
            },
          },
          {
            event: 'cross-referenced',
            source: {
              issue: {
                number: 51,
                state: 'open',
                body: 'The retro names #10',
                pull_request: {merged_at: null},
              },
            },
          },
        ]
      : [
          {number: 10, state: 'open', labels: [{name: 'ops-email'}]},
          {
            number: 3,
            state: 'closed',
            closed_at: '2026-11-01T00:00:00Z',
            labels: [],
          },
          {number: 4, state: 'open', labels: [], pull_request: {}},
        ];
  const got = readIssues(NOW, api);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].pulls, [{number: 50, state: 'merged'}]);
  assert.deepEqual(got[0].comments, ['Ops status: a fix is ready.']);
});

test('standing: open first; an issue closed over 7 days ago leaves the email', () => {
  const s = standing(
    [
      issue({number: 12, state: 'closed', closedAt: '2026-12-19T00:00:00Z'}),
      issue({number: 11, state: 'closed', closedAt: '2026-12-10T00:00:00Z'}),
      issue(),
    ],
    NOW,
  );
  assert.deepEqual(
    s.map(i => i.number),
    [10, 12],
  );
  assert.equal(s[0].title, 'Slow starts on iPhone');
});

const model = o =>
  buildModel({
    rows: [
      row('requests-failed', Array(5).fill(null), {error: 'no Cloudflare key'}),
      row('google-anr', [0.0156, 0.018, 0.0073, 0.0034, 0.0064], {
        through: '2026-12-19',
      }),
      row('newest-anr', [0, 0, 0, 0, 0.0021], {sub: 'Android 4924'}),
      row('slow-start-android', [0.087, 0.078, 0.041, 0.031, 0.014], {
        hits: [125, 117, 63, 45, 21],
      }),
    ],
    dataThrough: '2026-12-20',
    issues: [issue({title: '[Anomaly] <b>Slow</b>'})],
    defects: {now: [1, 2, 3], before: 2},
    production: 'Live now: Android 4924, iPhone 3774.',
    nowMs: NOW,
    ...o,
  });

test('the email: subject, the lines on top, the issues and the defects', () => {
  const m = model();
  assert.equal(
    m.subject,
    'Qariah ops Dec 20: 1 over the limit, 1 not measured',
  );
  const t = renderText(m);
  assert.match(t, /Google’s numbers run through Dec 19/);
  assert.match(t, /newest build is at 0\.21%, so older builds cause most/);
  assert.match(t, /Back to normal: Slow start, Android: 1\.4%, from 3\.1%/);
  assert.match(t, /Failed server requests .*: not measured/);
  assert.match(t, /in 7 days: 3 \(2 in the 7 days before\): #1, #2 and #3\./);
  assert.match(t, /#10 .*New\. The next triage run takes it/);
});

test('the HTML is escaped, and it has no undefined value', () => {
  const h = renderHtml(model());
  assert.ok(!h.includes('<b>Slow</b>'));
  assert.ok(h.includes('&lt;b&gt;Slow'));
  assert.ok(!/undefined|NaN|null/.test(h));
});

test('a quiet day says so', () => {
  const m = model({
    rows: [row('google-anr', [0, 0, 0, 0, 0.001])],
    issues: [],
    defects: null,
  });
  assert.equal(m.subject, 'Qariah ops Dec 20: all OK');
  assert.match(renderText(m), /Every number is inside its limit/);
  assert.match(renderText(m), /None\./);
  assert.match(renderText(m), /the count failed today/);
});
