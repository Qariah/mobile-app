// @ai
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {
  existsSync,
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
  BATCH_LABEL,
  TRAIN_TREE_NAME,
  adoptMode,
  batchAfterBisect,
  batchCases,
  changeSetLabel,
  mayBisect,
  mayRecheck,
  nextBatchLabel,
  sameChangeSet,
  bisectNext,
  buildVerdict,
  TIER1_CASE,
  isTier1Row,
  caseRunner,
  gapLines,
  bisectStep,
  bisectSteps,
  changeSetLimits,
  classifyPr,
  isLaneTrain,
  mayAdoptNext,
  parseMergeLog,
  pickChangeSets,
  prFromSubject,
  touchesNative,
  trainAction,
} from '../lib/train.mjs';

const policy = JSON.parse(
  readFileSync(
    new URL('../../docs/operations/auto-sprint-policy.json', import.meta.url),
    'utf8',
  ),
);
// The adoption rules before D1 A: every kind of adoptOrder. The live policy adopts only an
// upstream sync since 2026-12-12 (train.adoptKinds); its own test is below.
const trainAllKinds = {...policy.train, adoptKinds: undefined};
const ctx = {adopt: policy.adopt, train: trainAllKinds};

test('D1 A: the nightly build adopts only an upstream sync (2026-12-12)', () => {
  assert.deepEqual(policy.train.adoptKinds, ['upstream-sync']);
  const c = [
    {number: 5, kind: 'loop-draft', green: true, mergeable: true},
    {number: 6, kind: 'lane-train', green: true, mergeable: true},
    {number: 9, kind: 'upstream-sync', green: true, mergeable: true},
  ];
  const {take, wait} = pickChangeSets(c, {
    adopt: policy.adopt,
    train: policy.train,
  });
  assert.deepEqual(
    take.map(x => x.number),
    [9],
  );
  for (const n of [5, 6])
    assert.match(wait.find(w => w.number === n).why, /merges on green CI/);
  const none = pickChangeSets(c.slice(0, 2), {
    adopt: policy.adopt,
    train: policy.train,
  });
  assert.deepEqual(none.take, []);
  assert.ok(
    policy.train.audit &&
      /release-audit\.mjs post/.test(policy.train.audit.post),
  );
  assert.match(policy.train.red.revert, /Lane: session/);
});

test('the policy has the train and workers blocks', () => {
  assert.ok(policy.train.branch.includes('{YYYY-MM-DD}'));
  assert.equal(policy.workers.task, 'worker');
  assert.equal(policy.workers.bundlesPerRun, 1);
  assert.ok(policy.runLimits.worker.maxToolCalls > 0);
});

test('prFromSubject and parseMergeLog read GitHub merge subjects, oldest first', () => {
  assert.equal(
    prFromSubject('Merge pull request #1155 from omar-zarka/x'),
    1155,
  );
  assert.equal(prFromSubject('Merge branch qariah-main into x'), null);
  const log =
    'bbb\t2026-11-26T10:00:00Z\tMerge pull request #2 from a/b\naaa\t2026-11-26T09:00:00Z\tMerge pull request #1 from a/c';
  assert.deepEqual(
    parseMergeLog(log).map(m => m.pr),
    [1, 2],
  );
});

test('isLaneTrain reads the Lane line of the Verification block', () => {
  assert.equal(isLaneTrain('### Verification\nLane: train\n'), true);
  assert.equal(isLaneTrain('### Verification\r\nLane: train\r\n'), true);
  assert.equal(isLaneTrain('Lane: session'), false);
  assert.equal(isLaneTrain('We talk about the Lane: train lane.'), false);
});

test('touchesNative flags the train paths', () => {
  assert.equal(touchesNative(['ios/Podfile.lock']), true);
  assert.equal(touchesNative(['package.json']), true);
  assert.equal(touchesNative(['app/index.tsx', 'docs/x.md']), false);
});

test('classifyPr: sync, lane train, loop draft, held and other', () => {
  const pr = o => ({
    number: 1,
    isDraft: true,
    headRefName: 'x',
    body: '',
    labels: [],
    ...o,
  });
  assert.equal(
    classifyPr(pr({headRefName: 'chore/upstream-sync-2026-11-24'}), ctx),
    'upstream-sync',
  );
  assert.equal(
    classifyPr(
      pr({
        headRefName: 'chore/upstream-sync-1',
        labels: [{name: 'needs-decision'}],
      }),
      ctx,
    ),
    null,
  );
  assert.equal(
    classifyPr(pr({isDraft: false, body: 'Lane: train'}), ctx),
    'lane-train',
  );
  assert.equal(
    classifyPr(pr({isDraft: true, body: 'Lane: train'}), ctx),
    null,
    'a draft Lane: train PR is not ready',
  );
  assert.equal(
    classifyPr(pr({headRefName: 'qariah/fix-12-x'}), ctx),
    'loop-draft',
  );
  assert.equal(classifyPr(pr({headRefName: 'qariah/repro-12'}), ctx), null);
  assert.equal(
    classifyPr(
      pr({headRefName: 'ops/other', labels: [{name: 'remediation-drafted'}]}),
      ctx,
    ),
    null,
  );
  assert.equal(
    classifyPr(
      pr({headRefName: 'qariah/fix-1', labels: [{name: 'blocked'}]}),
      ctx,
    ),
    null,
  );
  assert.equal(classifyPr(pr({headRefName: 'feat/x'}), ctx), null);
});

test('pickChangeSets: policy order, a cap, red and conflicting PRs wait', () => {
  const c = [
    {number: 30, kind: 'loop-draft', green: true, mergeable: true},
    {number: 20, kind: 'lane-train', green: true, mergeable: true},
    {number: 21, kind: 'lane-train', green: false, mergeable: true},
    {number: 31, kind: 'loop-draft', green: true, mergeable: false},
    {number: 32, kind: 'loop-draft', green: null, mergeable: null},
    {number: 33, kind: 'loop-draft', green: true, mergeable: true},
  ];
  const {take, wait} = pickChangeSets(c, {
    train: {...ctx.train, changeSetsPerRun: 3, maxChangeSetsPerRun: 3},
    adopt: ctx.adopt,
  });
  assert.deepEqual(
    take.map(x => x.number),
    [20, 30, 33],
  );
  assert.deepEqual(wait.map(x => x.number).sort(), [21, 31, 32]);
  const loose = pickChangeSets(c, {
    train: {...ctx.train, changeSetsPerRun: 3, maxChangeSetsPerRun: 3},
    adopt: ctx.adopt,
    unchecked: true,
  });
  assert.deepEqual(
    loose.take.map(x => x.number),
    [20, 30, 32],
  );
});

test('pickChangeSets: an upstream sync rides alone', () => {
  const c = [
    {number: 5, kind: 'loop-draft', green: true, mergeable: true},
    {number: 9, kind: 'upstream-sync', green: true, mergeable: true},
  ];
  const {take, wait} = pickChangeSets(c, ctx);
  assert.deepEqual(
    take.map(x => x.number),
    [9],
  );
  assert.equal(wait[0].why, 'an upstream sync rides alone');
});

// 2026-11-28: the owner asked the train to take more than 3 change sets when
// the disk and the time limit allow. 2026-12-10 ("more train slots"): no count limit.
test('the policy has no count limit and stops new change sets at 300 min (2026-12-10)', () => {
  assert.equal(policy.train.changeSetsPerRun, null);
  assert.equal(policy.train.maxChangeSetsPerRun, null);
  assert.deepEqual(changeSetLimits(policy.train), {
    planned: Infinity,
    max: Infinity,
  });
  assert.equal(policy.train.stopNewChangeSetsAfterMinutes, 300);
  assert.match(policy.train.changeSetLimitsNote, /2026-12-10/);
  // The close-out after the last start must still fit in the wall limit.
  assert.ok(
    policy.runLimits.autoSprint.maxWallMinutes -
      policy.train.stopNewChangeSetsAfterMinutes >=
      180,
  );
  // With no count limit, only the time and the disk stop the next change set.
  assert.equal(
    mayAdoptNext({
      elapsedMinutes: 100,
      diskOk: true,
      index: 40,
      train: policy.train,
    }).adopt,
    true,
  );
  assert.equal(
    mayAdoptNext({
      elapsedMinutes: 300,
      diskOk: true,
      index: 0,
      train: policy.train,
    }).adopt,
    false,
  );
  assert.equal(
    mayAdoptNext({
      elapsedMinutes: 10,
      diskOk: false,
      index: 0,
      train: policy.train,
    }).adopt,
    false,
  );
});

test('changeSetLimits: no max, or a max below the plan, is the plan; none at all is no limit', () => {
  assert.deepEqual(changeSetLimits({changeSetsPerRun: 3}), {
    planned: 3,
    max: 3,
  });
  assert.deepEqual(
    changeSetLimits({changeSetsPerRun: 3, maxChangeSetsPerRun: 2}),
    {planned: 3, max: 3},
  );
  assert.deepEqual(changeSetLimits({}), {planned: Infinity, max: Infinity});
  assert.deepEqual(
    changeSetLimits({changeSetsPerRun: null, maxChangeSetsPerRun: null}),
    {planned: Infinity, max: Infinity},
  );
});

test('pickChangeSets: takes up to the max, the first ones planned, the rest if time allows', () => {
  const c = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({
    number: n,
    kind: 'lane-train',
    green: true,
    mergeable: true,
  }));
  const {take, wait} = pickChangeSets(c, {
    train: {...ctx.train, changeSetsPerRun: 3, maxChangeSetsPerRun: 6},
    adopt: ctx.adopt,
  });
  assert.deepEqual(
    take.map(x => [x.number, x.tier]),
    [
      [1, 'planned'],
      [2, 'planned'],
      [3, 'planned'],
      [4, 'if-time'],
      [5, 'if-time'],
      [6, 'if-time'],
    ],
  );
  assert.deepEqual(
    wait.map(x => x.number),
    [7, 8],
  );
  assert.equal(wait[0].why, 'the train takes at most 6 change sets a run');
});

test('mayAdoptNext: the next change set only while time and disk allow', () => {
  const train = {
    changeSetsPerRun: 3,
    maxChangeSetsPerRun: 6,
    stopNewChangeSetsAfterMinutes: 300,
  };
  assert.equal(
    mayAdoptNext({elapsedMinutes: 120, diskOk: true, index: 4, train}).adopt,
    true,
  );
  const late = mayAdoptNext({
    elapsedMinutes: 300,
    diskOk: true,
    index: 1,
    train,
  });
  assert.equal(late.adopt, false);
  assert.match(late.why, /no new change set after 300 min/);
  const full = mayAdoptNext({
    elapsedMinutes: 60,
    diskOk: false,
    index: 0,
    train,
  });
  assert.equal(full.adopt, false);
  assert.match(full.why, /disk-floor/);
  assert.equal(
    mayAdoptNext({elapsedMinutes: 10, diskOk: true, index: 6, train}).adopt,
    false,
  );
});

test('trainAction skips only when nothing is new', () => {
  assert.equal(trainAction({merges: [], take: []}).action, 'skip');
  assert.equal(trainAction({merges: [{}], take: []}).action, 'run');
  assert.equal(trainAction({merges: [], take: [{}]}).action, 'run');
});

test('the bisect finds each culprit in at most ceil(log2 n) tests', () => {
  for (let n = 1; n <= 9; n++) {
    for (let culprit = 0; culprit < n; culprit++) {
      let state = {lo: 0, hi: n - 1};
      let tests = 0;
      for (;;) {
        const s = bisectStep(state);
        if (s.done) {
          assert.equal(s.culprit, culprit, `n=${n}`);
          break;
        }
        tests++;
        state = bisectNext(state, s.test, s.test < culprit);
      }
      assert.ok(
        tests <= bisectSteps(n),
        `n=${n} culprit=${culprit} tests=${tests}`,
      );
    }
  }
});

// An end-to-end bisect over a scratch repository with five merges; the third breaks it.
test('train-bisect.mjs names the merge that broke the test', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-bisect-'));
  try {
    const g = (...a) =>
      execFileSync('git', ['-C', dir, ...a], {encoding: 'utf8'}).trim();
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.invalid');
    g('config', 'user.name', 'T');
    writeFileSync(join(dir, 'ok.txt'), 'ok\n');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    const good = g('rev-parse', 'HEAD');
    for (let i = 1; i <= 5; i++) {
      g('checkout', '-q', '-b', `f${i}`);
      writeFileSync(join(dir, `f${i}.txt`), `${i}\n`);
      if (i === 3) writeFileSync(join(dir, 'ok.txt'), 'broken\n');
      g('add', '.');
      g('commit', '-q', '-m', `f${i}`);
      g('checkout', '-q', 'main');
      g(
        'merge',
        '-q',
        '--no-ff',
        '-m',
        `Merge pull request #${100 + i} from x/f${i}`,
        `f${i}`,
      );
    }
    const bad = g('rev-parse', 'HEAD');
    const wt = join(dir, '..', `${dir.split('/').pop()}-wt`);
    g('worktree', 'add', '-q', '--detach', wt, good);
    const script = fileURLToPath(
      new URL('../train-bisect.mjs', import.meta.url),
    );
    const r = spawnSync(
      'node',
      [
        script,
        `--repo=${dir}`,
        `--good=${good}`,
        `--bad=${bad}`,
        `--tree=${wt}`,
        '--verify-good',
        '--json',
        '--',
        'grep',
        '-q',
        '^ok$',
        'ok.txt',
      ],
      {encoding: 'utf8'},
    );
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(out.verdict, 'culprit');
    assert.equal(out.culprit.pr, 103);
    assert.ok(out.steps.length <= 4);
    rmSync(wt, {recursive: true, force: true});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

// A second train on one day (2026-11-27: a test train in the morning, the evening train).
test('runNames: the first train of a day, then -2, -3; newestGreenTag reads the suffix', async () => {
  const {runNames, newestGreenTag, trainNameOrder} =
    await import('../lib/train.mjs');
  const pol = {
    branch: 'train/{YYYY-MM-DD}',
    worktree: '../qariah-v2-train-{YYYY-MM-DD}',
    lastTrainTagPrefix: 'train-green/',
  };
  assert.deepEqual(runNames('2026-11-27', ['train/2026-11-26'], pol), {
    suffix: '',
    branch: 'train/2026-11-27',
    worktree: '../qariah-v2-train-2026-11-27',
    tag: 'train-green/2026-11-27',
  });
  const second = runNames('2026-11-27', ['train/2026-11-27'], pol);
  assert.equal(second.branch, 'train/2026-11-27-2');
  assert.equal(second.worktree, '../qariah-v2-train-2026-11-27-2');
  assert.equal(second.tag, 'train-green/2026-11-27-2');
  assert.equal(
    runNames('2026-11-27', ['train/2026-11-27', 'train/2026-11-27-2'], pol)
      .branch,
    'train/2026-11-27-3',
  );
  const rows = [
    {tag: 'train-green/2026-11-27', sha: 'a'},
    {tag: 'train-green/2026-11-27-10', sha: 'c'},
    {tag: 'train-green/2026-11-27-2', sha: 'b'},
    {tag: 'train-green/2026-11-26', sha: 'z'},
  ];
  assert.equal(
    newestGreenTag(rows).sha,
    'c',
    'the second train of the day plans from the newest green tag',
  );
  assert.equal(newestGreenTag(rows.slice(0, 1).concat(rows[3])).sha, 'a');
  assert.equal(newestGreenTag([]), null);
  assert.ok(trainNameOrder('2026-11-27-2', '2026-11-28') < 0);
});

// An existing tree of the train's own date: it goes when the earlier run ended and nothing
// waits in it; a process in it, or a commit missing from origin, keeps it.
test('train-tree.mjs stale: a tree of today goes when its run ended; a process or a local commit keeps it', () => {
  const base = mkdtempSync(join(tmpdir(), 'train-tree-'));
  const g = (cwd, ...a) =>
    execFileSync('git', ['-C', cwd, ...a], {encoding: 'utf8'}).trim();
  const script = fileURLToPath(new URL('../train-tree.mjs', import.meta.url));
  const run = (...a) => spawnSync('node', [script, ...a], {encoding: 'utf8'});
  try {
    const origin = join(base, 'origin.git');
    const main = join(base, 'qariah-v2');
    execFileSync('git', ['init', '--bare', '-q', origin]);
    execFileSync('git', ['clone', '-q', origin, main]);
    g(main, 'config', 'user.email', 't@example.invalid');
    g(main, 'config', 'user.name', 'T');
    writeFileSync(join(main, 'a.txt'), 'a\n');
    g(main, 'add', '.');
    g(main, 'commit', '-q', '-m', 'init');
    g(main, 'push', '-q', 'origin', 'HEAD:qariah-main');
    const today = join(base, 'qariah-v2-train-2026-11-27');
    g(main, 'worktree', 'add', '-q', '-b', 'train/2026-11-27', today);
    g(today, 'push', '-q', 'origin', 'train/2026-11-27');
    // A process in the tree keeps it (the earlier run still runs).
    // The script must read the test repository, never the real one: check with a dry run.
    const probe = run('stale', `--repo=${main}`, '--dry-run');
    assert.ok(!/claude\/qariah-v2-train/.test(probe.stdout), probe.stdout);
    const sleeper = spawn('sleep', ['30'], {cwd: today, stdio: 'ignore'});
    try {
      const r = run('stale', `--repo=${main}`, '--dry-run');
      assert.equal(r.status, 3, r.stdout + r.stderr);
      assert.match(
        r.stdout,
        /KEEP .*qariah-v2-train-2026-11-27: a process is in it/,
      );
    } finally {
      sleeper.kill();
    }
    // A local commit that origin lacks keeps it.
    writeFileSync(join(today, 'b.txt'), 'b\n');
    g(today, 'add', '.');
    g(today, 'commit', '-q', '-m', 'local');
    let r = run('stale', `--repo=${main}`, '--dry-run');
    assert.equal(r.status, 3);
    assert.match(r.stdout, /1 commit\(s\) are not on origin/);
    // Pushed, ended: it goes; the branch stays on origin.
    g(today, 'push', '-q', 'origin', 'train/2026-11-27');
    r = run('stale', `--repo=${main}`);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /removed .*qariah-v2-train-2026-11-27/);
    assert.ok(!existsSync(today));
    assert.match(
      g(main, 'ls-remote', '--heads', 'origin', 'train/2026-11-27'),
      /refs\/heads\/train\/2026-11-27/,
    );
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

// #1211: the run-limits hook lets a scheduled run remove only a train or bisect tree beside
// the main checkout. train-tree.mjs removes its tree through node, where the hook cannot see
// it, so `end` applies the same rule: it keeps every other worktree.
test('TRAIN_TREE_NAME: the train, the later trains of a day and the bisect tree', () => {
  for (const n of [
    'qariah-v2-train-2026-11-27',
    'qariah-v2-train-2026-11-27-2',
    'qariah-v2-bisect-2026-11-27',
    'qariah-v2-bisect-2026-11-27-10',
  ])
    assert.ok(TRAIN_TREE_NAME.test(n), n);
  for (const n of [
    'qariah-v2-train-2026-11-27/',
    'qariah-v2-train-latest',
    'qariah-v2-auto-2026-11-27',
    'x-qariah-v2-train-2026-11-27',
    'qariah-v2-train-2026-11-27-',
  ])
    assert.ok(!TRAIN_TREE_NAME.test(n), n);
  // The policy names the train tree with the same pattern.
  const name = policy.train.worktree
    .replace(/^\.\.\//, '')
    .replace('{YYYY-MM-DD}', '2026-11-27');
  assert.ok(TRAIN_TREE_NAME.test(name), name);
});

test('train-tree.mjs end keeps a tree that is not a train tree beside the main checkout', () => {
  const base = mkdtempSync(join(tmpdir(), 'train-tree-end-'));
  const g = (cwd, ...a) =>
    execFileSync('git', ['-C', cwd, ...a], {encoding: 'utf8'}).trim();
  const script = fileURLToPath(new URL('../train-tree.mjs', import.meta.url));
  const run = (...a) =>
    spawnSync('node', [script, ...a], {
      encoding: 'utf8',
      env: {...process.env, QARIAH_RELEASES_DIR: join(base, 'releases')},
    });
  try {
    const origin = join(base, 'origin.git');
    const main = join(base, 'qariah-v2');
    execFileSync('git', ['init', '--bare', '-q', origin]);
    execFileSync('git', ['clone', '-q', origin, main]);
    g(main, 'config', 'user.email', 't@example.invalid');
    g(main, 'config', 'user.name', 'T');
    writeFileSync(join(main, 'a.txt'), 'a\n');
    g(main, 'add', '.');
    g(main, 'commit', '-q', '-m', 'init');
    g(main, 'push', '-q', 'origin', 'HEAD:qariah-main');
    const trees = {
      session: join(main, '.claude', 'worktrees', 'live-session'),
      sessionTrainName: join(
        main,
        '.claude',
        'worktrees',
        'qariah-v2-train-2026-11-27',
      ),
      qariahWt: join(base, 'qariah-wt', 'qariah-v2-train-2026-11-27'),
      sibling: join(base, 'qariah-v2-feature-x'),
    };
    let i = 0;
    for (const t of Object.values(trees)) {
      const b = `t${i++}`;
      g(main, 'worktree', 'add', '-q', '-b', b, t);
      g(t, 'push', '-q', 'origin', b);
    }
    for (const [what, t] of Object.entries(trees)) {
      const r = run('end', `--tree=${t}`, `--repo=${main}`);
      assert.equal(r.status, 3, `${what}: ${r.stdout}${r.stderr}`);
      assert.match(
        r.stdout,
        /not a train or bisect tree beside the main checkout/,
        what,
      );
      assert.ok(existsSync(t), what);
    }
    // The train tree beside the main checkout goes.
    const train = join(base, 'qariah-v2-train-2026-11-27');
    g(main, 'worktree', 'add', '-q', '-b', 'train/2026-11-27', train);
    g(train, 'push', '-q', 'origin', 'train/2026-11-27');
    const r = run('end', `--tree=${train}`, `--repo=${main}`);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!existsSync(train));
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

// Owner, 2026-12-04: "I don't want trains stuck on human testing". A case that the train
// cannot run is a gap (NOT RUN with a reason): it does not hold the head or a change set.
test('buildVerdict: NOT RUN with a reason is a gap and does not hold the build', () => {
  const rows = [
    {case: 'QP-05', device: 'pixel3', result: 'PASS'},
    {
      case: 'AUTH-05',
      device: 'pixel3',
      result: 'NOT RUN',
      note: 'needs account B',
    },
    {
      case: 'EDG-20',
      device: 'ipad-sim',
      result: 'NOT RUN',
      note: 'no window drag',
    },
  ];
  const v = buildVerdict(rows);
  assert.equal(v.verdict, 'green');
  assert.equal(v.passed, 1);
  assert.deepEqual(
    v.gaps.map(g => g.case),
    ['AUTH-05', 'EDG-20'],
  );
});

test('buildVerdict: NOT RUN with no reason, and FAIL, are red', () => {
  assert.equal(
    buildVerdict([{case: 'AUTH-01', device: 'pixel3', result: 'NOT RUN'}])
      .verdict,
    'red',
  );
  assert.equal(
    buildVerdict([
      {case: 'AUTH-01', device: 'pixel3', result: 'NOT RUN', note: '  '},
    ]).verdict,
    'red',
  );
  const v = buildVerdict([
    {case: 'QP-05', device: 'a10s', result: 'FAIL', step: 'tap Play'},
  ]);
  assert.equal(v.verdict, 'red');
  assert.match(v.why, /QP-05 on a10s/);
});

test('buildVerdict: the last row of a case, device and part counts (a rerun)', () => {
  const rows = [
    {case: 'QP-07', device: 'iphone', result: 'FAIL', step: 'mini player'},
    {case: 'QP-07', device: 'iphone', result: 'PASS'},
    {case: 'QP-08', device: 'a10s', part: 'stops', result: 'PASS'},
    {case: 'QP-08', device: 'a10s', part: 'replay', result: 'FAIL'},
  ];
  const v = buildVerdict(rows);
  assert.equal(v.verdict, 'red');
  assert.deepEqual(
    v.failed.map(f => `${f.case}/${f.part}`),
    ['QP-08/replay'],
  );
});

test('buildVerdict: the head and each change set are separate builds; a HOLD covers its FAIL', () => {
  const rows = [
    {case: 'QP-05', device: 'pixel3', result: 'PASS'},
    {case: 'QP-05', device: 'pixel3', result: 'FAIL', changeSet: 1272},
    {
      case: 'QP-06',
      device: 'iphone',
      result: 'FAIL',
      step: 'POST /wda/lock',
      changeSet: 1300,
    },
    {case: 'QP-06', device: 'iphone', result: 'HOLD', step: 'POST /wda/lock'},
  ];
  assert.equal(buildVerdict(rows).verdict, 'green');
  assert.equal(buildVerdict(rows, {changeSet: 1272}).verdict, 'red');
  const held = buildVerdict(rows, {changeSet: 1300});
  assert.equal(held.verdict, 'green');
  assert.equal(held.held.length, 1);
});

test('buildVerdict: PARTIAL with a reason is a gap; KNOWN does not hold; PARTIAL with no reason is red', () => {
  const v = buildVerdict([
    {
      case: 'ROT-04',
      device: 'ipad-sim',
      result: 'PARTIAL',
      note: 'frames not counted',
    },
    {case: 'PLY-12', device: 'pixel3', result: 'KNOWN', note: 'TECH_DEBT #227'},
  ]);
  assert.equal(v.verdict, 'green');
  assert.equal(v.known.length, 1);
  assert.deepEqual(gapLines(v.gaps), [
    '- ROT-04 (ipad-sim; head): PARTIAL — frames not counted',
  ]);
  const bad = buildVerdict([
    {case: 'ROT-04', device: 'ipad-sim', result: 'PARTIAL'},
  ]);
  assert.equal(bad.verdict, 'red');
  assert.match(bad.why, /PARTIAL with no reason/);
});

test('buildVerdict: only a P0 FAIL is red; a rerun with a try marker replaces its first try', () => {
  const pri = {'STB-05': 'P1', 'QP-07': 'P0'};
  const rows = [
    {case: 'STB-05', device: 'pixel3', result: 'FAIL', step: 'PSS +22%'},
    {case: 'QP-07/PLY-04 1st try', device: 'iphone', result: 'FAIL'},
    {case: 'QP-07/PLY-04 rerun', device: 'iphone', result: 'PASS'},
    {case: 'QP-08 stops', device: 'a10s', result: 'PASS'},
    {case: 'QP-08 replay', device: 'a10s', result: 'PASS'},
  ];
  const v = buildVerdict(rows, {priorityOf: id => pri[id]});
  assert.equal(v.verdict, 'green', v.why);
  assert.equal(v.minor.length, 1);
  assert.equal(v.passed, 3);
  // With no catalog, every FAIL counts as P0.
  assert.equal(buildVerdict(rows).verdict, 'red');
});

test('gapLines: one line per case and reason, with its devices and builds', () => {
  const lines = gapLines([
    {case: 'NTF-06', device: 'iphone', note: 'needs the store account'},
    {
      case: 'NTF-06',
      device: 'iphone',
      note: 'needs the store account',
      changeSet: 1297,
    },
    {
      case: 'EDG-20',
      device: 'ipad-sim',
      reason: 'no window drag',
      changeSet: 1297,
    },
  ]);
  assert.deepEqual(lines, [
    '- NTF-06 (iphone; head, #1297): NOT RUN — needs the store account',
    '- EDG-20 (ipad-sim; #1297): NOT RUN — no window drag',
  ]);
});

test('caseRunner: an exact key wins over a star key; the policy names every former hold', () => {
  const runners = {'AUTH-*': {how: 'flow'}, 'AUTH-05': {gap: 'account B'}};
  assert.deepEqual(caseRunner('AUTH-01', runners), {how: 'flow'});
  assert.deepEqual(caseRunner('AUTH-05', runners), {gap: 'account B'});
  assert.equal(caseRunner('QP-05', runners), null);
  assert.equal(caseRunner('', runners), null);
  const policy = JSON.parse(
    readFileSync(
      join(
        fileURLToPath(new URL('../..', import.meta.url)),
        'docs/operations/auto-sprint-policy.json',
      ),
      'utf8',
    ),
  );
  const r = policy.train.caseRunners;
  // The cases that held #1297, #1143 and #1210 (owner-queue #1376) each have a runner or a gap.
  for (const id of [
    'AUTH-01',
    'AUTH-04',
    'UPG-05',
    'ROT-04',
    'EDG-20',
    'NTF-02',
    'NTF-06',
  ]) {
    const x = caseRunner(id, r);
    assert.ok(x && (x.how || x.gap), `${id} has no runner and no gap`);
  }
  assert.equal(policy.train.headFirst.upload, true);
  assert.equal(policy.train.gaps.holds, false);
});

test('train-plan.mjs verdict: exit 0 for gaps only, 4 for a FAIL; it appends the gap lines once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-verdict-'));
  try {
    const results = join(dir, 'results.ndjson');
    const gaps = join(dir, 'gaps.md');
    writeFileSync(
      results,
      [
        {case: 'Tier 1 ci-local', device: 'mac', result: 'PASS'},
        {case: 'QP-05', device: 'pixel3', result: 'PASS'},
        {
          case: 'EDG-20',
          device: 'ipad-sim',
          result: 'NOT RUN',
          note: 'no window drag',
        },
        {case: 'Tier 1 ci-local', device: 'mac', result: 'PASS', changeSet: 7},
        {case: 'QP-05', device: 'a10s', result: 'FAIL', changeSet: 7},
      ]
        .map(r => JSON.stringify(r))
        .join('\n') + '\n',
    );
    const script = fileURLToPath(new URL('../train-plan.mjs', import.meta.url));
    const run = extra =>
      spawnSync(
        'node',
        [
          script,
          'verdict',
          `--results=${results}`,
          `--gaps-out=${gaps}`,
          ...extra,
        ],
        {
          encoding: 'utf8',
        },
      );
    const head = run([]);
    assert.equal(head.status, 0, head.stderr);
    assert.match(head.stdout, /verdict head: GREEN/);
    run([]);
    assert.equal(
      readFileSync(gaps, 'utf8'),
      '- EDG-20 (ipad-sim; head): NOT RUN — no window drag\n',
    );
    const cs = run(['--change-set=7']);
    assert.equal(cs.status, 4);
    assert.match(cs.stdout, /verdict #7: RED/);
    const bad = spawnSync('node', [script, 'verdict'], {encoding: 'utf8'});
    assert.equal(bad.status, 2);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

// Owner, 2026-12-05 ("batch A"): the train adopts its change sets as one batch.
test('batch: the policy sets adoptMode batch; no value is serial', () => {
  assert.equal(adoptMode(policy.train), 'batch');
  assert.equal(adoptMode({}), 'serial');
  assert.equal(adoptMode({adoptMode: 'serial'}), 'serial');
  const b = policy.train.batch;
  for (const k of ['bisectStepMinutes', 'recheckMinutes', 'closeOutMinutes'])
    assert.ok(Number.isFinite(b[k]), k);
  assert.match(b._comment, /batch A/);
});

test('batch: labels, the PR of a batch merge, and the same change set', () => {
  assert.equal(
    prFromSubject('Merge #1210 (worker/storage) into train/2026-12-06'),
    1210,
  );
  assert.equal(
    prFromSubject('Merge pull request #1452 from omar-zarka/x'),
    1452,
  );
  assert.equal(
    prFromSubject("Merge remote-tracking branch 'origin/x' into train/y"),
    null,
  );
  for (const l of ['batch', 'batch-2', 'batch-10'])
    assert.ok(BATCH_LABEL.test(l), l);
  for (const l of ['batch2', 'cs1210', '1210', 'batch-'])
    assert.ok(!BATCH_LABEL.test(l), l);
  assert.ok(sameChangeSet(1210, '1210'));
  assert.ok(sameChangeSet('batch', 'batch'));
  assert.ok(!sameChangeSet('batch', 'batch-2'));
  assert.ok(sameChangeSet(null, undefined));
  assert.ok(!sameChangeSet('batch', null));
  assert.ok(!sameChangeSet(1210, 'batch'));
  assert.equal(changeSetLabel(null), 'head');
  assert.equal(changeSetLabel(7), '#7');
  assert.equal(changeSetLabel('batch-2'), 'batch-2');
  assert.equal(nextBatchLabel('batch'), 'batch-2');
  assert.equal(nextBatchLabel('batch-2'), 'batch-3');
});

test('batchCases: each case once, with its PRs; a PR with no case list is a fallback', () => {
  const take = [
    {
      number: 1210,
      cases: {
        source: 'pr-contract',
        areas: ['player'],
        cases: [{id: 'QP-05', runner: 'stage 1'}, {id: 'PLY-04'}],
      },
    },
    {
      number: 1299,
      cases: {
        source: 'pr-contract',
        areas: ['player', 'auth'],
        cases: [{id: 'QP-05'}, {id: 'AUTH-01', runner: 'qf prelive'}],
      },
    },
    {
      number: 1438,
      cases: {source: 'fallback', why: 'cannot fetch pull/1438/head'},
    },
  ];
  const b = batchCases(take);
  assert.deepEqual(b.prs, [1210, 1299, 1438]);
  assert.equal(b.source, 'mixed');
  assert.deepEqual(b.areas, ['player', 'auth']);
  assert.deepEqual(
    b.cases.map(k => [k.id, k.prs]),
    [
      ['QP-05', [1210, 1299]],
      ['PLY-04', [1210]],
      ['AUTH-01', [1299]],
    ],
  );
  assert.equal(b.cases[0].runner, 'stage 1');
  assert.deepEqual(b.fallback, [
    {number: 1438, why: 'cannot fetch pull/1438/head'},
  ]);
  assert.equal(batchCases([take[2]]).source, 'fallback');
  assert.equal(batchCases(take.slice(0, 2)).source, 'pr-contract');
});

test('mayBisect and mayRecheck: the steps and the close-out must fit inside the wall', () => {
  const train = {
    batch: {bisectStepMinutes: 40, recheckMinutes: 60, closeOutMinutes: 120},
  };
  const ok = mayBisect({
    elapsedMinutes: 210,
    merges: 6,
    maxWallMinutes: 480,
    train,
  });
  assert.equal(ok.bisect, true);
  assert.equal(ok.steps, 3);
  assert.equal(ok.needMinutes, 240);
  const late = mayBisect({
    elapsedMinutes: 300,
    merges: 6,
    maxWallMinutes: 480,
    train,
  });
  assert.equal(late.bisect, false);
  assert.match(late.why, /180 min left/);
  assert.equal(
    mayBisect({elapsedMinutes: 10, merges: 1, maxWallMinutes: 480, train})
      .bisect,
    false,
  );
  assert.equal(
    mayBisect({elapsedMinutes: 10, merges: 0, maxWallMinutes: 480, train})
      .bisect,
    false,
  );
  assert.equal(
    mayRecheck({elapsedMinutes: 290, maxWallMinutes: 480, train}).recheck,
    true,
  );
  assert.equal(
    mayRecheck({elapsedMinutes: 330, maxWallMinutes: 480, train}).recheck,
    false,
  );
});

test('batchAfterBisect: the PRs before the red PR ship, the PRs after it need a new check', () => {
  assert.deepEqual(batchAfterBisect([1210, 1299, 1438, 1446], 1438), {
    ship: [1210, 1299],
    retry: [1446],
    drop: 1438,
  });
  assert.deepEqual(batchAfterBisect([1210, 1299], 1210), {
    ship: [],
    retry: [1299],
    drop: 1210,
  });
  assert.deepEqual(batchAfterBisect([1210], 9), {
    ship: [],
    retry: [1210],
    drop: 9,
  });
});

test('buildVerdict and gapLines: a batch label is its own build', () => {
  const rows = [
    {case: 'QP-05', device: 'pixel3', result: 'PASS'},
    {case: 'QP-05', device: 'pixel3', result: 'FAIL', changeSet: 'batch'},
    {case: 'QP-05', device: 'pixel3', result: 'PASS', changeSet: 'batch-2'},
    {
      case: 'EDG-20',
      device: 'ipad-sim',
      result: 'NOT RUN',
      note: 'no window drag',
      changeSet: 'batch',
    },
  ];
  assert.equal(buildVerdict(rows).verdict, 'green');
  assert.equal(buildVerdict(rows, {changeSet: 'batch'}).verdict, 'red');
  const two = buildVerdict(rows, {changeSet: 'batch-2'});
  assert.equal(two.verdict, 'green');
  assert.equal(two.passed, 1);
  assert.deepEqual(gapLines(buildVerdict(rows, {changeSet: 'batch'}).gaps), [
    '- EDG-20 (ipad-sim; batch): NOT RUN — no window drag',
  ]);
});

test('train-plan.mjs verdict: --change-set=batch reads the batch rows; a bad label is a usage error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-verdict-batch-'));
  try {
    const results = join(dir, 'results.ndjson');
    writeFileSync(
      results,
      [
        {case: 'QP-05', device: 'pixel3', result: 'PASS'},
        {case: 'QP-05', device: 'a10s', result: 'FAIL', changeSet: 'batch'},
        {
          case: 'Tier 1 ci-local',
          device: 'mac',
          result: 'PASS',
          changeSet: 'batch',
        },
        {case: 'QP-05', device: 'a10s', result: 'PASS', changeSet: 'batch-2'},
        {
          case: 'Tier 1 ci-local',
          device: 'mac',
          result: 'PASS',
          changeSet: 'batch-2',
        },
      ]
        .map(r => JSON.stringify(r))
        .join('\n') + '\n',
    );
    const script = fileURLToPath(new URL('../train-plan.mjs', import.meta.url));
    const run = cs =>
      spawnSync(
        'node',
        [script, 'verdict', `--results=${results}`, `--change-set=${cs}`],
        {
          encoding: 'utf8',
        },
      );
    const red = run('batch');
    assert.equal(red.status, 4, red.stderr);
    assert.match(red.stdout, /verdict batch: RED/);
    const green = run('batch-2');
    assert.equal(green.status, 0, green.stderr);
    assert.match(green.stdout, /verdict batch-2: GREEN/);
    assert.equal(run('cs7').status, 2);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

// Owner, 2026-12-19 (#1827, #1843): "every build must get one full test run. Make sure the
// nightly build tests the exact code it builds". Train mode step 4 runs
// `node scripts/ci-local.mjs` on the commit of the build and writes a Tier 1 row; the verdict
// of each build needs it.
test('buildVerdict requireTier1: no Tier 1 row is red; only a PASS counts; a rerun replaces the first try', () => {
  const device = {case: 'QP-05', device: 'pixel3', result: 'PASS'};
  assert.equal(TIER1_CASE, 'Tier 1 ci-local');
  // The library default keeps the old rule (no Tier 1 row needed).
  assert.equal(buildVerdict([device]).verdict, 'green');
  const none = buildVerdict([device], {requireTier1: true});
  assert.equal(none.verdict, 'red');
  assert.match(none.why, /Tier 1 ci-local .*no Tier 1 row/);
  const pass = buildVerdict(
    [device, {case: TIER1_CASE, device: 'mac', result: 'PASS'}],
    {requireTier1: true},
  );
  assert.equal(pass.verdict, 'green', pass.why);
  assert.equal(pass.passed, 2);
  // A FAIL, and a NOT RUN with a reason: Tier 1 is never a gap.
  for (const row of [
    {case: TIER1_CASE, device: 'mac', result: 'FAIL', step: 'Jest'},
    {case: TIER1_CASE, device: 'mac', result: 'NOT RUN', note: 'no time'},
  ]) {
    const v = buildVerdict([device, row], {requireTier1: true});
    assert.equal(v.verdict, 'red', JSON.stringify(row));
    assert.equal(v.gaps.length, 0);
  }
  const jestFail = {
    case: TIER1_CASE,
    device: 'mac',
    result: 'FAIL',
    step: 'Jest',
  };
  assert.match(
    buildVerdict([device, jestFail], {requireTier1: true}).why,
    /Tier 1 FAIL: Jest/,
  );
  // A FAIL of the first run, then a PASS of the step alone (the rerun of step 4): green.
  const rerun = buildVerdict(
    [
      device,
      {case: TIER1_CASE, device: 'mac', result: 'FAIL', step: 'Jest'},
      {case: `${TIER1_CASE} rerun`, device: 'mac', result: 'PASS'},
    ],
    {requireTier1: true},
  );
  assert.equal(rerun.verdict, 'green', rerun.why);
  // The Tier 1 row of the head does not count for a change set, and the other way round.
  const rows = [
    device,
    {case: TIER1_CASE, device: 'mac', result: 'PASS'},
    {case: 'QP-05', device: 'pixel3', result: 'PASS', changeSet: 'batch'},
  ];
  assert.equal(buildVerdict(rows, {requireTier1: true}).verdict, 'green');
  assert.equal(
    buildVerdict(rows, {changeSet: 'batch', requireTier1: true}).verdict,
    'red',
  );
  assert.ok(isTier1Row({case: 'tier-1 ci-local'}));
  assert.ok(!isTier1Row({case: 'QP-01/UPG-06 smoke 00-launch'}));
});

test('train-plan.mjs verdict: a build with no Tier 1 row is red', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-verdict-tier1-'));
  try {
    const results = join(dir, 'results.ndjson');
    writeFileSync(
      results,
      JSON.stringify({case: 'QP-05', device: 'pixel3', result: 'PASS'}) + '\n',
    );
    const script = fileURLToPath(new URL('../train-plan.mjs', import.meta.url));
    const r = spawnSync('node', [script, 'verdict', `--results=${results}`], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 4, r.stderr);
    assert.match(r.stdout, /verdict head: RED .*no Tier 1 row/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('train-bisect.mjs names the red PR of a batch on the train branch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-bisect-batch-'));
  const wt = `${dir}-wt`;
  try {
    const g = (...a) =>
      execFileSync('git', ['-C', dir, ...a], {encoding: 'utf8'}).trim();
    g('init', '-q', '-b', 'qariah-main');
    g('config', 'user.email', 't@example.invalid');
    g('config', 'user.name', 'T');
    writeFileSync(join(dir, 'ok.txt'), 'ok\n');
    g('add', '.');
    g('commit', '-q', '-m', 'the green head');
    const head = g('rev-parse', 'HEAD');
    const prs = [1210, 1299, 1438, 1446];
    for (const n of prs) {
      g('checkout', '-q', '-b', `pr-${n}`, head);
      writeFileSync(join(dir, `${n}.txt`), `${n}\n`);
      if (n === 1438) writeFileSync(join(dir, 'ok.txt'), 'broken\n');
      g('add', '.');
      g('commit', '-q', '-m', `change ${n}`);
    }
    g('checkout', '-q', '-b', 'train/2026-12-06', head);
    for (const n of prs)
      g(
        'merge',
        '-q',
        '--no-ff',
        '-m',
        `Merge #${n} (pr-${n}) into train/2026-12-06`,
        `pr-${n}`,
      );
    const tip = g('rev-parse', 'HEAD');
    g('worktree', 'add', '-q', '--detach', wt, head);
    const script = fileURLToPath(
      new URL('../train-bisect.mjs', import.meta.url),
    );
    const r = spawnSync(
      'node',
      [
        script,
        `--repo=${dir}`,
        `--good=${head}`,
        `--bad=${tip}`,
        `--tree=${wt}`,
        '--json',
        '--',
        'grep',
        '-q',
        '^ok$',
        'ok.txt',
      ],
      {encoding: 'utf8'},
    );
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(out.verdict, 'culprit');
    assert.equal(out.culprit.pr, 1438);
    assert.ok(out.steps.length <= 2);
    assert.deepEqual(batchAfterBisect(prs, out.culprit.pr), {
      ship: [1210, 1299],
      retry: [1446],
      drop: 1438,
    });
  } finally {
    rmSync(wt, {recursive: true, force: true});
    rmSync(dir, {recursive: true, force: true});
  }
});
