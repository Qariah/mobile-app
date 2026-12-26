// @ai
//
// The Play version code of the internal and the public-beta AAB (#1763). Two public betas
// (5686, 6297) stopped at the Play upload, because the nightly internal AAB of the same commit
// had taken the version code.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {Buffer} from 'node:buffer';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  internalVersionCode,
  isInternalCodeOf,
  listPlayBundles,
  manifestVersionCode,
  playCodeRefusal,
  playCodeState,
} from '../lib/play-version-code.mjs';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

test('the internal AAB of a qariah-main head takes the next code; a branch tip keeps its own', () => {
  assert.equal(internalVersionCode({build: '6331', onMain: true}), 6332);
  assert.equal(internalVersionCode({build: 6331, onMain: false}), 6331);
  assert.throws(() => internalVersionCode({build: '', onMain: true}));
});

test('no two uploads of the train pattern get one code', () => {
  // A night ships the head 6331, then a train branch tip 6340 with an upstream sync. The
  // train PR merges as 6341, and the next night ships that head.
  const codes = [
    internalVersionCode({build: 6331, onMain: true}),
    6331, // the public beta of the head
    internalVersionCode({build: 6340, onMain: false}),
    6341, // the public beta of the merge
    internalVersionCode({build: 6341, onMain: true}),
    // A PR with one commit and its merge commit is the smallest step of qariah-main.
    6343,
    internalVersionCode({build: 6343, onMain: true}),
  ];
  assert.equal(new Set(codes).size, codes.length);
});

test('isInternalCodeOf pairs a code with the build before it', () => {
  assert.equal(isInternalCodeOf('6332', ['6331']), true);
  assert.equal(isInternalCodeOf('6331', ['6331', '6297']), false);
  assert.equal(isInternalCodeOf(6332, undefined), false);
});

test('a code is free, the same file, or taken', () => {
  const bundles = [
    {versionCode: 6331, sha256: A},
    {versionCode: 5534, sha256: B},
  ];
  assert.equal(playCodeState({versionCode: 6333, bundles}).state, 'free');
  assert.equal(
    playCodeState({versionCode: '5534', sha256: B.toUpperCase(), bundles})
      .state,
    'same',
  );
  assert.equal(
    playCodeState({versionCode: 6331, sha256: B, bundles}).state,
    'taken',
  );
  // With no sha256 there is no proof that it is the same file.
  assert.equal(playCodeState({versionCode: 6331, bundles}).state, 'taken');
  assert.equal(playCodeRefusal({versionCode: 6333, bundles}), null);
  assert.match(
    playCodeRefusal({versionCode: 6331, sha256: B, bundles}),
    /version code 6331 with another file/,
  );
});

// A protobuf length-delimited field.
const pb = (field, ...parts) => {
  const body = Buffer.concat(
    parts.map(p => (Buffer.isBuffer(p) ? p : Buffer.from(p))),
  );
  const head = [field * 8 + 2];
  let n = body.length;
  while (n > 127) {
    head.push((n % 128) + 128);
    n = Math.floor(n / 128);
  }
  head.push(n);
  return Buffer.concat([Buffer.from(head), body]);
};
const attribute = (name, value) =>
  pb(4, pb(1, 'http://ns'), pb(2, name), pb(3, value), Buffer.from([0x28, 5]));

test('the version code comes from the protobuf manifest of the AAB', () => {
  const manifest = (...attributes) =>
    pb(
      1,
      pb(1, pb(1, 'android')),
      pb(3, 'manifest'),
      ...attributes,
      // A child element with its own versionCode does not count.
      pb(5, pb(1, pb(3, 'child'), attribute('versionCode', '9'))),
    );
  assert.equal(
    manifestVersionCode(
      manifest(
        attribute('package', 'x'.repeat(300)),
        attribute('versionCode', '6331'),
      ),
    ),
    6331,
  );
  assert.throws(
    () => manifestVersionCode(manifest(attribute('versionName', '3.2.5'))),
    /no versionCode/,
  );
  assert.throws(() => manifestVersionCode(Buffer.from('not a manifest')));
});

test('listPlayBundles reads the list, and always deletes its edit', async () => {
  const calls = [];
  const fetchFn =
    bad =>
    async (url, {method}) => {
      calls.push(`${method} ${url.split('/applications/')[1]}`);
      if (method === 'GET' && bad) return {ok: false, status: 500};
      const json =
        method === 'POST'
          ? {id: 'e1'}
          : {bundles: [{versionCode: 6331, sha1: 'x', sha256: A}]};
      return {ok: true, json: async () => json};
    };
  assert.deepEqual(
    await listPlayBundles({fetchFn: fetchFn(false), token: 't'}),
    [{versionCode: 6331, sha256: A}],
  );
  await assert.rejects(
    listPlayBundles({fetchFn: fetchFn(true), token: 't'}),
    /Play 500 on GET bundles/,
  );
  const one = [
    'POST com.qariah.app/edits',
    'GET com.qariah.app/edits/e1/bundles',
    'DELETE com.qariah.app/edits/e1',
  ];
  assert.deepEqual(calls, [...one, ...one]);
});

test('the command `internal` reads the place of HEAD on qariah-main', () => {
  const repo = mkdtempSync(join(tmpdir(), 'play-code-'));
  const env = {...process.env};
  delete env.BUILD_NUMBER;
  // A hook of an outer git command sets these, and git would then use the wrong repository.
  for (const k of Object.keys(env)) if (/^GIT_/.test(k)) delete env[k];
  const git = (...a) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a],
      {encoding: 'utf8', env},
    ).trim();
  const run = (script, ...a) =>
    execFileSync('node', [join(repo, 'scripts', script), ...a], {
      encoding: 'utf8',
      env,
    });
  const internal = () => Number(run('play-version-code.mjs', 'internal'));
  const build = () =>
    Number(JSON.parse(run('generate-version.js', '--json-only')).buildNumber);
  try {
    mkdirSync(join(repo, 'scripts', 'lib'), {recursive: true});
    for (const f of [
      'generate-version.js',
      'play-version-code.mjs',
      'lib/play-version-code.mjs',
      'lib/release-artifacts.mjs',
      'lib/app-ids.mjs',
    ])
      cpSync(join(SCRIPTS, f), join(repo, 'scripts', f));
    // app-ids.mjs reads the package name from the branding file.
    cpSync(join(SCRIPTS, '..', 'config'), join(repo, 'config'), {
      recursive: true,
    });
    writeFileSync(join(repo, 'package.json'), '{"version":"3.2.5"}');
    git('init', '-q', '-b', 'train/x');
    git('add', '.');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');
    git('update-ref', 'refs/remotes/origin/qariah-main', 'HEAD');
    // The train tree at the head of qariah-main.
    assert.equal(internal(), build() + 1);
    // The train branch after a merge of its own.
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'two');
    assert.equal(internal(), build());
  } finally {
    rmSync(repo, {recursive: true, force: true});
  }
});
