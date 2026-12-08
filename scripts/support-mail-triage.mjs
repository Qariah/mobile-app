#!/usr/bin/env node
// @ai
//
// scripts/support-mail-triage.mjs
// -------------------------------
// Support mail (info@qariah.org) → GitHub issues. The runbook is
// docs/operations/support-mail.md; the rules are in
// scripts/lib/support-mail-core.mjs.
//
// It reads the tech@qariah.org mailbox with the token of the google-qariah MCP
// server (scripts/lib/gmail-client.mjs), so it needs no Claude session: the
// LaunchAgent org.qariah.support-mail (scripts/install-support-mail.sh) runs it
// every 2 hours from the task tree, also when the usage limit stops the Claude
// tasks.
//
// Each run:
//   1. reads its state (cursor, last good run) from the closed issue
//      "Support mail collector state" (label collector-state);
//   2. searches the mail after the cursor, minus supportMail.overlapDays;
//   3. skips spam, our own sends, the owner-queue digest, auto-replies and mail
//      that is not to info@ or a forward of a user mail;
//   4. redacts each user mail, and files ONE issue for each Gmail thread (label
//      support-mail). A later message of a known thread is added to its issue.
//      A mail whose content key is already on an issue is not filed again;
//   5. writes the state: the new cursor, and lastGreen when the run was good.
//      The daily card reads lastGreen (sourceFreshness, heartbeat
//      support-mail-state), so a broken collector shows as QUIET in 4 days;
//   6. the reply phase (scripts/lib/support-reply.mjs): emails each new
//      suggested-reply comment of a support-mail issue to the person who
//      forwarded the mail, once, as a reply in the Gmail thread. It sends only
//      to an address in supportMail.forwarders, and never to a user. The state
//      records each comment id that it sent.
//
// Run:
//   node scripts/support-mail-triage.mjs --dry-run   # print, write nothing, send nothing
//   node scripts/support-mail-triage.mjs             # file issues, send the suggested replies
// Flags: --dry-run, --max=<n> (new issues per run; default supportMail.maxPerRun),
//   --days=<n> (read the last n days, not from the cursor), --no-replies (skip
//   step 6), --help
// Env: SUPPORT_MAIL_MAILBOX, WORKSPACE_MCP_CREDENTIALS_DIR (gmail-client.mjs), GH_REPO.
// Exit: 0 good run, 1 a Gmail or GitHub failure (the state records the error).

import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {makeGmailClient} from './lib/gmail-client.mjs';
import {runReplies} from './lib/support-reply.mjs';
import {
  LABEL,
  STATE_LABEL,
  STATE_TITLE,
  THREAD_MARKER,
  KEY_MARKER,
  appendMessage,
  buildIssue,
  buildQuery,
  classifyMessage,
  normPolicy,
  parseState,
  prepareMessage,
  stateBody,
} from './lib/support-mail-core.mjs';
import {
  closeIssue,
  commentOnIssue,
  createIssue,
  ensureLabels,
  firstWords,
  ghTitle,
  listIssues,
  looksLikeFeatureRequest,
  markersIn,
  updateIssue,
  GH_REPO,
  ghApi,
} from './lib/triage-common.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IS_MAIN = Boolean(
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href,
);

export function parseCli(argv) {
  const a = {dryRun: false, max: null, days: null, help: false, replies: true};
  for (const x of argv.slice(2)) {
    if (x === '--dry-run') a.dryRun = true;
    else if (x === '--no-replies') a.replies = false;
    else if (x.startsWith('--max=')) a.max = parseInt(x.slice(6), 10) || null;
    else if (x.startsWith('--days=')) a.days = parseInt(x.slice(7), 10) || null;
    else if (x === '--help' || x === '-h') a.help = true;
    else throw new Error(`unknown option ${x}`);
  }
  return a;
}

function loadPolicy() {
  const p = JSON.parse(
    readFileSync(join(ROOT, 'docs/operations/auto-sprint-policy.json'), 'utf8'),
  );
  return normPolicy(p.supportMail);
}

/** The state issue (closed, label collector-state), or null. */
function readStateIssue() {
  return (
    listIssues({state: 'all', labels: STATE_LABEL}).find(
      i => i.title === STATE_TITLE,
    ) || null
  );
}

function writeState(issue, state, dryRun) {
  const body = stateBody(state);
  if (dryRun) {
    console.log(`\nWOULD write the state: ${JSON.stringify(state)}`);
    return;
  }
  if (issue) {
    updateIssue(issue.number, {body});
    return;
  }
  ensureLabels([STATE_LABEL], false);
  const made = createIssue({title: STATE_TITLE, body, labels: [STATE_LABEL]});
  // Closed, so it never shows in the triage queue. The collector still reads it.
  closeIssue(made.number, {reason: 'not planned'});
  console.log(`  made the state issue #${made.number} (closed)`);
}

/**
 * One run. The I/O comes in `io`, so a test can run it with fakes.
 * @returns {Promise<{filed:number, appended:number, dup:number, skipped:Record<string,number>, read:number}>}
 */
export async function run({
  args,
  policy,
  io,
  now = Date.now(),
  log = console.log,
}) {
  const stateIssue = io.readStateIssue();
  const state = parseState(stateIssue && stateIssue.body);
  const cursor = args.days ? null : Number(state.cursor) || null;
  const q = args.days
    ? buildQuery({...policy, firstRunDays: args.days}, null, now)
    : buildQuery(policy, cursor, now);
  log(
    `▶ support-mail  mailbox=${policy.mailbox}${
      args.dryRun ? '  (DRY RUN)' : ''
    }`,
  );
  log(`  query: ${q}`);

  const stats = {filed: 0, appended: 0, dup: 0, skipped: {}, read: 0};
  const max = args.max || Number(policy.maxPerRun) || 20;
  let newCursor = cursor;
  let lastError = '';
  const labelsDone = new Set();
  let lane = null;
  try {
    // The issues filed so far (every state): the threads and the content keys.
    lane = io.listLaneIssues();
    const threads = new Map();
    for (const i of lane)
      for (const t of markersIn([i], THREAD_MARKER)) threads.set(t, i);
    const keys = markersIn(lane, KEY_MARKER);

    // Every match: the list is newest first, so a cut would lose the oldest.
    const ids = await io.gmail.listMessageIds(q, {max: 5000});
    const msgs = [];
    for (const {id} of ids) msgs.push(await io.gmail.getMessage(id));
    msgs.sort((a, b) => Number(a.internalDate) - Number(b.internalDate));
    stats.read = msgs.length;

    for (const msg of msgs) {
      const c = classifyMessage(msg, policy);
      if (c.kind === 'skip') {
        stats.skipped[c.reason] = (stats.skipped[c.reason] || 0) + 1;
      } else {
        const m = prepareMessage(c, msg, policy);
        if (keys.has(m.key)) {
          stats.dup++;
        } else if (threads.has(m.threadId)) {
          const issue = threads.get(m.threadId);
          const body = appendMessage(issue.body || '', m);
          if (!body) {
            log(
              `  ⚠ #${issue.number} is full; message ${m.messageId} not added`,
            );
          } else if (args.dryRun) {
            log(`  WOULD add message ${m.messageId} to #${issue.number}`);
          } else if (String(issue.state).toLowerCase() === 'closed') {
            // A new mail on a closed thread: open it again, so triage sees it.
            io.updateIssue(issue.number, {body, state: 'open'});
            io.commentOnIssue(
              issue.number,
              'Reopened: a new message came in this mail thread (see the newest "Message" section of the body).',
            );
            issue.state = 'open';
            log(`  + reopened #${issue.number} with a new message`);
          } else {
            io.updateIssue(issue.number, {body});
            log(`  + added a message to #${issue.number}`);
          }
          issue.body = body || issue.body;
          keys.add(m.key);
          stats.appended++;
        } else {
          if (stats.filed >= max) {
            log(
              `  cap of ${max} new issues reached; the rest waits for the next run`,
            );
            break;
          }
          const it = buildIssue(m, {
            looksLikeFeatureRequest,
            ghTitle,
            firstWords,
          });
          if (args.dryRun) {
            log(
              `\n${'─'.repeat(72)}\nWOULD FILE: ${
                it.title
              }\n  labels: ${it.labels.join(', ')}`,
            );
            log(
              it.body
                .split('\n')
                .map(l => `  ${l}`)
                .join('\n'),
            );
            threads.set(m.threadId, {number: 0, body: it.body});
          } else {
            const missing = it.labels.filter(l => !labelsDone.has(l));
            if (missing.length) io.ensureLabels(missing);
            for (const l of missing) labelsDone.add(l);
            const made = io.createIssue(it);
            log(`  ✅ filed → ${made.url}`);
            threads.set(m.threadId, {number: made.number, body: it.body});
          }
          keys.add(m.key);
          stats.filed++;
        }
      }
      // The cursor moves only past a message that is done.
      newCursor =
        Math.max(newCursor || 0, Number(msg.internalDate) || 0) || null;
    }
  } catch (e) {
    // The state issue is on GitHub: no local path (it names the account).
    lastError = String(e.message || e)
      .split(homedir())
      .join('~')
      .slice(0, 300);
  }

  const at = new Date(now).toISOString();
  const next = {
    ...state,
    cursor: newCursor,
    lastRun: at,
    lastResult: lastError ? 'failed' : 'ok',
    lastError: lastError || undefined,
    ...(lastError ? {} : {lastGreen: at}),
  };
  // A --days run reads an old window: it must not move the cursor back.
  if (args.days && state.cursor)
    next.cursor = Math.max(Number(state.cursor), Number(newCursor) || 0);
  io.writeState(stateIssue, next);

  // Step 6: the suggested replies. Its own errors do not touch lastGreen (the
  // heartbeat of the mail phase), but they fail the run and stay in the state.
  let replyError = '';
  if (args.replies !== false && io.listComments) {
    try {
      const ref = stateIssue || (args.dryRun ? null : io.readStateIssue());
      const r = await runReplies({
        lane: lane || io.listLaneIssues(),
        state: next,
        policy,
        io: {
          listComments: io.listComments,
          gmail: io.gmail,
          saveState: s => io.writeState(ref, s),
        },
        dryRun: args.dryRun,
        now,
        repo: io.repo || GH_REPO,
        log,
      });
      stats.replies = {sent: r.sent, refused: r.refused, pending: r.pending};
      if (r.failed.length) {
        replyError = `reply phase: ${r.failed.join(' | ')}`.slice(0, 300);
        if (!args.dryRun)
          io.writeState(ref, {...r.state, lastReplyError: replyError});
      } else if (!args.dryRun && r.state.lastReplyError) {
        io.writeState(ref, {...r.state, lastReplyError: undefined});
      }
    } catch (e) {
      replyError = `reply phase: ${String(e.message || e)
        .split(homedir())
        .join('~')
        .slice(0, 280)}`;
    }
  }

  const skipped = Object.entries(stats.skipped)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
  log(
    `\n▶ done — ${stats.read} read, ${args.dryRun ? 'would file' : 'filed'} ${
      stats.filed
    }, added ${stats.appended} to a known thread, ${stats.dup} already filed${
      skipped ? `; skipped: ${skipped}` : ''
    }.`,
  );
  if (stats.replies)
    log(
      `  suggested replies: ${args.dryRun ? 'would send' : 'sent'} ${
        args.dryRun
          ? stats.replies.pending - stats.replies.refused
          : stats.replies.sent
      }, refused ${stats.replies.refused}`,
    );
  if (lastError || replyError) {
    const err = new Error([lastError, replyError].filter(Boolean).join('; '));
    err.stats = stats;
    throw err;
  }
  return stats;
}

if (IS_MAIN) {
  let args;
  try {
    args = parseCli(process.argv);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (args.help) {
    console.log(
      'Usage: node scripts/support-mail-triage.mjs [--dry-run] [--max=<n>] [--days=<n>] [--no-replies]',
    );
    process.exit(0);
  }
  const policy = loadPolicy();
  const io = {
    gmail: makeGmailClient({
      email: process.env.SUPPORT_MAIL_MAILBOX || policy.mailbox,
    }),
    readStateIssue,
    listLaneIssues: () => listIssues({state: 'all', labels: LABEL}),
    writeState: (issue, state) => writeState(issue, state, args.dryRun),
    ensureLabels: labels => ensureLabels(labels, false),
    createIssue: it => createIssue(it),
    updateIssue: (n, f) => updateIssue(n, f),
    commentOnIssue: (n, b) => commentOnIssue(n, b),
    repo: GH_REPO,
    // The repository's issue comments since a time (one paged read).
    listComments: since =>
      ghApi(`repos/${GH_REPO}/issues/comments`, {
        query: {since, sort: 'created', direction: 'asc'},
        paginate: true,
      }).map(c => ({
        id: c.id,
        issueNumber: Number(
          String(c.issue_url || '')
            .split('/')
            .pop(),
        ),
        body: c.body || '',
        author: c.user && c.user.login,
        createdAt: c.created_at,
      })),
  };
  run({args, policy, io}).then(
    () => process.exit(0),
    e => {
      console.error(`❌ support-mail: ${e.message}`);
      process.exit(1);
    },
  );
}
