// @ai
// TECH_DEBT #244 (H3) — delete and edit of a reflection from the posts pull.
//
// A row from the posts pull has a real `qfPostId` but no `qfNoteId` (the QF
// post has no link back to its note). Before H3, a delete returned early on
// the null `qfNoteId`, so the public post stayed on QF and came back on the
// next pull. An edit pushed the row as a new note and post, so QF showed two
// public posts. The Stage-2 review reordered the edit: the new post comes
// first, and the old post is deleted only after it exists. A failed delete
// goes to a pending-delete list that the posts pull retries. TECH_DEBT #256:
// an edit now goes to QF's edit endpoint first, and the create-then-delete
// flow runs only when that edit is not available. The QF calls, the local DB
// and Sentry are mocks; AsyncStorage is the package's jest mock.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type {VerseNote} from '@/types/verse-annotations';
import {QfApiError} from '../qfErrors';

const mockCalls: string[] = [];

const mockPatchNoteQfIds = jest.fn(
  (id: string, ids: {qfNoteId?: string | null; qfPostId?: string | null}) => {
    mockCalls.push(`patch ${id} ${JSON.stringify(ids)}`);
    const row = mockRows.get(id);
    if (row) mockRows.set(id, {...row, ...ids});
    return Promise.resolve();
  },
);

/** The rows of the local DB, for `getNoteById`. */
const mockRows = new Map<string, VerseNote>();

jest.mock('@/services/verse-annotations/VerseAnnotationService', () => ({
  verseAnnotationService: {
    getNoteById: (id: string) => Promise.resolve(mockRows.get(id) ?? null),
    patchNoteQfIds: (
      id: string,
      ids: {qfNoteId?: string | null; qfPostId?: string | null},
    ) => mockPatchNoteQfIds(id, ids),
  },
}));

const mockUnpublishNote = jest.fn((postId: string) => {
  mockCalls.push(`unpublish ${postId}`);
  return Promise.resolve();
});
const mockDeleteNote = jest.fn((noteId: string) => {
  mockCalls.push(`deleteNote ${noteId}`);
  return Promise.resolve();
});
const mockCreateNote = jest.fn((input: {body: string}) => {
  mockCalls.push(`createNote ${input.body}`);
  return Promise.resolve({id: 'new-note', body: input.body, ranges: []});
});
const mockPublishNote = jest.fn((noteId: string, _body?: string) => {
  mockCalls.push(`publish ${noteId}`);
  return Promise.resolve('new-post');
});
// TECH_DEBT #256: true = QF edited the post in place; false = the edit is not
// available, so the caller falls back to create-then-delete.
const mockEditPost = jest.fn<Promise<boolean>, [string, string]>();
function editPostAnswers(edited: boolean): void {
  mockEditPost.mockImplementation((postId: string, body: string) => {
    mockCalls.push(`editPost ${postId} ${body}`);
    return Promise.resolve(edited);
  });
}

jest.mock('../notes', () => ({
  verseKeyToRange: (k: string) => `${k}-${k}`,
  verseKeysToRange: (keys: string[]) => `${keys[0]}-${keys[keys.length - 1]}`,
  unpublishNote: (postId: string) => mockUnpublishNote(postId),
  deleteNote: (noteId: string) => mockDeleteNote(noteId),
  createNote: (input: {body: string}) => mockCreateNote(input),
  publishNote: (noteId: string, body: string) => mockPublishNote(noteId, body),
  updateNote: (noteId: string, patch: {body?: string}) => {
    mockCalls.push(`updateNote ${noteId} ${patch.body}`);
    return Promise.resolve({});
  },
  editPost: (postId: string, body: string) => mockEditPost(postId, body),
}));

jest.mock('@/services/auth/qfOAuth', () => ({
  isSignedIn: () => Promise.resolve(true),
}));

const mockCaptureException = jest.fn();

jest.mock('@sentry/react-native', () => ({
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

import {
  getPendingPostDeleteIds,
  PENDING_POST_EDITS_KEY,
  pushEditOfUnlinkedNoteToQf,
  pushLocalNoteToQf,
  pushNoteEdit,
  retryPendingPostDeletes,
  settlePostEdits,
  settleUnfinishedPublishes,
  syncDeleteToQf,
  UNFINISHED_PUBLISHES_KEY,
} from '../notesSync';

/** The publishes in storage whose end the app did not see (#2078). */
async function unfinished(): Promise<Record<string, unknown>[]> {
  return JSON.parse(
    (await AsyncStorage.getItem(UNFINISHED_PUBLISHES_KEY)) ?? '[]',
  );
}

function note(overrides: Partial<VerseNote>): VerseNote {
  return {
    id: 'local-1',
    verseKey: '2:255',
    surahNumber: 2,
    ayahNumber: 255,
    content: 'Original reflection',
    createdAt: 1,
    updatedAt: 1,
    qfNoteId: null,
    qfPostId: null,
    ...overrides,
  };
}

const pulledReflection = note({qfPostId: 'post-42'});

beforeEach(async () => {
  mockCalls.length = 0;
  mockRows.clear();
  jest.clearAllMocks();
  editPostAnswers(true);
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@qariah:qfAccountHash', 'hash-a');
});

/** A network error as withQfCall reports it (retryable). */
function networkError(): QfApiError {
  return new QfApiError('QF /v1/posts failed: network', 0, '/v1/posts');
}

describe('H3 — delete of a pulled reflection', () => {
  it('deletes the public post by the id from the pull', async () => {
    await syncDeleteToQf(pulledReflection);

    expect(mockCalls).toEqual(['unpublish post-42']);
  });

  // QF keeps the post when its note goes (prelive, 2026-12-26, #2078).
  it('deletes the post and the QF note of a published note', async () => {
    await syncDeleteToQf(note({qfNoteId: 'note-7', qfPostId: 'post-7'}));

    expect(mockCalls).toEqual(['unpublish post-7', 'deleteNote note-7']);
  });

  it('queues the post of a published note when its delete fails', async () => {
    mockUnpublishNote.mockRejectedValueOnce(networkError());

    await syncDeleteToQf(note({qfNoteId: 'note-7', qfPostId: 'post-7'}));

    expect(mockCalls).toEqual(['deleteNote note-7']);
    expect(await getPendingPostDeleteIds()).toEqual(['post-7']);
  });

  it('deletes a private synced note, with no post call', async () => {
    await syncDeleteToQf(note({qfNoteId: 'note-7'}));

    expect(mockCalls).toEqual(['deleteNote note-7']);
  });

  it('uses the post id of the row when the copy still has the placeholder', async () => {
    mockRows.set('local-1', note({qfNoteId: 'note-7', qfPostId: 'post-7'}));

    await syncDeleteToQf(note({qfPostId: 'pending:local-1'}));

    expect(mockCalls).toEqual(['unpublish post-7', 'deleteNote note-7']);
  });

  it('sends nothing for a local-only note', async () => {
    await syncDeleteToQf(note({}));

    expect(mockCalls).toEqual([]);
  });
});

describe('H3 — delete of a pulled reflection that fails', () => {
  it('queues the post for a later delete', async () => {
    mockUnpublishNote.mockRejectedValueOnce(networkError());

    await syncDeleteToQf(pulledReflection);

    expect(await getPendingPostDeleteIds()).toEqual(['post-42']);
  });
});

describe('TECH_DEBT #256 — edit of a pulled reflection in place', () => {
  it('edits the post in place and keeps the row linked to it', async () => {
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {
      publish: true,
    });

    expect(mockCalls).toEqual(['editPost post-42 Edited reflection']);
    expect(mockCreateNote).not.toHaveBeenCalled();
    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(mockPatchNoteQfIds).not.toHaveBeenCalled();
  });

  it('changes nothing when the edit fails with another error', async () => {
    mockEditPost.mockRejectedValueOnce(networkError());
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await expect(
      pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {publish: true}),
    ).rejects.toThrow('network');

    expect(mockCreateNote).not.toHaveBeenCalled();
    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(mockPatchNoteQfIds).not.toHaveBeenCalled();
  });

  it('does not edit when the user unpublishes', async () => {
    await pushEditOfUnlinkedNoteToQf(pulledReflection, pulledReflection, {
      publish: false,
    });

    expect(mockEditPost).not.toHaveBeenCalled();
  });
});

describe('H3 — edit of a pulled reflection (fallback: no edit in place)', () => {
  beforeEach(() => {
    editPostAnswers(false);
  });

  it('makes the new post first, then deletes the old post', async () => {
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {
      publish: true,
    });

    expect(mockCalls).toEqual([
      'editPost post-42 Edited reflection',
      'createNote Edited reflection',
      'publish new-note',
      'patch local-1 {"qfNoteId":"new-note","qfPostId":"new-post"}',
      'unpublish post-42',
    ]);
    expect(await getPendingPostDeleteIds()).toEqual([]);
  });

  it('leaves the old post public and linked when the create fails', async () => {
    mockCreateNote.mockRejectedValueOnce(networkError());
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await expect(
      pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {publish: true}),
    ).rejects.toThrow('network');

    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(mockPatchNoteQfIds).not.toHaveBeenCalled();
  });

  it('keeps the new note when the publish has no clear end (#2078)', async () => {
    mockPublishNote.mockRejectedValueOnce(networkError());
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await expect(
      pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {publish: true}),
    ).rejects.toThrow('network');

    expect(mockDeleteNote).not.toHaveBeenCalled();
    expect(await unfinished()).toHaveLength(1);
  });

  it('removes the new note and keeps the old post when QF refuses the publish', async () => {
    mockPublishNote.mockRejectedValueOnce(
      new QfApiError('QF failed: 422', 422, '/notes/publish'),
    );
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await expect(
      pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {publish: true}),
    ).rejects.toThrow('422');

    expect(mockDeleteNote).toHaveBeenCalledWith('new-note');
    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(mockPatchNoteQfIds).not.toHaveBeenCalled();
  });

  it('keeps the new post and queues the old one when its delete fails', async () => {
    mockUnpublishNote.mockRejectedValueOnce(networkError());
    const edited = {...pulledReflection, content: 'Edited reflection'};

    await pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {
      publish: true,
    });

    expect(mockPatchNoteQfIds).toHaveBeenLastCalledWith('local-1', {
      qfNoteId: 'new-note',
      qfPostId: 'new-post',
    });
    expect(await getPendingPostDeleteIds()).toEqual(['post-42']);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the text and the publish state did not change', async () => {
    const edited = {...pulledReflection, content: '  Original reflection '};

    await pushEditOfUnlinkedNoteToQf(pulledReflection, edited, {
      publish: true,
    });

    expect(mockCalls).toEqual([]);
  });

  it('unpublishes: deletes the post and keeps a private QF note', async () => {
    await pushEditOfUnlinkedNoteToQf(pulledReflection, pulledReflection, {
      publish: false,
    });

    expect(mockCalls[0]).toBe('unpublish post-42');
    expect(mockCreateNote).toHaveBeenCalledTimes(1);
    expect(mockPublishNote).not.toHaveBeenCalled();
    expect(mockPatchNoteQfIds).toHaveBeenLastCalledWith('local-1', {
      qfNoteId: 'new-note',
      qfPostId: null,
    });
  });

  it('changes nothing when the unpublish delete fails', async () => {
    mockUnpublishNote.mockRejectedValueOnce(networkError());

    await expect(
      pushEditOfUnlinkedNoteToQf(pulledReflection, pulledReflection, {
        publish: false,
      }),
    ).rejects.toThrow('network');

    expect(mockCreateNote).not.toHaveBeenCalled();
    expect(mockPatchNoteQfIds).not.toHaveBeenCalled();
  });

  it('still pushes a note made before sign-in, as before', async () => {
    const local = note({content: 'Made offline'});

    await pushEditOfUnlinkedNoteToQf(local, local, {publish: false});

    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(mockCalls).toContain('createNote Made offline');
  });
});

describe('H3 — retry of the pending post deletes', () => {
  async function queue(postId: string, accountHash: string | null) {
    const raw = await AsyncStorage.getItem('@qariah:qfPostDeletesPending');
    const entries = raw ? JSON.parse(raw) : [];
    entries.push({postId, accountHash, queuedAt: 1});
    await AsyncStorage.setItem(
      '@qariah:qfPostDeletesPending',
      JSON.stringify(entries),
    );
  }

  it('deletes the queued posts of the account and empties the list', async () => {
    await queue('post-1', 'hash-a');

    await retryPendingPostDeletes('hash-a');

    expect(mockCalls).toEqual(['unpublish post-1']);
    expect(await getPendingPostDeleteIds()).toEqual([]);
  });

  it('keeps a post after a retryable error, drops it after a 404', async () => {
    await queue('post-1', 'hash-a');
    await queue('post-2', 'hash-a');
    mockUnpublishNote
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(
        new QfApiError('QF /v1/posts failed: 404', 404, '/v1/posts'),
      );

    await retryPendingPostDeletes('hash-a');

    expect(await getPendingPostDeleteIds()).toEqual(['post-1']);
  });

  it('never tries a post of another account', async () => {
    await queue('post-b', 'hash-b');

    await retryPendingPostDeletes('hash-a');

    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(await getPendingPostDeleteIds()).toEqual(['post-b']);
  });
});

describe('#2078 — a delete or an edit while the publish runs', () => {
  /** Holds the next call of a QF mock open until `release` or `fail`. */
  function hold(mock: jest.Mock, value: unknown) {
    let release: () => void = () => undefined;
    let fail: (e: Error) => void = () => undefined;
    mock.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          release = () => resolve(value);
          fail = reject;
        }),
    );
    return {release: () => release(), fail: (e: Error) => fail(e)};
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const reflection = note({content: 'First text'});
  const publish = () => {
    mockRows.set('local-1', reflection);
    return pushLocalNoteToQf(reflection, {publish: true});
  };
  /** The note sheet: the QF side first, then the local delete. */
  const deleteNow = async () => {
    await syncDeleteToQf(mockRows.get('local-1') ?? reflection);
    mockRows.delete('local-1');
  };
  const editNow = async (content: string) => {
    const before = mockRows.get('local-1') ?? reflection;
    mockRows.set('local-1', {...before, content});
    await pushNoteEdit(before, {publish: true});
  };

  it('delete during the publish: the post goes when it ends', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    const push = publish();
    await settle();
    await deleteNow();
    expect(mockDeleteNote).toHaveBeenCalledWith('new-note');
    expect(mockUnpublishNote).not.toHaveBeenCalled();
    // In storage, because the app can close now.
    expect(await unfinished()).toEqual([
      expect.objectContaining({
        noteId: 'local-1',
        text: 'First text',
        deleted: true,
      }),
    ]);

    qf.release();
    expect(await push).toEqual({qfNoteId: null, qfPostId: null});

    expect(mockUnpublishNote.mock.calls).toEqual([['new-post']]);
    expect(await unfinished()).toEqual([]);
    expect(await getPendingPostDeleteIds()).toEqual([]);
  });

  it('delete during the create: nothing is published', async () => {
    const qf = hold(mockCreateNote, {id: 'new-note', body: '', ranges: []});
    const push = publish();
    await settle();
    await deleteNow();
    qf.release();
    await push;

    expect(mockPublishNote).not.toHaveBeenCalled();
    expect(mockDeleteNote).toHaveBeenCalledWith('new-note');
    expect(await unfinished()).toEqual([]);
  });

  it('queues the post when its delete fails after the publish', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    mockUnpublishNote.mockRejectedValueOnce(networkError());
    const push = publish();
    await settle();
    await deleteNow();
    qf.release();
    await push;

    expect(await getPendingPostDeleteIds()).toEqual(['new-post']);
  });

  it('keeps the unfinished delete when the publish ends with a timeout', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    const push = publish();
    await settle();
    await deleteNow();
    qf.fail(networkError());

    await expect(push).rejects.toThrow('network');
    expect(mockDeleteNote).toHaveBeenCalledWith('new-note');
    expect(await unfinished()).toEqual([
      expect.objectContaining({deleted: true}),
    ]);
  });

  it('a timeout keeps the placeholder: the next posts pull decides', async () => {
    mockPublishNote.mockRejectedValueOnce(networkError());

    await expect(publish()).rejects.toThrow('network');

    expect(mockRows.get('local-1')?.qfPostId).toBe('pending:local-1');
    expect(await unfinished()).toHaveLength(1);
  });

  it('a refused publish goes back to Personal Notes, with the newest text', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    const push = publish();
    await settle();
    await editNow('Second text');
    qf.fail(new QfApiError('QF failed: 422', 422, '/notes/publish'));

    await expect(push).rejects.toThrow('422');
    expect(mockRows.get('local-1')).toMatchObject({
      qfNoteId: 'new-note',
      qfPostId: null,
    });
    expect(mockCalls).toContain('updateNote new-note Second text');
    expect(await unfinished()).toEqual([]);
  });

  it('edit during the publish: one note and one post, with the new text', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    const push = publish();
    await settle();
    await editNow('Second text');
    qf.release();
    await push;

    expect(mockCreateNote).toHaveBeenCalledTimes(1);
    expect(mockPublishNote).toHaveBeenCalledTimes(1);
    expect(mockCalls.slice(-2)).toEqual([
      'editPost new-post Second text',
      'updateNote new-note Second text',
    ]);
  });

  it('delete while a new text goes out and fails: the post still goes', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    const edit = hold(mockEditPost, true);
    const push = publish();
    await settle();
    await editNow('Second text');
    qf.release();
    await settle();
    await deleteNow();
    edit.fail(networkError());

    expect(await push).toEqual({qfNoteId: null, qfPostId: null});
    expect(mockUnpublishNote).toHaveBeenCalledWith('new-post');
  });

  it('edit during the create: publishes only the new text', async () => {
    const qf = hold(mockCreateNote, {id: 'new-note', body: '', ranges: []});
    const push = publish();
    await settle();
    await editNow('Second text');
    qf.release();
    await push;

    expect(mockCalls).toContain('updateNote new-note Second text');
    expect(mockEditPost).not.toHaveBeenCalled();
    expect(mockPublishNote).toHaveBeenCalledTimes(1);
    expect(mockPublishNote).toHaveBeenCalledWith('new-note', 'Second text');
  });

  it('saves the QF note id before the publish ends', async () => {
    const qf = hold(mockPublishNote, 'new-post');
    const push = publish();
    await settle();
    expect(mockRows.get('local-1')).toMatchObject({
      qfNoteId: 'new-note',
      qfPostId: 'pending:local-1',
    });
    qf.release();
    await push;
  });
});

describe('#2078 — the app closed before the publish ended', () => {
  const started = Date.parse('2026-12-26T12:00:00Z');
  const mine = {
    id: 'post-1',
    body: 'My text',
    createdAt: '2026-12-26T12:00:02.000Z',
  };
  const none = new Set<string>();
  const row = note({
    content: 'My text',
    qfNoteId: 'note-1',
    qfPostId: 'pending:local-1',
  });
  let now: jest.SpyInstance;

  beforeEach(async () => {
    now = jest.spyOn(Date, 'now').mockReturnValue(started + 60_000);
    mockRows.set('local-1', row);
    await AsyncStorage.setItem(
      UNFINISHED_PUBLISHES_KEY,
      JSON.stringify([
        {
          noteId: 'local-1',
          qfNoteId: 'note-1',
          text: 'My text',
          startedAt: started,
          accountHash: 'hash-a',
        },
      ]),
    );
  });
  afterEach(() => now.mockRestore());

  const deleteNote = async () => {
    await syncDeleteToQf(row);
    mockRows.delete('local-1');
  };
  /** The edit after the link is not awaited. */
  const settleEdit = () => new Promise(resolve => setTimeout(resolve, 5));

  it('a deleted note: finds the post by its text and deletes it', async () => {
    await deleteNote();
    expect(mockCalls).toEqual(['deleteNote note-1']);

    const settled = await settleUnfinishedPublishes('hash-a', [mine], none);

    expect([...settled]).toEqual(['post-1']);
    expect(mockCalls).toContain('unpublish post-1');
    expect(await unfinished()).toEqual([]);
  });

  it('a note that stays: links the post', async () => {
    await settleUnfinishedPublishes('hash-a', [mine], none);
    await settleEdit();

    expect(mockCalls).toEqual([
      'patch local-1 {"qfNoteId":"note-1","qfPostId":"post-1"}',
    ]);
    expect(await unfinished()).toEqual([]);
  });

  it('an edited note: links the post of the old text and sends the new text', async () => {
    mockRows.set('local-1', {...row, content: 'New text'});

    await settleUnfinishedPublishes('hash-a', [mine], none);
    await settleEdit();

    expect(mockCalls.slice(1)).toEqual([
      'editPost post-1 New text',
      'updateNote note-1 New text',
    ]);
  });

  it('two pulls at the same time never delete the linked post', async () => {
    await Promise.all([
      settleUnfinishedPublishes('hash-a', [mine], none),
      settleUnfinishedPublishes('hash-a', [mine], none),
    ]);
    await settleEdit();

    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(mockRows.get('local-1')?.qfPostId).toBe('post-1');
  });

  it('two unfinished publishes of one deleted note: both posts go', async () => {
    const [first] = await unfinished();
    await AsyncStorage.setItem(
      UNFINISHED_PUBLISHES_KEY,
      JSON.stringify([
        first,
        {...first, text: 'New text', startedAt: started + 5_000},
      ]),
    );
    await deleteNote();

    await settleUnfinishedPublishes(
      'hash-a',
      [mine, {...mine, id: 'post-2', body: 'New text'}],
      none,
    );

    expect(mockUnpublishNote.mock.calls).toEqual([['post-1'], ['post-2']]);
    expect(await unfinished()).toEqual([]);
  });

  it('an edited and then deleted note: still deletes the post of the old text', async () => {
    mockRows.set('local-1', {...row, content: 'New text'});
    await deleteNote();

    await settleUnfinishedPublishes('hash-a', [mine], none);

    expect(mockUnpublishNote).toHaveBeenCalledWith('post-1');
  });

  it.each([
    ['an older post', {...mine, createdAt: '2026-12-26T11:00:00Z'}, none],
    ['a much newer post', {...mine, createdAt: '2026-12-26T13:00:00Z'}, none],
    ['a post with no date', {...mine, createdAt: undefined}, none],
    ['a post with another text', {...mine, body: 'My text 2'}, none],
    ['the post of another local note', mine, new Set(['post-1'])],
  ])('never deletes %s', async (_name, post, linked) => {
    await deleteNote();

    await settleUnfinishedPublishes('hash-a', [post], linked);

    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(await unfinished()).toHaveLength(1);
  });

  it('does nothing for another account', async () => {
    await deleteNote();

    await settleUnfinishedPublishes('hash-b', [mine], none);

    expect(mockUnpublishNote).not.toHaveBeenCalled();
    expect(await unfinished()).toHaveLength(1);
  });

  it('a row that an account change removed: the post stays', async () => {
    mockRows.delete('local-1');

    await settleUnfinishedPublishes('hash-a', [mine], none);

    expect(mockCalls).toEqual([]);
    expect(await unfinished()).toEqual([]);
  });

  it('no post after 10 minutes: the note goes back to Personal Notes', async () => {
    await settleUnfinishedPublishes('hash-a', [], none);
    expect(mockCalls).toEqual([]);

    now.mockReturnValue(started + 601_000);
    await settleUnfinishedPublishes('hash-a', [], none);

    expect(mockCalls).toEqual(['patch local-1 {"qfPostId":null}']);
    expect(await unfinished()).toEqual([]);
  });

  it('queues the post when its delete fails', async () => {
    await deleteNote();
    mockUnpublishNote.mockRejectedValueOnce(networkError());

    await settleUnfinishedPublishes('hash-a', [mine], none);

    expect(await getPendingPostDeleteIds()).toEqual(['post-1']);
  });

  it('leaves a publish that still runs to its push', async () => {
    let release: (id: string) => void = () => undefined;
    mockPublishNote.mockImplementationOnce(
      () => new Promise(resolve => (release = resolve)),
    );
    const push = pushLocalNoteToQf(note({content: 'My text'}), {publish: true});
    await settleEdit();
    now.mockReturnValue(started + 60_000);
    const post = {...mine, createdAt: '2026-12-26T12:01:01Z'};

    const settled = await settleUnfinishedPublishes('hash-a', [post], none);

    // The pull must not make a second row from the post.
    expect([...settled]).toEqual(['post-1']);
    expect(mockRows.get('local-1')?.qfPostId).toBe('pending:local-1');
    release('post-1');
    expect((await push).qfPostId).toBe('post-1');
  });
});

describe('#2090 — edit of a published note', () => {
  const before = note({qfNoteId: 'note-7', qfPostId: 'post-7'});

  it('sends the new text to the public post and to the QF note', async () => {
    mockRows.set('local-1', {...before, content: 'New text'});

    await pushNoteEdit(before, {publish: true});

    expect(mockCalls).toEqual([
      'editPost post-7 New text',
      'updateNote note-7 New text',
    ]);
  });

  it('with no edit in place: publishes again, then deletes the old post', async () => {
    editPostAnswers(false);
    mockRows.set('local-1', {...before, content: 'New text'});

    await pushNoteEdit(before, {publish: true});

    expect(mockCalls).toEqual([
      'editPost post-7 New text',
      'updateNote note-7 New text',
      'publish note-7',
      'patch local-1 {"qfNoteId":"note-7","qfPostId":"new-post"}',
      'unpublish post-7',
    ]);
  });

  it('a delete while the edit publishes again removes the new post too', async () => {
    editPostAnswers(false);
    let release: (id: string) => void = () => undefined;
    mockPublishNote.mockImplementationOnce(
      () => new Promise(resolve => (release = resolve)),
    );
    mockRows.set('local-1', {...before, content: 'New text'});
    const edit = pushNoteEdit(before, {publish: true});
    await new Promise(resolve => setTimeout(resolve, 5));

    await syncDeleteToQf(before);
    mockRows.delete('local-1');
    release('new-post');
    await edit;

    expect(mockUnpublishNote).toHaveBeenCalledWith('post-7');
    expect(mockUnpublishNote).toHaveBeenCalledWith('new-post');
    expect(await unfinished()).toEqual([]);
  });

  it('a second edit while the first one runs: the last text wins', async () => {
    mockRows.set('local-1', {...before, content: 'Text 2'});
    const first = pushNoteEdit(before, {publish: true});
    mockRows.set('local-1', {...before, content: 'Text 3'});
    await pushNoteEdit({...before, content: 'Text 2'}, {publish: true});
    await first;

    expect(mockCalls.filter(c => c.startsWith('editPost')).pop()).toBe(
      'editPost post-7 Text 3',
    );
  });

  it('uses the QF ids of the row, not of the older copy', async () => {
    mockRows.set('local-1', {...before, content: 'New text'});

    await pushNoteEdit(note({qfPostId: 'pending:local-1'}), {publish: true});

    expect(mockCreateNote).not.toHaveBeenCalled();
    expect(mockCalls[0]).toBe('editPost post-7 New text');
  });

  it('sends nothing when nothing changed', async () => {
    mockRows.set('local-1', before);

    await pushNoteEdit(before, {publish: true});

    expect(mockCalls).toEqual([]);
  });

  it('a private note updates only the QF note', async () => {
    const own = note({qfNoteId: 'note-7'});
    mockRows.set('local-1', {...own, content: 'New text'});

    await pushNoteEdit(own, {publish: false});

    expect(mockCalls).toEqual(['updateNote note-7 New text']);
  });

  it('an unpublish deletes the post', async () => {
    mockRows.set('local-1', before);

    await pushNoteEdit(before, {publish: false});

    expect(mockCalls[0]).toBe('unpublish post-7');
  });
});

describe('#2106 — an edit of a public post that fails', () => {
  const before = note({qfNoteId: 'note-7', qfPostId: 'post-7'});
  const LATER = () => Date.now() + 1000;

  async function saved(): Promise<Record<string, unknown>[]> {
    return JSON.parse(
      (await AsyncStorage.getItem(PENDING_POST_EDITS_KEY)) ?? '[]',
    );
  }

  /** Edits the row to `text`, with no network. */
  async function failedEdit(from: VerseNote, text: string): Promise<VerseNote> {
    const edited = {...from, content: text};
    mockRows.set('local-1', edited);
    mockEditPost.mockRejectedValueOnce(networkError());
    await expect(pushNoteEdit(from, {publish: true})).rejects.toThrow();
    return edited;
  }

  /** The posts pull, and the edits that it starts. */
  async function pull(
    body: string,
    hash = 'hash-a',
    at = LATER(),
    newSignIn = () => false,
  ) {
    mockCalls.length = 0;
    await settlePostEdits(hash, [{id: 'post-7', body}], at, newSignIn);
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  it('goes out again at the next posts pull, one time', async () => {
    await failedEdit(before, 'New text');
    expect(await saved()).toMatchObject([
      {
        noteId: 'local-1',
        postId: 'post-7',
        texts: ['Original reflection', 'New text'],
        accountHash: 'hash-a',
      },
    ]);

    await pull('Original reflection');

    expect(mockCalls).toEqual([
      'editPost post-7 New text',
      'updateNote note-7 New text',
    ]);
    expect(await saved()).toEqual([]);
  });

  it('a pulled reflection with no QF note goes out again too', async () => {
    await failedEdit(pulledReflection, 'New text');
    mockCalls.length = 0;
    await settlePostEdits(
      'hash-a',
      [{id: 'post-42', body: 'Original reflection'}],
      LATER(),
      () => false,
    );
    await new Promise(resolve => setTimeout(resolve, 5));

    expect(mockCalls).toEqual(['editPost post-42 New text']);
    expect(await saved()).toEqual([]);
  });

  it('never replaces a text that the user wrote on QuranReflect', async () => {
    await failedEdit(before, 'New text');

    await pull('Text from the website');

    expect(mockCalls).toEqual([]);
    expect(await saved()).toEqual([]);
  });

  it('two failed edits, and the first one arrived: sends the last text', async () => {
    const second = await failedEdit(before, 'Text 2');
    await failedEdit(second, 'Text 3');

    await pull('Text 2');

    expect(mockCalls[0]).toBe('editPost post-7 Text 3');
  });

  it('the edit arrived, but its answer did not: updates only the QF note', async () => {
    await failedEdit(before, 'New text');

    await pull('New text');

    expect(mockCalls).toEqual(['updateNote note-7 New text']);
    expect(await saved()).toEqual([]);
  });

  it('stays saved when the second try fails', async () => {
    await failedEdit(before, 'New text');
    mockEditPost.mockRejectedValueOnce(networkError());

    await pull('Original reflection');

    expect(await saved()).toHaveLength(1);
  });

  it('an edit that works, or that QF refuses, is not saved', async () => {
    mockRows.set('local-1', {...before, content: 'New text'});
    await pushNoteEdit(before, {publish: true});
    expect(await saved()).toEqual([]);

    mockEditPost.mockRejectedValueOnce(
      new QfApiError('QF /v1/posts failed: 422', 422, '/v1/posts'),
    );
    await expect(pushNoteEdit(before, {publish: true})).rejects.toThrow();
    expect(await saved()).toEqual([]);
  });

  it('is on disk before QF answers, so an app close does not lose it', async () => {
    let release: (edited: boolean) => void = () => undefined;
    mockEditPost.mockImplementationOnce(
      () => new Promise(resolve => (release = resolve)),
    );
    mockRows.set('local-1', {...before, content: 'New text'});
    const edit = pushNoteEdit(before, {publish: true});
    await new Promise(resolve => setTimeout(resolve, 5));

    expect(await saved()).toHaveLength(1);
    release(true);
    await edit;
    expect(await saved()).toEqual([]);
  });

  it('an edit that waits for a publish is saved when the publish ends', async () => {
    let release: (id: string) => void = () => undefined;
    mockPublishNote.mockImplementationOnce(
      () => new Promise(resolve => (release = resolve)),
    );
    const own = note({});
    mockRows.set('local-1', own);
    const push = pushLocalNoteToQf(own, {publish: true});
    await new Promise(resolve => setTimeout(resolve, 5));
    mockRows.set('local-1', {
      ...(mockRows.get('local-1') as VerseNote),
      content: 'New text',
    });
    await pushNoteEdit(own, {publish: true});
    mockEditPost.mockRejectedValueOnce(networkError());
    release('post-7');
    await expect(push).rejects.toThrow();

    await pull('Original reflection');

    expect(mockCalls[0]).toBe('editPost post-7 New text');
  });

  it('leaves the edits of another account, and an edit newer than the pull', async () => {
    await failedEdit(before, 'New text');

    await pull('Original reflection', 'hash-b');
    await pull('Original reflection', 'hash-a', Date.now() - 1000);

    expect(mockCalls).toEqual([]);
    expect(await saved()).toHaveLength(1);
  });

  it('sends nothing after a new sign-in', async () => {
    await failedEdit(before, 'New text');

    await pull('Original reflection', 'hash-a', LATER(), () => true);

    expect(mockCalls).toEqual([]);
    expect(await saved()).toHaveLength(1);
  });

  it('never publishes a text that the user saved as private', async () => {
    const edited = await failedEdit(before, 'New text');
    // Offline: the unpublish fails too, so the row keeps its post.
    mockRows.set('local-1', {...edited, content: 'Private text'});
    mockUnpublishNote.mockRejectedValueOnce(networkError());
    await expect(pushNoteEdit(edited, {publish: false})).rejects.toThrow();
    expect(await saved()).toEqual([]);

    await pull('Original reflection');
    expect(mockCalls).toEqual([]);
  });

  it('does not send a row text that no public save has', async () => {
    await failedEdit(before, 'New text');
    // The editor wrote the row, and its sync did not start yet.
    mockRows.set('local-1', {...before, content: 'Private text'});

    await pull('Original reflection');

    expect(mockCalls).toEqual([]);
  });

  it('an edit at the start of the second try goes out too', async () => {
    const edited = await failedEdit(before, 'New text');
    mockCalls.length = 0;
    const settle = settlePostEdits(
      'hash-a',
      [{id: 'post-7', body: 'Original reflection'}],
      LATER(),
      () => false,
    );
    await settle;
    // The try runs now, and it did not read the row yet.
    mockRows.set('local-1', {...edited, content: 'Text 3'});
    await pushNoteEdit(edited, {publish: true});
    await new Promise(resolve => setTimeout(resolve, 5));

    expect(mockCalls.filter(c => c.startsWith('editPost')).pop()).toBe(
      'editPost post-7 Text 3',
    );
    expect(await saved()).toEqual([]);
  });

  it('a private save during the second try deletes the post', async () => {
    const edited = await failedEdit(before, 'New text');
    let release: (done: boolean) => void = () => undefined;
    mockEditPost.mockImplementationOnce(
      () => new Promise(resolve => (release = resolve)),
    );
    await pull('Original reflection');
    mockRows.set('local-1', {...edited, content: 'Private text'});
    await pushNoteEdit(edited, {publish: false});
    release(true);
    await new Promise(resolve => setTimeout(resolve, 5));

    expect(mockEditPost).not.toHaveBeenCalledWith('post-7', 'Private text');
    expect(mockCalls).toContain('unpublish post-7');
    expect(mockRows.get('local-1')?.qfPostId).toBeNull();
  });

  it('a private save during the first publish deletes the post', async () => {
    let release: (id: string) => void = () => undefined;
    mockPublishNote.mockImplementationOnce(
      () => new Promise(resolve => (release = resolve)),
    );
    const own = note({});
    mockRows.set('local-1', own);
    const push = pushLocalNoteToQf(own, {publish: true});
    await new Promise(resolve => setTimeout(resolve, 5));
    mockRows.set('local-1', {
      ...(mockRows.get('local-1') as VerseNote),
      content: 'Private text',
    });
    await pushNoteEdit(own, {publish: false});
    release('post-7');

    expect((await push).qfPostId).toBeNull();
    expect(mockEditPost).not.toHaveBeenCalled();
    expect(mockCalls).toContain('unpublish post-7');
    expect(await saved()).toEqual([]);
  });

  it('a post that QF cannot edit is never published again', async () => {
    await failedEdit(pulledReflection, 'New text');
    mockCalls.length = 0;
    editPostAnswers(false);
    await settlePostEdits(
      'hash-a',
      [{id: 'post-42', body: 'Original reflection'}],
      LATER(),
      () => false,
    );
    await new Promise(resolve => setTimeout(resolve, 5));

    expect(mockCreateNote).not.toHaveBeenCalled();
    expect(mockPublishNote).not.toHaveBeenCalled();
    expect(await saved()).toEqual([]);
  });

  it('a delete forgets the saved edit first', async () => {
    const edited = await failedEdit(before, 'New text');
    await syncDeleteToQf(edited);

    expect(await saved()).toEqual([]);
  });

  it('forgets the edit of a note that is deleted or private now', async () => {
    await failedEdit(before, 'New text');
    mockRows.set('local-1', {...before, qfPostId: null});

    await pull('Original reflection');

    expect(mockCalls).toEqual([]);
    expect(await saved()).toEqual([]);
  });
});
