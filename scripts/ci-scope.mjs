#!/usr/bin/env node
// @ai
//
// scripts/ci-scope.mjs: does this pull request change a file that Jest or tsc reads?
// Work order #1676 (owner reply "ci all" on the #1649 options page, cut S). The rules are in
// scripts/lib/ci-scope.mjs.
//
//   node scripts/ci-scope.mjs                  # the changes of HEAD against HEAD^1
//   node scripts/ci-scope.mjs --base=<rev>     # the changes of HEAD against <rev>
//   node scripts/ci-scope.mjs --files=a,b      # these paths (a test or a manual check)
//
// qariah-checks.yml runs it on a pull request (before #1843, test.yml and lint.yml did), on
// the merge commit that actions/checkout gives (fetch-depth 2): HEAD^1 is the base branch, so
// the diff is the change of the PR. On run=false its Jest and TypeScript steps skip.
// It writes run=true or run=false to $GITHUB_OUTPUT. On any error it writes run=true: a
// fault never skips a step.
// Exit 0 always, unless the arguments are wrong (2).

import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  SEARCH_PATHS,
  decide,
  indexNames,
  refsFrom,
  zone,
} from './lib/ci-scope.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

const git = args =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });

/** The changed paths of head against base; a rename counts as a delete and an add. */
function changedFiles(base, head) {
  return git(['diff', '--name-only', '--no-renames', base, head])
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean);
}

/** The name index of every tracked reader and link (one read of each file). */
function readIndex() {
  const paths = git(['ls-files', '-z', '--', ...SEARCH_PATHS])
    .split('\0')
    .filter(Boolean);
  const files = [];
  for (const path of paths) {
    try {
      files.push({path, text: readFileSync(join(REPO, path), 'utf8')});
    } catch {
      // deleted in the working tree: it names nothing
    }
  }
  return indexNames(files);
}

function output(run) {
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

function main() {
  const arg = name =>
    process.argv
      .slice(2)
      .find(a => a.startsWith(`--${name}=`))
      ?.slice(name.length + 3);
  const unknown = process.argv
    .slice(2)
    .filter(a => !/^--(base|head|files)=/.test(a));
  if (unknown.length) {
    console.error(`ci-scope: unknown argument ${unknown[0]}`);
    process.exit(2);
  }
  let verdict;
  let files = [];
  try {
    files = arg('files')
      ? arg('files').split(',').filter(Boolean)
      : changedFiles(arg('base') || 'HEAD^1', arg('head') || 'HEAD');
    verdict = decide(files, refsFrom(readIndex()));
  } catch (e) {
    verdict = {
      run: true,
      reason: `the check failed (${
        e.message.split('\n')[0]
      }); the jobs run to be safe`,
    };
  }
  console.log(`ci-scope: run=${verdict.run} (${verdict.reason})`);
  for (const f of files.slice(0, 50))
    console.log(`  ${zone(f).padEnd(7)} ${f}`);
  if (files.length > 50) console.log(`  … ${files.length - 50} more`);
  if (!verdict.run)
    console.log(
      '::notice title=Jest and tsc skipped::This pull request changes no file that Jest or tsc reads. The other Qariah checks steps still run, and the nightly build (or Main check) runs the full suite on qariah-main.',
    );
  output(verdict.run);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
