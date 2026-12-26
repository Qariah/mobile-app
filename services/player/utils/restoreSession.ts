import {useRecentlyPlayedStore} from '@/services/player/store/recentlyPlayedStore';
import {
  usePlayerStore,
  currentPlayOpId,
} from '@/services/player/store/playerStore';
import {
  getAvailableSurahsForRewayat,
  getReciterByIdSync,
  getSurahById,
} from '@/services/dataService';
import {Surah} from '@/data/surahData';
import {generateSmartAudioUrl} from '@/utils/audioUtils';
import {getReciterArtwork} from '@/utils/artworkUtils';
import {expoAudioService} from '@/services/audio/ExpoAudioService';
import {Track} from '@/types/audio';
import {useUploadsStore} from '@/store/uploadsStore';
import {createUserUploadTrack} from '@/utils/track';
import {hasCarReplacedQueue} from '@/services/car/sessionGate';
import {trackRestoreLoad, pendingRestoreLoad} from './restoreLoad'; // @ai
import {resolveTrackUrl, registerTrackUrlResolver} from './trackUrl'; // @ai
// @ai-start Qariah: the file check of a restored download (playableAtRestore).
import {File} from 'expo-file-system';
import {resolveFilePath} from '@/services/downloadService';
// @ai-end

/**
 * Waits for playerStore to finish hydrating from AsyncStorage.
 * Returns immediately if already hydrated. Falls back after a timeout
 * to prevent the splash screen from hanging indefinitely on Android
 * where AsyncStorage (SQLite-backed) can be slow or miss the event.
 */
function waitForPlayerStoreHydration(timeoutMs = 3000): Promise<void> {
  return new Promise(resolve => {
    if (usePlayerStore.persist.hasHydrated()) {
      resolve();
      return;
    }

    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      // @ai Clear the timer, so a fast hydration leaves no 3 s timer behind.
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      if (__DEV__ && !settled) {
        console.warn(
          `[RestoreSession] playerStore hydration timed out after ${timeoutMs}ms, continuing`,
        );
      }
      settle();
    }, timeoutMs);

    const unsub = usePlayerStore.persist.onFinishHydration(() => {
      unsub();
      settle();
    });
  });
}

/**
 * Phase 1: Populates the player store queue and playback state from
 * persisted recentTracks[0]. This makes the floating player render
 * immediately showing the last track. Does NOT load audio.
 * @ai The persisted queue comes first; recentTracks[0] is the fallback (TECH_DEBT #271).
 *
 * Phase 2: Loads the audio source and seeks to the saved position
 * so that tapping play works. Run this after app is ready.
 */
export async function restoreSession(): Promise<void> {
  try {
    // @ai From here on the player chooses each track's url when it loads it.
    registerTrackUrlResolver();
    // Wait for playerStore to hydrate from AsyncStorage so we can read
    // the persisted queue (important for upload tracks).
    await waitForPlayerStoreHydration();

    const persistedState = usePlayerStore.getState();
    const persistedTrack =
      persistedState.queue.tracks[persistedState.queue.currentIndex];

    // A car request (CarPlay / Android Auto) already replaced the queue.
    if (hasCarReplacedQueue()) return;

    // @ai-start
    // The queue that was playing is saved with the player store: restore
    // that. Rebuilding it from the last recent card (below) replaced a
    // playlist, Loved or a hand-made queue with "this reciter's whole
    // Quran", and restored a different track whenever the recent cards had
    // fallen out of step with the player.
    if (persistedTrack) {
      const restored = restorePersistedQueue(
        persistedState.queue.tracks,
        persistedState.queue.currentIndex,
      );
      if (restored) {
        const {position: startPosition, duration} = savedPlace(
          restored.tracks[restored.index],
          persistedState.playback,
        );
        persistedState.updateQueueState({
          tracks: restored.tracks,
          currentIndex: restored.index,
          total: restored.tracks.length,
        });
        persistedState.updatePlaybackState({
          state: 'paused',
          position: startPosition,
          duration,
        });

        if (__DEV__) {
          console.log('[RestoreSession] Restored the saved queue', {
            title: restored.tracks[restored.index].title,
            position: Math.round(startPosition),
            queueSize: restored.tracks.length,
          });
        }

        loadAudioInBackground(
          restored.tracks[restored.index].url,
          startPosition,
        );
        return;
      }
    }
    // @ai-end

    // @ai No saved queue: rebuild it from the most recent track.
    const recentTracks = useRecentlyPlayedStore.getState().recentTracks;
    if (recentTracks.length === 0) return;

    const recent = recentTracks[0];

    // Handle upload entry in recentlyPlayedStore
    if (recent.isUserUpload && recent.userRecitationId) {
      const recitation = useUploadsStore
        .getState()
        .recitations.find(r => r.id === recent.userRecitationId);
      if (recitation) {
        const uploadTrack = createUserUploadTrack(recitation);
        const startPosition = recent.progress * recent.duration;

        const playerStore = usePlayerStore.getState();
        playerStore.updateQueueState({tracks: [uploadTrack], currentIndex: 0});
        playerStore.updatePlaybackState({
          position: startPosition,
          duration: recent.duration,
          state: 'paused',
        });

        if (__DEV__) {
          console.log('[RestoreSession] Restored upload from recentTracks', {
            title: uploadTrack.title,
            position: Math.round(startPosition),
          });
        }

        loadAudioInBackground(uploadTrack.url, startPosition);
        return;
      }
      // Upload file was deleted — fall through to next recent track or bail
      if (recentTracks.length <= 1) return;
      // Could try recentTracks[1] but keep it simple for now
      return;
    }

    const {reciter, surah, rewayatId, progress, duration} = recent;
    const startPosition = progress * duration;

    // Build the full queue for auto-advance
    const availableSurahIds = await getAvailableSurahsForRewayat(rewayatId);
    const allSurahs = availableSurahIds
      .map(id => getSurahById(id))
      .filter((s): s is Surah => s !== undefined);

    const startIndex = allSurahs.findIndex(s => s.id === surah.id);
    const artwork = getReciterArtwork(reciter);

    let tracks: Track[];
    if (startIndex !== -1 && allSurahs.length > 0) {
      const reorderedSurahs = [
        allSurahs[startIndex],
        ...allSurahs.slice(startIndex + 1),
        ...allSurahs.slice(0, startIndex),
      ];
      tracks = reorderedSurahs.map(s => ({
        id: `${reciter.id}:${s.id}`,
        url: generateSmartAudioUrl(reciter, s.id.toString(), rewayatId),
        title: s.name,
        artist: reciter.name,
        reciterId: reciter.id,
        artwork,
        surahId: s.id.toString(),
        reciterName: reciter.name,
        rewayatId,
      }));
    } else {
      // Fallback: single track
      tracks = [
        {
          id: `${reciter.id}:${surah.id}`,
          url: generateSmartAudioUrl(reciter, surah.id.toString(), rewayatId),
          title: surah.name,
          artist: reciter.name,
          reciterId: reciter.id,
          artwork,
          surahId: surah.id.toString(),
          reciterName: reciter.name,
          rewayatId,
        },
      ];
    }

    // The await above gave a car request time to take over the queue.
    if (hasCarReplacedQueue()) return;

    // Phase 1: Populate store state (floating player renders immediately)
    const playerStore = usePlayerStore.getState();
    playerStore.updateQueueState({tracks, currentIndex: 0});
    playerStore.updatePlaybackState({
      position: startPosition,
      duration,
      state: 'paused',
    });

    if (__DEV__) {
      console.log('[RestoreSession] Phase 1: Store populated', {
        reciter: reciter.name,
        surah: surah.name,
        position: Math.round(startPosition),
        queueSize: tracks.length,
      });
    }

    // Phase 2: Load audio source in background (non-blocking)
    loadAudioInBackground(tracks[0].url, startPosition);
  } catch (error) {
    console.error('[RestoreSession] Error restoring session:', error);
  }
}

// @ai-start
/**
 * The saved queue, made playable again: every url is chosen afresh (a local
 * path saved before an iOS app update points into the old app container;
 * downloads may have been added or removed), and uploads that were deleted
 * are dropped. Returns null when the current track itself is gone, so the
 * caller falls back to the recent cards.
 *
 * Only a list of uploads that loaded can say an upload was deleted. When the
 * uploads database failed to open or read at launch, the list is empty and
 * every upload is kept, with the url it was saved with.
 */
function restorePersistedQueue(
  tracks: Track[],
  currentIndex: number,
): {tracks: Track[]; index: number} | null {
  const {recitations: uploads, loading, error} = useUploadsStore.getState();
  const uploadsLoaded = loading === false && !error;
  const kept: Track[] = [];
  let index = -1;
  tracks.forEach((track, i) => {
    if (
      track.isUserUpload &&
      uploadsLoaded &&
      !uploads.some(r => r.id === track.userRecitationId)
    ) {
      return;
    }
    const resolved = {
      ...track,
      // @ai Qariah: the current track keeps a download whose file is there.
      url:
        i === currentIndex ? playableAtRestore(track) : resolveTrackUrl(track),
    };
    if (i === currentIndex) index = kept.length;
    // @ai Qariah (#271): the current track's labels in the current language and catalog.
    kept.push(i === currentIndex ? withCurrentLabels(resolved) : resolved);
  });
  return index === -1 ? null : {tracks: kept, index};
}

/**
 * @ai Qariah: the url of the restored track. A track saved with a local file
 * keeps that file (moved to the current app container) while the file is
 * there, even when resolveTrackUrl() finds no download record for it.
 *
 * The download store is not awaited before the restore, and it can still be
 * hydrating: with no record yet, resolveTrackUrl() streams the surah. Offline
 * the restored track then had no source, though its file is on the phone. A
 * deleted download has no file either, so it still streams. Only the current
 * track is checked (one stat on the splash path); the others are resolved
 * again when they load, once the store has its records.
 */
function playableAtRestore(track: Track): string {
  const url = resolveTrackUrl(track);
  if (track.isUserUpload || isRemoteUrl(track.url) || !isRemoteUrl(url)) {
    return url;
  }
  const local = resolveFilePath(track.url);
  return fileExistsNow(local) ? local : url;
}

const isRemoteUrl = (url: string): boolean => /^https?:\/\//i.test(url);

/** A synchronous file check. An error or no answer counts as no file: stream. */
function fileExistsNow(uri: string): boolean {
  try {
    return new File(uri).exists === true;
  } catch {
    return false;
  }
}

/** The title, artist and artwork in the current language and catalog. An upload keeps its labels. */
function withCurrentLabels(track: Track): Track {
  if (track.isUserUpload) return track;
  const reciter = getReciterByIdSync(track.reciterId);
  const surah = track.surahId ? getSurahById(Number(track.surahId)) : undefined;
  return {
    ...track,
    ...(surah ? {title: surah.name} : {}),
    ...(reciter
      ? {
          artist: reciter.name,
          reciterName: reciter.name,
          artwork: getReciterArtwork(reciter),
        }
      : {}),
  };
}

/** @ai Qariah (#271): a saved position this close to the end starts the track at 0. */
const END_MARGIN_SEC = 2;

/**
 * @ai True while the queue still shows the restored track AND the load generation is unchanged.
 * The URL alone is not enough: the user can pick the SAME surah while loadTrack() waits.
 */
function restoreStillOwnsPlayer(
  url: string,
  expectedGeneration: number,
): boolean {
  const {queue} = usePlayerStore.getState();
  return (
    queue.tracks[queue.currentIndex]?.url === url &&
    expoAudioService.getLoadGeneration() === expectedGeneration
  );
}

// TECH_DEBT #285
/** The restore's load and seek: until the seek lands, the reported position 0 must not be saved. */
let restoreSeek: {url: string; opId: number; generation: number} | null = null;

/** True while the restore seeks and still owns the player: ExpoAudioProvider saves no position then. */
export function isRestoreSeekPending(): boolean {
  if (!restoreSeek) return false;
  const {url, opId, generation} = restoreSeek;
  return (
    currentPlayOpId() === opId &&
    (restoreStillOwnsPlayer(url, generation) ||
      restoreStillOwnsPlayer(url, generation + 1))
  );
}

/**
 * Where the restored track starts: the position saved with the player store.
 *
 * Builds that restored from the recent card wrote the 0:00 status of their
 * own load to the store and could drop the status of the seek that followed.
 * When the app then closed without playing, the store said 0:00 while the
 * card kept the real place, and the next launch of those builds resumed from
 * the card. So when the store says 0:00 and the last recent card is this same
 * recording, part-way through, the card's place is used. A card at 100% is
 * not resumed: a queue that finished leaves its last track at 0:00.
 */
function savedPlace(
  track: Track,
  playback: {position: number; duration: number},
): {position: number; duration: number} {
  if (playback.position > 0) {
    // @ai Qariah (#271): a place within END_MARGIN_SEC of the end starts at 0.
    const atEnd =
      playback.duration > 0 &&
      playback.position >= playback.duration - END_MARGIN_SEC;
    return {
      position: atEnd ? 0 : playback.position,
      duration: playback.duration,
    };
  }
  const recent = useRecentlyPlayedStore.getState().recentTracks[0];
  if (
    recent &&
    !track.isUserUpload &&
    !recent.isUserUpload &&
    recent.reciter?.id === track.reciterId &&
    String(recent.surah?.id) === track.surahId &&
    (recent.rewayatId || '') === (track.rewayatId || '') &&
    recent.progress > 0 &&
    recent.progress < 1 &&
    recent.duration > 0
  ) {
    return {
      position: recent.progress * recent.duration,
      duration: recent.duration,
    };
  }
  return {position: 0, duration: playback.duration};
}
// @ai-end

// @ai The in-flight phase 2 load lives in ./restoreLoad (the player store
// waits for it too). Re-exported for the callers that import it from here.
export {pendingRestoreLoad};

/**
 * Loads the audio source and seeks to position. Runs after store is populated.
 * Skips the load and seek once a newer play claimed a playOpId, so it cannot
 * replace or rewind a source that play started. Exported for tests.
 * @ai It also skips them when the restore no longer owns the player (TECH_DEBT #218).
 */
export function loadAudioInBackground(
  url: string,
  startPosition: number,
): void {
  const opId = currentPlayOpId();
  // @ai A load or cleanup() after this generation belongs to newer work.
  const scheduledGeneration = expoAudioService.getLoadGeneration();
  let settle: () => void = () => undefined;
  const load = new Promise<void>(resolve => {
    settle = resolve;
  });
  trackRestoreLoad(load); // @ai
  // @ai The restore owns the position until its seek lands (TECH_DEBT #285).
  const seek =
    startPosition > 0 ? {url, opId, generation: scheduledGeneration} : null;
  restoreSeek = seek;
  // Use setTimeout to defer off the critical startup path
  setTimeout(async () => {
    try {
      // @ai Inside the try, so the finally below still settles
      // pendingRestoreLoad() when a car request took the queue first.
      if (hasCarReplacedQueue()) return;
      // Newer work started before the timer fired: do not start a load.
      if (currentPlayOpId() !== opId) return;
      if (!restoreStillOwnsPlayer(url, scheduledGeneration)) return;
      await expoAudioService.loadTrack(url);
      if (currentPlayOpId() !== opId) return;
      // @ai loadTrack() adds one to the generation; any other change is newer work: do not seek.
      if (!restoreStillOwnsPlayer(url, scheduledGeneration + 1)) return;
      if (startPosition > 0 && !hasCarReplacedQueue()) {
        await expoAudioService.seekTo(startPosition);
        // @ai-start
        // The player's first status after the load reports 0:00 and is
        // written to the store. Put the restored position back, or the
        // slider and the recent card show the start of the surah until
        // playback begins, and tapping the card restarts it from there.
        if (currentPlayOpId() === opId && !hasCarReplacedQueue()) {
          usePlayerStore.getState().updatePlaybackState({
            position: startPosition,
          });
        }
        // @ai-end
      }
      if (__DEV__) {
        console.log('[RestoreSession] Phase 2: Audio loaded and seeked');
      }
    } catch (error) {
      // Non-fatal — user can still tap the card to replay
      if (__DEV__) {
        console.debug('[RestoreSession] Background audio load failed:', error);
      }
    } finally {
      if (restoreSeek === seek) restoreSeek = null; // @ai
      settle();
    }
  }, 100);
}
