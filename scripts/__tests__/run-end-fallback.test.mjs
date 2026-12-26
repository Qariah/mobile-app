#!/usr/bin/env node
// run-end.sh closes the live run-state file that the run-limits hook did not close
// (a wrapper such as `timeout 100` before run-end.sh hides it from the hook, work order #1640).
// Run: node --test scripts/__tests__/run-end-fallback.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'run-end.sh');

function setup(files) {
  const dir = mkdtempSync(join(tmpdir(), 'run-end-fallback-'));
  const state = join(dir, 'state');
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', state, bin]);
  // A gh that always fails: run-end.sh posts nothing in a test.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'gh'), 0o755);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(state, name), JSON.stringify(body));
  return {dir, state, bin};
}

function runEnd({state, bin}, ...args) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {...process.env, PATH: `${bin}:${process.env.PATH}`, QARIAH_RUN_STATE_DIR: state, RUN_END_DRY_RUN: ''},
  });
}

const live = (task, sid) => ({task, sessionId: sid, startedAt: Date.now() - 30 * 60000, calls: 8, subCalls: 0});

test('one live state file of the task and no .last.json: run-end closes it', () => {
  const t = setup({'s1.json': live('digest', 's1')});
  try {
    const r = runEnd(t, 'digest', 'FAILED');
    assert.match(r.stdout, /closed s1\.json/);
    assert.equal(existsSync(join(t.state, 's1.json')), false);
    const last = JSON.parse(readFileSync(join(t.state, 's1.last.json'), 'utf8'));
    assert.equal(last.task, 'digest');
    assert.equal(last.toolCalls, 8);
    assert.equal(last.endedBy, 'run-end fallback');
    // The counts of the run-health line come from that .last.json.
    assert.match(r.stdout, /toolCalls=8 minutes=30/);
  } finally {
    rmSync(t.dir, {recursive: true, force: true});
  }
});

test('the hook already ended the run (a fresh .last.json): run-end closes nothing', () => {
  const t = setup({
    'old.last.json': {task: 'digest', sessionId: 'old', startedAt: Date.now() - 60000, endedAt: Date.now(), calls: 3},
    's2.json': live('digest', 's2'),
  });
  try {
    runEnd(t, 'digest', 'DONE');
    assert.equal(existsSync(join(t.state, 's2.json')), true);
  } finally {
    rmSync(t.dir, {recursive: true, force: true});
  }
});

test('two live state files of the task: run-end closes none and warns', () => {
  const t = setup({'a.json': live('digest', 'a'), 'b.json': live('digest', 'b')});
  try {
    const r = runEnd(t, 'digest', 'FAILED');
    assert.match(r.stdout, /2 live run-state files for digest; closed none/);
    assert.deepEqual(readdirSync(t.state).sort(), ['a.json', 'b.json']);
  } finally {
    rmSync(t.dir, {recursive: true, force: true});
  }
});

test('a live state file of another task stays', () => {
  const t = setup({'w.json': live('worker', 'w')});
  try {
    runEnd(t, 'digest', 'FAILED');
    assert.equal(existsSync(join(t.state, 'w.json')), true);
  } finally {
    rmSync(t.dir, {recursive: true, force: true});
  }
});

test('a dry run closes nothing', () => {
  const t = setup({'d.json': live('digest', 'd')});
  try {
    spawnSync('bash', [script, 'digest', 'FAILED'], {
      encoding: 'utf8',
      env: {...process.env, PATH: `${t.bin}:${process.env.PATH}`, QARIAH_RUN_STATE_DIR: t.state, RUN_END_DRY_RUN: '1'},
    });
    assert.equal(existsSync(join(t.state, 'd.json')), true);
  } finally {
    rmSync(t.dir, {recursive: true, force: true});
  }
});
