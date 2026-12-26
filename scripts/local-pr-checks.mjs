#!/usr/bin/env node
// @ai
//
// scripts/local-pr-checks.mjs
// ---------------------------
// Decide whether a draft PR's checks are "green" for the daily auto-sprint's
// adoption rule (`adopt.requireChecksGreen` in docs/operations/auto-sprint-policy.json).
//
// The answer comes from GitHub's check rollup, the newest run of each check only
// (newestChecks; an older run that a later run replaced does not count):
//   - SUCCESS / SKIPPED / NEUTRAL → ok;
//   - a check still running → not green yet;
//   - a failed check of a workflow in `adopt.advisoryWorkflows` (review agent,
//     EAS preview) → reported, does not block (check-ci-health reports it as WARN);
//   - any other failed check → not green.
// The PR must also be MERGEABLE against its base.
//
// A check that a GitHub billing stop ended counts as passed when the head commit has the
// `local-ci` status of `ci-local.mjs --attest` (owner, 2026-12-21: "Make local ci a perm
// backup"; the rule: scripts/lib/local-ci-backup.mjs).
//
// Usage:
//   node scripts/local-pr-checks.mjs --pr=463 [--pr=456] [--json]
// Exit 0 when every PR is green, 1 when any is not, 2 on a usage or read error.

import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {
  billingReason,
  checkRunId,
  withLocalCi,
} from './lib/local-ci-backup.mjs';
/* global SharedArrayBuffer, Atomics -- Node globals; the shared ESLint env is the RN app's */

const REPO = 'omar-zarka/qariah-v2';
const OK_CONCLUSIONS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);

// @ai The workflows of this checkout. A gate's `paths-ignore` comes from here, so the
// list cannot drift from the YAML (#1255).
const WORKFLOWS_DIR = fileURLToPath(
  new URL('../.github/workflows/', import.meta.url),
);

/**
 * @ai Turn one GitHub filter pattern into a RegExp. `**` matches any characters,
 * `*` any characters but `/`, `?` one character but `/`. A pattern with
 * another special character (`!`, `[`, `{`, `+`) returns null: the caller then
 * does not exempt the gate.
 */
export function globToRegExp(pattern) {
  if (/[![\]{}+]/.test(pattern)) return null;
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * @ai The YAML parser. js-yaml is only a transitive dependency, and a cloud
 * session has no node_modules (#1344, #1348): a static import then stops
 * records-pr-merge.mjs before it starts. Without js-yaml, parseWorkflowFilters
 * reads the two keys that readPathsIgnore needs.
 */
let yamlLoad;
function loadYaml() {
  if (yamlLoad === undefined) {
    try {
      yamlLoad = createRequire(import.meta.url)('js-yaml').load;
    } catch {
      yamlLoad = null;
    }
  }
  return yamlLoad;
}

const unquote = s => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * @ai A dependency-free read of a workflow file: the top-level `name`, and the
 * `paths` and `paths-ignore` block lists of `on.pull_request`. It returns the
 * same shape as js-yaml for these keys. Any other key is not read. A flow list
 * (`paths-ignore: [a, b]`) is not read: the gate then stays required.
 */
export function parseWorkflowFilters(text) {
  const doc = {};
  let section = null; // the key under `on:` that the current line is in
  let listKey = null;
  let listIndent = -1;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '');
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const t = line.trim();
    if (listKey && indent >= listIndent && t.startsWith('- ')) {
      doc.on.pull_request[listKey].push(unquote(t.slice(2)));
      continue;
    }
    listKey = null;
    if (indent === 0) {
      section = null;
      const m = /^(name|on|'on'|"on"):\s*(.*)$/.exec(t);
      if (m && m[1] === 'name') doc.name = unquote(m[2]);
      else if (m) {
        doc.on = {};
        section = 'on';
      }
      continue;
    }
    if (section === null) continue;
    if (indent === 2) {
      section = /^pull_request:\s*$/.test(t) ? 'pull_request' : 'on';
      if (section === 'pull_request') doc.on.pull_request = {};
      continue;
    }
    if (section === 'pull_request' && indent === 4) {
      // A `paths` filter in any form keeps the gate required (readPathsIgnore).
      if (/^paths:\s*\S/.test(t)) doc.on.pull_request.paths = [t];
      const m = /^(paths|paths-ignore):\s*$/.exec(t);
      if (m) {
        listKey = m[1];
        listIndent = indent;
        doc.on.pull_request[listKey] = [];
      }
    }
  }
  return doc;
}

/**
 * @ai Read `on.pull_request.paths-ignore` of each workflow, by workflow name.
 * A workflow with a `paths` filter too, or with no list, is left out: it is
 * always required.
 */
export function readPathsIgnore(dir = WORKFLOWS_DIR) {
  const out = {};
  const load = loadYaml();
  for (const f of readdirSync(dir)) {
    if (!/\.ya?ml$/.test(f)) continue;
    let doc;
    try {
      const text = readFileSync(`${dir}/${f}`, 'utf8');
      doc = load ? load(text) : parseWorkflowFilters(text);
    } catch {
      continue;
    }
    const pr = doc?.on?.pull_request;
    const ignore = pr?.['paths-ignore'];
    if (!doc?.name || !Array.isArray(ignore) || ignore.length === 0) continue;
    if (pr.paths) continue;
    out[doc.name] = ignore.map(String);
  }
  return out;
}

/**
 * @ai True when GitHub does not start the workflow for this PR: every changed
 * file matches one of its `paths-ignore` patterns. An empty or incomplete file
 * list, or a pattern that this matcher cannot read, gives false.
 */
export function ignoredByPaths(files, patterns, changedFiles) {
  if (!Array.isArray(files) || files.length === 0) return false;
  if (changedFiles != null && Number(changedFiles) !== files.length)
    return false;
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const res = patterns.map(globToRegExp);
  if (res.some(r => r === null)) return false;
  return files.every(f => res.some(r => r.test(f)));
}

/**
 * @ai The changed paths of a PR from the REST file list, with the old path of a
 * renamed file. A list that is not complete (fewer entries than `changedFiles`)
 * gives []: then judgePr exempts no gate.
 */
export function changedPaths(files, changedFiles) {
  if (!Array.isArray(files)) return [];
  if (Number.isInteger(changedFiles) && changedFiles !== files.length)
    return [];
  return files.flatMap(f =>
    f.previous_filename ? [f.filename, f.previous_filename] : [f.filename],
  );
}

/**
 * @ai Keep the newest run of each check (fix 1, owner "pipeline: go", 2026-11-30). The
 * rollup holds every run on the head commit. Before this, a run that a later run
 * replaced still counted: two CANCELLED `pr-contract` runs kept #1268 "not green"
 * beside the run that passed, and the train adopted no PR for days. The key is the
 * workflow and the check name. The rank is the workflow run id, then the job id, both
 * from the details URL (the job id alone is not enough: see rollupFromRest in
 * records-pr-merge.mjs), then startedAt. An entry with no rank counts as the newest
 * (a queued run). On a tie the later entry wins.
 */
export function newestChecks(rollup) {
  const rankOf = c => {
    const m = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(
      c.detailsUrl || c.targetUrl || '',
    );
    const t = Date.parse(c.startedAt || c.createdAt || '');
    if (m) return [Number(m[1]), Number(m[2]), Number.isFinite(t) ? t : 0];
    return Number.isFinite(t) ? [0, 0, t] : [Infinity, Infinity, Infinity];
  };
  const newer = (a, b) => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return true;
  };
  const best = new Map();
  for (const c of rollup || []) {
    const key = `${c.workflowName || ''}\u0000${c.name || c.context || ''}`;
    const rank = rankOf(c);
    const had = best.get(key);
    if (!had || newer(rank, had.rank)) best.set(key, {c, rank});
  }
  return [...best.values()].map(v => v.c);
}

/** Classify one check-rollup entry. */
export function classifyCheck(check, advisory) {
  const name = check.name || check.context;
  const wf = check.workflowName || name;
  const concl = String(check.conclusion || check.state || '').toUpperCase();
  if (OK_CONCLUSIONS.has(concl))
    return {wf, name, verdict: check.localCi ? 'local-ci' : 'ok'};
  if (check.billing && !advisory.has(wf)) return {wf, name, verdict: 'billing'};
  if (
    !concl ||
    concl === 'PENDING' ||
    concl === 'IN_PROGRESS' ||
    concl === 'QUEUED'
  )
    return {wf, name, verdict: 'pending'};
  return {
    wf,
    name,
    verdict: advisory.has(wf) ? 'advisory-fail' : 'fail',
  };
}

// @ai The file list of an upstream sync holds each patch: #1900 (916 files) passes Node's
// 1 MiB default, and the script then stopped with ENOBUFS (#1744).
export const GH_MAX_BUFFER = 256 * 1024 * 1024;

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: GH_MAX_BUFFER,
  });
}

/**
 * @ai The annotation text of a check. `api(path)` gives the parsed JSON of a REST path. A
 * read error gives '': the check then stays failed.
 */
export function readAnnotation(
  check,
  api = path => JSON.parse(gh(['api', path])),
) {
  const id = checkRunId(check);
  if (!id) return '';
  try {
    return api(`repos/${REPO}/check-runs/${id}/annotations`)
      .map(a => a.message)
      .join('\n');
  } catch {
    return '';
  }
}

/**
 * Read the PR. GitHub reports `mergeable: UNKNOWN` for a few seconds after the
 * base branch moves, while it recomputes. Retry that state before judging, or a
 * sound draft reads as not-green on the run right after any merge to main.
 */
function readPr(n, tries = 6, waitMs = 5000) {
  let pr;
  for (let i = 0; i < tries; i++) {
    pr = JSON.parse(
      gh([
        'pr',
        'view',
        String(n),
        '-R',
        REPO,
        '--json',
        'number,headRefOid,headRefName,baseRefName,mergeable,statusCheckRollup,changedFiles',
      ]),
    );
    // @ai The changed paths, for the paths-ignore rule of judgePr (#1255). `gh pr
    // view` gives only the new path of a renamed file, so read REST: a rename
    // from a code path into planning/ must keep the gates required.
    const rest = JSON.parse(
      gh([
        'api',
        '--paginate',
        '--slurp',
        `repos/${REPO}/pulls/${n}/files?per_page=100`,
      ]),
    ).flat();
    pr.files = changedPaths(rest, pr.changedFiles);
    delete pr.changedFiles; // changedPaths checked the count
    if (pr.mergeable !== 'UNKNOWN') return pr;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
  }
  return pr;
}

/**
 * Decide green / not green from a PR record (pure when `opts.pathsIgnore` is
 * given; the tests use it). `pr.files` (the changed paths) and
 * `pr.changedFiles` (their count) are optional.
 */
export function judgePr(pr, policy, opts = {}) {
  const advisory = new Set(policy?.adopt?.advisoryWorkflows || []);
  const checks = newestChecks(pr.statusCheckRollup).map(c =>
    classifyCheck(c, advisory),
  );
  const reasons = [];
  if (pr.mergeable !== 'MERGEABLE') reasons.push(`mergeable=${pr.mergeable}`);
  // @ai A gate that never started is not a pass. A draft whose last push came
  // before a gate existed has no run of that gate, and an empty rollup would
  // read as green. The list holds for PRs into qariah-main only: a PR into a
  // release branch runs that branch's copy of the workflows. In the seconds after a push, a gate
  // with no run yet also reads "did not start"; the verdict is NOT GREEN
  // either way.
  const required =
    !pr.baseRefName || pr.baseRefName === 'qariah-main'
      ? policy?.adopt?.requiredWorkflows || []
      : [];
  // @ai GitHub does not start a gate whose `paths-ignore` covers every changed
  // file (a digest-only PR, #1255). That gate is not required for this PR. A
  // gate that did run is still judged below: a failed run is a failure.
  let pathsIgnore = opts.pathsIgnore;
  const notRequired = [];
  for (const wf of required) {
    if (checks.some(c => c.wf === wf)) continue;
    if (Array.isArray(pr.files) && pr.files.length) {
      pathsIgnore ??= readPathsIgnore();
      if (ignoredByPaths(pr.files, pathsIgnore[wf], pr.changedFiles)) {
        notRequired.push(wf);
        continue;
      }
    }
    reasons.push(`${wf}: no check run (the gate did not start)`);
  }
  for (const c of checks) {
    if (c.verdict === 'fail') reasons.push(`${c.wf} / ${c.name}: failed`);
    if (c.verdict === 'billing')
      reasons.push(`${c.wf} / ${c.name}: ${billingReason(c.wf)}`);
    if (c.verdict === 'pending')
      reasons.push(`${c.wf} / ${c.name}: still running`);
  }
  return {
    pr: pr.number,
    head: pr.headRefOid,
    branch: pr.headRefName,
    green: reasons.length === 0,
    reasons,
    checks,
    notRequired,
  };
}

export function checkPr(n, policy) {
  const pr = readPr(n);
  pr.statusCheckRollup = withLocalCi(
    newestChecks(pr.statusCheckRollup),
    readAnnotation,
  );
  return judgePr(pr, policy);
}

function main() {
  const args = process.argv.slice(2);
  const prs = args
    .filter(a => a.startsWith('--pr='))
    .flatMap(a => a.slice(5).split(','))
    .filter(Boolean);
  const json = args.includes('--json');
  if (prs.length === 0) {
    console.error(
      'usage: node scripts/local-pr-checks.mjs --pr=<n>[,<n>] [--json]',
    );
    process.exit(2);
  }
  const policy = readPolicy();
  const results = prs.map(n => checkPr(n, policy));
  if (json) console.log(JSON.stringify(results, null, 2));
  else
    for (const r of results) {
      console.log(
        `PR #${r.pr} ${r.green ? 'GREEN' : 'NOT GREEN'} ${
          r.branch
        }@${r.head.slice(0, 8)}`,
      );
      for (const c of r.checks)
        console.log(`   ${c.verdict.padEnd(16)} ${c.wf} / ${c.name}`);
      for (const wf of r.notRequired)
        console.log(
          `   not required     ${wf} (paths-ignore covers each file)`,
        );
      for (const why of r.reasons) console.log(`   ✗ ${why}`);
    }
  process.exit(results.every(r => r.green) ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
