// @ai-generated
// scripts/lib/sandbox.sh (#1643): the settings of a native build inside the Claude Code sandbox,
// and no change outside it.
// Run:  node --test scripts/__tests__/sandbox.test.mjs
import {after, test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(SCRIPTS, 'lib', 'sandbox.sh');
const dir = mkdtempSync(join(tmpdir(), 'qariah-sandbox-'));
after(() => rmSync(dir, {recursive: true}));

// Each run gets only PATH and HOME, so a setting of the caller cannot change a result.
function sh(code, env = {}) {
  const r = spawnSync(
    'bash',
    ['-euo', 'pipefail', '-c', `. "${LIB}"; ${code}`],
    {
      encoding: 'utf8',
      env: {PATH: process.env.PATH, HOME: dir, ...env},
    },
  );
  return {status: r.status, out: r.stdout.trim(), err: r.stderr};
}
const SHOW =
  'qariah_sandbox_setup >/dev/null; printf "%s|%s|%s|%s" "${XCODE_XCCONFIG_FILE:-}" "${NODE_USE_ENV_PROXY:-}" "${QARIAH_IOS_UPLOADER:-}" "${GRADLE_OPTS:-}"';
const PROXY = 'http://srt:pa%3Ass@localhost:54321';

test('with no sandbox, the setup changes nothing and prints nothing', () => {
  const r = sh(SHOW, {QARIAH_SANDBOX: '0', HTTPS_PROXY: PROXY});
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, '|||');
  assert.equal(sh('qariah_sandbox_setup', {QARIAH_SANDBOX: '0'}).out, '');
});

test('in the sandbox, the setup gives the overlay, the uploader and the proxy', () => {
  const r = sh(SHOW, {QARIAH_SANDBOX: '1', HTTPS_PROXY: PROXY});
  assert.equal(r.status, 0, r.err);
  const [xcconfig, node, uploader, gradle] = r.out.split('|');
  assert.match(
    readFileSync(xcconfig, 'utf8'),
    /^SWIFTC_DISABLE_SANDBOX = YES$/m,
  );
  assert.equal(node, '1');
  assert.equal(uploader, 'api');
  for (const s of ['http', 'https']) {
    assert.ok(gradle.includes(`-D${s}.proxyHost=localhost `), gradle);
    assert.ok(gradle.includes(`-D${s}.proxyPort=54321 `));
    assert.ok(gradle.includes(`-D${s}.proxyUser=srt `));
    assert.ok(gradle.includes(`-D${s}.proxyPassword=pa%3Ass `));
  }
});

test('a value of the caller wins, and a second call adds no second proxy', () => {
  const r = sh(`qariah_sandbox_setup >/dev/null; ${SHOW}`, {
    QARIAH_SANDBOX: '1',
    HTTPS_PROXY: PROXY,
    XCODE_XCCONFIG_FILE: '/mine.xcconfig',
    QARIAH_IOS_UPLOADER: 'altool',
    GRADLE_OPTS: '-Xmx1g',
  });
  const [xcconfig, , uploader, gradle] = r.out.split('|');
  assert.equal(xcconfig, '/mine.xcconfig');
  assert.equal(uploader, 'altool');
  assert.ok(gradle.startsWith('-Xmx1g -Dhttp.proxyHost='));
  assert.equal(gradle.split('https.proxyHost=').length, 2);
});

test('the setup never prints the proxy', () => {
  const r = sh('qariah_sandbox_setup', {
    QARIAH_SANDBOX: '1',
    HTTPS_PROXY: PROXY,
  });
  assert.match(r.out, /Sandbox:\s+on/);
  assert.ok(!/srt|54321|pa%3Ass/.test(r.out + r.err));
});

test('the proxy options: none without a proxy, no user without a password', () => {
  assert.equal(sh('qariah_java_proxy_options').out, '');
  const r = sh('qariah_java_proxy_options', {
    HTTPS_PROXY: 'http://127.0.0.1:8080/',
  });
  assert.match(
    r.out,
    /-Dhttps\.proxyHost=127\.0\.0\.1 -Dhttps\.proxyPort=8080 /,
  );
  assert.ok(!r.out.includes('proxyUser'));
});

function jdk(root, name, version) {
  const home = join(root, name, 'Contents', 'Home');
  mkdirSync(join(home, 'bin'), {recursive: true});
  writeFileSync(join(home, 'bin', 'java'), '#!/bin/sh\n');
  chmodSync(join(home, 'bin', 'java'), 0o755);
  writeFileSync(join(home, 'release'), `JAVA_VERSION="${version}"\n`);
  return home;
}

test('Java 21: a JAVA_HOME of Java 21 wins, another version does not count', () => {
  const root = join(dir, 'jvm');
  const j21 = jdk(root, 'temurin-21.jdk', '21.0.9');
  const j25 = jdk(root, 'temurin-25.jdk', '25.0.1');
  const own = jdk(join(dir, 'own'), 'x', '21.0.2');
  const env = {QARIAH_JVM_DIRS: `${join(dir, 'none')}:${root}`};
  assert.equal(sh('qariah_java_21', {...env, JAVA_HOME: own}).out, own);
  assert.equal(sh('qariah_java_21', {...env, JAVA_HOME: j25}).out, j21);
  assert.equal(sh('qariah_java_21', env).out, j21);
  const none = sh('qariah_java_21 || echo none', {
    QARIAH_JVM_DIRS: join(dir, 'none'),
    JAVA_HOME: j25,
  });
  assert.equal(none.out, 'none');
});

test(
  'the test of an outer sandbox is right on macOS',
  {skip: !existsSync('/usr/bin/sandbox-exec')},
  () => {
    const code = `. "${LIB}"; qariah_in_sandbox && echo in || echo out`;
    const env = {PATH: process.env.PATH, HOME: dir};
    // macOS lets a sandbox start inside one that denies nothing, so deny one thing.
    const OUTER = '(version 1)(allow default)(deny network*)';
    const inside = spawnSync(
      '/usr/bin/sandbox-exec',
      ['-p', OUTER, 'bash', '-c', code],
      {encoding: 'utf8', env},
    );
    // When this test itself runs in a sandbox, sandbox-exec cannot start.
    if (inside.status === 0) {
      assert.equal(inside.stdout.trim(), 'in');
      assert.equal(sh('qariah_in_sandbox && echo in || echo out').out, 'out');
    } else {
      assert.equal(sh('qariah_in_sandbox && echo in || echo out').out, 'in');
    }
  },
);

test('an iPhone command stops in the sandbox with the reason, and only there', () => {
  for (const f of ['iphone.sh', 'iphone-device-test.sh', 'iphone/wda.sh']) {
    const r = spawnSync('bash', [join(SCRIPTS, f), 'status'], {
      encoding: 'utf8',
      env: {PATH: process.env.PATH, HOME: dir, QARIAH_SANDBOX: '1'},
    });
    assert.equal(r.status, 2, f);
    assert.match(r.stderr, /no pipe \(\|\), no redirection/, f);
  }
  const out = sh('qariah_iphone_needs_no_sandbox && echo on', {
    QARIAH_SANDBOX: '0',
  });
  assert.equal(out.out, 'on');
});

test('each session starts the adb server from a hook, which says nothing and never fails', () => {
  const root = join(SCRIPTS, '..');
  const hook = join(root, '.claude/hooks/qariah-adb-server.sh');
  const settings = JSON.parse(
    readFileSync(join(root, '.claude/settings.json'), 'utf8'),
  );
  assert.match(
    JSON.stringify(settings.hooks.SessionStart),
    /hooks\/qariah-adb-server\.sh/,
  );
  const bin = join(dir, 'adb-bin');
  mkdirSync(bin, {recursive: true});
  const log = join(bin, 'log');
  writeFileSync(
    join(bin, 'adb'),
    `#!/bin/bash\necho "$@" >> "${log}"\necho noise\nexit 1\n`,
    {mode: 0o755},
  );
  const run = path =>
    spawnSync('/bin/bash', [hook], {
      encoding: 'utf8',
      env: {PATH: path, HOME: dir},
    });
  const on = run(`${bin}:/usr/bin:/bin`);
  assert.deepEqual([on.status, on.stdout, on.stderr], [0, '', '']);
  assert.equal(readFileSync(log, 'utf8'), 'start-server\n');
  const none = run('/usr/bin:/bin');
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, '', '']);
});

test('the build scripts use it, and the Expo patch looks for the sandbox itself', () => {
  for (const f of [
    'android-archive.sh',
    'qariah-ios-archive.sh',
    'ios-upload-ipa.sh',
  ]) {
    const text = readFileSync(join(SCRIPTS, f), 'utf8');
    assert.match(text, /lib\/sandbox\.sh"\n/, f);
    assert.match(text, /^qariah_sandbox_setup$/m, f);
  }
  const patches = join(SCRIPTS, '..', 'patches');
  const name = readdirSync(patches).find(p =>
    p.startsWith('expo-modules-jsi+'),
  );
  assert.ok(name, 'the expo-modules-jsi patch is there');
  const patch = readFileSync(join(patches, name), 'utf8');
  assert.match(patch, /IDEPackageSupportDisableManifestSandbox=YES/);
  assert.match(patch, /sandbox-exec -p/);
});
