// @ai-generated
// scripts/lib/env.mjs + scripts/lib/env.sh: a set value wins, else the first file;
// the shell twin reads the same lines as the JS loader, and neither runs the file.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  envLocalFiles,
  loadEnv,
  missingEnv,
  parseEnvText,
  readEnvText,
  requireEnv,
} from '../lib/env.mjs';

const ENV_SH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'lib',
  'env.sh',
);
const dir = mkdtempSync(join(tmpdir(), 'qariah-env-'));
const file = (name, text) => {
  const p = join(dir, name);
  writeFileSync(p, text);
  return p;
};

const FIXTURE = [
  '# a comment',
  'PLAIN=abc123',
  'export EXPORTED=yes',
  "SINGLE='quoted value'",
  'DOUBLE="dq value"',
  'COMMENTED=val # a note',
  'HASHED=a#b',
  'SPACED = around',
  'TILDE=~/keys/x.json',
  "QTILDE='~/not/expanded'",
  'TWICE=first',
  'TWICE=second',
  'EMPTIED=gone',
  'EMPTIED=',
  'CRLF=dos\r',
  'URL=https://h.example/p?q=1&r=2',
  'not a setting line',
  'LAST=no-newline',
].join('\n');

test('parseEnvText reads the forms that the shell reads', () => {
  const v = parseEnvText(FIXTURE, {home: '/h'});
  assert.deepEqual(v, {
    PLAIN: 'abc123',
    EXPORTED: 'yes',
    SINGLE: 'quoted value',
    DOUBLE: 'dq value',
    COMMENTED: 'val',
    HASHED: 'a#b',
    SPACED: 'around',
    TILDE: '/h/keys/x.json',
    QTILDE: '~/not/expanded',
    TWICE: 'second',
    CRLF: 'dos',
    URL: 'https://h.example/p?q=1&r=2',
    LAST: 'no-newline',
  });
  assert.deepEqual(readEnvText(FIXTURE, ['PLAIN', 'NOPE'], {home: '/h'}), {
    PLAIN: 'abc123',
  });
});

test('loadEnv: a set value wins, an empty value is filled, the first file wins', () => {
  const a = file('a.env', 'ONE=from-a\nTWO=from-a\n');
  const b = file('b.env', 'TWO=from-b\nTHREE=from-b\nFOUR=from-b\n');
  const env = {ONE: 'from-env', FOUR: ''};
  const r = loadEnv({env, files: [a, join(dir, 'missing.env'), b]});
  assert.deepEqual(env, {
    ONE: 'from-env',
    TWO: 'from-a',
    THREE: 'from-b',
    FOUR: 'from-b',
  });
  assert.deepEqual(r.set, ['TWO', 'THREE', 'FOUR']);
  assert.deepEqual(r.kept, ['ONE']);
  assert.deepEqual(
    r.files.map(f => f.read),
    [true, false, true],
  );
  // The report holds names and paths only.
  assert.ok(!JSON.stringify(r).includes('from-'));
});

test('loadEnv with names fills only those names', () => {
  const a = file('names.env', 'A=1\nB=2\nC=3\n');
  const env = {};
  loadEnv({env, files: [a], names: ['A', 'C']});
  assert.deepEqual(env, {A: '1', C: '3'});
});

test('requireEnv names the missing settings, never a value', () => {
  const a = file('req.env', 'SECRET_ONE=s3cr3t\n');
  const env = {};
  assert.throws(
    () => requireEnv(['SECRET_ONE', 'SECRET_TWO'], {env, files: [a]}),
    e => {
      assert.deepEqual(e.missing, ['SECRET_TWO']);
      assert.match(
        e.message,
        /Missing SECRET_TWO\. Looked in: the environment, /,
      );
      assert.ok(!e.message.includes('s3cr3t'));
      return true;
    },
  );
  assert.deepEqual(missingEnv(['SECRET_ONE', 'X'], env), ['X']);
});

test('envLocalFiles: QARIAH_ENV_FILES replaces the list; empty means no file', () => {
  assert.deepEqual(envLocalFiles(dir, {env: {QARIAH_ENV_FILES: '/a:/b'}}), [
    '/a',
    '/b',
  ]);
  assert.deepEqual(envLocalFiles(dir, {env: {QARIAH_ENV_FILES: ''}}), []);
  // The default: this checkout first; each path ends in .env.local.
  const files = envLocalFiles(undefined, {env: {}});
  assert.ok(files.length >= 1 && files.every(f => f.endsWith('/.env.local')));
});

// Run bash (the macOS /bin/bash is 3.2) with only the given environment.
function sh(script, env = {}) {
  return spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: {PATH: process.env.PATH, HOME: '/h', ...env},
  });
}

test('env.sh reads the same values as env.mjs', () => {
  const f = file('parity.env', FIXTURE);
  const out = sh(
    `set -euo pipefail; . "${ENV_SH}"; qariah_load_env; for n in $QARIAH_ENV_SET; do printf '%s=%s\\n' "$n" "\${!n}"; done`,
    {QARIAH_ENV_FILES: f},
  );
  assert.equal(out.status, 0, out.stderr);
  const shell = Object.fromEntries(
    out.stdout
      .trim()
      .split('\n')
      .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  assert.deepEqual(shell, parseEnvText(FIXTURE, {home: '/h'}));
});

test('env.sh: a set value wins, the first file wins, names filter', () => {
  const a = file('sh-a.env', 'ONE=from-a\nTWO=from-a\n');
  const b = file('sh-b.env', 'TWO=from-b\nTHREE=from-b\n');
  const out = sh(
    `set -eu; . "${ENV_SH}"; qariah_load_env; echo "$ONE $TWO $THREE"; echo "$QARIAH_ENV_SET"`,
    {QARIAH_ENV_FILES: `${a}:${join(dir, 'missing.env')}:${b}`, ONE: 'env'},
  );
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.stdout.trim().split('\n'), [
    'env from-a from-b',
    'TWO THREE',
  ]);
  const only = sh(
    `set -eu; . "${ENV_SH}"; qariah_load_env TWO; echo "\${ONE:-unset} $TWO"`,
    {QARIAH_ENV_FILES: a},
  );
  assert.equal(only.stdout.trim(), 'unset from-a');
});

test('env.sh never runs the file', () => {
  const marker = join(dir, 'ran');
  const f = file(
    'evil.env',
    `X=$(touch ${marker})\nY=\`touch ${marker}\`\ntouch ${marker}\n`,
  );
  const out = sh(`set -eu; . "${ENV_SH}"; qariah_load_env; echo "$X"`, {
    QARIAH_ENV_FILES: f,
  });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), `$(touch ${marker})`);
  assert.equal(existsSync(marker), false);
});

test('env.sh qariah_require_env: exit 1 with names, never a value', () => {
  const f = file('sh-req.env', 'HAVE=s3cr3t\n');
  const out = sh(
    `set -u; . "${ENV_SH}"; qariah_require_env HAVE NEED_ONE NEED_TWO; echo "rc=$?"`,
    {QARIAH_ENV_FILES: f},
  );
  assert.equal(out.stdout.trim(), 'rc=1');
  assert.match(
    out.stderr,
    /^Missing NEED_ONE, NEED_TWO\. Looked in: the environment, /,
  );
  assert.ok(!out.stderr.includes('s3cr3t'));
  const ok = sh(`set -eu; . "${ENV_SH}"; qariah_require_env HAVE; echo ok`, {
    QARIAH_ENV_FILES: f,
  });
  assert.equal(ok.stdout.trim(), 'ok');
});

test('env.sh with no file is a no-op under set -euo pipefail', () => {
  const out = sh(
    `set -euo pipefail; . "${ENV_SH}"; qariah_load_env; echo "[$QARIAH_ENV_SET][$QARIAH_ENV_READ]"`,
    {QARIAH_ENV_FILES: ''},
  );
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), '[][]');
});

test('env.sh default list matches env.mjs envLocalFiles()', () => {
  const out = execFileSync('bash', ['-c', `. "${ENV_SH}"; qariah_env_files`], {
    encoding: 'utf8',
    env: {PATH: process.env.PATH, HOME: process.env.HOME},
  });
  assert.deepEqual(out.trim().split('\n'), envLocalFiles(undefined, {env: {}}));
});

// A fake `op`: `run [--no-masking] --env-file=F -- cmd…` sets each NAME in F to
// `vault-<field>` (`~/k/<field>` for a field that starts with TILDE), then runs cmd.
// FAKE_OP_FAIL=1 makes it fail before it runs cmd, as `op` does with no network.
const fakeOp = file(
  'fake-op',
  [
    '#!/bin/bash',
    '[ "${FAKE_OP_FAIL:-}" = 1 ] && { echo "[ERROR] fake failure" >&2; exit 1; }',
    '[ "$1" = run ] || exit 9',
    'shift',
    'while [ "$1" != "--" ]; do case "$1" in --env-file=*) f="${1#--env-file=}" ;; esac; shift; done',
    'shift',
    'while IFS= read -r l || [ -n "$l" ]; do',
    '  case "$l" in *=op://*) ;; *) continue ;; esac',
    '  n="${l%%=*}"; field="${l##*/}"',
    '  case "$field" in TILDE*) export "$n=~/k/$field" ;; *) export "$n=vault-$field" ;; esac',
    'done <"$f"',
    'exec "$@"',
  ].join('\n'),
);
execFileSync('chmod', ['755', fakeOp]);
const envOp = file(
  'env.op',
  [
    '# the map',
    'ONE=op://V/item/ONE',
    'TWO=op://V/item/TWO',
    'PATH_KEY=op://V/item/TILDE_KEY',
  ].join('\n'),
);
const vault = (script, env = {}) =>
  sh(`set -euo pipefail; . "${ENV_SH}"; ${script}`, {
    QARIAH_OP: fakeOp,
    QARIAH_ENV_OP: envOp,
    QARIAH_ENV_FILES: '',
    ...env,
  });

test('qariah_vault_load fills the names in the map; a set value wins', () => {
  const out = vault(
    'rc=0; qariah_vault_load || rc=$?; set=$(printf "%s\\n" $QARIAH_VAULT_SET | sort | xargs); echo "rc=$rc|$ONE|$TWO|$PATH_KEY|$set|${OTHER:-unset}"',
    {TWO: 'from-env'},
  );
  assert.equal(out.status, 0, out.stderr);
  assert.equal(
    out.stdout.trim(),
    'rc=0|vault-ONE|from-env|/h/k/TILDE_KEY|ONE PATH_KEY|unset',
  );
});

test('qariah_vault_load, then qariah_load_env: the file fills only the rest', () => {
  const f = file('after-vault.env', 'ONE=from-file\nTHREE=from-file\n');
  const out = vault(
    'qariah_vault_load; qariah_load_env; echo "$ONE|$THREE|$QARIAH_ENV_SET"',
    {QARIAH_ENV_FILES: f},
  );
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), 'vault-ONE|from-file|THREE');
});

test('qariah_vault_load returns 2 and sets nothing when the CLI fails', () => {
  const out = vault(
    'rc=0; qariah_vault_load || rc=$?; echo "rc=$rc|${ONE:-unset}|[$QARIAH_VAULT_SET]"',
    {FAKE_OP_FAIL: '1'},
  );
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), 'rc=2|unset|[]');
});

test('qariah_vault_load returns 1 with no map, no CLI, or QARIAH_VAULT=0', () => {
  const probe =
    'rc=0; qariah_vault_load || rc=$?; echo "rc=$rc|${ONE:-unset}"';
  for (const env of [
    {QARIAH_ENV_OP: join(dir, 'no-such.op')},
    {QARIAH_OP: join(dir, 'no-such-op')},
    {QARIAH_VAULT: '0'},
  ]) {
    const out = vault(probe, env);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout.trim(), 'rc=1|unset', JSON.stringify(env));
  }
});
