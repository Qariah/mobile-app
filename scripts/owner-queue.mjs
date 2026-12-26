#!/usr/bin/env node
// @ai
//
// scripts/owner-queue.mjs — the owner queue: one issue for each question or finding.
// ---------------------------------------------------------------------------
// A scheduled run never asks a question in its session, and never leaves a
// finding as prose in its report. It files the item here. The Steward
// (.claude/routines/qariah-steward.md, a cloud routine every 4 hours) reads
// the open queue and answers it, fixes it, hands it to the Fixer, or
// escalates it to the owner. The rules are in scripts/lib/owner-queue.mjs.
//
//   node scripts/owner-queue.mjs ask --kind=decision|action|info --title=<text> \
//        --body-file=<path> [--reply=<the exact reply text> | --reply-kind=promotion --build=<n>] \
//        [--due=<ISO>] \
//        [--run=<task>] [--issue=<n>] [--key=<a-z0-9->] [--priority=P0|P1|P2] [--dry-run] \
//        [--do=<one line: what the owner does>] [--not-before=build>N|<ISO date>] \
//        [--blocks=<steps, for example audit,promote>] [--session=<local_…>] \
//        [--vault-field=NAME[,NAME]] [--device-probe-override=<reason>]
//   node scripts/owner-queue.mjs list [--json] [--kind=<k>]
//   node scripts/owner-queue.mjs answer <n> --by=steward|owner --text-file=<path> [--dry-run]
//   node scripts/owner-queue.mjs handover <n> --text-file=<path> [--dry-run]
//   node scripts/owner-queue.mjs escalate <n> [--dry-run]
//   node scripts/owner-queue.mjs disk <n> [--json] [--answer] [--dry-run]
//   node scripts/owner-queue.mjs needs-you [--json]
//
// `ask` files one issue with the label `owner-queue` and the kind, with the
// marker `<!-- owner-queue:<key> -->` (the key is `--key`, or a slug of the
// title). An open issue with the same key is updated, not duplicated.
// `--issue=<n>` updates that issue. `--reply-kind=promotion --build=<n>` makes
// the script write the public-beta approval reply for build <n>, from the
// same source that the Promoter reads. The publish guard denies a command
// that holds the approval text, so a run must not pass it in `--reply` (#835). `answer` records the answer as a comment
// and closes the issue. `handover` records the Steward's answer, removes the
// `owner-queue` label and keeps the issue OPEN with `loop-actionable`, so the
// Fixer's queue (open issues only) gets it. `escalate` assigns the repository owner and adds the
// label `escalated` (the Steward does this for an owner-only item, with one
// email). `needs-you` prints the card's `NEEDS YOU` lines from the open
// `decision` and `action` items.
// `--do`, `--not-before` and `--blocks` feed the "Needs you" box of the ops
// console's Pipeline page (scripts/lib/pipeline-flow.mjs): the one-line task,
// the condition before which the item waits under "Later", and the steps that
// it blocks (collect, triage, steward, fix, integrate, audit, go, promote, ramp, close).
// `escalate` checks the state first (@ai 2026-11-30, work order #1332): it refuses a
// disk shortfall (the Disk Janitor's work; the owner gets only the janitor's own
// decision item), and a late-record item whose run opened a records PR that waits to
// merge (#1317, #1328). `disk <n>` prints the Steward's answer to a disk shortfall
// item from the live state (the Mac's newest `run-health … freeGB=` line on the Daily
// card, the janitor's open decision item), and `--answer` records it and closes the item.
// `--session=<local_…>` (Graph v2, Owner Inbox) is the id of the interactive
// session that asks (mcp__ccd_session_mgmt__get_session "self"). The body gets
// a `- session:` line and the issue the label `from:session`. A P0 or P1 from a
// session is escalated at once (the assignment and the label `escalated`, so
// urgent-email.mjs emails it), because the session waits now. The Dispatcher
// (scripts/dispatcher.mjs, on the Mac) delivers the answer to that session.
//
// `--vault-field=NAME` (owner, 2026-12-20, #1864): the owner must save the setting NAME in
// 1Password. The Mac sees it within 20 minutes (scripts/vault-watch.mjs), adds it to the vault
// map and closes the item. When an agent has work to do after that, put it in the body under
// the heading `## Next steps for an agent`: the item then goes to a session, which closes it.
//
// A device ask (an ask that says the Pixel 3, the Galaxy A10s, the test iPhone or
// the emulator is absent, or that the owner must attach it) runs the device probe
// first: `adb devices` and `xcrun xctrace list devices` (scripts/lib/device-ask-probe.mjs,
// @ai #1650 lesson 7). When the probe shows the device, `ask` refuses with exit 1 and
// quotes the probe output. `--device-probe-override=<reason>` files it anyway (the
// phone is attached but locked); the body then quotes the probe output. The probe
// is local, so a dry run runs it too. QARIAH_DEVICE_PROBE_FILE=<json> gives canned
// probe output (the tests).
//
// REST only (scripts/lib/triage-common.mjs), so it works on the Mac and in a
// cloud session. Shadow mode refuses every write. Exit 0 = done, 1 = GitHub
// error or refusal, 2 = usage error.

import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DAILY_CARD_TITLE,
  GH_REPO,
  addIssueLabels,
  closeIssue,
  commentOnIssue,
  createIssue,
  getIssue,
  ghApi,
  isShadowRun,
  listIssues,
  removeIssueLabel,
  updateIssue,
  upsertLabel,
} from './lib/triage-common.mjs';
import {
  LABEL,
  DISK_JANITOR_KEY,
  ESCALATED_LABEL,
  FIXER_LABEL,
  diskFloorOf,
  diskPlan,
  escalateRefusal,
  escalatesOnAsk,
  isDiskShortfall,
  lateRecordOf,
  macFreeReadings,
  QUEUE_PALETTE,
  answerBody,
  handoverRefusal,
  keyOf,
  labelsFor,
  needsYouLines,
  parseQueueIssue,
  renderBody,
  sortQueue,
  validateAsk,
} from './lib/owner-queue.mjs';
import {ownerOf} from './lib/owner-replies.mjs';
import {
  OVERRIDE_FLAG,
  PROBE_FILE_ENV,
  checkDeviceAsk,
  probeFromFile,
  probeSection,
  refusalText,
  runProbe,
} from './lib/device-ask-probe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const flags = Object.fromEntries(
  argv
    .filter(a => a.startsWith('--'))
    .map(a => {
      // `s`: the weekly unblock pass gives a --reply with line breaks (#1692).
      const m = a.match(/^--([^=]+)(?:=(.*))?$/s);
      return [m[1], m[2] ?? true];
    }),
);
const [cmd, num] = argv.filter(a => !a.startsWith('--'));
const DRY = !!flags['dry-run'];

function usage(msg) {
  if (msg) console.error(`❌ ${msg}`);
  console.error(
    [
      'usage:',
      '  owner-queue.mjs ask --kind=decision|action|info --title=<text> --body-file=<path>',
      '        [--reply=<text> | --reply-kind=promotion --build=<n>] [--due=<ISO>] [--run=<task>] [--issue=<n>] [--key=<k>] [--priority=P0|P1|P2] [--dry-run]',
      '        [--do=<text>] [--not-before=build>N|<ISO>] [--blocks=<step,step>] [--session=<local_…>] [--vault-field=NAME[,NAME]]',
      '        [--device-probe-override=<reason>]',
      '  owner-queue.mjs list [--json] [--kind=<k>]',
      '  owner-queue.mjs answer <n> --by=steward|owner --text-file=<path> [--dry-run]',
      '  owner-queue.mjs handover <n> --text-file=<path> [--dry-run]',
      '  owner-queue.mjs escalate <n> [--dry-run]',
      '  owner-queue.mjs disk <n> [--json] [--answer] [--dry-run]',
      '  owner-queue.mjs needs-you [--json]',
    ].join('\n'),
  );
  process.exit(2);
}

const str = k => (typeof flags[k] === 'string' ? flags[k] : undefined);

function openQueue() {
  return listIssues({state: 'open', labels: LABEL, limit: 500}).map(
    parseQueueIssue,
  );
}

function ensureQueueLabels(labels) {
  if (DRY) return;
  for (const l of labels) {
    try {
      upsertLabel(l, QUEUE_PALETTE[l] || 'ededed');
    } catch {
      /* exists, or a race */
    }
  }
}

function ask() {
  let body;
  const bodyFile = str('body-file');
  if (!bodyFile) usage('ask needs --body-file=<path>');
  try {
    body = readFileSync(bodyFile, 'utf8');
  } catch (e) {
    usage(`cannot read ${bodyFile}: ${e.code || e.message}`);
  }
  const v = validateAsk({
    kind: str('kind'),
    title: str('title'),
    body,
    reply: str('reply'),
    replyKind: flags['reply-kind'],
    build: flags.build,
    due: str('due'),
    run: str('run'),
    key: str('key'),
    priority: str('priority'),
    issue: flags.issue === undefined ? undefined : Number(flags.issue),
    do: str('do'),
    notBefore: str('not-before'),
    blocks: str('blocks'),
    session: str('session'),
    vaultField: flags['vault-field'] === true ? '' : str('vault-field'),
  });
  if (!v.ok) usage(v.errors.join('; '));
  const f = v.fields;
  const asked = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  deviceProbe(f, asked);
  const text = renderBody({...f, asked});
  const labels = labelsFor(f);
  // @ai A disk shortfall from a session is not pushed to the owner: the session is on
  // the Mac, so it runs the janitor itself.
  if (f.session && isDiskShortfall(f))
    console.log(
      "· a disk shortfall is not escalated: run `node scripts/disk-janitor.mjs --now --target-gb=build` on the Mac. The owner gets only the janitor's own decision item.",
    );

  // A dry run reads nothing: it prints what it would file.
  if (DRY) {
    console.log(
      `· DRY RUN — would file (or update the open issue with key ${
        f.key
      }) [${labels.join(', ')}] "${f.title}"`,
    );
    console.log(text);
    if (escalatesOnAsk(f))
      console.log(
        `· DRY RUN — would escalate it at once (a ${f.priority} from ${f.session})`,
      );
    return;
  }
  // The issue to update: --issue, else the open issue with this key.
  let target = null;
  if (f.issue) {
    const i = getIssue(f.issue);
    if (i.state !== 'open') usage(`#${f.issue} is not open`);
    target = i;
  } else {
    target =
      listIssues({state: 'open', labels: LABEL, limit: 500}).find(
        i => keyOf(i.body) === f.key,
      ) || null;
  }
  ensureQueueLabels(labels);
  if (target) {
    updateIssue(target.number, {title: f.title, body: text});
    addIssueLabels(target.number, labels);
    commentOnIssue(
      target.number,
      `Asked again${
        f.run ? ` by the ${f.run} run` : ''
      } on ${asked}. The body is updated.`,
    );
    console.log(`✓ updated #${target.number} ${target.url}`);
  } else {
    target = createIssue({title: f.title, body: text, labels});
    console.log(`✓ filed #${target.number} ${target.url}`);
  }
  if (escalatesOnAsk(f)) {
    const already = (target.labels || []).some(
      l => (typeof l === 'string' ? l : l.name) === ESCALATED_LABEL,
    );
    if (already) console.log(`· #${target.number} is already escalated`);
    else escalateIssue(target.number);
  }
  console.log(`#${target.number}`);
}

function readBroker() {
  try {
    return JSON.parse(
      readFileSync(
        join(ROOT, 'docs/operations/auto-sprint-policy.json'),
        'utf8',
      ),
    ).deviceBroker;
  } catch {
    return null;
  }
}

// @ai #1650 lesson 7: a device ask does not reach the owner when the device answers
// the probe. A hook item (`--run=hook`) reports a stopped run: it quotes the run's last
// message, so it is not a device ask.
function deviceProbe(f, at) {
  const override = flags[OVERRIDE_FLAG];
  if (override === true || (typeof override === 'string' && !override.trim()))
    usage(`--${OVERRIDE_FLAG} needs a reason: --${OVERRIDE_FLAG}="<reason>"`);
  if (f.run === 'hook') return;
  const broker = readBroker();
  if (!broker) return;
  const file = process.env[PROBE_FILE_ENV];
  const check = checkDeviceAsk({
    title: f.title,
    body: f.body,
    key: f.key,
    broker,
    probe: file ? probeFromFile(file) : runProbe,
  });
  if (!check.targets.length) {
    if (override)
      console.log(
        `· --${OVERRIDE_FLAG}: this ask names no absent device, so the flag does nothing.`,
      );
    return;
  }
  if (check.present.length && !override) {
    console.error(refusalText(check));
    process.exit(1);
  }
  if (check.present.length)
    console.log(
      `· --${OVERRIDE_FLAG}: the probe shows ${check.present
        .map(d => d.label)
        .join(', ')}; the body quotes the probe output.`,
    );
  f.body = `${String(f.body).trimEnd()}\n\n${probeSection(check, {
    at,
    override: check.present.length ? override : undefined,
  })}\n`;
}

function list() {
  let items = sortQueue(openQueue());
  const kind = str('kind');
  if (kind) items = items.filter(i => i.kind === kind);
  if (flags.json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (!items.length) {
    console.log('owner queue: empty');
    return;
  }
  for (const i of items)
    console.log(
      `#${i.number} [${i.kind}${i.priority === 'P2' ? '' : ` ${i.priority}`}${
        i.escalated ? ' escalated' : ''
      }]${i.run ? ` ${i.run}` : ''}${
        i.due ? ` due ${i.due.slice(0, 10)}` : ''
      } · ${i.title}`,
    );
}

function answer() {
  const n = Number(num);
  if (!Number.isInteger(n) || n <= 0) usage('answer needs an issue number');
  const file = str('text-file');
  if (!file) usage('answer needs --text-file=<path>');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    usage(`cannot read ${file}: ${e.code || e.message}`);
  }
  let body;
  try {
    body = answerBody({
      by: str('by'),
      text,
      at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
  } catch (e) {
    usage(e.message);
  }
  const issue = getIssue(n);
  if (!(issue.labels || []).some(l => l.name === LABEL))
    usage(`#${n} is not an owner-queue issue`);
  if (DRY) {
    console.log(`· DRY RUN — would answer and close #${n}:\n---\n${body}\n---`);
    return;
  }
  // The owner's own words keep the owner's login; a Steward answer goes as the bot
  // (scripts/lib/gh-identity.mjs). The Dispatcher delivers only an owner answer. @ai
  closeIssue(n, {
    reason: 'completed',
    comment: body,
    as: str('by') === 'owner' ? 'owner' : undefined,
  });
  console.log(`✓ answered and closed #${n} ${issue.url}`);
}

// A hand-over to the Fixer: the answer comment, then the `owner-queue` label
// comes off and the issue stays OPEN with `loop-actionable`, so the Fixer's
// queue (open issues only) gets it, and the Steward does not read it again.
function handover() {
  const n = Number(num);
  if (!Number.isInteger(n) || n <= 0) usage('handover needs an issue number');
  const file = str('text-file');
  if (!file) usage('handover needs --text-file=<path>');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    usage(`cannot read ${file}: ${e.code || e.message}`);
  }
  let body;
  try {
    body = answerBody({
      by: 'steward',
      text,
      at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
  } catch (e) {
    usage(e.message);
  }
  const issue = getIssue(n);
  const why = handoverRefusal(issue);
  if (why) {
    console.error(`owner-queue: REFUSED handover of #${n}: ${why}`);
    process.exit(1);
  }
  if (DRY) {
    console.log(
      `· DRY RUN — would comment on #${n}, remove the label ${LABEL}, and keep it open for the Fixer:\n---\n${body}\n---`,
    );
    return;
  }
  commentOnIssue(n, body);
  removeIssueLabel(n, LABEL);
  console.log(
    `✓ handed #${n} to the Fixer: label ${LABEL} removed, ${FIXER_LABEL} kept, issue open ${issue.url}`,
  );
}

// @ai The live state of a late-record item (REST only): the records PRs that wait to
// merge, and the newest record on qariah-main when the record is on time now. A read
// that fails returns no state, with a warning: the check must not block a real miss.
// The record rules load only here, so `ask` (the Mac hooks, the janitor) needs no more
// files than before.
async function lateState(item) {
  const name = lateRecordOf(item.key);
  if (!name) return {};
  try {
    const {RECORDS, freshness} = await import('./lib/digest-freshness.mjs');
    const rec = RECORDS.find(r => r.name === name);
    const files =
      ghApi(`repos/${GH_REPO}/contents/${rec.dir.replace(/\/$/, '')}`, {
        query: {ref: 'qariah-main'},
      }) || [];
    const prs =
      ghApi(`repos/${GH_REPO}/pulls`, {
        query: {state: 'open', per_page: 100},
      }) || [];
    const [v] = freshness({
      paths: files.map(f => f.path),
      now: Date.now(),
      records: [rec],
      prs,
    });
    return {
      waiting: v.waiting || [],
      onTimeNewest: v.newest && !v.late ? v.newest : null,
    };
  } catch (e) {
    console.error(
      `owner-queue: WARN could not read the ${name} record state: ${e.message}`,
    );
    return {};
  }
}

async function escalate() {
  const n = Number(num);
  if (!Number.isInteger(n) || n <= 0) usage('escalate needs an issue number');
  const issue = getIssue(n);
  if (!(issue.labels || []).some(l => l.name === LABEL))
    usage(`#${n} is not an owner-queue issue`);
  // @ai Check the state before the owner hears of it.
  const item = parseQueueIssue(issue);
  const why = escalateRefusal(item, await lateState(item));
  if (why) {
    console.error(`owner-queue: REFUSED escalate of #${n}: ${why}`);
    process.exit(1);
  }
  if (DRY) {
    console.log(
      `· DRY RUN — would assign @${ownerOf(
        GH_REPO,
      )} and label ${ESCALATED_LABEL} on #${n}`,
    );
    return;
  }
  escalateIssue(n);
}

// The assignment, then the label `escalated` (it starts the urgent email).
function escalateIssue(n) {
  const owner = ownerOf(GH_REPO);
  ensureQueueLabels([ESCALATED_LABEL]);
  if (isShadowRun()) throw new Error(`SHADOW: refused to escalate #${n}`);
  ghApi(`repos/${GH_REPO}/issues/${n}/assignees`, {
    method: 'POST',
    body: {assignees: [owner]},
  });
  addIssueLabels(n, [ESCALATED_LABEL]);
  console.log(
    `✓ escalated #${n}: assigned @${owner}, label ${ESCALATED_LABEL}`,
  );
}

// @ai The policy floor of a build (runLimits.diskFloorGB.build), the fallback of `disk`.
function buildFloorGB() {
  try {
    const p = JSON.parse(
      readFileSync(
        join(ROOT, 'docs/operations/auto-sprint-policy.json'),
        'utf8',
      ),
    );
    const v = Number(p?.runLimits?.diskFloorGB?.build);
    return Number.isFinite(v) && v > 0 ? v : 28;
  } catch {
    return 28;
  }
}

// @ai The Mac's free-space readings since `since` (the Daily card's run-health lines).
function cardReadings(since) {
  const card = listIssues({state: 'open', labels: 'ops'}).find(
    i => i.title === DAILY_CARD_TITLE,
  );
  if (!card) throw new Error('no open Daily card');
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const r =
      ghApi(`repos/${GH_REPO}/issues/${card.number}/comments`, {
        query: {since, per_page: 100, page},
      }) || [];
    rows.push(...r);
    if (r.length < 100) break;
  }
  return macFreeReadings(rows, {since});
}

// @ai `disk <n>`: the Steward's answer to a disk shortfall item, from the live state.
function disk() {
  const n = Number(num);
  if (!Number.isInteger(n) || n <= 0) usage('disk needs an issue number');
  const issue = getIssue(n);
  if (!(issue.labels || []).some(l => l.name === LABEL))
    usage(`#${n} is not an owner-queue issue`);
  const item = parseQueueIssue(issue);
  if (!item.disk) {
    const out = {number: n, disk: false};
    console.log(
      flags.json
        ? JSON.stringify(out, null, 2)
        : `#${n} is not a disk shortfall item (an info or action item that names the disk floor); sort it in step 2.`,
    );
    return;
  }
  const since = item.asked || item.createdAt;
  const readings = cardReadings(since);
  const janitorItem =
    openQueue().find(i => i.key === DISK_JANITOR_KEY && i.number !== n) || null;
  const floorGB = diskFloorOf(`${issue.title}\n${issue.body}`, buildFloorGB());
  const plan = diskPlan({item, readings, janitorItem, floorGB});
  const out = {
    number: n,
    disk: true,
    floorGB,
    since,
    reading: readings[0] || null,
    janitorItem: janitorItem ? janitorItem.number : null,
    ...plan,
  };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else
    console.log(
      `#${n} disk shortfall → lane ${plan.lane} (${plan.state})\n---\n${plan.text}\n---`,
    );
  if (!flags.answer) return;
  const body = answerBody({
    by: 'steward',
    text: plan.text,
    at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  });
  if (DRY) {
    console.log(`· DRY RUN — would answer and close #${n}`);
    return;
  }
  closeIssue(n, {reason: 'completed', comment: body});
  console.log(`✓ answered and closed #${n} ${issue.html_url || issue.url}`);
}

function needsYou() {
  const items = openQueue();
  const lines = needsYouLines(items);
  if (flags.json) {
    console.log(JSON.stringify({lines, items: sortQueue(items)}, null, 2));
    return;
  }
  if (!lines.length) console.log('NEEDS YOU · none (owner queue)');
  for (const l of lines) console.log(`NEEDS YOU · ${l}`);
}

try {
  if (cmd === 'ask') ask();
  else if (cmd === 'list') list();
  else if (cmd === 'answer') answer();
  else if (cmd === 'handover') handover();
  else if (cmd === 'escalate') await escalate();
  else if (cmd === 'disk') disk();
  else if (cmd === 'needs-you') needsYou();
  else usage();
} catch (e) {
  console.error(
    `❌ ${e.message}${
      isShadowRun() ? ' (shadow mode is on: .claude/.shadow-run)' : ''
    }`,
  );
  process.exit(1);
}
