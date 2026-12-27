// @ai-generated
// Qariah (Sprint 48, S48.6, Task 16): "continue listening" resumes the last
// session: the restored queue, else the most recent entry.
const mockPlayer = {
  sheetMode: 'hidden' as string,
  queue: {tracks: [] as unknown[], currentIndex: 0},
  updateQueue: jest.fn(async () => undefined),
};
const mockRecent = {recentTracks: [] as unknown[]};

jest.mock('@/services/player/store/playerStore', () => ({
  usePlayerStore: {getState: () => mockPlayer},
}));
jest.mock('@/services/player/store/recentlyPlayedStore', () => ({
  useRecentlyPlayedStore: {getState: () => mockRecent},
}));
jest.mock('@/services/player/sheetRef', () => ({
  expandPlayerSheet: jest.fn(),
  closePlayerSheet: jest.fn(),
}));
jest.mock('@/services/player/utils/playRecitation', () => ({
  playRecitation: jest.fn(),
}));
jest.mock('@/services/player/utils/resumeRecent', () => ({
  resumeRecent: jest.fn(async () => undefined),
}));
jest.mock('@/services/widgets/handleWidgetCommand', () => ({
  handleWidgetCommand: jest.fn(async () => undefined),
}));
jest.mock('@/services/dataService', () => ({
  getReciterByIdSync: jest.fn(),
  getReciterBySlug: jest.fn(),
  refreshReciters: jest.fn(async () => undefined),
  refetchCatalogToVersion: jest.fn(async () => undefined),
}));
jest.mock('@/services/car/sessionGate', () => ({
  waitForSessionRestored: jest.fn(async () => undefined),
}));
jest.mock('@/services/closeSheetsBeforeLink', () => ({
  closeOpenSheets: jest.fn(async () => undefined),
}));

const mockBranding: {catalogVersionEndpoint?: string} = {};
jest.mock('@/config/branding', () => ({
  __esModule: true,
  get default() {
    return mockBranding;
  },
}));
const mockFetchVersion = jest.fn();
jest.mock('../catalogTask', () => ({
  fetchCatalogVersion: (...args: unknown[]) => mockFetchVersion(...args),
}));

import {appTapDeps, resumeLastSession} from '../tapActions';
import {CATALOG_REFRESH_WAIT_MS} from '../tapRouter';

const {expandPlayerSheet} = jest.requireMock('@/services/player/sheetRef') as {
  expandPlayerSheet: jest.Mock;
};
const {resumeRecent} = jest.requireMock(
  '@/services/player/utils/resumeRecent',
) as {resumeRecent: jest.Mock};
const {handleWidgetCommand} = jest.requireMock(
  '@/services/widgets/handleWidgetCommand',
) as {handleWidgetCommand: jest.Mock};

beforeEach(() => {
  jest.clearAllMocks();
  mockPlayer.queue = {tracks: [], currentIndex: 0};
  mockRecent.recentTracks = [];
});

describe('resumeLastSession', () => {
  it('plays the restored queue as the widget Play button does, and opens the player', async () => {
    mockPlayer.queue = {tracks: [{id: 'r:18'}], currentIndex: 0};
    await expect(resumeLastSession()).resolves.toBe(true);
    expect(handleWidgetCommand).toHaveBeenCalledWith({
      type: 'setPlayback',
      playing: true,
    });
    expect(resumeRecent).not.toHaveBeenCalled();
    expect(expandPlayerSheet).toHaveBeenCalled();
  });

  it('with no queue, resumes the most recent entry at its saved position', async () => {
    mockRecent.recentTracks = [
      {
        reciter: {id: 'r1'},
        surah: {id: 18},
        rewayatId: 'w1',
        progress: 0.5,
        duration: 600,
      },
    ];
    await expect(resumeLastSession()).resolves.toBe(true);
    expect(resumeRecent).toHaveBeenCalledWith(
      expect.objectContaining({
        reciterId: 'r1',
        surahId: 18,
        rewayatId: 'w1',
        startPosition: 300,
        recentIndex: 0,
      }),
    );
    expect(expandPlayerSheet).toHaveBeenCalled();
  });

  it('gives false with nothing to resume (or an upload)', async () => {
    await expect(resumeLastSession()).resolves.toBe(false);
    mockRecent.recentTracks = [{isUserUpload: true}];
    await expect(resumeLastSession()).resolves.toBe(false);
    expect(expandPlayerSheet).not.toHaveBeenCalled();
  });
});

describe('appTapDeps', () => {
  describe('refreshCatalog (#2089)', () => {
    const {refreshReciters, refetchCatalogToVersion} = jest.requireMock(
      '@/services/dataService',
    ) as {refreshReciters: jest.Mock; refetchCatalogToVersion: jest.Mock};
    const refresh = () =>
      appTapDeps(
        {push: jest.fn(), navigate: jest.fn()},
        () => true,
      ).refreshCatalog();

    afterEach(() => {
      jest.useRealTimers();
      delete mockBranding.catalogVersionEndpoint;
    });

    it('downloads the URL of the version, not the live URL that a cache can answer', async () => {
      mockBranding.catalogVersionEndpoint = 'https://x.test/version.json';
      mockFetchVersion.mockResolvedValueOnce({
        version: 7,
        url: 'https://x.test/v7.json',
      });
      await refresh();
      expect(refetchCatalogToVersion).toHaveBeenCalledWith(
        7,
        'https://x.test/v7.json',
      );
      expect(refreshReciters).not.toHaveBeenCalled();
    });

    it('with no version answer: refreshes the reciters', async () => {
      mockBranding.catalogVersionEndpoint = 'https://x.test/version.json';
      mockFetchVersion.mockResolvedValueOnce(null);
      await refresh();
      expect(refreshReciters).toHaveBeenCalledTimes(1);
    });

    it('refreshes the reciters, and does not reject when that fails', async () => {
      await refresh();
      expect(refreshReciters).toHaveBeenCalledTimes(1);
      refreshReciters.mockRejectedValueOnce(new Error('offline'));
      await expect(refresh()).resolves.toBeUndefined();
    });

    it('stops the wait at the time limit', async () => {
      jest.useFakeTimers();
      refreshReciters.mockReturnValueOnce(new Promise(() => undefined));
      let done = false;
      const wait = refresh().then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(CATALOG_REFRESH_WAIT_MS - 1);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await wait;
      expect(done).toBe(true);
    });
  });

  it('closes the player only when the full sheet shows', () => {
    const {closePlayerSheet} = jest.requireMock(
      '@/services/player/sheetRef',
    ) as {closePlayerSheet: jest.Mock};
    const deps = appTapDeps({push: jest.fn(), navigate: jest.fn()}, () => true);
    mockPlayer.sheetMode = 'hidden';
    deps.closePlayer();
    expect(closePlayerSheet).not.toHaveBeenCalled();
    mockPlayer.sheetMode = 'full';
    deps.closePlayer();
    expect(closePlayerSheet).toHaveBeenCalledTimes(1);
  });

  it('closes the sheets as a link does (TECH_DEBT #261)', async () => {
    const {closeOpenSheets} = jest.requireMock(
      '@/services/closeSheetsBeforeLink',
    ) as {closeOpenSheets: jest.Mock};
    const deps = appTapDeps({push: jest.fn(), navigate: jest.fn()}, () => true);
    await deps.closeSheets();
    expect(closeOpenSheets).toHaveBeenCalledTimes(1);
  });
});
