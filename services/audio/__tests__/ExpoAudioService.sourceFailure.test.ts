// @ai-generated
/**
 * A source that cannot be loaded (offline, a dead link, a missing file) is
 * reported by expo-audio as an `error` string on a status update. The
 * service used to wait out its 5 s load timeout and carry on as if the track
 * were ready, which ended in a play() that made no sound.
 *
 * @ai Qariah (merge of upstream 29f387a4c): the merged service keeps
 * Qariah's event-driven load (ledger PR #215, #271): the wait reads
 * `isLoaded` from the status events (never the blocking `player.isLoaded`
 * getter), and a failed load resolves with the playback state 'error' and no
 * source instead of throwing. The cases below are upstream's, adapted to that
 * design. Upstream's "the timer still ends the wait in the foreground" case
 * polled `player.isLoaded`; it now checks the 5 s timeout instead.
 */

jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(() => Promise.resolve()),
}));

import {ExpoAudioService} from '../ExpoAudioService';

type Status = {error?: string | null; isLoaded?: boolean};
type StatusListener = (status: Status) => void;

class FakeAudioPlayer {
  isLoaded = false;
  playing = false;
  isBuffering = false;
  currentTime = 0;
  duration = 0;
  playbackRate = 1;
  private listeners = new Set<StatusListener>();

  replace = jest.fn(async (_source: {uri: string}) => {
    this.isLoaded = false;
  });
  play = jest.fn(async () => {
    this.playing = true;
  });
  pause = jest.fn(async () => {
    this.playing = false;
  });
  seekTo = jest.fn(async (seconds: number) => {
    this.currentTime = seconds;
  });
  setPlaybackRate = jest.fn((rate: number) => {
    this.playbackRate = rate;
  });
  addListener = jest.fn((_event: string, listener: StatusListener) => {
    this.listeners.add(listener);
    return {remove: () => this.listeners.delete(listener)};
  });

  emit(status: Status): void {
    this.listeners.forEach(listener => listener(status));
  }

  /** The next replace() is followed by these status events, as on a device. */
  replaceThenEmit(...statuses: Status[]): void {
    this.replace.mockImplementationOnce(async () => {
      this.isLoaded = false;
      setTimeout(() => statuses.forEach(status => this.emit(status)), 0);
    });
  }
}

function makeService(): {service: ExpoAudioService; player: FakeAudioPlayer} {
  const service = ExpoAudioService.getInstance();
  service.reset();
  const player = new FakeAudioPlayer();
  service.setPlayer(
    player as unknown as Parameters<typeof service.setPlayer>[0],
  );
  return {service, player};
}

const URL_A = 'https://example.test/a.mp3';
const URL_B = 'https://example.test/b.mp3';

describe('ExpoAudioService: a source that fails', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loadTrack() ends as soon as the player reports the failure, with no source', async () => {
    const {service, player} = makeService();
    player.replace.mockImplementationOnce(async () => {
      player.isLoaded = false;
      setTimeout(
        () =>
          player.emit({
            error: 'The Internet connection appears to be offline.',
          }),
        10,
      );
    });

    const started = Date.now();
    // Qariah (#271): the failed load does not throw; the state says it.
    await expect(service.loadTrack(URL_A)).resolves.toBeUndefined();

    // Well under the 5 s it used to wait before carrying on regardless.
    expect(Date.now() - started).toBeLessThan(2000);
    expect(service.getPlaybackState()).toBe('error');
    expect(service.getLastError()).toBeInstanceOf(Error);
    expect(service.isSourceReady(URL_A)).toBe(false);
    expect(service.holdsSource(URL_A)).toBe(false);
  });

  it('a loaded source is ready; another url is not', async () => {
    const {service, player} = makeService();
    player.replaceThenEmit({isLoaded: true});

    await service.loadTrack(URL_A);

    expect(service.isSourceReady(URL_A)).toBe(true);
    expect(service.isSourceReady(URL_B)).toBe(false);
  });

  it('a stream that breaks after loading is no longer ready', async () => {
    const {service, player} = makeService();
    player.replaceThenEmit({isLoaded: true});
    await service.loadTrack(URL_A);

    player.emit({error: 'The network connection was lost.'});

    expect(service.isSourceReady(URL_A)).toBe(false);
  });

  it('the next load starts clean after a failure', async () => {
    const {service, player} = makeService();
    player.replaceThenEmit({error: 'dead link'});
    await service.loadTrack(URL_A);
    expect(service.getPlaybackState()).toBe('error');

    // The same player: the new source first reports that it is not loaded.
    player.replaceThenEmit({isLoaded: false}, {isLoaded: true});
    await service.loadTrack(URL_B);

    expect(service.isSourceReady(URL_B)).toBe(true);
    expect(service.getPlaybackState()).toBe('ready');
    expect(service.getLastError()).toBeNull();
  });

  it('nothing is ready before a load, or after cleanup()', async () => {
    const {service, player} = makeService();
    expect(service.isSourceReady(URL_A)).toBe(false);

    player.replaceThenEmit({isLoaded: true});
    await service.loadTrack(URL_A);
    service.cleanup();

    expect(service.isSourceReady(URL_A)).toBe(false);
  });

  it('loadTrack() waits for the player on a cold start instead of throwing', async () => {
    const service = ExpoAudioService.getInstance();
    service.reset();
    const player = new FakeAudioPlayer();
    player.replaceThenEmit({isLoaded: true});

    const loading = service.loadTrack(URL_A);
    // The provider hands the player over a moment later.
    setTimeout(
      () =>
        service.setPlayer(
          player as unknown as Parameters<typeof service.setPlayer>[0],
        ),
      20,
    );
    await loading;

    expect(player.replace).toHaveBeenCalledWith({uri: URL_A});
    expect(service.isSourceReady(URL_A)).toBe(true);
  });
});

describe('ExpoAudioService: waiting for a load without JS timers', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('a status event ends the wait while timers are frozen', async () => {
    // React Native on Android stops JS timers in the background. The load
    // wait used to be a timer poll, so with the screen off it never ended
    // and playback stopped advancing. No timer is advanced in this test.
    const {service, player} = makeService();
    player.replace.mockImplementationOnce(async () => {
      player.isLoaded = false;
    });

    let loaded = false;
    const loading = service.loadTrack(URL_A).then(() => {
      loaded = true;
    });
    // Let loadTrack reach its wait (replace() is awaited first).
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(loaded).toBe(false);

    // The status event says the source is loaded (the wait reads the event).
    player.emit({isLoaded: true});
    await loading;

    expect(loaded).toBe(true);
    expect(service.isSourceReady(URL_A)).toBe(true);
  });

  it('a status event of a source that is not loaded yet does not end it', async () => {
    const {service, player} = makeService();
    player.replace.mockImplementationOnce(async () => {
      player.isLoaded = false;
    });

    let loaded = false;
    void service.loadTrack(URL_A).then(() => {
      loaded = true;
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();

    player.emit({});
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(loaded).toBe(false);
  });

  it('in the foreground, with no status event, the timer still ends the wait and keeps the source', async () => {
    const {service, player} = makeService();
    player.replace.mockImplementationOnce(async () => {
      player.isLoaded = false;
    });

    let loaded = false;
    const loading = service.loadTrack(URL_A).then(() => {
      loaded = true;
    });
    await jest.advanceTimersByTimeAsync(100);
    expect(loaded).toBe(false);

    // Qariah's wait has no poll: the 5 s load timeout ends it.
    await jest.advanceTimersByTimeAsync(5000);
    await loading;

    expect(loaded).toBe(true);
    expect(service.isSourceReady(URL_A)).toBe(true);
  });
});
