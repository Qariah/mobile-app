// @ai-generated
import {ayahIndex, pageRange, surahRange} from '../quranIndex';
import {ListenSession, type ListenSnapshot} from '../listenSession';
import {MAX_PAGE_SECONDS, PAGE_READ_MS, ReadSession} from '../readSession';

function snap(partial: Partial<ListenSnapshot>): ListenSnapshot {
  return {
    trackKey: 't1',
    surah: 112,
    rewayatId: 'r1',
    state: 'playing',
    position: 0,
    duration: 60,
    rate: 1,
    ...partial,
  };
}

/** Plays from `from` to `to` seconds with a tick each second. */
function play(
  s: ListenSession,
  from: number,
  to: number,
  t0: number,
  extra: Partial<ListenSnapshot> = {},
): number {
  let t = t0;
  for (let p = from; p <= to; p++) {
    s.onSnapshot(snap({position: p, ...extra}), t);
    t += 1000;
  }
  return t;
}

describe('ListenSession', () => {
  it('counts the seconds that played', () => {
    const s = new ListenSession();
    play(s, 0, 30, 0);
    expect(s.drain().seconds).toBe(30);
    expect(s.drain().seconds).toBe(0);
  });

  it('divides by the rate', () => {
    const s = new ListenSession();
    let t = 0;
    for (let p = 0; p <= 30; p += 1.5) {
      s.onSnapshot(snap({position: p, rate: 1.5}), t);
      t += 1000;
    }
    expect(s.drain().seconds).toBe(20);
  });

  it('does not count a seek or a pause', () => {
    const s = new ListenSession();
    let t = play(s, 0, 10, 0);
    s.onSnapshot(snap({position: 50}), t); // a seek forward
    t += 1000;
    s.onSnapshot(snap({position: 51}), t);
    t += 1000;
    s.onSnapshot(snap({position: 51, state: 'paused'}), t);
    t += 60_000;
    s.onSnapshot(snap({position: 51, state: 'paused'}), t);
    expect(s.drain().seconds).toBe(11);
  });

  it('counts a late tick in the background', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0);
    s.onSnapshot(snap({position: 15}), 15_000);
    expect(s.drain().seconds).toBe(15);
  });

  it('counts all the ayahs of a surah played to the end (decision 5A)', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0); // the track starts
    s.setTimings('t1', null);
    play(s, 0, 58, 0);
    expect(s.drain().ranges).toEqual([surahRange(112)]);
  });

  it('counts no ayahs for a surah that stopped early with no timings', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0); // the track starts
    s.setTimings('t1', null);
    play(s, 0, 40, 0);
    expect(s.drain().ranges).toEqual([]);
  });

  it('does not count a seek to the end as played to the end', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0); // the track starts
    s.setTimings('t1', null);
    let t = play(s, 0, 5, 0);
    s.onSnapshot(snap({position: 58}), t);
    t += 1000;
    play(s, 58, 60, t);
    expect(s.drain().ranges).toEqual([]);
  });

  it('counts each ayah with timings when 60 % of it played', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0); // the track starts
    s.setTimings('t1', [
      {ayah: 1, fromMs: 0, toMs: 10_000},
      {ayah: 2, fromMs: 10_000, toMs: 20_000},
      {ayah: 3, fromMs: 20_000, toMs: 30_000},
    ]);
    play(s, 0, 16, 0); // ayah 1 all, ayah 2 60 %
    const a1 = ayahIndex(112, 1) as number;
    expect(s.drain().ranges).toEqual([[a1, a1 + 1]]);
  });

  it('keeps the ayahs of a finished track after a track change', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0); // the track starts
    s.setTimings('t1', null);
    let t = play(s, 0, 58, 0);
    s.onSnapshot(
      snap({trackKey: 't2', surah: 113, position: 0, duration: 30}),
      t,
    );
    t += 1000;
    play(s, 1, 5, t, {trackKey: 't2', surah: 113, duration: 30});
    const out = s.drain();
    expect(out.ranges).toEqual([surahRange(112)]);
    expect(out.seconds).toBe(63);
  });

  it('gives the new day none of the ayahs played before midnight', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({position: 0}), 0); // the track starts
    s.setTimings('t1', [
      {ayah: 1, fromMs: 0, toMs: 10_000},
      {ayah: 2, fromMs: 10_000, toMs: 20_000},
      {ayah: 3, fromMs: 20_000, toMs: 30_000},
    ]);
    const t = play(s, 0, 10, 0); // ayah 1, before midnight
    const a1 = ayahIndex(112, 1) as number;
    expect(s.drain().ranges).toEqual([[a1, a1]]); // the old day
    s.startNewDay();
    play(s, 11, 20, t); // ayah 2, after midnight
    expect(s.drain().ranges).toEqual([[a1 + 1, a1 + 1]]);
  });

  it('asks once for the timings of a new track', () => {
    const s = new ListenSession();
    s.onSnapshot(snap({}), 0);
    expect(s.timingRequest).toEqual({
      trackKey: 't1',
      rewayatId: 'r1',
      surah: 112,
    });
    const none = new ListenSession();
    none.onSnapshot(snap({surah: null}), 0);
    expect(none.timingRequest).toBeNull();
  });
});

describe('ReadSession', () => {
  it('counts a page after PAGE_READ_MS', () => {
    const r = new ReadSession();
    r.showPage(2, 0);
    expect(r.tick(PAGE_READ_MS - 1)).toBe(false);
    expect(r.tick(PAGE_READ_MS)).toBe(true);
    expect(r.tick(PAGE_READ_MS + 5)).toBe(false);
    const out = r.drain();
    expect(out.pages).toEqual([2]);
    expect(out.ranges).toEqual([pageRange(2)]);
  });

  it('does not count a quick swipe past a page', () => {
    const r = new ReadSession();
    r.showPage(2, 0);
    r.showPage(3, 2000);
    r.showPage(4, 4000);
    r.close(40_000);
    const out = r.drain();
    expect(out.pages).toEqual([4]);
    expect(out.seconds).toBe(36);
  });

  it('caps the seconds on one page', () => {
    const r = new ReadSession();
    r.showPage(10, 0);
    r.close(3_600_000);
    expect(r.drain().seconds).toBe(MAX_PAGE_SECONDS);
  });

  it('stops the clock in the background', () => {
    const r = new ReadSession();
    r.showPage(5, 0);
    r.pause(6000);
    r.resume(600_000);
    // 6 s before the pause, then PAGE_READ_MS - 6 s after it.
    const counts = 600_000 + PAGE_READ_MS - 6000;
    expect(r.tick(counts - 1000)).toBe(false);
    expect(r.tick(counts)).toBe(true);
    r.close(counts + 6000);
    expect(r.drain().seconds).toBe(PAGE_READ_MS / 1000 + 6);
  });

  it('ignores a page that does not exist', () => {
    const r = new ReadSession();
    r.showPage(0, 0);
    r.showPage(700, 0);
    r.close(60_000);
    expect(r.drain()).toEqual({seconds: 0, pages: [], ranges: []});
  });

  describe('a page that needs a scroll (#1997)', () => {
    const T = PAGE_READ_MS;
    const open = (page = 5) => {
      const r = new ReadSession();
      r.setScrolls(true);
      r.showPage(page, 0);
      return r;
    };

    it('counts only when its end was on the screen, whatever the time', () => {
      const r = open();
      expect(r.tick(10 * T)).toBe(false);
      r.endShown(5);
      expect(r.tick(10 * T + 1)).toBe(true);
      expect(r.drain().pages).toEqual([5]);
    });

    it('needs the time too: a quick scroll to the end does not count', () => {
      const r = open();
      r.endShown(5);
      expect(r.tick(T - 1)).toBe(false);
      expect(r.tick(T)).toBe(true);
    });

    it('leaving before the end counts no page and no time', () => {
      const r = open();
      r.showPage(6, 4 * T);
      r.endShown(6);
      r.close(6 * T);
      const out = r.drain();
      expect(out.pages).toEqual([6]);
      expect(out.seconds).toBe((2 * T) / 1000);
    });

    it('a page that fits reports its end before it is the current page', () => {
      const r = open();
      r.endShown(6); // the pager draws the next page early
      r.showPage(6, 100);
      expect(r.tick(100 + T)).toBe(true);
    });

    it('back to a whole page (a rotation): no scroll is needed', () => {
      const r = open();
      expect(r.tick(2 * T)).toBe(false);
      r.setScrolls(false);
      expect(r.tick(2 * T)).toBe(true);
    });

    it('a page that showed whole for a moment, then needs a scroll, needs its end', () => {
      const r = new ReadSession();
      r.showPage(5, 0); // the portrait frame of a reader that opens in landscape
      r.setScrolls(true);
      expect(r.tick(3 * T)).toBe(false);
      r.endShown(5);
      expect(r.tick(3 * T)).toBe(true);
    });

    it('a page that counted whole stays counted after a rotation', () => {
      const r = new ReadSession();
      r.showPage(5, 0);
      expect(r.tick(T)).toBe(true);
      r.setScrolls(true);
      expect(r.drain().pages).toEqual([5]);
    });

    it('a new reader starts with no page seen to its end', () => {
      const r = open();
      r.endShown(5);
      r.close(10);
      r.showPage(5, 20);
      expect(r.tick(20 + T)).toBe(false);
    });
  });
});
