// @ai
//
// scripts/lib/play-reviews-core.mjs
// ---------------------------------
// The pure parts of the Google Play reviews lane (scripts/play-reviews-triage.mjs):
// the filter that decides which review becomes a GitHub issue, the mapping of an
// Android Publisher `reviews.list` row and of a Play Console bulk-export CSV row
// to one review shape, the CSV parser, and the issue text. No network here, so
// scripts/__tests__/play-reviews-core.test.mjs tests all of it.
//
// Why the filter changed (2026-12-01, work order #1360). The old rule filed a
// review only when it had 1 to 3 stars or an explicit feature ask. A 4 or 5 star
// review that says "translation stopped working" was dropped without a log line.
// The CI runs of 2026-10-21, 10-24 and 11-01 each fetched 1 review with text and
// filed 0. Now a review that reports a broken feature is filed at every star level.
//
// Why the CSV import exists. `reviews.list` returns only about the last 7 days.
// From 2026-10-25 to 2026-10-31 no Diagnostics Watch run started (GitHub billing),
// so the reviews of that week were never read. The monthly reviews CSV in the Play
// Console bulk-report bucket holds every review of the month, so an import of it
// catches up a gap of any length. Both paths use the same review id marker, so an
// issue is never filed twice.

import {
  ghTitle,
  firstWords,
  looksLikeFeatureRequest,
  severityForRating,
} from './triage-common.mjs';

export const MARKER = 'play-review-id:';
export const LABEL = 'play-store';

// Legacy-v1 cutoff. v1 (Flutter, versionCode up to about 100) and v2 (RN, never
// below 812) ship on the same Play package. A review with a version code below
// this floor is a v1 review. A review with no version code is kept.
export const DEFAULT_MIN_VERSION_CODE = 500;

// A review that says a feature does not work. Conservative: each cue names a
// failure, so praise ("works great") does not match. Some cues are in Spanish,
// French, Indonesian, Malay, Turkish and Arabic, because the reviews are
// multilingual.
const PROBLEM_RE = new RegExp(
  [
    String.raw`\b(stopped|stops|stop) (working|playing|loading|downloading)\b`,
    String.raw`\b(not|isn'?t|is not|aren'?t|no longer|doesn'?t|does not|don'?t|won'?t|will not|can'?t|cannot|couldn'?t|unable to)\s+(work|working|load|loading|play|playing|open|opening|download|downloading|show|showing|sync|start|launch)\b`,
    String.raw`\b(broken|broke|crash(es|ed|ing)?|freez(e|es|ing)|froze|stuck|glitch(es|y)?|bug(s|gy)?|error|fails?|failed|failing|disappeared|missing|blank screen|black screen|no sound|no audio|keeps closing)\b`,
    String.raw`\b(please fix|fix (it|this|the)|needs? (a )?fix)\b`,
    String.raw`\b(no funciona|dej[oó] de funcionar|ne fonctionne (plus|pas)|tidak berfungsi|tidak bisa|tak boleh|çalışmıyor)\b`,
    // Arabic has no \b word boundary in JS, so these match as plain substrings.
    String.raw`لا يعمل|لا تعمل|توقف|توقفت|مشكلة|خطأ|لا يفتح`,
  ].join('|'),
  'i',
);

/** True when the text reports that a feature is broken. */
export function looksLikeProblemReport(text) {
  return PROBLEM_RE.test(String(text || ''));
}

/**
 * The filter. Returns why a review is filed, or why it is skipped.
 * @param {{rating:number, text:string, versionCode?:number}} r
 * @param {{minVersionCode?:number}} [o]
 * @returns {{file:boolean, reason:'low-star'|'problem'|'feature'|'no-text'|'praise'|'legacy-v1', feature:boolean}}
 */
export function classifyReview(
  {rating, text, versionCode},
  {minVersionCode = DEFAULT_MIN_VERSION_CODE} = {},
) {
  const t = String(text || '').trim();
  const feature = looksLikeFeatureRequest(t);
  const vc = Number(versionCode) || 0;
  if (vc && vc < minVersionCode)
    return {file: false, reason: 'legacy-v1', feature};
  if (!t) return {file: false, reason: 'no-text', feature};
  if (Number(rating) <= 3) return {file: true, reason: 'low-star', feature};
  // A problem report outranks a feature ask: "X stopped working, please add Y"
  // is a bug first.
  if (looksLikeProblemReport(t))
    return {file: true, reason: 'problem', feature: false};
  if (feature) return {file: true, reason: 'feature', feature};
  return {file: false, reason: 'praise', feature};
}

function isoDate(ms) {
  const n = Number(ms);
  return n > 0 ? new Date(n).toISOString().slice(0, 10) : null;
}

/** One `reviews.list` row → the review shape. Returns null when it has no user comment. */
export function fromApiReview(r) {
  const uc = r?.comments?.[0]?.userComment;
  if (!uc) return null;
  return {
    id: r.reviewId,
    source: 'api',
    rating: Number(uc.starRating) || 0,
    text: String(uc.text || '').trim(),
    author: r.authorName || '',
    lang: uc.reviewerLanguage || '',
    device: uc.device || '',
    osVer: uc.androidOsVersion || '',
    appVersion: uc.appVersionName || '',
    versionCode: Number(uc.appVersionCode) || 0,
    modified: uc.lastModified?.seconds
      ? isoDate(Number(uc.lastModified.seconds) * 1000)
      : null,
    thumbsUp: uc.thumbsUpCount || 0,
  };
}

// ---------------------------------------------------------------------------
// The Play Console reviews CSV (Download reports > Reviews, or the bucket object
// reviews/reviews_<package>_<YYYYMM>.csv). Google writes it in UTF-16LE with a
// byte order mark and a header row. A quoted field can hold commas, doubled
// quotes and line breaks.

/** Decode the bytes of a Play report: UTF-16LE, UTF-16BE or UTF-8 (by the BOM). */
export function decodeReport(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.from(b.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)
    return b.subarray(3).toString('utf8');
  // No BOM. UTF-16LE text of ASCII has a zero in every second byte.
  if (b.length >= 4 && b[1] === 0 && b[3] === 0) return b.toString('utf16le');
  return b.toString('utf8');
}

/** RFC 4180 CSV text → an array of rows (arrays of strings). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some(f => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f !== '')) rows.push(row);
  return rows;
}

/** The review id in a Play Console review link (`...&reviewid=gp:AOqp...`). */
export function reviewIdFromLink(link) {
  const m = /[?&#]reviewid=([^&\s]+)/i.exec(String(link || ''));
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * The bytes of a Play reviews CSV → review objects.
 * @throws when the header has no "Star Rating" column (not a reviews report)
 */
export function parsePlayReviewsCsv(buf) {
  const [header, ...rows] = parseCsv(decodeReport(buf));
  if (!header) return [];
  const col = name =>
    header.findIndex(h => h.trim().toLowerCase() === name.toLowerCase());
  const idx = {
    pkg: col('Package Name'),
    vc: col('App Version Code'),
    vn: col('App Version Name'),
    lang: col('Reviewer Language'),
    device: col('Device'),
    submitMs: col('Review Submit Millis Since Epoch'),
    updateMs: col('Review Last Update Millis Since Epoch'),
    updated: col('Review Last Update Date and Time'),
    rating: col('Star Rating'),
    title: col('Review Title'),
    text: col('Review Text'),
    link: col('Review Link'),
  };
  if (idx.rating < 0)
    throw new Error(
      'not a Play reviews CSV: the header has no "Star Rating" column',
    );
  const get = (r, i) => (i >= 0 && r[i] !== undefined ? r[i].trim() : '');
  return rows.map(r => {
    const title = get(r, idx.title);
    const body = get(r, idx.text);
    const text = title && body ? `${title}\n${body}` : title || body;
    const link = get(r, idx.link);
    const submitMs = get(r, idx.submitMs);
    return {
      // A row with no link gets an id from the package and the submit time. It
      // is stable for the CSV, but the API path cannot match it.
      id:
        reviewIdFromLink(link) ||
        `csv:${get(r, idx.pkg)}:${submitMs || get(r, idx.updated)}`,
      source: 'csv',
      pkg: get(r, idx.pkg),
      rating: Number(get(r, idx.rating)) || 0,
      text,
      author: '',
      lang: get(r, idx.lang),
      device: get(r, idx.device),
      osVer: '',
      appVersion: get(r, idx.vn),
      versionCode: Number(get(r, idx.vc)) || 0,
      modified:
        isoDate(get(r, idx.updateMs) || submitMs) ||
        get(r, idx.updated).slice(0, 10) ||
        null,
      thumbsUp: 0,
    };
  });
}

/** The bucket object of one month: reviews/reviews_<package>_<YYYYMM>.csv */
export function bucketObjectName(pkg, yyyymm) {
  if (!/^\d{6}$/.test(String(yyyymm)))
    throw new Error(`month must be YYYYMM, got "${yyyymm}"`);
  return `reviews/reviews_${pkg}_${yyyymm}.csv`;
}

/**
 * Filter reviews, drop the ones already filed, and count each skip reason.
 * @param {object[]} reviews  review objects (fromApiReview / parsePlayReviewsCsv)
 * @param {Set<string>} already  ids that have an issue
 * @returns {{candidates:object[], skipped:Record<string,number>}}
 */
export function selectCandidates(reviews, already, o = {}) {
  const skipped = {};
  const seen = new Set();
  const candidates = [];
  for (const r of reviews) {
    if (!r || !r.id) continue;
    const c = classifyReview(r, o);
    if (!c.file) {
      skipped[c.reason] = (skipped[c.reason] || 0) + 1;
      continue;
    }
    if (already.has(r.id) || seen.has(r.id)) {
      skipped['already-filed'] = (skipped['already-filed'] || 0) + 1;
      continue;
    }
    seen.add(r.id);
    candidates.push({
      ...r,
      reason: c.reason,
      feature: c.feature,
      severity: severityForRating(r.rating),
    });
  }
  candidates.sort((x, y) => x.rating - y.rating);
  return {candidates, skipped};
}

export function fmtBody(c) {
  const stars = Math.max(0, Math.min(5, c.rating));
  const via =
    c.source === 'csv'
      ? 'the Play Console monthly reviews CSV'
      : 'reviews.list';
  return `**Google Play review** — auto-filed by \`play-reviews-triage\` (from ${via}).

- **Rating:** ${'★'.repeat(stars)}${'☆'.repeat(5 - stars)} (${c.rating}/5)
- **Author:** ${c.author || 'anonymous'}${c.lang ? ` · lang ${c.lang}` : ''}
- **Device:** ${c.device || 'unknown'}${
    c.osVer ? ` · Android API ${c.osVer}` : ''
  }${c.appVersion ? ` · app ${c.appVersion}` : ''}
- **Updated:** ${c.modified || 'unknown'}${
    c.thumbsUp ? ` · 👍 ${c.thumbsUp}` : ''
  }
- **Type:** ${
    c.feature ? 'feature request' : 'problem report'
  }  ·  **Severity:** ${c.severity}${
    c.reason === 'problem'
      ? '  ·  filed because the text reports a broken feature'
      : ''
  }

> ${(c.text || '(no text)').replace(/\n/g, '\n> ')}

### Triage
- [ ] Confirm whether this is a real bug, a UX gap, or a feature ask
- [ ] Reproduce on a release build / link any matching Play-vitals or Sentry signal
- [ ] Reply in Play Console if a response helps the user
- [ ] Fix (or convert to a tracked enhancement), then resolve

Find it in **Play Console → Qariah → Ratings and reviews → Reviews** (review id \`${
    c.id
  }\`).

<!-- ${MARKER}${c.id} -->`;
}

/** A candidate → the item that fileIssues() takes. */
export function toIssueItem(c) {
  return {
    id: c.id,
    title: ghTitle(
      `[Play ★${c.rating}] ${firstWords(c.text)}${
        c.lang ? ` (${c.lang})` : ''
      }`,
    ),
    labels: [
      LABEL,
      'user-review',
      c.feature ? 'enhancement' : 'bug',
      `severity:${c.severity}`,
      'android',
    ],
    body: fmtBody(c),
  };
}

/** "praise 3, no-text 1" — for the log line. */
export function fmtSkipped(skipped) {
  const parts = Object.entries(skipped).map(([k, n]) => `${k} ${n}`);
  return parts.length ? parts.join(', ') : 'none';
}
