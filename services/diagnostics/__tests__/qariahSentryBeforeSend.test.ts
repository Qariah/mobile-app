// @ai #1248 (QARIAHV2-97): beforeSend drops a transient transport failure of a
// best-effort fetch in every locale. expo/fetch throws `fetch failed: <native
// message>` only when the native request start fails (transport in
// practice), so the prefix is the signal. Other
// sources keep the event.

import type {ErrorEvent} from '@sentry/react-native';

jest.mock('@sentry/react-native', () => ({
  setTag: jest.fn(),
  setContext: jest.fn(),
  setUser: jest.fn(),
  addBreadcrumb: jest.fn(),
  mobileReplayIntegration: jest.fn(() => ({})),
  hermesProfilingIntegration: jest.fn(() => ({})),
}));
jest.mock('@/services/diagnostics/debugId', () => ({
  readVersionInfo: () => ({semanticVersion: '3.2.4', buildNumber: 3774}),
  getDebugId: () => 'debug-id',
  DEBUG_ID_UNKNOWN: 'unknown',
}));
jest.mock('@/services/diagnostics/diagnostics', () => ({
  enableDiagnostics: jest.fn(),
  DIAGNOSTIC_BUILD_FLAG: false,
  SENTRY_REPLAY_ENABLED: false,
}));
jest.mock('@/services/diagnostics/memoryWatch', () => ({
  startMemoryWatch: jest.fn(),
}));
jest.mock('@/services/diagnostics/sentryEventBudget', () => ({
  applyPerProcessEventBudget: (e: unknown) => e,
}));

import {qariahSentryOptions} from '../qariahSentryOptions';

// The QARIAHV2-97 message: iOS NSURLError -1009 in the Arabic locale.
const ARABIC_OFFLINE =
  'fetch failed: UnexpectedException: يبدو أنه لا يوجد اتصال بالإنترنت.';
// The #1080 message: a TLS failure.
const SSL_ERROR =
  'fetch failed: UnexpectedException: An SSL error has occurred and a secure connection to the server cannot be made.';

function beforeSend(event: ErrorEvent): ErrorEvent | null {
  const fn = qariahSentryOptions().beforeSend;
  if (fn == null) throw new Error('beforeSend is not set');
  return fn(event, {}) as ErrorEvent | null;
}

function exceptionEvent(
  value: string,
  tags: Record<string, string>,
): ErrorEvent {
  return {
    type: undefined,
    environment: 'production',
    tags,
    exception: {values: [{type: 'Error', value}]},
  } as ErrorEvent;
}

describe('beforeSend: best-effort transport failures (#1248)', () => {
  it('drops the Arabic offline message from the reflections source', () => {
    expect(
      beforeSend(
        exceptionEvent(ARABIC_OFFLINE, {
          source: 'communityReflectionsProvider',
        }),
      ),
    ).toBeNull();
  });

  it('drops the SSL failure from the reflections source', () => {
    expect(
      beforeSend(
        exceptionEvent(SSL_ERROR, {source: 'CommunityReflectionsContent'}),
      ),
    ).toBeNull();
  });

  it('drops a `fetch failed:` message from the posts restore', () => {
    expect(
      beforeSend(exceptionEvent(ARABIC_OFFLINE, {scope: 'posts-restore'})),
    ).toBeNull();
  });

  it('keeps the same message when no best-effort tag is set', () => {
    const event = exceptionEvent(ARABIC_OFFLINE, {source: 'downloadService'});
    expect(beforeSend(event)).toBe(event);
  });

  it('keeps a non-network error from the reflections source', () => {
    const event = exceptionEvent(
      "TypeError: Cannot read property 'body' of undefined",
      {source: 'communityReflectionsProvider'},
    );
    expect(beforeSend(event)).toBe(event);
  });

  it('keeps a message that has "fetch failed:" in the middle only', () => {
    const event = exceptionEvent('parse error after fetch failed: retry', {
      source: 'communityReflectionsProvider',
    });
    expect(beforeSend(event)).toBe(event);
  });
});
