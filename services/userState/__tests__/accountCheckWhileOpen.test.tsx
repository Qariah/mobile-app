// @ai-generated
// M4 (TECH_DEBT #244) — a failed account check runs again while the app stays
// open. Person B signs in on the phone of person A and the check fails (no
// network, or a server error). Until a check passes, the notes of A stay on
// the phone. B comes back online and plays a surah, and does not leave the app:
// the check must run again in two minutes or less.
//
// The test does not say what starts the check: a play, a favourite or a timer.
// The provider, the stores and the SQL are real. Only the SQLite binding, the
// account check, the restores, the tokens and `fetch` are mocks. (Work order
// #2074: the review of PR #2002 found that no test held this rule.)

import React from 'react';
import {act, render} from '@testing-library/react-native';
import type {Reciter} from '@/data/reciterData';
import type {Surah} from '@/data/surahData';

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => {
    const Database = jest.requireActual('better-sqlite3');
    const db: import('better-sqlite3').Database = new Database(':memory:');
    return {
      execAsync: async (sql: string) => {
        db.exec(sql);
      },
      runAsync: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).run(...params),
      getAllAsync: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).all(...params),
      getFirstAsync: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).get(...params) ?? null,
    };
  },
}));
let mockNextId = 0;
jest.mock('expo-crypto', () => ({randomUUID: () => `new-${++mockNextId}`}));
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: () => undefined,
    set: () => undefined,
    delete: () => undefined,
    getAllKeys: () => [],
  }),
}));
jest.mock('@sentry/react-native', () => ({
  captureException: jest.fn(),
  captureMessage: jest.fn(),
  addBreadcrumb: jest.fn(),
}));
jest.mock('@/services/player/store/playerStore', () => ({
  usePlayerStore: {
    getState: () => ({queue: {tracks: [], currentIndex: 0}}),
  },
}));
jest.mock('@/services/auth', () => ({
  useAuth: () => ({status: 'authenticated'}),
}));
jest.mock('@/services/auth/qfOAuth', () => ({
  refreshAfterUnauthorized: jest.fn(async () => null),
}));
jest.mock('@/services/auth/tokenStore', () => ({
  loadTokens: jest.fn(async () => null),
  saveTokens: jest.fn(),
  clearTokens: jest.fn(),
}));
jest.mock('../v1Restore', () => ({
  checkForV1Restore: async () => ({kind: 'already-done'}),
}));
jest.mock('../notesRestore', () => ({
  restoreQfNotesOnce: async () => ({kind: 'empty'}),
}));
jest.mock('../postsRestore', () => ({
  syncQfPostsToLocal: async () => ({kind: 'ok'}),
}));
jest.mock('@/components/auth/V1RestoreModal', () => ({
  V1RestoreModal: () => null,
}));
jest.mock('@/services/analytics/qariahEvents', () => ({
  qariahAnalytics: {trackV1RestoreChecked: jest.fn()},
}));

let mockOnline = false;
let mockPassed = 0;
let mockFailed = 0;
jest.mock('../accountCleanup', () => ({
  ensureAccountVerified: async () => {
    if (!mockOnline) {
      mockFailed += 1;
      return {kind: 'error', stage: 'userinfo', detail: 'off'};
    }
    mockPassed += 1;
    return {kind: 'ok', accountHash: 'hash-b', change: 'switched'};
  },
  getAccountSwitchCount: () => 0,
  watchForNewSignIn: () => () => false,
}));

import {useFavoriteRecitersStore} from '@/services/player/store/favoriteRecitersStore';
import {useRecentlyPlayedStore} from '@/services/player/store/recentlyPlayedStore';
import {UserStateProvider} from '../UserStateContext';

const reciter = {id: 'a', name: 'a', rewayat: []} as unknown as Reciter;
const surah = {id: 67, name: 'Al-Mulk'} as unknown as Surah;

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

const realFetch = global.fetch;

// One fake clock for all tests: the modules keep the time of their last work.
beforeAll(() => jest.useFakeTimers());
afterAll(() => {
  jest.useRealTimers();
});

beforeEach(() => {
  global.fetch = jest.fn(async () => {
    throw new Error('no network');
  }) as unknown as typeof fetch;
  mockOnline = false;
  mockPassed = 0;
  mockFailed = 0;
});

afterEach(() => {
  global.fetch = realFetch;
});

it.each([
  [
    'plays a surah',
    () =>
      useRecentlyPlayedStore
        .getState()
        .startNewChain(reciter, surah, 0, 1, '1'),
  ],
  [
    'adds a favourite',
    () => useFavoriteRecitersStore.getState().addFavoriteReciter(reciter),
  ],
])(
  'runs a failed account check again when the person %s and stays in the app',
  async (_what, action) => {
    render(
      <UserStateProvider>
        <></>
      </UserStateProvider>,
    );
    // The provider gets ready in the first wait. Its own checks, and the tries
    // that they plan, run and fail in the second one.
    await wait(60_000);
    await wait(60_000);
    expect(mockFailed).toBeGreaterThan(0);
    expect(mockPassed).toBe(0);

    mockOnline = true;
    act(action);
    await wait(120_000);

    expect(mockPassed).toBeGreaterThan(0);
  },
);
