// @ai-generated
// Qariah (#301, #1187): the guard that stops the reader launch-death loop.
// Each "launch" below is a new process: the test resets the in-process answer
// and keeps the MMKV store, as a real relaunch does.
import React, {act} from 'react';
import {AppState, type AppStateStatus} from 'react-native';
import TestRenderer from 'react-test-renderer';

const mockStore = new Map<string, unknown>();
const mockOpen = {fails: false};
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => {
    if (mockOpen.fails) throw new Error('no app-group container');
    return {
      getBoolean: (k: string) => mockStore.get(k) as boolean | undefined,
      set: (k: string, v: unknown) => mockStore.set(k, v),
      remove: (k: string) => mockStore.delete(k),
    };
  },
}));
const mockSentry = {setTag: jest.fn(), addBreadcrumb: jest.fn()};
jest.mock('@sentry/react-native', () => ({
  setTag: (...a: unknown[]) => mockSentry.setTag(...a),
  addBreadcrumb: (...a: unknown[]) => mockSentry.addBreadcrumb(...a),
}));

import {__resetAnalyticsStoreForTests} from '@/services/diagnostics/analyticsStore';
import {
  LAUNCH_SURVIVAL_MS,
  __resetReaderLaunchGuardForTests,
  beginLaunch,
  markLaunchSurvived,
  readerRestoreAllowed,
  useLaunchSurvivalMark,
} from '@/services/mushaf/readerLaunchGuard';

declare const global: {IS_REACT_ACT_ENVIRONMENT?: boolean};
global.IS_REACT_ACT_ENVIRONMENT = true;

/** A new process: the store stays, the in-process answer goes. */
function newProcess(): void {
  __resetReaderLaunchGuardForTests();
  __resetAnalyticsStoreForTests();
}

/** One launch decision with the reader flag; returns [allowed, flag after]. */
function launchWithReaderFlag(flag: boolean): [boolean, boolean] {
  newProcess();
  let after = flag;
  const allowed = readerRestoreAllowed(flag, () => {
    after = false;
  });
  return [allowed, after];
}

beforeEach(() => {
  mockStore.clear();
  mockOpen.fails = false;
  mockSentry.setTag.mockClear();
  mockSentry.addBreadcrumb.mockClear();
  newProcess();
});

describe('beginLaunch', () => {
  it('reports no death on the first launch ever, and sets the mark', () => {
    expect(beginLaunch()).toBe(false);
    expect(mockStore.size).toBe(1);
  });

  it('reports a death when the previous launch kept the mark', () => {
    beginLaunch();
    newProcess();
    expect(beginLaunch()).toBe(true);
  });

  it('reports no death when the previous launch survived', () => {
    beginLaunch();
    markLaunchSurvived();
    newProcess();
    expect(beginLaunch()).toBe(false);
  });

  it('gives one answer for each process', () => {
    beginLaunch();
    newProcess();
    expect(beginLaunch()).toBe(true);
    markLaunchSurvived();
    expect(beginLaunch()).toBe(true);
  });

  it('does nothing when the store cannot open', () => {
    mockOpen.fails = true;
    expect(beginLaunch()).toBe(false);
    newProcess();
    expect(beginLaunch()).toBe(false);
    expect(() => markLaunchSurvived()).not.toThrow();
  });
});

describe('readerRestoreAllowed', () => {
  it('does not restore when the reader was not open', () => {
    expect(launchWithReaderFlag(false)).toEqual([false, false]);
  });

  it('restores after a launch that survived', () => {
    launchWithReaderFlag(true);
    markLaunchSurvived();
    expect(launchWithReaderFlag(true)).toEqual([true, true]);
    expect(mockSentry.setTag).not.toHaveBeenCalled();
  });

  it('breaks the loop: a launch after a death opens home and clears the flag', () => {
    // Launch 1 restores the reader and dies before a stable point.
    expect(launchWithReaderFlag(true)).toEqual([true, true]);
    // Launch 2 does not restore, and clears the flag for later launches.
    expect(launchWithReaderFlag(true)).toEqual([false, false]);
    expect(mockSentry.setTag).toHaveBeenCalledWith(
      'reader_restore_skipped',
      'prev_launch_died',
    );
  });

  it('restores again after the home launch survives and the user reads', () => {
    launchWithReaderFlag(true); // dies
    launchWithReaderFlag(true); // home
    markLaunchSurvived();
    expect(launchWithReaderFlag(true)).toEqual([true, true]);
  });

  it('sets the mark also on a launch with no restore', () => {
    launchWithReaderFlag(false); // the user opens the reader and dies
    expect(launchWithReaderFlag(true)).toEqual([false, false]);
  });
});

describe('useLaunchSurvivalMark', () => {
  let renderer: TestRenderer.ReactTestRenderer | null = null;
  let listener: ((s: AppStateStatus) => void) | null = null;
  let addSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  const remove = jest.fn();

  function Probe({bootDone}: {bootDone: boolean}) {
    useLaunchSurvivalMark(bootDone);
    return null;
  }

  function render(bootDone: boolean): void {
    act(() => {
      if (renderer) renderer.update(<Probe bootDone={bootDone} />);
      else renderer = TestRenderer.create(<Probe bootDone={bootDone} />);
    });
  }

  beforeEach(() => {
    jest.useFakeTimers();
    listener = null;
    remove.mockClear();
    addSpy = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_type, fn) => {
        listener = fn as (s: AppStateStatus) => void;
        return {remove} as unknown as ReturnType<
          typeof AppState.addEventListener
        >;
      });
    // react-test-renderer prints a deprecation notice under React 19.
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    beginLaunch();
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    jest.useRealTimers();
    addSpy.mockRestore();
    errorSpy.mockRestore();
  });

  function markIsSet(): boolean {
    return mockStore.size === 1;
  }

  it('keeps the mark while the boot runs, however long', () => {
    render(false);
    act(() => jest.advanceTimersByTime(LAUNCH_SURVIVAL_MS * 3));
    expect(markIsSet()).toBe(true);
  });

  it('clears the mark LAUNCH_SURVIVAL_MS after the boot ends', () => {
    render(false);
    render(true);
    act(() => jest.advanceTimersByTime(LAUNCH_SURVIVAL_MS - 1));
    expect(markIsSet()).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(markIsSet()).toBe(false);
  });

  it('clears the mark when the app goes to the background', () => {
    render(false);
    act(() => listener?.('active'));
    expect(markIsSet()).toBe(true);
    act(() => listener?.('background'));
    expect(markIsSet()).toBe(false);
  });

  it('clears the mark at the app switcher (iOS inactive), before a force-quit', () => {
    render(false);
    act(() => listener?.('inactive'));
    expect(markIsSet()).toBe(false);
  });

  it('clears the mark at once for a launch in the background', () => {
    const appState = AppState as {currentState: string};
    const before = appState.currentState;
    appState.currentState = 'background';
    try {
      render(false);
      expect(markIsSet()).toBe(false);
      expect(listener).toBeNull();
    } finally {
      appState.currentState = before;
    }
  });

  it('removes its listener on unmount', () => {
    render(false);
    act(() => renderer?.unmount());
    renderer = null;
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
