// @ai
//
// scripts/lib/env.mjs — the one loader for the local settings of a Qariah script.
// --------------------------------------------------------------------------------
// The rule (CLAUDE.md "Portable paths", and the 1Password plan of 2026-11-29):
//
//   1. A value that is already in the environment wins. `op-auto run` puts the
//      vault values there, and a CI job puts its secrets there.
//   2. Else the value comes from `.env.local` of the checkout that holds the script.
//   3. Else from `.env.local` of the main checkout. A worktree that `git worktree
//      add` made has no `.env.local`, because git does not track it.
//
// An empty value counts as no value, in the environment and in a file.
//
// QARIAH_ENV_FILES overrides step 2 and step 3: a `:`-separated list of files, in
// order. Set it to an empty string to read no file (a check that the environment
// alone is enough). scripts/lib/env.sh is the same loader for a shell script; the
// two read the same lines (scripts/__tests__/env-loader.test.mjs).
//
// This module never prints a value. Its reports hold names and file paths only.

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** A name that the shell accepts as a variable name. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The `.env.local` files to read, in order: the checkout that holds `fromDir`,
 * then the main checkout. QARIAH_ENV_FILES (in `env`) replaces the list. Paths
 * only: this function reads no file.
 */
export function envLocalFiles(fromDir = HERE, {env = process.env} = {}) {
  if (env.QARIAH_ENV_FILES !== undefined) {
    return env.QARIAH_ENV_FILES.split(':').filter(Boolean);
  }
  const out = [];
  const add = dir => {
    const p = join(dir, '.env.local');
    if (!out.includes(p)) out.push(p);
  };
  const git = args => {
    try {
      return execFileSync('git', ['-C', fromDir, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return '';
    }
  };
  const top = git(['rev-parse', '--show-toplevel']);
  // Not a git checkout: the default fromDir is <root>/scripts/lib.
  add(top || resolve(fromDir, '..', '..'));
  const common = git([
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (common) add(dirname(common));
  return out;
}

/**
 * All the values in the text of an env file. It reads the lines that
 * `set -a && . .env.local` reads: `NAME=value`, with an optional `export`,
 * optional quotes and an optional ` # comment`. The last line for a name wins,
 * as in the shell. A line with an empty value removes the name. An unquoted
 * value that starts with `~/` (or is `~`) starts with `home`, because the shell
 * expands that tilde in an assignment (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON uses it).
 */
export function parseEnvText(text, {home = homedir()} = {}) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/,
    );
    if (!m) continue;
    let raw = m[2];
    let quoted = raw.match(/^(["'])(.*)\1$/);
    if (!quoted) {
      raw = raw.replace(/\s+#.*$/, '');
      quoted = raw.match(/^(["'])(.*)\1$/);
    }
    let value = quoted ? quoted[2] : raw;
    if (!quoted && (value === '~' || value.startsWith('~/'))) {
      value = home + value.slice(1);
    }
    if (value) out[m[1]] = value;
    else delete out[m[1]];
  }
  return out;
}

/** parseEnvText(), but only the values of `names`. */
export function readEnvText(text, names, opts) {
  const all = parseEnvText(text, opts);
  const out = {};
  for (const n of names) if (all[n]) out[n] = all[n];
  return out;
}

/**
 * Fill `env` from the files. A name that has a value in `env` keeps it. A name
 * with no value takes it from the first file that has one. `names` limits the
 * fill to those names (default: every name in the files).
 *
 * → {files: [{path, read}], set: [names], kept: [names]}. `set` = the names that
 * this call filled; `kept` = the names that a file has but `env` already had.
 * The report holds no value.
 */
export function loadEnv({
  env = process.env,
  // QARIAH_ENV_FILES is read from the process, also when `env` is another object.
  files = envLocalFiles(HERE),
  names,
  read = p => readFileSync(p, 'utf8'),
} = {}) {
  const report = {files: [], set: [], kept: []};
  const want = names ? new Set(names) : null;
  for (const path of files) {
    let text;
    try {
      text = read(path);
    } catch {
      report.files.push({path, read: false});
      continue;
    }
    report.files.push({path, read: true});
    for (const [name, value] of Object.entries(parseEnvText(text))) {
      if (want && !want.has(name)) continue;
      if (env[name]) {
        if (!report.set.includes(name) && !report.kept.includes(name)) {
          report.kept.push(name);
        }
        continue;
      }
      env[name] = value;
      report.set.push(name);
    }
  }
  return report;
}

/** The names in `names` that have no value in `env`. */
export function missingEnv(names, env = process.env) {
  return names.filter(n => !env[n]);
}

/**
 * loadEnv(), then fail when a required name still has no value. The error
 * names the missing settings and the files that were read; it holds no value.
 */
export function requireEnv(names, opts = {}) {
  const env = opts.env || process.env;
  const report = loadEnv({...opts, env});
  const missing = missingEnv(names, env);
  if (missing.length) {
    const looked = report.files.map(f => f.path).join(', ') || 'no file';
    const err = new Error(
      `Missing ${missing.join(', ')}. Looked in: the environment, ${looked}.`,
    );
    err.missing = missing;
    err.report = report;
    throw err;
  }
  return report;
}
