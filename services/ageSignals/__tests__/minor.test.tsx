// @ai-generated RFC-027 (#1068): useIsMinor(), isMinor(), the saved band, and
// Qariah's defaults for a minor (Sentry replay, analytics re-apply).
import {act, renderHook} from '@testing-library/react-native';

const mockStorage = new Map<string, string>();
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => mockStorage.get(key),
    set: (key: string, value: string) => mockStorage.set(key, value),
  }),
}));

const mockReplay = {pause: jest.fn(), resume: jest.fn()};
jest.mock('@sentry/react-native', () => ({
  getReplay: jest.fn(() => mockReplay),
  captureException: jest.fn(),
  captureMessage: jest.fn(),
  addBreadcrumb: jest.fn(),
}));

const mockApplyConsent = jest.fn();
jest.mock('@/services/analytics/AnalyticsService', () => ({
  analyticsService: {applyConsent: (v: boolean) => mockApplyConsent(v)},
}));
jest.mock('@/store/analyticsConsentStore', () => ({
  useAnalyticsConsentStore: {getState: () => ({analyticsEnabled: true})},
}));

import {
  useAgeSignalStore,
  readSavedAgeSignal,
  __resetAgeSignalStoreForTests,
} from '../ageSignalStore';
import {isMinor, isMinorBand, useIsMinor, onMinorChange} from '../minor';
import {
  installMinorDefaults,
  __resetMinorDefaultsForTests,
} from '../qariahMinorDefaults';

const band = (lowerBound: number | null, upperBound: number | null) => ({
  lowerBound,
  upperBound,
  status: 'SHARED',
  checkedAt: 1,
});

beforeEach(() => {
  mockStorage.clear();
  __resetAgeSignalStoreForTests();
  __resetMinorDefaultsForTests();
  jest.clearAllMocks();
});

describe('isMinorBand', () => {
  it.each([
    [band(13, 15), true],
    [band(16, 17), true],
    [band(null, 12), true],
    [band(18, null), false],
    [band(null, null), false],
  ])('%j → %s', (state, expected) => {
    expect(isMinorBand(state, 18)).toBe(expected);
  });

  it('follows a lower minorBelow (a fork that uses 13)', () => {
    expect(isMinorBand(band(13, 15), 13)).toBe(false);
    expect(isMinorBand(band(null, 12), 13)).toBe(true);
  });
});

describe('the saved band', () => {
  it('is "not known" with nothing saved', () => {
    expect(readSavedAgeSignal()).toEqual({
      lowerBound: null,
      upperBound: null,
      status: null,
      checkedAt: null,
    });
    expect(isMinor()).toBe(false);
  });

  it('survives a restart (the next process reads it synchronously)', () => {
    useAgeSignalStore.getState().save(band(13, 15));
    __resetAgeSignalStoreForTests();
    expect(useAgeSignalStore.getState().upperBound).toBe(15);
    expect(isMinor()).toBe(true);
  });

  it('reads a broken saved value as "not known"', () => {
    mockStorage.set('age-signal-state', '{not json');
    __resetAgeSignalStoreForTests();
    expect(isMinor()).toBe(false);
  });
});

describe('useIsMinor()', () => {
  it('re-renders when the band changes', () => {
    const {result} = renderHook(() => useIsMinor());
    expect(result.current).toBe(false);
    act(() => useAgeSignalStore.getState().save(band(13, 15)));
    expect(result.current).toBe(true);
    act(() => useAgeSignalStore.getState().save(band(18, null)));
    expect(result.current).toBe(false);
  });
});

describe('onMinorChange()', () => {
  it('fires only when the answer changes', () => {
    const listener = jest.fn();
    const stop = onMinorChange(listener);
    useAgeSignalStore.getState().save(band(13, 15));
    useAgeSignalStore.getState().save(band(16, 17)); // still a minor
    useAgeSignalStore.getState().save(band(18, null));
    stop();
    expect(listener.mock.calls).toEqual([[true], [false]]);
  });
});

describe('Qariah minor defaults', () => {
  it('pauses the Sentry replay and re-applies the analytics consent for a minor', () => {
    installMinorDefaults();
    useAgeSignalStore.getState().save(band(13, 15));
    expect(mockReplay.pause).toHaveBeenCalledTimes(1);
    expect(mockApplyConsent).toHaveBeenCalledWith(true);
  });

  it('resumes the replay for an adult band', () => {
    installMinorDefaults();
    useAgeSignalStore.getState().save(band(13, 15));
    useAgeSignalStore.getState().save(band(18, null));
    expect(mockReplay.resume).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the answer stays the same', () => {
    installMinorDefaults();
    installMinorDefaults(); // once per process
    useAgeSignalStore.getState().save(band(18, null));
    expect(mockReplay.pause).not.toHaveBeenCalled();
    expect(mockApplyConsent).not.toHaveBeenCalled();
  });

  it('never passes the band to analytics or Sentry', () => {
    installMinorDefaults();
    useAgeSignalStore.getState().save(band(13, 15));
    for (const call of mockApplyConsent.mock.calls) {
      expect(call).toEqual([true]);
    }
    const Sentry = jest.requireMock('@sentry/react-native');
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
    expect(Sentry.addBreadcrumb).not.toHaveBeenCalled();
  });
});
