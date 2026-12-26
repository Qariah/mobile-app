// @ai
//
// scripts/signals/lib/ops-issues.mjs
// ----------------------------------
// How a number of the daily ops email reaches the pipeline, and how the next
// email says where it stands (owner, 2026-12-20).
//
// IN. A row that is over its limit files one issue with the labels `anomaly`,
// `investigate` and `ops-email`. The cloud triage run (13:07 PT) takes an
// `anomaly` issue with a new reading today first (Step 2.5 of
// .claude/skills/qariah-triage-loop/SKILL.md). From there it is a normal issue:
// evidence, a fix by the Fixer, a build, production.
//
// ONE ISSUE FOR EACH PROBLEM. These numbers are levels: Google's score can stay
// over the limit for weeks while people update. The old anomaly lane filed the
// same freeze signal 20 times from 2026-11-06 to 2026-12-19, and each issue closed
// as noise. So:
//   - an open issue gets a comment only when the number is WORSE_BY worse than the
//     worst reading in it;
//   - a closed issue stays the answer for QUIET_DAYS, unless the number gets
//     WORSE_BY worse. After that a number that is still over files a new issue.
//
// OUT. `standing` reads the labels, the linked pull requests and the comments of
// each issue, and says where it is in one sentence. An agent can say it better:
// the newest `Ops status: <sentence>` line in a comment is printed too.

import {
  commentOnIssue,
  createIssue,
  ensureLabels,
  GH_REPO,
  ghApi,
} from '../../lib/triage-common.mjs';
import {badness, show} from './ops-rows.mjs';

export const OPS_LABEL = 'ops-email';
export const WORSE_BY = 1.25;
export const QUIET_DAYS = 14;
/** A closed issue stays in the email for this many days. */
export const SHOW_CLOSED_DAYS = 7;
const DAY = 86_400_000;

const markerOf = key => `<!-- anomaly:ops.${key} -->`;
const READING = /<!-- ops-reading:([\d.e-]+) -->/g;

/** The worst reading in a set of texts, or null. */
export function worstReading(texts) {
  const all = texts.flatMap(t =>
    [...String(t || '').matchAll(READING)].map(m => Number(m[1])),
  );
  const ok = all.filter(Number.isFinite);
  return ok.length ? Math.max(...ok) : null;
}

/**
 * What to do with a flagged row.
 * @param {object} row a row of ops-rows.mjs with `level` over or check
 * @param {object[]} issues the ops issues, newest first: {number, state,
 *   closedAt, body, comments: string[]}
 * @returns {{action: 'file'|'comment'|'none', issue: object|null}}
 */
export function decide(row, issues, nowMs) {
  const mine = issues.filter(i => i.body.includes(markerOf(row.key)));
  const issue = mine.find(i => i.state === 'open') ?? mine[0] ?? null;
  if (!issue) return {action: 'file', issue: null};
  const known = worstReading([issue.body, ...issue.comments]);
  const worse = known === null || badness(row) >= WORSE_BY * known;
  if (issue.state === 'open')
    return {action: worse ? 'comment' : 'none', issue};
  const quiet = nowMs - Date.parse(issue.closedAt) < QUIET_DAYS * DAY;
  return {action: quiet && !worse ? 'none' : 'file', issue};
}

const readingLines = (row, date, through) => [
  `<!-- ops-reading:${badness(row)} -->`,
  `**${row.label}: ${row.why}** Snapshot ${date}, 7 days through ${
    row.through ?? through
  }.`,
  '',
  `Five windows of 7 days, oldest first: ${row.values
    .map(v => show(row, v))
    .join(', ')}.`,
];

/** The issue text for a row. */
export function issueText(row, {date, through, earlier}) {
  return {
    title: `[Anomaly] ${row.issueTitle}`,
    labels: [
      'anomaly',
      'investigate',
      OPS_LABEL,
      ...(row.platform ? [row.platform.toLowerCase()] : []),
    ],
    body: [
      markerOf(row.key),
      ...readingLines(row, date, through),
      ...(earlier
        ? ['', `An earlier issue for the same number: #${earlier}.`]
        : []),
      '',
      `**Start here.** ${row.look}`,
      '',
      'The triage run investigates this issue (Step 2.5). End each comment with one line for the owner, in plain words and at most 20 words. The next ops email prints it:',
      '',
      '```',
      'Ops status: <what we know, and what happens next>',
      '```',
      '',
      '> Filed by `scripts/signals/ops-email.mjs`. The rules are in `docs/operations/feedback-graph.md`, "The daily ops email".',
    ].join('\n'),
  };
}

/** The ops issues to consider: open, or closed in the last QUIET_DAYS. */
export function readIssues(nowMs, api = ghApi) {
  const rows = api(`repos/${GH_REPO}/issues`, {
    query: {state: 'all', labels: OPS_LABEL, per_page: 100},
    paginate: true,
  });
  return rows
    .filter(
      i =>
        !i.pull_request &&
        (i.state === 'open' ||
          nowMs - Date.parse(i.closed_at) < QUIET_DAYS * DAY),
    )
    .map(i => ({
      number: i.number,
      title: i.title || '',
      url: i.html_url,
      body: i.body || '',
      state: i.state,
      stateReason: i.state_reason || null,
      labels: (i.labels || []).map(l => (typeof l === 'string' ? l : l.name)),
      createdAt: i.created_at,
      closedAt: i.closed_at,
      ...history(i.number, api),
    }));
}

/** The comments of an issue, and the pull requests that say they fix it. */
function history(number, api) {
  const events = api(`repos/${GH_REPO}/issues/${number}/timeline`, {
    query: {per_page: 100},
    paginate: true,
  });
  const claims = new RegExp(
    `\\b(?:refs|ref|fixes|closes|resolves)\\s+#${number}\\b`,
    'i',
  );
  const pulls = new Map();
  for (const e of events) {
    const src = e.event === 'cross-referenced' ? e.source?.issue : null;
    if (src?.pull_request && claims.test(src.body || ''))
      pulls.set(src.number, {
        number: src.number,
        state: src.pull_request.merged_at ? 'merged' : src.state,
      });
  }
  return {
    comments: events
      .filter(e => e.event === 'commented')
      .map(e => e.body || ''),
    pulls: [...pulls.values()],
  };
}

const createWithLabels = it => {
  ensureLabels(it.labels, false);
  return createIssue(it);
};

/**
 * File or comment for each flagged row. → the new issues, in the shape of
 * readIssues. The caller adds them to its list: GitHub's own list did not show
 * them seconds later, and the first email said "None" (2026-12-20).
 */
export function fileFlagged(
  rows,
  issues,
  {date, through, nowMs, dryRun, create = createWithLabels},
) {
  const out = [];
  for (const row of rows.filter(
    r => r.level === 'over' || r.level === 'check',
  )) {
    const d = decide(row, issues, nowMs);
    if (d.action === 'none') {
      console.log(`${row.key}: known, #${d.issue.number} (${d.issue.state})`);
      continue;
    }
    if (d.action === 'comment') {
      console.log(`${row.key}: worse, comment on #${d.issue.number}`);
      if (!dryRun)
        commentOnIssue(
          d.issue.number,
          [
            'The number got worse.',
            '',
            ...readingLines(row, date, through),
          ].join('\n'),
        );
      continue;
    }
    const it = issueText(row, {date, through, earlier: d.issue?.number});
    if (dryRun) {
      console.log(`${row.key}: WOULD FILE "${it.title}"\n${it.body}\n`);
      continue;
    }
    const made = create(it);
    console.log(`${row.key}: filed ${made.url}`);
    out.push({
      number: made.number,
      title: it.title,
      url: made.url,
      body: it.body,
      state: 'open',
      stateReason: null,
      labels: it.labels,
      createdAt: new Date(nowMs).toISOString(),
      closedAt: null,
      comments: [],
      pulls: [],
    });
  }
  return out;
}

const shortDay = iso =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'America/Los_Angeles',
  });

/** The newest line that an agent wrote for the owner, or its finding. */
export function agentLine(comments) {
  for (const c of [...comments].reverse()) {
    const s = /^\W*Ops status:\W*(.+?)\W*$/im.exec(c);
    if (s) return `${s[1]}.`;
    const f = /\*\*Finding[^:*]*:\s*([^*]+?)\*\*/i.exec(c);
    if (f) return f[1].trim();
  }
  return '';
}

/** Where an issue is in the pipeline, in one sentence. */
export function step(issue, nowMs) {
  const has = l => issue.labels.includes(l);
  const fixedIn = issue.labels
    .map(l => /^fixed-in:(\d+)$/.exec(l)?.[1])
    .filter(Boolean)
    .at(-1);
  const open = issue.pulls.find(p => p.state === 'open');
  const merged = issue.pulls.filter(p => p.state === 'merged').at(-1);
  if (issue.state === 'closed')
    return issue.stateReason === 'not_planned'
      ? `Closed ${shortDay(issue.closedAt)} with no fix.`
      : `Fixed and closed ${shortDay(issue.closedAt)}.`;
  if (fixedIn) return `Fixed in build ${fixedIn}. It waits for production.`;
  if (merged) return `Fix merged (#${merged.number}). It waits for a build.`;
  if (open) return `A fix is in review (#${open.number}).`;
  if (has('needs-decision')) return 'It needs your decision.';
  if (has('loop-actionable')) return 'Cause found. The fix run takes it next.';
  const investigated = issue.comments.some(c =>
    /^#{2,3} (Evidence|Triage)\b|^\W*Ops status:/im.test(c),
  );
  if (investigated) return 'Investigated. No fix yet.';
  return nowMs - Date.parse(issue.createdAt) < DAY
    ? 'New. The next triage run takes it (1 PM PT).'
    : `No agent has looked at it since ${shortDay(issue.createdAt)}.`;
}

/** The issue lines of the email: open first, then closed in the last week. */
export function standing(issues, nowMs) {
  return issues
    .filter(
      i =>
        i.state === 'open' ||
        nowMs - Date.parse(i.closedAt) < SHOW_CLOSED_DAYS * DAY,
    )
    .sort(
      (a, b) =>
        (a.state === 'open' ? 0 : 1) - (b.state === 'open' ? 0 : 1) ||
        b.number - a.number,
    )
    .map(i => ({
      number: i.number,
      url: i.url,
      open: i.state === 'open',
      title: i.title.replace(/^\[Anomaly\]\s*/, ''),
      since: shortDay(i.createdAt),
      step: step(i, nowMs),
      said: agentLine(i.comments),
    }));
}
