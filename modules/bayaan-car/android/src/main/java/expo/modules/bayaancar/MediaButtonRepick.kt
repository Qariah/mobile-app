package expo.modules.bayaancar

import android.content.Context
import android.media.session.MediaSession
import android.os.Handler
import android.os.Looper

/**
 * Gives the media keys back to the session that plays the audio after the car session ends.
 *
 * SystemUI binds [BayaanLibraryService] for a moment when a media notification appears, to look
 * for media to resume. While the audio starts, Android can pick our car session as the media
 * button session. When that session is released, Android sets the media button session to null
 * and does not look at the app's other sessions (MediaSessionStack.removeSession), so headset
 * keys do nothing until the audio starts again.
 *
 * Android picks again when a session is added. So add a session with no playback state and
 * release it at once: a session with no playback state never matches the audio, so Android
 * picks the one that does. This runs after the audio and its session had time to agree.
 *
 * SystemUI looks for media to resume since Android 11. Measured on Android 12 (Pixel 3): the keys
 * come back at the first run. The added session stays inactive, so no media UI shows it.
 */
internal class MediaButtonRepick(
  private val post: (Runnable, Long) -> Unit,
  private val cancel: (Runnable) -> Unit,
) {
  private var pending: List<Runnable> = emptyList()

  /** Runs [repick] after each of [DELAYS_MS]. A new call replaces the runs that still wait. */
  fun schedule(repick: () -> Unit) {
    pending.forEach(cancel)
    pending = DELAYS_MS.map { Runnable(repick) }
    pending.zip(DELAYS_MS).forEach { (task, delayMs) -> post(task, delayMs) }
  }

  companion object {
    // The first gives the keys back soon. The second is for a slow phone.
    val DELAYS_MS = listOf(1000L, 3000L)

    private val instance by lazy {
      val handler = Handler(Looper.getMainLooper())
      MediaButtonRepick(
        post = { task, delayMs -> handler.postDelayed(task, delayMs) },
        cancel = { task -> handler.removeCallbacks(task) },
      )
    }

    fun afterCarSessionReleased(context: Context) {
      val app = context.applicationContext
      instance.schedule {
        runCatching { MediaSession(app, "media-button-repick").release() }
          .onFailure { CarLog.d("media button repick failed: $it") }
      }
    }
  }
}
