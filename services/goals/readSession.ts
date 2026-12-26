// @ai-generated
/**
 * The read counter, without React Native: the Mushaf reader reports the page
 * it shows, and the counter returns the pages, the ayahs and the seconds read.
 *
 * - A page counts as read after PAGE_READ_MS on it. A quick swipe past a page
 *   does not count.
 * - The seconds on one page count up to MAX_PAGE_SECONDS, so a phone left
 *   open on a page does not count an hour.
 * - The app in the background does not count (pause and resume).
 */
import {pageRange, isValidPage} from './quranIndex';
import {addRanges} from './ranges';
import type {AyahRange} from './types';

export const PAGE_READ_MS = 15_000;
export const MAX_PAGE_SECONDS = 600;

export class ReadSession {
  private page: number | null = null;
  private since: number | null = null;
  /** The time already on the current page, before the last pause. */
  private heldMs = 0;
  private markedCurrent = false;

  private pendingSeconds = 0;
  private pendingPages = new Set<number>();
  private pendingRanges: AyahRange[] = [];

  /** The reader shows `page`. */
  showPage(page: number, nowMs: number): void {
    if (!isValidPage(page)) return;
    if (page === this.page && this.since !== null) return;
    this.leavePage(nowMs);
    this.page = page;
    this.since = nowMs;
    this.heldMs = 0;
    this.markedCurrent = false;
  }

  /** The reader closed. */
  close(nowMs: number): void {
    this.leavePage(nowMs);
    this.page = null;
    this.since = null;
    this.heldMs = 0;
  }

  /** The app went to the background: stop the clock on the page. */
  pause(nowMs: number): void {
    if (this.page === null || this.since === null) return;
    this.heldMs += Math.max(0, nowMs - this.since);
    this.since = null;
  }

  /** The app came back: start the clock on the same page again. */
  resume(nowMs: number): void {
    if (this.page !== null && this.since === null) this.since = nowMs;
  }

  /** Marks the current page read when it has been shown long enough. */
  tick(nowMs: number): boolean {
    if (this.page === null || this.markedCurrent) return false;
    if (this.shownMs(nowMs) < PAGE_READ_MS) return false;
    this.markPage(this.page);
    this.markedCurrent = true;
    return true;
  }

  /** True while a page is open and the app is in the foreground. */
  get isOpen(): boolean {
    return this.page !== null && this.since !== null;
  }

  /** Activity since the last drain. The open page's seconds stay until it closes. */
  drain(): {seconds: number; pages: number[]; ranges: AyahRange[]} {
    const out = {
      seconds: Math.round(this.pendingSeconds),
      pages: Array.from(this.pendingPages).sort((a, b) => a - b),
      ranges: this.pendingRanges,
    };
    this.pendingSeconds = 0;
    this.pendingPages = new Set();
    this.pendingRanges = [];
    return out;
  }

  private shownMs(nowMs: number): number {
    const live = this.since !== null ? Math.max(0, nowMs - this.since) : 0;
    return this.heldMs + live;
  }

  private leavePage(nowMs: number): void {
    if (this.page === null) return;
    const shown = this.shownMs(nowMs);
    if (shown >= PAGE_READ_MS) {
      if (!this.markedCurrent) this.markPage(this.page);
      this.pendingSeconds += Math.min(shown / 1000, MAX_PAGE_SECONDS);
    }
  }

  private markPage(page: number): void {
    this.pendingPages.add(page);
    const r = pageRange(page);
    if (r) this.pendingRanges = addRanges(this.pendingRanges, [r]);
  }
}
