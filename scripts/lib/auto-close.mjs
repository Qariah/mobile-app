// @ai
//
// scripts/lib/auto-close.mjs — close an item when its work is done (owner, 2026-12-10).
// ---------------------------------------------------------------------------------------
// Owner rule, 2026-12-10: "I want the graph and pipeline to automatically mark things as
// closed once they're completed. And if I find out that it's not done correctly, I will
// just have it reopen or open a new one."
//
// So no item waits on the owner only to be closed. Each rule below names one check. When
// the check passes, scripts/auto-close.mjs closes the item with a close note that says
// what it checked (autoCloseNote). The owner reopens an item, or files a new one, when the
// work is not right. A reopen means: do the work again.
//
// REOPEN = REDO. An open issue with a `closed_at` time was closed once and then reopened.
// Evidence from before that close is stale: it already closed the item once, and the owner
// said that it was not enough. Every rule here ignores such evidence (staleBefore), and so
// do the work picker (scripts/lib/work-priority.mjs pickable), the merge close
// (scripts/work-merged.mjs) and the production close (scripts/prod-close.mjs).
//
// The rules (the `autoClose.rules` block of docs/operations/auto-sprint-policy.json names
// the same ids):
//   pr-merged         the item names a PR (`merged #n` in its reply, `PR #n` in its title
//                     or its `do:` line), and every named PR merged after staleBefore.
//   heartbeat-fresh   the `dispatcher-heartbeat` incident: the Dispatcher heartbeat on the
//                     Daily card is fresh again (70 minutes or newer), and newer than staleBefore.
//   answer-delivered  a `dispatch-<n>` or `dispatch-failed-<n>` item: issue n has no owner
//                     answer that waits, and a dispatch marker after the item was asked
//                     names a session that got the answer.
//   session-done      a `from:session` action or info item: the work order of the session
//                     that asked it has a DONE close note after the item was asked; or any
//                     queue item that holds a DONE close note itself.
//
// Two more rules close an open issue with a `fixed-in:<build>` label that is not a queue item
// (planFixedInClose). The Steward hands an `info` queue item to the Fixer: it adds `bug` and
// `loop-actionable` and removes `owner-queue`, so the rules above no longer see it. Before
// 2026-12-12 only scripts/prod-close.mjs closed such an issue, at a production build, and a
// pipeline fix never reached one (#1067 and eight more stayed open for days, #1607).
//   pipeline-fix-merged  every merged fix PR changes only pipeline paths
//                        (`workPriority.pipelinePathPrefixes`): no app build must carry it.
//   beta-case-passed     an `info` issue whose fix changes app files: a train PR that merged
//                        after the fix, with a build at or above the `fixed-in:` build, has a
//                        PASS (and no FAIL) for each test case that the issue title names.
//   An app bug that is not `info` still waits for production (prod-close.mjs).
//
// One rule runs only on the Mac, because GitHub cannot read 1Password (scripts/vault-watch.mjs,
// owner 2026-12-20):
//   vault-saved       the item has a `- vault-field:` line, no session asked it, no agent work
//                     follows, and each field has a new value in 1Password.
//
// No I/O here. scripts/__tests__/auto-close.test.mjs covers every rule.

import {
  RULE_TEXT,
  closesByItself,
  dispatchIssueOf,
  prsNamedBy,
  ruleFor,
} from './owner-queue.mjs';

export {RULE_TEXT, closesByItself, dispatchIssueOf, prsNamedBy, ruleFor};

/**
 * The outcome and the PRs of a close note (`<!-- close-note v1 -->`, the format of
 * scripts/work-lib.mjs renderCloseNote), or null. A copy of the two fields of
 * parseCloseNote: a module in scripts/lib/ imports nothing from scripts/, because some
 * task trees copy scripts/lib/ alone (scripts/__tests__/dispatcher-digest-cwd.test.mjs).
 */
export function parseCloseNote(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const at = src.indexOf('<!-- close-note v1 -->');
  if (at < 0) return null;
  const rest = src.slice(at);
  const one = k => (rest.match(new RegExp(`^${k}:\\s?(.*)$`, 'm')) || [])[1];
  return {
    outcome: (one('outcome') || '').trim() || undefined,
    prs: String(one('prs') || '')
      .split(',')
      .map(x => x.trim().replace(/^#/, ''))
      .filter(x => /^\d+$/.test(x))
      .map(Number),
  };
}

export const AUTO_CLOSE_RE = /<!--\s*auto-close v1 rule=([a-z-]+)[^>]*-->/;
export const RULES = [
  'pr-merged',
  'heartbeat-fresh',
  'answer-delivered',
  'session-done',
  'pipeline-fix-merged',
  'beta-case-passed',
  'vault-saved',
];
/** The age of a fresh heartbeat (scripts/lib/dispatcher-live.mjs HEARTBEAT_STALE_MS). */
export const HEARTBEAT_FRESH_MIN = 70;

const ms = v => {
  const t = Date.parse(v || '');
  return Number.isFinite(t) ? t : NaN;
};
const atOf = c => c.created_at || c.createdAt || '';

/**
 * The time before which evidence is stale: the last close of an issue that is open again
 * (a reopen). -Infinity for an issue that was never closed. closeIssue() posts its comment
 * before the close, so a close note of that close is older than closed_at.
 */
export function staleBefore(issue = {}) {
  const state = String(issue.state || 'open').toLowerCase();
  const closed = ms(issue.closedAt || issue.closed_at);
  return state === 'open' && Number.isFinite(closed) ? closed : -Infinity;
}

/** True when the time `at` is after the stale line of `issue` (and is a time). */
export function isFresh(at, issue) {
  const t = ms(at);
  return Number.isFinite(t) && t > staleBefore(issue);
}

/** True when an open issue was closed once and reopened. */
export function wasReopened(issue = {}) {
  return staleBefore(issue) > -Infinity;
}

/** The newest DONE close note in comments, after the stale line and `after`. */
export function freshDoneNote(comments, issue, {after} = {}) {
  const a = ms(after);
  const from = Math.max(staleBefore(issue), Number.isFinite(a) ? a : -Infinity);
  let best = null;
  for (const c of comments || []) {
    const n = parseCloseNote(c.body);
    if (!n || n.outcome !== 'DONE') continue;
    const t = ms(atOf(c));
    if (!(t > from)) continue;
    if (!best || t > best.t)
      best = {t, at: atOf(c), url: c.html_url || c.url || '', note: n};
  }
  return best;
}

/**
 * The plan for one open item → {close: true, rule, checked, evidence} or
 * {close: false, rule, why}.
 * @param {object} item  a parsed queue item (owner-queue parseQueueIssue) plus
 *        {state, closedAt, comments}
 * @param {object} facts
 *   prs:        {[n]: {merged: bool, mergedAt, state, base}}        (pr-merged)
 *   heartbeat:  {ok, at, ageMin}                                    (heartbeat-fresh)
 *   dispatch:   {pending: number, markers: [{mode, to, at}]}        (answer-delivered)
 *   orders:     [{number, url, comments}]  the work orders of the item's session (session-done)
 */
export function planAutoClose(item = {}, facts = {}) {
  const asked = item.asked || item.createdAt;
  // A DONE close note on the item itself: a session adopted the item and ended it.
  const own = freshDoneNote(item.comments, item, {after: asked});
  if (own)
    return {
      close: true,
      rule: 'session-done',
      checked: `the close note on this item says outcome DONE (${own.at})`,
      evidence: [
        own.url || `the close note at ${own.at}`,
        ...own.note.prs.map(n => `PR #${n}`),
      ],
    };
  const rule = ruleFor(item);
  if (!rule) return {close: false, rule: null, why: 'no auto-close rule fits'};

  if (rule === 'heartbeat-fresh') {
    const h = facts.heartbeat;
    if (!h) return {close: false, rule, why: 'the heartbeat was not read'};
    if (!h.ok)
      return {
        close: false,
        rule,
        why: h.at
          ? `the heartbeat is ${h.ageMin} minutes old`
          : 'no heartbeat in 70 minutes',
      };
    if (!isFresh(h.at, item))
      return {
        close: false,
        rule,
        why: 'the heartbeat is older than the reopen',
      };
    return {
      close: true,
      rule,
      checked: `the newest Dispatcher heartbeat on the Daily card is ${h.ageMin} minutes old (at ${h.at}); the limit is ${HEARTBEAT_FRESH_MIN} minutes`,
      evidence: [`heartbeat at ${h.at}`],
    };
  }

  if (rule === 'answer-delivered') {
    const d = facts.dispatch;
    const n = dispatchIssueOf(item.key);
    if (!d) return {close: false, rule, why: `#${n} was not read`};
    if (d.pending > 0)
      return {
        close: false,
        rule,
        why: `#${n} has ${d.pending} owner answer(s) that no session got`,
      };
    const from = ms(asked);
    const got = (d.markers || []).filter(
      m =>
        m.mode !== 'owner-item' &&
        isFresh(m.at, item) &&
        (!Number.isFinite(from) || ms(m.at) >= from),
    );
    if (!got.length)
      return {
        close: false,
        rule,
        why: `no dispatch marker on #${n} after this item was asked`,
      };
    const last = got[got.length - 1];
    return {
      close: true,
      rule,
      checked: `#${n} has no owner answer that waits, and its dispatch marker says that ${last.to} got the answer (mode ${last.mode}, ${last.at})`,
      evidence: [`#${n}`, `session ${last.to}`],
    };
  }

  if (rule === 'pr-merged') {
    const rows = prsNamedBy(item).map(n => ({n, pr: (facts.prs || {})[n]}));
    const unread = rows.filter(r => !r.pr).map(r => `#${r.n}`);
    if (unread.length)
      return {close: false, rule, why: `${unread.join(', ')} not read`};
    const open = rows.filter(r => !r.pr.merged);
    if (open.length)
      return {
        close: false,
        rule,
        why: open
          .map(
            r =>
              `#${r.n} is ${
                r.pr.state === 'closed' ? 'closed, not merged' : 'not merged'
              }`,
          )
          .join('; '),
      };
    const stale = rows.filter(r => !isFresh(r.pr.mergedAt, item));
    if (stale.length)
      return {
        close: false,
        rule,
        why: `${stale
          .map(r => `#${r.n}`)
          .join(', ')} merged before the reopen: a reopen asks for new work`,
      };
    return {
      close: true,
      rule,
      checked: rows
        .map(
          r =>
            `PR #${r.n} merged into ${r.pr.base || 'qariah-main'} at ${
              r.pr.mergedAt
            }`,
        )
        .join('; '),
      evidence: rows.map(r => `PR #${r.n}`),
    };
  }

  // session-done: the work order of the session that asked.
  const done = (facts.orders || [])
    .map(o => ({o, note: freshDoneNote(o.comments, item, {after: asked})}))
    .filter(x => x.note);
  if (!done.length)
    return {
      close: false,
      rule,
      why: `no work order of ${item.session} has a DONE close note after the ask`,
    };
  const {o, note} = done[done.length - 1];
  return {
    close: true,
    rule,
    checked: `the session ${item.session} that asked this item closed its work order #${o.number} with outcome DONE (${note.at})`,
    evidence: [
      `#${o.number}`,
      note.url || `the close note at ${note.at}`,
      ...note.note.prs.map(n => `PR #${n}`),
    ],
  };
}

/**
 * The close note of an automatic close. It names the rule, what was checked and the
 * evidence, and how to undo it (reopen = redo).
 */
export function autoCloseNote({
  rule,
  checked,
  evidence = [],
  at,
  by = 'scripts/auto-close.mjs',
}) {
  if (!RULES.includes(rule))
    throw new Error(`auto-close: unknown rule ${rule}`);
  return [
    `<!-- auto-close v1 rule=${rule}${at ? ` at=${at}` : ''} -->`,
    '**Closed by itself: the work is done.**',
    '',
    `- Rule: \`${rule}\` (owner rule 2026-12-10, \`autoClose\` in docs/operations/auto-sprint-policy.json).`,
    `- Checked: ${checked}.`,
    ...(evidence.length ? [`- Evidence: ${evidence.join(', ')}.`] : []),
    '',
    'Not done right? Reopen this issue, or file a new one. A reopen means: do the work again. The automatic close then ignores the evidence from before the reopen.',
    '',
    `_Closed by \`${by}\`._`,
  ].join('\n');
}

/**
 * True when the `fixed-in:` label of a reopened issue is stale: it was added at or before
 * the last close (or its time is unknown). scripts/prod-close.mjs then holds the issue.
 * @param {{closedAt?: string|null, stampedAt?: number|null}} o  stampedAt in ms
 */
export function staleFixedIn({closedAt, stampedAt}) {
  const closed = ms(closedAt);
  if (!Number.isFinite(closed)) return false;
  return !(Number.isFinite(stampedAt) && stampedAt > closed);
}

// ---------------------------------------------------------------------------------------
// The fixed-in close (2026-12-12, #1607): an open issue with a `fixed-in:<build>` label.

const labelNames = issue =>
  (issue.labels || []).map(l => String((l && l.name) || l));

/** The build of the `fixed-in:<build>` label, or null. */
export function fixedInBuild(issue = {}) {
  for (const l of labelNames(issue)) {
    const m = /^fixed-in:(\d+)$/.exec(l);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * True when the fixed-in close looks at the issue: open, a `fixed-in:` label, not an
 * owner-queue item (the queue rules own those) and no `behind-flag:` label (prod-close.mjs
 * reads the flag).
 */
export function isFixedInCandidate(issue = {}) {
  const names = labelNames(issue);
  return (
    String(issue.state || 'open').toLowerCase() === 'open' &&
    fixedInBuild(issue) !== null &&
    !names.includes('owner-queue') &&
    !names.some(l => l.startsWith('behind-flag:'))
  );
}

/** The test case ids that a title names (`QP-07`, `STB-05`), in order, once each. */
export function caseIdsOf(title) {
  const out = [];
  for (const m of String(title || '').matchAll(/\b([A-Z]{2,4}-\d{2})\b/g))
    if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** True when a PR names issue n: `#n` in its title, or `Work order: #n`. */
export function prNamesIssue(pr = {}, n) {
  return (
    new RegExp(`#${Number(n)}(?!\\d)`).test(String(pr.title || '')) ||
    Number(pr.workOrder) === Number(n)
  );
}

/** True when every path starts with a pipeline prefix (and there is a path). */
export function onlyPipelinePaths(paths, prefixes = []) {
  return (
    Array.isArray(paths) &&
    paths.length > 0 &&
    paths.every(p => prefixes.some(x => String(p).startsWith(x)))
  );
}

/** The build of a train PR title: `… (build 5503)` or `… (5562)`, or null. */
export function trainBuildOf(title) {
  const m = /\((?:build\s+)?(\d{4,})\)\s*$/.exec(String(title || ''));
  return m ? Number(m[1]) : null;
}

/**
 * The plan for one open issue with a `fixed-in:` label → {close: true, rule, checked,
 * evidence} or {close: false, rule, why}.
 * @param {object} issue  {number, title, state, closedAt, labels}
 * @param {object} facts
 *   prs:      [{number, title, state, merged, mergedAt, base, paths}]  the PRs that name it
 *   trains:   [{number, build, mergedAt, cases: [{id, device, status}]}]  merged train PRs
 *   prefixes: the pipeline path prefixes (workPriority.pipelinePathPrefixes)
 */
export function planFixedInClose(issue = {}, facts = {}) {
  const build = fixedInBuild(issue);
  const prefixes = facts.prefixes || [];
  const keep = (why, rule = null) => ({close: false, rule, why});
  if (build === null) return keep('no fixed-in label');
  const prs = facts.prs || [];
  const open = prs.filter(p => p.state === 'open');
  if (open.length)
    return keep(
      `${open
        .map(p => `PR #${p.number}`)
        .join(
          ', ',
        )} names this issue and is not merged: the fix is not complete`,
    );
  const merged = prs.filter(
    p =>
      p.merged &&
      (p.base || 'qariah-main') === 'qariah-main' &&
      isFresh(p.mergedAt, issue),
  );
  if (!merged.length)
    return keep(
      wasReopened(issue)
        ? 'no fix PR merged into qariah-main after the reopen'
        : 'no merged PR into qariah-main names this issue in its title or work order',
    );
  const unread = merged.filter(p => !Array.isArray(p.paths));
  if (unread.length)
    return keep(
      `the files of ${unread.map(p => `PR #${p.number}`).join(', ')} not read`,
    );
  const prList = merged.map(p => `PR #${p.number}`);
  if (merged.every(p => onlyPipelinePaths(p.paths, prefixes)))
    return {
      close: true,
      rule: 'pipeline-fix-merged',
      checked: `${merged
        .map(p => `PR #${p.number} merged into qariah-main at ${p.mergedAt}`)
        .join('; ')}, and it changes only pipeline paths (${prefixes.join(
        ', ',
      )}): no app build must carry it`,
      evidence: prList,
    };
  if (!labelNames(issue).includes('info'))
    return keep(
      `an app fix: it closes when production carries build ${build} (scripts/prod-close.mjs)`,
    );
  const cases = caseIdsOf(issue.title);
  if (!cases.length)
    return keep(
      'an info item with an app fix, and its title names no test case: the Steward checks it',
      'beta-case-passed',
    );
  const lastFix = Math.max(...merged.map(p => ms(p.mergedAt)));
  const passed = c => t => {
    const rows = (t.cases || []).filter(x => x.id === c);
    return (
      rows.some(x => x.status === 'PASS') &&
      !rows.some(x => x.status === 'FAIL')
    );
  };
  const train = (facts.trains || [])
    .filter(
      t =>
        Number(t.build) >= build &&
        ms(t.mergedAt) > lastFix &&
        isFresh(t.mergedAt, issue) &&
        cases.every(c => passed(c)(t)),
    )
    .sort((a, b) => ms(a.mergedAt) - ms(b.mergedAt))[0];
  if (!train)
    return keep(
      `no train PR merged after ${prList.join(', ')} with a build ${build} or later passed ${cases.join(
        ', ',
      )}`,
      'beta-case-passed',
    );
  const lines = cases
    .map(c =>
      train.cases
        .filter(x => x.id === c && x.status === 'PASS')
        .map(x => `${c} ${x.device} PASS`)
        .join(', '),
    )
    .join(', ');
  return {
    close: true,
    rule: 'beta-case-passed',
    checked: `${prList.join(', ')} merged into qariah-main; train PR #${train.number} (build ${train.build}, at or above fixed-in:${build}) merged at ${train.mergedAt}, and its Device cases line has ${lines}`,
    evidence: [...prList, `PR #${train.number}`],
  };
}
