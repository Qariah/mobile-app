#!/usr/bin/env node
// @ai
//
// scripts/work-priority.mjs — the order in which a picker takes work (decision A, owner
// 2026-12-10, "A B C"; plan https://claude.ai/artifact/945ScPN7Nn1tR9aNTSab31).
// The rules are in scripts/lib/work-priority.mjs and `workPriority` of the policy.
//
//   node scripts/work-priority.mjs scoped [--json]    the scoped bundles, in the order a
//                                                     worker takes them (scopedPickup)
//   node scripts/work-priority.mjs pickup [--json]    the evidence pickups (label
//                                                     loop-actionable), in order (pickup)
//   node scripts/work-priority.mjs check --issue=<n>  exit 0 = a picker may take #n,
//                                                     3 = it must skip #n (the line says why)
//   node scripts/work-priority.mjs techdebt --minutes-left=<n> [--bug-taken] [--json]
//       The daily tech-debt pickup (owner, 2026-12-12, "go 4"; `techDebtPickup` of the
//       policy): up to `perDay` L3-safe TECH_DEBT rows a day, IN PROGRESS rows first. It
//       takes none while a bug waits and this run took no bug yet (--bug-taken), and none
//       when the run has less than `minMinutesLeft` left. Rules: scripts/lib/td-scope.mjs.
//
// Each list leaves out an issue with a `fixed-in:*` label and an issue that a PR merged into
// qariah-main links (`Work order: #n`, Closes, Fixes, Resolves). The worker loop (owner,
// 2026-12-12, D1 A) added three skips: a label of `techDebtPickup.holdLabels`
// (remediation-drafted, work-order, needs-decision, blocked, deferred), an open PR that links
// the issue (Refs too), and a Scope "Start after PR #N" line whose PR is open. Read-only.
// Exit: 0 done, 1 a GitHub error, 2 usage, 3 (check) skip.

import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {readFileSync} from 'node:fs';
import {
  pickedToday,
  pickupCandidates,
  pickupPlan,
  tdPickupRules,
} from './lib/td-scope.mjs';
import {
  WORK_CLASS_NAMES,
  orderBundles,
  orderWork,
  pickable,
  workClass,
} from './lib/work-priority.mjs';

const REPO = 'omar-zarka/qariah-v2';
const gh = args => JSON.parse(execFileSync('gh', args, {encoding: 'utf8'}));

function openIssues(label) {
  return gh([
    'issue',
    'list',
    '-R',
    REPO,
    '--state',
    'open',
    '--label',
    label,
    '--limit',
    '300',
    '--json',
    'number,title,labels,state,closedAt,body',
  ]);
}

/** The open PRs (any base): a PR that links an issue, or that a Scope "Start after" line names. @ai */
export function openPrs() {
  return gh([
    'pr',
    'list',
    '-R',
    REPO,
    '--state',
    'open',
    '--limit',
    '300',
    '--json',
    'number,body,headRefName',
  ]);
}

/**
 * The extra skip rules of a picker (the worker loop, owner 2026-12-12): the open PRs and
 * the hold labels of `techDebtPickup.holdLabels`. @ai
 */
export function pickerHolds(policy = {}, open = openPrs()) {
  return {openPrs: open, holdLabels: tdPickupRules(policy).holdLabels || []};
}

/** The PRs merged into qariah-main, newest first (the last 300). */
export function mergedPrs() {
  return gh([
    'pr',
    'list',
    '-R',
    REPO,
    '--state',
    'merged',
    '--base',
    'qariah-main',
    '--limit',
    '300',
    '--json',
    'number,body,baseRefName,mergedAt',
  ]);
}

/**
 * The bug items a worker would take before the tech-debt pickup: the scoped bundles of
 * class 1 or 2, and the evidence pickups of class 1 or 2 that nobody works yet (no label
 * of techDebtPickup.holdLabels).
 */
export function pendingBugs({
  scoped = [],
  actionable = [],
  merged = [],
  policy = {},
  open = null,
}) {
  const hold = new Set(tdPickupRules(policy).holdLabels || []);
  const labelsOf = i => (i.labels || []).map(l => l.name || l);
  const bugs = [];
  const extra = open ? {openPrs: open} : {};
  for (const b of orderBundles(scoped, policy, {mergedPrs: merged, ...extra}))
    if (b.cls <= 2)
      bugs.push(...b.issues.map(i => ({number: i.number, cls: b.cls})));
  for (const i of orderWork(actionable, {policy, mergedPrs: merged, ...extra})
    .take) {
    const c = workClass(i, policy).cls;
    if (c <= 2 && !labelsOf(i).some(l => hold.has(l)))
      bugs.push({number: i.number, cls: c});
  }
  return bugs;
}

/**
 * The tech-debt pickup plan (`techdebt`): {plan, candidates, bugs, skip}. @ai
 */
export function techDebtPlan(
  policy,
  {minutesLeft = null, bugTaken = false, open = null} = {},
) {
  const cfg = tdPickupRules(policy);
  const listJson = args => gh(['issue', 'list', '-R', REPO, ...args]);
  const scoped = listJson([
    '--state',
    'open',
    '--label',
    policy.scopedPickup?.label || 'scoped',
    '--limit',
    '300',
    '--json',
    'number,title,labels,state,closedAt,body',
  ]);
  const actionable = openIssues('loop-actionable');
  const picked = listJson([
    '--state',
    'all',
    '--label',
    cfg.label,
    '--limit',
    '50',
    '--json',
    'number,labels,createdAt,body',
  ]);
  const merged = mergedPrs();
  const md = readFileSync(new URL('../TECH_DEBT.md', import.meta.url), 'utf8');
  const {take: candidates, skip} = pickupCandidates(md, scoped, policy);
  const bugs = pendingBugs({scoped, actionable, merged, policy, open});
  const plan = pickupPlan({
    candidates,
    pendingBugs: bugs,
    bugTaken,
    minutesLeft,
    takenToday: pickedToday(picked, policy),
    policy,
  });
  return {plan, candidates, bugs, skip};
}

function techDebt(argv, policy, json) {
  const flag = name =>
    (argv.find(a => a.startsWith(`--${name}=`)) || '').split('=')[1];
  const minutes = flag('minutes-left');
  const minutesLeft = minutes === undefined ? null : Number(minutes);
  const {plan, candidates, bugs, skip} = techDebtPlan(policy, {
    minutesLeft,
    bugTaken: argv.includes('--bug-taken'),
    open: openPrs(),
  });
  if (json) {
    console.log(
      JSON.stringify({...plan, candidates, pendingBugs: bugs, skip}, null, 2),
    );
    return 0;
  }
  for (const r of plan.take)
    console.log(
      `TAKE TECH_DEBT #${r.id} (${r.status.slice(0, 20)}${
        r.plan ? ', has a plan' : ''
      }) — ${r.item}`,
    );
  console.log(
    `TD PICKUP: ${plan.take.length ? 'take' : 'none'} — ${
      plan.why
    }. Ready rows: ${candidates.map(c => `#${c.id}`).join(', ') || 'none'}`,
  );
  return 0;
}

/**
 * The work that a scoped worker can take now (the worker loop, owner 2026-12-12, D1 A):
 * the scoped bundles, the evidence pickups and the tech-debt rows of today's pickup, each
 * with the skip rules of a picker. → {items: [{id, kind, cls}], skip: [{number, why}]} @ai
 */
export function workQueue(policy, {maxMinutes} = {}) {
  const merged = mergedPrs();
  const holds = pickerHolds(policy);
  const scoped = openIssues(policy.scopedPickup?.label || 'scoped');
  const actionable = openIssues('loop-actionable');
  const items = [];
  for (const b of orderBundles(scoped, policy, {mergedPrs: merged, ...holds}))
    items.push({id: b.bundle, kind: 'scoped', cls: b.cls});
  const pick = orderWork(actionable, {policy, mergedPrs: merged, ...holds});
  for (const i of pick.take)
    items.push({
      id: `#${i.number}`,
      kind: 'pickup',
      cls: workClass(i, policy).cls,
    });
  const skip = [
    ...orderWork(scoped, {policy, mergedPrs: merged, ...holds}).skip,
    ...pick.skip,
  ];
  // The tech-debt rows count only when no bug waits (bugs go first, decision A).
  if (!items.length) {
    const minutes =
      maxMinutes ?? (Number(policy.runLimits?.worker?.maxWallMinutes) || 240);
    const td = techDebtPlan(policy, {
      minutesLeft: minutes,
      bugTaken: true,
      open: holds.openPrs,
    });
    for (const r of td.plan.take)
      items.push({id: `td:${r.id}`, kind: 'techdebt', cls: 4});
  }
  return {items, skip};
}

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const json = argv.includes('--json');
  const policy = readPolicy();
  if (cmd === 'techdebt') return techDebt(argv, policy, json);
  if (cmd === 'check') {
    const n = Number(
      (argv.find(a => a.startsWith('--issue=')) || '')
        .slice(8)
        .replace('#', ''),
    );
    if (!n) {
      console.error('usage: node scripts/work-priority.mjs check --issue=<n>');
      return 2;
    }
    const issue = gh([
      'issue',
      'view',
      String(n),
      '-R',
      REPO,
      '--json',
      'number,title,labels,state,closedAt,body',
    ]);
    const p = pickable(issue, {
      mergedPrs: mergedPrs(),
      ...pickerHolds(policy),
    });
    const c = workClass(issue, policy);
    console.log(
      p.ok
        ? `work-priority: TAKE #${n} — class ${c.cls} (${c.name})`
        : `work-priority: SKIP #${n} — ${p.why}`,
    );
    return p.ok ? 0 : 3;
  }
  if (cmd === 'scoped' || cmd === 'pickup') {
    const label =
      cmd === 'scoped'
        ? policy.scopedPickup?.label || 'scoped'
        : 'loop-actionable';
    const issues = openIssues(label);
    const merged = mergedPrs();
    const holds = pickerHolds(policy);
    const {skip} = orderWork(issues, {policy, mergedPrs: merged, ...holds});
    if (cmd === 'scoped') {
      const bundles = orderBundles(issues, policy, {
        mergedPrs: merged,
        ...holds,
      });
      if (json) console.log(JSON.stringify({bundles, skip}, null, 2));
      else {
        for (const b of bundles)
          console.log(
            `${b.bundle} — class ${b.cls} (${
              WORK_CLASS_NAMES[b.cls]
            }): ${b.issues.map(i => `#${i.number}`).join(', ')}`,
          );
        for (const s of skip) console.log(`skip #${s.number} — ${s.why}`);
      }
      return 0;
    }
    const {take} = orderWork(issues, {policy, mergedPrs: merged, ...holds});
    if (json) console.log(JSON.stringify({take, skip}, null, 2));
    else {
      for (const i of take) {
        const c = workClass(i, policy);
        console.log(`#${i.number} — class ${c.cls} (${c.name}): ${i.title}`);
      }
      for (const s of skip) console.log(`skip #${s.number} — ${s.why}`);
    }
    return 0;
  }
  console.error(
    'usage: node scripts/work-priority.mjs scoped|pickup [--json] | check --issue=<n> | techdebt --minutes-left=<n> [--bug-taken] [--json]',
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(`work-priority: ERROR ${e.message.split('\n')[0]}`);
    process.exit(1);
  }
}
