// @ai-generated
/**
 * RFC-023 step 5: the root layout (app/_layout.tsx) with its restore state. It
 * pushes the reader once, hides the splash once (at the reader's first content
 * or at the deadline), and keeps today's conditions: a deep link does not
 * restore, and a share intent holds the push until it ends. The timing rules
 * themselves are in hooks/__tests__/readerRestoreState.test.ts.
 *
 * The cases F1a, F1b, F2 and F2b come from the review of the step 5 PR: before
 * the state moved into the layout, the splash was hidden twice, and the safety
 * limit started at the launch, so a slow boot or a long share import ended the
 * restore before the push. Lives outside app/ because every file there is
 * bundled as a route.
 */
import React, {act} from 'react';
import {Linking} from 'react-native';
import TestRenderer from 'react-test-renderer';

const mockRouter = {push: jest.fn(), replace: jest.fn()};
const mockSession = {
  lastScreenWasMushaf: false,
  lastReadPage: null as null | number,
};
const mockOnboarding = {done: true};
const mockSplash = {hideAsync: jest.fn(() => Promise.resolve(true))};
const mockShare = {
  hasShareIntent: false,
  shareIntent: {files: [] as unknown[]},
  resetShareIntent: jest.fn(),
};
const mockFonts = {loaded: true};

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: () => Promise.resolve(true),
  hideAsync: () => mockSplash.hideAsync(),
}));
jest.mock('@/services/mushaf/MushafSessionStore', () => ({
  mushafSessionStore: {
    getLastScreenWasMushaf: () => mockSession.lastScreenWasMushaf,
    setLastScreenWasMushaf: (v: boolean) => {
      mockSession.lastScreenWasMushaf = v;
    },
    // @ai Qariah (#1393): no reader is open in these tests.
    skipReaderRestore: () => {
      mockSession.lastScreenWasMushaf = false;
    },
    getLastReadPage: () => mockSession.lastReadPage,
  },
}));
// @ai Qariah (#301): the launch guard keeps its mark in the 'analytics' MMKV
// store. The store outlives a launch, as on a device.
const mockGuardStore = new Map<string, unknown>();
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    getBoolean: (k: string) => mockGuardStore.get(k) as boolean | undefined,
    set: (k: string, v: unknown) => mockGuardStore.set(k, v),
    remove: (k: string) => mockGuardStore.delete(k),
  }),
}));
// The routes read the restore of the launch from two contexts. This stand-in
// for the Stack reads them, as the home route and the reader do.
const mockRoutes = {
  homeHeld: false,
  report: (() => undefined) as (event: 'content' | 'closed') => void,
};
jest.mock('expo-router', () => {
  const {useContext} = jest.requireActual<typeof import('react')>('react');
  const restore = jest.requireActual<
    typeof import('@/hooks/readerRestoreState')
  >('@/hooks/readerRestoreState');
  function Stack() {
    mockRoutes.homeHeld = useContext(restore.HomeHeldContext);
    mockRoutes.report = useContext(restore.ReaderRestoreContext);
    return null;
  }
  Stack.Screen = function Screen() {
    return null;
  };
  return {Stack, useRouter: () => mockRouter};
});
// As the library does: with `disabled`, a pending share never reaches the app.
jest.mock('expo-share-intent', () => ({
  useShareIntent: (options: {disabled?: boolean}) =>
    options.disabled
      ? {...mockShare, hasShareIntent: false, shareIntent: {files: null}}
      : mockShare,
}));
// Qariah ships `userUploads` off (#2088). The share cases turn it on.
const mockUploads = {on: false};
jest.mock('@/config/featureFlags', () => {
  const actual = jest.requireActual<typeof import('@/config/featureFlags')>(
    '@/config/featureFlags',
  );
  return {
    ...actual,
    isFeatureEnabled: (flag: Parameters<typeof actual.isFeatureEnabled>[0]) =>
      flag === 'userUploads' ? mockUploads.on : actual.isFeatureEnabled(flag),
  };
});
jest.mock('expo-font', () => ({
  useFonts: () => [mockFonts.loaded, null],
}));
// A controllable boot: ms 0 ends at once, otherwise after ms of fake time.
const mockBoot = {ms: 0};
jest.mock('@/services/appBoot', () => ({
  bootApp: () =>
    mockBoot.ms === 0
      ? Promise.resolve()
      : new Promise<void>(resolve => setTimeout(resolve, mockBoot.ms)),
}));

// The rest of the root's imports: what the launch does not exercise here.
function mockChildren({children}: {children?: React.ReactNode}) {
  return children ?? null;
}
jest.mock('@/i18n', () => ({
  __esModule: true,
  default: {t: (key: string) => key},
}));
jest.mock('@/i18n/fonts', () => ({uiFontFiles: {}}));
jest.mock('@/i18n/language', () => ({bootstrapDirection: () => undefined}));
jest.mock('@/i18n/restart', () => ({
  restartIfDirectionMismatched: () => false,
}));
jest.mock('@/utils/rtl', () => ({
  appDirection: 'ltr',
  appLayoutDirection: {},
  isRTL: false,
}));
jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: mockChildren,
}));
jest.mock('expo-system-ui', () => ({
  setBackgroundColorAsync: () => Promise.resolve(),
}));
// Nothing plays at launch: the root reads this before its direction check.
jest.mock('@/services/player/store/playerStore', () => ({
  usePlayerStore: {
    getState: () => ({setError: () => undefined, playback: {state: 'none'}}),
  },
}));
jest.mock('@/components/ErrorBoundary', () => ({
  __esModule: true,
  default: mockChildren,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: mockChildren,
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: {
      colors: {
        text: '#111',
        background: '#fff',
        border: '#ccc',
        error: '#f00',
      },
    },
    isDarkMode: false,
  }),
}));
jest.mock('expo-router/react-navigation', () => {
  const ReactActual = jest.requireActual('react');
  return {
    LocaleDirContext: ReactActual.createContext('ltr'),
    ThemeProvider: mockChildren,
  };
});
jest.mock('@/components/player/v2/PlayerHost', () => ({
  PlayerHost: () => null,
}));
jest.mock('@/components/modals/WhatsNewOnboarding', () => ({
  WhatsNewModal: () => null,
}));
jest.mock('@/components/DevMenu', () => ({DevMenu: () => null}));
jest.mock('react-native-actions-sheet', () => ({
  SheetProvider: mockChildren,
  SheetManager: {show: jest.fn()},
}));
jest.mock('@/utils/lastTouch', () => ({recordTouch: () => undefined}));
jest.mock('@/hooks/useResponsive', () => ({
  useResponsive: () => ({isTablet: false}),
}));
jest.mock('@/components/keyboard/AppKeyCommands', () => ({
  AppKeyCommands: () => null,
}));
jest.mock('@/services/keyboard/keyCommands', () => ({
  keyCommandsSupported: () => false,
}));
jest.mock('@/components/sheets/sheets', () => ({}));
jest.mock('react-native-reanimated', () => ({
  configureReanimatedLogger: () => undefined,
  ReanimatedLogLevel: {warn: 1},
}));
jest.mock('@/utils/tajweedLoader', () => ({
  preloadTajweedData: () => undefined,
}));
jest.mock('@/components/NetworkStatusMonitor', () => ({
  NetworkStatusMonitor: () => null,
}));
jest.mock('@/hooks/useNetworkMonitor', () => ({
  useNetworkMonitor: () => undefined,
}));
jest.mock('posthog-react-native', () => ({
  PostHogProvider: mockChildren,
  usePostHog: () => null,
}));
jest.mock('@/services/widgets/syncWidgets', () => ({
  startWidgetSync: () => () => undefined,
}));
jest.mock('@/services/widgets/syncContentWidgets', () => ({
  startContentWidgetSync: () => () => undefined,
}));
jest.mock('@/services/widgets/syncConfiguredWidgets', () => ({
  startConfiguredWidgetSync: () => () => undefined,
}));
jest.mock('@/services/widgets/live-activity/syncLiveActivity', () => ({
  startLiveActivitySync: () => () => undefined,
}));
jest.mock('@/services/analytics/AnalyticsService', () => ({
  analyticsService: {
    setPostHogInstance: () => undefined,
    trackAppOpened: () => undefined,
    trackAppBackgrounded: () => undefined,
  },
}));
jest.mock('@/services/audio', () => ({ExpoAudioProvider: mockChildren}));
// The import of a shared file does not end, so the share holds the splash.
// An import of several files ends at once.
const mockImport = {
  importFile: jest.fn(() => new Promise(() => undefined)),
  importFiles: jest.fn(() => Promise.resolve([])),
};
jest.mock('@/store/uploadsStore', () => ({
  useUploadsStore: {
    getState: () => ({
      importFile: mockImport.importFile,
      importFiles: mockImport.importFiles,
    }),
  },
}));
jest.mock('@/utils/toastUtils', () => ({showToast: () => undefined}));
jest.mock('@/services/mushaf/MushafPreloadService', () => ({
  mushafPreloadService: {startIfIdle: () => undefined},
}));
jest.mock('@/hooks/useGlassProps', () => ({USE_GLASS: false}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {expoConfig: {}},
}));
jest.mock('@sentry/react-native', () => ({
  init: () => undefined,
  wrap: (component: unknown) => component,
  getClient: () => undefined, // @ai Qariah (TECH_DEBT #287)
}));
jest.mock('@/hooks/usePhoneOrientation', () => ({
  usePhoneOrientation: () => undefined,
}));
jest.mock('@/components/native/ConfirmationDialogHost', () => ({
  ConfirmationDialogHost: () => null,
}));

// @ai-start Qariah: the Qariah pieces of the root (Sentry options, PostHog
// client, the boot splash seam, onboarding, auth, user state, the player
// modal stack, the splash watchdog). Onboarding is done, so the restore runs.
jest.mock('@/services/diagnostics/qariahSentryOptions', () => ({
  qariahSentryOptions: () => ({}),
  initQariahSentryScope: () => undefined,
}));
jest.mock('@/services/analytics/qariahPostHogClient', () => ({
  createQariahPostHogClient: () => null,
}));
jest.mock('@/services/analytics/AuthTelemetry', () => ({
  AuthTelemetry: () => null,
}));
jest.mock('@/components/QariahRootEffects', () => ({
  QariahRootEffects: mockChildren,
}));
jest.mock('@/services/auth', () => ({AuthProvider: mockChildren}));
jest.mock('@/services/userState', () => ({UserStateProvider: mockChildren}));
jest.mock('@/services/onboarding/onboardingState', () => ({
  isOnboarded: () => Promise.resolve(mockOnboarding.done),
}));
jest.mock('@/services/diagnostics/bootMarks', () => ({
  bootMark: () => undefined,
}));
jest.mock('@/modules/qariah-boot-splash', () => ({
  dismissBootOverlay: () => undefined,
}));
jest.mock('@/services/mushafRestoreSignal', () => ({
  markMushafRestoreHandled: () => undefined,
}));
jest.mock('@/hooks/useSplashRevealWatchdog', () => ({
  useSplashRevealWatchdog: () => ({
    forceReveal: false,
    recordSplashHidden: () => undefined,
  }),
}));
jest.mock('@/utils/appVersion', () => ({readVersionInfo: () => null}));
jest.mock('@/components/AppErrorScreen', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/utils/afterInteractions', () => ({
  runAfterInteractions: (task: () => void) => task(),
}));
// Qariah's #105 check: true for a navigational link (here: any initial URL).
jest.mock('@/services/diagnostics/deepLinkColdStartReplay', () => ({
  whenColdStartDeepLinkKnown: () =>
    require('react-native')
      .Linking.getInitialURL()
      .then(
        (url: string | null) => url != null,
        () => false,
      ),
}));
// TECH_DEBT #260: the Stack sits in PlayerModalStack.
jest.mock('@/components/player/v2/PlayerModalStack', () => ({
  PlayerModalStack: (props: object) => require('expo-router').Stack(props),
}));
// @ai-end

import RootLayout from '@/app/_layout';
import {
  LAUNCH_SURVIVAL_MS,
  __resetReaderLaunchGuardForTests,
} from '@/services/mushaf/readerLaunchGuard';
import {
  HOME_AFTER_SHOWN_MS,
  RESTORE_SAFETY_LIMIT_MS,
  SPLASH_DEADLINE_MS,
} from '@/hooks/readerRestoreState';

declare const global: {IS_REACT_ACT_ENVIRONMENT?: boolean};
global.IS_REACT_ACT_ENVIRONMENT = true;

let renderer: TestRenderer.ReactTestRenderer | null = null;
let linkingSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;
let logSpy: jest.SpyInstance;

/** The reader's report, as app/mushaf.tsx sends it. */
function noteReaderFirstContent(): void {
  mockRoutes.report('content');
}

/** Lets the boot and the read of the initial URL end. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function launch(): Promise<void> {
  act(() => {
    renderer = TestRenderer.create(<RootLayout />);
  });
  await settle();
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
}

/** The app was killed with the reader open. */
function lastScreenWasReader(page: number | null = 42): void {
  mockSession.lastScreenWasMushaf = true;
  mockSession.lastReadPage = page;
}

/** A new process: the guard forgets its answer, the stores stay. */
function relaunchProcess(): void {
  act(() => renderer?.unmount());
  renderer = null;
  __resetReaderLaunchGuardForTests();
}

beforeEach(() => {
  jest.useFakeTimers();
  mockGuardStore.clear(); // @ai Qariah (#301)
  __resetReaderLaunchGuardForTests(); // @ai Qariah (#301)
  mockBoot.ms = 0;
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  mockOnboarding.done = true;
  mockSplash.hideAsync.mockClear();
  mockSession.lastScreenWasMushaf = false;
  mockSession.lastReadPage = null;
  mockUploads.on = false;
  mockImport.importFile.mockClear();
  mockImport.importFiles.mockClear();
  mockShare.hasShareIntent = false;
  mockShare.shareIntent.files = [];
  mockFonts.loaded = true;
  mockRoutes.homeHeld = false;
  linkingSpy = jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  // react-test-renderer prints a deprecation notice under React 19.
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  jest.clearAllTimers();
  jest.useRealTimers();
  linkingSpy.mockRestore();
  errorSpy.mockRestore();
  logSpy.mockRestore();
});

describe('a launch with no restore', () => {
  it('never waits, pushes nothing, and hides the splash once', async () => {
    await launch();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockRoutes.homeHeld).toBe(false);
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
  });
});

describe('a launch from a deep link', () => {
  it('does not restore, and nothing waits', async () => {
    lastScreenWasReader();
    linkingSpy.mockResolvedValue('bayaan://quran/2/255');
    await launch();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockRoutes.homeHeld).toBe(false);
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
  });

  // @ai Qariah (#1393): else the next launch with no link opens the reader.
  it('clears the flag for the next launch', async () => {
    lastScreenWasReader();
    linkingSpy.mockResolvedValue('bayaan://quran/2/255');
    await launch();
    expect(mockSession.lastScreenWasMushaf).toBe(false);
  });

  it('restores when the read of the initial URL fails, as it did before', async () => {
    lastScreenWasReader();
    linkingSpy.mockRejectedValue(new Error('no link'));
    await launch();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });
});

// @ai Qariah (#1393): the onboarding launch does not restore the reader, and
// it clears the flag, so the launch after the onboarding does not either.
describe('a launch that shows the onboarding', () => {
  it('does not restore, and clears the flag for the next launch', async () => {
    lastScreenWasReader(1);
    mockOnboarding.done = false;
    await launch();
    expect(mockRouter.replace).toHaveBeenCalledWith('/onboarding');
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockSession.lastScreenWasMushaf).toBe(false);
  });
});

// @ai-start Qariah (#301, #1187): the reader launch-death loop.
describe('a launch after a launch that did not survive', () => {
  it('opens home, not the reader, and clears the flag', async () => {
    lastScreenWasReader(42);
    await launch();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    // The process dies with the reader open, before a stable point.
    relaunchProcess();
    mockRouter.push.mockClear();
    await launch();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockRoutes.homeHeld).toBe(false);
    expect(mockSession.lastScreenWasMushaf).toBe(false);
  });

  it('restores as before when the previous launch survived', async () => {
    lastScreenWasReader(42);
    await launch();
    await advance(LAUNCH_SURVIVAL_MS);
    relaunchProcess();
    mockRouter.push.mockClear();
    await launch();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockSession.lastScreenWasMushaf).toBe(true);
  });
});
// @ai-end

describe('a launch that restores the reader', () => {
  it('pushes the reader once, at the last read page', async () => {
    lastScreenWasReader(42);
    await launch();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/mushaf',
      params: {page: '42', restored: '1'}, // @ai Qariah: the watchdog tag
    });
    expect(mockRoutes.homeHeld).toBe(true);
  });

  it('pushes with no page when none was saved', async () => {
    lastScreenWasReader(null);
    await launch();
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/mushaf',
      params: {restored: '1'}, // @ai Qariah: the watchdog tag
    });
  });

  it('F1a: keeps the splash until the first content, then hides it once', async () => {
    lastScreenWasReader();
    await launch();
    expect(mockSplash.hideAsync).not.toHaveBeenCalled();
    act(() => noteReaderFirstContent());
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
    await advance(HOME_AFTER_SHOWN_MS);
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
  });

  it('F1b: hides the splash once at the deadline, not again at a later content', async () => {
    lastScreenWasReader();
    await launch();
    await advance(SPLASH_DEADLINE_MS - 1);
    expect(mockSplash.hideAsync).not.toHaveBeenCalled();
    await advance(1);
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
    act(() => noteReaderFirstContent());
    await advance(HOME_AFTER_SHOWN_MS);
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
  });

  it('frees the home route 1 s after the first content', async () => {
    lastScreenWasReader();
    await launch();
    act(() => noteReaderFirstContent());
    expect(mockRoutes.homeHeld).toBe(true);
    await advance(HOME_AFTER_SHOWN_MS);
    expect(mockRoutes.homeHeld).toBe(false);
  });

  it('frees the home route at once when the reader closes', async () => {
    lastScreenWasReader();
    await launch();
    act(() => mockRoutes.report('closed'));
    expect(mockRoutes.homeHeld).toBe(false);
  });

  it('F2: a boot slower than the safety limit still restores the reader', async () => {
    lastScreenWasReader(42);
    mockBoot.ms = RESTORE_SAFETY_LIMIT_MS + 1000;
    act(() => {
      renderer = TestRenderer.create(<RootLayout />);
    });
    await advance(mockBoot.ms);
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });

  it('does not hide the splash before the fonts load', async () => {
    lastScreenWasReader();
    mockFonts.loaded = false;
    await launch();
    await advance(SPLASH_DEADLINE_MS);
    expect(mockSplash.hideAsync).not.toHaveBeenCalled();
  });
});

describe('a launch with a share intent', () => {
  beforeEach(() => {
    mockUploads.on = true;
  });

  it('F2b: holds the push until the share ends, also past the safety limit', async () => {
    lastScreenWasReader();
    mockShare.hasShareIntent = true;
    await launch();
    await advance(RESTORE_SAFETY_LIMIT_MS);
    expect(mockRouter.push).not.toHaveBeenCalled();

    mockShare.hasShareIntent = false;
    act(() => renderer?.update(<RootLayout />));
    await settle();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });

  it('does not push a second reader when a share arrives after the push', async () => {
    lastScreenWasReader();
    await launch();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);

    mockShare.hasShareIntent = true;
    mockShare.shareIntent.files = [
      {mimeType: 'audio/mpeg', path: 'file:///a.mp3', fileName: 'a.mp3'},
    ];
    act(() => renderer?.update(<RootLayout />));
    await settle();
    // The import has not ended, so the share holds the splash.
    act(() => noteReaderFirstContent());
    expect(mockSplash.hideAsync).not.toHaveBeenCalled();

    mockShare.hasShareIntent = false;
    act(() => renderer?.update(<RootLayout />));
    await settle();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
  });

  it('opens Uploads above the Collection home after a share of several files', async () => {
    mockShare.hasShareIntent = true;
    mockShare.shareIntent.files = [
      {mimeType: 'audio/mpeg', path: 'file:///a.mp3', fileName: 'a.mp3'},
      {mimeType: 'audio/mpeg', path: 'file:///b.mp3', fileName: 'b.mp3'},
    ];
    await launch();
    await settle();
    // Phone tabs are lazy: with the Collection tab not opened yet, a push
    // without the anchor made Uploads the first screen of that stack, and
    // the screen leaves its back arrow out there.
    expect(mockRouter.push).toHaveBeenCalledWith('/collection/uploads', {
      withAnchor: true,
    });
  });
});

describe('a share while userUploads is off (#2088)', () => {
  const files = [
    {mimeType: 'audio/mpeg', path: 'file:///a.mp3', fileName: 'a.mp3'},
    {mimeType: 'audio/mpeg', path: 'file:///b.mp3', fileName: 'b.mp3'},
  ];

  it.each([1, 2])('imports nothing from a share of %i file(s)', async n => {
    mockShare.hasShareIntent = true;
    mockShare.shareIntent.files = files.slice(0, n);
    await launch();
    await settle();
    expect(mockImport.importFile).not.toHaveBeenCalled();
    expect(mockImport.importFiles).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    // The share does not hold the splash.
    expect(mockSplash.hideAsync).toHaveBeenCalledTimes(1);
  });

  it('restores the reader as a launch with no share does', async () => {
    lastScreenWasReader();
    mockShare.hasShareIntent = true;
    mockShare.shareIntent.files = files;
    await launch();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).not.toHaveBeenCalledWith(
      '/collection/uploads',
      expect.anything(),
    );
  });
});
