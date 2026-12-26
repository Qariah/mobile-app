// @ai-generated
/**
 * Qariah (#1115): the bundled timings have one entry for each Hafs ayah.
 *
 * Zaynab Talha's Fatir (35) had no entry for ayah 1, and her Yunus (10)
 * labelled ayahs 102-109 as 101-108. The mushaf player then started Fatir at
 * ayah 2 and highlighted one ayah behind the recitation. A missing entry is
 * found here, not by a user. An ayah that a recording does not contain is in
 * BUNDLED_TIMINGS_ABSENT_AYAHS.
 */
import {SURAHS} from '@/data/surahData';
import {
  BUNDLED_TIMINGS,
  BUNDLED_TIMINGS_ABSENT_AYAHS,
  BUNDLED_TIMINGS_REV,
  getBundledRevision,
} from '../index';

const ZAYNAB = 'f543c610-837d-5fc5-825f-0b51752aa3a4';

describe('bundled timings', () => {
  for (const [rewayatId, bySurah] of Object.entries(BUNDLED_TIMINGS)) {
    describe(rewayatId, () => {
      it.each(Object.keys(bySurah).map(Number))(
        'surah %i has one entry for each Hafs ayah, in order',
        surah => {
          const absent = BUNDLED_TIMINGS_ABSENT_AYAHS[rewayatId]?.[surah] ?? [];
          const expected = Array.from(
            {length: SURAHS[surah - 1].verses_count},
            (_, i) => i + 1,
          ).filter(a => !absent.includes(a));
          const entries = bySurah[surah];
          expect(entries.map(e => e.ayahNumber)).toEqual(expected);
          for (const [i, e] of entries.entries()) {
            expect(e.surahNumber).toBe(surah);
            expect(e.timestampTo).toBeGreaterThan(e.timestampFrom);
            expect(e.durationMs).toBe(e.timestampTo - e.timestampFrom);
            if (i > 0) {
              expect(e.timestampFrom).toBeGreaterThanOrEqual(
                entries[i - 1].timestampTo,
              );
            }
          }
        },
      );
    });
  }

  it('Fatir starts at ayah 1 after the basmala, and ayah 2 at 36.93 s', () => {
    const fatir = BUNDLED_TIMINGS[ZAYNAB][35];
    expect(fatir[0]).toMatchObject({ayahNumber: 1, timestampFrom: 5170});
    expect(fatir[1]).toMatchObject({ayahNumber: 2, timestampFrom: 36930});
  });

  it('Yunus has no entry for ayah 101 (not in the recording); ayah 102 is at 2147.8 s', () => {
    const yunus = BUNDLED_TIMINGS[ZAYNAB][10];
    expect(yunus.find(e => e.ayahNumber === 101)).toBeUndefined();
    expect(yunus.find(e => e.ayahNumber === 102)).toMatchObject({
      timestampFrom: 2147800,
    });
  });

  it("Al-An'am ayah 2 ends at 47.18 s, and ayahs 21 and 22 split at 406.05 s", () => {
    const anam = BUNDLED_TIMINGS[ZAYNAB][6];
    expect(anam[1]).toMatchObject({ayahNumber: 2, timestampTo: 47180});
    expect(anam[2]).toMatchObject({ayahNumber: 3, timestampFrom: 47180});
    expect(anam[20]).toMatchObject({ayahNumber: 21, timestampTo: 406050});
    expect(anam[21]).toMatchObject({ayahNumber: 22, timestampFrom: 406050});
  });

  it('a corrected surah has a revision above 0; the others have 0', () => {
    expect(getBundledRevision(ZAYNAB, 6)).toBe(1);
    expect(getBundledRevision(ZAYNAB, 35)).toBe(1);
    expect(getBundledRevision(ZAYNAB, 10)).toBe(1);
    expect(getBundledRevision(ZAYNAB, 36)).toBe(0);
    expect(getBundledRevision('unknown-rewayah', 35)).toBe(0);
  });

  it('every revision is an integer of 0 or more for a bundled surah', () => {
    for (const [rewayatId, bySurah] of Object.entries(BUNDLED_TIMINGS_REV)) {
      for (const [surah, rev] of Object.entries(bySurah)) {
        expect(BUNDLED_TIMINGS[rewayatId]?.[Number(surah)]).toBeDefined();
        expect(Number.isSafeInteger(rev) && rev >= 0).toBe(true);
      }
    }
  });
});
