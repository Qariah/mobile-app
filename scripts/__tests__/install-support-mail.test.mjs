// @ai
// Tests of scripts/install-support-mail.sh and scripts/support-mail-launch.sh
// (the LaunchAgent of the support-mail collector). --no-load: no launchctl call.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPTS = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(SCRIPTS, '..');
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'support-mail-')));

function env(base, tasks) {
  return {
    ...process.env,
    HOME: join(base, 'home'),
    QARIAH_LAUNCH_AGENTS_DIR: join(base, 'agents'),
    QARIAH_SUPPORT_MAIL_STATE_DIR: join(base, 'state'),
    QARIAH_SUPPORT_MAIL_LOG: join(base, 'logs', 'support-mail.log'),
    QARIAH_TASKS_TREE: tasks,
  };
}

test('install-support-mail.sh: a valid plist from the task tree, idempotent, --uninstall', () => {
  const base = tmp();
  try {
    const tasks = join(base, 'tasks');
    mkdirSync(tasks, {recursive: true});
    const e = env(base, tasks);
    const sh = join(SCRIPTS, 'install-support-mail.sh');
    for (let i = 0; i < 2; i++) {
      const r = spawnSync('bash', [sh, '--no-load'], {
        encoding: 'utf8',
        env: e,
      });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
    const plist = join(base, 'agents', 'org.qariah.support-mail.plist');
    if (process.platform === 'darwin')
      assert.equal(spawnSync('plutil', ['-lint', plist]).status, 0);
    const text = readFileSync(plist, 'utf8');
    assert.match(text, /<key>StartInterval<\/key>\s*<integer>7200<\/integer>/);
    assert.match(
      text,
      new RegExp(`<string>${join(base, 'state', 'launch.sh')}</string>`),
    );
    assert.match(
      text,
      new RegExp(`<key>QARIAH_TASKS_TREE</key>\\s*<string>${tasks}</string>`),
    );
    assert.equal(/@[A-Z_]+@/.test(text), false, 'each field is filled');
    const u = spawnSync('bash', [sh, '--uninstall', '--no-load'], {
      encoding: 'utf8',
      env: e,
    });
    assert.equal(u.status, 0, u.stderr);
    assert.equal(existsSync(plist), false);
    assert.equal(existsSync(join(base, 'state', 'launch.sh')), false);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('install-support-mail.sh refuses a task tree in the main checkout', () => {
  const base = tmp();
  try {
    const common = execFileSync(
      'git',
      ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      {encoding: 'utf8'},
    ).trim();
    const r = spawnSync(
      'bash',
      [join(SCRIPTS, 'install-support-mail.sh'), '--no-load'],
      {encoding: 'utf8', env: env(base, join(dirname(common), 'scripts'))},
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /REFUSED/);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('support-mail-launch.sh runs the collector of the task tree, logs, and exits 0', () => {
  const base = tmp();
  try {
    const tasks = join(base, 'tasks');
    const e = env(base, tasks);
    const sh = join(SCRIPTS, 'support-mail-launch.sh');
    // No collector in the task tree yet: one line, exit 0.
    let r = spawnSync('bash', [sh], {encoding: 'utf8', env: e});
    assert.equal(r.status, 0);
    const log = e.QARIAH_SUPPORT_MAIL_LOG;
    assert.match(
      readFileSync(log, 'utf8'),
      /has no scripts\/support-mail-triage\.mjs yet/,
    );
    // A collector that fails: the launcher logs the exit and still exits 0.
    mkdirSync(join(tasks, 'scripts'), {recursive: true});
    writeFileSync(
      join(tasks, 'scripts', 'support-mail-triage.mjs'),
      "console.log('ran in', process.cwd()); process.exit(1);\n",
    );
    r = spawnSync('bash', [sh], {encoding: 'utf8', env: e});
    assert.equal(r.status, 0);
    const text = readFileSync(log, 'utf8');
    assert.match(text, new RegExp(`ran in ${tasks}`));
    assert.match(text, /the collector exited 1/);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});
