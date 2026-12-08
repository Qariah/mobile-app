// @ai
//
// scripts/lib/support-reply.mjs
// -----------------------------
// The suggested-reply email of a support mail (owner, 2026-12-07: D1 A, D2 A,
// D3 A of the proposal "Support reply emails"). The runbook is
// docs/operations/support-mail.md → "Suggested replies".
//
// THE FLOW.
//   1. The daily cloud triage (.claude/routines/qariah-daily-triage.md) writes a
//      suggested-reply COMMENT on a `support-mail` issue (kind reply or
//      followup). prod-close.mjs writes one when it closes a support-mail issue
//      (kind close-loop). The comment has no name and no address: the greeting
//      uses `{name}`.
//   2. The support-mail collector on the Mac (scripts/support-mail-triage.mjs)
//      finds each new comment, fills `{name}` with the first name of the user
//      from the original mail, and emails the person who forwarded the mail, as
//      a reply in the Gmail thread of the forward. It records the comment id in
//      its state issue, so it never sends one comment twice.
//
// RULES THAT THE CODE ENFORCES.
//   - It sends only to an address in supportMail.forwarders. checkRecipient()
//     refuses every other address, also at the moment of the send.
//   - It never emails a user. A person sends each reply from info@.
//   - It reads only comments of a login in supportMail.replyAuthors. The
//     repository has a second collaborator.
//   - A comment with an email address that is not ours is refused: never copy
//     a user's address into GitHub.
//
// THE COMMENT FORMAT (formatReplyComment / parseReplyComment):
//
//   <!-- support-reply:v1 kind=reply -->
//   **Suggested reply** — ...one line...
//
//   #### Status
//   One or two sentences.
//
//   #### What you do
//   1. Send the text between the lines from info@.
//   2. Check the name first.
//
//   #### Suggested reply
//   -------- suggested reply --------
//   Wa alaykum assalam {name},
//   ...
//   -------- end --------
//
//   #### Close the loop
//   What the next email will say, and when.

import {Buffer} from 'node:buffer';
import {
  EMAIL_RE,
  classifyMessage,
  headerMap,
  isOwnAddress,
  normPolicy,
} from './support-mail-core.mjs';

export const REPLY_MARKER = 'support-reply:v1';
export const KINDS = ['reply', 'followup', 'close-loop'];
export const REPLY_START = '-------- suggested reply --------';
export const REPLY_END = '-------- end --------';
export const NAME_SLOT = '{name}';
export const SECTIONS = {
  status: 'Status',
  what: 'What you do',
  reply: 'Suggested reply',
  close: 'Close the loop',
};
/** The newest sent comment ids that the state keeps. */
export const MAX_SENT = 1000;

// ---------------------------------------------------------------------------
// The comment
// ---------------------------------------------------------------------------

/** The body of a suggested-reply comment. */
export function formatReplyComment({
  kind = 'reply',
  status,
  what,
  reply,
  close,
}) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
  const steps = Array.isArray(what)
    ? what.map((s, i) => `${i + 1}. ${s}`).join('\n')
    : String(what || '').trim();
  return [
    `<!-- ${REPLY_MARKER} kind=${kind} -->`,
    '**Suggested reply** — the support-mail collector emails this to the person who forwarded the mail. A person sends the reply to the user; the system never does.',
    '',
    `#### ${SECTIONS.status}`,
    String(status || '').trim(),
    '',
    `#### ${SECTIONS.what}`,
    steps,
    '',
    `#### ${SECTIONS.reply}`,
    REPLY_START,
    String(reply || '').trim(),
    REPLY_END,
    '',
    `#### ${SECTIONS.close}`,
    String(close || '').trim(),
  ].join('\n');
}

/** True when a comment body has the marker. */
export function isReplyComment(body) {
  return String(body || '').includes(`<!-- ${REPLY_MARKER}`);
}

/**
 * Parse a suggested-reply comment.
 * @returns {null | {kind:string, status:string, what:string, reply:string,
 *   close:string, errors:string[]}} null when the body has no marker
 */
export function parseReplyComment(body, policyIn) {
  const policy = normPolicy(policyIn);
  const text = String(body || '').replace(/\r\n?/g, '\n');
  const m = text.match(
    new RegExp(
      `<!--\\s*${REPLY_MARKER.replace(
        '.',
        '\\.',
      )}(?:\\s+kind=([\\w-]+))?\\s*-->`,
    ),
  );
  if (!m) return null;
  const errors = [];
  const kind = m[1] || 'reply';
  if (!KINDS.includes(kind)) errors.push(`unknown kind "${kind}"`);

  // The suggested reply: the text between the two lines.
  const lines = text.split('\n');
  const a = lines.findIndex(l => l.trim() === REPLY_START);
  const b =
    a >= 0 ? lines.findIndex((l, i) => i > a && l.trim() === REPLY_END) : -1;
  let reply = '';
  if (a < 0 || b < 0) errors.push('no suggested reply between the two lines');
  else
    reply = lines
      .slice(a + 1, b)
      .join('\n')
      .trim();
  if (a >= 0 && b >= 0 && !reply) errors.push('the suggested reply is empty');

  // The other sections: the text under each "#### <heading>" line, outside the reply.
  const outside =
    a >= 0 && b >= 0 ? [...lines.slice(0, a), ...lines.slice(b + 1)] : lines;
  const sec = {};
  let cur = null;
  for (const l of outside) {
    const h = l.match(/^#{2,4}\s+(.+?)\s*$/);
    if (h) {
      const key = Object.keys(SECTIONS).find(
        k => SECTIONS[k].toLowerCase() === h[1].toLowerCase(),
      );
      cur = key || null;
      if (key) sec[key] = [];
      continue;
    }
    if (cur) sec[cur].push(l);
  }
  const get = k => (sec[k] ? sec[k].join('\n').trim() : '');
  const out = {
    kind,
    status: get('status'),
    what: get('what'),
    reply,
    close: get('close'),
    errors,
  };
  for (const k of ['status', 'what', 'close'])
    if (!out[k]) errors.push(`no "${SECTIONS[k]}" text`);

  // Never a user's address in GitHub, and never one in the mail to the forwarder.
  const foreign = (text.match(EMAIL_RE) || []).filter(
    e => !isOwnAddress(e, policy),
  );
  if (foreign.length)
    errors.push('the comment holds an email address that is not ours');
  return out;
}

// ---------------------------------------------------------------------------
// The name
// ---------------------------------------------------------------------------

const NOT_A_NAME = new Set([
  'info',
  'support',
  'admin',
  'team',
  'user',
  'customer',
  'noreply',
  'no-reply',
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'sister',
  'brother',
  'unknown',
]);

/**
 * The first name of a display name, or '' when there is none that is safe.
 * "Aisha Rahman" → "Aisha"; "Rahman, Aisha" → "Aisha"; "aisha" → "Aisha".
 */
export function firstName(display) {
  let s = String(display || '')
    .replace(/["'<>*_‎‏]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.includes('@')) return '';
  if (s.includes(',')) s = s.split(',')[1].trim() || s.split(',')[0].trim();
  const words = s.split(' ');
  let w =
    words.find(x => !NOT_A_NAME.has(x.toLowerCase().replace(/\.$/, ''))) || '';
  if (/[\p{N}]/u.test(w)) return '';
  w = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  // Only letters, an apostrophe or a hyphen: nothing that can carry an instruction.
  if (!w || !/^[\p{L}\p{M}][\p{L}\p{M}'’-]{0,39}$/u.test(w)) return '';
  if (w === w.toLowerCase() || w === w.toUpperCase())
    w = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  return w;
}

/** Put the name in each `{name}`. With no name, drop the slot and the space before it. */
export function fillName(text, name) {
  const s = String(text || '');
  if (name) return s.split(NAME_SLOT).join(name);
  return s.replace(/[ \t]*\{name\}/g, '');
}

// ---------------------------------------------------------------------------
// The address
// ---------------------------------------------------------------------------

const ONE_ADDRESS =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/**
 * The address check. Returns the address in lower case when it is in
 * supportMail.forwarders; throws for every other address.
 */
export function checkRecipient(email, policyIn) {
  const policy = normPolicy(policyIn);
  const e = String(email || '')
    .trim()
    .toLowerCase();
  if (!ONE_ADDRESS.test(e))
    throw new Error('refused: the recipient is not one plain email address');
  if (!policy.forwarders.includes(e))
    throw new Error('refused: the recipient is not in supportMail.forwarders');
  return e;
}

/**
 * Who gets the email (D3 A): the person who forwarded the mail, when that
 * address is a forwarder. A direct mail to info@ (or a forward from another
 * Qariah address) goes to the owner: the first address in forwarders.
 * @returns {string|null}
 */
export function recipientFor({kind, forwarder}, policyIn) {
  const policy = normPolicy(policyIn);
  const f = String(forwarder || '').toLowerCase();
  if (kind === 'forward' && policy.forwarders.includes(f)) return f;
  return policy.forwarders[0] || null;
}

// ---------------------------------------------------------------------------
// The dedupe and the pending list
// ---------------------------------------------------------------------------

/** The comment ids that the state records as sent or refused. */
export function handledIds(state) {
  return new Set(
    [
      ...(state.sentReplies || []),
      ...(state.refusedReplies || []).map(r => r.id),
    ].map(Number),
  );
}

/** Add one id to a list, and keep only the newest MAX_SENT. */
export function remember(list, item) {
  return [...(list || []), item].slice(-MAX_SENT);
}

/**
 * The suggested-reply comments that wait for a send, oldest first.
 * @param {{id:number, issueNumber:number, body:string, author:string, createdAt:string}[]} comments
 * @param {Set<number>} laneNumbers the numbers of the support-mail issues
 */
export function pendingReplies(comments, {laneNumbers, state, policy}) {
  const p = normPolicy(policy);
  const authors = (p.replyAuthors || []).map(a => String(a).toLowerCase());
  const done = handledIds(state || {});
  return comments
    .filter(c => isReplyComment(c.body))
    .filter(c => laneNumbers.has(Number(c.issueNumber)))
    .filter(c => authors.includes(String(c.author || '').toLowerCase()))
    .filter(c => !done.has(Number(c.id)))
    .sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
}

/** The Gmail message ids in an issue body (the "Gmail (tech@ mailbox)" links), in order. */
export function gmailIdsIn(body) {
  return [...String(body || '').matchAll(/#all\/([0-9a-fA-F]{8,})/g)].map(
    m => m[1],
  );
}

// ---------------------------------------------------------------------------
// The email
// ---------------------------------------------------------------------------

/** The subject of a reply: "Re: " and the subject of the mail in the thread. */
export function replySubject(subject) {
  const s = String(subject || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!s) return 'Re: Qariah support';
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

/** The plain text of the email to the forwarder. */
export function emailText(parsed, {name, issueUrl}) {
  const noName = !name && parsed.reply.includes(NAME_SLOT);
  return [
    'Status',
    parsed.status,
    ...(noName
      ? [
          'The original mail has no name that I can use. The greeting has no name.',
        ]
      : []),
    '',
    'What you do',
    parsed.what,
    '',
    REPLY_START,
    fillName(parsed.reply, name),
    REPLY_END,
    '',
    'Close the loop',
    parsed.close,
    '',
    '--',
    `GitHub issue: ${issueUrl}`,
    'The support-mail collector (scripts/support-mail-triage.mjs) sent this email. It sends each suggested reply once. It never emails a user.',
  ].join('\n');
}

function header(v) {
  return String(v || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function encodeWord(s) {
  // ASCII stays plain; other text is an RFC 2047 encoded word.
  return /^[\x20-\x7e]*$/.test(s)
    ? s
    : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

/**
 * The raw MIME message (RFC 2822), base64url, for Gmail messages.send.
 * The recipient passes checkRecipient() here too.
 */
export function buildRaw(
  {from, to, subject, text, inReplyTo, references},
  policy,
) {
  const rcpt = checkRecipient(to, policy);
  const body = Buffer.from(String(text).replace(/\r?\n/g, '\r\n'), 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');
  const h = [
    `From: ${header(from)}`,
    `To: ${rcpt}`,
    `Subject: ${encodeWord(header(subject))}`,
    ...(inReplyTo ? [`In-Reply-To: ${header(inReplyTo)}`] : []),
    ...(references || inReplyTo
      ? [`References: ${header(references || inReplyTo)}`]
      : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
  ];
  return Buffer.from(`${h.join('\r\n')}\r\n\r\n${body}`, 'utf8').toString(
    'base64url',
  );
}

// ---------------------------------------------------------------------------
// The close-loop templates (D2 A)
// ---------------------------------------------------------------------------

const STORES = {android: 'Google Play', ios: 'the App Store'};

/** The store name of a platform; both stores when the platform is not known. */
export function storeName(platform) {
  return STORES[platform] || 'the App Store and Google Play';
}

/**
 * The close-loop comment. Kinds:
 *   build             the fixed build is in production at 100% (prod-close.mjs)
 *   catalog           a catalog fix is live
 *   feature-shipped   a feature ask shipped
 *   feature-declined  the owner decided not to build the feature
 */
export function closeLoopComment({
  kind = 'build',
  version,
  platform,
  date,
} = {}) {
  const store = storeName(platform);
  const v = version ? `Qariah ${version}` : 'the new version of Qariah';
  const what = [
    'Send the text between the lines from info@, as a reply to the mail of the user.',
    'Check the name first.',
  ];
  const sign = 'JazakAllahu khayran,\nThe Qariah team';
  const T = {
    build: {
      status: `The fix is in production: ${v} on ${store}, for all users${
        date ? ` since ${date}` : ''
      }. The issue is closed.`,
      reply: `Assalamu alaykum {name},\n\nThank you again for your report. We fixed the problem in ${v}, and the update is now on ${store}. Please update the app. If you still see the problem, reply to this email and tell us.\n\n${sign}`,
      close:
        'This is the last email for this report. If the user writes again, the triage writes a follow-up.',
    },
    catalog: {
      status: `The catalog fix is live for all users${
        date ? ` since ${date}` : ''
      }. No app update is necessary. The issue is closed.`,
      reply: `Assalamu alaykum {name},\n\nThank you again for your report. We corrected it, and the change is now live in the app. You do not need to update. If you do not see it yet, close Qariah and open it again.\n\n${sign}`,
      close:
        'This is the last email for this report. If the user writes again, the triage writes a follow-up.',
    },
    'feature-shipped': {
      status: `The feature that the user asked for is in ${v} on ${store}. The issue is closed.`,
      reply: `Assalamu alaykum {name},\n\nThank you again for your suggestion. It is now in ${v}, which is on ${store}. Please update the app to try it. We are happy to hear what you think.\n\n${sign}`,
      close: 'This is the last email for this request.',
    },
    'feature-declined': {
      status:
        'The owner decided not to build this feature now. The issue is closed.',
      reply: `Assalamu alaykum {name},\n\nThank you again for your suggestion. We looked at it carefully, and we cannot add it at this time. We keep every request on our list, and we will write to you if this changes.\n\n${sign}`,
      close: 'This is the last email for this request.',
    },
  }[kind];
  if (!T) throw new Error(`unknown close-loop kind ${kind}`);
  return formatReplyComment({kind: 'close-loop', ...T, what});
}

// ---------------------------------------------------------------------------
// The reply phase of the collector
// ---------------------------------------------------------------------------

/**
 * Send each pending suggested reply once. The I/O comes in `io`, so a test
 * runs it with fakes:
 *   io.listComments(sinceIso) → [{id, issueNumber, body, author, createdAt}]
 *   io.gmail.getMessage(id), io.gmail.sendMessage({raw, threadId})
 *   io.saveState(state)   called after EACH send or refusal (no second send
 *                         when a later step fails)
 * @param {{lane:{number:number, body:string}[], state:object, policy:object,
 *   dryRun?:boolean, now?:number, repo:string, log?:Function}} o
 * @returns {Promise<{state:object, sent:number, refused:number, failed:string[], pending:number}>}
 */
export async function runReplies({
  lane,
  state,
  policy: policyIn,
  io,
  dryRun = false,
  now = Date.now(),
  repo,
  log = console.log,
}) {
  const policy = normPolicy(policyIn);
  let st = {...state};
  const out = {sent: 0, refused: 0, failed: [], pending: 0};
  const days = Number(policy.replyLookbackDays) || 14;
  const since = new Date(now - days * 86_400_000).toISOString();
  const byNumber = new Map(lane.map(i => [Number(i.number), i]));
  const pending = pendingReplies(await io.listComments(since), {
    laneNumbers: new Set(byNumber.keys()),
    state: st,
    policy,
  });
  out.pending = pending.length;
  log(
    `\n▶ suggested replies — ${pending.length} pending${
      dryRun ? '  (DRY RUN: no send)' : ''
    }`,
  );

  const refuse = async (c, why) => {
    log(`  ✗ #${c.issueNumber} comment ${c.id}: ${why}`);
    out.refused++;
    if (dryRun) return;
    st = {
      ...st,
      refusedReplies: remember(st.refusedReplies, {
        id: Number(c.id),
        why: why.slice(0, 120),
      }),
    };
    await io.saveState(st);
  };

  for (const c of pending) {
    const issue = byNumber.get(Number(c.issueNumber));
    const parsed = parseReplyComment(c.body, policy);
    if (parsed.errors.length) {
      await refuse(c, `bad comment: ${parsed.errors.join('; ')}`);
      continue;
    }
    // The newest message of the thread in the issue: the one to answer.
    const ids = gmailIdsIn(issue.body);
    if (!ids.length) {
      await refuse(c, 'the issue has no Gmail link');
      continue;
    }
    let msg;
    try {
      msg = await io.gmail.getMessage(ids[ids.length - 1]);
    } catch (e) {
      // Transient: the next run tries again.
      out.failed.push(
        `#${c.issueNumber}: ${String(e.message || e).slice(0, 160)}`,
      );
      continue;
    }
    const cls = classifyMessage(msg, policy);
    const to = recipientFor({kind: cls.kind, forwarder: cls.forwarder}, policy);
    let rcpt;
    try {
      rcpt = checkRecipient(to, policy);
    } catch (e) {
      await refuse(c, e.message);
      continue;
    }
    const h = headerMap(msg.payload);
    const name =
      cls.kind === 'skip' ? '' : firstName(cls.sender && cls.sender.name);
    const text = emailText(parsed, {
      name,
      issueUrl: `https://github.com/${repo}/issues/${c.issueNumber}`,
    });
    const subject = replySubject(h.subject);
    const msgId = h['message-id'] || '';
    const refs = [h.references, msgId].filter(Boolean).join(' ');
    if (dryRun) {
      log(
        `\n  WOULD SEND #${c.issueNumber} comment ${c.id} (${parsed.kind}) to ${rcpt}, thread ${msg.threadId}\n  Subject: ${subject}`,
      );
      log(
        text
          .split('\n')
          .map(l => `  | ${l}`)
          .join('\n'),
      );
      continue;
    }
    const raw = buildRaw(
      {
        from: policy.mailbox,
        to: rcpt,
        subject,
        text,
        inReplyTo: msgId,
        references: refs,
      },
      policy,
    );
    try {
      await io.gmail.sendMessage({raw, threadId: msg.threadId});
    } catch (e) {
      out.failed.push(
        `#${c.issueNumber}: ${String(e.message || e).slice(0, 160)}`,
      );
      // A send that failed after Gmail took it must not go twice: record a
      // 5xx or a network error as sent-unknown, so the owner checks by hand.
      if (!(e.status >= 400 && e.status < 500)) {
        st = {...st, sentReplies: remember(st.sentReplies, Number(c.id))};
        await io.saveState(st);
      }
      continue;
    }
    st = {
      ...st,
      sentReplies: remember(st.sentReplies, Number(c.id)),
      lastReplySent: new Date(now).toISOString(),
    };
    await io.saveState(st);
    out.sent++;
    log(
      `  ✉ sent #${c.issueNumber} comment ${c.id} (${parsed.kind}) to the forwarder`,
    );
  }
  return {...out, state: st};
}
