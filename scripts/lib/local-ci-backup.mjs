// @ai
//
// scripts/lib/local-ci-backup.mjs — local CI as the backup for a GitHub billing stop
// ----------------------------------------------------------------------------------
// Owner, 2026-12-21: "Make local ci a perm backup". A billing stop ended every GitHub job
// before its first step on 2026-09-14, 2026-10-25, 2026-11-26 and 2026-12-22, and no PR
// could merge.
//
// The proof is a commit status with the context `local-ci` on the head commit.
// `node scripts/ci-local.mjs --attest` posts it when every blocking gate and the PR
// contract pass on that commit. The status API is not a job, so a billing stop does not
// stop it.
//
// The rule, for local-pr-checks.mjs, loop-lane-merge.mjs and records-pr-merge.mjs:
//   - a check that a billing stop ended counts as passed when the head commit has the
//     `local-ci` status and its workflow is in COVERED;
//   - with no such status it "did not start": the PR waits;
//   - a check that failed for any other reason stays failed. The backup never changes it.
// When GitHub starts jobs again, the newest run of each check counts, so the backup ends
// by itself. No switch and no date.

/** The annotation of a job that GitHub did not start for a billing reason. */
export const BILLING_RE =
  /job was not started because (recent account payments have failed|your spending limit)/i;

export const LOCAL_CI_CONTEXT = 'local-ci';

/** The workflows whose blocking gates `ci-local.mjs --attest` runs. */
export const COVERED = new Set([
  'Qariah checks',
  'PR contract',
  'URL Leak Guard',
]);

const upper = v => String(v || '').toUpperCase();

/** The REST id of a check run: its own `id`, else the job id in its details URL. */
export function checkRunId(check) {
  if (check.id && /^\d+$/.test(String(check.id))) return String(check.id);
  return /\/job\/(\d+)/.exec(check.detailsUrl || '')?.[1] ?? null;
}

/** True when the head commit has a successful `local-ci` status. */
export function hasLocalCi(rollup) {
  return (rollup || []).some(
    c =>
      (c.context || c.name) === LOCAL_CI_CONTEXT &&
      !c.workflowName &&
      upper(c.state) === 'SUCCESS',
  );
}

/**
 * The rollup with the billing-blocked checks marked. `annotationOf(check)` gives the
 * annotation text of a failed check. It is called for failed checks only.
 *   blocked + covered + `local-ci` → conclusion SUCCESS, `localCi: true`;
 *   blocked, else                  → `billing: true` (classifyCheck reads "did not start").
 */
export function withLocalCi(rollup, annotationOf) {
  const proof = hasLocalCi(rollup);
  return (rollup || []).map(c => {
    if (upper(c.conclusion) !== 'FAILURE') return c;
    if (!BILLING_RE.test(annotationOf(c) || '')) return c;
    return proof && COVERED.has(c.workflowName)
      ? {...c, conclusion: 'SUCCESS', localCi: true}
      : {...c, billing: true};
  });
}

/** Why a billing-blocked check keeps the PR waiting, with the command that helps. */
export function billingReason(wf) {
  return COVERED.has(wf)
    ? 'did not start (a GitHub billing stop). In a checkout of the head commit, run: node scripts/ci-local.mjs --attest'
    : 'did not start (a GitHub billing stop), and local CI does not cover this workflow';
}
