// @ai
//
// scripts/lib/maestro-flows.mjs — the rules of the Maestro flow runner (scripts/maestro-flows.mjs).
// ---------------------------------------------------------------------------
// Thread retro 2026-12-13, lesson 12: each device flow runs under a time limit. On 2026-12-05
// the train waited 1.5 hours on a Maestro run on the Galaxy A10s that had passed every step:
// Maestro then hung at its exit (`NoSuchFileException` on its log folder in
// `DebugLogStore.finalizeRun`), and the owner killed PID 37912.
//
// Maestro prints one line for each command, with its status at the end:
//   Launch app "com.qariah.app" with clear state... COMPLETED
// A line with no indent is a top-level command of the flow; a nested command has an indent.
// A flow passed every step when its output has one top-level line with an OK status
// (COMPLETED, SKIPPED or WARNED) for each top-level command of the flow file, and no
// top-level FAILED line. On 2026-12-05 this rule matched all 28 Android Maestro logs of the
// train (the hung `replay` log too: 8 of 8 steps).
//
// No child process here, so scripts/__tests__/maestro-flows.test.mjs covers each rule.

import {readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {parseFlow} from '../iphone/lib/flow-runner.mjs';
import {readPolicy} from './auto-sprint-policy.mjs';

/**
 * The time limit of one device flow in minutes: runLimits.commandMinutes.default of
 * docs/operations/auto-sprint-policy.json, else 15. scripts/iphone/run.mjs uses it too.
 */
export function defaultMinutes() {
  try {
    const v = Number(readPolicy().runLimits.commandMinutes.default);
    return v > 0 ? v : 15;
  } catch {
    return 15;
  }
}

export const OK_STATUSES = ['COMPLETED', 'SKIPPED', 'WARNED'];
const STATUS_LINE = /^(\S.*?)\.\.\. (COMPLETED|FAILED|SKIPPED|WARNED)\s*$/;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** The number of top-level commands of a flow file (the hooks onFlowStart and onFlowComplete too). */
export function flowStepCount(text) {
  const {config, commands} = parseFlow(text);
  const hook = k => (Array.isArray(config && config[k]) ? config[k].length : 0);
  return (
    (Array.isArray(commands) ? commands.length : 0) +
    hook('onFlowStart') +
    hook('onFlowComplete')
  );
}

/** The tags of a flow file (its config `tags`). */
export function flowTags(text) {
  const tags = (parseFlow(text).config || {}).tags;
  return Array.isArray(tags) ? tags.map(String) : [];
}

/**
 * The top-level step lines of Maestro output.
 * → {done: OK lines, failed: FAILED lines, last: the last top-level status line}
 */
export function stepResults(output) {
  let done = 0;
  let failed = 0;
  let last = '';
  for (const raw of String(output || '').split(/\r?\n/)) {
    const m = raw.replace(ANSI, '').match(STATUS_LINE);
    if (!m) continue;
    if (OK_STATUSES.includes(m[2])) done++;
    else failed++;
    last = `${m[1]}... ${m[2]}`;
  }
  return {done, failed, last};
}

/**
 * The verdict of one flow run.
 * @param {object} o
 * @param {?number} o.exit      the exit code (null when a signal stopped the process)
 * @param {boolean} o.timedOut  the time limit stopped the process
 * @param {string}  o.output    what Maestro printed (stdout and stderr, each split by lines)
 * @param {number}  o.total     flowStepCount() of the flow file
 * @param {number}  o.minutes   the time limit
 * → {status: 'PASS'|'FAIL', steps: {done, total}, hungAfterSteps, note}
 */
export function flowVerdict({exit, timedOut, output, total, minutes}) {
  const r = stepResults(output);
  const steps = {done: r.done, total};
  const allDone = total > 0 && r.done >= total && r.failed === 0;
  if (timedOut && allDone)
    return {
      status: 'PASS',
      steps,
      hungAfterSteps: true,
      note: `passed all ${total} steps, then hung; stopped at the ${minutes}-minute limit`,
    };
  if (timedOut)
    return {
      status: 'FAIL',
      steps,
      hungAfterSteps: false,
      note: `stopped at the ${minutes}-minute limit after ${
        r.done
      } of ${total} steps${r.last ? ` (last: ${r.last})` : ''}`,
    };
  if (exit === 0)
    return {status: 'PASS', steps, hungAfterSteps: false, note: ''};
  return {
    status: 'FAIL',
    steps,
    hungAfterSteps: false,
    note: allDone
      ? `all ${total} steps passed, then Maestro exited ${exit}`
      : `Maestro exited ${exit} after ${r.done} of ${total} steps${
          r.failed ? ' (a step FAILED)' : ''
        }`,
  };
}

/**
 * The flow files of the targets: a file runs whatever its tags; a directory runs each
 * `.yaml` in it (not config.yaml), in name order, not recursive, as `maestro test <dir>`
 * does, without the flows of an excluded tag or, with includeTags, without a tag of them.
 * → {flows: [path], skipped: [{flow, why}]}
 */
export function expandTargets(
  targets,
  {
    excludeTags = [],
    includeTags = [],
    read = f => readFileSync(f, 'utf8'),
  } = {},
) {
  const flows = [];
  const skipped = [];
  for (const t of targets) {
    const p = resolve(t);
    let st;
    try {
      st = statSync(p);
    } catch {
      throw new Error(`no such flow or directory: ${t}`);
    }
    if (!st.isDirectory()) {
      flows.push(p);
      continue;
    }
    for (const f of readdirSync(p)
      .filter(n => n.endsWith('.yaml') && n !== 'config.yaml')
      .sort()) {
      const file = join(p, f);
      const tags = flowTags(read(file));
      const out = tags.find(x => excludeTags.includes(x));
      if (out) skipped.push({flow: file, why: `tag ${out}`});
      else if (includeTags.length && !tags.some(x => includeTags.includes(x)))
        skipped.push({flow: file, why: `no tag of ${includeTags.join(',')}`});
      else flows.push(file);
    }
  }
  return {flows, skipped};
}

/** The name of a flow file for its log: the file name with no `.yaml`. */
export function flowName(file) {
  return basename(file).replace(/\.yaml$/, '');
}

/** The exit code of the runner: 0 every flow PASS, 1 a flow FAIL. */
export function runExit(results) {
  return results.some(r => r.status !== 'PASS') ? 1 : 0;
}
