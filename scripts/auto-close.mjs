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
// Then it reads each open issue with a `fixed-in:<build>` label that is not a queue item
// (2026-12-12, #1607; scripts/lib/auto-close.mjs planFixedInClose). A pipeline fix closes when
// its PR merged; an `info` item with an app fix closes when a later train build passed the
// test case of its title. An app bug still waits for production (scripts/prod-close.mjs).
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
  isFixedInCandidate,
  planAutoClose,
  planFixedInClose,
  prNamesIssue,
  prsNamedBy,
  ruleFor,
  trainBuildOf,
} from './lib/auto-close.mjs';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {workPriorityRules} from './lib/work-priority.mjs';
import {
  parseDeviceCases,
  parseVerificationBlock,
  parseWorkOrderBlock,
} from './work-lib.mjs';

/** The `Work order: #n` number of a PR body, or null. */
const workOrderOf = body => {
  const v = String((parseVerificationBlock(body) || {})['work order'] || '');
  const m = /^#(\d+)$/.exec(v.trim());
  return m ? Number(m[1]) : null;
};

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
    // The PRs that name issue n (`#n` in the title, or `Work order: #n`), from the
    // cross-references of its timeline; the files of each merged one.
    fixPrs: n => {
      const seen = new Set();
      const out = [];
      const events = ghApi(`repos/${GH_REPO}/issues/${n}/timeline`, {
        query: {per_page: 100},
        paginate: true,
      });
      for (const e of events) {
        const src =
          e.event === 'cross-referenced' && e.source && e.source.issue;
        if (!src || !src.pull_request || seen.has(src.number)) continue;
        seen.add(src.number);
        const ref = {title: src.title, workOrder: workOrderOf(src.body)};
        if (!prNamesIssue(ref, n)) continue;
        const p = ghApi(`repos/${GH_REPO}/pulls/${src.number}`);
        const merged = Boolean(p.merged_at);
        let paths = null;
        if (merged)
          try {
            paths = ghApi(`repos/${GH_REPO}/pulls/${src.number}/files`, {
              query: {per_page: 100},
              paginate: true,
            }).map(f => f.filename);
          } catch {
            /* not read: the plan says so */
          }
        out.push({
          number: p.number,
          title: p.title,
          state: p.state,
          merged,
          mergedAt: p.merged_at || null,
          base: p.base && p.base.ref,
          paths,
        });
      }
      return out;
    },
    // The merged train PRs of the last 100 closed PRs into qariah-main (read once).
    trains: (() => {
      let rows = null;
      return () => {
        if (!rows)
          rows = ghApi(`repos/${GH_REPO}/pulls`, {
            query: {
              state: 'closed',
              base: 'qariah-main',
              sort: 'updated',
              direction: 'desc',
              per_page: 100,
            },
          })
            .filter(
              p =>
                p.merged_at &&
                String((p.head && p.head.ref) || '').startsWith('train/'),
            )
            .map(p => ({
              number: p.number,
              build: trainBuildOf(p.title),
              mergedAt: p.merged_at,
              cases: parseDeviceCases(
                (parseVerificationBlock(p.body || '') || {})['device cases'],
              ).filter(c => !c.bad),
            }))
            .filter(t => t.build);
        return rows;
      };
    })(),
  };
}

/** The pipeline path prefixes of the policy (`workPriority.pipelinePathPrefixes`). */
export function pipelinePrefixes(policy) {
  return workPriorityRules(policy || {}).pipelinePathPrefixes || [];
}

/**
 * One sweep over the open issues with a `fixed-in:` label that are not queue items
 * → [{number, title, close, rule, checked|why}].
 * deps = {issues(): slim issues, reads: {fixPrs(n), trains()}, close(n, note), dry, now, prefixes}
 */
export async function sweepFixedIn({
  issues,
  reads,
  close,
  dry = false,
  now = Date.now,
  prefixes = [],
}) {
  const out = [];
  for (const issue of issues().filter(isFixedInCandidate)) {
    let plan;
    try {
      plan = planFixedInClose(issue, {
        prs: reads.fixPrs(issue.number),
        trains: reads.trains(),
        prefixes,
      });
    } catch (e) {
      plan = {
        close: false,
        rule: null,
        why: `read failed: ${e.message.split('\n')[0]}`,
      };
    }
    const row = {number: issue.number, title: issue.title, ...plan};
    if (plan.close && !dry)
      close(issue.number, autoCloseNote({...plan, at: iso(now())}));
    out.push(row);
  }
  return out;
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
  const oneIssue = one ? getIssue(one) : null;
  const reads = liveReads();
  const close = (n, note) =>
    closeIssue(n, {reason: 'completed', comment: note});
  const rows = await sweep({
    issues: () =>
      one
        ? [oneIssue].filter(i => (i.labels || []).some(l => l.name === LABEL))
        : listIssues({state: 'open', labels: LABEL, limit: 500}),
    reads,
    close,
    dry,
  });
  let policy = {};
  try {
    policy = readPolicy();
  } catch {
    /* the defaults of workPriorityRules */
  }
  rows.push(
    ...(await sweepFixedIn({
      issues: () =>
        one ? [oneIssue] : listIssues({state: 'open', labels: 'bug'}),
      reads,
      close,
      dry,
      prefixes: pipelinePrefixes(policy),
    })),
  );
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
      } open queue item(s) and fixed-in issue(s) ${
        dry ? 'would close' : 'closed'
      }`,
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
