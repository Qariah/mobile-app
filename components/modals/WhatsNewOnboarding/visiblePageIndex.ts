// @ai Sprint 52: the visible page of the update sheet, from the list's
// viewability index. `countsFromLastPage` (pagerLayout.ts) is true when the
// index that the list reports counts from the last page.
export function visiblePageIndex(
  reported: number,
  pageCount: number,
  countsFromLastPage: boolean,
): number {
  if (!countsFromLastPage || pageCount <= 0) return reported;
  return Math.min(Math.max(pageCount - 1 - reported, 0), pageCount - 1);
}
