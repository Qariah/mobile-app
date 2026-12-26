// @ai
// The Maestro flow runner with a time limit for each flow (thread retro 2026-12-13, lesson 12):
// scripts/maestro-flows.mjs and scripts/lib/maestro-flows.mjs. A fake `maestro` command
// (QARIAH_MAESTRO_BIN) prints step lines and then exits, fails or hangs. No device runs.

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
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
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  expandTargets,
  flowStepCount,
  flowTags,
  flowVerdict,
  runExit,
  stepResults,
} from '../lib/maestro-flows.mjs';
import {parseArgs} from '../maestro-flows.mjs';

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'maestro-flows.mjs',
);

// The end of the hung run of 2026-12-05 (train-2026-12-05/android-a10s-cs1210-replay.log), cut.
const HUNG_2026_12_05 = `Running on R9AR20A7FPJ
 > Flow clear-cache-replay
Launch app "com.qariah.app" with clear state... COMPLETED
Run ../../../subflows/clear-cache-android.yaml...
  Tap on ".*Settings"... COMPLETED
Run ../../../subflows/clear-cache-android.yaml... COMPLETED
Assert that id: mini-player-bar is not visible... COMPLETED
Run ../../../subflows/play-al-mulk.yaml...
  Run flow when "NOT NOW" is visible...
  Run flow when "NOT NOW" is visible... SKIPPED
  Tap on ".*Listen"... COMPLETED
Run ../../../subflows/play-al-mulk.yaml... COMPLETED
Exception in thread "main" java.nio.file.NoSuchFileException: ~/Library/Logs/maestro/2026-12-05_162022_37912
	at maestro.debuglog.DebugLogStore.finalizeRun(DebugLogStore.kt:92)
`;

test('stepResults counts the top-level status lines only', () => {
  assert.deepEqual(stepResults(HUNG_2026_12_05), {
    done: 4,
    failed: 0,
    last: 'Run ../../../subflows/play-al-mulk.yaml... COMPLETED',
  });
  const failed = stepResults(
    'Launch app "com.qariah.app"... COMPLETED\n  Tap on ".*Listen"... FAILED\nRun x.yaml... FAILED\n',
  );
  assert.equal(failed.done, 1);
  assert.equal(failed.failed, 1);
  // ANSI colours and an optional step (WARNED) count.
  assert.equal(
    stepResults(
      '\u001b[32mTap on "A"... COMPLETED\u001b[0m\nTap on "B"... WARNED',
    ).done,
    2,
  );
  assert.equal(stepResults('').done, 0);
});

test('flowStepCount counts the top-level commands and the hooks', () => {
  assert.equal(
    flowStepCount(
      'appId: a\n---\n- launchApp\n- tapOn: "x"\n- runFlow: s.yaml\n',
    ),
    3,
  );
  assert.equal(
    flowStepCount(
      'appId: a\nonFlowStart:\n  - launchApp\nonFlowComplete:\n  - stopApp\n---\n- tapOn: "x"\n',
    ),
    3,
  );
  assert.deepEqual(flowTags('appId: a\ntags:\n  - smoke\n---\n- launchApp\n'), [
    'smoke',
  ]);
  assert.deepEqual(flowTags('- launchApp\n'), []);
});

test('flowVerdict: a hang after every step is a PASS; a hang before the end stays a FAIL', () => {
  const hung = flowVerdict({
    exit: 143,
    timedOut: true,
    output: HUNG_2026_12_05,
    total: 4,
    minutes: 15,
  });
  assert.equal(hung.status, 'PASS');
  assert.equal(hung.hungAfterSteps, true);
  assert.deepEqual(hung.steps, {done: 4, total: 4});
  assert.match(
    hung.note,
    /passed all 4 steps, then hung; stopped at the 15-minute limit/,
  );
  // The same output, but the flow has 8 steps: it hung before the end.
  const mid = flowVerdict({
    exit: 143,
    timedOut: true,
    output: HUNG_2026_12_05,
    total: 8,
    minutes: 15,
  });
  assert.equal(mid.status, 'FAIL');
  assert.match(
    mid.note,
    /after 4 of 8 steps \(last: Run .*play-al-mulk.yaml\.\.\. COMPLETED\)/,
  );
  // A FAILED step is a FAIL, also with every other step done.
  assert.equal(
    flowVerdict({
      exit: 143,
      timedOut: true,
      output: 'A... COMPLETED\nB... COMPLETED\nC... FAILED\n',
      total: 2,
      minutes: 15,
    }).status,
    'FAIL',
  );
  // A flow whose steps cannot be counted (total 0) is a FAIL at the limit.
  assert.equal(
    flowVerdict({
      exit: 143,
      timedOut: true,
      output: 'A... COMPLETED',
      total: 0,
      minutes: 15,
    }).status,
    'FAIL',
  );
  // With no time limit, the exit code decides; the note says when every step passed.
  assert.equal(
    flowVerdict({exit: 0, timedOut: false, output: '', total: 3, minutes: 15})
      .status,
    'PASS',
  );
  const crash = flowVerdict({
    exit: 1,
    timedOut: false,
    output: HUNG_2026_12_05,
    total: 4,
    minutes: 15,
  });
  assert.equal(crash.status, 'FAIL');
  assert.match(crash.note, /all 4 steps passed, then Maestro exited 1/);
  assert.equal(runExit([{status: 'PASS'}, {status: 'PASS'}]), 0);
  assert.equal(runExit([{status: 'PASS'}, {status: 'FAIL'}]), 1);
});

test('parseArgs reads the options and passes the rest to maestro test', () => {
  assert.deepEqual(
    parseArgs([
      '--device=R9AR20A7FPJ',
      '--minutes=0.5',
      '--exclude-tags=android-only,slow',
      'flows/smoke',
      '--',
      '-e',
      'KEY=VALUE',
    ]),
    {
      targets: ['flows/smoke'],
      extra: ['-e', 'KEY=VALUE'],
      excludeTags: ['android-only', 'slow'],
      includeTags: [],
      device: 'R9AR20A7FPJ',
      minutes: 0.5,
    },
  );
  assert.throws(() => parseArgs(['--nope']), /unknown option --nope/);
});

// ---------------------------------------------------------------------------
// The runner with a fake `maestro`.

// It writes its arguments to $FAKE_ARGS_LOG. The flow name says what it does.
const FAKE = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ARGS_LOG"
flow="\${@: -1}"
name="$(basename "$flow" .yaml)"
echo "Running on device"
echo " > Flow $name"
steps() { for i in $(seq 1 "$1"); do echo "Tap on \\"step $i\\"... COMPLETED"; echo "  Run flow when \\"Allow\\" is visible... SKIPPED"; done; }
case "$name" in
  *pass) steps 3; exit 0 ;;
  *hang-after) steps 3; echo 'Exception in thread "main" java.nio.file.NoSuchFileException: /logs/maestro/x' >&2; sleep 41.3; exit 0 ;;
  *hang-mid) steps 1; echo 'Tap on "Listen"...'; sleep 41.3; exit 0 ;;
  *fail) steps 1; echo 'Tap on "Listen"... FAILED'; echo 'Element not found: Text matching regex: .*Listen'; exit 1 ;;
  *stubborn) steps 3; trap '' TERM; sleep 41.3; exit 0 ;;
esac
exit 3
`;

const FLOW = tags =>
  `appId: com.qariah.app\ntags:\n${tags
    .map(t => `  - ${t}\n`)
    .join('')}---\n- launchApp\n- tapOn: "Listen"\n- assertVisible: "Mushaf"\n`;

function withDir(fn) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'maestro-flows-')));
  try {
    return fn(d);
  } finally {
    rmSync(d, {recursive: true, force: true});
  }
}

function setup(dir) {
  const fake = join(dir, 'fake-maestro');
  writeFileSync(fake, FAKE);
  chmodSync(fake, 0o755);
  const flows = join(dir, 'flows');
  mkdirSync(flows);
  for (const n of [
    'a-pass',
    'b-hang-after',
    'c-hang-mid',
    'd-fail',
    'e-stubborn',
  ])
    writeFileSync(join(flows, `${n}.yaml`), FLOW(['smoke']));
  writeFileSync(join(flows, 'f-ios-only-pass.yaml'), FLOW(['ios-only']));
  writeFileSync(join(flows, 'config.yaml'), 'flows:\n  - "*"\n');
  return {fake, flows};
}

function run(dir, fake, args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      QARIAH_MAESTRO_BIN: fake,
      QARIAH_FLOW_KILL_GRACE_MS: '300',
      FAKE_ARGS_LOG: join(dir, 'args.log'),
      ANDROID_SERIAL: '',
    },
    timeout: 60000,
  });
}

test('expandTargets: a directory runs its flows in name order, without config.yaml and an excluded tag', () =>
  withDir(dir => {
    const {flows} = setup(dir);
    const r = expandTargets([flows], {excludeTags: ['ios-only']});
    assert.deepEqual(
      r.flows.map(f => f.split('/').pop()),
      [
        'a-pass.yaml',
        'b-hang-after.yaml',
        'c-hang-mid.yaml',
        'd-fail.yaml',
        'e-stubborn.yaml',
      ],
    );
    assert.deepEqual(
      r.skipped.map(s => [s.flow.split('/').pop(), s.why]),
      [['f-ios-only-pass.yaml', 'tag ios-only']],
    );
    // A named file runs whatever its tags.
    assert.equal(
      expandTargets([join(flows, 'f-ios-only-pass.yaml')], {
        excludeTags: ['ios-only'],
      }).flows.length,
      1,
    );
    assert.equal(
      expandTargets([flows], {includeTags: ['ios-only']}).flows.length,
      1,
    );
    assert.throws(() => expandTargets([join(dir, 'missing')]), /no such flow/);
  }));

test('the runner stops a hung flow at its limit, keeps the step results and continues', () =>
  withDir(dir => {
    const {fake, flows} = setup(dir);
    const out = join(dir, 'out');
    const t0 = Date.now();
    const r = run(dir, fake, [
      '--device=R9AR20A7FPJ',
      '--minutes=0.02',
      `--out=${out}`,
      '--prefix=android-a10s-',
      '--exclude-tags=ios-only',
      flows,
      '--',
      '-e',
      'KEY=VALUE',
    ]);
    const seconds = (Date.now() - t0) / 1000;
    assert.equal(r.status, 1, r.stdout + r.stderr);
    // Three flows hit the 1.2-second limit; no flow waited for its 41-second sleep.
    assert.ok(seconds < 30, `the run took ${seconds} s`);
    const s = JSON.parse(
      readFileSync(join(out, 'android-a10s-summary.json'), 'utf8'),
    );
    const by = Object.fromEntries(
      s.results.map(x => [x.flow.split('/').pop().replace('.yaml', ''), x]),
    );
    assert.deepEqual(Object.keys(by), [
      'a-pass',
      'b-hang-after',
      'c-hang-mid',
      'd-fail',
      'e-stubborn',
    ]);
    assert.equal(by['a-pass'].status, 'PASS');
    assert.equal(by['a-pass'].timedOut, false);
    // Passed every step, then hung (the 2026-12-05 case): PASS, with the step results.
    assert.equal(by['b-hang-after'].status, 'PASS');
    assert.equal(by['b-hang-after'].timedOut, true);
    assert.equal(by['b-hang-after'].hungAfterSteps, true);
    assert.deepEqual(by['b-hang-after'].steps, {done: 3, total: 3});
    assert.match(by['b-hang-after'].note, /passed all 3 steps, then hung/);
    // Hung before its last step: a FAIL.
    assert.equal(by['c-hang-mid'].status, 'FAIL');
    assert.deepEqual(by['c-hang-mid'].steps, {done: 1, total: 3});
    assert.match(by['c-hang-mid'].note, /after 1 of 3 steps/);
    assert.equal(by['d-fail'].status, 'FAIL');
    assert.equal(by['d-fail'].exit, 1);
    assert.equal(by['d-fail'].timedOut, false);
    // TERM is ignored: KILL after the grace stops it.
    assert.equal(by['e-stubborn'].status, 'PASS');
    assert.equal(by['e-stubborn'].exit, 137);
    assert.equal(s.passed, 3);
    assert.equal(s.failed, 2);
    assert.equal(s.hungAfterSteps, 2);
    assert.deepEqual(
      s.skipped.map(x => x.why),
      ['tag ios-only'],
    );
    // Each flow has its log with its step lines and the time-limit line.
    const log = readFileSync(
      join(out, 'android-a10s-b-hang-after.log'),
      'utf8',
    );
    assert.match(log, /Tap on "step 3"\.\.\. COMPLETED/);
    assert.match(log, /NoSuchFileException/);
    assert.match(log, /TIME LIMIT/);
    assert.ok(existsSync(join(out, 'android-a10s-e-stubborn.log')));
    // Maestro got the device, `test`, the extra options and the flow.
    const args = readFileSync(join(dir, 'args.log'), 'utf8').trim().split('\n');
    assert.equal(args.length, 5);
    assert.match(
      args[0],
      /^--device R9AR20A7FPJ test -e KEY=VALUE .*a-pass\.yaml$/,
    );
    assert.match(r.stdout, /PASS b-hang-after .*3\/3 steps.*then hung/);
    // The process group of each stopped flow is gone (no sleep is left).
    const left = spawnSync('pgrep', ['-f', 'sleep 41.3'], {encoding: 'utf8'});
    assert.equal(left.stdout.trim(), '', `processes left: ${left.stdout}`);
  }));

test('the runner: every flow PASS exits 0; no flow and a bad option exit 2', () =>
  withDir(dir => {
    const {fake, flows} = setup(dir);
    const ok = run(dir, fake, [
      `--out=${join(dir, 'o1')}`,
      join(flows, 'a-pass.yaml'),
    ]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const args = readFileSync(join(dir, 'args.log'), 'utf8').trim();
    assert.match(args, /^test .*a-pass\.yaml$/);
    assert.equal(run(dir, fake, [`--out=${join(dir, 'o2')}`]).status, 2);
    assert.equal(run(dir, fake, ['--bad', flows]).status, 2);
    assert.equal(
      run(dir, fake, ['--include-tags=none', `--out=${join(dir, 'o3')}`, flows])
        .status,
      2,
    );
  }));

// 2026-12-20: Maestro reads a row behind the floating mini player as visible. The Goals row
// moved "Storage" there, the tap opened the full player, and QP-08 failed (#1839).
test('clear-cache-android.yaml centers each row that it taps while the mini player shows', () => {
  const flow = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '../../.maestro/subflows/clear-cache-android.yaml',
    ),
    'utf8',
  );
  const scrolls = flow
    .split(/^- /m)
    .filter(s => /^scrollUntilVisible:/.test(s));
  assert.equal(scrolls.length, 2);
  for (const s of scrolls) assert.match(s, /^ {4}centerElement: true$/m);
});
