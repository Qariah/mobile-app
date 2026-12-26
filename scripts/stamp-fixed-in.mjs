#!/usr/bin/env node
// @ai
//
// scripts/stamp-fixed-in.mjs — label the issues that a build fixes.
// ---------------------------------------------------------------------------
// WHY. The taxonomy (scripts/lib/triage-taxonomy.mjs) takes an issue out of the
// open work as soon as it has a `fixed-in:<build>` label, and
// scripts/prod-close.mjs closes it when production reaches that build. Before
// this script, only post-sprint Step 14b wrote the label, and only for PRs that
// an auto-sprint adopted. A hand-made build (a hotfix, a manual publish) wrote
// nothing. Example: PR #451 shipped in the Android hotfix build 1975, but 32
// "No focused window" ANR issues stayed in the open work for a week.
//
// WHAT. For each issue:
//   0. check that the build holds the fix (thread retro 2026-12-13, lesson 17).
//      The script stamps an issue only when
//      `git merge-base --is-ancestor <fix commit> <build commit>` exits 0 for
//      each fix source of the issue. When the build commit or the fix commit is
//      not known, or the fix commit is not an ancestor, it stamps nothing for
//      that issue and prints why. Example: #920 got `fixed-in:4924` on
//      2026-11-21 with --issues and no PR, but its fix reached qariah-main on
//      2026-11-24, and prod-close.mjs closed it by mistake on 2026-12-05.
//   1. add `fixed-in:<build>`. When the issue already has a `fixed-in:` label,
//      the LOWER build stays and the higher one goes.
//   2. with --flag=<key>, add `behind-flag:<key>`. prod-close.mjs then waits
//      until that PostHog flag is fully on before it closes the issue.
//   3. post one comment, marked `<!-- fixed-in-stamp:<build> -->`. A second run
//      finds the marker and posts nothing.
//
// WHERE THE ISSUES COME FROM.
//   --issues=12,13  the issue numbers.
//   --pr=451        every `Refs #n` / `Fixes #n` / `Closes #n` in the PR body and
//                   in its commit messages. Repeat --pr for more PRs. The PRs are
//                   also named in the comment.
//   An issue with the `incident` label (a group issue such as #187) expands to
//   its OPEN members with the label `incident:<slug>`. --match=<regex> keeps
//   only the members whose title + body match. The group issue gets no label.
//
// WHERE THE COMMITS COME FROM (fixSources, resolveBuildCommit, fixInBuild in
// scripts/lib/fixed-in.mjs). @ai
//   The build commit: --sha=<commit>. It must derive the build number
//     (`git rev-list --count` + VERSION_CODE_OFFSET). With no --sha, the one
//     published commit that derives the build (scripts/lib/build-lines.mjs).
//   The fix commit of an issue that a PR names: the PR's head commit or its
//     merge commit. One of them must be an ancestor of the build commit.
//   The fix commit of an issue of --issues: each --fix=<sha>. With no --fix,
//     every --pr. With neither, the fix commit is unknown: no stamp.
//
// Usage:
//   node scripts/stamp-fixed-in.mjs --build=1975 --sha=<build commit> --pr=451   # dry run
//   node scripts/stamp-fixed-in.mjs --build=1975 --sha=<build commit> --pr=451 --issues=187 \
//     --match='Input dispatching timed out \(No focused window\)' \
//     --flag=nonblocking_splash --apply
//   node scripts/stamp-fixed-in.mjs --build=5459 --sha=<build commit> --issues=920 --fix=5200b3ccf
//
// Dry run is the default. Only --apply writes. GitHub through REST (the `ghApi`
// helpers in scripts/lib/triage-common.mjs). The ancestor check needs a full
// git checkout with the fix and build commits (git fetch origin first): in a
// shallow clone (a cloud session) it stamps nothing.
// Env: GH_REPO (default omar-zarka/qariah-v2). Exit 2 on a usage error. Exit 1
// when the build commit is unknown (nothing is stamped) or GitHub fails.

import {
  addIssueLabels,
  commentOnIssue,
  ghApi,
  removeIssueLabel,
} from './lib/triage-common.mjs';
import {
  fixInBuild,
  fixSources,
  incidentMembers,
  parseRefs,
  planFixedIn,
  resolveBuildCommit,
  stampComment,
  stampMarker,
} from './lib/fixed-in.mjs';
import {gitBuildLines} from './lib/build-lines.mjs';

const REPO = process.env.GH_REPO || 'omar-zarka/qariah-v2';

function parseArgs(argv) {
  const a = {prs: [], issues: [], fixes: [], apply: false};
  for (const x of argv) {
    const m = x.match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'pr') a.prs.push(...String(v).split(',').map(Number));
    else if (k === 'issues') a.issues.push(...String(v).split(',').map(Number));
    else if (k === 'fix') a.fixes.push(...String(v).split(',').filter(Boolean));
    else if (k === 'apply') a.apply = true;
    else a[k] = v ?? true;
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));
const APPLY = args.apply;
const BUILD = Number(args.build);
const FLAG = typeof args.flag === 'string' ? args.flag : null;
const MATCH = typeof args.match === 'string' ? new RegExp(args.match) : null;
const SHA = typeof args.sha === 'string' ? args.sha : null;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

function usage(msg) {
  console.error(`❌ ${msg}`);
  console.error(
    'usage: stamp-fixed-in.mjs --build=<n> [--sha=<build commit>] [--pr=<n>]... [--issues=1,2] [--fix=<sha>]... [--match=<regex>] [--flag=<posthog-key>] [--apply]',
  );
  process.exit(2);
}
if (!Number.isInteger(BUILD) || BUILD < 500) usage('--build=<n> is required');
if (![...args.prs, ...args.issues].every(n => Number.isInteger(n) && n > 0))
  usage('--pr and --issues take issue numbers');
if (!args.prs.length && !args.issues.length)
  usage('give --pr=<n> or --issues=<list>');
if (FLAG && !/^[\w.-]+$/.test(FLAG)) usage('--flag takes a PostHog flag key');
if (args.sha !== undefined && !SHA_RE.test(String(args.sha)))
  usage('--sha takes a commit sha (7 to 40 hex characters)');
if (!args.fixes.every(s => SHA_RE.test(s)))
  usage('--fix takes a commit sha (7 to 40 hex characters)');
if (args.fixes.length && !args.issues.length)
  usage('--fix is the fix commit of the --issues list: give --issues too');

// The git side of the ancestor check. Every call runs in this checkout. @ai
const lines = gitBuildLines();
const short = s => String(s || '').slice(0, 8);

// GET through the shared REST helper. `fields` are URL parameters.
function api(path, {fields = [], paginate = false} = {}) {
  return ghApi(path, {query: Object.fromEntries(fields), paginate});
}

const slim = i => ({
  number: i.number,
  title: i.title || '',
  body: i.body || '',
  state: i.state,
  isPr: !!i.pull_request,
  labels: (i.labels || []).map(l => (typeof l === 'string' ? l : l.name)),
});

// The issues that a PR names, and its two fix commits: the head commit, and the
// merge commit when the PR is merged.
function readPr(n) {
  const pr = api(`repos/${REPO}/pulls/${n}`);
  const commits = api(`repos/${REPO}/pulls/${n}/commits`, {paginate: true});
  const text = [pr.body || '', ...commits.map(c => c.commit.message)].join(
    '\n',
  );
  const refs = parseRefs(text).filter(r => r !== n);
  const head = (pr.head && pr.head.sha) || null;
  const merge = (pr.merged_at && pr.merge_commit_sha) || null;
  console.log(
    `  PR #${n}: ${refs.length ? refs.map(r => `#${r}`).join(' ') : 'no Refs/Fixes/Closes line'}  (head ${short(head) || '?'}${merge ? `, merge ${short(merge)}` : ', not merged'})`,
  );
  return {number: n, refs, head, merge};
}

// One fix source (`pr:<n>` or `fix:<sha>`) as the commits of this clone.
function sourceOf(key, prs) {
  if (key.startsWith('pr:')) {
    const p = prs.get(Number(key.slice(3)));
    const shas = [p.head, p.merge].filter(Boolean);
    const commits = shas.map(s => lines.resolve(s)).filter(Boolean);
    return {
      name: `PR #${p.number}`,
      commits,
      why: shas.length
        ? `${shas.map(short).join(', ')} not in this clone (run git fetch origin first)`
        : 'GitHub names no head commit',
    };
  }
  const sha = key.slice('fix:'.length);
  const c = lines.resolve(sha);
  return {
    name: '--fix',
    commits: c ? [c] : [],
    why: `${sha} is not in this clone (run git fetch origin first)`,
  };
}

const memberCache = new Map();
function membersOf(slug) {
  if (!memberCache.has(slug)) {
    const all = api(`repos/${REPO}/issues`, {
      fields: [
        ['labels', `incident:${slug}`],
        ['state', 'open'],
        ['per_page', '100'],
      ],
      paginate: true,
    }).map(slim);
    memberCache.set(slug, incidentMembers(all, slug, MATCH));
  }
  return memberCache.get(slug);
}

function ensureLabel(name, color, description) {
  try {
    api(`repos/${REPO}/labels/${encodeURIComponent(name)}`);
  } catch {
    ghApi(`repos/${REPO}/labels`, {
      method: 'POST',
      body: {name, color, description},
    });
  }
}

function hasMarker(n) {
  const comments = api(`repos/${REPO}/issues/${n}/comments`, {
    fields: [['per_page', '100']],
    paginate: true,
  });
  return comments.some(c => (c.body || '').includes(stampMarker(BUILD)));
}

let unknownBuild = false;

function main() {
  console.log(
    `▶ stamp-fixed-in  build=${BUILD}${FLAG ? `  flag=${FLAG}` : ''}${MATCH ? `  match=/${MATCH.source}/` : ''}${APPLY ? '' : '  (DRY RUN — add --apply to write)'}`,
  );

  // 1. Collect the issue numbers, and the fix sources of each one.
  const prs = new Map();
  for (const pr of args.prs) prs.set(pr, readPr(pr));
  const sourcesOf = fixSources({
    prRefs: new Map([...prs.values()].map(p => [p.number, p.refs])),
    issues: args.issues,
    prs: args.prs,
    fixes: args.fixes,
  });
  const wanted = new Set(sourcesOf.keys());

  // The build commit: the ancestor check needs it for every issue.
  const build = resolveBuildCommit({
    build: BUILD,
    sha: SHA,
    shallow: lines.shallow,
    resolve: r => lines.resolve(r),
    derivedBuild: sha => lines.derivedBuild(sha),
    candidates: b => lines.candidates(b),
    indexError: () => lines.indexError,
  });
  unknownBuild = !build.commit;
  console.log(
    `  build ${BUILD} commit: ${build.commit ? build.why : `UNKNOWN — ${build.why}. Nothing is stamped.`}`,
  );

  // 2. Resolve: skip PRs and closed issues; expand incident group issues.
  const targets = new Map();
  const groups = [];
  for (const n of [...wanted].sort((a, b) => a - b)) {
    const it = slim(api(`repos/${REPO}/issues/${n}`));
    if (it.isPr) {
      console.log(`  · #${n} is a pull request — skipped`);
      continue;
    }
    if (it.labels.includes('incident')) {
      const slug = (it.labels.find(l => l.startsWith('incident:')) || '').slice(
        'incident:'.length,
      );
      if (!slug) {
        console.log(
          `  · #${n} is a group issue with no incident:<slug> label — skipped`,
        );
        continue;
      }
      const members = membersOf(slug);
      groups.push({number: n, slug, members: members.map(m => m.number)});
      console.log(
        `  #${n} is the group issue for incident:${slug} → ${members.length} open member(s)${MATCH ? ' that match' : ''}`,
      );
      // A member has the fix sources of its group issue, and its own.
      for (const m of members) {
        targets.set(m.number, m);
        const own = sourcesOf.get(m.number) || [];
        sourcesOf.set(m.number, [
          ...new Set([...own, ...(sourcesOf.get(n) || [])]),
        ]);
      }
      continue;
    }
    if (it.state !== 'open') {
      console.log(`  · #${n} is ${it.state} — skipped`);
      continue;
    }
    targets.set(n, it);
  }

  // 3. The ancestor check: stamp only the issues whose fix is in the build. @ai
  const checked = [];
  const notStamped = [];
  for (const it of [...targets.values()].sort((a, b) => a.number - b.number)) {
    const keys = sourcesOf.get(it.number) || [];
    const v = fixInBuild({
      build,
      sources: keys.map(k => sourceOf(k, prs)),
      isAncestor: (a, b) => lines.isAncestor(a, b),
    });
    if (!v.stamp) {
      notStamped.push(it.number);
      console.log(`  · #${it.number} not stamped — ${v.why}`);
      continue;
    }
    const fixPrs = keys
      .filter(k => k.startsWith('pr:'))
      .map(k => Number(k.slice(3)));
    checked.push({it, fixPrs, why: v.why});
  }

  if (APPLY && checked.length) {
    ensureLabel(
      `fixed-in:${BUILD}`,
      '0e8a16',
      `Build ${BUILD} contains the fix (scripts/stamp-fixed-in.mjs)`,
    );
    if (FLAG)
      ensureLabel(
        `behind-flag:${FLAG}`,
        'c5def5',
        `The fix is off until the PostHog flag ${FLAG} is fully on`,
      );
  }

  // 4. Stamp.
  const stamped = [];
  const kept = [];
  for (const {it, fixPrs, why} of checked) {
    const plan = planFixedIn(it.labels, BUILD);
    // `ours` — this build is (or already was) the issue's fix build. A re-run
    // after a half-finished run lands here with kept === BUILD and completes it.
    const ours = plan.action === 'add' || plan.kept === BUILD;
    const add = [];
    if (plan.add) add.push(plan.add);
    if (FLAG && ours && !it.labels.includes(`behind-flag:${FLAG}`))
      add.push(`behind-flag:${FLAG}`);
    const minus = plan.remove.length ? ` −${plan.remove.join(' −')}` : '';
    if (!ours) {
      kept.push({number: it.number, kept: plan.kept});
      console.log(
        `  = #${it.number} already fixed-in:${plan.kept} (lower than ${BUILD}) — kept${minus}`,
      );
    } else {
      stamped.push(it.number);
      console.log(
        `  ${APPLY ? '✓' : '+'} #${it.number} ${add.length ? `+${add.join(' +')}` : '(labels already there)'}${minus} — ${it.title.slice(0, 80)} (${why})`,
      );
    }
    if (!APPLY) continue;
    for (const r of plan.remove) removeIssueLabel(it.number, r);
    if (add.length) addIssueLabels(it.number, add);
    if (ours && !hasMarker(it.number))
      commentOnIssue(
        it.number,
        stampComment({build: BUILD, prs: fixPrs, flag: FLAG}),
      );
  }

  console.log(
    `\n▶ done — ${APPLY ? 'stamped' : 'would stamp'} ${stamped.length}${kept.length ? `, kept an earlier build on ${kept.length}` : ''}${notStamped.length ? `, not stamped ${notStamped.length} (the build does not hold the fix, or a commit is unknown)` : ''}`,
  );
  if (stamped.length)
    console.log(`  stamped: ${stamped.map(n => `#${n}`).join(' ')}`);
  if (notStamped.length)
    console.log(`  not stamped: ${notStamped.map(n => `#${n}`).join(' ')}`);
  for (const g of groups) {
    const left = g.members.length ? '' : ' (no member matched — check --match)';
    console.log(`  group #${g.number} (incident:${g.slug})${left}`);
  }
}

try {
  main();
  // No build commit: no issue could be checked, so the run did not do its job.
  if (unknownBuild) process.exitCode = 1;
} catch (e) {
  console.error(`❌ ${String(e.stderr || e.message).slice(0, 400)}`);
  process.exit(1);
}
