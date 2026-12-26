// @ai
//
// scripts/lib/train.mjs — the rules of Gate 3, the release train (Graph v2).
// Pure functions; no I/O. scripts/__tests__/train.test.mjs covers each rule.
// The CLIs are scripts/train-plan.mjs (what today's train does) and
// scripts/train-bisect.mjs (which merge broke a red train). The policy block is
// `train` in docs/operations/auto-sprint-policy.json.

import {caseIdsOf} from './train-hold.mjs';
import {fixedInLabel, workClass} from './work-priority.mjs';

/**
 * The PR of a merge subject, else null: `Merge pull request #1155 from …` (a merge on
 * qariah-main) → 1155, `Merge #1210 (worker/storage) into train/2026-12-06` (a batch merge
 * on the train branch, Train mode step 5) → 1210.
 */
export function prFromSubject(subject) {
  const m = /^Merge (?:pull request )?#(\d+)\b/.exec(String(subject || ''));
  return m ? Number(m[1]) : null;
}

/**
 * The first-parent merges of qariah-main, from
 * `git log --first-parent --merges --format=%H%x09%cI%x09%s <since>..<head>` (newest first).
 * → oldest first: [{sha, at, subject, pr}]
 */
export function parseMergeLog(text) {
  return String(text || '')
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [sha, at, ...rest] = line.split('\t');
      const subject = rest.join('\t');
      return {sha, at, subject, pr: prFromSubject(subject)};
    })
    .reverse();
}

/**
 * The folder name of a train tree (`qariah-v2-train-<date>`, a later train of the day
 * `qariah-v2-train-<date>-2`) or of a bisect tree (`qariah-v2-bisect-<date>[-n]`). Each is a
 * sibling of the main checkout. Group 1 = train|bisect, group 2 = the date. The run-limits
 * hook (.claude/hooks/qariah-run-limits.cjs, TRAIN_TREE) holds the same pattern, and
 * .claude/hooks/test-guards.sh checks that the two agree.
 */
export const TRAIN_TREE_NAME =
  /^qariah-v2-(train|bisect)-(\d{4}-\d{2}-\d{2})(?:-\d+)?$/;

/**
 * The folder name of the tree of a scoped worker (Gate 3, `workers.worktree` in
 * docs/operations/auto-sprint-policy.json): `qariah-v2-worker-<bundle>`. `<bundle>` is the
 * name after `bundle:` of the bundle label (`storage`, `ui-a11y-build`), or `issue-<n>` for
 * a bundle of one issue: lower-case letters, digits and single hyphens. The tree is a
 * sibling of the main checkout. Group 1 = the bundle. The run-limits hook
 * (.claude/hooks/qariah-run-limits.cjs, WORKER_TREE) holds the same pattern, and
 * .claude/hooks/test-guards.sh checks that the two agree.
 */
export const WORKER_TREE_NAME = /^qariah-v2-worker-([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/** True when a PR body declares `Lane: train` (the Gate 2 Verification block). */
export function isLaneTrain(body, pattern = '^Lane:\\s*train\\s*$') {
  const re = new RegExp(pattern, 'im');
  return re.test(String(body || '').replace(/\r/g, ''));
}

/** Paths that make a change a train path (contract, Gate 2). */
export const TRAIN_PATH_RES = [
  /^ios\//,
  /^android\//,
  /^package\.json$/,
  /^package-lock\.json$/,
  /(^|\/)Podfile\.lock$/,
];

/** True when one of `paths` is a native or dependency path (both builds must run). */
export function touchesNative(paths) {
  return (paths || []).some(p => TRAIN_PATH_RES.some(re => re.test(p)));
}

/**
 * The kind of an open PR for the train, or null when the train does not take it.
 * pr = {number, isDraft, headRefName, body, labels: [{name}]}
 * adopt = the `adopt` block of the policy.
 */
export function classifyPr(pr, {adopt = {}, train = {}} = {}) {
  const labels = new Set((pr.labels || []).map(l => l.name || l));
  const branch = String(pr.headRefName || '');
  const sync = adopt.upstreamSync || {};
  if (
    (sync.label && labels.has(sync.label)) ||
    (sync.branchPattern && new RegExp(sync.branchPattern).test(branch))
  ) {
    if (sync.holdLabel && labels.has(sync.holdLabel)) return null;
    return 'upstream-sync';
  }
  if (labels.has('needs-decision') || labels.has('blocked')) return null;
  if (!pr.isDraft && isLaneTrain(pr.body, train.lanePattern))
    return 'lane-train';
  const excluded = (adopt.excludeBranchPatterns || []).some(p =>
    new RegExp(p).test(branch),
  );
  const loop =
    (adopt.label && labels.has(adopt.label)) ||
    (adopt.branchPatterns || []).some(p => new RegExp(p).test(branch));
  if (loop && !excluded) return 'loop-draft';
  return null;
}

/**
 * The two counts of change sets: `planned` = train.changeSetsPerRun, `max` =
 * train.maxChangeSetsPerRun. Owner, 2026-12-10 ("more train slots"): the train adopts every
 * ready PR, with no count limit. Both null (or absent) = no limit (Infinity). A number sets a
 * limit again; a planned count with no max is also the max. The time rule (stopNewChangeSetsAfterMinutes) and the disk floor still stop
 * a long train (mayAdoptNext). A max below the planned count is the planned count.
 */
export function changeSetLimits(train = {}) {
  const planned = Number.isFinite(train.changeSetsPerRun)
    ? train.changeSetsPerRun
    : Infinity;
  const max = Number.isFinite(train.maxChangeSetsPerRun)
    ? Math.max(planned, train.maxChangeSetsPerRun)
    : planned;
  return {planned, max};
}

/** The label that puts a PR first in line for the next train (decision B, 2026-12-10). */
export const CARRY_LABEL = 'train:carry';

/**
 * The change sets of one train (decision A, owner 2026-12-10: bugs first). The order:
 *   1. a PR with the label train:carry (train.batch.carryLabel): a green PR of a red batch
 *      that the last train could not ship (decision B);
 *   2. the work class of the PR (scripts/lib/work-priority.mjs: urgent bugs, app bugs, tech
 *      debt with a user effect or a deadline, features, pipeline work), from the labels of
 *      the PR and of the issues it links (candidate.labels), its branch, title and paths;
 *   3. the kind (train.adoptOrder: upstream-sync, lane-train, loop-draft);
 *   4. the PR number.
 * Since D1 A (owner, 2026-12-12) train.adoptKinds limits the kinds: ["upstream-sync"]. Each
 * other kind waits with the reason "it merges on green CI".
 * Each taken change set gets `tier`: 'planned' for the first `changeSetsPerRun`, 'if-time'
 * for the rest (with no limit, every one is planned). mayAdoptNext still asks before each.
 * An upstream sync goes ALONE (adopt.upstreamSync.adoptAlone): when the first pick is a
 * sync, nothing else rides; a later sync waits for another train.
 * A PR whose linked issues all have a `fixed-in:*` label waits: the fix already merged.
 * candidates = [{number, kind, green: true|false|null, mergeable: true|false|null,
 *   labels?, title?, branch?, paths?, linked?: [{number, labels}]}]
 * unchecked = true lets a PR with green null through (a plan made with --no-checks).
 * → {take: [...], wait: [{number, kind, why}]}
 */
export function pickChangeSets(
  candidates,
  {train = {}, adopt = {}, unchecked = false, policy = {}} = {},
) {
  const order = train.adoptOrder || [
    'upstream-sync',
    'lane-train',
    'loop-draft',
  ];
  const carry = train.batch?.carryLabel || CARRY_LABEL;
  const {planned, max} = changeSetLimits(train);
  const rank = k => {
    const i = order.indexOf(k);
    return i < 0 ? order.length : i;
  };
  const labelNames = c => (c.labels || []).map(l => (l && l.name) || l);
  const carried = c => (labelNames(c).includes(carry) ? 0 : 1);
  const cls = c =>
    workClass(
      {
        number: c.number,
        labels: [
          ...labelNames(c),
          ...(c.linked || []).flatMap(i => labelNames(i)),
        ],
        title: c.title,
        branch: c.branch,
        paths: c.paths,
      },
      policy,
    ).cls;
  const sorted = [...candidates].sort(
    (a, b) =>
      carried(a) - carried(b) ||
      cls(a) - cls(b) ||
      rank(a.kind) - rank(b.kind) ||
      a.number - b.number,
  );
  const take = [];
  const wait = [];
  // D1 A (owner, 2026-12-12): a PR merges when CI passes, and the nightly build adopts only
  // an upstream sync. train.adoptKinds names the kinds that it still adopts; absent = all.
  const kinds = Array.isArray(train.adoptKinds) ? train.adoptKinds : null;
  for (const c of sorted) {
    if (kinds && !kinds.includes(c.kind)) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: 'it merges on green CI; the nightly build does not adopt it (D1 A)',
      });
      continue;
    }
    const linked = c.linked || [];
    if (linked.length && linked.every(i => fixedInLabel(i))) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: `its issues already have a fix (${linked
          .map(i => `#${i.number} ${fixedInLabel(i)}`)
          .join(', ')})`,
      });
      continue;
    }
    if (c.green === false) {
      wait.push({number: c.number, kind: c.kind, why: 'checks are not green'});
      continue;
    }
    // null = the check could not be read. Only a plan that skipped the checks on purpose
    // (--no-checks, a dry run) takes it; a real train never adopts an unread PR.
    if (c.green == null && !unchecked) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: 'its checks could not be read',
      });
      continue;
    }
    if (c.mergeable === false) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: 'it does not merge cleanly',
      });
      continue;
    }
    const alone = adopt.upstreamSync
      ? adopt.upstreamSync.adoptAlone !== false
      : true;
    if (take.length && take[0].kind === 'upstream-sync' && alone) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: 'an upstream sync rides alone',
      });
      continue;
    }
    if (c.kind === 'upstream-sync' && take.length && alone) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: 'an upstream sync rides alone; another train takes it',
      });
      continue;
    }
    if (take.length >= max) {
      wait.push({
        number: c.number,
        kind: c.kind,
        why: `the train takes at most ${max} change sets a run`,
      });
      continue;
    }
    take.push({
      ...c,
      workClass: cls(c),
      carried: carried(c) === 0,
      tier: take.length < planned ? 'planned' : 'if-time',
    });
  }
  return {take, wait};
}

/**
 * May the train adopt one more change set now? (Train mode step 5.) It asks
 * before EACH change set, the planned ones too: the close-out (the uploads,
 * the train PR, the tag, the teardown) must fit inside
 * runLimits.autoSprint.maxWallMinutes. With no count limit (2026-12-10) only the time
 * rule and the disk floor stop it.
 *   elapsedMinutes = the age of the run
 *   diskOk = `bash scripts/disk-floor.sh build` exited 0
 *   index = the place of the change set in plan.changeSets (0 = the first)
 * → {adopt: boolean, why}
 */
export function mayAdoptNext({elapsedMinutes, diskOk, index, train = {}}) {
  const {max} = changeSetLimits(train);
  const stop = Number.isFinite(train.stopNewChangeSetsAfterMinutes)
    ? train.stopNewChangeSetsAfterMinutes
    : null;
  if (index >= max)
    return {
      adopt: false,
      why: `the train takes at most ${max} change sets a run`,
    };
  if (stop !== null && !(elapsedMinutes < stop))
    return {
      adopt: false,
      why: `the run is ${elapsedMinutes} min old; no new change set after ${stop} min`,
    };
  if (!diskOk)
    return {
      adopt: false,
      why: 'disk-floor.sh build failed: no room for one more build',
    };
  return {adopt: true, why: 'time and disk allow'};
}

/**
 * The runner of one catalog case in the train (`train.caseRunners` of the policy), or null.
 * A key is a case id ("ROT-04") or a prefix with a star ("AUTH-*"). An exact key wins over a
 * star key. @ai
 */
export function caseRunner(caseId, runners = {}) {
  const id = String(caseId || '').trim();
  if (!id) return null;
  if (runners[id] && typeof runners[id] === 'object') return runners[id];
  const star = Object.keys(runners)
    .filter(k => k.endsWith('*') && id.startsWith(k.slice(0, -1)))
    .sort((a, b) => b.length - a.length)[0];
  return star ? runners[star] : null;
}

/**
 * The key of one result row: the case text without its try marker ("1st try", "rerun"), the
 * device and the part (QP-08 on Android). So a rerun replaces its first try (2026-12-04:
 * "QP-07/PLY-04 1st try" FAIL, then "QP-07/PLY-04 rerun" PASS).
 */
export function resultKey(r) {
  const name = String(r.case || '')
    .replace(/\b(\d+(st|nd|rd|th)\s+(try|run)|re-?run|retry|try\s*\d+)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [name, r.device, r.part || ''].join('\u0000');
}

/**
 * How the train adopts its change sets (`train.adoptMode`): 'batch' (owner, 2026-12-05,
 * "batch A": one merge of all the change sets, one build per platform, one Stage 1 run, a
 * bisect only when the batch is red) or 'serial' (one change set at a time, the rule before
 * 2026-12-05). No value = 'serial'.
 */
export function adoptMode(train = {}) {
  return train.adoptMode === 'batch' ? 'batch' : 'serial';
}

/**
 * A batch label: `batch` (the batch build), `batch-2` (the check of the rest after a bisect
 * removed a PR), `batch-3`… It goes in the `changeSet` field of a result row, in the
 * evidence names (`batch-android-pixel3-…`) and in `train-plan.mjs verdict --change-set=`.
 */
export const BATCH_LABEL = /^batch(?:-\d+)?$/;

/** The same change set? A PR number compares as a number; a batch label as text; null = the head. */
export function sameChangeSet(a, b) {
  const blank = x => x == null || String(x).trim() === '';
  if (blank(a) || blank(b)) return blank(a) && blank(b);
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
  return String(a).trim() === String(b).trim();
}

/** The label of a build in a gap line: `head`, `#1210`, or the batch label. */
export function changeSetLabel(cs) {
  if (cs == null || String(cs).trim() === '') return 'head';
  return Number.isFinite(Number(cs)) ? `#${Number(cs)}` : String(cs).trim();
}

/**
 * The cases of a batch (Train mode step 5, batch mode): the cases of each change set of the
 * batch, once each, with the PRs that need it. A change set with no case list (source
 * `fallback`) adds its reason to `fallback`: the train runs Stage 1 and the plan file areas
 * for it, as for one change set.
 * changeSets = plan.changeSets ([{number, cases: {source, areas, cases: [{id, runner|gap}]}}])
 * → {prs, source: 'pr-contract'|'mixed'|'fallback', areas, cases: [{id, …, prs}], fallback}
 */
export function batchCases(changeSets) {
  const prs = [];
  const areas = [];
  const byId = new Map();
  const fallback = [];
  for (const c of changeSets || []) {
    prs.push(c.number);
    const cs = c.cases || {};
    if (cs.source !== 'pr-contract') {
      fallback.push({number: c.number, why: cs.why || 'no case list'});
      continue;
    }
    for (const a of cs.areas || []) if (!areas.includes(a)) areas.push(a);
    for (const k of cs.cases || []) {
      const id = typeof k === 'object' ? k.id : k;
      if (!id) continue;
      const have = byId.get(id);
      if (have) {
        if (!have.prs.includes(c.number)) have.prs.push(c.number);
      } else {
        byId.set(id, {
          ...(typeof k === 'object' ? k : {id}),
          prs: [c.number],
        });
      }
    }
  }
  const source = !fallback.length
    ? 'pr-contract'
    : fallback.length === prs.length
      ? 'fallback'
      : 'mixed';
  return {prs, source, areas, cases: [...byId.values()], fallback};
}

/** The minutes of the batch steps (`train.batch`), with the defaults of the policy note. */
export function batchMinutes(train = {}) {
  const b = train.batch || {};
  const n = (v, d) => (Number.isFinite(v) ? v : d);
  return {
    step: n(b.bisectStepMinutes, 40),
    recheck: n(b.recheckMinutes, 60),
    close: n(b.closeOutMinutes, 120),
  };
}

/**
 * May the train bisect a red batch now? (Train mode step 5, batch mode.) The bisect and the
 * close-out (the uploads, the train PR, the tag, the teardown) must fit inside
 * runLimits.autoSprint.maxWallMinutes. With no time, the batch PRs wait for the next train
 * (the head shipped at step 4b).
 *   elapsedMinutes = the age of the run; merges = the number of merges (PRs) in the batch
 *   maxWallMinutes = runLimits.autoSprint.maxWallMinutes
 * → {bisect: boolean, steps, needMinutes, why}
 */
export function mayBisect({
  elapsedMinutes,
  merges,
  maxWallMinutes,
  train = {},
}) {
  const {step, close} = batchMinutes(train);
  const steps = bisectSteps(merges);
  const needMinutes = steps * step + close;
  if (!(merges >= 1))
    return {bisect: false, steps, needMinutes, why: 'the batch has no merge'};
  if (merges === 1)
    return {
      bisect: false,
      steps,
      needMinutes,
      why: 'the batch has one PR: it is the red PR, no bisect is needed',
    };
  if (!Number.isFinite(maxWallMinutes))
    return {bisect: true, steps, needMinutes, why: 'no wall limit'};
  const left = maxWallMinutes - elapsedMinutes;
  if (needMinutes > left)
    return {
      bisect: false,
      steps,
      needMinutes,
      why: `a bisect of ${merges} merges needs about ${needMinutes} min (${steps} steps and the close-out), and the run has ${left} min left`,
    };
  return {
    bisect: true,
    steps,
    needMinutes,
    why: `${steps} steps and the close-out, about ${needMinutes} min of ${left} min left`,
  };
}

/**
 * May the train check the PRs after the red PR again (a new batch label, `batch-2`)? The
 * check (one build, Stage 1 and the cases) and the close-out must fit inside the wall limit.
 * → {recheck: boolean, needMinutes, why}
 */
export function mayRecheck({elapsedMinutes, maxWallMinutes, train = {}}) {
  const {recheck, close} = batchMinutes(train);
  const needMinutes = recheck + close;
  if (!Number.isFinite(maxWallMinutes))
    return {recheck: true, needMinutes, why: 'no wall limit'};
  const left = maxWallMinutes - elapsedMinutes;
  return needMinutes > left
    ? {
        recheck: false,
        needMinutes,
        why: `a check of the rest needs about ${needMinutes} min with the close-out, and the run has ${left} min left`,
      }
    : {
        recheck: true,
        needMinutes,
        why: `about ${needMinutes} min of ${left} min left`,
      };
}

/**
 * What happens to the PRs of a red batch after the bisect named the red PR (Train mode
 * step 5, batch mode). prs = the PRs of the batch in merge order; culprit = the red PR.
 *   ship  = the PRs before the red PR. The failed check passed with them (the bisect step
 *           before the culprit), and every other check passed on the batch, which holds them.
 *   retry = the PRs after the red PR. Nothing checked them without it: they ship only after
 *           a check of a new batch (`batch-2`: ship + retry) is green, else they wait.
 *   drop  = the red PR. It waits, with a comment and one owner-queue item.
 * → {ship: [numbers], retry: [numbers], drop: number}
 */
export function batchAfterBisect(prs, culprit) {
  const list = (prs || []).map(Number);
  const drop = Number(culprit);
  const i = list.indexOf(drop);
  if (i < 0) return {ship: [], retry: list, drop};
  return {ship: list.slice(0, i), retry: list.slice(i + 1), drop};
}

/**
 * The end of a red batch (decision B, owner 2026-12-10, #1432): a red batch holds only the
 * red PR. No PR of the batch is dropped.
 *   prs      = the PRs of the batch in merge order
 *   tier1    = {<pr>: true|false}: the Tier 1 after each merge on the train branch (a red
 *              Tier 1 undid that merge, so such a PR is not in the batch any more)
 *   bisected = true when mayBisect allowed the bisect; culprit = the red PR it named
 *   recheck  = 'green' | 'red' | 'none': the check of the PRs after the red PR (`batch-2`);
 *              'none' when mayRecheck gave no time
 * → {ship: [numbers], carry: [numbers], hold: [numbers], rebisect: [numbers], why}
 *   ship     = they ship in this train;
 *   carry    = they get the label train:carry and go first in line to the next train;
 *   hold     = the red PR (a comment and one owner-queue item), or nothing;
 *   rebisect = a red recheck: bisect these again when mayBisect allows, else carry them.
 */
export function redBatchOutcome({
  prs,
  tier1 = {},
  bisected = false,
  culprit = null,
  recheck = 'none',
}) {
  const list = (prs || []).map(Number);
  const green = n => tier1[n] !== false;
  if (!bisected || culprit == null) {
    // No time to bisect: the red PR is not known. The PRs with a green Tier 1 go first in
    // line to the next train; they are not dropped.
    return {
      ship: [],
      carry: list.filter(green),
      hold: [],
      rebisect: [],
      why: 'no bisect: the PRs with a green Tier 1 go first in line to the next train',
    };
  }
  const {ship, retry, drop} = batchAfterBisect(list, culprit);
  const hold = list.includes(drop) ? [drop] : [];
  if (recheck === 'green')
    return {
      ship: [...ship, ...retry],
      carry: [],
      hold,
      rebisect: [],
      why: `#${drop} is red; the recheck of the rest is green, so the rest ships`,
    };
  if (recheck === 'red')
    return {
      ship,
      carry: [],
      hold,
      rebisect: retry,
      why: `#${drop} is red, and the recheck of the rest is red too: bisect the rest again`,
    };
  return {
    ship,
    carry: retry.filter(green),
    hold,
    rebisect: [],
    why: `#${drop} is red; no time for a recheck: the PRs after it go first in line to the next train`,
  };
}

/**
 * The `case` text of the Tier 1 row of a train build (owner, 2026-12-19, #1827: "every build
 * must get one full test run. Make sure the nightly build tests the exact code it builds").
 * Train mode step 4 runs `node scripts/ci-local.mjs` (the full suite, with the *.alldbs Jest
 * suites) on the commit of the build, before any native build, and writes one row with this
 * case text. isTier1Row also takes a rerun marker after it (`Tier 1 ci-local rerun`).
 */
export const TIER1_CASE = 'Tier 1 ci-local';
export const isTier1Row = r =>
  /^\s*tier[\s-]*1\b/i.test(String((r && r.case) || ''));

/** The batch label after `label`: batch → batch-2 → batch-3. */
export function nextBatchLabel(label) {
  const m = /^batch(?:-(\d+))?$/.exec(String(label || ''));
  if (!m) return 'batch';
  return `batch-${m[1] ? Number(m[1]) + 1 : 2}`;
}

/**
 * The verdict of one build of the train (the head, or one change set), from the rows of its
 * `results.ndjson` (owner, 2026-12-04: "I don't want trains stuck on human testing").
 *   - The last row of each case, device and part counts (a rerun replaces the first try).
 *   - A FAIL of a P0 case is red, unless a HOLD line covers it (train-hold.mjs record). A
 *     FAIL of a P1 or P2 case gets a TECH_DEBT row and does not hold the build (catalog
 *     rule "Pass"). priorityOf(id) = the Pri column of the catalog (no Pri = P0).
 *   - KNOWN (a known defect with its TECH_DEBT row) does not hold the build, as before.
 *   - NOT RUN or PARTIAL with a reason is a GAP: it does not hold the build. The train writes each gap
 *     in the PR comment, in the run-health line (`notRun=<n>`) and on the Daily card.
 *   - NOT RUN or PARTIAL with no reason is red: the train must say what did not run.
 *   - With requireTier1 (the CLI `train-plan.mjs verdict` sets it, #1843): the build needs a
 *     Tier 1 row (TIER1_CASE) whose last result is PASS. No row is red. A Tier 1 row that is
 *     not a PASS is red, also NOT RUN with a reason: Tier 1 is never a gap and never a hold.
 * rows = parsed results.ndjson rows; changeSet = a PR number, a batch label (`batch`,
 * `batch-2`), or null for the head build (the rows with no `changeSet`).
 * → {verdict: 'green'|'red', passed, failed: [row], gaps: [row], held: [row], why}
 */
export function buildVerdict(
  rows,
  {changeSet = null, priorityOf = () => undefined, requireTier1 = false} = {},
) {
  // A FAIL is red when one of its case ids is P0, or has no priority in the catalog.
  const p0 = r => {
    const ids = caseIdsOf(r.case);
    return (
      ids.length === 0 || ids.some(id => (priorityOf(id) || 'P0') === 'P0')
    );
  };
  const mine = (rows || []).filter(r => sameChangeSet(r.changeSet, changeSet));
  const last = new Map();
  for (const r of mine) {
    if (!r || !r.case) continue;
    last.set(resultKey(r), r);
  }
  // A HOLD line has no `changeSet` (train-hold.mjs record). It covers a FAIL of the same
  // case, device, part and step in any build of this train.
  const holds = (rows || []).filter(
    r => r && /^HOLD\b/i.test(String(r.result || '')),
  );
  const heldBy = r =>
    holds.find(
      h =>
        h.case === r.case &&
        h.device === r.device &&
        (h.part || '') === (r.part || '') &&
        (!h.step || !r.step || h.step === r.step),
    );
  const passed = [];
  const failed = [];
  const gaps = [];
  const held = [];
  const known = [];
  const minor = [];
  let tier1 = null;
  for (const r of last.values()) {
    const res = String(r.result || '')
      .toUpperCase()
      .trim();
    if (isTier1Row(r)) {
      // Tier 1 is the full suite on the commit of the build: only a PASS counts.
      tier1 = r;
      if (/^PASS\b/.test(res)) passed.push(r);
      else
        failed.push({
          ...r,
          why: `Tier 1 ${res.split(/\s+—|\s+-/)[0] || 'with no result'}${
            r.step ? `: ${r.step}` : ''
          }`,
        });
      continue;
    }
    if (/^PASS\b/.test(res)) passed.push(r);
    else if (/^HOLD\b/.test(res)) held.push(r);
    else if (/^FAIL\b/.test(res) && heldBy(r)) held.push(r);
    else if (/^FAIL\b/.test(res) && !p0(r)) minor.push(r);
    else if (/^KNOWN\b/.test(res)) known.push(r);
    else if (/^(NOT RUN|PARTIAL)\b/.test(res)) {
      if (String(r.note || r.reason || '').trim()) gaps.push(r);
      else
        failed.push({...r, why: `${res.split(/\s+—|\s+-/)[0]} with no reason`});
    } else failed.push(r);
  }
  if (requireTier1 && !tier1)
    failed.push({
      case: TIER1_CASE,
      device: 'the train tree',
      why: 'no Tier 1 row: run node scripts/ci-local.mjs on the commit of this build',
    });
  const verdict = failed.length ? 'red' : 'green';
  const why = failed.length
    ? `${failed.length} case(s) red: ${failed
        .map(r => `${r.case} on ${r.device}${r.why ? ` (${r.why})` : ''}`)
        .join(', ')}`
    : `${passed.length} PASS, ${held.length} on hold, ${known.length} KNOWN, ${minor.length} P1/P2 FAIL (a TECH_DEBT row each), ${gaps.length} NOT RUN or PARTIAL with a reason (gaps do not hold the build)`;
  return {
    verdict,
    passed: passed.length,
    failed,
    gaps,
    held,
    known,
    minor,
    why,
  };
}

/**
 * The gap list of a train, one Markdown line per case: for the PR comment, the Daily card
 * and the train plan file. Same case and reason on several devices = one line. @ai
 */
export function gapLines(gaps) {
  const by = new Map();
  for (const g of gaps || []) {
    const reason = String(g.note || g.reason || '').trim();
    const k = `${g.case}\u0000${reason}`;
    const kind = /^PARTIAL\b/i.test(String(g.result || ''))
      ? 'PARTIAL'
      : 'NOT RUN';
    const row = by.get(k) || {
      case: g.case,
      reason,
      kind,
      devices: [],
      builds: [],
    };
    if (g.device && !row.devices.includes(g.device)) row.devices.push(g.device);
    const b = changeSetLabel(g.changeSet);
    if (!row.builds.includes(b)) row.builds.push(b);
    by.set(k, row);
  }
  return [...by.values()].map(
    r =>
      `- ${r.case} (${r.devices.join(', ') || 'no device'}; ${r.builds.join(
        ', ',
      )}): ${r.kind} — ${r.reason}`,
  );
}

/**
 * What today's train does.
 * → {action: 'run'|'skip', why}
 * A train runs when qariah-main has a merge since the last train, or a change set waits.
 */
export function trainAction({merges, take}) {
  if ((merges || []).length === 0 && (take || []).length === 0)
    return {
      action: 'skip',
      why: 'nothing new: no merge since the last train, and no change set waits',
    };
  return {
    action: 'run',
    why: `${(merges || []).length} merge(s) since the last train, ${
      (take || []).length
    } change set(s) to adopt`,
  };
}

/**
 * One step of the bisect over the day's merges.
 * merges = oldest first; the commit before merges[0] is good, the last is bad.
 * state = {lo, hi}: merges[lo-1] (or the good ref when lo = 0) is good, merges[hi] is bad.
 * → {done: true, culprit: index} or {done: false, test: index}
 */
export function bisectStep({lo, hi}) {
  if (lo >= hi) return {done: true, culprit: hi};
  return {done: false, test: Math.floor((lo + hi) / 2)};
}

/** The bisect state after the result of a test at index `i`. */
export function bisectNext({lo, hi}, i, good) {
  return good ? {lo: i + 1, hi} : {lo, hi: i};
}

/** The highest number of test runs that a bisect over `n` merges needs. */
export function bisectSteps(n) {
  return n <= 1 ? 0 : Math.ceil(Math.log2(n));
}

/**
 * The order of two train names of one prefix: `<date>` < `<date>-2` < `<date>-10` < `<next date>`.
 * → negative when a is older.
 */
export function trainNameOrder(a, b) {
  const key = n => {
    const m = /(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/.exec(String(n));
    return m ? [m[1], Number(m[2] || 1)] : ['', 0];
  };
  const [da, na] = key(a);
  const [db, nb] = key(b);
  return da < db ? -1 : da > db ? 1 : na - nb;
}

/** The newest green-train tag of `rows` ([{tag, sha}]), or null. */
export function newestGreenTag(rows) {
  const sorted = [...(rows || [])].sort((x, y) => trainNameOrder(y.tag, x.tag));
  return sorted[0] || null;
}

/**
 * The names of one train run on `date`: the first run of the day is `<date>`, a later run on
 * the same day is `<date>-2`, `<date>-3` (2026-11-27: a test train ran on the morning of the
 * day of the evening train). `taken` = the train branch names that exist (local or origin).
 * → {suffix, branch, worktree, tag}
 */
export function runNames(date, taken, policy = {}) {
  const used = new Set(taken || []);
  const branchOf = sfx => `train/${date}${sfx}`;
  let n = 1;
  while (used.has(branchOf(n === 1 ? '' : `-${n}`))) n++;
  const suffix = n === 1 ? '' : `-${n}`;
  const fill = s => String(s || '').replace('{YYYY-MM-DD}', `${date}${suffix}`);
  return {
    suffix,
    branch: fill(policy.branch || 'train/{YYYY-MM-DD}'),
    worktree: fill(policy.worktree || '../qariah-v2-train-{YYYY-MM-DD}'),
    tag: `${policy.lastTrainTagPrefix || 'train-green/'}${date}${suffix}`,
  };
}
