// @ai-generated
// Sentry QARIAHV2-65 ("Maximum update depth exceeded"): the playlist sheet
// queued one setTimeout(0) store write for each progress tick. Android holds
// the timers in the background, so a resume ran hundreds of writes, each one a
// synchronous re-render. deferPlaylistDownloadProgress keeps one pending write
// for each playlist, with the latest value.

jest.mock('@/services/analytics/AnalyticsService', () => ({
  analyticsService: {
    trackDownloadStarted: jest.fn(),
    trackDownloadCompleted: jest.fn(),
  },
}));
jest.mock('@/services/downloadService', () => ({
  clearAllDownloads: jest.fn(),
  removeDownload: jest.fn(),
  extractFilename: (p: string) => p,
}));

import {
  deferPlaylistDownloadProgress,
  useDownloadStore,
} from '@/services/player/store/downloadStore';

const PLAYLIST = 'playlist-1';
const tick = (i: number) => ({current: 1, total: 3, percentage: i / 10});

describe('deferPlaylistDownloadProgress', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    useDownloadStore.setState({playlistDownloads: {}});
  });
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('turns a backlog of progress ticks into one store write', () => {
    const listener = jest.fn();
    const unsubscribe = useDownloadStore.subscribe(listener);

    for (let i = 0; i < 500; i++) {
      deferPlaylistDownloadProgress(PLAYLIST, tick(i));
    }
    expect(listener).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(1);

    jest.runAllTimers();
    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(useDownloadStore.getState().playlistDownloads[PLAYLIST]).toEqual(
      tick(499),
    );
  });

  it('keeps a separate write for each playlist', () => {
    deferPlaylistDownloadProgress('a', tick(1));
    deferPlaylistDownloadProgress('b', tick(2));
    expect(jest.getTimerCount()).toBe(2);
    jest.runAllTimers();
    const {playlistDownloads} = useDownloadStore.getState();
    expect(playlistDownloads.a).toEqual(tick(1));
    expect(playlistDownloads.b).toEqual(tick(2));
  });

  it('drops a pending write when the playlist progress is cleared', () => {
    deferPlaylistDownloadProgress(PLAYLIST, tick(5));
    useDownloadStore.getState().setPlaylistDownloadProgress(PLAYLIST, null);
    jest.runAllTimers();
    expect(
      useDownloadStore.getState().playlistDownloads[PLAYLIST],
    ).toBeUndefined();
  });

  it('schedules a new write after the pending one ran', () => {
    deferPlaylistDownloadProgress(PLAYLIST, tick(1));
    jest.runAllTimers();
    deferPlaylistDownloadProgress(PLAYLIST, tick(2));
    jest.runAllTimers();
    expect(useDownloadStore.getState().playlistDownloads[PLAYLIST]).toEqual(
      tick(2),
    );
  });
});
