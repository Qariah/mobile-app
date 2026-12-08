// @ai
//
// Tests for the Google Play reviews lane (work order #1360, 2026-12-01):
// the filter in scripts/lib/play-reviews-core.mjs (a 4 or 5 star review that
// reports a broken feature is now filed), the Play Console reviews CSV parser
// (UTF-16LE with a BOM and a header row), the dedup, and the bucket read of
// scripts/play-reviews-triage.mjs (a 403 names the Play Console permission).
//
// Run:  node --test scripts/__tests__/play-reviews-core.test.mjs
//
// No test calls Google or GitHub.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketObjectName,
  classifyReview,
  decodeReport,
  fromApiReview,
  looksLikeProblemReport,
  parseCsv,
  parsePlayReviewsCsv,
  reviewIdFromLink,
  selectCandidates,
  toIssueItem,
} from '../lib/play-reviews-core.mjs';
import {
  BUCKET_PERMISSION,
  fetchBucketReviews,
  parseLaneArgs,
} from '../play-reviews-triage.mjs';

const HEADER = [
  'Package Name',
  'App Version Code',
  'App Version Name',
  'Reviewer Language',
  'Device',
  'Review Submit Date and Time',
  'Review Submit Millis Since Epoch',
  'Review Last Update Date and Time',
  'Review Last Update Millis Since Epoch',
  'Star Rating',
  'Review Title',
  'Review Text',
  'Developer Reply Date and Time',
  'Developer Reply Millis Since Epoch',
  'Developer Reply Text',
  'Review Link',
];

const q = s => `"${String(s).replace(/"/g, '""')}"`;

/** A Play reviews CSV, encoded the way Google writes it: UTF-16LE + BOM. */
function playCsv(rows, {encoding = 'utf16le'} = {}) {
  const text = [HEADER, ...rows].map(r => r.map(q).join(',')).join('\r\n');
  if (encoding === 'utf8') return Buffer.from(text, 'utf8');
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(text, 'utf16le'),
  ]);
}

function row({
  pkg = 'com.qariah.app',
  vc = '4924',
  vn = '3.2.5',
  lang = 'en',
  rating = '5',
  title = '',
  text = '',
  ms = '1791536000000',
  link = 'https://play.google.com/apps/publish?account=1#ReviewDetailsPlace:p=com.qariah.app&reviewid=gp:AOqpTEST1',
} = {}) {
  return [
    pkg,
    vc,
    vn,
    lang,
    'a52q',
    '2026-10-09T08:53:20Z',
    ms,
    '2026-10-09T08:53:20Z',
    ms,
    rating,
    title,
    text,
    '',
    '',
    '',
    link,
  ];
}

// --- the filter -------------------------------------------------------------

test('a 5-star review that says translation stopped working is filed', () => {
  const c = classifyReview({
    rating: 5,
    text: 'Love this app but the translation stopped working',
  });
  assert.equal(c.file, true);
  assert.equal(c.reason, 'problem');
  assert.equal(c.feature, false);
});

test('a 4-star broken-feature report is filed in several phrasings', () => {
  for (const text of [
    "The translation doesn't show anymore",
    'Audio is not playing after the update',
    'app keeps closing when I open the mushaf',
    'Downloads are broken',
    'please fix the bookmarks',
    'الترجمة لا تعمل',
    'la traducción no funciona',
  ]) {
    assert.equal(classifyReview({rating: 4, text}).file, true, text);
  }
});

test('pure praise at 4 or 5 stars is still skipped', () => {
  for (const text of [
    'Beautiful app, works great',
    'MashaAllah the best recitations',
    'Excellent',
  ]) {
    const c = classifyReview({rating: 5, text});
    assert.equal(c.file, false, text);
    assert.equal(c.reason, 'praise');
  }
  assert.equal(looksLikeProblemReport('works perfectly, no problems'), false);
});

test('low stars, feature asks, empty text and v1 keep their old result', () => {
  assert.deepEqual(classifyReview({rating: 2, text: 'meh'}).reason, 'low-star');
  assert.equal(
    classifyReview({rating: 5, text: 'please add a sleep timer'}).reason,
    'feature',
  );
  assert.equal(classifyReview({rating: 1, text: '  '}).reason, 'no-text');
  assert.equal(
    classifyReview({rating: 1, text: 'crash', versionCode: 90}).reason,
    'legacy-v1',
  );
  // No version code: keep it.
  assert.equal(
    classifyReview({rating: 1, text: 'crash', versionCode: 0}).file,
    true,
  );
});

test('selectCandidates drops filed ids and counts each skip reason', () => {
  const reviews = [
    {id: 'a', rating: 5, text: 'translation stopped working'},
    {id: 'b', rating: 5, text: 'great'},
    {id: 'c', rating: 1, text: 'crashes'},
    {id: 'c', rating: 1, text: 'crashes'}, // the same review twice (two CSVs)
    {id: 'd', rating: 3, text: ''},
  ];
  const {candidates, skipped} = selectCandidates(reviews, new Set(['c']));
  assert.deepEqual(
    candidates.map(c => c.id),
    ['a'],
  );
  assert.deepEqual(skipped, {praise: 1, 'already-filed': 2, 'no-text': 1});
});

test('the API row and the CSV row of one review give the same marker', () => {
  const api = fromApiReview({
    reviewId: 'gp:AOqpTEST1',
    authorName: 'A',
    comments: [
      {
        userComment: {
          text: 'translation stopped working',
          starRating: 5,
          appVersionCode: 4924,
          lastModified: {seconds: '1791536000'},
        },
      },
    ],
  });
  const [csv] = parsePlayReviewsCsv(
    playCsv([row({text: 'translation stopped working'})]),
  );
  assert.equal(api.id, csv.id);
  const a = toIssueItem(selectCandidates([api], new Set()).candidates[0]);
  const b = toIssueItem(selectCandidates([csv], new Set()).candidates[0]);
  assert.match(a.body, /<!-- play-review-id:gp:AOqpTEST1 -->/);
  assert.match(b.body, /<!-- play-review-id:gp:AOqpTEST1 -->/);
  assert.ok(b.labels.includes('bug'));
  assert.ok(b.labels.includes('play-store'));
});

// --- the CSV parser -----------------------------------------------------------

test('decodeReport reads UTF-16LE with a BOM, UTF-8 with and without a BOM', () => {
  const s = 'Star Rating,Review Text\r\n5,"الترجمة"';
  const le = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(s, 'utf16le'),
  ]);
  assert.equal(decodeReport(le), s);
  assert.equal(decodeReport(Buffer.from(s, 'utf8')), s);
  assert.equal(
    decodeReport(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s)]),
    ),
    s,
  );
  assert.equal(decodeReport(Buffer.from(s, 'utf16le')), s);
});

test('parseCsv handles quotes, commas and line breaks inside a field', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","he said ""hi""\nthen left"\r\n'), [
    ['a', 'b'],
    ['x, y', 'he said "hi"\nthen left'],
  ]);
});

test('parsePlayReviewsCsv maps a UTF-16LE Play export', () => {
  const reviews = parsePlayReviewsCsv(
    playCsv([
      row({
        rating: '5',
        title: 'Bug',
        text: 'The translation stopped working, please fix',
      }),
      row({
        rating: '4',
        lang: 'ar',
        text: 'تطبيق رائع',
        link: 'https://play.google.com/x?reviewid=gp:AOqpTEST2&p=com.qariah.app',
      }),
      row({rating: '1', text: '', link: '', ms: '1791536001000'}),
    ]),
  );
  assert.equal(reviews.length, 3);
  assert.equal(reviews[0].id, 'gp:AOqpTEST1');
  assert.equal(reviews[0].rating, 5);
  assert.equal(
    reviews[0].text,
    'Bug\nThe translation stopped working, please fix',
  );
  assert.equal(reviews[0].versionCode, 4924);
  assert.equal(reviews[0].modified, '2026-10-09');
  assert.equal(reviews[1].id, 'gp:AOqpTEST2');
  assert.equal(reviews[1].text, 'تطبيق رائع');
  assert.equal(reviews[2].id, 'csv:com.qariah.app:1791536001000');

  const {candidates, skipped} = selectCandidates(reviews, new Set());
  assert.deepEqual(
    candidates.map(c => c.id),
    ['gp:AOqpTEST1'],
  );
  assert.deepEqual(skipped, {praise: 1, 'no-text': 1});
});

test('parsePlayReviewsCsv refuses a file that is not a reviews report', () => {
  assert.throws(
    () => parsePlayReviewsCsv(Buffer.from('Date,Installs\n2026-10-01,3\n')),
    /Star Rating/,
  );
});

test('reviewIdFromLink and bucketObjectName', () => {
  assert.equal(
    reviewIdFromLink('https://x/#ReviewDetailsPlace:p=a&reviewid=gp%3AAOq'),
    'gp:AOq',
  );
  assert.equal(reviewIdFromLink(''), null);
  assert.equal(
    bucketObjectName('com.qariah.app', '202610'),
    'reviews/reviews_com.qariah.app_202610.csv',
  );
  assert.throws(() => bucketObjectName('com.qariah.app', '2026-10'), /YYYYMM/);
});

// --- the collector flags and the bucket read ----------------------------------

test('parseLaneArgs reads the CSV and bucket flags', () => {
  const a = parseLaneArgs([
    'node',
    'x',
    '--csv=a.csv,b.csv',
    '--from-bucket',
    '--months=202610,202611',
    '--bucket=pubsite_prod_1',
    '--max=40',
    '--dry-run',
  ]);
  assert.deepEqual(a.csv, ['a.csv', 'b.csv']);
  assert.equal(a.fromBucket, true);
  assert.deepEqual(a.months, ['202610', '202611']);
  assert.equal(a.bucket, 'pubsite_prod_1');
  assert.equal(a.max, 40);
  assert.equal(a.dryRun, true);
});

test('fetchBucketReviews reads each month and skips a missing month', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    if (url.includes('202611')) return {status: 404, ok: false};
    const buf = playCsv([row({rating: '2', text: 'slow'})]);
    return {
      status: 200,
      ok: true,
      arrayBuffer: async () =>
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
    };
  };
  const reviews = await fetchBucketReviews(
    {
      bucket: 'pubsite_prod_1',
      pkg: 'com.qariah.app',
      months: ['202610', '202611'],
    },
    {fetchImpl, getToken: async () => 'tok'},
  );
  assert.equal(reviews.length, 1);
  assert.match(
    urls[0],
    /\/b\/pubsite_prod_1\/o\/reviews%2Freviews_com\.qariah\.app_202610\.csv\?alt=media$/,
  );
});

test('fetchBucketReviews names the Play Console permission on a 403', async () => {
  await assert.rejects(
    fetchBucketReviews(
      {bucket: 'pubsite_prod_1', pkg: 'com.qariah.app', months: ['202610']},
      {
        fetchImpl: async () => ({status: 403, ok: false}),
        getToken: async () => 't',
      },
    ),
    e => e.message.includes(BUCKET_PERMISSION) && /--csv=/.test(e.message),
  );
});
