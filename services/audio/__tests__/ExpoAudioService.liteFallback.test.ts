// @ai-generated
// Qariah (Lite mode, TECH_DEBT #197): a stream of a Lite copy that does not
// load plays the original URL once. The source keeps the Lite URL as its key,
// so holdsSource(liteUrl) stays true for the player store.
jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/services/diagnostics/playbackHealth', () => ({
  notePlaybackLoad: jest.fn(),
  notePlaybackPaused: jest.fn(),
  notePlaybackPlayRequested: jest.fn(),
}));
jest.mock('@/services/lite/liteMode', () => ({isLiteMode: () => true}));

import {RECITERS, type Reciter} from '@/data/reciterData';
import {ExpoAudioService} from '../ExpoAudioService';

const SERVER = 'https://cdn.example/reciters/reciter/hafs';
const LITE = 'https://cdn.example/lite/reciters/reciter/hafs';
const LITE_URL = `${LITE}/001.mp3`;
const ORIGINAL_URL = `${SERVER}/001.mp3`;

type Status = {isLoaded?: boolean; error?: string};

class FakeAudioPlayer {
  isLoaded = false;
  playing = false;
  currentTime = 0;
  duration = 0;
  private listeners = new Set<(status: Status) => void>();
  /** What each replace() does: 'error' or 'load'. */
  outcomes: ('error' | 'load')[] = [];

  replace = jest.fn(async (_source: {uri: string}) => {
    const outcome = this.outcomes.shift() ?? 'load';
    setTimeout(() => {
      if (outcome === 'error') this.emit({error: 'Source error'});
      else {
        this.isLoaded = true;
        this.duration = 60;
        this.emit({isLoaded: false});
        this.emit({isLoaded: true});
      }
    }, 10);
  });
  play = jest.fn(async () => undefined);
  pause = jest.fn(async () => undefined);
  seekTo = jest.fn(async () => undefined);
  setPlaybackRate = jest.fn();

  addListener(event: string, cb: (status: Status) => void) {
    if (event === 'playbackStatusUpdate') this.listeners.add(cb);
    return {remove: () => this.listeners.delete(cb)};
  }
  private emit(status: Status) {
    for (const cb of [...this.listeners]) cb(status);
  }
}

function makeService() {
  const service = ExpoAudioService.getInstance();
  service.reset();
  const player = new FakeAudioPlayer();
  service.setPlayer(
    player as unknown as Parameters<typeof service.setPlayer>[0],
  );
  return {service, player};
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
      surah_total: 1,
      surah_list: [1],
      source_type: 'qariah',
      created_at: '2026-01-01',
    },
  ],
};

beforeEach(() => {
  RECITERS.splice(0, RECITERS.length, reciter);
  jest.useFakeTimers();
});
afterEach(() => {
  ExpoAudioService.getInstance().setLoadFailureListener(null);
  jest.useRealTimers();
  RECITERS.splice(0, RECITERS.length);
});

describe('ExpoAudioService — Lite copy fallback (TECH_DEBT #197)', () => {
  it('a Lite copy that does not load plays the original once', async () => {
    const {service, player} = makeService();
    const heard = jest.fn();
    service.setLoadFailureListener(heard);
    player.outcomes = ['error', 'load'];

    const load = service.loadTrack(LITE_URL);
    await jest.advanceTimersByTimeAsync(50);
    await load;

    expect(player.replace.mock.calls.map(c => c[0].uri)).toEqual([
      LITE_URL,
      ORIGINAL_URL,
    ]);
    expect(service.holdsSource(LITE_URL)).toBe(true);
    expect(service.getPlaybackState()).toBe('ready');
    // The failed Lite copy is still reported.
    expect(heard).toHaveBeenCalledWith(
      expect.objectContaining({url: LITE_URL, stage: 'load_error'}),
    );
  });

  it('when the original also fails, the load ends in error after one retry', async () => {
    const {service, player} = makeService();
    player.outcomes = ['error', 'error', 'load'];

    const load = service.loadTrack(LITE_URL);
    await jest.advanceTimersByTimeAsync(50);
    await load;

    expect(player.replace).toHaveBeenCalledTimes(2);
    expect(service.holdsSource(LITE_URL)).toBe(false);
    expect(service.getPlaybackState()).toBe('error');
  });

  it('an original URL that fails is not retried', async () => {
    const {service, player} = makeService();
    player.outcomes = ['error', 'load'];

    const load = service.loadTrack(ORIGINAL_URL);
    await jest.advanceTimersByTimeAsync(50);
    await load;

    expect(player.replace).toHaveBeenCalledTimes(1);
    expect(service.getPlaybackState()).toBe('error');
  });
});
