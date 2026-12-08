#!/usr/bin/env node
// @ai
//
// scripts/train-hold.mjs — one case on hold (owner, 2026-11-30, D1 A; qariah-sprint-run,
// Train mode, step 7a). The rules are in scripts/lib/train-hold.mjs.
//
//   node scripts/train-hold.mjs probe --platform=ios|android [--device=<udid|serial>]
//        --step="<the failed step>" --out=<evidence dir>/<file> [--runs=2] [--minutes=3]
//        -- <the command of that step...>
//       Runs the failed step of the test tool alone, while the app is closed or not in front
//       (close it first: `scripts/iphone.sh terminate` and `scripts/iphone.sh home`, or
//       `adb shell am force-stop com.qariah.app` and `adb shell input keyevent KEYCODE_HOME`).
//       Before each run it reads, from the harness, the app in front and whether the app
//       process runs: iOS = WebDriverAgent `GET /wda/activeAppInfo` and `devicectl` processes
//       (scripts/iphone/lib/); Android = `adb shell dumpsys window` (mCurrentFocus) and
//       `adb shell pidof`. It writes one line for each run:
//       `<time> <step>: OK|ERROR <exit> front=<app id> app=<running|stopped|unknown> <output>`.
//       Exit 3 = every run failed (the environment), 0 = a run passed (not the environment).
//
//   node scripts/train-hold.mjs decide --results=<evidence dir>/results.ndjson --build=<build>
//        [--proof=<probe file>] [--body-out=<file>] [--json]
//       Hold or red, from the results of that build. The probe must be in the same directory
//       as the results file, and run after the start of this train (the oldest `at` of a
//       record, else the birth time of the results file). Without --proof, it reuses the
//       probe of an earlier HOLD of the same case and step in the file (a change set).
//       --body-out writes the body of the one owner-queue item.
//       Exit 0 = green (no P0 case fails), 3 = hold, 4 = red.
//
//   node scripts/train-hold.mjs record --results=<file> --build=<build> [--proof=<file>]
//        --issue=<owner-queue n>
//       Decides again, and on a hold appends the HOLD line to the results file (the record
//       that the Auditor and the Promoter read). Exit 3 = recorded, 4 = red (nothing
//       written), 0 = green.
//
// Exit 1 = an error, 2 = a usage error.

import {spawnSync} from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parsePlan} from './pr-contract.mjs';
import {ANDROID_PACKAGE_NAME, IOS_BUNDLE_ID} from './lib/app-ids.mjs';
import {brokerDevices} from './lib/evidence-holds.mjs';
import {
  HOLD_RULE,
  decideHold,
  focusedPackage,
  holdBody,
  holdRecord,
  parseResults,
} from './lib/train-hold.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const args = sep < 0 ? argv : argv.slice(0, sep);
const command = sep < 0 ? [] : argv.slice(sep + 1);
const opt = k => {
  const a = args.find(x => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : null;
};
const flag = k => args.includes(`--${k}`);
const [cmd] = args.filter(a => !a.startsWith('--'));
/** The executable of the iOS app (PRODUCT_NAME in ios/Qariah.xcodeproj). */
const IOS_EXECUTABLE = 'Qariah';

function usage(m) {
  console.error(`train-hold: ${m}`);
  console.error(
    'usage: train-hold.mjs probe --platform=ios|android [--device=<id>] --step=<s> --out=<f> [--runs=2] [--minutes=3] -- <command…> | decide --results=<f> --build=<b> [--proof=<f>] [--body-out=<f>] [--json] | record --results=<f> --build=<b> [--proof=<f>] --issue=<n>',
  );
  process.exit(2);
}

const readText = p => (p && existsSync(p) ? readFileSync(p, 'utf8') : null);

function adbPath() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const candidates = [
    process.env.ADB,
    sdk && join(sdk, 'platform-tools', 'adb'),
    join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
  ].filter(Boolean);
  return candidates.find(p => existsSync(p)) || 'adb';
}

/** The app in front and the state of the app process, as the harness reads them. */
async function readFront(platform, device) {
  if (platform === 'android') {
    const pre = device ? ['-s', device] : [];
    const run = a =>
      spawnSync(adbPath(), [...pre, 'shell', ...a], {
        encoding: 'utf8',
        timeout: 30000,
      });
    const w = run(['dumpsys', 'window']);
    const p = run(['pidof', ANDROID_PACKAGE_NAME]);
    const front =
      !w.error && w.status === 0 ? focusedPackage(w.stdout) : 'unknown';
    const app = p.error
      ? 'unknown'
      : String(p.stdout || '').trim()
        ? 'running'
        : p.status === 1 || p.status === 0
          ? 'stopped'
          : 'unknown';
    return {front, app, device: device || 'the only adb device'};
  }
  const {Wda} = await import('./iphone/lib/wda.mjs');
  const {isRunning, resolveUdid} = await import('./iphone/lib/device.mjs');
  const udid = device || resolveUdid();
  let front = 'unknown';
  let app = 'unknown';
  try {
    const info = await new Wda({udid}).call('GET', '/wda/activeAppInfo', null, {
      timeoutMs: 15000,
    });
    front = (info && info.bundleId) || 'unknown';
  } catch {
    // WebDriverAgent did not answer: the run line says front=unknown
  }
  try {
    app = isRunning(udid, IOS_EXECUTABLE) ? 'running' : 'stopped';
  } catch {
    // devicectl did not answer: app=unknown
  }
  return {front, app, device: udid};
}

async function probe() {
  const step = opt('step');
  const out = opt('out');
  const platform = opt('platform');
  if (!step || !out || command.length === 0)
    usage('probe needs --step, --out and a command after --');
  if (!['ios', 'android'].includes(platform))
    usage('probe needs --platform=ios or --platform=android');
  const runs = Math.max(1, Number(opt('runs') || 2));
  const minutes = Number(opt('minutes') || 3);
  const lines = [
    `# train-hold probe (${HOLD_RULE})`,
    `# step: ${step}`,
    `# platform: ${platform}`,
    `# reader: ${platform === 'ios' ? 'wda' : 'adb'}`,
    `# command: ${command.join(' ')}`,
  ];
  let failed = 0;
  let away = 0;
  const appIds = [IOS_BUNDLE_ID, ANDROID_PACKAGE_NAME];
  for (let i = 0; i < runs; i++) {
    const f = await readFront(platform, opt('device'));
    if (i === 0) lines.splice(3, 0, `# device: ${f.device}`);
    if (f.front !== 'unknown' && !appIds.some(id => f.front.startsWith(id)))
      away++;
    const r = spawnSync(command[0], command.slice(1), {
      encoding: 'utf8',
      timeout: minutes * 60000,
    });
    const tail =
      `${r.stdout || ''}\n${r.stderr || ''}`
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean)
        .pop() || '';
    const ok = !r.error && !r.signal && r.status === 0;
    if (!ok) failed++;
    const why = r.error
      ? r.error.message
      : r.signal
        ? `signal ${r.signal}`
        : `exit=${r.status}`;
    lines.push(
      `${new Date().toISOString()} ${step}: ${ok ? 'OK' : 'ERROR'} ${why} front=${
        f.front
      } app=${f.app} ${tail.slice(0, 300)}`.trim(),
    );
  }
  writeFileSync(out, `${lines.join('\n')}\n`);
  console.log(
    `train-hold: probe ${failed}/${runs} run(s) of "${step}" failed; the app was away from the front in ${away}/${runs} → ${out}`,
  );
  process.exit(failed === runs ? 3 : 0);
}

/** The start of this train: the oldest `at` of a record, else the birth time of the file. */
function trainStartOf(records, results) {
  const times = records.map(r => Date.parse(r.at)).filter(Number.isFinite);
  const born = statSync(results).birthtimeMs;
  if (born > 0) times.push(born);
  if (!times.length) return NaN;
  // Whole seconds: a probe line has milliseconds, the birth time has less than that.
  return Math.floor(Math.min(...times) / 1000) * 1000;
}

function decide({record}) {
  const resultsArg = opt('results');
  const build = opt('build');
  if (!resultsArg || !build) usage('--results and --build are required');
  const results = resolve(resultsArg);
  if (!existsSync(results)) usage(`no results file ${results}`);
  const issue = opt('issue');
  if (record && !/^\d+$/.test(String(issue || '')))
    usage('record needs --issue=<the owner-queue issue number>');
  const plan = parsePlan(
    readFileSync(
      join(here, '..', 'docs/operations/regression-test-plan.md'),
      'utf8',
    ),
  );
  const records = parseResults(readFileSync(results, 'utf8'));
  const d = decideHold({
    records,
    build,
    priorityOf: id => (plan.cases[id] || {}).pri,
    proofPath: opt('proof') ? resolve(opt('proof')) : null,
    readProof: readText,
    resultsFile: results,
    trainStart: trainStartOf(records, results),
    appIds: [IOS_BUNDLE_ID, ANDROID_PACKAGE_NAME],
    devices: brokerDevices(),
  });
  const code = d.verdict === 'hold' ? 3 : d.verdict === 'red' ? 4 : 0;
  if (record && d.verdict === 'hold') {
    appendFileSync(
      results,
      `${JSON.stringify(holdRecord(d.hold, {issue: Number(issue)}))}\n`,
    );
  }
  const bodyOut = opt('body-out');
  if (bodyOut && d.verdict === 'hold') {
    const date = (/(\d{4}-\d{2}-\d{2}(?:-\d+)?)/.exec(results) || [])[1] || '';
    writeFileSync(bodyOut, holdBody(d.hold, {resultsFile: results, date}));
  }
  if (flag('json')) {
    console.log(JSON.stringify({...d, recorded: !!(record && d.hold)}));
  } else {
    const h = d.hold;
    console.log(
      h
        ? `train-hold: HOLD ${h.case}${h.part ? ` (${h.part})` : ''} on ${
            h.device
          } (${h.deviceKey}), build ${h.build}: step "${h.step}", app ${
            h.app
          }, proof ${h.proof}${record ? ' (recorded)' : ''}`
        : `train-hold: ${d.verdict.toUpperCase()} — ${d.why}`,
    );
  }
  process.exit(code);
}

try {
  if (cmd === 'probe') await probe();
  else if (cmd === 'decide') decide({record: false});
  else if (cmd === 'record') decide({record: true});
  else usage(cmd ? `unknown command "${cmd}"` : 'no command');
} catch (e) {
  console.error(`train-hold: FAIL ${String(e.message || e).slice(0, 300)}`);
  process.exit(1);
}
