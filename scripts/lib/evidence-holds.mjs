// @ai
//
// scripts/lib/evidence-holds.mjs — the I/O half of scripts/lib/train-hold.mjs (owner,
// 2026-11-30, D1 A). It reads every results.ndjson under ~/qariah-releases/evidence/ on this
// Mac and gives the holds of the train that still wait for a PASS. The Auditor
// (scripts/release-audit.mjs `holds`, `post --verdict=READY`) and the Promoter
// (scripts/owner-reply.mjs `promotion start`) read the same list. A hold does not expire.

import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openHolds, parseResults} from './train-hold.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The evidence directory of the train, the sprints and the Auditor. */
export const EVIDENCE_DIR = join(homedir(), 'qariah-releases', 'evidence');

/** `deviceBroker.devices` of docs/operations/auto-sprint-policy.json: the stable device ids. */
export function brokerDevices(repo = REPO) {
  try {
    const p = JSON.parse(
      readFileSync(
        join(repo, 'docs', 'operations', 'auto-sprint-policy.json'),
        'utf8',
      ),
    );
    return (p.deviceBroker && p.deviceBroker.devices) || {};
  } catch {
    return {};
  }
}

/** Every results.ndjson under `dir`, as [{name, records}]. */
export function evidenceFiles(dir = EVIDENCE_DIR) {
  const out = [];
  for (const d of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const f = join(dir, d, 'results.ndjson');
    if (existsSync(f))
      out.push({name: f, records: parseResults(readFileSync(f, 'utf8'))});
  }
  return out;
}

/** The open holds on this Mac. */
export function readOpenHolds({
  dir = EVIDENCE_DIR,
  devices = brokerDevices(),
} = {}) {
  return openHolds(evidenceFiles(dir), {devices});
}
