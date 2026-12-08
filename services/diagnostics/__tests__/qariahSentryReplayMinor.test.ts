// @ai-generated RFC-027 (#1068, owner answer 2a): no Sentry session replay for
// a minor. Replay is an init-time setting, so qariahSentryOptions() reads the
// saved band synchronously.

let mockMinor = false;
jest.mock('@/services/ageSignals/minor', () => ({isMinor: () => mockMinor}));
jest.mock('@sentry/react-native', () => ({
  setTag: jest.fn(),
  setContext: jest.fn(),
  setUser: jest.fn(),
  addBreadcrumb: jest.fn(),
  mobileReplayIntegration: jest.fn(() => ({name: 'MobileReplay'})),
  hermesProfilingIntegration: jest.fn(() => ({name: 'HermesProfiling'})),
}));
jest.mock('@/services/diagnostics/debugId', () => ({
  readVersionInfo: () => ({semanticVersion: '3.2.4', buildNumber: 3774}),
  getDebugId: () => 'debug-id',
  DEBUG_ID_UNKNOWN: 'unknown',
}));
jest.mock('@/services/diagnostics/diagnostics', () => ({
  enableDiagnostics: jest.fn(),
  DIAGNOSTIC_BUILD_FLAG: false,
  // A build with replay on (EXPO_PUBLIC_SENTRY_REPLAY=true).
  SENTRY_REPLAY_ENABLED: true,
}));
jest.mock('@/services/diagnostics/memoryWatch', () => ({
  startMemoryWatch: jest.fn(),
}));
jest.mock('@/services/diagnostics/sentryEventBudget', () => ({
  applyPerProcessEventBudget: (e: unknown) => e,
}));

import {qariahSentryOptions} from '../qariahSentryOptions';

describe('Sentry replay and the age band', () => {
  it('keeps the replay for an adult or an unknown band', () => {
    mockMinor = false;
    const options = qariahSentryOptions();
    expect(options.integrations).toHaveLength(2);
    expect(options.replaysOnErrorSampleRate).toBe(1.0);
  });

  it('installs no replay and samples nothing for a minor', () => {
    mockMinor = true;
    const options = qariahSentryOptions();
    expect(options.integrations).toEqual([]);
    expect(options.replaysOnErrorSampleRate).toBe(0);
    expect(options.replaysSessionSampleRate).toBe(0);
  });
});
