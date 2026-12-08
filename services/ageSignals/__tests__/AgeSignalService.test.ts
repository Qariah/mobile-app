// @ai-generated RFC-027 (#1068 Android, #1070 iOS): the age-signal check.
import * as Sentry from '@sentry/react-native';
import {
  AGE_THRESHOLDS,
  checkAgeSignals,
  startAgeSignalCheck,
  __resetAgeSignalCheckForTests,
  type AgeSignalNative,
} from '../AgeSignalService';
import type {AgeSignalState} from '../ageSignalStore';

jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({getString: () => undefined, set: jest.fn()}),
}));

function fakeNative(
  os: string,
  overrides: Partial<AgeSignalNative> = {},
): jest.Mocked<AgeSignalNative> {
  return {
    os,
    getApplicableAgeFeaturesAsync: jest.fn(async () => ['MANDATORY_SHARING']),
    requestAgeSignalsAccessAsync: jest.fn(async () => 'SHARED'),
    isEligibleForAgeFeaturesAsync: jest.fn(async () => true),
    requestAgeRangeAsync: jest.fn(async () => ({
      lowerBound: 13,
      upperBound: 15,
    })),
    ...overrides,
  } as jest.Mocked<AgeSignalNative>;
}

const config = {enabled: true, minorBelow: 18};
const sleep = jest.fn(async () => undefined);
const now = () => 1_765_000_000_000;

function run(native: AgeSignalNative, extra: {enabled?: boolean} = {}) {
  const save = jest.fn<void, [AgeSignalState]>();
  const result = checkAgeSignals({
    native,
    config: {...config, ...extra},
    save,
    sleep,
    now,
  });
  return {result, save};
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Android (Play Age Signals)', () => {
  it('asks for nothing when no feature applies', async () => {
    const native = fakeNative('android', {
      getApplicableAgeFeaturesAsync: jest.fn(async () => []),
    });
    const {result, save} = run(native);
    await expect(result).resolves.toBe('not-applicable');
    expect(native.requestAgeSignalsAccessAsync).not.toHaveBeenCalled();
    expect(native.requestAgeRangeAsync).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('asks for nothing when the feature set is unknown (null)', async () => {
    const native = fakeNative('android', {
      getApplicableAgeFeaturesAsync: jest.fn(async () => null),
    });
    await expect(run(native).result).resolves.toBe('not-applicable');
    expect(native.requestAgeSignalsAccessAsync).not.toHaveBeenCalled();
  });

  it('requests access, then the range, when MANDATORY_SHARING applies', async () => {
    const native = fakeNative('android');
    const {result, save} = run(native);
    await expect(result).resolves.toBe('saved');
    expect(native.requestAgeSignalsAccessAsync).toHaveBeenCalledTimes(1);
    expect(native.requestAgeRangeAsync).toHaveBeenCalledWith(AGE_THRESHOLDS);
    expect(save).toHaveBeenCalledWith({
      lowerBound: 13,
      upperBound: 15,
      status: 'SHARED',
      checkedAt: now(),
    });
  });

  it.each(['NOT_SHARED', 'VERIFICATION_REQUIRED', null])(
    'does not ask for the range when the status is %s',
    async status => {
      const native = fakeNative('android', {
        requestAgeSignalsAccessAsync: jest.fn(async () => status),
      });
      const {result, save} = run(native);
      await expect(result).resolves.toBe('not-shared');
      expect(native.requestAgeRangeAsync).not.toHaveBeenCalled();
      // No band: the app keeps its current behaviour.
      expect(save).toHaveBeenCalledWith({
        lowerBound: null,
        upperBound: null,
        status,
        checkedAt: now(),
      });
    },
  );

  it('never calls the iOS eligibility API', async () => {
    const native = fakeNative('android');
    await run(native).result;
    expect(native.isEligibleForAgeFeaturesAsync).not.toHaveBeenCalled();
  });
});

describe('iOS (Declared Age Range)', () => {
  it.each([false, null])(
    'shows no prompt when eligibility is %s',
    async eligible => {
      const native = fakeNative('ios', {
        isEligibleForAgeFeaturesAsync: jest.fn(async () => eligible),
      });
      const {result, save} = run(native);
      await expect(result).resolves.toBe('not-applicable');
      expect(native.requestAgeRangeAsync).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    },
  );

  it('asks for the range with the 13/16/18 thresholds when eligible', async () => {
    const native = fakeNative('ios', {
      requestAgeRangeAsync: jest.fn(async () => ({
        lowerBound: 18,
        upperBound: null,
      })),
    });
    const {result, save} = run(native);
    await expect(result).resolves.toBe('saved');
    expect(native.requestAgeRangeAsync).toHaveBeenCalledWith({
      threshold1: 13,
      threshold2: 16,
      threshold3: 18,
    });
    expect(save).toHaveBeenCalledWith({
      lowerBound: 18,
      upperBound: null,
      status: null,
      checkedAt: now(),
    });
    expect(native.getApplicableAgeFeaturesAsync).not.toHaveBeenCalled();
    expect(native.requestAgeSignalsAccessAsync).not.toHaveBeenCalled();
  });

  it('keeps the last band when the user declines (no retry)', async () => {
    const declined = Object.assign(new Error('declined'), {
      code: 'ERR_AGE_RANGE_USER_DECLINED',
    });
    const native = fakeNative('ios', {
      requestAgeRangeAsync: jest.fn(async () => {
        throw declined;
      }),
    });
    const {result, save} = run(native);
    await expect(result).resolves.toBe('error');
    expect(native.requestAgeRangeAsync).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('errors and limits', () => {
  it('retries a retryable error at most twice', async () => {
    const native = fakeNative('android', {
      getApplicableAgeFeaturesAsync: jest.fn(async () => {
        throw Object.assign(new Error('network'), {
          code: 'ERR_AGE_FEATURES_FAILED',
        });
      }),
    });
    await expect(run(native).result).resolves.toBe('error');
    expect(native.getApplicableAgeFeaturesAsync).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('goes on after one failed try', async () => {
    const getApplicable = jest
      .fn<Promise<string[] | null>, []>()
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValueOnce(['MANDATORY_SHARING']);
    const native = fakeNative('android', {
      getApplicableAgeFeaturesAsync: getApplicable,
    });
    await expect(run(native).result).resolves.toBe('saved');
    expect(getApplicable).toHaveBeenCalledTimes(2);
  });

  it('makes no native call when the config is off', async () => {
    const native = fakeNative('android');
    await expect(run(native, {enabled: false}).result).resolves.toBe(
      'disabled',
    );
    expect(native.getApplicableAgeFeaturesAsync).not.toHaveBeenCalled();
    expect(native.isEligibleForAgeFeaturesAsync).not.toHaveBeenCalled();
    expect(native.requestAgeRangeAsync).not.toHaveBeenCalled();
  });

  it('asks for nothing on web', async () => {
    const native = fakeNative('web');
    await expect(run(native).result).resolves.toBe('not-applicable');
    expect(native.requestAgeRangeAsync).not.toHaveBeenCalled();
  });

  it('sends no age value to Sentry, also on an error', async () => {
    const native = fakeNative('android', {
      requestAgeRangeAsync: jest.fn(async () => {
        throw new Error('band 13-15 failed');
      }),
    });
    await run(native).result;
    await run(fakeNative('ios')).result;
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
    expect(Sentry.addBreadcrumb).not.toHaveBeenCalled();
  });

  it('runs once per process', async () => {
    __resetAgeSignalCheckForTests();
    const native = fakeNative('ios');
    const options = {native, config, save: jest.fn(), sleep, now};
    startAgeSignalCheck(options);
    startAgeSignalCheck(options);
    await new Promise(resolve => setImmediate(resolve));
    expect(native.isEligibleForAgeFeaturesAsync).toHaveBeenCalledTimes(1);
  });
});
