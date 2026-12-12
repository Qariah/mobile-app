// @ai
//
// scripts/lib/upstream-sync-guard.mjs — the guard of the weekly upstream sync.
// ---------------------------------------------------------------------------
// `.github/workflows/upstream-sync.yml` imports this file in its guard step and in its
// last step (actions/github-script). The functions are pure, so the tests in
// scripts/__tests__/upstream-sync-guard.test.mjs cover them with no GitHub call.
//
// Why: before 2026-12-11 the guard skipped the run when ANY sync PR was open. PR #1122
// (sync of 2026-11-25) conflicted with qariah-main and had no new commit, and the syncs
// of 2026-12-01 and 2026-12-08 did not run (owner-queue #1490). Owner, 2026-12-10:
// "Close or replace a stale weekly upstream sync PR automatically, so one stale PR can't
// skip later syncs."
//
// The rule (docs/operations/weekly-upstream-sync-status.md → "A stale sync PR"):
//   - A sync PR is STALE when it conflicts with qariah-main (mergeable_state `dirty`), or
//     when its head commit (or its open date, if that is later) is STALE_DAYS days old.
//   - A sync PR with the label `needs-decision` is HELD for the owner. It is never stale,
//     and it blocks the run as before (the owner-queue item tracks it).
//   - Any other open sync PR is FRESH. It blocks the run as before.
//   - An open conflict issue ("upstream-sync needed …") blocks the run as before. The
//     Upstream Steward routine resolves it.
//   - The run proceeds when nothing blocks it. After the run produced a result (a new PR,
//     a new conflict issue, or nothing to absorb), the workflow closes each stale PR with
//     a comment that names the result. The branch of a closed PR stays.

/** A sync PR with no new commit for this many days is stale. */
export const STALE_DAYS = 7;

/** The label that holds a sync PR for the owner (.claude/routines/qariah-upstream-steward.md). */
export const HOLD_LABEL = 'needs-decision';

/** The run results after which the workflow may close a stale PR. */
export const CLOSE_RESULTS = ['clean', 'conflict', 'noop'];

const DAY_MS = 24 * 60 * 60 * 1000;

const labelNames = item => (item?.labels || []).map(l => (typeof l === 'string' ? l : l?.name));

/**
 * True when an open PR is a weekly upstream-sync PR: the workflow's title, the branch
 * pattern of adopt.upstreamSync (`^chore/upstream-sync-`), or the label `upstream-sync`.
 * @param {{title?: string, head?: {ref?: string}, labels?: Array<{name:string}|string>}} pr
 */
export function isSyncPr(pr) {
  if (!pr) return false;
  if (String(pr.title || '').startsWith('chore: upstream-sync')) return true;
  if (/^chore\/upstream-sync-/.test(String(pr.head?.ref || ''))) return true;
  return labelNames(pr).includes('upstream-sync');
}

/**
 * True when an open issue is a conflict issue of the sync. A PR from the issues API
 * (it has `pull_request`) is not one.
 * @param {{title?: string, pull_request?: object}} issue
 */
export function isSyncIssue(issue) {
  if (!issue || issue.pull_request) return false;
  return String(issue.title || '').includes('upstream-sync needed');
}

/**
 * The state of one open sync PR.
 * @param {{pr: object, headCommitDate?: string, mergeableState?: string, now: string}} a
 * @returns {{state: 'stale'|'fresh'|'held', reason: string, ageDays: number|null}}
 */
export function classifySyncPr({pr, headCommitDate, mergeableState, now}) {
  const times = [headCommitDate, pr?.created_at]
    .map(t => (t ? Date.parse(t) : NaN))
    .filter(Number.isFinite);
  const last = times.length ? Math.max(...times) : NaN;
  const nowMs = Date.parse(now);
  const ageDays =
    Number.isFinite(last) && Number.isFinite(nowMs) ? Math.floor((nowMs - last) / DAY_MS) : null;
  if (labelNames(pr).includes(HOLD_LABEL))
    return {state: 'held', reason: `held for the owner (label ${HOLD_LABEL})`, ageDays};
  const state = String(mergeableState || pr?.mergeable_state || '').toLowerCase();
  if (state === 'dirty') return {state: 'stale', reason: 'it conflicts with qariah-main', ageDays};
  if (ageDays !== null && ageDays >= STALE_DAYS)
    return {state: 'stale', reason: `it has no new commit for ${ageDays} days`, ageDays};
  if (ageDays === null)
    return {state: 'fresh', reason: 'its age is not known, so it stays', ageDays};
  return {state: 'fresh', reason: `its last commit is ${ageDays} days old`, ageDays};
}

/**
 * The decision of the guard step.
 * @param {{prs: Array<{pr: object, headCommitDate?: string, mergeableState?: string}>, issues?: object[], now: string}} a
 * @returns {{proceed: boolean, stale: Array<{number:number, url:string, reason:string}>, blocking: Array<{kind:string, number:number, url:string, reason:string}>}}
 */
export function decideRun({prs = [], issues = [], now}) {
  const stale = [];
  const blocking = [];
  for (const entry of prs) {
    if (!isSyncPr(entry.pr)) continue;
    const c = classifySyncPr({...entry, now});
    const item = {
      number: entry.pr.number,
      url: entry.pr.html_url || entry.pr.url || '',
      reason: c.reason,
    };
    if (c.state === 'stale') stale.push(item);
    else blocking.push({kind: `pr-${c.state}`, ...item});
  }
  for (const issue of issues) {
    if (!isSyncIssue(issue)) continue;
    blocking.push({
      kind: 'issue',
      number: issue.number,
      url: issue.html_url || issue.url || '',
      reason: 'an open conflict issue; the Upstream Steward resolves it',
    });
  }
  return {proceed: blocking.length === 0, stale, blocking};
}

/** One line for each item of the decision, for the run log. */
export function renderDecision(d) {
  const lines = [`proceed = ${d.proceed}`];
  for (const b of d.blocking) lines.push(`blocks: #${b.number} (${b.kind}) — ${b.reason}`);
  for (const s of d.stale)
    lines.push(`stale: #${s.number} — ${s.reason}; the run closes it after it opens the new sync`);
  if (!d.proceed)
    lines.push(
      'A fresh or held upstream-sync PR, or a conflict issue, is still open — skipping this run.',
    );
  return lines.join('\n');
}

/**
 * The comment that closes a stale sync PR. It names what the new run produced.
 * @param {{reason: string, result: string, newNumber?: string|number, newUrl?: string, upHead?: string, date?: string, runUrl?: string}} a
 */
export function staleCloseComment({reason, result, newNumber, newUrl, upHead, date, runUrl}) {
  if (!CLOSE_RESULTS.includes(result)) throw new Error(`no close after the result "${result}"`);
  const n = newNumber ? `#${newNumber}` : '';
  const at = upHead ? ` (\`upstream/develop\` @ \`${upHead}\`)` : '';
  const link = newUrl ? ` ${newUrl}` : '';
  let what;
  if (result === 'clean') {
    if (!n) throw new Error('a clean result needs the number of the new PR');
    what = `The weekly sync of ${date || 'today'}${at} opened a fresh sync PR: ${n}${link}. It replaces this PR.`;
  } else if (result === 'conflict') {
    if (!n) throw new Error('a conflict result needs the number of the new issue');
    what = `The weekly sync of ${date || 'today'}${at} conflicts with qariah-main and filed issue ${n}${link}. The Upstream Steward resolves it in a fresh sync PR.`;
  } else {
    what = `The weekly sync of ${date || 'today'}${at} found nothing to absorb: qariah-main already holds upstream/develop.`;
  }
  return [
    `Closed by the weekly upstream sync: this sync PR is stale (${reason}).`,
    '',
    what,
    '',
    'The branch stays. Rule: `docs/operations/weekly-upstream-sync-status.md` → "A stale sync PR".' +
      (runUrl ? ` Run: ${runUrl}` : ''),
  ].join('\n');
}
