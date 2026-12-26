// @ai
//
// scripts/lib/unblock-pass.mjs — the pure rules of the weekly unblock pass (owner,
// 2026-12-12, "D4 A"; proposal https://claude.ai/artifact/LnEWkVHLS3J3LzUu5UkaCs).
// ---------------------------------------------------------------------------------------
// The goal is a backlog of zero: bugs, TECH_DEBT.md rows and enhancements. On 2026-12-12
// only 3 of 69 open TECH_DEBT rows could start. The others waited for upstream, the owner,
// a device check, production, a date or native code, and nobody looked at the waits.
//
// Once a week, scripts/unblock-pass.mjs reads every waiting item and groups it by what it
// waits for. For each wait that an agent can clear, it acts or files work:
//   - a device check     → a `scoped` issue in the bundle of that device, for the next worker;
//   - a stale wait       → a `scoped` re-check issue (a TECH_DEBT row: the Bayaan PRs merged,
//                          the date passed, production carries the build, the status says
//                          RESOLVED), a run of scripts/prod-close.mjs (an issue whose
//                          fixed-in build production may carry), or a comment on the issue;
//   - a ready row        → nothing: the daily tech-debt pickup takes it (td-scope.mjs).
// It never closes an item itself. prod-close.mjs closes only when its own rules are certain.
// Every owner wait goes into ONE owner-queue `decision` item a week (key OWNER_KEY), as a
// numbered list with one-line choices, so that the owner answers all of them in one reply.
//
// No I/O here. scripts/__tests__/unblock-pass.test.mjs covers the rules.

import {
  PICKUP_SKIP_RULES,
  classify,
  parseRows,
  protectedAreas,
  scopedIndex,
} from './td-scope.mjs';
import {checkScope} from './scope-block.mjs';

export const MARKER = '<!-- unblock-pass v1 -->';

export const DEFAULT_UNBLOCK = {
  ownerKey: 'weekly-unblock',
  maxRechecksPerRun: 4,
  maxDeviceChecksPerRun: 2,
  maxCommentsPerRun: 5,
  recheckBundle: 'unblock-recheck',
  deviceBundles: {android: 'device-android', ios: 'device-ios'},
  issueLabels: ['bug', 'scoped', 'enhancement'],
};

/** The settings: the policy block over the defaults. */
export function unblockRules(policy = {}) {
  const p = policy.unblockPass || {};
  return {
    ...DEFAULT_UNBLOCK,
    ...p,
    deviceBundles: {
      ...DEFAULT_UNBLOCK.deviceBundles,
      ...(p.deviceBundles || {}),
    },
  };
}

/** The groups of a wait, in report order. */
export const WAIT_GROUPS = [
  'upstream',
  'owner',
  'device',
  'production',
  'date',
  'native',
  'other',
];
/** The groups of an item that does not wait (the totals add up with them). */
export const FLOW_GROUPS = [
  'ready',
  'scoped',
  'in-progress',
  'fix-in-pr',
  'triage',
];

export const GROUP_TEXT = {
  upstream: 'upstream (a Bayaan PR, an RFC, Osman)',
  owner: 'the owner (a decision or a go)',
  device: 'a device check',
  production: 'production (a build)',
  date: 'a date',
  native: 'native code or a dependency change',
  other: 'other',
  ready: 'ready: a worker or the fix loop takes it',
  scoped: 'scoped: the scoped worker takes it',
  'in-progress': 'in progress: a work order holds it',
  'fix-in-pr': 'a fix waits in a PR',
  triage: 'triage: it waits for evidence',
};

const DEVICES = [
  {
    re: /galaxy a10s|\ba10s\b|SM-A107F/i,
    name: 'Galaxy A10s',
    platform: 'android',
  },
  {re: /pixel 3/i, name: 'Pixel 3', platform: 'android'},
  {re: /tablet emulator/i, name: 'tablet emulator', platform: 'android'},
  {re: /\bipad\b/i, name: 'iPad', platform: 'ios'},
  {re: /test iphone|iphone 1\d( pro)?/i, name: 'test iPhone', platform: 'ios'},
];

/** The devices that a text names, once each, in the DEVICES order. */
export function devicesIn(text) {
  return DEVICES.filter(d => d.re.test(String(text || ''))).map(d => ({
    name: d.name,
    platform: d.platform,
  }));
}

/** The thebayaan/Bayaan PR or issue numbers that a text names. */
export function bayaanRefs(text) {
  const out = new Set();
  const re = /(?:thebayaan\/Bayaan#|Bayaan (?:PR )?#)(\d+)/gi;
  for (const m of String(text || '').matchAll(re)) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b);
}

/** The RFC ids that a text names (`RFC-028`). */
export function rfcRefs(text) {
  return [...new Set(String(text || '').match(/\bRFC-\d+/g) || [])];
}

/** The wait dates of a text (review-by, re-check by, by YYYY-MM-DD), sorted. */
export function waitDates(text) {
  const out = new Set();
  const re =
    /(?:review-by|re-check by|recheck by|\bby)\s+(\d{4}-\d{2}-\d{2})/gi;
  for (const m of String(text || '').matchAll(re)) out.add(m[1]);
  return [...out].sort();
}

/** The build that a production wait names (`production build 5503 or later`), or null. */
export function productionBuildIn(text) {
  const m =
    /production build (\d{4,})/i.exec(String(text || '')) ||
    /build (\d{4,})[^|]{0,60}reaches production/i.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

/** The platform that a text names: android, ios, or null for both or none. */
export function platformIn(text) {
  const t = String(text || '');
  const a = /\bandroid\b/i.test(t);
  const i = /\bios\b|\biphone\b|\bipad\b/i.test(t);
  return a && !i ? 'android' : i && !a ? 'ios' : null;
}

const labelNames = i =>
  (i.labels || []).map(l => String((l && l.name) || l || ''));

const short = (s, n = 90) => {
  const t = String(s || '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * One TECH_DEBT row → {source:'td', id, ref, item, group, detail, plus the facts that the
 * stale checks read}. `scoped` = the open scoped issues that name the row.
 */
export function classifyRow(row, {scoped = []} = {}) {
  const c = classify(row);
  const text = String(row.text || '');
  const base = {
    source: 'td',
    id: row.id,
    ref: `TECH_DEBT #${row.id}`,
    item: short(row.item),
    status: row.status || 'OPEN',
    cls: c.cls,
    reason: c.reason,
    devices: devicesIn(text),
    bayaan: bayaanRefs(text),
    rfcs: rfcRefs(text),
    dates: waitDates(text),
    productionBuild: productionBuildIn(text),
    platform: platformIn(text),
    scoped,
  };
  const out = (group, detail) => ({...base, group, detail});
  if (c.cls === 'resolved')
    return out(
      'other',
      'the status says RESOLVED: move the row to the archive',
    );
  if (scoped.length)
    return out('scoped', `scoped issue ${scoped.map(n => `#${n}`).join(', ')}`);
  if (c.cls === 3) {
    if (c.reason === 'upstream') {
      const refs = [
        ...base.bayaan.map(n => `Bayaan #${n}`),
        ...base.rfcs,
        ...(/osman/i.test(text) ? ['Osman'] : []),
      ];
      return out(
        'upstream',
        refs.length ? refs.join(', ') : 'an upstream release or sync',
      );
    }
    if (c.reason === 'owner') return out('owner', 'the owner decides or acts');
    if (c.reason === 'production')
      return out(
        'production',
        base.productionBuild
          ? `production build ${base.productionBuild} or later`
          : 'the next production build',
      );
    if (c.reason === 'date')
      return out('date', base.dates.length ? base.dates.join(', ') : 'a date');
    return out('other', `${c.reason}: it waits for a result`);
  }
  if (c.cls === 2) {
    const d = base.devices.length
      ? base.devices.map(x => x.name).join(', ')
      : 'a device (the row names none)';
    return out('device', d);
  }
  // Class 1: nothing waits in the row's words. The pickup rules say who can start it.
  const prot = protectedAreas(text);
  if (prot.length) return out('owner', `an owner go: ${prot.join('; ')}`);
  const rule = PICKUP_SKIP_RULES.find(r => r.re.test(text));
  if (rule) {
    if (/native|dependency/.test(rule.why)) return out('native', rule.why);
    if (/upstream/.test(rule.why))
      return out(
        'upstream',
        base.bayaan.length
          ? base.bayaan.map(n => `Bayaan #${n}`).join(', ')
          : 'upstream owns it',
      );
    if (/owner go/.test(rule.why)) return out('owner', rule.why);
    if (/external state/.test(rule.why))
      return out('owner', `an owner go: ${rule.why}`);
    if (/already in a PR/.test(rule.why)) return out('fix-in-pr', rule.why);
  }
  return out('ready', c.plan ? 'it has a plan' : 'it needs a plan');
}

/** The open PRs and merged PRs (into qariah-main) whose body or title links issue n. */
function prsLinking(n, prs = []) {
  const re = new RegExp(
    `(?:^\\s*Work order:\\s*#${n}\\b)|\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s*:?\\s*#${n}\\b`,
    'im',
  );
  return (prs || []).filter(p => re.test(String(p.body || '')));
}

/**
 * One open issue → {source:'issue', id, ref, item, group, detail}. `kind` is the label that
 * listed it (bug, scoped, enhancement). `prs` = merged PRs into qariah-main {number, body,
 * mergedAt}.
 */
export function classifyIssue(issue, {kind = 'bug', prs = []} = {}) {
  const names = labelNames(issue);
  const has = l => names.includes(l);
  const text = `${issue.title || ''}\n${issue.body || ''}`;
  const reopenedAt = Date.parse(issue.closedAt || issue.closed_at || '');
  const reopened =
    String(issue.state || 'open').toLowerCase() === 'open' &&
    Number.isFinite(reopenedAt);
  const fixed = names.find(l => /^fixed-in:\d+$/.test(l));
  const plat =
    has('android') && !has('ios')
      ? 'android'
      : has('ios') && !has('android')
      ? 'ios'
      : null;
  const base = {
    source: 'issue',
    kind,
    id: issue.number,
    ref: `#${issue.number}`,
    item: short(issue.title),
    labels: names,
    platform: plat,
    bayaan: bayaanRefs(text),
    fixedIn: fixed && !reopened ? Number(fixed.slice(9)) : null,
    linkedBy: [],
  };
  const out = (group, detail, extra = {}) => ({
    ...base,
    ...extra,
    group,
    detail,
  });
  if (has('work-order')) return out('in-progress', 'a work order holds it');
  if (base.fixedIn)
    return out(
      'production',
      `fixed in build ${base.fixedIn}${
        plat ? ` (${plat})` : ''
      }: it waits for production`,
    );
  if (has('needs-decision')) return out('owner', 'the label needs-decision');
  if (has('upstream'))
    return out(
      'upstream',
      base.bayaan.length
        ? base.bayaan.map(n => `Bayaan #${n}`).join(', ')
        : 'the label upstream',
    );
  const merged = reopened
    ? prsLinking(issue.number, prs).filter(
        p => Date.parse(p.mergedAt || '') > reopenedAt,
      )
    : prsLinking(issue.number, prs);
  if (merged.length)
    return out(
      'other',
      `PR ${merged
        .map(p => `#${p.number}`)
        .join(', ')} that links it merged; no close rule ended it`,
      {linkedBy: merged.map(p => p.number)},
    );
  if (has('deferred')) return out('other', 'the label deferred');
  if (has('remediation-drafted'))
    return out('fix-in-pr', 'a draft fix PR waits');
  if (kind === 'scoped') {
    const dev = names.find(l => /^bundle:device-/.test(l));
    if (dev)
      return out('device', `${dev.slice(7)} (the scoped worker runs it)`);
    return out('scoped', 'the scoped worker takes it');
  }
  if (kind === 'enhancement') {
    if (has('brief:approved')) return out('ready', 'the brief is approved');
    return out(
      'owner',
      'an enhancement with no approved brief (the Scoper asks)',
    );
  }
  if (has('loop-actionable')) return out('ready', 'the fix loop takes it');
  return out('triage', 'no Evidence block yet (the triage investigates)');
}

/**
 * The stale check of one entry → {stale:true, why, action} or {stale:false}.
 * facts:
 *   today:      'YYYY-MM-DD'
 *   bayaan:     {[n]: {state:'open'|'closed', merged:boolean}}  (unread = not in the map)
 *   production: {android: number|null, ios: number|null}
 * action: 'recheck' (file a scoped re-check issue), 'prod-close' (run prod-close.mjs),
 * 'comment' (a comment on the issue). Never a close.
 */
export function staleCheck(e, facts = {}) {
  const no = {stale: false};
  const prod = facts.production || {};
  // With no platform, the higher production build: the result is a re-check or a run of
  // prod-close.mjs, and prod-close checks the release line and the platform itself.
  const prodFor = p =>
    p
      ? prod[p] ?? null
      : Math.max(...['android', 'ios'].map(k => prod[k] ?? -Infinity));
  if (e.source === 'td') {
    if (e.cls === 'resolved')
      return {stale: true, why: 'the status says RESOLVED', action: 'recheck'};
    if (e.group === 'date' && e.dates.length && facts.today) {
      const last = e.dates[e.dates.length - 1];
      if (last <= facts.today)
        return {stale: true, why: `the date ${last} passed`, action: 'recheck'};
    }
    if (e.group === 'upstream' && e.bayaan.length) {
      const read = e.bayaan.map(n => (facts.bayaan || {})[n]);
      if (read.every(Boolean) && read.every(r => r.state === 'closed')) {
        const merged = e.bayaan.filter((n, i) => read[i].merged);
        return {
          stale: true,
          why: `every Bayaan PR that the row names is closed (${e.bayaan
            .map((n, i) => `#${n} ${read[i].merged ? 'merged' : 'closed'}`)
            .join(', ')})${merged.length ? '' : ', none merged'}`,
          action: 'recheck',
        };
      }
    }
    if (e.group === 'production' && e.productionBuild) {
      const p = prodFor(e.platform);
      if (Number.isFinite(p) && p >= e.productionBuild)
        return {
          stale: true,
          why: `production${
            e.platform ? ` (${e.platform})` : ''
          } is at build ${p}, at or above ${e.productionBuild}`,
          action: 'recheck',
        };
    }
    return no;
  }
  if (e.group === 'production' && e.fixedIn) {
    const p = prodFor(e.platform);
    if (Number.isFinite(p) && p >= e.fixedIn)
      return {
        stale: true,
        why: `production${
          e.platform ? ` (${e.platform})` : ''
        } is at build ${p}, at or above fixed-in:${e.fixedIn}`,
        action: 'prod-close',
      };
    return no;
  }
  if (e.linkedBy && e.linkedBy.length)
    return {
      stale: true,
      why: `merged PR ${e.linkedBy.map(n => `#${n}`).join(', ')} links it`,
      action: 'comment',
    };
  if (e.group === 'upstream' && e.bayaan.length) {
    const read = e.bayaan.map(n => (facts.bayaan || {})[n]);
    if (read.every(Boolean) && read.every(r => r.merged))
      return {
        stale: true,
        why: `every Bayaan PR that it names merged (${e.bayaan
          .map(n => `#${n}`)
          .join(', ')})`,
        action: 'comment',
      };
  }
  return no;
}

/** The Scope body of a device-check issue for a TECH_DEBT row (valid for checkScope). */
export function deviceScopeBody(e, device) {
  return [
    `**Why.** TECH_DEBT #${e.id} waits only for a device check on the ${device.name}. The weekly unblock pass (owner, 2026-12-12, D4 A) schedules it for the next worker.`,
    '',
    `Row: ${e.item}`,
    '',
    '### Scope',
    `- Source: TECH_DEBT #${e.id}`,
    '- Kind: tech-debt',
    `- Goal: TECH_DEBT #${e.id} has a recorded device result, and the row is closed or has a fix plan.`,
    `- Change: 1. Read the row. 2. Run the check that the row names on a release build of the daily train on the ${device.name}. 3. Write the result and the build in the row. 4. Move the row to the archive when the check passes, or write the fix plan when it fails.`,
    '- Files: TECH_DEBT.md, TECH_DEBT_ARCHIVE.md',
    `- Acceptance: the row of TECH_DEBT #${e.id} names the build, the device and PASS or FAIL.`,
    `- Test: device ${device.name}: the check that the row names`,
    '- Size: S',
    '- Risk: low',
    `- Platform: ${device.platform}`,
    '',
    MARKER,
  ].join('\n');
}

/** The Scope body of a re-check issue for a TECH_DEBT row whose wait is stale. */
export function recheckScopeBody(e, why) {
  return [
    `**Why.** The wait of TECH_DEBT #${e.id} looks over: ${why}. The weekly unblock pass (owner, 2026-12-12, D4 A) files a re-check for the next worker. It does not close the row.`,
    '',
    `Row: ${e.item}`,
    '',
    '### Scope',
    `- Source: TECH_DEBT #${e.id}`,
    '- Kind: tech-debt',
    `- Goal: the row of TECH_DEBT #${e.id} says what it waits for now, or it is in the archive.`,
    `- Change: 1. Read the row and the evidence (${short(
      why,
      120,
    )}). 2. When the work is done, move the row to TECH_DEBT_ARCHIVE.md with the evidence. 3. When work is left, write the next step and its wait in the row.`,
    '- Files: TECH_DEBT.md, TECH_DEBT_ARCHIVE.md',
    `- Acceptance: TECH_DEBT #${e.id} is in the archive, or its row names a new wait with a date.`,
    '- Test: none: a records change',
    '- Size: S',
    '- Risk: low',
    '- Platform: none',
    '',
    MARKER,
  ].join('\n');
}

/** The comment for an issue whose wait looks over (the pass never closes it). */
export function staleComment(e, why) {
  return [
    MARKER,
    `**Weekly unblock pass:** the wait of this issue looks over: ${why}.`,
    '',
    'No close rule is certain here, so the pass does not close it. When the work is done, end it with a close note, or reopen the work. The close rules are in `docs/operations/graph-v2.md` ("Close when done").',
  ].join('\n');
}

/**
 * The actions of one run, in order, with the caps. entries = classified items.
 * → {files: [{type, td, title, bundle, body, why}], prodClose: [entry], comments: [{issue, body}],
 *    skipped: [{ref, why}]}
 */
export function planActions(entries, facts = {}, policy = {}) {
  const cfg = unblockRules(policy);
  const files = [];
  const prodClose = [];
  const comments = [];
  const skipped = [];
  const count = {recheck: 0, device: 0};
  const cap = {
    recheck: cfg.maxRechecksPerRun,
    device: cfg.maxDeviceChecksPerRun,
  };
  const fileOne = f => {
    if (count[f.type] >= cap[f.type])
      return skipped.push({
        ref: `TECH_DEBT #${f.td}`,
        why: `the cap of ${cap[f.type]} ${f.type} issues a run`,
      });
    const check = checkScope(f.body);
    if (!check.ok)
      return skipped.push({
        ref: `TECH_DEBT #${f.td}`,
        why: `the generated Scope block is not valid: ${[
          ...check.missing,
          ...check.errors,
        ].join('; ')}`,
      });
    count[f.type] += 1;
    files.push(f);
  };
  // Stale waits first (they clear an item), then the device checks.
  const stale = entries.map(e => ({e, s: staleCheck(e, facts)}));
  const ordered = [
    ...stale.filter(x => x.s.stale),
    ...stale.filter(x => !x.s.stale),
  ];
  for (const {e, s} of ordered) {
    if (s.stale) {
      if (s.action === 'recheck')
        fileOne({
          type: 'recheck',
          td: e.id,
          title: `Re-check TECH_DEBT #${e.id}: the wait looks over`,
          bundle: cfg.recheckBundle,
          body: recheckScopeBody(e, s.why),
          why: s.why,
        });
      else if (s.action === 'prod-close') prodClose.push({...e, why: s.why});
      else if (s.action === 'comment') {
        if (comments.length >= cfg.maxCommentsPerRun)
          skipped.push({
            ref: e.ref,
            why: `the cap of ${cfg.maxCommentsPerRun} comments a run`,
          });
        else
          comments.push({
            issue: e.id,
            ref: e.ref,
            why: s.why,
            body: staleComment(e, s.why),
          });
      }
      continue;
    }
    if (e.source === 'td' && e.group === 'device') {
      const d = e.devices[0];
      if (!d) {
        skipped.push({
          ref: e.ref,
          why: 'the row names no device: a person reads it',
        });
        continue;
      }
      fileOne({
        type: 'device',
        td: e.id,
        title: `Device check of TECH_DEBT #${e.id} on the ${d.name}`,
        bundle: cfg.deviceBundles[d.platform] || `device-${d.platform}`,
        body: deviceScopeBody(e, d),
        why: `a device check on the ${d.name}`,
      });
    }
  }
  return {files, prodClose, comments, skipped};
}

/** Group the entries → {[group]: entry[]}, every group present. */
export function groupEntries(entries) {
  const out = {};
  for (const g of [...WAIT_GROUPS, ...FLOW_GROUPS]) out[g] = [];
  for (const e of entries) (out[e.group] || (out[e.group] = [])).push(e);
  return out;
}

/** The text summary: one line for each group with its count and its items. */
export function summaryLines(groups, {items = true} = {}) {
  const L = [];
  const waits = WAIT_GROUPS.reduce((n, g) => n + groups[g].length, 0);
  const flow = FLOW_GROUPS.reduce((n, g) => n + groups[g].length, 0);
  L.push(`UNBLOCK: ${waits + flow} items — ${waits} wait, ${flow} do not wait`);
  for (const g of [...WAIT_GROUPS, ...FLOW_GROUPS]) {
    const list = groups[g];
    L.push(`${g}: ${list.length} — ${GROUP_TEXT[g]}`);
    if (items)
      for (const e of list) L.push(`  ${e.ref} — ${e.detail} — ${e.item}`);
  }
  return L;
}

/** The owner waits of a run, in order: TECH_DEBT rows first, then issues. */
export function ownerWaits(groups) {
  return [...groups.owner].sort(
    (a, b) =>
      (a.source === 'td' ? 0 : 1) - (b.source === 'td' ? 0 : 1) || a.id - b.id,
  );
}

/** ISO week Monday (YYYY-MM-DD) of a date. */
export function weekOf(t = new Date()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export const OWNER_REPLY = [
  'One letter for each number, in one reply. For example: `1A 2B 3C`.',
  '',
  '- **A** — go: an agent does it now (a work order; an L item first gets a proposal).',
  '- **B** — wait: keep the wait; the next pass asks again.',
  '- **C** — drop: move the row to the archive, or close the issue, with your reply as the reason.',
].join('\n');

/**
 * The owner-queue item of a run, or null when there is no owner wait.
 * → {key, title, body, reply}
 */
export function ownerItem(waits, {week, policy = {}} = {}) {
  if (!waits.length) return null;
  const cfg = unblockRules(policy);
  const lines = waits.map(
    (e, i) =>
      `${i + 1}. **${e.ref}** — ${e.item} _(waits: ${
        e.detail
      })_ — A go / B wait / C drop`,
  );
  return {
    key: cfg.ownerKey,
    title: `Weekly unblock: ${waits.length} owner wait${
      waits.length === 1 ? '' : 's'
    } (week of ${week})`,
    body: [
      MARKER,
      `The weekly unblock pass (owner, 2026-12-12, D4 A) found ${
        waits.length
      } backlog item${waits.length === 1 ? '' : 's'} that wait${
        waits.length === 1 ? 's' : ''
      } only for you. Answer all of them in one reply.`,
      '',
      ...lines,
      '',
      'The Steward applies the reply. This item holds every owner wait of the week; the next pass updates it, and does not file a second item.',
    ].join('\n'),
    reply: OWNER_REPLY,
  };
}

/** Every entry of a run: the TECH_DEBT rows and the issues (of the labels, once each). */
export function collectEntries({md = '', issuesByLabel = {}, prs = []} = {}) {
  const scoped = issuesByLabel.scoped || [];
  const idx = scopedIndex(scoped);
  const entries = parseRows(md).map(r =>
    classifyRow(r, {scoped: idx.get(r.id) || []}),
  );
  const seen = new Set();
  for (const kind of Object.keys(issuesByLabel)) {
    for (const i of issuesByLabel[kind] || []) {
      if (seen.has(i.number)) continue;
      seen.add(i.number);
      entries.push(classifyIssue(i, {kind, prs}));
    }
  }
  return entries;
}
