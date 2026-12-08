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
  dispatchTarget,
  parseQueueIssue,
  pendingAnswers,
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

/** One item with its pending answers → {item, pending, dispatched}. */
export function readItem(issue, {owner, api = ghApi, repo = GH_REPO} = {}) {
  const item = {...parseQueueIssue(issue), body: issue.body || ''};
  const {pending, dispatched} = pendingAnswers(
    issueComments(issue.number, {api, repo}),
    {owner},
  );
  return {item, pending, dispatched};
}

/**
 * The pending entries of a list of `from:session` issues: the shape of
 * `dispatcher.mjs pending --json`.
 * @param {object[]} issues  REST issues (or the slim shape of listIssues)
 * @returns {{number, title, url, session, target, answers, ids}[]}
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
