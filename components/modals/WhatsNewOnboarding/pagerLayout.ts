// @ai-generated
// Qariah (#1502): the layout direction of the update sheet's page list.
//
// FlatList (VirtualizedList) maps a page index to a scroll offset, and a
// scroll offset back to the visible index, by the NATIVE direction
// (`I18nManager.isRTL`). The view lays its pages out by its `direction` style.
// When the two disagree, the list scrolls to the wrong page.
//
// - iOS: the list follows the native direction. The native direction follows
//   the iOS app language, and the JS language can differ from it: the lab
//   language switch (`EXPO_PUBLIC_QARIAH_LAB_LANGUAGE`, #1479) sets Arabic in
//   JS while iOS still runs left to right. With the app direction (RTL) on
//   the list, page one sat at the right edge but the list counted from the
//   left, so "Next" from page two scrolled back to page one (audit 5461 F2).
// - Android: unchanged since Sprint 52. The list keeps the app direction, and
//   its indices count from the last page in RTL (`visiblePageIndex`).

export type PagerDirection = 'ltr' | 'rtl';

export interface PagerLayout {
  /** The `direction` style of the page list. */
  direction: PagerDirection;
  /** The list reports and takes indices that count from the last page. */
  countsFromLastPage: boolean;
}

/**
 * @param platform `Platform.OS`.
 * @param appIsRTL The direction of the app language (`utils/rtl` `isRTL`).
 * @param nativeIsRTL The native direction (`I18nManager.isRTL`).
 */
export function pagerLayout(
  platform: string,
  appIsRTL: boolean,
  nativeIsRTL: boolean,
): PagerLayout {
  if (platform === 'ios') {
    return {direction: nativeIsRTL ? 'rtl' : 'ltr', countsFromLastPage: false};
  }
  return {
    direction: appIsRTL ? 'rtl' : 'ltr',
    countsFromLastPage: platform === 'android' && appIsRTL,
  };
}
