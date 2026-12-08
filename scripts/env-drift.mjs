#!/usr/bin/env node
// @ai
//
// scripts/env-drift.mjs — is 1Password a true copy of `.env.local`?
// -----------------------------------------------------------------
// Since 2026-11-29 the 1Password vault "Qariah Automation" holds the values of
// `.env.local` (item "qariah-v2 env"). `~/.config/qariah/env.op` maps each name
// to its `op://` reference, for `op-auto run --env-file`. This check compares the
// three. It reads the vault as the read-only service account (op-auto), one
// request for each item. It prints names and file paths, never a value.
//
//   node scripts/env-drift.mjs                 # every .env.local that the loader reads
//   node scripts/env-drift.mjs --file=<path>   # one file
//   node scripts/env-drift.mjs --json
//   node scripts/env-drift.mjs --restore=<path> [--force]
//
// --restore writes a new `.env.local` from the vault (mode 600), then reads it
// back and compares it. It is the rollback of the move off `.env.local`. It
// refuses to replace a file unless you give --force.
//
// A name is drift when:
//   - its value in a file differs from the vault ("differ");
//   - a file has it, but env.op does not ("not in env.op": `op-auto run` would
//     not supply it);
//   - env.op has it, but a file does not ("not in the file");
//   - a file has a vault-only name ("vault-only name in the file").
// The vault-only names are in the vault on purpose and not in `.env.local`
// (VAULT_ONLY below; --vault-only=A,B replaces the list).
// Values are compared as text, before the loader expands a leading `~`: the vault
// holds `~/…` where the file holds `~/…`.
//
// Settings: --env-op, else QARIAH_ENV_OP, else ~/.config/qariah/env.op. --op, else
// QARIAH_OP, else `op-auto` on PATH, else ~/.claude/bin/op-auto.
//
// Exit: 0 no drift (or a restore that reads back equal), 1 drift, 2 a usage, file
// or 1Password failure.

import {execFileSync} from 'node:child_process';
import {chmodSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ENV_NAME, envLocalFiles, parseEnvText} from './lib/env.mjs';

/**
 * The names that the vault holds for unattended runs only. They are not in
 * `.env.local` (owner, 2026-11-29: no DigitalOcean token in `.env.local`).
 */
export const VAULT_ONLY = Object.freeze([
  'DO_AUTOMATION_TOKEN',
  'DO_CLUSTER_TOKEN',
]);

// The text of a value, as the file holds it: no `~` expansion.
const RAW = {home: '~'};

/** Parse an `op://vault/item/[section/]field` reference, or null. */
export function parseRef(ref) {
  const m = String(ref || '').match(/^op:\/\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!m) return null;
  const rest = m[3].split('?')[0].split('/');
  if (rest.length > 2 || rest.some(p => !p)) return null;
  return {
    vault: m[1],
    item: m[2],
    section: rest.length === 2 ? rest[0] : null,
    field: rest[rest.length - 1],
  };
}

/** The name → reference map of an env.op file. */
export function parseEnvOp(text) {
  return parseEnvText(text, RAW);
}

/** The value of one reference in an `op item get --format json` object, or undefined. */
export function fieldValue(item, ref) {
  const fields = Array.isArray(item?.fields) ? item.fields : [];
  const match = fields.filter(
    f =>
      (f.label === ref.field || f.id === ref.field) &&
      (!ref.section ||
        f.section?.label === ref.section ||
        f.section?.id === ref.section),
  );
  if (match.length !== 1) return undefined;
  const v = match[0].value;
  return v === undefined || v === null || v === '' ? undefined : String(v);
}

/**
 * Compare one file with the vault.
 * fileValues: name → raw value. vault: name → value (the resolved env.op names).
 * → {differ, notInEnvOp, notInFile, vaultOnlyInFile}: sorted name lists, no values.
 */
export function compareFile(fileValues, vault, vaultOnly = VAULT_ONLY) {
  const only = new Set(vaultOnly);
  const out = {differ: [], notInEnvOp: [], notInFile: [], vaultOnlyInFile: []};
  for (const name of Object.keys(fileValues)) {
    if (only.has(name)) out.vaultOnlyInFile.push(name);
    else if (!(name in vault)) out.notInEnvOp.push(name);
    else if (vault[name] !== fileValues[name]) out.differ.push(name);
  }
  for (const name of Object.keys(vault)) {
    if (!only.has(name) && !(name in fileValues)) out.notInFile.push(name);
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}

/** True when a compareFile() result has no drift. */
export const clean = r =>
  !r.differ.length &&
  !r.notInEnvOp.length &&
  !r.notInFile.length &&
  !r.vaultOnlyInFile.length;

// A value that needs no quotes in `NAME=value` (the shell and parseEnvText agree).
const SAFE = /^[A-Za-z0-9_./:@%+,=~-]*$/;

/**
 * The text of an env file for `values` (name → value), in the order of `names`.
 * A value with other characters gets single quotes. A value with a `'` or a line
 * break cannot be written so: it throws, and the error names the setting only.
 */
export function renderEnvFile(values, names, header) {
  const lines = header ? [header] : [];
  for (const name of names) {
    if (!ENV_NAME.test(name)) throw new Error(`bad setting name ${name}`);
    const v = values[name];
    if (v === undefined) continue;
    if (/['\r\n]/.test(v)) {
      throw new Error(`${name}: the value has a quote or a line break`);
    }
    // The shell also expands a `~` after a `:` in an assignment: quote that.
    const bare = SAFE.test(v) && !v.slice(1).includes('~');
    lines.push(bare ? `${name}=${v}` : `${name}='${v}'`);
  }
  return lines.join('\n') + '\n';
}

function defaultOp(env) {
  if (env.QARIAH_OP) return env.QARIAH_OP;
  for (const dir of String(env.PATH || '').split(delimiter)) {
    if (dir && existsSync(join(dir, 'op-auto'))) return join(dir, 'op-auto');
  }
  return join(homedir(), '.claude', 'bin', 'op-auto');
}

/**
 * Resolve the env.op references through `op item get`, one call for each item.
 * → {vault: name → value, unresolved: [names], errors: [text]}.
 */
export function readVault(refs, {op, run = execFileSync} = {}) {
  const byItem = new Map();
  const unresolved = [];
  for (const [name, text] of Object.entries(refs)) {
    const ref = parseRef(text);
    if (!ref) {
      unresolved.push(name);
      continue;
    }
    const key = `${ref.vault}\u0000${ref.item}`;
    if (!byItem.has(key)) byItem.set(key, {ref, names: []});
    byItem.get(key).names.push([name, ref]);
  }
  const vault = {};
  const errors = [];
  for (const {ref, names} of byItem.values()) {
    let item;
    try {
      const out = run(
        op,
        ['item', 'get', ref.item, '--vault', ref.vault, '--format', 'json'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      item = JSON.parse(out);
    } catch (e) {
      // op's message names the item, never a value. Keep its first line only.
      const why = String(e.stderr || e.message || e)
        .split('\n')
        .find(Boolean);
      errors.push(`${ref.vault}/${ref.item}: ${why}`);
      for (const [name] of names) unresolved.push(name);
      continue;
    }
    for (const [name, r] of names) {
      const v = fieldValue(item, r);
      if (v === undefined) unresolved.push(name);
      else vault[name] = v;
    }
  }
  unresolved.sort();
  return {vault, unresolved, errors};
}

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) throw new Error(`unknown argument ${a}`);
    out[m[1]] = m[2] === undefined ? true : m[2];
  }
  const known = [
    'file',
    'env-op',
    'op',
    'json',
    'restore',
    'force',
    'vault-only',
  ];
  for (const k of Object.keys(out)) {
    if (!known.includes(k)) throw new Error(`unknown option --${k}`);
  }
  return out;
}

const tilde = p => {
  const home = homedir();
  return p.startsWith(home + '/') ? '~' + p.slice(home.length) : p;
};

export function main(argv = process.argv.slice(2), env = process.env) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`env-drift: ${e.message}`);
    return 2;
  }
  const envOpPath =
    args['env-op'] ||
    env.QARIAH_ENV_OP ||
    join(homedir(), '.config', 'qariah', 'env.op');
  let refs;
  try {
    refs = parseEnvOp(readFileSync(envOpPath, 'utf8'));
  } catch (e) {
    console.error(
      `env-drift: cannot read ${tilde(envOpPath)} (${e.code || e})`,
    );
    return 2;
  }
  const vaultOnly =
    typeof args['vault-only'] === 'string'
      ? args['vault-only'].split(',').filter(Boolean)
      : VAULT_ONLY;
  const op = args.op || defaultOp(env);
  const {vault, unresolved, errors} = readVault(refs, {op});
  for (const e of errors) console.error(`env-drift: 1Password: ${e}`);
  if (unresolved.length) {
    console.error(
      `env-drift: env.op names that the vault does not resolve: ${unresolved.join(
        ', ',
      )}`,
    );
    return 2;
  }

  if (args.restore) {
    const target = String(args.restore);
    if (existsSync(target) && !args.force) {
      console.error(
        `env-drift: ${tilde(target)} exists. Give --force to replace it.`,
      );
      return 2;
    }
    const only = new Set(vaultOnly);
    const names = Object.keys(refs).filter(n => !only.has(n));
    let text;
    try {
      text = renderEnvFile(
        vault,
        names,
        `# Written by scripts/env-drift.mjs --restore on ${new Date()
          .toISOString()
          .slice(0, 10)} from 1Password. Do not commit.`,
      );
    } catch (e) {
      console.error(`env-drift: ${e.message}`);
      return 2;
    }
    writeFileSync(target, text, {mode: 0o600});
    chmodSync(target, 0o600);
    const back = compareFile(
      parseEnvText(readFileSync(target, 'utf8'), RAW),
      vault,
      vaultOnly,
    );
    if (!clean(back)) {
      console.error(
        `env-drift: FAIL — ${tilde(target)} does not read back equal.`,
      );
      return 1;
    }
    console.log(
      `env-drift: PASS — wrote ${tilde(target)} (${
        names.length
      } names, mode 600) and read it back equal.`,
    );
    return 0;
  }

  const files = args.file ? [String(args.file)] : envLocalFiles();
  const results = [];
  for (const path of files) {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      if (args.file) {
        console.error(`env-drift: cannot read ${tilde(path)}`);
        return 2;
      }
      continue;
    }
    results.push({
      path: tilde(path),
      ...compareFile(parseEnvText(text, RAW), vault, vaultOnly),
    });
  }
  const ok = results.every(clean);
  const summary = {
    ok,
    vaultNames: Object.keys(vault).length,
    vaultOnly: vaultOnly.filter(n => n in vault),
    files: results,
  };
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return ok ? 0 : 1;
  }
  if (!results.length) {
    console.log(
      `env-drift: PASS — no .env.local to compare (${summary.vaultNames} names in the vault).`,
    );
    return 0;
  }
  if (ok) {
    console.log(
      `env-drift: PASS — ${results.length} file(s) match the vault (${summary.vaultNames} names, ${summary.vaultOnly.length} vault-only).`,
    );
    return 0;
  }
  console.log('env-drift: FAIL — the vault and .env.local differ.');
  const label = {
    differ: 'differ',
    notInEnvOp: 'not in env.op (op-auto run would not supply it)',
    notInFile: 'not in the file',
    vaultOnlyInFile: 'vault-only name in the file',
  };
  for (const r of results) {
    console.log(`  ${r.path}${clean(r) ? ': match' : ''}`);
    for (const k of Object.keys(label)) {
      if (r[k].length) console.log(`    ${label[k]}: ${r[k].join(', ')}`);
    }
  }
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = main();
}
