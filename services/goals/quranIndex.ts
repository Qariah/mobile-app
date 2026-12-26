// @ai-generated
/**
 * Pure lookups over the static Quran index (quranData.ts): verse keys, global
 * ayah indices, page and surah ranges, and juz of a page. No React Native and
 * no database, so the goal math runs in Jest and in a background tick.
 */
import {
  JUZ_START_PAGES,
  PAGE_FIRST_AYAH,
  SURAH_AYAH_COUNTS,
  TOTAL_AYAHS,
  TOTAL_PAGES,
} from './quranData';
import type {AyahRange} from './types';

/** SURAH_OFFSET[i] = the number of ayahs before surah i + 1. */
const SURAH_OFFSET: number[] = (() => {
  const out = [0];
  for (let i = 0; i < SURAH_AYAH_COUNTS.length; i++) {
    out.push(out[i] + SURAH_AYAH_COUNTS[i]);
  }
  return out;
})();

export function isValidSurah(surah: number): boolean {
  return Number.isInteger(surah) && surah >= 1 && surah <= 114;
}

export function isValidPage(page: number): boolean {
  return Number.isInteger(page) && page >= 1 && page <= TOTAL_PAGES;
}

/** The global index of surah:ayah, or null when the pair does not exist. */
export function ayahIndex(surah: number, ayah: number): number | null {
  if (!isValidSurah(surah)) return null;
  if (!Number.isInteger(ayah) || ayah < 1) return null;
  if (ayah > SURAH_AYAH_COUNTS[surah - 1]) return null;
  return SURAH_OFFSET[surah - 1] + ayah;
}

/** [surah, ayah] of a global index, or null when out of range. */
export function ayahOfIndex(index: number): [number, number] | null {
  if (!Number.isInteger(index) || index < 1 || index > TOTAL_AYAHS) return null;
  let lo = 0;
  let hi = 113;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (SURAH_OFFSET[mid] < index) lo = mid;
    else hi = mid - 1;
  }
  return [lo + 1, index - SURAH_OFFSET[lo]];
}

export function verseKeyOfIndex(index: number): string | null {
  const pair = ayahOfIndex(index);
  return pair ? `${pair[0]}:${pair[1]}` : null;
}

/** The surah of a global index (1–114), or null. */
export function surahOfIndex(index: number): number | null {
  const pair = ayahOfIndex(index);
  return pair ? pair[0] : null;
}

/** All the ayahs of a surah, as one range. */
export function surahRange(surah: number): AyahRange | null {
  if (!isValidSurah(surah)) return null;
  return [SURAH_OFFSET[surah - 1] + 1, SURAH_OFFSET[surah]];
}

export function surahAyahCount(surah: number): number {
  return isValidSurah(surah) ? SURAH_AYAH_COUNTS[surah - 1] : 0;
}

/**
 * The ayahs that start on a page, as one range. An ayah that runs onto the
 * next page belongs to the page where it starts. A page in the middle of a
 * long ayah (none in the Madani layout) would return null.
 */
export function pageRange(page: number): AyahRange | null {
  if (!isValidPage(page)) return null;
  const first = PAGE_FIRST_AYAH[page - 1];
  const next = page < TOTAL_PAGES ? PAGE_FIRST_AYAH[page] : TOTAL_AYAHS + 1;
  if (next <= first) return null;
  return [first, next - 1];
}

/** The juz of a page (1–30). */
export function juzOfPage(page: number): number {
  for (let i = JUZ_START_PAGES.length - 1; i >= 0; i--) {
    if (page >= JUZ_START_PAGES[i]) return i + 1;
  }
  return 1;
}

/** The number of pages in a juz (20 for most; juz 30 has 23). */
export function pagesInJuz(juz: number): number {
  if (juz < 1 || juz > 30) return 0;
  const start = JUZ_START_PAGES[juz - 1];
  const end = juz < 30 ? JUZ_START_PAGES[juz] - 1 : TOTAL_PAGES;
  return end - start + 1;
}
