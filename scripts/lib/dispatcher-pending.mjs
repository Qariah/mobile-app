// @ai
//
// scripts/lib/dispatcher-pending.mjs — the pending work of the Dispatcher.
// ---------------------------------------------------------------------------
// One copy of the read that `dispatcher.mjs pending` does, so the live
// Dispatcher and the shadow Dispatcher (scripts/dispatcher-shadow.mjs) read the
// same items. The rules themselves (what an answer is, what a marker is) are in
// scripts/lib/owner-queue.mjs.
//
// Every GitHub call goes through the `api` argument (default ghApi, REST), so a
// test gives a fake and makes no call.

import {GH_REPO, ghApi} from './triage-common.mjs';
import {
  LABEL,
  PROXY_REPLY_START,
  SESSION_LABEL,
  answerTaken,
  dispatchTarget,
  parseQueueIssue,
  pendingAnswers,
  routeAnswer,
} from './owner-queue.mjs';

/** The comments of one issue, oldest first (at most 1000). */
export function issueComments(n, {api = ghApi, repo = GH_REPO} = {}) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const rows =
      api(`repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`) || [];
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

/** One item with its pending answers → {item, pending, dispatched, comments}. */
export function readItem(issue, {owner, api = ghApi, repo = GH_REPO} = {}) {
  const item = {...parseQueueIssue(issue), body: issue.body || ''};
  const comments = issueComments(issue.number, {api, repo});
  const {pending, dispatched} = pendingAnswers(comments, {owner});
  return {item, pending, dispatched, comments};
}

const labelNames = issue =>
  (issue.labels || []).map(l => (typeof l === 'string' ? l : l.name));

/**
 * The owner answers that need a session on the open owner-queue items that no
 * session filed (owner, 2026-12-10; routeAnswer in scripts/lib/owner-queue.mjs).
 * Same shape as pendingFrom, with `session: null`, `route` and `kind: 'answered'`.
 * It keeps an item only when:
 *   - it is open, has the label `owner-queue`, and has no `from:session` label (pendingFrom
 *     reads those);
 *   - its pending answers came at or after `since` (default PROXY_REPLY_START);
 *   - no agent took the newest answer (answerTaken: the Steward recorded it, or an agent
 *     wrote on the item after it);
 *   - routeAnswer says that the answers need a session.
 * @param {object[]} issues  REST issues of `labels=owner-queue&state=open`
 * @param {{owner:string, bot?:string|null, since?:string, api?:Function, repo?:string,
 *   onSkip?:(n:number, why:string)=>void}} o
 */
export function answeredFrom(
  issues,
  {
    owner,
    bot = null,
    since = PROXY_REPLY_START,
    api = ghApi,
    repo = GH_REPO,
    onSkip = () => undefined,
  } = {},
) {
  const out = [];
  for (const issue of issues || []) {
    if (issue.pull_request) continue;
    if (issue.state && issue.state !== 'open') continue;
    const names = labelNames(issue);
    if (!names.includes(LABEL) || names.includes(SESSION_LABEL)) continue;
    // An issue with no comment has no answer: no read.
    if (issue.comments === 0) continue;
    const r = readItem(issue, {owner, api, repo});
    const answers = r.pending.filter(
      a =>
        (a.by === 'owner' || a.by === 'vault-check') &&
        !a.recorded &&
        a.at >= since,
    );
    if (!answers.length) continue;
    const last = answers[answers.length - 1].at;
    if (answerTaken(r.comments, last, {owner, bot})) {
      onSkip(issue.number, 'an agent took the answer', answers);
      continue;
    }
    const route = routeAnswer(r.item, answers);
    if (!route.session) {
      onSkip(issue.number, route.why, answers);
      continue;
    }
    out.push({
      number: r.item.number,
      title: r.item.title,
      url: r.item.url,
      session: null,
      kind: 'answered',
      route: route.why,
      author:
        (issue.user && issue.user.login) ||
        (issue.author && issue.author.login) ||
        '',
      target: dispatchTarget(null, r.dispatched) || null,
      answers,
      ids: answers.map(a => a.id).join(','),
    });
  }
  return out;
}

/**
 * The pending entries of a list of `from:session` issues: the shape of
 * `dispatcher.mjs pending --json`.
 * @param {object[]} issues  REST issues (or the slim shape of listIssues)
 * @returns {{number, title, url, session, author, target, answers, ids}[]}
 */
export function pendingFrom(issues, {owner, api = ghApi, repo = GH_REPO} = {}) {
  const out = [];
  for (const issue of issues || []) {
    if (issue.pull_request) continue;
    const r = readItem(issue, {owner, api, repo});
    if (!r.item.session || !r.pending.length) continue;
    out.push({
      number: r.item.number,
      title: r.item.title,
      url: r.item.url,
      session: r.item.session,
      // The login that filed the item: the live Dispatcher starts a session only
      // from an item that the owner or the bot filed (a trusted task). @ai
      author:
        (issue.user && issue.user.login) ||
        (issue.author && issue.author.login) ||
        '',
      target: dispatchTarget(r.item.session, r.dispatched),
      answers: r.pending,
      ids: r.pending.map(a => a.id).join(','),
    });
  }
  return out;
}

/**
 * The dispatch markers of a list of `from:session` issues →
 * [{issue, ids, session, mode, to, at}] (the durable record of the deliveries).
 */
export function markersFrom(issues, {owner, api = ghApi, repo = GH_REPO} = {}) {
  const out = [];
  for (const issue of issues || []) {
    if (issue.pull_request) continue;
    for (const d of readItem(issue, {owner, api, repo}).dispatched)
      out.push({issue: issue.number, ...d});
  }
  return out;
}
