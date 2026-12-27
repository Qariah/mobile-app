// @ai-generated
import {Platform, type TextStyle} from 'react-native';

// Half of the extra line height, in em. The `SurahNames` font declares an
// ascent of 0.80 em and a descent of 0.20 em, but its tallest name reaches
// 1.006 em. A glyph therefore needs 0.206 em more room above the line.
const EXTRA_HALF_LEADING_EM = 0.25;

type SurahGlyphBox = Pick<
  TextStyle,
  'lineHeight' | 'marginTop' | 'marginBottom'
>;

/**
 * Room for a `SurahNames` glyph, so that iOS does not cut off its top.
 *
 * iOS clips a text to its line box, and it sizes that box from the declared
 * ascent. React Native puts half of a larger line height above the text and
 * half below it. The negative margins take the same amount back, so the glyph
 * and its neighbours stay in the same place.
 *
 * Android sizes the first line from the font bounding box, which holds every
 * glyph, so it keeps its own box.
 */
export function surahGlyphBox(
  fontSize: number,
  {marginTop = 0, marginBottom = 0} = {},
): SurahGlyphBox {
  if (Platform.OS !== 'ios') return {marginTop, marginBottom};
  const extra = fontSize * EXTRA_HALF_LEADING_EM;
  return {
    lineHeight: fontSize + 2 * extra,
    marginTop: marginTop - extra,
    marginBottom: marginBottom - extra,
  };
}
