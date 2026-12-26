// @ai
//
// scripts/lib/pipeline-watchdog.mjs — the pipeline watchdog (owner, 2026-12-12, D3 A).
// ---------------------------------------------------------------------------
// Omar's goal: "if part of the pipeline stops, that flags so that you can step in or I can
// step in". The watchdog flags two conditions:
//   (a) overrun: a stage started and did not end within its limit
//       (`runLimits.<task>.maxWallMinutes` + `watchdog.graceMinutes`): a run-state file of
//       the run-limits hook, the `.claude/.autonomous-run` marker, or a public-beta publish
//       that started and has no end line (`stale` in scripts/lib/promotion-approval.mjs);
//   (b) idle: a queue has work and no stage took it in `watchdog.idleMinutes` (60):
//       eligible worker work with no worker run (scripts/lib/worker-loop.mjs workerDue), or
//       an approved public beta (an owner `go`, or a READY build whose hold window ended)
//       with no Promoter start (the time in which another run holds the Mac is not idle,
//       #1757). A worker loop that stopped after FAILED runs flags at once.
//   (c) missed slot (thread retro 2026-12-13, lesson 13): a scheduled task of
//       `watchdog.slots` (default: the nightly build, autoSprint at 15:00 America/Los_Angeles)
//       has no run in progress and no `run-health` line on the Daily card `idleMinutes` after
//       its slot. A run that never started and a run that ended and could not post its line
//       are the same to the owner: no result. The 2026-12-12 and 2026-12-13 nightly builds
//       started, failed in run-start.sh, and could not post a line; (a) and (b) saw nothing.
//
// On a flag: first a repair session (`claude --bg`, the start path of the live Dispatcher),
// one per flag. When the flag is still there `watchdog.repairWaitMinutes` after the repair
// started, or when a second flag of the same kind comes within `sameKindHours`, or when the
// repair cannot start, the watchdog files ONE owner-queue item (`--kind=action`, key
// `stalled-<kind>`, label `stalled`). A missed slot (c) files the item at once, with no
// repair session: a repair session may not upload or publish, so it cannot run the nightly
// build again. The watchdog sends no push notification.
//
// The live Dispatcher runs `node scripts/pipeline-watchdog.mjs run` at most every
// `watchdog.everyMinutes` (scripts/lib/dispatcher-live.mjs watchdogStep). The state is
// <dispatcher state dir>/watchdog.json. Every side effect goes through `deps`.

import {
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';
import {startClaude} from './dispatcher-live.mjs';
import {
  OWNER_TZ,
  SCHEDULE,
  addDays,
  ownerDate,
  zonedToUtc,
} from './run-health.mjs';

export const WATCHDOG_DEFAULTS = {
  enabled: true,
  everyMinutes: 30,
  graceMinutes: 15,
  idleMinutes: 60,
  repairWaitMinutes: 120,
  sameKindHours: 24,
  maxStartsPerRun: 2,
  label: 'stalled',
  priority: 'P2',
  // @ai (c) The slots (owner time zone) of the tasks whose missed run flags. The nightly
  // build is the scheduled task qariah-daily-auto-sprint, cron `0 15 * * *`.
  slots: {autoSprint: SCHEDULE.autoSprint},
};

/** The soak of an auto public beta: publicBetaAuto.soakHours (holdHours before D2), at least 24. */
export function autoSoakHours(policy = {}) {
  const a = (policy.promotion || {}).publicBetaAuto || {};
  const v = Number(a.soakHours ?? a.holdHours);
  return Number.isFinite(v) ? Math.max(v, 24) : 24;
}

export function watchdogRules(policy = {}) {
  return {...WATCHDOG_DEFAULTS, ...(policy.watchdog || {})};
}

const MIN = 60000;
const ms = t => Date.parse(t || '') || 0;
const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The task that holds `.claude/.autonomous-run`: its text, or the auto-sprint (empty). */
export function markerTask(text) {
  const t = String(text || '').trim();
  return t === 'auditor' || t === 'promoter' ? t : 'autoSprint';
}

/**
 * @ai True when another run holds the Mac: the marker exists and is younger than staleHours
 * (runLimits.staleMarkerHours). The Promoter does not start then (its skill, step 1).
 */
export function macHeld(marker, {now, staleHours} = {}) {
  if (!marker) return false;
  return now - Number(marker.mtimeMs) < (Number(staleHours) || 9) * 3600000;
}

/**
 * (a) The stages that started and did not end within their limit.
 * runs = [{task, startedAt (ms), sessionId}]; marker = {task, mtimeMs} | null;
 * limits = policy.runLimits.
 */
export function overrunFlags({
  runs = [],
  marker = null,
  limits = {},
  now,
  graceMinutes,
}) {
  const out = [];
  const check = (task, startedMs, key, what) => {
    const limit = Number((limits[task] || {}).maxWallMinutes);
    if (!limit) return;
    const age = Math.floor((now - startedMs) / MIN);
    if (age > limit + graceMinutes)
      out.push({
        kind: `overrun:${task}`,
        key,
        detail: `${what} started ${age} minutes ago (${iso(
          startedMs,
        )}) and has not ended; its limit is ${limit} minutes (runLimits.${task}.maxWallMinutes)`,
      });
  };
  for (const r of runs || [])
    check(
      r.task,
      Number(r.startedAt),
      `overrun:${r.task}:${r.sessionId}`,
      `The ${r.task} run of session ${r.sessionId}`,
    );
  if (marker)
    check(
      marker.task,
      Number(marker.mtimeMs),
      `overrun:${marker.task}:marker`,
      `The .claude/.autonomous-run marker of ${marker.task}`,
    );
  return out;
}

/**
 * (b) and (a) for the public beta. candidates = `owner-reply.mjs promotion list --json`
 * candidates. An approved public beta is due from its owner approval, or (auto public beta,
 * D2 2026-12-12) from its READY line plus soakHours (at least 24).
 *
 * @ai #1757: while another run holds the Mac (macHeld), the Promoter may not start, so that
 * time is not idle. held = macHeld now; heldAt = the last watchdog run that saw it held (ISO):
 * the idle clock starts again there. A marker that stays too long is the overrun flag (a).
 */
export function promotionFlags({
  candidates = [],
  soakHours = 24,
  held = false,
  heldAt = null,
  now,
  idleMinutes,
}) {
  const out = [];
  for (const c of candidates || []) {
    if (c.action !== 'public-beta') continue;
    if (c.state === 'stale')
      out.push({
        kind: 'overrun:promoter',
        key: `overrun:promoter:${c.build}`,
        detail: `The public-beta publish of build ${c.build} ${c.reason}`,
      });
    if (c.state !== 'approved' || held) continue;
    const due =
      c.mode === 'auto'
        ? ms(c.ready && c.ready.at) + soakHours * 3600000
        : ms(c.approval && c.approval.at);
    const from = due && Math.max(due, ms(heldAt));
    const idle = Math.floor((now - from) / MIN);
    if (from && idle >= idleMinutes)
      out.push({
        kind: 'idle:promoter',
        key: `idle:promoter:${c.build}`,
        detail: `The public beta of build ${c.build} is approved (${
          c.reason
        }) since ${iso(
          due,
        )}, no other run held the Mac for ${idle} minutes, and no Promoter started it`,
      });
  }
  return out;
}

/**
 * (b) for the worker. verdict = `worker-loop.mjs due --json`. watch = {since} from the last
 * run. → {flags, watch}
 */
export function workerFlags({verdict, watch = {}, now, idleMinutes}) {
  if (!verdict) return {flags: [], watch};
  if (verdict.code === 'failing')
    return {
      flags: [
        {
          kind: 'failed:worker',
          key: 'failed:worker',
          detail: `The worker loop stopped: ${verdict.why}`,
        },
      ],
      watch: {since: null},
    };
  const waiting = verdict.code === 'due' || verdict.code === 'start-failing';
  if (!waiting) return {flags: [], watch: {since: null}};
  const since = watch.since || iso(now);
  const idle = Math.floor((now - ms(since)) / MIN);
  return {
    flags:
      idle >= idleMinutes
        ? [
            {
              kind: 'idle:worker',
              key: 'idle:worker',
              detail: `Eligible worker work waits since ${since} (${idle} minutes) and no worker run took it: ${verdict.why}`,
            },
          ]
        : [],
    watch: {since},
  };
}

/**
 * @ai (c) The scheduled runs that missed their slot. For each task of `slots` (hh:mm in the
 * owner time zone), the date D is the newest owner date whose slot + idleMinutes has
 * passed. The run of D is fine when the Daily card has a `run-health` line for task and
 * date D (any status), or when a run of the task that started on D is in progress (then
 * (a) watches its limit). A run that ended less than graceMinutes ago gets time to post its
 * line. Else D flags. A run counts for D when it started on D (the date that run-end.sh
 * writes), so the scheduler's delay (15:10 PT on 2026-12-12, 15:08 PT on 2026-12-13) is
 * inside the idleMinutes.
 *
 * runs = live run-state files [{task, startedAt}]; ended = `.last.json` files
 * [{task, startedAt, endedAt}]; lines = parsed run-health lines [{task, date, status}].
 */
export function slotFlags({
  slots = {},
  runs = [],
  ended = [],
  lines = [],
  now,
  idleMinutes,
  graceMinutes,
}) {
  const out = [];
  for (const [task, hhmm] of Object.entries(slots || {})) {
    if (!/^\d{1,2}:\d{2}$/.test(String(hhmm))) continue;
    let date = ownerDate(now);
    let slot = zonedToUtc(date, hhmm);
    if (slot + idleMinutes * MIN > now) {
      date = addDays(date, -1);
      slot = zonedToUtc(date, hhmm);
    }
    const onDate = r => ownerDate(Number(r.startedAt)) === date;
    if ((lines || []).some(l => l.task === task && l.date === date)) continue;
    if ((runs || []).some(r => r.task === task && onDate(r))) continue;
    const last = (ended || [])
      .filter(r => r.task === task && onDate(r) && Number(r.endedAt))
      .sort((a, b) => Number(b.endedAt) - Number(a.endedAt))[0];
    if (last && now - Number(last.endedAt) < graceMinutes * MIN) continue;
    const age = Math.floor((now - slot) / MIN);
    const where = `the Daily card has no run-health line for task=${task} date=${date}`;
    out.push({
      kind: `missed:${task}`,
      key: `missed:${task}:${date}`,
      ownerNow: `the ${task} run of ${date} has no result ${age} minutes after its slot (lesson 13: a missed nightly build flags at once; a repair session may not run it again)`,
      detail: last
        ? `The ${task} run of ${date} started at ${iso(
            Number(last.startedAt),
          )} and ended at ${iso(
            Number(last.endedAt),
          )}, and ${where}: the run failed before its result, or it could not reach GitHub to post its line`
        : `The ${task} run of ${date} (slot ${hhmm} ${OWNER_TZ}) is not in progress and left no end record, and ${where}, ${age} minutes after its slot: the scheduler did not fire, or the run died before run-start.sh`,
    });
  }
  return out;
}

/** The empty watchdog state. */
export function emptyState() {
  return {
    flags: {},
    kinds: {},
    worker: {since: null},
    promoter: {heldAt: null},
  };
}

/**
 * What to do for each flag now. → {actions: [{type: 'repair'|'owner', flag, why}], state}
 * The returned state forgets cleared flags; applyResult() records what an action did.
 */
export function decide({
  flags = [],
  state = emptyState(),
  now,
  rules = WATCHDOG_DEFAULTS,
}) {
  const next = {
    ...state,
    flags: {},
    kinds: {...(state.kinds || {})},
  };
  const actions = [];
  let starts = 0;
  for (const f of flags) {
    const old = (state.flags || {})[f.key];
    const entry = old || {kind: f.kind, since: iso(now)};
    next.flags[f.key] = entry;
    if (entry.ownerItem) continue;
    // @ai (c) A missed slot goes to the owner at once (no repair session).
    if (f.ownerNow) {
      actions.push({type: 'owner', flag: f, why: f.ownerNow});
      continue;
    }
    if (!entry.repairAt) {
      const recent = ((next.kinds[f.kind] || {}).repairs || []).filter(
        t => now - ms(t) < rules.sameKindHours * 3600000,
      );
      if (recent.length) {
        actions.push({
          type: 'owner',
          flag: f,
          why: `a second flag of the kind ${f.kind} in ${
            rules.sameKindHours
          } hours; a repair session started at ${recent[recent.length - 1]}`,
        });
        continue;
      }
      if (starts >= rules.maxStartsPerRun) continue;
      starts++;
      actions.push({type: 'repair', flag: f, why: 'a new flag'});
      continue;
    }
    if (now - ms(entry.repairAt) >= rules.repairWaitMinutes * MIN)
      actions.push({
        type: 'owner',
        flag: f,
        why: `the repair session of ${entry.repairAt} (job ${
          entry.repairJob || '?'
        }) did not clear the flag in ${rules.repairWaitMinutes} minutes`,
      });
  }
  return {actions, state: next};
}

/** Record the result of one action in the state. */
export function applyResult(state, action, result, now) {
  const key = action.flag.key;
  const entry = {
    ...(state.flags[key] || {kind: action.flag.kind, since: iso(now)}),
  };
  const kinds = {...state.kinds};
  if (action.type === 'repair' && result.ok) {
    entry.repairAt = iso(now);
    entry.repairJob = result.job || '';
    const k = kinds[action.flag.kind] || {repairs: []};
    kinds[action.flag.kind] = {
      repairs: [...(k.repairs || []), iso(now)].slice(-20),
    };
  }
  if (action.type === 'owner' && result.ok) entry.ownerItem = result.item;
  return {...state, flags: {...state.flags, [key]: entry}, kinds};
}

export function repairPrompt(flag) {
  return [
    `The pipeline watchdog (scripts/pipeline-watchdog.mjs, owner 2026-12-12, D3 A) found a stall: ${flag.kind}.`,
    flag.detail + '.',
    'Find why the stage did not run or did not end, and repair it in this session: restart the stage when its own rules allow it, or fix the cause (open a work order with node scripts/work-start.mjs before a code change).',
    'Do not upload a build and do not publish. When you are done, run `node scripts/pipeline-watchdog.mjs check` and say whether the flag is clear.',
    'If the repair needs the owner, file it with node scripts/owner-queue.mjs ask --kind=action --run=steward.',
  ].join(' ');
}

export function ownerBody(flag, why) {
  return [
    `**Impact:** a stage of the pipeline stopped, and the watchdog could not restart it: ${flag.kind}.`,
    '',
    `- What: ${flag.detail}.`,
    `- Why this item: ${why}.`,
    `- Check: \`node scripts/pipeline-watchdog.mjs check\` lists the flags that are open now.`,
    '',
    'The watchdog (`scripts/pipeline-watchdog.mjs`, run by the live Dispatcher) filed this item. It files one item for each kind of flag.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// The run (I/O through deps).

function node(deps, name, args) {
  return deps.run(process.execPath, [join(deps.scriptsDir, name), ...args], {
    cwd: deps.treeDir,
    env: deps.childEnv,
    timeout: 300000,
  });
}

function lastJson(stdout) {
  const lines = String(stdout || '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  try {
    return JSON.parse(lines[lines.length - 1] || 'null');
  } catch {
    return null;
  }
}

export function readState(dir) {
  try {
    return {
      ...emptyState(),
      ...JSON.parse(readFileSync(join(dir, 'watchdog.json'), 'utf8')),
    };
  } catch {
    return emptyState();
  }
}

/** The marker `.claude/.autonomous-run` of the main checkout → {task, mtimeMs} | null. */
export function readMarker(root) {
  const p = join(root, '.claude', '.autonomous-run');
  try {
    const st = statSync(p);
    return {task: markerTask(readFileSync(p, 'utf8')), mtimeMs: st.mtimeMs};
  } catch {
    return null;
  }
}

/**
 * @ai The ended runs of the run-limits hook: <dir>/<session id>.last.json.
 * → [{task, startedAt, endedAt, sessionId}]
 */
export function readEnded(dir) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.last.json')) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, n), 'utf8'));
      if (j && j.task && j.startedAt && j.endedAt)
        out.push({
          task: j.task,
          startedAt: Number(j.startedAt),
          endedAt: Number(j.endedAt),
          sessionId: j.sessionId || n.replace(/\.last\.json$/, ''),
        });
    } catch {
      // A file that the hook writes now: the next check reads it.
    }
  }
  return out;
}

/** All flags now (read only). → {flags, watch, promoter, errors} */
export function collectFlags(deps, state = emptyState()) {
  const rules = watchdogRules(deps.policy);
  const now = deps.now();
  const errors = [];
  const runs = deps.readRuns();
  const marker = deps.readMarker();
  const held = macHeld(marker, {
    now,
    staleHours: (deps.policy.runLimits || {}).staleMarkerHours,
  });
  const promoter = held ? {heldAt: iso(now)} : state.promoter || {heldAt: null};
  const flags = overrunFlags({
    runs,
    marker,
    limits: deps.policy.runLimits || {},
    now,
    graceMinutes: rules.graceMinutes,
  });
  const p = node(deps, 'owner-reply.mjs', ['promotion', 'list', '--json']);
  const list = p.status === 0 ? lastJson(p.stdout) : null;
  if (list)
    flags.push(
      ...promotionFlags({
        candidates: list.candidates,
        soakHours: autoSoakHours(deps.policy),
        held,
        heldAt: promoter.heldAt,
        now,
        idleMinutes: rules.idleMinutes,
      }),
    );
  else errors.push(`promotion list exited ${p.status}`);
  const w = node(deps, 'worker-loop.mjs', ['due', '--json']);
  const verdict = w.status === 0 || w.status === 3 ? lastJson(w.stdout) : null;
  if (!verdict) errors.push(`worker-loop due exited ${w.status}`);
  const wf = workerFlags({
    verdict,
    watch: state.worker || {},
    now,
    idleMinutes: rules.idleMinutes,
  });
  flags.push(...wf.flags);
  // @ai (c) The missed slots. The Daily card says whether a run posted its line. A failed
  // read flags nothing: a missed run cannot be told from a run that posted.
  const slots = rules.slots || {};
  if (Object.keys(slots).length) {
    const since = new Date(
      zonedToUtc(addDays(ownerDate(now), -1), '00:00'),
    ).toISOString();
    let lines = null;
    try {
      lines = deps.readCardLines(since);
      if (!Array.isArray(lines)) errors.push('the Daily card was not found');
    } catch (e) {
      errors.push(
        `the Daily card read failed (${String(e.message).split('\n')[0]})`,
      );
    }
    if (Array.isArray(lines))
      flags.push(
        ...slotFlags({
          slots,
          runs,
          ended: deps.readEnded ? deps.readEnded() : [],
          lines,
          now,
          idleMinutes: rules.idleMinutes,
          graceMinutes: rules.graceMinutes,
        }),
      );
  }
  return {
    flags,
    watch: verdict ? wf.watch : state.worker || {since: null},
    promoter,
    errors,
  };
}

function fileOwner(deps, rules, action) {
  const slug = action.flag.kind.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const file = join(deps.stateDir, `stalled-${slug}.md`);
  writeFileSync(file, ownerBody(action.flag, action.why));
  const r = node(deps, 'owner-queue.mjs', [
    'ask',
    '--kind=action',
    `--priority=${rules.priority}`,
    '--run=steward',
    `--key=stalled-${slug}`,
    `--title=Pipeline stalled: ${action.flag.kind}`,
    `--body-file=${file}`,
    '--reply=Reply `done` when the stage runs again, or tell the Steward what to do.',
  ]);
  rmSync(file, {force: true});
  const lines = String(r.stdout || '')
    .trim()
    .split('\n');
  const m = (lines[lines.length - 1] || '').match(/^#(\d+)$/);
  if (r.status !== 0 || !m)
    return {ok: false, error: `owner-queue ask exited ${r.status}`};
  const item = Number(m[1]);
  try {
    deps.label(item, rules.label);
  } catch (e) {
    deps.log(
      `watchdog: #${item}: the label ${rules.label} failed (${
        String(e.message).split('\n')[0]
      })`,
    );
  }
  return {ok: true, item};
}

/**
 * One watchdog run: collect, decide, act, save. With dryRun it starts nothing, files
 * nothing and saves nothing. → {flags, actions: [{type, key, why, result}], errors}
 */
export function runWatchdog(deps, {dryRun = false, force = dryRun} = {}) {
  const rules = watchdogRules(deps.policy);
  const now = deps.now();
  const state0 = readState(deps.stateDir);
  if (!rules.enabled)
    return {
      flags: [],
      actions: [],
      errors: [],
      skipped: 'watchdog.enabled is false',
    };
  if (!force && state0.at && now - ms(state0.at) < rules.everyMinutes * MIN)
    return {
      flags: [],
      actions: [],
      errors: [],
      skipped: `ran at ${state0.at} (every ${rules.everyMinutes} minutes)`,
    };
  const {flags, watch, promoter, errors} = collectFlags(deps, state0);
  let {actions, state} = decide({
    flags,
    state: {...state0, worker: watch},
    now,
    rules,
  });
  state.worker = watch;
  state.promoter = promoter;
  const done = [];
  for (const a of actions) {
    let result = {ok: false, error: 'dry run'};
    if (!dryRun && a.type === 'repair') {
      const s = startClaude(
        {cwd: deps.repoDir, prompt: repairPrompt(a.flag)},
        deps,
      );
      result = s.ok ? {ok: true, job: s.job} : {ok: false, error: s.error};
      if (!s.ok) {
        // The repair path is dead (a login, the usage limit): the owner hears at once.
        const o = {
          type: 'owner',
          flag: a.flag,
          why: `the repair session could not start (${s.error})`,
        };
        const r2 = fileOwner(deps, rules, o);
        state = applyResult(state, o, r2, now);
        done.push({type: 'owner', key: a.flag.key, why: o.why, result: r2});
      }
    } else if (!dryRun && a.type === 'owner')
      result = fileOwner(deps, rules, a);
    state = applyResult(state, a, result, now);
    done.push({type: a.type, key: a.flag.key, why: a.why, result});
    deps.log(
      `watchdog: ${a.type} ${a.flag.key}: ${
        result.ok
          ? result.job
            ? `job ${result.job}`
            : `#${result.item}`
          : result.error
      }`,
    );
  }
  if (!dryRun)
    writeFileSync(
      join(deps.stateDir, 'watchdog.json'),
      JSON.stringify({...state, at: iso(now)}, null, 1) + '\n',
    );
  return {flags, actions: done, errors};
}
