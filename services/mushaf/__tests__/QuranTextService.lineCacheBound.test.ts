// @ai-generated Qariah (#1343)
/**
 * The line caches keep at most MAX_CACHED_LINES lines. Unbounded, they kept
 * every line that the reader showed, and the JS heap grew with each new page
 * (STB-05 on the Pixel 3).
 */

const mockGetLineText = jest.fn(
  (line: {page_number: number; line_number: number}) =>
    `كلمة ${line.page_number} ${line.line_number}`,
);

jest.mock('../DigitalKhattDataService', () => {
  const lines = (page: number) =>
    Array.from({length: 15}, (_, i) => ({
      page_number: page,
      line_number: i + 1,
      line_type: 'ayah',
      is_centered: 0,
      first_word_id: 1,
      last_word_id: 2,
      surah_number: 2,
    }));
  return {
    digitalKhattDataService: {
      getPageLines: (page: number) => lines(page),
      getLineText: (line: {page_number: number; line_number: number}) =>
        mockGetLineText(line),
    },
  };
});

import {MAX_CACHED_LINES, quranTextService} from '../QuranTextService';

type Caches = {
  lineTextCache: Map<string, string>;
  lineTextInfoCache: Map<string, unknown>;
};
const caches = quranTextService as unknown as Caches;

describe('QuranTextService line cache bound', () => {
  beforeEach(() => {
    caches.lineTextCache.clear();
    caches.lineTextInfoCache.clear();
    mockGetLineText.mockClear();
  });

  it('keeps at most MAX_CACHED_LINES lines in each cache', () => {
    const pages = Math.ceil(MAX_CACHED_LINES / 15) + 10;
    for (let page = 1; page <= pages; page++) {
      for (let line = 0; line < 15; line++) {
        quranTextService.analyzeText(page, line);
      }
    }
    expect(caches.lineTextCache.size).toBe(MAX_CACHED_LINES);
    expect(caches.lineTextInfoCache.size).toBe(MAX_CACHED_LINES);
    // The oldest page went out; the newest page stayed.
    expect(caches.lineTextInfoCache.has('1:0')).toBe(false);
    expect(caches.lineTextInfoCache.has(`${pages}:14`)).toBe(true);
  });

  it('serves a cached line without a new read, and reads an evicted line again', () => {
    const first = quranTextService.analyzeText(1, 0);
    expect(quranTextService.analyzeText(1, 0)).toBe(first);
    expect(mockGetLineText).toHaveBeenCalledTimes(1);

    for (let i = 0; i < MAX_CACHED_LINES; i++) {
      quranTextService.analyzeText(1000 + Math.floor(i / 15), i % 15);
    }
    const again = quranTextService.analyzeText(1, 0);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});
