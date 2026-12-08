#!/usr/bin/env node
// @ai
//
// scripts/play-reviews-triage.mjs
// -------------------------------
// Google Play reviews → GitHub issue triage for Qariah v2 (Android).
//
// Three sources, one filter, one dedup:
//   (default)        Android Publisher reviews.list — text reviews of about the
//                    last 7 days. The daily Diagnostics Watch runs this.
//   --csv=<file>     The Play Console monthly reviews CSV (Download reports >
//                    Reviews). Repeat the flag or separate files with commas.
//   --from-bucket    The same CSV, read from the Play bulk-report bucket with the
//                    service account (scope devstorage.read_only). Give the
//                    months with --months=YYYYMM[,YYYYMM] and the bucket with
//                    --bucket=pubsite_prod_<id> or PLAY_REPORTS_BUCKET.
// Use a CSV source to catch up after a gap of more than 7 days (no run, or a
// failed run). The filter and the issue text are in scripts/lib/play-reviews-core.mjs.
// A review is filed when it has text and: 1 to 3 stars, OR it reports a broken
// feature, OR it asks for a feature. Pure praise is skipped. File-only.
//
// Auth: the SAME service account as the Play-vitals lane. Only the OAuth scope
// differs (androidpublisher for reviews.list, devstorage.read_only for the
// bucket). The bucket needs the Play Console account permission "View app
// information and download bulk reports (read-only)" on that service account.
//
// Run:
//   node scripts/play-reviews-triage.mjs --dry-run
//   node scripts/play-reviews-triage.mjs --csv=reviews_com.qariah.app_202610.csv --dry-run
//   node scripts/play-reviews-triage.mjs --from-bucket --months=202610,202611 --max=40
//
// Flags: --dry-run, --max=15, --csv=<file>, --from-bucket, --months=, --bucket=, --help
// Env:   GOOGLE_PLAY_SA_JSON (JSON string, how CI passes it) OR
//        GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (path) OR ~/.android/play-service-account.json
//        ANDROID_PACKAGE (default com.qariah.app), PLAY_REPORTS_BUCKET, MIN_VERSION_CODE

import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {ANDROID_PACKAGE_NAME} from './lib/app-ids.mjs';
import {getPlayAccessToken} from './lib/google-play-auth.mjs';
import {
  existingMarkers,
  fileIssues,
  emitOutput,
  parseArgs,
} from './lib/triage-common.mjs';
import {
  DEFAULT_MIN_VERSION_CODE,
  LABEL,
  MARKER,
  bucketObjectName,
  fmtSkipped,
  fromApiReview,
  parsePlayReviewsCsv,
  selectCandidates,
  toIssueItem,
} from './lib/play-reviews-core.mjs';

const STORAGE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_only';
export const BUCKET_PERMISSION =
  'Play Console > Users and permissions > the service account > Account permissions > "View app information and download bulk reports (read-only)"';

/** The flags this lane adds to the shared parseArgs(). */
export function parseLaneArgs(argv) {
  const a = {
    ...parseArgs(argv),
    csv: [],
    fromBucket: false,
    months: [],
    bucket: '',
  };
  for (const x of argv.slice(2)) {
    if (x.startsWith('--csv='))
      a.csv.push(...x.slice(6).split(',').filter(Boolean));
    else if (x === '--from-bucket') a.fromBucket = true;
    else if (x.startsWith('--months='))
      a.months.push(...x.slice(9).split(',').filter(Boolean));
    else if (x.startsWith('--bucket=')) a.bucket = x.slice(9);
  }
  return a;
}

async function fetchApiReviews(pkg) {
  let token;
  try {
    token = await getPlayAccessToken({scope: 'publisher'});
  } catch (e) {
    if (e.code !== 'token-mint-failed') throw e;
    throw new Error(
      `Failed to mint androidpublisher token (${e.detail}). Check the service-account's review permissions in Play Console.`,
    );
  }
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}/reviews?maxResults=100`,
    {headers: {Authorization: `Bearer ${token}`}},
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `Reviews API ${res.status}: ${String(
        body.error?.message || res.status,
      ).slice(0, 300)}`,
    );
  }
  return (body.reviews || []).map(fromApiReview).filter(Boolean);
}

/**
 * Read the monthly reviews CSVs from the bulk-report bucket.
 * @throws with the exact Play Console permission on HTTP 401/403
 */
export async function fetchBucketReviews(
  {bucket, pkg, months},
  {fetchImpl = fetch, getToken = getPlayAccessToken} = {},
) {
  if (!bucket)
    throw new Error(
      'no bucket: pass --bucket=pubsite_prod_<id> or set PLAY_REPORTS_BUCKET (Play Console > Download reports > Reviews > Copy Cloud Storage URI)',
    );
  if (!months.length) throw new Error('no months: pass --months=YYYYMM');
  const token = await getToken({scope: STORAGE_SCOPE});
  const out = [];
  for (const m of months) {
    const name = bucketObjectName(pkg, m);
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
      bucket,
    )}/o/${encodeURIComponent(name)}?alt=media`;
    const res = await fetchImpl(url, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (res.status === 404) {
      console.log(`  ${name}: not in the bucket (no reviews that month?)`);
      continue;
    }
    if (res.status === 401 || res.status === 403)
      throw new Error(
        `Cloud Storage ${res.status} on gs://${bucket}/${name}. The service account cannot read the bulk reports. The owner must grant: ${BUCKET_PERMISSION}. Until then, download the CSV in Play Console > Download reports > Reviews and pass --csv=<file>.`,
      );
    if (!res.ok) throw new Error(`Cloud Storage ${res.status} on ${name}`);
    const rows = parsePlayReviewsCsv(Buffer.from(await res.arrayBuffer()));
    console.log(`  ${name}: ${rows.length} review row(s)`);
    out.push(...rows);
  }
  return out;
}

function readCsvReviews(files) {
  const out = [];
  for (const f of files) {
    const rows = parsePlayReviewsCsv(readFileSync(f));
    console.log(`  ${f}: ${rows.length} review row(s)`);
    out.push(...rows);
  }
  return out;
}

async function main() {
  const args = parseLaneArgs(process.argv);
  if (args.help) {
    console.log(
      'Usage: node scripts/play-reviews-triage.mjs [--dry-run] [--max=15] [--csv=<file>] [--from-bucket --months=YYYYMM[,YYYYMM] [--bucket=pubsite_prod_<id>]]',
    );
    return;
  }
  const pkg = process.env.ANDROID_PACKAGE || ANDROID_PACKAGE_NAME;
  const minVersionCode =
    Number(process.env.MIN_VERSION_CODE) || DEFAULT_MIN_VERSION_CODE;
  const source = args.csv.length ? 'csv' : args.fromBucket ? 'bucket' : 'api';
  console.log(
    `▶ play-reviews  pkg=${pkg} source=${source} max=${args.max}${
      args.dryRun ? '  (DRY RUN)' : ''
    }`,
  );

  let reviews;
  if (source === 'csv') reviews = readCsvReviews(args.csv);
  else if (source === 'bucket')
    reviews = await fetchBucketReviews({
      bucket: args.bucket || process.env.PLAY_REPORTS_BUCKET || '',
      pkg,
      months: args.months,
    });
  else reviews = await fetchApiReviews(pkg);
  // A CSV of another package (a wrong file) must not file issues here.
  reviews = reviews.filter(r => !r.pkg || r.pkg === pkg);
  console.log(`  fetched: ${reviews.length} review(s)`);

  const already = existingMarkers(LABEL, MARKER, {dryRun: args.dryRun});
  console.log(`  already filed: ${already.size}`);

  const {candidates, skipped} = selectCandidates(reviews, already, {
    minVersionCode,
  });
  const fresh = candidates.length;
  const toFile = candidates.slice(0, args.max);
  const deferred = fresh - toFile.length;
  console.log(
    `  new user-issue reviews: ${fresh}${
      deferred > 0 ? ` (capping at ${args.max}, +${deferred} next run)` : ''
    }  ·  skipped: ${fmtSkipped(skipped)}`,
  );

  const filed = fileIssues(toFile.map(toIssueItem), {dryRun: args.dryRun});
  console.log(
    `\n▶ done — ${reviews.length} fetched, ${fresh} new, ${
      args.dryRun ? 'would file' : 'filed'
    } ${filed}${deferred > 0 ? ` (+${deferred} deferred)` : ''}.`,
  );
  emitOutput({filed, fresh, deferred, dryRun: args.dryRun});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(e => {
    console.error(`✖ ${e.message}`);
    process.exit(1);
  });
