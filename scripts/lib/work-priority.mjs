// @ai
//
// scripts/lib/work-priority.mjs — the order in which the pipeline takes work.
// ---------------------------------------------------------------------------
// Owner decision 2026-12-10 ("A B C", then "L3"; plan
// https://claude.ai/artifact/945ScPN7Nn1tR9aNTSab31), decision A — bugs first.
// The train, the fix loop and the scoped pickup take work in this order:
//
//   1. open bugs with `severity:high` (or `severity:critical`) or `user-impacting`;
//   2. the other app bugs;
//   3. tech debt with a user effect or a deadline;
//   4. features (and tech debt with no user effect and no deadline);
//   5. pipeline, audit and process work.
//
// The label sets are in `workPriority` of docs/operations/auto-sprint-policy.json. This
// module holds the defaults, so a policy with no block gives the same order.
//
// An item is a PR or an issue: {number, labels:[name|{name}], title?, branch?, paths?}.
// `paths` (a PR's changed files), when known, wins: a PR that changes only pipeline paths
// (scripts/, docs/, .github/, .claude/, planning/) is pipeline work (class 5), also when
// a label says bug.

export const DEFAULT_WORK_PRIORITY = {
  urgentLabels: ['severity:critical', 'severity:high', 'user-impacting'],
  bugLabels: [
    'bug',
    'crash',
    'anr',
    'regression',
    'ux-regression',
    'sentry',
    'loop-actionable',
  ],
  bugLabelPrefixes: ['incident:'],
  bugBranchRe: '^(fix|hotfix|bugfix|triage)[/-]|^remediation/',
  bugTitleRe: '^(fix|hotfix)\\b',
  techDebtLabels: ['tech-debt', 'scoped'],
  techDebtTitleRe: '\\b(TD-\\d+|TECH_DEBT|tech debt)\\b',
  userEffectLabels: [
    'user-impacting',
    'severity:critical',
    'severity:high',
    'severity:medium',
  ],
  deadlineLabelPrefixes: ['deadline', 'due:'],
  featureLabels: ['enhancement', 'feature-request', 'brief:approved'],
  pipelineLabels: [
    'ops',
    'run-health',
    'monitoring',
    'documentation',
    'owner-queue',
    'triage-digest',
    'anomaly',
  ],
  pipelineBranchRe:
    '^(chore|ci|docs|ops|audit|pipeline|retro|dream|digest)[/-]|^qariah/(policy|pipeline|audit|retro|ci)-',
  pipelineTitleRe: '^(chore|ci|docs|ops|audit|pipeline|retro)\\b|^Guard for L-',
  pipelinePathPrefixes: [
    'scripts/',
    'docs/',
    '.github/',
    '.claude/',
    'planning/',
  ],
};

export const WORK_CLASS_NAMES = {
  1: 'urgent bug',
  2: 'app bug',
  3: 'tech debt with a user effect or a deadline',
  4: 'feature',
  5: 'pipeline, audit or process',
};

/** The rules: the policy block over the defaults. */
export function workPriorityRules(policy = {}) {
  return {...DEFAULT_WORK_PRIORITY, ...(policy.workPriority || {})};
}

const names = labels =>
  (labels || [])
    .map(l => String((l && l.name) || l || '').trim())
    .filter(Boolean);

/**
 * The work class of one item, 1 (first) to 5 (last), and why.
 * → {cls: 1..5, name, why}
 */
export function workClass(item = {}, policy = {}) {
  const r = workPriorityRules(policy);
  const labels = names(item.labels);
  const has = set => labels.find(l => (set || []).includes(l));
  const hasPrefix = set =>
    labels.find(l => (set || []).some(p => l.startsWith(p)));
  const title = String(item.title || '');
  const branch = String(item.branch || item.headRefName || '');
  const re = s => (s ? new RegExp(s, 'i') : null);
  const out = (cls, why) => ({cls, name: WORK_CLASS_NAMES[cls], why});

  const paths = Array.isArray(item.paths) ? item.paths : null;
  if (
    paths &&
    paths.length &&
    paths.every(p => r.pipelinePathPrefixes.some(pre => p.startsWith(pre)))
  )
    return out(5, 'it changes pipeline paths only');

  const urgent = has(r.urgentLabels);
  const bug =
    has(r.bugLabels) ||
    hasPrefix(r.bugLabelPrefixes) ||
    (re(r.bugBranchRe)?.test(branch) && `branch ${branch}`) ||
    (re(r.bugTitleRe)?.test(title) && 'the title says fix');
  if (bug && urgent) return out(1, `a bug (${bug}) with ${urgent}`);

  const pipeline =
    has(r.pipelineLabels) ||
    (re(r.pipelineBranchRe)?.test(branch) && `branch ${branch}`) ||
    (re(r.pipelineTitleRe)?.test(title) && 'the title names pipeline work');
  if (pipeline && !bug) return out(5, `pipeline work (${pipeline})`);
  if (bug) return out(2, `a bug (${bug})`);

  const debt =
    has(r.techDebtLabels) ||
    (re(r.techDebtTitleRe)?.test(title) && 'the title names tech debt');
  const effect = has(r.userEffectLabels) || hasPrefix(r.deadlineLabelPrefixes);
  if (debt && effect) return out(3, `tech debt (${debt}) with ${effect}`);
  if (pipeline) return out(5, `pipeline work (${pipeline})`);
  if (has(r.featureLabels))
    return out(4, `a feature (${has(r.featureLabels)})`);
  if (debt)
    return out(4, `tech debt (${debt}) with no user effect and no deadline`);
  return out(4, 'no bug, tech debt or pipeline mark: a feature');
}

/** Sort key: the class first, then the number (the oldest first). */
export function compareWork(a, b, policy = {}) {
  return (
    workClass(a, policy).cls - workClass(b, policy).cls ||
    Number(a.number) - Number(b.number)
  );
}

/**
 * The scoped pickup order (decision A over `scopedPickup`): group the issues by their
 * `bundle:<name>` label (no label = a bundle of one), then take the bundle with the best
 * class first, then the lowest `order:<n>` label, then the oldest. Inside a bundle the
 * issues keep the `order:<n>` order. An issue that pickable() refuses is left out.
 * issues = [{number, labels, title}] → [{bundle, cls, issues: [...]}]
 */
export function orderBundles(
  issues,
  policy = {},
  {mergedPrs = [], openPrs = null, holdLabels = []} = {},
) {
  const orderOf = i => {
    const l = names(i.labels).find(x => /^order:\d+$/.test(x));
    return l ? Number(l.slice(6)) : Infinity;
  };
  const bundleOf = i =>
    names(i.labels).find(x => x.startsWith('bundle:')) || `#${i.number}`;
  const by = new Map();
  for (const i of issues || []) {
    if (!pickable(i, {mergedPrs, openPrs, holdLabels}).ok) continue;
    const k = bundleOf(i);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(i);
  }
  const bundles = [...by.entries()].map(([bundle, list]) => {
    const sorted = [...list].sort(
      (a, b) => orderOf(a) - orderOf(b) || a.number - b.number,
    );
    return {
      bundle,
      cls: Math.min(...sorted.map(i => workClass(i, policy).cls)),
      order: Math.min(...sorted.map(orderOf)),
      oldest: Math.min(...sorted.map(i => i.number)),
      issues: sorted,
    };
  });
  return bundles.sort(
    (a, b) => a.cls - b.cls || a.order - b.order || a.oldest - b.oldest,
  );
}

// ---------------------------------------------------------------------------
// Stale work: a picker skips it (owner, 2026-12-10). #911 (label `fixed-in:5140`, fixed by
// PR #1177) was picked on 2026-12-03 and again on 2026-12-10. #1306 stayed open after its
// PR #1307 merged on 2026-12-06.

/** The `fixed-in:<build>` label of an item, or null. */
export function fixedInLabel(item = {}) {
  return names(item.labels).find(l => /^fixed-in:/.test(l)) || null;
}

/**
 * The issue numbers that a PR body links: the `Work order: #n` line, and `Closes`,
 * `Fixes`, `Resolves` or (with refs, the default) `Refs` #n.
 */
export function linkedIssues(body, {refs = true} = {}) {
  const text = String(body || '');
  const verbs = refs
    ? /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\s*:?\s*#(\d+)\b/gi
    : /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*#(\d+)\b/gi;
  const out = new Set();
  for (const m of text.matchAll(/^\s*Work order:\s*#(\d+)\b/gim))
    out.add(Number(m[1]));
  for (const m of text.matchAll(verbs)) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b);
}

/**
 * The merged PR (into qariah-main) that ends issue `n`, or null: its `Work order: #n` line,
 * or Closes, Fixes or Resolves #n. A `Refs #n` does not count: it names a part of the work.
 * prs = [{number, body, baseRefName?}]
 */
export function mergedPrFor(n, mergedPrs = []) {
  return (
    (mergedPrs || []).find(
      p =>
        (!p.baseRefName || p.baseRefName === 'qariah-main') &&
        linkedIssues(p.body, {refs: false}).includes(Number(n)),
    ) || null
  );
}

/**
 * The open PR that links issue `n` by any verb (`Refs` too) or by its `Work order: #n` line,
 * or null. An open PR means that the work is in flight. prs = [{number, body}] @ai
 */
export function openPrFor(n, openPrs = []) {
  return (
    (openPrs || []).find(p => linkedIssues(p.body).includes(Number(n))) || null
  );
}

/** The first label of `holdLabels` that the item has, or null. @ai */
export function heldBy(item = {}, holdLabels = []) {
  const hold = new Set(holdLabels || []);
  return names(item.labels).find(l => hold.has(l)) || null;
}

/**
 * A Scope line "Start after PR #N merges": the open PR that a line with "Start after"
 * waits for, or null. Each `#N` of the line counts: an open PR N, or an open PR that
 * links issue N (its `Work order: #N` line, or Closes, Fixes or Resolves #N; "the PR that
 * resolves issue #1561" is the sync PR #1578 of 2026-12-11). A line that names no open PR
 * does not wait here: the worker reads the line itself. @ai
 */
export function startAfterWait(body, openPrs = []) {
  const prs = openPrs || [];
  const open = new Set(prs.map(p => Number(p.number)));
  for (const line of String(body || '').split('\n')) {
    if (!/\bstart after\b/i.test(line)) continue;
    for (const m of line.matchAll(/(?<![\w/])#(\d+)\b/g)) {
      const n = Number(m[1]);
      if (open.has(n)) return n;
      const pr = prs.find(p => linkedIssues(p.body, {refs: false}).includes(n));
      if (pr) return Number(pr.number);
    }
  }
  return null;
}

/**
 * The last close of an issue that is open again (a reopen), in ms, or -Infinity.
 * item = {state?, closedAt?|closed_at?}. The same rule as scripts/lib/auto-close.mjs
 * staleBefore (this module stays free of imports).
 */
export function reopenLine(item = {}) {
  const t = Date.parse(item.closedAt || item.closed_at || '');
  const open = String(item.state || 'open').toLowerCase() === 'open';
  return open && Number.isFinite(t) ? t : -Infinity;
}

/**
 * May a picker take this issue? → {ok, why}. It skips an issue with a `fixed-in:*` label
 * (its fix merged; it waits only for production), and an issue that a merged PR links.
 *
 * REOPEN = REDO (owner, 2026-12-10: "if I find out that it's not done correctly, I will just
 * have it reopen"). An open issue with a `closedAt` time was closed and then reopened. A PR
 * that merged before that close, and a `fixed-in:` label, are the evidence that closed it
 * once: they no longer say that the work is done, so the picker takes the issue again.
 * A PR that merged after the reopen still skips it. mergedPrs rows may carry `mergedAt`.
 */
export function pickable(
  item = {},
  {mergedPrs = [], openPrs = null, holdLabels = []} = {},
) {
  const line = reopenLine(item);
  const reopened = line > -Infinity;
  const fixed = fixedInLabel(item);
  if (fixed && !reopened)
    return {
      ok: false,
      why: `it has ${fixed}: the fix merged, it waits for production`,
    };
  const fresh = reopened
    ? (mergedPrs || []).filter(p => {
        const t = Date.parse(p.mergedAt || p.merged_at || '');
        return Number.isFinite(t) && t > line;
      })
    : mergedPrs;
  const pr = mergedPrFor(item.number, fresh);
  if (pr)
    return {ok: false, why: `PR #${pr.number} that links it is already merged`};
  // @ai The worker loop (owner, 2026-12-12, D1 A): the three checks below run only when the
  // caller gives openPrs or holdLabels (scripts/work-priority.mjs does). On 2026-12-12 a
  // worker run found no bundle while `pickup` listed 7 bugs: 5 had `remediation-drafted`,
  // 1 had `work-order`, and 1 waited for an open PR; 2 scoped items waited for an open PR.
  const held = heldBy(item, holdLabels);
  if (held) return {ok: false, why: `it has ${held}: another lane holds it`};
  if (openPrs) {
    const open = openPrFor(item.number, openPrs);
    if (open)
      return {
        ok: false,
        why: `PR #${open.number} that links it is open: the work is in flight`,
      };
    const wait = startAfterWait(item.body, openPrs);
    if (wait)
      return {
        ok: false,
        why: `its Scope says Start after PR #${wait}, and that PR is open`,
      };
  }
  return {
    ok: true,
    why: reopened
      ? 'it was reopened: a reopen asks for new work (the old PR and fixed-in label do not count)'
      : '',
  };
}

/** The pickable items in the decision-A order. → {take: [...], skip: [{number, why}]} */
export function orderWork(
  items,
  {policy = {}, mergedPrs = [], openPrs = null, holdLabels = []} = {},
) {
  const take = [];
  const skip = [];
  for (const i of items || []) {
    const p = pickable(i, {mergedPrs, openPrs, holdLabels});
    if (p.ok) take.push(i);
    else skip.push({number: i.number, why: p.why});
  }
  take.sort((a, b) => compareWork(a, b, policy));
  return {take, skip};
}
