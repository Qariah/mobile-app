#!/usr/bin/env node
// @ai
//
// scripts/release-audit.mjs — the deterministic parts of the Release Auditor
// (.claude/skills/qariah-release-auditor/SKILL.md). The agent runs the devices
// and writes the verdict. This script decides what it audits, picks what it
// checks at random, and refuses a READY line that cannot be true.
//
//   node scripts/release-audit.mjs candidate --action=public-beta [--rerun] [--json]
//       exit 0 = audit this commit; exit 3 = skip, with the reason. The JSON has `mode`:
//       full (every gate), partial (re-run `gates` on the build `build` and commit `sha` of
//       the last NOT READY: the same commit with --rerun, or a later commit that changed only
//       the audit tools), or rebuild (an app change after a NOT READY: build head, run
//       `gates` = 1-4, 7 and the failed gates). Owner, 2026-12-08, D3 A.
//       A build whose version code Play holds with another file is never the candidate: head
//       is, when it has a free code (#1763).
//   node scripts/release-audit.mjs artifacts --build=<n> --ipa=<path> --aab=<path> [--out=<f>]
//       the Gate 2 store files (D4 A): each must be under ~/qariah-releases/, and the AAB must
//       have the version code <n>. Prints (or writes) the `### Artifacts` section with the
//       sha256 of each, for the report.
//   node scripts/release-audit.mjs sample --kind=artifacts|cases [--since=YYYY-MM-DD] [--n=5]
//       reads ~/qariah-releases/evidence/*/results.ndjson since the last audit verdict
//       (READY or NOT READY; before 2026-12-08: the last public beta, D1 A),
//       and prints n claims, chosen by crypto.randomInt, not by the agent.
//       An Android artifact claim also prints its android-<device>-install.txt
//       (scripts/android-evidence-install.sh), or MISSING when it is absent.
//       A claim prints its note and its "PASS (…)" text. A PASS whose result or note
//       says that a step or data did not run is PARTIAL, and is not sampled (#1342).
//   node scripts/release-audit.mjs logos [--json]
//       Gate 2 (thread retro 2026-12-13, lesson 24): fetches the logo URL of each QF OAuth
//       client (`promotion.qfClientLogos` of docs/operations/auto-sprint-policy.json), follows
//       the redirects, and needs HTTP 2xx with Content-Type image/*. Exit 0 = each logo is an
//       image (PASS); 3 = a logo is not an image (FAIL); 1 = a logo URL did not answer, or the
//       policy names none (NOT RUN). FAIL and NOT RUN both make the verdict NOT READY.
//   node scripts/release-audit.mjs holds [--json]
//       the cases that a train put on hold (owner, 2026-11-30, D1 A: a HOLD line in a
//       results.ndjson) and that have no PASS on the held build or a later one. A hold does
//       not expire. Exit 0 = none, 3 = open holds. READY is refused while one is open, and
//       the Promoter does not start a public beta (owner-reply.mjs promotion start).
//   node scripts/release-audit.mjs what-to-test --build=<n> --out=<path>
//       writes the tester text of the newest READY comment for that build.
//   node scripts/release-audit.mjs post --verdict=READY|NOT-READY --action=public-beta
//       --build=<n> --commit=<sha> --version=<x.y.z> --report-file=<path> [--dry-run]
//       posts the verdict on the Daily card. A NOT READY line names the failed gates of the
//       report table (`gates=5a,9`), for the partial re-audit (D3 A). A READY needs the
//       `### Artifacts` section (D4 A).
//       READY is refused when Play holds the version code with another file, or when Play does
//       not answer (#1763), when a QF client logo URL does not answer with an image (the
//       `logos` check), when the commit is not on qariah-main, when App Store
//       Connect already has a build at or above this number, or when Apple has
//       closed the TestFlight train of this version (a new tag is the fix).
//
// Exit 1 = a GitHub or git error, or a refused READY. Exit 2 = usage error.

import {execFileSync} from 'node:child_process';
import {randomInt} from 'node:crypto';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {dailyCardIssue} from './lib/owner-actions-facts.mjs';
import {ownerOf} from './lib/owner-replies.mjs';
import {
  ACTIONS,
  approvalReply,
  notReadyLine,
  parseEvents,
  readyLine,
  whatToTest,
} from './lib/promotion-approval.mjs';
import {ascJwt} from './lib/asc-client.mjs';
import {
  checkLogos,
  claimsFrom,
  installDirs,
  decideCandidate,
  failedGates,
  holdRefusals,
  internalBetaFlags,
  internalBetaRefusals,
  lastVerdict,
  logoRefusals,
  logoTargets,
  notReadyMeta,
  readyReportProblems,
} from './lib/release-audit.mjs';
import {
  artifactPathProblems,
  parseArtifacts,
  renderArtifacts,
  sha256File,
} from './lib/release-artifacts.mjs';
import {VERSION_SCRIPT, parseVersionCodeOffset} from './lib/build-lines.mjs';
import {
  aabVersionCode,
  listPlayBundles,
  playCodeRefusal,
} from './lib/play-version-code.mjs';
import {evidenceFiles, readOpenHolds} from './lib/evidence-holds.mjs';
import {GH_REPO, commentOnIssue, ghApi} from './lib/triage-common.mjs';
import {latestBuildNumber, trainState} from './testflight-public-beta.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const git = (...a) =>
  execFileSync('git', ['-C', here, ...a], {encoding: 'utf8'}).trim();
const root = () =>
  dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));

const argv = process.argv.slice(2);
const flags = Object.fromEntries(
  argv
    .filter(a => a.startsWith('--'))
    .map(a => {
      const m = a.match(/^--([^=]+)(?:=(.*))?$/);
      return [m[1], m[2] ?? true];
    }),
);
const [cmd] = argv.filter(a => !a.startsWith('--'));

function usage(msg) {
  console.error(`❌ ${msg}`);
  console.error(
    'usage: release-audit.mjs candidate --action=<a> [--rerun] | artifacts --build=<n> --ipa=<f> --aab=<f> [--out=<f>] | sample --kind=<artifacts|cases> [--since=<date>] [--n=5] | logos [--json] | holds [--json] | what-to-test --build=<n> --out=<f> | post --verdict=<v> --action=<a> --build=<n> --commit=<sha> --version=<x.y.z> --report-file=<f> [--dry-run]',
  );
  process.exit(2);
}

function readEvents() {
  const issue = dailyCardIssue();
  if (!issue) throw new Error('no open Daily card issue');
  const since = new Date(Date.now() - 60 * 864e5).toISOString();
  const comments = ghApi(`repos/${GH_REPO}/issues/${issue.number}/comments`, {
    query: {per_page: 100, since},
    paginate: true,
  });
  return {
    issue,
    comments,
    events: parseEvents(comments, {owner: ownerOf(GH_REPO)}),
  };
}

/** The newest public beta: its STARTED line, followed by DONE, holds the commit. */
function lastPublicBeta(events) {
  const done = events
    .filter(
      e =>
        e.kind === 'promotion' &&
        e.state === 'DONE' &&
        e.action === 'public-beta',
    )
    .pop();
  if (done) {
    const started = events
      .filter(
        e =>
          e.kind === 'promotion' &&
          e.state === 'STARTED' &&
          e.action === 'public-beta' &&
          e.build === done.build,
      )
      .pop();
    if (started && started.sha)
      return {sha: started.sha, build: done.build, date: done.at.slice(0, 10)};
  }
  // Before the Promoter: the record that ios-archive.sh writes in the main checkout.
  try {
    const j = JSON.parse(
      readFileSync(
        join(root(), 'build', 'last-public-beta-build.json'),
        'utf8',
      ),
    );
    return j.sha
      ? {
          sha: j.sha,
          build: j.build,
          date: String(j.uploaded_at || '').slice(0, 10),
        }
      : null;
  } catch {
    return null;
  }
}

function policy() {
  const p = JSON.parse(
    readFileSync(
      join(here, '..', 'docs/operations/auto-sprint-policy.json'),
      'utf8',
    ),
  );
  return p.promotion || {};
}

/** The build number that generate-version.js derives at a commit. */
const buildAt = sha =>
  Number(git('rev-list', '--count', sha)) +
  parseVersionCodeOffset(git('show', `${sha}:${VERSION_SCRIPT}`));

/**
 * Does Play already hold the version code of a candidate with another file (#1763)? Here a
 * Play error is a warning only: `post --verdict=READY` and `promotion start` check again.
 */
async function spentCodes(head, last) {
  try {
    const bundles = await listPlayBundles();
    return {
      head: playCodeRefusal({versionCode: buildAt(head), bundles}),
      last:
        last && last.build
          ? playCodeRefusal({
              versionCode: last.build,
              sha256: last.aab,
              bundles,
            })
          : null,
    };
  } catch (e) {
    console.error(
      `⚠️  Play did not answer, so the version codes are not checked: ${String(
        e.message || e,
      ).slice(0, 200)}`,
    );
    return {};
  }
}

async function main() {
  if (cmd === 'candidate') {
    if (!ACTIONS.includes(flags.action)) usage('--action is required');
    git('fetch', '-q', 'origin', 'qariah-main');
    const head = git('rev-parse', 'origin/qariah-main');
    const {events, comments} = readEvents();
    const base = lastPublicBeta(events);
    const diff = from =>
      git('diff', '--name-only', `${from}..${head}`)
        .split('\n')
        .filter(Boolean);
    const changed = base ? diff(base.sha) : null;
    // The newest verdict. After a NOT READY, the partial re-audit needs its commit, its
    // failed gates, and the paths from its commit to head (D3 A).
    let last = lastVerdict(events, flags.action);
    if (last && last.kind === 'not-ready') {
      const {body} = comments.find(c => c.id === last.id) || {};
      const meta = {
        ...notReadyMeta(body),
        aab: parseArtifacts(body).items['android-aab']?.sha256,
      };
      let since = null;
      try {
        if (meta.sha) since = diff(meta.sha);
      } catch {
        since = null; // the commit is not in this clone: audit in full
      }
      last = since ? {...last, ...meta, changed: since} : null;
    }
    const r = decideCandidate({
      action: flags.action,
      head,
      changed,
      events,
      last,
      rerun: Boolean(flags.rerun),
      spent: await spentCodes(head, last),
      everyDays: policy().publicBetaEveryDays ?? 1,
    });
    console.log(
      flags.json
        ? JSON.stringify({...r, head, base})
        : `${r.audit ? 'AUDIT' : 'SKIP'} ${head}: ${r.reason}`,
    );
    process.exit(r.audit ? 0 : 3);
  } else if (cmd === 'sample') {
    if (!['artifacts', 'cases'].includes(flags.kind))
      usage('--kind must be artifacts or cases');
    // The pool starts at the last audit verdict, not at the last public beta (owner,
    // 2026-12-08, D1 A): a day with no public beta no longer adds older evidence to it.
    let since = typeof flags.since === 'string' ? flags.since : '';
    if (!since) {
      const {events} = readEvents();
      const v = lastVerdict(events, 'public-beta');
      since = v
        ? String(v.at).slice(0, 10)
        : (lastPublicBeta(events) || {}).date || '';
    }
    const dir = join(homedir(), 'qariah-releases', 'evidence');
    const items = [];
    for (const d of existsSync(dir) ? readdirSync(dir).sort() : []) {
      const f = join(dir, d, 'results.ndjson');
      if (d.replace(/^auto-/, '') >= since && existsSync(f)) {
        const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean);
        // An Android claim also prints its install file (issue #832). A change set in a
        // sub-directory of the run (`train-<date>/cs-1143/`) has its own install file,
        // so the directory of the artifact comes first.
        const runDir = join(dir, d);
        const readInstall = (name, r) => {
          for (const dir of installDirs(r && r.artifact, runDir)) {
            const p = join(dir, name);
            if (existsSync(p)) return readFileSync(p, 'utf8');
          }
          return null;
        };
        items.push(...claimsFrom(lines, flags.kind, {readInstall}));
      }
    }
    if (!items.length) console.log('no claims to sample');
    const n = Math.min(Number(flags.n || 5), items.length);
    for (let i = 0; i < n; i++) {
      const j = i + randomInt(items.length - i);
      [items[i], items[j]] = [items[j], items[i]];
      console.log(items[i]);
    }
  } else if (cmd === 'artifacts') {
    if (!/^\d+$/.test(String(flags.build)))
      usage('artifacts needs --build=<n>');
    if (typeof flags.ipa !== 'string' || typeof flags.aab !== 'string')
      usage('artifacts needs --ipa=<path> and --aab=<path>');
    const releases = realpathSync(join(homedir(), 'qariah-releases'));
    const items = {};
    const problems = [];
    for (const [kind, path] of [
      ['ios-ipa', flags.ipa],
      ['android-aab', flags.aab],
    ]) {
      if (!existsSync(path)) {
        problems.push(`${path} does not exist`);
        continue;
      }
      const real = realpathSync(path);
      const p = artifactPathProblems(kind, real, releases);
      if (p.length) problems.push(...p);
      else items[kind] = {sha256: sha256File(real), path: real};
    }
    // The AAB must have the number of the build: the Promoter and the weekly production start
    // find it on Play by that number (#1763).
    if (items['android-aab']) {
      const code = aabVersionCode(items['android-aab'].path);
      if (code !== Number(flags.build))
        problems.push(
          `the AAB has version code ${code}, not ${flags.build}. Build it with \`android-archive.sh --bundle --prod\` and no BUILD_NUMBER`,
        );
    }
    if (problems.length) throw new Error(`refused: ${problems.join('; ')}`);
    const text = `${renderArtifacts(items)}\n`;
    if (typeof flags.out === 'string') {
      writeFileSync(flags.out, text);
      console.log(`✓ ${flags.out}`);
    } else process.stdout.write(text);
  } else if (cmd === 'logos') {
    // Gate 2: the QF sign-in screen shows these logos (lesson 24). @ai
    const results = await checkLogos(logoTargets(policy()));
    const word = {ok: 'PASS', fail: 'FAIL', 'not-run': 'NOT RUN'};
    if (flags.json) console.log(JSON.stringify({results}));
    else if (!results.length)
      console.log(`NOT RUN ${logoRefusals(results)[0]}`);
    else for (const r of results) console.log(`${word[r.state]} ${r.line}`);
    const code = results.some(r => r.state === 'fail')
      ? 3
      : !results.length || results.some(r => r.state === 'not-run')
        ? 1
        : 0;
    process.exit(code);
  } else if (cmd === 'holds') {
    const open = readOpenHolds();
    if (flags.json) console.log(JSON.stringify({open}));
    else if (!open.length) console.log('no open hold');
    else
      for (const h of open)
        console.log(
          `HOLD ${h.case}${h.part ? ` part="${h.part}"` : ''} device="${
            h.device
          }" (id ${h.deviceKey}) build="${h.build}" step="${h.step}"${
            h.issue ? ` #${h.issue}` : ''
          } proof ${h.proof} (${h.file})`,
        );
    process.exit(open.length ? 3 : 0);
  } else if (cmd === 'what-to-test') {
    if (typeof flags.out !== 'string' || !/^\d+$/.test(String(flags.build)))
      usage('what-to-test needs --build=<n> and --out=<path>');
    const {comments, events} = readEvents();
    const ready = events
      .filter(e => e.kind === 'ready' && e.build === String(flags.build))
      .pop();
    const text =
      ready && whatToTest((comments.find(c => c.id === ready.id) || {}).body);
    if (!text) throw new Error(`no What to Test text for build ${flags.build}`);
    writeFileSync(flags.out, `${text}\n`);
    console.log(`✓ ${flags.out}`);
  } else if (cmd === 'post') {
    const {verdict, action, build, commit, version} = flags;
    if (!['READY', 'NOT-READY'].includes(verdict))
      usage('--verdict must be READY or NOT-READY');
    if (!ACTIONS.includes(action)) usage('--action is required');
    if (!/^\d+$/.test(String(build))) usage('--build must be a number');
    if (!/^[0-9a-f]{40}$/.test(String(commit)))
      usage('--commit must be a full sha');
    if (typeof flags['report-file'] !== 'string')
      usage('--report-file is required');
    const report = readFileSync(flags['report-file'], 'utf8').trim();
    if (!report) usage('the report is empty');
    if (verdict === 'READY') {
      const problems = readyReportProblems(report);
      if (problems.length) throw new Error(`refused: ${problems.join('; ')}`);
      // A case that a train put on hold stays required for a public beta (D1 A).
      const held = holdRefusals(readOpenHolds());
      if (held.length) throw new Error(`refused: ${held.join('; ')}`);
      // Gate 2b: a feature that soaks in the internal beta is hidden on the candidate
      // (#1839). The flags come from this tree, the candidate commit. @ai
      const soaking = internalBetaRefusals(
        internalBetaFlags(
          readFileSync(
            join(here, '..', 'config', 'qariahFeatureFlags.ts'),
            'utf8',
          ),
        ),
        evidenceFiles(),
        build,
      );
      if (soaking.length) throw new Error(`refused: ${soaking.join('; ')}`);
      // Play must be able to take the audited AAB (#1763). Play that does not answer refuses
      // too: 5686 and 6297 failed only at the upload, after the 24-hour soak. @ai
      const code = playCodeRefusal({
        versionCode: build,
        sha256: parseArtifacts(report).items['android-aab'].sha256,
        bundles: await listPlayBundles(),
      });
      if (code) throw new Error(`refused: ${code}.`);
      // Gate 2: each QF client logo answers with an image (lesson 24). @ai
      const logos = logoRefusals(await checkLogos(logoTargets(policy())));
      if (logos.length) throw new Error(`refused: ${logos.join('; ')}`);
      git('fetch', '-q', 'origin', 'qariah-main');
      try {
        git('merge-base', '--is-ancestor', commit, 'origin/qariah-main');
      } catch {
        throw new Error(`refused: ${commit} is not on origin/qariah-main`);
      }
      if (!/^\d+\.\d+\.\d+$/.test(String(version)))
        usage('READY needs --version=<x.y.z>');
      const jwt = ascJwt();
      const top = await latestBuildNumber(jwt);
      if (Number(build) <= top)
        throw new Error(
          `refused: build ${build} is not above ${top}, the newest build on com.qariah.app. TestFlight would refuse it.`,
        );
      const train = await trainState(version, jwt);
      if (train.closed)
        throw new Error(
          `refused: the TestFlight train ${version} is closed (App Store state ${train.state}). Tag the next version on this commit.`,
        );
    }
    // A NOT READY names its failed gates, so the next audit re-runs only those (D3 A).
    const gates = failedGates(report);
    const first =
      verdict === 'READY'
        ? readyLine({action, build, sha: commit})
        : `${notReadyLine({action, build})} commit=${commit}${
            gates.length ? ` gates=${gates.join(',')}` : ''
          }`;
    const ask =
      verdict === 'READY'
        ? `\n\n---\n\n**To publish at once, add this exact comment on this issue:**\n\n\`\`\`\n${approvalReply(
            {action, build},
          )}\n\`\`\`\n\nWith no reply, this public beta goes out by itself 24 hours after this comment, when nothing marked it unstable in that time: no NOT READY line, no hold, and no open \`anomaly\` or \`incident:*\` issue (owner, 2026-12-12, D2). The reply above publishes it at once. To stop it: \`hold public-beta ${build}\`. The Dispatcher starts the Promoter within 30 minutes.`
        : '';
    const body = `${first}\n\n${report}${ask}`;
    if (flags['dry-run']) {
      console.log(`[dry-run] would comment:\n${body}`);
    } else {
      const issue = dailyCardIssue();
      if (!issue) throw new Error('no open Daily card issue');
      console.log(`✓ ${commentOnIssue(issue.number, body)}`);
    }
  } else {
    usage(cmd ? `unknown command "${cmd}"` : 'no command');
  }
}

main().catch(e => {
  console.error(`❌ ${String(e.message || e).slice(0, 300)}`);
  process.exit(1);
});
