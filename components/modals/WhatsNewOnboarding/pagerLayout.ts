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
// - Android: the list keeps the app direction (Sprint 52). When the native
//   direction differs, the list's indices count from the last page, and
//   `visiblePageIndex` maps them. When the two agree, FlatList already counts
//   from page one, so a map puts "Get Started" on page one (#2023). Android
//   restarts once to make the two agree (i18n/restart), so they agree on
//   almost every launch.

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
    countsFromLastPage: platform === 'android' && appIsRTL !== nativeIsRTL,
  };
}
