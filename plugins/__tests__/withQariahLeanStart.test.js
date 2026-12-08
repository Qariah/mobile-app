/**
 * Unit tests for plugins/withQariahLeanStart.js: less main-thread work at each Android
 * process start (issue #1338). The committed native tree must match the plugin output.
 */

const fs = require('fs');
const path = require('path');
const {AndroidConfig} = require('expo/config-plugins');
const {
  leanStartManifest,
  leanStartMainApplication,
  leanStartBuildGradle,
  REMOVED_INITIALIZERS,
  REMOVED_PROVIDERS,
} = require('../withQariahLeanStart');

const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const MAIN_APP = read(
  'android/app/src/main/java/com/qariah/app/MainApplication.kt',
);
const TEMPLATE = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'MainApplication.sdk58.kt'),
  'utf8',
);
const BUILD_GRADLE = read('android/app/build.gradle');
const MANIFEST_PATH = path.join(
  ROOT,
  'android/app/src/main/AndroidManifest.xml',
);

const onCreateBody = src =>
  src.slice(
    src.indexOf('override fun onCreate()'),
    src.indexOf('override fun onConfigurationChanged'),
  );

describe('leanStartMainApplication', () => {
  it('turns the Expo SDK 58 template into the committed MainApplication', () => {
    expect(leanStartMainApplication(TEMPLATE)).toBe(MAIN_APP);
  });

  it('leaves the committed MainApplication unchanged', () => {
    expect(leanStartMainApplication(MAIN_APP)).toBe(MAIN_APP);
  });

  it('loads React Native once: in onCreate for a screen start, else in the host getter', () => {
    expect(MAIN_APP.match(/loadReactNative\(this\)/g)).toHaveLength(1);
    const body = onCreateBody(MAIN_APP);
    expect(body).toContain(
      'if (isStartForScreen()) loadReactNativeOnce() else preloadReactNativeLater()',
    );
    expect(body.indexOf('loadReactNativeOnce()')).toBeLessThan(
      body.indexOf('ApplicationLifecycleDispatcher.onApplicationCreate'),
    );
    const lazy = MAIN_APP.indexOf('by lazy {');
    const once = MAIN_APP.indexOf('loadReactNativeOnce()', lazy);
    const factory = MAIN_APP.indexOf(
      'ExpoReactHostFactory.getDefaultReactHost',
    );
    expect(lazy).toBeLessThan(once);
    expect(once).toBeLessThan(factory);
  });

  it('decides a screen start by the foreground importance of the process', () => {
    expect(MAIN_APP).toContain('ActivityManager.getMyMemoryState(state)');
    expect(MAIN_APP).toContain('RunningAppProcessInfo.IMPORTANCE_FOREGROUND');
    expect(MAIN_APP).toContain('synchronized(reactNativeLock)');
  });

  it('preloads React Native off the main thread after a start with no screen', () => {
    expect(MAIN_APP).toContain('"qariah-rn-preload"');
    expect(MAIN_APP).toContain('THREAD_PRIORITY_BACKGROUND');
    expect(MAIN_APP).toMatch(
      /Thread\.sleep\(3_000\)\s+loadReactNativeOnce\(\)/,
    );
  });

  it('keeps the Expo setup and the release level in onCreate', () => {
    expect(onCreateBody(MAIN_APP)).toContain(
      'ApplicationLifecycleDispatcher.onApplicationCreate(this)',
    );
    expect(onCreateBody(MAIN_APP)).toContain(
      'DefaultNewArchitectureEntryPoint.releaseLevel',
    );
  });

  it('makes MainApplication a WorkManager Configuration.Provider', () => {
    expect(MAIN_APP).toContain('androidx.work.Configuration.Provider {');
    expect(MAIN_APP).toContain(
      'override val workManagerConfiguration: androidx.work.Configuration',
    );
  });

  it('fails loudly when the template changes', () => {
    expect(() =>
      leanStartMainApplication(
        TEMPLATE.replace('    loadReactNative(this)\n', ''),
      ),
    ).toThrow(/anchors/);
  });
});

describe('leanStartBuildGradle', () => {
  it('leaves the committed build.gradle unchanged', () => {
    expect(leanStartBuildGradle(BUILD_GRADLE)).toBe(BUILD_GRADLE);
  });

  it('adds the WorkManager dependency once, at the end', () => {
    const stripped = BUILD_GRADLE.replace(
      /\n\/\/ @qariah-lean-start[^\n]*\n[^\n]*\n$/,
      '',
    );
    expect(stripped).not.toContain('androidx.work');
    const out = leanStartBuildGradle(stripped);
    expect(out).toBe(BUILD_GRADLE);
    expect(leanStartBuildGradle(out)).toBe(out);
  });
});

describe('leanStartManifest', () => {
  const load = () =>
    AndroidConfig.Manifest.readAndroidManifestAsync(MANIFEST_PATH);
  const providers = m => m.manifest.application[0].provider || [];
  const startup = m =>
    providers(m).find(
      p => p.$['android:name'] === 'androidx.startup.InitializationProvider',
    );

  it('the committed manifest already holds every entry (nothing to add)', async () => {
    const m = await load();
    const before = JSON.stringify(m);
    expect(JSON.stringify(leanStartManifest(m))).toBe(before);
  });

  it('removes the EmojiCompat and WorkManager initializers', async () => {
    const m = await load();
    const removed = startup(m)
      ['meta-data'].filter(x => x.$['tools:node'] === 'remove')
      .map(x => x.$['android:name']);
    expect(removed).toEqual(REMOVED_INITIALIZERS);
    expect(startup(m).$['tools:node']).toBe('merge');
  });

  it('removes the two Sentry providers that do nothing with auto-init off', async () => {
    const m = await load();
    for (const [name] of REMOVED_PROVIDERS) {
      const p = providers(m).find(x => x.$['android:name'] === name);
      expect(p?.$['tools:node']).toBe('remove');
    }
  });

  it('adds the entries to a manifest without them, once', async () => {
    const m = await load();
    const app = m.manifest.application[0];
    app.provider = [];
    const once = leanStartManifest(m);
    expect(providers(once)).toHaveLength(1 + REMOVED_PROVIDERS.length);
    const twice = leanStartManifest(JSON.parse(JSON.stringify(once)));
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });
});
