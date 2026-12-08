// @ai
//
// Tests for the TestFlight feedback lane (scripts/testflight-feedback-triage.mjs)
// and its crash-log summary (scripts/lib/testflight-crash-log.mjs).
//
// The 2026-12-01 audit asked two questions: does the lane read every
// submission, and does a crash submission reach GitHub in a clear form? These
// tests lock the answers:
//   - fetchKind follows links.next, so a list longer than 50 is complete.
//   - a crash always has the title prefix "[TestFlight crash]" and the label
//     `crash`, also when its comment matches a category (before, the comment
//     "...not loading..." made the title "[TestFlight loading]").
//   - a crash issue body has the crash log summary: build, device, OS,
//     exception, and the frames of the crashed thread.
//
// Run:  node --test scripts/__tests__/testflight-feedback-triage.test.mjs
//
// No test calls Apple or GitHub: `get` is a stub.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  buildItem,
  fetchCrashLog,
  fetchKind,
  feedbackPath,
  MAX_PAGES,
} from '../testflight-feedback-triage.mjs';
import {
  crashLogSection,
  parseCrashLog,
  MAX_FRAMES,
} from '../lib/testflight-crash-log.mjs';

// A short crash report in the Apple text format (synthetic values).
const LOG = `Incident Identifier: 00000000-1111-2222-3333-444444444444
Distributor ID:      com.apple.TestFlight
Hardware Model:      iPhone16,1
Process:             Qariah [123]
Identifier:          com.qariah.app.beta
Version:             3.2.2 (1974)
Code Type:           ARM-64 (Native)
OS Version:          iPhone OS 27.0 (24A437)
Report Version:      104

Exception Type:  EXC_CRASH (SIGABRT)
Exception Codes: 0x0000000000000000, 0x0000000000000000
Termination Reason: SIGNAL 6 Abort trap: 6

Triggered by Thread:  0

Thread 0 name:
Thread 0 Crashed:
0   libsystem_kernel.dylib        \t0x00000002537921fc __pthread_kill + 8
1   libc++abi.dylib               \t0x00000002dcdd4f74 __cxa_throw + 92 (:-1)
2   hermesvm                      \t0x0000000107a201d8 HermesRuntimeImpl::throwPendingError() + 536 (hermes.cpp:2956)
3   Qariah                        \t0x00000001045d4f9c worklets::WorkletRuntime::runSync<>() + 48 (WorkletRuntime.h:63)
4   dyld                          \t0x000000019bd175b8 start + 6616 (:-1)

Thread 1:
0   libsystem_kernel.dylib        \t0x0000000253790c34 __workq_kernreturn + 8
`;

function row(over = {}) {
  return {
    id: 'X1',
    kind: 'screenshot',
    appId: '6770301971',
    comment: 'Page number cut off',
    device: 'iPhone16_1',
    os: '27.0',
    created: '2026-11-12T03:24:58.542Z',
    screenshots: [],
    build: '1974',
    tester: 'A Tester',
    ...over,
  };
}

test('parseCrashLog reads the header and the crashed thread', () => {
  const p = parseCrashLog(LOG);
  assert.equal(p.header['Hardware Model'], 'iPhone16,1');
  assert.equal(p.header.Version, '3.2.2 (1974)');
  assert.equal(p.header['OS Version'], 'iPhone OS 27.0 (24A437)');
  assert.equal(p.header['Exception Type'], 'EXC_CRASH (SIGABRT)');
  assert.equal(p.process, 'Qariah');
  assert.equal(p.crashedThread, 0);
  assert.equal(p.frames.length, 5);
  assert.match(p.firstAppFrame, /WorkletRuntime::runSync/);
  assert.deepEqual(p.lastExceptionFrames, []);
});

test('parseCrashLog gives null for empty or foreign text', () => {
  assert.equal(parseCrashLog(''), null);
  assert.equal(parseCrashLog(null), null);
  assert.equal(parseCrashLog('hello\nworld'), null);
});

test('crashLogSection keeps the useful part, not the other threads', () => {
  const md = crashLogSection(LOG);
  assert.match(md, /### Crash log/);
  assert.match(md, /App version \(build\):\*\* `3\.2\.2 \(1974\)`/);
  assert.match(md, /Device:\*\* `iPhone16,1`/);
  assert.match(md, /OS:\*\* `iPhone OS 27\.0 \(24A437\)`/);
  assert.match(md, /Exception:\*\* `EXC_CRASH \(SIGABRT\)`/);
  assert.match(md, /Thread 0 \(crashed\)/);
  assert.match(md, /__pthread_kill/);
  assert.doesNotMatch(md, /__workq_kernreturn/); // Thread 1 stays out
  assert.doesNotMatch(md, /\t/);
});

test('crashLogSection caps the frames', () => {
  const many = Array.from(
    {length: MAX_FRAMES + 7},
    (_, i) => `${i}   Qariah  \t0x0 f${i} + 1`,
  ).join('\n');
  const md = crashLogSection(
    `Process: Qariah [1]\nThread 2 Crashed:\n${many}\n`,
  );
  assert.match(md, /… 7 more frames/);
  assert.match(md, new RegExp(`f${MAX_FRAMES - 1} `));
  assert.doesNotMatch(md, new RegExp(`f${MAX_FRAMES} `));
});

test('crashLogSection makes a missing log visible', () => {
  assert.match(crashLogSection(null), /gave no crash log/);
  assert.match(
    crashLogSection(null, {error: 'ASC 404 on /v1/x'}),
    /not read: ASC 404/,
  );
});

test('a crash always has the [TestFlight crash] prefix and the crash label', () => {
  // This comment matches the "loading" category. Before the fix the title was
  // "[TestFlight loading] ...".
  const item = buildItem(
    row({
      kind: 'crash',
      comment: 'The app was frozen and then crashed',
      crashLog: {text: LOG},
    }),
  );
  assert.match(item.title, /^\[TestFlight crash\] The app was frozen/);
  assert.ok(item.labels.includes('crash'));
  assert.ok(item.labels.includes('bug'));
  assert.ok(item.labels.includes('loading')); // the category stays a label
  assert.ok(item.labels.includes('severity:high'));
  assert.match(item.body, /### Crash log/);
  assert.match(item.body, /3\.2\.2 \(1974\)/);
});

test('a crash with a feature-request comment stays severity:high', () => {
  const item = buildItem(
    row({kind: 'crash', comment: 'Please add a landscape mode', crashLog: {}}),
  );
  assert.match(item.title, /^\[TestFlight crash\]/);
  assert.ok(item.labels.includes('severity:high'));
  assert.ok(!item.labels.includes('severity:low'));
});

test('a crash with no comment has a clear title', () => {
  const item = buildItem(row({kind: 'crash', comment: null, crashLog: {}}));
  assert.match(item.title, /^\[TestFlight crash\] Crash submission — /);
});

test('a screenshot keeps its category prefix and has no crash section', () => {
  const item = buildItem(row({comment: 'Audio stops mid surah'}));
  assert.match(item.title, /^\[TestFlight audio\]/);
  assert.ok(!item.labels.includes('crash'));
  assert.doesNotMatch(item.body, /### Crash log/);
});

test('feedbackPath sorts newest first and asks for the full page', () => {
  const p = feedbackPath('6770301971', 'screenshot');
  assert.match(
    p,
    /betaFeedbackScreenshotSubmissions\?limit=50&sort=-createdDate/,
  );
  assert.match(p, /screenshots/);
  assert.doesNotMatch(feedbackPath('1', 'crash'), /screenshots/);
});

test('fetchKind follows links.next', async () => {
  const calls = [];
  const pages = [
    {
      data: [{id: 'a', attributes: {createdDate: '2026-12-01T00:00:00Z'}}],
      links: {
        next: 'https://api.appstoreconnect.apple.com/v1/apps/1/betaFeedbackCrashSubmissions?cursor=Mg',
      },
    },
    {data: [{id: 'b', attributes: {createdDate: '2026-11-01T00:00:00Z'}}]},
  ];
  const rows = await fetchKind('1', 'crash', async path => {
    calls.push(path);
    return pages[calls.length - 1];
  });
  assert.deepEqual(
    rows.map(r => r.id),
    ['a', 'b'],
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1], '/v1/apps/1/betaFeedbackCrashSubmissions?cursor=Mg');
});

test('fetchKind stops after MAX_PAGES', async () => {
  let n = 0;
  const rows = await fetchKind('1', 'screenshot', async () => {
    n++;
    return {
      data: [{id: `p${n}`, attributes: {}}],
      links: {next: 'https://api.appstoreconnect.apple.com/v1/next'},
    };
  });
  assert.equal(n, MAX_PAGES);
  assert.equal(rows.length, MAX_PAGES);
});

test('fetchKind resolves the build and the tester from included', async () => {
  const rows = await fetchKind('1', 'crash', async () => ({
    data: [
      {
        id: 'c',
        attributes: {comment: 'x', deviceModel: 'iPhone16_1'},
        relationships: {
          build: {data: {type: 'builds', id: 'B'}},
          tester: {data: {type: 'betaTesters', id: 'T'}},
        },
      },
    ],
    included: [
      {type: 'builds', id: 'B', attributes: {version: '1974'}},
      {type: 'betaTesters', id: 'T', attributes: {firstName: 'Ann'}},
    ],
  }));
  assert.equal(rows[0].build, '1974');
  assert.equal(rows[0].tester, 'Ann');
  assert.equal(rows[0].device, 'iPhone16_1');
});

test('fetchCrashLog returns the text, or the error without a throw', async () => {
  let asked;
  const ok = await fetchCrashLog('ID1', async path => {
    asked = path;
    return {data: {attributes: {logText: LOG}}};
  });
  assert.equal(asked, '/v1/betaFeedbackCrashSubmissions/ID1/crashLog');
  assert.equal(ok.text, LOG);
  const bad = await fetchCrashLog('ID2', async () => {
    throw new Error('ASC 404 on /v1/betaFeedbackCrashSubmissions/ID2/crashLog');
  });
  assert.match(bad.error, /ASC 404/);
});
