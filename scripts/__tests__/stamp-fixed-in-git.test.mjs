#!/usr/bin/env node
// @ai
//
// scripts/__tests__/stamp-fixed-in-git.test.mjs
// ---------------------------------------------
// The ancestor check of scripts/stamp-fixed-in.mjs (thread retro 2026-12-13,
// lesson 17) on a real git repository: resolveBuildCommit and fixInBuild of
// scripts/lib/fixed-in.mjs with the git side of scripts/lib/build-lines.mjs.
//
// The history copies the #920 case: build 4924 came from qariah-main before the
// fix branch merged, so its commit does not hold the fix commit. A later build
// of qariah-main holds it.
// Run:  node --test scripts/__tests__/stamp-fixed-in-git.test.mjs

import {after, before, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixInBuild, resolveBuildCommit} from '../lib/fixed-in.mjs';
import {gitBuildLines} from '../lib/build-lines.mjs';

describe('the fixed-in ancestor check on a real repository', () => {
  let dir;
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...a) =>
    execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...a], {
      env,
      encoding: 'utf8',
    }).trim();
  // Each branch writes its own file, so the merge has no conflict.
  const commit = (msg, offset, file = 'log.txt') => {
    if (offset !== undefined)
      writeFileSync(
        join(dir, 'scripts/generate-version.js'),
        `const VERSION_CODE_OFFSET = ${offset};\n`,
      );
    writeFileSync(join(dir, file), `${msg}\n`, {flag: 'a'});
    git('add', '-A');
    git('commit', '-q', '-m', msg);
    return git('rev-parse', 'HEAD');
  };
  const sha = {};

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'stamp-fixed-in-'));
    mkdirSync(join(dir, 'scripts'));
    git('init', '-q', '-b', 'main');
    sha.base = commit('base', 100); // count 1 → build 101
    sha.build = commit('main work'); // count 2 → build 102: the "4924" build
    git('checkout', '-q', '-b', 'fix', sha.base);
    sha.fix = commit('fix(cards): the fix (#920)', undefined, 'fix.txt'); // count 2 → also 102
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge fix', 'fix');
    sha.merge = git('rev-parse', 'HEAD'); // count 4 → build 104: the "5459" build
  });
  after(() => rmSync(dir, {recursive: true, force: true}));

  const lines = () => gitBuildLines({cwd: dir, refs: ['--branches']});
  const buildOf = (l, build, s) =>
    resolveBuildCommit({
      build,
      sha: s,
      shallow: l.shallow,
      resolve: r => l.resolve(r),
      derivedBuild: c => l.derivedBuild(c),
      candidates: b => l.candidates(b),
      indexError: () => l.indexError,
    });
  const check = (l, build, sources) =>
    fixInBuild({build, sources, isAncestor: (a, b) => l.isAncestor(a, b)});

  it('derivedBuild is rev-list --count + the offset of that commit', () => {
    const l = lines();
    assert.equal(l.derivedBuild(sha.build), 102);
    assert.equal(l.derivedBuild(sha.fix), 102);
    assert.equal(l.derivedBuild(sha.merge), 104);
    assert.equal(l.derivedBuild('0'.repeat(40)), null);
  });

  it('no stamp: the fix commit came after the build commit (#920)', () => {
    const l = lines();
    const build = buildOf(l, 102, sha.build.slice(0, 9));
    assert.equal(build.commit, sha.build);
    const r = check(l, build, [{name: 'commit fix', commits: [sha.fix]}]);
    assert.equal(r.stamp, false);
    assert.match(r.why, /is not an ancestor of build commit/);
  });

  it('no stamp: a PR merged after the build (head and merge commit both out)', () => {
    const l = lines();
    const build = buildOf(l, 102, sha.build);
    const r = check(l, build, [
      {name: 'PR #975', commits: [sha.fix, sha.merge]},
    ]);
    assert.equal(r.stamp, false);
    assert.match(r.why, /^PR #975 \(/);
  });

  it('stamp: a later build holds the fix commit', () => {
    const l = lines();
    const build = buildOf(l, 104, sha.merge);
    assert.equal(build.commit, sha.merge);
    assert.equal(
      check(l, build, [{name: 'commit fix', commits: [sha.fix]}]).stamp,
      true,
    );
    assert.equal(
      check(l, build, [{name: 'PR #975', commits: [sha.fix, sha.merge]}]).stamp,
      true,
    );
  });

  it('stamp: a build from the PR branch holds the PR head', () => {
    const l = lines();
    const build = buildOf(l, 102, sha.fix);
    assert.equal(build.commit, sha.fix);
    assert.equal(
      check(l, build, [{name: 'PR #975', commits: [sha.fix]}]).stamp,
      true,
    );
  });

  it('the build commit with no --sha: one candidate, or unknown', () => {
    const l = lines();
    assert.equal(buildOf(l, 104, null).commit, sha.merge);
    // Two commits derive 102 (main work and the fix): no guess.
    const two = buildOf(l, 102, null);
    assert.equal(two.commit, null);
    assert.match(two.why, /2 commits derive build 102/);
    assert.equal(check(l, two, [{name: 'x', commits: [sha.fix]}]).stamp, false);
  });

  it('a --sha of another build is refused', () => {
    const l = lines();
    const r = buildOf(l, 104, sha.build);
    assert.equal(r.commit, null);
    assert.match(r.why, /derives build 102, not 104/);
  });
});
