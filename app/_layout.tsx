// @ai-start
import i18n from '@/i18n';
import {uiFontFiles} from '@/i18n/fonts';
import {bootstrapDirection} from '@/i18n/language';
import {restartIfDirectionMismatched} from '@/i18n/restart';
import {appDirection, appLayoutDirection, isRTL} from '@/utils/rtl';
// @ai-end
import React, {
  useEffect,
  useState,
  useRef,
  useCallback,
  useMemo,
  useReducer, // @ai
} from 'react';
import {Stack, useRouter} from 'expo-router';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {useFonts} from 'expo-font';
// Qariah (ANR WS-C): hideAsync() also removes the Android boot overlay (utils/bootSplash.ts).
import * as SplashScreen from '@/utils/bootSplash';
import * as SystemUI from 'expo-system-ui';
import {usePlayerStore} from '@/services/player/store/playerStore';
import ErrorBoundary from '@/components/ErrorBoundary';
// @ai-start
import AppErrorScreen from '@/components/AppErrorScreen';
import {ROOT_COLORS} from '@/constants/rootColors';
// @ai-end
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {AppState, Platform, Appearance} from 'react-native';
import {runAfterInteractions} from '@/utils/afterInteractions';
// @ai Qariah (ANR WS-C): the hide also removes the Android boot overlay (utils/bootSplash.ts).
import {hideAsync as hideSplash} from '@/utils/bootSplash';
import {useTheme} from '@/hooks/useTheme';
// @ai-start
import {LocaleDirContext, ThemeProvider} from 'expo-router/react-navigation';
// @ai-end
import {PlayerHost} from '@/components/player/v2/PlayerHost';
import {PlayerModalStack} from '@/components/player/v2/PlayerModalStack'; // @ai TECH_DEBT #260
import {
  WhatsNewModal,
  WhatsNewModalRef,
} from '@/components/modals/WhatsNewOnboarding';
import {DevMenu} from '@/components/DevMenu';
import {SheetProvider} from 'react-native-actions-sheet';
import {recordTouch} from '@/utils/lastTouch'; // @ai
import {useResponsive} from '@/hooks/useResponsive'; // @ai
// @ai-start
import {AppKeyCommands} from '@/components/keyboard/AppKeyCommands';
import {keyCommandsSupported} from '@/services/keyboard/keyCommands';
// @ai-end
import '@/components/sheets/sheets'; // Register action sheets
import {
  configureReanimatedLogger,
  ReanimatedLogLevel,
} from 'react-native-reanimated';
import {bootApp} from '@/services/appBoot';
import {NetworkStatusMonitor} from '@/components/NetworkStatusMonitor';
import {PlaybackFailureNotice} from '@/components/PlaybackFailureNotice'; // @ai
import {useNetworkMonitor} from '@/hooks/useNetworkMonitor';
import {PostHogProvider, usePostHog} from 'posthog-react-native';
import {startWidgetSync} from '@/services/widgets/syncWidgets';
import {startContentWidgetSync} from '@/services/widgets/syncContentWidgets';
import {startConfiguredWidgetSync} from '@/services/widgets/syncConfiguredWidgets';
import {startLiveActivitySync} from '@/services/widgets/live-activity/syncLiveActivity';
import {analyticsService} from '@/services/analytics/AnalyticsService';
import {ExpoAudioProvider} from '@/services/audio';
import {useShareIntent} from 'expo-share-intent';
import {useUploadsStore} from '@/store/uploadsStore';
import {SheetManager} from 'react-native-actions-sheet';
import {showToast} from '@/utils/toastUtils';
import {mushafSessionStore} from '@/services/mushaf/MushafSessionStore';
import {sweepOrphanedDownloads} from '@/services/downloadService'; // @ai
// @ai-start
import {
  HomeHeldContext,
  PHASE_TIMERS,
  ReaderRestoreContext,
  holdsHome,
  holdsSplash,
  readerRestoreReducer,
  type ReaderRestorePhase,
} from '@/hooks/readerRestoreState';
// @ai-end
import {USE_GLASS} from '@/hooks/useGlassProps';
import Constants from 'expo-constants';
import * as Sentry from '@sentry/react-native';
// Qariah: the Qariah-only imports sit in this one block (TECH_DEBT #243).
import {AuthTelemetry} from '@/services/analytics/AuthTelemetry';
import {createQariahPostHogClient} from '@/services/analytics/qariahPostHogClient';
import {
  qariahSentryOptions,
  initQariahSentryScope,
} from '@/services/diagnostics/qariahSentryOptions';
import {whenColdStartDeepLinkKnown} from '@/services/diagnostics/deepLinkColdStartReplay';
import {markMushafRestoreHandled} from '@/services/mushafRestoreSignal';
import {isFeatureEnabled} from '@/config/featureFlags';
import {QariahRootEffects} from '@/components/QariahRootEffects';
import {bootMark} from '@/services/diagnostics/bootMarks'; // @ai Qariah
import {useSplashRevealWatchdog} from '@/hooks/useSplashRevealWatchdog';
import {AuthProvider} from '@/services/auth';
import {UserStateProvider} from '@/services/userState';
import {isOnboarded} from '@/services/onboarding/onboardingState';
import {usePhoneOrientation} from '@/hooks/usePhoneOrientation'; // @ai
import {ConfirmationDialogHost} from '@/components/native/ConfirmationDialogHost'; // @ai
import {readVersionInfo} from '@/utils/appVersion'; // @ai
import {
  readerRestoreAllowed,
  useLaunchSurvivalMark,
} from '@/services/mushaf/readerLaunchGuard'; // @ai Qariah (#301)

// Configure Reanimated logger
configureReanimatedLogger({
  level: ReanimatedLogLevel.warn,
  strict: false,
});

// Cache for expo-navigation-bar module (Android only)
let NavigationBarModule:
  | typeof import('expo-navigation-bar').NavigationBar
  | null = null;

// @ai Qariah (Lite step 1c): lab timing mark; the root module has loaded.
bootMark('root-module');

// Prevent the splash screen from auto-hiding
SplashScreen.preventAutoHideAsync().catch(() => {
  /* reloading the app might trigger some race conditions, ignore them */
});

// Set native root view background immediately (before any component renders)
// This prevents the white flash between splash screen and first frame
// QARIAHV2-C: the call rejects when the OS killed the Activity; that is benign.
// @ai-start
// On Android the call rejects with "The current activity is no longer
// available" when the OS destroyed the Activity. The color does not matter
// then, so drop the rejection instead of an unhandled promise error.
SystemUI.setBackgroundColorAsync(
  Appearance.getColorScheme() === 'dark'
    ? ROOT_COLORS.dark.background
    : ROOT_COLORS.light.background,
).catch(() => {
  /* the Activity is gone; nothing to color */
});
// @ai-end

const analyticsEnabled = process.env.EXPO_PUBLIC_ANALYTICS_ENABLED !== 'false';

// @ai Qariah (TECH_DEBT #287): the headless Android Auto root may have started Sentry first.
if (analyticsEnabled && !Sentry.getClient()) {
  // Explicit release + dist tagging. Android events were landing with no
  // release (`release: None`), so crashes/ANRs couldn't be tied to a build.
  // Derive both from the build-time version injected into
  // expoConfig.extra.version by scripts/generate-version.js — reliable on both
  // platforms, unlike Sentry's native auto-detection. `undefined` is a safe
  // no-op (Sentry falls back to auto-detect), so a missing manifest can't
  // regress the current behavior.
  const versionInfo = readVersionInfo(); // @ai
  const appId =
    Constants.expoConfig?.ios?.bundleIdentifier ??
    Constants.expoConfig?.android?.package;
  // Require appId too — without it the template literal would stringify
  // `undefined` into the release name (e.g. "undefined@2.2.1+935"). Falling
  // back to an undefined release is the safe no-op (Sentry auto-detects).
  const sentryRelease =
    versionInfo != null && appId != null
      ? `${appId}@${versionInfo.semanticVersion}+${versionInfo.buildNumber}`
      : undefined;
  const sentryDist =
    versionInfo?.buildNumber != null
      ? String(versionInfo.buildNumber)
      : undefined;

  Sentry.init({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN ?? '',
    tracesSampleRate: 0.2,
    enableAutoSessionTracking: true,
    release: sentryRelease,
    dist: sentryDist,
    // Qariah: the Qariah options win (services/diagnostics/qariahSentryOptions.ts).
    ...qariahSentryOptions(),
  });
  initQariahSentryScope();
}

// Qariah (ANR hotfix v2): create the PostHog client at module scope, before React mounts.
const posthogClient = createQariahPostHogClient(analyticsEnabled);

/** Connects PostHog SDK to our analytics service and tracks app lifecycle. */
function AnalyticsConnector(): null {
  const posthog = usePostHog();

  // Connect PostHog instance to analytics service
  useEffect(() => {
    if (posthog) {
      analyticsService.setPostHogInstance(posthog);
      analyticsService.trackAppOpenedOnMount(); // @ai
    }
  }, [posthog]);

  // Track app foreground/background transitions
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      analyticsService.handleAppStateChange(state),
    ); // @ai
    return () => subscription.remove();
  }, []);

  return null;
}

// How long a launch that has asked Android to relaunch it waits for the kill
// before it boots after all. ProcessPhoenix kills the old process from a
// process of its own, usually within a second or two.
const RELAUNCH_WAIT_MS = 5000;

// @ai-start
function RootLayout() {
  bootMark('root-render'); // @ai Qariah (Lite step 1c): lab timing mark.
  // Set while Android relaunches this process (below). Nothing boots in it
  // meanwhile (audio session, catalogue, databases, session restore), and the
  // splash stays up. If the kill has not come in time, the launch goes on.
  const relaunchingRef = useRef(false);
  // Start reloads after the root has mounted, when native reload listeners are
  // ready, rather than as a side effect of importing translation resources.
  useEffect(() => {
    bootstrapDirection();
    // @ai-start
    // Android: a launch whose native direction disagrees with its language
    // runs half mirrored, so restart once into the right one. This runs
    // before anything below has mounted. Not while audio is going: the car
    // or a widget may have started this process and be playing already.
    const {state} = usePlayerStore.getState().playback;
    const audioGoing =
      state === 'playing' || state === 'buffering' || state === 'loading';
    if (audioGoing || !restartIfDirectionMismatched()) return;
    relaunchingRef.current = true;
    const timer = setTimeout(() => {
      relaunchingRef.current = false;
      // Runs the boot effect below again, this time to the end.
      setBootAttempt(attempt => attempt + 1);
    }, RELAUNCH_WAIT_MS);
    return () => {
      clearTimeout(timer);
      relaunchingRef.current = false;
    };
    // @ai-end
  }, []);
  const [appIsReady, setAppIsReady] = useState(false);
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  // @ai-start
  // The restore of this launch (hooks/readerRestoreState.ts). It
  // reads the reader's flag once, before any route mounts: the reader writes
  // it. Each phase has at most one timer.
  const [restorePhase, dispatchRestore] = useReducer(
    readerRestoreReducer,
    null,
    (): ReaderRestorePhase =>
      // Qariah (#301): no restore after a launch that did not survive.
      readerRestoreAllowed(mushafSessionStore.getLastScreenWasMushaf(), () =>
        mushafSessionStore.setLastScreenWasMushaf(false),
      )
        ? 'pushing'
        : 'none',
  );
  useLaunchSurvivalMark(appIsReady && isPlayerReady); // Qariah (#301)
  useEffect(() => {
    const timer = PHASE_TIMERS[restorePhase];
    if (!timer) return;
    const id = setTimeout(() => dispatchRestore(timer.event), timer.ms);
    return () => clearTimeout(id);
  }, [restorePhase]);
  // @ai-end
  // @ai Qariah: 'unknown' until the onboarding flag is read; 'redirected' after the onboarding redirect.
  const [onboarding, setOnboarding] = useState<
    'unknown' | 'done' | 'redirected'
  >('unknown');
  const [setupError, setSetupError] = useState<Error | null>(null);
  const router = useRouter();
  const initializationRef = useRef(false);
  // @ai Qariah: the onboarding flag, read during the boot (see prepare()).
  const onboardedReadRef = useRef<Promise<boolean> | null>(null);
  const whatsNewModalRef = useRef<WhatsNewModalRef>(null);
  const {theme, isDarkMode} = useTheme();
  const {isTablet} = useResponsive(); // @ai
  useNetworkMonitor();

  // Build React Navigation theme so card/background colors match during transitions
  const navigationTheme = useMemo(
    () => ({
      dark: isDarkMode,
      colors: {
        primary: theme.colors.text,
        background: theme.colors.background,
        card: theme.colors.background,
        text: theme.colors.text,
        border: theme.colors.border,
        notification: theme.colors.error,
      },
      fonts: {
        regular: {fontFamily: 'Manrope-Regular', fontWeight: '400' as const},
        medium: {fontFamily: 'Manrope-Medium', fontWeight: '500' as const},
        bold: {fontFamily: 'Manrope-Bold', fontWeight: '700' as const},
        heavy: {fontFamily: 'Manrope-ExtraBold', fontWeight: '800' as const},
      },
    }),
    [isDarkMode, theme.colors],
  );

  // Critical fonts — block splash screen on these only
  const [fontsLoaded, fontError] = useFonts({
    ...uiFontFiles,
    SurahNames: require('@/assets/fonts/surah_names.ttf'),
    SurahNames2: require('@/assets/fonts/surah_names_2.ttf'),
  });

  // Handle share intents from other apps
  const {hasShareIntent, shareIntent, resetShareIntent} = useShareIntent({
    debug: __DEV__,
    resetOnBackground: true,
    // Qariah (#2088): with uploads off, no screen lists an imported file, so
    // a share that still arrives is ignored and the launch goes on as usual.
    disabled: !isFeatureEnabled('userUploads'),
  });

  // Phones are portrait (mushaf.tsx allows landscape there); iPads turn
  // freely. @ai
  usePhoneOrientation('portrait'); // @ai

  // Start after init so the first snapshot sees the restored session and
  // stores instead of overwriting the widgets with an empty state.
  useEffect(() => {
    if (!appIsReady) return;
    const stopLiveActivity = startLiveActivitySync();
    const stopSnapshot = startWidgetSync();
    const stopConfigured = startConfiguredWidgetSync();
    const stopContent = startContentWidgetSync();
    return () => {
      stopSnapshot();
      stopConfigured();
      stopContent();
      stopLiveActivity();
    };
  }, [appIsReady]);

  // @ai Qariah: no tajweed load at boot. It held the JS thread for 3.4 s on a
  // Samsung A10s, for a setting that is off by default (and React Native 0.86
  // runs runAfterInteractions at once). hooks/useTajweedOnDemand.ts loads it
  // after the splash when the reader has tajweed on. The Mushaf load starts
  // in services/qariahBoot.ts (qariahAfterAudioReady).
  // @ai-start
  // iOS: free the files of downloads that a killed launch left behind (see
  // downloadService). A download that starts sooner waits for this sweep.
  useEffect(() => {
    SplashScreen.whenSplashHidden().then(() => sweepOrphanedDownloads());
  }, []);
  // @ai-end

  // @ai-start
  // "Try again" on the setup error screen. bootApp() starts over after a
  // failure, so running the effect below once more is a full retry.
  const [bootAttempt, setBootAttempt] = useState(0);
  const retryBoot = useCallback(() => {
    setSetupError(null);
    usePlayerStore.getState().setError('system', null);
    setBootAttempt(attempt => attempt + 1);
  }, []);
  // @ai-end

  // Initialize app with expo-audio
  useEffect(() => {
    if (initializationRef.current) {
      return;
    }
    // This process is being relaunched (see the direction check above).
    if (relaunchingRef.current) return;

    async function prepare() {
      // @ai Qariah (Pass B): bootApp() runs the Qariah boot steps through services/qariahBoot.ts.
      try {
        // @ai Qariah (singlePassReveal; every phone since 2026-10-29, see
        // planning/lite-mode-design.md section 11): read the onboarding flag
        // during the boot, so the first render of the tree can already hide
        // the splash. The onboarding effect below takes the same read.
        const onboardedRead = isOnboarded();
        onboardedReadRef.current = onboardedRead;
        await bootApp();
        const onboardedAtBoot = (await onboardedRead) === true; // @ai Qariah

        // Mark app as ready
        if (onboardedAtBoot) setOnboarding('done'); // @ai Qariah
        setIsPlayerReady(true);
        setAppIsReady(true);
        initializationRef.current = true;
        if (__DEV__) console.log('[App] Initialization complete');
      } catch (error) {
        console.error('[App] Preparation error:', error);

        setSetupError(
          error instanceof Error ? error : new Error('Setup failed'),
        );
        usePlayerStore
          .getState()
          .setError(
            'system',
            error instanceof Error ? error : new Error('Setup failed'),
          );

        setIsPlayerReady(false);
        setAppIsReady(false);
        initializationRef.current = false;
      }
    }

    prepare();
  }, [bootAttempt]); // @ai

  // Set native root view background + configure Android navigation bar to match theme
  useEffect(() => {
    // @ai-start
    // The Activity can be gone (see the module-scope call above).
    SystemUI.setBackgroundColorAsync(theme.colors.background).catch(() => {
      /* the Activity is gone; nothing to color */
    });
    // @ai-end

    // Edge-to-edge: the app draws behind the navigation bar, so only the
    // button style follows the theme.
    async function setupNavigationBar() {
      if (Platform.OS === 'android') {
        try {
          if (!NavigationBarModule) {
            NavigationBarModule = (await import('expo-navigation-bar'))
              .NavigationBar;
          }
          NavigationBarModule?.setStyle(isDarkMode ? 'dark' : 'light');
        } catch (error) {
          if (__DEV__)
            console.warn(
              '[NavBar Debug] Failed to configure navigation bar:',
              error,
            );
        }
      }
    }

    setupNavigationBar();
  }, [theme.colors.background, isDarkMode]);

  // Handle share intent (uploads from other apps)
  // @ai-start
  // One import per share. This effect re-runs on every render while a share
  // is pending (resetShareIntent is a new function each render, and iOS
  // re-sends the share when the app becomes active), and each run started
  // another import of the same file: two uploads and two toasts.
  const shareImportRunningRef = useRef(false);
  // @ai-end
  useEffect(() => {
    if (!hasShareIntent || !appIsReady || !isPlayerReady) return;
    // @ai-start
    if (shareImportRunningRef.current) return;
    shareImportRunningRef.current = true;
    // @ai-end

    const handleShareIntent = async () => {
      try {
        const files = shareIntent.files;
        if (!files || files.length === 0) {
          resetShareIntent();
          await hideSplash();
          return;
        }

        const audioFiles = files.filter(f => f.mimeType?.startsWith('audio/'));

        if (audioFiles.length === 0) {
          resetShareIntent();
          await hideSplash();
          return;
        }

        const {importFile, importFiles} = useUploadsStore.getState();

        if (audioFiles.length === 1) {
          const file = audioFiles[0];
          const recitation = await importFile(
            file.path,
            file.fileName || i18n.t('app.sharedAudio'),
          );
          resetShareIntent();
          await hideSplash();
          showToast(i18n.t('app.fileImported'));
          SheetManager.show('organize-recitation', {
            payload: {recitation},
          });
        } else {
          const mapped = audioFiles.map(f => ({
            uri: f.path,
            name: f.fileName || i18n.t('app.sharedAudio'),
          }));
          await importFiles(mapped);
          resetShareIntent();
          await hideSplash();
          showToast(i18n.t('app.filesImported', {count: audioFiles.length}));
          // With the anchor, a Collection tab not opened yet (phone tabs are
          // lazy) gets its home under Uploads. Without it Uploads was the
          // first screen of that stack and showed no back arrow.
          router.push('/collection/uploads', {withAnchor: true});
        }
      } catch (error) {
        console.error('[ShareIntent] Import failed:', error);
        resetShareIntent();
        await hideSplash();
      } finally {
        shareImportRunningRef.current = false; // @ai
      }
    };

    handleShareIntent();
  }, [
    hasShareIntent,
    appIsReady,
    isPlayerReady,
    shareIntent,
    resetShareIntent,
  ]);

  // @ai-start Qariah: the first-launch onboarding redirect wins over the
  // restore (DIVERGENCE_LEDGER: AuthProvider injection + onboarding redirect).
  // The splash waits until the onboarding screen has mounted.
  useEffect(() => {
    if (!appIsReady || !isPlayerReady || hasShareIntent) return;
    if (onboarding !== 'unknown') return;
    let cancelled = false;
    (async () => {
      // Only the first run reuses the boot's read. The effect runs again when
      // a share intent ends, and the user can have finished onboarding by then.
      const bootRead = onboardedReadRef.current;
      onboardedReadRef.current = null;
      const onboarded = await (bootRead ?? isOnboarded());
      if (cancelled) return;
      if (onboarded) {
        setOnboarding('done');
        return;
      }
      dispatchRestore('linkOpened'); // no reader over the onboarding
      // #1393: iOS keeps the MMKV App Group data over a reinstall.
      mushafSessionStore.skipReaderRestore();
      router.replace('/onboarding');
      runAfterInteractions(() => {
        if (!cancelled) setOnboarding('redirected');
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [appIsReady, isPlayerReady, hasShareIntent, onboarding, router]);
  // @ai-end

  // Restore mushaf screen if it was open when the app was killed.
  // MMKV reads are synchronous — no hydration wait needed.
  useEffect(() => {
    if (!appIsReady || !isPlayerReady || hasShareIntent) return;
    if (restorePhase !== 'pushing') return; // @ai
    if (onboarding !== 'done') return; // @ai Qariah: the onboarding wins

    let cancelled = false;
    // A launch from a deep link (widget tap, notification) already routed
    // to its target; pushing the mushaf on top would hide it.
    // @ai Qariah (#105): whenColdStartDeepLinkKnown() is true only for a
    // navigational link, so an OAuth or share redirect still restores.
    whenColdStartDeepLinkKnown().then(hasColdStartDeepLink => {
      if (cancelled) return;
      // @ai-start
      if (hasColdStartDeepLink) {
        dispatchRestore('linkOpened');
        mushafSessionStore.skipReaderRestore(); // #1393
        return;
      }
      // @ai-end
      const lastReadPage = mushafSessionStore.getLastReadPage();
      router.push({
        pathname: '/mushaf',
        // @ai Qariah: restored:'1' tags a hang here as the "won't open" variant for the content-stall watchdog.
        params: lastReadPage
          ? {page: String(lastReadPage), restored: '1'}
          : {restored: '1'},
      });
      dispatchRestore('pushed'); // @ai
    });
    return () => {
      cancelled = true;
    };
  }, [appIsReady, isPlayerReady, hasShareIntent, restorePhase, onboarding]);

  // @ai-start
  // Qariah: the onboarding check and the restore have settled (read by the
  // splash watchdog, and by a cold-start notification tap).
  const mushafRestoreHandled =
    onboarding !== 'unknown' && !holdsSplash(restorePhase);
  // Qariah: splash TTI watchdog + the #53 force-reveal (useSplashRevealWatchdog).
  const {forceReveal, recordSplashHidden} = useSplashRevealWatchdog({
    appIsReady,
    fontsLoaded,
    isPlayerReady,
    mushafRestoreHandled,
    hasShareIntent,
  });
  // @ai-end

  // @ai-start
  // The one hide of the splash: the boot, the fonts and a share have ended,
  // and the restore lets it go (at the reader's first content or at the
  // deadline). The report comes from a layout effect, so React runs this
  // render and this effect in the same task as the commit of the content.
  const splashCanHide =
    (appIsReady &&
      fontsLoaded &&
      isPlayerReady &&
      !hasShareIntent &&
      onboarding !== 'unknown' && // @ai Qariah
      !holdsSplash(restorePhase)) ||
    forceReveal; // @ai Qariah (#53)
  const recordSplashHiddenRef = useRef(recordSplashHidden); // @ai Qariah
  recordSplashHiddenRef.current = recordSplashHidden; // @ai Qariah
  useEffect(() => {
    if (!splashCanHide) return;
    hideSplash()
      .then(() => recordSplashHiddenRef.current()) // @ai Qariah: REPORT-ONLY TTI (§3)
      .catch(() => undefined);
  }, [splashCanHide]);
  // @ai-end

  // Qariah: a cold-start notification tap waits for the restore.
  useEffect(() => {
    if (mushafRestoreHandled) markMushafRestoreHandled();
  }, [mushafRestoreHandled]);

  if (fontError) {
    hideSplash();
    return <AppErrorScreen message={i18n.t('app.fontError')} />; // @ai
  }

  if (setupError) {
    hideSplash();
    // @ai-start
    return (
      <AppErrorScreen
        message={i18n.t('app.initError', {message: setupError.message})}
        onRetry={retryBoot}
      />
    );
    // @ai-end
  }

  // Qariah (#53): forceReveal bypasses this guard too, or the splash hides onto a blank window.
  if (!forceReveal && (!fontsLoaded || !isPlayerReady || !appIsReady)) {
    return null;
  }
  bootMark('tree-render'); // @ai Qariah (Lite step 1c): lab timing mark.

  return (
    <ErrorBoundary>
      <PostHogProvider
        client={posthogClient}
        autocapture={{
          captureScreens: true,
        }}>
        <QariahRootEffects>
          <AnalyticsConnector />
        </QariahRootEffects>
        <AuthProvider>
          {/* Observes AuthContext to emit the sign-in funnel; renders null. */}
          <AuthTelemetry />
          <LocaleDirContext.Provider value={appDirection}>
            <ThemeProvider value={navigationTheme}>
              <SafeAreaProvider>
                <ExpoAudioProvider>
                  <GestureHandlerRootView
                    style={[
                      {flex: 1, backgroundColor: theme.colors.background},
                      appLayoutDirection,
                    ]}
                    // @ts-ignore - RN supports this on iOS to override system theme for native UI (keyboard, menus, alerts)
                    overrideUserInterfaceStyle={isDarkMode ? 'dark' : 'light'}
                    onTouchStart={recordTouch} // @ai
                  >
                    {/* Keep UserStateProvider inside GestureHandlerRootView: V1RestoreModal uses gorhom. */}
                    <UserStateProvider>
                      <NetworkStatusMonitor />
                      <PlaybackFailureNotice />
                      <ConfirmationDialogHost /* @ai: iPad confirmations */ />
                      <SheetProvider>
                        {/* @ai-start */}
                        <ReaderRestoreContext.Provider value={dispatchRestore}>
                          <HomeHeldContext.Provider
                            value={holdsHome(restorePhase)}>
                            {/* @ai-end */}
                            {/* @ai TECH_DEBT #260: the Stack, hidden from Android screen readers while the full player is open */}
                            <PlayerModalStack
                              screenOptions={{
                                headerShown: false,
                                contentStyle: {
                                  direction: appDirection,
                                  paddingTop: 0,
                                  backgroundColor: theme.colors.background,
                                },
                                animation: 'fade',
                              }}>
                              <Stack.Screen
                                name="(tabs)"
                                options={{headerShown: false}}
                              />
                              <Stack.Screen
                                name="adhkar-playing"
                                options={{
                                  headerShown: false,
                                  animation: 'none',
                                }}
                              />
                              <Stack.Screen
                                name="mushaf"
                                options={{
                                  headerShown: USE_GLASS,
                                  headerTransparent: true,
                                  headerStyle: {backgroundColor: 'transparent'},
                                  headerShadowVisible: false,
                                  headerTitle: '',
                                  headerTitleAlign: 'center',
                                  headerBackButtonDisplayMode: 'minimal',
                                  // @ai-start
                                  // iOS mirrors the push by itself in a
                                  // right-to-left app, so asking for
                                  // slide_from_left there mirrored it twice:
                                  // the Mushaf came in from the right, as in
                                  // English. Android has no mirrored variant.
                                  animation:
                                    isRTL && Platform.OS === 'android'
                                      ? 'slide_from_left'
                                      : 'slide_from_right',
                                  // @ai-end
                                  fullScreenGestureEnabled: false,
                                }}
                              />
                              {/* @ai-start */}
                              <Stack.Screen
                                name="translations"
                                options={
                                  isTablet
                                    ? {
                                        // iPad: a centered card over the reader
                                        // (TabletDialog), not a full page.
                                        presentation: 'transparentModal',
                                        animation: 'fade',
                                        headerShown: false,
                                        contentStyle: {
                                          direction: appDirection,
                                          backgroundColor: 'transparent',
                                        },
                                      }
                                    : {
                                        title: i18n.t(
                                          'home:translations.title',
                                        ),
                                        headerShown: true,
                                        headerTintColor: theme.colors.text,
                                        ...(USE_GLASS
                                          ? {
                                              headerTransparent: true,
                                              headerStyle: {
                                                backgroundColor: 'transparent',
                                              },
                                            }
                                          : {
                                              headerStyle: {
                                                backgroundColor:
                                                  theme.colors.background,
                                              },
                                            }),
                                        headerShadowVisible: false,
                                        headerBackButtonDisplayMode: 'minimal',
                                      }
                                }
                              />
                              {/* @ai-end */}
                            </PlayerModalStack>
                            {/* @ai-start */}
                          </HomeHeldContext.Provider>
                        </ReaderRestoreContext.Provider>
                        {/* @ai-end */}
                        <PlayerHost />
                        {keyCommandsSupported() && <AppKeyCommands />}
                        <WhatsNewModal ref={whatsNewModalRef} />
                        <DevMenu whatsNewModalRef={whatsNewModalRef} />
                      </SheetProvider>
                    </UserStateProvider>
                  </GestureHandlerRootView>
                </ExpoAudioProvider>
              </SafeAreaProvider>
            </ThemeProvider>
          </LocaleDirContext.Provider>
        </AuthProvider>
      </PostHogProvider>
    </ErrorBoundary>
  );
}
// @ai-end

// A deep link (widget, Live Activity, App Link) that opens a screen in this
// stack lands on top of its first screen, so back always has a target.
export const unstable_settings = {initialRouteName: '(tabs)'};

export default Sentry.wrap(RootLayout);
