package com.qariah.app

import android.app.Application
import android.content.res.Configuration

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

class MainApplication : Application(), ReactApplication, androidx.work.Configuration.Provider {

  // @qariah-lean-start: WorkManager starts at its first use (on-demand initialization).
  override val workManagerConfiguration: androidx.work.Configuration
    get() = androidx.work.Configuration.Builder().build()

  // @qariah-lean-start: React Native loads once: in onCreate (a start for a screen), on a background
  // thread a few seconds after a start with no screen, or at the first use of the React host.
  private val reactNativeLock = Any()
  @Volatile private var reactNativeLoaded = false

  private fun loadReactNativeOnce() {
    if (reactNativeLoaded) return
    synchronized(reactNativeLock) {
      if (reactNativeLoaded) return
      loadReactNative(this)
      reactNativeLoaded = true
    }
  }

  // A start with no screen keeps its main thread free for the service, job or broadcast. A
  // launch that follows must still find React Native loaded: without this preload the next
  // launch on the Galaxy A10s was about 340 ms slower. A failed preload leaves the load to
  // the first use of the React host.
  private fun preloadReactNativeLater() {
    Thread({
      android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
      try {
        Thread.sleep(3_000)
        loadReactNativeOnce()
      } catch (t: Throwable) {
        android.util.Log.w("QariahLeanStart", "React Native preload failed", t)
      }
    }, "qariah-rn-preload").start()
  }

  // Android starts the process for a screen at foreground importance. A start for a service,
  // a job or a broadcast has a lower importance (a higher number).
  private fun isStartForScreen(): Boolean {
    val state = android.app.ActivityManager.RunningAppProcessInfo()
    android.app.ActivityManager.getMyMemoryState(state)
    return state.importance <=
      android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  override val reactHost: ReactHost by lazy {
    loadReactNativeOnce()
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
        }
    )
  }

  override fun onCreate() {
    super.onCreate()
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    // @qariah-lean-start: a start for a screen loads React Native here, as before. A later load made
    // the cold launch on the Galaxy A10s about 450 ms slower (#1338). A start with no screen
    // (the car and media service, a job, a push) loads it off the main thread.
    if (isStartForScreen()) loadReactNativeOnce() else preloadReactNativeLater()
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
