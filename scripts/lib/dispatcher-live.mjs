// @ai
//
// scripts/lib/dispatcher-live.mjs — the live mode of the Dispatcher script.
// ---------------------------------------------------------------------------
// Rollout step 2 of "Qariah pipeline on GitHub" ("Dispatcher live"). The script
// scripts/dispatcher-shadow.mjs runs `cycle --live` (or QARIAH_DISPATCHER_MODE=live).
// Then it delivers each owner answer itself. It needs no scheduled Claude task.
// The rules of the old task (.claude/scheduled-tasks/qariah-dispatcher/SKILL.md,
// steps 1b, 2 and 3) are here. The digest (steps 4 and 5) stays with the old task.
//
// The delivery of one item (all its pending owner answers):
//   - The target session is alive (a desktop-app session `local_…` whose transcript
//     exists, or a CLI session `cli_…` that this script started): the script runs
//     `claude --bg --resume <CLI session id> "<text>"` in the cwd of the session.
//     The CLI does not take a `local_…` id (checked 2026-12-09: it opens the picker),
//     so the script reads the CLI id (`cliSessionId`) from the desktop app's session
//     file. Mode `delivered` (or `resumed` for an archived session).
//   - The target is gone: `claude --bg "<brief>"` in the main checkout, at most once
//     for each item (mode `new-session`, marker `to=cli_<id>`).
//   - A start fails (exit code, no job id, or the job reports a login or usage-limit
//     error): a gone target falls back to the `owner-item` mode of the SKILL.md (one
//     owner-queue item, key `dispatch-<n>`, and the marker `mode=owner-item`). It never
//     writes a `delivered` or `new-session` marker for a start that failed.
//   - A failed delivery to an alive target is tried again at 15 and 30 minutes after
//     the first try, to the same target. After the third failure the script files one
//     incident: an owner-queue item, P1, key `dispatch-failed-<n>`.
//
// Order of the writes: the ledger row of a try comes before the start; the ledger row
// of the result comes before the GitHub marker (`dispatcher.mjs mark`); the marker comes
// only after a delivery that succeeded. A restart reads the ledger: a delivered item
// whose marker failed gets only the marker; a try with no result counts as a failure,
// and a second start for an item never happens.
//
// Trust: the script starts a session only for an item that the owner or the bot filed,
// and delivers only an answer comment whose author is the owner's login.
//
// Every side effect goes through `deps`, so the tests run with no GitHub, no `claude`
// and no clock.

import {spawnSync} from 'node:child_process';
import {readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {laDate, laWallToUtc} from '../signals/lib/rules.mjs';

/** The time of each try after the first one (try 2 at +15 min, try 3 at +30 min). */
export const RETRY_AFTER_MS = [0, 15 * 60 * 1000, 30 * 60 * 1000];
export const MAX_TRIES = 3;
/** The pinned heartbeat comment changes at most this often. */
export const HEARTBEAT_EDIT_MS = 10 * 60 * 1000;
/** `check-heartbeat` files an incident when the heartbeat is older than this. */
export const HEARTBEAT_STALE_MS = 70 * 60 * 1000;
/** The public-beta trigger (the old step 1b) runs at most this often. */
export const PROMOTION_EVERY_MS = 30 * 60 * 1000;
/** The Daily card. */
export const DAILY_CARD = 510;
export const HEARTBEAT_MARKER = '<!-- dispatcher-heartbeat v1';

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const lc = s => String(s || '').toLowerCase();

// ---------------------------------------------------------------------------
// Trust.

/**
 * Keep the trusted items and the owner's answers (and the vault comments of this Mac).
 * @param {object[]} pending  the entries of pendingFrom()
 * @param {{owner:string, bot?:string|null}} o
 * @returns {{keep: object[], ignored: {issue:number, comment:number, why:string}[]}}
 */
export function trustedPending(pending, {owner, bot = null}) {
  const filers = new Set([lc(owner), lc(bot)].filter(Boolean));
  const keep = [];
  const ignored = [];
  for (const p of pending || []) {
    if (!filers.has(lc(p.author))) {
      for (const a of p.answers || [])
        ignored.push({
          issue: p.number,
          comment: a.id,
          why: `the item was filed by ${
            p.author || 'an unknown login'
          }, not the owner or the bot`,
        });
      continue;
    }
    const answers = [];
    for (const a of p.answers || []) {
      if (
        lc(a.author) === lc(owner) ||
        // The 1Password check of this Mac writes as the owner or as the bot. @ai
        (a.by === 'vault-check' && filers.has(lc(a.author)))
      )
        answers.push(a);
      else
        ignored.push({
          issue: p.number,
          comment: a.id,
          why: `the answer was written by ${
            a.author || 'an unknown login'
          }, not the owner`,
        });
    }
    if (answers.length)
      keep.push({...p, answers, ids: answers.map(a => a.id).join(',')});
  }
  return {keep, ignored};
}

// ---------------------------------------------------------------------------
// The ledger in live mode. A seen row: {id, issue, comment, session, target, at,
// source:'live'}. An event row: {id, ids, issue, event, at, ...} with the events
// attempt, result, marked, closed, incident, ignored.

const isEvent = r => typeof r.event === 'string';

/** The ids that a live seen row names and no `marked` or `closed` event ends. */
export function openIds(ledger) {
  const live = new Map();
  const done = new Set();
  for (const r of ledger || []) {
    if (!isEvent(r) && r.source === 'live') live.set(r.id, r);
    if (r.event === 'marked' || r.event === 'closed')
      for (const id of r.ids || [r.id]) done.add(id);
  }
  return new Map([...live].filter(([id]) => !done.has(id)));
}

/**
 * The rows for one full read: a live seen row for each pending id that has none,
 * an `ignored` row (once) for each untrusted answer, and a `closed` row for each
 * open id that is no longer pending (another run marked it).
 */
export function liveRowsFor({ledger, keep, ignored, dispatchId, now}) {
  const at = iso(now);
  const known = new Set(
    (ledger || [])
      .filter(r => !isEvent(r) && r.source === 'live')
      .map(r => r.id),
  );
  const ignoredBefore = new Set(
    (ledger || []).filter(r => r.event === 'ignored').map(r => r.id),
  );
  const rows = [];
  const pendingIds = new Set();
  for (const p of keep || [])
    for (const a of p.answers) {
      const id = dispatchId(p.number, a.id);
      pendingIds.add(id);
      if (known.has(id)) continue;
      known.add(id);
      rows.push({
        id,
        issue: p.number,
        comment: a.id,
        session: p.session,
        target: p.target,
        at,
        source: 'live',
      });
    }
  for (const x of ignored || []) {
    const id = dispatchId(x.issue, x.comment);
    if (ignoredBefore.has(id)) continue;
    ignoredBefore.add(id);
    rows.push({
      id,
      ids: [id],
      issue: x.issue,
      event: 'ignored',
      why: x.why,
      at,
    });
  }
  for (const [id, r] of openIds(ledger))
    if (!pendingIds.has(id))
      rows.push({
        id,
        ids: [id],
        issue: r.issue,
        event: 'closed',
        why: 'no longer pending on GitHub',
        at,
      });
  return rows;
}

/** The open items, one group for each issue: {issue, ids, comments, session, target}. */
export function openGroups(ledger) {
  const by = new Map();
  for (const [id, r] of openIds(ledger)) {
    const g = by.get(r.issue) || {
      issue: r.issue,
      ids: [],
      comments: [],
      session: r.session,
      target: r.target,
    };
    g.ids.push(id);
    g.comments.push(r.comment);
    by.set(r.issue, g);
  }
  return [...by.values()].sort((a, b) => a.issue - b.issue);
}

/** The event rows of a group (those that name one of its ids). */
export function groupEvents(ledger, group) {
  const ids = new Set(group.ids);
  return (ledger || []).filter(
    r => isEvent(r) && (r.ids || [r.id]).some(i => ids.has(i)),
  );
}

/**
 * What to do for one group now.
 * @returns {{action:'deliver'|'mark'|'incident'|'wait'|'none', try?:number,
 *   dueAt?:string, mode?:string, to?:string, started?:boolean, errors?:string[]}}
 */
export function planGroup(group, ledger, now) {
  const evs = groupEvents(ledger, group);
  if (evs.some(e => e.event === 'marked' || e.event === 'closed'))
    return {action: 'none'};
  const ok = evs.filter(e => e.event === 'result' && e.ok).pop();
  if (ok) return {action: 'mark', mode: ok.mode, to: ok.to};
  const attempts = evs.filter(e => e.event === 'attempt');
  const tries = Math.max(0, ...attempts.map(e => Number(e.try) || 0));
  const started = attempts.some(e => e.mode === 'new-session');
  const errors = evs
    .filter(e => e.event === 'result' && !e.ok)
    .map(e => `try ${e.try} (${e.mode}): ${e.error || 'failed'}`);
  if (tries >= MAX_TRIES)
    return evs.some(e => e.event === 'incident')
      ? {action: 'none'}
      : {action: 'incident', try: tries, errors};
  const lastStart = lastStartAt(ledger, now);
  const wait = lastStart ? {startWait: lastStart} : {};
  if (tries === 0) return {action: 'deliver', try: 1, started, ...wait};
  const first = Math.min(...attempts.map(e => Date.parse(e.at)));
  const due = first + RETRY_AFTER_MS[tries];
  if (now >= due) return {action: 'deliver', try: tries + 1, started, ...wait};
  return {action: 'wait', try: tries + 1, dueAt: iso(due)};
}

/** One new session for each 30 minutes, on all items (startRefusal in owner-queue.mjs). */
export const START_WINDOW_MS = 30 * 60 * 1000;

/**
 * The time of the newest new session that this script started in the last 30
 * minutes (a `result` row, mode `new-session`, ok), or null. A gone target waits
 * for the next cycle in that time: it does not fall back to an owner item, so three
 * answers at once start three sessions, 30 minutes apart (owner, 2026-12-10). @ai
 */
export function lastStartAt(ledger, now) {
  let best = null;
  for (const r of ledger || [])
    if (r.event === 'result' && r.mode === 'new-session' && r.ok) {
      const t = Date.parse(r.at);
      if (now - t < START_WINDOW_MS && (!best || t > Date.parse(best)))
        best = r.at;
    }
  return best;
}

// ---------------------------------------------------------------------------
// The target session.

/** The desktop app's folder of Code session files. */
export function desktopSessionsDir(env = process.env) {
  return (
    env.QARIAH_DESKTOP_SESSIONS_DIR ||
    join(
      homedir(),
      'Library',
      'Application Support',
      'Claude',
      'claude-code-sessions',
    )
  );
}

/** The CLI's folder of transcripts (one sub-folder for each project). */
export function cliProjectsDir(env = process.env) {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
}

function findFile(dir, name, depth = 3) {
  let entries;
  try {
    entries = readdirSync(dir, {withFileTypes: true});
  } catch {
    return null;
  }
  for (const e of entries)
    if (e.isFile() && e.name === name) return join(dir, e.name);
  if (depth <= 0) return null;
  for (const e of entries)
    if (e.isDirectory()) {
      const hit = findFile(join(dir, e.name), name, depth - 1);
      if (hit) return hit;
    }
  return null;
}

/** True when a transcript `<uuid>.jsonl` exists in a project folder. */
function hasTranscript(projectsDir, uuid) {
  return !!findFile(projectsDir, `${uuid}.jsonl`, 1);
}

/**
 * The CLI form of a target → {alive:true, uuid, cwd, archived} or {alive:false, why}.
 * @param {string} target  `local_<uuid>` or `cli_<uuid>`
 */
export function resolveTarget(
  target,
  {
    sessionsDir = desktopSessionsDir(),
    projectsDir = cliProjectsDir(),
    repoDir,
  } = {},
) {
  if (/^cli_/.test(target || '')) {
    const uuid = target.slice(4);
    return hasTranscript(projectsDir, uuid)
      ? {alive: true, uuid, cwd: repoDir, archived: false}
      : {alive: false, why: `no transcript for ${target}`};
  }
  if (!/^local_/.test(target || ''))
    return {alive: false, why: `unknown target ${target}`};
  const file = findFile(sessionsDir, `${target}.json`);
  if (!file)
    return {alive: false, why: `no desktop session file for ${target}`};
  let s;
  try {
    s = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {alive: false, why: `the session file of ${target} is not JSON`};
  }
  const uuid = String(s.cliSessionId || '');
  if (!/^[0-9a-f-]{36}$/.test(uuid))
    return {alive: false, why: `${target} has no CLI session id`};
  if (!hasTranscript(projectsDir, uuid))
    return {alive: false, why: `no transcript for ${target}`};
  return {alive: true, uuid, cwd: s.cwd || repoDir, archived: !!s.isArchived};
}

// ---------------------------------------------------------------------------
// The `claude` CLI.

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

/**
 * The failure that the log of a background job shows, or ''. Only the text after a
 * `⏺` mark (an answer or an error of the session) and the status line count: the
 * prompt itself (the owner's words) never counts.
 */
export function jobFailure(logText) {
  const text = String(logText || '').replace(ANSI, ' ');
  if (/Not logged in · Run \/login/.test(text)) return 'not logged in';
  if (/No sessions match/.test(text)) return 'the CLI found no such session';
  const outs = text
    .split('⏺')
    .slice(1)
    .map(s => s.split(/[❯✻]/)[0]);
  for (const o of outs) {
    const m = o.match(
      /(Login expired|Please run \/login|usage limit|limit reached|rate limit|out of (?:extra )?usage|No conversation found|API Error[^.\n]*)/i,
    );
    if (m) return m[1].trim();
  }
  return '';
}

export function defaultRun(
  cmd,
  args,
  {cwd, env, input, timeout = 120000} = {},
) {
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: r.error ? -1 : r.status,
    stdout: r.stdout || '',
    stderr: r.stderr || (r.error ? String(r.error.message) : ''),
  };
}

/**
 * Start (or resume) one background session, then check it.
 * @returns {{ok:true, job:string, sessionId:string, copy:boolean}|{ok:false, error:string}}
 */
export function startClaude({resume, cwd, prompt}, deps) {
  const claude = deps.claudeBin || 'claude';
  const args = ['--bg'];
  if (resume) args.push('--resume', resume);
  args.push(prompt);
  const r = deps.run(claude, args, {cwd, env: deps.childEnv});
  const out = `${r.stdout}\n${r.stderr}`;
  if (r.status !== 0)
    return {ok: false, error: `claude exited ${r.status}: ${firstLine(out)}`};
  const job = (out.match(/backgrounded\s*·\s*([0-9a-f]{6,})/) || [])[1];
  if (!job)
    return {ok: false, error: `claude printed no job id: ${firstLine(out)}`};
  const copy = /started a copy of that conversation/.test(out);
  if (deps.sleep) deps.sleep(deps.verifyMs ?? 20000);
  let entry = null;
  const list = deps.run(claude, ['agents', '--json', '--all'], {
    cwd,
    env: deps.childEnv,
  });
  try {
    entry = JSON.parse(list.stdout || '[]').find(a => a.id === job) || null;
  } catch {
    entry = null;
  }
  const logs = deps.run(claude, ['logs', job], {cwd, env: deps.childEnv});
  const why = !entry
    ? 'the background job is gone'
    : jobFailure(`${logs.stdout}\n${logs.stderr}`);
  if (why) {
    deps.run(claude, ['stop', job], {cwd, env: deps.childEnv});
    deps.run(claude, ['rm', job], {cwd, env: deps.childEnv});
    return {ok: false, error: `job ${job}: ${why}`};
  }
  return {ok: true, job, sessionId: entry.sessionId || '', copy};
}

function firstLine(s) {
  return (
    String(s || '')
      .split('\n')
      .map(x => x.trim())
      .find(Boolean) || ''
  ).slice(0, 200);
}

// ---------------------------------------------------------------------------
// One delivery.

/** Run a script of the task tree: node <scriptsDir>/<name> ...args. */
function node(deps, name, args) {
  return deps.run(process.execPath, [join(deps.scriptsDir, name), ...args], {
    cwd: deps.treeDir,
    env: deps.childEnv,
  });
}

/** The last `#<n>` line of `owner-queue.mjs ask` (the item number), or null. */
export function askedItem(stdout) {
  const lines = String(stdout || '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  const m = (lines[lines.length - 1] || '').match(/^#(\d+)$/);
  return m ? Number(m[1]) : null;
}

function ask(deps, {key, title, body, reply}) {
  const file = join(deps.stateDir, `ask-${key}.md`);
  writeFileSync(file, body);
  const r = node(deps, 'owner-queue.mjs', [
    'ask',
    '--kind=action',
    '--priority=P1',
    '--run=steward',
    `--key=${key}`,
    `--title=${title}`,
    `--body-file=${file}`,
    `--reply=${reply}`,
  ]);
  rmSync(file, {force: true});
  const item = r.status === 0 ? askedItem(r.stdout) : null;
  return item
    ? {ok: true, item}
    : {
        ok: false,
        error: `owner-queue ask exited ${r.status}: ${firstLine(
          r.stderr || r.stdout,
        )}`,
      };
}

function evRow(group, event, at, extra = {}) {
  return {
    id: group.ids[0],
    ids: group.ids,
    issue: group.issue,
    event,
    at: iso(at),
    ...extra,
  };
}

/** Write the GitHub marker; a `marked` row when it worked. */
function markGroup(group, mode, to, deps) {
  const r = node(deps, 'dispatcher.mjs', [
    'mark',
    String(group.issue),
    `--mode=${mode}`,
    `--to=${to}`,
    `--ids=${group.comments.join(',')}`,
  ]);
  if (r.status !== 0) {
    deps.log(
      `mark: #${group.issue} failed (${firstLine(
        r.stderr || r.stdout,
      )}); the next cycle tries the marker again`,
    );
    return false;
  }
  deps.append([evRow(group, 'marked', deps.now(), {mode, to})]);
  deps.log(`delivered #${group.issue} -> ${to} (${mode})`);
  return true;
}

function messageFor(group, mode, deps) {
  return node(deps, 'dispatcher.mjs', [
    'message',
    String(group.issue),
    `--mode=${mode}`,
    `--ids=${group.comments.join(',')}`,
  ]);
}

function ownerItem(group, tryNo, deps) {
  const m = messageFor(group, 'owner-item', deps);
  if (m.status === 3) {
    deps.append([
      evRow(group, 'closed', deps.now(), {
        why: 'the item went to the owner before',
      }),
    ]);
    deps.log(
      `owner-item: #${group.issue} went to the owner before; nothing more`,
    );
    return;
  }
  deps.append([
    evRow(group, 'attempt', deps.now(), {try: tryNo, mode: 'owner-item'}),
  ]);
  if (m.status !== 0) {
    deps.append([
      evRow(group, 'result', deps.now(), {
        try: tryNo,
        mode: 'owner-item',
        ok: false,
        error: `message exited ${m.status}: ${firstLine(m.stderr)}`,
      }),
    ]);
    return;
  }
  const a = ask(deps, {
    key: `dispatch-${group.issue}`,
    title: `Start a session for the owner answer on #${group.issue}`,
    body: m.stdout,
    // @ai Close when done (owner, 2026-12-10): scripts/auto-close.mjs (answer-delivered).
    reply:
      'Nothing to reply. This item closes by itself when a session got the answer.',
  });
  deps.append([
    evRow(group, 'result', deps.now(), {
      try: tryNo,
      mode: 'owner-item',
      ok: a.ok,
      ...(a.ok ? {to: `#${a.item}`} : {error: a.error}),
    }),
  ]);
  if (a.ok) markGroup(group, 'owner-item', `#${a.item}`, deps);
  else deps.log(`owner-item: #${group.issue} failed: ${a.error}`);
}

/**
 * Carry out one plan for one group.
 * @param {object} deps  {run, append, log, now, sleep?, verifyMs?, claudeBin?, childEnv?,
 *   scriptsDir, treeDir, repoDir, stateDir, resolve(target) → resolveTarget() result}
 */
export function runGroup(group, plan, deps) {
  if (plan.action === 'mark')
    return void markGroup(group, plan.mode, plan.to, deps);
  if (plan.action === 'incident') {
    const a = ask(deps, {
      key: `dispatch-failed-${group.issue}`,
      title: `Incident: the Dispatcher could not deliver the answer on #${group.issue}`,
      body: [
        `The live Dispatcher (scripts/dispatcher-shadow.mjs) tried ${plan.try} times to deliver the owner answer on #${group.issue} to ${group.target}. Each try failed:`,
        '',
        ...plan.errors.map(e => `- ${e}`),
        '',
        `Answer comments: ${group.comments.join(
          ', ',
        )}. The answer is not marked as delivered. The log: $QARIAH_DISPATCHER_LOG on the Mac.`,
      ].join('\n'),
      // @ai Close when done (owner, 2026-12-10): scripts/auto-close.mjs (answer-delivered).
      reply:
        'Nothing to reply. This item closes by itself when a session got the answer.',
    });
    if (a.ok)
      deps.append([evRow(group, 'incident', deps.now(), {item: a.item})]);
    deps.log(
      a.ok
        ? `incident: #${a.item} for #${group.issue} after ${plan.try} failed tries`
        : `incident: could not file it for #${group.issue}: ${a.error}`,
    );
    return;
  }
  if (plan.action !== 'deliver') return;
  const t = deps.resolve(group.target);
  if (t.alive) {
    const mode = t.archived ? 'resumed' : 'delivered';
    const m = messageFor(group, mode, deps);
    deps.append([
      evRow(group, 'attempt', deps.now(), {
        try: plan.try,
        mode,
        target: group.target,
      }),
    ]);
    const s =
      m.status === 0
        ? startClaude({resume: t.uuid, cwd: t.cwd, prompt: m.stdout}, deps)
        : {
            ok: false,
            error: `message exited ${m.status}: ${firstLine(m.stderr)}`,
          };
    deps.append([
      evRow(group, 'result', deps.now(), {
        try: plan.try,
        mode,
        ok: s.ok,
        ...(s.ok
          ? {to: group.target, job: s.job, copy: s.copy}
          : {error: s.error}),
      }),
    ]);
    if (s.ok) markGroup(group, mode, group.target, deps);
    else
      deps.log(
        `deliver: #${group.issue} -> ${group.target} failed (try ${plan.try} of ${MAX_TRIES}): ${s.error}`,
      );
    return;
  }
  // The target is gone. One start for each item, ever.
  if (plan.started) return void ownerItem(group, plan.try, deps);
  if (plan.startWait) {
    deps.log(
      `wait: #${group.issue}: a session started at ${plan.startWait}; one start for each 30 minutes`,
    );
    return;
  }
  const m = messageFor(group, 'new-session', deps);
  if (m.status === 3) {
    deps.log(
      `new-session: #${group.issue} refused by the start caps; owner-item`,
    );
    return void ownerItem(group, plan.try, deps);
  }
  if (m.status !== 0) {
    deps.append([
      evRow(group, 'attempt', deps.now(), {try: plan.try, mode: 'message'}),
    ]);
    deps.append([
      evRow(group, 'result', deps.now(), {
        try: plan.try,
        mode: 'message',
        ok: false,
        error: `message exited ${m.status}: ${firstLine(m.stderr)}`,
      }),
    ]);
    return;
  }
  deps.append([
    evRow(group, 'attempt', deps.now(), {
      try: plan.try,
      mode: 'new-session',
      why: t.why,
    }),
  ]);
  const s = startClaude({cwd: deps.repoDir, prompt: m.stdout}, deps);
  const to = s.ok && s.sessionId ? `cli_${s.sessionId}` : null;
  deps.append([
    evRow(group, 'result', deps.now(), {
      try: plan.try,
      mode: 'new-session',
      ok: !!to,
      ...(to ? {to, job: s.job} : {error: s.error || 'no session id'}),
    }),
  ]);
  if (to) return void markGroup(group, 'new-session', to, deps);
  deps.log(
    `new-session: #${group.issue} start failed (${s.error}); owner-item`,
  );
  ownerItem(group, plan.try, deps);
}

/** Plan and run every open group. */
export function deliverAll(ledgerNow, deps) {
  for (const g of openGroups(ledgerNow())) {
    const plan = planGroup(g, ledgerNow(), deps.now());
    try {
      runGroup(g, plan, deps);
    } catch (e) {
      deps.log(`deliver: #${g.issue}: ${String(e.message).split('\n')[0]}`);
    }
  }
}

// ---------------------------------------------------------------------------
// The public-beta trigger (the old step 1b).

export const PROMOTER_PROMPT = [
  'Run the qariah-promoter skill (/qariah-promoter) now, as its scheduled run would.',
  'The live Dispatcher (scripts/dispatcher-shadow.mjs) started this session because',
  '`node scripts/owner-reply.mjs promotion due --mark` said that the public beta is due',
  '(owner, 2026-12-08, D5 A).',
].join(' ');

/**
 * At most every 30 minutes: `owner-reply.mjs promotion due --mark --json`. Exit 0 starts
 * the Promoter (`claude --bg`), or files an owner-queue item when the start fails.
 * @returns {'skip'|'not-due'|'started'|'owner-item'|'error'}
 */
export function promotionStep(deps) {
  const p = join(deps.stateDir, 'promotion.json');
  let last = {};
  try {
    last = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    last = {};
  }
  const now = deps.now();
  if (now - (Date.parse(last.checkedAt) || 0) < PROMOTION_EVERY_MS)
    return 'skip';
  const r = node(deps, 'owner-reply.mjs', [
    'promotion',
    'due',
    '--mark',
    '--json',
  ]);
  let out = 'error';
  if (r.status === 3) out = 'not-due';
  else if (r.status === 0) {
    const s = startClaude({cwd: deps.repoDir, prompt: PROMOTER_PROMPT}, deps);
    if (s.ok) {
      out = 'started';
      deps.log(`promoter: due; started job ${s.job}`);
    } else {
      const a = ask(deps, {
        key: 'promoter-due',
        title: 'Start the qariah-promoter run: the public beta is due',
        body: `\`owner-reply.mjs promotion due --mark\` said that the public beta is due, and the live Dispatcher could not start the Promoter (${s.error}). Run the scheduled task \`qariah-promoter\`, or start a session with /qariah-promoter.`,
        reply:
          'No reply is needed: the Steward closes this item when the Promoter ran. Reply `done` to ask for the check at once.',
      });
      out = 'owner-item';
      deps.log(
        a.ok
          ? `promoter: due; the start failed (${s.error}); owner-queue #${a.item}`
          : `promoter: due; the start failed (${s.error}); the item failed too: ${a.error}`,
      );
    }
  } else
    deps.log(
      `promoter: promotion due exited ${r.status}; the next check tries again`,
    );
  // Exit 1 (GitHub did not answer) keeps the old time, so the next cycle tries again.
  if (out !== 'error')
    writeFileSync(p, JSON.stringify({checkedAt: iso(now), out}) + '\n');
  return out;
}

// ---------------------------------------------------------------------------
// The urgent email for each escalated item (owner, 2026-12-15, #1614). @ai

/** After this many failures in a row, file one owner-queue item and try every 10 minutes. */
export const URGENT_MAX_FAILS = 3;
export const URGENT_RETRY_MS = 10 * 60 * 1000;

/**
 * Run `urgent-email.mjs run` when the owner queue changed (`changed`: the cycle read
 * the lists in full), or when the last run left an email unsent. Three failures in a
 * row file one item: the Daily card and the daily health note (a GitHub job with its
 * own mailbox) then show it, because the email channel itself is broken.
 */
export function urgentEmailStep(deps, {changed = false} = {}) {
  return scriptStep(deps, {
    changed,
    name: 'urgent-email',
    title: 'The urgent emails do not go out',
    impact: 'An escalation then reaches nobody by email.',
    works: 'an urgent email goes out again',
  });
}

/** A read of the closed items starts this long before the last good run (a late GitHub list). */
export const RESOLVED_OVERLAP_MS = 60 * 60 * 1000;

/**
 * Run `resolved-email.mjs run` in the same way: one email for each owner item that closed
 * (owner request 2026-12-20, #1862). It reads the closes since the last good run, so a Mac
 * that was off sends what is missing. The first run starts one hour back, not at the
 * start of the queue. The record on the issue stops a second email for one close.
 */
export function resolvedEmailStep(deps, {changed = false} = {}) {
  const last = readJsonFile(join(deps.stateDir, 'resolved-email.json'));
  const from = Date.parse(last.okAt) || deps.now();
  return scriptStep(deps, {
    changed,
    name: 'resolved-email',
    args: [`--since=${iso(from - RESOLVED_OVERLAP_MS)}`],
    title: 'The emails for resolved owner items do not go out',
    impact: 'Nothing then tells the owner what got done.',
    works: 'a resolved email goes out again',
  });
}

/** The 1Password check runs at most this often (one request for each run that has work). */
export const VAULT_EVERY_MS = 10 * 60 * 1000;

/**
 * Run `vault-watch.mjs run`: an open owner item that waits for a token closes, or goes to a
 * session, after the owner saved the token in 1Password (owner, 2026-12-20, #1864).
 */
export function vaultWatchStep(deps) {
  const last = readJsonFile(join(deps.stateDir, 'vault-watch.json'));
  return scriptStep(deps, {
    changed: deps.now() - (Date.parse(last.checkedAt) || 0) >= VAULT_EVERY_MS,
    name: 'vault-watch',
    args: [`--state-dir=${deps.stateDir}`],
    title: 'The 1Password check for owner items does not work',
    impact:
      'An item that waits for a token then stays open after the token is saved. A reply on the item still works.',
    works: 'the check runs again',
    fix: 'Try `~/.claude/bin/op-auto whoami`: it must answer with no prompt.',
  });
}

/** The ops email starts in this part of the day (Los Angeles). After it, the GitHub cron sends. */
export const OPS_EMAIL_HOURS = [6, 12];

/**
 * Run `ops-email-start.mjs run` once a day from 06:00 in Los Angeles: GitHub starts its own
 * cron hours late, and the triage run at 13:07 must find the issues of the email (#1866).
 */
export function opsEmailStep(deps) {
  const now = deps.now();
  const today = laDate(new Date(now));
  const [from, to] = OPS_EMAIL_HOURS.map(h => +laWallToUtc(today, h));
  if (now < from || now >= to) return 'skip';
  const last = readJsonFile(join(deps.stateDir, 'ops-email-start.json'));
  return scriptStep(deps, {
    // A failed run sets `retry`, so the next cycles try again.
    changed: laDate(new Date(Date.parse(last.checkedAt) || 0)) !== today,
    name: 'ops-email-start',
    title: 'The daily ops email does not start on time',
    impact: 'The email then waits for the GitHub cron, which is hours late.',
    works: 'the email starts again',
    fix: 'Try `gh auth status`.',
  });
}

const GMAIL_FIX =
  'When it says that the token refresh failed, sign in again: `~/.claude/bin/google-qariah-mcp.sh --auth`.';

/** One script of the Dispatcher: when to run it, and what a failure does. */
function scriptStep(
  deps,
  {changed, name, args = [], title, impact, works, fix = GMAIL_FIX},
) {
  const p = join(deps.stateDir, `${name}.json`);
  const last = readJsonFile(p);
  const now = deps.now();
  const fails = Number(last.fails) || 0;
  if (!changed) {
    if (!last.retry) return 'skip';
    if (
      fails >= URGENT_MAX_FAILS &&
      now - (Date.parse(last.checkedAt) || 0) < URGENT_RETRY_MS
    )
      return 'skip';
  }
  // okAt: the start of the last run that left nothing unsent.
  const save = o =>
    writeFileSync(
      p,
      JSON.stringify({
        checkedAt: iso(now),
        ...(last.okAt ? {okAt: last.okAt} : {}),
        ...o,
      }) + '\n',
    );
  // A cycle that dies in the run leaves `retry`, so the next cycle runs it again.
  save({retry: true, fails});
  const r = node(deps, `${name}.mjs`, ['run', ...args]);
  for (const l of String(r.stdout || '').split('\n'))
    if (l.trim()) deps.log(l.trim());
  if (r.status === 0) {
    save({retry: false, fails: 0, okAt: iso(now)});
    return 'ok';
  }
  save({retry: true, fails: fails + 1});
  if (!String(r.stdout || '').trim())
    deps.log(`${name}: exited ${r.status}: ${firstLine(r.stderr)}`);
  if (fails + 1 === URGENT_MAX_FAILS) {
    const a = ask(deps, {
      key: `${name}-failed`,
      title,
      body: [
        `\`node scripts/${name}.mjs run\` failed ${URGENT_MAX_FAILS} times in a row on the Mac. ${impact}`,
        '',
        `The last line: ${firstLine(r.stdout || r.stderr)}`,
        '',
        `Read \`$HOME/Library/Logs/qariah-dispatcher-shadow.log\`. ${fix}`,
      ].join('\n'),
      reply: `No reply is needed: the Steward closes this item when ${works}.`,
    });
    deps.log(
      a.ok
        ? `${name}: ${URGENT_MAX_FAILS} failures; owner-queue #${a.item}`
        : `${name}: ${URGENT_MAX_FAILS} failures; the item failed too: ${a.error}`,
    );
  }
  return 'error';
}

// ---------------------------------------------------------------------------
// The worker loop (owner, 2026-12-12, D1 A) and the pipeline watchdog (D3 A).

/** A check for the next worker runs at most this often, or at once after a worker run ends. */
export const WORKER_EVERY_MS = 10 * 60 * 1000;
/** The watchdog step runs at most this often; the script itself keeps `watchdog.everyMinutes`. */
export const WATCHDOG_EVERY_MS = 10 * 60 * 1000;

export const WORKER_PROMPT = [
  'Run the scheduled task qariah-scoped-worker now, as its scheduled run would: read',
  '~/.claude/scheduled-tasks/qariah-scoped-worker/SKILL.md and follow it exactly.',
  'The live Dispatcher (scripts/dispatcher-shadow.mjs) started this session because',
  '`node scripts/worker-loop.mjs due` said that eligible work waits and no worker runs',
  '(the worker loop, owner 2026-12-12, D1 A).',
].join(' ');

function readJsonFile(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * The worker loop: at most every 10 minutes, or at once when the loop state shows a worker
 * end after the last check (`deps.loopState()`, scripts/lib/worker-loop.mjs). `worker-loop.mjs
 * due` exit 0 starts the worker (`claude --bg`) and records the start; a failed start is
 * recorded too (the loop waits `startRetryMinutes`, and the watchdog flags a stall).
 * @returns {'skip'|'not-due'|'started'|'start-failed'|'error'}
 */
export function workerStep(deps) {
  const p = join(deps.stateDir, 'worker.json');
  const last = readJsonFile(p);
  const now = deps.now();
  const loop = deps.loopState ? deps.loopState() : {};
  const ends = (loop && loop.ends) || [];
  const endAt = ends.length ? Date.parse(ends[ends.length - 1].at) || 0 : 0;
  const checked = Date.parse(last.checkedAt) || 0;
  if (now - checked < WORKER_EVERY_MS && !(endAt > checked)) return 'skip';
  const r = node(deps, 'worker-loop.mjs', ['due', '--json']);
  let out = 'error';
  if (r.status === 3) out = 'not-due';
  else if (r.status === 0) {
    const s = startClaude({cwd: deps.repoDir, prompt: WORKER_PROMPT}, deps);
    if (s.ok) {
      out = 'started';
      node(deps, 'worker-loop.mjs', [
        'started',
        `--job=${s.job}`,
        `--session=${s.sessionId || ''}`,
      ]);
      deps.log(`worker: due; started job ${s.job}`);
    } else {
      out = 'start-failed';
      node(deps, 'worker-loop.mjs', ['start-failed', `--error=${s.error}`]);
      deps.log(`worker: due; the start failed (${s.error})`);
    }
  } else
    deps.log(
      `worker: worker-loop due exited ${r.status}; the next check tries again`,
    );
  if (out !== 'error')
    writeFileSync(p, JSON.stringify({checkedAt: iso(now), out}) + '\n');
  return out;
}

/**
 * The pipeline watchdog: at most every 10 minutes, `pipeline-watchdog.mjs run --json`
 * (the script runs its checks every `watchdog.everyMinutes`, 30)
 * (scripts/lib/pipeline-watchdog.mjs). It can start repair sessions, so it gets 10 minutes.
 * @returns {'skip'|'ran'|'error'}
 */
export function watchdogStep(deps) {
  const p = join(deps.stateDir, 'watchdog-step.json');
  const last = readJsonFile(p);
  const now = deps.now();
  if (now - (Date.parse(last.checkedAt) || 0) < WATCHDOG_EVERY_MS)
    return 'skip';
  const r = deps.run(
    process.execPath,
    [
      join(deps.scriptsDir, 'pipeline-watchdog.mjs'),
      'run',
      '--json',
      `--state-dir=${deps.stateDir}`,
    ],
    {cwd: deps.treeDir, env: deps.childEnv, timeout: 600000},
  );
  if (r.status !== 0) {
    deps.log(
      `watchdog: exited ${r.status}: ${firstLine(
        r.stderr || r.stdout,
      )}; the next cycle tries again`,
    );
    return 'error';
  }
  let res = null;
  try {
    res = JSON.parse(String(r.stdout).trim().split('\n').pop());
  } catch {
    res = null;
  }
  if (res && res.flags && res.flags.length)
    deps.log(
      `watchdog: ${res.flags.length} flag(s): ${res.flags
        .map(f => f.key)
        .join(', ')}`,
    );
  writeFileSync(
    p,
    JSON.stringify({
      checkedAt: iso(now),
      flags: res ? res.flags.length : null,
    }) + '\n',
  );
  return 'ran';
}

// ---------------------------------------------------------------------------
// The heartbeat comment on the Daily card.

export function heartbeatBody(beat) {
  return [
    `${HEARTBEAT_MARKER} at=${beat.at} -->`,
    `**Dispatcher heartbeat** · last cycle ${beat.at} · cycle ${beat.cycle} · ${beat.pending} pending answer(s) · ${beat.status}`,
    '',
    'The live Dispatcher (`scripts/dispatcher-shadow.mjs cycle --live`, a LaunchAgent on the Mac) edits this comment at most every 10 minutes. `node scripts/dispatcher-shadow.mjs check-heartbeat` files an incident when it is older than 70 minutes. Do not edit or delete it.',
  ].join('\n');
}

/** The time in a heartbeat comment, or NaN. */
export function heartbeatAt(body) {
  const m = String(body || '').match(
    /<!-- dispatcher-heartbeat v1 at=(\S+) -->/,
  );
  return m ? Date.parse(m[1]) : NaN;
}

/**
 * Edit the heartbeat comment (at most every 10 minutes). The comment id stays in
 * <state>/remote-heartbeat.json, so a normal edit is one PATCH and no read. The
 * script reads the comments of the card only when it has no id.
 * @param {object} o  {beat, stateDir, api (ghApi), repo, card, trusted:Set<string>, now, log}
 * @returns {'skip'|'edited'|'created'|'error'}
 */
export function postHeartbeat({
  beat,
  stateDir,
  api,
  repo,
  card = DAILY_CARD,
  trusted,
  now,
  log,
}) {
  const p = join(stateDir, 'remote-heartbeat.json');
  let st = {};
  try {
    st = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    st = {};
  }
  if (now - (Date.parse(st.editedAt) || 0) < HEARTBEAT_EDIT_MS) return 'skip';
  const body = heartbeatBody(beat);
  let out = 'edited';
  try {
    if (st.commentId) {
      try {
        api(`repos/${repo}/issues/comments/${st.commentId}`, {
          method: 'PATCH',
          body: {body},
        });
      } catch (e) {
        if (!e.notFound) throw e;
        st.commentId = null;
      }
    }
    if (!st.commentId) {
      const rows = api(`repos/${repo}/issues/${card}/comments`, {
        query: {per_page: 100},
        paginate: true,
      });
      const hit = (rows || []).find(
        c =>
          String(c.body || '').startsWith(HEARTBEAT_MARKER) &&
          trusted.has(lc(c.user && c.user.login)),
      );
      if (hit) {
        st.commentId = hit.id;
        api(`repos/${repo}/issues/comments/${hit.id}`, {
          method: 'PATCH',
          body: {body},
        });
      } else {
        const made = api(`repos/${repo}/issues/${card}/comments`, {
          method: 'POST',
          body: {body},
        });
        st.commentId = made.id;
        out = 'created';
        try {
          api('graphql', {
            method: 'POST',
            body: {
              query: `mutation{pinIssueComment(input:{issueCommentId:"${made.node_id}"}){clientMutationId}}`,
            },
          });
        } catch (e) {
          log(
            `heartbeat: could not pin comment ${made.id} (${
              String(e.message).split('\n')[0]
            }); pin it by hand`,
          );
        }
      }
    }
    st.editedAt = iso(now);
    writeFileSync(p, JSON.stringify(st) + '\n');
    return out;
  } catch (e) {
    log(
      `heartbeat: the comment edit failed (${
        String(e.message).split('\n')[0]
      }); the next cycle tries again`,
    );
    return 'error';
  }
}

/**
 * The stopped-Dispatcher check. It reads the repository comments that changed in the
 * last 70 minutes (one request; the heartbeat comment changes every 10 minutes). No
 * heartbeat there, or one older than 70 minutes: an incident.
 * @param {object} o {api, repo, card, trusted:Set<string>, now}
 * @returns {{ok:boolean, at:string|null, ageMin:number|null}}
 */
export function heartbeatAge({api, repo, card = DAILY_CARD, trusted, now}) {
  const rows = api(`repos/${repo}/issues/comments`, {
    query: {
      since: iso(now - HEARTBEAT_STALE_MS),
      sort: 'updated',
      direction: 'desc',
      per_page: 100,
    },
    paginate: true,
  });
  let best = NaN;
  for (const c of rows || []) {
    if (!String(c.issue_url || '').endsWith(`/issues/${card}`)) continue;
    if (!trusted.has(lc(c.user && c.user.login))) continue;
    const at = heartbeatAt(c.body);
    if (Number.isFinite(at) && !(at <= best)) best = at;
  }
  if (!Number.isFinite(best)) return {ok: false, at: null, ageMin: null};
  const ageMs = now - best;
  return {
    ok: ageMs <= HEARTBEAT_STALE_MS,
    at: iso(best),
    ageMin: Math.round(ageMs / 60000),
  };
}

/** File (or update) the stopped-Dispatcher incident. */
export function heartbeatIncident(res, deps) {
  return ask(deps, {
    key: 'dispatcher-heartbeat',
    title:
      'Incident: the Dispatcher stopped (no heartbeat for over 70 minutes)',
    body: [
      res.at
        ? `The newest Dispatcher heartbeat on the Daily card is from ${res.at} (${res.ageMin} minutes ago).`
        : 'No Dispatcher heartbeat on the Daily card changed in the last 70 minutes.',
      '',
      'The live Dispatcher (LaunchAgent org.qariah.dispatcher-shadow on the Mac) delivers the owner answers. While it is stopped, no answer reaches a session, and no urgent email goes out.',
      '',
      'Check on the Mac: `launchctl list | grep qariah.dispatcher`, the log `$HOME/Library/Logs/qariah-dispatcher-shadow.log`, and `node scripts/dispatcher-shadow.mjs status` in the task tree. The Mac sleeps or is off: wake it.',
    ].join('\n'),
    // @ai Close when done (owner, 2026-12-10): scripts/auto-close.mjs (heartbeat-fresh).
    reply:
      'Nothing to reply. This item closes by itself when the heartbeat is fresh again.',
  });
}
