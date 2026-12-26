#!/usr/bin/env node
// @ai
//
// scripts/dispatcher-shadow.mjs — the Dispatcher as a plain Node script, in shadow mode.
// ---------------------------------------------------------------------------
// Rollout step 1 of "Qariah pipeline on GitHub" (owner "B: go", 2026-12-03).
// On 2026-12-01 the Claude usage limit stopped every scheduled task on the Mac for
// about 24 hours, and the Dispatcher task (a scheduled Claude task) delivered
// nothing. This script runs under the LaunchAgent org.qariah.dispatcher-shadow
// (scripts/install-dispatcher-shadow.sh) every 2 minutes, and needs no Claude usage.
//
// SHADOW ONLY: it starts no session, sends no message, posts no GitHub comment and
// changes no label. It sets QARIAH_SHADOW=1, so every write helper of
// scripts/lib/triage-common.mjs refuses. It only reads GitHub and writes files in
// its state folder. The scheduled task `qariah-dispatcher` stays on and delivers.
//
//   node scripts/dispatcher-shadow.mjs cycle      one cycle (the LaunchAgent runs this)
//   node scripts/dispatcher-shadow.mjs compare [--since=<ISO>] [--grace-min=60] [--json]
//   node scripts/dispatcher-shadow.mjs status     the heartbeat file and the ledger size
//   node scripts/dispatcher-shadow.mjs cycle --live   one LIVE cycle (rollout step 2)
//   node scripts/dispatcher-shadow.mjs check-heartbeat [--json]   the stopped-Dispatcher check
//
// LIVE MODE (rollout step 2, scripts/lib/dispatcher-live.mjs): `cycle --live`, or
// QARIAH_DISPATCHER_MODE=live, with QARIAH_SHADOW not set. A live cycle delivers each
// trusted owner answer (`claude --bg`), retries a failed delivery at 15 and 30 minutes,
// files an incident after the third failure, writes the dispatch marker after a
// delivery, sends the urgent email of each new escalation (scripts/urgent-email.mjs)
// and the resolved email of each owner item that closed (scripts/resolved-email.mjs),
// finishes an item whose token is in 1Password now (scripts/vault-watch.mjs), starts the
// daily ops email at 06:00 in Los Angeles (scripts/ops-email-start.mjs),
// runs the public-beta trigger (the old step 1b) and edits the heartbeat
// comment on the Daily card (#510) at most every 10 minutes. With QARIAH_SHADOW=1 a
// live cycle runs as a shadow cycle and says so. `check-heartbeat` (the workflow
// dispatcher-heartbeat.yml runs it every 2 hours, not this Mac) files an incident when
// the heartbeat is older than 70 minutes.
//
// One cycle:
//   1. Takes the lock <state>/cycle.lock. A lock of a dead PID is stale and is taken over.
//      A live lock: the cycle writes one `skip` line and stops.
//   2. When <state>/ledger.ndjson is missing, rebuilds it from the dispatch markers on
//      GitHub (the durable record that `dispatcher.mjs mark` writes).
//   3. Reads the pending work with the code of `dispatcher.mjs pending`
//      (scripts/lib/dispatcher-pending.mjs). The issue list is a conditional request
//      (If-None-Match with the last ETag). A 304 costs no rate limit and means that
//      nothing changed, so the cycle reads no comments.
//   4. For each pending answer, the dispatch id is a hash of (issue number, answer
//      comment id). A new id appends one ledger row and writes one line
//      `would-dispatch <id> #<n> -> <target>`. A known id writes nothing.
//   5. Writes the heartbeat: <state>/heartbeat.json (the last one) and one line in
//      <state>/heartbeats.ndjson (the history that `compare` reads).
//
// The state folder is $QARIAH_DISPATCHER_STATE_DIR (default
// $HOME/Library/Application Support/qariah-dispatcher-shadow). The log is the output of
// this script; the launcher appends it to $QARIAH_DISPATCHER_LOG.
// Exit: 0 done (also a skip and a GitHub error, so launchd sees no failure loop),
// 1 compare found a difference or a heartbeat gap, 2 usage error.

import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {GH_REPO, ghApi, listIssues} from './lib/triage-common.mjs';
import {LABEL, SESSION_LABEL} from './lib/owner-queue.mjs';
import {ownerOf} from './lib/owner-replies.mjs';
import {
  answeredFrom,
  markersFrom,
  pendingFrom,
} from './lib/dispatcher-pending.mjs';
import {botLogin} from './lib/gh-identity.mjs';
import {
  DAILY_CARD,
  defaultRun,
  deliverAll,
  heartbeatAge,
  heartbeatIncident,
  liveRowsFor,
  openGroups,
  postHeartbeat,
  promotionStep,
  resolveTarget,
  trustedPending,
  resolvedEmailStep,
  urgentEmailStep,
  opsEmailStep,
  vaultWatchStep,
  watchdogStep,
  workerStep,
} from './lib/dispatcher-live.mjs';
import {loopPath, readLoop} from './lib/worker-loop.mjs';

/** The look-back of `dispatcher.mjs pending` (its --days default). */
export const WINDOW_DAYS = 14;
/** A full read at least this often, also when every poll gets 304. */
export const FULL_READ_MS = 60 * 60 * 1000;
/** The step-1 check: no heartbeat gap longer than this. */
export const MAX_GAP_MS = 10 * 60 * 1000;
/** heartbeats.ndjson keeps about 14 days of 2-minute cycles. */
export const HEARTBEAT_KEEP = 10080;

export function stateDir(env = process.env) {
  return (
    env.QARIAH_DISPATCHER_STATE_DIR ||
    join(
      homedir(),
      'Library',
      'Application Support',
      'qariah-dispatcher-shadow',
    )
  );
}

export function pathsIn(dir) {
  return {
    dir,
    lock: join(dir, 'cycle.lock'),
    ledger: join(dir, 'ledger.ndjson'),
    poll: join(dir, 'poll.json'),
    heartbeat: join(dir, 'heartbeat.json'),
    heartbeats: join(dir, 'heartbeats.ndjson'),
  };
}

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// ---------------------------------------------------------------------------
// The dispatch id.

/** The id of one dispatch: a hash of the issue number and the answer comment id. */
export function dispatchId(issue, commentId) {
  return createHash('sha256')
    .update(`${Number(issue)}:${Number(commentId)}`)
    .digest('hex')
    .slice(0, 16);
}

// ---------------------------------------------------------------------------
// The lock.

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * Take the lock file (O_EXCL). A lock whose PID is dead, or that has no PID, is
 * stale: it is removed and taken over once.
 * @returns {{ok:true, takenOver?:number}|{ok:false, holder:number}}
 */
export function acquireLock(
  path,
  {pid = process.pid, isAlive = pidAlive} = {},
) {
  let takenOver;
  for (let attempt = 0; attempt < 3; attempt++) {
    // Write the PID to a file of this process, then link it to the lock path.
    // link() is atomic and fails when the lock exists, so no reader ever sees
    // a lock file with no PID in it.
    const mine = `${path}.${pid}`;
    writeFileSync(mine, `${pid}\n`);
    try {
      linkSync(mine, path);
      return takenOver === undefined ? {ok: true} : {ok: true, takenOver};
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    } finally {
      rmSync(mine, {force: true});
    }
    const holder = lockHolder(path);
    if (holder > 0 && isAlive(holder)) return {ok: false, holder};
    // Stale. Move it aside under a name of this process (rename is atomic),
    // then check that the moved file is the stale lock that this process read.
    // When another cycle took it over in the meantime, the moved file is that
    // cycle's live lock: put it back.
    const aside = `${path}.stale.${pid}`;
    try {
      renameSync(path, aside);
    } catch {
      continue; // Another cycle moved it first: try again.
    }
    const moved = lockHolder(aside);
    if (moved !== holder && moved > 0 && isAlive(moved)) {
      try {
        linkSync(aside, path);
      } catch {
        // A third cycle has the lock now; that is a live lock too.
      }
      rmSync(aside, {force: true});
      return {ok: false, holder: moved};
    }
    rmSync(aside, {force: true});
    takenOver = holder > 0 ? holder : 0;
  }
  return {ok: false, holder: lockHolder(path)};
}

/** The PID in a lock file, or 0. */
function lockHolder(path) {
  try {
    const n = Number.parseInt(readFileSync(path, 'utf8'), 10);
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Remove the lock, only when this process holds it. */
export function releaseLock(path, {pid = process.pid} = {}) {
  try {
    if (Number.parseInt(readFileSync(path, 'utf8'), 10) === pid)
      unlinkSync(path);
  } catch {
    // No lock: nothing to do.
  }
}

// ---------------------------------------------------------------------------
// The ledger (append-only NDJSON).

/** The rows of the ledger, or null when the file is missing. A bad line is skipped. */
export function readLedger(path) {
  if (!existsSync(path)) return null;
  const rows = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.id === 'string') rows.push(r);
    } catch {
      // A torn last line (a cycle that died mid-write) is skipped.
    }
  }
  return rows;
}

export function appendLedger(path, rows) {
  if (!rows.length) return;
  // After a torn last line, start on a new line, so the new row stays whole.
  let lead = '';
  try {
    const text = readFileSync(path, 'utf8');
    if (text && !text.endsWith('\n')) lead = '\n';
  } catch {
    // No file yet.
  }
  appendFileSync(
    path,
    lead + rows.map(r => JSON.stringify(r)).join('\n') + '\n',
  );
}

/**
 * The new ledger rows for the pending entries (the shape of `dispatcher.mjs pending
 * --json`). One row for each answer whose id the ledger does not have. The same
 * answer twice in one list also gives one row.
 */
export function newRows(pending, known, {now = Date.now()} = {}) {
  const seen = new Set(known);
  const rows = [];
  for (const p of pending || [])
    for (const a of p.answers || []) {
      const id = dispatchId(p.number, a.id);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({
        id,
        issue: p.number,
        comment: a.id,
        session: p.session,
        target: p.target,
        at: iso(now),
        source: 'shadow',
      });
    }
  return rows;
}

/** The log line of one new row. */
export function wouldDispatchLine(row) {
  const target = /^local_/.test(row.target || '') ? row.target : 'new-session';
  return `would-dispatch ${row.id} #${row.issue} -> ${target}`;
}

/**
 * Ledger rows from the dispatch markers on GitHub (the rebuild). One row for each
 * answer id that a marker names.
 * @param {{issue:number, ids:number[], session:string, mode:string, to:string, at:string}[]} markers
 */
export function rebuildRows(markers) {
  const rows = [];
  const seen = new Set();
  for (const m of markers || [])
    for (const c of m.ids || []) {
      const id = dispatchId(m.issue, c);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({
        id,
        issue: m.issue,
        comment: c,
        session: m.session,
        target: m.to,
        mode: m.mode,
        at: m.at || '',
        source: 'rebuild',
      });
    }
  return rows;
}

// ---------------------------------------------------------------------------
// The conditional GitHub request.

/** The issue-list path of one poll. `since` is at the start of a UTC day, so the
 * URL (and its ETag) stays the same for the whole day. */
export function pollPath(nowMs, {repo = GH_REPO, days = WINDOW_DAYS} = {}) {
  const day = new Date(nowMs - days * 86400000).toISOString().slice(0, 10);
  return `repos/${repo}/issues?labels=${encodeURIComponent(
    SESSION_LABEL,
  )}&state=all&per_page=100&since=${day}T00:00:00Z`;
}

/**
 * The second poll of a live cycle: the open owner-queue items. An owner answer on
 * one of them that needs a session starts one, whatever filed the item
 * (answeredFrom in scripts/lib/dispatcher-pending.mjs; owner, 2026-12-10). @ai
 */
export function queuePollPath({repo = GH_REPO} = {}) {
  return `repos/${repo}/issues?labels=${encodeURIComponent(
    LABEL,
  )}&state=open&per_page=100`;
}

/** Split the output of `gh api -i` → {status, etag, body}. */
export function parseIncluded(text) {
  const s = String(text || '');
  const m = s.match(/\r?\n\r?\n/);
  const head = m ? s.slice(0, m.index) : s;
  const body = m ? s.slice(m.index + m[0].length) : '';
  const status = Number((head.match(/^HTTP\/[\d.]+\s+(\d{3})/) || [])[1] || 0);
  const etag = ((head.match(/^etag:\s*(.+)$/im) || [])[1] || '').trim();
  return {status, etag, body};
}

function ghIncluded(path, etag) {
  const args = ['api', '-i', path];
  if (etag) args.push('-H', `If-None-Match: ${etag}`);
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120000,
    });
  } catch (e) {
    // gh exits 1 on a 304; its output still has the headers.
    const out = String(e.stdout || '');
    if (/^HTTP\/[\d.]+\s+304/.test(out)) return out;
    const msg = String(e.stderr || e.message || '').split('\n')[0];
    throw new Error(`gh api ${path} failed: ${msg}`);
  }
}

/**
 * One conditional GET → {status: 304} or {status: 200, etag, rows}.
 * @param {(path:string, etag?:string) => string} run  the `gh api -i` output
 */
export function conditionalGet(path, etag, run = ghIncluded) {
  const r = parseIncluded(run(path, etag));
  if (r.status === 304) return {status: 304};
  if (r.status !== 200) throw new Error(`gh api ${path}: HTTP ${r.status}`);
  return {
    status: 200,
    etag: r.etag,
    rows: r.body.trim() ? JSON.parse(r.body) : [],
  };
}

// ---------------------------------------------------------------------------
// The heartbeat.

export function readJson(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(path, value) {
  writeFileSync(`${path}.new`, JSON.stringify(value, null, 2) + '\n');
  renameSync(`${path}.new`, path);
}

export function readBeats(path) {
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // A torn line is skipped.
    }
  }
  return out;
}

export function writeHeartbeat(p, beat) {
  writeJsonAtomic(p.heartbeat, beat);
  appendFileSync(p.heartbeats, JSON.stringify(beat) + '\n');
  const beats = readBeats(p.heartbeats);
  if (beats.length > HEARTBEAT_KEEP + 500)
    writeFileSync(
      p.heartbeats,
      beats
        .slice(-HEARTBEAT_KEEP)
        .map(b => JSON.stringify(b))
        .join('\n') + '\n',
    );
}

/**
 * The largest gap between two heartbeats in [fromMs, nowMs]; the gap from the last
 * heartbeat to now counts too.
 * @returns {{beats:number, errors:number, largestMs:number, at:string|null}}
 */
export function heartbeatGaps(beats, {fromMs = 0, nowMs = Date.now()} = {}) {
  const times = (beats || [])
    .filter(b => Date.parse(b.at) >= fromMs)
    .map(b => ({t: Date.parse(b.at), ok: b.status !== 'error'}))
    .filter(b => Number.isFinite(b.t))
    .sort((a, b) => a.t - b.t);
  let largestMs = 0;
  let at = null;
  for (let i = 1; i < times.length; i++) {
    const g = times[i].t - times[i - 1].t;
    if (g > largestMs) {
      largestMs = g;
      at = iso(times[i - 1].t);
    }
  }
  if (times.length) {
    const tail = nowMs - times[times.length - 1].t;
    if (tail > largestMs) {
      largestMs = tail;
      at = iso(times[times.length - 1].t);
    }
  }
  return {
    beats: times.length,
    errors: times.filter(b => !b.ok).length,
    largestMs,
    at,
  };
}

// ---------------------------------------------------------------------------
// compare: the shadow ledger against the marks of the old Dispatcher.

/**
 * @param {object} o
 * @param {object[]} o.ledger     the shadow ledger rows
 * @param {object[]} o.markers    the dispatch markers on GitHub (markersFrom)
 * @param {Set<string>} o.pendingIds  the dispatch ids that are still pending now
 * @param {number} o.fromMs       the start of the window
 * @param {number} o.nowMs
 * @param {number} o.graceMs      a shadow row this young that is still pending is
 *                                `waiting` (the old Dispatcher fires each 30 minutes)
 */
export function compareRuns({
  ledger,
  markers,
  pendingIds,
  fromMs,
  nowMs,
  graceMs,
}) {
  // The event rows of live mode are not dispatch rows. @ai
  const rowsOnly = (ledger || []).filter(r => typeof r.event !== 'string');
  const byId = new Map(rowsOnly.map(r => [r.id, r]));
  const shadow = rowsOnly.filter(
    r => r.source === 'shadow' && Date.parse(r.at) >= fromMs,
  );
  const oldRows = rebuildRows(
    (markers || []).filter(m => Date.parse(m.at) >= fromMs),
  );
  const oldIds = new Set(oldRows.map(r => r.id));
  const matched = oldRows.filter(r => byId.get(r.id)?.source === 'shadow');
  const onlyShadow = [];
  const waiting = [];
  for (const r of shadow) {
    if (oldIds.has(r.id)) continue;
    if (pendingIds.has(r.id) && nowMs - Date.parse(r.at) < graceMs)
      waiting.push(r);
    else onlyShadow.push(r);
  }
  // The old Dispatcher marked it in the window, and the shadow never saw it pending.
  const onlyOld = oldRows.filter(r => {
    const s = byId.get(r.id);
    return !s || s.source !== 'shadow';
  });
  return {
    match: !onlyShadow.length && !onlyOld.length,
    matched,
    onlyShadow,
    onlyOld,
    waiting,
  };
}

export function compareReport(res, gap, {fromMs, maxGapMs = MAX_GAP_MS}) {
  const min = ms => `${Math.round(ms / 6000) / 10} min`;
  const gapOk = gap.beats > 0 && gap.largestMs <= maxGapMs;
  const lines = [
    `compare: window from ${iso(fromMs)}`,
    `dispatch list: ${res.match ? 'MATCH' : 'DIFFERENT'} (${
      res.matched.length
    } matched, ${res.onlyShadow.length} only in the shadow, ${
      res.onlyOld.length
    } only in the old Dispatcher, ${
      res.waiting.length
    } waiting for the old Dispatcher)`,
  ];
  for (const r of res.onlyShadow)
    lines.push(
      `  only-shadow ${r.id} #${r.issue} comment ${r.comment} seen ${r.at}`,
    );
  for (const r of res.onlyOld)
    lines.push(
      `  only-old    ${r.id} #${r.issue} comment ${r.comment} ${r.mode} to ${r.target} at ${r.at}`,
    );
  for (const r of res.waiting)
    lines.push(
      `  waiting     ${r.id} #${r.issue} comment ${r.comment} seen ${r.at}`,
    );
  lines.push(
    `heartbeat: ${gapOk ? 'OK' : 'MISSED'} (${gap.beats} beats, ${
      gap.errors
    } with an error, largest gap ${min(gap.largestMs)}${
      gap.at ? ` after ${gap.at}` : ''
    }; the limit is ${min(maxGapMs)})`,
  );
  lines.push(res.match && gapOk ? 'MATCH' : 'DIFFERENCES');
  return {text: lines.join('\n'), ok: res.match && gapOk};
}

// ---------------------------------------------------------------------------
// The commands.

function log(line) {
  console.log(`${iso(Date.now())} ${line}`);
}

function fromSessionIssues(nowMs, days = WINDOW_DAYS) {
  return listIssues({
    state: 'all',
    labels: SESSION_LABEL,
    since: new Date(nowMs - days * 86400000).toISOString(),
  });
}

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

/** The main checkout: where a new session starts (QARIAH_REPO_DIR overrides it). */
export function repoDir(env = process.env) {
  if (env.QARIAH_REPO_DIR) return env.QARIAH_REPO_DIR;
  try {
    const common = execFileSync(
      'git',
      [
        '-C',
        SCRIPTS_DIR,
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']},
    ).trim();
    return dirname(common);
  } catch {
    return join(SCRIPTS_DIR, '..');
  }
}

/** True when this cycle runs live: --live or QARIAH_DISPATCHER_MODE=live. */
export function wantsLive(flags, env = process.env) {
  return !!flags.live || env.QARIAH_DISPATCHER_MODE === 'live';
}

/** The logins whose items and heartbeat count: the owner and the bot. */
function trustedLogins(owner, env = process.env) {
  return new Set(
    [owner, botLogin(env)].filter(Boolean).map(s => s.toLowerCase()),
  );
}

/** The side effects of a live cycle (the tests give fakes). */
export function liveDeps({env = process.env, now = Date.now, dir} = {}) {
  const repo = repoDir(env);
  return {
    run: defaultRun,
    now,
    log,
    append: rows => appendLedger(pathsIn(dir).ledger, rows),
    sleep: ms =>
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    verifyMs: Number(env.QARIAH_DISPATCHER_VERIFY_MS || 20000),
    claudeBin: env.QARIAH_CLAUDE_BIN || 'claude',
    childEnv: env,
    scriptsDir: SCRIPTS_DIR,
    treeDir: join(SCRIPTS_DIR, '..'),
    repoDir: repo,
    stateDir: dir,
    resolve: target => resolveTarget(target, {repoDir: repo}),
    api: ghApi,
    loopState: () => readLoop(loopPath(repo, env)),
  };
}

export function cycle({
  env = process.env,
  now = Date.now,
  live = false,
  deps: depsIn,
} = {}) {
  if (live && env.QARIAH_SHADOW === '1') {
    log('live: QARIAH_SHADOW=1 is set, so this cycle runs in shadow mode');
    live = false;
  }
  // Shadow: every write helper of triage-common.mjs refuses from here on.
  if (!live) env.QARIAH_SHADOW = '1';
  const p = pathsIn(stateDir(env));
  mkdirSync(p.dir, {recursive: true});
  const lock = acquireLock(p.lock);
  if (!lock.ok) {
    log(`skip: another cycle holds the lock (pid ${lock.holder})`);
    return 0;
  }
  if (lock.takenOver !== undefined)
    log(`lock: took over a stale lock (pid ${lock.takenOver || 'none'})`);
  const prev = readJson(p.heartbeat, {});
  const poll = readJson(p.poll, {});
  const beat = {
    at: iso(now()),
    cycle: (Number(prev.cycle) || 0) + 1,
    pid: process.pid,
    pending: Number(poll.pending) || 0,
    read: 'none',
    status: 'ok',
    mode: live ? 'live' : 'shadow',
  };
  const deps = live ? depsIn || liveDeps({env, now, dir: p.dir}) : null;
  let owner = '';
  try {
    owner = ownerOf(GH_REPO);
    let ledger = readLedger(p.ledger);
    if (ledger === null) {
      const rebuiltAt = iso(now());
      const rows = rebuildRows(
        markersFrom(fromSessionIssues(now()), {owner}),
      ).map(r => ({...r, rebuiltAt}));
      // Write the whole ledger, then rename it: a cycle that dies here leaves
      // no ledger, so the next cycle rebuilds again (never an empty ledger).
      writeFileSync(
        `${p.ledger}.new`,
        rows.map(r => JSON.stringify(r) + '\n').join(''),
      );
      renameSync(`${p.ledger}.new`, p.ledger);
      ledger = rows;
      log(
        `rebuild: the ledger was missing; ${rows.length} row(s) from the dispatch markers`,
      );
    }
    const path = pollPath(now());
    // The ETag covers page 1 only. When the list had more pages, a change on
    // page 2 does not change it, so such a list is always read in full.
    // A live cycle after a shadow cycle reads in full once, so the live ledger rows
    // come from GitHub, not from the shadow rows.
    const fresh =
      poll.path === path &&
      !poll.paged &&
      (poll.mode || 'shadow') === beat.mode &&
      now() - Date.parse(poll.fullAt || 0) < FULL_READ_MS;
    const getRun = deps && deps.getRun ? deps.getRun : undefined;
    let r = conditionalGet(path, fresh ? poll.etag : undefined, getRun);
    // A live cycle also polls the open owner-queue items (one more request; a 304
    // costs no rate limit). A change in either list reads both in full, so the
    // `closed` rows of liveRowsFor see every pending answer.
    const qpath = live ? queuePollPath() : null;
    let q = null;
    if (live) {
      const qfresh = fresh && poll.qpath === qpath && !poll.qpaged;
      q = conditionalGet(qpath, qfresh ? poll.qetag : undefined, getRun);
    }
    if (r.status === 304 && (!q || q.status === 304)) {
      beat.read = '304';
    } else {
      if (r.status === 304) r = conditionalGet(path, undefined, getRun);
      if (q && q.status === 304) q = conditionalGet(qpath, undefined, getRun);
      // A full first page means more pages: read them all, with no condition.
      const paged = r.rows.length >= 100;
      const qpaged = !!q && q.rows.length >= 100;
      // The poll asks from the start of a UTC day; keep the exact window of
      // `dispatcher.mjs pending` (WINDOW_DAYS back from now).
      const cut = now() - WINDOW_DAYS * 86400000;
      const issues = (paged ? fromSessionIssues(now()) : r.rows).filter(
        i => Date.parse(i.updated_at || i.updatedAt || 0) >= cut,
      );
      const pending = pendingFrom(issues, {
        owner,
        ...(deps && deps.api ? {api: deps.api} : {}),
      });
      if (live) {
        const skipped = [];
        const answered = answeredFrom(
          qpaged
            ? listIssues({state: 'open', labels: LABEL, limit: 500})
            : q.rows,
          {
            owner,
            bot: botLogin(env),
            ...(deps && deps.api ? {api: deps.api} : {}),
            onSkip: (issue, why, answers) => {
              for (const a of answers || [])
                skipped.push({issue, comment: a.id, why: `steward: ${why}`});
            },
          },
        );
        const {keep, ignored} = trustedPending([...pending, ...answered], {
          owner,
          bot: botLogin(env),
        });
        ignored.push(...skipped);
        const rows = liveRowsFor({
          ledger,
          keep,
          ignored,
          dispatchId,
          now: now(),
        });
        appendLedger(p.ledger, rows);
        for (const row of rows)
          if (row.event === 'ignored')
            log(`ignored ${row.id} #${row.issue}: ${row.why}`);
          else if (row.event === 'closed')
            log(`closed ${row.id} #${row.issue}: ${row.why}`);
          else log(`seen ${row.id} #${row.issue} -> ${row.target}`);
        beat.pending = keep.reduce((n, x) => n + x.answers.length, 0);
      } else {
        const rows = newRows(
          pending,
          ledger.map(x => x.id),
          {now: now()},
        );
        appendLedger(p.ledger, rows);
        for (const row of rows) log(wouldDispatchLine(row));
        beat.pending = pending.reduce((n, x) => n + x.answers.length, 0);
      }
      beat.read = 'full';
      writeJsonAtomic(p.poll, {
        path,
        etag: r.etag,
        paged,
        ...(q ? {qpath, qetag: q.etag, qpaged} : {}),
        fullAt: iso(now()),
        pending: beat.pending,
        mode: beat.mode,
      });
    }
    if (live) {
      // The email for a new escalation goes first: a delivery can take minutes. @ai
      try {
        urgentEmailStep(deps, {changed: beat.read === 'full'});
      } catch (e) {
        log(
          `urgent-email: ${
            String(e.message).split('\n')[0]
          }; the next cycle tries again`,
        );
      }
      // The email for each owner item that closed (owner, 2026-12-20, #1862). @ai
      try {
        resolvedEmailStep(deps, {changed: beat.read === 'full'});
      } catch (e) {
        log(
          `resolved-email: ${
            String(e.message).split('\n')[0]
          }; the next cycle tries again`,
        );
      }
      // The deliveries run also after a 304: a retry falls due with no change on GitHub.
      deliverAll(() => readLedger(p.ledger) || [], deps);
      beat.open = openGroups(readLedger(p.ledger) || []).length;
      promotionStep(deps);
      // The worker loop, the watchdog (owner, 2026-12-12, D1 A and D3 A) and the 1Password check. A failure in
      // one of them never stops the heartbeat or the deliveries.
      for (const [name, step] of [
        ['worker', workerStep],
        ['watchdog', watchdogStep],
        ['vault-watch', vaultWatchStep],
        ['ops-email-start', opsEmailStep],
      ])
        try {
          step(deps);
        } catch (e) {
          log(
            `${name}: ${
              String(e.message).split('\n')[0]
            }; the next cycle tries again`,
          );
        }
    }
  } catch (e) {
    beat.status = 'error';
    beat.error = String(e.message).split('\n')[0].slice(0, 300);
    log(`error: ${beat.error}; the next cycle tries again`);
  } finally {
    try {
      writeHeartbeat(p, beat);
      if (live)
        postHeartbeat({
          beat,
          stateDir: p.dir,
          api: deps.api,
          repo: GH_REPO,
          card: Number(env.QARIAH_DAILY_CARD) || DAILY_CARD,
          trusted: trustedLogins(owner, env),
          now: now(),
          log,
        });
    } finally {
      releaseLock(p.lock);
    }
  }
  return 0;
}

/**
 * The stopped-Dispatcher check (.github/workflows/dispatcher-heartbeat.yml, every 2 hours):
 * exit 0 = the heartbeat is fresh, 1 = an incident was filed (or could not be filed).
 */
export function checkHeartbeat({
  flags = {},
  env = process.env,
  now = Date.now,
  deps,
} = {}) {
  const owner = ownerOf(GH_REPO);
  const d = deps || {
    ...liveDeps({env, now, dir: stateDir(env)}),
  };
  mkdirSync(d.stateDir, {recursive: true});
  const res = heartbeatAge({
    api: d.api,
    repo: GH_REPO,
    card: Number(env.QARIAH_DAILY_CARD) || DAILY_CARD,
    trusted: trustedLogins(owner, env),
    now: now(),
  });
  let incident = null;
  if (!res.ok) incident = heartbeatIncident(res, d);
  if (flags.json) console.log(JSON.stringify({...res, incident}, null, 2));
  else
    console.log(
      res.ok
        ? `check-heartbeat: OK (the last heartbeat is ${res.ageMin} min old, at ${res.at})`
        : `check-heartbeat: STALE (${
            res.at
              ? `the last heartbeat is ${res.ageMin} min old`
              : 'no heartbeat in 70 min'
          }); ${
            incident && incident.ok
              ? `incident #${incident.item}`
              : `the incident failed: ${incident && incident.error}`
          }`,
    );
  return res.ok ? 0 : 1;
}

function compare(flags) {
  const p = pathsIn(stateDir());
  const ledger = readLedger(p.ledger) || [];
  const beats = readBeats(p.heartbeats);
  const nowMs = Date.now();
  const first = beats.length ? Date.parse(beats[0].at) : nowMs;
  // After a rebuild the ledger knows only the marks: compare from the rebuild on.
  const rebuilt = Math.max(
    0,
    ...ledger.map(r => Date.parse(r.rebuiltAt || 0) || 0),
  );
  if (!flags.since && rebuilt > first)
    console.log(
      `compare: the ledger was rebuilt at ${iso(
        rebuilt,
      )}; the window starts there`,
    );
  const fromMs = flags.since
    ? Date.parse(flags.since)
    : Math.max(first, rebuilt);
  if (!Number.isFinite(fromMs)) {
    console.error('compare: --since must be an ISO time');
    return 2;
  }
  const graceMs = Number(flags['grace-min'] || 60) * 60000;
  const owner = ownerOf(GH_REPO);
  const days = Math.max(
    WINDOW_DAYS,
    Math.ceil((nowMs - fromMs) / 86400000) + 1,
  );
  const issues = fromSessionIssues(nowMs, days);
  const markers = markersFrom(issues, {owner});
  const pending = pendingFrom(issues, {owner});
  const pendingIds = new Set(
    pending.flatMap(x => x.answers.map(a => dispatchId(x.number, a.id))),
  );
  const res = compareRuns({
    ledger,
    markers,
    pendingIds,
    fromMs,
    nowMs,
    graceMs,
  });
  const gap = heartbeatGaps(beats, {fromMs, nowMs});
  const rep = compareReport(res, gap, {fromMs});
  if (flags.json)
    console.log(JSON.stringify({...res, heartbeat: gap, ok: rep.ok}, null, 2));
  else console.log(rep.text);
  return rep.ok ? 0 : 1;
}

/** A live cycle ran in the last 30 minutes: the old task then skips its delivery. */
export const LIVE_FRESH_MS = 30 * 60 * 1000;

/** {mode, at, live}: `live` is true when the newest cycle ran live and is fresh. */
export function liveStatus(hb, nowMs = Date.now()) {
  const at = hb && Date.parse(hb.at);
  return {
    mode: (hb && hb.mode) || 'shadow',
    at: (hb && hb.at) || null,
    live:
      !!hb &&
      hb.mode === 'live' &&
      Number.isFinite(at) &&
      nowMs - at < LIVE_FRESH_MS,
  };
}

function showStatus(flags = {}) {
  const p = pathsIn(stateDir());
  const hb = readJson(p.heartbeat);
  const ledger = readLedger(p.ledger);
  if (flags.json) {
    console.log(JSON.stringify(liveStatus(hb)));
    return 0;
  }
  console.log(`state folder: ${p.dir}`);
  console.log(`heartbeat: ${hb ? JSON.stringify(hb) : 'none yet'}`);
  console.log(
    `ledger: ${ledger === null ? 'missing' : `${ledger.length} row(s)`}`,
  );
  return 0;
}

function main(argv) {
  const flags = Object.fromEntries(
    argv
      .filter(a => a.startsWith('--'))
      .map(a => {
        const m = a.match(/^--([^=]+)(?:=(.*))?$/);
        return [m[1], m[2] ?? true];
      }),
  );
  const [cmd] = argv.filter(a => !a.startsWith('--'));
  if (cmd === 'cycle') return cycle({live: wantsLive(flags)});
  if (cmd === 'check-heartbeat') return checkHeartbeat({flags});
  if (cmd === 'compare') return compare(flags);
  if (cmd === 'status') return showStatus(flags);
  console.error(
    'usage: dispatcher-shadow.mjs cycle [--live] | compare [--since=<ISO>] [--grace-min=60] [--json] | status [--json] | check-heartbeat [--json]',
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`dispatcher-shadow: ${String(e.message).split('\n')[0]}`);
    process.exitCode = 1;
  }
}
