#!/usr/bin/env node
// @ai
//
// scripts/digest-freshness.mjs — Steward section 1c (Graph v2, W5).
// ---------------------------------------------------------------------------
// Checks the age of the newest digest, retro and dream record on qariah-main, and
// the proposals that wait 48 hours. The rules are in scripts/lib/digest-freshness.mjs.
//
// Usage:
//   node scripts/digest-freshness.mjs [--json] [--now=<ISO>] [--simulate-missing=digest|retro|dream]
//        Print the plan. Changes nothing. --simulate-missing pretends that the newest
//        record of that kind is old (the dry run of a missed run).
//   node scripts/digest-freshness.mjs --apply [--now=<ISO>]
//        File the owner-queue items of the plan (a late Mac task; a cloud routine still
//        late after a catch-up fire; a retro, digest or dream PR with no item) and
//        escalate each proposal item that waits 48 hours. It does NOT fire a routine:
//        the Steward does that with `RemoteTrigger run <trigger>`, then records it:
//   node scripts/digest-freshness.mjs --apply --no-fire
//        The same, when the Steward cannot fire a routine: a late cloud routine is filed
//        as a P1 owner-queue item at once.
//   A record that is late only because its run's records PR waits to merge (`merge-waits`,
//   @ai 2026-11-30, #1317 and #1328) is never fired and never an owner action. `--apply`
//   files one `info` item for the PR (key `records-pr-<n>`) that names the PR and the cause,
//   answers the open `late-<record>-<date>` item of that record, and answers each
//   `records-pr-<n>` item whose PR is no longer open. It also answers each open
//   `late-<record>-<date>` item of a record that is on time now.
//   node scripts/digest-freshness.mjs --fired=<record>
//        Post `catch-up fired record=<record> at=<ISO>` on the Daily card, so the next
//        Steward run escalates instead of firing again.
//
// Exit 0 = the check ran. Exit 1 = it could not read its inputs.

import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  RECORDS,
  freshness,
  isoWeekMonday,
  parseFires,
  proposalRot,
} from './lib/digest-freshness.mjs';
import {addDays, ownerDate} from './lib/run-health.mjs';
import {
  DAILY_CARD_TITLE,
  GH_REPO,
  commentOnIssue,
  ghApi,
  listIssues,
} from './lib/triage-common.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);
const NOW = args.now ? Date.parse(args.now) : Date.now();
const APPLY = !!args.apply;

// A record that has never run is late from this time on (its first due run + grace).
export const BOOTSTRAP = {
  digest: '2026-11-28T15:00:00Z', // the first page (2026-11-27) is due 2026-11-28 07:00 PT
  dream: '2026-11-29T17:00:00Z', // the first dream pass runs Sunday 2026-11-29 09:00 PT (+ 24 h grace in the rule)
};

function git(...a) {
  return execFileSync('git', ['-C', ROOT, ...a], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
}

function mainPaths() {
  try {
    git('fetch', '-q', 'origin', 'qariah-main');
  } catch {
    console.error(
      'freshness: WARN git fetch failed; the local origin/qariah-main is used',
    );
  }
  return git(
    'ls-tree',
    '-r',
    '--name-only',
    'origin/qariah-main',
    '--',
    'planning/',
  )
    .split('\n')
    .filter(Boolean);
}

function card() {
  const issue = listIssues({state: 'open', labels: 'ops'}).find(
    i => i.title === DAILY_CARD_TITLE,
  );
  if (!issue) throw new Error('no open Daily card');
  return issue.number;
}

function cardFires(n) {
  const since = new Date(NOW - 3 * 86400000).toISOString();
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const r =
      ghApi(`repos/${GH_REPO}/issues/${n}/comments`, {
        query: {since, per_page: 100, page},
      }) || [];
    rows.push(...r);
    if (r.length < 100) break;
  }
  return parseFires(rows);
}

function queue() {
  return JSON.parse(
    execFileSync(
      'node',
      [join(ROOT, 'scripts/owner-queue.mjs'), 'list', '--json'],
      {encoding: 'utf8'},
    ),
  );
}

function openPrs() {
  return (
    ghApi(`repos/${GH_REPO}/pulls`, {query: {state: 'open', per_page: 100}}) ||
    []
  );
}

// --simulate-missing: replace the record's files with one old file.
function simulate(paths, name) {
  const rec = RECORDS.find(r => r.name === name);
  if (!rec) throw new Error(`no record ${name}`);
  const today = ownerDate(NOW);
  let key;
  if (name === 'retro') {
    const d = new Date(Date.parse(`${addDays(today, -14)}T12:00:00Z`));
    const y = d.getUTCFullYear();
    let w = 1;
    while (isoWeekMonday(y, w + 1) <= addDays(today, -14)) w++;
    key = `retro-week-${y}-W${String(w).padStart(2, '0')}.md`;
  } else key = `${addDays(today, name === 'digest' ? -3 : -10)}.md`;
  const kept = paths.filter(
    p => !(p.startsWith(rec.dir) && rec.re.test(p.slice(rec.dir.length))),
  );
  console.log(
    `freshness: SIMULATION — the newest ${name} record is ${rec.dir}${key}`,
  );
  return [...kept, `${rec.dir}${key}`];
}

// @ai `owner-queue.mjs answer <n> --by=steward` (a dry run without --apply).
function ownerQueueAnswer(n, text) {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'freshness-'));
  const file = join(dir, 'answer.md');
  writeFileSync(file, text);
  const a = [
    join(ROOT, 'scripts/owner-queue.mjs'),
    'answer',
    String(n),
    '--by=steward',
    `--text-file=${file}`,
  ];
  if (!APPLY) a.push('--dry-run');
  return execFileSync('node', a, {encoding: 'utf8'}).trim();
}

// @ai The key of the info item for a records PR that waits to merge.
const RECORDS_PR_KEY = /^records-pr-(\d+)$/;

function ownerQueueAsk(o) {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'freshness-'));
  const body = join(dir, 'body.md');
  writeFileSync(body, o.body);
  const a = [
    join(ROOT, 'scripts/owner-queue.mjs'),
    'ask',
    `--kind=${o.kind}`,
    `--priority=${o.priority}`,
    '--run=steward',
    `--key=${o.key}`,
    `--title=${o.title}`,
    `--body-file=${body}`,
    `--reply=${o.reply}`,
  ];
  if (o.do) a.push(`--do=${o.do}`); // @ai an info item has no owner task
  if (!APPLY) a.push('--dry-run');
  return execFileSync('node', a, {encoding: 'utf8'}).trim();
}

// @ai The records PRs that wait, for the body of a late item whose run is late even with them.
function waitingLines(v) {
  if (!v.waiting?.length) return [];
  return [
    '',
    `Records PRs of this run that wait to merge: ${v.waiting
      .map(w => `#${w.number} (\`${w.branch}\`)`)
      .join(', ')}. With them the run is still late, so a record is missing.`,
  ];
}

function main() {
  if (args.fired) {
    const rec = RECORDS.find(r => r.name === args.fired);
    if (!rec) throw new Error(`no record ${args.fired}`);
    const line = `catch-up fired record=${rec.name} at=${new Date(
      NOW,
    ).toISOString()} trigger=${rec.trigger || 'none'}`;
    const url = commentOnIssue(
      card(),
      `${line}\n\nSteward section 1c fired the late routine \`${rec.routine}\` again (\`scripts/digest-freshness.mjs\`).`,
    );
    console.log(`freshness: posted "${line}" ${url}`);
    return;
  }

  let paths = mainPaths();
  if (args['simulate-missing'])
    paths = simulate(paths, args['simulate-missing']);
  const n = card();
  const fires = cardFires(n);
  const prs = openPrs();
  const items = queue();
  const verdicts = freshness({
    paths,
    now: NOW,
    fires,
    bootstrap: BOOTSTRAP,
    prs,
  });
  const rot = proposalRot({items, prs, now: NOW});

  console.log(
    `▶ freshness ${new Date(NOW).toISOString().slice(0, 16)}Z${
      APPLY ? '' : '  (plan only)'
    }`,
  );
  for (const v of verdicts)
    console.log(
      `  ${v.late ? '✗' : '✓'} ${v.name.padEnd(6)} newest=${
        v.newest || 'none'
      } → ${v.action}: ${v.why}`,
    );
  for (const e of rot.escalate)
    console.log(`  ✗ proposal #${e.number} waits ${e.hours} h → escalate`);
  for (const f of rot.file)
    console.log(
      `  ✗ PR #${f.number} (${f.branch}) waits ${f.hours} h with no owner-queue item → file one`,
    );
  if (!rot.escalate.length && !rot.file.length)
    console.log('  ✓ no proposal waits 48 hours');

  const done = [];
  // @ai A records PR that waits: one info item for the PR, never a fire or an owner action.
  // The open late item of the record (an earlier run filed it) gets the real cause.
  for (const v of verdicts) {
    if (v.action !== 'merge-waits') continue;
    const pr = v.pr;
    const recDir = RECORDS.find(r => r.name === v.name).dir;
    const cause = [
      `Steward section 1c: the ${
        v.name
      } record is late on qariah-main, but the run ran. PR #${pr.number} (\`${
        pr.branch
      }\`${
        pr.createdAt ? `, opened ${pr.createdAt.slice(0, 16)}Z` : ''
      }) holds the next record, and it is not merged.`,
      '',
      `The newest ${v.name} record on qariah-main is \`${
        v.newest || '(none)'
      }\` (in \`${recDir}\`). The record is late only because the merge of PR #${
        pr.number
      } waits (its checks, or \`scripts/records-pr-merge.mjs\`, section 1d).`,
      '',
      `This is not an owner action. Do not press "Run now" on the routine: a second run opens a second PR for the same record.`,
    ];
    if (v.waiting.length > 1)
      cause.push(
        '',
        `Other records PRs of this run that wait: ${v.waiting
          .slice(1)
          .map(w => `#${w.number} (\`${w.branch}\`)`)
          .join(', ')}.`,
      );
    cause.push(
      '',
      `If PR #${pr.number} is still open 48 hours after this item opened, section 1c escalates this item (a proposal never rots, docs/operations/graph-v2.md "Robustness" 3).`,
    );
    const open = items.find(i => i.key === `records-pr-${pr.number}`);
    if (open)
      done.push(`records-pr-${pr.number}: #${open.number} is open already`);
    else
      done.push(
        ownerQueueAsk({
          kind: 'info',
          priority: 'P2',
          key: `records-pr-${pr.number}`,
          title: `The ${v.name} record waits for PR #${pr.number} to merge (the run ran)`,
          body: cause.join('\n'),
          reply: `Nothing now. Section 1c closes this item when PR #${pr.number} merges or closes.`,
        }),
      );
    const lateKey = `late-${v.name}-${v.dueAt.slice(0, 10)}`;
    for (const i of items.filter(i => i.key === lateKey))
      done.push(
        ownerQueueAnswer(
          i.number,
          [
            `Steward section 1c: the ${v.name} routine is not late. It ran and opened PR #${pr.number} (\`${pr.branch}\`). The record is not on qariah-main because PR #${pr.number} is not merged.`,
            '',
            `No owner action is needed, and "Run now" would only open a second PR for the same record. The item for the PR is \`records-pr-${pr.number}\`.`,
          ].join('\n'),
        ),
      );
  }
  // @ai A late item of a record that is on time now is done (its record reached qariah-main).
  for (const v of verdicts) {
    if (v.late || !v.newest) continue;
    for (const i of items.filter(i =>
      (i.key || '').startsWith(`late-${v.name}-`),
    ))
      done.push(
        ownerQueueAnswer(
          i.number,
          `Steward section 1c: the ${
            v.name
          } record is on time now. The newest ${
            v.name
          } record on qariah-main is \`${v.newest}\` (next due ${v.dueAt.slice(
            0,
            16,
          )}Z). Nothing waits on this item.`,
        ),
      );
  }
  // @ai A records-PR item whose PR is no longer open is done.
  const openNumbers = new Set(prs.map(p => p.number));
  for (const i of items) {
    const m = (i.key || '').match(RECORDS_PR_KEY);
    if (!m || openNumbers.has(Number(m[1]))) continue;
    let state = 'closed';
    try {
      const pr = ghApi(`repos/${GH_REPO}/pulls/${m[1]}`);
      if (pr?.merged_at) state = `merged at ${pr.merged_at}`;
    } catch {
      /* the answer says "closed" */
    }
    done.push(
      ownerQueueAnswer(
        i.number,
        `Steward section 1c: PR #${m[1]} is no longer open (${state}). Nothing waits on this item.`,
      ),
    );
  }
  for (const v of verdicts) {
    // --no-fire: this session cannot fire a routine (no RemoteTrigger tool, or a refusal),
    // so a late cloud routine goes to the owner at once.
    if (v.action === 'fire' && args['no-fire']) {
      v.action = 'escalate';
      v.why += '; this Steward session could not fire it';
    }
    if (v.action === 'fire') {
      done.push(
        `FIRE ${v.name} ${v.trigger} — the Steward runs: RemoteTrigger run ${v.trigger}; then: node scripts/digest-freshness.mjs --fired=${v.name}`,
      );
      continue;
    }
    if (v.action === 'owner-item')
      done.push(
        ownerQueueAsk({
          kind: 'action',
          priority: 'P2',
          key: `late-${v.name}-${v.dueAt.slice(0, 10)}`,
          title: `The Mac task ${
            v.task
          } is late (its record was due ${v.dueAt.slice(0, 10)})`,
          body: [
            `Steward section 1c: ${v.why}.`,
            '',
            `The newest record on qariah-main: \`${
              RECORDS.find(r => r.name === v.name).dir
            }${v.newest || '(none)'}\`.`,
            'A Mac task cannot be fired from the cloud. The Mac was asleep or off, the app was closed, or the run died on the usage limit (the scheduler does not retry it).',
            ...waitingLines(v),
          ].join('\n'),
          do: `Open the Claude desktop app, open Scheduled, select ${v.task}, and press Run now`,
          // @ai Close when done (owner, 2026-12-10): --apply answers the item when the
          // record is on time again; the owner does not reply to close it.
          reply:
            'Nothing to reply. This item closes by itself when the record is on time again.',
        }),
      );
    if (v.action === 'escalate')
      done.push(
        ownerQueueAsk({
          kind: 'action',
          priority: 'P1',
          key: `late-${v.name}-${v.dueAt.slice(0, 10)}`,
          title: `The routine for the ${v.name} is late, and a catch-up fire did not help`,
          body: [
            `Steward section 1c: ${v.why}. The routine is https://claude.ai/code/routines/${v.trigger}. Read its last run log: it shows why the run did not write its record.`,
            ...waitingLines(v),
          ].join('\n'),
          do: `Open https://claude.ai/code/routines/${v.trigger}, read the last run, and press Run now`,
          // @ai Close when done (owner, 2026-12-10): --apply answers the item when the
          // record is on time again; the owner does not reply to close it.
          reply:
            'Nothing to reply. This item closes by itself when the record is on time again.',
        }),
      );
  }
  for (const f of rot.file)
    done.push(
      ownerQueueAsk({
        kind: 'action',
        priority: 'P2',
        key: `proposal-pr-${f.number}`,
        title: `Review and merge PR #${f.number} (${f.branch})`,
        body: `The PR #${f.number} (${f.title}) waits ${f.hours} hours with no owner-queue item. A proposal never rots (docs/operations/graph-v2.md, "Robustness" 3).`,
        do: `Review PR #${f.number}, mark it ready, and merge it`,
        // @ai It closes by itself when the PR merges (scripts/auto-close.mjs, pr-merged).
        reply: `Nothing to reply. This item closes by itself when PR #${f.number} merges.`,
      }),
    );
  for (const e of rot.escalate) {
    const a = [
      join(ROOT, 'scripts/owner-queue.mjs'),
      'escalate',
      String(e.number),
    ];
    if (!APPLY) a.push('--dry-run');
    done.push(execFileSync('node', a, {encoding: 'utf8'}).trim());
  }
  for (const d of done) console.log(`  → ${d.split('\n').join('\n    ')}`);
  if (args.json)
    console.log(JSON.stringify({verdicts, proposals: rot}, null, 2));
}

try {
  main();
} catch (e) {
  console.error(`freshness: ${e.message}`);
  process.exit(1);
}
