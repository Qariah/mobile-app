// @ai-generated
// The JSON update source and the Qariah source (app-update.json, dev override).
import {createJsonUpdateSource} from '../jsonUpdateSource';
import {
  APP_UPDATE_FILE,
  appUpdateUrl,
  devOverrideManifest,
  qariahUpdateSource,
} from '../qariahUpdateSource';

function fakeFetch(body: unknown, ok = true) {
  return jest.fn(async () => ({
    ok,
    json: async () => body,
  })) as unknown as typeof fetch & jest.Mock;
}

describe('createJsonUpdateSource', () => {
  it('reads the update field', async () => {
    const fetchFn = fakeFetch({
      update: {ios: {recommended: 3774}, android: {recommended: 4924}},
      other: 1,
    });
    const source = createJsonUpdateSource({
      url: 'https://cdn.example.com/catalog/app-update.json',
      fetchFn,
    });
    await expect(source()).resolves.toEqual({
      ios: {recommended: 3774},
      android: {recommended: 4924},
    });
    expect(fetchFn).toHaveBeenCalledWith(
      'https://cdn.example.com/catalog/app-update.json',
      expect.objectContaining({cache: 'no-store'}),
    );
  });

  it('gives null for no url, an HTTP error, no field or a throw', async () => {
    expect(await createJsonUpdateSource({url: undefined})()).toBeNull();
    expect(
      await createJsonUpdateSource({url: 'u', fetchFn: fakeFetch({}, false)})(),
    ).toBeNull();
    expect(
      await createJsonUpdateSource({
        url: 'u',
        fetchFn: fakeFetch({version: 3}),
      })(),
    ).toBeNull();
    const throwing = jest.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(
      await createJsonUpdateSource({url: 'u', fetchFn: throwing})(),
    ).toBeNull();
  });

  it('reads a url function on each call', async () => {
    const url = jest.fn(() => 'u');
    const source = createJsonUpdateSource({url, fetchFn: fakeFetch({})});
    await source();
    await source();
    expect(url).toHaveBeenCalledTimes(2);
  });
});

describe('qariahUpdateSource helpers', () => {
  it('puts app-update.json beside catalog-version.json', () => {
    expect(
      appUpdateUrl('https://cdn.example.com/catalog/catalog-version.json'),
    ).toBe(`https://cdn.example.com/catalog/${APP_UPDATE_FILE}`);
    expect(appUpdateUrl(undefined)).toBeNull();
    expect(appUpdateUrl('not a url')).toBeNull();
  });

  it('applies the test override only in a development build', () => {
    expect(devOverrideManifest(true, '9999')).toEqual({
      ios: {recommended: 9999},
      android: {recommended: 9999},
    });
    expect(devOverrideManifest(false, '9999')).toBeNull();
    expect(devOverrideManifest(true, undefined)).toBeNull();
    expect(devOverrideManifest(true, 'abc')).toBeNull();
  });
});

// @ai Qariah (#1239): a lab preview release build honours the test override.
describe('qariahUpdateSource in a release build', () => {
  const g = globalThis as {__DEV__?: boolean; fetch?: unknown};
  const saved = {
    dev: g.__DEV__,
    fetch: g.fetch,
    test: process.env.EXPO_PUBLIC_APP_UPDATE_TEST_BUILD,
    lab: process.env.EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW,
  };
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  beforeEach(() => {
    g.__DEV__ = false;
    // The live app-update.json is 404.
    g.fetch = jest.fn(async () => ({ok: false, json: async () => null}));
    process.env.EXPO_PUBLIC_APP_UPDATE_TEST_BUILD = '999999';
  });
  afterEach(() => {
    g.__DEV__ = saved.dev;
    g.fetch = saved.fetch;
    restore('EXPO_PUBLIC_APP_UPDATE_TEST_BUILD', saved.test);
    restore('EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW', saved.lab);
  });

  it('ignores the test build without the lab switch', async () => {
    delete process.env.EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW;
    await expect(qariahUpdateSource()).resolves.toBeNull();
  });

  it('uses the test build with EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW=1', async () => {
    process.env.EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW = '1';
    await expect(qariahUpdateSource()).resolves.toEqual({
      ios: {recommended: 999999},
      android: {recommended: 999999},
    });
  });
});
