/**
 * @ai TECH_DEBT #276: a queued track gets its URL chosen when it loads.
 *
 * The contract since the 2026-11-25 upstream merge (upstream's form of the
 * same fix): loadTrackAtIndex asks the registered resolver for the URL and
 * loads it. The queue keeps the URL it was built with; the store remembers
 * which URL the track was loaded from (loadedSource), so play() knows the
 * player holds the track. A resolver that throws keeps the queued URL.
 * (Qariah's earlier form wrote the new URL into the queue, and a null answer
 * kept the queued one; upstream's resolver always answers a URL.)
 */

const mockLoadTrack = jest.fn((_url: string) => Promise.resolve());
const mockIsSourceReady = jest.fn((_url: string) => true);
jest.mock('@/services/audio/ExpoAudioService', () => ({
  expoAudioService: {
    loadTrack: (url: string) => mockLoadTrack(url),
    play: jest.fn(() => Promise.resolve(true)),
    pause: jest.fn(() => Promise.resolve()),
    seekTo: jest.fn(() => Promise.resolve()),
    getDuration: jest.fn(() => 120),
    getIsLoaded: jest.fn(() => true),
    holdsSource: jest.fn(() => true),
    isSourceReady: (url: string) => mockIsSourceReady(url),
    runningLoad: jest.fn(() => null),
    getCurrentTime: jest.fn(() => 0),
    getPosition: jest.fn(() => 0),
    getIsPlaying: jest.fn(() => false),
    setRate: jest.fn(),
    cleanup: jest.fn(),
  },
}));
jest.mock('@/services/audio/AudioCoordinator', () => ({
  audioCoordinator: {mainWillPlay: jest.fn()},
}));
jest.mock('@/services/analytics/AnalyticsService', () => ({
  analyticsService: {
    trackPlaybackSkipped: jest.fn(),
    trackPlaybackSeeked: jest.fn(),
    trackRateChanged: jest.fn(),
    listenSession: {end: jest.fn(), start: jest.fn()},
  },
}));
jest.mock('@/services/diagnostics/diagnostics', () => ({
  diagBreadcrumb: jest.fn(),
}));
jest.mock('@/services/diagnostics/playbackHealth', () => ({
  notePlaybackAutoPlayLoad: jest.fn(),
}));
// The real module starts a module-level interval that keeps Jest from exiting.
jest.mock('@sentry/react-native', () => ({
  addBreadcrumb: jest.fn(),
  captureMessage: jest.fn(),
}));

import {usePlayerStore, setTrackUrlResolver} from '../playerStore';
import {expoAudioService} from '@/services/audio/ExpoAudioService';
import type {Track} from '@/types/audio';

function makeTrack(id: string, url = `https://old.example.com/${id}.mp3`) {
  return {
    id,
    url,
    title: `Track ${id}`,
    artist: 'Reciter',
    reciterId: 'r1',
    reciterName: 'Reciter',
    surahId: id,
    rewayatId: 'hafs',
  } as Track;
}

const queueUrls = () => usePlayerStore.getState().queue.tracks.map(t => t.url);

describe('playerStore: the URL of a queued track is rebuilt at load (TECH_DEBT #276)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    usePlayerStore.getState().reset();
    mockIsSourceReady.mockImplementation(() => true);
    setTrackUrlResolver(t => t.url); // the store's default
  });
  afterAll(() => setTrackUrlResolver(t => t.url));

  it('the default resolver: the queued URL loads, as before', async () => {
    await usePlayerStore.getState().updateQueue([makeTrack('1')], 0);
    expect(mockLoadTrack).toHaveBeenCalledWith('https://old.example.com/1.mp3');
  });

  it('a new URL loads, the queue keeps its URLs, and play() knows the player holds it', async () => {
    setTrackUrlResolver(t => `https://new.example.com/${t.id}.mp3`);

    await usePlayerStore
      .getState()
      .updateQueue([makeTrack('1'), makeTrack('2')], 0);

    expect(mockLoadTrack).toHaveBeenCalledTimes(1);
    expect(mockLoadTrack).toHaveBeenCalledWith('https://new.example.com/1.mp3');
    expect(queueUrls()).toEqual([
      'https://old.example.com/1.mp3',
      'https://old.example.com/2.mp3',
    ]);

    // The player holds only the resolved URL. play() asks for that one, so
    // it resumes and does not load the track again.
    mockIsSourceReady.mockImplementation(
      url => url === 'https://new.example.com/1.mp3',
    );
    await usePlayerStore.getState().play();
    expect(mockLoadTrack).toHaveBeenCalledTimes(1);
    expect(expoAudioService.play).toHaveBeenCalled();

    // Next resolves the next track the same way.
    await usePlayerStore.getState().skipToNext();
    expect(mockLoadTrack).toHaveBeenLastCalledWith(
      'https://new.example.com/2.mp3',
    );
  });

  it('a resolver that throws keeps the queued URL', async () => {
    setTrackUrlResolver(() => {
      throw new Error('catalog not ready');
    });
    await usePlayerStore.getState().updateQueue([makeTrack('1')], 0);
    expect(mockLoadTrack).toHaveBeenCalledWith('https://old.example.com/1.mp3');
    expect(queueUrls()).toEqual(['https://old.example.com/1.mp3']);
  });
});
