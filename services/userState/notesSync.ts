/**
 * Sprint 18 / Slice B — orchestration between local notes (SQLite via
 * `VerseAnnotationDatabaseService`) and QF Notes (via `notes.ts` SDK
 * wrapper).
 *
 * `notes.ts` is the thin SDK adapter; `notesSync.ts` is the
 * local-DB-aware glue that decides whether to push to QF based on
 * auth state and patches the local row with returned QF ids.
 *
 * Callers (`components/sheets/verse-actions/NoteContent.tsx`,
 * `components/sheets/VerseNoteSheet.tsx`, plus the upcoming delete-sync
 * call from any "delete note" handler) should reach for these helpers
 * rather than calling `notes.ts` directly — that keeps the local-first
 * vs server-first decision in one place.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Sentry from '@sentry/react-native';
import type {VerseNote} from '@/types/verse-annotations';
import {verseAnnotationService} from '@/services/verse-annotations/VerseAnnotationService';
import * as qfNotes from './notes';
import * as Auth from '@/services/auth/qfOAuth';
import {getStoredAccountHash} from './accountKeys'; // @ai
import {isQfErrorRetryable, QfApiError} from './qfErrors'; // @ai

/**
 * The Hafs verse ("S:A") of a stored note anchor. Since upstream's rewayah
 * verse units (Bayaan #329, absorbed Sprint 45 Pass A), a note on part of a
 * split Hafs verse is anchored at a word ("1:7:5" for Warsh 1:7). QF ranges
 * name whole verses, so the note syncs on the Hafs verse that holds it.
 */
export function hafsVerseOfAnchor(anchor: string): string {
  const [surah, ayah] = anchor.split(':');
  return `${surah}:${ayah}`;
}

export function buildRanges(
  note: Pick<VerseNote, 'verseKey' | 'verseKeys'>,
): string[] {
  if (note.verseKeys && note.verseKeys.length > 0) {
    return [qfNotes.verseKeysToRange(note.verseKeys.map(hafsVerseOfAnchor))];
  }
  return [qfNotes.verseKeyToRange(hafsVerseOfAnchor(note.verseKey))];
}

/**
 * Push a freshly-created (or unsynced) local note up to QF. Optionally
 * publish in the same pass. Patches the local row with returned ids.
 *
 * Silently no-ops when the user is signed out (notes stay local-only,
 * matching Bayaan upstream behavior).
 *
 * Errors from QF surface to the caller — the local note is already
 * created either way, so a failure here doesn't lose the user's content.
 */
/**
 * Sprint 21 round-5.4 — optimistic-publish placeholder.
 *
 * QF Hydra's `/auth/v1/notes/{id}/publish` endpoint takes ~15-20 seconds
 * to return (measured on prelive 2026-05-21 — createNote ~0.5s,
 * publishNote ~19s). Awaiting the full round-trip blocks the UI for
 * the whole window and the app appears frozen.
 *
 * Solution: when the user requests publish, IMMEDIATELY write a
 * `pending:<localId>` placeholder into `qf_post_id` so the
 * Reflections-collection filter (`!!qfPostId`) treats the note as
 * a Reflection from the moment of save. The sheet closes instantly.
 * In the background we run createNote + publishNote, then patch the
 * real `qfPostId` (or clear the placeholder on failure — note then
 * falls back to Personal Notes).
 *
 * The placeholder uses a `pending:` prefix so any downstream code that
 * uses qfPostId for QF API calls (e.g. `quranReflect.v1.posts.remove`
 * on unpublish) can detect + short-circuit if the publish is still
 * in-flight.
 */
const PENDING_PREFIX = 'pending:';
export function isPendingPostId(qfPostId: string | null | undefined): boolean {
  return typeof qfPostId === 'string' && qfPostId.startsWith(PENDING_PREFIX);
}

// @ai-start
/**
 * #2078 — the QF work (a push or an edit) that runs now, by local note id. A
 * delete or an edit of the same note cannot reach QF by itself: the new QF ids
 * are not known yet. It sets a mark here, and the running work obeys it.
 */
interface SyncRun {
  deleted: boolean;
  edited: boolean;
  /** The publish state that the newest waiting edit asked for (#2106). */
  publish?: boolean;
}
const syncRuns = new Map<string, SyncRun>();

async function withSyncRun<T>(
  noteId: string,
  work: (run: SyncRun) => Promise<T>,
): Promise<T> {
  const run: SyncRun = {deleted: false, edited: false};
  syncRuns.set(noteId, run);
  try {
    return await work(run);
  } finally {
    // The work reads the marks with no await after it, so none is lost.
    if (syncRuns.get(noteId) === run) syncRuns.delete(noteId);
  }
}

export function pushLocalNoteToQf(
  localNote: VerseNote,
  opts: {publish: boolean},
): Promise<{qfNoteId: string | null; qfPostId: string | null}> {
  return withSyncRun(localNote.id, run => runPush(localNote, opts, run));
}

/** The text of the note now, or `sent` when the row is gone. */
async function latestText(noteId: string, sent: string): Promise<string> {
  const row = await verseAnnotationService.getNoteById(noteId);
  return row?.content ?? sent;
}

async function runPush(
  localNote: VerseNote,
  opts: {publish: boolean},
  run: SyncRun,
): Promise<{qfNoteId: string | null; qfPostId: string | null}> {
  // @ai-end
  const signedIn = await Auth.isSignedIn();
  if (!signedIn) {
    return {qfNoteId: null, qfPostId: null};
  }

  // Optimistically write the pending placeholder BEFORE awaiting any
  // QF call. The Reflections-collection filter picks this up instantly
  // so the user sees their reflection in the right place even while
  // the ~19s publishNote round-trip is still in flight.
  if (opts.publish) {
    try {
      await verseAnnotationService.patchNoteQfIds(localNote.id, {
        qfPostId: `${PENDING_PREFIX}${localNote.id}`,
      });
    } catch (e) {
      if (__DEV__) console.warn('[notesSync] pending placeholder failed', e);
    }
  }

  let qf;
  try {
    qf = await qfNotes.createNote({
      body: localNote.content,
      ranges: buildRanges(localNote),
    });
  } catch (e) {
    // createNote failed — roll back the pending placeholder so the
    // note returns to Personal Notes.
    if (opts.publish) {
      await verseAnnotationService
        .patchNoteQfIds(localNote.id, {qfPostId: null})
        .catch(() => {
          // Best effort. The next line throws the original error.
        });
    }
    throw e;
  }

  // @ai-start
  // The text that QF has now.
  let sent = localNote.content;
  let qfPostId: string | null = null;
  if (opts.publish && !run.deleted && run.publish !== false) {
    // #2078: save the QF note id now, so that a delete after an app restart
    // can still reach the note. Then publish the text of now.
    await verseAnnotationService.patchNoteQfIds(localNote.id, {
      qfNoteId: qf.id,
    });
    try {
      if (run.edited) {
        run.edited = false;
        const text = await latestText(localNote.id, sent);
        if (text !== sent) {
          // Best effort: the publish below sends the text of the post itself.
          await qfNotes.updateNote(qf.id, {body: text}).catch(() => undefined);
        }
        sent = text;
      }
      qfPostId = await publishAndLink(localNote.id, qf.id, sent, run);
    } catch (e) {
      if (run.deleted) {
        await removeFromQf(qf.id, null);
      } else {
        // The local QF Note still exists, so keep its id: the next edit can
        // sync without re-creating. The note goes back to Personal Notes, but
        // only when it is sure that QF made no post. Else the placeholder
        // stays, and the next posts pull decides (`settleUnfinishedPublishes`).
        if (isPublishRefused(e)) {
          await verseAnnotationService
            .patchNoteQfIds(localNote.id, {qfNoteId: qf.id, qfPostId: null})
            .catch(() => undefined);
        }
        if (run.edited) {
          const text = await latestText(localNote.id, sent);
          await qfNotes.updateNote(qf.id, {body: text}).catch(() => undefined);
        }
      }
      throw e;
    }
  } else if (!run.deleted) {
    await verseAnnotationService.patchNoteQfIds(localNote.id, {
      qfNoteId: qf.id,
      qfPostId: null,
    });
  }

  // #2078: send the edits that came while the push ran.
  while (run.edited && !run.deleted) {
    run.edited = false;
    const text = await latestText(localNote.id, sent);
    // #2106: the user made the note private. Its new text must not go to the
    // public post.
    if (run.publish === false && qfPostId) {
      await removeFromQf(null, qfPostId);
      await verseAnnotationService.patchNoteQfIds(localNote.id, {
        qfPostId: null,
      });
      qfPostId = null;
    }
    if (text === sent) continue;
    try {
      qfPostId = await sendNewText(
        localNote.id,
        qf.id,
        qfPostId,
        {old: sent, text},
        run,
      );
      sent = text;
    } catch (e) {
      // A delete that came now must still remove the post, below.
      if (!run.deleted) throw e;
    }
  }
  // #2078: the user deleted the note while the push ran.
  if (run.deleted) {
    await removeFromQf(qf.id, qfPostId);
    return {qfNoteId: null, qfPostId: null};
  }

  return {qfNoteId: qf.id, qfPostId};
}

/**
 * True when QF answered that it did not publish (4xx). After any other error
 * (a timeout, a 5xx, no post id in the answer) the post can exist.
 */
function isPublishRefused(e: unknown): boolean {
  return e instanceof QfApiError && e.status >= 400 && e.status < 500;
}

/**
 * Publishes a QF note and saves the post id in the row. Every publish of the
 * app goes through here. QF can take 20 seconds, and the app can close in that
 * time, so the publish is written to storage first (#2078). The next posts
 * pull then finds the post (`settleUnfinishedPublishes`).
 *
 * @returns the post id, or null when the user deleted the note meanwhile. Then
 *   no post stays.
 */
async function publishAndLink(
  noteId: string,
  qfNoteId: string,
  text: string,
  run: SyncRun,
): Promise<string | null> {
  const entry: UnfinishedPublish = {
    noteId,
    qfNoteId,
    text,
    startedAt: Date.now(),
    accountHash: await getStoredAccountHash(),
  };
  await saveUnfinishedPublish(entry);
  if (run.deleted) {
    await dropUnfinishedPublish(entry);
    return null;
  }
  let postId: string;
  try {
    // Round-5.3 — publishNote requires the note body in its payload
    // (QF prelive returns 422 "body is required" without it).
    postId = await qfNotes.publishNote(qfNoteId, text);
  } catch (e) {
    if (isPublishRefused(e)) await dropUnfinishedPublish(entry);
    throw e;
  }
  if (!run.deleted) {
    await verseAnnotationService.patchNoteQfIds(noteId, {
      qfNoteId,
      qfPostId: postId,
    });
  }
  // #2106: an edit waits, and the app can close before it goes out.
  if (run.edited && run.publish !== false && !run.deleted) {
    const waiting = await latestText(noteId, text);
    await savePostEdit(noteId, postId, [text, waiting]);
  }
  // Read the mark again: a delete can come during the write above.
  if (run.deleted) await removeFromQf(null, postId);
  await dropUnfinishedPublish(entry);
  return run.deleted ? null : postId;
}

// @ai-start
/**
 * Removes the public post and the private note of a note from QF. The delete
 * of a QF note does NOT delete its post (measured on prelive,
 * 2026-12-26, #2078). A post delete that fails goes to the pending-delete
 * list, and the next posts pull tries it again. Never throws.
 */
async function removeFromQf(
  qfNoteId: string | null,
  postId: string | null,
): Promise<void> {
  // At the same time: the sheet waits for both.
  await Promise.all([
    postId &&
      // Unpublish = DELETE /v1/posts/{id}.
      qfNotes.unpublishNote(postId).catch(async e => {
        if (__DEV__) console.warn('[notesSync] post delete failed', e);
        // A permanent error (404: the post is gone) needs no second try.
        if (isQfErrorRetryable(e)) await queuePostDelete(postId);
      }),
    // Best effort: a note that stays is private.
    qfNoteId && qfNotes.deleteNote(qfNoteId).catch(() => undefined),
  ]);
}

/**
 * Sends a new text to the public post (when there is one) and to the QF note.
 * QF does not copy a note update to the post (measured on prelive,
 * 2026-12-26, #2090), so the post gets its own edit, and it goes first.
 *
 * When QF cannot edit the post in place, publish the note again, then delete
 * the old post, as `pushEditOfUnlinkedNoteToQf` does.
 *
 * @returns the post id after the edit.
 */
async function sendNewText(
  noteId: string,
  qfNoteId: string,
  postId: string | null,
  {old, text}: {old: string; text: string},
  run: SyncRun,
): Promise<string | null> {
  if (!postId) {
    await qfNotes.updateNote(qfNoteId, {body: text});
    return null;
  }
  return withSavedPostEdit(noteId, postId, [old, text], async () => {
    const edited = await qfNotes.editPost(postId, text);
    await qfNotes.updateNote(qfNoteId, {body: text});
    if (edited) return postId;
    const newPostId = await publishAndLink(noteId, qfNoteId, text, run);
    await removeFromQf(null, postId);
    return newPostId;
  });
}

/**
 * The edit-side sync of every saved note. `before` is the note as the editor
 * loaded it. The row can have its QF ids since then, so this reads it again.
 */
export async function pushNoteEdit(
  before: VerseNote,
  opts: {publish: boolean},
): Promise<void> {
  // The mark comes before any `await`, so the running work cannot miss it.
  let running = syncRuns.get(before.id);
  if (running) running.publish = opts.publish;
  // #2106: a private text must never go out as a saved public edit.
  if (!opts.publish) await dropPostEditsOfNote(before.id);
  running = syncRuns.get(before.id);
  if (running) {
    // The running work sends the new text when it ends (#2078).
    running.edited = true;
    running.publish = opts.publish;
    return;
  }
  await withSyncRun(before.id, async run => {
    let previous = before;
    do {
      run.edited = false;
      const edited = await verseAnnotationService.getNoteById(before.id);
      if (!edited) return;
      const publish = run.publish ?? opts.publish;
      await syncEdit(previous, edited, {publish}, run);
      previous = edited;
    } while (run.edited && !run.deleted);
  });
}

async function syncEdit(
  before: VerseNote,
  edited: VerseNote,
  opts: {publish: boolean},
  run: SyncRun,
): Promise<void> {
  if (!edited.qfNoteId) {
    await pushEditOfUnlinkedNoteToQf(before, edited, opts, run);
    return;
  }
  if (before.content !== edited.content) {
    // An unpublish deletes the post below, so its text does not matter. A
    // `pending:` post gets the new text from `settleUnfinishedPublishes`.
    const postId = opts.publish ? realPostId(edited) : null;
    await sendNewText(
      edited.id,
      edited.qfNoteId,
      postId,
      {old: before.content, text: edited.content},
      run,
    );
  }
  if (opts.publish !== !!edited.qfPostId) {
    await setNotePublishState(edited, opts.publish, run);
  }
}
// @ai-end

/**
 * Toggle publish state on an already-synced note. Returns the new
 * `qfPostId` (string after publish, null after unpublish).
 *
 * Pre-conditions:
 *  - User must be signed in.
 *  - `localNote.qfNoteId` must be set (the note has been pushed to QF).
 *    Throws if not — callers should pushLocalNoteToQf first.
 */
export async function setNotePublishState(
  localNote: VerseNote,
  publish: boolean,
  run: SyncRun = {deleted: false, edited: false}, // @ai
): Promise<string | null> {
  if (!localNote.qfNoteId) {
    throw new Error(
      'setNotePublishState: note has not been synced to QF yet; call pushLocalNoteToQf first.',
    );
  }

  if (publish) {
    if (localNote.qfPostId) {
      // Already published; no-op.
      return localNote.qfPostId;
    }
    // @ai #2078
    return publishAndLink(
      localNote.id,
      localNote.qfNoteId,
      localNote.content,
      run,
    );
  }

  // Unpublish path.
  if (!localNote.qfPostId) {
    // Already private; no-op.
    return null;
  }
  await qfNotes.unpublishNote(localNote.qfPostId);
  await verseAnnotationService.patchNoteQfIds(localNote.id, {qfPostId: null});
  return null;
}

// @ai-start
/**
 * Delete-side sync — when the user removes a local note, also delete its
 * QuranReflect post and its QF note.
 *
 * - The delete of a QF note does not delete its post, so a published note
 *   needs both calls (#2078).
 * - H3 (TECH_DEBT #244): a reflection from the posts pull has a `qfPostId`
 *   but no `qfNoteId`. Its post is deleted by its id.
 * - While a publish runs, its post id is not known. The running work removes
 *   the post when it ends. The delete is also written to storage, because the
 *   app can close first: then the next posts pull finds the post by its text
 *   (`settleUnfinishedPublishes`).
 *
 * Silently no-ops for unsynced notes (local-only, signed-out case).
 * Errors from QF are swallowed — the local delete is authoritative.
 */
export async function syncDeleteToQf(localNote: VerseNote): Promise<void> {
  const running = syncRuns.get(localNote.id);
  if (running) running.deleted = true;
  await dropPostEditsOfNote(localNote.id); // #2106
  await markUnfinishedPublishDeleted(localNote.id);
  // The caller's copy can be older than the end of the publish.
  const note =
    (await verseAnnotationService.getNoteById(localNote.id)) ?? localNote;
  const postId = realPostId(note);
  if (!note.qfNoteId && !postId) return;
  if (!(await Auth.isSignedIn())) return;
  await removeFromQf(note.qfNoteId ?? null, postId);
}
// @ai-end

// @ai-start
/**
 * The QF post id of a note, or null when the note has no post or only the
 * `pending:` placeholder of a publish that has not finished.
 */
function realPostId(note: Pick<VerseNote, 'qfPostId'>): string | null {
  const id = note.qfPostId;
  if (!id || isPendingPostId(id)) return null;
  return id;
}

/**
 * H3 (TECH_DEBT #244) — edit-side sync for a note that has no `qfNoteId`.
 *
 * Two kinds of note get here:
 *   - A note made before sign-in. Push it to QF, as before.
 *   - A reflection from the posts pull. It has a real `qfPostId` but no
 *     `qfNoteId`, because the QF post has no link back to its note. Before
 *     H3, an edit pushed it as a new note and post, so QF showed two public
 *     posts, and an unpublish left the old post public.
 *
 * For a pulled reflection:
 *   - Text and publish state did not change: do nothing.
 *   - Publish turned off: the user asked to take the post down. Delete the
 *     post, then keep the text as a private QF note. If the delete fails,
 *     this function throws and changes nothing.
 *   - Text changed, publish on (TECH_DEBT #256): edit the post in place
 *     (`PATCH /v1/posts/{id}`, see `qfNotes.editPost`). The post keeps its
 *     id, likes and comments, and the row stays linked to it. If any other
 *     error stops the edit, this function throws and changes nothing.
 *   - The edit is not available (no SDK operation, or QF answers 403, 404,
 *     405 or 501): fall back to the earlier flow. Create and publish the new
 *     post FIRST. The row stays linked to the old post until the new post
 *     exists, so a failed create or publish (a network drop, an iOS suspend)
 *     leaves the old reflection public and linked (Stage-2 review: the first
 *     H3 fix deleted the old post first and could unpublish it with no
 *     message). Then link the row to the new post and delete the old post.
 *     If that delete fails, the old post id goes to the pending-delete list,
 *     the next posts pull deletes it again, and Sentry gets a warning. The
 *     new post does not keep the likes and comments of the old post.
 *
 * @param before The note as it was before the local edit.
 * @param edited The note after the local edit (read again from the DB).
 */
export async function pushEditOfUnlinkedNoteToQf(
  before: VerseNote,
  edited: VerseNote,
  opts: {publish: boolean},
  run: SyncRun = {deleted: false, edited: false}, // @ai
): Promise<void> {
  if (edited.qfNoteId) {
    throw new Error(
      'pushEditOfUnlinkedNoteToQf: the note already has a qfNoteId; update the QF note instead.',
    );
  }
  const existingPostId = realPostId(before);
  if (!existingPostId) {
    await runPush(edited, opts, run); // @ai run
    return;
  }
  const textChanged =
    (before.content ?? '').trim() !== (edited.content ?? '').trim();
  if (opts.publish && !textChanged) return;

  const signedIn = await Auth.isSignedIn();
  if (!signedIn) return;

  if (!opts.publish) {
    await qfNotes.unpublishNote(existingPostId);
    await verseAnnotationService.patchNoteQfIds(edited.id, {qfPostId: null});
    await runPush({...edited, qfPostId: null}, {publish: false}, run); // @ai run
    return;
  }

  // @ai-start
  // #2106: an edit that fails is saved, and the next posts pull sends it.
  await withSavedPostEdit(
    edited.id,
    existingPostId,
    [before.content, edited.content],
    () => sendEditOfPulledPost(existingPostId, edited, run),
  );
}

/** The text change of a pulled reflection (see `pushEditOfUnlinkedNoteToQf`). */
async function sendEditOfPulledPost(
  existingPostId: string,
  edited: VerseNote,
  run: SyncRun,
): Promise<void> {
  // TECH_DEBT #256: edit in place first, so the post keeps its engagement.
  if (await qfNotes.editPost(existingPostId, edited.content)) return;
  // @ai-end

  const qf = await qfNotes.createNote({
    body: edited.content,
    ranges: buildRanges(edited),
  });
  // @ai-start
  try {
    const newPostId = await publishAndLink(
      edited.id,
      qf.id,
      edited.content,
      run,
    );
    if (!newPostId || run.deleted) await removeFromQf(qf.id, newPostId);
  } catch (e) {
    // @ai-end
    // Remove the new private note, so that a retry does not add a second one.
    // @ai #2078: but keep it when the post can exist; the posts pull links both.
    if (isPublishRefused(e) || run.deleted) await removeFromQf(qf.id, null);
    throw e;
  }
  try {
    await qfNotes.unpublishNote(existingPostId);
  } catch (e) {
    await queuePostDelete(existingPostId);
    if (__DEV__) console.warn('[notesSync] old post delete failed', e);
    Sentry.captureException(e, {
      level: 'warning',
      tags: {scope: 'notes-sync', step: 'old-post-delete'},
    });
  }
}

/**
 * H3 — QF posts that the app must delete, but whose delete failed. The posts
 * pull retries them first and does not bring them back as reflections.
 * Each entry keeps the account hash, so another account never tries it.
 */
export const PENDING_POST_DELETES_KEY = '@qariah:qfPostDeletesPending';

interface PendingPostDelete {
  postId: string;
  accountHash: string | null;
  queuedAt: number;
}

let pendingDeletesLock: Promise<unknown> = Promise.resolve();

/** Runs read-modify-write steps on the list one at a time. */
function withPendingDeletesLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = pendingDeletesLock.then(fn, fn);
  pendingDeletesLock = run.catch(() => undefined);
  return run;
}

async function readPendingPostDeletes(): Promise<PendingPostDelete[]> {
  const raw = await AsyncStorage.getItem(PENDING_POST_DELETES_KEY).catch(
    () => null,
  );
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (e): e is PendingPostDelete =>
            !!e && typeof e === 'object' && typeof e.postId === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

async function writePendingPostDeletes(
  entries: PendingPostDelete[],
): Promise<void> {
  if (entries.length === 0) {
    await AsyncStorage.removeItem(PENDING_POST_DELETES_KEY);
  } else {
    await AsyncStorage.setItem(
      PENDING_POST_DELETES_KEY,
      JSON.stringify(entries),
    );
  }
}

/** Adds a post id to the pending-delete list. Never throws. */
export function queuePostDelete(postId: string): Promise<void> {
  return withPendingDeletesLock(async () => {
    const entries = await readPendingPostDeletes();
    if (entries.some(e => e.postId === postId)) return;
    entries.push({
      postId,
      accountHash: await getStoredAccountHash(),
      queuedAt: Date.now(),
    });
    await writePendingPostDeletes(entries);
  }).catch(e => {
    if (__DEV__) console.warn('[notesSync] queuePostDelete failed', e);
  });
}

/** The post ids in the pending-delete list (all accounts). */
export async function getPendingPostDeleteIds(): Promise<string[]> {
  return (await readPendingPostDeletes()).map(e => e.postId);
}

/**
 * Tries the pending deletes of one account again. A delete that succeeds, or
 * that fails with a permanent error (for example a 404: the post is already
 * gone), leaves the list. A retryable error (network, 401, 429, 5xx) keeps
 * the entry for the next pull. Never throws.
 */
export function retryPendingPostDeletes(accountHash: string): Promise<void> {
  return withPendingDeletesLock(async () => {
    const entries = await readPendingPostDeletes();
    if (entries.length === 0) return;
    const keep: PendingPostDelete[] = [];
    for (const entry of entries) {
      if (entry.accountHash && entry.accountHash !== accountHash) {
        keep.push(entry);
        continue;
      }
      try {
        await qfNotes.unpublishNote(entry.postId);
      } catch (e) {
        if (isQfErrorRetryable(e)) keep.push(entry);
      }
    }
    await writePendingPostDeletes(keep);
  }).catch(e => {
    if (__DEV__) console.warn('[notesSync] retryPendingPostDeletes failed', e);
  });
}

/**
 * #2106 — the edits of public posts that QF did not confirm. An entry is
 * written before the edit goes out, so it also stays when the app closes. It
 * goes when the edit ends, or when QF refuses it for good. The posts pull
 * sends the others again (`settlePostEdits`).
 */
export const PENDING_POST_EDITS_KEY = '@qariah:qfPostEditsPending';

interface PendingPostEdit {
  noteId: string;
  postId: string;
  /**
   * The texts of this app that the post can have now: the text before the
   * first edit that failed, and each text that the user saved as public. A post
   * with any other text was edited on QuranReflect. A row with any other text
   * was not saved as public, so it never goes out from here.
   */
  texts: string[];
  accountHash: string | null;
  queuedAt: number;
}

/** An entry for a post that the pull does not show is kept this long. */
const MISSING_POST_LIMIT_MS = 10 * 60_000;

async function readPostEdits(): Promise<PendingPostEdit[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_POST_EDITS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let postEditsLock: Promise<unknown> = Promise.resolve();

/** Changes the list, one change at a time. Never throws. */
function changePostEdits(
  change: (entries: PendingPostEdit[]) => PendingPostEdit[],
): Promise<void> {
  const step = async () => {
    const entries = await readPostEdits();
    const next = change(entries);
    if (next.length === 0 && entries.length === 0) return;
    if (next.length === 0) {
      await AsyncStorage.removeItem(PENDING_POST_EDITS_KEY);
    } else {
      await AsyncStorage.setItem(PENDING_POST_EDITS_KEY, JSON.stringify(next));
    }
  };
  const run = postEditsLock.then(step).catch(e => {
    if (__DEV__) console.warn('[notesSync] pending post edits failed', e);
  });
  postEditsLock = run;
  return run;
}

async function savePostEdit(
  noteId: string,
  postId: string,
  texts: string[],
): Promise<void> {
  const accountHash = await getStoredAccountHash();
  await changePostEdits(entries => {
    const old = entries.find(e => e.postId === postId);
    return [
      ...entries.filter(e => e.postId !== postId),
      {
        noteId,
        postId,
        texts: [...new Set([...(old?.texts ?? []), ...texts])],
        accountHash,
        queuedAt: Date.now(),
      },
    ];
  });
}

function dropPostEdit(postId: string): Promise<void> {
  return changePostEdits(entries => entries.filter(e => e.postId !== postId));
}

function dropPostEditsOfNote(noteId: string): Promise<void> {
  return changePostEdits(entries => entries.filter(e => e.noteId !== noteId));
}

/** Runs an edit of a post, and keeps its entry when the edit can succeed later. */
async function withSavedPostEdit<T>(
  noteId: string,
  postId: string,
  texts: string[],
  send: () => Promise<T>,
): Promise<T> {
  await savePostEdit(noteId, postId, texts);
  try {
    const result = await send();
    await dropPostEdit(postId);
    return result;
  } catch (e) {
    if (!isQfErrorRetryable(e)) await dropPostEdit(postId);
    throw e;
  }
}

/**
 * Sends the text of a saved edit. It only edits the post in place, and it never
 * publishes: a post that QF cannot edit can be deleted, or can belong to
 * another account.
 */
async function resendPostEdit(
  entry: PendingPostEdit,
  pulled: VerseNote,
  postHasText: boolean,
): Promise<void> {
  const {noteId, postId, texts} = entry;
  let sent = pulled;
  let waiting: SyncRun | null = null;
  try {
    await withSyncRun(noteId, async run => {
      waiting = run;
      // Read both again: a delete or an unpublish drops the entry first.
      const saved = (await readPostEdits()).some(e => e.postId === postId);
      const row = await verseAnnotationService.getNoteById(noteId);
      if (!saved || !row || run.deleted || realPostId(row) !== postId) return;
      if (!texts.includes(row.content)) return;
      sent = row;
      try {
        if (!postHasText) await qfNotes.editPost(postId, row.content);
        if (row.qfNoteId && !run.deleted) {
          await qfNotes.updateNote(row.qfNoteId, {body: row.content});
        }
      } catch (e) {
        if (isQfErrorRetryable(e)) throw e;
      }
      await dropPostEdit(postId);
    });
  } finally {
    // An edit that came while this ran takes the normal way.
    const run = waiting as SyncRun | null;
    if (run?.edited && !run.deleted) {
      await pushNoteEdit(sent, {publish: run.publish ?? true});
    }
  }
}

/**
 * #2106 — the posts pull gives the user's own posts here. For each saved edit
 * of this account, it compares the post with the row of its note:
 *   - the post has the text of the row: the edit arrived;
 *   - the post has another text of this app: send the text of the row;
 *   - the post has any other text: the user edited it on QuranReflect. Leave
 *     the post and the row as they are, so that no text is lost.
 *
 * @param pulledAt When the pull started. A later entry waits for the next pull.
 * @param newSignIn True after a new sign-in. Then nothing more goes out.
 */
export async function settlePostEdits(
  accountHash: string,
  posts: {id: string; body: string}[],
  pulledAt: number,
  newSignIn: () => boolean,
): Promise<void> {
  for (const entry of await readPostEdits()) {
    if (newSignIn()) return;
    if (entry.accountHash && entry.accountHash !== accountHash) continue;
    if (entry.queuedAt >= pulledAt || syncRuns.has(entry.noteId)) continue;
    try {
      const row = await verseAnnotationService.getNoteById(entry.noteId);
      // Deleted, unpublished, or published again as another post.
      if (!row || realPostId(row) !== entry.postId) {
        await dropPostEdit(entry.postId);
        continue;
      }
      const post = posts.find(p => p.id === entry.postId);
      if (!post) {
        if (pulledAt - entry.queuedAt > MISSING_POST_LIMIT_MS) {
          await dropPostEdit(entry.postId);
        }
        continue;
      }
      const has = (text: string) => post.body.trim() === text.trim();
      if (!has(row.content) && !entry.texts.some(has)) {
        await dropPostEdit(entry.postId);
        continue;
      }
      if (newSignIn() || syncRuns.has(entry.noteId)) continue;
      // Not awaited: the pull does not wait for QF's slow edit.
      resendPostEdit(entry, row, has(row.content)).catch(e => {
        if (__DEV__) console.warn('[notesSync] saved edit failed', e);
      });
    } catch (e) {
      if (__DEV__) console.warn('[notesSync] settle post edit failed', e);
    }
  }
}

/**
 * #2078 — the publishes that started and whose end the app did not see. An
 * entry goes when its publish ends. When the app closes first, or when the
 * answer is not clear (a timeout), the next posts pull settles it.
 */
export const UNFINISHED_PUBLISHES_KEY = '@qariah:qfUnfinishedPublishes';

interface UnfinishedPublish {
  noteId: string;
  qfNoteId: string;
  /** The text that QF got: the only link from the note to its post. */
  text: string;
  startedAt: number;
  accountHash: string | null;
  /** The user deleted the note after the publish started. */
  deleted?: boolean;
}

/** How long after its start a publish can still make a post. */
const PUBLISH_LIMIT_MS = 10 * 60_000;
/** The phone's clock and the QF clock can differ. */
const CLOCK_SKEW_MS = 2 * 60_000;

async function readUnfinishedPublishes(): Promise<UnfinishedPublish[]> {
  try {
    const raw = await AsyncStorage.getItem(UNFINISHED_PUBLISHES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let unfinishedLock: Promise<unknown> = Promise.resolve();

/** Changes the list, one change at a time. Never throws. */
function changeUnfinishedPublishes(
  change: (entries: UnfinishedPublish[]) => UnfinishedPublish[],
): Promise<void> {
  const step = async () => {
    const entries = await readUnfinishedPublishes();
    const next = change(entries);
    if (next.length === 0 && entries.length === 0) return;
    await AsyncStorage.setItem(UNFINISHED_PUBLISHES_KEY, JSON.stringify(next));
  };
  const run = unfinishedLock.then(step).catch(e => {
    if (__DEV__) console.warn('[notesSync] unfinished publishes failed', e);
  });
  unfinishedLock = run;
  return run;
}

/** A note can have two: a publish with no clear end, and then a new one. */
function saveUnfinishedPublish(entry: UnfinishedPublish): Promise<void> {
  return changeUnfinishedPublishes(entries => [...entries, entry]);
}

function dropUnfinishedPublish(entry: UnfinishedPublish): Promise<void> {
  return changeUnfinishedPublishes(entries =>
    entries.filter(
      e => e.noteId !== entry.noteId || e.startedAt !== entry.startedAt,
    ),
  );
}

function markUnfinishedPublishDeleted(noteId: string): Promise<void> {
  return changeUnfinishedPublishes(entries =>
    entries.map(e => (e.noteId === noteId ? {...e, deleted: true} : e)),
  );
}

/**
 * #2078 — the posts pull gives the user's own posts here. For each unfinished
 * publish of this account, it finds the post and then:
 *   - deletes it, when the user deleted the note;
 *   - else links it to the note, and sends the text when it changed since.
 * With no post after 10 minutes, the note goes back to Personal Notes.
 *
 * A post has no link to its note, so the text and the time must both match,
 * and the post must not belong to another local note.
 *
 * @returns the ids of the posts that the pull must leave alone. Never throws.
 */
export async function settleUnfinishedPublishes(
  accountHash: string,
  posts: {id: string; body: string; createdAt?: string}[],
  linkedPostIds: {has(id: string): boolean},
): Promise<Set<string>> {
  const settled = new Set<string>();
  for (const entry of await readUnfinishedPublishes()) {
    if (entry.accountHash && entry.accountHash !== accountHash) continue;
    const {noteId, startedAt} = entry;
    const post = posts.find(p => {
      const made = Date.parse(p.createdAt ?? '');
      return (
        p.body.trim() === entry.text.trim() &&
        made >= startedAt - CLOCK_SKEW_MS &&
        made <= startedAt + PUBLISH_LIMIT_MS + CLOCK_SKEW_MS &&
        !settled.has(p.id) &&
        !linkedPostIds.has(p.id)
      );
    });
    if (post) settled.add(post.id);
    if (syncRuns.has(noteId)) continue; // The running work settles it.
    try {
      const row = await verseAnnotationService.getNoteById(noteId);
      if (post && entry.deleted) {
        await removeFromQf(entry.qfNoteId, post.id);
      } else if (post && row) {
        const oldPostId = realPostId(row);
        await verseAnnotationService.patchNoteQfIds(noteId, {
          qfNoteId: entry.qfNoteId,
          qfPostId: post.id,
        });
        // Equal: another pull at the same time linked it first.
        if (oldPostId && oldPostId !== post.id) {
          await removeFromQf(null, oldPostId);
        }
        // Not awaited: the pull does not wait for QF's slow edit.
        pushNoteEdit({...row, content: entry.text}, {publish: true}).catch(
          e => {
            if (__DEV__) console.warn('[notesSync] late edit failed', e);
          },
        );
      } else if (!post) {
        if (Date.now() - startedAt < PUBLISH_LIMIT_MS) continue;
        if (row && isPendingPostId(row.qfPostId)) {
          await verseAnnotationService.patchNoteQfIds(noteId, {qfPostId: null});
        }
      }
      await dropUnfinishedPublish(entry);
    } catch (e) {
      if (__DEV__) console.warn('[notesSync] settle publish failed', e);
    }
  }
  return settled;
}
// @ai-end
