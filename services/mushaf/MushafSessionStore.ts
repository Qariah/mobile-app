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
};

function readRecent(): RecentPage[] {
  const raw = mmkv.getString(RECENT_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as RecentPage[];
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

  /** Record a page turn: remove its old entry, prepend, trim to MAX_RECENT. Also write the legacy key. */
  setLastReadPage: (p: number): void => {
    const list = readRecent();
    const without = list.filter(entry => entry.page !== p);
    const next = [{page: p, openedAt: Date.now()}, ...without].slice(
      0,
      MAX_RECENT,
    );
    writeRecent(next);
    mmkv.set(LEGACY_KEY, p);
  },

  /** Returns up to MAX_RECENT recent pages, most-recent first. */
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
  getLastReadSurahId: (): number | null =>
    mmkv.getNumber('lastReadSurahPage') === mmkv.getNumber('lastReadPage')
      ? mmkv.getNumber('lastReadSurahId') ?? null
      : null,
  /** Saves the last-read page with the surah the reader shows for it. */
  setLastRead: (page: number, surahId: number): void => {
    // Qariah (RFC-011): the recent-pages list is the source of
    // getLastReadPage, so the page goes through setLastReadPage (which also
    // writes the legacy 'lastReadPage' key that the surah is matched to).
    mushafSessionStore.setLastReadPage(page);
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
