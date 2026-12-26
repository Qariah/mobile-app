// @ai
//
// scripts/__tests__/work-gates.test.mjs
// -------------------------------------
// Graph v2 Gates 1 and 2: the work-order block, the close note, the records rule,
// the size rules of work-start, and the PR contract (scripts/pr-contract.mjs).
//
// Run:  node --test scripts/__tests__/work-gates.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  CLOSE_NOTE_MARKER,
  isRecordsPath,
  parseCloseNote,
  parseDeviceCases,
  parseVerificationBlock,
  parseWorkOrderBlock,
  renderCloseNote,
  upsertWorkOrderBlock,
  validateWorkOrder,
} from '../work-lib.mjs';
import {checkSizeRules, hasOwnerGo} from '../work-start.mjs';
import {cleanTree, closePlan} from '../work-close.mjs';
import {
  casesForRange,
  casePlatforms,
  devicePlatform,
  evaluate,
  parsePlan,
  pathTokens,
  requiredCases,
  tokenMatches,
  nativeReasons,
  trainReasons,
} from '../pr-contract.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const read = rel => readFileSync(join(REPO, rel), 'utf8');
const plan = parsePlan(read('docs/operations/regression-test-plan.md'));
const policy = JSON.parse(read('docs/operations/auto-sprint-policy.json'));
/** An upstream-sync branch: since D1 A (2026-12-12) the only PR that takes Lane: train. */
const SYNC = 'chore/upstream-sync-2026-12-12';

const ORDER = {
  size: 'S',
  holder: 'local_abc-123',
  branch: 'qariah/x',
  worktree: '/w/x',
  files: 'components/x.tsx',
  devices: 'none',
  upstream: 'qariah-only — none',
  scope: 'fix the label',
};

// --- the work order --------------------------------------------------------

test('a work-order block round-trips through upsert and parse', () => {
  const body = upsertWorkOrderBlock('Intro text.', ORDER);
  assert.deepEqual(parseWorkOrderBlock(body), ORDER);
  assert.equal(validateWorkOrder(parseWorkOrderBlock(body)).ok, true);
  // A second upsert replaces the block; the intro and a later section stay.
  const again = upsertWorkOrderBlock(`${body}\n## Notes\nkeep me`, {
    ...ORDER,
    branch: 'qariah/y',
  });
  assert.equal(parseWorkOrderBlock(again).branch, 'qariah/y');
  assert.equal(again.match(/### Work order/g).length, 1);
  assert.match(again, /^Intro text\./);
  assert.match(again, /## Notes\nkeep me/);
});

test('validateWorkOrder names each bad field', () => {
  const r = validateWorkOrder({
    ...ORDER,
    size: 'XL',
    devices: 'pixel9',
    upstream: 'maybe — x',
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /size "XL"/.test(e)));
  assert.ok(r.errors.some(e => /pixel9/.test(e)));
  assert.ok(r.errors.some(e => /upstream "maybe"/.test(e)));
  assert.ok(
    validateWorkOrder({...ORDER, branch: ''}).errors.some(e =>
      /branch/.test(e),
    ),
  );
});

test('size rules: S needs one line; M needs a valid Scope issue; L needs a proposal and go', () => {
  assert.equal(checkSizeRules({size: 'S', scope: 'one line'}).ok, true);
  assert.equal(checkSizeRules({size: 'S', scope: ''}).ok, false);
  assert.equal(checkSizeRules({size: 'M', scope: '#5'}).ok, false);
  const scoped = {
    number: 5,
    body: [
      '### Scope',
      '- Source: issue #5',
      '- Kind: feature',
      '- Goal: a goal',
      '- Change: a change',
      '- Files: components/x.tsx',
      '- Acceptance: it shows',
      '- Test: jest components/x.test.tsx',
      '- Size: M',
      '- Risk: low',
    ].join('\n'),
  };
  assert.equal(
    checkSizeRules({size: 'M', scope: '#5', scopeIssue: scoped}).ok,
    true,
  );
  const big = {...scoped, body: scoped.body.replace('Size: M', 'Size: L')};
  assert.equal(
    checkSizeRules({size: 'M', scope: '#5', scopeIssue: big}).ok,
    false,
  );
  const l = checkSizeRules({size: 'L', scope: '#5', scopeIssue: big});
  assert.equal(l.ok, false); // no proposal
  const l2 = checkSizeRules({
    size: 'L',
    scope: '#5',
    scopeIssue: big,
    proposal: 'https://claude.ai/artifact/x',
    comments: [],
  });
  assert.equal(l2.ok, true);
  assert.equal(l2.waitForGo, true);
  const go = [{author: {login: 'omar-zarka'}, body: 'go'}];
  assert.equal(
    checkSizeRules({
      size: 'L',
      scope: '#5',
      scopeIssue: big,
      proposal: 'https://x',
      comments: go,
    }).waitForGo,
    false,
  );
});

test('size L: a PROTECTED match is a warning, not an error (owner, 2026-12-08, D6 A)', () => {
  const body = [
    '### Scope',
    '- Source: issue #1024',
    '- Kind: feature',
    '- Goal: gate the assets in catalog-r2',
    '- Change: a change',
    '- Files: services/x.ts',
    '- Acceptance: it shows',
    '- Test: jest services/x.test.ts',
    '- Size: L',
    '- Risk: medium',
  ].join('\n');
  const issue = {number: 1024, body};
  const go = [{author: {login: 'omar-zarka'}, body: 'go'}];
  const l = checkSizeRules({
    size: 'L',
    scope: '#1024',
    scopeIssue: issue,
    proposal: 'https://claude.ai/artifact/x',
    comments: go,
  });
  assert.deepEqual(l.errors, []);
  assert.equal(l.ok, true);
  assert.equal(l.waitForGo, false);
  assert.match(l.warnings.join(), /catalog in R2/);
  // With no go, the order waits; the match is still only a warning.
  const wait = checkSizeRules({
    size: 'L',
    scope: '#1024',
    scopeIssue: issue,
    proposal: 'https://claude.ai/artifact/x',
    comments: [],
  });
  assert.equal(wait.ok, true);
  assert.equal(wait.waitForGo, true);
  // Size M: the same match stays an error.
  const m = checkSizeRules({
    size: 'M',
    scope: '#1024',
    scopeIssue: {...issue, body: body.replace('Size: L', 'Size: M')},
  });
  assert.equal(m.ok, false);
  assert.match(m.errors.join(), /catalog in R2/);
  assert.deepEqual(m.warnings, []);
});

test('only the owner can say go', () => {
  assert.equal(
    hasOwnerGo([{author: {login: 'omar-zarka'}, body: 'Go ahead'}]),
    true,
  );
  assert.equal(hasOwnerGo([{author: {login: 'someone'}, body: 'go'}]), false);
  assert.equal(
    hasOwnerGo([{author: {login: 'omar-zarka'}, body: 'no, do not go'}]),
    false,
  );
});

// --- the records rule (one rule for the hook and pr-contract) -----------------

test('records paths', () => {
  for (const p of [
    'docs/operations/x.md',
    'docs/operations/lessons.ndjson',
    'planning/digests/2026-11-26.md',
    'TECH_DEBT.md',
    'DIVERGENCE_LEDGER.md',
    'HANDOFF.md',
    'docs/operations/system-map.html',
  ])
    assert.equal(isRecordsPath(p), true, p);
  for (const p of [
    'CLAUDE.md',
    'docs/operations/auto-sprint-policy.json',
    'docs/operations/active-rollout.json',
    'docs/../scripts/x.mjs',
    'scripts/work-start.mjs',
    'planning/x.sh',
    'components/x.tsx',
    'README.md',
    '',
  ])
    assert.equal(isRecordsPath(p), false, p);
});

test('the edit hook and pr-contract use the same records rule', () => {
  const hook = read('.claude/hooks/qariah-work-order.mjs');
  const contract = read('scripts/pr-contract.mjs');
  assert.match(hook, /isRecordsPath/);
  assert.match(hook, /scripts', 'work-lib\.mjs'/);
  assert.match(contract, /isRecordsPath,[\s\S]*from '\.\/work-lib\.mjs'/);
});

// --- the close note -------------------------------------------------------

test('the close note has the contract format, and parses back', () => {
  const note = renderCloseNote({
    outcome: 'DONE',
    prs: [1201, '#1202'],
    wentWrong: ['the build ran out of disk', 'a flaky jest test'],
    interventions: {count: 2, why: ['approve L', 'sign in']},
    lesson: 'clear DerivedData first',
  });
  assert.equal(
    note,
    [
      CLOSE_NOTE_MARKER,
      'outcome: DONE',
      'prs: #1201, #1202',
      'went-wrong: the build ran out of disk',
      '  a flaky jest test',
      'owner-interventions: 2 — approve L',
      '  sign in',
      'lesson: clear DerivedData first',
      '',
    ].join('\n'),
  );
  assert.deepEqual(parseCloseNote(`text before\n${note}`), {
    outcome: 'DONE',
    prs: [1201, 1202],
    wentWrong: ['the build ran out of disk', 'a flaky jest test'],
    ownerInterventions: {count: 2, why: ['approve L', 'sign in']},
    lesson: 'clear DerivedData first',
  });
  const empty = renderCloseNote({outcome: 'BLOCKED'});
  assert.match(empty, /^prs: none$/m);
  assert.match(empty, /^went-wrong: none$/m);
  assert.match(empty, /^owner-interventions: 0 — none$/m);
  assert.match(empty, /^lesson: none$/m);
  assert.deepEqual(parseCloseNote(empty).wentWrong, []);
  assert.equal(parseCloseNote('no marker'), null);
  assert.throws(() => renderCloseNote({outcome: 'OK'}));
  assert.throws(() =>
    renderCloseNote({outcome: 'DONE', wentWrong: ['a', 'b', 'c', 'd']}),
  );
  assert.throws(() =>
    renderCloseNote({outcome: 'DONE', interventions: {count: 1, why: []}}),
  );
});

// --- the area map ------------------------------------------------------------

test('the plan parses: the map rows and the catalog', () => {
  assert.ok(plan.rows.length >= 40, `rows ${plan.rows.length}`);
  assert.ok(Object.keys(plan.cases).length >= 150);
  assert.equal(plan.cases['PLY-01'].area, 'PLY');
  assert.match(plan.cases['PLY-01'].when, /Stage/);
});

test('path tokens: notes in parentheses are not paths; (not …) excludes', () => {
  const t = pathTokens(
    '`app/(tabs)/(a.home)/` (not `reciter/`), `i18n/` (the other files: `index.ts`, `format.ts`)',
  );
  assert.deepEqual(t.include, ['app/(tabs)/(a.home)/', 'i18n/']);
  assert.deepEqual(t.exclude, ['reciter/']);
  assert.equal(tokenMatches('config/branding.*', 'config/branding.js'), true);
  assert.equal(
    tokenMatches('config/branding.*', 'config/branding/x.js'),
    false,
  );
  assert.equal(
    tokenMatches('hooks/usePlayer*.ts', 'hooks/usePlayerQueue.ts'),
    true,
  );
  assert.equal(
    tokenMatches(
      'withQariahAndroidShortcuts.js',
      'plugins/withQariahAndroidShortcuts.js',
    ),
    true,
  );
  assert.equal(tokenMatches('homeRowConfig', 'homeRowConfig'), false);
});

test('changed paths map to cases; scripts and docs map to none', () => {
  assert.deepEqual(
    requiredCases(
      ['scripts/x.mjs', 'docs/a.md', '.github/workflows/a.yml'],
      plan,
    ).agent,
    [],
  );
  const ply = requiredCases(['components/player/Foo.tsx'], plan);
  assert.ok(ply.agent.includes('PLY-01'));
  assert.ok(ply.agent.every(id => plan.cases[id].area === 'PLY'));
  const home = requiredCases(['app/(tabs)/(a.home)/index.tsx'], plan);
  assert.ok(home.agent.some(id => id.startsWith('LST-')));
  assert.ok(!home.agent.some(id => id.startsWith('RCP-')));
  const reciter = requiredCases(['app/(tabs)/(a.home)/reciter/x.tsx'], plan);
  assert.ok(reciter.agent.some(id => id.startsWith('RCP-')));
  assert.ok(
    !reciter.agent.some(id => id.startsWith('LST-')),
    'the (not reciter/) exclude',
  );
  const i18n = requiredCases(['i18n/index.ts'], plan);
  assert.ok(i18n.hits[0].areas.includes('I18N'));
  assert.ok(
    !requiredCases(['services/x/index.ts'], plan).agent.length,
    'a bare index.ts note matches nothing',
  );
  // No Stage 1 or Stage 3 case is required per PR.
  for (const id of ply.agent) assert.match(plan.cases[id].when, /Stage 2/);
});

// --- train paths ---------------------------------------------------------------

test('native paths (L3) and train paths (D1 A: an upstream sync only)', () => {
  const base = {branch: 'qariah/x', policy};
  assert.deepEqual(nativeReasons({...base, files: ['scripts/a.mjs']}), []);
  assert.equal(nativeReasons({...base, files: ['ios/Podfile.lock']}).length, 1);
  assert.equal(
    nativeReasons({...base, files: ['android/app/build.gradle']}).length,
    1,
  );
  // L3 (owner, 2026-12-10): a seam path is no train path any more.
  assert.deepEqual(nativeReasons({...base, files: ['services/auth/x.ts']}), []);
  assert.deepEqual(
    nativeReasons({...base, files: ['config/featureFlags.ts']}),
    [],
  );
  assert.deepEqual(
    nativeReasons({
      ...base,
      files: ['components/player/Foo.tsx', '.maestro/a.yaml'],
    }),
    [],
  );
  for (const f of [
    'modules/bayaan-car/ios/BayaanCar.swift',
    'modules/qariah-memory/android/build.gradle',
    'modules/x/X.podspec',
    'plugins/withQariahLeanStart.js',
    'modules/x/app.plugin.js',
    'package-lock.json',
    'yarn.lock',
  ])
    assert.equal(nativeReasons({...base, files: [f]}).length, 1, f);
  assert.deepEqual(
    nativeReasons({...base, files: ['modules/qariah-memory/index.ts']}),
    [],
  );
  const pkg = d => JSON.stringify({scripts: {a: d}, dependencies: {x: '1'}});
  assert.deepEqual(
    nativeReasons({
      ...base,
      files: ['package.json'],
      pkgBase: pkg('1'),
      pkgHead: pkg('2'),
    }),
    [],
    'a scripts-only package.json change is not a train path',
  );
  assert.equal(
    nativeReasons({
      ...base,
      files: ['package.json'],
      pkgBase: JSON.stringify({dependencies: {x: '1'}}),
      pkgHead: JSON.stringify({dependencies: {x: '2'}}),
    }).length,
    1,
  );
  assert.equal(
    trainReasons({...base, branch: 'chore/upstream-sync-2026-11-30', files: []})
      .length,
    1,
  );
  assert.equal(
    trainReasons({...base, labels: ['upstream-sync'], files: []}).length,
    1,
  );
  // D1 A (owner, 2026-12-12): a native path is no train path.
  assert.deepEqual(trainReasons({...base, files: ['ios/Podfile.lock']}), []);
});

// --- the contract ---------------------------------------------------------------

const block = o =>
  [
    '## Summary',
    'text',
    '',
    '### Verification',
    '',
    `Work order: ${o.order ?? '#77'}`,
    `Size: ${o.size ?? 'S'}`,
    `Upstream: ${o.upstream ?? 'qariah-only — none'}`,
    `Tier 0/1: ${o.tier ?? 'node scripts/ci-local.mjs --pr — PASS'}`,
    `Device cases: ${o.cases ?? 'none'}`,
    `Owner cases: ${o.owner ?? 'none'}`,
    `Lane: ${o.lane ?? 'session'}`,
    ...(o.exemption ? [`Lane exemption: ${o.exemption}`] : []),
  ].join('\n');
const issue = (o = {}) => ({
  number: 77,
  state: 'open',
  labels: [{name: 'work-order'}],
  body: upsertWorkOrderBlock('', {...ORDER, ...o}),
});
const run = (o = {}) =>
  evaluate({
    body: block(o),
    files: o.files ?? ['scripts/a.mjs'],
    branch: o.branch ?? 'qariah/x',
    labels: [],
    issue:
      o.issue === undefined
        ? issue(o.branch ? {branch: o.branch} : {})
        : o.issue,
    policy,
    plan,
  });

test('a green contract', () => {
  const r = run();
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test('no Verification block fails', () => {
  const r = evaluate({body: 'no block', files: [], branch: 'b', policy, plan});
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /no `### Verification` block/);
});

test('the template block parses', () => {
  const v = parseVerificationBlock(read('.github/PULL_REQUEST_TEMPLATE.md'));
  assert.deepEqual(Object.keys(v).sort(), [
    'device cases',
    'lane',
    'owner cases',
    'size',
    'tier 0/1',
    'upstream',
    'work order',
  ]);
});

test('work order checks: open, label, branch, size', () => {
  assert.ok(
    run({issue: {...issue(), state: 'closed'}}).errors.some(e =>
      /not open/.test(e),
    ),
  );
  assert.ok(
    run({issue: {...issue(), labels: []}}).errors.some(e => /no label/.test(e)),
  );
  assert.ok(
    run({issue: issue({branch: 'qariah/other'})}).errors.some(e =>
      /names branch/.test(e),
    ),
  );
  assert.ok(run({size: 'M'}).errors.some(e => /differs from the size/.test(e)));
  assert.ok(run({issue: null}).errors.some(e => /does not exist/.test(e)));
  assert.ok(run({order: '77'}).errors.some(e => /not #<n> or records/.test(e)));
});

test('a records PR changes records paths only', () => {
  const ok = run({
    order: 'records',
    size: 'records',
    files: ['docs/a.md', 'TECH_DEBT.md'],
  });
  assert.equal(ok.ok, true, ok.errors.join('\n'));
  const bad = run({
    order: 'records',
    size: 'records',
    files: ['docs/a.md', 'scripts/x.mjs'],
  });
  assert.ok(
    bad.errors.some(
      e => /records paths only/.test(e) && /scripts\/x\.mjs/.test(e),
    ),
  );
  assert.ok(
    run({order: 'records', size: 'S', files: ['docs/a.md']}).errors.some(e =>
      /Size must be records/.test(e),
    ),
  );
});

test('a records PR may say that its tests did not run (#1287)', () => {
  const base = {
    order: 'records',
    size: 'records',
    files: ['planning/digests/2026-11-27.md'],
  };
  for (const tier of [
    'npm run test:scripts — not run (records only)',
    'none — records only',
  ]) {
    const r = run({...base, tier});
    assert.equal(r.ok, true, `${tier}: ${r.errors.join('\n')}`);
  }
  // Only a records PR: a code PR still needs PASS.
  const code = run({tier: 'npm test — not run (records only)'});
  assert.ok(code.errors.some(e => /Tier 0\/1 must be/.test(e)));
  // FAIL still fails, and a bare "not run" without "records" still fails.
  assert.ok(
    run({...base, tier: 'npm test — FAIL'}).errors.some(e =>
      /Tier 0\/1 failed/.test(e),
    ),
  );
  assert.ok(
    run({...base, tier: 'npm test — not run'}).errors.some(e =>
      /Tier 0\/1 must be/.test(e),
    ),
  );
});

test('device cases: fewer than the map computes fails; NOT RUN with a reason counts', () => {
  const files = ['components/player/Foo.tsx'];
  const need = requiredCases(files, plan).agent;
  const none = run({files});
  assert.ok(none.errors.some(e => /does not list/.test(e)));
  const all = need.map(id => `${id} pixel3 NOT RUN — no device`).join('; ');
  // Under Lane: train (an upstream sync, D1 A), NOT RUN with a reason passes: its own
  // build runs the cases.
  assert.deepEqual(
    run({files, cases: all, lane: 'train', branch: SYNC}).errors,
    [],
  );
  const noReason = need.map(id => `${id} pixel3 NOT RUN`).join('; ');
  assert.ok(
    run({files, cases: noReason}).errors.some(e => /no reason/.test(e)),
  );
  const p0 = Object.values(plan.cases).find(
    c => /P0/.test(c.pri) && c.area === 'PLY',
  );
  const withFail = need
    .map(id => `${id} pixel3 ${id === p0.id ? 'FAIL' : 'PASS'}`)
    .join('; ');
  assert.ok(
    run({files, cases: withFail}).errors.some(e =>
      /P0 case and it FAILED/.test(e),
    ),
  );
  assert.ok(
    run({
      cases: 'garbage text',
      files: ['.github/workflows/a.yml'],
    }).errors.some(e => /is not `<case id>/.test(e)),
  );
});

test('a scripts/ and docs/ PR may have a free-text Device cases line (D6 A)', () => {
  const r = run({
    cases: 'none: a script change, no app path',
    files: ['scripts/a.mjs', 'docs/operations/x.md'],
  });
  assert.deepEqual(r.errors, []);
  const free = run({
    cases: 'the guard test ran on the Mac',
    files: ['scripts/a.mjs', 'docs/operations/x.md'],
  });
  assert.deepEqual(free.errors, []);
  assert.ok(free.notes.some(n => /free text/.test(n)));
  // A path outside scripts/ and docs/ keeps the strict form.
  assert.ok(
    run({
      cases: 'the guard test ran on the Mac',
      files: ['scripts/a.mjs', '.claude/hooks/x.sh'],
    }).errors.some(e => /is not `<case id>/.test(e)),
  );
});

test('PARTIAL is a listed status with a reason, and it is not a PASS (D6 A, #1387)', () => {
  assert.deepEqual(
    parseDeviceCases('ROT-04 ipad-sim PARTIAL — the drag did not run'),
    [
      {
        id: 'ROT-04',
        device: 'ipad-sim',
        status: 'PARTIAL',
        reason: 'the drag did not run',
      },
    ],
  );
  const files = ['components/player/Foo.tsx'];
  const need = requiredCases(files, plan).agent;
  const partial = need.map(id => `${id} pixel3 PARTIAL — a part`).join('; ');
  assert.deepEqual(
    run({files, cases: partial, lane: 'train', branch: SYNC}).errors,
    [],
  );
  const bare = need.map(id => `${id} pixel3 PARTIAL`).join('; ');
  assert.ok(
    run({files, cases: bare, lane: 'train', branch: SYNC}).errors.some(e =>
      /PARTIAL with no reason/.test(e),
    ),
  );
});

test('L3: a lab file or a seam path takes Lane: session with no exemption (2026-12-10)', () => {
  const lab = [
    'config/qariahLabUxPreview.ts',
    'config/__tests__/qariahLabUxPreview.test.ts',
    'scripts/android-archive.sh',
  ];
  // Before L3 a lab file was a seam path and needed Lane: train or the exemption.
  assert.ok(
    !run({
      files: lab,
      cases: 'UPG-01 pixel3 PASS; UPG-01 iphone PASS',
    }).errors.some(e => /Lane must be train|Lane exemption/.test(e)),
  );
  assert.ok(
    !run({
      files: ['services/auth/x.ts'],
      cases: 'UPG-01 pixel3 PASS',
    }).errors.some(e => /Lane must be train/.test(e)),
  );
  // The exemption line still parses, and it never covers an upstream sync (D1 A).
  assert.ok(
    run({
      files: ['config/qariahLabUxPreview.ts'],
      branch: SYNC,
      cases: 'UPG-01 pixel3 PASS',
      exemption: 'lab-only',
    }).errors.some(e => /covers lab files only/.test(e)),
  );
  assert.ok(
    run({
      files: ['scripts/a.mjs'],
      branch: SYNC,
      cases: 'UPG-01 pixel3 NOT RUN — no device',
      exemption: 'audit-fix',
    }).errors.some(e => /own device case/.test(e)),
  );
  assert.ok(
    run({
      files: ['scripts/a.mjs'],
      branch: SYNC,
      cases: 'UPG-01 pixel3 PASS',
      exemption: 'fast',
    }).errors.some(e => /Lane exemption "fast"/.test(e)),
  );
});

test('D1 A: a native change takes Lane: session; only an upstream sync takes Lane: train', () => {
  // A native or dependency change merges on green CI, with a note (owner, 2026-12-12).
  const nat = run({files: ['ios/Podfile.lock']});
  assert.deepEqual(nat.errors, []);
  assert.ok(nat.notes.some(n => /nightly build tests it/.test(n)));
  assert.ok(nat.native.length === 1 && nat.train.length === 0);
  // Lane: train on a PR that is not an upstream sync: an error (nothing adopts it).
  assert.ok(
    run({files: ['ios/Podfile.lock'], lane: 'train'}).errors.some(e =>
      /upstream sync only/.test(e),
    ),
  );
  assert.ok(
    run({lane: 'train'}).errors.some(e => /upstream sync only/.test(e)),
  );
  // An upstream sync still needs Lane: train.
  assert.ok(run({branch: SYNC}).errors.some(e => /Lane must be train/.test(e)));
  assert.deepEqual(run({branch: SYNC, lane: 'train'}).errors, []);
  assert.ok(run({lane: 'fast'}).errors.some(e => /Lane "fast"/.test(e)));
});

test('tier and upstream forms', () => {
  assert.ok(
    run({tier: 'npm test — FAIL'}).errors.some(e => /Tier 0\/1 failed/.test(e)),
  );
  assert.ok(run({tier: 'npm test'}).errors.some(e => /must be/.test(e)));
  assert.ok(run({upstream: 'yes'}).errors.some(e => /Upstream "yes"/.test(e)));
});

test('device-case line parse', () => {
  assert.deepEqual(parseDeviceCases('none'), []);
  assert.deepEqual(
    parseDeviceCases('PLY-01 pixel3 PASS; MSH-02 iphone NOT RUN — no device'),
    [
      {id: 'PLY-01', device: 'pixel3', status: 'PASS', reason: ''},
      {id: 'MSH-02', device: 'iphone', status: 'NOT RUN', reason: 'no device'},
    ],
  );
});

test('the cases command for the train: areas, cases and platforms of a range', () => {
  const r = casesForRange(
    ['components/player/Foo.tsx', 'scripts/x.mjs'],
    plan,
    policy,
  );
  assert.deepEqual(r.areas, ['PLY']);
  assert.ok(r.cases.length > 0);
  for (const c of r.cases) {
    assert.equal(c.area, 'PLY');
    if (/P0/.test(c.pri)) assert.deepEqual(c.platforms, ['android', 'ios']);
  }
  assert.deepEqual(casePlatforms({pri: 'P1', who: 'agent (iPad simulator)'}), [
    'ios',
  ]);
  assert.deepEqual(casePlatforms({pri: 'P2', who: 'agent'}), ['android']);
  assert.deepEqual(
    casesForRange(['ios/Podfile.lock'], plan, policy).train.length,
    1,
  );
});

test('L3: a P0 case needs a PASS on one platform under Lane: session; the other may be NOT RUN with a reason', () => {
  const files = ['components/player/Foo.tsx'];
  const need = requiredCases(files, plan).agent;
  const p0 = need.filter(id => /P0/.test(plan.cases[id].pri));
  assert.ok(p0.length > 0, 'the player area has a P0 agent case');
  // Each P0 case PASS on Android, NOT RUN with a reason on the iPhone: green under session.
  const line = need
    .flatMap(id =>
      /P0/.test(plan.cases[id].pri)
        ? [`${id} pixel3 PASS`, `${id} iphone NOT RUN — the next train runs it`]
        : [`${id} pixel3 PASS`],
    )
    .join('; ');
  const session = run({files, cases: line});
  assert.deepEqual(session.errors, []);
  assert.ok(session.notes.some(n => /L3/.test(n)));
  assert.deepEqual(
    run({files, cases: line, lane: 'train', branch: SYNC}).errors,
    [],
  );
  // The other platform not listed at all: an error (list it as NOT RUN with a reason).
  const oneSide = need.map(id => `${id} pixel3 PASS`).join('; ');
  assert.ok(
    run({files, cases: oneSide}).errors.some(e => /not listed there/.test(e)),
  );
  // No PASS on any platform: an error under Lane: session (#1177), green under Lane: train
  // (an upstream sync only since D1 A).
  const none = need
    .flatMap(id =>
      /P0/.test(plan.cases[id].pri)
        ? [
            `${id} pixel3 NOT RUN — no device`,
            `${id} iphone NOT RUN — no device`,
          ]
        : [`${id} pixel3 PASS`],
    )
    .join('; ');
  // D1 A (2026-12-12): NOT RUN with a reason on every platform is a note, not an error.
  const noneRun = run({files, cases: none});
  for (const id of p0) {
    assert.ok(!noneRun.errors.some(e => e.includes(id)), id);
    assert.ok(
      noneRun.notes.some(n => n.includes(id) && /nightly build/.test(n)),
      id,
    );
  }
  assert.deepEqual(
    run({files, cases: none, lane: 'train', branch: SYNC}).errors,
    [],
  );
  // PASS on both platforms (the simulator counts as iOS) is green under Lane: session.
  const both = need
    .flatMap(id =>
      /P0/.test(plan.cases[id].pri)
        ? [`${id} a10s PASS`, `${id} ios-sim PASS`]
        : [`${id} pixel3 PASS`],
    )
    .join('; ');
  assert.deepEqual(run({files, cases: both}).errors, []);
  // A P1 case NOT RUN with a reason still passes under Lane: session.
  const p1 = need.find(id => !/P0/.test(plan.cases[id].pri));
  if (p1) {
    const withP1 = both.replace(
      `${p1} pixel3 PASS`,
      `${p1} pixel3 NOT RUN — no device`,
    );
    assert.deepEqual(run({files, cases: withP1}).errors, []);
  }
});

test('device names map to platforms', () => {
  assert.equal(devicePlatform('pixel3'), 'android');
  assert.equal(devicePlatform('a10s'), 'android');
  assert.equal(devicePlatform('android-emulator'), 'android');
  assert.equal(devicePlatform('iphone'), 'ios');
  assert.equal(devicePlatform('ios-sim'), 'ios');
  assert.equal(devicePlatform('laptop'), null);
});

// Disk v2 (2026-11-30, #1329): the close cleans up the tree of the work order.
test('cleanTree: marks a worktree closed and runs the janitor on it; never the main checkout', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'work-close-')));
  try {
    const g = (cwd, ...a) =>
      execFileSync('git', ['-C', cwd, ...a], {encoding: 'utf8'});
    const main = join(base, 'main');
    execFileSync('git', ['init', '-q', main]);
    g(main, 'config', 'user.email', 't@example.com');
    g(main, 'config', 'user.name', 'T');
    g(main, 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = join(base, 'wt');
    g(main, 'worktree', 'add', '-q', '-b', 'w/x', wt);
    const calls = [];
    const run = (cmd, args) => {
      calls.push(args);
      return {status: 0};
    };
    // No task tree: the tree is marked, and the timer run cleans it later.
    const env = {HOME: base, QARIAH_TASKS_TREE: join(base, 'tasks')};
    assert.equal(cleanTree(wt, 1329, 'DONE', {env, run}), 'marked');
    assert.equal(calls.length, 0);
    // With a task tree: its janitor runs (a janitor in the closed tree skips that tree).
    const janitor = join(base, 'tasks', 'scripts', 'disk-janitor.mjs');
    mkdirSync(dirname(janitor), {recursive: true});
    writeFileSync(janitor, '// fake\n');
    assert.equal(cleanTree(wt, 1329, 'DONE', {env, run}), 'cleaned');
    const m = JSON.parse(readFileSync(join(wt, '.claude', '.closed'), 'utf8'));
    assert.equal(m.order, 1329);
    assert.equal(m.outcome, 'DONE');
    assert.equal(calls[0][0], janitor);
    assert.equal(calls[0][1], `--tree=${wt}`);
    assert.equal(cleanTree(main, 1329, 'DONE', {env, run}), 'skipped');
    assert.ok(!existsSync(join(main, '.claude', '.closed')));
    assert.equal(calls.length, 1);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

// @ai Owner rule 2026-12-10 ("Close when done"): an adopted owner-queue item closes on DONE.
// #1327 (2026-11-30) waited for a train: such an item now carries a `- not-before:` line.
test('closePlan: an adopted owner-queue item closes on DONE, waits with not-before, stays open on FAILED', () => {
  const item = [
    {name: 'owner-queue'},
    {name: 'priority:P1'},
    {name: 'work-order'},
  ];
  assert.deepEqual(closePlan({labels: item, outcome: 'DONE'}), {
    end: true,
    closeIt: true,
    dropLabel: true,
  });
  assert.deepEqual(
    closePlan({
      labels: item,
      outcome: 'DONE',
      body: '<!-- owner-queue:x -->\n\n- kind: info\n- not-before: build>5300\n',
    }),
    {end: true, closeIt: false, dropLabel: true},
  );
  assert.deepEqual(closePlan({labels: item, outcome: 'FAILED'}), {
    end: true,
    closeIt: false,
    dropLabel: true,
  });
  assert.deepEqual(closePlan({labels: ['work-order'], outcome: 'DONE'}), {
    end: true,
    closeIt: true,
    dropLabel: false,
  });
  assert.deepEqual(
    closePlan({labels: ['work-order'], outcome: 'FAILED'}).closeIt,
    true,
  );
  for (const outcome of ['PARTIAL', 'BLOCKED'])
    assert.deepEqual(closePlan({labels: item, outcome}), {
      end: false,
      closeIt: false,
      dropLabel: false,
    });
  assert.equal(
    closePlan({labels: ['work-order'], outcome: 'DONE', keepOpen: true})
      .closeIt,
    false,
  );
  assert.equal(
    closePlan({labels: ['owner-queue'], outcome: 'DONE'}).dropLabel,
    false,
  );
});
