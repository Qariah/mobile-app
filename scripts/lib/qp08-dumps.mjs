// @ai
//
// scripts/lib/qp08-dumps.mjs — read the device dumps of the Android QP-08 case
// (docs/operations/regression-test-plan.md, QP-08; scripts/android-qp08.mjs).
//
// The 4920 Pixel 3 claim said "0 notification records", but its artifact held only
// three grep lines of `dumpsys media_session` and no `dumpsys notification` output
// (audit 5429 F2, #1480). So a QP-08 claim keeps the full dumps, and its artifact is
// the notification file. These functions decide each half from the full text.

import {ANDROID_PACKAGE_NAME} from './app-ids.mjs';

export const PKG = ANDROID_PACKAGE_NAME;

/**
 * The playback states of the Qariah media sessions in a full `dumpsys media_session`
 * text, in order. A session block starts at a line that ends with `(userId=<n>)`; its
 * `package=` line names the app, and its `state=PlaybackState {state=<n>` line the state.
 */
export function qariahSessionStates(text, pkg = PKG) {
  const states = [];
  let current = null;
  for (const line of String(text || '').split('\n')) {
    if (/\(userId=-?\d+\)\s*$/.test(line)) current = null;
    const p = /^\s*package=(\S+)/.exec(line);
    if (p) current = p[1];
    const s = /state=PlaybackState \{state=(\d+)/.exec(line);
    if (s && current === pkg) states.push(Number(s[1]));
  }
  return states;
}

/** The `NotificationRecord` lines of the Qariah app in a full `dumpsys notification` text. */
export function qariahNotificationRecords(text, pkg = PKG) {
  return String(text || '')
    .split('\n')
    .filter(l => /NotificationRecord\(/.test(l) && l.includes(`pkg=${pkg} `));
}

/**
 * Is this text a full dump, and not a grep of one? A full `dumpsys media_session` has
 * the `Sessions Stack` header; a full `dumpsys notification` has its state header.
 */
export function isFullMediaDump(text) {
  return /Sessions Stack/.test(String(text || ''));
}
export function isFullNotificationDump(text) {
  return /Current Notification Manager state|Notification List:/.test(
    String(text || ''),
  );
}

/**
 * The verdict of a QP-08 half. `flowExit` = the exit code of the Maestro flow.
 * stops: the flow passes, no Qariah session shows state=3 (playing), and the
 *   notification dump has 0 Qariah records.
 * replay: the flow passes, and a Qariah session shows state=3.
 * A dump that is missing or not full gives FAIL: the claim must not say more than
 * its artifact proves.
 * → {result: 'PASS'|'FAIL', note}
 */
export function qp08Verdict(part, {flowExit, media, notification} = {}) {
  const why = [];
  if (flowExit !== 0) why.push(`flow exit ${flowExit}`);
  if (!isFullMediaDump(media)) why.push('no full dumpsys media_session');
  const states = qariahSessionStates(media);
  const st = states.length ? states.join(',') : 'none';
  if (part === 'stops') {
    if (!isFullNotificationDump(notification))
      why.push('no full dumpsys notification --noredact');
    const n = qariahNotificationRecords(notification).length;
    if (states.includes(3)) why.push('a Qariah session still plays (state=3)');
    if (n > 0) why.push(`${n} Qariah notification record(s)`);
    const note = `stops: Qariah session states ${st}; ${n} Qariah notification records`;
    return why.length
      ? {result: 'FAIL', note: `${note}; ${why.join('; ')}`}
      : {result: 'PASS', note};
  }
  if (part === 'replay') {
    if (!states.includes(3)) why.push('no Qariah session with state=3');
    const note = `replay: Qariah session states ${st}`;
    return why.length
      ? {result: 'FAIL', note: `${note}; ${why.join('; ')}`}
      : {result: 'PASS', note};
  }
  throw new Error(`unknown QP-08 part: ${part}`);
}
