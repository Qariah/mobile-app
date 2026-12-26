#!/usr/bin/env node
// @ai
//
// scripts/unblock-pass.mjs — the weekly unblock pass (owner, 2026-12-12, "D4 A").
// ---------------------------------------------------------------------------------------
// It lists every waiting backlog item (the open TECH_DEBT.md rows, the open issues with the
// labels of `unblockPass.issueLabels`: bug, scoped, enhancement), grouped by what it waits
// for: upstream, the owner, a device check, production, a date, native code, other. Then it
// clears what an agent can clear, and files ONE owner-queue `decision` item with every owner
// wait. The rules are in scripts/lib/unblock-pass.mjs; the contract is
// docs/operations/graph-v2.md, "The weekly unblock pass (owner, 2026-12-12, D4 A)".
//
//   node scripts/unblock-pass.mjs [--apply] [--run=<task>] [--json] [--quiet] [--body-out=<path>]
//
// --run=<task> is passed to owner-queue.mjs ask (the scheduled run that files the item).
//
// With no --apply it is a dry run: it reads, and prints what it would do. It writes nothing.
// With --apply it:
//   1. files the scoped issues (a device check, a re-check of a stale row) through
//      `node scripts/td-scope.mjs file` (its rules: a valid Scope block, no second scoped
//      issue for a row, 10 issues in 7 days), at most unblockPass.maxFilesPerRun;
//   2. runs `node scripts/prod-close.mjs --from-rollout` when an issue's fixed-in build is at
//      or below a production build (prod-close closes only when its own rules are certain);
//   3. comments once on an issue whose wait looks over but that no rule can close;
//   4. files or updates the owner-queue item (key unblockPass.ownerKey) through
//      `node scripts/owner-queue.mjs ask`. With no owner wait it files nothing.
// It never closes an item itself. REST only (scripts/lib/triage-common.mjs), so it runs on
// the Mac and in a cloud session; shadow mode refuses each write.
// Exit: 0 done, 1 a GitHub error, 2 usage.

import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  GH_REPO,
  commentOnIssue,
  ghApi,
  isShadowRun,
  listIssues,
} from './lib/triage-common.mjs';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {
  MARKER,
  collectEntries,
  groupEntries,
  ownerItem,
  ownerWaits,
  planActions,
  summaryLines,
  unblockRules,
  weekOf,
} from './lib/unblock-pass.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flags = Object.fromEntries(
  argv
    .filter(a => a.startsWith('--'))
    .map(a => {
      const m = a.match(/^--([^=]+)(?:=(.*))?$/);
      return [m[1], m[2] ?? true];
    }),
);
const KNOWN = ['apply', 'json', 'quiet', 'body-out', 'run'];
for (const k of Object.keys(flags))
  if (!KNOWN.includes(k)) {
    console.error(`❌ unknown flag --${k}`);
    console.error(
      'usage: unblock-pass.mjs [--apply] [--run=<task>] [--json] [--quiet] [--body-out=<path>]',
    );
    process.exit(2);
  }
const APPLY = !!flags.apply && !isShadowRun();

/** The merged PRs into qariah-main, newest first (the last 300 closed). */
function mergedPrs() {
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const rows =
      ghApi(`repos/${GH_REPO}/pulls`, {
        query: {
          state: 'closed',
          base: 'qariah-main',
          sort: 'updated',
          direction: 'desc',
          per_page: 100,
          page,
        },
      }) || [];
    for (const p of rows)
      if (p.merged_at)
        out.push({number: p.number, body: p.body || '', mergedAt: p.merged_at});
    if (rows.length < 100) break;
  }
  return out;
}

/** The state of each Bayaan PR or issue; an unread number stays out of the map. */
function bayaanStates(numbers) {
  const map = {};
  const unread = [];
  for (const n of numbers) {
    try {
      const i = ghApi(`repos/thebayaan/Bayaan/issues/${n}`);
      const merged = !!(i.pull_request && i.pull_request.merged_at);
      map[n] = {state: i.state, merged};
    } catch {
      unread.push(n);
    }
  }
  return {map, unread};
}

/** The production builds of docs/operations/active-rollout.json. */
function productionBuilds() {
  try {
    const r = JSON.parse(
      readFileSync(join(ROOT, 'docs/operations/active-rollout.json'), 'utf8'),
    );
    const p = r.productionBuilds || {};
    return {
      android: Number(p.android?.versionCode) || null,
      ios: Number(p.ios?.build) || null,
    };
  } catch {
    return {android: null, ios: null};
  }
}

function node(args) {
  return execFileSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function scratchDir() {
  const d = join(process.env.TMPDIR || tmpdir(), `unblock-pass-${process.pid}`);
  mkdirSync(d, {recursive: true});
  return d;
}

function main() {
  const policy = readPolicy();
  const cfg = unblockRules(policy);
  const md = readFileSync(join(ROOT, 'TECH_DEBT.md'), 'utf8');
  const issuesByLabel = {};
  for (const l of cfg.issueLabels)
    issuesByLabel[l] = listIssues({labels: l, state: 'open'});
  const prs = mergedPrs();
  const entries = collectEntries({md, issuesByLabel, prs});
  const refs = [...new Set(entries.flatMap(e => e.bayaan || []))];
  const bayaan = bayaanStates(refs);
  const today = new Date().toISOString().slice(0, 10);
  const facts = {today, bayaan: bayaan.map, production: productionBuilds()};
  const groups = groupEntries(entries);
  const plan = planActions(entries, facts, policy);
  const week = weekOf(new Date());
  const owner = ownerItem(ownerWaits(groups), {week, policy});

  if (flags['body-out'] && owner)
    writeFileSync(String(flags['body-out']), owner.body);

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          mode: APPLY ? 'apply' : 'dry-run',
          facts: {...facts, bayaanUnread: bayaan.unread},
          counts: Object.fromEntries(
            Object.entries(groups).map(([g, l]) => [g, l.length]),
          ),
          groups,
          plan,
          owner,
        },
        null,
        2,
      ),
    );
  } else {
    const mode = APPLY ? 'APPLY' : 'DRY RUN';
    console.log(`${mode} — weekly unblock pass, ${today} (week of ${week})`);
    console.log(
      `production: android ${facts.production.android ?? '?'}, ios ${
        facts.production.ios ?? '?'
      }; Bayaan refs read ${refs.length - bayaan.unread.length} of ${
        refs.length
      }`,
    );
    for (const l of summaryLines(groups, {items: !flags.quiet})) console.log(l);
    console.log(`ACTIONS:`);
    for (const f of plan.files)
      console.log(`  file  ${f.title} [bundle:${f.bundle}] — ${f.why}`);
    for (const e of plan.prodClose)
      console.log(`  prod-close candidate ${e.ref} — ${e.why}`);
    for (const c of plan.comments) console.log(`  comment ${c.ref} — ${c.why}`);
    for (const s of plan.skipped) console.log(`  skip  ${s.ref} — ${s.why}`);
    console.log(
      owner
        ? `OWNER ITEM: ${owner.title} (key ${owner.key})`
        : 'OWNER ITEM: none (no owner wait)',
    );
  }

  if (!APPLY) {
    if (flags.apply)
      console.log('· shadow mode is on: the pass writes nothing');
    return;
  }

  const dir = scratchDir();
  let n = 0;
  for (const f of plan.files) {
    const p = join(dir, `scope-${++n}.md`);
    writeFileSync(p, f.body);
    try {
      const outText = node([
        'scripts/td-scope.mjs',
        'file',
        `--td=${f.td}`,
        `--title=${f.title}`,
        `--bundle=${f.bundle}`,
        `--body-file=${p}`,
      ]);
      console.log(`  ✓ ${outText.trim()}`);
    } catch (e) {
      const why = String(e.stdout || e.stderr || e.message).trim();
      console.log(
        `  · td-scope refused TECH_DEBT #${f.td}: ${why.slice(0, 300)}`,
      );
    }
  }
  if (plan.prodClose.length) {
    try {
      const outText = node(['scripts/prod-close.mjs', '--from-rollout']);
      console.log(outText.trim().split('\n').slice(-15).join('\n'));
    } catch (e) {
      console.log(
        `  · prod-close.mjs --from-rollout did not run: ${String(
          e.stderr || e.stdout || e.message,
        ).slice(0, 300)}`,
      );
    }
  }
  for (const c of plan.comments) {
    const old = ghApi(`repos/${GH_REPO}/issues/${c.issue}/comments`, {
      query: {per_page: 100},
      paginate: true,
    });
    if (old.some(x => String(x.body || '').includes(MARKER))) {
      console.log(`  · ${c.ref} already has an unblock-pass comment`);
      continue;
    }
    commentOnIssue(c.issue, c.body);
    console.log(`  ✓ commented on ${c.ref}`);
  }
  if (owner) {
    const p = join(dir, 'owner-item.md');
    writeFileSync(p, owner.body);
    const outText = node([
      'scripts/owner-queue.mjs',
      'ask',
      '--kind=decision',
      `--title=${owner.title}`,
      `--body-file=${p}`,
      `--reply=${owner.reply}`,
      `--key=${owner.key}`,
      '--do=Answer each owner wait of the week with one letter',
      ...(typeof flags.run === 'string' ? [`--run=${flags.run}`] : []),
    ]);
    console.log(outText.trim());
  }
  rmSync(dir, {recursive: true, force: true});
}

try {
  main();
} catch (e) {
  console.error(
    `❌ ${e.message}${
      isShadowRun() ? ' (shadow mode is on: .claude/.shadow-run)' : ''
    }`,
  );
  process.exit(1);
}
