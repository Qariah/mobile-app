#!/usr/bin/env node
// @ai
//
// scripts/urgent-email.mjs — one email for each escalated owner-queue item.
// ---------------------------------------------------------------------------
// Owner decision 2026-12-15 (#1614): no phone push. Each escalation goes out
// as an email from tech@qariah.org to tech@qariah.org. Claude Duet reads that
// inbox every hour and tells the owner.
//
//   node scripts/urgent-email.mjs run [--dry-run]         each open escalated item with no email yet
//   node scripts/urgent-email.mjs --issue=<n> [--dry-run] send that item again
//   node scripts/urgent-email.mjs --test [--dry-run]      a test email; no issue comment
//
// WHO RUNS IT. The live Dispatcher (scripts/dispatcher-shadow.mjs, the
// LaunchAgent org.qariah.dispatcher-shadow on the Mac, every 2 minutes) runs
// `run` after each change in the owner queue (urgentEmailStep in
// scripts/lib/dispatcher-live.mjs). It needs no Claude session. An escalation
// is the label `escalated` (scripts/owner-queue.mjs escalate), from the Mac or
// from the cloud. So the email goes out in about 3 minutes while the Mac is on.
//
// ONCE ONLY. Before a send, it looks for the record of this escalation: the
// comment that it writes on the issue, then the Sent folder of the mailbox (a
// send whose comment failed). An item that gets the label again gets a new email.
//
// Gmail: scripts/lib/gmail-client.mjs (the token of the google-qariah MCP
// server; no new credential). Shadow mode sends nothing.
// Exit 0 = nothing is left to send, 1 = an email or its record failed (the
// Dispatcher tries again), 2 = usage error. It never prints a token.
//
// The rules: scripts/lib/urgent-email.mjs (tests: scripts/__tests__/urgent-email.test.mjs).

import {pathToFileURL} from 'node:url';
import {makeGmailClient} from './lib/gmail-client.mjs';
import {ESCALATED_LABEL, LABEL} from './lib/owner-queue.mjs';
import {redactSecrets} from './lib/redact.mjs';
import {
  GH_REPO,
  commentOnIssue,
  ghApi,
  isShadowRun,
} from './lib/triage-common.mjs';
import {
  ALERT_MAILBOX,
  emailedComment,
  escalatedAt,
  isEmailed,
  parseArgs,
  rawMessage,
  sentQuery,
  testEmail,
  urgentEmail,
} from './lib/urgent-email.mjs';

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const why = e => redactSecrets(String((e && e.message) || e)).split('\n')[0];

const defaults = {
  api: ghApi,
  comment: commentOnIssue,
  gmail: () => makeGmailClient({email: ALERT_MAILBOX}),
  now: Date.now,
  log: l => console.log(l),
  shadow: isShadowRun,
};

/** Email one issue. `again` skips the once-only check. */
async function one(issue, {deps, again, dryRun}) {
  const n = issue.number;
  const base = `repos/${GH_REPO}/issues/${n}`;
  const mail = urgentEmail(issue, {repo: GH_REPO, nowMs: deps.now()});
  let id = '';
  if (!again) {
    const since =
      escalatedAt(deps.api(`${base}/events`, {paginate: true})) ||
      Date.parse(issue.created_at) ||
      0;
    if (isEmailed(deps.api(`${base}/comments`, {paginate: true}), since))
      return 'already';
    const sent = await deps
      .gmail()
      .listMessageIds(sentQuery(n, since), {max: 1});
    if (sent.length) id = sent[0].id;
  }
  if (dryRun) {
    deps.log(
      id
        ? `· DRY RUN — #${n} went out (${id}); would only comment`
        : `· DRY RUN — would send to ${ALERT_MAILBOX}\nSubject: ${mail.subject}\n\n${mail.text}`,
    );
    return 'dry-run';
  }
  const found = !!id;
  if (!id) id = (await deps.gmail().sendMessage({raw: rawMessage(mail)})).id;
  deps.comment(n, emailedComment({at: iso(deps.now()), id}));
  return found ? 'recorded' : 'sent';
}

export async function main(argv, over = {}) {
  const deps = {...defaults, ...over};
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`urgent-email: ${e.message}`);
    console.error(
      'usage: urgent-email.mjs run | --issue=<n> | --test   [--dry-run]',
    );
    return 2;
  }
  if (deps.shadow() && !args.dryRun) {
    deps.log('urgent-email: SHADOW: nothing sent');
    return 0;
  }
  try {
    if (args.cmd === 'test') {
      const mail = testEmail({at: iso(deps.now())});
      if (args.dryRun) deps.log(`Subject: ${mail.subject}\n\n${mail.text}`);
      else {
        const r = await deps.gmail().sendMessage({raw: rawMessage(mail)});
        deps.log(`urgent-email: test sent (${r.id})`);
      }
      return 0;
    }
    const issues =
      args.cmd === 'issue'
        ? [deps.api(`repos/${GH_REPO}/issues/${args.issue}`)]
        : deps.api(`repos/${GH_REPO}/issues`, {
            query: {state: 'open', labels: `${LABEL},${ESCALATED_LABEL}`},
            paginate: true,
          });
    let failed = 0;
    for (const issue of issues) {
      if (issue.pull_request) continue;
      const labels = (issue.labels || []).map(l => l.name || l);
      if (issue.state !== 'open' || !labels.includes(LABEL)) {
        deps.log(
          `urgent-email: #${issue.number} is closed or is not an owner-queue item; nothing sent`,
        );
        continue;
      }
      // One bad item never stops the next one.
      try {
        const r = await one(issue, {
          deps,
          again: args.cmd === 'issue',
          dryRun: args.dryRun,
        });
        if (r === 'sent' || r === 'recorded')
          deps.log(`urgent-email: #${issue.number} ${r}`);
      } catch (e) {
        failed++;
        deps.log(`urgent-email: #${issue.number} FAILED: ${why(e)}`);
      }
    }
    return failed ? 1 : 0;
  } catch (e) {
    deps.log(`urgent-email: FAILED: ${why(e)}`);
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).then(code => process.exit(code));
}
