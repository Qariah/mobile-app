import {createMMKV} from 'react-native-mmkv';

const mmkv = createMMKV({id: 'mushaf-session'});
// @ai Qariah (#1393): true while a reader of this process is open; the MMKV flag can come from the last process.
let readerOpen = false;

const RECENT_KEY = 'lastReadPages';
const LEGACY_KEY = 'lastReadPage';
// RFC-011 MAX_HISTORY_SIZE. The carousel caps the display to `branding.continueReadingHistorySize`.
const MAX_RECENT = 10;

export type RecentPage = {
  page: number;
  openedAt: number;
  /** The surah that the reader's header named on the page. Absent when it was not known (#2082). */
  surahId?: number;
};

/** One surah is one stopping point (#2083). With a surah missing on one side, compare the page. */
function isSameStop(a: RecentPage, b: RecentPage): boolean {
  return a.surahId && b.surahId ? a.surahId === b.surahId : a.page === b.page;
}

function lastReadSurahId(): number | null {
  return mmkv.getNumber('lastReadSurahPage') === mmkv.getNumber(LEGACY_KEY)
    ? mmkv.getNumber('lastReadSurahId') ?? null
    : null;
}

function readRecent(): RecentPage[] {
  const raw = mmkv.getString(RECENT_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const [first, ...rest] = parsed as RecentPage[];
        if (!first || first.surahId) return parsed as RecentPage[];
        // An older version saved the surah of the last page only in its own keys.
        const surahId = lastReadSurahId() ?? undefined;
        return [
          first.page === mmkv.getNumber(LEGACY_KEY)
            ? {...first, surahId}
            : first,
          ...rest,
        ];
      }
    } catch {
      // fall through to legacy migration
    }
  }
  const legacy = mmkv.getNumber(LEGACY_KEY);
  if (typeof legacy === 'number' && legacy > 0) {
    return [{page: legacy, openedAt: Date.now()}];
  }
  return [];
}

function writeRecent(list: RecentPage[]): void {
  mmkv.set(RECENT_KEY, JSON.stringify(list));
}

/** Put a stop first, remove its old entry, trim to MAX_RECENT. Also write the legacy key. */
function recordStop(page: number, surahId?: number): void {
  const stop: RecentPage = {page, openedAt: Date.now(), surahId};
  const others = readRecent().filter(entry => !isSameStop(entry, stop));
  writeRecent([stop, ...others].slice(0, MAX_RECENT));
  mmkv.set(LEGACY_KEY, page);
}

export const mushafSessionStore = {
  getLastScreenWasMushaf: (): boolean =>
    mmkv.getBoolean('lastScreenWasMushaf') ?? false,
  setLastScreenWasMushaf: (v: boolean): void => {
    readerOpen = v; // @ai
    mmkv.set('lastScreenWasMushaf', v);
  },
  // @ai-start
  // A launch that skips the restore (onboarding, deep link) clears the flag,
  // else the next launch opens the reader. An open reader keeps it (#1393).
  skipReaderRestore: (): void => {
    if (!readerOpen) mmkv.set('lastScreenWasMushaf', false);
  },
  // @ai-end

  /** Returns the most recently opened page, or null when no reading history. */
  getLastReadPage: (): number | null => {
    const list = readRecent();
    return list[0]?.page ?? null;
  },

  /** Record a page whose surah is not known yet. */
  setLastReadPage: (p: number): void => recordStop(p),

  /** Returns up to MAX_RECENT recent pages, most-recent first, one for each known surah. */
  getRecentPages: (): RecentPage[] => readRecent(),
  // @ai-start
  /**
   * The surah the reader's header named on the last-read page, or null.
   *
   * A page alone cannot name it: 58 surahs start on a page that also ends
   * the surah before, and a few pages start three. "Continue reading" used
   * to guess from the page and named the previous surah (open Ya-Sin, go
   * back: "Continue reading: Fatir").
   *
   * The surah is saved with the page it was shown on and returned only for
   * that page, so a page saved alone (an install from before this was
   * saved, or `setLastReadPage`) is never paired with another page's surah.
   */
  getLastReadSurahId: (): number | null => lastReadSurahId(),
  /** Saves the last-read page with the surah the reader shows for it. */
  setLastRead: (page: number, surahId: number): void => {
    // Qariah (RFC-011): the recent-pages list is the source of
    // getLastReadPage, so the page goes through recordStop (which also
    // writes the legacy 'lastReadPage' key that the surah is matched to).
    recordStop(page, surahId);
    mmkv.set('lastReadSurahId', surahId);
    mmkv.set('lastReadSurahPage', page);
  },
  // @ai-end
  // @ai-start
  // The Continue Reading line the widgets last showed for a page. A snapshot
  // taken before the Mushaf data loads reads it back.
  getLastOpeningText: (page: number): string =>
    mmkv.getNumber('lastOpeningPage') === page
      ? mmkv.getString('lastOpeningText') ?? ''
      : '',
  setLastOpeningText: (page: number, text: string): void => {
    mmkv.set('lastOpeningPage', page);
    mmkv.set('lastOpeningText', text);
  },
  // @ai-end
};
