// @ai-generated
// scripts/android-evidence-install.sh (#832, #1498): a change-set step of the
// train writes its own install file and never the plain file of the head.
// A fake `adb` on PATH stands in for the device.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'android-evidence-install.sh',
);

function setup(versionCode) {
  const root = mkdtempSync(join(tmpdir(), 'evidence-install-'));
  const bin = join(root, 'bin');
  const dir = join(root, 'evidence');
  spawnSync('mkdir', ['-p', bin, dir]);
  const adb = join(bin, 'adb');
  writeFileSync(
    adb,
    `#!/usr/bin/env bash
case "$*" in
  *dumpsys*) echo "    versionCode=${versionCode} minSdk=24 targetSdk=36"; echo "    versionName=3.2.5" ;;
  *getprop*) echo "SM-A107F" ;;
esac
`,
  );
  chmodSync(adb, 0o755);
  return {root, bin, dir};
}

function run({bin, dir}, ...extra) {
  return spawnSync(
    'bash',
    [SCRIPT, '--serial=R9AR20A7FPJ', '--device=a10s', `--dir=${dir}`, ...extra],
    {
      encoding: 'utf8',
      env: {...process.env, PATH: `${bin}:${process.env.PATH}`},
    },
  );
}

test('the head step writes the plain install file', t => {
  const env = setup(5368);
  t.after(() => rmSync(env.root, {recursive: true, force: true}));
  const r = run(env);
  assert.equal(r.status, 0, r.stderr);
  const plain = readFileSync(join(env.dir, 'android-a10s-install.txt'), 'utf8');
  assert.match(plain, /versionCode=5368/);
});

test('a change-set step writes only its cs<N> file and keeps the head file', t => {
  const env = setup(5373);
  t.after(() => rmSync(env.root, {recursive: true, force: true}));
  const plainPath = join(env.dir, 'android-a10s-install.txt');
  const head =
    'serial: R9AR20A7FPJ\n    versionCode=5368 minSdk=24 targetSdk=36\n';
  writeFileSync(plainPath, head);
  const r = run(env, '--change-set=1210');
  assert.equal(r.status, 0, r.stderr);
  // The proof of the head build stays as it was (audit 5461 F1).
  assert.equal(readFileSync(plainPath, 'utf8'), head);
  const cs = readFileSync(
    join(env.dir, 'android-a10s-cs1210-install.txt'),
    'utf8',
  );
  assert.match(cs, /versionCode=5373/);
});

test('a change-set step with no head file does not make one', t => {
  const env = setup(5373);
  t.after(() => rmSync(env.root, {recursive: true, force: true}));
  assert.equal(run(env, '--change-set=1210').status, 0);
  assert.equal(existsSync(join(env.dir, 'android-a10s-install.txt')), false);
});

test('a change set that is not a number is a usage error', t => {
  const env = setup(5373);
  t.after(() => rmSync(env.root, {recursive: true, force: true}));
  const r = run(env, '--change-set=cs1210');
  assert.equal(r.status, 2);
  assert.equal(existsSync(join(env.dir, 'android-a10s-install.txt')), false);
});
