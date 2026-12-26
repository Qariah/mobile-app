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
//   4. Else from the 1Password vault (secrets phase 4, work order #1836): one
//      `op-auto run` fills a name of the vault map (~/.config/qariah/env.op) that
//      steps 1 to 3 did not give. See vaultFill() below for when it asks.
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
import {accessSync, constants, readFileSync} from 'node:fs';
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
  files: givenFiles,
  names,
  read = p => readFileSync(p, 'utf8'),
} = {}) {
  const files = givenFiles ?? envLocalFiles(HERE);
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
  // Step 4: the vault, only with the default files. With `names`, when a name is
  // still empty; with no `names`, when no file was read.
  if (
    givenFiles === undefined &&
    process.env.QARIAH_ENV_FILES === undefined &&
    (names || !report.files.some(f => f.read))
  ) {
    const v = vaultFill({env, names});
    if (v.asked || v.set.length) {
      report.vault = v.ok ? 'answered' : 'failed';
      report.set.push(...v.set.filter(n => !report.set.includes(n)));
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
    const looked =
      (report.files.map(f => f.path).join(', ') || 'no file') +
      (report.vault ? `, the 1Password vault (${report.vault})` : '');
    const err = new Error(
      `Missing ${missing.join(', ')}. Looked in: the environment, ${looked}.`,
    );
    err.missing = missing;
    err.report = report;
    throw err;
  }
  return report;
}

// --- Step 4: the 1Password vault (secrets phase 4, work order #1836) ----------
// vaultFill() asks the vault at most once in a process: `op-auto run
// --env-file=<map>` (one request; the account limit is 1,000 a day). It does not
// ask in a test runner (NODE_TEST_CONTEXT, JEST_WORKER_ID) unless `force`, with
// QARIAH_VAULT=0, or when no name it needs is in the map. A failed call sets
// nothing and never throws. When it fills process.env itself, it fills every
// name of the map and sets QARIAH_VAULT_ASKED ('0' = answered, '2' = failed), so
// a child process does not ask again. scripts/lib/env.sh does the same.

let vaultCache = null;

/** For a test: forget the answer of the vault in this process. */
export function resetVaultCache() {
  vaultCache = null;
}

/** The vault map: QARIAH_ENV_OP, else ~/.config/qariah/env.op. */
export function vaultMapPath(env = process.env) {
  return env.QARIAH_ENV_OP || join(homedir(), '.config', 'qariah', 'env.op');
}

/** The names in the vault map (`NAME=op://…` lines), or [] with no map. */
export function vaultMapNames(map = vaultMapPath()) {
  let text;
  try {
    text = readFileSync(map, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

const runnable = p => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The vault CLI: QARIAH_OP, else op-auto on PATH, else ~/.claude/bin/op-auto. */
export function vaultCli(env = process.env) {
  const onPath = name =>
    (env.PATH || '')
      .split(':')
      .filter(Boolean)
      .map(d => join(d, name))
      .find(runnable) || null;
  if (env.QARIAH_OP) {
    if (env.QARIAH_OP.includes('/'))
      return runnable(env.QARIAH_OP) ? env.QARIAH_OP : null;
    return onPath(env.QARIAH_OP);
  }
  const home = join(homedir(), '.claude', 'bin', 'op-auto');
  return onPath('op-auto') || (runnable(home) ? home : null);
}

// The child that `op run` starts: it prints the map names that have a value, as JSON.
const PRINT_VAULT =
  'const o={};for(const n of JSON.parse(process.argv[1]))if(process.env[n])o[n]=process.env[n];process.stdout.write(JSON.stringify(o))';

/**
 * Fill the empty names of `names` (default: every map name) from the vault.
 * → {asked, ok, set}: `asked` = this call ran the CLI, `ok` = the vault answered
 * (here or in a parent process), `set` = the names that this call filled.
 */
export function vaultFill({
  env = process.env,
  names,
  op,
  map,
  force = false,
} = {}) {
  const proc = process.env;
  const none = {asked: false, ok: false, set: []};
  if (proc.QARIAH_VAULT === '0') return none;
  if (!force && (proc.NODE_TEST_CONTEXT || proc.JEST_WORKER_ID)) return none;
  const mapPath = map || vaultMapPath(proc);
  const mapNames = vaultMapNames(mapPath);
  const wanted = (names || mapNames).filter(
    n => mapNames.includes(n) && !env[n],
  );
  if (!wanted.length) return none;

  const set = [];
  const fill = (target, source, list) => {
    for (const n of list) {
      if (target[n]) continue;
      let v = source[n];
      if (!v) continue;
      if (v === '~' || v.startsWith('~/')) v = homedir() + v.slice(1);
      target[n] = v;
      if (target === env && wanted.includes(n)) set.push(n);
    }
  };

  if (!vaultCache && proc.QARIAH_VAULT_ASKED) {
    // A parent process asked, and its values are in this environment.
    if (env !== proc) fill(env, proc, wanted);
    return {asked: false, ok: proc.QARIAH_VAULT_ASKED === '0', set};
  }
  let ran = false;
  if (!vaultCache) {
    const bin = op || vaultCli(proc);
    if (!bin) return none;
    ran = true;
    try {
      const out = execFileSync(
        bin,
        [
          'run',
          '--no-masking',
          `--env-file=${mapPath}`,
          '--',
          process.execPath,
          '-e',
          PRINT_VAULT,
          JSON.stringify(mapNames),
        ],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 60_000,
        },
      );
      const parsed = JSON.parse(out);
      if (!parsed || typeof parsed !== 'object') throw new Error('no answer');
      vaultCache = parsed;
    } catch {
      if (env === proc) proc.QARIAH_VAULT_ASKED = '2';
      return {asked: true, ok: false, set: []};
    }
  }
  if (env === proc) {
    // Every map name, so that a child that sees QARIAH_VAULT_ASKED lacks none.
    fill(proc, vaultCache, mapNames);
    proc.QARIAH_VAULT_ASKED = '0';
  } else {
    fill(env, vaultCache, wanted);
  }
  return {asked: ran, ok: true, set};
}
