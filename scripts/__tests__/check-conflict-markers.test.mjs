#!/usr/bin/env node
// @ai
//
// scripts/__tests__/check-conflict-markers.test.mjs
// Tests scripts/check-conflict-markers.sh in a throw-away git repository
// (issue #1203). The markers are built at run time, so this file holds none.
//
// Run:  node --test scripts/__tests__/check-conflict-markers.test.mjs

import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(REPO, 'scripts', 'check-conflict-markers.sh');
const OURS = '<'.repeat(7);
const THEIRS = '>'.repeat(7);
const MID = '='.repeat(7);

let root;

function git(...args) {
  const r = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
}
function add(rel, text) {
  writeFileSync(join(root, rel), text);
  git('add', rel);
}
function run() {
  mkdirSync(join(root, 'scripts'), {recursive: true});
  copyFileSync(SCRIPT, join(root, 'scripts', 'check-conflict-markers.sh'));
  return spawnSync('bash', ['scripts/check-conflict-markers.sh'], {
    cwd: root,
    encoding: 'utf8',
  });
}

describe('check-conflict-markers.sh', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'conflict-markers-'));
    git('init', '-q');
  });
  afterEach(() => rmSync(root, {recursive: true, force: true}));

  it('passes a clean tree with no output', () => {
    add('a.md', '# Title\n\ntext\n');
    const r = run();
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  it('fails a Markdown file with a marker block, with file and line', () => {
    add('doc.md', `ok\n${OURS} HEAD\nmine\n${MID}\ntheirs\n${THEIRS} branch\n`);
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /doc\.md:2: /);
    assert.match(r.stdout, /doc\.md:4: /);
    assert.match(r.stdout, /doc\.md:6: /);
  });

  it('fails one marker line alone', () => {
    add('x.md', `${OURS} HEAD\n`);
    assert.equal(run().status, 1);
  });

  it('does not flag a table row of |---| or a setext rule outside a block', () => {
    add(
      'table.md',
      `| a | b |\n|---|---|\n|---|\n\nTitle\n${MID}\n\nMore\n${MID}\n`,
    );
    const r = run();
    assert.equal(r.status, 0, r.stdout);
    assert.equal(r.stdout, '');
  });

  it('skips a binary file', () => {
    add(
      'b.bin',
      Buffer.concat([
        Buffer.from([0, 1, 2, 0]),
        Buffer.from(`\n${OURS} HEAD\n`),
      ]),
    );
    assert.equal(run().status, 0);
  });

  it('does not read an untracked file', () => {
    add('ok.md', 'fine\n');
    writeFileSync(join(root, 'loose.md'), `${OURS} HEAD\n`);
    assert.equal(run().status, 0);
  });
});
