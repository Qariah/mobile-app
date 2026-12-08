// @ai Qariah (#1479): the lab language switch fixes the app language before
// the first render, only in a lab UX preview build.
const mockStorage = new Map<string, string | boolean>();
const mockDeviceLocales = jest.fn();

jest.mock('react-native', () => ({
  I18nManager: {
    isRTL: false,
    doLeftAndRightSwapInRTL: true,
    allowRTL: jest.fn(),
    forceRTL: jest.fn(),
    swapLeftAndRightInRTL: jest.fn(),
  },
  Platform: {OS: 'android'},
  Settings: {set: jest.fn()},
}));
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => mockStorage.get(key),
    set: (key: string, value: string | boolean) => mockStorage.set(key, value),
    remove: (key: string) => mockStorage.delete(key),
  }),
}));
jest.mock('expo-localization', () => ({getLocales: mockDeviceLocales}));

Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  writable: true,
  value: jest.fn(),
});

const KEYS = [
  'EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW',
  'EXPO_PUBLIC_QARIAH_LAB_LANGUAGE',
  'EXPO_PUBLIC_SENTRY_DSN',
  'EXPO_PUBLIC_POSTHOG_API_KEY',
] as const;
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));

function setEnv(values: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const key of KEYS) {
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function loadCurrentLanguage(): string {
  return (require('../language') as typeof import('../language'))
    .currentLanguage;
}

beforeEach(() => {
  jest.resetModules();
  mockStorage.clear();
  mockDeviceLocales.mockReturnValue([{languageCode: 'en'}]);
});

afterAll(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

it('starts a lab preview build in Arabic on an English device', () => {
  setEnv({
    EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW: '1',
    EXPO_PUBLIC_QARIAH_LAB_LANGUAGE: 'ar',
  });
  expect(loadCurrentLanguage()).toBe('ar');
});

it('wins over a stored language preference in a lab preview build', () => {
  mockStorage.set('language_preference', 'en');
  setEnv({
    EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW: '1',
    EXPO_PUBLIC_QARIAH_LAB_LANGUAGE: 'ar',
  });
  expect(loadCurrentLanguage()).toBe('ar');
});

it('has no effect without the lab preview switch (a normal build)', () => {
  setEnv({EXPO_PUBLIC_QARIAH_LAB_LANGUAGE: 'ar'});
  expect(loadCurrentLanguage()).toBe('en');
});

it('has no effect in a build with a telemetry key (a store build)', () => {
  setEnv({
    EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW: '1',
    EXPO_PUBLIC_QARIAH_LAB_LANGUAGE: 'ar',
    EXPO_PUBLIC_SENTRY_DSN: 'https://key@sentry.example/1',
  });
  expect(loadCurrentLanguage()).toBe('en');
});

it('keeps the normal rule for a value that is not an app language', () => {
  mockDeviceLocales.mockReturnValue([{languageCode: 'ar'}]);
  setEnv({
    EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW: '1',
    EXPO_PUBLIC_QARIAH_LAB_LANGUAGE: 'fr',
  });
  expect(loadCurrentLanguage()).toBe('ar');
});
