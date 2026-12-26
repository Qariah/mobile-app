// @ai
// services/diagnostics/iosExitRecord.ts
// -------------------------------------
// REPORT-ONLY. Carries the last sample of the previous iOS process to this
// process (issues #301 and #1187, TECH_DEBT #196). The native side is
// modules/qariah-memory/ios/QariahExitProbe.swift.
//
// Why: Sentry's WatchdogTermination (QARIAHV2-1Z) says only that a foreground
// process ended with no crash report. Most of its events (2026-09..12) are
// processes that ended 1 to 6 s after launch, in loops of 3 to 7 relaunches,
// with no memory warning and no app hang event. The record names which of
// three causes ended the process:
//
//   foreground_memory        little jetsam headroom at the last sample, or a
//                            memory warning: a jetsam kill.
//   foreground_main_stalled  the main queue had not run for >= 1 s: a block
//                            that the user or the OS ended (shorter than
//                            Sentry's 3 s hang threshold, so no hang event).
//   foreground_unexplained   neither: a termination that no handler saw.
//
// and three normal ends: background (iOS evicted a background process),
// inactive (the app switcher was open: most likely the user removed the app),
// terminated (UIKit's willTerminate ran).
//
// Where the record goes (no new event):
//   - PostHog: properties `prev_ios_*` on the next `cold_start_began`.
//     RATE = iOS cold starts with prev_ios_exit_class = X
//            ÷ iOS cold starts with prev_ios_exit_class set,
//            grouped by prev_ios_build (not by the event's own build).
//   - Sentry: the context `prev_process_exit` and the tag
//     `first_launch_of_build` (true when the previous process ran another
//     build). The tag answers #1187: a Skia Metal shader compile on the main
//     thread is slow when the shader cache is cold, after an update.
//
// The record is read once per process, then deleted after the cold-start
// event takes it (the native side keeps it until then, so a process that dies
// before it reports does not lose the record; the newer record wins). Never
// throws.

import {Platform} from 'react-native';
import {
  clearPreviousIosExit,
  takePreviousIosExit,
  type IosExitRecord,
} from '../../modules/qariah-memory';

export type IosExitClass =
  | 'background'
  | 'terminated'
  | 'inactive'
  | 'foreground_memory'
  | 'foreground_main_stalled'
  | 'foreground_unexplained';

/** Headroom under this many MB at the last sample counts as a jetsam kill. */
export const LOW_HEADROOM_MB = 200;
/** A main-queue ping older than this at the last sample counts as a block. */
export const MAIN_STALL_MS = 1000;

/** How the previous process ended, from its last sample. */
export function classifyIosExit(r: IosExitRecord): IosExitClass {
  if (r.state === 'background') return 'background';
  if (r.state === 'terminated') return 'terminated';
  if (r.state === 'inactive') return 'inactive';
  const lowHeadroom = r.headroom_mb >= 0 && r.headroom_mb < LOW_HEADROOM_MB;
  if (lowHeadroom || r.memory_warnings > 0) return 'foreground_memory';
  if (r.main_stall_ms >= MAIN_STALL_MS) return 'foreground_main_stalled';
  return 'foreground_unexplained';
}

export interface PrevIosExitProps {
  prev_ios_exit_class: IosExitClass;
  prev_ios_build: string;
  prev_ios_state: string;
  prev_ios_uptime_ms: number;
  prev_ios_footprint_mb: number;
  prev_ios_headroom_mb: number;
  prev_ios_peak_footprint_mb: number;
  prev_ios_min_headroom_mb: number;
  prev_ios_main_stall_ms: number;
  prev_ios_max_main_stall_ms: number;
  prev_ios_memory_warnings: number;
}

// undefined = not read yet; null = read, and there is no record.
let cached: IosExitRecord | null | undefined;

function record(): IosExitRecord | null {
  if (cached === undefined) {
    cached = Platform.OS === 'ios' ? takePreviousIosExit() : null;
  }
  return cached;
}

/** The `cold_start_began` properties, or {} when there is no record. */
export function previousIosExitProps():
  | PrevIosExitProps
  | Record<string, never> {
  const r = record();
  if (!r) return {};
  return {
    prev_ios_exit_class: classifyIosExit(r),
    prev_ios_build: r.build,
    prev_ios_state: r.state,
    prev_ios_uptime_ms: r.uptime_ms,
    prev_ios_footprint_mb: r.footprint_mb,
    prev_ios_headroom_mb: r.headroom_mb,
    prev_ios_peak_footprint_mb: r.peak_footprint_mb,
    prev_ios_min_headroom_mb: r.min_headroom_mb,
    prev_ios_main_stall_ms: r.main_stall_ms,
    prev_ios_max_main_stall_ms: r.max_main_stall_ms,
    prev_ios_memory_warnings: r.memory_warnings,
  };
}

/**
 * 'true' when the previous process ran another build (the first launch after
 * an update), 'false' when it ran this build, 'unknown' with no record.
 */
export function firstLaunchOfBuild(
  currentBuild: string | undefined,
): 'true' | 'false' | 'unknown' {
  const r = record();
  if (!r || !currentBuild || r.build === 'unknown') return 'unknown';
  return r.build === currentBuild ? 'false' : 'true';
}

/** The record for the Sentry context, or null. */
export function previousIosExitContext(): Record<string, unknown> | null {
  const r = record();
  return r ? {...r, exit_class: classifyIosExit(r)} : null;
}

/** Deletes the native record after `cold_start_began` took it. */
export function markPreviousIosExitReported(): void {
  if (record()) clearPreviousIosExit();
}

/** Test seam. */
export function __resetIosExitRecordForTests(): void {
  cached = undefined;
}
