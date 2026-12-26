// @ai
//
// scripts/lib/promotion-approval.mjs
// ----------------------------------
// The rule for a public-beta or a production publish with no live session
// (docs/operations/feedback-graph.md, "The approval"). Pure functions; no I/O.
//
// Four kinds of comment on the `Daily card` issue make the record:
//
//   release-audit: READY public-beta 3790 commit=<40 hex>   the Release Auditor
//   release-audit: NOT READY public-beta 3790               the Release Auditor
//   owner-reply: go public-beta 3790                        Omar
//   owner-reply: cancel 3790 (or stop, hold)                Omar
//   promotion: STARTED|DONE|FAILED public-beta 3790         the Promoter
//   promotion: PLANNED prod 3790 commit=<40 hex>            the Promoter (weekly production)
//
// An approval counts only when all of these are true:
//   1. the comment is by the repository owner's login;
//   2. the WHOLE comment is exactly `owner-reply: go <action> <build>`, so a
//      comment that a cloud session posted (the proxy adds a footer) or a reply
//      with more words does not count;
//   3. nobody edited the comment;
//   4. it is newer than the READY line for that action and build;
//   5. it is not older than MAX_AGE_DAYS;
//   6. no NOT READY line, no `cancel`, and no `promotion:` line follows;
//   7. that build has no DONE line, and no higher build has one.
//
// A cancel fails the other way, on purpose: any owner reply that starts with
// cancel, stop or hold counts, with more words or after an edit, for each number
// in it, or for every build when it has no number. A wrong cancel costs a new
// reply. A missed cancel publishes a build that Omar stopped.
//
// Weekly production (Graph v2, D5 A, owner 2026-11-26; soak and slot, owner 2026-12-12, D2):
// the owner's decision is a standing approval for one path. Each week has one slot (the policy
// `weeklyProduction.slot`, default Tuesday 10:00 America/Los_Angeles, open `windowHours`). The
// newest public beta that (a) has a READY public-beta line, (b) has a `promotion: DONE
// public-beta` line at least `cleanDays` old at the slot, (c) has no NOT READY line and no owner
// cancel, (d) is not held by `owner-reply: hold prod`, and (e) had a PLANNED notice in the
// notice window of that slot (from `cleanDays` days to `noticeHours` hours before it), may start
// the production ramp inside the slot window, at most once a slot (evaluateWeekly). A `hold prod` with no number holds every weekly
// start until an owner reply `go prod <m>` comes after it, and then only for builds up to m. A
// hold counts while its comment is in the read window of the Daily card (60 days). The floors in WEEKLY_FLOOR hold
// whatever the policy file says: a policy edit can make the rule stricter, never looser.
//
// Auto public beta (owner, 2026-12-08, D5 A; soak, owner 2026-12-12, D2): with the policy
// block `promotion.publicBetaAuto` on, a READY public-beta line is its own approval once
// `soakHours` (at least AUTO_FLOOR.soakHours = 24) have passed since it, unless an owner cancel
// follows it (`hold public-beta`, `hold public-beta <build>`, or a cancel with no action word)
// or a NOT READY line follows it. The soak clock starts at the READY comment: the Auditor posts
// it after the internal upload, and the Daily card keeps its time. The state in the soak is
// `waiting`. The approval is then the READY line itself, and the mode is `auto`. The soak clock
// is per build: an older build that is not published yet is `superseded` when a newer READY
// build has also finished its soak. An open `anomaly` or `incident:*` issue opened since the
// READY line also stops it, but that check needs GitHub, so scripts/owner-reply.mjs does it
// (soakIssueFailure in scripts/lib/weekly-clean.mjs). An owner `go public-beta <build>` still
// approves at once, and comes first. Production has no auto mode.
//
// A Mac session uses the owner's `gh` login, so rule 1 cannot separate Omar from
// a session on the Mac. `owner-reply.mjs post` and the publish guard refuse the
// approval text, which stops an accident or an injected instruction. They do not
// stop an agent that sets out to forge one. Only a separate GitHub login for the
// agents closes that gap.

export const ACTIONS = ['public-beta', 'prod'];
export const MAX_AGE_DAYS = 7;
// A Promoter run has a wall clock of 5 hours, so a STARTED line with no end after
// this long means that the run died.
export const STALE_RUN_HOURS = 6;
// The auto public-beta floor. autoRule() never goes below it (D2: a 24-hour soak).
export const AUTO_FLOOR = {soakHours: 24};
// The weekly-production floors. weeklyRule() never goes below them (D2: 48 hours clean).
export const WEEKLY_FLOOR = {
  cleanDays: 2,
  noticeHours: 12,
  minDaysBetweenStarts: 7,
};
// The weekly slot (D2). A policy can move the day, the time and the zone, and make the window
// shorter. It cannot make the window longer than this, or remove the slot.
export const DEFAULT_SLOT = {
  weekday: 'tuesday',
  time: '10:00',
  timeZone: 'America/Los_Angeles',
  windowHours: 8,
};
const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const SHA = '[0-9a-f]{40}';
const ACT = 'public-beta|prod';
const APPROVE = new RegExp(
  `^owner-reply:[ \\t]*go[ \\t]+(${ACT})[ \\t]+(\\d+)$`,
  'i',
);
// `go feature <n>` is the Scoper's reply on a feature brief (scripts/lib/scoper.mjs),
// not a near miss of a promotion approval.
const NEAR_APPROVE = /^owner-reply:[ \t]*go\b(?![ \t]+feature\b)/i;
// The `owner-reply:` prefix is optional for a cancel (review of D5): the weekly notice asks
// for `hold prod`, and a bare `hold prod` from the owner's login must count.
const CANCEL = /^(?:owner-reply:[ \t]*)?(?:cancel|stop|hold)\b(.*)$/i;
// The action that a cancel names, when it names one: `hold prod` holds production only, and
// `cancel public-beta 3790` cancels the public beta only. No action word = every action.
// Only the word right after the verb scopes it (`hold prod`, `cancel public-beta 3790`). A
// cancel with the word later in its text (`stop: production build 3790 has a bad icon`)
// stops every action, as before: a missed cancel is the worse fault.
function cancelActions(rest) {
  const m = /^[ \t]+([a-z-]+)/i.exec(rest);
  const w = m ? m[1].toLowerCase() : '';
  if (w === 'prod' || w === 'production') return ['prod'];
  if (w === 'public-beta') return ['public-beta'];
  return null;
}
const READY = new RegExp(
  `^release-audit: READY (${ACT}) (\\d+) commit=(${SHA})(?:\\s|$)`,
);
const NOT_READY = new RegExp(
  `^release-audit: NOT READY (${ACT}) (\\d+)(?:\\s|$)`,
);
const PROMOTION = new RegExp(
  `^promotion: (PLANNED|STARTED|DONE|FAILED) (${ACT}) (\\d+)(?: commit=(${SHA}))?(?:\\s|$)`,
);

/** True when a reply text has the approval form. A cancel is safe for a session to post. */
export function isApprovalText(text) {
  const t = String(text || '').trim();
  return /^(owner-reply:[ \t]*)?go[ \t]+(public-beta|prod)\b/i.test(t);
}

/** The exact first line of a READY comment. */
export const readyLine = ({action, build, sha}) =>
  `release-audit: READY ${action} ${build} commit=${sha}`;
export const notReadyLine = ({action, build}) =>
  `release-audit: NOT READY ${action} ${build}`;
export const promotionLine = ({state, action, build}) =>
  `promotion: ${state} ${action} ${build}`;
export const approvalReply = ({action, build}) =>
  `owner-reply: go ${action} ${build}`;

/**
 * The events among issue comments (GitHub REST shape), oldest first.
 * A comment by any other login is not an event. An approval form with a fault
 * becomes `ignored`, so a report can say why it did not count.
 */
export function parseEvents(comments, {owner}) {
  const out = [];
  const want = String(owner || '').toLowerCase();
  if (!want) return out;
  for (const c of comments || []) {
    const login = String((c.user && c.user.login) || '').toLowerCase();
    if (login !== want) continue;
    const body = String(c.body || '').trim();
    const first = body.split('\n')[0].trim();
    const base = {
      id: c.id,
      at: c.created_at || '',
      url: c.html_url || '',
    };
    let m;
    if ((m = first.match(CANCEL))) {
      out.push({
        ...base,
        kind: 'cancel',
        builds: m[1].match(/\d+/g) || [],
        actions: cancelActions(m[1]),
      });
    } else if (NEAR_APPROVE.test(first)) {
      const edited = c.updated_at && c.updated_at !== c.created_at;
      m = body.match(APPROVE);
      if (edited) {
        out.push({
          ...base,
          kind: 'ignored',
          reason: 'the comment was edited',
          text: first,
        });
      } else if (m) {
        out.push({
          ...base,
          kind: 'approve',
          action: m[1].toLowerCase(),
          build: m[2],
        });
      } else {
        out.push({
          ...base,
          kind: 'ignored',
          reason:
            'the comment is not exactly `owner-reply: go <action> <build>`',
          text: first,
        });
      }
    } else if ((m = first.match(READY))) {
      const v = body.match(/\b(\d+\.\d+\.\d+)\b/);
      out.push({
        ...base,
        kind: 'ready',
        action: m[1],
        build: m[2],
        sha: m[3],
        version: v ? v[1] : null,
      });
    } else if ((m = first.match(NOT_READY))) {
      out.push({...base, kind: 'not-ready', action: m[1], build: m[2]});
    } else if ((m = first.match(PROMOTION))) {
      out.push({
        ...base,
        kind: 'promotion',
        state: m[1],
        action: m[2],
        build: m[3],
        sha: m[4] || null,
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

const after = (e, t) => e.at > t;

/**
 * The auto public-beta rule from the policy block `promotion.publicBetaAuto`, raised to
 * AUTO_FLOOR. → null when the block is missing or `enabled` is not true. The old key
 * `holdHours` counts as `soakHours` when `soakHours` is missing.
 */
export function autoRule(block) {
  if (!block || block.enabled !== true) return null;
  const v = Number(block.soakHours ?? block.holdHours);
  return {
    soakHours: Number.isFinite(v)
      ? Math.max(v, AUTO_FLOOR.soakHours)
      : AUTO_FLOOR.soakHours,
  };
}

/**
 * The state of one action and build.
 * → {state, reason, ready?, approval?, started?, mode?}
 * state: no-ready | voided | no-approval | waiting | expired | cancelled | approved |
 *        in-progress | stale | done | failed | superseded
 * Only `approved` lets a Promoter start. Only `in-progress` lets the guard admit
 * a publish command. With `auto` (autoRule) and no owner reply, a public-beta READY line is the
 * approval (`mode: 'auto'`): `waiting` until `auto.soakHours` after it, and `superseded` when a
 * newer READY build has finished its soak too (D2).
 */
export function evaluate(
  events,
  {action, build, now = Date.now(), auto = null, inner = false},
) {
  const b = String(build);
  const same = e => e.build === b && e.action === action;
  const ready = events.filter(e => e.kind === 'ready' && same(e)).pop();
  if (!ready)
    return {state: 'no-ready', reason: `no READY line for ${action} ${b}`};
  const notReady = events.find(
    e => e.kind === 'not-ready' && same(e) && after(e, ready.at),
  );
  if (notReady)
    return {
      state: 'voided',
      reason: 'a NOT READY line follows the READY line',
      ready,
    };
  let approval = events
    .filter(e => e.kind === 'approve' && same(e) && after(e, ready.at))
    .pop();
  // D5 A: with no owner reply, the READY line of a public beta is the approval.
  const isAuto = !approval && action === 'public-beta' && Boolean(auto);
  if (isAuto) approval = ready;
  if (!approval)
    return {
      state: 'no-approval',
      reason: `no owner reply after the READY line for ${action} ${b}`,
      ready,
    };
  const res = evaluateApproved(events, {action, b, ready, approval, now});
  if (!isAuto) return res;
  const out = {...res, mode: 'auto'};
  if (res.state === 'approved') {
    if (!inner) {
      const newer = soakedNewer(events, {b, now, auto});
      if (newer)
        return {
          ...out,
          state: 'superseded',
          reason: `the newer build ${newer} has also finished its ${auto.soakHours}-hour soak`,
        };
    }
    const hours = (now - Date.parse(ready.at)) / 36e5;
    if (!(hours >= auto.soakHours))
      return {
        ...out,
        state: 'waiting',
        reason: `the internal-beta soak is open: ${Math.floor(hours)} of ${
          auto.soakHours
        } hours since the READY line. \`hold public-beta ${b}\` stops it`,
      };
    out.reason = `no hold and no NOT READY in ${auto.soakHours} hours after the READY line (auto public beta, D2)`;
  } else if (res.state === 'cancelled') {
    out.reason = 'an owner hold or cancel follows the READY line';
  }
  return out;
}

/**
 * A newer public-beta build (by number) whose own auto state is `approved` or `in-progress`, so
 * its soak ended clean. → its build number, or null. Only an auto evaluation calls it.
 */
function soakedNewer(events, {b, now, auto}) {
  const seen = new Set();
  for (const e of events) {
    if (e.kind !== 'ready' || e.action !== 'public-beta') continue;
    if (!(Number(e.build) > Number(b)) || seen.has(e.build)) continue;
    seen.add(e.build);
    const r = evaluate(events, {
      action: 'public-beta',
      build: e.build,
      now,
      auto,
      inner: true,
    });
    if (['approved', 'in-progress'].includes(r.state)) return e.build;
  }
  return null;
}

/** The part of evaluate() after the approval is known. */
function evaluateApproved(events, {action, b, ready, approval, now}) {
  const same = e => e.build === b && e.action === action;
  const published = events.filter(
    e => e.kind === 'promotion' && e.state === 'DONE' && e.action === action,
  );
  if (published.some(e => e.build === b))
    return {
      state: 'done',
      reason: 'this build is already published',
      ready,
      approval,
    };
  const newer = published.find(e => Number(e.build) > Number(b));
  if (newer)
    return {
      state: 'superseded',
      reason: `the newer build ${newer.build} is already published`,
      ready,
      approval,
    };
  const cancel = events.find(
    e =>
      e.kind === 'cancel' &&
      (e.builds.length === 0 || e.builds.includes(b)) &&
      (!e.actions || e.actions.includes(action)) &&
      after(e, approval.at),
  );
  if (cancel)
    return {
      state: 'cancelled',
      reason: 'an owner cancel follows the approval',
      ready,
      approval,
    };
  const steps = events.filter(
    e =>
      e.kind === 'promotion' &&
      e.state !== 'PLANNED' &&
      same(e) &&
      after(e, approval.at),
  );
  const last = steps[steps.length - 1];
  if (last && last.state === 'FAILED')
    return {
      state: 'failed',
      reason: `the publish failed; a new reply \`${approvalReply({
        action,
        build: b,
      })}\` is a retry`,
      ready,
      approval,
    };
  const ageDays = (now - Date.parse(approval.at)) / 864e5;
  if (last && last.state === 'STARTED') {
    const runHours = (now - Date.parse(last.at)) / 36e5;
    if (runHours > STALE_RUN_HOURS)
      return {
        state: 'stale',
        reason: `a publish started ${Math.round(
          runHours,
        )} hours ago and has no end line`,
        ready,
        approval,
        started: last,
      };
    return {
      state: 'in-progress',
      reason: 'a Promoter started this publish',
      ready,
      approval,
      started: last,
    };
  }
  if (!Number.isFinite(ageDays) || ageDays > MAX_AGE_DAYS)
    return {
      state: 'expired',
      reason: `the reply is older than ${MAX_AGE_DAYS} days`,
      ready,
      approval,
    };
  return {
    state: 'approved',
    reason: 'the owner approved this build',
    ready,
    approval,
  };
}

/** Every action and build that has a READY line, newest READY first. */
export function candidates(events, {now = Date.now(), auto = null} = {}) {
  const seen = new Set();
  const out = [];
  for (const e of [...events].reverse()) {
    if (e.kind !== 'ready') continue;
    const k = `${e.action} ${e.build}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      action: e.action,
      build: e.build,
      ...evaluate(events, {action: e.action, build: e.build, now, auto}),
    });
  }
  return out;
}

/**
 * The newest approved build for an action, or null. For prod, an owner `go prod` reply comes
 * first; with no such reply and a weekly rule, the weekly candidate when it is approved.
 */
export function nextApproved(
  events,
  {action, now = Date.now(), weekly = null, auto = null},
) {
  const owner = candidates(events, {now, auto}).find(
    c => c.action === action && c.state === 'approved',
  );
  if (owner) return owner;
  if (action !== 'prod' || !weekly) return null;
  const w = weeklyCandidate(events, {rule: weekly, now});
  return w && w.state === 'approved' ? w : null;
}

/**
 * The guard's check: the approval file must name the in-progress publish that
 * GitHub shows now. → {ok, reason, build?, sha?, action?}
 */
export function verifyFile(
  file,
  events,
  {now = Date.now(), weekly = null, auto = null} = {},
) {
  if (!file || !file.action || !file.build || !file.sha || !file.approvalId)
    return {ok: false, reason: 'the approval file is missing or incomplete'};
  if (file.mode === 'weekly' && (file.action !== 'prod' || !weekly))
    return {
      ok: false,
      reason:
        'a weekly approval file needs action prod and an enabled weekly rule',
    };
  if (file.mode === 'auto' && (file.action !== 'public-beta' || !auto))
    return {
      ok: false,
      reason:
        'an auto approval file needs action public-beta and an enabled auto rule',
    };
  const r =
    file.mode === 'weekly'
      ? evaluateWeekly(events, {build: file.build, rule: weekly, now})
      : evaluate(events, {action: file.action, build: file.build, now, auto});
  if (file.mode !== 'weekly' && (r.mode === 'auto') !== (file.mode === 'auto'))
    return {
      ok: false,
      reason: 'the approval file and GitHub disagree on the approval mode',
    };
  if (r.state !== 'in-progress')
    return {
      ok: false,
      reason: `${file.action} ${file.build} is ${r.state}: ${r.reason}`,
    };
  if (r.approval.id !== file.approvalId)
    return {
      ok: false,
      reason: 'the approval file names a different owner reply',
    };
  if (r.ready.sha !== file.sha)
    return {
      ok: false,
      reason: 'the approval file names a different commit than the READY line',
    };
  if (r.started.id !== file.startedId)
    return {
      ok: false,
      reason: 'the approval file names a different STARTED line',
    };
  return {
    ok: true,
    reason: 'approved',
    action: file.action,
    build: String(file.build),
    sha: file.sha,
  };
}

/**
 * The weekly-production rule from the policy block `weeklyProduction`, raised to WEEKLY_FLOOR.
 * → null when the block is missing or `enabled` is not true.
 */
export function weeklyRule(block) {
  if (!block || block.enabled !== true) return null;
  const n = k => {
    const v = Number(block[k]);
    return Number.isFinite(v) ? Math.max(v, WEEKLY_FLOOR[k]) : WEEKLY_FLOOR[k];
  };
  return {
    cleanDays: n('cleanDays'),
    noticeHours: n('noticeHours'),
    minDaysBetweenStarts: n('minDaysBetweenStarts'),
    slot: slotRule(block.slot),
  };
}

/** The weekly slot of a policy `slot` object: a bad or missing field takes DEFAULT_SLOT's. */
export function slotRule(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const weekday = String(r.weekday || '').toLowerCase();
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.time || ''))
    ? r.time
    : DEFAULT_SLOT.time;
  let timeZone = DEFAULT_SLOT.timeZone;
  try {
    if (r.timeZone) {
      Intl.DateTimeFormat('en-US', {timeZone: r.timeZone}).resolvedOptions();
      timeZone = r.timeZone;
    }
  } catch {
    timeZone = DEFAULT_SLOT.timeZone;
  }
  const w = Number(r.windowHours);
  return {
    weekday: WEEKDAYS.includes(weekday) ? weekday : DEFAULT_SLOT.weekday,
    time,
    timeZone,
    windowHours:
      Number.isFinite(w) && w >= 1
        ? Math.min(w, DEFAULT_SLOT.windowHours)
        : DEFAULT_SLOT.windowHours,
  };
}

// The local wall clock of instant t in a time zone, as numbers.
function wallClock(timeZone, t) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = Object.fromEntries(
    f.formatToParts(new Date(t)).map(x => [x.type, x.value]),
  );
  return {
    y: Number(p.year),
    m: Number(p.month) - 1,
    d: Number(p.day),
    hh: Number(p.hour) % 24,
    mm: Number(p.minute),
    ss: Number(p.second),
  };
}

// The instant of a local wall-clock time in a time zone (daylight saving time included).
function zonedInstant(timeZone, y, m, d, hh, mm) {
  const want = Date.UTC(y, m, d, hh, mm);
  const offset = t => {
    const w = wallClock(timeZone, t);
    return (
      Date.UTC(w.y, w.m, w.d, w.hh, w.mm, w.ss) - Math.floor(t / 1e3) * 1e3
    );
  };
  let t = want - offset(want);
  t = want - offset(t);
  return t;
}

/**
 * The slot that weekly production works toward at `now`: the first slot instant whose window
 * (`windowHours` after it) has not ended. → epoch ms.
 */
export function slotAt(slot, now = Date.now()) {
  const s = slotRule(slot);
  const [hh, mm] = s.time.split(':').map(Number);
  const target = WEEKDAYS.indexOf(s.weekday);
  const today = wallClock(s.timeZone, now);
  const base = Date.UTC(today.y, today.m, today.d);
  for (let k = -8; k <= 8; k++) {
    const day = new Date(base + k * 864e5);
    if (day.getUTCDay() !== target) continue;
    const at = zonedInstant(
      s.timeZone,
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      hh,
      mm,
    );
    if (at + s.windowHours * 36e5 > now) return at;
  }
  throw new Error('no weekly slot in 8 days');
}

const iso = t => new Date(t).toISOString();

/**
 * The `hold prod` (no number) that holds build `b`, or null. A hold ends only for the builds up
 * to `m` when an owner `go prod <m>` comes after it: a reply for an older build does not end
 * the hold of a newer one (review of D5).
 */
function prodHold(events, b) {
  const holds = events.filter(
    e =>
      e.kind === 'cancel' &&
      e.builds.length === 0 &&
      (!e.actions || e.actions.includes('prod')),
  );
  for (const h of [...holds].reverse()) {
    const lifted = events.some(
      e =>
        e.kind === 'approve' &&
        e.action === 'prod' &&
        after(e, h.at) &&
        Number(e.build) >= Number(b),
    );
    if (!lifted) return h;
  }
  return null;
}

/**
 * The state of the weekly production start of one public-beta build.
 * → {state, reason, mode: 'weekly', ready?, beta?, approval?, started?}
 * state: no-ready | voided | no-public-beta | done | superseded | cancelled | held |
 *        soaking | spacing | slot | notice-due | notice | failed | stale | in-progress |
 *        approved
 * `notice-due` = post the PLANNED line now; `slot` = wait for the notice window or the slot;
 * `approved` = the Promoter may start (inside the slot window only).
 * `approval` is the PLANNED line: the approval file names its id.
 */
export function evaluateWeekly(events, {build, rule, now = Date.now()}) {
  const b = String(build);
  const out = (state, reason, more = {}) => ({
    state,
    reason,
    mode: 'weekly',
    ...more,
  });
  if (!rule)
    return out(
      'disabled',
      'weekly production is off (weeklyProduction.enabled)',
    );
  const pb = e => e.action === 'public-beta' && e.build === b;
  const ready = events.filter(e => e.kind === 'ready' && pb(e)).pop();
  if (!ready) return out('no-ready', `no READY public-beta line for ${b}`);
  if (events.some(e => e.kind === 'not-ready' && pb(e) && after(e, ready.at)))
    return out('voided', 'a NOT READY line follows the READY line', {ready});
  const beta = events.find(
    e =>
      e.kind === 'promotion' &&
      e.state === 'DONE' &&
      pb(e) &&
      after(e, ready.at),
  );
  if (!beta)
    return out(
      'no-public-beta',
      `public beta ${b} has no DONE line after its READY line`,
      {ready},
    );
  const prodDone = events.filter(
    e => e.kind === 'promotion' && e.state === 'DONE' && e.action === 'prod',
  );
  if (prodDone.some(e => e.build === b))
    return out('done', 'this build is already in production', {ready, beta});
  const newer = prodDone.find(e => Number(e.build) > Number(b));
  if (newer)
    return out(
      'superseded',
      `the newer build ${newer.build} is already in production`,
      {ready, beta},
    );
  const cancel = events.find(
    e =>
      e.kind === 'cancel' &&
      e.builds.includes(b) &&
      (!e.actions || e.actions.includes('prod')) &&
      after(e, ready.at),
  );
  if (cancel)
    return out('cancelled', `an owner reply stops ${b} (${cancel.url})`, {
      ready,
      beta,
    });
  const hold = prodHold(events, b);
  if (hold)
    return out(
      'held',
      `the owner replied hold prod (${hold.url}); an owner \`go prod <build>\` after it ends the hold`,
      {ready, beta},
    );
  // D2: the clock is read at the slot, so the notice and the start pick the same build.
  const slot = slotAt(rule.slot, now);
  const slotIso = iso(slot);
  const days = (slot - Date.parse(beta.at)) / 864e5;
  if (!(days >= rule.cleanDays))
    return out(
      'soaking',
      `public beta ${b} will be ${Math.max(0, Math.floor(days * 24))} of ${
        rule.cleanDays * 24
      } hours old at the slot ${slotIso}`,
      {ready, beta, slot: slotIso},
    );
  const planned = events
    .filter(
      e =>
        e.kind === 'promotion' &&
        e.state === 'PLANNED' &&
        e.action === 'prod' &&
        e.build === b &&
        after(e, beta.at),
    )
    .pop();
  const otherStart = events
    .filter(
      e =>
        e.kind === 'promotion' &&
        e.state === 'STARTED' &&
        e.action === 'prod' &&
        e.build !== b,
    )
    .pop();
  // One start a slot: a start in the last slot window does not block this slot, even when it
  // came late in that window.
  if (
    otherStart &&
    (slot - Date.parse(otherStart.at)) / 36e5 <
      rule.minDaysBetweenStarts * 24 - rule.slot.windowHours
  )
    return out(
      'spacing',
      `production ${otherStart.build} started less than ${rule.minDaysBetweenStarts} days before the slot ${slotIso}`,
      {ready, beta, slot: slotIso},
    );
  const opens = slot - Math.max(rule.cleanDays * 24, rule.noticeHours) * 36e5;
  const closes = slot - rule.noticeHours * 36e5;
  if (!planned)
    return noticeState(out, {b, now, opens, closes, slotIso, ready, beta});
  const steps = events.filter(
    e =>
      e.kind === 'promotion' &&
      e.action === 'prod' &&
      e.build === b &&
      ['STARTED', 'FAILED'].includes(e.state) &&
      after(e, planned.at),
  );
  const last = steps[steps.length - 1];
  const more = {ready, beta, approval: planned, slot: slotIso};
  if (last && last.state === 'FAILED')
    return out(
      'failed',
      `the start failed; an owner reply \`${approvalReply({
        action: 'prod',
        build: b,
      })}\` is a retry`,
      more,
    );
  if (last && last.state === 'STARTED') {
    const runHours = (now - Date.parse(last.at)) / 36e5;
    if (runHours > STALE_RUN_HOURS)
      return out(
        'stale',
        `a start began ${Math.round(runHours)} hours ago and has no end line`,
        {...more, started: last},
      );
    return out('in-progress', 'a Promoter started this production ramp', {
      ...more,
      started: last,
    });
  }
  // A notice counts only for the slot of its own notice window.
  if (Date.parse(planned.at) < opens)
    return noticeState(out, {b, now, opens, closes, slotIso, ready, beta});
  if (now < slot)
    return out('slot', `the ramp of ${b} waits for the slot ${slotIso}`, more);
  const hours = (now - Date.parse(planned.at)) / 36e5;
  if (hours < rule.noticeHours)
    return out(
      'notice',
      `the notice is ${Math.floor(hours)} of ${rule.noticeHours} hours old`,
      more,
    );
  return out(
    'approved',
    `weekly production: the slot ${slotIso} is open, and the clean public beta may start its ramp`,
    more,
  );
}

/** The state when this slot has no notice yet: too early, due, or too late. */
function noticeState(out, {b, now, opens, closes, slotIso, ready, beta}) {
  const more = {ready, beta, slot: slotIso};
  if (now < opens)
    return out(
      'slot',
      `the notice window for the slot ${slotIso} opens at ${iso(opens)}`,
      more,
    );
  if (now > closes)
    return out(
      'slot',
      `the notice window for the slot ${slotIso} closed at ${iso(
        closes,
      )}: the notice needs its hours, so ${b} waits for the next slot`,
      more,
    );
  return out('notice-due', `post the PLANNED notice for ${b}`, more);
}

/** The build that weekly production looks at: the newest public beta with a DONE line. */
export function weeklyBuild(events) {
  const done = events.filter(
    e =>
      e.kind === 'promotion' &&
      e.state === 'DONE' &&
      e.action === 'public-beta',
  );
  if (!done.length) return null;
  return done.reduce((a, e) => (Number(e.build) > Number(a.build) ? e : a))
    .build;
}

/**
 * The newest build that is `cleanDays` old as a public beta at the slot, and its weekly state.
 * Weekly production takes the newest such build and no older one: when that build is held
 * or cancelled, no production starts this week.
 */
export function weeklyCandidate(events, {rule, now = Date.now()}) {
  if (!rule) return null;
  const slot = slotAt(rule.slot, now);
  const done = events
    .filter(
      e =>
        e.kind === 'promotion' &&
        e.state === 'DONE' &&
        e.action === 'public-beta',
    )
    .filter(e => (slot - Date.parse(e.at)) / 864e5 >= rule.cleanDays)
    .sort((a, b) => Number(b.build) - Number(a.build));
  const pick = done[0];
  if (!pick) {
    const any = weeklyBuild(events);
    return any
      ? {
          build: any,
          action: 'prod',
          ...evaluateWeekly(events, {build: any, rule, now}),
        }
      : null;
  }
  return {
    build: pick.build,
    action: 'prod',
    ...evaluateWeekly(events, {build: pick.build, rule, now}),
  };
}

/** The `### What to Test` section of a READY comment, for the TestFlight testers. */
export function whatToTest(body) {
  const lines = String(body || '').split('\n');
  const start = lines.findIndex(l => /^###\s+What to Test\s*$/i.test(l.trim()));
  if (start < 0) return '';
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^(#{1,6}\s|---\s*$)/.test(l.trim())) break;
    out.push(l);
  }
  return out.join('\n').trim();
}
