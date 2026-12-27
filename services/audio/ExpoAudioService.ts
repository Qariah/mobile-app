/**
 * ExpoAudioService - Core expo-audio wrapper
 *
 * This is a singleton service that manages audio playback using expo-audio.
 * It handles basic playback: play/pause/seek/rate operations.
 * Queue management is handled by playerStore.
 */

import {Platform} from 'react-native';
import {
  setAudioModeAsync,
  AudioPlayer,
  AudioSource,
  type AudioStatus,
} from 'expo-audio';
import {
  notePlaybackLoad,
  notePlaybackPaused,
  notePlaybackPlayRequested,
} from '@/services/diagnostics/playbackHealth';
import {liteFallbackUrl} from '@/services/lite/liteAudio'; // @ai Qariah (TECH_DEBT #197)

type PlaybackState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'error';

interface ExpoAudioServiceState {
  isInitialized: boolean;
  playbackState: PlaybackState;
  error: Error | null;
}

type StateListener = (state: ExpoAudioServiceState) => void;

/** @ai Cold-start loads and taps can arrive before ExpoAudioProvider injects the player: wait this long. */
export const PLAYER_WAIT_MS = 10000;

/** @ai The end of a load wait. */
type LoadWaitResult = 'loaded' | 'error' | 'timeout';

// @ai-start Report-only: why a load or a play did not work (setLoadFailureListener).
type LoadFailureStage =
  | 'no_player'
  | 'load_error'
  | 'load_timeout'
  | 'late_error'
  | 'load_threw'
  | 'play_threw';

interface LoadFailure {
  url: string;
  stage: LoadFailureStage;
  /** A thrown value, or the player's error text; null when there is none. */
  error: unknown;
  /** From the start of the load (or the play) to the failure. */
  elapsedMs: number;
}
// @ai-end

// @ai-start
// How long after a held source became ready a play by the player itself is
// still taken for its own resume and paused again (see holdUrl).
const HOLD_SETTLE_MS = 1000;
// @ai-end

class ExpoAudioService {
  private static instance: ExpoAudioService;
  private player: AudioPlayer | null = null;
  private playerWaiters: Array<() => void> = [];
  // @ai Bumped by each loadTrack() and cleanup(): a load that waited for the player is stale if it changed.
  private loadGeneration = 0;
  // @ai Bumped by each pause(): a play() that waited for the player is stale if it changed.
  private pauseGeneration = 0;
  private isInitialized = false;
  // @ai The source the player holds; cleared on a load error (TECH_DEBT #271).
  private currentUrl: string | null = null;
  // @ai The running load and its settle promise, for runningLoad().
  private loadingUrl: string | null = null;
  private loadingDone: Promise<void> | null = null;
  // @ai Players that already had a source; a status for a new player cannot be stale (QP-07).
  private sourcedPlayers = new WeakSet<AudioPlayer>();
  // @ai TECH_DEBT #347: players that started playback once. A paused player that never played sends
  // no periodic status, so a status after replace() cannot be a stale one of its earlier source.
  private playedPlayers = new WeakSet<AudioPlayer>();
  // @ai A play from the lock screen or a headset skips play(): a status with playing:true marks it too.
  private watchedPlayers = new WeakSet<AudioPlayer>();
  // @ai Readiness waits that have not settled. While one runs, its source can still send a status.
  private pendingWaits = 0;
  // @ai Called when a timed-out load reports an error later. cleanup() keeps it.
  private sourceLostHandler: ((url: string) => void) | null = null;
  // @ai TECH_DEBT #277: told when a load of a URL ends (with or without a source) and on a late error.
  // cleanup() keeps them: LockScreenService subscribes once, at startSync().
  private sourceListeners = new Set<(url: string) => void>();
  private stateListeners: Set<StateListener> = new Set();
  // @ai Report-only. Told why a load or a play failed. cleanup() keeps it.
  private loadFailureListener: ((failure: LoadFailure) => void) | null = null;
  // @ai The player's error text for the running load, for the failure report.
  private loadErrorText: string | null = null;
  private playbackState: PlaybackState = 'idle';
  private lastError: Error | null = null;
  // @ai-start
  // The rate the user chose. The native player starts every app launch at
  // 1x, and the player store restores the chosen rate before or after the
  // player is injected, so the rate is kept here and pushed to the player
  // whenever one is available.
  private desiredRate = 1;
  // The current source could not be loaded or played (the player reported an
  // error for it). play() on such a source is silent, so callers reload.
  private sourceFailed = false;
  private statusSubscription: {remove: () => void} | null = null;
  // Whether the player was last asked to play (true) or to pause, in the
  // app or outside it (see followPlayIntent). Android's status cannot say it
  // while the player buffers.
  private playRequested = false;
  // The source that pause() was asked for before it had loaded. On iOS a
  // source that replaces a playing one starts by itself when it becomes
  // ready, whatever was asked in between, so a pause during a slow load was
  // forgotten: the surah started seconds later, over a paused player. The
  // pause is repeated when this source reports ready or playing.
  private holdUrl: string | null = null;
  // When the held source first reported ready (ms), or null before that.
  private holdReadyAt: number | null = null;
  // @ai-end

  private constructor() {
    // Private constructor for singleton
  }

  static getInstance(): ExpoAudioService {
    if (!ExpoAudioService.instance) {
      ExpoAudioService.instance = new ExpoAudioService();
    }
    return ExpoAudioService.instance;
  }

  // ========== INITIALIZATION ==========

  /**
   * Initialize audio mode for background playback.
   * Should be called once during app startup.
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      if (__DEV__) console.log('[ExpoAudioService] Already initialized');
      return;
    }

    try {
      await setAudioModeAsync({
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: 'doNotMix',
      });

      this.isInitialized = true;
      if (__DEV__) console.log('[ExpoAudioService] Initialized successfully');
    } catch (error) {
      console.error('[ExpoAudioService] Initialization failed:', error);
      this.lastError =
        error instanceof Error ? error : new Error(String(error));
      this.notifyListeners();
      throw error;
    }
  }

  /**
   * Check if the service is initialized
   */
  getIsInitialized(): boolean {
    return this.isInitialized;
  }

  // ========== PLAYER MANAGEMENT ==========

  /**
   * Set the player instance from the useAudioPlayer hook.
   * This must be called from a React component that uses useAudioPlayer.
   */
  setPlayer(player: AudioPlayer): void {
    this.player = player;
    this.watchPlayed(player); // @ai TECH_DEBT #347
    this.applyDesiredRate(); // @ai
    this.watchForErrors(player); // @ai
    const waiters = this.playerWaiters;
    this.playerWaiters = [];
    waiters.forEach(resolve => resolve());
    if (__DEV__) console.log('[ExpoAudioService] Player instance set');
  }

  /** @ai TECH_DEBT #347: marks the player as played at its first status with playing:true. */
  private watchPlayed(player: AudioPlayer): void {
    if (this.watchedPlayers.has(player) || this.playedPlayers.has(player))
      return;
    // A test stub can have no listener API: then only play() marks the player.
    if (typeof player.addListener !== 'function') return;
    this.watchedPlayers.add(player);
    let sub: {remove: () => void} | null = null;
    sub = player.addListener('playbackStatusUpdate', (status: AudioStatus) => {
      if (!status?.playing) return;
      this.playedPlayers.add(player);
      try {
        sub?.remove();
      } catch {
        // listener already gone; ignore
      }
    });
  }

  /** Resolves once a player is set, or after timeoutMs at the latest. */
  waitForPlayer(timeoutMs: number): Promise<void> {
    if (this.player) return Promise.resolve();
    return new Promise<void>(resolve => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.playerWaiters = this.playerWaiters.filter(w => w !== done);
        resolve();
      }, timeoutMs);
      this.playerWaiters.push(done);
    });
  }

  /**
   * Get the current player instance
   */
  getPlayer(): AudioPlayer | null {
    return this.player;
  }

  /**
   * Check if player is ready
   */
  hasPlayer(): boolean {
    return this.player !== null;
  }

  /** @ai The current load generation; restoreSession compares it to detect a newer load or a cleanup(). */
  getLoadGeneration(): number {
    return this.loadGeneration;
  }

  // ========== TRACK LOADING ==========

  /**
   * Load a track from a URL.
   * Uses the player's replace method to load new audio.
   */
  loadTrack(url: string): Promise<void> {
    const load = this.loadSource(url);
    // @ai For runningLoad(): settles when the load ends, never rejects.
    this.loadingDone = load.then(
      () => undefined,
      () => undefined,
    );
    return load;
  }

  // @ai Qariah (TECH_DEBT #197): `uri` is the file the player loads. It differs from `url` (the key of
  // the source) only for the one retry of a failed Lite copy with its original.
  private async loadSource(url: string, uri: string = url): Promise<void> {
    // @ai REPORT-ONLY playback-health. Before the player check, so a load that throws still counts.
    if (uri === url) notePlaybackLoad(url);

    // @ai Boot order: wait for ExpoAudioProvider to inject the player instead of failing the load.
    // @ai Qariah (#2081): the retry of a Lite copy is the same load, so it keeps the load id. With a new
    // id, the player store took the load for a replaced one: no seek, no play and no error.
    const generation =
      uri === url ? ++this.loadGeneration : this.loadGeneration;
    const loadStartedAt = Date.now(); // @ai failure report
    this.loadErrorText = null; // @ai
    this.loadingUrl = url; // @ai
    if (!this.player) {
      await this.waitForPlayer(PLAYER_WAIT_MS);
      // @ai A newer loadTrack() or cleanup() owns the player now: this stale load must not replace().
      if (generation !== this.loadGeneration) return;
    }

    if (!this.player) {
      this.loadingUrl = null; // @ai
      this.notifySource(url); // @ai TECH_DEBT #277
      this.reportFailure(url, 'no_player', null, loadStartedAt); // @ai
      throw new Error(
        '[ExpoAudioService] Player not set. Call setPlayer first.',
      );
    }

    try {
      this.playbackState = 'loading';
      this.notifyListeners();

      if (__DEV__) console.log('[ExpoAudioService] Loading track:', url);

      // Create the audio source
      const source: AudioSource = {uri}; // @ai #197

      // Arm the readiness wait BEFORE replace(). Never poll player.isLoaded: it blocks the JS thread.
      // @ai QP-07: record before replace() whether this is the player's first source.
      // @ai TECH_DEBT #347: the same rule for a later source of a player that never played.
      // No earlier wait may still run: its source can still send a status (a fast Next, Next).
      const firstSource =
        !this.sourcedPlayers.has(this.player) ||
        (!this.playedPlayers.has(this.player) && this.pendingWaits === 0);
      this.sourcedPlayers.add(this.player);
      // @ai A late load error forgets the source, so a later play() loads it again (TECH_DEBT #271).
      const ready = this.waitForLoaded(
        5000,
        () => {
          if (generation === this.loadGeneration && this.currentUrl === url) {
            this.currentUrl = null;
            this.sourceLostHandler?.(url);
            this.notifySource(url); // @ai TECH_DEBT #277
            this.reportFailure(
              url,
              'late_error',
              this.loadErrorText,
              loadStartedAt,
            ); // @ai
          }
        },
        firstSource, // @ai QP-07
      );

      // @ai-start
      // A pause held for another source does not carry over to this one.
      // Qariah: currentUrl is set when the load ends (holdsSource, TECH_DEBT #271).
      if (this.holdUrl !== url) this.clearHold();
      this.sourceFailed = false;
      this.lastError = null;
      // @ai-end

      // Replace current audio with new source
      await this.player.replace(source);

      // Wait for the player to be fully loaded (with timeout)
      const result = await ready; // @ai

      // @ai A newer loadTrack() or cleanup() owns the state: this stale load writes nothing.
      if (generation !== this.loadGeneration) return;

      this.loadingUrl = null; // @ai
      // @ai-start A load error: record no source so the next play() reloads (TECH_DEBT #271). Do not throw.
      if (result === 'error') {
        // @ai Qariah (TECH_DEBT #197): a Lite copy that does not load plays its original, once.
        const original = uri === url ? liteFallbackUrl(url) : null;
        if (original) {
          this.reportFailure(
            url,
            'load_error',
            this.loadErrorText,
            loadStartedAt,
          );
          return this.loadSource(url, original);
        }
        this.currentUrl = null;
        this.playbackState = 'error';
        this.lastError = new Error(`[ExpoAudioService] Load failed: ${url}`);
        this.notifyListeners();
        this.notifySource(url); // @ai TECH_DEBT #277
        this.reportFailure(
          url,
          'load_error',
          this.loadErrorText,
          loadStartedAt,
        );
        return;
      }
      // @ai-end
      // @ai A timeout keeps the source (the play goes on), but it is reported.
      if (result === 'timeout') {
        this.reportFailure(url, 'load_timeout', null, loadStartedAt);
      }
      // @ai An error status of the previous source (the 500 ms rule) does not fail this one.
      this.sourceFailed = false;
      this.applyDesiredRate(); // @ai

      this.currentUrl = url;
      // @ai Keep 'playing' if a play() landed during the load. Use the getter: TS narrowing misses that write.
      if (this.getPlaybackState() !== 'playing') this.playbackState = 'ready';
      this.lastError = null;
      this.notifyListeners();
      this.notifySource(url); // @ai TECH_DEBT #277

      if (__DEV__)
        console.log(
          '[ExpoAudioService] Track loaded successfully, duration:',
          this.getDuration(),
        );
    } catch (error) {
      console.error('[ExpoAudioService] Failed to load track:', error);
      // @ai Only the current load reports its failure.
      if (generation === this.loadGeneration) {
        this.loadingUrl = null;
        this.playbackState = 'error';
        this.lastError =
          error instanceof Error ? error : new Error(String(error));
        this.notifyListeners();
        this.notifySource(url); // @ai TECH_DEBT #277
        this.reportFailure(url, 'load_threw', error, loadStartedAt); // @ai
      }
      throw error;
    }
  }

  /**
   * Wait for the player to be loaded with a timeout.
   * @ai Event-driven: call it BEFORE `replace()`. Never read `player.isLoaded`: the sync getter blocks
   * the JS thread. After a timeout it keeps listening and calls `onLateError` on a late error.
   */
  private waitForLoaded(
    timeoutMs = 5000,
    onLateError?: () => void,
    firstSource = false, // @ai QP-07
  ): Promise<LoadWaitResult> {
    const player = this.player;
    if (!player) return Promise.resolve('timeout'); // @ai

    this.pendingWaits += 1; // @ai TECH_DEBT #347
    return new Promise<LoadWaitResult>(resolve => {
      let settled = false;
      // @ai-start QP-07: a first source needs no isLoaded:false first (iOS never sends one after replace()).
      let seenUnloaded = firstSource;
      // @ai-end
      // @ai After a timeout the listener stays for a late error.
      let watchLate = false;
      // @ai An error inside the grace window, before isLoaded:false, can belong to the PREVIOUS source.
      let earlyError = false;
      const armedAt = Date.now();
      // Wait for isLoaded:false before isLoaded:true (a stale status can carry the PREVIOUS
      // track's isLoaded:true); after this grace window, accept the next true anyway.
      const acceptStaleAfterMs = 500;

      const removeListener = (): void => {
        watchLate = false;
        try {
          sub.remove();
        } catch {
          // listener already gone; ignore
        }
      };

      const finish = (result: LoadWaitResult): void => {
        if (settled) return;
        settled = true;
        this.pendingWaits -= 1; // @ai TECH_DEBT #347
        clearTimeout(timer);
        if (result === 'timeout' && onLateError) watchLate = true;
        else removeListener();
        resolve(result);
      };

      const timer = setTimeout(() => {
        if (__DEV__) {
          console.warn('[ExpoAudioService] Timeout waiting for track to load');
        }
        finish(earlyError ? 'error' : 'timeout'); // @ai
      }, timeoutMs);

      const sub = player.addListener(
        'playbackStatusUpdate',
        (status: AudioStatus) => {
          // @ai-start expo-audio sends an untyped `error` key when the source fails to load.
          const failed = !!(status as {error?: unknown} | undefined)?.error;
          if (failed) {
            this.loadErrorText = String((status as {error?: unknown}).error);
          }
          if (watchLate) {
            // The load timed out: a later error or isLoaded ends the watch.
            if (failed) {
              removeListener();
              onLateError?.();
            } else if (status?.isLoaded) {
              removeListener();
            }
            return;
          }
          if (failed) {
            if (!seenUnloaded && Date.now() - armedAt < acceptStaleAfterMs) {
              earlyError = true;
              return;
            }
            finish('error');
            return;
          }
          // @ai-end
          if (!status?.isLoaded) {
            seenUnloaded = true;
            earlyError = false; // @ai The new source loads: that error was old.
            return;
          }
          // @ai TECH_DEBT #279: isLoaded:true after an ignored early error means the new source holds
          // (a failed source reports no isLoaded:true after its error), so drop that error and accept.
          if (
            seenUnloaded ||
            earlyError ||
            Date.now() - armedAt >= acceptStaleAfterMs
          ) {
            earlyError = false; // @ai
            finish('loaded');
          }
        },
      );
    });
  }

  /**
   * Get the currently loaded track URL
   */
  getCurrentUrl(): string | null {
    return this.currentUrl;
  }

  /** @ai Hears of a source lost after its load timed out (#271). It must not reload the source (#207). */
  setSourceLostHandler(handler: ((url: string) => void) | null): void {
    this.sourceLostHandler = handler;
  }

  /** @ai True when `url` loaded with no error (TECH_DEBT #271); false while it still loads. */
  holdsSource(url: string): boolean {
    return this.currentUrl === url;
  }

  /** @ai While a load of `url` runs, a promise that settles when it ends; otherwise null (TECH_DEBT #271). */
  runningLoad(url: string): Promise<void> | null {
    return this.loadingUrl === url ? this.loadingDone : null;
  }

  /**
   * @ai TECH_DEBT #277: hears when a load of a URL ends, with a source or without one, and when a late
   * error loses the source. The listener reads holdsSource() for the result. Returns the unsubscribe.
   */
  addSourceListener(listener: (url: string) => void): () => void {
    this.sourceListeners.add(listener);
    return () => {
      this.sourceListeners.delete(listener);
    };
  }

  // @ai-start Report-only.
  /** Hears why a load or a play failed. The listener must not change the player. */
  setLoadFailureListener(
    listener: ((failure: LoadFailure) => void) | null,
  ): void {
    this.loadFailureListener = listener;
  }

  private reportFailure(
    url: string,
    stage: LoadFailureStage,
    error: unknown,
    startedAt: number,
  ): void {
    try {
      this.loadFailureListener?.({
        url,
        stage,
        error,
        elapsedMs: Date.now() - startedAt,
      });
    } catch {
      // A telemetry listener must not break the load.
    }
  }
  // @ai-end

  private notifySource(url: string): void {
    this.sourceListeners.forEach(listener => {
      try {
        listener(url);
      } catch (error) {
        // A listener must not break the load.
        if (__DEV__)
          console.warn('[ExpoAudioService] Source listener failed:', error);
      }
    });
  }

  // @ai-start
  /**
   * Whether play() can make sound for `url`: the player holds that source
   * and has not reported it as failed. False after a launch whose restore
   * could not load (offline), after a failed load, after a stream that broke
   * mid-way, and when another source took the player.
   */
  isSourceReady(url: string): boolean {
    return (
      this.player !== null &&
      // Qariah: currentUrl is set when the load ends; loadingUrl while it runs.
      (this.currentUrl === url || this.loadingUrl === url) &&
      !this.sourceFailed
    );
  }

  /**
   * Remember when the player reports an error for the current source.
   * expo-audio sends it as an `error` string on a status update, on both
   * platforms, and then goes back to plain updates. The same listener keeps
   * a held pause (keepHeld) and follows plays and pauses from outside the app
   * (followPlayIntent).
   */
  private watchForErrors(player: AudioPlayer): void {
    this.statusSubscription?.remove();
    this.statusSubscription = null;
    if (typeof player.addListener !== 'function') return;
    this.statusSubscription = player.addListener(
      'playbackStatusUpdate',
      status => {
        this.followPlayIntent(status);
        this.keepHeld(status);
        const error = (status as {error?: unknown}).error;
        if (typeof error !== 'string' || error.length === 0) return;
        this.sourceFailed = true;
        this.lastError = new Error(error);
      },
    );
  }

  /**
   * Follows a play or a pause that did not go through play() or pause():
   * the lock screen, the notification, headphones, a call taking the audio.
   * A pause from there left wantsToPlay() true, so on Android a seek of the
   * paused player then showed it as buffering, with a Pause button.
   *
   * Only a status that is not buffering says it: while Android's player
   * buffers, `playing` is the play or pause from before the buffering began
   * (a pause asked for during a stall still reads as playing). The end of a
   * track is not a pause either: what follows it is the app's to ask for.
   */
  private followPlayIntent(status: {
    isLoaded?: boolean;
    playing?: boolean;
    isBuffering?: boolean;
    didJustFinish?: boolean;
  }): void {
    if (status.isBuffering) return;
    if (status.playing) {
      this.playRequested = true;
    } else if (status.isLoaded && !status.didJustFinish) {
      this.playRequested = false;
    }
  }

  private clearHold(): void {
    this.holdUrl = null;
    this.holdReadyAt = null;
  }

  /**
   * Repeats a pause that was asked for before the source had loaded (see
   * holdUrl). The player's own resume comes with the source becoming ready,
   * in no fixed order with the status that reports it, so a play is paused
   * again for a short while after that. Then the hold ends: from there a
   * play is somebody's request (the lock screen, headphones).
   */
  private keepHeld(status: {isLoaded?: boolean; playing?: boolean}): void {
    if (this.holdUrl === null) return;
    // Qariah: during a load the source is loadingUrl (currentUrl is set when it ends).
    if (this.holdUrl !== (this.loadingUrl ?? this.currentUrl)) {
      this.clearHold();
      return;
    }
    const now = Date.now();
    if (status.isLoaded && this.holdReadyAt === null) this.holdReadyAt = now;
    if (this.holdReadyAt !== null && now - this.holdReadyAt > HOLD_SETTLE_MS) {
      this.clearHold();
      return;
    }
    if (status.playing) {
      try {
        this.player?.pause();
      } catch {
        // The player may be gone; nothing to hold then.
      }
    }
  }

  /**
   * True when the player was last asked to play, false after a pause, in
   * the app or outside it (see followPlayIntent).
   */
  wantsToPlay(): boolean {
    return this.playRequested;
  }
  // @ai-end

  // ========== PLAYBACK CONTROLS ==========

  /**
   * Start playback.
   * @ai False when no player came or the play was cancelled during the wait: check it before 'playing'.
   */
  async play(): Promise<boolean> {
    const playStartedAt = Date.now(); // @ai failure report
    if (!this.player) {
      // @ai Early tap: the UI renders before setPlayer(), so wait for the player as loadTrack() does.
      const loadGeneration = this.loadGeneration;
      const pauseGeneration = this.pauseGeneration;
      await this.waitForPlayer(PLAYER_WAIT_MS);
      // @ai A pause, cleanup() or newer loadTrack() during the wait cancels this play.
      if (
        loadGeneration !== this.loadGeneration ||
        pauseGeneration !== this.pauseGeneration
      ) {
        return false;
      }
      if (!this.player) {
        if (__DEV__) console.warn('[ExpoAudioService] Cannot play: no player');
        // @ai Report-only.
        const url = this.currentUrl ?? this.loadingUrl;
        if (url) this.reportFailure(url, 'no_player', null, playStartedAt);
        return false;
      }
    }

    // @ai REPORT-ONLY playback-health. The reader returns a field, never a native player property.
    notePlaybackPlayRequested(() => this.playbackState);

    try {
      this.applyDesiredRate(); // @ai
      this.playRequested = true; // @ai
      this.clearHold(); // @ai
      await this.player.play();
      this.playedPlayers.add(this.player); // @ai TECH_DEBT #347
      this.playbackState = 'playing';
      this.notifyListeners();
      if (__DEV__) console.log('[ExpoAudioService] Playing');
      return true;
    } catch (error) {
      console.error('[ExpoAudioService] Play failed:', error);
      this.playbackState = 'error';
      this.lastError =
        error instanceof Error ? error : new Error(String(error));
      this.notifyListeners();
      // @ai Report-only.
      const url = this.currentUrl ?? this.loadingUrl;
      if (url) this.reportFailure(url, 'play_threw', error, playStartedAt);
      throw error;
    }
  }

  /**
   * Pause playback
   */
  async pause(): Promise<void> {
    // @ai Before the player check: a pause must still cancel a play() that waits for the player.
    this.pauseGeneration++;
    if (!this.player) {
      if (__DEV__) console.warn('[ExpoAudioService] Cannot pause: no player');
      return;
    }

    // @ai REPORT-ONLY playback-health: a pause or stop ends the attempt.
    notePlaybackPaused();

    try {
      // @ai-start
      this.playRequested = false;
      // Not loaded yet: the pause has to be repeated once it is (holdUrl).
      // iOS only: Android's player keeps a pause through a load. There
      // isLoaded is also false in a stall and at the end of a track, and a
      // hold set then paused again a later play from the lock screen or
      // headphones.
      // Qariah: during a load the source is loadingUrl (currentUrl is set when it ends).
      const heldSource = this.loadingUrl ?? this.currentUrl;
      if (
        Platform.OS === 'ios' &&
        heldSource !== null &&
        !this.player.isLoaded
      ) {
        this.holdUrl = heldSource;
        this.holdReadyAt = null;
      }
      // @ai-end
      await this.player.pause();
      this.playbackState = 'paused';
      this.notifyListeners();
      if (__DEV__) console.log('[ExpoAudioService] Paused');
    } catch (error) {
      console.error('[ExpoAudioService] Pause failed:', error);
      throw error;
    }
  }

  /**
   * Toggle play/pause
   */
  async togglePlayPause(): Promise<void> {
    if (this.player?.playing) {
      await this.pause();
    } else {
      await this.play();
    }
  }

  /**
   * Seek to a position in seconds
   */
  async seekTo(seconds: number): Promise<void> {
    if (!this.player) {
      if (__DEV__) console.warn('[ExpoAudioService] Cannot seek: no player');
      return;
    }

    try {
      // Only clamp to duration if duration is known (> 0)
      // Otherwise just clamp to non-negative value
      const duration = this.getDuration();
      const clampedSeconds =
        duration > 0
          ? Math.max(0, Math.min(seconds, duration))
          : Math.max(0, seconds);
      await this.player.seekTo(clampedSeconds);
      if (__DEV__) console.log('[ExpoAudioService] Seeked to:', clampedSeconds);
    } catch (error) {
      console.error('[ExpoAudioService] Seek failed:', error);
      throw error;
    }
  }

  /**
   * Seek forward by a number of seconds
   */
  async seekForward(seconds = 15): Promise<void> {
    const newPosition = this.getCurrentTime() + seconds;
    await this.seekTo(newPosition);
  }

  /**
   * Seek backward by a number of seconds
   */
  async seekBackward(seconds = 15): Promise<void> {
    const newPosition = this.getCurrentTime() - seconds;
    await this.seekTo(newPosition);
  }

  // ========== PLAYBACK SETTINGS ==========

  /**
   * Set playback rate (0.5 to 2.0)
   * Also enables pitch correction so audio doesn't sound distorted
   */
  setRate(rate: number): void {
    // @ai-start
    // Clamp to valid range (expo-audio supports 0.1 to 2.0). A rate that is
    // not a number (a damaged persisted value) falls back to 1x.
    const clampedRate = Number.isFinite(rate)
      ? Math.max(0.5, Math.min(2.0, rate))
      : 1;
    // Remember it even with no player yet: setPlayer() applies it.
    this.desiredRate = clampedRate;
    // @ai-end

    if (!this.player) {
      if (__DEV__)
        console.warn('[ExpoAudioService] Cannot set rate: no player');
      return;
    }

    // Use setPlaybackRate method with 'high' pitch correction quality
    this.player.setPlaybackRate(clampedRate, 'high');
    if (__DEV__) console.log('[ExpoAudioService] Rate set to:', clampedRate);
  }

  // @ai-start
  /**
   * Push the chosen rate to the native player when the two differ. The
   * native rate is 1x on a fresh player (every app launch), so without this
   * the UI shows the restored rate while the audio plays at 1x.
   */
  private applyDesiredRate(): void {
    if (!this.player) return;
    try {
      if (Math.abs(this.player.playbackRate - this.desiredRate) < 0.001) return;
      this.player.setPlaybackRate(this.desiredRate, 'high');
    } catch (error) {
      // A rate that cannot be applied must not stop a load or a play.
      if (__DEV__) console.warn('[ExpoAudioService] Rate sync failed:', error);
    }
  }
  // @ai-end

  /**
   * Set volume (0.0 to 1.0)
   */
  setVolume(volume: number): void {
    if (!this.player) {
      if (__DEV__)
        console.warn('[ExpoAudioService] Cannot set volume: no player');
      return;
    }

    // Clamp to valid range
    const clampedVolume = Math.max(0, Math.min(1, volume));
    this.player.volume = clampedVolume;
    if (__DEV__)
      console.log('[ExpoAudioService] Volume set to:', clampedVolume);
  }

  /**
   * Mute the player
   */
  setMuted(muted: boolean): void {
    if (!this.player) {
      if (__DEV__) console.warn('[ExpoAudioService] Cannot mute: no player');
      return;
    }

    this.player.muted = muted;
    if (__DEV__) console.log('[ExpoAudioService] Muted:', muted);
  }

  // ========== STATUS GETTERS ==========

  /**
   * Get current playback position in seconds
   */
  getCurrentTime(): number {
    return this.player?.currentTime ?? 0;
  }

  /**
   * Alias for getCurrentTime - for compatibility with queue manager
   */
  getPosition(): number {
    return this.getCurrentTime();
  }

  /**
   * Get total duration in seconds
   */
  getDuration(): number {
    return this.player?.duration ?? 0;
  }

  /**
   * Check if currently playing
   */
  getIsPlaying(): boolean {
    return this.player?.playing ?? false;
  }

  /**
   * Check if track is loaded and ready
   */
  getIsLoaded(): boolean {
    return this.player?.isLoaded ?? false;
  }

  /**
   * Check if currently buffering
   */
  getIsBuffering(): boolean {
    return this.player?.isBuffering ?? false;
  }

  /**
   * Get current playback rate
   */
  getPlaybackRate(): number {
    return this.player?.playbackRate ?? 1;
  }

  /**
   * Get current volume
   */
  getVolume(): number {
    return this.player?.volume ?? 1;
  }

  /**
   * Get current playback state
   */
  getPlaybackState(): PlaybackState {
    return this.playbackState;
  }

  /**
   * Get last error if any
   */
  getLastError(): Error | null {
    return this.lastError;
  }

  // ========== STATE LISTENERS ==========

  /**
   * Subscribe to state changes
   */
  addStateListener(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private notifyListeners(): void {
    const state: ExpoAudioServiceState = {
      isInitialized: this.isInitialized,
      playbackState: this.playbackState,
      error: this.lastError,
    };
    this.stateListeners.forEach(listener => listener(state));
  }

  // ========== CLEANUP ==========

  /**
   * Clean up resources
   */
  cleanup(): void {
    // @ai REPORT-ONLY playback-health: a torn-down player ends the attempt.
    notePlaybackPaused();
    // @ai Keep the player: ExpoAudioProvider injects it only once, on mount. End a waiting load's claim.
    this.loadGeneration++;
    this.currentUrl = null;
    this.loadingUrl = null; // @ai
    this.sourceFailed = false; // @ai
    this.playRequested = false; // @ai
    this.clearHold(); // @ai
    this.playbackState = 'idle';
    this.lastError = null;
    this.stateListeners.clear();
    // @ai The store goes back to 1x on cleanup; the kept player must follow.
    this.desiredRate = 1;
    this.applyDesiredRate(); // @ai
    if (__DEV__) console.log('[ExpoAudioService] Cleaned up');
  }

  /**
   * Reset the service (useful for testing)
   */
  reset(): void {
    this.cleanup();
    this.isInitialized = false;
    // @ai Test isolation only: drop the player and release any waiting load.
    this.statusSubscription?.remove(); // @ai
    this.statusSubscription = null; // @ai
    this.player = null;
    this.pendingWaits = 0; // @ai TECH_DEBT #347
    const waiters = this.playerWaiters;
    this.playerWaiters = [];
    waiters.forEach(release => release());
  }
}

// Export singleton instance
export const expoAudioService = ExpoAudioService.getInstance();

// Export class for testing
export {ExpoAudioService};

// Export types
export type {
  PlaybackState,
  ExpoAudioServiceState,
  StateListener,
  LoadFailure, // @ai
  LoadFailureStage, // @ai
};
