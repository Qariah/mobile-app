// @ai-generated
/**
 * Connects the counters (listenSession.ts, readSession.ts) to the app: the
 * player store, the Mushaf reader and the app state. Writes go to the goals
 * store in batches.
 *
 * The listen side subscribes to the player store, which stays live in the
 * background (the car, the widgets and session restore read it too), so
 * listening with the screen off counts. It renders nothing.
 */
import {AppState, type AppStateStatus} from 'react-native';
import {isGoalsOn} from './goalsSwitch';
import {ListenSession, type ListenSnapshot} from './listenSession';
import {dayKey} from './progress';
import {ReadSession, PAGE_READ_MS} from './readSession';
import {useGoalsStore} from './store';
import {setListenTimings} from './liveState';
import {setGoalsReaderOpen, startGoalMetWatcher} from './goalMet';

/** Write the listen seconds after this many have gathered. */
const LISTEN_FLUSH_SECONDS = 20;

const listen = new ListenSession();
const read = new ReadSession();
let started = false;
let readTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribePlayer: (() => void) | null = null;
let appStateSub: {remove: () => void} | null = null;
let lastPlaying = false;
/** The day of the listen activity that waits to be written. */
let listenDay = dayKey(new Date());

// The player store, the timestamp service and the sync runner load on first
// use, not at import: the Mushaf reader imports this file, and its tests (and
// its cold start) do not need the audio, SQLite and QF SDK modules.
function playerStore() {
  return (
    require('@/services/player/store/playerStore') as typeof import('@/services/player/store/playerStore')
  ).usePlayerStore;
}
function timestamps() {
  return (
    require('@/services/timestamps/TimestampService') as typeof import('@/services/timestamps/TimestampService')
  ).timestampService;
}
function requestGoalsSync(force?: boolean): void {
  void (
    require('./syncRunner') as typeof import('./syncRunner')
  ).requestGoalsSync(force);
}

function report(where: string, error: unknown): void {
  if (__DEV__) console.warn(`[goals] ${where} failed:`, error);
}

function snapshotOfPlayer(): ListenSnapshot {
  const s = playerStore().getState();
  const track = s.queue.tracks[s.queue.currentIndex];
  const surah = track?.surahId ? Number(track.surahId) : NaN;
  return {
    trackKey: track
      ? `${track.id}|${track.surahId ?? ''}|${track.rewayatId ?? ''}`
      : null,
    surah: Number.isInteger(surah) && surah >= 1 && surah <= 114 ? surah : null,
    rewayatId: track?.rewayatId ?? null,
    state: s.playback.state,
    position: s.playback.position,
    duration: s.playback.duration,
    rate: s.playback.rate,
  };
}

export function flushListen(): void {
  try {
    const add = listen.drain();
    if (add.seconds > 0 || add.ranges.length > 0) {
      useGoalsStore.getState().recordListen(listenDay, add);
    }
  } catch (e) {
    report('flushListen', e);
  }
}

/** At midnight: write the old day, then count the new day from zero. */
function rollListenDay(): void {
  const today = dayKey(new Date());
  if (today === listenDay) return;
  flushListen();
  listen.startNewDay();
  listenDay = today;
}

function flushRead(): void {
  try {
    const add = read.drain();
    if (add.seconds > 0 || add.pages.length > 0 || add.ranges.length > 0) {
      useGoalsStore.getState().recordRead(dayKey(new Date()), add);
    }
  } catch (e) {
    report('flushRead', e);
  }
}

function requestTimings(): void {
  const req = listen.timingRequest;
  if (!req) return;
  listen.timingRequest = null;
  // The answer can come after the track changed: only the current track sets
  // the card hint.
  const isCurrent = () => snapshotOfPlayer().trackKey === req.trackKey;
  const none = () => {
    listen.setTimings(req.trackKey, null);
    if (isCurrent()) setListenTimings('no');
  };
  try {
    if (!timestamps().hasTimestampSource(req.rewayatId)) {
      none();
      return;
    }
  } catch {
    none();
    return;
  }
  timestamps()
    .getTimestampsForSurah(req.rewayatId, req.surah)
    .then(rows => {
      const spans = (rows ?? [])
        .filter(r => r.surahNumber === req.surah)
        .map(r => ({
          ayah: r.ayahNumber,
          fromMs: r.timestampFrom,
          toMs: r.timestampTo,
        }));
      if (spans.length === 0) {
        none();
        return;
      }
      listen.setTimings(req.trackKey, spans);
      if (isCurrent()) setListenTimings('yes');
    })
    .catch(none);
}

function onPlayerChange(): void {
  try {
    rollListenDay();
    const snap = snapshotOfPlayer();
    listen.onSnapshot(snap, Date.now());
    if (!snap.trackKey) setListenTimings('unknown');
    if (listen.timingRequest) requestTimings();
    const playing = snap.state === 'playing';
    // Write at a pause, a stop or an end, and every 20 s of listening.
    if ((lastPlaying && !playing) || listen.pending >= LISTEN_FLUSH_SECONDS) {
      flushListen();
    }
    lastPlaying = playing;
  } catch (e) {
    report('onPlayerChange', e);
  }
}

/** The time can be up before the end of the page shows. */
function countPageNow(): void {
  if (read.tick(Date.now())) flushRead();
}

function scheduleReadTick(): void {
  if (readTimer) clearTimeout(readTimer);
  readTimer = setTimeout(() => {
    readTimer = null;
    countPageNow();
  }, PAGE_READ_MS + 250);
}

function onAppState(next: AppStateStatus): void {
  const now = Date.now();
  if (next === 'active') {
    read.resume(now);
    if (read.isOpen) scheduleReadTick();
    void requestGoalsSync();
    return;
  }
  read.pause(now);
  rollListenDay();
  if (readTimer) {
    clearTimeout(readTimer);
    readTimer = null;
  }
  flushRead();
  flushListen();
}

/** Starts the counters once. A no-op when the goals flag is off. */
export function startGoalsTracking(): void {
  if (started || !isGoalsOn()) return;
  started = true;
  listenDay = dayKey(new Date());
  unsubscribePlayer = playerStore().subscribe(onPlayerChange);
  appStateSub = AppState.addEventListener('change', onAppState);
  startGoalMetWatcher();
  onPlayerChange();
}

/** For tests. */
export function stopGoalsTracking(): void {
  unsubscribePlayer?.();
  appStateSub?.remove();
  unsubscribePlayer = null;
  appStateSub = null;
  if (readTimer) clearTimeout(readTimer);
  readTimer = null;
  started = false;
}

/** The Mushaf reader shows `page` (components/mushaf/main.tsx). */
export function goalsMushafPage(page: number): void {
  if (!isGoalsOn()) return;
  try {
    setGoalsReaderOpen(true);
    read.showPage(page, Date.now());
    flushRead();
    scheduleReadTick();
  } catch (e) {
    report('goalsMushafPage', e);
  }
}

/**
 * The reader shows pages that need a scroll (phone landscape, the list view,
 * the vertical readers), or each page whole (components/mushaf/main.tsx).
 */
export function goalsMushafScrolls(scrolls: boolean): void {
  if (!isGoalsOn()) return;
  read.setScrolls(scrolls);
  countPageNow();
}

/** The end of `page` is on the screen (components/goals/usePageEnd.ts). */
export function goalsMushafPageEnd(page: number): void {
  if (!isGoalsOn()) return;
  read.endShown(page);
  countPageNow();
}

/** The Mushaf reader closed (components/mushaf/main.tsx). */
export function goalsMushafClosed(): void {
  if (!isGoalsOn()) return;
  try {
    if (readTimer) clearTimeout(readTimer);
    readTimer = null;
    read.close(Date.now());
    flushRead();
    setGoalsReaderOpen(false);
    void requestGoalsSync(true);
  } catch (e) {
    report('goalsMushafClosed', e);
  }
}
