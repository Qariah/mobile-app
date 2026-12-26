// @ai-generated
// TECH_DEBT #221 (owner answer `accept` on GitHub #1561, 2026-12-11): the two
// stores that pass a custom persist `merge` (the per-language reading aids,
// store/readingAidsByLanguage) keep their data through the pre-hydration
// write replay of services/storage/hydrationGuardedStorage.ts.
//
// Each case loads the REAL store module over a gated AsyncStorage: the
// hydrating read stays open, the test writes to the store (the deferred
// write), then the read resolves and the guard replays the write
// `{...deferredState, ...storedState}`. The case then checks:
//   1. every stored value is on disk after the replay;
//   2. a key that the deferred write adds and storage lacks is on disk;
//   3. a fresh load of the disk blob gives the same saved state as memory.
//
// The last case records the one known gap: when the stored entry of this
// session's UI language lacks a reading aid (no entry at all, or a partial
// one), a value of that aid set before hydration is in memory but not on
// disk, until the next ordinary write of the store.
export {};

type Disk = Record<string, string>;

interface GatedAsyncStorage {
  disk: Disk;
  releaseRead: () => Promise<void>;
}

let gate: GatedAsyncStorage & {setGated: (value: boolean) => void};

jest.mock('@react-native-async-storage/async-storage', () => {
  const disk: Record<string, string> = {};
  const pending: Array<() => void> = [];
  let gated = true;
  const api = {
    getItem: jest.fn(
      (key: string) =>
        new Promise<string | null>(resolve => {
          const snapshot = disk[key] ?? null;
          if (gated) pending.push(() => resolve(snapshot));
          else resolve(snapshot);
        }),
    ),
    setItem: jest.fn(async (key: string, value: string) => {
      disk[key] = value;
    }),
    removeItem: jest.fn(async (key: string) => {
      delete disk[key];
    }),
    clear: jest.fn(async () => {
      for (const key of Object.keys(disk)) delete disk[key];
    }),
    getAllKeys: jest.fn(async () => Object.keys(disk)),
    multiGet: jest.fn(async (keys: string[]) =>
      keys.map(key => [key, disk[key] ?? null]),
    ),
    multiSet: jest.fn(async (pairs: Array<[string, string]>) => {
      for (const [key, value] of pairs) disk[key] = value;
    }),
    multiRemove: jest.fn(async (keys: string[]) => {
      for (const key of keys) delete disk[key];
    }),
    __gate: {
      disk,
      setGated(value: boolean) {
        gated = value;
      },
      async releaseRead() {
        for (const resolve of pending.splice(0)) resolve();
        // Let the read, the merge and the replayed write settle.
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        await new Promise(resolve => setTimeout(resolve, 0));
      },
    },
  };
  return {__esModule: true, default: api, ...api};
});

// The Sentry SDK registers a module-level setInterval at import time.
jest.mock('@sentry/react-native', () => ({
  captureMessage: jest.fn(),
  captureException: jest.fn(),
  addBreadcrumb: jest.fn(),
}));
jest.mock('@/utils/toastUtils', () => ({showToast: jest.fn()}));

function asyncStorageGate(): GatedAsyncStorage & {
  setGated: (v: boolean) => void;
} {
  return jest.requireMock('@react-native-async-storage/async-storage').default
    .__gate;
}

/** The store state, with the actions that the cases call. */
type StoreState = Record<string, unknown> &
  Record<string, () => void> & {
    setTranslationFontSize: (size: number) => void;
  };

interface PersistedStore<S> {
  getState: () => S;
  persist: {hasHydrated: () => boolean};
}

/** The state as JSON (functions dropped), for the memory/reload compare. */
function memoryOf(store: PersistedStore<Record<string, unknown>>) {
  return JSON.parse(JSON.stringify(store.getState()));
}

/** Loads a fresh copy of a store module (a new process, for the store). */
function loadStore<S>(path: string, exportName: string): PersistedStore<S> {
  let store: PersistedStore<S> | undefined;
  jest.isolateModules(() => {
    store = require(path)[exportName];
  });
  if (!store) throw new Error(`${path} has no export ${exportName}`);
  return store;
}

function saved(disk: Disk, key: string): Record<string, unknown> {
  return JSON.parse(disk[key]).state;
}

/** Writes `state` as zustand's JSON layer does. */
function seed(disk: Disk, key: string, state: object, version: number) {
  disk[key] = JSON.stringify({state, version});
}

async function reloadSaved(
  path: string,
  exportName: string,
): Promise<Record<string, unknown>> {
  const g = asyncStorageGate();
  g.setGated(false);
  const store = loadStore<Record<string, unknown>>(path, exportName);
  await g.releaseRead();
  expect(store.persist.hasHydrated()).toBe(true);
  return memoryOf(store);
}

const {currentLanguage, defaultShowEnglishReadingAids} = jest.requireActual(
  '@/i18n/language',
) as {currentLanguage: string; defaultShowEnglishReadingAids: boolean};
const otherLanguage = currentLanguage === 'ar' ? 'en' : 'ar';

beforeEach(() => {
  gate = asyncStorageGate();
  for (const key of Object.keys(gate.disk)) delete gate.disk[key];
  gate.setGated(true);
});

describe('adhkar-settings: the replay under the custom reading-aids merge', () => {
  const PATH = '@/store/adhkarSettingsStore';
  const EXPORT = 'useAdhkarSettingsStore';
  const KEY = 'adhkar-settings';

  it('keeps every stored value and the deferred write; a reload matches memory', async () => {
    seed(
      gate.disk,
      KEY,
      {
        arabicFontSize: 41,
        readingAidsByLanguage: {
          // The store's default, so the toggle below gives the other value.
          [currentLanguage]: {
            showTranslation: defaultShowEnglishReadingAids,
            showTransliteration: true,
          },
          [otherLanguage]: {showTranslation: true, showTransliteration: false},
        },
      },
      1,
    );
    const store = loadStore<StoreState>(PATH, EXPORT);
    // Before hydration: a font size storage lacks, and a reading aid that
    // storage holds (storage wins it, in memory and on disk).
    store.getState().setTranslationFontSize(23);
    store.getState().toggleTranslation();
    // The deferred value differs from the stored one, so the case shows
    // which one wins.
    expect(store.getState().showTranslation).toBe(
      !defaultShowEnglishReadingAids,
    );
    await gate.releaseRead();
    expect(store.persist.hasHydrated()).toBe(true);

    const disk = saved(gate.disk, KEY);
    // 1. Every stored value.
    expect(disk.arabicFontSize).toBe(41);
    expect(disk.readingAidsByLanguage).toEqual({
      [currentLanguage]: {
        showTranslation: defaultShowEnglishReadingAids,
        showTransliteration: true,
      },
      [otherLanguage]: {showTranslation: true, showTransliteration: false},
    });
    // 2. The deferred key that storage lacked.
    expect(disk.translationFontSize).toBe(23);
    // Memory agrees with the disk.
    const memory = store.getState();
    expect(memory.arabicFontSize).toBe(41);
    expect(memory.translationFontSize).toBe(23);
    expect(memory.showTranslation).toBe(defaultShowEnglishReadingAids);
    expect(memory.showTransliteration).toBe(true);
    // 3. A fresh load of the disk gives the same state.
    const before = memoryOf(store);
    expect(await reloadSaved(PATH, EXPORT)).toEqual(before);
  });
});

describe('mushaf-settings: the replay under the custom reading-aids merge', () => {
  const PATH = '@/store/mushafSettingsStore';
  const EXPORT = 'useMushafSettingsStore';
  const KEY = 'mushaf-settings';

  async function storedBlobAtCurrentVersion(): Promise<{
    state: Record<string, unknown>;
    version: number;
  }> {
    // Let the store write its own current shape, so the seed is a real blob.
    gate.setGated(false);
    const fresh = loadStore<StoreState>(PATH, EXPORT);
    await gate.releaseRead();
    fresh.getState().toggleTajweed();
    await gate.releaseRead();
    const blob = JSON.parse(gate.disk[KEY]);
    delete gate.disk[KEY];
    gate.setGated(true);
    return blob;
  }

  it('keeps every stored value and the deferred write; a reload matches memory', async () => {
    const blob = await storedBlobAtCurrentVersion();
    const storedTajweed = blob.state.showTajweed;
    // Storage lacks one plain key, so the deferred write has something to add.
    delete blob.state.recitationHideText;
    blob.state.readingAidsByLanguage = {
      [currentLanguage]: {
        showTranslation: true,
        showTransliteration: false,
        wbwShowTranslation: true,
        wbwShowTransliteration: false,
      },
      [otherLanguage]: {showTranslation: false},
    };
    seed(gate.disk, KEY, blob.state, blob.version);

    const store = loadStore<StoreState>(PATH, EXPORT);
    const hideTextBefore = store.getState().recitationHideText;
    store.getState().toggleRecitationHideText();
    store.getState().toggleTranslation();
    await gate.releaseRead();
    expect(store.persist.hasHydrated()).toBe(true);

    const disk = saved(gate.disk, KEY);
    expect(disk.showTajweed).toBe(storedTajweed);
    expect(disk.readingAidsByLanguage).toEqual(
      blob.state.readingAidsByLanguage,
    );
    expect(disk.recitationHideText).toBe(!hideTextBefore);

    const memory = store.getState();
    expect(memory.showTajweed).toBe(storedTajweed);
    expect(memory.recitationHideText).toBe(!hideTextBefore);
    expect(memory.showTranslation).toBe(true);
    expect(memory.readingAidsInOtherLanguages).toEqual({
      [otherLanguage]: {showTranslation: false},
    });

    const before = memoryOf(store);
    expect(await reloadSaved(PATH, EXPORT)).toEqual(before);
  });

  // The known gap (TECH_DEBT #221). Storage has no entry for this session's
  // language (the first session in a new UI language). A partial entry has
  // the same effect on each aid that it lacks. A reading aid set
  // before hydration stays in memory, but the replay keeps storage's
  // `readingAidsByLanguage` whole, so the disk lacks it. The next ordinary
  // write of the store saves it. A user cannot reach a toggle in the
  // milliseconds before the read resolves, so this is a boot-time write only.
  it('the known gap: a pre-hydration aid of an unsaved language waits for the next write', async () => {
    const blob = await storedBlobAtCurrentVersion();
    blob.state.readingAidsByLanguage = {
      [otherLanguage]: {showTranslation: false},
    };
    seed(gate.disk, KEY, blob.state, blob.version);

    const store = loadStore<StoreState>(PATH, EXPORT);
    const shown = !store.getState().showTransliteration;
    store.getState().toggleTransliteration();
    await gate.releaseRead();

    expect(store.getState().showTransliteration).toBe(shown);
    const disk = saved(gate.disk, KEY);
    expect(disk.readingAidsByLanguage).toEqual({
      [otherLanguage]: {showTranslation: false},
    });

    // The next ordinary write saves this language's values.
    store.getState().toggleTajweed();
    await gate.releaseRead();
    const after = saved(gate.disk, KEY);
    expect(
      (after.readingAidsByLanguage as Record<string, Record<string, boolean>>)[
        currentLanguage
      ].showTransliteration,
    ).toBe(shown);
    expect(
      (after.readingAidsByLanguage as Record<string, unknown>)[otherLanguage],
    ).toEqual({showTranslation: false});
  });
});
