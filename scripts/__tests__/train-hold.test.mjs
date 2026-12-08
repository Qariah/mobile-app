// @ai
// One case on hold (owner, 2026-11-30, D1 A): scripts/lib/train-hold.mjs, its CLI, the
// Auditor's and the Promoter's checks.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  HOLD,
  HOLD_RULE,
  buildNumber,
  caseIdsOf,
  decideHold,
  deviceKey,
  failuresOn,
  focusedPackage,
  holdBody,
  holdRecord,
  openHolds,
  parseResults,
  probeAppState,
  PARTIAL_WORDS,
  probeProblems,
  resultOf,
} from '../lib/train-hold.mjs';
import {brokerDevices, readOpenHolds} from '../lib/evidence-holds.mjs';
import {holdRefusals, promotionHoldRefusal} from '../lib/release-audit.mjs';

const CLI = fileURLToPath(new URL('../train-hold.mjs', import.meta.url));
const DEVICES = brokerDevices();
const HEAD = '3.2.5 (5235) e3e80bb38';
const LOCK = 'POST /wda/lock';
const APP_IDS = ['com.qariah.app'];
const P0 = new Set([
  'QP-01',
  'QP-03',
  'QP-04',
  'QP-05',
  'QP-06',
  'QP-07',
  'QP-08',
]);
const priorityOf = id => (P0.has(id) ? 'P0' : 'P1');
const DIR = '/evidence/train-2026-11-30';
const RESULTS = `${DIR}/results.ndjson`;
const START = Date.parse('2026-11-30T23:10:00Z');

// A probe of this train, as train-hold.mjs probe writes it.
const probeText = ({
  at1 = '2026-12-01T00:42:23.725Z',
  at2 = '2026-12-01T00:43:01.000Z',
  front = 'com.apple.springboard',
  app = 'stopped',
  reader = 'wda',
  second = 'ERROR exit=1',
} = {}) =>
  [
    '# train-hold probe (owner, 2026-11-30, D1 A)',
    `# step: ${LOCK}`,
    '# platform: ios',
    '# device: 00008130-001675D43E98001C',
    `# reader: ${reader}`,
    '# command: scripts/iphone.sh lock',
    `${at1} ${LOCK}: ERROR exit=1 front=${front} app=${app} POST /wda/lock: Error Domain=com.facebook.WebDriverAgent Code=1 "Timed out while waiting until the screen gets locked"`,
    `${at2} ${LOCK}: ${second} front=${front} app=${app} Timed out`,
  ].join('\n');
const PROBE = probeText();
const PROBE_PATH = `${DIR}/ios-iphone-QP-06-probe.txt`;
// The probe of 2026-11-30, as the train wrote it by hand (no harness reading).
const OLD_PROBE = [
  '2026-12-01T00:42:17.867Z GET /wda/locked (before): OK false',
  `2026-12-01T00:42:23.725Z ${LOCK}: ERROR ${LOCK}: Error Domain=com.facebook.WebDriverAgent Code=1 "Timed out while waiting until the screen gets locked"`,
  '2026-12-01T00:42:26.807Z GET /wda/locked (after lock): OK false',
].join('\n');

const rec = (c, device, result, extra = {}) => ({
  case: c,
  device,
  build: HEAD,
  result,
  artifact: `${DIR}/${c.replace(/\W+/g, '-')}-${device}.txt`,
  ...extra,
});
// The head of 2026-11-30, with each attempt of QP-06 at the lock (a clean rerun).
const head = () => [
  rec('QP-01/03/04/09 smoke', 'pixel3', 'PASS'),
  rec('QP-01/03/04/09 smoke 1st try', 'a10s', 'FAIL'),
  rec('QP-01/03/04/09 smoke (rerun after pm clear)', 'a10s', 'PASS'),
  rec('QP-05', 'pixel3', 'PASS'),
  rec('BGA-02', 'pixel3', 'PARTIAL'),
  rec('PLY-02', 'pixel3', 'NOT RUN — run limit'),
  rec('QP-05', 'iphone', 'PASS'),
  rec('QP-06 1st run', 'iphone', 'FAIL', {step: LOCK}),
  rec('QP-06 rerun', 'iphone', 'FAIL', {step: LOCK}),
  rec('QP-07 1st run', 'iphone', 'FAIL', {step: 'the mini player shows'}),
  rec('QP-07 (precondition: long surah paused mid-track)', 'iphone', 'PASS'),
  rec('QP-08', 'iphone', 'PASS'),
];
const decide = (records, extra = {}) =>
  decideHold({
    records: parseResults(records.map(r => JSON.stringify(r)).join('\n')),
    build: HEAD,
    priorityOf,
    proofPath: PROBE_PATH,
    readProof: p => (p === PROBE_PATH ? PROBE : null),
    resultsFile: RESULTS,
    trainStart: START,
    appIds: APP_IDS,
    devices: DEVICES,
    ...extra,
  });

test('case ids: one id, the slash list, and no id', () => {
  assert.deepEqual(caseIdsOf('QP-06 1st run'), ['QP-06']);
  assert.deepEqual(caseIdsOf('QP-01/03/04/09 smoke'), [
    'QP-01',
    'QP-03',
    'QP-04',
    'QP-09',
  ]);
  assert.deepEqual(caseIdsOf('PLY-01 (via play-pause.yaml)'), ['PLY-01']);
  assert.deepEqual(caseIdsOf('smoke'), []);
  assert.deepEqual(caseIdsOf(''), []);
});

test('build numbers', () => {
  assert.equal(buildNumber(HEAD), 5235);
  assert.equal(buildNumber('5240'), 5240);
  assert.equal(buildNumber('?'), null);
});

test('one stable device id for each name the train and the Auditor write', () => {
  assert.ok(
    DEVICES.iphone && DEVICES.pixel3,
    'the policy has deviceBroker.devices',
  );
  for (const name of [
    'iphone',
    'test iPhone',
    'iPhone 15 Pro',
    '00008130-001675D43E98001C',
  ])
    assert.equal(deviceKey(name, DEVICES), 'iphone', name);
  for (const name of ['pixel3', 'Pixel 3', '8BNX1CU9Z'])
    assert.equal(deviceKey(name, DEVICES), 'pixel3', name);
  for (const name of [
    'a10s',
    'Galaxy A10s',
    'Samsung Galaxy A10s',
    'R9AR20A7FPJ',
  ])
    assert.equal(deviceKey(name, DEVICES), 'a10s', name);
  assert.equal(deviceKey('iPhone 16 Pro simulator', DEVICES), 'ios-sim');
  assert.equal(deviceKey('qariah_pixel_7', DEVICES), 'android-emulator');
  assert.equal(deviceKey('emulator-5554', DEVICES), 'android-emulator');
  // With no policy, the names still meet.
  assert.equal(deviceKey('test iPhone'), deviceKey('iPhone 15 Pro'));
});

test('the foreground window of dumpsys window', () => {
  assert.equal(
    focusedPackage(
      '  mCurrentFocus=Window{9b1c3d u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}\n',
    ),
    'com.google.android.apps.nexuslauncher',
  );
  assert.equal(
    focusedPackage(
      'mCurrentFocus=Window{1 u0 com.qariah.app/com.qariah.app.MainActivity}',
    ),
    'com.qariah.app',
  );
  assert.equal(focusedPackage('mCurrentFocus=null'), 'none');
  assert.equal(
    focusedPackage('mCurrentFocus=Window{2 u0 NotificationShade}'),
    'NotificationShade',
  );
  assert.equal(focusedPackage(''), 'unknown');
});

test('the probe must be read by the harness, from this train, with the app away', () => {
  const ok = {step: LOCK, trainStart: START, appIds: APP_IDS};
  assert.deepEqual(probeProblems(PROBE, ok), []);
  assert.equal(probeAppState(PROBE, LOCK), 'closed');
  assert.equal(
    probeAppState(probeText({app: 'running'}), LOCK),
    'not in front',
  );
  const why = (text, o = ok) => probeProblems(text, o).join('; ');
  assert.match(why(OLD_PROBE), /no harness reading of the foreground app/);
  assert.match(why(probeText({reader: 'me'})), /no harness reading/);
  assert.match(
    why(probeText({front: 'unknown'})),
    /no foreground app that the harness read/,
  );
  assert.match(
    why(probeText({front: 'com.qariah.app'})),
    /had the app in front/,
  );
  assert.match(why(probeText({second: 'OK exit=0'})), /passed without the app/);
  assert.match(
    why(probeText({at1: '2026-11-27T23:40:00Z'})),
    /older than this train/,
    'a probe of an earlier train',
  );
  assert.match(
    why(PROBE, {...ok, trainStart: NaN}),
    /start of this train is not known/,
  );
  assert.match(why(PROBE, {...ok, step: 'POST /wda/unlock'}), /no run of/);
  assert.match(
    why(PROBE, {...ok, step: 'POST /wda/lo'}),
    /no run of/,
    'a prefix',
  );
});

test('a rerun PASS replaces a FAIL; a P1 FAIL and NOT RUN do not count', () => {
  const f = failuresOn(head(), {build: HEAD, priorityOf, devices: DEVICES});
  assert.deepEqual(
    f.map(x => `${x.id} ${x.device}`),
    ['QP-06 iphone'],
  );
  assert.equal(f[0].attempts.length, 2);
});

test('#1327: one P0 case fails only at the tool step, the probe of this train reproduces it → hold', () => {
  const d = decide(head());
  assert.equal(d.verdict, 'hold', d.why);
  assert.deepEqual(
    {
      case: d.hold.case,
      device: d.hold.device,
      deviceKey: d.hold.deviceKey,
      step: d.hold.step,
      proof: d.hold.proof,
      app: d.hold.app,
      build: d.hold.build,
    },
    {
      case: 'QP-06',
      device: 'iphone',
      deviceKey: 'iphone',
      step: LOCK,
      proof: PROBE_PATH,
      app: 'closed',
      build: HEAD,
    },
  );
});

test('no P0 failure is green', () => {
  const d = decide(head().filter(r => !r.case.startsWith('QP-06')));
  assert.equal(d.verdict, 'green');
});

test('two P0 cases fail → red', () => {
  const r = head();
  r.push(rec('QP-08 rerun', 'iphone', 'FAIL', {step: LOCK}));
  const d = decide(r);
  assert.equal(d.verdict, 'red');
  assert.match(d.why, /2 P0 cases fail/);
});

test('the same case on two devices → red; two names of one device are one case', () => {
  const r = head();
  r.push(rec('QP-06', 'pixel3', 'FAIL', {step: LOCK}));
  assert.equal(decide(r).verdict, 'red');
  const s = head();
  s[8] = {...s[8], device: 'test iPhone'};
  assert.equal(
    decide(s).verdict,
    'hold',
    'iphone and test iPhone are one device',
  );
});

test('a case that fails also on the app (another step) → red', () => {
  const r = head();
  r.splice(
    8,
    0,
    rec('QP-06 (after Not now)', 'iphone', 'FAIL', {
      step: 'Now Playing plays Qariah before the lock',
    }),
  );
  const d = decide(r);
  assert.equal(d.verdict, 'red');
  assert.match(d.why, /fails also at another step/);
});

test('an attempt that names no step → red', () => {
  const r = head();
  delete r[7].step;
  assert.equal(decide(r).verdict, 'red');
  const s = head();
  delete s[8].step;
  assert.match(decide(s).why, /names no failed step/);
});

test('the real 2026-11-30 records stay red: two attempts failed at app checks', () => {
  const r = head().filter(x => x.case !== 'QP-06 rerun');
  r.push(
    rec('QP-06 isolated rerun', 'iphone', 'FAIL', {
      step: 'the Listen tab is visible',
    }),
    rec('QP-06 (precondition: long surah paused mid-track)', 'iphone', 'FAIL', {
      step: LOCK,
    }),
  );
  assert.equal(decide(r).verdict, 'red');
});

test('an old probe cannot hold a case: another directory, an older time, no harness reading', () => {
  const old = '/evidence/train-2026-11-27/ios-iphone-QP-06-probe.txt';
  assert.match(
    decide(head(), {proofPath: old, readProof: () => PROBE}).why,
    /not in the evidence directory of this train/,
  );
  assert.match(
    decide(head(), {readProof: () => probeText({at1: '2026-11-27T23:40:00Z'})})
      .why,
    /older than this train/,
  );
  assert.match(
    decide(head(), {readProof: () => OLD_PROBE}).why,
    /no harness reading/,
    'the hand-written probe of #1327',
  );
  assert.match(
    decide(head(), {readProof: () => probeText({front: 'com.qariah.app'})}).why,
    /app in front/,
  );
  assert.match(decide(head(), {resultsFile: ''}).why, /no results file/);
});

test('no probe, a missing probe, a passing probe, or the case artifact as the probe → red', () => {
  assert.match(decide(head(), {proofPath: null}).why, /no probe file/);
  assert.match(
    decide(head(), {proofPath: `${DIR}/nowhere.txt`}).why,
    /missing or empty/,
  );
  assert.match(
    decide(head(), {readProof: () => PROBE.replace(/: ERROR/g, ': OK')}).why,
    /passed without the app/,
  );
  const r = head();
  assert.match(
    decide(r, {proofPath: r[7].artifact, readProof: () => PROBE}).why,
    /artifact of the case itself/,
  );
});

test('a FAIL with no case id → red', () => {
  const r = head().filter(x => !x.case.startsWith('QP-06'));
  r.push(rec('smoke', 'iphone', 'FAIL', {step: LOCK}));
  assert.match(decide(r).why, /no case id/);
});

test('a case with no priority in the catalog counts as P0', () => {
  const r = head().filter(x => !x.case.startsWith('QP-06'));
  r.push(rec('NEW-01', 'iphone', 'FAIL', {step: LOCK}));
  const d = decide(r, {priorityOf: () => undefined});
  assert.equal(d.verdict, 'hold');
  assert.equal(d.hold.priority, 'P0');
});

test('records of other builds do not count', () => {
  const r = head().map(x =>
    x.case.startsWith('QP-06') ? {...x, build: '3.2.5 (5230) aaaaaaa'} : x,
  );
  assert.equal(decide(r).verdict, 'green');
});

test('a change set reuses the probe of the hold, only for the same step', () => {
  const cs = '3.2.5 (5238) bbbbbbb';
  const r = head();
  r.push(
    holdRecord(decide(head()).hold, {issue: 1327, at: '2026-12-01T01:00:00Z'}),
  );
  r.push({...rec('QP-06', 'iphone', 'FAIL', {step: LOCK}), build: cs});
  const ok = decide(r, {build: cs, proofPath: null});
  assert.equal(ok.verdict, 'hold', ok.why);
  assert.equal(ok.hold.proof, PROBE_PATH);
  r[r.length - 1].step = 'the position moves while locked';
  assert.equal(decide(r, {build: cs, proofPath: null}).verdict, 'red');
});

test('the HOLD record and the owner-queue body', () => {
  const h = holdRecord(decide(head()).hold, {
    issue: 1327,
    at: '2026-12-01T01:00:00Z',
  });
  assert.equal(h.result, HOLD);
  assert.equal(h.rule, HOLD_RULE);
  assert.equal(h.verdict, 'environment');
  assert.equal(h.issue, 1327);
  assert.equal(h.deviceKey, 'iphone');
  assert.equal(h.app, 'closed');
  assert.equal(h.proof, PROBE_PATH);
  const body = holdBody(decide(head()).hold, {date: '2026-11-30'});
  assert.match(body, /^\*\*Impact:\*\*/m);
  assert.match(body, /## What fixes it \(agent work\)/);
  assert.match(
    body,
    /build 5235 or later clears the hold; the hold does not expire/,
  );
});

// The Auditor's and the Promoter's side.
const file = (name, records) => ({
  name,
  records: parseResults(records.map(r => JSON.stringify(r)).join('\n')),
});
const hold = (extra = {}) => ({
  ...holdRecord(decide(head()).hold, {issue: 1327, at: '2026-12-01T01:00:00Z'}),
  ...extra,
});
const open = files => openHolds(files, {devices: DEVICES});

test('a hold with no PASS is open, the Auditor refuses READY, the Promoter refuses a public beta', () => {
  const o = open([file('train-2026-11-30', [...head(), hold()])]);
  assert.equal(o.length, 1);
  assert.equal(o[0].case, 'QP-06');
  assert.equal(o[0].deviceKey, 'iphone');
  const why = holdRefusals(o);
  assert.equal(why.length, 1);
  assert.match(why[0], /QP-06 on iphone is on hold since build .*5235.*#1327/);
  assert.deepEqual(holdRefusals([]), []);
  assert.match(promotionHoldRefusal('public-beta', o), /^refused: QP-06/);
  assert.equal(promotionHoldRefusal('public-beta', []), null);
  assert.equal(promotionHoldRefusal('prod', o), null, 'a production start');
});

test('a hold does not expire: only a PASS on the held build or a later one clears it', () => {
  // A READY on D-2, the HOLD on D-1, a public beta on D: the hold stays open after D.
  const t = file('train-2026-11-30', [hold({at: '2026-11-01T01:00:00Z'})]);
  assert.equal(open([t]).length, 1);
  const pass = (build, extra = {}) =>
    file('audit-2026-12-02', [
      {...rec('QP-06', 'iPhone 15 Pro', 'PASS'), build, ...extra},
    ]);
  assert.equal(open([t, pass('3.2.6 (5240) ccc')]).length, 0);
  assert.equal(open([t, pass(HEAD)]).length, 0, 'the same build');
  assert.equal(open([t, pass('3.2.5 (5230) ddd')]).length, 1, 'an older build');
  assert.equal(open([t, pass('?')]).length, 1, 'no build number');
  assert.equal(
    open([t, pass('3.2.6 (5240) ccc', {artifact: ''})]).length,
    1,
    'a PASS with no artifact',
  );
  assert.equal(
    open([t, pass('3.2.6 (5240) ccc', {device: 'Pixel 3'})]).length,
    1,
    'another device',
  );
  assert.equal(
    open([t, pass('3.2.6 (5240) ccc', {device: '00008130-001675D43E98001C'})])
      .length,
    0,
    'the udid of the test iPhone',
  );
});

test('in the same file, only a PASS after the HOLD line clears it', () => {
  const before = file('train-2026-11-30', [
    rec('QP-06 early', 'iphone', 'PASS'),
    hold(),
  ]);
  assert.equal(open([before]).length, 1);
  const after = file('train-2026-11-30', [
    hold(),
    {...rec('QP-06 change set', 'iphone', 'PASS'), build: '3.2.5 (5238) e'},
  ]);
  assert.equal(open([after]).length, 0);
});

test('a PASS whose result or note says a step or data did not run is PARTIAL (#1342)', () => {
  const upg = extra => ({
    case: 'UPG-01',
    device: 'emulator',
    build: '4920',
    artifact: 'install.txt',
    ...extra,
  });
  // A clean PASS, also with a note that has none of the words, stays PASS.
  assert.equal(
    resultOf(upg({result: 'PASS', note: 'all of data set D; Loved 1 kept'})),
    'PASS',
  );
  assert.equal(
    resultOf(upg({result: 'PASS', note: 'play kept running after relaunch'})),
    'PASS',
  );
  assert.equal(resultOf(upg({result: 'PASS (10 columns shown)'})), 'PASS');
  // Each listed phrase, in the note and in the result text.
  const phrases = {
    'not run': 'steps 1-3, 5 and 6 not run by hand',
    'not seeded': 'Loved 1 kept. D2-D5, D7 not seeded',
    'not checked': 'D6 mini-player item not checked',
    'not verified': 'the iOS part not verified',
    'not tested': 'airplane mode not tested',
    'not saved': 'personal note not saved in the seed',
    unseeded: 'D3 unseeded',
  };
  assert.deepEqual(Object.keys(phrases), PARTIAL_WORDS);
  for (const [word, note] of Object.entries(phrases)) {
    assert.equal(resultOf(upg({result: 'PASS', note})), null, `note: ${word}`);
    assert.equal(
      resultOf(upg({result: `PASS (${note})`})),
      null,
      `result: ${word}`,
    );
  }
  assert.equal(resultOf(upg({result: 'PARTIAL', note: 'not seeded'})), null);
  assert.equal(resultOf(upg({result: 'FAIL', note: 'D7 not seeded'})), 'FAIL');
  // A partial PASS does not replace an earlier FAIL of the same case.
  const fails = failuresOn(
    [
      rec('QP-05', 'pixel3', 'FAIL'),
      rec('QP-05', 'pixel3', 'PASS', {note: 'step 3 not run'}),
    ],
    {build: HEAD, priorityOf: () => 'P0', devices: DEVICES},
  );
  assert.equal(fails.length, 1);
  assert.equal(
    failuresOn(
      [rec('QP-05', 'pixel3', 'FAIL'), rec('QP-05', 'pixel3', 'PASS')],
      {build: HEAD, priorityOf: () => 'P0', devices: DEVICES},
    ).length,
    0,
  );
  // Such a PASS does not clear a hold.
  const t = file('train-2026-11-30', [hold({at: '2026-11-01T01:00:00Z'})]);
  const pass = note =>
    file('audit-2026-12-02', [
      {
        ...rec('QP-06', 'iPhone 15 Pro', 'PASS'),
        build: '3.2.6 (5240) ccc',
        note,
      },
    ]);
  assert.equal(open([t, pass('full run')]).length, 0);
  assert.equal(open([t, pass('the playlist was not seeded')]).length, 1);
});

test('the policy has the hold block, and it names this CLI', () => {
  const policy = JSON.parse(
    readFileSync(
      new URL('../../docs/operations/auto-sprint-policy.json', import.meta.url),
      'utf8',
    ),
  );
  const h = policy.train.hold;
  assert.match(h._comment, /D1 A/);
  for (const k of ['probe', 'decide', 'record'])
    assert.match(h[k], new RegExp(`scripts/train-hold\\.mjs ${k}\\b`));
  assert.match(h.auditor, /release-audit\.mjs holds/);
  assert.match(h.promoter, /promotion start/);
});

// The I/O and the CLI, end to end, in a scratch directory.
test('readOpenHolds reads every results.ndjson of an evidence directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-hold-ev-'));
  try {
    mkdirSync(join(dir, 'train-2026-11-30'));
    writeFileSync(
      join(dir, 'train-2026-11-30', 'results.ndjson'),
      `${JSON.stringify(hold())}\n`,
    );
    assert.equal(readOpenHolds({dir, devices: DEVICES}).length, 1);
    mkdirSync(join(dir, 'audit-2026-12-02'));
    writeFileSync(
      join(dir, 'audit-2026-12-02', 'results.ndjson'),
      `${JSON.stringify({...rec('QP-06', 'test iPhone', 'PASS'), build: '3.2.6 (5240) c'})}\n`,
    );
    assert.equal(readOpenHolds({dir, devices: DEVICES}).length, 0);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('CLI: probe through adb, decide, record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-hold-'));
  try {
    const node = process.execPath;
    // A fake adb: the launcher in front, no Qariah process (FRONT changes the front app).
    const adb = join(dir, 'adb');
    writeFileSync(
      adb,
      `#!${node}\nconst a = process.argv.slice(2);\nif (a.includes('dumpsys')) { console.log('  mCurrentFocus=Window{9 u0 ' + (process.env.FRONT || 'com.google.android.apps.nexuslauncher') + '/x.Main}'); process.exit(0); }\nif (a.includes('pidof')) process.exit(1);\nprocess.exit(0);\n`,
    );
    chmodSync(adb, 0o755);
    const env = {...process.env, ADB: adb};
    const results = join(dir, 'results.ndjson');
    const rows = head().map(r =>
      r.case.startsWith('QP-06') ? {...r, device: 'Pixel 3'} : r,
    );
    writeFileSync(results, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`);
    const probe = join(dir, 'android-pixel3-QP-06-probe.txt');
    const step = [
      CLI,
      'probe',
      '--platform=android',
      '--device=8BNX1CU9Z',
      `--step=${LOCK}`,
      `--out=${probe}`,
      '--',
      node,
      '-e',
      'console.error("Timed out while waiting until the screen gets locked"); process.exit(1)',
    ];
    const p = spawnSync(node, step, {encoding: 'utf8', env});
    assert.equal(p.status, 3, p.stderr + p.stdout);
    const text = readFileSync(probe, 'utf8');
    assert.match(text, /^# reader: adb$/m);
    assert.match(
      text,
      /front=com\.google\.android\.apps\.nexuslauncher app=stopped/,
    );

    const body = join(dir, 'body.md');
    const d = spawnSync(
      node,
      [
        CLI,
        'decide',
        `--results=${results}`,
        `--build=${HEAD}`,
        `--proof=${probe}`,
        `--body-out=${body}`,
        '--json',
      ],
      {encoding: 'utf8'},
    );
    assert.equal(d.status, 3, d.stderr + d.stdout);
    const out = JSON.parse(d.stdout);
    assert.equal(out.hold.case, 'QP-06');
    assert.equal(out.hold.deviceKey, 'pixel3');
    assert.match(readFileSync(body, 'utf8'), /QP-06/);

    const r = spawnSync(
      node,
      [
        CLI,
        'record',
        `--results=${results}`,
        `--build=${HEAD}`,
        `--proof=${probe}`,
        '--issue=1327',
      ],
      {encoding: 'utf8'},
    );
    assert.equal(r.status, 3, r.stderr + r.stdout);
    const lines = parseResults(readFileSync(results, 'utf8'));
    assert.equal(lines.at(-1).result, HOLD);
    assert.equal(lines.at(-1).issue, 1327);

    // The app in front: the step still fails, but the probe proves nothing.
    const front = spawnSync(node, step, {
      encoding: 'utf8',
      env: {...env, FRONT: 'com.qariah.app'},
    });
    assert.equal(front.status, 3);
    const red = spawnSync(
      node,
      [
        CLI,
        'decide',
        `--results=${results}`,
        `--build=${HEAD}`,
        `--proof=${probe}`,
      ],
      {encoding: 'utf8'},
    );
    assert.equal(red.status, 4, red.stdout);
    assert.match(red.stdout, /app in front/);

    // A probe outside the train's evidence directory.
    const elsewhere = mkdtempSync(join(tmpdir(), 'train-hold-other-'));
    try {
      const other = join(elsewhere, 'probe.txt');
      writeFileSync(other, text);
      const o = spawnSync(
        node,
        [
          CLI,
          'decide',
          `--results=${results}`,
          `--build=${HEAD}`,
          `--proof=${other}`,
        ],
        {encoding: 'utf8'},
      );
      assert.equal(o.status, 4);
      assert.match(o.stdout, /not in the evidence directory of this train/);
    } finally {
      rmSync(elsewhere, {recursive: true, force: true});
    }

    const ok = spawnSync(node, [...step.slice(0, -3), node, '-e', ''], {
      encoding: 'utf8',
      env,
    });
    assert.equal(ok.status, 0, 'the step works without the app');
    const u = spawnSync(
      node,
      [CLI, 'record', `--results=${results}`, `--build=${HEAD}`],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(u.status, 2, 'record needs --issue');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
