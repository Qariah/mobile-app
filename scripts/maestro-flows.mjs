#!/usr/bin/env node
// @ai
//
// scripts/maestro-flows.mjs — run Maestro flows one at a time, each under a time limit.
// ---------------------------------------------------------------------------
// Thread retro 2026-12-13, lesson 12 (docs/operations/standing-rules/verification-testing.md):
// each device flow runs under a time limit. When a flow passed every step and then hangs,
// the runner stops it, keeps the step results, and continues with the next flow. A flow
// that did not pass every step stays a failure. The rules are in scripts/lib/maestro-flows.mjs.
//
// Usage (Android: hold the device lock; Maestro does not read ANDROID_SERIAL):
//   scripts/with-device-lock.sh --serial=<serial> --label=<what> -- \
//     node scripts/maestro-flows.mjs --device=<serial> [--minutes=<n>] [--out=<dir>] \
//       [--prefix=<log name prefix>] [--exclude-tags=<a,b>] [--include-tags=<a,b>] \
//       <flow.yaml | dir>... [-- <more options for `maestro test`, for example -e KEY=VALUE>]
//   iOS simulator: --device=<simulator UDID>. The physical test iPhone has its own runner
//   (scripts/iphone-device-test.sh).
//
//   --device    the Maestro device; default $ANDROID_SERIAL (with-device-lock.sh exports it).
//   --minutes   the time limit of ONE flow; default runLimits.commandMinutes.default of
//               docs/operations/auto-sprint-policy.json (15). A decimal value works.
//   --out       the evidence folder; default ~/claude/.scratch/maestro-flows/<time>/.
//               One log for each flow (<prefix><flow>.log) and <prefix>summary.json.
//   A directory runs each `.yaml` in it in name order, as `maestro test <dir>` does.
//
// At the limit the runner sends TERM to the process group of the flow, and KILL 10 seconds
// later (QARIAH_FLOW_KILL_GRACE_MS). QARIAH_MAESTRO_BIN names the Maestro command (default
// `maestro` on PATH, else ~/.maestro/bin/maestro).
// Exit 0 = every flow PASS. Exit 1 = a flow FAIL. Exit 2 = a setup error.

import {spawn} from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  defaultMinutes,
  expandTargets,
  flowName,
  flowStepCount,
  flowVerdict,
  runExit,
} from './lib/maestro-flows.mjs';

const MIN = 60000;
// The process groups of the flows that run now: a TERM or INT to this runner stops them too,
// because each flow runs in its own group (an outer bounded.sh does not reach it).
const ACTIVE = new Set();

export function parseArgs(argv) {
  const o = {targets: [], extra: [], excludeTags: [], includeTags: []};
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      o.extra = argv.slice(i + 1);
      break;
    }
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) {
      o.targets.push(a);
      continue;
    }
    const [, k, v = ''] = m;
    if (k === 'device') o.device = v;
    else if (k === 'minutes') o.minutes = Number(v);
    else if (k === 'out') o.out = v;
    else if (k === 'prefix') o.prefix = v;
    else if (k === 'exclude-tags') o.excludeTags = v.split(',').filter(Boolean);
    else if (k === 'include-tags') o.includeTags = v.split(',').filter(Boolean);
    else if (k === 'help') o.help = true;
    else throw new Error(`unknown option --${k}`);
  }
  return o;
}

export function maestroBin(env = process.env) {
  if (env.QARIAH_MAESTRO_BIN) return env.QARIAH_MAESTRO_BIN;
  const home = join(homedir(), '.maestro', 'bin', 'maestro');
  const onPath = (env.PATH || '')
    .split(':')
    .some(d => d && existsSync(join(d, 'maestro')));
  return onPath || !existsSync(home) ? 'maestro' : home;
}

/**
 * Run one flow in its own process group, with a time limit.
 * → Promise<{exit, signal, timedOut, output, seconds}>
 */
export function runOne({bin, args, logFile, limitMs, graceMs, env}) {
  return new Promise(done => {
    const started = Date.now();
    const log = createWriteStream(logFile);
    const buf = {stdout: '', stderr: ''};
    let timedOut = false;
    let child;
    try {
      child = spawn(bin, args, {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      });
    } catch (e) {
      log.end(`maestro-flows: cannot start ${bin}: ${e.message}\n`);
      done({exit: 127, signal: null, timedOut, output: '', seconds: 0});
      return;
    }
    ACTIVE.add(child.pid);
    const group = sig => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        // The group is gone.
      }
    };
    let kill = null;
    const term = setTimeout(() => {
      timedOut = true;
      log.write(
        `\nmaestro-flows: TIME LIMIT after ${Math.round(
          limitMs / 1000,
        )} s: TERM to the process group\n`,
      );
      group('SIGTERM');
      kill = setTimeout(() => group('SIGKILL'), graceMs);
    }, limitMs);
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', d => {
        const s = d.toString();
        buf[name] += s;
        log.write(s);
      });
    }
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      ACTIVE.delete(child.pid);
      clearTimeout(term);
      if (kill) clearTimeout(kill);
      // A child that outlived the leader (bounded.sh does the same).
      if (timedOut) group('SIGKILL');
      const SIGNAL_EXIT = {SIGKILL: 137, SIGTERM: 143};
      const exit =
        code !== null && code !== undefined ? code : SIGNAL_EXIT[signal] || 1;
      log.end();
      done({
        exit,
        signal,
        timedOut,
        // Each stream on its own, so that a chunk of one stream never splits a line of the other.
        output: `${buf.stdout}\n${buf.stderr}`,
        seconds: Math.round((Date.now() - started) / 1000),
      });
    };
    child.on('error', e => {
      log.write(`maestro-flows: cannot start ${bin}: ${e.message}\n`);
      finish(127, null);
    });
    // 'close' waits for the pipes. A grandchild that holds a pipe must not hold the run:
    // after 'exit', wait 5 s at most for the pipes.
    child.on('exit', (code, signal) => {
      const t = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code, signal);
      }, 5000);
      child.on('close', () => {
        clearTimeout(t);
        finish(code, signal);
      });
    });
  });
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    console.error(`maestro-flows: ${e.message}`);
    return 2;
  }
  if (o.help || !o.targets.length) {
    console.error(
      'usage: node scripts/maestro-flows.mjs --device=<serial|udid> [--minutes=<n>] [--out=<dir>] [--prefix=<p>] [--exclude-tags=<a,b>] [--include-tags=<a,b>] <flow.yaml | dir>... [-- <maestro test options>]',
    );
    return o.help ? 0 : 2;
  }
  const minutes = o.minutes > 0 ? o.minutes : defaultMinutes();
  const device = o.device || env.ANDROID_SERIAL || '';
  let expanded;
  try {
    expanded = expandTargets(o.targets, {
      excludeTags: o.excludeTags,
      includeTags: o.includeTags,
    });
  } catch (e) {
    console.error(`maestro-flows: ${e.message}`);
    return 2;
  }
  for (const s of expanded.skipped)
    console.log(`skip ${flowName(s.flow)}: ${s.why}`);
  if (!expanded.flows.length) {
    console.error('maestro-flows: no flow to run');
    return 2;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resolve(
    o.out || join(homedir(), 'claude', '.scratch', 'maestro-flows', stamp),
  );
  mkdirSync(out, {recursive: true});
  const bin = maestroBin(env);
  for (const [sig, code] of [
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ])
    process.once(sig, () => {
      for (const pid of ACTIVE) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // The group is gone.
        }
      }
      process.exit(code);
    });
  const graceMs = Number(env.QARIAH_FLOW_KILL_GRACE_MS || 10000);
  console.log(
    `maestro-flows: ${expanded.flows.length} flow(s) on ${
      device || 'the default device'
    }, ${minutes} min each; evidence ${out}`,
  );
  const results = [];
  for (const file of expanded.flows) {
    const name = flowName(file);
    let total = 0;
    try {
      total = flowStepCount(readFileSync(file, 'utf8'));
    } catch (e) {
      console.log(
        `  WARN ${name}: cannot count its steps (${e.message}); a hang is a FAIL`,
      );
    }
    const logFile = join(out, `${o.prefix || ''}${name}.log`);
    console.log(`▶ ${name}`);
    const run = await runOne({
      bin,
      args: [...(device ? ['--device', device] : []), 'test', ...o.extra, file],
      logFile,
      limitMs: Math.max(1000, Math.round(minutes * MIN)),
      graceMs,
      env,
    });
    const v = flowVerdict({...run, total, minutes});
    const r = {
      flow: relative(process.cwd(), file) || file,
      status: v.status,
      exit: run.exit,
      seconds: run.seconds,
      steps: v.steps,
      timedOut: run.timedOut,
      hungAfterSteps: v.hungAfterSteps,
      note: v.note,
      log: logFile,
    };
    results.push(r);
    console.log(
      `${r.status} ${name} (${r.seconds} s, ${v.steps.done}/${
        v.steps.total
      } steps)${v.note ? ` — ${v.note}` : ''}`,
    );
  }
  const summary = {
    device,
    minutes,
    started: stamp,
    passed: results.filter(r => r.status === 'PASS').length,
    failed: results.filter(r => r.status !== 'PASS').length,
    hungAfterSteps: results.filter(r => r.hungAfterSteps).length,
    skipped: expanded.skipped.map(s => ({
      flow: relative(process.cwd(), s.flow) || s.flow,
      why: s.why,
    })),
    results,
  };
  const summaryFile = join(out, `${o.prefix || ''}summary.json`);
  writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${summary.passed}/${results.length} PASS — ${summaryFile}`);
  return runExit(results);
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || '')) {
  main().then(
    code => process.exit(code),
    e => {
      console.error(`maestro-flows: ERROR ${String(e.message).split('\n')[0]}`);
      process.exit(2);
    },
  );
}
