#!/usr/bin/env node
// @ai
//
// scripts/owner-reply.mjs — Omar's replies to the daily triage.
// ---------------------------------------------------------------------------
// A reply that Omar types in a run's session is lost when the session ends:
// the next run is a new session. This script keeps it as a comment
// `owner-reply: <text>` on the open `Daily card` issue, where every run reads
// it (scripts/lib/owner-replies.mjs explains the rule).
//
//   node scripts/owner-reply.mjs list [--days=30] [--json]
//   node scripts/owner-reply.mjs post --text-file=<path> [--dry-run]
//   node scripts/owner-reply.mjs post --text='share fixed' [--dry-run]
//
// `list` prints each reply with its date, and the reply phrase it matches
// (docs/operations/owner-actions.json → replies): `applied` when
// scripts/owner-actions.mjs applies its effect, `a session must act` when the
// phrase needs a pull request. `post` writes one comment. Shadow mode refuses
// it (scripts/run-start.sh triage --shadow). REST only, so it works in Claude
// Cloud. Exit 0 = done, 1 = GitHub error or refusal, 2 = usage error.
//
// The public-beta and production approval (scripts/lib/promotion-approval.mjs):
//
//   node scripts/owner-reply.mjs promotion list [--json]
//   node scripts/owner-reply.mjs promotion next --action=public-beta|prod [--write] [--json]
//   node scripts/owner-reply.mjs promotion start    (a public beta: refused while a train hold
//                                                   is open, scripts/release-audit.mjs holds)
//   node scripts/owner-reply.mjs promotion end --state=DONE|FAILED [--note=<text>]
//   node scripts/owner-reply.mjs promotion verify [--artifact=<abs path>]
//   node scripts/owner-reply.mjs promotion due [--mark] [--json]
//
// Auto public beta (owner, 2026-12-08, D5 A; soak, owner 2026-12-12, D2): with
// `promotion.publicBetaAuto` on (read from origin/qariah-main), a READY public beta is approved
// when it finished its 24-hour soak on the internal beta clean: no owner hold, no NOT READY line,
// and no open `anomaly` or `incident:*` issue opened since its READY line. The file then says
// `mode: auto`. `next`, `start`, `verify` and `due` all run the issue check (autoSoakFailure).
// `due` is the Dispatcher's check, every 30 minutes: exit 0 when a public beta is approved now
// (an owner `go`, or the soak ended clean) and no start was triggered for it in the last
// TRIGGER_HOURS hours; exit 3 when not. It also answers 3, and marks nothing, while another run
// holds the Mac (.claude/.autonomous-run): the Promoter would only skip, and the trigger would
// be used up for TRIGGER_HOURS (#1757).
// `--mark` records the trigger in <main checkout>/.claude/.promoter-trigger.
// Build once (D4 A): `verify --artifact=<path>` also checks that the file is the store file
// that the READY comment names (`### Artifacts`: the path and the sha256). The publish guard
// runs it before each upload of an audited file.
//
// `next` finds the newest approved build (exit 3 = none) and, with --write,
// writes <main checkout>/.claude/.promotion-approval. It also closes a publish
// whose run died: it posts the FAILED line, and exits 4, so that Omar hears. `start` posts the STARTED
// line, which uses up the reply. `verify` is the publish guard's check: it reads
// the file, reads GitHub again, and prints `<action> <build> <sha>`. `post`
// refuses the approval text: Omar writes that comment himself.
//
// `next --action=prod` takes an owner `go prod` reply first. With none, it takes the weekly
// production candidate (Graph v2, D5 A; `weeklyProduction` in the policy) when it is
// approved, and the file then says `mode: weekly`. scripts/weekly-prod.mjs posts the PLANNED
// notice that this path needs.

import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  dailyCardIssue,
  loadOwnerActions,
  readOwnerReplies,
} from './lib/owner-actions-facts.mjs';
import {PREFIX, replyLine} from './lib/owner-replies.mjs';
import {
  ACTIONS,
  candidates,
  evaluateWeekly,
  isApprovalText,
  nextApproved,
  promotionLine,
  verifyFile,
  weeklyCandidate,
} from './lib/promotion-approval.mjs';
import {
  autoSoakFailure,
  readAutoRule,
  readCardEvents,
  readWeeklyRule,
  weeklyClean,
} from './lib/weekly-io.mjs';
import {
  checkArtifact,
  parseArtifacts,
  sha256File,
} from './lib/release-artifacts.mjs';
import {readPolicy} from './lib/auto-sprint-policy.mjs';
import {macHeld, readMarker} from './lib/pipeline-watchdog.mjs';
import {readOpenHolds} from './lib/evidence-holds.mjs';
import {promotionHoldRefusal} from './lib/release-audit.mjs';
import {
  DAILY_CARD_TITLE,
  GH_REPO,
  commentOnIssue,
  ghApi,
} from './lib/triage-common.mjs';

const argv = process.argv.slice(2);
const flags = Object.fromEntries(
  argv
    .filter(a => a.startsWith('--'))
    .map(a => {
      const m = a.match(/^--([^=]+)(?:=(.*))?$/);
      return [m[1], m[2] ?? true];
    }),
);
const [cmd, sub] = argv.filter(a => !a.startsWith('--'));

function usage(msg) {
  console.error(`❌ ${msg}`);
  console.error(
    'usage: owner-reply.mjs list [--days=N] [--json] | post (--text-file=<path> | --text=<text>) [--dry-run] | promotion (list | next --action=<a> [--write] | start | end --state=<s> | verify [--artifact=<f>] | due [--mark] [--json])',
  );
  process.exit(2);
}

function cardIssueOrExit(issue) {
  if (issue) return issue;
  console.error(`❌ no open issue "${DAILY_CARD_TITLE}" (label ops)`);
  process.exit(1);
}

// The file lives in the main checkout, like .claude/.autonomous-run.
function approvalPath() {
  const here = dirname(fileURLToPath(import.meta.url));
  const common = execFileSync(
    'git',
    ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    {encoding: 'utf8'},
  ).trim();
  return join(dirname(common), '.claude', '.promotion-approval');
}

function readApproval() {
  const p = approvalPath();
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function readEvents() {
  const r = readCardEvents();
  return r;
}

// Weekly production (Graph v2, D5 A): the `weeklyProduction` block of the policy, raised to
// the floors of the rule (WEEKLY_FLOOR). A missing or unreadable block = no weekly path.
// The weekly rule comes from origin/qariah-main after a fetch, never from the working tree: an
// edit of the file in a checkout must not turn the standing approval on (review of D5).
const HERE = dirname(fileURLToPath(import.meta.url));
const TREE = join(HERE, '..');
const readWeekly = () => readWeeklyRule(TREE);
const readAuto = () => readAutoRule(TREE);
// The Dispatcher starts the Promoter at most once in this many hours for one build. A Promoter
// run has a wall clock of 5 hours (STALE_RUN_HOURS is 6).
const TRIGGER_HOURS = 6;
function triggerPath() {
  return join(dirname(approvalPath()), '.promoter-trigger');
}

// The clean checks of a weekly approval (scripts/lib/weekly-clean.mjs). They run at next,
// start and verify, so the publish guard runs them on each production command. → '' = clean.
function weeklyDirty(w, ctx) {
  return weeklyClean({
    tree: TREE,
    w,
    comments: ctx.comments,
    owner: ctx.owner,
    events: ctx.events,
  }).failure;
}

// The soak check of an auto public beta (D2): '' = clean. An owner `go` needs no soak.
function autoDirty(next) {
  if (!next || next.mode !== 'auto') return '';
  return autoSoakFailure({tree: TREE, ready: next.ready});
}

function promotion() {
  const weekly = readWeekly();
  const auto = readAuto();
  if (sub === 'list') {
    const {events} = readEvents();
    const list = candidates(events, {auto});
    const w = weeklyCandidate(events, {rule: weekly});
    if (w) list.push(w);
    const ignored = events.filter(e => e.kind === 'ignored');
    if (flags.json) {
      console.log(JSON.stringify({candidates: list, ignored}));
      return;
    }
    console.log(`PROMOTION CANDIDATES: ${list.length || 'none'}`);
    for (const c of list)
      console.log(`  ${c.action} ${c.build}: ${c.state} (${c.reason})`);
    for (const e of ignored)
      console.log(`  ignored ${e.at.slice(0, 10)} "${e.text}": ${e.reason}`);
  } else if (sub === 'next') {
    if (!ACTIONS.includes(flags.action))
      usage(`--action must be one of ${ACTIONS.join(', ')}`);
    const ctx = readEvents();
    const {issue, events} = ctx;
    const stale = candidates(events, {auto}).find(
      c => c.action === flags.action && c.state === 'stale',
    );
    if (stale) {
      const url = commentOnIssue(
        issue.number,
        `${promotionLine({
          state: 'FAILED',
          action: stale.action,
          build: stale.build,
        })} the run stopped with no end line (${
          stale.reason
        }). Check which store has the build.`,
      );
      rmSync(approvalPath(), {force: true});
      console.log(
        `FAILED ${stale.action} ${stale.build}: the run died. ${url}`,
      );
      process.exit(4);
    }
    const next = nextApproved(events, {action: flags.action, weekly, auto});
    if (!next) {
      if (flags.json) console.log('null');
      else console.log(`no approved ${flags.action} build`);
      process.exit(3);
    }
    if (next.mode === 'weekly') {
      const dirty = weeklyDirty(next, ctx);
      if (dirty) {
        console.error(`weekly ${next.build} is not clean: ${dirty}`);
        process.exit(3);
      }
    }
    const unstable = autoDirty(next);
    if (unstable) {
      console.error(
        `auto public-beta ${next.build} is not stable: ${unstable}`,
      );
      process.exit(3);
    }
    const file = {
      ...(next.mode === 'weekly' || next.mode === 'auto'
        ? {mode: next.mode}
        : {}),
      action: next.action,
      build: next.build,
      sha: next.ready.sha,
      approvalId: next.approval.id,
      approvalUrl: next.approval.url,
      approvedAt: next.approval.at,
      readyUrl: next.ready.url,
      readyId: next.ready.id,
    };
    if (flags.write)
      writeFileSync(approvalPath(), `${JSON.stringify(file, null, 2)}\n`);
    console.log(
      flags.json
        ? JSON.stringify(file)
        : `approved: ${file.action} ${file.build} ${file.sha} (${file.approvalUrl})`,
    );
  } else if (sub === 'start') {
    const file = readApproval();
    if (!file)
      throw new Error('no approval file: run `promotion next --write`');
    // A case that a train put on hold stays required for a public beta (owner, 2026-11-30,
    // D1 A). Before the point of no return, so a refusal uses up nothing.
    const held = promotionHoldRefusal(file.action, readOpenHolds());
    if (held) throw new Error(held);
    const ctx = readEvents();
    const {issue, events} = ctx;
    const next = nextApproved(events, {action: file.action, weekly, auto});
    if (
      !next ||
      (next.mode || '') !== (file.mode || '') ||
      next.build !== String(file.build) ||
      next.approval.id !== file.approvalId
    )
      throw new Error(`${file.action} ${file.build} is no longer approved`);
    if (next.mode === 'weekly') {
      const dirty = weeklyDirty(next, ctx);
      if (dirty) throw new Error(`weekly ${file.build} is not clean: ${dirty}`);
    }
    const unstable = autoDirty(next);
    if (unstable)
      throw new Error(
        `auto public-beta ${file.build} is not stable: ${unstable}`,
      );
    // Play must be able to take the audited AAB (#1763). 5686 and 6297 failed at the upload,
    // after the point of no return. Production uses the bundle that Play already holds.
    if (file.action === 'public-beta') {
      const ready = ctx.comments.find(c => c.id === file.readyId);
      const aab = parseArtifacts(ready && ready.body).items['android-aab'];
      try {
        execFileSync(
          'node',
          [
            join(TREE, 'scripts', 'play-version-code.mjs'),
            'check',
            `--version-code=${file.build}`,
            ...(aab ? [`--sha256=${aab.sha256}`] : []),
          ],
          {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']},
        );
      } catch (e) {
        throw new Error(
          `public-beta ${file.build} did not start: ${String(
            e.stderr || e.message,
          ).trim()}`,
        );
      }
    }
    const posted = ghApi(`repos/${GH_REPO}/issues/${issue.number}/comments`, {
      method: 'POST',
      body: {
        body: `${promotionLine({
          state: 'STARTED',
          action: file.action,
          build: file.build,
        })} commit=${file.sha}`,
      },
    });
    file.startedId = posted.id;
    writeFileSync(approvalPath(), `${JSON.stringify(file, null, 2)}\n`);
    console.log(`✓ ${posted.html_url}`);
  } else if (sub === 'end') {
    if (!['DONE', 'FAILED'].includes(flags.state))
      usage('--state must be DONE or FAILED');
    const file = readApproval();
    if (!file || !file.startedId)
      throw new Error('no started publish in the approval file');
    const issue = cardIssueOrExit(dailyCardIssue());
    const note = typeof flags.note === 'string' ? ` ${flags.note}` : '';
    const url = commentOnIssue(
      issue.number,
      `${promotionLine({
        state: flags.state,
        action: file.action,
        build: file.build,
      })}${note}`,
    );
    rmSync(approvalPath(), {force: true});
    console.log(`✓ ${url}`);
  } else if (sub === 'verify') {
    const ctx = readEvents();
    const {events} = ctx;
    const file = readApproval();
    const r = verifyFile(file, events, {weekly, auto});
    if (!r.ok) {
      console.error(r.reason);
      process.exit(1);
    }
    if (typeof flags.artifact === 'string') {
      // D4 A: the file must be the store file of the READY comment, by path and sha256.
      const path = flags.artifact;
      const kind = path.endsWith('.ipa')
        ? 'ios-ipa'
        : path.endsWith('.aab')
        ? 'android-aab'
        : '';
      const ready =
        ctx.comments.find(c => c.id === file.readyId) ||
        ctx.comments.find(c => c.html_url === file.readyUrl);
      const expected = ready
        ? parseArtifacts(ready.body).items[kind]
        : undefined;
      let sha = '';
      try {
        sha = existsSync(path) ? sha256File(path) : '';
      } catch {
        sha = '';
      }
      const c = sha
        ? checkArtifact({kind, path, sha256: sha, expected})
        : {ok: false, reason: `${path} cannot be read`};
      if (!kind || !c.ok) {
        console.error(kind ? c.reason : `${path} is not an .ipa or an .aab`);
        process.exit(1);
      }
    }
    if (file.mode === 'weekly') {
      const w = evaluateWeekly(events, {build: file.build, rule: weekly});
      const dirty = weeklyDirty(w, ctx);
      if (dirty) {
        console.error(`weekly ${file.build} is not clean: ${dirty}`);
        process.exit(1);
      }
    }
    if (file.mode === 'auto') {
      const unstable = autoSoakFailure({
        tree: TREE,
        ready: events.find(e => e.kind === 'ready' && e.id === file.readyId),
      });
      if (unstable) {
        console.error(
          `auto public-beta ${file.build} is not stable: ${unstable}`,
        );
        process.exit(1);
      }
    }
    console.log(`${r.action} ${r.build} ${r.sha}`);
  } else if (sub === 'due') {
    // The Dispatcher's check (D5 A). Read only, except --mark.
    const {events} = readEvents();
    const next = nextApproved(events, {action: 'public-beta', auto});
    if (!next) {
      const waiting = candidates(events, {auto}).find(
        c => c.action === 'public-beta' && c.state === 'waiting',
      );
      console.log(
        flags.json
          ? 'null'
          : waiting
          ? `not due: public-beta ${waiting.build} ${waiting.reason}`
          : 'not due: no approved public beta',
      );
      process.exit(3);
    }
    const unstable = autoDirty(next);
    if (unstable) {
      console.log(
        flags.json
          ? 'null'
          : `not due: public-beta ${next.build} is not stable: ${unstable}`,
      );
      process.exit(3);
    }
    const marker = readMarker(dirname(dirname(approvalPath())));
    const {staleMarkerHours} = readPolicy().runLimits || {};
    if (macHeld(marker, {now: Date.now(), staleHours: staleMarkerHours})) {
      console.log(
        flags.json
          ? 'null'
          : `not due: the ${marker.task} run holds the Mac; public-beta ${next.build} waits for its end`,
      );
      process.exit(3);
    }
    let last = null;
    try {
      last = JSON.parse(readFileSync(triggerPath(), 'utf8'));
    } catch {
      last = null;
    }
    const hours = last ? (Date.now() - Date.parse(last.at)) / 36e5 : Infinity;
    if (last && last.build === next.build && hours < TRIGGER_HOURS) {
      console.log(
        flags.json
          ? 'null'
          : `not due: the Promoter was started for public-beta ${
              next.build
            } ${hours.toFixed(1)} hours ago`,
      );
      process.exit(3);
    }
    if (flags.mark)
      writeFileSync(
        triggerPath(),
        `${JSON.stringify({
          build: next.build,
          at: new Date().toISOString(),
        })}\n`,
      );
    const out = {
      action: 'public-beta',
      build: next.build,
      mode: next.mode || 'owner',
      reason: next.reason,
    };
    console.log(
      flags.json
        ? JSON.stringify(out)
        : `due: public-beta ${out.build} (${out.mode}): ${out.reason}`,
    );
  } else {
    usage(sub ? `unknown promotion command "${sub}"` : 'no promotion command');
  }
}

try {
  if (cmd === 'promotion') {
    promotion();
  } else if (cmd === 'list') {
    const days = flags.days === undefined ? 30 : Number(flags.days);
    if (!Number.isFinite(days) || days < 1) usage('--days must be 1 or more');
    const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
    const {issue, replies} = readOwnerReplies();
    cardIssueOrExit(issue);
    const recent = replies.filter(r => r.date >= from);
    if (flags.json) {
      console.log(JSON.stringify({issue: issue.number, from, replies: recent}));
    } else {
      const phrases = (loadOwnerActions() || {}).replies || [];
      console.log(
        `OWNER REPLIES · ${DAILY_CARD_TITLE} #${
          issue.number
        } · since ${from}: ${recent.length || 'none'}`,
      );
      for (const r of recent) console.log(`  ${replyLine(r, phrases)}`);
    }
  } else if (cmd === 'post') {
    let text;
    if (typeof flags['text-file'] === 'string')
      text = readFileSync(flags['text-file'], 'utf8');
    else if (typeof flags.text === 'string') text = flags.text;
    else usage('post needs --text-file=<path> or --text=<text>');
    text = text.trim();
    if (!text) usage('the reply is empty');
    if (text.length > 2000) usage('the reply is longer than 2000 characters');
    if (isApprovalText(text)) {
      console.error(
        '❌ a session must not post a release approval. Omar writes this comment himself on the Daily card.',
      );
      process.exit(1);
    }
    const body = `${PREFIX} ${text}`;
    const issue = cardIssueOrExit(dailyCardIssue());
    if (flags['dry-run']) {
      console.log(`[dry-run] would comment on #${issue.number}:\n${body}`);
    } else {
      console.log(`✓ ${commentOnIssue(issue.number, body)}`);
    }
  } else {
    usage(cmd ? `unknown command "${cmd}"` : 'no command');
  }
} catch (e) {
  console.error(`❌ ${String(e.message || e).slice(0, 300)}`);
  process.exit(1);
}
