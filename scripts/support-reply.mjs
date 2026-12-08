#!/usr/bin/env node
// @ai
//
// scripts/support-reply.mjs — post a suggested-reply comment on a support-mail issue.
// ---------------------------------------------------------------------------
// The daily cloud triage uses it (.claude/routines/qariah-daily-triage.md →
// "Support mail"). The support-mail collector on the Mac emails each comment to
// the person who forwarded the mail (scripts/lib/support-reply.mjs). The format
// and the rules: docs/operations/support-mail.md → "Suggested replies".
//
//   # a reply or a follow-up: the file holds the four sections
//   node scripts/support-reply.mjs post --issue=<n> --file=<draft.md> [--kind=reply|followup] [--dry-run]
//
//   # a close-loop reply from a template
//   node scripts/support-reply.mjs close-loop --issue=<n> --kind=catalog|feature-shipped|feature-declined|build \
//     [--version=3.2.6] [--platform=android|ios] [--date=2026-12-07] [--dry-run]
//
//   # check a draft only
//   node scripts/support-reply.mjs check --file=<draft.md>
//
// The draft file has the headings "#### Status", "#### What you do",
// "#### Suggested reply" (the text between `-------- suggested reply --------`
// and `-------- end --------`) and "#### Close the loop". The greeting uses
// `{name}`. The command refuses a draft with an email address that is not ours,
// a missing section, or an issue that has no `support-mail` label.
// Exit: 0 done, 1 refused or GitHub failed, 2 usage error.

import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  KINDS,
  REPLY_MARKER,
  closeLoopComment,
  isReplyComment,
  parseReplyComment,
} from './lib/support-reply.mjs';
import {LABEL, normPolicy} from './lib/support-mail-core.mjs';
import {commentOnIssue, getIssue} from './lib/triage-common.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function parseCli(argv) {
  const [cmd, ...rest] = argv.slice(2);
  const a = {cmd};
  for (const x of rest) {
    const m = x.match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) throw new Error(`unknown argument ${x}`);
    a[m[1]] = m[2] ?? true;
  }
  return a;
}

/** The comment body of a draft: the marker is added when the draft has none. */
export function bodyOfDraft(text, kind = 'reply') {
  if (isReplyComment(text)) return String(text).trim();
  return [
    `<!-- ${REPLY_MARKER} kind=${kind} -->`,
    '**Suggested reply** — the support-mail collector emails this to the person who forwarded the mail. A person sends the reply to the user; the system never does.',
    '',
    String(text).trim(),
  ].join('\n');
}

function policy() {
  const p = JSON.parse(
    readFileSync(join(ROOT, 'docs/operations/auto-sprint-policy.json'), 'utf8'),
  );
  return normPolicy(p.supportMail);
}

function main() {
  let a;
  try {
    a = parseCli(process.argv);
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  const dry = Boolean(a['dry-run']);
  let body;
  if (a.cmd === 'post' || a.cmd === 'check') {
    if (!a.file) {
      console.error('--file=<draft.md> is required');
      return 2;
    }
    const kind = a.kind || 'reply';
    if (!KINDS.includes(kind)) {
      console.error(`--kind must be one of ${KINDS.join(', ')}`);
      return 2;
    }
    body = bodyOfDraft(readFileSync(a.file, 'utf8'), kind);
  } else if (a.cmd === 'close-loop') {
    body = closeLoopComment({
      kind: a.kind || 'build',
      version: a.version,
      platform: a.platform,
      date: a.date,
    });
  } else {
    console.error(
      'usage: support-reply.mjs post|close-loop|check --issue=<n> [--file=<draft.md>] [--kind=...] [--dry-run]',
    );
    return 2;
  }
  const parsed = parseReplyComment(body, policy());
  if (parsed.errors.length) {
    console.error(`refused: ${parsed.errors.join('; ')}`);
    return 1;
  }
  if (a.cmd === 'check') {
    console.log('ok: the draft has the four parts and no foreign address');
    return 0;
  }
  const n = Number(a.issue);
  if (!Number.isInteger(n) || n <= 0) {
    console.error('--issue=<n> is required');
    return 2;
  }
  const issue = getIssue(n);
  if (!(issue.labels || []).some(l => (l.name || l) === LABEL)) {
    console.error(`refused: #${n} has no ${LABEL} label`);
    return 1;
  }
  if (dry) {
    console.log(`WOULD comment on #${n}:\n${body}`);
    return 0;
  }
  console.log(`commented: ${commentOnIssue(n, body)}`);
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(`❌ support-reply: ${e.message}`);
    process.exit(1);
  }
}
