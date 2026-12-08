// @ai-generated
// scripts/env-drift.mjs: compares .env.local, env.op and the vault by name; prints
// no value; --restore writes a file that reads back equal.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  compareFile,
  fieldValue,
  parseRef,
  readVault,
  renderEnvFile,
} from '../env-drift.mjs';
import {parseEnvText} from '../lib/env.mjs';

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'env-drift.mjs',
);
const dir = mkdtempSync(join(tmpdir(), 'qariah-env-drift-'));
const put = (name, text, mode) => {
  const p = join(dir, name);
  writeFileSync(p, text, mode ? {mode} : undefined);
  return p;
};

test('parseRef reads 3- and 4-part references', () => {
  assert.deepEqual(parseRef('op://V a/item x/FIELD'), {
    vault: 'V a',
    item: 'item x',
    section: null,
    field: 'FIELD',
  });
  assert.deepEqual(parseRef('op://V/i/sec/f?attr=x'), {
    vault: 'V',
    item: 'i',
    section: 'sec',
    field: 'f',
  });
  assert.equal(parseRef('op://V/i'), null);
  assert.equal(parseRef('plain'), null);
});

test('fieldValue matches a label or an id, and refuses two matches', () => {
  const item = {
    fields: [
      {id: 'A', label: 'A', value: '1'},
      {id: 'credential', label: 'credential', value: 'tok'},
      {id: 'x1', label: 'DUP', value: 'a'},
      {id: 'x2', label: 'DUP', value: 'b'},
    ],
  };
  assert.equal(fieldValue(item, {field: 'A'}), '1');
  assert.equal(fieldValue(item, {field: 'credential'}), 'tok');
  assert.equal(fieldValue(item, {field: 'DUP'}), undefined);
  assert.equal(fieldValue(item, {field: 'NONE'}), undefined);
});

test('compareFile sorts each kind of drift, by name only', () => {
  const r = compareFile(
    {SAME: 'x', CHANGED: 'old', LOCAL_ONLY: 'l', DO_CLUSTER_TOKEN: 't'},
    {SAME: 'x', CHANGED: 'new', VAULT_ONLY_NEW: 'v', DO_AUTOMATION_TOKEN: 'd'},
  );
  assert.deepEqual(r, {
    differ: ['CHANGED'],
    notInEnvOp: ['LOCAL_ONLY'],
    notInFile: ['VAULT_ONLY_NEW'],
    vaultOnlyInFile: ['DO_CLUSTER_TOKEN'],
  });
});

test('renderEnvFile quotes when it must and refuses a quote or a line break', () => {
  const text = renderEnvFile(
    {A: 'plain-1.2/x:y@z', B: 'has space', C: '~/path', D: 'a:~/b'},
    ['A', 'B', 'C', 'D', 'MISSING'],
    '# header',
  );
  assert.equal(
    text,
    "# header\nA=plain-1.2/x:y@z\nB='has space'\nC=~/path\nD='a:~/b'\n",
  );
  assert.deepEqual(parseEnvText(text, {home: '~'}), {
    A: 'plain-1.2/x:y@z',
    B: 'has space',
    C: '~/path',
    D: 'a:~/b',
  });
  assert.throws(() => renderEnvFile({Q: "it's"}, ['Q']), /^Error: Q: /);
  assert.throws(() => renderEnvFile({N: 'a\nb'}, ['N']), /line break/);
});

test('readVault makes one call for each item and reports unresolved names', () => {
  const calls = [];
  const run = (_op, args) => {
    calls.push(args.slice(2, 5).join(' '));
    if (args[2] === 'broken') {
      const e = new Error('x');
      e.stderr = '[ERROR] item not found\n';
      throw e;
    }
    return JSON.stringify({
      fields: [
        {label: 'A', value: '1'},
        {label: 'B', value: '2'},
      ],
    });
  };
  const r = readVault(
    {
      A: 'op://V/item/A',
      B: 'op://V/item/B',
      C: 'op://V/item/C',
      D: 'op://V/broken/D',
      E: 'not-a-ref',
    },
    {op: 'fake', run},
  );
  assert.deepEqual(calls, ['item --vault V', 'broken --vault V']);
  assert.deepEqual(r.vault, {A: '1', B: '2'});
  assert.deepEqual(r.unresolved, ['C', 'D', 'E']);
  assert.deepEqual(r.errors, ['V/broken: [ERROR] item not found']);
});

// A fake `op` that serves one item from a JSON file.
const ITEM = {
  fields: [
    {id: 'notesPlain', label: 'notesPlain', value: ''},
    {label: 'TOKEN_A', value: 'secret-a-value'},
    {label: 'PATH_B', value: '~/keys/b.json'},
    {label: 'DO_AUTOMATION_TOKEN', value: 'secret-do-value'},
  ],
};
const itemFile = put('item.json', JSON.stringify(ITEM));
const fakeOp = put(
  'fake-op',
  `#!/usr/bin/env node\nprocess.stdout.write(require('fs').readFileSync(${JSON.stringify(
    itemFile,
  )}, 'utf8'));\n`,
  0o755,
);
const envOp = put(
  'env.op',
  [
    'TOKEN_A=op://Qariah Automation/qariah-v2 env/TOKEN_A',
    'PATH_B=op://Qariah Automation/qariah-v2 env/PATH_B',
    'DO_AUTOMATION_TOKEN=op://Qariah Automation/qariah-v2 env/DO_AUTOMATION_TOKEN',
  ].join('\n'),
);
const cli = (...args) =>
  spawnSync(
    process.execPath,
    [SCRIPT, `--env-op=${envOp}`, `--op=${fakeOp}`, ...args],
    {encoding: 'utf8', env: {PATH: process.env.PATH, HOME: process.env.HOME}},
  );

test('CLI: PASS when the file matches, with no value in the output', () => {
  const f = put('match.env', 'TOKEN_A=secret-a-value\nPATH_B=~/keys/b.json\n');
  const r = cli(`--file=${f}`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /^env-drift: PASS — 1 file\(s\) match the vault \(3 names, 1 vault-only\)\./,
  );
  assert.ok(!(r.stdout + r.stderr).includes('secret-'));
});

test('CLI: FAIL (exit 1) on drift, with names only', () => {
  const f = put(
    'drift.env',
    'TOKEN_A=secret-a-OLD\nEXTRA=secret-extra\nDO_AUTOMATION_TOKEN=secret-do-value\n',
  );
  const r = cli(`--file=${f}`);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /differ: TOKEN_A/);
  assert.match(
    r.stdout,
    /not in env\.op \(op-auto run would not supply it\): EXTRA/,
  );
  assert.match(r.stdout, /not in the file: PATH_B/);
  assert.match(r.stdout, /vault-only name in the file: DO_AUTOMATION_TOKEN/);
  assert.ok(!(r.stdout + r.stderr).includes('secret-'));
  const j = cli(`--file=${f}`, '--json');
  assert.equal(j.status, 1);
  assert.equal(JSON.parse(j.stdout).ok, false);
});

test('CLI --restore writes mode 600, reads back equal, and keeps an existing file', () => {
  const target = join(dir, 'restored.env');
  const r = cli(`--restore=${target}`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PASS — wrote .*restored\.env \(2 names, mode 600\)/);
  assert.equal(statSync(target).mode.toString(8).slice(-3), '600');
  const text = readFileSync(target, 'utf8');
  assert.deepEqual(parseEnvText(text, {home: '~'}), {
    TOKEN_A: 'secret-a-value',
    PATH_B: '~/keys/b.json',
  });
  assert.ok(!r.stdout.includes('secret-'));
  const again = cli(`--restore=${target}`);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /exists\. Give --force/);
  const forced = cli(`--restore=${target}`, '--force');
  assert.equal(forced.status, 0, forced.stderr);
  // The restored file passes the drift check.
  assert.equal(cli(`--file=${target}`).status, 0);
});

test('CLI: exit 2 on an unknown option or a missing env.op', () => {
  assert.equal(cli('--nope').status, 2);
  const r = spawnSync(
    process.execPath,
    [SCRIPT, `--env-op=${join(dir, 'none.op')}`, `--op=${fakeOp}`],
    {encoding: 'utf8'},
  );
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot read/);
});
