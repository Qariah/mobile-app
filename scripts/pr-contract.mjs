#!/usr/bin/env node
// @ai
//
// scripts/pr-contract.mjs — Gate 2 of Graph v2: the PR contract.
// ----------------------------------------------------------------
// The check `pr-contract` (.github/workflows/pr-contract.yml) reads the `### Verification`
// block of a PR body (docs/operations/graph-v2.md → "Gate 2 — the PR contract"):
//
//   Work order: #<n> | records
//   Size: records | S | M | L
//   Upstream: <verdict> — <ledger row, RFC, or none>
//   Tier 0/1: <command> — PASS | FAIL (a records PR: <command> — not run (records only))
//   Device cases: <case id> <device> PASS | PARTIAL | FAIL | NOT RUN — <reason>; …
//   Owner cases: <case ids | none>
//   Lane: session | train
//   Lane exemption: lab-only | audit-fix      (optional; owner, 2026-12-08, D6 A)
//
// It checks:
//   1. The block has each line, and each value has its form.
//   2. Work order #n: the issue is open, has the label `work-order`, has a valid
//      `### Work order` block, names the PR's branch, and has the same size.
//      Work order records: the PR changes records paths only (scripts/work-lib.mjs →
//      isRecordsPath(), the same rule as the edit hook).
//   3. Tier 0/1 says PASS. A records PR may say `not run (records only)`.
//   4. Device cases: the PR lists at least each agent Stage 2 case that the changed
//      paths map to. THE AREA MAP: `verify.cases` of docs/operations/auto-sprint-policy.json
//      points to the case catalog; the map itself is the table "Choose the cases for a
//      change" of docs/operations/regression-test-plan.md. This script parses that table
//      and the catalog, so the map has one source. A listed agent P0 case with FAIL fails
//      the check (verify.cases.blockOn). NOT RUN — <reason> counts as listed.
//      Under Lane: session (L3, owner 2026-12-10), each listed agent P0 case must PASS on at
//      least ONE platform of rule 7. Each other platform needs a row NOT RUN (or PARTIAL)
//      with a reason: the nightly build runs it. A P0 case with no PASS on any platform
//      passes only under Lane: train, and since D1 A (2026-12-12) only an upstream sync
//      takes Lane: train (PR #1177).
//      PARTIAL — <reason> counts as listed, as NOT RUN does, and it is not a PASS (#1387).
//      A PR that changes only scripts/ and docs/ maps to no case. Its Device cases line
//      may be free text (for example "none: a script change"): a line that does not parse
//      is a note, not an error (owner, 2026-12-08, D6 A; 15 of ~90 PR heads were red on it).
//   5. Lane: train only for an upstream sync (adopt.upstreamSync.branchPattern or label).
//      Owner, 2026-12-12, D1 A (proposal https://claude.ai/artifact/LnEWkVHLS3J3LzUu5UkaCs):
//      a PR merges when CI passes. No PR waits for the train. A PR that changes ios/,
//      android/, native code under modules/, plugins/, the dependencies of package.json or a
//      lock file (scripts/lib/lane-rule.mjs) takes Lane: session too: the check writes a
//      note, and the nightly build of the head tests it. Lane: train on a PR that is not an
//      upstream sync is an error: nothing adopts it any more. An upstream sync keeps its own
//      build, so it still needs Lane: train.
//      History: L3 (owner, 2026-12-10) made the native paths, the dependencies and the lock
//      files the only train paths. Before L3 the seam paths (adopt.upstreamSync.seamPaths)
//      forced the train lane too.
//      The exemption (owner, 2026-12-08, D6 A): `Lane exemption: lab-only | audit-fix`. The
//      line still parses. Since D1 A it can cover nothing: the only train path that is left
//      is an upstream sync, and the exemption never covers an upstream sync.
//
//   node scripts/pr-contract.mjs --pr=<n> [--advisory] [--json]
//   node scripts/pr-contract.mjs cases --base=<ref> --head=<ref> [--json]
//       read-only, for the nightly build (W4): the cases that the changes base..head map to,
//       {"areas":[…], "cases":[{"id","area","pri","platforms":["android","ios"]}], "owner":[…],
//        "native":[…], "train":[…]}  ("train" = "native", kept for old callers).
//       Platforms follow rule 7 of "Choose the cases for a change": a P0 case runs on both;
//       a P1 or P2 case runs on the platform that its Who names, else on Android.
//   node scripts/pr-contract.mjs --body-file=<f> --files=<a,b | @list.txt> --branch=<b>   (offline;
//       a #n work order is then not read: pass --order-file=<issue JSON> for it)
//
// --advisory prints the result and exits 0 (the first three days, see the workflow).
// Exit: 0 pass (or advisory), 1 the contract fails, 2 usage or GitHub error.

import {readFileSync} from 'node:fs';
import {trainPathReason} from './lib/lane-rule.mjs';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  LANES,
  SIZES,
  UPSTREAM_VERDICTS,
  WORK_ORDER_LABEL,
  isRecordsPath,
  parseDeviceCases,
  parseVerificationBlock,
  parseWorkOrderBlock,
  validateWorkOrder,
} from './work-lib.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The Tier 0/1 value of a records PR whose tests did not run. */
export const RECORDS_NOT_RUN = /\b(not run|none)\b[^\n]*\brecords\b/i;
export const PLAN_FILE = 'docs/operations/regression-test-plan.md';
export const POLICY_FILE = 'docs/operations/auto-sprint-policy.json';
export const DEP_KEYS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'overrides',
  'resolutions',
];

// ---------------------------------------------------------------------------
// The area map and the case catalog.

/** Split a Markdown table row into cells; a | inside backticks does not split. */
export function splitRow(line) {
  const cells = [];
  let cur = '';
  let tick = false;
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (const ch of s) {
    if (ch === '`') tick = !tick;
    if (ch === '|' && !tick) {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * The path cell of one map row as {include:[token], exclude:[token]}. A backticked token
 * outside parentheses is an include. A token inside "(not …)" is an exclude. A token in
 * another parenthesis is a note (for example "(the other files: `index.ts`, …)") and is
 * not used, because a bare file name there would match every file of that name.
 */
export function pathTokens(cell) {
  const include = [];
  const exclude = [];
  let depth = 0;
  let paren = '';
  let tick = false;
  let tok = '';
  for (let i = 0; i < cell.length; i++) {
    const ch = cell[i];
    if (ch === '`') {
      if (tick) {
        if (depth === 0) include.push(tok);
        else if (/^not\b/.test(paren.trim())) exclude.push(tok);
        tok = '';
      }
      tick = !tick;
      continue;
    }
    if (tick) {
      tok += ch;
      continue;
    }
    if (ch === '(') {
      if (depth === 0) paren = '';
      depth++;
    } else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth > 0) paren += ch;
  }
  return {include, exclude};
}

function globRe(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp(`^${esc}${glob.endsWith('/') ? '' : '$'}`);
}

/** True when the changed path matches one map token. */
export function tokenMatches(token, path) {
  const t = token.trim();
  if (!t) return false;
  if (!t.includes('/')) {
    // A bare file name (`withQariahAndroidShortcuts.js`) matches that base name.
    // A word with no dot (`homeRowConfig`, `persist(`) names code, not a path.
    if (!/\.[A-Za-z0-9]+$/.test(t)) return false;
    return path === t || path.endsWith(`/${t}`);
  }
  if (t.includes('*')) return globRe(t).test(path);
  if (t.endsWith('/')) return path.startsWith(t);
  return path === t;
}

const ID_RE = /\b([A-Z][A-Z0-9]*)-(\d{2,})\b/g;

/** Case ids in a cell, with "X-03 to X-09" ranges expanded. */
export function caseIds(cell) {
  const out = [];
  const s = String(cell || '');
  const range = /\b([A-Z][A-Z0-9]*)-(\d{2,})\s+to\s+\1-(\d{2,})\b/g;
  let m;
  while ((m = range.exec(s))) {
    const w = m[2].length;
    for (let k = Number(m[2]); k <= Number(m[3]); k++)
      out.push(`${m[1]}-${String(k).padStart(w, '0')}`);
  }
  for (const x of s.matchAll(ID_RE)) out.push(`${x[1]}-${x[2]}`);
  return [...new Set(out)];
}

/** Parse the plan file: {rows:[{include, exclude, areas, extras}], cases:{id:{area, pri, who, when}}}. */
export function parsePlan(md) {
  const lines = String(md).split('\n');
  // The case catalog: every table row whose first cell starts with a case id.
  const cases = {};
  for (const line of lines) {
    if (!/^\|\s*[A-Z][A-Z0-9]*-\d{2,}/.test(line)) continue;
    const c = splitRow(line);
    if (c.length < 7) continue;
    const id = (/^([A-Z][A-Z0-9]*-\d{2,})/.exec(c[0]) || [])[1];
    if (!id || cases[id]) continue;
    cases[id] = {
      id,
      area: id.split('-')[0],
      pri: c[c.length - 4],
      who: c[c.length - 3],
      when: c[c.length - 1],
    };
  }
  const areas = new Set(Object.values(cases).map(x => x.area));

  // The map: the table under "### Choose the cases for a change".
  const rows = [];
  const start = lines.findIndex(l =>
    /^#{2,4}\s+Choose the cases for a change/.test(l),
  );
  if (start >= 0) {
    let inTable = false;
    for (const line of lines.slice(start + 1)) {
      if (/^#{1,4}\s/.test(line)) break;
      if (/^\|\s*Changed path/.test(line)) {
        inTable = true;
        continue;
      }
      if (!inTable) continue;
      if (!line.startsWith('|')) {
        if (rows.length) break;
        continue;
      }
      if (/^\|\s*-/.test(line)) continue;
      const [pathCell, areaCell = '', extraCell = ''] = splitRow(line);
      const {include, exclude} = pathTokens(pathCell);
      const rowAreas = (areaCell.match(/\b[A-Z][A-Z0-9]{1,5}\b/g) || []).filter(
        a => areas.has(a),
      );
      rows.push({
        include,
        exclude,
        areas: rowAreas,
        extras: caseIds(extraCell),
      });
    }
  }
  return {rows, cases};
}

/** True when the case is run by an agent (a split value with an agent part counts). */
export const isAgentCase = c =>
  /^agent\b/i.test(c.who) || /\bagent\b/i.test(c.who);
export const isOwnerCase = c => /\bowner\b/i.test(c.who);
export const isStage2 = c => /Stage 2/i.test(c.when);

/**
 * The cases that the changed paths map to.
 * @returns {{agent:string[], owner:string[], hits:{path:string, areas:string[], extras:string[]}[]}}
 */
export function requiredCases(files, plan) {
  const ids = new Set();
  const hits = [];
  for (const path of files) {
    const hitAreas = new Set();
    const hitExtras = new Set();
    for (const row of plan.rows) {
      const inc = row.include.find(t => tokenMatches(t, path));
      if (!inc) continue;
      const excluded = row.exclude.some(
        x =>
          tokenMatches(x, path) ||
          (inc.endsWith('/') && tokenMatches(inc + x, path)),
      );
      if (excluded) continue;
      row.areas.forEach(a => hitAreas.add(a));
      row.extras.forEach(e => hitExtras.add(e));
    }
    if (!hitAreas.size && !hitExtras.size) continue;
    hits.push({path, areas: [...hitAreas], extras: [...hitExtras]});
    for (const c of Object.values(plan.cases))
      if (hitAreas.has(c.area)) ids.add(c.id);
    hitExtras.forEach(e => ids.add(e));
  }
  const all = [...ids].map(id => plan.cases[id]).filter(Boolean);
  const sort = a => a.sort((x, y) => x.localeCompare(y, 'en', {numeric: true}));
  return {
    agent: sort(all.filter(c => isAgentCase(c) && isStage2(c)).map(c => c.id)),
    owner: sort(all.filter(c => isOwnerCase(c) && isStage2(c)).map(c => c.id)),
    hits,
  };
}

// ---------------------------------------------------------------------------
// Train paths.

function depsChanged(pkgBase, pkgHead) {
  let a;
  let b;
  try {
    a = JSON.parse(pkgBase || '{}');
    b = JSON.parse(pkgHead || '{}');
  } catch {
    return true; // a package.json that does not parse: treat it as a dependency change
  }
  return DEP_KEYS.some(
    k => JSON.stringify(a[k] || {}) !== JSON.stringify(b[k] || {}),
  );
}

/**
 * The native and dependency changes of this PR (empty when none): ios/, android/, native
 * module code, config plugins, the dependencies of package.json, lock files (L3). Since D1 A
 * (owner, 2026-12-12) they need no train lane: the check notes them, and the nightly build
 * tests them.
 */
export function nativeReasons({files, policy, pkgBase, pkgHead}) {
  const out = [];
  for (const p of files) {
    const why = trainPathReason(p, policy);
    if (why) out.push(why);
  }
  if (files.includes('package.json') && depsChanged(pkgBase, pkgHead))
    out.push('package.json (dependencies)');
  return out;
}

/**
 * The reasons that make this PR a train PR (empty when none). Since D1 A (owner, 2026-12-12)
 * only an upstream sync is a train PR: it keeps its own build.
 */
export function trainReasons({branch, labels = [], policy}) {
  const out = [];
  const sync = policy?.adopt?.upstreamSync || {};
  if (sync.branchPattern && new RegExp(sync.branchPattern).test(branch || ''))
    out.push(`branch ${branch} (upstream sync)`);
  if (sync.label && labels.includes(sync.label))
    out.push(`label ${sync.label} (upstream sync)`);
  return out;
}

// ---------------------------------------------------------------------------
// The Lane exemption (owner, 2026-12-08, D6 A).

export const LANE_EXEMPTIONS = ['lab-only', 'audit-fix'];
/** A lab file: the lab switch module and its tests (config/qariahLabUxPreview.ts, #1239). */
export const LAB_FILE = /^config\/(?:__tests__\/)?qariahLab[\w.-]*$/;
/** True when a PR changes only scripts/ and docs/ (the free-text Device cases line). */
export const scriptsDocsOnly = files =>
  files.length > 0 &&
  files.every(f => f.startsWith('scripts/') || f.startsWith('docs/'));

/**
 * Why the Lane exemption does not apply ([] = it applies). `train` = trainReasons(),
 * `good` = the parsed Device cases rows.
 */
export function exemptionProblems({exemption, train, good}) {
  const out = [];
  if (!LANE_EXEMPTIONS.includes(exemption)) {
    out.push(
      `Lane exemption "${exemption}" is not one of ${LANE_EXEMPTIONS.join(
        ' | ',
      )}.`,
    );
    return out;
  }
  // Since L3 (2026-12-10) a lab file is no train path, so a lab PR needs no exemption. Since
  // D1 A (2026-12-12) the only train path that is left is an upstream sync, outside it.
  if (train.length)
    out.push(
      `Lane exemption ${exemption} covers lab files only, not ${train
        .slice(0, 3)
        .join('; ')}.`,
    );
  if (!good.some(x => x.status === 'PASS'))
    out.push(
      `Lane exemption ${exemption} needs the PR's own device case with a PASS on the Device cases line.`,
    );
  return out;
}

// ---------------------------------------------------------------------------
// The contract.

/**
 * Pure. Returns {ok, errors, warnings, notes, required}.
 * @param {{body:string, files:string[], branch:string, labels?:string[], issue?:object|null,
 *   policy:object, plan:{rows,cases}, pkgBase?:string, pkgHead?:string}} pr
 *   issue: the work-order issue {number, state, labels:[{name}], body}, or null when not read.
 */
export function evaluate(pr) {
  const errors = [];
  const warnings = [];
  const notes = [];
  const files = pr.files || [];
  const v = parseVerificationBlock(pr.body);
  const required = requiredCases(files, pr.plan);
  const train = trainReasons(pr);
  const native = nativeReasons(pr);
  if (!v) {
    errors.push(
      'The PR body has no `### Verification` block. Copy it from .github/pull_request_template.md.',
    );
    return {ok: false, errors, warnings, notes, required, train, native};
  }
  const missing = [
    'work order',
    'size',
    'upstream',
    'tier 0/1',
    'device cases',
    'owner cases',
    'lane',
  ].filter(k => !v[k]);
  for (const k of missing)
    errors.push(`The Verification block has no \`${k}:\` value.`);

  // Size and work order.
  const size = (v.size || '').trim();
  if (size && !SIZES.includes(size))
    errors.push(`Size "${size}" is not one of ${SIZES.join(' | ')}.`);
  const wo = (v['work order'] || '').trim();
  if (wo === 'records') {
    if (size && size !== 'records')
      errors.push(
        `Work order is records, so Size must be records (got ${size}).`,
      );
    const notRecords = files.filter(f => !isRecordsPath(f));
    if (notRecords.length)
      errors.push(
        `A records PR changes records paths only. These are not records paths: ${notRecords
          .slice(0, 10)
          .map(f => `\`${f}\``)
          .join(', ')}${
          notRecords.length > 10 ? ` and ${notRecords.length - 10} more` : ''
        }. Open a work order: node scripts/work-start.mjs.`,
      );
  } else if (wo) {
    const n = (/^#(\d+)$/.exec(wo) || [])[1];
    if (!n) errors.push(`Work order "${wo}" is not #<n> or records.`);
    else if (size === 'records')
      errors.push('Size records needs `Work order: records`, not an issue.');
    else if (pr.issue === undefined)
      notes.push(`Work order #${n} was not read (offline run).`);
    else if (!pr.issue) errors.push(`Work order #${n} does not exist.`);
    else {
      const i = pr.issue;
      const labelNames = (i.labels || []).map(l => (l && l.name) || l);
      if (i.pull_request)
        errors.push(`#${n} is a pull request, not a work-order issue.`);
      if (i.state !== 'open') errors.push(`Work order #${n} is not open.`);
      if (!labelNames.includes(WORK_ORDER_LABEL))
        errors.push(`#${n} has no label \`${WORK_ORDER_LABEL}\`.`);
      const block = parseWorkOrderBlock(i.body);
      const wv = validateWorkOrder(block);
      if (!block) errors.push(`#${n} has no \`### Work order\` block.`);
      else {
        for (const e of wv.errors) errors.push(`Work order #${n}: ${e}.`);
        if (block.branch !== pr.branch)
          errors.push(
            `Work order #${n} names branch \`${block.branch}\`, but this PR's branch is \`${pr.branch}\`. ` +
              `Run node scripts/work-start.mjs --order=${n} --rebind in the PR's worktree.`,
          );
        if (size && block.size && block.size !== size)
          errors.push(
            `Size ${size} differs from the size of work order #${n} (${block.size}).`,
          );
      }
    }
  }

  // Upstream.
  if (v.upstream) {
    const verdict = v.upstream.split(/\s+[—-]\s+/)[0].trim();
    if (!UPSTREAM_VERDICTS.includes(verdict))
      errors.push(
        `Upstream "${verdict}" is not one of ${UPSTREAM_VERDICTS.join(' | ')}.`,
      );
  }

  // Tier 0/1. A records PR may say that its tests did not run: it changes records paths
  // only (checked above), and the CI checks still run on it. 2026-11-29: the digest PRs
  // #1206, #1209 and #1241 waited because their line said `not run (records only)`
  // (work order #1287).
  const tier = v['tier 0/1'] || '';
  if (tier) {
    if (/\bFAIL\b/.test(tier)) errors.push(`Tier 0/1 failed: ${tier}`);
    else if (wo === 'records' && RECORDS_NOT_RUN.test(tier)) {
      /* allowed */
    } else if (!/[—-]\s*PASS\b/.test(tier))
      errors.push(
        wo === 'records'
          ? 'Tier 0/1 must be `<command> — PASS` or `<command> — not run (records only)`.'
          : 'Tier 0/1 must be `<command> — PASS`.',
      );
  }

  // Device cases.
  const listed = parseDeviceCases(v['device cases']);
  // A scripts/ and docs/ PR maps to no case, so its line may be free text (D6 A).
  const freeText = scriptsDocsOnly(files) && required.agent.length === 0;
  for (const b of listed.filter(x => x.bad))
    (freeText ? notes : errors).push(
      freeText
        ? `Device cases: "${b.raw}" is free text; a scripts/ and docs/ PR may say so.`
        : `Device cases: "${b.raw}" is not \`<case id> <device> PASS | PARTIAL | FAIL | NOT RUN — <reason>\`.`,
    );
  const good = listed.filter(x => !x.bad);
  const listedIds = new Set(good.map(x => x.id));
  const absent = required.agent.filter(id => !listedIds.has(id));
  if (absent.length)
    errors.push(
      `Device cases: the changed paths map to ${required.agent.length} agent Stage 2 case(s); ` +
        `the PR does not list ${absent.join(
          ', ',
        )}. List each one (NOT RUN — <reason> is allowed).`,
    );
  for (const x of good) {
    const c = pr.plan.cases[x.id];
    if (!c) warnings.push(`Device cases: ${x.id} is not in the case catalog.`);
    if ((x.status === 'NOT RUN' || x.status === 'PARTIAL') && !x.reason)
      errors.push(`Device cases: ${x.id} is ${x.status} with no reason.`);
    if (x.status === 'FAIL' && c && /P0/.test(c.pri))
      errors.push(
        `Device cases: ${x.id} is a P0 case and it FAILED (verify.cases.blockOn).`,
      );
    else if (x.status === 'FAIL')
      warnings.push(
        `Device cases: ${x.id} FAILED. A P1 or P2 FAIL needs a TECH_DEBT row.`,
      );
  }

  // L3 (owner, 2026-12-10): under Lane: session a P0 case needs a PASS on ONE platform that
  // rule 7 gives it. Each other platform needs a row NOT RUN (or PARTIAL) with a reason: the
  // nightly build runs it. A P0 case with no PASS at all fails, except under Lane: train,
  // and since D1 A (2026-12-12) only an upstream sync takes Lane: train.
  // Before L3 it needed a PASS on both platforms (PR #1177 merged under Lane: session with
  // every iPhone P0 case NOT RUN).
  if ((v.lane || '').trim() !== 'train') {
    const byId = new Map();
    for (const x of good) {
      if (!byId.has(x.id)) byId.set(x.id, []);
      byId.get(x.id).push(x);
    }
    for (const [id, rows] of byId) {
      const c = pr.plan.cases[id];
      if (!c || !/P0/.test(c.pri) || !isAgentCase(c)) continue;
      const passed = new Set(
        rows
          .filter(r => r.status === 'PASS')
          .map(r => devicePlatform(r.device)),
      );
      const missing = casePlatforms(c).filter(p => !passed.has(p));
      if (!missing.length) continue;
      const excused = p =>
        rows.some(
          r =>
            devicePlatform(r.device) === p &&
            (r.status === 'NOT RUN' || r.status === 'PARTIAL') &&
            r.reason,
        );
      if (passed.size && missing.every(excused)) {
        notes.push(
          `Device cases: ${id} passed on ${[...passed].join(
            ' and ',
          )}; ${missing.join(
            ' and ',
          )} is NOT RUN with a reason: the nightly build runs it (L3, D1 A).`,
        );
        continue;
      }
      // D1 A (owner, 2026-12-12): a PR merges on green CI, and the nightly build is the
      // first device run. A P0 case that is NOT RUN or PARTIAL with a reason on every
      // platform is a note, not an error. A case that is not listed stays an error.
      if (!passed.size && missing.every(excused)) {
        notes.push(
          `Device cases: ${id} (P0) is NOT RUN with a reason on ${missing.join(
            ' and ',
          )}: the nightly build runs it before the internal beta (D1 A, 2026-12-12).`,
        );
        continue;
      }
      const notRun = rows
        .filter(r => r.status !== 'PASS')
        .map(r => `${r.status} on ${r.device}`);
      errors.push(
        `Device cases: ${id} is a P0 case with no PASS on ${missing.join(
          ' and ',
        )}` +
          (notRun.length ? ` (${notRun.join(', ')})` : ' (not listed there)') +
          (passed.size
            ? '. List the other platform as `NOT RUN — <reason>` (L3), or run it there.'
            : '. List each platform as `<case> <device> NOT RUN — <reason>` (the nightly build runs it, D1 A), or run it.'),
      );
    }
  }

  // Owner cases.
  const owner = (v['owner cases'] || '').trim();
  if (required.owner.length && /^none\b/i.test(owner))
    warnings.push(
      `Owner cases: the changed paths map to owner cases ${required.owner.join(
        ', ',
      )}; the PR says none.`,
    );

  // Lane.
  const lane = (v.lane || '').trim();
  if (lane && !LANES.includes(lane))
    errors.push(`Lane "${lane}" is not one of ${LANES.join(' | ')}.`);
  const exemption = (v['lane exemption'] || '').trim().split(/\s+/)[0] || '';
  let exempt = false;
  if (exemption && train.length && lane === 'session') {
    const why = exemptionProblems({
      exemption: exemption.toLowerCase(),
      files,
      train,
      good,
      policy: pr.policy,
    });
    if (why.length) errors.push(...why);
    else {
      exempt = true;
      notes.push(
        `Lane session by the exemption ${exemption.toLowerCase()} (D6 A): the train paths are lab files only, and the PR's own case passed.`,
      );
    }
  }
  if (
    train.length &&
    lane !== 'train' &&
    !exempt &&
    !(exemption && lane === 'session')
  )
    errors.push(
      `Lane must be train: the PR is an upstream sync (${train.join(
        '; ',
      )}). An upstream sync keeps its own build (D1 A).`,
    );
  if (!train.length && lane === 'train')
    errors.push(
      'Lane train is for an upstream sync only (owner, 2026-12-12, D1 A). Set `Lane: session`: the session merges the PR when every check on its head commit passes, and the nightly build tests it.',
    );
  if (native.length && lane !== 'train')
    notes.push(
      `Native or dependency change (${native.slice(0, 5).join('; ')}${
        native.length > 5 ? '; …' : ''
      }): it merges on green CI, and the nightly build tests it on both platforms (D1 A).`,
    );

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    notes,
    required,
    train,
    native,
  };
}

/** The Markdown report. */
export function report(r, {advisory = false} = {}) {
  const out = [];
  const state = r.ok
    ? 'PASS'
    : advisory
      ? 'FAIL (advisory: it does not block yet)'
      : 'FAIL';
  out.push(`## pr-contract: ${state}`, '');
  if (r.errors.length)
    out.push('**Errors**', ...r.errors.map(e => `- ${e}`), '');
  if (r.warnings.length)
    out.push('**Warnings**', ...r.warnings.map(e => `- ${e}`), '');
  if (r.notes.length) out.push('**Notes**', ...r.notes.map(e => `- ${e}`), '');
  out.push(
    `Required agent device cases: ${
      r.required.agent.length ? r.required.agent.join(', ') : 'none'
    }`,
    `Owner cases of the changed areas: ${
      r.required.owner.length ? r.required.owner.join(', ') : 'none'
    }`,
    `Native or dependency changes: ${
      r.native && r.native.length ? r.native.join('; ') : 'none'
    }`,
    `Upstream sync (Lane: train): ${
      r.train && r.train.length ? r.train.join('; ') : 'no'
    }`,
  );
  if (r.required.hits.length)
    out.push(
      '',
      '<details><summary>Which path maps to which area</summary>',
      '',
      ...r.required.hits.map(
        h => `- \`${h.path}\` → ${[...h.areas, ...h.extras].join(', ')}`,
      ),
      '</details>',
    );
  out.push(
    '',
    'Contract: docs/operations/graph-v2.md → "Gate 2 — the PR contract".',
  );
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// CLI.

/** The platform of a device name in the `Device cases:` line, or null. */
export function devicePlatform(device) {
  const d = String(device || '').toLowerCase();
  if (/iphone|ipad|ios/.test(d)) return 'ios';
  if (/pixel|a10s|galaxy|android|emulator/.test(d)) return 'android';
  return null;
}

/** Rule 7: the platforms of one agent case. */
export function casePlatforms(c) {
  if (/P0/.test(c.pri)) return ['android', 'ios'];
  const who = String(c.who || '');
  const a = /agent[^,;]*\b(Android|emulator|Pixel|A10s)\b/i.test(who);
  const i = /agent[^,;]*\b(iOS|iPhone|iPad|simulator)\b/i.test(who);
  if (a && !i) return ['android'];
  if (i && !a) return ['ios'];
  return ['android'];
}

/** The `cases` command: the cases of a git range, for the nightly build. */
export function casesForRange(files, plan, policy) {
  const r = requiredCases(files, plan);
  const areas = [...new Set(r.hits.flatMap(h => h.areas))].sort();
  return {
    areas,
    cases: r.agent.map(id => {
      const c = plan.cases[id];
      return {id, area: c.area, pri: c.pri, platforms: casePlatforms(c)};
    }),
    owner: r.owner,
    native: nativeReasons({files, policy}),
    // Kept for old callers: before D1 A (2026-12-12) these were the train paths.
    train: nativeReasons({files, policy}),
    files: files.length,
  };
}

function parseFlags(argv) {
  const f = {};
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/s.exec(a);
    if (m) f[m[1]] = m[2] ?? true;
  }
  return f;
}

async function fromGitHub(n) {
  const {GH_REPO, ghApi} = await import('./lib/triage-common.mjs');
  const pr = ghApi(`repos/${GH_REPO}/pulls/${n}`);
  const fileRows = ghApi(`repos/${GH_REPO}/pulls/${n}/files`, {paginate: true});
  const files = [
    ...new Set(
      fileRows.flatMap(f => [f.filename, f.previous_filename].filter(Boolean)),
    ),
  ];
  const content = (path, ref) => {
    try {
      const c = ghApi(`repos/${GH_REPO}/contents/${path}`, {query: {ref}});
      return Buffer.from(c.content || '', 'base64').toString('utf8');
    } catch (e) {
      if (e.notFound) return '';
      throw e;
    }
  };
  let pkgBase = '';
  let pkgHead = '';
  if (files.includes('package.json')) {
    pkgBase = content('package.json', pr.base.sha);
    pkgHead = content('package.json', pr.head.sha);
  }
  const body = pr.body || '';
  const v = parseVerificationBlock(body);
  const order = v && /^#(\d+)$/.exec((v['work order'] || '').trim());
  let issue;
  if (order) {
    try {
      issue = ghApi(`repos/${GH_REPO}/issues/${order[1]}`);
    } catch (e) {
      if (!e.notFound) throw e;
      issue = null;
    }
  }
  return {
    body,
    files,
    branch: pr.head.ref,
    labels: (pr.labels || []).map(l => l.name),
    issue,
    pkgBase,
    pkgHead,
  };
}

export async function main(argv = process.argv.slice(2)) {
  const f = parseFlags(argv);
  const root = f.root && f.root !== true ? String(f.root) : REPO;
  const plan = parsePlan(readFileSync(join(root, PLAN_FILE), 'utf8'));
  const policy = JSON.parse(readFileSync(join(root, POLICY_FILE), 'utf8'));
  if (!plan.rows.length || !Object.keys(plan.cases).length) {
    console.error(
      `pr-contract: cannot read the area map or the catalog of ${PLAN_FILE}`,
    );
    return 2;
  }
  if (argv[0] === 'cases') {
    if (!f.base || !f.head) {
      console.error('pr-contract cases: pass --base=<ref> --head=<ref>');
      return 2;
    }
    const {execFileSync} = await import('node:child_process');
    const out = execFileSync(
      'git',
      ['-C', root, 'diff', '--name-only', String(f.base), String(f.head)],
      {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
    );
    const files = out.split('\n').filter(Boolean);
    const r = casesForRange(files, plan, policy);
    if (f.json) console.log(JSON.stringify(r));
    else
      console.log(
        `areas: ${r.areas.join(', ') || 'none'}\n` +
          r.cases
            .map(c => `${c.id} ${c.pri} ${c.platforms.join('+')}`)
            .join('\n') +
          `\nowner: ${r.owner.join(', ') || 'none'}`,
      );
    return 0;
  }
  let input;
  if (f.pr) {
    input = await fromGitHub(Number(f.pr));
  } else if (f['body-file']) {
    const list = String(f.files || '');
    const files = list.startsWith('@')
      ? readFileSync(list.slice(1), 'utf8').split('\n')
      : list.split(',');
    input = {
      body: readFileSync(String(f['body-file']), 'utf8'),
      files: files.map(x => x.trim()).filter(Boolean),
      branch: String(f.branch || ''),
      labels: f.labels ? String(f.labels).split(',') : [],
      issue: f['order-file']
        ? JSON.parse(readFileSync(String(f['order-file']), 'utf8'))
        : undefined,
    };
  } else {
    console.error(
      'pr-contract: pass --pr=<n>, or --body-file=<f> --files=<list> --branch=<b>',
    );
    return 2;
  }
  const r = evaluate({...input, policy, plan});
  const advisory = !!f.advisory;
  if (f.json) console.log(JSON.stringify(r, null, 2));
  else console.log(report(r, {advisory}));
  return r.ok || advisory ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(
    code => process.exit(code),
    e => {
      console.error(`pr-contract: ${e.message}`);
      process.exit(2);
    },
  );
}
