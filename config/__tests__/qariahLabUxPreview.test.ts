// @ai Qariah (#1239, #1277, #1278): the lab UX preview switch.
import {
  isLabUxPreview,
  LAB_UX_PREVIEW_FOLLOW_ALONG_MIN_QARIAHS,
  labUxPreviewLanguage,
  labUxPreviewPages,
} from '../qariahLabUxPreview';

const ENV = 'EXPO_PUBLIC_QARIAH_LAB_UX_PREVIEW';

describe('isLabUxPreview', () => {
  const saved = process.env[ENV];
  afterEach(() => {
    if (saved === undefined) delete process.env[ENV];
    else process.env[ENV] = saved;
  });

  it('is off when the build does not set the switch', () => {
    delete process.env[ENV];
    expect(isLabUxPreview()).toBe(false);
  });

  it('is on only for the exact value 1', () => {
    expect(isLabUxPreview('1', [])).toBe(true);
    for (const value of ['', '0', 'true', 'on', ' 1', '1 ', 'yes']) {
      expect(isLabUxPreview(value, [])).toBe(false);
    }
  });

  it('stays off in a build with a telemetry key (a store build)', () => {
    expect(isLabUxPreview('1', ['https://key@sentry.example/1', ''])).toBe(
      false,
    );
    expect(isLabUxPreview('1', [undefined, 'phc_key'])).toBe(false);
    expect(isLabUxPreview('1', ['', undefined])).toBe(true);
  });

  it('reads the build environment', () => {
    const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
    const ph = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
    process.env.EXPO_PUBLIC_SENTRY_DSN = '';
    process.env.EXPO_PUBLIC_POSTHOG_API_KEY = '';
    try {
      process.env[ENV] = '1';
      expect(isLabUxPreview()).toBe(true);
      process.env.EXPO_PUBLIC_SENTRY_DSN = 'https://key@sentry.example/1';
      expect(isLabUxPreview()).toBe(false);
      process.env.EXPO_PUBLIC_SENTRY_DSN = '';
      process.env[ENV] = '';
      expect(isLabUxPreview()).toBe(false);
    } finally {
      if (dsn === undefined) delete process.env.EXPO_PUBLIC_SENTRY_DSN;
      else process.env.EXPO_PUBLIC_SENTRY_DSN = dsn;
      if (ph === undefined) delete process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
      else process.env.EXPO_PUBLIC_POSTHOG_API_KEY = ph;
    }
  });

  it('shows the Follow Along row from 1 qariah', () => {
    expect(LAB_UX_PREVIEW_FOLLOW_ALONG_MIN_QARIAHS).toBe(1);
  });
});

describe('labUxPreviewPages', () => {
  const pages = [
    {id: 'welcome', minVersion: '2.0'},
    {id: 'new-325-a', minVersion: '3.2.5', updateOnly: true},
    {id: 'new-325-b', minVersion: '3.2.5', updateOnly: true},
    {id: 'old-323', minVersion: '3.2.3', updateOnly: true},
    {id: 'feedback', minVersion: '3.2.5', updateOnly: true},
  ];
  const ids = (list: {id: string}[] | null) => list?.map(p => p.id) ?? null;

  it('gives the normal rule (null) when the switch is off', () => {
    expect(labUxPreviewPages(pages, null, false)).toBeNull();
  });

  it('gives the normal rule (null) after an upgrade', () => {
    expect(labUxPreviewPages(pages, '3.2.3', true)).toBeNull();
  });

  it('on a fresh install, gives the update pages of the newest release only', () => {
    expect(ids(labUxPreviewPages(pages, null, true))).toEqual([
      'new-325-a',
      'new-325-b',
      'feedback',
    ]);
  });

  it('compares versions as numbers, not as text', () => {
    const list = [
      {id: 'nine', minVersion: '3.2.9', updateOnly: true},
      {id: 'ten', minVersion: '3.2.10', updateOnly: true},
    ];
    expect(ids(labUxPreviewPages(list, null, true))).toEqual(['ten']);
  });

  it('gives the normal rule (null) when the app has no update pages', () => {
    expect(labUxPreviewPages([pages[0]], null, true)).toBeNull();
  });
});

describe('labUxPreviewLanguage (#1479)', () => {
  const LANG = 'EXPO_PUBLIC_QARIAH_LAB_LANGUAGE';
  const saved = process.env[LANG];
  afterEach(() => {
    if (saved === undefined) delete process.env[LANG];
    else process.env[LANG] = saved;
  });

  it('gives the lab language in a lab preview build', () => {
    expect(labUxPreviewLanguage('ar', true)).toBe('ar');
    expect(labUxPreviewLanguage('en', true)).toBe('en');
  });

  it('has no effect without the lab preview switch (a normal build)', () => {
    expect(labUxPreviewLanguage('ar', false)).toBeNull();
    expect(labUxPreviewLanguage('en', false)).toBeNull();
  });

  it('gives null for no value or a value that is not an app language', () => {
    for (const value of [undefined, '', 'AR', ' ar', 'fr', 'ar-SA', 'system']) {
      expect(labUxPreviewLanguage(value, true)).toBeNull();
    }
  });

  it('reads the build environment', () => {
    const preview = process.env[ENV];
    try {
      process.env[LANG] = 'ar';
      expect(labUxPreviewLanguage(undefined, true)).toBe('ar');
      delete process.env[ENV];
      expect(labUxPreviewLanguage()).toBeNull();
    } finally {
      if (preview === undefined) delete process.env[ENV];
      else process.env[ENV] = preview;
    }
  });
});
