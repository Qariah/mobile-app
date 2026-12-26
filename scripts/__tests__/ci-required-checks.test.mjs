#!/usr/bin/env node
// @ai
//
// scripts/__tests__/ci-required-checks.test.mjs
// ---------------------------------------------
// The required status checks of qariah-main are the job names that
// scripts/configure-branch-protection.sh lists. A job rename makes a required
// check that never reports. Issue #906 moved Qariah's own CI steps into
// .github/workflows/qariah-checks.yml (TECH_DEBT #359); this test keeps each
// required name on a pull-request job, and keeps the new workflow in the
// trunk run (main-check.yml) and in the pipeline's list of required gates.
//
// Run:  node --test scripts/__tests__/ci-required-checks.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import yaml from 'js-yaml';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const WORKFLOWS = join(REPO, '.github', 'workflows');
const read = rel => readFileSync(join(REPO, rel), 'utf8');

function requiredContexts() {
  const m = read('scripts/configure-branch-protection.sh').match(
    /CONTEXTS_JSON='(\[[\s\S]*?\])'/,
  );
  assert.ok(m, 'CONTEXTS_JSON not found');
  return JSON.parse(m[1]);
}

/** {workflow name, job name} of each job that runs on a pull request. */
function pullRequestJobs() {
  return readdirSync(WORKFLOWS)
    .filter(f => f.endsWith('.yml'))
    .flatMap(f => {
      const doc = yaml.load(readFileSync(join(WORKFLOWS, f), 'utf8'));
      if (!doc?.on?.pull_request) return [];
      return Object.entries(doc.jobs || {}).map(([id, job]) => ({
        file: f,
        workflow: doc.name,
        name: job.name || id,
      }));
    });
}

test('each required check name is the name of one pull-request job', () => {
  const contexts = requiredContexts();
  // #1843: lint.yml and test.yml no longer run on a pull request; the job of
  // qariah-checks.yml runs their TypeScript and Jest steps.
  assert.deepEqual(contexts, [
    'Qariah checks (duplicate keys, Qariah-owned ESLint, branding, script tests; Jest and TypeScript on a PR)',
  ]);
  const jobs = pullRequestJobs();
  for (const name of contexts) {
    const hits = jobs.filter(j => j.name === name);
    assert.equal(hits.length, 1, `${name}: ${JSON.stringify(hits)}`);
  }
});

test('main-check.yml calls each gate workflow on the qariah-main head', () => {
  const doc = yaml.load(read('.github/workflows/main-check.yml'));
  const called = Object.values(doc.jobs)
    .map(j => j.uses)
    .filter(Boolean);
  for (const file of ['test.yml', 'lint.yml', 'qariah-checks.yml']) {
    assert.ok(called.includes(`./.github/workflows/${file}`), file);
  }
});

test('the pipeline requires each workflow that runs on a PR into qariah-main and holds a blocking step', () => {
  const policy = JSON.parse(read('docs/operations/auto-sprint-policy.json'));
  const required = policy.adopt.requiredWorkflows;
  const name = f => yaml.load(read(`.github/workflows/${f}`)).name;
  for (const f of ['qariah-checks.yml', 'pr-contract.yml'])
    assert.ok(required.includes(name(f)), f);
  // A required workflow that no longer runs on a pull request would hold every PR
  // ("the gate did not start").
  const prWorkflows = new Set(pullRequestJobs().map(j => j.workflow));
  for (const wf of required) assert.ok(prWorkflows.has(wf), wf);
  for (const f of ['test.yml', 'lint.yml'])
    assert.ok(!required.includes(name(f)), f);
  // check-ci-health.mjs still watches Test and Lint & Typecheck (release-line pushes).
  for (const wf of ['Lint & Typecheck', 'Test', ...required])
    assert.ok(policy.adopt.healthWorkflows.includes(wf), wf);
});

test('qariah-checks.yml has the triggers of lint.yml and test.yml, and the pull request', () => {
  const on = f => yaml.load(read(`.github/workflows/${f}`)).on;
  const {pull_request: pr, ...rest} = on('qariah-checks.yml');
  assert.deepEqual(rest, on('lint.yml'));
  assert.deepEqual(rest, on('test.yml'));
  assert.equal(on('lint.yml').pull_request, undefined);
  assert.equal(on('test.yml').pull_request, undefined);
  assert.deepEqual(pr.branches, ['qariah-main', 'release/**', 'hotfix/**']);
  assert.deepEqual(pr['paths-ignore'], on('lint.yml').push['paths-ignore']);
});

// #1843: on a pull request, the one job of qariah-checks.yml runs the Jest step of
// test.yml and the TypeScript step of lint.yml through ci-local.mjs, after the scope
// step, and only on a pull request (Main check and a release push run test.yml and
// lint.yml themselves).
test('qariah-checks.yml runs Jest and TypeScript on a pull request through ci-local.mjs', () => {
  const doc = yaml.load(read('.github/workflows/qariah-checks.yml'));
  const steps = doc.jobs.qariah.steps;
  const at = n => steps.findIndex(s => s.name === n);
  const scope = at('Scope of the change');
  assert.ok(scope > 0);
  assert.equal(steps[scope].id, 'scope');
  assert.equal(doc.jobs.qariah.steps[0].with['fetch-depth'], 2);
  for (const [n, only] of [
    ['TypeScript (the TypeScript step of lint.yml)', 'TypeScript'],
    ['Jest (the Jest step of test.yml)', 'Jest'],
  ]) {
    const s = steps[at(n)];
    assert.ok(s, n);
    assert.ok(at(n) > scope, n);
    assert.equal(s.run, `node scripts/ci-local.mjs --pr --only=${only}`);
    assert.match(s.if, /github\.event_name == 'pull_request'/);
    assert.match(s.if, /steps\.scope\.outputs\.run != 'false'/);
  }
  // The Node 22 step stays the last pair: no step after it changes the Node version.
  assert.equal(steps.at(-1).name, 'Support-mail tests on Node 22');
});
