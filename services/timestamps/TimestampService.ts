import {timestampDatabaseService} from './TimestampDatabaseService';
// @ai-start
import {
  TIMESTAMP_DATA_VERSION,
  timestampFetchService,
} from './TimestampFetchService';
// @ai-end
import type {AyahTimestamp} from '@/types/timestamps';
import {isWordTimesTestSurah} from '@/assets/data/timings/wordTimesTest'; // @ai Qariah (#847)

class TimestampService {
  // @ai Qariah (#846): each entry keeps the timing revision of its file.
  private cache = new Map<string, {rev: number; timestamps: AyahTimestamp[]}>();
  // @ai-start
  // Loads going on, by key. A surah asked for again before its first load
  // settled (the player and the numbering check ask for the same ones) waits
  // for that load instead of downloading and saving it a second time.
  private inFlight = new Map<string, Promise<AyahTimestamp[] | null>>();
  // @ai-end

  async initialize(): Promise<void> {
    await timestampDatabaseService.initialize();
  }

  /**
   * Check if a rewayat has timestamp support (static check, no network).
   */
  hasTimestampSource(rewayatId: string): boolean {
    return timestampFetchService.hasSource(rewayatId);
  }

  /**
   * Get timestamps for a surah. Checks:
   * 1. In-memory cache (instant)
   * 2. SQLite cache (fast, ~1ms)
   * 3. API fetch + cache (network, ~200ms)
   */
  async getTimestampsForSurah(
    rewayatId: string,
    surahNumber: number,
  ): Promise<AyahTimestamp[] | null> {
    const key = `${rewayatId}-${surahNumber}`;

    // 1. In-memory cache
    const cached = this.cache.get(key);
    // @ai Qariah (#846): only an entry of the catalog's revision.
    if (cached && this.isCurrent(rewayatId, surahNumber, cached.rev)) {
      return cached.timestamps;
    }

    // @ai-start
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const load = this.loadTimestamps(key, rewayatId, surahNumber).finally(
      () => {
        if (this.inFlight.get(key) === load) this.inFlight.delete(key);
      },
    );
    this.inFlight.set(key, load);
    return load;
  }

  // @ai-start
  /**
   * Qariah (#846): a cached file is current when its revision is the
   * catalog's revision. With no catalog row (null), any revision is current.
   */
  private isCurrent(rewayatId: string, surahNumber: number, rev: number) {
    const wanted = timestampFetchService.revision(rewayatId, surahNumber);
    return wanted === null || rev === wanted;
  }
  // @ai-end

  private async loadTimestamps(
    key: string,
    rewayatId: string,
    surahNumber: number,
  ): Promise<AyahTimestamp[] | null> {
    // @ai-end
    const wanted = timestampFetchService.revision(rewayatId, surahNumber); // @ai Qariah (#846)
    try {
      // @ai-start
      // 2. SQLite cache. Opened here if it could not be at launch: every
      // lookup used to fail then, with no download either, so no surah had
      // verse tracking until the app was restarted. If it still cannot be
      // read, the timings are downloaded (and played without being kept).
      let dbTimestamps: AyahTimestamp[] = [];
      let stale = false;
      // Qariah (#846, #847): the revision of the cached file (null when the
      // surah is not cached), and whether it can be used as it is.
      let cachedRev: number | null = null;
      let current = false;
      try {
        await timestampDatabaseService.initialize();
        dbTimestamps = await timestampDatabaseService.getTimestampsForSurah(
          rewayatId,
          surahNumber,
        );
        cachedRev = await timestampDatabaseService.getCachedRevision(
          rewayatId,
          surahNumber,
        );
        // Qariah (#847): an older build dropped the word times of the file it
        // cached. While the catalog covers the surah, fetch it once again (the
        // new row keeps them); with no network the cached file is shown below.
        // A test build always loads its test surah again (wordTimesTest.ts).
        const wordTimesDue =
          (cachedRev !== null &&
            !(await timestampDatabaseService.keepsWordTimes(
              rewayatId,
              surahNumber,
            )) &&
            timestampFetchService.hasSurah(rewayatId, surahNumber)) ||
          isWordTimesTestSurah(rewayatId, surahNumber);
        current =
          cachedRev !== null &&
          (wanted === null || cachedRev === wanted) &&
          !wordTimesDue;

        // Timings cached before TIMESTAMP_DATA_VERSION was bumped (they were
        // regenerated) are fetched again; they are only used while the new
        // ones cannot be fetched (offline), and not kept in memory so a later
        // load tries again.
        stale =
          dbTimestamps.length > 0 &&
          (await timestampDatabaseService.getCachedDataVersion(
            rewayatId,
            surahNumber,
          )) !== TIMESTAMP_DATA_VERSION;
      } catch (error) {
        console.warn('[Timestamps] Cache unavailable, downloading:', error);
      }
      // @ai-end

      // @ai Only timings saved at the current data version (and, Qariah
      // #846, the catalog's revision) are final.
      if (dbTimestamps.length > 0 && !stale && current && cachedRev !== null) {
        this.cache.set(key, {rev: cachedRev, timestamps: dbTimestamps});
        return dbTimestamps;
      }

      // 3. Fetch from API and cache
      const fetched = await timestampFetchService.fetchAndCache(
        rewayatId,
        surahNumber,
      );

      if (fetched) {
        this.cache.set(key, {rev: wanted ?? 0, timestamps: fetched}); // @ai
        return fetched;
      }

      // @ai-start
      // The new file did not arrive (no network, a server error). A file of
      // an older data version is shown meanwhile; so is, Qariah (#846), a
      // file of an older revision while the catalog still covers the surah.
      // Neither goes into the memory cache, so the next call tries again.
      if (
        dbTimestamps.length > 0 &&
        (stale || timestampFetchService.hasSurah(rewayatId, surahNumber))
      ) {
        return dbTimestamps;
      }
      return null;
      // @ai-end
    } catch {
      return null;
    }
  }
}

export const timestampService = new TimestampService();
