// @ai Sprint 52: the mapped index of the update sheet.
import {visiblePageIndex} from '../visiblePageIndex';

describe('visiblePageIndex', () => {
  it('keeps the index when the list counts from page one', () => {
    expect([0, 1, 2].map(i => visiblePageIndex(i, 3, false))).toEqual([
      0, 1, 2,
    ]);
  });

  it('maps an index that counts from the last page', () => {
    // Page one sits at the right edge, so the list reports the last index.
    expect([2, 1, 0].map(i => visiblePageIndex(i, 3, true))).toEqual([0, 1, 2]);
  });

  it('stays in range', () => {
    expect(visiblePageIndex(5, 3, true)).toBe(0);
    expect(visiblePageIndex(0, 0, true)).toBe(0);
  });
});
