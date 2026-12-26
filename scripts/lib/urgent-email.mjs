// @ai
//
// scripts/lib/urgent-email.mjs
// ----------------------------
// The pure parts of scripts/urgent-email.mjs: one email for each escalated
// owner-queue item (owner decision 2026-12-15, #1614). The email is the alert
// channel. It replaced the phone push of 2026-11-17.
//
// The email goes from tech@qariah.org to tech@qariah.org. Claude Duet reads
// that inbox every hour and tells the owner. The subject starts with
// `Qariah urgent:`. The body has the item number, what is needed and the
// deadline. The daily digest "Qariah owner queue" is a different email
// (scripts/dispatcher-digest.mjs).
//
// The record of a sent email is a comment on the issue that starts with
// EMAILED_MARKER. The `<!--` marker stops classifyAnswer
// (scripts/lib/owner-queue.mjs) from reading the comment as an owner answer.
//
// No I/O here. scripts/__tests__/urgent-email.test.mjs covers every rule.

// The repo's eslint config declares no Node globals; this is a Node builtin.
/* global Buffer */
import {ESCALATED_LABEL, fieldsOf, parseQueueIssue} from './owner-queue.mjs';

/** The only sender and the only recipient. */
export const ALERT_MAILBOX = 'tech@qariah.org';
export const SUBJECT_PREFIX = 'Qariah urgent:';
export const EMAILED_MARKER = '<!-- urgent-email v1';
const BODY_MAX = 1500;
const SUBJECT_MAX = 160;

const oneLine = (s, max) => {
  const t = String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * The deadline line of an item. A date with no time prints the date; a time
 * prints in Pacific time. No `- due:` line → `none set`.
 */
export function deadlineText(due, nowMs = Date.now()) {
  const s = String(due || '').trim();
  if (!s) return 'none set';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const t = Date.parse(dateOnly ? `${s}T12:00:00Z` : s);
  if (!Number.isFinite(t)) return oneLine(s, 80);
  const day = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  };
  const text = new Intl.DateTimeFormat(
    'en-US',
    dateOnly
      ? {...day, timeZone: 'UTC'}
      : {
          ...day,
          hour: 'numeric',
          minute: '2-digit',
          timeZone: 'America/Los_Angeles',
        },
  ).format(new Date(t));
  // A date with no time lasts until the end of that day, Pacific time.
  const end = dateOnly ? Date.parse(`${s}T08:00:00Z`) + 86400000 : t;
  return `${text}${dateOnly ? '' : ' PT'}${end < nowMs ? ' (passed)' : ''}`;
}

/** The text of an item between its field lines and `## Reply`, plain and cut. */
export function detailOf(body) {
  const t = String(body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/^##\s*Reply\s*$/m)[0]
    .replace(
      /^-\s*(kind|run|due|priority|asked|do|not-before|blocks|session|vault-field)\s*:.*$/gim,
      '',
    )
    .replace(/\*\*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return t.length > BODY_MAX
    ? `${t.slice(0, BODY_MAX).trimEnd()}…\n(The rest is on the issue.)`
    : t;
}

/**
 * The email of one escalated issue (the REST shape) → {subject, text}.
 * @param {object} issue
 * @param {{repo:string, nowMs?:number}} o
 */
export function urgentEmail(issue, {repo, nowMs = Date.now()}) {
  const i = parseQueueIssue(issue);
  const f = fieldsOf(issue.body);
  const L = [
    `Item:     #${i.number} (${i.priority}, ${i.kind})`,
    `Needed:   ${oneLine(i.do || i.title, 400)}`,
    `Deadline: ${deadlineText(i.due, nowMs)}`,
  ];
  if (f['not-before']) L.push(`Not before: ${oneLine(f['not-before'], 200)}`);
  if (f.blocks) L.push(`Blocks:   ${oneLine(f.blocks, 200)}`);
  L.push(`Open:     https://github.com/${repo}/issues/${i.number}`);
  if (i.reply) L.push('', 'How to answer (write it on the issue):', i.reply);
  const detail = detailOf(issue.body);
  if (detail) L.push('', 'Detail:', detail);
  L.push(
    '',
    '--',
    'The Qariah pipeline sends one email for each escalated item.',
  );
  return {
    subject: oneLine(
      `${SUBJECT_PREFIX} #${i.number} [${i.priority}] ${i.title}`,
      SUBJECT_MAX,
    ),
    text: `${L.join('\n')}\n`,
  };
}

/** The email of `--test`. */
export function testEmail({at}) {
  return {
    subject: `${SUBJECT_PREFIX} test, nothing needs you`,
    text: `Item:     none (a test of scripts/urgent-email.mjs, ${at})\nNeeded:   nothing\nDeadline: none set\n`,
  };
}

const b64Lines = s =>
  Buffer.from(s, 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');

/** An RFC 2047 header value in words of 75 characters or fewer. */
export function encodeSubject(s) {
  const clean = String(s).replace(/[\r\n]+/g, ' ');
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const words = [];
  let cur = '';
  for (const ch of clean) {
    if (Buffer.byteLength(cur + ch, 'utf8') > 45) {
      words.push(cur);
      cur = '';
    }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words
    .map(w => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`)
    .join('\r\n ');
}

/** The base64url message for Gmail `messages.send`. The address is fixed. */
export function rawMessage({subject, text}) {
  const head = [
    `From: ${ALERT_MAILBOX}`,
    `To: ${ALERT_MAILBOX}`,
    `Subject: ${encodeSubject(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ].join('\r\n');
  const body = b64Lines(String(text).replace(/\r?\n/g, '\r\n'));
  return Buffer.from(`${head}\r\n\r\n${body}`, 'utf8').toString('base64url');
}

/** The comment that records a sent email. */
export function emailedComment({at, id}) {
  return `${EMAILED_MARKER} at=${at}${
    id ? ` id=${id}` : ''
  } -->\nEmailed to ${ALERT_MAILBOX} ${at}`;
}

/** The time (ms) of the newest escalation: the last `labeled escalated` event, else 0. */
export function escalatedAt(events) {
  let t = 0;
  for (const e of events || [])
    if (e.event === 'labeled' && e.label && e.label.name === ESCALATED_LABEL)
      t = Math.max(t, Date.parse(e.created_at) || 0);
  return t;
}

/** True when a comment records an email for the escalation of `sinceMs` or later. */
export function isEmailed(comments, sinceMs) {
  return (comments || []).some(c => {
    const m = String(c.body || '').match(
      /^<!-- urgent-email v1 at=(\S+)(?: id=\S+)? -->/,
    );
    return !!m && (Date.parse(m[1]) || 0) >= sinceMs;
  });
}

/** The Gmail search for an email of this item that went out after the escalation. */
export function sentQuery(n, sinceMs) {
  return `in:sent subject:"${SUBJECT_PREFIX} #${n}" after:${Math.floor(
    sinceMs / 1000,
  )}`;
}

/** Parse the arguments → {cmd: 'run'|'issue'|'test', issue, dryRun}. */
export function parseArgs(argv) {
  const out = {cmd: 'run', issue: null, dryRun: false};
  for (const a of argv) {
    const m = a.match(/^--issue=([1-9]\d*)$/);
    if (a === 'run') continue;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--test' && out.cmd === 'run') out.cmd = 'test';
    else if (m && out.cmd === 'run') {
      out.cmd = 'issue';
      out.issue = Number(m[1]);
    } else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}
