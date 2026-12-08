// @ai-generated
// Qariah (TECH_DEBT #359): every store calls upstream's `persistStorage()`, and
// it routes each persist key to the #457 replay guard in
// services/storage/hydrationGuardedStorage. Upstream's own guard is tested in
// storage.test.ts through `upstreamPersistStorage`.
// Sentry and AsyncStorage are the root __mocks__ stubs.

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Sentry from '@sentry/react-native';
import {persistStorage, resetPersistGuardsForTests} from '../storage';

const locked = new Error('NSCocoaErrorDomain Code=257 permission denied');
const realGetItem = jest.mocked(AsyncStorage.getItem).getMockImplementation();

const onDisk = async (key: string): Promise<unknown> =>
  JSON.parse((await AsyncStorage.getItem(key)) as string);

// Lets the guard's replay write (not awaited by design) reach storage.
const settle = () => new Promise(resolve => setImmediate(resolve));

beforeEach(async () => {
  jest.mocked(AsyncStorage.getItem).mockImplementation(realGetItem);
  await AsyncStorage.clear();
  resetPersistGuardsForTests();
  jest.mocked(Sentry.captureMessage).mockClear();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.mocked(AsyncStorage.getItem).mockImplementation(realGetItem);
  jest.restoreAllMocks();
});

describe('persistStorage (Qariah: the #457 replay guard)', () => {
  it('replays a write that an upstream store made while it hydrated', async () => {
    // A saved blob from before the store had `playCounts`.
    await AsyncStorage.setItem(
      'play-count-storage',
      JSON.stringify({state: {}, version: 0}),
    );
    let releaseRead: () => void = () => undefined;
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementationOnce(async (key: string) => {
        await new Promise<void>(resolve => {
          releaseRead = resolve;
        });
        return (realGetItem as NonNullable<typeof realGetItem>)(key);
      });

    // The store's module starts the hydrating read; the read waits.
    const {usePlayCountStore} =
      require('@/store/playCountStore') as typeof import('@/store/playCountStore');
    usePlayCountStore.getState().incrementPlayCount(2);
    expect(usePlayCountStore.persist.hasHydrated()).toBe(false);

    releaseRead();
    await settle();
    await settle();

    expect(usePlayCountStore.persist.hasHydrated()).toBe(true);
    expect(await onDisk('play-count-storage')).toEqual({
      state: {
        playCounts: [expect.objectContaining({surahId: 2, count: 1})],
      },
      version: 0,
    });
  });

  it('keeps the saved value when a write made during the read adds nothing', async () => {
    const saved = {state: {count: 1}, version: 0};
    await AsyncStorage.setItem('k', JSON.stringify(saved));
    const store = persistStorage<{count: number}>();

    const read = store?.getItem('k');
    await store?.setItem('k', {state: {count: 2}, version: 0});

    expect(await read).toEqual(saved);
    await settle();
    expect(await onDisk('k')).toEqual(saved);
  });

  it('refuses a write after a failed read, and reports it with the key as the store', async () => {
    const saved = {state: {count: 1}, version: 0};
    await AsyncStorage.setItem('k', JSON.stringify(saved));
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(locked);
    const store = persistStorage<{count: number}>();

    await expect(store?.getItem('k')).rejects.toBe(locked);
    await store?.setItem('k', {state: {count: 0}, version: 0});

    expect(await onDisk('k')).toEqual(saved);
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      'persist-read-failed',
      expect.objectContaining({
        tags: {scope: 'persist', store: 'k'},
      }),
    );
  });

  it('gives each key its own guard', async () => {
    const saved = {state: {count: 1}, version: 0};
    await AsyncStorage.setItem('a', JSON.stringify(saved));
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(locked);
    const store = persistStorage<{count: number}>();

    await expect(store?.getItem('a')).rejects.toBe(locked);
    expect(await store?.getItem('b')).toBeNull();
    await store?.setItem('a', {state: {count: 0}, version: 0});
    await store?.setItem('b', {state: {count: 3}, version: 0});

    expect(await onDisk('a')).toEqual(saved);
    expect(await onDisk('b')).toEqual({state: {count: 3}, version: 0});
  });
});
