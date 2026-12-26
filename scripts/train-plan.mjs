#!/usr/bin/env node
// @ai
//
// scripts/train-plan.mjs — what tonight's nightly build does (Graph v2, Gate 3).
//
// Owner, 2026-12-12, D1 A ("merge all day, one build each night"): every PR merges on green
// CI, so the plan adopts only an upstream sync (train.adoptKinds in the policy); every other
// open PR is in `wait` with the reason "it merges on green CI". The last green train is the
// last green nightly build: the newest train-green/* tag.
//
//   node scripts/train-plan.mjs [--date=YYYY-MM-DD] [--since=<ref>] [--no-checks] [--json] [--out=<file>]
//
// Read-only. It fetches origin, then:
//   1. finds the last train: the newest tag train-green/<date> on origin, else the commit of
//      the newest internal TestFlight upload (build/testflight-uploads.ndjson of the main
//      checkout) when that commit is on qariah-main, else its merge base with qariah-main;
//   2. lists the first-parent merges of origin/qariah-main since then, and the changed
//      paths (with `native: true` when ios/, android/, package.json, package-lock.json or
//      Podfile.lock changed);
//   3. asks scripts/pr-contract.mjs for the required device cases of that range, when the
//      script has the `cases` command (Gate 2, stream W3); else it says "Stage 1 + the
//      areas in the plan file" (the fallback);
//   4. lists the open PRs the train may adopt (an upstream sync; before D1 A also a Lane: train
//      PR and a loop draft), checks each with scripts/local-pr-checks.mjs (skip with --no-checks), and
//      picks the change sets in the policy order (scripts/lib/train.mjs pickChangeSets):
//      train:carry first, then bugs first (decision A, owner 2026-12-10; the labels of the PR
//      and of the issues it links, scripts/lib/work-priority.mjs), with no count limit
//      (2026-12-10: train.changeSetsPerRun and maxChangeSetsPerRun are null); a PR whose
//      linked issues all have a fixed-in:* label waits;
//   5. prints the action: run, or skip (nothing new).
// Exit 0 = run, 3 = skip, 1 = an error. --out writes the JSON to a file too.
//
// The plan also says (owner, 2026-12-04):
//   - `headFirst`: the train uploads the head of qariah-main as soon as it passes Stage 1 on
//     every device, BEFORE it adopts a change set. A change set that it adopts later ships in
//     a second build.
//   - `runner` on each case of a change set: how the train runs it (`train.caseRunners` of
//     the policy), or `gap` when the train cannot run it. A gap does not hold the change set.
// And (owner, 2026-12-05, "batch A"): `adoptMode` "batch" and `batch` = the PRs of the batch
// and the cases of all of them, once each (lib/train.mjs batchCases). The train merges them
// all, builds each platform one time, and runs Stage 1 and those cases one time.
//
//   node scripts/train-plan.mjs verdict --results=<results.ndjson> [--change-set=<n>|batch|batch-<n>]
//        [--gaps-out=<file>] [--json]
// reads the results of one build of the train (the head, the change set <n>, or a batch) and prints
// its verdict (lib/train.mjs buildVerdict): FAIL is red; NOT RUN with a reason is a gap and
// does not hold the build; NOT RUN with no reason is red. Each build needs its Tier 1 row
// (`"case": "Tier 1 ci-local"`, the result of `node scripts/ci-local.mjs` on the commit of the
// build, Train mode step 4; #1843): no row, or a row that is not a PASS, is red. --gaps-out appends the gap lines
// (Markdown) to a file, for `run-end.sh --not-run=<file>` (the Daily card) and the PR
// comment. Exit 0 = green, 4 = red, 2 = usage error. It does not fetch.

import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  BATCH_LABEL,
  adoptMode,
  batchCases,
  buildVerdict,
  caseRunner,
  changeSetLimits,
  classifyPr,
  gapLines,
  newestGreenTag,
  parseMergeLog,
  pickChangeSets,
  runNames,
  touchesNative,
  trainAction,
} from './lib/train.mjs';
import {linkedIssues} from './lib/work-priority.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tree = join(here, '..');
const REPO = 'omar-zarka/qariah-v2';
const MAIN = 'origin/qariah-main';

const args = process.argv.slice(2);
const opt = k => {
  const a = args.find(x => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : null;
};
const flag = k => args.includes(`--${k}`);
const date = opt('date') || new Date().toISOString().slice(0, 10);

const git = (...a) =>
  execFileSync('git', ['-C', tree, ...a], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return null;
  }
};
const policy = JSON.parse(
  readFileSync(join(tree, 'docs/operations/auto-sprint-policy.json'), 'utf8'),
);
const trainPolicy = policy.train || {};
const adopt = policy.adopt || {};

if (args[0] === 'verdict') {
  const file = opt('results');
  if (!file || !existsSync(file)) {
    console.error(
      'train-plan verdict: give --results=<results.ndjson> (an existing file)',
    );
    process.exit(2);
  }
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter(l => l.trim())
    .map(l => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const cs = opt('change-set');
  if (cs && !/^\d+$/.test(cs) && !BATCH_LABEL.test(cs)) {
    console.error(
      'train-plan verdict: --change-set is a PR number, `batch` or `batch-<n>`',
    );
    process.exit(2);
  }
  const {parsePlan} = await import('./pr-contract.mjs');
  const catalog = parsePlan(
    readFileSync(join(tree, 'docs/operations/regression-test-plan.md'), 'utf8'),
  );
  const v = buildVerdict(rows, {
    changeSet: cs ? (/^\d+$/.test(cs) ? Number(cs) : cs) : null,
    priorityOf: id => (catalog.cases[id] || {}).pri,
    // Every build of the train needs its Tier 1 row (Train mode step 4, #1843).
    requireTier1: true,
  });
  const lines = gapLines(v.gaps);
  const out = opt('gaps-out');
  if (out && lines.length) {
    const have = existsSync(out) ? readFileSync(out, 'utf8') : '';
    const add = lines.filter(l => !have.split('\n').includes(l));
    if (add.length)
      writeFileSync(
        out,
        have +
          (have && !have.endsWith('\n') ? '\n' : '') +
          add.join('\n') +
          '\n',
      );
  }
  if (flag('json'))
    console.log(JSON.stringify({...v, gapLines: lines}, null, 2));
  else {
    console.log(
      `verdict ${
        cs ? (/^\d+$/.test(cs) ? `#${cs}` : cs) : 'head'
      }: ${v.verdict.toUpperCase()} — ${v.why}`,
    );
    for (const l of lines) console.log(`  gap ${l.slice(2)}`);
  }
  process.exit(v.verdict === 'green' ? 0 : 4);
}

function mainCheckout() {
  const common = tryGit(
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  );
  return common ? dirname(common) : tree;
}

function lastTrain() {
  const since = opt('since');
  if (since) return {ref: git('rev-parse', since), how: `--since=${since}`};
  const prefix = trainPolicy.lastTrainTagPrefix || 'train-green/';
  const tags = tryGit(
    'ls-remote',
    '--tags',
    '--refs',
    'origin',
    `refs/tags/${prefix}*`,
  );
  if (tags) {
    const rows = tags
      .split('\n')
      .map(l => l.split('\t'))
      .filter(r => r[1])
      .map(([sha, ref]) => ({sha, tag: ref.replace('refs/tags/', '')}));
    // `<date>-2` is newer than `<date>` (a second train on one day).
    const top = newestGreenTag(rows);
    if (top) {
      tryGit(
        'fetch',
        '-q',
        'origin',
        `refs/tags/${top.tag}:refs/tags/${top.tag}`,
      );
      return {ref: top.sha, how: `tag ${top.tag}`};
    }
  }
  const file = join(mainCheckout(), 'build/testflight-uploads.ndjson');
  if (existsSync(file)) {
    const rows = readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(r => r && r.variant === 'beta' && r.sha);
    const last = rows[rows.length - 1];
    if (last && tryGit('cat-file', '-e', `${last.sha}^{commit}`) !== null) {
      const onMain =
        spawnSync('git', [
          '-C',
          tree,
          'merge-base',
          '--is-ancestor',
          last.sha,
          MAIN,
        ]).status === 0;
      const ref = onMain ? last.sha : tryGit('merge-base', last.sha, MAIN);
      if (ref)
        return {
          ref,
          how: `internal upload ${last.build} (${last.short_sha}${
            onMain ? '' : ', its merge base with qariah-main'
          })`,
        };
    }
  }
  return {
    ref: git('rev-parse', `${MAIN}~1`),
    how: 'no train and no upload record: the commit before the head',
  };
}

function casesFor(base, head) {
  const script = join(tree, 'scripts/pr-contract.mjs');
  if (!existsSync(script))
    return {
      source: 'fallback',
      why: 'scripts/pr-contract.mjs is not on this tree yet',
    };
  const r = spawnSync(
    'node',
    [script, 'cases', `--base=${base}`, `--head=${head}`, '--json'],
    {
      cwd: tree,
      encoding: 'utf8',
      timeout: 120000,
    },
  );
  if (r.status !== 0)
    return {
      source: 'fallback',
      why: `pr-contract.mjs cases exited ${r.status}`,
    };
  try {
    return {source: 'pr-contract', ...JSON.parse(r.stdout)};
  } catch {
    return {source: 'fallback', why: 'pr-contract.mjs cases printed no JSON'};
  }
}

// The cases of one change set: the paths of the PR against its merge base with the head.
// The range cases above cover only the merges of qariah-main. On 2026-11-27 the train
// 2026-11-27-2 adopted #1143 (services/userState) and ran only Stage 1, because its
// plan mapped no area: the AUTH P0 cases of the PR never ran (work order #1234).
function changeSetCases(n, head) {
  const ref = `refs/remotes/origin/train-pr/${n}`;
  if (tryGit('fetch', '-q', 'origin', `+pull/${n}/head:${ref}`) === null)
    return {source: 'fallback', why: `cannot fetch pull/${n}/head`};
  const base = tryGit('merge-base', head, ref);
  if (!base) return {source: 'fallback', why: `no merge base for #${n}`};
  return casesFor(base, ref);
}

function openPrs() {
  const out = execFileSync(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      REPO,
      '--base',
      'qariah-main',
      '--state',
      'open',
      '--limit',
      '100',
      '--json',
      'number,title,isDraft,headRefName,body,labels,mergeable,url,files',
    ],
    {encoding: 'utf8'},
  );
  return JSON.parse(out);
}

const issueCache = new Map();
/** The issues that a PR body links, with their labels ([] when one cannot be read). */
function linkedOf(body) {
  const out = [];
  for (const n of linkedIssues(body)) {
    if (!issueCache.has(n)) {
      try {
        issueCache.set(
          n,
          JSON.parse(
            execFileSync(
              'gh',
              [
                'issue',
                'view',
                String(n),
                '--repo',
                REPO,
                '--json',
                'number,labels',
              ],
              {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']},
            ),
          ),
        );
      } catch {
        issueCache.set(n, null);
      }
    }
    if (issueCache.get(n)) out.push(issueCache.get(n));
  }
  return out;
}

function green(n) {
  const r = spawnSync(
    'node',
    [join(tree, 'scripts/local-pr-checks.mjs'), `--pr=${n}`],
    {
      cwd: tree,
      encoding: 'utf8',
      timeout: 120000,
    },
  );
  return r.status === 0 ? true : r.status === 1 ? false : null;
}

try {
  tryGit('fetch', '-q', 'origin', 'qariah-main');
  const head = git('rev-parse', MAIN);
  const since = lastTrain();
  const merges = parseMergeLog(
    git(
      'log',
      '--first-parent',
      '--merges',
      '--format=%H%x09%cI%x09%s',
      `${since.ref}..${head}`,
    ),
  );
  const paths = (tryGit('diff', '--name-only', since.ref, head) || '')
    .split('\n')
    .filter(Boolean);
  const cases = casesFor(since.ref, head);

  const candidates = [];
  for (const pr of openPrs()) {
    const kind = classifyPr(pr, {adopt, train: trainPolicy});
    if (!kind) continue;
    const mergeable =
      pr.mergeable === 'MERGEABLE'
        ? true
        : pr.mergeable === 'CONFLICTING'
          ? false
          : null;
    candidates.push({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      kind,
      mergeable,
      labels: pr.labels || [],
      branch: pr.headRefName,
      paths: (pr.files || []).map(f => f.path),
      linked: linkedOf(pr.body),
      green: flag('no-checks') ? null : green(pr.number),
    });
  }
  const {take, wait} = pickChangeSets(candidates, {
    train: trainPolicy,
    adopt,
    unchecked: flag('no-checks'),
    policy,
  });
  const runners = trainPolicy.caseRunners || {};
  const withRunner = cs => {
    if (cs && Array.isArray(cs.cases))
      for (const k of cs.cases) {
        const r = caseRunner(k.id || k, runners);
        if (r && typeof k === 'object') {
          if (r.gap) k.gap = r.gap;
          else k.runner = r.how;
        }
      }
    return cs;
  };
  withRunner(cases);
  for (const c of take) c.cases = withRunner(changeSetCases(c.number, head));
  const mode = adoptMode(trainPolicy);
  const batch =
    mode === 'batch' && take.length
      ? {label: 'batch', ...batchCases(take)}
      : null;
  const action = trainAction({merges, take});
  // A second train on one day takes the names `<date>-2` (lib/train.mjs runNames).
  const taken = [
    ...(
      tryGit(
        'for-each-ref',
        '--format=%(refname:short)',
        'refs/heads/train/',
      ) || ''
    ).split('\n'),
    ...(tryGit('ls-remote', '--heads', 'origin', 'refs/heads/train/*') || '')
      .split('\n')
      .map(l => (l.split('\t')[1] || '').replace('refs/heads/', '')),
  ].filter(Boolean);
  const names = runNames(date, taken, trainPolicy);
  const fill = s =>
    String(s || '').replace('{YYYY-MM-DD}', `${date}${names.suffix}`);
  const plan = {
    date,
    head,
    since: since.ref,
    sinceHow: since.how,
    merges,
    changedPaths: paths.length,
    native: touchesNative(paths),
    cases,
    // Owner, 2026-12-04: upload the green head first (Train mode step 4b), then adopt.
    headFirst: {
      upload: trainPolicy.headFirst?.upload !== false,
      why:
        trainPolicy.headFirst?.why ||
        'the head of qariah-main ships as soon as it passes Stage 1 on every device',
    },
    changeSets: take,
    // Owner, 2026-12-05 ("batch A"): adopt the change sets as one batch (Train mode step 5).
    adoptMode: mode,
    batch,
    // Train mode step 5: adopt the `planned` ones, then up to `max`, each only
    // while the run is younger than `stopNewChangeSetsAfterMinutes` and
    // `bash scripts/disk-floor.sh build` passes (lib/train.mjs mayAdoptNext).
    changeSetLimits: {
      ...changeSetLimits(trainPolicy),
      stopNewChangeSetsAfterMinutes:
        trainPolicy.stopNewChangeSetsAfterMinutes ?? null,
    },
    waiting: wait,
    branch: names.branch,
    worktree: names.worktree,
    greenTag: names.tag,
    planFile: fill(trainPolicy.planFile),
    ...action,
  };
  const text = JSON.stringify(plan, null, 2);
  if (opt('out')) writeFileSync(opt('out'), text + '\n');
  if (flag('json')) {
    console.log(text);
  } else {
    console.log(
      `train ${date}: ${action.action.toUpperCase()} — ${action.why}`,
    );
    console.log(
      `  head ${head.slice(0, 9)}; last train ${since.ref.slice(0, 9)} (${
        since.how
      })`,
    );
    console.log(
      `  merges: ${
        merges.map(m => (m.pr ? `#${m.pr}` : m.sha.slice(0, 9))).join(', ') ||
        'none'
      }`,
    );
    console.log(
      `  changed paths: ${paths.length}${
        plan.native ? ' (native: both builds)' : ''
      }`,
    );
    console.log(
      `  cases: ${
        cases.source === 'pr-contract'
          ? (cases.cases || []).map(c => c.id || c).join(', ')
          : `Stage 1 + the plan file areas (${cases.why})`
      }`,
    );
    console.log(
      `  change sets: ${
        take
          .map(
            c =>
              `#${c.number} ${c.kind} class ${c.workClass}${
                c.carried ? ' carried' : ''
              } (${c.tier === 'planned' ? 'planned' : 'if time allows'})`,
          )
          .join(', ') || 'none'
      }`,
    );
    console.log(
      `  limits: ${
        Number.isFinite(plan.changeSetLimits.max)
          ? `${plan.changeSetLimits.planned} planned, at most ${plan.changeSetLimits.max}`
          : 'no count limit (2026-12-10)'
      }; each only while the run is younger than ${
        plan.changeSetLimits.stopNewChangeSetsAfterMinutes ?? '∞'
      } min and disk-floor.sh build passes`,
    );
    for (const c of take)
      console.log(
        `  #${c.number} cases: ${
          c.cases.source === 'pr-contract'
            ? `areas ${(c.cases.areas || []).join(', ') || 'none'}; ${
                (c.cases.cases || []).map(x => x.id).join(', ') ||
                'Stage 1 only'
              }`
            : `Stage 1 + the plan file areas (${c.cases.why})`
        }`,
      );
    if (batch)
      console.log(
        `  batch: ${batch.prs
          .map(n => `#${n}`)
          .join(', ')}; one build per platform, one Stage 1 run; cases ${
          batch.cases.map(k => k.id).join(', ') || 'Stage 1 only'
        }${
          batch.fallback.length
            ? `; Stage 1 + the plan file areas for ${batch.fallback
                .map(f => `#${f.number}`)
                .join(', ')}`
            : ''
        }`,
      );
    else if (take.length)
      console.log('  adopt: one change set at a time (adoptMode serial)');
    for (const w of wait)
      console.log(`  waits: #${w.number} ${w.kind} — ${w.why}`);
    if (plan.headFirst.upload)
      console.log(
        '  head first: upload the head when Stage 1 is green on every device, then adopt',
      );
    const sets = [['head', cases], ...take.map(c => [`#${c.number}`, c.cases])];
    for (const [label, cs] of sets)
      for (const k of (cs && Array.isArray(cs.cases) ? cs.cases : []).filter(
        x => x && x.gap,
      ))
        console.log(
          `  gap ${label} ${k.id}: NOT RUN — ${k.gap} (does not hold)`,
        );
  }
  process.exit(action.action === 'run' ? 0 : 3);
} catch (e) {
  console.error(`train-plan: FAIL ${e.message}`);
  process.exit(1);
}
