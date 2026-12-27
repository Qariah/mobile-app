// @ai-generated
/**
 * Tells the read counter when the end of a Mushaf page is on the screen
 * (#1997). A page that needs a scroll counts only after that
 * (services/goals/readSession.ts). A page that shows whole needs no report:
 * the reader tells the counter which kind it shows (`goalsMushafScrolls`).
 *
 * - `useScrolledPageEnd`: one page in its own ScrollView (phone landscape, and
 *   the list view).
 * - `useVerticalPageEnd`: the two vertical readers, one list of all pages.
 *
 * The rows of a new page can grow for a moment (fonts, translations), and a
 * short page would look like one that fits. So a check waits until the layout
 * did not change for SETTLE_MS.
 */
import {useEffect, useMemo, useRef} from 'react';
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';
import {isGoalsOn} from '@/services/goals/goalsSwitch';
import {goalsMushafPageEnd} from '@/services/goals/trackers';

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

const SETTLE_MS = 1000;
/** A list row can end a fraction below the screen edge. */
const ROUNDING = 4;

interface SettledCheck {
  /** The layout or the page changed: check after it settles. */
  changed: () => void;
  /** The person scrolled: check now, or after the layout settles. */
  scrolled: () => void;
}

function useSettledCheck(check: () => void): SettledCheck {
  const latest = useRef(check);
  latest.current = check;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );
  return useMemo(() => {
    const on = isGoalsOn();
    let changedAt = Date.now();
    const later = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        latest.current();
      }, SETTLE_MS);
    };
    return {
      changed: () => {
        if (!on) return;
        changedAt = Date.now();
        later();
      },
      scrolled: () => {
        if (!on) return;
        if (Date.now() - changedAt >= SETTLE_MS) latest.current();
        else if (!timer.current) later();
      },
    };
  }, []);
}

/**
 * The handlers of the ScrollView of one page. `slack` is the empty space at
 * its end: the last line shows before the scroll reaches the very end.
 */
export function useScrolledPageEnd(page: number, slack: number) {
  const box = useRef({top: 0, view: 0, content: 0});
  const settled = useSettledCheck(() => {
    const {top, view, content} = box.current;
    if (view > 0 && content > 0 && top + view >= content - slack) {
      goalsMushafPageEnd(page);
    }
  });
  return useMemo(
    () => ({
      onLayout: (e: LayoutChangeEvent) => {
        box.current.view = e.nativeEvent.layout.height;
        settled.changed();
      },
      onContentSizeChange: (_width: number, height: number) => {
        box.current.content = height;
        settled.changed();
      },
      onScroll: (e: ScrollEvent) => {
        box.current.top = e.nativeEvent.contentOffset.y;
        settled.scrolled();
      },
    }),
    [settled],
  );
}

/** Where the end of a page is, and the part of the list on the screen. */
export interface PageEndMeasure {
  end: number;
  top: number;
  height: number;
}

/**
 * A vertical reader. `measure` gives `null` while the place is not known.
 * Call `onPage` with each page that the list reports as the current one, and
 * `onScroll` at each scroll.
 */
export function useVerticalPageEnd(
  initialPage: number,
  measure: (page: number) => PageEndMeasure | null,
) {
  const page = useRef(initialPage);
  const settled = useSettledCheck(() => {
    const m = measure(page.current);
    // The end must be on the screen now: a jump over it does not count.
    if (
      m &&
      m.height > 0 &&
      m.end >= m.top &&
      m.end <= m.top + m.height + ROUNDING
    ) {
      goalsMushafPageEnd(page.current);
    }
  });
  return useMemo(
    () => ({
      onPage: (next: number) => {
        page.current = next;
        settled.changed();
      },
      onScroll: settled.scrolled,
    }),
    [settled],
  );
}

/** A vertical reader whose page offsets are known before the layout. */
export function useOffsetListPageEnd(
  initialPage: number,
  /** `offsets[page]` is where `page` ends; `offsets[page - 1]` its start. */
  offsets: readonly number[],
) {
  const top = useRef<number | null>(null);
  const height = useRef(0);
  const {onPage, onScroll} = useVerticalPageEnd(initialPage, page => ({
    end: offsets[page],
    // Before the first scroll event, the list is at the start of its page.
    top: top.current ?? offsets[initialPage - 1],
    height: height.current,
  }));
  return useMemo(
    () => ({
      onPage,
      onLayout: (e: LayoutChangeEvent) => {
        height.current = e.nativeEvent.layout.height;
      },
      onScroll: (e: ScrollEvent) => {
        top.current = e.nativeEvent.contentOffset.y;
        onScroll();
      },
    }),
    [onPage, onScroll],
  );
}
