// @ai
//
// scripts/lib/td-scope.mjs
// ------------------------
// The pure rules of the TECH_DEBT scoping lane (scripts/td-scope.mjs). The lane turns an open
// row of TECH_DEBT.md into an issue with the label `scoped` and a valid `### Scope` block
// (scripts/lib/scope-block.mjs), so that the scoped worker picks it up. Owner, 2026-11-28
// ("go backlog"): a row that waits for a device check goes into the daily build for
// verification, and a row with no plan gets a plan.
//
// The class of a row is a first pass. The routine (or the session) reads the row and the code
// before it files an issue:
//   1        nothing waits: the row needs a plan (plan: no) or only a scoped issue (plan: yes)
//   2        it waits only for a device check or a measurement that an agent can run
//   3        it waits for upstream, the owner, production, a date or an experiment result
//   resolved the status says RESOLVED with no open check: move the row to the archive

import {PROTECTED} from './scope-block.mjs';

export const MAX_PER_WEEK = 10;
export const MARKER = '<!-- td-scope -->';

const STATUS_WORD =
  /^\*{0,2}(OPEN|PLANNED|IN PROGRESS|REPORTED|RESOLVED|PARTIAL|RE-OPENED|DECIDED)\b/i;

/**
 * The rows of the register: every table row whose first cell is a number.
 * @returns {{id:number, item:string, status:string, text:string}[]}
 */
export function parseRows(md) {
  const out = [];
  for (const line of String(md || '').split('\n')) {
    const m = line.match(/^\|\s*#?(\d+)\s*\|(.+)$/);
    if (!m) continue;
    const cells = m[2].split(' | ').map(c => c.replace(/\|\s*$/, '').trim());
    if (cells.length < 3) continue;
    // The sections do not share one column order: the status is the first
    // cell that starts with a status word.
    const status = cells.find(c => STATUS_WORD.test(c)) || '';
    out.push({
      id: Number(m[1]),
      item: cells[0].replace(/\*\*/g, '').slice(0, 120),
      status: status.replace(/\*\*/g, '').slice(0, 80),
      text: line,
    });
  }
  return out;
}

// The order matters: the first rule that matches gives the reason.
export const WAIT_RULES = [
  {
    reason: 'date',
    re: /review-by \d{4}-\d{2}-\d{2}|re-check by \d{4}|calendar-gated|by \d{4}-\d{2}-\d{2}\*\*/i,
  },
  {
    reason: 'experiment',
    re: /wait for the (test result|30-day count)|field a\/b|experiment runs|runs the field experiment/i,
  },
  {
    reason: 'upstream',
    re: /close the row when (it|#?\d+) merges|closes at the next sync|at the next (upstream )?sync|upgrade-gated|when a fixed .{0,40}version ships|waiting for osman|waits? for (the )?upstream|upstream revisions|pair with #\d+|posted as thebayaan\/Bayaan#\d+|keep waiting/i,
  },
  {
    reason: 'owner',
    re: /owner sprint|user action|must be coordinated|do not post the draft yet|owner decides|owner action \(web/i,
  },
  {
    reason: 'production',
    re: /reaches production|next ios version|production build \d+ or later/i,
  },
];

const DEVICE =
  /pending the device check|device check|on the pixel 3|galaxy a10s|test iphone|tablet emulator|measure it on/i;
/**
 * The worker writes this phrase in a row after its device check ran. Without this rule the
 * row's own record of the check matched DEVICE, and the weekly unblock pass filed the same
 * check again (#1689 → #1878, #1690 → #1879). A row that needs a new check drops the phrase.
 */
const DEVICE_DONE = /no device check waits/i;
const PLAN =
  /fix path|\bfix:|plan:|scoped as|the open parts? (is|are) technical/i;

/** The names of the protected areas that the row's text names (scope-block.mjs). */
export function protectedAreas(text) {
  return PROTECTED.filter(p => p.re.test(String(text || ''))).map(p => p.why);
}

/**
 * The first-pass class of one row.
 * @returns {{cls:1|2|3|'resolved', reason:string, plan:boolean}}
 */
export function classify(row) {
  const text = String(row.text || '');
  const plan = PLAN.test(text);
  if (/^RESOLVED\b(?!\s*\(pending)/i.test(row.status || ''))
    return {cls: 'resolved', reason: 'status RESOLVED', plan};
  const notes = text.split(' | ').slice(2).join(' | '); // after the item cell
  for (const r of WAIT_RULES) {
    if (r.re.test(notes)) return {cls: 3, reason: r.reason, plan};
  }
  if (DEVICE.test(text) && !DEVICE_DONE.test(text))
    return {cls: 2, reason: 'device check', plan};
  return {cls: 1, reason: plan ? 'has a plan' : 'no plan', plan};
}

const REF =
  /(?:TECH_DEBT|TD)\s*(?:rows?\s*)?#?(\d+)((?:\s*(?:,|and|&|\/|\+)\s*#?\d+)*)/gi;

/** The TECH_DEBT ids that a text names ("TECH_DEBT #305", "TD #414 and #415"). */
export function tdIdsIn(text) {
  const ids = new Set();
  for (const m of String(text || '').matchAll(REF)) {
    ids.add(Number(m[1]));
    for (const n of (m[2] || '').matchAll(/\d+/g)) ids.add(Number(n[0]));
  }
  return [...ids];
}

/**
 * TECH_DEBT id → the open `scoped` issues that name it.
 * @param {{number:number, body:string}[]} issues
 * @returns {Map<number, number[]>}
 */
export function scopedIndex(issues) {
  const map = new Map();
  for (const i of issues || []) {
    for (const id of tdIdsIn(i.body)) {
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(i.number);
    }
  }
  return map;
}

const labelNames = i =>
  (i.labels || []).map(l => (typeof l === 'string' ? l : l.name));

/** The next `order:<n>`: one after the highest order label on the issues. */
export function nextOrder(issues) {
  let max = 0;
  for (const i of issues || []) {
    for (const n of labelNames(i)) {
      const m = /^order:(\d+)$/.exec(n);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return max + 1;
}

/**
 * How many issues this lane filed in the 7 days up to `now` (the MARKER in the body). An
 * issue of the daily pickup (PICKUP_MARKER) has its own cap, so it does not count here.
 */
export function filedThisWeek(issues, now = new Date()) {
  const from = now.getTime() - 7 * 24 * 3600 * 1000;
  return (issues || []).filter(
    i =>
      String(i.body || '').includes(MARKER) &&
      !String(i.body || '').includes(PICKUP_MARKER) &&
      new Date(i.createdAt || i.created_at || 0).getTime() >= from,
  ).length;
}

/**
 * One line for each row. Rows that already have a scoped issue are left out unless `all`.
 * @returns {{id, cls, reason, plan, scoped:number[], protected:string[], item}[]}
 */
export function report(md, issues, {all = false} = {}) {
  const idx = scopedIndex(issues);
  const out = [];
  for (const row of parseRows(md)) {
    const scoped = idx.get(row.id) || [];
    if (scoped.length && !all) continue;
    out.push({
      id: row.id,
      ...classify(row),
      scoped,
      protected: protectedAreas(row.text),
      item: row.item,
    });
  }
  return out;
}

/**
 * The refusals of a file request, or [] when it may go. With `pickup` (the daily tech-debt
 * pickup) the cap is techDebtPickup.perDay a day (`picked` = the pickup issues of every
 * state), not MAX_PER_WEEK.
 */
export function fileProblems({
  td,
  check,
  issues,
  now,
  pickup = false,
  picked = [],
  policy = {},
}) {
  const problems = [];
  if (!check.ok)
    problems.push(
      `the Scope block is not valid: ${[
        ...check.missing.map(m => `missing ${m}`),
        ...check.errors,
      ].join('; ')}`,
    );
  if (check.fields?.source && !tdIdsIn(check.fields.source).includes(td))
    problems.push(`Source does not name TECH_DEBT #${td}`);
  const already = scopedIndex(issues).get(td) || [];
  if (already.length)
    problems.push(
      `TECH_DEBT #${td} already has the scoped issue #${already[0]}`,
    );
  if (pickup) {
    const perDay = tdPickupRules(policy).perDay;
    const today = pickedToday(picked, policy, now || new Date());
    if (today >= perDay)
      problems.push(
        `the daily pickup filed ${today} rows today (techDebtPickup.perDay ${perDay})`,
      );
    return problems;
  }
  const n = filedThisWeek(issues, now);
  if (n >= MAX_PER_WEEK)
    problems.push(`the lane filed ${n} issues in 7 days (cap ${MAX_PER_WEEK})`);
  return problems;
}

// ---------------------------------------------------------------------------
// The daily tech-debt pickup (owner, 2026-12-12, "go 4"). The trains of 2026-12-11 had room
// (decision B: no count cap), but only 4 change sets were ready: no lane made tech-debt fix
// PRs. So the scoped worker also takes up to `techDebtPickup.perDay` rows a day, AFTER the
// bug it takes, and only when the run has time left. A row it takes must be L3-safe (no
// native code, no dependency change), so its PR takes `Lane: session` and merges on green.

export const PICKUP_MARKER = '<!-- td-pickup -->';

export const DEFAULT_TD_PICKUP = {
  perDay: 2,
  minMinutesLeft: 120,
  label: 'td-pickup',
  statuses: ['OPEN', 'IN PROGRESS'],
  holdLabels: [
    'remediation-drafted',
    'work-order',
    'needs-decision',
    'blocked',
    'deferred',
  ],
};

/** The pickup settings: the policy block over the defaults. */
export function tdPickupRules(policy = {}) {
  return {...DEFAULT_TD_PICKUP, ...(policy.techDebtPickup || {})};
}

// A row that one of these names is not L3-safe or needs somebody else. The first match
// gives the reason. The worker reads the row and the code again before it files the issue.
export const PICKUP_SKIP_RULES = [
  {
    why: 'native code (not L3-safe)',
    re: /\.(swift|kt|java|mm?|h|podspec)\b|(^|[\s`(])(ios|android|plugins)\/|modules\/[\w-]+\/(ios|android)|\bnative\b|\b(swift|kotlin|objective-c)\b|xcode|gradle|TASK_VM_INFO/i,
  },
  {
    why: 'a dependency change (not L3-safe)',
    re: /package(-lock)?\.json|yarn\.lock|Podfile|\bpatches\/|patch-package|\bnpm (i|install)\b|\b(upgrade|bump)\b|dependency|new version of/i,
  },
  {
    why: 'upstream owns it',
    re: /\bREPORTED\b|thebayaan\/Bayaan#?\d*|\bupstream (it|PR|RFC|seam|goodwill|post)|goodwill PR|\bXF-(\d+|NNN)\b|\bRFC-\d+|at a sync|inherited[- ]verbatim/i,
  },
  {
    why: 'it needs an owner go',
    re: /\bowner (go|decision|decides|sprint|action|approval)|needs-decision|\bdecide (on|the|whether)\b|the owner must|consent screen|\bgo (prod|public-beta)\b/i,
  },
  {
    why: 'it writes external state',
    re: /\bR2\b|ops console|TestFlight|Play Console|App Store Connect|store console|Cloudflare|\bDNS\b|PostHog (project|setting|plan)|Sentry (setting|alert|plan)|\bsecret\b/i,
  },
  {
    why: 'a fix is already in a PR',
    re: /FIX (DRAFTED|IN (AUTO-SPRINT|PR))|fix drafted in PR/i,
  },
];

/**
 * The rows the daily pickup may take, in rank order: IN PROGRESS first, then a row with a
 * plan, then the register order. A row must have a status in `statuses` (no status word =
 * OPEN), be class 1 (nothing
 * waits; classify()), have no open scoped issue, name no protected area, and match no
 * PICKUP_SKIP_RULES rule.
 * @returns {{take:{id,item,status,plan}[], skip:{id,why}[]}}
 */
export function pickupCandidates(md, issues, policy = {}) {
  const cfg = tdPickupRules(policy);
  const statusRe = new RegExp(
    `^(${cfg.statuses.map(s => s.replace(/\s+/g, '\\s+')).join('|')})\\b`,
    'i',
  );
  const idx = scopedIndex(issues);
  const take = [];
  const skip = [];
  parseRows(md).forEach((row, pos) => {
    const no = why => skip.push({id: row.id, why});
    // The register holds only rows that are not resolved (its header), and some sections
    // have no status column: a row with no status word counts as OPEN.
    const status = row.status || 'OPEN';
    if (!statusRe.test(status))
      return no(
        `status "${
          row.status.slice(0, 20) || 'none'
        }" is not ${cfg.statuses.join(' or ')}`,
      );
    const c = classify(row);
    if (c.cls !== 1) return no(`class ${c.cls} (${c.reason}): it waits`);
    const scoped = idx.get(row.id) || [];
    if (scoped.length) return no(`it has the scoped issue #${scoped[0]}`);
    const prot = protectedAreas(row.text);
    if (prot.length) return no(`protected: ${prot.join('; ')}`);
    const rule = PICKUP_SKIP_RULES.find(r => r.re.test(row.text));
    if (rule) return no(rule.why);
    take.push({
      id: row.id,
      item: row.item,
      status,
      plan: c.plan,
      inProgress: /^IN\s+PROGRESS\b/i.test(status),
      pos,
    });
  });
  take.sort(
    (a, b) =>
      Number(b.inProgress) - Number(a.inProgress) ||
      Number(b.plan) - Number(a.plan) ||
      a.pos - b.pos,
  );
  return {take, skip};
}

/** YYYY-MM-DD of a time in Los Angeles (the day of the pipeline). */
export function laDay(t = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(t));
}

/** How many rows the pickup filed on the Los Angeles day of `now` (label or marker). */
export function pickedToday(issues, policy = {}, now = new Date()) {
  const cfg = tdPickupRules(policy);
  const day = laDay(now);
  return (issues || []).filter(i => {
    const marked =
      labelNames(i).includes(cfg.label) ||
      String(i.body || '').includes(PICKUP_MARKER);
    const t = i.createdAt || i.created_at;
    return marked && t && laDay(t) === day;
  }).length;
}

/**
 * The decision of one run: which rows to take now, or none and why.
 *   candidates  pickupCandidates().take
 *   pendingBugs the bug items a worker would take ([{number}]): they go first
 *   bugTaken    this run already took (or finished) its bug bundle
 *   minutesLeft the minutes the run has left (null = not given)
 *   takenToday  pickedToday()
 * @returns {{take:object[], why:string}}
 */
export function pickupPlan({
  candidates = [],
  pendingBugs = [],
  bugTaken = false,
  minutesLeft = null,
  takenToday = 0,
  policy = {},
} = {}) {
  const cfg = tdPickupRules(policy);
  const room = Math.max(0, Number(cfg.perDay) - Number(takenToday || 0));
  const none = why => ({take: [], why});
  if (!room)
    return none(
      `the day's ${cfg.perDay} rows are taken (${takenToday} filed today)`,
    );
  if (
    minutesLeft === null ||
    minutesLeft === undefined ||
    Number.isNaN(Number(minutesLeft))
  )
    return none('the run time is not known: give --minutes-left=<n>');
  if (Number(minutesLeft) < Number(cfg.minMinutesLeft))
    return none(
      `the run has ${minutesLeft} min left; a pickup needs ${cfg.minMinutesLeft} (techDebtPickup.minMinutesLeft)`,
    );
  if (pendingBugs.length && !bugTaken)
    return none(
      `bugs go first: take ${pendingBugs
        .slice(0, 3)
        .map(b => `#${b.number}`)
        .join(', ')} (then run again with --bug-taken)`,
    );
  if (!candidates.length) return none('no TECH_DEBT row is L3-safe and ready');
  const take = candidates.slice(0, room);
  return {
    take,
    why: `${take.length} of ${room} row(s) for today${
      pendingBugs.length ? ', after the bug of this run' : ''
    }`,
  };
}
