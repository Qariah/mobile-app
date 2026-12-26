#!/usr/bin/env node
// @ai
//
// scripts/__tests__/ci-local.test.mjs
// Run:  node --test scripts/__tests__/ci-local.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import yaml from 'js-yaml';
import {spawnSync} from 'node:child_process';
import {
  STEPS,
  blockingSteps,
  expand,
  nodeVersionWarning,
  onlyArgs,
  selectSteps,
} from '../ci-local.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const workflow = file =>
  yaml.load(readFileSync(join(REPO, '.github', 'workflows', file), 'utf8'));

describe('ci-local', () => {
  it('runs every blocking step of the gate workflows, and only those', () => {
    for (const file of [
      'url-leak-guard.yml',
      'lint.yml',
      'test.yml',
      'qariah-checks.yml',
    ]) {
      const want = blockingSteps(workflow(file)).sort();
      const have = STEPS.filter(([f]) => f === file)
        .map(([, n]) => n)
        .sort();
      assert.deepEqual(have, want, file);
    }
  });

  it('skips the advisory steps', () => {
    const names = blockingSteps(workflow('lint.yml'));
    assert.ok(!names.includes('Prettier'));
    assert.ok(!names.includes('ESLint'));
  });

  it('runs every gate locally: the PR scope step of qariah-checks.yml is not a gate (#1676, #1843)', () => {
    const file = 'qariah-checks.yml';
    const steps = Object.values(workflow(file).jobs).flatMap(j => j.steps);
    assert.ok(steps.some(st => st.name === 'Scope of the change'));
    const gates = blockingSteps(workflow(file));
    assert.ok(!gates.includes('Scope of the change'));
    // The PR copies of the Jest and TypeScript steps call this script: the gate is the
    // step of test.yml and lint.yml, which STEPS holds.
    assert.ok(!gates.some(n => /^(Jest|TypeScript) \(/.test(n)), gates.join());
    for (const [f, n] of [
      ['test.yml', 'Jest'],
      ['lint.yml', 'TypeScript'],
    ])
      assert.ok(
        STEPS.some(([sf, sn]) => sf === f && sn === n),
        `${f}: ${n}`,
      );
  });

  it('--only picks the named steps, in the STEPS order, and refuses a name it does not know (#1843)', () => {
    assert.equal(selectSteps([]), STEPS);
    assert.deepEqual(
      selectSteps(['Jest', 'TypeScript']).map(([f, n]) => `${f}:${n}`),
      ['lint.yml:TypeScript', 'test.yml:Jest'],
    );
    assert.throws(() => selectSteps(['jest']), /no step named "jest"/);
    assert.deepEqual(
      onlyArgs([
        '--pr',
        '--only=Jest',
        '--only=Script tests and guard hook tests',
        '--only=',
      ]),
      ['Jest', 'Script tests and guard hook tests'],
    );
  });

  it('--only with an unknown name exits 2 and runs nothing', () => {
    const r = spawnSync(
      process.execPath,
      [join(REPO, 'scripts', 'ci-local.mjs'), '--only=No such step'],
      {cwd: REPO, encoding: 'utf8'},
    );
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /no step named "No such step"/);
    assert.doesNotMatch(r.stdout, /==/);
  });

  it('puts the event name into an expression, and refuses others', () => {
    assert.equal(expand('${{ github.event_name }}', 'schedule'), 'schedule');
    assert.equal(expand('npm run x', 'pull_request'), 'npm run x');
    assert.throws(() => expand('${{ inputs.x }}', 'schedule'));
  });

  it('warns when the local Node major.minor differs from .nvmrc (#833)', () => {
    assert.equal(nodeVersionWarning('24.22.0', '24.22.1'), null);
    assert.equal(nodeVersionWarning('v24.22.1', '24.22.1\n'), null);
    assert.equal(nodeVersionWarning('24.4.0', ''), null);
    const w = nodeVersionWarning('24.4.0', '24.22.1');
    assert.match(w, /^WARN {2}local Node 24\.4\.0 .* 24\.22\.1 in \.nvmrc/);
    assert.match(w, /#833/);
  });
});
