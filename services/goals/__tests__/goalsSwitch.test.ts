// @ai-generated
// Qariah (#2168): Goals needs the build flag and the PostHog flag, and it fails
// closed. Each `launch()` is one cold start with the same phone storage.
type Switch = typeof import('../goalsSwitch');
type Flag = typeof import('../goalsFlag');
type Client = Parameters<Flag['attachGoalsFlag']>[0];

let mockBuild: string | null = '7100';
let mockBuildFlag = true;
let mockMinor = false;
let mockStorageBroken = false;
const mockDisk = new Map<string, string>();

jest.mock('react-native-mmkv', () => ({
  createMMKV: () => {
    if (mockStorageBroken) throw new Error('no storage');
    return {
      getString: (k: string) => mockDisk.get(k),
      set: (k: string, v: string) => mockDisk.set(k, v),
    };
  },
}));
jest.mock('expo-application', () => ({
  get nativeBuildVersion() {
    return mockBuild;
  },
}));
jest.mock('@/config/qariahFeatureFlags', () => ({
  isQariahFeatureEnabled: () => mockBuildFlag,
}));
jest.mock('@/services/ageSignals/minor', () => ({isMinor: () => mockMinor}));

type Listener = () => void;
const mockConsent = {
  hydrated: true,
  enabled: true,
  listeners: [] as Listener[],
};
jest.mock('@/store/analyticsConsentStore', () => ({
  useAnalyticsConsentStore: {
    getState: () => ({analyticsEnabled: mockConsent.enabled}),
    subscribe: (cb: () => void) => {
      mockConsent.listeners.push(cb);
      return () => undefined;
    },
    persist: {
      hasHydrated: () => mockConsent.hydrated,
      onFinishHydration: (cb: () => void) => {
        mockConsent.listeners.push(cb);
        return () => undefined;
      },
    },
  },
}));

function launch() {
  mockConsent.listeners = [];
  let goals!: Switch;
  let flag!: Flag;
  jest.isolateModules(() => {
    goals = require('../goalsSwitch') as Switch;
    flag = require('../goalsFlag') as Flag;
  });
  let details: Record<string, unknown> = {};
  let value: string | boolean | undefined;
  let emit: Listener = () => undefined;
  const client: Client & {getStoredFlagDetails: () => unknown} = {
    getFeatureFlag: (key: string) =>
      key === 'goals_enabled' ? value : undefined,
    onFeatureFlags: cb => {
      emit = () => cb({});
      return () => undefined;
    },
    getStoredFlagDetails: () => details,
  };
  flag.attachGoalsFlag(client);
  return {
    on: () => goals.isGoalsOn(),
    sync: () => goals.isGoalsSyncOn(),
    answer: (
      next: string | boolean | undefined,
      how: Record<string, unknown> = {},
    ) => {
      value = next;
      details = how;
      emit();
    },
  };
}

const consentChanges = () => mockConsent.listeners.forEach(cb => cb());

/** One cold start that gets a good answer. */
const learn = (value: string | boolean | undefined) => launch().answer(value);

beforeEach(() => {
  mockDisk.clear();
  mockBuild = '7100';
  mockBuildFlag = true;
  mockMinor = false;
  mockStorageBroken = false;
  mockConsent.hydrated = true;
  mockConsent.enabled = true;
  delete process.env.EXPO_PUBLIC_QARIAH_LAB_GOALS;
  delete process.env.EXPO_PUBLIC_QARIAH_INTERNAL_BETA;
});

describe('Goals behind the PostHog flag', () => {
  it('is off at the first launch, and on from the cold start after a true', () => {
    const first = launch();
    first.answer(true);
    // No screen changes while a person uses it.
    expect(first.on()).toBe(false);
    expect(launch().on()).toBe(true);
  });

  it('goes off at the cold start after a false or a missing flag', () => {
    for (const off of [false, undefined, 'true']) {
      learn(true);
      const app = launch();
      app.answer(off);
      expect(app.on()).toBe(true);
      expect(launch().on()).toBe(false);
    }
  });

  it('keeps the last good answer when a request fails or is partial', () => {
    learn(true);
    for (const how of [
      {requestError: {type: 'timeout'}},
      {errorsWhileComputingFlags: true},
      {quotaLimited: ['feature_flags']},
    ]) {
      launch().answer(undefined, how);
      expect(launch().on()).toBe(true);
    }
    // Offline: no answer at all.
    expect(launch().on()).toBe(true);
  });

  it('does not take a true from a failed request', () => {
    launch().answer(true, {requestError: {type: 'timeout'}});
    expect(launch().on()).toBe(false);
  });

  it('does not follow an update to another build', () => {
    learn(true);
    mockBuild = '7200';
    expect(launch().on()).toBe(false);
    learn(true);
    expect(launch().on()).toBe(true);
  });

  it('goes off when the person turns analytics off, or is a minor', () => {
    learn(true);
    const app = launch();
    app.answer(true);
    mockConsent.enabled = false;
    consentChanges();
    expect(launch().on()).toBe(false);
    launch().answer(true);
    expect(launch().on()).toBe(false);

    mockConsent.enabled = true;
    learn(true);
    mockMinor = true;
    launch().answer(true);
    expect(launch().on()).toBe(false);
  });

  it('waits for the saved analytics choice', () => {
    mockConsent.hydrated = false;
    mockConsent.enabled = true;
    launch().answer(true);
    expect(launch().on()).toBe(false);
    const app = launch();
    app.answer(true);
    mockConsent.hydrated = true;
    mockConsent.enabled = false;
    consentChanges();
    expect(launch().on()).toBe(false);
  });

  it('is off with no storage, no build number or a broken answer', () => {
    learn(true);
    mockBuild = null;
    expect(launch().on()).toBe(false);
    mockBuild = '7100';
    mockStorageBroken = true;
    expect(launch().on()).toBe(false);
    mockStorageBroken = false;
    mockDisk.forEach((_, k) => mockDisk.set(k, '{'));
    expect(launch().on()).toBe(false);
  });
});

describe('the hard off and the builds with no PostHog', () => {
  it('the build flag wins over each other switch', () => {
    learn(true);
    process.env.EXPO_PUBLIC_QARIAH_LAB_GOALS = 'on';
    process.env.EXPO_PUBLIC_QARIAH_INTERNAL_BETA = '1';
    mockBuildFlag = false;
    expect(launch().on()).toBe(false);
    expect(launch().sync()).toBe(false);
  });

  it('an internal beta has Goals on, also after a false', () => {
    process.env.EXPO_PUBLIC_QARIAH_INTERNAL_BETA = '1';
    expect(launch().on()).toBe(true);
    learn(false);
    expect(launch().on()).toBe(true);
    expect(launch().sync()).toBe(true);
  });

  it('the test switch turns Goals on or off, and only for its exact values', () => {
    process.env.EXPO_PUBLIC_QARIAH_LAB_GOALS = 'on';
    expect(launch().on()).toBe(true);
    process.env.EXPO_PUBLIC_QARIAH_LAB_GOALS = '';
    expect(launch().on()).toBe(false);
    process.env.EXPO_PUBLIC_QARIAH_INTERNAL_BETA = '1';
    process.env.EXPO_PUBLIC_QARIAH_LAB_GOALS = 'off';
    expect(launch().on()).toBe(false);
  });
});
