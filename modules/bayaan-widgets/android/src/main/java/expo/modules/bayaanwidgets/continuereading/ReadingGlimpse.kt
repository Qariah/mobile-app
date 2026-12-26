// continuereading/ReadingGlimpse.kt
package expo.modules.bayaanwidgets.continuereading

// @ai-start
/**
 * The sizes of the page glimpse of the medium Continue Reading widget.
 *
 * The Arabic opening words are a bitmap of a fixed width. A bitmap wider than the
 * frame's inside is cropped at both edges, inside words (#1794: the short frame is
 * 80 dp, its inside 62 dp, and the bitmap was 74 dp). So the bitmap width comes
 * from the frame width.
 */
object ReadingGlimpse {
  /** The frame width when the widget cell is short (about 110 dp tall). */
  const val SHORT_FRAME_DP = 80f

  /** The frame width when the widget cell is tall. */
  const val TALL_FRAME_DP = 92f

  /** The border of the frame, on each side. */
  const val BORDER_DP = 1f

  /** The padding inside the border, on each side. */
  const val PADDING_DP = 8f

  fun frameWidthDp(short: Boolean): Float = if (short) SHORT_FRAME_DP else TALL_FRAME_DP

  /** The widest bitmap that fits inside the frame. */
  fun textWidthDp(frameWidthDp: Float): Float =
    (frameWidthDp - 2 * (BORDER_DP + PADDING_DP)).coerceAtLeast(0f)
}
// @ai-end
