#!/usr/bin/env node
// @ai
//
// scripts/mac-audio-check.mjs — can this Mac start sound?
// -------------------------------------------------------
// An iOS simulator plays through the sound service of the Mac (coreaudiod). When that service
// hangs, no app can start audio: the player shows a spinner, and each case that plays a
// recitation fails on the simulator, also on a good commit. On 2026-12-21 QP-05 failed 4 of 4
// on the simulator for this reason, and the nightly build uploaded nothing (#1890).
//
// Usage: node scripts/mac-audio-check.mjs
//   It plays a system sound at volume 0. A good Mac needs about 1 s.
// Exit: 0 = sound starts, 1 = the sound service hangs, 2 = not a Mac.
// The nightly build runs it before the iOS simulator block (qariah-sprint-run, Train mode,
// step 4). On exit 1, run the cases that play audio on the test iPhone.

import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const SOUND = '/System/Library/Sounds/Ping.aiff';
/** A hung service answers after 15 s (AudioQueueStart -66681). */
export const TIMEOUT_MS = 20000;
export const REPAIR = 'sudo killall coreaudiod';

/** Pure: the verdict for one afplay run. */
export function judge({status, signal, stderr, error}) {
  if (status === 0) return {code: 0, line: 'mac-audio: OK'};
  const why =
    String(stderr || '')
      .trim()
      .split('\n')[0] ||
    (signal ? `no answer in ${TIMEOUT_MS / 1000} s` : error?.message) ||
    `afplay exit ${status}`;
  return {
    code: 1,
    line: `mac-audio: BROKEN (${why}). No simulator can play audio. Run the cases that play audio on the test iPhone. The repair needs the owner's password: ${REPAIR}`,
  };
}

export function main(
  spawn = spawnSync,
  platform = process.platform,
  log = console.log,
) {
  if (platform !== 'darwin') {
    log('mac-audio: not a Mac');
    return 2;
  }
  const v = judge(
    spawn('afplay', ['-v', '0', '-t', '0.2', SOUND], {
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
    }),
  );
  log(v.line);
  return v.code;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href)
  process.exit(main());
