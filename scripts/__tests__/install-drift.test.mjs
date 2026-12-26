#!/usr/bin/env node
// @ai
//
// scripts/__tests__/install-drift.test.mjs
// ----------------------------------------
// Tests for scripts/lib/install-drift.mjs: the compare of node_modules/.package-lock.json
// with package-lock.json, and the WARN line of scripts/work-start.mjs (#1650, lesson 19).
//
// Run:  node --test scripts/__tests__/install-drift.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  installCheck,
  installDrift,
  installWarning,
  nameOf,
} from '../lib/install-drift.mjs';

const LOCK = {
  lockfileVersion: 3,
  packages: {
    '': {name: 'qariah', version: '3.1.6'},
    'node_modules/a': {version: '1.0.0'},
    'node_modules/@s/b': {version: '2.0.0', dev: true},
    'node_modules/opt-darwin': {version: '1.0.0', optional: true},
    'node_modules/x/node_modules/y': {version: '3.0.0'},
    'node_modules/w': {resolved: 'packages/w', link: true},
    'packages/w': {name: 'w', version: '0.1.0'},
    'node_modules/expo-age-range': {version: '58.0.3'},
  },
};
// The hidden lockfile of a good install: no root entry, and no optional binary of
// another platform.
const good = () => {
  const p = {...LOCK.packages};
  delete p[''];
  delete p['node_modules/opt-darwin'];
  return {lockfileVersion: 3, packages: p};
};

describe('installDrift', () => {
  it('finds nothing for a good install (an optional package may be absent)', () => {
    assert.deepEqual(installDrift(LOCK, good()), {missing: [], changed: []});
  });
  it('finds a missing package (the main checkout lacked expo-age-range)', () => {
    const h = good();
    delete h.packages['node_modules/expo-age-range'];
    delete h.packages['node_modules/x/node_modules/y'];
    assert.deepEqual(installDrift(LOCK, h), {
      missing: ['expo-age-range', 'x/node_modules/y'],
      changed: [],
    });
  });
  it('finds another version, also of a dev package', () => {
    const h = good();
    h.packages['node_modules/@s/b'] = {version: '1.9.0', dev: true};
    assert.deepEqual(installDrift(LOCK, h).changed, [
      {name: '@s/b', want: '2.0.0', have: '1.9.0'},
    ]);
  });
  it('checks a link by its path only', () => {
    const h = good();
    delete h.packages['node_modules/w'];
    assert.deepEqual(installDrift(LOCK, h).missing, ['w']);
  });
  it('takes an empty or broken input as no packages', () => {
    assert.deepEqual(installDrift({}, {}), {missing: [], changed: []});
    assert.equal(installDrift(LOCK, {}).missing.length, 6);
    assert.equal(nameOf('node_modules/@a/b'), '@a/b');
  });
});

describe('installWarning', () => {
  it('says nothing for a good install, no lock or no install', () => {
    for (const state of ['ok', 'no-lock', 'no-install'])
      assert.equal(
        installWarning({state, link: null, missing: [], changed: []}),
        null,
      );
  });
  it('names the first packages and the fix', () => {
    const line = installWarning({
      state: 'drift',
      link: null,
      missing: ['expo-age-range', 'b', 'c', 'd'],
      changed: [{name: 'ajv', want: '8.17.1', have: '8.12.0'}],
    });
    assert.match(
      line,
      /^node_modules does not match package-lock\.json: 4 missing, 1 with another version: expo-age-range \(missing\), b \(missing\), c \(missing\), d \(missing\), \+1 more\./,
    );
    assert.match(line, /Fix: npm ci\.$/);
    assert.equal(line.includes('\n'), false, 'one line');
  });
  it('warns for a symlink, also when the target matches', () => {
    const line = installWarning({
      state: 'ok',
      link: '../../node_modules',
      missing: [],
      changed: [],
    });
    assert.match(
      line,
      /^node_modules is a symlink \(to \.\.\/\.\.\/node_modules\)/,
    );
    assert.match(
      line,
      /Fix: rm node_modules \(the link only\), then npm ci\.$/,
    );
  });
  it('says when it cannot compare', () => {
    assert.match(
      installWarning({
        state: 'no-hidden',
        link: null,
        missing: [],
        changed: [],
      }),
      /has no \.package-lock\.json/,
    );
  });
});

describe('installCheck (a temporary checkout)', () => {
  const withDir = fn => {
    const dir = mkdtempSync(join(tmpdir(), 'install-drift-'));
    try {
      return fn(dir);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  };
  const write = (path, obj) => writeFileSync(path, JSON.stringify(obj));

  it('reads the states: no lock, no install, no hidden lockfile, ok, drift', () =>
    withDir(dir => {
      const top = join(dir, 'wt');
      mkdirSync(top);
      assert.equal(installCheck(top).state, 'no-lock');
      write(join(top, 'package-lock.json'), LOCK);
      assert.equal(installCheck(top).state, 'no-install');
      mkdirSync(join(top, 'node_modules'));
      assert.equal(installCheck(top).state, 'no-hidden');
      write(join(top, 'node_modules', '.package-lock.json'), good());
      assert.deepEqual(installCheck(top), {
        state: 'ok',
        link: null,
        missing: [],
        changed: [],
      });
      const h = good();
      delete h.packages['node_modules/expo-age-range'];
      write(join(top, 'node_modules', '.package-lock.json'), h);
      const r = installCheck(top);
      assert.equal(r.state, 'drift');
      assert.deepEqual(r.missing, ['expo-age-range']);
    }));
  it('sees a symlink, and compares through it', () =>
    withDir(dir => {
      const main = join(dir, 'main');
      const top = join(dir, 'wt');
      mkdirSync(join(main, 'node_modules'), {recursive: true});
      mkdirSync(top);
      const h = good();
      delete h.packages['node_modules/expo-age-range'];
      write(join(main, 'node_modules', '.package-lock.json'), h);
      write(join(top, 'package-lock.json'), LOCK);
      symlinkSync(join(main, 'node_modules'), join(top, 'node_modules'));
      const r = installCheck(top);
      assert.equal(r.link, join(main, 'node_modules'));
      assert.equal(r.state, 'drift');
      const line = installWarning(r);
      assert.match(
        line,
        /symlink .*; node_modules does not match .*expo-age-range \(missing\)/,
      );
    }));
});

describe('work-start.mjs prints the WARN line (no GitHub call)', () => {
  const WORK_START = fileURLToPath(
    new URL('../work-start.mjs', import.meta.url),
  );
  it('warns before a usage error, and the exit code stays the usage error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'install-drift-ws-'));
    try {
      const top = join(dir, 'wt');
      mkdirSync(join(top, 'node_modules'), {recursive: true});
      execFileSync('git', ['init', '-q', '-b', 'qariah/x', top]);
      writeFileSync(join(top, 'package-lock.json'), JSON.stringify(LOCK));
      const h = good();
      delete h.packages['node_modules/expo-age-range'];
      writeFileSync(
        join(top, 'node_modules', '.package-lock.json'),
        JSON.stringify(h),
      );
      // --order=abc is a usage error before any GitHub call.
      const r = spawnSync('node', [WORK_START, '--order=abc'], {
        cwd: top,
        encoding: 'utf8',
      });
      assert.equal(r.status, 2, r.stderr);
      assert.match(
        r.stderr,
        /^work-start: WARN node_modules does not match package-lock\.json: 1 missing, .*expo-age-range \(missing\).*Fix: npm ci\.$/m,
      );
      // A good install: no WARN line.
      writeFileSync(
        join(top, 'node_modules', '.package-lock.json'),
        JSON.stringify(good()),
      );
      const ok = spawnSync('node', [WORK_START, '--order=abc'], {
        cwd: top,
        encoding: 'utf8',
      });
      assert.equal(ok.status, 2);
      assert.doesNotMatch(ok.stderr, /WARN/);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});
