// @ai-generated
// #1502 (audit 5461 F2), #2023: the update sheet's page list in Arabic.
import {pagerLayout, type PagerLayout} from '../pagerLayout';
import {visiblePageIndex} from '../visiblePageIndex';

// A model of a horizontal paged list of `count` pages of width 1.
// - The view lays page k out by its `direction` style: LTR at x = k, RTL at
//   x = count - 1 - k.
// - VirtualizedList maps index i to an offset by the NATIVE direction: LTR to
//   x = i, RTL to x = count - 1 - i.
// The same function gives the page that shows after scrollToIndex(index), and
// the index that the list reports for a page (the map is its own inverse).
function pageAtListIndex(
  layout: PagerLayout,
  nativeIsRTL: boolean,
  index: number,
  count: number,
): number {
  const x = nativeIsRTL ? count - 1 - index : index;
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

  it('maps the Android index only when the two directions differ (#2023)', () => {
    expect(pagerLayout('android', true, false)).toEqual({
      direction: 'rtl',
      countsFromLastPage: true,
    });
    expect(pagerLayout('android', true, true)).toEqual({
      direction: 'rtl',
      countsFromLastPage: false,
    });
    expect(pagerLayout('android', false, true)).toEqual({
      direction: 'ltr',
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
      pageAtListIndex(
        layout,
        false,
        visiblePageIndex(page, count, layout.countsFromLastPage),
        count,
      ),
    );
    // Before the fix the list was RTL: Next to page 3 showed page 1 again.
    expect(shown).toEqual([0, 1, 2]);
  });

  it.each([
    ['ios', true, true],
    ['ios', true, false],
    ['ios', false, true],
    ['ios', false, false],
    ['android', true, true], // Arabic after the restart: the 3.2.6 fault
    ['android', true, false], // Arabic before the native direction changes
    ['android', false, true],
    ['android', false, false],
  ])(
    'shows and reports every page in order: %s, app RTL %s, native RTL %s',
    (platform, appIsRTL, nativeIsRTL) => {
      const layout = pagerLayout(platform, appIsRTL, nativeIsRTL);
      const count = 4;
      const mapped = (index: number) =>
        visiblePageIndex(index, count, layout.countsFromLastPage);
      const pages = [0, 1, 2, 3];
      // Next: scrollToIndex(mapped page) shows that page.
      expect(
        pages.map(p => pageAtListIndex(layout, nativeIsRTL, mapped(p), count)),
      ).toEqual(pages);
      // The button: the mapped report of the visible page is that page.
      expect(
        pages.map(p => mapped(pageAtListIndex(layout, nativeIsRTL, p, count))),
      ).toEqual(pages);
    },
  );
});
