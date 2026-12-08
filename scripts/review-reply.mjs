#!/usr/bin/env node
// @ai
//
// scripts/review-reply.mjs — draft, approve, post developer replies to store reviews.
// ---------------------------------------------------------------------------
// Owner decision 2026-09-07: answering reviews drives engagement, so every
// filed store review gets a drafted reply; the OWNER approves before anything
// posts. Three subcommands, one file, so the approval seam is visible:
//
//   list  [--json]                      review issues that still need a draft
//   draft --issue=<n> --text=<s> | --text-file=<path> [--dry-run]
//                                       post the draft as an issue comment
//                                       (<!-- reply-draft --> marker) + label `reply-draft`;
//                                       --dry-run (or shadow mode) prints it only
//   post  --issue=<n> [--dry-run]       POST the latest draft comment to the store,
//                                       swap labels reply-draft → replied, audit-log
//   asks  --drafts=<json> [--since=<YYYY-MM-DD>] [--run=<task>] [--dry-run]
//                                       App Store reviews with NO issue and no reply →
//                                       one owner-queue `decision` item each (key
//                                       appstore-reply-<short id>) with the review, the
//                                       draft and the lines `send review <id>` and
//                                       `skip review <id>`. <json> maps a short id to the
//                                       draft; a review with no draft is listed, not filed.
//   post-ask --item=<n> [--dry-run]     POST the draft of that owner-queue item, only after
//                                       the owner wrote `send review <id>` on it, then
//                                       close the item (scripts/lib/appstore-reply-ask.mjs)
//
// WHO RUNS WHAT. The daily loop (qariah-triage-loop Step 4) runs `list` and
// `draft` — the prose is the loop's, written per review. `post` runs ONLY in a
// session where the owner named the numbers from the daily card's REPLY DRAFTS
// section. Nothing here posts on a schedule. The owner may edit the draft
// comment on GitHub first; `post` reads the LATEST reply-draft comment.
//
// Platform is read from the issue's labels (`play-store` | `app-store`); the
// review id from the lane's dedup marker (`play-review-id:` | `appstore-review-id:`).
// Play limit 350 chars (Google enforces it; one reply per review, a re-post
// overwrites). App Store limit 5970; one response per review (Apple rejects a
// second — delete in ASC first).
//
// Env: GH_REPO · Play: GOOGLE_PLAY_SA_JSON (string) or GOOGLE_PLAY_SERVICE_ACCOUNT_JSON
// (path) or ~/.android/play-service-account.json; ANDROID_PACKAGE · App Store:
// APP_STORE_CONNECT_API_KEY_ID / _ISSUER_ID / (_API_KEY_P8_B64 or the .p8 file).

import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ANDROID_PACKAGE_NAME, APP_STORE_ID} from './lib/app-ids.mjs';
import {ascGet, ascJwt, ascPost} from './lib/asc-client.mjs';
import {
  APP_STORE_LIMIT,
  askBody,
  askKey,
  askReply,
  askTitle,
  ownerVerdict,
  parseAsk,
  unrepliedReviews,
} from './lib/appstore-reply-ask.mjs';
import {LABEL as QUEUE_LABEL, answerBody, keyOf} from './lib/owner-queue.mjs';
import {ownerOf} from './lib/owner-replies.mjs';
import {draftTextOf, hasLink} from './lib/reply-draft-text.mjs';
import {getPlayAccessToken} from './lib/google-play-auth.mjs';
import {
  GH_REPO,
  addIssueLabels,
  closeIssue,
  commentOnIssue,
  getIssue,
  isCloudSession,
  isShadowRun,
  listIssues,
  removeIssueLabel,
} from './lib/triage-common.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);
const cmd = process.argv.slice(2).find(a => !a.startsWith('--'));
const PACKAGE = process.env.ANDROID_PACKAGE || ANDROID_PACKAGE_NAME;
// Shadow mode (scripts/run-start.sh triage --shadow) forces a dry run.
const DRY = !!args['dry-run'] || isShadowRun();
const MARK = '<!-- reply-draft -->';
const LIMITS = {'play-store': 350, 'app-store': 5970};

const usage = () => {
  console.error(
    'usage:\n  review-reply.mjs list [--json]\n  review-reply.mjs draft --issue=<n> (--text=<s> | --text-file=<path>) [--dry-run]\n  review-reply.mjs post --issue=<n> [--dry-run]\n  review-reply.mjs asks --drafts=<json> [--since=<YYYY-MM-DD>] [--run=<task>] [--dry-run]\n  review-reply.mjs post-ask --item=<n> [--dry-run]',
  );
  process.exit(2);
};

function platformOf(labels) {
  const names = labels.map(l => (typeof l === 'string' ? l : l.name));
  if (names.includes('play-store')) return 'play-store';
  if (names.includes('app-store')) return 'app-store';
  return null;
}
function reviewIdOf(body, platform) {
  const re =
    platform === 'play-store'
      ? /play-review-id:([^\s>]+)/
      : /appstore-review-id:([^\s>]+)/;
  return (body || '').match(re)?.[1] || null;
}
function reviewTextOf(body) {
  return (body || '')
    .split('\n')
    .filter(l => l.startsWith('> '))
    .map(l => l.slice(2).replace(/^\*\*|\*\*$/g, ''))
    .join(' ')
    .trim();
}
function ratingOf(body) {
  return Number((body || '').match(/\((\d)\/5\)/)?.[1]) || null;
}

// ---------------------------------------------------------------- list
function list() {
  const rows = listIssues({state: 'open', labels: 'user-review', limit: 100});
  const need = rows
    .filter(
      r =>
        !r.labels.some(l =>
          ['reply-draft', 'replied', 'legacy-v1', 'wontfix'].includes(l.name),
        ),
    )
    .map(r => {
      const platform = platformOf(r.labels);
      return {
        number: r.number,
        title: r.title,
        platform,
        reviewId: reviewIdOf(r.body, platform),
        rating: ratingOf(r.body),
        text: reviewTextOf(r.body).slice(0, 600),
        limit: LIMITS[platform] || 350,
        url: r.url,
      };
    })
    .filter(r => r.platform && r.reviewId);
  if (args.json) console.log(JSON.stringify(need, null, 2));
  else if (!need.length) console.log('no reviews need a draft');
  else
    for (const r of need)
      console.log(
        `#${r.number}  ${r.platform}  ★${r.rating ?? '?'}  ${r.title.slice(
          0,
          70,
        )}`,
      );
}

// ---------------------------------------------------------------- draft
function draft() {
  const n = Number(args.issue);
  if (!n) usage();
  const text = args['text-file']
    ? readFileSync(args['text-file'], 'utf8').trim()
    : String(args.text || '').trim();
  if (!text) usage();
  const issue = getIssue(n);
  const platform = platformOf(issue.labels);
  if (!platform) throw new Error(`#${n} has no play-store/app-store label`);
  const limit = LIMITS[platform];
  if (text.length > limit)
    throw new Error(
      `draft is ${text.length} chars; ${platform} allows ${limit}`,
    );
  if (hasLink(text)) throw new Error('no links in a store reply');
  const comment = `${MARK}\n**Reply draft** — ${platform}, ${text.length}/${limit} chars. Edit this comment to change the wording; \`post\` reads the latest draft. Posting needs the owner's go from the daily card.\n\n${text}`;
  if (DRY) {
    console.log(
      `· DRY RUN — would post this draft on #${n} and add label reply-draft:\n---\n${comment}\n---`,
    );
    return;
  }
  commentOnIssue(n, comment);
  addIssueLabels(n, ['reply-draft']);
  console.log(`✓ draft posted on #${n} (${platform}, ${text.length} chars)`);
}

// ---------------------------------------------------------------- post
async function postPlay(reviewId, text) {
  const token = await getPlayAccessToken({scope: 'publisher'});
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/reviews/${encodeURIComponent(
      reviewId,
    )}:reply`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({replyText: text}),
    },
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(
      `Play reply ${res.status}: ${JSON.stringify(body).slice(0, 300)}`,
    );
  return body?.result?.replyText ? 'ok' : JSON.stringify(body).slice(0, 120);
}

async function postAppStore(reviewId, text) {
  const jwt = ascJwt();
  const body = await ascPost(
    '/v1/customerReviewResponses',
    {
      data: {
        type: 'customerReviewResponses',
        attributes: {responseBody: text},
        relationships: {
          review: {data: {type: 'customerReviews', id: reviewId}},
        },
      },
    },
    jwt,
  );
  return body?.data?.id ? `ok (${body.data.id})` : 'ok';
}

async function post() {
  const n = Number(args.issue);
  if (!n) usage();
  const issue = getIssue(n, {comments: true});
  const platform = platformOf(issue.labels);
  if (!platform) throw new Error(`#${n} has no play-store/app-store label`);
  if (!issue.labels.some(l => l.name === 'reply-draft'))
    throw new Error(`#${n} carries no reply-draft label — draft first`);
  const reviewId = reviewIdOf(issue.body, platform);
  if (!reviewId) throw new Error(`#${n} has no review id marker`);
  const drafts = (issue.comments || []).filter(c =>
    (c.body || '').includes(MARK),
  );
  if (!drafts.length) throw new Error(`#${n} has no ${MARK} comment`);
  const text = draftTextOf(drafts[drafts.length - 1].body);
  if (!text) throw new Error('draft comment has no text');
  if (hasLink(text)) throw new Error('no links in a store reply');
  if (text.length > LIMITS[platform])
    throw new Error(
      `draft is ${text.length} chars; ${platform} allows ${LIMITS[platform]}`,
    );

  console.log(
    `▶ post #${n} → ${platform} review ${reviewId} (${text.length} chars)${
      DRY ? '  (DRY RUN)' : ''
    }\n---\n${text}\n---`,
  );
  if (DRY) return;
  const result =
    platform === 'play-store'
      ? await postPlay(reviewId, text)
      : await postAppStore(reviewId, text);
  const at = new Date().toISOString();
  removeIssueLabel(n, 'reply-draft');
  addIssueLabels(n, ['replied']);
  commentOnIssue(
    n,
    `Reply posted to ${
      platform === 'play-store' ? 'Google Play' : 'App Store Connect'
    } at ${at} by \`scripts/review-reply.mjs\` (${result}).`,
  );
  if (!isCloudSession()) {
    mkdirSync('build', {recursive: true});
    appendFileSync(
      'build/review-replies.ndjson',
      JSON.stringify({
        at,
        issue: n,
        platform,
        reviewId,
        chars: text.length,
        result,
      }) + '\n',
    );
  }
  console.log(`✓ posted — ${result}`);
}

// ---------------------------------------------------------------- asks (@ai, #1358)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASC_APP_ID = process.env.ASC_APP_ID || APP_STORE_ID;
// The v1/v2 cutoff of the App Store collector (the Actions variable
// V2_APPSTORE_LAUNCH_DATE). A review before it is a review of v1.
const V2_SINCE = process.env.V2_APPSTORE_LAUNCH_DATE || '2026-08-11';

async function asks() {
  const draftsFile = args.drafts;
  if (!draftsFile || draftsFile === true) usage();
  const drafts = JSON.parse(readFileSync(draftsFile, 'utf8'));
  const since = typeof args.since === 'string' ? args.since : V2_SINCE;
  const run = typeof args.run === 'string' ? args.run : 'triage';
  const body = await ascGet(
    `/v1/apps/${ASC_APP_ID}/customerReviews?limit=100&sort=-createdDate&include=response`,
    ascJwt(),
  );
  const reviews = unrepliedReviews(body, {since});
  // A key that has an item (open or closed) is asked once only: a closed
  // item is an answer (sent or skipped).
  const known = new Set(
    listIssues({state: 'all', labels: QUEUE_LABEL}).map(i => keyOf(i.body)),
  );
  console.log(
    `App Store reviews since ${since} with no reply: ${reviews.length}`,
  );
  const dir = mkdtempSync(join(tmpdir(), 'review-asks-'));
  try {
    for (const r of reviews) {
      const head = `  ${r.short} ★${r.rating} ${r.territory} ${r.created.slice(
        0,
        10,
      )} ${r.title.slice(0, 40)}`;
      if (known.has(askKey(r.short))) {
        console.log(`${head} — already asked`);
        continue;
      }
      const draft = String(drafts[r.short] || '').trim();
      if (!draft) {
        console.log(`${head} — no draft in ${draftsFile}; not filed`);
        continue;
      }
      if (hasLink(draft))
        throw new Error(`${r.short}: no links in a store reply`);
      if (draft.length > APP_STORE_LIMIT)
        throw new Error(
          `${r.short}: draft is ${draft.length} chars; the App Store allows ${APP_STORE_LIMIT}`,
        );
      const f = join(dir, `${r.short}.md`);
      writeFileSync(f, askBody(r, draft));
      const cli = [
        join(ROOT, 'scripts/owner-queue.mjs'),
        'ask',
        '--kind=decision',
        `--key=${askKey(r.short)}`,
        `--title=${askTitle(r)}`,
        `--body-file=${f}`,
        `--reply=${askReply(r.short)}`,
        `--run=${run}`,
        `--do=Read the review and the draft, then type send review ${r.short} or skip review ${r.short}.`,
        ...(DRY ? ['--dry-run'] : []),
      ];
      const out = execFileSync(process.execPath, cli, {encoding: 'utf8'});
      console.log(
        `${head} — ${DRY ? 'DRY RUN' : out.trim().split('\n').pop()}`,
      );
      if (DRY) console.log(out);
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

async function postAsk() {
  const n = Number(args.item);
  if (!n) usage();
  const issue = getIssue(n, {comments: true});
  if (!issue.labels.some(l => l.name === QUEUE_LABEL))
    throw new Error(`#${n} is not an owner-queue item`);
  if (issue.state !== 'open') throw new Error(`#${n} is not open`);
  const ask = parseAsk(issue.body);
  if (!ask)
    throw new Error(`#${n} has no App Store review id or no reply-text block`);
  if (!ask.draft) throw new Error(`#${n}: the draft is empty`);
  if (hasLink(ask.draft)) throw new Error('no links in a store reply');
  if (ask.draft.length > APP_STORE_LIMIT)
    throw new Error(
      `draft is ${ask.draft.length} chars; the App Store allows ${APP_STORE_LIMIT}`,
    );
  const verdict = ownerVerdict(issue.comments, ask.short, {
    owner: ownerOf(GH_REPO),
  });
  if (verdict !== 'send')
    throw new Error(
      `#${n}: the owner has not written "send review ${ask.short}" (${
        verdict ? `he wrote "${verdict}"` : 'no answer yet'
      }). Nothing posted.`,
    );
  // Apple keeps one response for each review: refuse when one exists.
  const jwt = ascJwt();
  const live = await ascGet(
    `/v1/customerReviews/${ask.reviewId}?include=response`,
    jwt,
  );
  if (live?.data?.relationships?.response?.data)
    throw new Error(
      `review ${ask.short} already has a reply in App Store Connect. Nothing posted.`,
    );
  console.log(
    `▶ post-ask #${n} → App Store review ${ask.reviewId} (${
      ask.draft.length
    } chars)${DRY ? '  (DRY RUN)' : ''}\n---\n${ask.draft}\n---`,
  );
  if (DRY) return;
  const result = await postAppStore(ask.reviewId, ask.draft);
  const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  closeIssue(n, {
    reason: 'completed',
    comment: answerBody({
      by: 'steward',
      text: `Reply posted to App Store Connect at ${at} by \`scripts/review-reply.mjs post-ask\` (${result}), after the owner's \`send review ${ask.short}\`.`,
      at,
    }),
  });
  console.log(`✓ posted — ${result}; closed #${n}`);
}

(async () => {
  if (cmd === 'list') list();
  else if (cmd === 'draft') draft();
  else if (cmd === 'post') await post();
  else if (cmd === 'asks') await asks();
  else if (cmd === 'post-ask') await postAsk();
  else usage();
})().catch(e => {
  console.error(`❌ ${e.message}`);
  process.exit(1);
});
