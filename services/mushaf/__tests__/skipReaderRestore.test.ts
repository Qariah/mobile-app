// @ai-generated
/**
 * #1393: a launch that skips the reader restore (the onboarding, a deep link)
 * clears the MMKV flag, else the next cold launch opens the reader. A reader
 * that is open in this process keeps the flag.
 */
// The data lives on globalThis: jest.isolateModules() runs this factory again.
jest.mock('react-native-mmkv', () => {
  const g = globalThis as {__mmkvData?: Map<string, unknown>};
  g.__mmkvData = g.__mmkvData ?? new Map<string, unknown>();
  const data = g.__mmkvData;
  return {
    createMMKV: () => ({
      getBoolean: (key: string) => data.get(key) as boolean | undefined,
      getString: (key: string) => data.get(key) as string | undefined,
      getNumber: (key: string) => data.get(key) as number | undefined,
      set: (key: string, value: unknown) => {
        data.set(key, value);
      },
    }),
  };
});

type Store =
  typeof import('@/services/mushaf/MushafSessionStore').mushafSessionStore;

/** A new process: the MMKV data stays, the module state starts again. */
function newProcess(): Store {
  let store: Store | undefined;
  jest.isolateModules(() => {
    store = require('@/services/mushaf/MushafSessionStore').mushafSessionStore;
  });
  return store as Store;
}

beforeEach(() => {
  (globalThis as {__mmkvData?: Map<string, unknown>}).__mmkvData?.clear();
});

describe('skipReaderRestore', () => {
  it('clears a flag that the last process left', () => {
    newProcess().setLastScreenWasMushaf(true); // killed with the reader open
    const store = newProcess();
    expect(store.getLastScreenWasMushaf()).toBe(true);
    store.skipReaderRestore();
    expect(store.getLastScreenWasMushaf()).toBe(false);
  });

  it('keeps the flag while a reader of this process is open', () => {
    const store = newProcess();
    store.setLastScreenWasMushaf(true); // a deep link opened the reader
    store.skipReaderRestore();
    expect(store.getLastScreenWasMushaf()).toBe(true);
  });

  it('clears the flag after the reader of this process closed', () => {
    const store = newProcess();
    store.setLastScreenWasMushaf(true);
    store.setLastScreenWasMushaf(false);
    store.skipReaderRestore();
    expect(store.getLastScreenWasMushaf()).toBe(false);
  });
});
