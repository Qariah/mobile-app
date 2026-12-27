// @ai-generated
// Qariah (Lite mode, #2081): the player store with a Lite copy that does not
// load. The service loads the original inside the same load, so the store must
// go on with it: seek, play and show an error. These tests use the REAL
// ExpoAudioService and the REAL playerStore; the native player is a fake.
jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/services/diagnostics/playbackHealth', () => ({
  notePlaybackLoad: jest.fn(),
  notePlaybackPaused: jest.fn(),
  notePlaybackPlayRequested: jest.fn(),
  notePlaybackAutoPlayLoad: jest.fn(),
}));
jest.mock('@/services/diagnostics/diagnostics', () => ({
  diagBreadcrumb: jest.fn(),
}));
// The real module starts a module-level interval that keeps Jest from exiting.
jest.mock('@sentry/react-native', () => ({
  addBreadcrumb: jest.fn(),
  captureMessage: jest.fn(),
}));
jest.mock('@/services/audio/AudioCoordinator', () => ({
  audioCoordinator: {mainWillPlay: jest.fn()},
}));
jest.mock('@/services/analytics/AnalyticsService', () => ({
  analyticsService: {
    listenSession: {end: jest.fn()},
    trackPlaybackSeeked: jest.fn(),
    trackRateChanged: jest.fn(),
  },
}));
jest.mock('@/services/lite/liteMode', () => ({isLiteMode: () => true}));

import {RECITERS, type Reciter} from '@/data/reciterData';
import {expoAudioService} from '@/services/audio/ExpoAudioService';
import type {Track} from '@/types/audio';
import {usePlayerStore} from '../playerStore';

const SERVER = 'https://cdn.example/reciters/reciter/hafs';
const LITE = 'https://cdn.example/lite/reciters/reciter/hafs';

type Status = {isLoaded?: boolean; error?: string};

/** A player that fails each URL for which `fails` is true. */
class FakeAudioPlayer {
  isLoaded = false;
  playing = false;
  currentTime = 0;
  duration = 0;
  fails: (uri: string) => boolean = () => false;
  sources: string[] = [];
  private listeners = new Set<(status: Status) => void>();

  replace = jest.fn(async ({uri}: {uri: string}) => {
    this.sources.push(uri);
    this.isLoaded = false;
    this.playing = false;
    setTimeout(() => {
      this.emit({isLoaded: false});
      if (this.fails(uri)) {
        this.emit({isLoaded: false, error: 'Source error'});
        return;
      }
      this.isLoaded = true;
      this.duration = 600;
      this.emit({isLoaded: true});
    }, 5);
  });
  play = jest.fn(async () => {
    this.playing = true;
  });
  pause = jest.fn(async () => {
    this.playing = false;
  });
  seekTo = jest.fn(async (sec: number) => {
    this.currentTime = sec;
  });
  setPlaybackRate = jest.fn();

  addListener(event: string, cb: (status: Status) => void) {
    if (event === 'playbackStatusUpdate') this.listeners.add(cb);
    return {remove: () => this.listeners.delete(cb)};
  }
  private emit(status: Status) {
    for (const cb of [...this.listeners]) cb(status);
  }
}

const reciter: Reciter = {
  id: 'r-1',
  name: 'Reciter',
  date: null,
  image_url: null,
  rewayat: [
    {
      id: 'rw-1',
      reciter_id: 'r-1',
      name: 'Hafs',
      style: 'murattal',
      server: SERVER,
      server_lite: LITE,
      surah_total: 2,
      surah_list: [1, 2],
      source_type: 'qariah',
      created_at: '2026-01-01',
    },
  ],
};

function track(surah: number): Track {
  return {
    id: `r-1:${surah}`,
    url: `${LITE}/00${surah}.mp3`,
    title: `Surah ${surah}`,
    artist: 'Reciter',
    reciterId: 'r-1',
    reciterName: 'Reciter',
    surahId: String(surah),
  };
}

const isLite = (uri: string): boolean => uri.startsWith(`${LITE}/`);

let player: FakeAudioPlayer;

beforeEach(() => {
  RECITERS.splice(0, RECITERS.length, reciter);
  expoAudioService.reset();
  player = new FakeAudioPlayer();
  expoAudioService.setPlayer(
    player as unknown as Parameters<typeof expoAudioService.setPlayer>[0],
  );
});
afterEach(async () => {
  await usePlayerStore.getState().cleanup();
  RECITERS.splice(0, RECITERS.length);
});

describe('playerStore — a Lite copy that does not load (#2081)', () => {
  it('a picked surah plays the original from the start position', async () => {
    player.fails = isLite;

    await usePlayerStore.getState().updateQueue([track(1)], 0, 42);

    expect(player.sources).toEqual([`${LITE}/001.mp3`, `${SERVER}/001.mp3`]);
    expect(player.seekTo).toHaveBeenCalledWith(42);
    expect(player.playing).toBe(true);
    const {playback, loading} = usePlayerStore.getState();
    expect(playback.state).toBe('playing');
    expect(loading.trackLoading).toBe(false);
  });

  it('Next plays the original of the next surah', async () => {
    await usePlayerStore.getState().updateQueue([track(1), track(2)], 0);
    player.fails = isLite;

    await usePlayerStore.getState().skipToNext();

    expect(player.sources.slice(1)).toEqual([
      `${LITE}/002.mp3`,
      `${SERVER}/002.mp3`,
    ]);
    expect(player.playing).toBe(true);
    expect(usePlayerStore.getState().queue.currentIndex).toBe(1);
    expect(usePlayerStore.getState().playback.state).toBe('playing');
  });

  it('when the original fails too, the failure reaches the store', async () => {
    player.fails = () => true;

    await usePlayerStore.getState().updateQueue([track(1)], 0);

    expect(player.play).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().error.queue).toBeInstanceOf(Error);
    expect(usePlayerStore.getState().loading.trackLoading).toBe(false);
  });

  it('a newer pick during the retry still wins', async () => {
    player.fails = uri => uri === `${LITE}/001.mp3`;
    const first = usePlayerStore.getState().updateQueue([track(1)], 0);
    // Let the Lite copy fail and the retry call replace().
    while (player.sources.length < 2) {
      await new Promise<void>(r => setTimeout(r, 1));
    }

    await usePlayerStore.getState().updateQueue([track(2)], 0);
    await first;

    expect(player.sources.at(-1)).toBe(`${LITE}/002.mp3`);
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().queue.tracks[0]?.surahId).toBe('2');
    expect(expoAudioService.holdsSource(`${LITE}/002.mp3`)).toBe(true);
  });
});
