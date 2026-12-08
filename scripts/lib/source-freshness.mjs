// @ai
//
// scripts/lib/source-freshness.mjs
// --------------------------------
// The SOURCES block of the daily card: one line for each feedback source.
// Each line gives the date of the newest item of the source (its newest GitHub
// issue), the last Diagnostics Watch run in which its collector step passed,
// and OK or QUIET.
//
// WHY. The card had one INTAKE line ("flowing", "quiet", "starved") for all the
// collectors together. Play reviews filed nothing from 2026-06-19 to 2026-12-01
// and the line still said "flowing", because Sentry and Play vitals filed. The
// owner could not see that one source was dead (work order #1358).
//
// Two dates, because an empty source is not a broken source. A collector that
// runs green and finds nothing new is quiet. A collector that does not run
// green is broken. The line shows both dates when they differ:
//   App Store rev OK    item 10-17 · run today
//
// QUIET = the newest item is older than the source's quietDays, or the
// collector has had no green run for collectorGreenDays (or the source's own
// greenDays).
//
// A collector that runs outside Diagnostics Watch (the Mac support-mail
// collector, scripts/support-mail-triage.mjs) has no step. Its source names a
// `heartbeat` marker instead: the collector writes `lastGreen` into a state
// issue (label collector-state) after each good run (heartbeatFromBodies). The limits are in
// docs/operations/auto-sprint-policy.json → sourceFreshness.
//
// A QUIET source gets ONE owner-queue `info` item, key quiet-<id>
// (queuePlan). The Steward handles `info` items. The card run answers the
// item when the source is fresh again.
//
// The Diagnostics Watch steps continue on error, so the GitHub API reports
// every collector step as "success". The last step writes the error
// annotation "Failed steps: <id>=failure …" (parseFailedSteps); that is the
// only record of which collector failed.
//
// No I/O here. scripts/__tests__/source-freshness.test.mjs covers it.
// scripts/source-freshness.mjs reads GitHub.

export const DAY_MS = 86_400_000;
export const QUIET_KEY_PREFIX = 'quiet-';

const names = labels =>
  (labels || []).map(l => (typeof l === 'string' ? l : l.name));

/** The sources of the policy block that are on (enabled is not false). */
export function activeSources(policy) {
  const list = (policy && policy.sources) || [];
  return list.filter(s => s && s.id && s.enabled !== false);
}

/**
 * The key of the collector of a source in the `green` map: the Diagnostics
 * Watch step id, or `heartbeat:<marker>` for a collector that runs outside the
 * workflow (the Mac support-mail collector). null = no collector.
 */
export function collectorKey(source) {
  if (source && source.step) return source.step;
  if (source && source.heartbeat) return `heartbeat:${source.heartbeat}`;
  return null;
}

/**
 * The last green run of a collector that keeps its state in a GitHub issue:
 * the `lastGreen` field of the JSON in `<!-- <marker> {...} -->`.
 * Returns an ISO time, or null.
 */
export function heartbeatFromBodies(bodies, marker) {
  const re = new RegExp(
    `<!--\\s*${marker.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    )}\\s+(\\{[\\s\\S]*?\\})\\s*-->`,
  );
  let best = null;
  for (const b of [].concat(bodies || [])) {
    const m = String(b || '').match(re);
    if (!m) continue;
    try {
      const t = JSON.parse(m[1]).lastGreen;
      if (
        t &&
        Number.isFinite(Date.parse(t)) &&
        (!best || Date.parse(t) > Date.parse(best))
      )
        best = t;
    } catch {
      /* a broken state: no green run */
    }
  }
  return best;
}

/** True when an issue belongs to the source (its labels, its excluded labels, its title). */
export function matchesSource(issue, source) {
  const n = names(issue.labels);
  if (!(source.labels || []).every(l => n.includes(l))) return false;
  if ((source.excludeLabels || []).some(l => n.includes(l))) return false;
  if (source.title && !new RegExp(source.title).test(issue.title || ''))
    return false;
  return true;
}

/** The newest issue of a source, from a list of issues (any order), or null. */
export function newestItem(issues, source) {
  let best = null;
  for (const i of issues || []) {
    if (i.pull_request || !matchesSource(i, source)) continue;
    const at = i.createdAt || i.created_at;
    if (!at) continue;
    if (!best || Date.parse(at) > Date.parse(best.at))
      best = {at, number: i.number, title: i.title};
  }
  return best;
}

/**
 * The step ids of the error annotation of the last Diagnostics Watch step:
 * "Failed steps: appstore-reviews=failure sentry=cancelled " → Set {appstore-reviews, sentry}.
 * Returns null when no message has that form.
 */
export function parseFailedSteps(messages) {
  for (const m of [].concat(messages || [])) {
    const hit = String(m || '').match(/Failed steps:\s*(.*)$/m);
    if (!hit) continue;
    const ids = hit[1]
      .split(/\s+/)
      .map(p => p.split('=')[0])
      .filter(Boolean);
    return new Set(ids);
  }
  return null;
}

/**
 * The time of the last run in which each collector step passed.
 * @param {{created_at:string, status:string, conclusion:?string, failedSteps?:Set<string>|null}[]} runs
 *   Diagnostics Watch runs, any order. failedSteps: the steps that failed in
 *   a red run (parseFailedSteps); null or missing on a red run = unknown, so
 *   no step of that run counts as green.
 * @param {string[]} steps  the step ids
 * @returns {Map<string, string|null>} step → ISO time, or null
 */
export function lastGreenRuns(runs, steps) {
  const out = new Map(steps.map(s => [s, null]));
  const done = (runs || [])
    .filter(r => r.status === 'completed')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const r of done) {
    for (const s of steps) {
      if (out.get(s)) continue;
      const green =
        r.conclusion === 'success' ||
        (r.conclusion === 'failure' &&
          r.failedSteps instanceof Set &&
          !r.failedSteps.has(s));
      if (green) out.set(s, r.created_at);
    }
  }
  return out;
}

const ageDays = (iso, now) =>
  iso ? Math.floor((now - Date.parse(iso)) / DAY_MS) : Infinity;

/**
 * One row for each active source.
 * @param {object} o
 * @param {number} o.now  ms since epoch
 * @param {object} o.policy  auto-sprint-policy.json → sourceFreshness
 * @param {Map<string, {at:string, number:number}|null>} o.items  source id → newest item
 * @param {Map<string, string|null>} o.green  step id → last green run (lastGreenRuns)
 * @returns {{id, name, quietDays, item, lastGreen, step, itemQuiet, collectorDown, quiet, why}[]}
 */
export function evaluate({now, policy, items, green}) {
  const defaultGreenDays = Number(policy && policy.collectorGreenDays) || 2;
  return activeSources(policy).map(s => {
    const item = (items && items.get(s.id)) || null;
    const key = collectorKey(s);
    const greenDays = Number(s.greenDays) || defaultGreenDays;
    const lastGreen = key ? (green && green.get(key)) || null : null;
    const itemQuiet = ageDays(item && item.at, now) > Number(s.quietDays);
    // Age in hours, so a run at 06:00 two days ago is not "2 days" at 05:00.
    const collectorDown =
      !!key && (!lastGreen || now - Date.parse(lastGreen) > greenDays * DAY_MS);
    const why = [];
    if (itemQuiet)
      why.push(
        item
          ? `no new item for ${ageDays(item.at, now)} d (limit ${
              s.quietDays
            } d)`
          : 'no item found',
      );
    if (collectorDown)
      why.push(
        lastGreen
          ? `no green collector run for ${ageDays(
              lastGreen,
              now,
            )} d (limit ${greenDays} d)`
          : `no green collector run in the runs read (limit ${greenDays} d)`,
      );
    return {
      id: s.id,
      name: s.name || s.id,
      quietDays: Number(s.quietDays),
      step: s.step || null,
      heartbeat: s.heartbeat || null,
      runbook: s.runbook || null,
      collector: !!key,
      item,
      lastGreen,
      itemQuiet,
      collectorDown,
      quiet: itemQuiet || collectorDown,
      why: why.join('; '),
    };
  });
}

/** `today`, or the owner's MM-DD of an ISO time. */
export function shortDate(iso, now, tz = 'America/Los_Angeles') {
  if (!iso) return 'none';
  const day = ms => new Date(ms).toLocaleDateString('en-CA', {timeZone: tz});
  const d = day(Date.parse(iso));
  return d === day(now) ? 'today' : d.slice(5);
}

export const NAME_WIDTH = 13;

/**
 * The card lines (without the 2-space indent; each line is at most 42 characters).
 *   Sentry        OK    item today
 *   App Store rev OK    item 10-17 · run today
 *   Play reviews  QUIET item 06-19 · run today
 */
export function freshnessLines(rows, now, tz) {
  if (!rows.length) return ['no sources in auto-sprint-policy.json'];
  const L = rows.map(r => {
    const item = shortDate(r.item && r.item.at, now, tz);
    const run = r.step || r.heartbeat ? shortDate(r.lastGreen, now, tz) : null;
    const dates =
      run === null || run === item
        ? `item ${item}`
        : `item ${item} · run ${run}`;
    return `${r.name.slice(0, NAME_WIDTH).padEnd(NAME_WIDTH)} ${(r.quiet
      ? 'QUIET'
      : 'OK'
    ).padEnd(5)} ${dates}`;
  });
  if (rows.some(r => r.quiet))
    L.push('QUIET: an info item goes to the Steward.');
  return L;
}

export const quietKey = id => `${QUIET_KEY_PREFIX}${id}`;

/**
 * What the card run does in the owner queue.
 * @param {ReturnType<typeof evaluate>} rows
 * @param {{number:number, key:string}[]} openItems  open owner-queue items
 * @returns {{ask: object[], answer: {row:object, number:number}[]}}
 *   ask: QUIET sources with no open item. answer: open items of sources that
 *   are fresh again. A QUIET source with an open item gets nothing: one item
 *   for each source, not one each day.
 */
export function queuePlan(rows, openItems) {
  const open = new Map(
    (openItems || [])
      .filter(i => String(i.key || '').startsWith(QUIET_KEY_PREFIX))
      .map(i => [i.key, i.number]),
  );
  const ask = [];
  const answer = [];
  for (const r of rows) {
    const n = open.get(quietKey(r.id));
    if (r.quiet && !n) ask.push(r);
    else if (!r.quiet && n) answer.push({row: r, number: n});
  }
  return {ask, answer};
}

/** The title of a quiet item. */
export function quietTitle(r, now, tz) {
  return `${r.name} is quiet: last item ${shortDate(
    r.item && r.item.at,
    now,
    tz,
  )}, last good run ${
    r.step || r.heartbeat ? shortDate(r.lastGreen, now, tz) : 'n/a'
  }`;
}

/** The body of a quiet item (markdown). */
export function quietBody(r, {repo = 'omar-zarka/qariah-v2'} = {}) {
  const L = [
    `The feedback source **${r.name}** is QUIET on the daily card: ${r.why}.`,
    '',
    `- Newest item: ${
      r.item ? `#${r.item.number} (${r.item.at})` : 'none found'
    }`,
    `- Last green collector run: ${r.lastGreen || 'none in the runs read'}${
      r.step
        ? ` (Diagnostics Watch step \`${r.step}\`)`
        : r.heartbeat
        ? ` (Mac collector; the state issue with the marker \`${r.heartbeat}\`)`
        : ''
    }`,
    `- Limit: ${r.quietDays} d for the newest item (docs/operations/auto-sprint-policy.json → sourceFreshness)`,
    '',
    'Steward: find the cause.',
    r.heartbeat
      ? `1. The collector runs on the Mac (LaunchAgent). Read its log and its state issue: ${
          r.runbook || 'docs/operations/feedback-graph.md'
        }.`
      : `1. Read the last runs of https://github.com/${repo}/actions/workflows/diagnostics-watch.yml and the log of the step.`,
    '2. When the collector fails or reads nothing, fix it or hand it to the Fixer.',
    '3. When the source is really quiet (no new feedback), answer this item with that fact.',
    'Escalate only for an owner-only cause: a login, a key, a store-console click with no API.',
    '',
    'The card run answers this item by itself when the source is fresh again.',
  ];
  return L.join('\n');
}
