// @ai-generated
const {
  withAndroidManifest,
  withAppBuildGradle,
  withMainApplication,
  createRunOncePlugin,
} = require('expo/config-plugins');

/**
 * Qariah: less main-thread work when Android starts the app process (issue #1338).
 *
 * Android starts the process for a launcher tap, but also with no screen: to bind the car
 * and media service (BayaanLibraryService, for example to resume media after a reboot), for
 * a widget, a scheduled job or a push message. On slow phones the start ran past Android's
 * time limits, and Play showed "slow operations in main thread" and "Executing service" ANRs
 * in the content providers, in loadReactNative and in the Expo setup.
 *
 * 1. androidx.startup: the EmojiCompat and WorkManager initializers no longer run at each
 *    start. WorkManager starts at its first use (on-demand initialization: MainApplication is
 *    a Configuration.Provider). React Native text does not use EmojiCompat.
 * 2. Providers that do nothing in this app: SentryInitProvider and SentryNdkPreloadProvider
 *    (io.sentry.auto-init is false, and the NDK preload is off; the JavaScript SDK starts
 *    Sentry), and FirebaseInitProvider (the app has no google-services.json, so Firebase logs
 *    "FirebaseApp initialization unsuccessful" at each start, and nothing asks for a push
 *    token). Each one still loads its classes and reads the manifest at start. An app that
 *    adds Firebase Cloud Messaging must take the Firebase entry out of REMOVED_PROVIDERS.
 * 3. React Native loads in Application.onCreate only when Android starts the process for a
 *    screen (foreground importance). A start with no screen loads it at the first use of the
 *    React host or on a background thread 3 s later, whichever comes first: the main thread
 *    of a service, job or push start stays free, and a launch that follows still finds React
 *    Native loaded. A late load for a screen start made the launch slower (A10s, ~450 ms).
 */

const TAG = '@qariah-lean-start';

const STARTUP_PROVIDER = 'androidx.startup.InitializationProvider';
const REMOVED_INITIALIZERS = [
  'androidx.emoji2.text.EmojiCompatInitializer',
  'androidx.work.WorkManagerInitializer',
];
const REMOVED_PROVIDERS = [
  ['io.sentry.android.core.SentryInitProvider', 'SentryInitProvider'],
  ['io.sentry.ndk.SentryNdkPreloadProvider', 'SentryNdkPreloadProvider'],
  ['com.google.firebase.provider.FirebaseInitProvider', 'firebaseinitprovider'],
];

// WorkManager is on the app's compile classpath only through other modules; the
// Configuration.Provider in MainApplication needs it directly. Same version as
// expo-background-task, so Gradle resolves no new version.
// One line at the end of the file, with no block: its place does not depend on what other
// plugins add to the dependencies block, and it adds no second "dependencies {" anchor.
const WORK_DEPENDENCY =
  'dependencies.add("implementation", "androidx.work:work-runtime-ktx:2.10.5")';
const GRADLE_BLOCK = `
// ${TAG}: MainApplication is a WorkManager Configuration.Provider.
${WORK_DEPENDENCY}
`;

function leanStartManifest(manifest) {
  const root = manifest.manifest;
  root.$ = root.$ || {};
  root.$['xmlns:tools'] = 'http://schemas.android.com/tools';
  const app = root.application?.[0];
  if (!app) {
    throw new Error(
      '[withQariahLeanStart] AndroidManifest has no <application>.',
    );
  }
  app.provider = app.provider || [];

  let startup = app.provider.find(
    p => p.$?.['android:name'] === STARTUP_PROVIDER,
  );
  if (!startup) {
    startup = {
      $: {
        'android:name': STARTUP_PROVIDER,
        'android:authorities': '${applicationId}.androidx-startup',
        'android:exported': 'false',
        'tools:node': 'merge',
      },
    };
    app.provider.push(startup);
  }
  startup['meta-data'] = startup['meta-data'] || [];
  for (const name of REMOVED_INITIALIZERS) {
    if (!startup['meta-data'].some(m => m.$?.['android:name'] === name)) {
      startup['meta-data'].push({
        $: {'android:name': name, 'tools:node': 'remove'},
      });
    }
  }

  for (const [name, suffix] of REMOVED_PROVIDERS) {
    if (!app.provider.some(p => p.$?.['android:name'] === name)) {
      app.provider.push({
        $: {
          'android:name': name,
          'android:authorities': `\${applicationId}.${suffix}`,
          'tools:node': 'remove',
        },
      });
    }
  }
  return manifest;
}

const CLASS_LINE = 'class MainApplication : Application(), ReactApplication {';
const CLASS_LINE_NEW =
  'class MainApplication : Application(), ReactApplication, androidx.work.Configuration.Provider {';
const LOAD_LINE = '    loadReactNative(this)\n';
const LAZY_HEAD = '  override val reactHost: ReactHost by lazy {\n';
const LAZY_HEAD_NEW = `${LAZY_HEAD}    loadReactNativeOnce()
`;
const LOAD_LINE_NEW = `    // ${TAG}: a start for a screen loads React Native here, as before. A later load made
    // the cold launch on the Galaxy A10s about 450 ms slower (#1338). A start with no screen
    // (the car and media service, a job, a push) loads it off the main thread.
    if (isStartForScreen()) loadReactNativeOnce() else preloadReactNativeLater()
`;
const MEMBERS = `
  // ${TAG}: WorkManager starts at its first use (on-demand initialization).
  override val workManagerConfiguration: androidx.work.Configuration
    get() = androidx.work.Configuration.Builder().build()

  // ${TAG}: React Native loads once: in onCreate (a start for a screen), on a background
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
`;

function leanStartMainApplication(src) {
  if (src.includes(TAG)) return src;
  const loads = src.split(LOAD_LINE).length - 1;
  if (!src.includes(CLASS_LINE) || !src.includes(LAZY_HEAD) || loads !== 1) {
    throw new Error(
      '[withQariahLeanStart] MainApplication.kt does not match the Expo template. Update the anchors for this Expo SDK.',
    );
  }
  return src
    .replace(LOAD_LINE, LOAD_LINE_NEW)
    .replace(CLASS_LINE, CLASS_LINE_NEW)
    .replace(LAZY_HEAD, LAZY_HEAD_NEW)
    .replace(`${CLASS_LINE_NEW}\n`, `${CLASS_LINE_NEW}\n${MEMBERS}`);
}

function leanStartBuildGradle(src) {
  if (src.includes(WORK_DEPENDENCY)) return src;
  return src.replace(/\n*$/, '\n') + GRADLE_BLOCK;
}

function withQariahLeanStart(config) {
  config = withAndroidManifest(config, cfg => {
    cfg.modResults = leanStartManifest(cfg.modResults);
    return cfg;
  });
  config = withMainApplication(config, cfg => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error(
        '[withQariahLeanStart] expects a Kotlin MainApplication.',
      );
    }
    cfg.modResults.contents = leanStartMainApplication(cfg.modResults.contents);
    return cfg;
  });
  return withAppBuildGradle(config, cfg => {
    cfg.modResults.contents = leanStartBuildGradle(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = createRunOncePlugin(
  withQariahLeanStart,
  'withQariahLeanStart',
  '1.0.0',
);
module.exports.leanStartManifest = leanStartManifest;
module.exports.leanStartMainApplication = leanStartMainApplication;
module.exports.leanStartBuildGradle = leanStartBuildGradle;
module.exports.REMOVED_INITIALIZERS = REMOVED_INITIALIZERS;
module.exports.REMOVED_PROVIDERS = REMOVED_PROVIDERS;
