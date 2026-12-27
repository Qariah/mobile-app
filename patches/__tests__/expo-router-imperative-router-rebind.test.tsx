// @ai
// DO NOT DROP — guards patches/expo-router+58.0.28.patch (#1986).
//
// The defect (Android, QARIAHV2-AC): the flag CLEAR_TASK starts MainActivity
// again while the JS stays alive. The new root binds the shared `router` of
// expo-router. Then the old root unmounts, and its cleanup set the shared
// `router` back to "unbound". The next `router.navigate` (openSearchTab in
// services/shortcuts/appShortcuts.ts) threw "The imperative router is
// unavailable before the first render has finished": a blank screen, and the
// audio stopped.
//
// The patch makes the cleanup reset the router only while the bridge that
// unmounts still owns it.
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

jest.unmock('expo-router');

interface Intent {
  type: string;
}

const {ImperativeRoutingQueueBridge: Bridge} = jest.requireActual<{
  ImperativeRoutingQueueBridge: React.ComponentType<{
    enqueue: (intent: Intent) => void;
    setTransitionMode: (mode: unknown) => void;
  }>;
}>('expo-router/build/global-state/routingQueueContext');
const {router} = jest.requireActual<{router: {back: () => void}}>(
  'expo-router/build/global-state/router',
);

const UNAVAILABLE = /imperative router is unavailable/i;

function mount(enqueue: (intent: Intent) => void): ReactTestRenderer {
  let root: ReactTestRenderer | undefined;
  act(() => {
    root = create(<Bridge enqueue={enqueue} setTransitionMode={jest.fn()} />);
  });
  if (!root) throw new Error('The bridge did not mount');
  return root;
}

describe('expo-router imperative router patch', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    // Two bridges at once log a warning in development. That is the case here.
    consoleError = jest.spyOn(console, 'error').mockReturnValue(undefined);
  });

  afterEach(() => consoleError.mockRestore());

  it('keeps the router of the new root when the old root unmounts late', () => {
    const oldQueue = jest.fn();
    const newQueue = jest.fn();
    const oldRoot = mount(oldQueue);
    const newRoot = mount(newQueue);
    act(() => oldRoot.unmount());

    expect(() => router.back()).not.toThrow();
    expect(newQueue).toHaveBeenCalledTimes(1);
    expect(oldQueue).not.toHaveBeenCalled();
    act(() => newRoot.unmount());
  });

  it('works when the old root unmounts first', () => {
    const newQueue = jest.fn();
    const oldRoot = mount(jest.fn());
    act(() => oldRoot.unmount());
    const newRoot = mount(newQueue);

    router.back();
    expect(newQueue).toHaveBeenCalledTimes(1);
    act(() => newRoot.unmount());
  });

  it('still resets the router when the last root unmounts', () => {
    const root = mount(jest.fn());
    act(() => root.unmount());
    expect(() => router.back()).toThrow(UNAVAILABLE);
  });
});
