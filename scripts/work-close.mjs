#!/usr/bin/env node
// @ai
//
// scripts/work-close.mjs — write the close note of a work order (Graph v2, D7 A).
// ------------------------------------------------------------------------------
// Each session that holds a work order writes a close note before it ends
// (docs/operations/graph-v2.md → "The close note"). The note is one comment on the
// work-order issue. The daily digest (W5) and the Dispatcher (W2) read it, so the
// format is fixed: scripts/work-lib.mjs → renderCloseNote() / parseCloseNote().
//
//   node scripts/work-close.mjs --order=<n> --outcome=DONE|PARTIAL|BLOCKED|FAILED \
//     [--prs=1201,1202]            default: the PRs whose head is the work order's branch
//     [--went-wrong="line 1|line 2|line 3"]   at most three lines, "|" splits them
//     [--interventions=<count>] [--why="why 1|why 2"]   one why for each intervention
//     [--lesson="one line"]
//     [--keep-open]                do not close the issue (default: close on DONE or FAILED;
//                                  an adopted owner-queue item closes on DONE, unless its
//                                  body has a `- not-before:` line; on FAILED it loses the
//                                  label work-order and stays open for the Steward).
//                                  Owner rule 2026-12-10: close when done. Use it only for
//                                  work with an end that this session cannot see.
//     [--keep-tree]                leave node_modules, Pods and the build output in the tree
//     [--dry-run]                  print the note; write nothing
//
// A PARTIAL or BLOCKED work order stays open, so the registry still shows it.
// On close it removes <worktree>/.claude/.work-order when that file names this order.
// THE CLEAN-UP (disk v2, 2026-11-30, #1329): each run removes what it made. In that tree
// (never the main checkout or the task tree) it writes .claude/.closed and runs
// `disk-janitor.mjs --tree=<tree>`, which deletes node_modules, ios/Pods and the build
// output at once (each process rule of the janitor still holds). The janitor removes the
// tree itself one hour later, when every commit is on origin and no process is in it.
// The branch stays. Scratch: ~/claude/.scratch/<task>/ is yours to delete; the janitor
// deletes a folder after 7 days with no change unless it holds a `.keep` file.
//
// Exit: 0 done, 1 GitHub or a rule failed, 2 usage error.

import {execFileSync, spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  GH_REPO,
  closeIssue,
  commentOnIssue,
  getIssue,
  ghApi,
  removeIssueLabel,
} from './lib/triage-common.mjs';
import {
  OUTCOMES,
  WORK_ORDER_FILE,
  WORK_ORDER_LABEL,
  parseWorkOrderBlock,
  readWorkOrderFile,
  renderCloseNote,
} from './work-lib.mjs';

function parseFlags(argv) {
  const f = {};
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/s.exec(a);
    if (m) f[m[1]] = m[2] ?? true;
  }
  return f;
}

const lines = s =>
  s && s !== true
    ? String(s)
        .split('|')
        .map(x => x.trim())
        .filter(Boolean)
    : [];

function die(msg, code = 1) {
  console.error(`work-close: ${msg}`);
  process.exit(code);
}

function prsOfBranch(branch) {
  if (!branch) return [];
  const owner = GH_REPO.split('/')[0];
  const rows = ghApi(`repos/${GH_REPO}/pulls`, {
    query: {state: 'all', head: `${owner}:${branch}`},
    paginate: true,
  });
  return rows.map(p => p.number).sort((a, b) => a - b);
}

/**
 * @ai What a close does to the issue. `end` = the work order ends (DONE or FAILED, no
 * --keep-open): the tree is cleaned. `closeIt` = the issue closes.
 * An owner-queue item that a session adopted as its work order (`work-start.mjs --adopt`)
 * closes on DONE (owner rule 2026-12-10, "Close when done": the work is done, so the item
 * closes; the owner reopens it when it is not right). It stays open, and loses the label
 * `work-order`, on FAILED (the work is not done: the Steward sorts it again) and when its
 * body has a `- not-before:` line (it waits for that build or date). Before 2026-12-10 it
 * always stayed open: on 2026-11-30 a close note closed #1327, which the next green train
 * was to close; such an item now carries `--not-before=build>N`.
 */
export function closePlan({labels = [], outcome, keepOpen = false, body = ''}) {
  const end = !keepOpen && (outcome === 'DONE' || outcome === 'FAILED');
  const names = labels.map(l => (l && l.name ? l.name : l));
  const ownerItem = names.includes('owner-queue');
  const waits = /^-\s*not-before\s*:/im.test(String(body || ''));
  const itemCloses = ownerItem && outcome === 'DONE' && !waits;
  return {
    end,
    closeIt: end && (!ownerItem || itemCloses),
    dropLabel: end && ownerItem && names.includes(WORK_ORDER_LABEL),
  };
}

export function main(argv = process.argv.slice(2)) {
  const f = parseFlags(argv);
  const n = Number(String(f.order || '').replace(/^#/, ''));
  if (!n) die('--order=<n> is required', 2);
  if (!OUTCOMES.includes(f.outcome))
    die(`--outcome must be one of ${OUTCOMES.join(' | ')}`, 2);

  const issue = getIssue(n);
  const w = parseWorkOrderBlock(issue.body) || {};
  const prs = f.prs
    ? String(f.prs)
        .split(',')
        .map(x => x.trim().replace(/^#/, ''))
        .filter(Boolean)
    : prsOfBranch(w.branch);
  const why = lines(f.why);
  const count = f.interventions ? Number(f.interventions) : why.length;
  if (!Number.isInteger(count) || count < 0)
    die('--interventions must be a whole number', 2);
  if (why.length && why.length !== count)
    die(
      `--interventions=${count} needs ${count} --why lines (got ${why.length})`,
      2,
    );

  const note = renderCloseNote({
    outcome: f.outcome,
    prs,
    wentWrong: lines(f['went-wrong']),
    interventions: {count, why},
    lesson: f.lesson && f.lesson !== true ? String(f.lesson) : 'none',
  });

  if (f['dry-run']) {
    process.stdout.write(note);
    console.log('work-close: (dry run) nothing written.');
    return 0;
  }

  const plan = closePlan({
    labels: issue.labels,
    outcome: f.outcome,
    keepOpen: Boolean(f['keep-open']),
    body: issue.body,
  });
  const queueItem = (issue.labels || []).some(
    l => ((l && l.name) || l) === 'owner-queue',
  );
  if (plan.closeIt && issue.state === 'open') {
    closeIssue(n, {
      reason: f.outcome === 'DONE' ? 'completed' : 'not planned',
      comment: queueItem
        ? `${note}\nClosed by itself: the session that held this item as its work order reports DONE (the PRs above). Not done right? Reopen this issue: a reopen asks for new work.\n`
        : note,
    });
    console.log(`work-close: wrote the close note on #${n} and closed it.`);
  } else {
    const url = commentOnIssue(n, note);
    console.log(`work-close: wrote the close note on #${n}: ${url}`);
  }
  if (plan.dropLabel) {
    removeIssueLabel(n, WORK_ORDER_LABEL);
    if (!plan.closeIt)
      console.log(
        `work-close: #${n} is an owner-queue item: it stays open for the Steward or the train (a FAILED outcome, or a not-before line); removed the label ${WORK_ORDER_LABEL}.`,
      );
  }

  if (plan.end) {
    let top = '';
    try {
      top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      /* not in a checkout */
    }
    for (const t of new Set(
      [top, w.worktree].filter(x => x && x !== 'cloud'),
    )) {
      try {
        if (readWorkOrderFile(t) === n) {
          rmSync(join(t, WORK_ORDER_FILE), {force: true});
          console.log(`work-close: removed ${join(t, WORK_ORDER_FILE)}`);
          if (!f['keep-tree']) cleanTree(t, n, f.outcome);
        }
      } catch {
        /* the worktree is gone */
      }
    }
  }
  return 0;
}

/** The main checkout of the repository of `t`, or null. */
function mainCheckout(t) {
  try {
    const common = execFileSync(
      'git',
      ['-C', t, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']},
    ).trim();
    return realpathSync(dirname(common));
  } catch {
    return null;
  }
}

/**
 * Disk v2: mark the tree closed and let the Disk Janitor delete its node_modules, Pods and
 * build output now. Never the main checkout or the task tree. A failure only prints.
 */
export function cleanTree(
  t,
  n,
  outcome,
  {env = process.env, run = spawnSync} = {},
) {
  let real;
  try {
    real = realpathSync(t);
  } catch {
    return 'gone';
  }
  const tasks =
    env.QARIAH_TASKS_TREE || join(env.HOME || '', 'claude', '.qariah-tasks');
  let tasksReal = null;
  try {
    tasksReal = realpathSync(tasks);
  } catch {
    tasksReal = resolve(tasks);
  }
  if (real === mainCheckout(t) || real === tasksReal) {
    console.log(
      `work-close: ${t} is the main checkout or the task tree: no clean-up`,
    );
    return 'skipped';
  }
  const marker = join(t, '.claude', '.closed');
  mkdirSync(dirname(marker), {recursive: true});
  writeFileSync(
    marker,
    `${JSON.stringify({order: n, outcome, at: new Date().toISOString()})}\n`,
  );
  console.log(
    `work-close: wrote ${marker}; the Disk Janitor removes the tree in about 1 h when every commit is on origin`,
  );
  // The janitor of the task tree: a janitor that runs from this tree never changes it
  // (it is "the tree that runs this script").
  const janitor = join(tasksReal, 'scripts', 'disk-janitor.mjs');
  if (!existsSync(janitor)) {
    console.log(
      `work-close: no ${janitor}; the timer run of the Disk Janitor cleans the tree later`,
    );
    return 'marked';
  }
  const r = run(process.execPath, [janitor, `--tree=${t}`, '--no-ask'], {
    stdio: 'inherit',
    timeout: 15 * 60e3,
  });
  if (r.status !== 0)
    console.log(
      `work-close: the janitor exited ${
        r.status ?? r.signal
      }; the timer run cleans the tree later`,
    );
  return 'cleaned';
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exit(main());
  } catch (e) {
    die(e.message);
  }
}
