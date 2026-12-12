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
//
// Each list leaves out an issue with a `fixed-in:*` label and an issue that a PR merged into
// qariah-main links (`Work order: #n`, Closes, Fixes, Refs). Read-only.
// Exit: 0 done, 1 a GitHub error, 2 usage, 3 (check) skip.

import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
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
    'number,title,labels,state,closedAt',
  ]);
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

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const json = argv.includes('--json');
  const policy = readPolicy();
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
      'number,title,labels,state,closedAt',
    ]);
    const p = pickable(issue, {mergedPrs: mergedPrs()});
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
    const {skip} = orderWork(issues, {policy, mergedPrs: merged});
    if (cmd === 'scoped') {
      const bundles = orderBundles(issues, policy, {mergedPrs: merged});
      if (json) console.log(JSON.stringify({bundles, skip}, null, 2));
      else {
        for (const b of bundles)
          console.log(
            `${b.bundle} — class ${b.cls} (${WORK_CLASS_NAMES[b.cls]}): ${b.issues
              .map(i => `#${i.number}`)
              .join(', ')}`,
          );
        for (const s of skip) console.log(`skip #${s.number} — ${s.why}`);
      }
      return 0;
    }
    const {take} = orderWork(issues, {policy, mergedPrs: merged});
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
    'usage: node scripts/work-priority.mjs scoped|pickup [--json] | check --issue=<n>',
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
