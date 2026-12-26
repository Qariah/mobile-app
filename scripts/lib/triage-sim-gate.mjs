// @ai
//
// scripts/lib/triage-sim-gate.mjs
// -------------------------------
// Keeps simulator-only Sentry issues out of the triage bot's GitHub issues.
//
// WHY
// ---
// The release train runs RELEASE builds on iOS simulators. A release build sends
// `environment: production`, so the `beforeSend` drop of `development` events in
// `app/_layout.tsx` does not catch it. GitHub #1355 (Sentry QARIAHV2-9J, App
// Hang, level `error`) was filed as actionable: all 4 of its events had
// `contexts.device.simulator: true` and `contexts.app.build_type: simulator`
// (train builds 5228, 5229). The `device` tag of those events reads
// `iPhone18,1`, so the device-name lab gate (./triage-lab-gate.mjs) cannot see
// them. GitHub #1357 asks for this gate.
//
// THE RULE
// --------
//   - An issue whose sampled events ALL come from a simulator is skipped, at
//     any level (a crash too): no issue, no label. A simulator is not a user.
//   - A mixed issue (some simulator events, some real) is filed as before.
//   - A physical device is never a simulator. A crash on the lab Pixel 3 still
//     files (its events carry `device.simulator: false`).
//
// UNKNOWN IS NOT A SIMULATOR. A failed fetch, an empty sample, an event with no
// simulator marker, or a sample that does not cover every event of the issue
// all keep the issue. A wrong skip hides a real user problem. A wrong file only
// repeats the behaviour before this gate.
//
// Pure functions, except `applySimGate`, which calls the `fetchEvents` function
// that its caller passes in. The module makes no network call itself.

/** The number of events that the triage bot asks Sentry for, per issue. */
export const SIM_SAMPLE_SIZE = 100;

const isTrue = v => v === true || String(v).toLowerCase() === 'true';
const isSim = v => String(v ?? '').toLowerCase() === 'simulator';

/** The value of tag `key` in a Sentry event `tags` list ([{key, value}]). */
const tagOf = (event, key) => {
  const tags = Array.isArray(event?.tags) ? event.tags : [];
  return tags.find(t => t?.key === key)?.value;
};

/**
 * True when one Sentry event (from `issues/<id>/events/?full=true`) comes from
 * a simulator: one marker is sufficient (`device.simulator: true`,
 * `app.build_type: simulator`, `device.model_id: simulator`, in the contexts or
 * in the tags of the same name). A physical device has none of them.
 * @param {object} event
 */
export function isSimulatorEvent(event) {
  const device = event?.contexts?.device || {};
  const app = event?.contexts?.app || {};
  if (isTrue(device.simulator)) return true;
  if (isSim(app.build_type)) return true;
  if (isSim(device.model_id)) return true;
  return (
    isTrue(tagOf(event, 'device.simulator')) ||
    isSim(tagOf(event, 'build_type')) ||
    isSim(tagOf(event, 'app.build_type'))
  );
}

/**
 * True only when the sample is not empty, covers every event of the issue, and
 * every event in it comes from a simulator.
 * @param {object[]} events  the sampled events
 * @param {number|string} total  every event of the issue (Sentry `count`).
 *   When the sample is smaller than the total, the events that were not
 *   sampled are unknown, and unknown is not a simulator. A missing or
 *   non-numeric total is unknown too.
 */
export function simulatorOnly(events, total) {
  const list = Array.isArray(events) ? events : [];
  if (!list.length) return false;
  // A missing or unreadable count is unknown, and unknown is not a simulator.
  if (total === null || total === undefined || total === '') return false;
  const n = Number(total);
  if (!Number.isFinite(n) || n > list.length) return false;
  return list.every(isSimulatorEvent);
}

/**
 * Drop the simulator-only issues from a list of fresh issues.
 *
 * @param {object[]} issues  Sentry issues ({id, shortId, count, level, ...})
 * @param {object} o
 * @param {(issue: object) => Promise<object[]>} o.fetchEvents  the sampled
 *   events of the issue. A throw means "unknown".
 * @param {(line: string) => void} [o.log]
 * @returns {Promise<{kept: object[], skipped: Array<{shortId: string, total: number}>}>}
 */
export async function applySimGate(issues, {fetchEvents, log}) {
  const kept = [];
  const skipped = [];
  for (const i of issues) {
    let events = null;
    try {
      events = await fetchEvents(i);
    } catch {
      // Unknown is not a simulator: keep the issue and file it as before.
    }
    if (events && simulatorOnly(events, i.count)) {
      if (log)
        log(`  · skip ${i.shortId}: simulator only (${events.length} events)`);
      skipped.push({shortId: i.shortId, total: events.length});
      continue;
    }
    kept.push(i);
  }
  return {kept, skipped};
}

/**
 * True only when every event that came AFTER `sinceMs` comes from a simulator,
 * and the sample shows all of them. The reopen pass of
 * scripts/triage-lifecycle.mjs uses it (GitHub #1355: QARIAHV2-9J was closed
 * as lab noise on 2026-12-02 and reopened on 2026-12-11 because train build
 * 5423 sent the same hang from two simulators).
 *
 * Sentry returns the newest events first. The sample covers every event after
 * `sinceMs` when it is smaller than `sampleSize` (no event left out) or when
 * it holds one event at or before `sinceMs`. A sample that does not cover them
 * is unknown, and unknown is not a simulator: the issue reopens as before.
 * @param {object[]} events  the sampled events (each with `dateCreated`)
 * @param {number} sinceMs  the close time of the GitHub issue
 * @param {number} [sampleSize]  the `per_page` of the request
 */
export function simulatorOnlySince(
  events,
  sinceMs,
  sampleSize = SIM_SAMPLE_SIZE,
) {
  const list = Array.isArray(events) ? events : [];
  if (!list.length || !Number.isFinite(sinceMs)) return false;
  const at = e => Date.parse(e?.dateCreated);
  const covered = list.length < sampleSize || list.some(e => at(e) <= sinceMs);
  if (!covered) return false;
  // An event with no readable date counts as new: it must be a simulator too.
  const after = list.filter(e => !(at(e) <= sinceMs));
  return after.length > 0 && after.every(isSimulatorEvent);
}
