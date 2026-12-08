// @ai-generated
// #1502 (audit 5461 F2): the update sheet's page list on iOS in Arabic.
import {pagerLayout, type PagerLayout} from '../pagerLayout';
import {visiblePageIndex} from '../visiblePageIndex';

// A model of a horizontal paged list of `count` pages of width 1.
// - The view lays page k out by its `direction` style: LTR at x = k, RTL at
//   x = count - 1 - k.
// - VirtualizedList maps index i to an offset by the NATIVE direction. With the
//   native direction LTR, scrollToIndex(i) scrolls to x = i.
// The function gives the page that shows after scrollToIndex(index).
function pageShownAfterScrollToIndex(
  layout: PagerLayout,
  index: number,
  count: number,
): number {
  const x = index; // native LTR: the list counts from the left edge
  return layout.direction === 'ltr' ? x : count - 1 - x;
}

describe('pagerLayout', () => {
  it('follows the native direction on iOS', () => {
    expect(pagerLayout('ios', true, false)).toEqual({
      direction: 'ltr',
      countsFromLastPage: false,
    });
    expect(pagerLayout('ios', true, true)).toEqual({
      direction: 'rtl',
      countsFromLastPage: false,
    });
    expect(pagerLayout('ios', false, false).direction).toBe('ltr');
  });

  it('keeps the Sprint 52 Android rule', () => {
    expect(pagerLayout('android', true, false)).toEqual({
      direction: 'rtl',
      countsFromLastPage: true,
    });
    expect(pagerLayout('android', false, false)).toEqual({
      direction: 'ltr',
      countsFromLastPage: false,
    });
  });

  it('shows every page in order on iOS when JS is RTL and native is LTR', () => {
    // The lab language switch (#1479): Arabic in JS, iOS left to right.
    const layout = pagerLayout('ios', true, false);
    const count = 3; // iPad, iPhone fixes, feedback
    const shown = [0, 1, 2].map(page =>
      pageShownAfterScrollToIndex(
        layout,
        visiblePageIndex(page, count, layout.countsFromLastPage),
        count,
      ),
    );
    // Before the fix the list was RTL: Next to page 3 showed page 1 again.
    expect(shown).toEqual([0, 1, 2]);
  });
});
