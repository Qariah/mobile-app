// @ai-generated
import {moderateScale} from '@/utils/scale';

/** The bottom inset of an iPhone with a home indicator, in portrait. */
const HOME_INDICATOR_INSET = 34;

/**
 * The space between the bottom inset and the reader pill on iOS 26 (#2055).
 * On a portrait iPhone the top of the native toolbar buttons is 76 pt above
 * the screen edge, with or without a home indicator. The pill sits 2 pt above
 * them: on a full page the last line of text ends there. These values are not
 * scaled, because the toolbar has a fixed size. An iPad and a phone in
 * landscape have another toolbar place and keep the first value of #1839.
 */
export function glassPillOffset(bottomInset: number): number {
  if (bottomInset >= HOME_INDICATOR_INSET) return 44;
  if (bottomInset === 0) return 78;
  return moderateScale(64);
}
