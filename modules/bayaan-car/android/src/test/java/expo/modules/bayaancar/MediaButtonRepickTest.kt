package expo.modules.bayaancar

import org.junit.Assert.assertEquals
import org.junit.Test

class MediaButtonRepickTest {
  private val queue = mutableListOf<Pair<Runnable, Long>>()
  private val log = mutableListOf<String>()
  private val repick = MediaButtonRepick(
    post = { task, delayMs -> queue.add(task to delayMs) },
    cancel = { task -> queue.removeAll { it.first === task } },
  )

  @Test
  fun repicksOnlyAfterTheAudioHadTimeToSettle() {
    repick.schedule { log.add("repick") }
    assertEquals(emptyList<String>(), log)
    assertEquals(MediaButtonRepick.DELAYS_MS, queue.map { it.second })
    queue.toList().forEach { it.first.run() }
    assertEquals(listOf("repick", "repick"), log)
  }

  @Test
  fun aSecondReleaseReplacesTheWaitingRuns() {
    repick.schedule { log.add("first") }
    repick.schedule { log.add("second") }
    assertEquals(MediaButtonRepick.DELAYS_MS.size, queue.size)
    queue.toList().forEach { it.first.run() }
    assertEquals(listOf("second", "second"), log)
  }
}
