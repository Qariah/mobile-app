// @ai
//
// scripts/lib/appstore-reply-ask.mjs
// ----------------------------------
// App Store reviews with no reply, as plain owner asks (work order #1358).
//
// WHY. The App Store collector files only reviews of 3 stars or less, or with a
// feature ask (appstore-reviews-triage.mjs classify). The other reviews get no
// issue, so the reply flow of scripts/review-reply.mjs (an issue, a
// `reply-draft` comment, "post replies <numbers>") never sees them. On
// 2026-12-01 App Store Connect had six v2 reviews with no reply, and no issue
// named any of them.
//
// A reply is public, so it needs the owner's yes. Each review gets ONE
// owner-queue `decision` item (key appstore-reply-<short id>) with the review,
// a reply draft, and the two lines that the owner can type:
//   send review <short id>     post the draft as written
//   skip review <short id>     post nothing
// `node scripts/review-reply.mjs post-ask --item=<n>` posts the draft only
// after the owner wrote `send review <short id>` on the item.
//
// No I/O here. scripts/__tests__/appstore-reply-ask.test.mjs covers it.

import {classifyAnswer} from './owner-queue.mjs';

export const KEY_PREFIX = 'appstore-reply-';
export const APP_STORE_LIMIT = 5970;
const TEXT_OPEN = '<!-- reply-text -->';
const TEXT_CLOSE = '<!-- /reply-text -->';
const ID_RE = /<!--\s*appstore-review-id:([0-9a-f-]+)\s*-->/;

/**
 * The short id of a review: its last 8 significant hex digits.
 * 0000005f-1083-9b03-691d-561200000000 → 691d5612
 */
export function shortReviewId(id) {
  const hex = String(id || '')
    .replace(/-/g, '')
    .replace(/0+$/, '');
  return hex.slice(-8);
}

export const askKey = short => `${KEY_PREFIX}${short}`;

/**
 * The reviews with no reply in an App Store Connect customerReviews response
 * (read with include=response), created on or after `since` (ISO date), with
 * at least `minChars` characters of text. Newest first.
 */
export function unrepliedReviews(body, {since = '', minChars = 20} = {}) {
  return ((body && body.data) || [])
    .filter(
      r =>
        !(
          r.relationships &&
          r.relationships.response &&
          r.relationships.response.data
        ),
    )
    .map(r => {
      const a = r.attributes || {};
      return {
        id: r.id,
        short: shortReviewId(r.id),
        rating: Number(a.rating) || 0,
        title: a.title || '',
        body: a.body || '',
        territory: a.territory || '',
        created: a.createdDate || '',
      };
    })
    .filter(r => !since || r.created.slice(0, 10) >= since)
    .filter(r => `${r.title} ${r.body}`.trim().length >= minChars)
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

/** The title of an ask. */
export function askTitle(r) {
  return `Reply to App Store review ★${r.rating} (${
    r.territory
  }, ${r.created.slice(5, 10)})? send or skip review ${r.short}`;
}

/**
 * The `## Reply` text of an ask: the two lines the owner can type. One line,
 * because owner-queue.mjs reads each flag as one line.
 */
export function askReply(short) {
  return `Type \`send review ${short}\` to post the draft as written, or \`skip review ${short}\` to post nothing.`;
}

const quote = s =>
  String(s || '')
    .split('\n')
    .map(l => `> ${l}`)
    .join('\n');

/** The body of an ask (the part above `## Reply`). */
export function askBody(r, draft) {
  return [
    `<!-- appstore-review-id:${r.id} -->`,
    `An App Store review has no reply. A reply is public, so it needs your yes.`,
    '',
    `**★${r.rating} · ${r.territory} · ${r.created.slice(0, 10)}**`,
    '',
    quote(`**${r.title}**`),
    quote(''),
    quote(r.body),
    '',
    `### Reply draft (${
      String(draft).trim().length
    }/${APP_STORE_LIMIT} characters)`,
    '',
    TEXT_OPEN,
    String(draft).trim(),
    TEXT_CLOSE,
    '',
    'To change the words, edit the draft between the reply-text markers first. Then type `send`.',
    '',
    `Agent: on \`send review ${r.short}\`, run \`node scripts/review-reply.mjs post-ask --item=<this issue>\`. ` +
      'It posts the draft only after that line, and it closes this item. ' +
      `On \`skip review ${r.short}\`, answer this item with \`--by=steward\`. Post nothing.`,
  ].join('\n');
}

/** {reviewId, short, draft} from an ask body, or null. */
export function parseAsk(body) {
  const t = String(body || '');
  const id = t.match(ID_RE);
  const a = t.indexOf(TEXT_OPEN);
  const b = t.indexOf(TEXT_CLOSE);
  if (!id || a < 0 || b < a) return null;
  return {
    reviewId: id[1],
    short: shortReviewId(id[1]),
    draft: t.slice(a + TEXT_OPEN.length, b).trim(),
  };
}

/**
 * The owner's word on an ask: 'send', 'skip' or null. The last line of the
 * owner that names this review wins. classifyAnswer (owner-queue.mjs)
 * decides which comments are the owner's.
 */
export function ownerVerdict(comments, short, {owner}) {
  let verdict = null;
  const re = new RegExp(`^\\s*\`?(send|skip) review ${short}\\b`, 'im');
  for (const c of comments || []) {
    const a = classifyAnswer(c, {owner});
    if (!a || a.by !== 'owner') continue;
    const m = a.text.match(re);
    if (m) verdict = m[1].toLowerCase();
  }
  return verdict;
}
