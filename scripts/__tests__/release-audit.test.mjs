// @ai
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  androidSlug,
  appPaths,
  claimBuildNumber,
  claimsFrom,
  installDirs,
  installFileNames,
  decideCandidate,
  failedGates,
  lastVerdict,
  notReadyMeta,
  readyReportProblems,
  toolPaths,
} from '../lib/release-audit.mjs';
import {
  artifactPathProblems,
  artifactsProblems,
  checkArtifact,
  parseArtifacts,
  renderArtifacts,
} from '../lib/release-artifacts.mjs';
import {trainClosed} from '../testflight-public-beta.mjs';

const NOW = Date.parse('2026-11-10T00:00:00Z');
const base = {
  action: 'public-beta',
  head: 'h',
  changed: ['app/a.tsx'],
  events: [],
  everyDays: 2,
  now: NOW,
};
const ready = (at, sha = 'old') => ({
  kind: 'ready',
  action: 'public-beta',
  build: '1',
  sha,
  at,
});

test('app paths leave out docs, scripts and flows', () => {
  assert.deepEqual(
    appPaths([
      'docs/a.md',
      'scripts/x.mjs',
      '.maestro/f.yaml',
      'README.md',
      'services/x.ts',
      'ios/Podfile',
    ]),
    ['services/x.ts', 'ios/Podfile'],
  );
});

test('an app change with no recent READY is audited', () => {
  assert.equal(decideCandidate(base).audit, true);
});

test('a docs-only change is skipped', () => {
  assert.equal(decideCandidate({...base, changed: ['docs/a.md']}).audit, false);
});

test('no record of a public beta is audited', () => {
  assert.equal(decideCandidate({...base, changed: null}).audit, true);
});

test('a READY for this commit is skipped', () => {
  assert.equal(
    decideCandidate({...base, events: [ready('2026-11-01T00:00:00Z', 'h')]})
      .audit,
    false,
  );
});

test('a READY less than the cadence old is skipped; at the cadence it is audited', () => {
  assert.equal(
    decideCandidate({...base, events: [ready('2026-11-09T00:00:00Z')]}).audit,
    false,
  );
  // The daily firing moves a little: 2 days less 6 hours is close enough.
  assert.equal(
    decideCandidate({...base, events: [ready('2026-11-08T05:00:00Z')]}).audit,
    true,
  );
});

test('a NOT READY does not delay the next audit', () => {
  const no = {
    kind: 'not-ready',
    action: 'public-beta',
    build: '1',
    at: '2026-11-09T23:00:00Z',
  };
  assert.equal(decideCandidate({...base, events: [no]}).audit, true);
});

test('a train is closed once Apple approves the version', () => {
  assert.equal(trainClosed('WAITING_FOR_REVIEW'), false);
  assert.equal(trainClosed('PREPARE_FOR_SUBMISSION'), false);
  assert.equal(trainClosed('READY_FOR_SALE'), true);
  assert.equal(trainClosed('PENDING_DEVELOPER_RELEASE'), true);
  assert.equal(trainClosed(null), false);
});

test('the claims come from the results, with no choice by the agent', () => {
  const lines = [
    JSON.stringify({
      case: 'QP-05',
      device: 'pixel3',
      build: 1,
      result: 'PASS',
      artifact: 'a.png',
    }),
    JSON.stringify({case: 'QP-06', device: 'iphone', build: 1, result: 'PASS'}),
    JSON.stringify({
      case: 'QP-07',
      device: 'iphone',
      build: 1,
      result: 'FAIL',
      artifact: 'b.png',
    }),
    'not json',
  ];
  assert.deepEqual(claimsFrom(lines, 'cases'), [
    'QP-05 pixel3 1',
    'QP-06 iphone 1',
  ]);
  assert.deepEqual(claimsFrom(lines, 'artifacts'), [
    'QP-05 pixel3 1 a.png',
    'QP-06 iphone 1 NO ARTIFACT',
  ]);
});

test('an Android artifact claim prints its install file, or MISSING', () => {
  const lines = [
    JSON.stringify({
      case: 'QP-01',
      device: 'Pixel 3',
      build: 4483,
      result: 'PASS',
      artifact: '/e/auto-2026-11-09/android-pixel3-smoke.xml',
    }),
    JSON.stringify({
      case: 'QP-01',
      device: 'Galaxy A10s',
      build: 4483,
      result: 'PASS',
      artifact: '/e/auto-2026-11-09/android-a10s-smoke.xml',
    }),
    JSON.stringify({
      case: 'QP-01',
      device: 'test iPhone 15 Pro',
      build: 4483,
      result: 'PASS',
      artifact: '/e/auto-2026-11-09/iphone/summary.json',
    }),
  ];
  const files = {
    'android-pixel3-install.txt':
      'package: com.qariah.app\n    versionCode=4483 minSdk=24 targetSdk=35\n    versionName=3.2.5\n',
  };
  const seen = [];
  const readInstall = name => {
    seen.push(name);
    return files[name] ?? null;
  };
  const out = claimsFrom(lines, 'artifacts', {readInstall});
  assert.deepEqual(seen, [
    'android-pixel3-install.txt',
    'android-a10s-install.txt',
  ]);
  assert.match(
    out[0],
    /\n {2}install: android-pixel3-install\.txt versionCode=4483 versionName=3\.2\.5 \(equals the claim build\)$/,
  );
  assert.match(out[1], /\n {2}install: MISSING android-a10s-install\.txt\./);
  assert.equal(
    out[2],
    'QP-01 test iPhone 15 Pro 4483 /e/auto-2026-11-09/iphone/summary.json',
  );
  // A stale install shows as a difference, not as a PASS.
  files['android-pixel3-install.txt'] = '    versionCode=4479\n';
  assert.match(
    claimsFrom(lines.slice(0, 1), 'artifacts', {readInstall})[0],
    /DIFFERS from the claim build 4483/,
  );
  // The cases kind does not change.
  assert.deepEqual(claimsFrom(lines.slice(0, 1), 'cases', {readInstall}), [
    'QP-01 Pixel 3 4483',
  ]);
});

test('an upgrade install file gives the after block, a plain file is unchanged (#1067)', () => {
  const lines = [
    JSON.stringify({
      case: 'UPG-01',
      device: 'Galaxy A10s',
      build: 4920,
      result: 'PASS',
      artifact: '/e/android-prod-4920/android-a10s-upgrade.log',
    }),
  ];
  let text =
    'device R9AR20A7FPJ (a10s) 2026-11-21T02:14:55Z\nbefore:\n    versionCode=4910 minSdk=24 targetSdk=36\n    versionName=3.2.4\n    lastUpdateTime=2026-11-18 15:47:22\napk sha256 abc\nPerforming Streamed Install\nSuccess\nafter:\n    versionCode=4920 minSdk=24 targetSdk=36\n    versionName=3.2.5\n    lastUpdateTime=2026-11-20 18:15:23\n';
  const readInstall = () => text;
  assert.match(
    claimsFrom(lines, 'artifacts', {readInstall})[0],
    /install: android-a10s-install\.txt versionCode=4920 versionName=3\.2\.5 \(equals the claim build\)$/,
  );
  // An after block with an old build still differs.
  text = text.replace('versionCode=4920', 'versionCode=4915');
  assert.match(
    claimsFrom(lines, 'artifacts', {readInstall})[0],
    /versionCode=4915 .*DIFFERS from the claim build 4920/,
  );
  // A plain file with no after block reads the first versionCode, as before.
  text = '    versionCode=4920 minSdk=24\n    versionName=3.2.5\n';
  assert.match(
    claimsFrom(lines, 'artifacts', {readInstall})[0],
    /versionCode=4920 versionName=3\.2\.5 \(equals the claim build\)$/,
  );
});

test('the Android slug comes from the artifact, else the device name', () => {
  assert.equal(androidSlug({artifact: 'x/android-a10s-logcat.txt'}), 'a10s');
  assert.equal(androidSlug({device: 'Galaxy A10s', artifact: 'x.png'}), 'a10s');
  assert.equal(androidSlug({device: 'Pixel 3'}), 'pixel3');
  assert.equal(androidSlug({device: 'test iPhone 15 Pro'}), null);
});

test('the full claim build text compares by its build number (#1440)', () => {
  assert.equal(claimBuildNumber('3.2.5 (5338) 30f88688f'), '5338');
  assert.equal(claimBuildNumber(5338), '5338');
  assert.equal(claimBuildNumber('5338'), '5338');
  assert.equal(claimBuildNumber('3.2.5'), null);
  const line = build =>
    JSON.stringify({
      case: 'QP-09',
      device: 'pixel3',
      build,
      result: 'PASS',
      artifact: '/e/train-2026-12-04/android-pixel3-smoke-03-mushaf-open.log',
    });
  const readInstall = () =>
    '    versionCode=5338 minSdk=24\n    versionName=3.2.5\n';
  assert.match(
    claimsFrom([line('3.2.5 (5338) 30f88688f')], 'artifacts', {readInstall})[0],
    /versionCode=5338 versionName=3\.2\.5 \(equals the claim build\)$/,
  );
  assert.match(
    claimsFrom([line('3.2.5 (5342) 30f88688f')], 'artifacts', {readInstall})[0],
    /DIFFERS from the claim build 3\.2\.5 \(5342\) 30f88688f\)$/,
  );
  assert.match(
    claimsFrom([line('3.2.5')], 'artifacts', {readInstall})[0],
    /\(the claim build 3\.2\.5 has no build number\)$/,
  );
});

test('a cs<N>- change-set claim reads its own install file first (#1394)', () => {
  const r = {
    case: 'QP-08',
    device: 'pixel3',
    build: '3.2.5 (5277) cfaf0627e',
    result: 'PASS',
    artifact: '/e/train-2026-12-02/cs1210-android-pixel3-clear-cache-stops.log',
  };
  assert.equal(androidSlug(r), 'pixel3');
  assert.deepEqual(installFileNames(r, 'pixel3'), [
    'cs1210-android-pixel3-install.txt',
    'android-pixel3-install.txt',
  ]);
  const files = {
    'cs1210-android-pixel3-install.txt':
      '    versionCode=5277\n    versionName=3.2.5\n',
    'android-pixel3-install.txt':
      '    versionCode=5272\n    versionName=3.2.5\n',
  };
  const readInstall = n => files[n] ?? null;
  assert.match(
    claimsFrom([JSON.stringify(r)], 'artifacts', {readInstall})[0],
    /install: cs1210-android-pixel3-install\.txt versionCode=5277 .*\(equals the claim build\)$/,
  );
  // With no change-set file, the plain file of the head decides.
  delete files['cs1210-android-pixel3-install.txt'];
  assert.match(
    claimsFrom([JSON.stringify(r)], 'artifacts', {readInstall})[0],
    /install: android-pixel3-install\.txt versionCode=5272 .*DIFFERS/,
  );
});

test('an -cs<N>- infix change-set claim reads its own install file first (#1440)', () => {
  const r = {
    case: 'PLY-02',
    device: 'pixel3',
    build: '3.2.5 (5342) 1a2b3c4d5',
    result: 'PASS',
    artifact:
      '/e/train-2026-12-04/android-pixel3-cs1272-play-pause-media_session.txt',
  };
  assert.equal(androidSlug(r), 'pixel3');
  assert.deepEqual(installFileNames(r, 'pixel3'), [
    'android-pixel3-cs1272-install.txt',
    'android-pixel3-install.txt',
  ]);
  const files = {
    'android-pixel3-cs1272-install.txt': '    versionCode=5342\n',
    'android-pixel3-install.txt': '    versionCode=5338\n',
  };
  assert.match(
    claimsFrom([JSON.stringify(r)], 'artifacts', {
      readInstall: n => files[n] ?? null,
    })[0],
    /install: android-pixel3-cs1272-install\.txt versionCode=5342 .*\(equals the claim build\)$/,
  );
  // A missing file names the plain file of the head.
  assert.match(
    claimsFrom([JSON.stringify(r)], 'artifacts', {readInstall: () => null})[0],
    /install: MISSING android-pixel3-install\.txt\./,
  );
});

test('an Android emulator claim has the slug emulator (#1439)', () => {
  const r = {
    device: 'android-emulator qariah_pixel_7',
    artifact: '/e/pr-1338-emulator/NTF-06b.log',
  };
  assert.equal(androidSlug(r), 'emulator');
  assert.deepEqual(installFileNames(r, 'emulator'), [
    'android-emulator-install.txt',
  ]);
});

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const ARTS = `\n\n### Artifacts\n\nios-ipa ${SHA_A} /Users/x/qariah-releases/Qariah-3.2.6-5470-public-beta.ipa\nandroid-aab ${SHA_B} /Users/x/qariah-releases/qariah-3.2.6-5470.aab\n`;

test('a READY report needs the tester text and no failed gate', () => {
  const good = `| 1 | Static gates | PASS |\n\n### What to Test\n\nPlay.${ARTS}`;
  assert.deepEqual(readyReportProblems(good), []);
  assert.equal(readyReportProblems(`| 1 | x | PASS |${ARTS}`).length, 1);
  assert.equal(
    readyReportProblems(
      `| 3 | install | NOT RUN — no device |\n### What to Test\nx${ARTS}`,
    ).length,
    1,
  );
  assert.equal(
    readyReportProblems(`| 4 | smoke | FAIL |\n### What to Test\nx${ARTS}`)
      .length,
    1,
  );
});

test('D4 A: a READY report needs the Artifacts section with both store files', () => {
  const body = '| 1 | Static gates | PASS |\n\n### What to Test\n\nPlay.';
  assert.match(readyReportProblems(body).join(), /no `### Artifacts` section/);
  const onlyIpa = `${body}\n\n### Artifacts\nios-ipa ${SHA_A} /Users/x/qariah-releases/a.ipa\n`;
  assert.match(readyReportProblems(onlyIpa).join(), /no android-aab line/);
  assert.match(
    artifactsProblems('### Artifacts\nios-ipa abc /x.ipa').join(),
    /is not `<kind> <sha256> <abs path>`/,
  );
  assert.deepEqual(artifactsProblems(ARTS), []);
});

test('D1 A: a report-only row and a GAP row do not refuse a READY', () => {
  const r = [
    '| 5a | Sample: case reruns on the candidate | PASS |',
    '| 5b | Sample: artifacts (report-only) | FAIL — #1600 to the Steward |',
    '| 9 | Release pages | GAP — screenshot review #1601 |',
    '',
    '### What to Test',
    'x',
    ARTS,
  ].join('\n');
  assert.deepEqual(readyReportProblems(r), []);
  assert.deepEqual(failedGates(r), []);
});

test('the Artifacts section: parse, render, path rule and check', () => {
  const a = parseArtifacts(ARTS);
  assert.equal(a.found, true);
  assert.equal(a.items['ios-ipa'].sha256, SHA_A);
  assert.equal(
    a.items['android-aab'].path,
    '/Users/x/qariah-releases/qariah-3.2.6-5470.aab',
  );
  assert.deepEqual(parseArtifacts(renderArtifacts(a.items)).items, a.items);
  assert.equal(parseArtifacts('no section').found, false);
  const rel = '/Users/x/qariah-releases';
  assert.deepEqual(artifactPathProblems('ios-ipa', `${rel}/a.ipa`, rel), []);
  assert.equal(
    artifactPathProblems('ios-ipa', '/Users/x/claude/a.ipa', rel).length,
    1,
  );
  assert.equal(
    artifactPathProblems('android-aab', `${rel}/a.apk`, rel).length,
    1,
  );
  const expected = a.items['android-aab'];
  assert.equal(
    checkArtifact({
      kind: 'android-aab',
      path: expected.path,
      sha256: SHA_B,
      expected,
    }).ok,
    true,
  );
  assert.match(
    checkArtifact({
      kind: 'android-aab',
      path: expected.path,
      sha256: SHA_A,
      expected,
    }).reason,
    /is not the audited sha256/,
  );
  assert.match(
    checkArtifact({
      kind: 'android-aab',
      path: '/other.aab',
      sha256: SHA_B,
      expected,
    }).reason,
    /is not the audited file/,
  );
  assert.equal(
    checkArtifact({kind: 'ios-ipa', path: 'x', sha256: 'y'}).ok,
    false,
  );
});

test('D3 A: the failed gates of a report and of a NOT READY line', () => {
  const report = [
    '| # | Gate | Result |',
    '|---|---|---|',
    '| 1 | Static | PASS |',
    '| 5a | Case reruns | FAIL — STB-05 |',
    '| 9 | Release pages | NOT RUN — no device |',
    '| 10 | UX mocks | PASS |',
  ].join('\n');
  assert.deepEqual(failedGates(report), ['5a', '9']);
  const sha = 'c'.repeat(40);
  assert.deepEqual(
    notReadyMeta(
      `release-audit: NOT READY public-beta 5461 commit=${sha} gates=5a,9\n\nbody`,
    ),
    {sha, gates: ['5a', '9']},
  );
  // An older line has no gates=: they come from the table.
  assert.deepEqual(
    notReadyMeta(
      `release-audit: NOT READY public-beta 5461 commit=${sha}\n\n${report}`,
    ),
    {sha, gates: ['5a', '9']},
  );
  assert.deepEqual(
    toolPaths(['scripts/x.mjs', 'docs/a.md', '.claude/skills/a/SKILL.md']),
    ['scripts/x.mjs', '.claude/skills/a/SKILL.md'],
  );
});

test('D3 A: after a NOT READY the candidate re-runs only the failed gates', () => {
  const sha = 'c'.repeat(40);
  const no = {
    kind: 'not-ready',
    action: 'public-beta',
    build: '5461',
    at: '2026-11-09T23:00:00Z',
  };
  const last = changed => ({...no, sha, gates: ['5a', '9'], changed});
  assert.equal(lastVerdict([no], 'public-beta'), no);
  // The same commit: skip, unless --rerun.
  const same = decideCandidate({
    ...base,
    head: sha,
    events: [no],
    last: last([]),
  });
  assert.equal(same.audit, false);
  assert.match(same.reason, /--rerun/);
  const rerun = decideCandidate({
    ...base,
    head: sha,
    events: [no],
    last: last([]),
    rerun: true,
  });
  assert.equal(rerun.mode, 'partial');
  assert.deepEqual(rerun.gates, ['5a', '9']);
  assert.equal(rerun.build, '5461');
  // A tool fix: the same build, the tools of head.
  const tool = decideCandidate({
    ...base,
    events: [no],
    last: last(['scripts/release-audit.mjs']),
  });
  assert.equal(tool.audit, true);
  assert.equal(tool.mode, 'partial');
  assert.equal(tool.sha, sha);
  // Only docs since the NOT READY: nothing to re-run.
  assert.equal(
    decideCandidate({...base, events: [no], last: last(['docs/a.md'])}).audit,
    false,
  );
  // An app fix: a new build, gates 1-4, 7 and the failed ones.
  const app = decideCandidate({
    ...base,
    events: [no],
    last: last(['components/x.tsx']),
  });
  assert.equal(app.mode, 'rebuild');
  assert.deepEqual(app.gates, ['1', '2', '3', '4', '5a', '7', '9']);
  // No verdict, or a NOT READY with no gates: the full audit.
  assert.equal(decideCandidate(base).mode, 'full');
  assert.equal(
    decideCandidate({...base, events: [no], last: {...last([]), gates: []}})
      .mode,
    'full',
  );
});

test('a sampled claim prints its note and its PASS (…) text; a partial PASS is not sampled (#1342)', () => {
  const lines = [
    JSON.stringify({
      case: 'UPG-01',
      device: 'emulator',
      build: '4920',
      result: 'PASS',
      artifact: '/e/android-prod-4920/emulator/install.txt',
      note: 'update pages shown once; Loved 1 kept. D2-D5, D7 not seeded',
    }),
    JSON.stringify({
      case: 'UPG-02',
      device: 'pixel3',
      build: 4910,
      result:
        'PASS (bookmark 1:3 kept after the upgrade; notes and Mushaf Settings values not seeded)',
      artifact: 'b.png',
    }),
    JSON.stringify({
      case: 'QP-05',
      device: 'iphone',
      build: 1,
      result: 'PASS',
      artifact: 'a.png',
      note: 'Listen shows content',
    }),
    JSON.stringify({
      case: 'QP-06',
      device: 'iphone',
      build: 1,
      result: 'PASS (am crash count 0)',
      artifact: 'c.png',
    }),
  ];
  assert.deepEqual(claimsFrom(lines, 'artifacts'), [
    'QP-05 iphone 1 a.png\n  note: Listen shows content',
    'QP-06 iphone 1 c.png\n  result: PASS (am crash count 0)',
  ]);
  assert.deepEqual(claimsFrom(lines, 'cases'), [
    'QP-05 iphone 1\n  note: Listen shows content',
    'QP-06 iphone 1\n  result: PASS (am crash count 0)',
  ]);
});

test('a batch claim reads the install file of its batch first (owner, 2026-12-05, batch A)', () => {
  const r = {
    case: 'QP-05',
    device: 'pixel3',
    build: '3.2.5 (5390) abc123def',
    result: 'PASS',
    artifact: '/e/train-2026-12-06/batch/batch-android-pixel3-qp05.png',
  };
  assert.equal(androidSlug(r), 'pixel3');
  assert.deepEqual(installFileNames(r, 'pixel3'), [
    'batch-android-pixel3-install.txt',
    'android-pixel3-install.txt',
  ]);
  const two = {
    ...r,
    artifact: '/e/x/batch-2-android-a10s-smoke.xml',
    device: 'a10s',
  };
  assert.equal(androidSlug(two), 'a10s');
  assert.deepEqual(installFileNames(two, 'a10s'), [
    'batch-2-android-a10s-install.txt',
    'android-a10s-install.txt',
  ]);
  const infix = {...r, artifact: '/e/x/android-pixel3-batch-2-qp05.png'};
  assert.deepEqual(installFileNames(infix, 'pixel3'), [
    'android-pixel3-batch-2-install.txt',
    'android-pixel3-install.txt',
  ]);
  // In the batch directory, the plain install file is the batch build.
  const readInstall = n =>
    n === 'android-pixel3-install.txt'
      ? '    versionCode=5390\n    versionName=3.2.5\n'
      : null;
  assert.match(
    claimsFrom([JSON.stringify(r)], 'artifacts', {readInstall})[0],
    /install: android-pixel3-install\.txt versionCode=5390 .*\(equals the claim build\)$/,
  );
});

test('an artifact in a batch sub-directory reads the batch install file first (#1498)', () => {
  const run = '/e/train-2026-12-06';
  assert.deepEqual(installDirs(`${run}/batch/android-auth/maestro.log`, run), [
    `${run}/batch/android-auth`,
    `${run}/batch`,
    run,
  ]);
  assert.deepEqual(
    installDirs(`${run}/android-a10s-smoke-00-launch.log`, run),
    [run],
  );
  assert.deepEqual(installDirs('/elsewhere/x.log', run), [run]);
  assert.deepEqual(installDirs(undefined, run), [run]);
});

test('a device name with the adb serial gives the model slug', () => {
  assert.equal(
    androidSlug({device: 'Pixel 3 8BNX1CU9Z', artifact: 'perf01/'}),
    'pixel3',
  );
  assert.equal(
    androidSlug({device: 'Galaxy A10s R9AR20A7FPJ', artifact: 'v4.log'}),
    'a10s',
  );
  assert.equal(
    androidSlug({device: 'android-emulator qariah_pixel_7', artifact: 'a.log'}),
    'emulator',
  );
});
