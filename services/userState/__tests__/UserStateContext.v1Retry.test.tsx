// @ai
// #2085 — Settings → Your Data → "Restore from Qariah v1 account".
//
// Before the fix, the check returned nothing. A check that failed, or that
// found nothing, showed no message, and the row read as done.

import React from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';

jest.mock('@/services/auth', () => ({
  useAuth: () => ({status: 'authenticated'}),
}));
// The DB never opens, so the restores of the first mount do not run. Only the
// tap on the row starts a check.
jest.mock('../db', () => ({
  initUserStateDb: () => new Promise(() => undefined),
}));
jest.mock('../syncBus', () => ({
  registerFlushScheduler: jest.fn(),
  setAuthSnapshot: jest.fn(),
  notifyDbReady: jest.fn(),
}));
jest.mock('../syncQueue', () => ({
  scheduleSyncFlush: jest.fn(),
  flushSyncQueue: jest.fn(),
}));
jest.mock('../playerStoreSync', () => ({installPlayerStoreSync: jest.fn()}));
jest.mock('../accountCleanup', () => ({
  ensureAccountVerified: jest.fn(),
  getAccountSwitchCount: () => 0,
}));
let mockFlag = false;
const mockCheckV1 = jest.fn();
jest.mock('../v1Restore', () => ({
  checkForV1Restore: () => mockCheckV1(),
  clearV1RestoreFlag: async () => {
    mockFlag = false;
  },
  isV1RestoreDone: async () => mockFlag,
  lostToWriteErrorTotal: () => 0,
}));
jest.mock('../notesRestore', () => ({restoreQfNotesOnce: jest.fn()}));
jest.mock('../postsRestore', () => ({syncQfPostsToLocal: jest.fn()}));
jest.mock('../exportImport', () => ({}));
let mockOnDone: () => void = () => undefined;
let mockCandidate: unknown = null;
jest.mock('@/components/auth/V1RestoreModal', () => ({
  V1RestoreModal: (p: {candidate: unknown; onDone: () => void}) => {
    mockCandidate = p.candidate;
    mockOnDone = p.onDone;
    return null;
  },
}));
jest.mock('@/components/auth/ImportConfirmModal', () => ({
  ImportConfirmModal: () => null,
}));
jest.mock('@/hooks/useBottomInset', () => ({useBottomInset: () => 0}));
jest.mock('@/hooks/useGlassProps', () => ({
  USE_GLASS: false,
  useGlassColorScheme: () => 'light',
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: {
      colors: {
        text: '#000000',
        textSecondary: '#666666',
        background: '#ffffff',
        border: '#cccccc',
        card: '#eeeeee',
      },
    },
  }),
}));
jest.mock('@expo/vector-icons', () => ({Feather: () => null}));
jest.mock('expo-router', () => ({Stack: {Screen: () => null}}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
}));
const mockToast = jest.fn();
jest.mock('@/utils/toastUtils', () => ({
  showToast: (...args: unknown[]) => mockToast(...args),
}));
jest.mock('@/services/analytics/qariahEvents', () => ({
  qariahAnalytics: {trackV1RestoreChecked: jest.fn()},
}));
jest.mock('@sentry/react-native', () => ({
  captureException: jest.fn(),
  captureMessage: jest.fn(),
}));

import YourDataScreen from '@/app/(tabs)/(d.settings)/data';
import {UserStateProvider} from '../UserStateContext';

const OFFER = 'qariah:data.restoreV1';
const DONE = 'qariah:data.recheckV1';
const FAILURE = ['qariah:data.v1CheckFailed', 'qariah:data.tryLater', 'error'];
const NOTHING = [
  'qariah:data.v1NothingFound',
  'qariah:data.v1NothingFoundDesc',
  'done',
];
const OFFLINE = {
  kind: 'network-error',
  detail: 'r2 fetch: x',
  reason: 'r2-fetch-failed',
};

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}

async function openAndTap(row: string) {
  const view = render(
    <UserStateProvider>
      <YourDataScreen />
    </UserStateProvider>,
  );
  await settle();
  fireEvent.press(view.getByText(row));
  await settle();
  return view;
}

beforeEach(() => {
  mockFlag = false;
  mockCandidate = null;
  mockToast.mockReset();
  mockCheckV1.mockReset();
});

describe('Your Data — the v1 restore row (#2085)', () => {
  it.each([
    ['network-error', OFFLINE],
    [
      'schema-error',
      {kind: 'schema-error', detail: 'x', reason: 'schema-invalid'},
    ],
    ['no-auth', {kind: 'no-auth'}],
  ])(
    '%s: shows the failure, and still offers the restore',
    async (_kind, result) => {
      mockCheckV1.mockResolvedValue(result);
      const view = await openAndTap(OFFER);

      expect(mockToast.mock.calls).toEqual([FAILURE]);
      expect(view.getByText(OFFER)).toBeTruthy();
    },
  );

  it('shows the failure when the check throws', async () => {
    mockCheckV1.mockRejectedValue(new Error('boom'));
    const view = await openAndTap(OFFER);

    expect(mockToast.mock.calls).toEqual([FAILURE]);
    expect(view.getByText(OFFER)).toBeTruthy();
  });

  it('offers the restore again when a re-check fails', async () => {
    mockFlag = true;
    mockCheckV1.mockResolvedValue(OFFLINE);
    const view = await openAndTap(DONE);

    expect(mockToast.mock.calls).toEqual([FAILURE]);
    expect(view.getByText(OFFER)).toBeTruthy();
  });

  it.each(['empty', 'not-found'])(
    '%s: says that there is nothing to restore, and reads as done',
    async kind => {
      mockCheckV1.mockImplementation(async () => {
        mockFlag = true; // the service sets the flag on these two results
        return {kind, emailHashPreview: '00000000'};
      });
      const view = await openAndTap(OFFER);

      expect(mockToast.mock.calls).toEqual([NOTHING]);
      expect(view.getByText(DONE)).toBeTruthy();
    },
  );

  it('candidate: opens the sheet, and reads as done after the answer', async () => {
    const candidate = {
      state: {},
      counts: {
        reciters: 1,
        surahs: 0,
        recitations: 0,
        recitationsWithoutSlug: 0,
      },
      emailHashPreview: '00000000',
    };
    mockCheckV1.mockResolvedValue({
      kind: 'candidate',
      candidate,
      emailHashPreview: '00000000',
    });
    const view = await openAndTap(OFFER);

    expect(mockCandidate).toBe(candidate);
    expect(mockToast).not.toHaveBeenCalled();
    expect(view.getByText(OFFER)).toBeTruthy();

    mockFlag = true; // "Restore favorites" and "Skip" set it
    act(() => mockOnDone());
    await settle();
    expect(view.getByText(DONE)).toBeTruthy();
  });
});
