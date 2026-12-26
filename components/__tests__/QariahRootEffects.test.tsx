// @ai Qariah (TECH_DEBT #243) — pins the effect ORDER of <QariahRootEffects>.
// The Qariah root effects used to be inline in upstream's AnalyticsConnector:
// the boot-splash tags, flags, nav and prompts ran BEFORE its connect effect
// (setPostHogInstance + app_opened), and the next-launch reports
// (cold_start_began, boot-not-completed, playback-killed) ran AFTER it. The
// wrapper must keep that order.

import React, {useEffect} from 'react';
import {act, render} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {QariahRootEffects} from '../QariahRootEffects';

const mockLog: string[] = [];
const mockSentryOptions: Record<string, unknown> = {};

jest.mock('posthog-react-native', () => ({
  usePostHog: () => ({register: jest.fn(), unregister: jest.fn()}),
  useFeatureFlag: () => undefined,
  useFeatureFlagWithPayload: () => [undefined, undefined],
}));
const mockColdStarts: unknown[] = [];
const mockExperiment = {
  active: false,
  previousProcess: Promise.resolve(null) as Promise<unknown>,
};
jest.mock('expo-router', () => ({
  usePathname: () => '/',
  useSegments: () => [],
}));
jest.mock('@sentry/react-native', () => ({
  captureMessage: (name: string, options?: unknown) => {
    mockSentryOptions[name] = options;
    mockLog.push(`sentry:${name}`);
  },
  setTag: () => undefined,
}));
jest.mock('@/config/qariahFeatureFlags', () => ({
  isQariahFeatureEnabled: () => true,
}));
jest.mock('@/modules/qariah-boot-splash', () => ({
  getBootSplashMode: () => 'unavailable',
}));
jest.mock('@/services/bootSplash', () => ({
  bootSplashExperiment: {
    get active() {
      return mockExperiment.active;
    },
    previousProcess: () => mockExperiment.previousProcess,
    onResolved: () => () => undefined,
    isEnrolled: () => false,
  },
  enrolBootRisk: (reason: string) => mockLog.push(`enrol:${reason}`),
  NONBLOCKING_SPLASH_FLAG_V2: 'nonblocking_splash_v2',
  UNKNOWN_COLD_START_BOOT_PROPS: {},
}));
jest.mock('@/services/analytics/qariahEvents', () => ({
  qariahAnalytics: {
    trackColdStartBegan: (props: unknown) => {
      mockColdStarts.push(props);
      mockLog.push('cold_start_began');
    },
    trackBootNotCompleted: () => mockLog.push('boot_not_completed'),
    trackPlaybackKilledInBackground: () =>
      mockLog.push('playback_killed_in_background'),
    trackBootSplashFlagResolved: () => mockLog.push('boot_splash_flag'),
    trackBootRiskEnrolled: () => mockLog.push('boot_risk_enrolled'),
  },
}));
jest.mock('@/services/diagnostics/playbackHealth', () => ({
  setPlaybackHealthEnabled: () => mockLog.push('playback_health'),
}));
jest.mock('@/services/diagnostics/diagnostics', () => ({
  enableDiagnostics: () => mockLog.push('enable_diagnostics'),
  diagNav: () => mockLog.push('diag_nav'),
}));
jest.mock('@/services/diagnostics/mainThreadStallCount', () => ({
  takePreviousProcessStallRecord: () => null,
}));
jest.mock('@/services/diagnostics/bootSentinel', () => ({
  consumePreviousIncompleteBoot: () => ({
    version: '3.2.1',
    build: '2027',
    furthestStep: 'catalog-ready',
  }),
}));
jest.mock('@/services/diagnostics/playbackSentinel', () => ({
  consumeKilledPlayback: () => ({
    surahId: '1',
    reciterId: 'r',
    reciterName: 'R',
    positionSec: 1,
    startedAt: 1,
  }),
}));
function mockEffectHook(name: string): () => void {
  return () => {
    const {useEffect: useMockEffect} = jest.requireActual('react');
    useMockEffect(() => {
      mockLog.push(name);
    }, []);
  };
}
jest.mock('@/services/diagnostics/deepLinkWatchdog', () => ({
  useDeepLinkWatchdog: mockEffectHook('deeplink_watchdog'),
}));
jest.mock('@/services/diagnostics/deepLinkColdStartReplay', () => ({
  useDeepLinkColdStartReplay: mockEffectHook('deeplink_replay'),
}));
jest.mock('@/hooks/useBackgroundPlaybackPrompt', () => ({
  useBackgroundPlaybackPrompt: mockEffectHook('battery_prompt'),
  useNotificationsDeniedPrompt: mockEffectHook('notifications_prompt'),
}));
jest.mock('@/services/notifications/useForegroundAnnouncementRecord', () => ({
  useForegroundAnnouncementRecord: mockEffectHook('announcement_record'),
}));
jest.mock('@/components/notifications/NotificationSoftPrompt', () => ({
  NotificationSoftPrompt: () => null,
}));
jest.mock('@/services/notifications/useQariahNotifications', () => ({
  useQariahNotifications: mockEffectHook('qariah_notifications'),
}));
jest.mock('@/store/backgroundPlaybackStore', () => ({
  useBackgroundPlaybackStore: {
    getState: () => ({recordKill: () => mockLog.push('record_kill')}),
  },
}));

/** Stands in for upstream's AnalyticsConnector. */
function FakeAnalyticsConnector(): null {
  useEffect(() => {
    mockLog.push('connect+app_opened');
  }, []);
  return null;
}

describe('QariahRootEffects', () => {
  beforeEach(() => {
    mockLog.length = 0;
  });

  it('runs the pre-connect effects, then the wrapped connector, then the next-launch reports', () => {
    render(
      <QariahRootEffects>
        <FakeAnalyticsConnector />
      </QariahRootEffects>,
    );
    expect(mockLog).toEqual([
      'playback_health',
      'diag_nav',
      'deeplink_watchdog',
      'deeplink_replay',
      'battery_prompt',
      'notifications_prompt',
      'announcement_record',
      'qariah_notifications',
      'connect+app_opened',
      'cold_start_began',
      'sentry:boot-not-completed',
      'boot_not_completed',
      'enrol:boot_not_completed',
      'sentry:playback-killed-in-background',
      'playback_killed_in_background',
    ]);
  });

  // #1871: iOS boots the app in the background for the catalog task.
  describe('cold_start_began says if the app was in front', () => {
    const appState = AppState as unknown as {currentState: unknown};
    const before = appState.currentState;
    afterEach(() => {
      appState.currentState = before;
      mockExperiment.active = false;
      mockColdStarts.length = 0;
    });
    const start = () =>
      render(
        <QariahRootEffects>
          <FakeAnalyticsConnector />
        </QariahRootEffects>,
      );

    it('iOS: the state at the event', () => {
      mockColdStarts.length = 0;
      appState.currentState = 'background';
      start();
      expect(mockColdStarts).toEqual([
        expect.objectContaining({
          launch_state: expect.any(String),
          app_state: 'background',
        }),
      ]);
    });

    it('Android: the state when the event goes out, after the wait', async () => {
      mockColdStarts.length = 0;
      mockExperiment.active = true;
      let settle: (value: unknown) => void = () => undefined;
      mockExperiment.previousProcess = new Promise(resolve => {
        settle = resolve;
      });
      appState.currentState = 'background';
      start();
      expect(mockColdStarts).toEqual([]);
      appState.currentState = 'active';
      await act(async () => settle(null));
      expect(mockColdStarts).toEqual([
        expect.objectContaining({
          launch_state: expect.any(String),
          app_state: 'active',
        }),
      ]);
    });
  });

  // #603: with no fingerprint, Sentry groups by the call site. In a build with
  // no source map both reports are the same frame, so they shared one issue
  // (QARIAHV2-1V) and the playback kills read as boot failures.
  it('groups each next-launch report by its message in Sentry', () => {
    render(
      <QariahRootEffects>
        <FakeAnalyticsConnector />
      </QariahRootEffects>,
    );
    expect(mockSentryOptions['boot-not-completed']).toEqual(
      expect.objectContaining({fingerprint: ['boot-not-completed']}),
    );
    expect(mockSentryOptions['playback-killed-in-background']).toEqual(
      expect.objectContaining({fingerprint: ['playback-killed-in-background']}),
    );
  });
});
