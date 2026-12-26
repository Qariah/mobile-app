#!/usr/bin/env node
// @ai
//
// scripts/ci-local.mjs
// --------------------
// Run the blocking CI gates on this machine, with the commands of the
// workflow files themselves: url-leak-guard.yml, lint.yml, test.yml and
// qariah-checks.yml (Qariah's own steps, TECH_DEBT #359). Use it
// when GitHub Actions does not start jobs (a billing stop, see
// docs/operations/standing-rules/process-agents.md). The advisory steps (Prettier, the full ESLint)
// and the install steps do not run.
//
//   node scripts/ci-local.mjs          # as Main check: Jest with the *.alldbs suites
//   node scripts/ci-local.mjs --pr     # as a pull request run: Jest without them
//   node scripts/ci-local.mjs --only=Jest [--only=TypeScript]
//                                      # only the named steps (the exact step names below)
//   node scripts/ci-local.mjs --attest # --pr, then pr-contract.mjs; when all pass, post the
//                                      # commit status `local-ci` on the head commit
//
// --attest is the backup for a GitHub billing stop (owner, 2026-12-21: "Make local ci a perm
// backup"). The merge scripts accept the status only for a check that a billing stop ended
// (scripts/lib/local-ci-backup.mjs). It needs a clean checkout of the head commit of an
// open PR. It posts nothing when a gate fails.
//
// Run it on the PR head, in a checkout whose node_modules matches
// package-lock.json (`npm ci`). Exit 0 when every gate passes, 1 when one
// fails, 2 for an unknown --only name. scripts/__tests__/ci-local.test.mjs fails
// when a workflow gets a blocking step that this list does not hold, or loses one
// that it holds.
//
// --only has two users (#1843): the nightly build runs a failed step again,
// alone, before it calls the head red (Train mode step 4); and the pull-request
// job of qariah-checks.yml runs the Jest step of test.yml and the TypeScript
// step of lint.yml with it, so those commands have one source.

import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import yaml from 'js-yaml';
import {LOCAL_CI_CONTEXT} from './lib/local-ci-backup.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

/** [workflow file, step name]: the blocking gate steps, in run order. */
export const STEPS = [
  ['url-leak-guard.yml', 'Scan for storage-origin tokens'],
  ['url-leak-guard.yml', 'No git conflict marker in a tracked file'],
  ['qariah-checks.yml', 'Duplicate object keys (JS)'],
  ['qariah-checks.yml', 'ESLint (Qariah-owned files)'],
  ['lint.yml', 'TypeScript'],
  ['qariah-checks.yml', 'Branding (no hardcoded Bayaan brand strings)'],
  ['test.yml', 'Jest'],
  // The two suites run at the same time in one step (#1676).
  ['qariah-checks.yml', 'Script tests and guard hook tests'],
  // Off CI this runs on the local Node, not on Node 22 (issue #1521).
  ['qariah-checks.yml', 'Support-mail tests on Node 22'],
];

// Steps that CI needs and a local checkout does not (or does differently).
export const NOT_LOCAL = new Set([
  'Install dependencies', // node_modules is already installed
  'Fetch the upstream file names', // ensurePin() below
  'Scope of the change', // ci-local always runs every gate (#1676)
  // qariah-checks.yml runs these two on a pull request with `--only` (#1843). The
  // gate itself is the Jest step of test.yml and the TypeScript step of lint.yml,
  // and this list runs those.
  'Jest (the Jest step of test.yml)',
  'TypeScript (the TypeScript step of lint.yml)',
]);

/**
 * Pure: the STEPS rows that `--only` names (all of them with no name). Throws on a
 * name that is not a step name, so a typo never runs zero gates and passes.
 */
export function selectSteps(only = []) {
  if (!only.length) return STEPS;
  const names = new Set(STEPS.map(([, n]) => n));
  const bad = only.filter(n => !names.has(n));
  if (bad.length)
    throw new Error(
      `--only: no step named ${bad
        .map(n => `"${n}"`)
        .join(', ')}. The names: ${[...names].join(' | ')}`,
    );
  return STEPS.filter(([, n]) => only.includes(n));
}

/** Pure: the values of each `--only=<name>` argument. */
export function onlyArgs(argv) {
  return argv
    .filter(a => a.startsWith('--only='))
    .map(a => a.slice('--only='.length).trim())
    .filter(Boolean);
}

// The Node version that CI resolved (test.yml `node-version: 24`) when this
// file last changed. Issue #833: Node 24.4.0 on the Mac crashed a Jest worker
// with a SIGSEGV in V8 garbage collection; CI had none in 300 runs.
export const NODE_PIN_FILE = '.nvmrc';

/** Pure: a WARN line when local and pinned major.minor differ, else null. */
export function nodeVersionWarning(local, pinned) {
  const mm = v =>
    String(v || '')
      .trim()
      .replace(/^v/, '')
      .split('.')
      .slice(0, 2)
      .join('.');
  if (!mm(pinned) || mm(local) === mm(pinned)) return null;
  return (
    `WARN  local Node ${local} differs from the CI-matched Node ` +
    `${String(pinned).trim()} in ${NODE_PIN_FILE}. A Jest worker crash ` +
    `(SIGSEGV in V8 garbage collection, issue #833) happened on Node ` +
    `24.4.0 only. Treat a worker crash here as a local Node defect first.`
  );
}

function readNodePin() {
  try {
    return readFileSync(join(REPO, NODE_PIN_FILE), 'utf8').trim();
  } catch {
    return '';
  }
}

/** Pure: the names of the blocking `run:` steps of a parsed workflow. */
export function blockingSteps(doc) {
  return Object.values(doc.jobs || {}).flatMap(job =>
    (job.steps || [])
      .filter(
        s => s.run && s['continue-on-error'] !== true && !NOT_LOCAL.has(s.name),
      )
      .map(s => s.name),
  );
}

const readWorkflow = file =>
  yaml.load(readFileSync(join(REPO, '.github', 'workflows', file), 'utf8'));

/** Pure: put the event name into a `${{ github.event_name }}` expression. */
export function expand(text, event) {
  const out = String(text).replace(
    /\$\{\{\s*github\.event_name\s*\}\}/g,
    event,
  );
  if (out.includes('${{'))
    throw new Error(`unsupported expression in: ${text}`);
  return out;
}

function findStep(file, name) {
  for (const job of Object.values(readWorkflow(file).jobs || {}))
    for (const s of job.steps || []) if (s.name === name) return s;
  throw new Error(`${file}: no step named "${name}"`);
}

// lint-qariah-owned.mjs needs the pinned upstream commit.
function ensurePin() {
  const pin = execFileSync(
    'node',
    ['scripts/lint-qariah-owned.mjs', '--print-pin'],
    {
      cwd: REPO,
    },
  )
    .toString()
    .trim();
  const have = spawnSync('git', ['cat-file', '-e', `${pin}^{commit}`], {
    cwd: REPO,
  });
  if (have.status !== 0)
    execFileSync('git', ['fetch', '--no-tags', 'upstream', 'main'], {
      cwd: REPO,
      stdio: 'inherit',
    });
}

const GH_REPO = 'omar-zarka/qariah-v2';
const out = (cmd, args) =>
  execFileSync(cmd, args, {cwd: REPO, encoding: 'utf8'}).trim();

/**
 * Pure: why this checkout cannot give the `local-ci` status ([] = it can). `pr` is the open
 * PR of the branch ({number, headRefOid, state}) or null, `dirty` the output of
 * `git status --porcelain`.
 */
export function attestReasons({head, dirty, pr, only = []}) {
  const why = [];
  if (only.length) why.push('--only runs a part of the gates');
  if (dirty) why.push('the checkout has changes that are not in the commit');
  if (!pr || pr.state !== 'OPEN') why.push('the branch has no open PR');
  else if (pr.headRefOid !== head)
    why.push(
      `the head of PR #${pr.number} is ${pr.headRefOid}, not ${head}: push first`,
    );
  return why;
}

/** The state that attestReasons() judges, read now. */
function readAttest(only) {
  let pr = null;
  try {
    pr = JSON.parse(
      out('gh', ['pr', 'view', '--json', 'number,headRefOid,state']),
    );
  } catch {
    // no PR for this branch: attestReasons() says so
  }
  return {
    head: out('git', ['rev-parse', 'HEAD']),
    dirty: out('git', ['status', '--porcelain']),
    pr,
    only,
  };
}

/** Run pr-contract.mjs, read the state again, then post the status. True = posted. */
function attest(before) {
  const contract = spawnSync(
    'node',
    ['scripts/pr-contract.mjs', `--pr=${before.pr.number}`],
    {cwd: REPO, stdio: 'inherit'},
  );
  if (contract.status !== 0) {
    console.log('ci-local: no local-ci status: the PR contract fails');
    return false;
  }
  const now = readAttest([]);
  const why = attestReasons(now);
  if (now.head !== before.head) why.push('HEAD moved during the run');
  if (why.length) {
    console.log(`ci-local: no local-ci status: ${why.join('; ')}`);
    return false;
  }
  out('gh', [
    'api',
    '-X',
    'POST',
    `repos/${GH_REPO}/statuses/${now.head}`,
    '-f',
    'state=success',
    '-f',
    `context=${LOCAL_CI_CONTEXT}`,
    '-f',
    'description=ci-local.mjs --attest: every blocking gate and the PR contract pass',
  ]);
  console.log(
    `ci-local: posted the local-ci status on ${now.head.slice(0, 9)} (PR #${
      now.pr.number
    })`,
  );
  return true;
}

function main() {
  const attesting = process.argv.includes('--attest');
  const event =
    attesting || process.argv.includes('--pr') ? 'pull_request' : 'schedule';
  const only = onlyArgs(process.argv.slice(2));
  let before = null;
  if (attesting) {
    before = readAttest(only);
    const why = attestReasons(before);
    if (why.length) {
      console.error(`ci-local --attest: ${why.join('; ')}`);
      process.exit(2);
    }
  }
  let steps;
  try {
    steps = selectSteps(only);
  } catch (e) {
    console.error(`ci-local: ${e.message}`);
    process.exit(2);
  }
  const nodeWarn = nodeVersionWarning(process.versions.node, readNodePin());
  if (nodeWarn) console.log(nodeWarn);
  // Only the Qariah-owned ESLint step reads the pinned upstream commit.
  if (steps.some(([, n]) => n === 'ESLint (Qariah-owned files)')) ensurePin();
  const results = [];
  for (const [file, name] of steps) {
    const step = findStep(file, name);
    const env = {...process.env};
    for (const [k, v] of Object.entries(step.env || {}))
      env[k] = expand(v, event);
    console.log(`\n== ${file} · ${name}`);
    const started = Date.now();
    // GitHub's default shell on Linux: bash -e {0}.
    const r = spawnSync('bash', ['-e', '-c', expand(step.run, event)], {
      cwd: REPO,
      env,
      stdio: 'inherit',
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({name, ok: r.status === 0, seconds});
  }
  console.log(
    `\nci-local (${event}${
      only.length ? `, only ${only.join(', ')}` : ''
    }) at ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], {cwd: REPO})
      .toString()
      .trim()}:`,
  );
  for (const r of results)
    console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.seconds} s)`);
  if (event === 'pull_request' && !only.length)
    console.log(`  ${fixHasTestAdvisory()}`);
  if (nodeWarn) console.log(`  ${nodeWarn}`);
  const ok = results.every(r => r.ok);
  if (attesting && !ok)
    console.log('ci-local: no local-ci status: a gate fails');
  process.exit(ok && (!attesting || attest(before)) ? 0 : 1);
}

/**
 * The advisory line "every fix PR carries a test" (docs/operations/standing-rules/verification-testing.md,
 * 2026-11-06): scripts/check-fix-has-test.mjs on the PR of the
 * current branch. Advisory: it never changes the exit code. It becomes a
 * blocking step when a week of runs shows no false FAIL.
 */
function fixHasTestAdvisory() {
  const r = spawnSync('node', ['scripts/check-fix-has-test.mjs'], {
    cwd: REPO,
    encoding: 'utf8',
  });
  const line = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n')[0];
  return `ADVISORY  ${
    line || `fix-has-test: could not run (exit ${r.status})`
  }`;
}

if (import.meta.url === `file://${process.argv[1]}`) main();
