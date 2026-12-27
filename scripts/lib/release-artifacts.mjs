// @ai
//
// scripts/lib/release-artifacts.mjs
// ---------------------------------
// The store files of a public beta: build once (owner, 2026-12-08, D4 A; artifact
// https://claude.ai/artifact/7DoQorKWy9dt6ckhRfZcMe, retro R5).
//
// The Release Auditor builds the public-beta IPA and AAB at Gate 2, keeps them in
// ~/qariah-releases/, and writes their sha256 in the `### Artifacts` section of the READY
// report. The READY comment on the Daily card carries the report, so the hashes come from
// GitHub, not from a local file that a run can change. The Promoter uploads those exact
// files, after it checks the sha256 of each one against the READY comment.
//
// The section (one line for each file, in any order):
//
//   ### Artifacts
//   ios-ipa <64 hex> /Users/<user>/qariah-releases/<name>.ipa
//   android-aab <64 hex> /Users/<user>/qariah-releases/<name>.aab
//
// Pure functions, and one file read (sha256File).

import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const ARTIFACT_KINDS = ['ios-ipa', 'android-aab'];
const EXT = {'ios-ipa': '.ipa', 'android-aab': '.aab'};
const LINE = /^(ios-ipa|android-aab)\s+([0-9a-f]{64})\s+(\/\S+)\s*$/;

/** The sha256 (hex) of a file. */
export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * The `### Artifacts` section of a report or a READY comment.
 * → {found: boolean, items: {[kind]: {sha256, path}}, bad: string[]}
 */
export function parseArtifacts(text) {
  const lines = String(text || '').split('\n');
  const start = lines.findIndex(l => /^###\s+Artifacts\s*$/i.test(l.trim()));
  const out = {found: start >= 0, items: {}, bad: []};
  if (start < 0) return out;
  for (const raw of lines.slice(start + 1)) {
    const l = raw.trim();
    if (/^(#{1,6}\s|---\s*$)/.test(l)) break;
    if (!l || l.startsWith('```')) continue;
    const m = LINE.exec(l);
    if (!m) {
      out.bad.push(l.slice(0, 80));
      continue;
    }
    if (out.items[m[1]]) out.bad.push(`${m[1]} is listed twice`);
    out.items[m[1]] = {sha256: m[2], path: m[3]};
  }
  return out;
}

/**
 * The marketing version in the name of an audited store file
 * (`qariah-3.2.6-6900-0ba9504b8-public-beta.ipa` → `3.2.6`), or null.
 */
export function versionOfArtifact(path) {
  const m = /(?:^|\/)qariah-(\d+\.\d+\.\d+)-\d+-[^/]*$/.exec(
    String(path || ''),
  );
  return m ? m[1] : null;
}

/**
 * Why a public beta cannot start on TestFlight, or null (#1977: Apple closed the 3.2.5
 * train after the audit, and public beta 6799 failed after the point of no return).
 * `train` = the JSON of `testflight-public-beta.mjs --train=<version>`; `found` = TestFlight
 * already has the build (a retry after a partial publish needs no open train).
 */
export function closedTrainRefusal({version, train, found}) {
  if (!train?.closed || found) return null;
  return `TRAIN CLOSED: App Store version ${version} is ${train.state}, so TestFlight takes no more builds of it. Tag the next version and audit a new build.`;
}

/** The section text for the report. `items` = {[kind]: {sha256, path}}. */
export function renderArtifacts(items) {
  const rows = ARTIFACT_KINDS.filter(k => items[k]).map(
    k => `${k} ${items[k].sha256} ${items[k].path}`,
  );
  return ['### Artifacts', '', ...rows].join('\n');
}

/**
 * Why a file cannot be a store file of the audit ([] = it can). `releasesDir` is the real
 * path of ~/qariah-releases; `real` is the real path of the file.
 */
export function artifactPathProblems(kind, real, releasesDir) {
  const out = [];
  if (!ARTIFACT_KINDS.includes(kind)) out.push(`unknown kind ${kind}`);
  if (!String(real).startsWith(`${releasesDir}/`))
    out.push(`${real} is not under ${releasesDir}`);
  if (EXT[kind] && !String(real).endsWith(EXT[kind]))
    out.push(`${real} does not end with ${EXT[kind]}`);
  return out;
}

/** Why the Artifacts section of a READY report is not complete ([] = complete). */
export function artifactsProblems(text) {
  const a = parseArtifacts(text);
  if (!a.found)
    return [
      'it has no `### Artifacts` section (the sha256 of the Gate 2 IPA and AAB, D4 A)',
    ];
  const out = a.bad.map(
    b => `an Artifacts line is not \`<kind> <sha256> <abs path>\`: ${b}`,
  );
  for (const k of ARTIFACT_KINDS)
    if (!a.items[k]) out.push(`the Artifacts section has no ${k} line`);
  return out;
}

/**
 * Does a file match the READY comment? `expected` = parseArtifacts(body).items[kind].
 * → {ok, reason}
 */
export function checkArtifact({kind, path, sha256, expected}) {
  if (!expected)
    return {ok: false, reason: `the READY comment has no ${kind} line`};
  if (path !== expected.path)
    return {
      ok: false,
      reason: `${path} is not the audited file ${expected.path}`,
    };
  if (sha256 !== expected.sha256)
    return {
      ok: false,
      reason: `the sha256 of ${path} (${sha256}) is not the audited sha256 (${expected.sha256})`,
    };
  return {ok: true, reason: 'the file is the audited file'};
}
