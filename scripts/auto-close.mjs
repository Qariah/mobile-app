#!/usr/bin/env node
// @ai
//
// scripts/auto-close.mjs — close the owner-queue items whose work is done (owner, 2026-12-10).
// -------------------------------------------------------------------------------------------
// Owner rule, 2026-12-10: "I want the graph and pipeline to automatically mark things as
// closed once they're completed. And if I find out that it's not done correctly, I will
// just have it reopen or open a new one."
//
// It reads each open `owner-queue` issue, finds the rule that fits it
// (scripts/lib/auto-close.mjs ruleFor), reads the live state of that rule, and closes the
// item when the check passes. The close comment names the rule, what it checked and the
// evidence (autoCloseNote). An item with no rule stays for the Steward.
//
//   node scripts/auto-close.mjs sweep [--issue=<n>] [--dry-run] [--json]
//
// The workflow .github/workflows/auto-close.yml runs it every hour and after each merge
// into qariah-main. REST only (scripts/lib/triage-common.mjs), so it works on GitHub, on
// the Mac and in a cloud session. Shadow mode refuses every write.
// Exit: 0 done (also "nothing to close"), 1 a GitHub error, 2 usage.

import {pathToFileURL} from 'node:url';
import {
  GH_REPO,
  closeIssue,
  getIssue,
  ghApi,
  isShadowRun,
  listIssues,
} from './lib/triage-common.mjs';
import {LABEL, parseQueueIssue, pendingAnswers} from './lib/owner-queue.mjs';
import {ownerOf} from './lib/owner-replies.mjs';
import {
  autoCloseNote,
  dispatchIssueOf,
  planAutoClose,
  prsNamedBy,
  ruleFor,
} from './lib/auto-close.mjs';
import {parseWorkOrderBlock} from './work-lib.mjs';

const iso = (t = Date.now()) =>
  new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

function comments(n) {
  return ghApi(`repos/${GH_REPO}/issues/${n}/comments`, {
    query: {per_page: 100},
    paginate: true,
  }).map(c => ({
    id: c.id,
    body: c.body || '',
    url: c.html_url,
    createdAt: c.created_at,
    user: {login: c.user && c.user.login},
  }));
}

/** The live reads, one function for each fact (the tests give fakes). */
export function liveReads(env = process.env) {
  let orders = null;
  return {
    pr: n => {
      const p = ghApi(`repos/${GH_REPO}/pulls/${n}`);
      return {
        merged: Boolean(p.merged_at),
        mergedAt: p.merged_at || null,
        state: p.state,
        base: p.base && p.base.ref,
      };
    },
    heartbeat: async () => {
      const {heartbeatAge, DAILY_CARD} =
        await import('./lib/dispatcher-live.mjs');
      const {botLogin} = await import('./lib/gh-identity.mjs');
      const trusted = new Set(
        [ownerOf(GH_REPO), botLogin(env)]
          .filter(Boolean)
          .map(s => s.toLowerCase()),
      );
      return heartbeatAge({
        api: ghApi,
        repo: GH_REPO,
        card: Number(env.QARIAH_DAILY_CARD) || DAILY_CARD,
        trusted,
        now: Date.now(),
      });
    },
    dispatch: n => {
      const {pending, dispatched} = pendingAnswers(comments(n), {
        owner: ownerOf(GH_REPO),
      });
      return {
        pending: pending.filter(a => a.by === 'owner').length,
        markers: dispatched,
      };
    },
    orders: (session, since) => {
      if (!orders)
        orders = listIssues({state: 'all', labels: 'work-order', since});
      return orders
        .filter(o => (parseWorkOrderBlock(o.body) || {}).holder === session)
        .map(o => ({
          number: o.number,
          url: o.url,
          comments: comments(o.number),
        }));
    },
    comments,
  };
}

/** The facts that the rule of one item needs. */
export async function factsFor(item, reads) {
  const rule = ruleFor(item);
  const facts = {};
  if (rule === 'pr-merged') {
    facts.prs = {};
    for (const n of prsNamedBy(item)) {
      try {
        facts.prs[n] = reads.pr(n);
      } catch {
        /* not read: the plan says so */
      }
    }
  } else if (rule === 'heartbeat-fresh')
    facts.heartbeat = await reads.heartbeat();
  else if (rule === 'answer-delivered')
    facts.dispatch = reads.dispatch(dispatchIssueOf(item.key));
  else if (rule === 'session-done')
    facts.orders = reads.orders(item.session, item.asked || item.createdAt);
  return facts;
}

/**
 * One sweep over the open queue → [{number, title, close, rule, checked|why}].
 * deps = {issues(): slim issues, reads, close(n, note), dry, now}
 */
export async function sweep({
  issues,
  reads,
  close,
  dry = false,
  now = Date.now,
}) {
  const out = [];
  for (const raw of issues()) {
    const item = {
      ...parseQueueIssue(raw),
      body: raw.body,
      state: raw.state,
      closedAt: raw.closedAt || raw.closed_at || null,
    };
    item.comments = reads.comments(item.number);
    let plan;
    try {
      plan = planAutoClose(item, await factsFor(item, reads));
    } catch (e) {
      plan = {
        close: false,
        rule: ruleFor(item),
        why: `read failed: ${e.message.split('\n')[0]}`,
      };
    }
    const row = {number: item.number, title: item.title, ...plan};
    if (plan.close && !dry)
      close(item.number, autoCloseNote({...plan, at: iso(now())}));
    out.push(row);
  }
  return out;
}

async function main(argv = process.argv.slice(2)) {
  const [cmd] = argv.filter(a => !a.startsWith('--'));
  const opt = k =>
    (argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1];
  if (cmd !== 'sweep') {
    console.error(
      'usage: node scripts/auto-close.mjs sweep [--issue=<n>] [--dry-run] [--json]',
    );
    return 2;
  }
  const dry = argv.includes('--dry-run') || isShadowRun();
  const one = Number(opt('issue') || 0);
  const rows = await sweep({
    issues: () =>
      one
        ? [getIssue(one)].filter(i =>
            (i.labels || []).some(l => l.name === LABEL),
          )
        : listIssues({state: 'open', labels: LABEL, limit: 500}),
    reads: liveReads(),
    close: (n, note) => closeIssue(n, {reason: 'completed', comment: note}),
    dry,
  });
  if (argv.includes('--json')) console.log(JSON.stringify(rows, null, 2));
  else {
    for (const r of rows)
      console.log(
        r.close
          ? `auto-close: ${dry ? 'WOULD CLOSE' : 'CLOSED'} #${r.number} (${
              r.rule
            }) — ${r.checked}`
          : `auto-close: keep #${r.number}${r.rule ? ` (${r.rule})` : ''} — ${
              r.why
            }`,
      );
    console.log(
      `auto-close: ${rows.filter(r => r.close).length} of ${
        rows.length
      } open queue item(s) ${dry ? 'would close' : 'closed'}`,
    );
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(
    c => process.exit(c),
    e => {
      console.error(`auto-close: ERROR ${e.message.split('\n')[0]}`);
      process.exit(1);
    },
  );
}
