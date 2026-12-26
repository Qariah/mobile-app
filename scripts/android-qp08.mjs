#!/usr/bin/env node
// @ai
//
// scripts/android-qp08.mjs — run the Android QP-08 case and keep its proof (#1480).
//
// QP-08 (docs/operations/regression-test-plan.md): clear the cache while audio plays.
// The audio stops and the Qariah media notification goes; a new play then works.
// The 4920 Pixel 3 claim said "0 notification records", but its artifact held three
// grep lines and no notification dump (audit 5429 F2). This script keeps the FULL dumps
// and names the notification file as the artifact of the first half.
//
//   scripts/with-device-lock.sh --serial=<serial> --label=<label> -- \
//     node scripts/android-qp08.mjs --serial=<serial> --device=<slug> --dir=<evidence dir> \
//       --build=<build> [--name=<file prefix>] [--results=<results.ndjson>] [--part=stops|replay]
//
//   --serial   the adb serial (Pixel 3: 8BNX1CU9Z, Galaxy A10s: R9AR20A7FPJ).
//   --device   the device slug of the claim: pixel3, a10s, emulator.
//   --dir      the evidence directory of the run.
//   --build    the build number of the claim (the installed build).
//   --name     the file prefix, default android-<device> (a change set: cs<N>-android-<device>).
//   --results  append the claim lines to this results.ndjson (default: print them only).
//   --part     run one half only.
//
// Run it in the top of the checkout that holds .maestro/, inside the device lock (the
// caller holds it, as the Auditor's Gate 4 does). For each half it writes:
//   <name>-qp08-stops-media_session.txt, <name>-qp08-stops-notification.txt (the artifact),
//   <name>-qp08-replay-media_session.txt (the artifact), and the Maestro JUnit XML.
// It prints one results.ndjson line for each half, with `part`, and the verdict of
// scripts/lib/qp08-dumps.mjs. Exit 0 = each half PASS, 1 = a FAIL, 2 = usage error.

import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {qp08Verdict} from './lib/qp08-dumps.mjs';

const FLOWS = {
  stops: '.maestro/flows/regression/player/clear-cache-stops.yaml',
  replay: '.maestro/flows/regression/player/clear-cache-replay.yaml',
};

function usage(msg) {
  console.error(`android-qp08: ${msg}`);
  console.error(
    'usage: node scripts/android-qp08.mjs --serial=<serial> --device=<slug> --dir=<dir> --build=<build> [--name=<prefix>] [--results=<file>] [--part=stops|replay]',
  );
  process.exit(2);
}

const flags = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z]+)=(.*)$/.exec(a);
  if (!m) usage(`unknown argument: ${a}`);
  flags[m[1]] = m[2];
}
for (const k of ['serial', 'device', 'dir', 'build'])
  if (!flags[k]) usage(`--${k} is required`);
if (!/^[a-z0-9]+$/.test(flags.device))
  usage('--device must be a lower-case slug such as pixel3 or a10s');
const parts = flags.part ? [flags.part] : ['stops', 'replay'];
if (parts.some(p => !FLOWS[p])) usage('--part must be stops or replay');
if (!existsSync(FLOWS.stops))
  usage('run it in the top of a checkout that holds .maestro/');

const dir = resolve(flags.dir);
const name = flags.name || `android-${flags.device}`;
mkdirSync(dir, {recursive: true});

function adbDump(args, file) {
  const text = execFileSync('adb', ['-s', flags.serial, 'shell', ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(file, text);
  return text;
}

let failed = false;
for (const part of parts) {
  const base = join(dir, `${name}-qp08-${part}`);
  console.log(`=== QP-08 ${part} on ${flags.device} (${flags.serial}) ===`);
  // @ai The flow runs under a time limit (scripts/maestro-flows.mjs, thread retro 2026-12-13,
  // lesson 12). On 2026-12-05 the replay flow passed every step on the A10s and then Maestro
  // hung; the runner stops such a run, and its exit is 0 when every step passed.
  const run = spawnSync(
    process.execPath,
    [
      'scripts/maestro-flows.mjs',
      `--device=${flags.serial}`,
      '--minutes=20',
      `--out=${dir}`,
      `--prefix=${name}-qp08-`,
      FLOWS[part],
      '--',
      '--format',
      'junit',
      '--output',
      `${base}.xml`,
    ],
    {stdio: 'inherit'},
  );
  const flowExit = run.status ?? 1;
  // Read the device at once, before anything else changes it.
  const mediaFile = `${base}-media_session.txt`;
  const media = adbDump(['dumpsys', 'media_session'], mediaFile);
  let notification;
  const notificationFile = `${base}-notification.txt`;
  if (part === 'stops')
    notification = adbDump(
      ['dumpsys', 'notification', '--noredact'],
      notificationFile,
    );
  const verdict = qp08Verdict(part, {flowExit, media, notification});
  const line = {
    case: 'QP-08',
    part,
    device: flags.device,
    build: flags.build,
    result: verdict.result,
    artifact: part === 'stops' ? notificationFile : mediaFile,
    ...(part === 'stops' ? {media_session: mediaFile} : {}),
    junit: `${base}.xml`,
    note: verdict.note,
  };
  const json = JSON.stringify(line);
  console.log(json);
  if (flags.results) appendFileSync(resolve(flags.results), `${json}\n`);
  if (verdict.result !== 'PASS') failed = true;
}
process.exit(failed ? 1 : 0);
