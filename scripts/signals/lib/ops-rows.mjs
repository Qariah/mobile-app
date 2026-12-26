// @ai
//
// scripts/signals/lib/ops-rows.mjs
// --------------------------------
// The rows of the daily ops email (scripts/signals/ops-email.mjs; owner,
// 2026-12-20): is Qariah up, does it freeze or crash, does it start and play.
// Each row has five windows of 7 days, oldest first. The last one ends on the
// last full day. `judge` applies a fixed limit to each row, with no model.
//
// A window value is null when its source has no number. A source that fails
// gives a row with `error`: the email prints it, and the other rows still go out.

import {PLAY_BAD_BAR, fetchPlayAnr} from '../../lib/anr-card.mjs';
import {labExclusionSQL} from '../../lib/lab-exclusion.mjs';
import {productionCodes} from '../sections/focus.mjs';
import {scrub} from './context.mjs';
import {addDays, laDaySQL, laDaysWhere, laWallToUtc} from './rules.mjs';

export const WINDOWS = 5;
/** A wait above this is an app that iOS paused in the background: nobody waited. */
export const PAUSED_MS = 60_000;
/** A slow-start share needs this many people who opened the app in the window. */
export const MIN_OPENED = 100;

export const GROUPS = {
  up: 'Is it up?',
  freeze: 'Does it freeze or crash?',
  play: 'Does it start and play?',
};

const SLOW_LOOK =
  'PostHog `splash_stalled` with `elapsed_ms` under 60000, against the people with `cold_start_began`, by `$app_build` and `$os_version`. Count only the starts that a person sees: `launch_state` or `app_state` is not `background`. An iPhone build that sends no `app_state` (before #1871) counts its background starts too: do not use its numbers.';

/**
 * One entry for each row.
 *   limit   the value that must not be passed
 *   floor   true: the value must stay above the limit (crash-free people)
 *   rise    also flag a value at this multiple of the middle value of the four
 *           windows before
 *   fall    also flag a value this far below that middle value (floor rows)
 *   minHits a value that comes from fewer people or events than this is never
 *           flagged (a small count is noise)
 *   look    where the triage run starts
 */
export const ROWS = [
  {
    key: 'requests-failed',
    group: 'up',
    label: 'Failed server requests',
    issueTitle: 'Failed server requests rose',
    sub: 'our own servers',
    unit: 'per100k',
    limit: 0.001,
    rise: 3,
    minHits: 100,
    platform: null,
    look: 'Cloudflare, HTTP status 500 and above for the whole zone, by day and by host. Compare with the UptimeRobot monitors in `docs/operations/uptime-monitors.md`.',
  },
  {
    key: 'google-anr',
    group: 'freeze',
    label: 'Google’s ANR score',
    issueTitle: 'Google’s ANR score is over the limit',
    sub: 'Android, all builds; limit 0.47%',
    unit: 'pct2',
    limit: PLAY_BAD_BAR,
    platform: 'Android',
    look: '`node scripts/play-vitals.mjs`: the rate for each version code. Say which build causes the score, and which build carries a fix.',
  },
  {
    key: 'newest-anr',
    group: 'freeze',
    label: 'ANR rate, newest build',
    issueTitle: 'The newest Android build is over the ANR limit',
    sub: 'Android',
    unit: 'pct2',
    limit: PLAY_BAD_BAR,
    platform: 'Android',
    look: '`node scripts/play-vitals.mjs` for this version code, then the Sentry ANR issues of the release. If the build is in a ramp, say if the ramp must stop.',
  },
  {
    key: 'crash-free',
    group: 'freeze',
    label: 'Crash-free people',
    issueTitle: 'Fewer people are crash-free',
    sub: 'both platforms; goal 99%',
    unit: 'pct2',
    limit: 0.99,
    floor: true,
    fall: 0.003,
    platform: null,
    look: '`node scripts/release-health.mjs --json`: the release that fell, then its top Sentry crash.',
  },
  {
    key: 'slow-start-android',
    group: 'play',
    label: 'Slow start, Android',
    issueTitle: 'Slow starts on Android',
    sub: 'people who waited over 12 s',
    unit: 'pct1',
    limit: 0.03,
    rise: 1.5,
    minHits: 20,
    platform: 'Android',
    look: SLOW_LOOK,
  },
  {
    key: 'slow-start-ios',
    group: 'play',
    label: 'Slow start, iPhone',
    issueTitle: 'Slow starts on iPhone',
    sub: 'people who waited over 12 s',
    unit: 'pct1',
    limit: 0.03,
    rise: 1.5,
    minHits: 20,
    platform: 'iOS',
    look: SLOW_LOOK,
  },
  {
    key: 'no-sound',
    group: 'play',
    label: 'No sound 6 s after play',
    issueTitle: 'More plays have no sound',
    sub: 'share of plays; small sample',
    unit: 'pct1',
    limit: 0.05,
    rise: 2,
    minHits: 30,
    platform: null,
    look: 'PostHog `playback_health_no_audio` against `playback_health_attempt` (a 10% sample), by platform, build and person. One person can cause most of the count.',
  },
];

/** The five windows of 7 days that end on `last`, oldest first. */
export function windowsTo(last) {
  return Array.from({length: WINDOWS}, (_, i) => {
    const to = addDays(last, -7 * (WINDOWS - 1 - i));
    return {from: addDays(to, -6), to};
  });
}

/**
 * The newest Android build in production, a build in a ramp included. The
 * Promoter writes `build` at the start of a ramp; the Play mirror and the
 * completed release have their own fields.
 */
export function newestAndroid(cfg) {
  const codes = [
    cfg?.active ? cfg?.build : null,
    cfg?.productionBuilds?.android?.versionCode,
    cfg?.androidMirror?.androidVersionCode,
  ]
    .map(Number)
    .filter(c => Number.isInteger(c) && c > 0);
  return codes.length ? Math.max(...codes) : null;
}

export function median(xs) {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** The text of a value. */
export function show(row, v) {
  if (!Number.isFinite(v)) return '—';
  if (row.unit === 'pct2') return `${(v * 100).toFixed(2)}%`;
  if (row.unit === 'pct1') return `${(v * 100).toFixed(1)}%`;
  // Failed requests: the count reads better than a share of 0.001%.
  return String(v);
}

/** The value that the limit applies to: a share, also for the request count. */
const shareAt = (row, i) =>
  row.unit === 'per100k'
    ? row.total?.[i]
      ? row.values[i] / row.total[i]
      : null
    : row.values[i];

/**
 * How bad a value is: a number that grows as things get worse. The issue
 * marker keeps it, so a later run can say if a known problem grew.
 */
export const badness = (row, i = WINDOWS - 1) => {
  const v = shareAt(row, i);
  return Number.isFinite(v) ? (row.floor ? 1 - v : v) : null;
};

/**
 * Judge window `i` against the limit and against the windows before it.
 * → {level: 'over' | 'check' | 'ok' | 'none', why}
 */
export function judge(row, i = WINDOWS - 1) {
  const v = shareAt(row, i);
  if (!Number.isFinite(v)) return {level: 'none', why: ''};
  const text = show(row, row.values[i]);
  const limit =
    row.unit === 'per100k'
      ? `${row.limit * 100}% of the requests`
      : `${Number((row.limit * 100).toFixed(2))}%`;
  const hits = row.hits?.[i];
  const enough = !row.minHits || !Number.isFinite(hits) || hits >= row.minHits;
  const base = median(row.values.slice(0, i).map((_, k) => shareAt(row, k)));
  const baseText = Number.isFinite(base)
    ? row.unit === 'per100k'
      ? String(median(row.values.slice(0, i)))
      : show(row, base)
    : '';
  if (row.floor) {
    if (v < row.limit)
      return {level: 'over', why: `${text}. The goal is ${limit}.`};
    if (row.fall && base !== null && base - v >= row.fall)
      return {level: 'check', why: `${text}. It was ${baseText} before.`};
    return {level: 'ok', why: ''};
  }
  if (!enough) return {level: 'ok', why: ''};
  // Round as the text does (overLimit in anr-card.mjs): exactly 0.47% is inside.
  if (Math.round(v * 1e4) > Math.round(row.limit * 1e4))
    return {level: 'over', why: `${text}. The limit is ${limit}.`};
  if (row.rise && base !== null && base > 0 && v >= row.rise * base)
    return {level: 'check', why: `${text}. It was ${baseText} before.`};
  return {level: 'ok', why: ''};
}

// ---------------------------------------------------------------------------
// The sources
// ---------------------------------------------------------------------------

/**
 * The PostHog numbers of the five windows, in one query.
 *
 * A slow start counts only when a person sees it (#1871). iOS launches the app
 * in the background for the catalog task, and that boot sends the same events.
 * Since #1871 a build says so (`launch_state`, `app_state`). For a build that
 * does not say so:
 *   Android  count it. Android starts the phone screens only with an activity.
 *   iPhone   leave it out, and count its people (`everyone` less `told`), so the
 *            row can say how many it does not see. Sentry, 2026-12-08 to 12-21,
 *            build 3774: 122 of the 127 waits under a minute were in the
 *            background, and nothing in PostHog tells them apart.
 */
export function posthogQuery(windows, asOfSQL) {
  const from = windows[0].from;
  const to = windows.at(-1).to;
  const told = 'isNotNull(properties.app_state)';
  const seen = `if(${told}, toString(properties.launch_state) != 'background' OR toString(properties.app_state) != 'background', properties.$os_name = 'Android')`;
  const opened = `event = 'cold_start_began'`;
  const waited = `event = 'splash_stalled' AND toFloat(toString(properties.elapsed_ms)) < ${PAUSED_MS}`;
  return `SELECT ${
    WINDOWS - 1
  } - intDiv(dateDiff('day', ${laDaySQL()}, toDate('${to}')), 7) AS w,
      properties.$os_name AS os,
      uniqIf(person_id, ${opened} AND ${seen}) AS opened,
      uniqIf(person_id, ${waited} AND ${seen}) AS slow,
      countIf(event = 'playback_health_attempt') AS plays,
      countIf(event = 'playback_health_no_audio') AS silent,
      uniqIf(person_id, ${opened}) AS everyone,
      uniqIf(person_id, ${opened} AND ${told}) AS told
    FROM events
    WHERE event IN ('cold_start_began', 'splash_stalled', 'playback_health_attempt', 'playback_health_no_audio')
      AND ${laDaysWhere(from, to)} AND ${asOfSQL} AND ${labExclusionSQL()}
    GROUP BY w, os`;
}

/**
 * Our own count for a build that Google has no rate for yet: the people whose
 * last run ended in an ANR, out of the people who opened the build.
 */
export const ownAnrQuery = (build, w, asOfSQL) =>
  `SELECT uniq(person_id), uniqIf(person_id, properties.prev_exit_reason = 'anr')
    FROM events
    WHERE event = 'cold_start_began' AND properties.$os_name = 'Android'
      AND toString(properties.$app_build) = '${Number(build)}'
      AND ${laDaysWhere(w.from, w.to)} AND ${asOfSQL} AND ${labExclusionSQL()}`;

/** The PostHog rows → the numbers of three email rows. */
export function shapePosthog(rows) {
  const zero = () => Array(WINDOWS).fill(0);
  const opened = {Android: zero(), iOS: zero()};
  const slow = {Android: zero(), iOS: zero()};
  const plays = zero();
  const silent = zero();
  const last = {everyone: 0, told: 0}; // iPhone people, the last window
  for (const [w, os, o, s, p, n, everyone, told] of rows) {
    const i = Number(w);
    if (!(i >= 0 && i < WINDOWS)) continue;
    if (os === 'iOS' && i === WINDOWS - 1) {
      last.everyone += Number(everyone) || 0;
      last.told += Number(told) || 0;
    }
    if (opened[os]) {
      opened[os][i] += Number(o) || 0;
      slow[os][i] += Number(s) || 0;
    }
    plays[i] += Number(p) || 0;
    silent[i] += Number(n) || 0;
  }
  const share = (a, b, min = 1) =>
    a.map((x, i) => (b[i] >= min ? x / b[i] : null));
  const ios = {
    values: share(slow.iOS, opened.iOS, MIN_OPENED),
    hits: slow.iOS,
  };
  // The row must say what it does not see, not show a zero (#1871).
  const blind = last.everyone - last.told;
  const of = `${blind.toLocaleString('en-US')} of ${last.everyone.toLocaleString(
    'en-US',
  )}`;
  if (ios.values.at(-1) === null)
    ios.error = blind
      ? `the app of ${of} people is too old to tell a start that a person sees from a start in the background`
      : `under ${MIN_OPENED} people opened the app`;
  else if (blind)
    ios.sub = `people who waited over 12 s; not counted: ${of} people, whose app is too old to tell`;
  return {
    'slow-start-android': {
      values: share(slow.Android, opened.Android, MIN_OPENED),
      hits: slow.Android,
    },
    'slow-start-ios': ios,
    'no-sound': {values: share(silent, plays), hits: silent},
  };
}

/** Google's 7-day rate at the end of each window. `d7` is {date: rate}. */
export function shapePlay(play) {
  if (!play) throw new Error('no Play key');
  if (play.error) throw new Error(play.error);
  const windows = windowsTo(play.date);
  return {
    values: windows.map(w => play.d7ByDate?.[w.to] ?? null),
    through: play.date,
  };
}

async function crashFree(ctx, windows) {
  const s = ctx.sentry();
  if (!s) throw new Error('no Sentry key');
  const iso = d => laWallToUtc(d).toISOString().slice(0, 19);
  const values = [];
  for (const w of windows) {
    const j = await s.call(
      `/organizations/${s.org}/sessions/?field=${encodeURIComponent(
        'crash_free_rate(user)',
      )}` +
        `&project=-1&environment=production&interval=1d&start=${iso(
          w.from,
        )}&end=${iso(addDays(w.to, 1))}`,
    );
    values.push(j?.groups?.[0]?.totals?.['crash_free_rate(user)'] ?? null);
  }
  return {values};
}

/**
 * The failed requests of our own Cloudflare zone, from the daily totals of the
 * Analytics API. The key needs one permission: Zone Analytics, Read.
 */
export async function requestsFailed(windows, env, fetchImpl = fetch) {
  const token = env.OPS_CF_ANALYTICS_TOKEN;
  const zone = env.OPS_CF_ZONE_ID;
  if (!token || !zone) throw new Error('no Cloudflare key yet');
  const res = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: `query($z:String!,$a:Date!,$b:Date!){viewer{zones(filter:{zoneTag:$z}){httpRequests1dGroups(limit:100,filter:{date_geq:$a,date_leq:$b}){dimensions{date} sum{requests responseStatusMap{edgeResponseStatus requests}}}}}}`,
      variables: {z: zone, a: windows[0].from, b: windows.at(-1).to},
    }),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || j.errors?.length)
    throw new Error(
      `Cloudflare ${res.status}: ${j?.errors?.[0]?.message ?? 'no JSON'}`,
    );
  const days = j.data?.viewer?.zones?.[0]?.httpRequests1dGroups ?? [];
  const values = [];
  const total = [];
  for (const w of windows) {
    const mine = days.filter(
      d => d.dimensions.date >= w.from && d.dimensions.date <= w.to,
    );
    const all = mine.reduce((a, d) => a + d.sum.requests, 0);
    total.push(all || null);
    values.push(
      all
        ? mine
            .flatMap(d => d.sum.responseStatusMap)
            .filter(m => m.edgeResponseStatus >= 500)
            .reduce((a, m) => a + m.requests, 0)
        : null,
    );
  }
  return {values, total, hits: values};
}

/**
 * Every row with its five values. A failed source gives {error} on its rows.
 * @returns {Promise<{rows: object[], windows: object[], newest: number|null}>}
 */
export async function collect(ctx) {
  const windows = windowsTo(ctx.dataThrough);
  const newest = newestAndroid(ctx.cfg);
  const attempt = async fn => {
    try {
      return await fn();
    } catch (e) {
      return {error: scrub(e?.message || String(e)).slice(0, 160)};
    }
  };
  // The builds of the Daily card, so the two scores agree. Play leaves a build
  // with few users out of its own list of builds: on 2026-12-21 that hid 1717, and
  // the score read 0.47% in place of 0.64%.
  const allCodes = [...new Set([...productionCodes(ctx.cfg), newest])].filter(
    Boolean,
  );
  const play = codes =>
    attempt(async () =>
      shapePlay(
        await fetchPlayAnr({codes, d7: true, token: await ctx.playToken()}),
      ),
    );
  const ph = await attempt(async () =>
    shapePosthog(await ctx.hogql(posthogQuery(windows, ctx.asOfSQL))),
  );
  const data = {
    'requests-failed': await attempt(() => requestsFailed(windows, ctx.env)),
    'google-anr': await play(allCodes),
    'newest-anr': newest
      ? await play([newest])
      : {error: 'no Android build in active-rollout.json'},
    'crash-free': await attempt(() => crashFree(ctx, windows)),
    ...(ph.error
      ? Object.fromEntries(
          ['slow-start-android', 'slow-start-ios', 'no-sound'].map(k => [
            k,
            {error: ph.error},
          ]),
        )
      : ph),
  };
  // Google hides the rate of a build with few users: the first days of a ramp.
  const hidden =
    newest &&
    !data['newest-anr'].error &&
    !Number.isFinite(data['newest-anr'].values.at(-1));
  const own = hidden
    ? await attempt(
        async () =>
          (
            await ctx.hogql(ownAnrQuery(newest, windows.at(-1), ctx.asOfSQL))
          )[0],
      )
    : null;
  const rows = ROWS.map(r => {
    const d = data[r.key];
    const row = {...r, values: Array(WINDOWS).fill(null), ...d};
    if (r.key === 'newest-anr' && newest) {
      row.sub = `Android ${newest}`;
      if (hidden)
        row.sub += Array.isArray(own)
          ? `; no Google number yet, our count: ${own[1]} of ${own[0]} people`
          : '; no Google number yet';
    }
    if (r.key === 'requests-failed' && row.total?.at(-1))
      row.sub = `of about ${(
        Math.round(row.total.at(-1) / 1e4) * 1e4
      ).toLocaleString('en-US')}`;
    return {...row, ...judge(row)};
  });
  return {rows, windows, newest};
}
