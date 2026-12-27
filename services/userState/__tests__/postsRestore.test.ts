// @ai
// TECH_DEBT #244 (H3 + M4) — the posts pull.
//
// - It waits for the account check (M4), so a different account's data is
//   gone before this account's posts arrive.
// - It first deletes again the old posts whose delete failed (H3), and it
//   never brings a queued post back as a reflection.
// The account check, the QF SDK, the notes DB and the pending-delete helpers
// are mocks.

const mockEnsureAccountVerified = jest.fn();
let mockNewSignIn = false;

jest.mock('../accountCleanup', () => ({
  ensureAccountVerified: () => mockEnsureAccountVerified(),
  watchForNewSignIn: () => () => mockNewSignIn,
}));

const mockRetryPendingPostDeletes = jest.fn((_hash: string) =>
  Promise.resolve(),
);
let mockPendingIds: string[] = [];
const mockSettle = jest.fn(
  async (..._args: unknown[]): Promise<Set<string>> => new Set(),
);

const mockSettleEdits = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('../notesSync', () => ({
  retryPendingPostDeletes: (hash: string) => mockRetryPendingPostDeletes(hash),
  getPendingPostDeleteIds: () => Promise.resolve([...mockPendingIds]),
  settleUnfinishedPublishes: (...args: unknown[]) => mockSettle(...args),
  settlePostEdits: (...args: unknown[]) => mockSettleEdits(...args),
  hafsVerseOfAnchor: (anchor: string) =>
    anchor.split(':').slice(0, 2).join(':'),
}));

const mockMyPosts = jest.fn();

jest.mock('@/services/auth/sdkClient', () => ({
  getQfSdk: () => ({
    quranReflect: {
      v1: {raw: {postsControllerGetLoggedinUserPosts: mockMyPosts}},
    },
  }),
}));

jest.mock('@/services/auth/qfOAuth', () => ({
  isSignedIn: () => Promise.resolve(true),
  refreshAfterUnauthorized: jest.fn(),
}));

const mockAddNote = jest.fn(async (verseKey: string) => ({
  id: `local-${verseKey}`,
  verseKey,
}));

const mockGetAllNotes = jest.fn(async (): Promise<unknown[]> => []);
const mockPatchNoteQfIds = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('@/services/verse-annotations/VerseAnnotationService', () => ({
  verseAnnotationService: {
    getAllNotes: () => mockGetAllNotes(),
    addNote: (verseKey: string) => mockAddNote(verseKey),
    patchNoteQfIds: (...args: unknown[]) => mockPatchNoteQfIds(...args),
  },
}));

import {syncQfPostsToLocal} from '../postsRestore';

function post(id: string, verse: number) {
  return {id, body: `body ${id}`, references: [{chapterId: 2, from: verse}]};
}

beforeEach(() => {
  mockNewSignIn = false;
  jest.clearAllMocks();
  mockPendingIds = [];
  mockGetAllNotes.mockResolvedValue([]);
  mockEnsureAccountVerified.mockResolvedValue({
    kind: 'ok',
    accountHash: 'hash-a',
    change: 'same',
  });
  mockMyPosts.mockResolvedValue({
    data: [post('post-42', 255), post('post-7', 1)],
    pages: 1,
  });
});

describe('posts pull', () => {
  it('retries the pending deletes before it reads the posts', async () => {
    await syncQfPostsToLocal();

    expect(mockRetryPendingPostDeletes).toHaveBeenCalledWith('hash-a');
    expect(
      mockRetryPendingPostDeletes.mock.invocationCallOrder[0],
    ).toBeLessThan(mockMyPosts.mock.invocationCallOrder[0]);
  });

  it('does not bring a queued post back as a reflection', async () => {
    mockPendingIds = ['post-42'];

    const result = await syncQfPostsToLocal();

    expect(result).toEqual({
      kind: 'ok',
      matched: 0,
      created: 1,
      alreadyLinked: 0,
    });
    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(mockAddNote).toHaveBeenCalledWith('2:1');
  });

  it('leaves the post of an unfinished publish alone (#2078)', async () => {
    mockSettle.mockResolvedValueOnce(new Set(['post-42']));

    await syncQfPostsToLocal();

    expect(mockSettle.mock.calls[0].slice(0, 2)).toEqual([
      'hash-a',
      [
        {id: 'post-42', body: 'body post-42', createdAt: undefined},
        {id: 'post-7', body: 'body post-7', createdAt: undefined},
      ],
    ]);
    expect(mockAddNote.mock.calls).toEqual([['2:1']]);
  });

  it('settles the unfinished publishes also with no post', async () => {
    mockMyPosts.mockResolvedValue({data: [], pages: 1});

    await syncQfPostsToLocal();

    expect(mockSettle).toHaveBeenCalledWith('hash-a', [], new Set());
  });

  it('links a post to a local note on a split-verse anchor', async () => {
    // A note on part of a split Hafs verse is stored at a word anchor
    // ("S:A:W"); the QF post names the whole verse ("S:A").
    mockGetAllNotes.mockResolvedValue([
      {id: 'note-split', verseKey: '2:255:4', content: 'body post-42'},
    ]);

    const result = await syncQfPostsToLocal();

    expect(mockPatchNoteQfIds).toHaveBeenCalledWith('note-split', {
      qfPostId: 'post-42',
    });
    expect(result).toMatchObject({kind: 'ok', matched: 1, created: 1});
    expect(mockAddNote).not.toHaveBeenCalledWith('2:255');
  });

  it('pulls nothing while the account check fails', async () => {
    mockEnsureAccountVerified.mockResolvedValue({
      kind: 'error',
      stage: 'userinfo',
      detail: 'network',
    });

    const result = await syncQfPostsToLocal();

    expect(result).toMatchObject({kind: 'error'});
    expect(mockMyPosts).not.toHaveBeenCalled();
  });
});

describe('#2106 — the saved edits', () => {
  it('get the posts of the pull and its start time', async () => {
    const before = Date.now();
    await syncQfPostsToLocal();

    const [hash, posts, pulledAt] = mockSettleEdits.mock.calls[0] as [
      string,
      {id: string; body: string}[],
      number,
    ];
    expect(hash).toBe('hash-a');
    expect(posts.length).toBeGreaterThan(0);
    expect(posts.every(p => typeof p.id === 'string')).toBe(true);
    expect(pulledAt).toBeGreaterThanOrEqual(before);
  });

  it('get the check for a new sign-in', async () => {
    await syncQfPostsToLocal();

    const newSignIn = mockSettleEdits.mock.calls[0][3] as () => boolean;
    expect(newSignIn()).toBe(false);
    mockNewSignIn = true;
    expect(newSignIn()).toBe(true);
    mockNewSignIn = false;
  });
});

describe('#1940 — a new sign-in during the posts pull', () => {
  it('inserts no post after it', async () => {
    mockGetAllNotes.mockResolvedValue([]);
    mockAddNote.mockImplementationOnce(async (verseKey: string) => {
      mockNewSignIn = true;
      return {id: `local-${verseKey}`, verseKey};
    });

    const result = await syncQfPostsToLocal();

    expect(result).toMatchObject({kind: 'error'});
    expect(mockAddNote).toHaveBeenCalledTimes(1);
  });
});
