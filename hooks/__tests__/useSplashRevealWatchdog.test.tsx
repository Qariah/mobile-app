// @ai-generated
// #1871: the splash watchdog counts only the time that the app is in front.
// It is also the #53 escape from a stalled boot, so a person who sees a splash
// must always get the force-reveal, whatever the platform reports.
import React, {act} from 'react';
import TestRenderer from 'react-test-renderer';
import {AppState, TurboModuleRegistry} from 'react-native';
import {useSplashRevealWatchdog} from '../useSplashRevealWatchdog';

declare const global: {IS_REACT_ACT_ENVIRONMENT?: boolean};
global.IS_REACT_ACT_ENVIRONMENT = true;

const mockCaptureMessage = jest.fn();
jest.mock('@sentry/react-native', () => ({
  captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
  flush: jest.fn(() => Promise.resolve(true)),
}));
const mockHidden = jest.fn();
const mockStalled = jest.fn();
jest.mock('@/services/analytics/qariahEvents', () => ({
  qariahAnalytics: {
    trackSplashHidden: (props: unknown) => mockHidden(props),
    trackSplashStalled: (props: unknown) => mockStalled(props),
  },
}));
const mockEnrol = jest.fn();
jest.mock('@/services/bootSplash', () => ({
  bootSplashModeProp: () => undefined,
  enrolBootRisk: (reason: string) => mockEnrol(reason),
}));

const MIN = 60_000;
const addEventListener = AppState.addEventListener as jest.Mock;
const appState = AppState as unknown as {currentState: string | null};
const listeners = new Set<(state: string) => void>();

/** The state that the platform itself answers, or how it fails to answer. */
let platformState: string | 'no answer' | 'no module';
const getCurrentAppState = jest.fn(
  (onState: (data: {app_state: string}) => void) => {
    if (platformState !== 'no answer') onState({app_state: platformState});
  },
);

/** What React Native does on a change: the state first, then the listeners. */
function report(next: string): void {
  platformState = next;
  act(() => {
    appState.currentState = next;
    listeners.forEach(listener => listener(next));
  });
}
const wait = (ms: number): void => act(() => jest.advanceTimersByTime(ms));

let revealed = false;
let hideSplash: () => void;
let renderer: TestRenderer.ReactTestRenderer;
function Probe(): null {
  const {forceReveal, recordSplashHidden} = useSplashRevealWatchdog({
    appIsReady: false,
    fontsLoaded: true,
    isPlayerReady: false,
    mushafRestoreHandled: false,
    hasShareIntent: false,
  });
  revealed = forceReveal;
  hideSplash = recordSplashHidden;
  return null;
}
function start(state: string | null): void {
  appState.currentState = state;
  platformState = state ?? 'no module';
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
}

function expectNoStall(): void {
  expect(revealed).toBe(false);
  expect(mockStalled).not.toHaveBeenCalled();
  expect(mockCaptureMessage).not.toHaveBeenCalled();
  expect(mockEnrol).not.toHaveBeenCalled();
}
function expectOneStall(props: Record<string, unknown>): void {
  expect(revealed).toBe(true);
  expect(mockStalled).toHaveBeenCalledTimes(1);
  expect(mockStalled).toHaveBeenCalledWith(expect.objectContaining(props));
  expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
  expect(mockEnrol).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  listeners.clear();
  addEventListener.mockImplementation(
    (_type: string, listener: (state: string) => void) => {
      listeners.add(listener);
      return {remove: () => listeners.delete(listener)};
    },
  );
  jest
    .spyOn(TurboModuleRegistry, 'get')
    .mockImplementation(((name: string) =>
      name === 'AppState' && platformState !== 'no module'
        ? {getCurrentAppState}
        : null) as unknown as typeof TurboModuleRegistry.get);
});

afterEach(() => {
  act(() => renderer.unmount());
  expect(listeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

describe('a person sees the splash: the force-reveal always comes', () => {
  it('active at mount: 12 s after JS start, as before', () => {
    start('active');
    wait(11_999);
    expectNoStall();
    wait(1);
    expectOneStall({elapsed_ms: 12_000, app_state: 'active'});
    const [message, options] = mockCaptureMessage.mock.calls[0];
    expect(message).toBe('splash-hide-timeout');
    expect(options.tags).toEqual({
      scope: 'cold-start',
      boot_step: 'splash-gate',
      launch_state: expect.any(String),
      app_state: 'active',
    });
    expect(options.extra).toEqual(
      expect.objectContaining({elapsed_ms: 12_000, since_js_start_ms: 12_000}),
    );
  });

  it.each(['inactive', 'unknown', null])(
    '%s at JS start counts as in front, and a later `active` does not restart the 12 s',
    state => {
      start(state);
      wait(2_000);
      report('active');
      wait(9_999);
      expectNoStall();
      wait(1);
      expectOneStall({elapsed_ms: 12_000, app_state: 'active'});
    },
  );

  it('`inactive` that stays (a system alert over the splash)', () => {
    start('active');
    wait(3_000);
    report('inactive');
    wait(9_000);
    expectOneStall({elapsed_ms: 12_000, app_state: 'inactive'});
  });

  it('a normal launch that reads `background` at JS start: 12 s after `active`', () => {
    start('background');
    wait(400);
    report('active');
    wait(11_999);
    expectNoStall();
    wait(1);
    expectOneStall({elapsed_ms: 12_000, app_state: 'active'});
  });

  it('a background boot that a person opens minutes later: 12 s after that', () => {
    start('background');
    wait(20 * MIN);
    expectNoStall();
    report('active');
    wait(11_999);
    expectNoStall();
    wait(1);
    expectOneStall({elapsed_ms: 12_000, app_state: 'active'});
    expect(mockCaptureMessage.mock.calls[0][1].extra.since_js_start_ms).toBe(
      20 * MIN + 12_000,
    );
  });

  it('a person who leaves after 8 s and comes back waits 4 s more', () => {
    start('active');
    wait(8_000);
    report('background');
    wait(10 * MIN);
    expectNoStall();
    report('active');
    wait(3_999);
    expectNoStall();
    wait(1);
    expectOneStall({elapsed_ms: 12_000, app_state: 'active'});
  });

  it('React Native never reports the change: the platform itself says `active`', () => {
    start('background');
    platformState = 'active'; // no event, and AppState.currentState is stale
    wait(15_000);
    expectOneStall({elapsed_ms: 12_000, app_state: 'active'});
  });

  it('the platform cannot answer: the app counts as in front', () => {
    start('background');
    platformState = 'no module';
    wait(15_000);
    expectOneStall({elapsed_ms: 12_000, app_state: 'unknown'});
  });

  it('the platform never answers: the app counts as in front after 12 s', () => {
    start('background');
    platformState = 'no answer';
    wait(23_999);
    expectNoStall();
    wait(1);
    expectOneStall({elapsed_ms: 12_000, app_state: 'unknown'});
  });

  it('reports and reveals once, also when the person leaves and comes back', () => {
    start('active');
    wait(12_000);
    report('background');
    wait(MIN);
    report('active');
    wait(MIN);
    expectOneStall({elapsed_ms: 12_000});
  });
});

describe('nobody sees the splash: no stall and no reveal', () => {
  it('a boot that stays in the background', () => {
    start('background');
    wait(30 * MIN);
    expectNoStall();
  });

  it('a person who leaves before 12 s and does not come back', () => {
    start('active');
    wait(11_999);
    report('background');
    wait(30 * MIN);
    expectNoStall();
  });

  it('the splash hides in the background: the watchdog ends', () => {
    start('background');
    wait(4_000);
    act(() => hideSplash());
    expect(mockHidden).toHaveBeenCalledWith({
      tti_ms: 4_000,
      platform: expect.any(String),
      launch_state: expect.any(String),
      app_state: 'background',
    });
    expect(jest.getTimerCount()).toBe(0);
    report('active');
    wait(MIN);
    expectNoStall();
  });

  it('the splash hides in time, in front', () => {
    start('active');
    wait(5_000);
    act(() => hideSplash());
    act(() => hideSplash());
    wait(MIN);
    expectNoStall();
    expect(mockHidden).toHaveBeenCalledTimes(1);
  });

  it('a late platform answer after the end changes nothing', () => {
    start('background');
    platformState = 'no answer';
    wait(3_000);
    const answer = getCurrentAppState.mock.calls[0][0];
    act(() => hideSplash());
    act(() => answer({app_state: 'active'}));
    wait(MIN);
    expectNoStall();
  });
});
