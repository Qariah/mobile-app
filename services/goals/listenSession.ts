// @ai-generated
/**
 * The listen counter, without React Native: it reads player snapshots and
 * returns the seconds and the ayahs that the person listened to.
 *
 * - Seconds: the media time that played, divided by the rate, so 10 minutes
 *   at 1.5x counts about 6.7 minutes. A seek is not listening: a jump larger
 *   than the wall time allows is not counted.
 * - Ayahs with timings: an ayah counts when 60 % or more of its audio played.
 * - Ayahs with no timings (decision 5A): a surah played to the end counts all
 *   its ayahs, when half or more of the track played.
 *
 * The counter never counts from the follow-along highlight: the highlight
 * stops in the background, the audio does not.
 */
import {surahRange, ayahIndex} from './quranIndex';
import {addRanges} from './ranges';
import type {AyahRange} from './types';

export interface ListenSnapshot {
  /** Identifies the track; null when nothing is loaded. */
  trackKey: string | null;
  surah: number | null;
  rewayatId: string | null;
  state: string;
  /** Seconds. */
  position: number;
  /** Seconds; 0 when unknown. */
  duration: number;
  rate: number;
}

/** One ayah's audio span, in milliseconds. */
export interface AyahSpan {
  ayah: number;
  fromMs: number;
  toMs: number;
}

/** An ayah counts when this share of its audio played. */
export const AYAH_PLAYED_SHARE = 0.6;
/** A track counts as played to the end within this many seconds of its end. */
export const END_SLACK_SECONDS = 3;
/** The share of a track that must play before "to the end" counts. */
export const COMPLETION_SHARE = 0.5;
/** Slack for a late position tick, in seconds. */
const TICK_SLACK_SECONDS = 2.5;

type Interval = [number, number];

function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + 0.25) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

function overlap(list: readonly Interval[], from: number, to: number): number {
  let n = 0;
  for (const iv of list) {
    const a = Math.max(iv[0], from);
    const b = Math.min(iv[1], to);
    if (b > a) n += b - a;
  }
  return n;
}

export class ListenSession {
  private trackKey: string | null = null;
  private surah: number | null = null;
  private duration = 0;
  private played: Interval[] = [];
  private lastPos: number | null = null;
  private lastAt: number | null = null;
  private lastPlaying = false;
  private completed = false;
  /** undefined: not known yet; null: the recitation has no timings. */
  private spans: AyahSpan[] | null | undefined = undefined;

  private pendingSeconds = 0;
  private pendingRanges: AyahRange[] = [];

  /** The track that needs timings, once per track; read by the wrapper. */
  timingRequest: {trackKey: string; rewayatId: string; surah: number} | null =
    null;

  onSnapshot(s: ListenSnapshot, nowMs: number): void {
    if (s.trackKey !== this.trackKey) {
      this.finishTrack();
      this.startTrack(s);
    }
    if (s.duration > 0) this.duration = s.duration;
    const playing = s.state === 'playing';
    if (
      playing &&
      this.lastPlaying &&
      this.lastPos !== null &&
      this.lastAt !== null
    ) {
      const media = s.position - this.lastPos;
      const wall = Math.max(0, (nowMs - this.lastAt) / 1000);
      const rate = s.rate > 0 ? s.rate : 1;
      if (media > 0 && media <= wall * rate + TICK_SLACK_SECONDS) {
        this.played = mergeIntervals([
          ...this.played,
          [this.lastPos, s.position],
        ]);
        this.pendingSeconds += Math.min(media / rate, wall + 1);
      }
    }
    this.lastPlaying = playing;
    this.lastPos = s.position;
    this.lastAt = nowMs;
    if (playing || s.state === 'ended') this.checkCompletion(s);
  }

  /** The timings of the current track arrived (null: it has none). */
  setTimings(trackKey: string, spans: AyahSpan[] | null): void {
    if (trackKey !== this.trackKey) return;
    this.spans = spans && spans.length > 0 ? spans : null;
  }

  /** Seconds since the last drain, and every ayah counted so far. */
  drain(): {seconds: number; ranges: AyahRange[]} {
    const ranges = addRanges(this.pendingRanges, this.currentRanges());
    const seconds = Math.round(this.pendingSeconds * 10) / 10;
    this.pendingSeconds = 0;
    this.pendingRanges = [];
    return {seconds, ranges};
  }

  /**
   * A new day started (the wrapper drained the old day first). The ayahs that
   * the current track played before midnight belong to the old day, so the
   * count of the track starts again. A surah that ends after midnight with
   * most of it played before counts for neither day: a rare case, and no day
   * gets ayahs that it did not earn.
   */
  startNewDay(): void {
    this.played = [];
    this.completed = false;
    this.pendingSeconds = 0;
    this.pendingRanges = [];
  }

  /** Seconds waiting to be written. */
  get pending(): number {
    return this.pendingSeconds;
  }

  private startTrack(s: ListenSnapshot): void {
    this.trackKey = s.trackKey;
    this.surah = s.surah;
    this.duration = s.duration > 0 ? s.duration : 0;
    this.played = [];
    this.lastPos = null;
    this.lastAt = null;
    this.lastPlaying = false;
    this.completed = false;
    this.spans = undefined;
    this.timingRequest =
      s.trackKey && s.surah && s.rewayatId
        ? {trackKey: s.trackKey, rewayatId: s.rewayatId, surah: s.surah}
        : null;
    if (!this.timingRequest) this.spans = null;
  }

  private finishTrack(): void {
    if (!this.trackKey) return;
    this.pendingRanges = addRanges(this.pendingRanges, this.currentRanges());
  }

  private checkCompletion(s: ListenSnapshot): void {
    if (this.completed || !this.surah || this.duration <= 0) return;
    const nearEnd =
      s.state === 'ended' ||
      (this.lastPos ?? 0) >= this.duration - END_SLACK_SECONDS;
    if (!nearEnd) return;
    const share = overlap(this.played, 0, this.duration) / this.duration;
    if (share >= COMPLETION_SHARE) this.completed = true;
  }

  /** The ayahs counted for the current track. */
  private currentRanges(): AyahRange[] {
    if (!this.surah) return [];
    if (this.spans) {
      const out: AyahRange[] = [];
      for (const sp of this.spans) {
        const len = (sp.toMs - sp.fromMs) / 1000;
        if (len <= 0) continue;
        const heard = overlap(this.played, sp.fromMs / 1000, sp.toMs / 1000);
        if (heard / len < AYAH_PLAYED_SHARE) continue;
        const idx = ayahIndex(this.surah, sp.ayah);
        if (idx !== null) out.push([idx, idx]);
      }
      return addRanges([], out);
    }
    // No timings (or they did not arrive yet): decision 5A.
    if (!this.completed) return [];
    const r = surahRange(this.surah);
    return r ? [r] : [];
  }
}
