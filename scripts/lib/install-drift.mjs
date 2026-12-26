// @ai
//
// scripts/lib/install-drift.mjs — does node_modules match package-lock.json? (#1650, lesson 19)
// ---------------------------------------------------------------------------
// `scripts/work-start.mjs` prints one WARN line when the `node_modules` of the worktree
// is a symlink, or when the install does not match `package-lock.json`. It is a warning
// only: it never fails work-start, and it is fast (two JSON reads, no `npm ls`).
//
// The compare: npm writes `node_modules/.package-lock.json` (the "hidden lockfile") at
// each install. For each package of `package-lock.json` that is not `optional`, the
// hidden lockfile must hold the same path with the same version. A missing path is a
// missing package; another version is a changed package. An optional package (a native
// binary for another platform, for example) is not checked.
//
// Why: at least six false local failures in the Graph v2 thread came from a stale
// install on the same SDK line (a `node_modules` symlink to the main checkout, which
// lacked `expo-age-range`). A local failure with "Cannot find package" is an install
// fault (docs/operations/standing-rules/process-agents.md, the `node_modules` rule).
//
// The tests are in scripts/__tests__/install-drift.test.mjs.

import {lstatSync, readFileSync, readlinkSync} from 'node:fs';
import {join} from 'node:path';

/** The name of a lock path: `node_modules/a/node_modules/@b/c` → `a/node_modules/@b/c`. */
export const nameOf = path => String(path).replace(/^node_modules\//, '');

/**
 * Compare two parsed lock files (lockfileVersion 2 or 3: a `packages` map).
 * → {missing: [name], changed: [{name, want, have}]}, each sorted by path.
 */
export function installDrift(lock, hidden) {
  const want = (lock && lock.packages) || {};
  const have = (hidden && hidden.packages) || {};
  const missing = [];
  const changed = [];
  for (const path of Object.keys(want).sort()) {
    if (!path) continue; // the root package
    const w = want[path] || {};
    if (w.optional) continue;
    const h = have[path];
    if (!h) missing.push(nameOf(path));
    else if (w.version && h.version !== w.version)
      changed.push({name: nameOf(path), want: w.version, have: h.version});
  }
  return {missing, changed};
}

/**
 * Read the install state of a checkout. `fs` is injectable for the tests.
 * → {state: 'no-lock' | 'no-install' | 'no-hidden' | 'ok' | 'drift', link: <target> | null,
 *    missing, changed}
 */
export function installCheck(
  top,
  fs = {lstatSync, readFileSync, readlinkSync},
) {
  const out = {state: 'ok', link: null, missing: [], changed: []};
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(join(top, 'package-lock.json'), 'utf8'));
  } catch {
    return {...out, state: 'no-lock'};
  }
  const nm = join(top, 'node_modules');
  let st;
  try {
    st = fs.lstatSync(nm);
  } catch {
    return {...out, state: 'no-install'};
  }
  if (st.isSymbolicLink()) {
    try {
      out.link = fs.readlinkSync(nm);
    } catch {
      out.link = '?';
    }
  }
  let hidden;
  try {
    hidden = JSON.parse(
      fs.readFileSync(join(nm, '.package-lock.json'), 'utf8'),
    );
  } catch {
    return {...out, state: 'no-hidden'};
  }
  const d = installDrift(lock, hidden);
  return {
    ...out,
    ...d,
    state: d.missing.length || d.changed.length ? 'drift' : 'ok',
  };
}

/** One WARN line (with no prefix) for an install state, or null when there is nothing to say. */
export function installWarning(r, {limit = 4} = {}) {
  if (!r || r.state === 'no-lock' || r.state === 'no-install') return null;
  const parts = [];
  if (r.link)
    parts.push(
      `node_modules is a symlink (to ${r.link}), so this worktree uses the install of another checkout`,
    );
  if (r.state === 'no-hidden')
    parts.push(
      'node_modules has no .package-lock.json, so work-start cannot compare it with package-lock.json',
    );
  if (r.state === 'drift') {
    const items = [
      ...r.missing.map(n => `${n} (missing)`),
      ...r.changed.map(c => `${c.name} ${c.have} (lock ${c.want})`),
    ];
    const more = items.length > limit ? `, +${items.length - limit} more` : '';
    parts.push(
      `node_modules does not match package-lock.json: ${
        r.missing.length
      } missing, ${r.changed.length} with another version: ${items
        .slice(0, limit)
        .join(', ')}${more}`,
    );
  }
  if (!parts.length) return null;
  const fix = r.link
    ? 'rm node_modules (the link only), then npm ci'
    : 'npm ci';
  return `${parts.join(
    '; ',
  )}. A local test failure can then be an install fault. Fix: ${fix}.`;
}
