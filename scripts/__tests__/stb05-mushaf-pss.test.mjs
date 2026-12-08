#!/usr/bin/env node
// @ai
//
// scripts/__tests__/stb05-mushaf-pss.test.mjs
// -------------------------------------------
// scripts/lab/stb05-mushaf-pss.mjs runs the STB-05 case (#1343). The audit's ad-hoc script
// counted swipes, so a restored page made a run that turned 9 pages look valid. These tests
// hold the pure parts: the page comes from the reader view id, and a run whose page does not
// match the target, or whose process changed, is INVALID, never PASS or FAIL.
//
// Since #1445 the defaults are option A of #1343: 300 pages, the growth from page 150 to 300.
//
// Run:  node --test scripts/__tests__/stb05-mushaf-pss.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {
  combineVerdicts,
  findDismissButton,
  growthPct,
  lowMemoryKills,
  parseArgs,
  parseMeminfo,
  readVisiblePage,
  verdict,
} from '../lab/stb05-mushaf-pss.mjs';

const node = (page, bounds) =>
  `<node index="0" text="" resource-id="mushaf-page-${page}" class="android.view.ViewGroup" bounds="${bounds}" />`;

test('readVisiblePage picks the page that fills the screen', () => {
  const xml = node(20, '[0,0][1080,2028]') + node(21, '[1050,0][1080,2028]');
  assert.equal(readVisiblePage(xml), 20);
});

test('readVisiblePage returns null when the reader is not open', () => {
  assert.equal(
    readVisiblePage('<node resource-id="listen-tab" bounds="[0,0][10,10]" />'),
    null,
  );
});

test('parseMeminfo reads TOTAL PSS and the App Summary', () => {
  const text = ` App Summary
                       Pss(KB)                        Rss(KB)
           Java Heap:    57844                          70480
         Native Heap:   108360                         109580
            Graphics:   143183                         143183
           TOTAL PSS:   456471            TOTAL RSS:   514831       TOTAL SWAP PSS:      335`;
  const mi = parseMeminfo(text);
  assert.equal(mi.totalPssKb, 456471);
  assert.equal(mi.summary['Native Heap'], 108360);
  assert.equal(mi.summary.Graphics, 143183);
  assert.equal(mi.summary['TOTAL PSS'], undefined);
});

test('growthPct is the last checkpoint over the first', () => {
  assert.equal(growthPct(484070, 605980), 25.2);
  assert.equal(growthPct(null, 1), null);
});

const cps = (pss, reads = [21, 51, 101]) =>
  pss.map((p, i) => ({
    pageTarget: [21, 51, 101][i],
    pageRead: reads[i],
    pssKb: p,
  }));

test('verdict: PASS at 15% or less, FAIL above', () => {
  assert.equal(
    verdict({
      checkpoints: cps([100, 110, 115]),
      pidStart: '7',
      pidEnd: '7',
      limitPct: 15,
    }),
    'PASS',
  );
  assert.equal(
    verdict({
      checkpoints: cps([100, 110, 116]),
      pidStart: '7',
      pidEnd: '7',
      limitPct: 15,
    }),
    'FAIL',
  );
});

test('verdict: a page that missed its target is INVALID (the audit run 2 fault)', () => {
  const c = cps([100, 100, 100], [110, 110, 110]);
  assert.equal(
    verdict({checkpoints: c, pidStart: '7', pidEnd: '7', limitPct: 15}),
    'INVALID',
  );
});

test('verdict: a low-memory kill is FAIL, also with a page miss', () => {
  const run = {pidStart: '7', pidEnd: '7', limitPct: 15, lmkCount: 1};
  assert.equal(verdict({...run, checkpoints: cps([100, 100, 100])}), 'FAIL');
  const c = cps([100, 100, 100], [21, 30, 30]);
  assert.equal(verdict({...run, checkpoints: c}), 'FAIL');
});

test('verdict: a new process (a kill) is FAIL', () => {
  assert.equal(
    verdict({
      checkpoints: cps([100, 100, 100]),
      pidStart: '7',
      pidEnd: '9',
      limitPct: 15,
    }),
    'FAIL',
  );
});

test('verdict: a crash (no process at the end) is FAIL', () => {
  assert.equal(
    verdict({
      checkpoints: cps([100, null, null], [21, null, null]),
      pidStart: '7',
      pidEnd: '',
      limitPct: 15,
    }),
    'FAIL',
  );
});

test('verdict: a run slower than 4 s for each page is INVALID', () => {
  const run = {checkpoints: cps([100, 100, 100]), pidStart: '7', pidEnd: '7'};
  assert.equal(verdict({...run, limitPct: 15, elapsedS: 1201}), 'INVALID');
  assert.equal(verdict({...run, limitPct: 15, elapsedS: 1200}), 'PASS');
  assert.equal(
    verdict({...run, limitPct: 15, elapsedS: 401, pages: 100}),
    'INVALID',
  );
});

// #1343, option A: the growth starts at the base checkpoint (page 150), not at page 20.
const plateau = (pss, base = 3) => ({
  checkpoints: pss.map((p, i) => ({
    pageTarget: [21, 51, 101, 151, 201, 251, 301][i],
    pageRead: [21, 51, 101, 151, 201, 251, 301][i],
    pssKb: p,
  })),
  pidStart: '7',
  pidEnd: '7',
  limitPct: 10,
  baseIndex: base,
});

test('verdict: option A reads page 150 to 300, so a fill before page 150 passes', () => {
  // Head build 5345 on the Pixel 3: +33.5% over the run, +6.9% from page 150.
  const head = plateau([405, 442, 484, 506, 520, 544, 541]);
  assert.equal(verdict(head), 'PASS');
  assert.equal(verdict({...head, baseIndex: 0}), 'FAIL');
});

test('verdict: option A still catches a cache with no bound', () => {
  // Build 5343 (builder fix only, line caches with no bound): +11.0% from page 150.
  assert.equal(verdict(plateau([400, 440, 475, 508, 523, 553, 564])), 'FAIL');
});

test('verdict: a page miss before the base checkpoint is INVALID, not a crash', () => {
  const r = plateau([405, 442, 484, 506, 520, 544, 541]);
  r.checkpoints = r.checkpoints.slice(0, 2);
  r.checkpoints[1].pageRead = 49;
  assert.equal(verdict(r), 'INVALID');
});

test('parseArgs defaults are option A at the fast pace', () => {
  const o = parseArgs([], {ANDROID_SERIAL: 'X'});
  assert.equal(o.pages, 300);
  assert.deepEqual(o.checkpoints, [20, 50, 100, 150, 200, 250, 300]);
  assert.equal(o.base, 150);
  assert.equal(o.limit, 10);
  assert.equal(o.runs, 1);
  assert.equal(o.blind, 10);
  assert.equal(o.gap, 2);
  assert.throws(
    () => parseArgs(['--base=120'], {ANDROID_SERIAL: 'X'}),
    /--base must be one of the checkpoints/,
  );
  assert.throws(
    () => parseArgs(['--blind=0'], {ANDROID_SERIAL: 'X'}),
    /--blind/,
  );
});

test('parseArgs needs a device and sorts the checkpoints', () => {
  assert.throws(() => parseArgs([], {}), /no device/);
  const o = parseArgs(['--checkpoints=50,20', '--pages=60', '--base=20'], {
    ANDROID_SERIAL: 'X',
    TMPDIR: '/scratch',
  });
  assert.deepEqual(o.checkpoints, [20, 50]);
  assert.equal(o.serial, 'X');
  assert.match(o.out, /^\/scratch\/stb05-/);
  assert.throws(
    () => parseArgs(['--checkpoints=120'], {ANDROID_SERIAL: 'X'}),
    /checkpoint/,
  );
});

test('parseMeminfo skips a row with only an Rss value, and the Objects section', () => {
  const text = ` App Summary
                       Pss(KB)                        Rss(KB)
         Native Heap:   108360                         109580
             Unknown:                                   43948

           TOTAL PSS:   456471            TOTAL RSS:   514831       TOTAL SWAP PSS:      335

 Objects
               Views:      982         ViewRootImpl:        1`;
  const mi = parseMeminfo(text);
  assert.deepEqual(mi.summary, {'Native Heap': 108360});
});

test('lowMemoryKills ignores the force-stop of the script itself', () => {
  const log = [
    'I am_kill : [0,19820,com.qariah.app,0,stop com.qariah.app due to from pid 22237]',
    "I lowmemorykiller: Kill 'com.qariah.app' (19820), uid 10190, oom_score_adj 0",
    "I lowmemorykiller: Kill 'com.other' (1), uid 1, oom_score_adj 900",
  ].join('\n');
  assert.deepEqual(lowMemoryKills(log, 'com.qariah.app'), [
    "I lowmemorykiller: Kill 'com.qariah.app' (19820), uid 10190, oom_score_adj 0",
  ]);
});

test('findDismissButton finds the "Not now" button of the battery prompt', () => {
  const xml =
    '<node text="NOT NOW" resource-id="android:id/button2" class="android.widget.Button" bounds="[383,1250][598,1335]" />';
  assert.deepEqual(findDismissButton(xml), {text: 'NOT NOW', x: 491, y: 1293});
  assert.equal(findDismissButton(node(1, '[0,0][1080,2028]')), null);
});

test('combineVerdicts: a FAIL is never hidden by an INVALID run', () => {
  assert.equal(combineVerdicts(['FAIL', 'INVALID']), 1);
  assert.equal(combineVerdicts(['INVALID', 'FAIL']), 1);
  assert.equal(combineVerdicts(['INVALID', 'PASS']), 2);
  assert.equal(combineVerdicts(['PASS', 'PASS']), 0);
});
