#!/usr/bin/env node
// @ai
//
// scripts/resolved-email.mjs — one short email when an owner item closes.
// ---------------------------------------------------------------------------
// Owner request 2026-12-20 (#1862): the owner queue lists only what is open, so
// nothing said what got done. Now each closed owner item sends one email from
// tech@qariah.org to tech@qariah.org: the subject `Qariah resolved: #<n>`, and
// one line that says what got done.
//
//   node scripts/resolved-email.mjs run [--since=<ISO>] [--dry-run]
//        each owner item that closed after --since (default: the last hour) and has no email
//   node scripts/resolved-email.mjs --issue=<n> [--line=<what got done>] [--again] [--dry-run]
//        one closed item. --line replaces the line; --again sends a second email.
//
// WHO RUNS IT. The live Dispatcher (scripts/dispatcher-shadow.mjs on the Mac, every
// 2 minutes) runs `run` after each change in the owner queue (resolvedEmailStep in
// scripts/lib/dispatcher-live.mjs). It reads the closed issues, so every close counts:
// the Steward, a session, scripts/auto-close.mjs, a merged PR, a click on GitHub. The
// script that closes an item does nothing for the email. While the Mac is off, no email
// goes out; the first run after that sends what is missing.
//
// ONCE ONLY. Before a send, it looks for the record of this close: the comment that it
// writes on the issue, then the Sent folder of the mailbox (a send whose comment failed).
// An item that opens again and closes again gets a new email.
//
// Gmail: scripts/lib/gmail-client.mjs (no new credential). Shadow mode sends nothing.
// Exit 0 = nothing is left to send, 1 = an email or its record failed (the Dispatcher
// tries again), 2 = usage error. It never prints a token.
//
// The rules: scripts/lib/resolved-email.mjs (tests: scripts/__tests__/resolved-email.test.mjs).

import {pathToFileURL} from 'node:url';
import {makeGmailClient} from './lib/gmail-client.mjs';
import {LABEL} from './lib/owner-queue.mjs';
import {redactSecrets} from './lib/redact.mjs';
import {
  closeNotePr,
  doneLine,
  isRecorded,
  parseArgs,
  resolvedComment,
  resolvedEmail,
  resolvedItems,
  resolvedQuery,
} from './lib/resolved-email.mjs';
import {
  GH_REPO,
  commentOnIssue,
  ghApi,
  isShadowRun,
} from './lib/triage-common.mjs';
import {ALERT_MAILBOX, rawMessage} from './lib/urgent-email.mjs';

const HOUR = 36e5;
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

/**
 * The PR that closed the issue → {number, title}, or null: the PR of the close note, else
 * the PR with `Closes #n`. REST does not say the second one, so that is one GraphQL read.
 * A failure only makes the line less exact.
 */
function closerPr(issue, comments, {api, log}) {
  const n = issue.number;
  const [owner, name] = GH_REPO.split('/');
  try {
    const noted = closeNotePr(issue, comments);
    if (noted) return api(`repos/${GH_REPO}/pulls/${noted}`);
    const r = api('graphql', {
      method: 'POST',
      body: {
        query:
          'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){timelineItems(last:1,itemTypes:CLOSED_EVENT){nodes{... on ClosedEvent{closer{... on PullRequest{number title}}}}}}}}',
        variables: {owner, name, n},
      },
    });
    const [e] = r.data.repository.issue.timelineItems.nodes;
    return e && e.closer && e.closer.number ? e.closer : null;
  } catch (e) {
    log(`resolved-email: #${n}: the closing PR is not known: ${why(e)}`);
    return null;
  }
}

/** Email one closed item → 'sent' | 'recorded' | 'already' | 'dry-run'. */
async function one(issue, {deps, again = false, line = '', dryRun}) {
  const n = issue.number;
  const closed = Date.parse(issue.closed_at);
  const comments = deps.api(`repos/${GH_REPO}/issues/${n}/comments`, {
    paginate: true,
  });
  let id = '';
  if (!again) {
    if (isRecorded(comments, closed)) return 'already';
    const sent = await deps
      .gmail()
      .listMessageIds(resolvedQuery(n, closed), {max: 1});
    if (sent.length) id = sent[0].id;
  }
  const found = !!id;
  if (!found) {
    const mail = resolvedEmail(
      issue,
      redactSecrets(
        line || doneLine(issue, comments, closerPr(issue, comments, deps)),
      ),
    );
    if (dryRun) {
      deps.log(`· DRY RUN — Subject: ${mail.subject}\n  ${mail.text.trim()}`);
      return 'dry-run';
    }
    id = (await deps.gmail().sendMessage({raw: rawMessage(mail)})).id;
  } else if (dryRun) {
    deps.log(`· DRY RUN — #${n} went out (${id}); would only comment`);
    return 'dry-run';
  }
  deps.comment(n, resolvedComment({at: iso(deps.now()), id}));
  return found ? 'recorded' : 'sent';
}

export async function main(argv, over = {}) {
  const deps = {...defaults, ...over};
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`resolved-email: ${e.message}`);
    console.error(
      'usage: resolved-email.mjs run [--since=<ISO>] | --issue=<n> [--line=<text>] [--again]   [--dry-run]',
    );
    return 2;
  }
  if (deps.shadow() && !args.dryRun) {
    deps.log('resolved-email: SHADOW: nothing sent');
    return 0;
  }
  try {
    let items;
    if (args.cmd === 'issue') {
      const issue = deps.api(`repos/${GH_REPO}/issues/${args.issue}`);
      const labels = (issue.labels || []).map(l => l.name || l);
      if (issue.state !== 'closed' || !labels.includes(LABEL)) {
        deps.log(
          `resolved-email: #${args.issue} is open or is not an owner-queue item; nothing sent`,
        );
        return 1;
      }
      items = [issue];
    } else {
      const since = args.since || deps.now() - HOUR;
      items = resolvedItems(
        // `since` is the time of the last update, and a close is an update.
        deps.api(`repos/${GH_REPO}/issues`, {
          query: {state: 'closed', labels: LABEL, since: iso(since)},
          paginate: true,
        }),
        since,
      );
    }
    let failed = 0;
    for (const issue of items) {
      // One bad item never stops the next one.
      try {
        const r = await one(issue, {...args, deps});
        if (r === 'sent' || r === 'recorded' || args.cmd === 'issue')
          deps.log(`resolved-email: #${issue.number} ${r}`);
      } catch (e) {
        failed++;
        deps.log(`resolved-email: #${issue.number} FAILED: ${why(e)}`);
      }
    }
    return failed ? 1 : 0;
  } catch (e) {
    deps.log(`resolved-email: FAILED: ${why(e)}`);
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).then(code => process.exit(code));
}
