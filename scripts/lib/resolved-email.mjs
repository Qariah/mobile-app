// @ai
//
// scripts/lib/resolved-email.mjs
// ------------------------------
// The pure parts of scripts/resolved-email.mjs: one short email when an owner
// item closes (owner request 2026-12-20, #1862). The owner queue email lists
// only what is open, so nothing told the owner what got done.
//
//   Subject: Qariah resolved: #<n>
//   Body:    one line: what got done, then the title of the item
//
// The email goes from tech@qariah.org to tech@qariah.org, as the urgent email does
// (scripts/lib/urgent-email.mjs has the mailbox and the message format).
//
// An OWNER ITEM is an item that the owner queue email lists (digestItems in
// scripts/lib/owner-queue.mjs): a decision, an action, an escalated item, or a comment of
// an upstream maintainer. An `info` item is a note for the Steward: no email.
//
// THE LINE comes from the comment that closed the item (doneLine):
//   1. a line `Resolved: <text>` in that comment. Each closer may write it.
//   2. a PR closed the item: the number and the title of the PR.
//      The PR of a close note (scripts/work-merged.mjs) counts too.
//   3. the rule line of scripts/auto-close.mjs.
//   4. else the first sentence of the comment, with no lead-in such as "Steward (…):".
//
// The record of a sent email is a comment on the issue that starts with
// RESOLVED_MARKER. The `<!--` keeps it out of the owner answers (classifyAnswer).
//
// No I/O here. scripts/__tests__/resolved-email.test.mjs covers every rule.

import {digestItems, parseQueueIssue} from './owner-queue.mjs';
import {ALERT_MAILBOX} from './urgent-email.mjs';

export const RESOLVED_PREFIX = 'Qariah resolved:';
export const RESOLVED_MARKER = '<!-- resolved-email v1';
/** A comment older than this before the close does not say what closed the item. */
export const NOTE_WINDOW_MS = 30 * 60 * 1000;
const LINE_MAX = 200;
const TITLE_MAX = 90;
const SHORT = 50;

const ms = t => Date.parse(t || '') || 0;

const cut = (s, max) => {
  const t = String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= max) return t;
  const at = t.lastIndexOf(' ', max - 1);
  return `${t.slice(0, at > max / 2 ? at : max - 1).replace(/[\s,;:(]+$/, '')}…`;
};

/** Does the owner queue email list this issue while it is open? */
export function isOwnerItem(issue) {
  const {own, upstream} = digestItems([parseQueueIssue(issue)]);
  return own.length + upstream.length > 0;
}

/** Markdown → plain words. */
const plain = s =>
  String(s || '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '')
    .replace(/^\s*(?:[-+>]|\d+\.|#{1,6})\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The lines of a comment that a person reads: no marker, footer, table or code block. */
function textLines(body) {
  const out = [];
  let code = false;
  const text = String(body || '').replace(/<!--[\s\S]*?-->/g, '');
  for (const raw of text.split('\n')) {
    if (/^\s*```/.test(raw)) {
      code = !code;
      continue;
    }
    const l = raw.trim();
    if (code || !l || /^(-{3,}|\|)/.test(l)) continue;
    if (/^(_(Generated|Written|Closed|Filed) by|🤖 Generated)/.test(l))
      continue;
    if (/^\*\*(Answered by the|Closed by itself)/.test(l)) continue;
    out.push(l);
  }
  return out;
}

// "Steward (2026-12-19 05 UTC, lane a): done. ", "Done (owner approved it):", "Fixed: "
const LEAD =
  /^(?:Close note:\s*[A-Z]+\.\s*|(?:Steward|Session note|Recorded)\s*(?:\([^)]*\))?\s*[:.]\s*|(?:Done|Resolved|Fixed)\b\s*(?:\([^)]*\))?\s*(?:[:.]\s*|$))/i;

// "Owner reply (comment of 2026-12-17 13:54 UTC): `hide word audio`"
const OWNER_SAID =
  /^(?:The )?owner(?:'s)? (?:answer|reply)\s*(?:\([^)]*\))?:\s*(?:owner-reply:\s*)?/i;

const noLead = s => {
  let t = s;
  for (let i = 0; i < 3 && LEAD.test(t); i += 1) t = t.replace(LEAD, '');
  return t.trim();
};

/** The first sentence; a short one takes the next sentence too. */
export function firstSentence(s) {
  const parts = String(s).split(/(?<=[.!?])\s+(?=[A-Z0-9#"“])/);
  let t = parts.shift() || '';
  while (parts.length && t.length < SHORT) t += ` ${parts.shift()}`;
  return t.trim();
}

const COMMAND = /^(?:npm|npx|node|gh|git|adb|bash|qariah-\S+|\S+\/\S*)\s/;

/** What one comment says that got done, or ''. */
export function lineOfComment(body) {
  const b = String(body || '');
  const lines = textLines(b);
  const told = lines
    .map(l => plain(l).match(/^Resolved:\s*(\S.*)$/i))
    .find(Boolean);
  if (told) return told[1];
  if (b.includes('<!-- auto-close ')) {
    const l = lines.map(plain).find(x => /^Checked: /.test(x));
    if (l) return l.replace(/^Checked:\s*/, '');
  }
  if (b.includes('<!-- close-note ')) {
    const prs = (b.match(/^prs:\s*(.+)$/m) || [])[1];
    const outcome = (b.match(/^outcome:\s*(\S+)$/m) || [])[1];
    return prs && prs !== 'none'
      ? `The work ended ${outcome || 'DONE'} with PR ${prs}.`
      : `The work ended ${outcome || 'DONE'}.`;
  }
  // The answer of the owner: his words are the result.
  const reply = b.match(/^\s*owner-reply:\s*(\S.*)$/im);
  if (reply) return `The owner answered: ${plain(reply[1])}`;
  // A "Done: …" paragraph after an introduction says more than the introduction.
  const at = lines.findIndex(l => /^\W*(Done|Fixed|Resolved)\b/i.test(l));
  let out = '';
  for (const l of lines.slice(Math.max(at, 0))) {
    const t = noLead(plain(l));
    if (OWNER_SAID.test(t) && !out)
      return `The owner answered: ${t.replace(OWNER_SAID, '')}`;
    if (t)
      out = out
        ? `${out.replace(/[.:]$/, '')}. ${firstSentence(t)}`
        : firstSentence(t);
    // A short sentence ("The stage runs again.") takes the next line too.
    if (out.length >= SHORT) break;
  }
  return out;
}

const isBookkeeping = body =>
  /^\s*<!-- (urgent-email|resolved-email|dispatched|owner-waiting)\b/.test(
    body || '',
  ) || /^\s*Asked again by /.test(body || '');

/** The comments that can say what closed the item, oldest first. */
const nearClose = (issue, comments) =>
  (comments || []).filter(
    c =>
      !isBookkeeping(c.body) &&
      ms(c.created_at) >= ms(issue.closed_at) - NOTE_WINDOW_MS,
  );

/** The PR number of the close note that closed the item (scripts/work-merged.mjs), or null. */
export function closeNotePr(issue, comments) {
  const {body = ''} = nearClose(issue, comments).pop() || {};
  const m = /<!-- close-note /.test(body) && body.match(/^prs:.*?#(\d+)/m);
  return m ? Number(m[1]) : null;
}

/**
 * One line: what got done.
 * @param {object} issue the closed issue (REST shape)
 * @param {{body:string, created_at:string}[]} comments
 * @param {{number:number, title:string}|null} pr the PR that closed the issue
 */
export function doneLine(issue, comments, pr = null) {
  const near = nearClose(issue, comments);
  const last = near[near.length - 1];
  const told = near.find(c =>
    textLines(c.body).some(l => /^Resolved:\s*\S/i.test(plain(l))),
  );
  let line = '';
  if (told) line = lineOfComment(told.body);
  else if (pr) line = `PR #${pr.number} merged: ${plain(pr.title)}`;
  else if (last) line = lineOfComment(last.body);
  if (!line) line = 'Closed on GitHub with no note';
  if (!COMMAND.test(line)) line = line.charAt(0).toUpperCase() + line.slice(1);
  line = cut(line, LINE_MAX);
  const dropped = /^(not_planned|duplicate)$/.test(issue.state_reason || '');
  return dropped ? `Closed, not done: ${line}` : line;
}

/** The email → {subject, text}. The text is one line. */
export function resolvedEmail(issue, line) {
  const l = cut(line, LINE_MAX + 40).replace(/[.\s]+$/, '');
  return {
    subject: `${RESOLVED_PREFIX} #${issue.number}`,
    text: `${l} (item: ${cut(plain(issue.title), TITLE_MAX)})\n`,
  };
}

/** The comment that records a sent email. */
export function resolvedComment({at, id}) {
  return `${RESOLVED_MARKER} at=${at}${
    id ? ` id=${id}` : ''
  } -->\nEmailed to ${ALERT_MAILBOX} ${at}`;
}

/** True when a comment records an email for the close of `closedMs` or later. */
export function isRecorded(comments, closedMs) {
  return (comments || []).some(c => {
    const m = String(c.body || '').match(
      /^<!-- resolved-email v1 at=(\S+)(?: id=\S+)? -->/,
    );
    return !!m && ms(m[1]) >= closedMs;
  });
}

/** The Gmail search for an email of this item that went out after the close. */
export const resolvedQuery = (n, closedMs) =>
  `in:sent subject:"${RESOLVED_PREFIX} #${n}" after:${Math.floor(
    closedMs / 1000,
  )}`;

/** The closed owner items to email: closed at or after `sinceMs`, oldest first. */
export function resolvedItems(issues, sinceMs) {
  return (issues || [])
    .filter(
      i =>
        !i.pull_request &&
        i.state === 'closed' &&
        ms(i.closed_at) >= sinceMs &&
        isOwnerItem(i),
    )
    .sort((a, b) => ms(a.closed_at) - ms(b.closed_at));
}

/** Parse the arguments → {cmd: 'run'|'issue', issue, since, line, again, dryRun}. */
export function parseArgs(argv) {
  const out = {
    cmd: 'run',
    issue: null,
    since: null,
    line: '',
    again: false,
    dryRun: false,
  };
  for (const a of argv) {
    const [, k, v] = a.match(/^--(issue|since|line)=([\s\S]+)$/) || [];
    if (a === 'run') continue;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--again') out.again = true;
    else if (k === 'issue' && /^[1-9]\d*$/.test(v)) {
      out.cmd = 'issue';
      out.issue = Number(v);
    } else if (k === 'since' && ms(v)) out.since = ms(v);
    else if (k === 'line' && v.trim()) out.line = v.trim();
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.cmd === 'run' && (out.line || out.again))
    throw new Error('--line and --again need --issue=<n>');
  return out;
}
