// @ai
// #1940 — the restores run for each account that signs in.
//
// Before the fix, the restore marker was reset only at 'unauthenticated'. A
// direct change from account A to B, or a sign-in cancelled during the first
// run, goes 'authenticated' → 'loading' → 'authenticated', so the restores did
// not run until the next app start.

import React from 'react';
import {act, render} from '@testing-library/react-native';

let mockStatus = 'authenticated';
let mockAccount = 'hash-a';
let mockSwitches = 0;

jest.mock('@/services/auth', () => ({useAuth: () => ({status: mockStatus})}));
jest.mock('../db', () => ({initUserStateDb: async () => undefined}));
jest.mock('../syncBus', () => ({
  registerFlushScheduler: jest.fn(),
  setAuthSnapshot: jest.fn(),
  notifyDbReady: async () => undefined,
}));
jest.mock('../syncQueue', () => ({
  scheduleSyncFlush: jest.fn(),
  flushSyncQueue: jest.fn(),
}));
jest.mock('../playerStoreSync', () => ({installPlayerStoreSync: jest.fn()}));
jest.mock('../accountCleanup', () => ({
  ensureAccountVerified: async () => ({
    kind: 'ok',
    accountHash: mockAccount,
    change: 'same',
  }),
  getAccountSwitchCount: () => mockSwitches,
}));
const mockCheckV1 = jest.fn();
jest.mock('../v1Restore', () => ({checkForV1Restore: () => mockCheckV1()}));
let mockCandidate: unknown = null;
const mockRestoreNotes = jest.fn();
jest.mock('../notesRestore', () => ({
  restoreQfNotesOnce: () => mockRestoreNotes(mockAccount),
}));
const mockSyncPosts = jest.fn();
jest.mock('../postsRestore', () => ({
  syncQfPostsToLocal: () => mockSyncPosts(mockAccount),
}));
jest.mock('@/components/auth/V1RestoreModal', () => ({
  V1RestoreModal: ({candidate}: {candidate: unknown}) => {
    mockCandidate = candidate;
    return null;
  },
}));
jest.mock('@/services/analytics/qariahEvents', () => ({
  qariahAnalytics: {trackV1RestoreChecked: jest.fn()},
}));
jest.mock('@sentry/react-native', () => ({
  captureException: jest.fn(),
  captureMessage: jest.fn(),
}));

import {UserStateProvider} from '../UserStateContext';

const tree = () => (
  <UserStateProvider>
    <></>
  </UserStateProvider>
);

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}

let view: ReturnType<typeof render>;

async function setStatus(status: string): Promise<void> {
  mockStatus = status;
  view.rerender(tree());
  await settle();
}

beforeEach(async () => {
  mockStatus = 'loading';
  mockAccount = 'hash-a';
  mockSwitches = 0;
  mockCheckV1.mockReset().mockResolvedValue({kind: 'already-done'});
  mockRestoreNotes.mockReset().mockResolvedValue({kind: 'empty'});
  mockSyncPosts.mockReset().mockResolvedValue({kind: 'ok'});
  view = render(tree());
  await settle();
});

describe('UserStateProvider — the restores after a sign-in (#1940)', () => {
  it('runs them for B after a direct change from A to B', async () => {
    await setStatus('authenticated');
    await setStatus('loading');
    mockAccount = 'hash-b';
    await setStatus('authenticated');

    expect(mockRestoreNotes.mock.calls).toEqual([['hash-a'], ['hash-b']]);
    expect(mockSyncPosts.mock.calls).toEqual([['hash-a'], ['hash-b']]);
  });

  it('does not run them again for A after a cancelled sign-in', async () => {
    await setStatus('authenticated');
    await setStatus('loading');
    await setStatus('authenticated');

    expect(mockRestoreNotes).toHaveBeenCalledTimes(1);
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
  });

  it('runs them again for A after a sign-out', async () => {
    await setStatus('authenticated');
    await setStatus('unauthenticated');
    await setStatus('authenticated');

    expect(mockRestoreNotes).toHaveBeenCalledTimes(2);
  });

  it('completes a run that a cancelled sign-in stopped, one run at a time', async () => {
    let release!: (result: unknown) => void;
    mockRestoreNotes.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = resolve;
        }),
    );
    await setStatus('authenticated');
    await setStatus('loading');
    await setStatus('authenticated');
    // The stopped run still waits for its notes, so the next run waits too.
    expect(mockRestoreNotes).toHaveBeenCalledTimes(1);

    release({kind: 'empty'});
    await settle();

    expect(mockRestoreNotes).toHaveBeenCalledTimes(2);
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
  });

  it('A, then B stopped, then A: runs for A again and shows no offer of B', async () => {
    await setStatus('authenticated');
    let releaseB!: (result: unknown) => void;
    mockCheckV1.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          releaseB = resolve;
        }),
    );
    await setStatus('loading');
    mockAccount = 'hash-b';
    mockSwitches = 1;
    await setStatus('authenticated');
    await setStatus('loading');
    mockAccount = 'hash-a';
    mockSwitches = 2;
    await setStatus('authenticated');
    releaseB({
      kind: 'candidate',
      emailHashPreview: 'b',
      candidate: {
        counts: {
          reciters: 1,
          surahs: 0,
          recitations: 0,
          recitationsWithoutSlug: 0,
        },
      },
    });
    await settle();

    expect(mockCandidate).toBeNull();
    expect(mockRestoreNotes.mock.calls).toEqual([['hash-a'], ['hash-a']]);
  });

  it('does not wait without end for a run that never ends', async () => {
    mockRestoreNotes.mockImplementationOnce(() => new Promise(() => undefined));
    await setStatus('authenticated');
    jest.useFakeTimers();
    try {
      for (const status of ['loading', 'authenticated']) {
        mockStatus = status;
        view.rerender(tree());
      }
      expect(mockRestoreNotes).toHaveBeenCalledTimes(1);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
      });
      expect(mockRestoreNotes).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
