// test/java/expo/modules/bayaanwidgets/continuereading/ReadingGlimpseTest.kt
package expo.modules.bayaanwidgets.continuereading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// @ai-start
class ReadingGlimpseTest {
  // #1794: on the Pixel 3 the short frame (80 dp) cropped a 74 dp bitmap at both edges.
  @Test fun theArabicBitmapFitsInsideTheShortFrame() {
    val frame = ReadingGlimpse.frameWidthDp(short = true)
    assertEquals(62f, ReadingGlimpse.textWidthDp(frame), 0f)
    assertTrue(ReadingGlimpse.textWidthDp(frame) < 74f)
  }

  @Test fun theArabicBitmapFitsInsideTheTallFrame() {
    assertEquals(74f, ReadingGlimpse.textWidthDp(ReadingGlimpse.frameWidthDp(short = false)), 0f)
  }

  @Test fun eachFrameLeavesItsBorderAndPadding() {
    for (short in listOf(true, false)) {
      val frame = ReadingGlimpse.frameWidthDp(short)
      val inside = frame - 2 * (ReadingGlimpse.BORDER_DP + ReadingGlimpse.PADDING_DP)
      assertTrue(ReadingGlimpse.textWidthDp(frame) <= inside)
    }
  }

  @Test fun aTinyFrameGivesNoNegativeWidth() {
    assertEquals(0f, ReadingGlimpse.textWidthDp(10f), 0f)
  }
}
// @ai-end
