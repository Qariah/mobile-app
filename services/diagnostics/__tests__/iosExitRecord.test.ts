// @ai #301 — the iOS exit record: classification, cold-start props, the
// first-launch-of-build tag, read once, cleared once.
import {Platform} from 'react-native';
import type {IosExitRecord} from '../../../modules/qariah-memory';

const mockTake = jest.fn();
const mockClear = jest.fn();
jest.mock('../../../modules/qariah-memory', () => ({
  takePreviousIosExit: () => mockTake(),
  clearPreviousIosExit: () => mockClear(),
}));

import {
  __resetIosExitRecordForTests,
  classifyIosExit,
  firstLaunchOfBuild,
  markPreviousIosExitReported,
  previousIosExitContext,
  previousIosExitProps,
} from '../iosExitRecord';

function rec(over: Partial<IosExitRecord> = {}): IosExitRecord {
  return {
    v: 1,
    build: '4968',
    state: 'active',
    uptime_ms: 1500,
    footprint_mb: 240,
    headroom_mb: 2800,
    peak_footprint_mb: 250,
    min_headroom_mb: 2790,
    main_stall_ms: 0,
    max_main_stall_ms: 120,
    memory_warnings: 0,
    warning_headroom_mb: -1,
    samples: 6,
    ...over,
  };
}

const realOS = Platform.OS;
beforeEach(() => {
  mockTake.mockReset();
  mockClear.mockReset();
  __resetIosExitRecordForTests();
  Object.defineProperty(Platform, 'OS', {value: 'ios', configurable: true});
});
afterAll(() => {
  Object.defineProperty(Platform, 'OS', {value: realOS, configurable: true});
});

describe('classifyIosExit', () => {
  it('names the normal ends by their state', () => {
    expect(classifyIosExit(rec({state: 'background'}))).toBe('background');
    expect(classifyIosExit(rec({state: 'terminated'}))).toBe('terminated');
    expect(classifyIosExit(rec({state: 'inactive'}))).toBe('inactive');
  });

  it('names a foreground end with little headroom or a warning as memory', () => {
    expect(classifyIosExit(rec({headroom_mb: 150}))).toBe('foreground_memory');
    expect(classifyIosExit(rec({memory_warnings: 2}))).toBe(
      'foreground_memory',
    );
    expect(classifyIosExit(rec({state: 'launching', headroom_mb: 10}))).toBe(
      'foreground_memory',
    );
  });

  it('names a foreground end with a stalled main queue', () => {
    expect(classifyIosExit(rec({main_stall_ms: 1400}))).toBe(
      'foreground_main_stalled',
    );
  });

  it('does not read an unmeasured headroom (-1) as low', () => {
    expect(classifyIosExit(rec({headroom_mb: -1}))).toBe(
      'foreground_unexplained',
    );
  });
});

describe('the record of the previous process', () => {
  it('maps the record to the cold_start_began props', () => {
    mockTake.mockReturnValue(rec({main_stall_ms: 1200}));
    expect(previousIosExitProps()).toEqual({
      prev_ios_exit_class: 'foreground_main_stalled',
      prev_ios_build: '4968',
      prev_ios_state: 'active',
      prev_ios_uptime_ms: 1500,
      prev_ios_footprint_mb: 240,
      prev_ios_headroom_mb: 2800,
      prev_ios_peak_footprint_mb: 250,
      prev_ios_min_headroom_mb: 2790,
      prev_ios_main_stall_ms: 1200,
      prev_ios_max_main_stall_ms: 120,
      prev_ios_memory_warnings: 0,
    });
  });

  it('reads the native record once per process', () => {
    mockTake.mockReturnValue(rec());
    previousIosExitProps();
    previousIosExitContext();
    firstLaunchOfBuild('4968');
    expect(mockTake).toHaveBeenCalledTimes(1);
  });

  it('gives nothing and clears nothing when there is no record', () => {
    mockTake.mockReturnValue(null);
    expect(previousIosExitProps()).toEqual({});
    expect(previousIosExitContext()).toBeNull();
    expect(firstLaunchOfBuild('4968')).toBe('unknown');
    markPreviousIosExitReported();
    expect(mockClear).not.toHaveBeenCalled();
  });

  it('clears the native record after the report', () => {
    mockTake.mockReturnValue(rec());
    markPreviousIosExitReported();
    expect(mockClear).toHaveBeenCalledTimes(1);
  });

  it('never reads the native record off iOS', () => {
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    expect(previousIosExitProps()).toEqual({});
    expect(mockTake).not.toHaveBeenCalled();
  });
});

describe('firstLaunchOfBuild', () => {
  it('is true when the previous process ran another build', () => {
    mockTake.mockReturnValue(rec({build: '3774'}));
    expect(firstLaunchOfBuild('4968')).toBe('true');
  });

  it('is false for the same build', () => {
    mockTake.mockReturnValue(rec({build: '4968'}));
    expect(firstLaunchOfBuild('4968')).toBe('false');
  });

  it('is unknown when a build is not known', () => {
    mockTake.mockReturnValue(rec({build: 'unknown'}));
    expect(firstLaunchOfBuild('4968')).toBe('unknown');
    __resetIosExitRecordForTests();
    mockTake.mockReturnValue(rec());
    expect(firstLaunchOfBuild(undefined)).toBe('unknown');
  });
});
