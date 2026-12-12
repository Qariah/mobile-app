#!/usr/bin/env node
// @ai
//
// scripts/work-merged.mjs — end the work order of a merged PR (owner, 2026-12-10).
// ---------------------------------------------------------------------------------
// When a PR merges into qariah-main (the train adopts it, the session lane or a worker merges
// it, or the loop lane merges it), its work order is done. This script writes the DONE close
// note (scripts/work-lib.mjs renderCloseNote) and closes the issue, as
// `work-close.mjs --outcome=DONE` does. An adopted issue (one that work-start.mjs did not open:
// a scoped TECH_DEBT row, a triage issue, an owner-queue item) closes too (owner rule
// 2026-12-10, "Close when done" in docs/operations/graph-v2.md), unless it has its own end:
// a PR that changes app files on a non-queue issue waits for production (prod-close.mjs),
// and a queue item with a `- not-before:` line waits for that build or date. Those get the
// note, lose the label work-order and stay open. An issue that was reopened after the merge
// is skipped: a reopen asks for new work. Why: #1306 stayed open after its PR #1307 merged on
// 2026-12-06. Its close note said PARTIAL while the PR waited for the train, and nothing
// closed the order after the merge.
//
//   node scripts/work-merged.mjs close --pr=<n> [--dry-run]
//       one merged PR (the workflow .github/workflows/work-order-merged.yml runs it on each
//       merge into qariah-main; loop-lane-merge.mjs runs it after its merge)
//   node scripts/work-merged.mjs sweep [--limit=<n>] [--dry-run]
//       the last <n> (default 100) PRs merged into qariah-main: the train runs it at its
//       close-out, so a missed merge event does not leave an order open
//
// It acts only on the `Work order: #n` line of the Verification block, and only on an open
// issue with the label work-order. It does not touch the worktree: the Disk Janitor removes it.
// Exit: 0 done, 1 a GitHub error, 2 usage.

import {pathToFileURL} from 'node:url';
import {
  GH_REPO,
  closeIssue,
  commentOnIssue,
  getIssue,
  ghApi,
  removeIssueLabel,
} from './lib/triage-common.mjs';
import {closePlan} from './work-close.mjs';
import {isFresh, wasReopened} from './lib/auto-close.mjs';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {workPriorityRules} from './lib/work-priority.mjs';
import {
  WORK_ORDER_LABEL,
  parseCloseNote,
  parseVerificationBlock,
  renderCloseNote,
} from './work-lib.mjs';

/** The work order number of a PR body (`Work order: #n`), or null. */
export function workOrderOf(body) {
  const v = parseVerificationBlock(body) || {};
  const m = /^#(\d+)$/.exec(String(v['work order'] || '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * What to do with the work order of one merged PR.
 * pr = {number, merged: boolean, baseRefName, body, mergedAt?};
 * issue = {number, state, labels, body, closedAt?, comments?: [{body}]} | null;
 * paths = the files of the PR, or null when they were not read.
 * → {act: 'close'|'skip', order, noted?, keepOpen?, adopted?, why}
 */
export function mergedPlan(pr, issue, {paths = null, policy = {}} = {}) {
  const order = workOrderOf(pr.body);
  if (!pr.merged)
    return {act: 'skip', order, why: `#${pr.number} is not merged`};
  if (pr.baseRefName && pr.baseRefName !== 'qariah-main')
    return {
      act: 'skip',
      order,
      why: `#${pr.number} merged into ${pr.baseRefName}, not qariah-main`,
    };
  if (!order)
    return {act: 'skip', order, why: `#${pr.number} names no work order`};
  if (!issue) return {act: 'skip', order, why: `#${order} was not found`};
  if (issue.state !== 'open')
    return {act: 'skip', order, why: `#${order} is already ${issue.state}`};
  const labels = (issue.labels || []).map(l => (l && l.name) || l);
  if (!labels.includes(WORK_ORDER_LABEL))
    return {
      act: 'skip',
      order,
      why: `#${order} has no label ${WORK_ORDER_LABEL}`,
    };
  const done = (issue.comments || [])
    .map(c => parseCloseNote(c.body))
    .some(
      n =>
        n &&
        n.outcome === 'DONE' &&
        (n.prs || []).map(String).includes(String(pr.number)),
    );
  // Reopen = redo (owner, 2026-12-10): an issue that was closed after this merge and then
  // reopened asks for new work. This merge is the stale evidence; it must not close it again.
  if (pr.mergedAt && wasReopened(issue) && !isFresh(pr.mergedAt, issue))
    return {
      act: 'skip',
      order,
      why: `#${order} was reopened after #${pr.number} merged: a reopen asks for new work`,
    };
  // Close when done (owner, 2026-12-10). An issue that work-start.mjs opened closes on the
  // merge. An adopted issue (a scoped TECH_DEBT row, a triage issue, an owner-queue item)
  // closes too, with two exceptions that have their own end:
  //   - a PR that changes an app file, on an issue that is not an owner-queue item: the fix
  //     is done when production carries it (prod-close.mjs closes it at that build);
  //   - an owner-queue item with a `- not-before:` line: it waits for that build or date.
  // The PR paths unknown (null): an adopted non-queue issue stays open, as before.
  const own =
    OPENED_BY.test(issue.body || '') && !labels.includes('owner-queue');
  const queueItem = labels.includes('owner-queue');
  const shipsInApp = paths === null ? null : changesAppPaths(paths, policy);
  let keepOpen = false;
  let end = 'it closes';
  if (!own && queueItem && NOT_BEFORE_RE.test(issue.body || '')) {
    keepOpen = true;
    end = `#${order} is an owner-queue item with a not-before line: it stays open for that build or date, the label ${WORK_ORDER_LABEL} goes`;
  } else if (!own && !queueItem && shipsInApp !== false) {
    keepOpen = true;
    end =
      shipsInApp === null
        ? `#${order} is an adopted issue and the PR files were not read: it stays open, the label ${WORK_ORDER_LABEL} goes`
        : `#${order} is an adopted issue and the PR changes app files: it stays open until production carries the fix (prod-close.mjs), the label ${WORK_ORDER_LABEL} goes`;
  } else if (!own)
    end = queueItem
      ? `#${order} is an adopted owner-queue item: it closes, its work is done`
      : `#${order} is an adopted issue and the PR changes no app file: it closes, no build needs to carry it`;
  return {
    act: 'close',
    order,
    noted: done,
    keepOpen,
    adopted: !own,
    why: `#${pr.number} merged into qariah-main; ${end}`,
  };
}

/** The `- not-before:` line of an owner-queue item (scripts/lib/owner-queue.mjs). */
export const NOT_BEFORE_RE = /^-\s*not-before\s*:/im;

/**
 * True when a PR changes a file that ships in the app: a path outside the pipeline paths
 * (`workPriority.pipelinePathPrefixes`: scripts/, docs/, .github/, .claude/, planning/).
 */
export function changesAppPaths(paths, policy = {}) {
  const pre = workPriorityRules(policy).pipelinePathPrefixes || [];
  return (paths || []).some(p => !pre.some(x => String(p).startsWith(x)));
}

/** The line that work-start.mjs writes in the body of an issue that it opens. */
export const OPENED_BY = /Opened by `node scripts\/work-start\.mjs`/;

/** The DONE close note of a merged PR. */
export function mergedNote(prNumber) {
  return renderCloseNote({
    outcome: 'DONE',
    prs: [prNumber],
    wentWrong: [],
    interventions: {count: 0, why: []},
    lesson: 'none',
  });
}

function readPr(n) {
  const p = ghApi(`repos/${GH_REPO}/pulls/${n}`);
  return {
    number: p.number,
    merged: Boolean(p.merged),
    mergedAt: p.merged_at || null,
    baseRefName: p.base?.ref,
    body: p.body || '',
  };
}

/** The files of a PR, or null when GitHub does not answer. */
function prPaths(n) {
  try {
    return ghApi(`repos/${GH_REPO}/pulls/${n}/files`, {
      query: {per_page: 100},
      paginate: true,
    }).map(f => f.filename);
  } catch {
    return null;
  }
}

/** The line under the DONE note of an adopted issue that closes (owner rule 2026-12-10). */
export function adoptedCloseLine(prNumber, why) {
  return `Closed by itself: PR #${prNumber} merged into qariah-main (${why}). Not done right? Reopen this issue: a reopen asks for new work, and this merge does not close it again.`;
}

export function closeFor(pr, {dry = false, deps} = {}) {
  const d = deps || {
    getIssue: n => {
      try {
        return getIssue(n, {comments: true});
      } catch {
        return null;
      }
    },
    prPaths,
    policy: () => {
      try {
        return readPolicy();
      } catch {
        return {};
      }
    },
    closeIssue,
    commentOnIssue,
    removeIssueLabel,
  };
  const order = workOrderOf(pr.body);
  const issue = order ? d.getIssue(order) : null;
  // The files matter only for an adopted issue that is not an owner-queue item.
  const needPaths =
    issue &&
    !OPENED_BY.test(issue.body || '') &&
    !(issue.labels || []).some(l => ((l && l.name) || l) === 'owner-queue');
  const paths = needPaths && d.prPaths ? d.prPaths(pr.number) : null;
  const plan = mergedPlan(pr, issue, {
    paths,
    policy: d.policy ? d.policy() : {},
  });
  if (plan.act !== 'close' || dry) return plan;
  // A DONE note for this PR already exists (a session wrote it): close with no second note.
  let note = plan.noted ? undefined : mergedNote(pr.number);
  const how = plan.keepOpen
    ? {closeIt: false, dropLabel: true}
    : plan.adopted
    ? {closeIt: true, dropLabel: true}
    : closePlan({labels: issue.labels, outcome: 'DONE'});
  if (how.closeIt && plan.adopted)
    note = `${note || ''}${note ? '\n' : ''}${adoptedCloseLine(
      pr.number,
      plan.why.split('; ').slice(1).join('; '),
    )}`;
  if (how.closeIt)
    d.closeIssue(plan.order, {reason: 'completed', comment: note});
  else if (note) d.commentOnIssue(plan.order, note);
  if (how.dropLabel) d.removeIssueLabel(plan.order, WORK_ORDER_LABEL);
  return {...plan, act: how.closeIt ? 'closed' : 'noted'};
}

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const opt = k =>
    (argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1];
  const dry = argv.includes('--dry-run');
  let prs;
  if (cmd === 'close' && /^\d+$/.test(opt('pr') || ''))
    prs = [readPr(Number(opt('pr')))];
  else if (cmd === 'sweep') {
    const limit = Number(opt('limit') || 100);
    const rows = ghApi(`repos/${GH_REPO}/pulls`, {
      query: {
        state: 'closed',
        base: 'qariah-main',
        sort: 'updated',
        direction: 'desc',
        per_page: Math.min(limit, 100),
      },
    });
    prs = rows
      .filter(p => p.merged_at)
      .map(p => ({
        number: p.number,
        merged: true,
        mergedAt: p.merged_at,
        baseRefName: p.base?.ref,
        body: p.body || '',
      }));
  } else {
    console.error(
      'usage: node scripts/work-merged.mjs close --pr=<n> | sweep [--limit=<n>] [--dry-run]',
    );
    return 2;
  }
  for (const pr of prs) {
    const r = closeFor(pr, {dry});
    if (r.act === 'skip' && cmd === 'sweep' && !r.order) continue;
    console.log(
      `work-merged: ${
        dry && r.act === 'close'
          ? r.keepOpen
            ? 'WOULD NOTE'
            : 'WOULD CLOSE'
          : r.act.toUpperCase()
      } ${r.order ? `#${r.order}` : '-'} — ${r.why}`,
    );
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(`work-merged: ERROR ${e.message.split('\n')[0]}`);
    process.exit(1);
  }
}
