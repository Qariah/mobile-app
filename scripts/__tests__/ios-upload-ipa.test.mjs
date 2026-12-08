// @ai
//
// scripts/__tests__/ios-upload-ipa.test.mjs
// -----------------------------------------
// scripts/ios-upload-ipa.sh (owner, 2026-12-08, D4 A): the checks before the upload of an
// audited public-beta IPA. Only --dry-run and the refusals run here: no test uploads.
//
// Run:  node --test scripts/__tests__/ios-upload-ipa.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPT = fileURLToPath(new URL('../ios-upload-ipa.sh', import.meta.url));

function plist(id, name) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleDisplayName</key><string>${name}</string>
</dict></plist>`;
}

function fakeIpa(path, id = 'com.qariah.app', name = 'Qariah PB') {
  const src = `${path}.plist`;
  writeFileSync(src, plist(id, name));
  execFileSync('python3', [
    '-I',
    '-c',
    'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w")\nz.write(sys.argv[2],"Payload/Qariah.app/Info.plist")\nz.close()',
    path,
    src,
  ]);
}

function run(args, env = {}) {
  return spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {...process.env, ...env},
  });
}

test('ios-upload-ipa: usage errors exit 2', () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(['/x.ipa']).status, 2, 'no --public-beta');
  assert.equal(run(['--public-beta']).status, 2, 'no path');
  assert.equal(run(['--public-beta', 'rel.ipa']).status, 2, 'a relative path');
  assert.equal(run(['--public-beta', '/a.ipa', '/b.ipa']).status, 2);
  assert.equal(run(['--public-beta', '--prod', '/a.ipa']).status, 2);
});

test('ios-upload-ipa: the file must be a public-beta IPA under the releases directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ios-upload-ipa-'));
  try {
    const rel = join(dir, 'releases');
    const other = join(dir, 'other');
    mkdirSync(rel);
    mkdirSync(other);
    const env = {QARIAH_RELEASES_DIR: rel};
    const good = join(rel, 'qariah-3.2.6-5470-abcd123-public-beta.ipa');
    fakeIpa(good);
    const r = run(['--public-beta', good, '--dry-run'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[dry-run\] would run: xcrun altool/);
    // Missing file, a wrong name, a file outside the directory.
    assert.equal(
      run(
        ['--public-beta', join(rel, 'nope-public-beta.ipa'), '--dry-run'],
        env,
      ).status,
      1,
    );
    const beta = join(rel, 'qariah-3.2.6-5470-abcd123-beta.ipa');
    fakeIpa(beta);
    assert.match(
      run(['--public-beta', beta, '--dry-run'], env).stderr,
      /not a public-beta IPA/,
    );
    const outside = join(other, 'qariah-3.2.6-5470-abcd123-public-beta.ipa');
    fakeIpa(outside);
    assert.match(
      run(['--public-beta', outside, '--dry-run'], env).stderr,
      /is not under/,
    );
    // The identity check runs where plutil is there (macOS).
    const hasPlutil = spawnSync('sh', ['-c', 'command -v plutil']).status === 0;
    if (hasPlutil) {
      const wrong = join(rel, 'qariah-3.2.6-5471-abcd123-public-beta.ipa');
      fakeIpa(wrong, 'com.qariah.app.beta', 'Qariah Beta');
      assert.match(
        run(['--public-beta', wrong, '--dry-run'], env).stderr,
        /bundle id is com\.qariah\.app\.beta/,
      );
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
