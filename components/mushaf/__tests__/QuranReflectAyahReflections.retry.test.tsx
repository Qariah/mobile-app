// @ai-generated
/**
 * TECH_DEBT #388: an errored verse fetches its reflections again when it
 * mounts after the back-off (30 s, doubled after each failure, at most
 * 5 min), and not before.
 */
import React from 'react';
import {act, render} from '@testing-library/react-native';

const mockProvider = jest.fn();

jest.mock('@/config/branding', () => ({
  __esModule: true,
  default: {
    communityReflectionsProvider: (...args: unknown[]) => mockProvider(...args),
  },
}));
jest.mock('@/services/userState/communityReflectionsProvider', () => ({
  quranReflectVerseUrl: () => 'https://example.test/verse',
}));
jest.mock('@/utils/openExternalUrl', () => ({openExternalUrl: jest.fn()}));
jest.mock('@expo/vector-icons', () => ({Feather: () => null}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: {
      isDarkMode: false,
      colors: {
        text: '#111111',
        textSecondary: '#666666',
        background: '#ffffff',
        card: '#ffffff',
        border: '#dddddd',
      },
    },
    isDarkMode: false,
  }),
}));

import {
  QuranReflectAyahReflections,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  retryDelayMs,
} from '../QuranReflectAyahReflections';

/** Mounts the card, lets the fetch settle, and unmounts it. */
async function mountOnce(surahNumber: number, ayahNumber: number) {
  const view = render(
    <QuranReflectAyahReflections
      surahNumber={surahNumber}
      ayahNumber={ayahNumber}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-14T12:00:00Z'));
  mockProvider.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('retryDelayMs', () => {
  it('waits 30 s, then doubles, to at most 5 min', () => {
    expect(RETRY_BASE_MS).toBe(30_000);
    expect(RETRY_MAX_MS).toBe(300_000);
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(2)).toBe(60_000);
    expect(retryDelayMs(3)).toBe(120_000);
    expect(retryDelayMs(4)).toBe(240_000);
    expect(retryDelayMs(5)).toBe(300_000);
    expect(retryDelayMs(12)).toBe(300_000);
  });
});

describe('an errored verse', () => {
  it('fetches again on a mount 30 s or more after the error, not before', async () => {
    mockProvider.mockRejectedValue(new Error('offline'));
    (await mountOnce(26, 1)).unmount();
    expect(mockProvider).toHaveBeenCalledTimes(1);

    // Before the wait: a mount shows the error state and does not fetch.
    jest.advanceTimersByTime(RETRY_BASE_MS - 1);
    const early = await mountOnce(26, 1);
    expect(early.toJSON()).toBeNull();
    early.unmount();
    expect(mockProvider).toHaveBeenCalledTimes(1);

    // At 30 s: the mount fetches again.
    jest.advanceTimersByTime(1);
    (await mountOnce(26, 1)).unmount();
    expect(mockProvider).toHaveBeenCalledTimes(2);
    expect(mockProvider).toHaveBeenLastCalledWith(26, 1, 'en');

    // A second failure doubles the wait: 59 s is too soon, 60 s is not.
    jest.advanceTimersByTime(2 * RETRY_BASE_MS - 1);
    (await mountOnce(26, 1)).unmount();
    expect(mockProvider).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1);
    (await mountOnce(26, 1)).unmount();
    expect(mockProvider).toHaveBeenCalledTimes(3);
  });

  it('shows the card after a retry succeeds, and fetches no more', async () => {
    mockProvider.mockRejectedValueOnce(new Error('offline'));
    (await mountOnce(26, 62)).unmount();

    mockProvider.mockResolvedValueOnce([
      {
        id: '1',
        author: {name: 'Author', handle: 'author', verified: false},
        body: 'A reflection',
        likesCount: 3,
        commentsCount: 0,
        publishedAt: '2026-11-01T00:00:00Z',
        url: 'https://example.test/r/1',
        language: 'en',
      },
    ]);
    jest.advanceTimersByTime(RETRY_BASE_MS);
    const view = await mountOnce(26, 62);
    expect(mockProvider).toHaveBeenCalledTimes(2);
    expect(view.toJSON()).not.toBeNull();
    view.unmount();

    // A loaded verse never fetches again in the session.
    jest.advanceTimersByTime(RETRY_MAX_MS * 2);
    (await mountOnce(26, 62)).unmount();
    expect(mockProvider).toHaveBeenCalledTimes(2);
  });

  it('fetches again while the row stays mounted, and shows the card (#1316)', async () => {
    mockProvider.mockRejectedValueOnce(new Error('offline'));
    const view = await mountOnce(27, 4);
    expect(mockProvider).toHaveBeenCalledTimes(1);
    expect(view.toJSON()).toBeNull();

    mockProvider.mockResolvedValueOnce([
      {
        id: '2',
        author: {name: 'Author', handle: 'author', verified: false},
        body: 'A reflection on 27:4',
        likesCount: 0,
        commentsCount: 0,
        publishedAt: '2026-11-01T00:00:00Z',
        url: 'https://example.test/r/2',
        language: 'en',
      },
    ]);

    // Before the wait ends: no fetch, no card.
    await act(async () => {
      jest.advanceTimersByTime(RETRY_BASE_MS - 1);
    });
    expect(mockProvider).toHaveBeenCalledTimes(1);
    expect(view.toJSON()).toBeNull();

    // The wait ends with the row still mounted: the row fetches again.
    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(mockProvider).toHaveBeenCalledTimes(2);
    expect(mockProvider).toHaveBeenLastCalledWith(27, 4, 'en');
    expect(view.getByText('A reflection on 27:4')).toBeTruthy();

    // A loaded verse sets no more timers.
    await act(async () => {
      jest.advanceTimersByTime(RETRY_MAX_MS * 2);
    });
    expect(mockProvider).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('doubles the wait for a mounted row after a second failure', async () => {
    mockProvider.mockRejectedValue(new Error('offline'));
    const view = await mountOnce(27, 6);
    await act(async () => {
      jest.advanceTimersByTime(RETRY_BASE_MS);
      await Promise.resolve();
    });
    expect(mockProvider).toHaveBeenCalledTimes(2);

    await act(async () => {
      jest.advanceTimersByTime(2 * RETRY_BASE_MS - 1);
    });
    expect(mockProvider).toHaveBeenCalledTimes(2);
    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(mockProvider).toHaveBeenCalledTimes(3);

    // An unmount clears the timer.
    view.unmount();
    jest.advanceTimersByTime(RETRY_MAX_MS * 2);
    expect(mockProvider).toHaveBeenCalledTimes(3);
  });

  it('shows no spinner card while a retry is in flight (#1316)', async () => {
    mockProvider.mockRejectedValueOnce(new Error('offline'));
    const view = await mountOnce(27, 7);
    expect(view.toJSON()).toBeNull();

    let settle: (value: unknown) => void = () => undefined;
    mockProvider.mockReturnValueOnce(
      new Promise(resolve => {
        settle = resolve;
      }),
    );
    await act(async () => {
      jest.advanceTimersByTime(RETRY_BASE_MS);
      await Promise.resolve();
    });
    // The retry runs, and the row stays empty: no spinner card moves the text.
    expect(mockProvider).toHaveBeenCalledTimes(2);
    expect(view.toJSON()).toBeNull();

    await act(async () => {
      settle([]);
      await Promise.resolve();
    });
    expect(view.toJSON()).toBeNull();
    view.unmount();
  });

  it('shows the spinner card on the first fetch', async () => {
    mockProvider.mockReturnValueOnce(new Promise(() => undefined));
    const view = await mountOnce(27, 8);
    expect(view.toJSON()).not.toBeNull();
    view.unmount();
  });

  it('fetches once when two mounted rows of one verse reach the wait (#1316)', async () => {
    mockProvider.mockRejectedValue(new Error('offline'));
    const first = await mountOnce(27, 9);
    const second = await mountOnce(27, 9);
    // The second row mounts after the failure, inside the wait: no fetch.
    expect(mockProvider).toHaveBeenCalledTimes(1);

    // Both rows set a timer to the same end of the wait.
    await act(async () => {
      jest.advanceTimersByTime(RETRY_BASE_MS);
      await Promise.resolve();
    });
    expect(mockProvider).toHaveBeenCalledTimes(2);
    first.unmount();
    second.unmount();
  });

  it('does not fetch a loading verse twice', async () => {
    let settle: (value: unknown) => void = () => undefined;
    mockProvider.mockReturnValueOnce(
      new Promise(resolve => {
        settle = resolve;
      }),
    );
    const first = await mountOnce(67, 1);
    const second = await mountOnce(67, 1);
    expect(mockProvider).toHaveBeenCalledTimes(1);
    await act(async () => {
      settle([]);
      await Promise.resolve();
    });
    first.unmount();
    second.unmount();
  });
});
