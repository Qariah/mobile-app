// @ai
//
// scripts/lib/weekly-io.mjs — the GitHub and git reads that scripts/owner-reply.mjs and
// scripts/weekly-prod.mjs share for the promotion record and weekly production (Graph v2, D5 A).

import {dailyCardIssue} from './owner-actions-facts.mjs';
import {ownerOf} from './owner-replies.mjs';
import {autoRule, parseEvents, weeklyRule} from './promotion-approval.mjs';
import {GH_REPO, ghApi} from './triage-common.mjs';
import {
  POLICY_REL,
  cleanChecks,
  cleanFailure,
  queueCancels,
  readMain,
  soakIssueFailure,
  triageDays,
} from './weekly-clean.mjs';

// The approval is valid for 7 days and the clean window is 2 days (D2), so 60 days of comments hold
// every event that counts. A `hold prod` counts while it is inside this window.
export const READ_DAYS = 60;

const byTime = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/**
 * The Daily card, its comments of the last READ_DAYS, and the events: the card's events plus
 * the owner's cancels on the weekly-production queue items. Throws when there is no card.
 */
export function readCardEvents() {
  const issue = dailyCardIssue();
  if (!issue) throw new Error('no open "Daily card" issue');
  const since = new Date(Date.now() - READ_DAYS * 864e5).toISOString();
  const owner = ownerOf(GH_REPO);
  const comments = ghApi(`repos/${GH_REPO}/issues/${issue.number}/comments`, {
    query: {per_page: 100, since},
    paginate: true,
  });
  const events = parseEvents(comments, {owner});
  let extra = [];
  try {
    extra = queueCancels({
      owner,
      since,
      issuesSince: s =>
        ghApi(`repos/${GH_REPO}/issues`, {
          query: {state: 'all', labels: 'owner-queue', since: s},
          paginate: true,
        }),
      commentsOf: n =>
        ghApi(`repos/${GH_REPO}/issues/${n}/comments`, {
          query: {per_page: 100},
          paginate: true,
        }),
    });
  } catch {
    // A failed read of the queue items must not hide a hold: weeklyDirty fails closed on it.
    extra = [{kind: 'queue-unread', at: new Date().toISOString()}];
  }
  return {issue, comments, owner, events: [...events, ...extra].sort(byTime)};
}

/** weeklyProduction of origin/qariah-main (after a fetch), or null. */
export function readWeeklyBlock(tree) {
  try {
    return JSON.parse(readMain(tree, POLICY_REL)).weeklyProduction || null;
  } catch {
    return null;
  }
}

/**
 * The auto public-beta rule (owner, 2026-12-08, D5 A): `promotion.publicBetaAuto` of
 * origin/qariah-main (after a fetch), raised to AUTO_FLOOR, or null (off, or not readable).
 * Never the working tree: an edit of the file in a checkout must not turn the approval on.
 */
export function readAutoRule(tree) {
  try {
    return autoRule(
      (JSON.parse(readMain(tree, POLICY_REL)).promotion || {}).publicBetaAuto,
    );
  } catch {
    return null;
  }
}

/**
 * The soak check of an auto public beta (owner, 2026-12-12, D2): no open `anomaly` or
 * `incident:*` issue opened since its READY line. The labels come from
 * `promotion.publicBetaAuto` of origin/qariah-main. → '' when clean, else the reason. Fails
 * closed.
 */
export function autoSoakFailure({tree, ready}) {
  let block;
  try {
    block = (JSON.parse(readMain(tree, POLICY_REL)).promotion || {})
      .publicBetaAuto;
  } catch (e) {
    return `cannot read publicBetaAuto from origin/qariah-main: ${e.message}`;
  }
  return soakIssueFailure({
    readyAt: ready && ready.at,
    labels: block && block.unstableIssueLabels,
    prefixes: block && block.unstableIssueLabelPrefixes,
    issuesSince: since =>
      ghApi(`repos/${GH_REPO}/issues`, {
        query: {state: 'open', since},
        paginate: true,
      }),
  });
}

/** The weekly rule of origin/qariah-main, or null (off, or not readable). */
export function readWeeklyRule(tree) {
  return weeklyRule(readWeeklyBlock(tree));
}

/**
 * The clean checks of a weekly candidate `w` (evaluateWeekly output, with ready and beta).
 * → {checks, failure}: failure '' = clean.
 */
export function weeklyClean({
  tree,
  w,
  comments,
  owner,
  events,
  block: override = null,
  phase = 'start',
}) {
  if (events && events.some(e => e.kind === 'queue-unread'))
    return {
      checks: [],
      failure:
        'the weekly-production queue items could not be read, so a hold there is unknown',
    };
  if (!w || !w.beta || !w.ready)
    return {checks: [], failure: 'no public-beta DONE line for the candidate'};
  // `override` is for a dry run of a branch before it merges (weekly-prod.mjs, never --apply).
  const block = override || readWeeklyBlock(tree);
  const rule = weeklyRule(block);
  if (!rule)
    return {
      checks: [],
      failure: 'weeklyProduction on origin/qariah-main is off or not readable',
    };
  try {
    const checks = cleanChecks({
      build: w.build || w.ready.build,
      version: w.ready.version || null,
      betaAt: w.beta.at,
      block,
      cleanDays: rule.cleanDays,
      triage: triageDays(comments, {owner, since: w.beta.at}),
      phase,
      readFile: rel => readMain(tree, rel),
      issuesSince: since =>
        ghApi(`repos/${GH_REPO}/issues`, {
          query: {state: 'all', since},
          paginate: true,
        }),
    });
    return {checks, failure: cleanFailure(checks)};
  } catch (e) {
    return {checks: [], failure: `the clean checks did not run: ${e.message}`};
  }
}
