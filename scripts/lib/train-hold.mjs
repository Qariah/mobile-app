// @ai
//
// scripts/lib/train-hold.mjs — one case on hold (owner, 2026-11-30, D1 A).
// Pure functions; no I/O. scripts/__tests__/train-hold.test.mjs covers each rule.
//
// A red head used to stop the whole train: one failure of the test tool (2026-11-30, #1327:
// iOS QP-06 timed out at `POST /wda/lock` also on the home screen with Qariah closed) gave no
// internal beta and no adopted change set. Now the train puts that ONE case on hold, files
// one owner-queue item, and still ships. The limits (each one keeps the train red):
//   - more than one P0 case fails on the build (a case on two devices counts as two);
//   - an attempt of the case fails at another step than the probe step, or names no step
//     (the case "fails also on the app", not only at the tool step);
//   - no probe file; a probe outside the evidence directory of this train; a probe run older
//     than the start of this train; a probe with no harness reading of the foreground app
//     (`# reader: wda|adb`, and `front=` on each run); a run with the app in front; a run of
//     the step that passes; or the case's own artifact as the probe;
//   - a FAIL with no case id (the hold is for a device case only; a build or Tier 1 is red).
// The case stays required for a public beta: openHolds is the check of the Auditor
// (scripts/release-audit.mjs `holds` and `post --verdict=READY`) and of the Promoter
// (scripts/owner-reply.mjs `promotion start`). A hold never expires: only a PASS of the
// case on the same device, on the held build or a later one, clears it.
//
// The hold lives in the train's ~/qariah-releases/evidence/train-<date>/results.ndjson, as
// one line with `result: "HOLD"` (holdRecord). The CLI is scripts/train-hold.mjs; the I/O
// half is scripts/lib/evidence-holds.mjs.

import {dirname} from 'node:path';

export const HOLD = 'HOLD';
export const HOLD_RULE = 'owner, 2026-11-30, D1 A';
/** The harness readers of the foreground app that a probe may name (`# reader: <r>`). */
export const PROBE_READERS = ['wda', 'adb'];

/**
 * The case ids at the start of a `case` text of results.ndjson.
 * `QP-06 1st run` → [QP-06]; `QP-01/03/04/09 smoke` → [QP-01, QP-03, QP-04, QP-09].
 */
export function caseIdsOf(text) {
  const m = /^\s*([A-Z][A-Z0-9]*)-(\d{2,})((?:\/\d{2,})*)/.exec(
    String(text || ''),
  );
  if (!m) return [];
  const more = m[3] ? m[3].split('/').filter(Boolean) : [];
  return [`${m[1]}-${m[2]}`, ...more.map(n => `${m[1]}-${n}`)];
}

/**
 * The stable id of a device: a key of `deviceBroker.devices` in
 * docs/operations/auto-sprint-policy.json (pixel3, a10s, iphone, android-emulator, ios-sim).
 * `devices` is that block: a text that is a key, a label, or holds a serial or udid gets that
 * key. Else the name decides: `test iPhone` and `iPhone 15 Pro` → iphone; `iPhone 16
 * simulator` → ios-sim; `Galaxy A10s` → a10s; `Pixel 3` → pixel3; `qariah_pixel_7` →
 * android-emulator.
 */
export function deviceKey(device, devices = {}) {
  const low = String(device || '')
    .trim()
    .toLowerCase();
  for (const [key, d] of Object.entries(devices || {})) {
    if (low === key.toLowerCase()) return key;
    if (d && d.label && low === String(d.label).toLowerCase()) return key;
    if (d && d.serial && low.includes(String(d.serial).toLowerCase()))
      return key;
  }
  const s = low.replace(/[^a-z0-9]/g, '');
  if (/simulator|iossim/.test(s)) return 'ios-sim';
  if (/emulator|avd|pixel7/.test(s)) return 'android-emulator';
  if (/a10/.test(s)) return 'a10s';
  if (/pixel3/.test(s)) return 'pixel3';
  if (/iphone/.test(s)) return 'iphone';
  return s;
}

/** The build number of a `build` text: `3.2.5 (5235) e3e80bb38` → 5235, `5240` → 5240, else null. */
export function buildNumber(build) {
  const s = String(build ?? '').trim();
  const m = /\((\d+)\)/.exec(s) || /^(\d+)$/.exec(s);
  return m ? Number(m[1]) : null;
}

/** True when two build texts name the same build (the number when both have one). */
export function sameBuild(a, b) {
  const x = buildNumber(a);
  const y = buildNumber(b);
  if (x !== null && y !== null) return x === y;
  return String(a ?? '').trim() === String(b ?? '').trim();
}

/** The lines of a results.ndjson text as records, each with its line index. Bad lines are skipped. */
export function parseResults(text) {
  const out = [];
  String(text || '')
    .split('\n')
    .forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const r = JSON.parse(line);
        if (r && typeof r === 'object') out.push({...r, line: i});
      } catch {
        // not a record
      }
    });
  return out;
}

// A run with a step or a part of its data missing is PARTIAL, not PASS (#1342: the UPG-01
// emulator claim for 4920 said PASS with the note "D2-D5, D7 not seeded"; PLY-06 said
// PASS with "steps 1-3, 5 and 6 not run by hand").
export const PARTIAL_WORDS = [
  'not run',
  'not seeded',
  'not checked',
  'not verified',
  'not tested',
  'not saved',
  'unseeded',
];
const PARTIAL_RE =
  /\b(?:not\s+(?:all\s+|fully\s+)?(?:run|seeded|checked|verified|tested|saved)|unseeded)\b/i;

/**
 * The text of a record (`result` or `note`) that says a step or a part of the data did
 * not run (PARTIAL_WORDS), or null. Such a record is PARTIAL, also when its result says PASS.
 */
export function partialText(r) {
  for (const t of [r && r.result, r && r.note]) {
    if (typeof t === 'string' && PARTIAL_RE.test(t)) return t;
  }
  return null;
}

/**
 * PASS, FAIL, HOLD, or null for any other result (NOT RUN, PARTIAL, KNOWN). A PASS whose
 * result or note says that a step or a part of the data did not run is PARTIAL, so null
 * (#1342).
 */
export function resultOf(r) {
  const m = /^(PASS|FAIL|HOLD)\b/.exec(String((r && r.result) || ''));
  if (!m) return null;
  if (m[1] === 'PASS' && partialText(r)) return null;
  return m[1];
}

/**
 * The P0 cases that fail on `build`: for each case id, device and `part` (the half of a
 * split case, for example QP-08 `stops`), the last PASS or FAIL record decides (a rerun
 * replaces the result). A case with no priority in the catalog counts as P0. A FAIL with
 * no case id counts too.
 * → [{key, id, device, part, record, attempts: [the FAIL records of that key]}]
 */
export function failuresOn(
  records,
  {build, priorityOf = () => undefined, devices = {}},
) {
  const keyOf = (id, device, part) =>
    `${id}|${deviceKey(device, devices)}|${part || ''}`;
  const last = new Map();
  const fails = new Map();
  for (const r of records || []) {
    const res = resultOf(r);
    if (res !== 'PASS' && res !== 'FAIL') continue;
    if (!sameBuild(r.build, build)) continue;
    const ids = caseIdsOf(r.case);
    const keys = ids.length
      ? ids.map(id => ({id, key: keyOf(id, r.device, r.part)}))
      : [{id: null, key: keyOf(`?${r.case || ''}`, r.device, r.part)}];
    for (const {id, key} of keys) {
      last.set(key, {key, id, device: r.device, part: r.part || '', record: r});
      if (res === 'FAIL') fails.set(key, [...(fails.get(key) || []), r]);
    }
  }
  return [...last.values()]
    .filter(f => resultOf(f.record) === 'FAIL')
    .filter(f => !f.id || (priorityOf(f.id) || 'P0') === 'P0')
    .map(f => ({...f, attempts: fails.get(f.key) || []}));
}

/**
 * The foreground window of `adb shell dumpsys window`: the package of `mCurrentFocus`
 * (`com.google.android.apps.nexuslauncher`), a window name with no package
 * (`NotificationShade`), `none` for `mCurrentFocus=null`, or `unknown`.
 */
export function focusedPackage(dumpsysWindow) {
  const m = /mCurrentFocus=(null|Window\{([^}]*)\})/.exec(
    String(dumpsysWindow || ''),
  );
  if (!m) return 'unknown';
  if (m[1] === 'null') return 'none';
  const last = m[2].trim().split(/\s+/).pop() || '';
  return last.split('/')[0] || 'unknown';
}

/**
 * The parts of a probe file (`train-hold.mjs probe`): the reader of the foreground app, and
 * one run for each `<ISO time> <step>: OK|ERROR … front=<id> app=<running|stopped|unknown>` line.
 */
export function parseProbe(text) {
  const s = String(text || '');
  const reader = (/^#\s*reader:\s*(\S+)/m.exec(s) || [])[1] || null;
  const runs = [];
  for (const line of s.split('\n')) {
    if (line.startsWith('#')) continue;
    const m = /^(\S+)\s+(.+?): (OK|ERROR)\b(.*)$/.exec(line);
    if (!m) continue;
    runs.push({
      at: m[1],
      step: m[2].trim(),
      ok: m[3] === 'OK',
      front: (/\bfront=(\S+)/.exec(m[4]) || [])[1] || null,
      app: (/\bapp=(\S+)/.exec(m[4]) || [])[1] || null,
    });
  }
  return {reader, runs};
}

/**
 * Why a probe does not prove the environment for `step` (empty = it does).
 *   trainStart = ms of the start of this train (its first record); appIds = the ids of the app.
 */
export function probeProblems(text, {step, trainStart, appIds = []}) {
  const s = String(step || '').trim();
  const {reader, runs} = parseProbe(text);
  const out = [];
  if (!PROBE_READERS.includes(reader))
    out.push(
      `it names no harness reading of the foreground app (\`# reader: ${PROBE_READERS.join('|')}\`)`,
    );
  const mine = runs.filter(r => r.step === s);
  if (s.length < 3 || mine.length === 0) {
    out.push(`it has no run of "${s}"`);
    return out;
  }
  if (mine.some(r => r.ok))
    out.push(`a run of "${s}" passed without the app: not the environment`);
  if (!Number.isFinite(trainStart))
    out.push('the start of this train is not known');
  for (const r of mine) {
    const t = Date.parse(r.at);
    if (!Number.isFinite(t)) out.push(`a run has no time ("${r.at}")`);
    else if (Number.isFinite(trainStart) && t < trainStart)
      out.push(
        `a run at ${r.at} is older than this train (${new Date(trainStart).toISOString()})`,
      );
    if (!r.front || r.front === 'unknown')
      out.push(`a run at ${r.at} has no foreground app that the harness read`);
    else if (appIds.some(id => id && r.front.startsWith(id)))
      out.push(`a run at ${r.at} had the app in front (${r.front})`);
  }
  return [...new Set(out)];
}

/** `closed` when each run of the step read the app process as stopped, else `not in front`. */
export function probeAppState(text, step) {
  const mine = parseProbe(text).runs.filter(
    r => r.step === String(step || '').trim(),
  );
  return mine.length && mine.every(r => r.app === 'stopped')
    ? 'closed'
    : 'not in front';
}

/**
 * Hold or red? (qariah-sprint-run, Train mode, step 7a.)
 *   records = the train's results.ndjson (parseResults); build = the head build, or the
 *   build of a change set; priorityOf(id) = the Pri of the case catalog;
 *   resultsFile = the absolute path of that results.ndjson; trainStart = ms of the start of
 *   this train; appIds = the ids of the app; devices = `deviceBroker.devices` of the policy;
 *   proofPath = the absolute path of the probe (--proof); without it, the proof of an earlier
 *   HOLD of the same case, device and step in `records` (a change set reuses the probe of
 *   the head); readProof(path) = the text of the probe, or null.
 * → {verdict: 'green'|'hold'|'red', why, failures, hold?}
 */
export function decideHold({
  records,
  build,
  priorityOf = () => undefined,
  proofPath = null,
  readProof = () => null,
  resultsFile = '',
  trainStart = NaN,
  appIds = [],
  devices = {},
}) {
  const failures = failuresOn(records, {build, priorityOf, devices});
  const red = why => ({verdict: 'red', why, failures});
  if (failures.length === 0)
    return {verdict: 'green', why: 'no P0 case fails on this build', failures};
  if (failures.length > 1)
    return red(
      `${failures.length} P0 cases fail (${failures
        .map(f => `${f.id || f.record.case} on ${f.device}`)
        .join(', ')}); the hold takes one case only`,
    );
  const f = failures[0];
  const r = f.record;
  if (!f.id)
    return red(
      `"${r.case || '?'}" has no case id; the hold is for a device case only`,
    );
  const key = deviceKey(f.device, devices);
  const name = `${f.id}${f.part ? ` (${f.part})` : ''} on ${f.device}`;
  const step = String(r.step || '').trim();
  if (!step)
    return red(
      `the last attempt of ${name} names no failed step (\`step\`), so it is not shown to be a step of the test tool`,
    );
  const other = f.attempts.find(a => String(a.step || '').trim() !== step);
  if (other)
    return red(
      `${name} fails also at another step ("${
        String(other.step || '').trim() || 'no step named'
      }" in "${other.case}"), not only at "${step}"`,
    );
  const prior = (records || [])
    .filter(
      x =>
        resultOf(x) === HOLD &&
        caseIdsOf(x.case)[0] === f.id &&
        deviceKey(x.device, devices) === key &&
        (x.part || '') === f.part &&
        String(x.step || '').trim() === step &&
        x.proof,
    )
    .pop();
  const path = proofPath || (prior && prior.proof) || null;
  if (!path)
    return red(
      `no probe file: run "${step}" with the app closed or not in front first (train-hold.mjs probe)`,
    );
  if (f.attempts.some(a => a.artifact && a.artifact === path))
    return red(
      `the probe ${path} is the artifact of the case itself, not a run with the app closed`,
    );
  if (!resultsFile || dirname(path) !== dirname(resultsFile))
    return red(
      `the probe ${path} is not in the evidence directory of this train (${
        resultsFile ? dirname(resultsFile) : 'no results file'
      }): a probe of another train proves nothing about this one`,
    );
  const text = readProof(path);
  if (text == null || !String(text).trim())
    return red(`the probe file ${path} is missing or empty`);
  const problems = probeProblems(text, {step, trainStart, appIds});
  if (problems.length)
    return red(`the probe ${path} does not prove it: ${problems.join('; ')}`);
  const app = probeAppState(text, step);
  return {
    verdict: 'hold',
    why: `${name} fails only at "${step}", and the probe of this train shows that step failing with the app ${app}`,
    failures,
    hold: {
      case: f.id,
      device: f.device,
      deviceKey: key,
      part: f.part,
      build: r.build,
      step,
      artifact: r.artifact || '',
      proof: path,
      app,
      priority: priorityOf(f.id) || 'P0',
    },
  };
}

/** The results.ndjson line of a hold. */
export function holdRecord(
  hold,
  {issue = null, at = new Date().toISOString()} = {},
) {
  const out = {
    case: hold.case,
    device: hold.device,
    deviceKey: hold.deviceKey || deviceKey(hold.device),
    build: hold.build,
    result: HOLD,
    step: hold.step,
    artifact: hold.artifact,
    proof: hold.proof,
    app: hold.app,
    verdict: 'environment',
    at,
    rule: HOLD_RULE,
  };
  if (hold.part) out.part = hold.part;
  if (issue) out.issue = Number(issue);
  return out;
}

/**
 * The holds that still wait for a PASS (the check of the Auditor and of the Promoter).
 *   files = [{name, records}] (records from parseResults, each with `line`), any order;
 *   devices = `deviceBroker.devices` of the policy.
 * A hold does not expire. Only a PASS with an artifact clears it: the same case id, the same
 * device (deviceKey), the same part, on the held build or a later one, and, in the same
 * file, after the HOLD line.
 * → [{...the HOLD record, deviceKey, file}]
 */
export function openHolds(files, {devices = {}} = {}) {
  const out = [];
  for (const file of files || []) {
    for (const h of file.records || []) {
      if (resultOf(h) !== HOLD) continue;
      const id = caseIdsOf(h.case)[0];
      const key = deviceKey(h.device, devices);
      const n = buildNumber(h.build);
      const cleared = (files || []).some(g =>
        (g.records || []).some(p => {
          if (resultOf(p) !== 'PASS' || !p.artifact) return false;
          if (!caseIdsOf(p.case).includes(id)) return false;
          if (deviceKey(p.device, devices) !== key) return false;
          if ((p.part || '') !== (h.part || '')) return false;
          const m = buildNumber(p.build);
          if (n === null || m === null || m < n) return false;
          return g !== file || p.line > h.line;
        }),
      );
      if (!cleared) out.push({...h, deviceKey: key, file: file.name});
    }
  }
  return out;
}

/**
 * The body of the one owner-queue `info` item of a hold (`train-hold.mjs decide --body-out`).
 */
export function holdBody(hold, {resultsFile = '', date = ''} = {}) {
  const n = buildNumber(hold.build);
  const app = hold.app || 'not in front';
  return [
    `<!-- scripts/train-hold.mjs (${HOLD_RULE}) -->`,
    '',
    `**Impact:** the train${
      date ? ` of ${date}` : ''
    } shipped the internal beta with one case on hold. ${hold.case} on ${
      hold.device
    } is not verified on build ${
      hold.build
    }, so the Auditor does not mark a public beta READY, and the Promoter does not start one, until the case passes.`,
    '',
    '## The hold',
    `- Case: ${hold.case}${hold.part ? ` (${hold.part})` : ''} (${
      hold.priority || 'P0'
    }) on ${hold.device} (device id \`${hold.deviceKey || deviceKey(hold.device)}\`), build ${hold.build}.`,
    `- Failed step: \`${hold.step}\`, a step of the test tool. Each attempt of the case failed at this step only.`,
    `- Proof: \`${hold.proof}\`. In this train, the same step fails with the app ${app}; the harness read the foreground app before each run.`,
    `- Failure artifact: \`${hold.artifact || 'none'}\`.`,
    `- Record: the \`HOLD\` line in \`${resultsFile || 'results.ndjson'}\`.`,
    '',
    '## What fixes it (agent work)',
    `1. Make \`${hold.step}\` work on ${hold.device} with the app ${app}. The probe is the test: run it again with \`node scripts/train-hold.mjs probe\`.`,
    `2. Run ${hold.case} on ${
      hold.device
    } again, and write a PASS line with its artifact in a \`results.ndjson\` under \`~/qariah-releases/evidence/\`. Copy the device text as \`node scripts/release-audit.mjs holds\` prints it. Only a PASS on build ${
      n ?? hold.build
    } or later clears the hold; the hold does not expire.`,
    '',
    '## Reply',
    '',
    'Nothing. The Steward handles this item.',
    '',
  ].join('\n');
}
