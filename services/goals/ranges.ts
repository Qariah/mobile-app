// @ai-generated
/**
 * Set operations on ayah ranges (inclusive runs of global ayah indices).
 * Every function returns a new, sorted, merged list and never mutates its input.
 */
import {surahOfIndex, surahRange, verseKeyOfIndex} from './quranIndex';
import type {AyahRange} from './types';

/** Sorts and merges overlapping or touching ranges; drops invalid ones. */
export function normalizeRanges(ranges: readonly AyahRange[]): AyahRange[] {
  const valid = ranges
    .filter(
      r =>
        Number.isInteger(r[0]) &&
        Number.isInteger(r[1]) &&
        r[0] >= 1 &&
        r[1] >= r[0],
    )
    .map(r => [r[0], r[1]] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of valid) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], r[1]);
    } else {
      out.push([r[0], r[1]]);
    }
  }
  return out;
}

export function addRanges(
  base: readonly AyahRange[],
  more: readonly AyahRange[],
): AyahRange[] {
  return normalizeRanges([...base, ...more]);
}

/** The number of distinct ayahs in the ranges. */
export function countAyahs(ranges: readonly AyahRange[]): number {
  return normalizeRanges(ranges).reduce((n, r) => n + (r[1] - r[0] + 1), 0);
}

/** The ayahs of `a` that are not in `b`. */
export function subtractRanges(
  a: readonly AyahRange[],
  b: readonly AyahRange[],
): AyahRange[] {
  const minus = normalizeRanges(b);
  const out: AyahRange[] = [];
  for (const r of normalizeRanges(a)) {
    let start = r[0];
    const end = r[1];
    for (const m of minus) {
      if (m[1] < start || m[0] > end) continue;
      if (m[0] > start) out.push([start, m[0] - 1]);
      start = Math.max(start, m[1] + 1);
      if (start > end) break;
    }
    if (start <= end) out.push([start, end]);
  }
  return out;
}

/**
 * Quran Foundation range strings ("2:1-2:5"), split at each surah boundary,
 * as Quran.com's own client sends them.
 */
export function toQfRanges(ranges: readonly AyahRange[]): string[] {
  const out: string[] = [];
  for (const r of normalizeRanges(ranges)) {
    let start = r[0];
    while (start <= r[1]) {
      const surah = surahOfIndex(start);
      const sr = surah ? surahRange(surah) : null;
      if (!sr) break;
      const end = Math.min(r[1], sr[1]);
      const from = verseKeyOfIndex(start);
      const to = verseKeyOfIndex(end);
      if (from && to) out.push(`${from}-${to}`);
      start = end + 1;
    }
  }
  return out;
}
