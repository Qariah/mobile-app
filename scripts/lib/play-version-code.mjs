// @ai
//
// scripts/lib/play-version-code.mjs
// ---------------------------------
// One Play version code for each Android store file (#1763).
//
// WHY. The build number is the commit count + VERSION_CODE_OFFSET, so two builds of one
// commit have one number. The nightly build uploads an internal-beta AAB (QF prelive) of the
// head, and the release audit builds a public-beta AAB (QF production) of the same head.
// Google Play keeps one file for each version code, and refuses the second one. The Android
// public betas 5686 (2026-12-16) and 6297 (2026-12-20) stopped there, after a 24-hour soak.
//
// THE RULE. The public beta keeps the number of its commit (N), because the READY line, the
// Promoter, the weekly production start and the records all use it. The INTERNAL AAB moves:
//   - HEAD is a head of qariah-main (first-parent history): N + 1.
//   - HEAD is another commit (a train branch tip after an upstream sync, a sprint branch): N.
// Why N + 1 is free: a PR lands on qariah-main with a merge commit, so the next head has at
// least 2 more commits. A squash merge gives 1 (one of 216 heads since 2026-11-24, #1154): then
// the audit skips that head, and the next head has a free code. Why a branch tip keeps N: its merge commit gets N + 1.
// N + 1 is above N, so a tester who is on the internal and the beta track keeps the internal
// build. Only Android needs this: the iOS internal beta is another app (com.qariah.app.beta).
//
// The rule cannot see each upload, so `playCodeState` checks what Play holds. Limit: Play
// leaves an old bundle that no track serves out of the list (5686 was gone after 6 days), but
// its code stays used. So `free` is sure only for a build of the last few days.

/* global AbortSignal -- a Node 18+ global */
import {execFileSync} from 'node:child_process';
import {setDefaultResultOrder} from 'node:dns';
import {ANDROID_PACKAGE_NAME} from './app-ids.mjs';

/** The version code of the internal-beta AAB of a commit with build number `build`. */
export function internalVersionCode({build, onMain}) {
  const n = Number(build);
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`not a build number: ${build}`);
  return onMain ? n + 1 : n;
}

/**
 * Is `code` the internal version code of a build in `builds`? Then the two numbers name one
 * commit, and a record of the build is also the record of the code.
 */
export const isInternalCodeOf = (code, builds) =>
  (builds || []).map(Number).includes(Number(code) - 1);

/**
 * Can this AAB take the version code on Play?
 *   free   Play holds no bundle with the code.
 *   same   Play holds this exact file (a retry after a partial publish).
 *   taken  Play holds another file, or the sha256 is not known: the upload would fail.
 * @param {{versionCode:number|string, sha256:string}[]} bundles edits.bundles.list
 */
export function playCodeState({versionCode, sha256 = '', bundles}) {
  const held = (bundles || []).find(
    b => Number(b.versionCode) === Number(versionCode),
  );
  if (!held) return {state: 'free', held: null};
  const same =
    Boolean(sha256) &&
    String(held.sha256).toLowerCase() === String(sha256).toLowerCase();
  return {state: same ? 'same' : 'taken', held: held.sha256 || 'unknown'};
}

/** Why Play refuses this AAB, or null. One text for each caller. */
export function playCodeRefusal({versionCode, sha256 = '', bundles}) {
  const r = playCodeState({versionCode, sha256, bundles});
  if (r.state !== 'taken') return null;
  return `Play holds version code ${versionCode} with another file (sha256 ${String(
    r.held,
  ).slice(
    0,
    12,
  )}…). Play refuses a second file with one code (#1763). A build of a later qariah-main commit has a new number`;
}

// ── The version code in an AAB ─────────────────────────────────────────────
// An AAB holds its manifest as a protobuf (aapt.pb.XmlNode), which `aapt dump badging`
// cannot read. Field numbers (Resources.proto of aapt2): XmlNode.element = 1;
// XmlElement.name = 3, .attribute = 4; XmlAttribute.name = 2, .value = 3.

function varint(buf, at) {
  let value = 0;
  let scale = 1;
  for (let i = at; i < buf.length && i < at + 10; i += 1) {
    value += (buf[i] % 128) * scale;
    if (buf[i] < 128) return [value, i + 1];
    scale *= 128;
  }
  throw new Error('the AAB manifest is not a protobuf');
}

/** The fields of one protobuf message: [{field, bytes}] (only the length-delimited ones). */
function fields(buf) {
  const out = [];
  let at = 0;
  while (at < buf.length) {
    let tag;
    [tag, at] = varint(buf, at);
    const field = Math.floor(tag / 8);
    const type = tag % 8;
    if (type === 0) [, at] = varint(buf, at);
    else if (type === 1) at += 8;
    else if (type === 5) at += 4;
    else if (type === 2) {
      let length;
      [length, at] = varint(buf, at);
      if (at + length > buf.length)
        throw new Error('the AAB manifest ended early');
      out.push({field, bytes: buf.subarray(at, at + length)});
      at += length;
    } else throw new Error('the AAB manifest is not a protobuf');
  }
  return out;
}

const text = (message, field) =>
  (message.find(f => f.field === field)?.bytes || '').toString('utf8');

/** The versionCode of the root <manifest> element of a protobuf manifest. */
export function manifestVersionCode(buf) {
  const root = fields(buf).find(f => f.field === 1);
  const element = root ? fields(root.bytes) : [];
  if (text(element, 3) !== 'manifest')
    throw new Error('the AAB manifest has no <manifest> element');
  for (const a of element.filter(f => f.field === 4)) {
    const attribute = fields(a.bytes);
    if (text(attribute, 2) !== 'versionCode') continue;
    const value = text(attribute, 3);
    if (/^\d+$/.test(value)) return Number(value);
  }
  throw new Error('the AAB manifest has no versionCode');
}

/** The versionCode of an AAB file. */
export function aabVersionCode(file) {
  return manifestVersionCode(
    execFileSync('unzip', ['-p', file, 'base/manifest/AndroidManifest.xml'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64e6,
    }),
  );
}

// ── What Play holds ────────────────────────────────────────────────────────

/**
 * The bundles of the app on Play: [{versionCode, sha256}]. Read only: it opens an edit,
 * lists the bundles, and deletes the edit. It throws when Play does not answer.
 */
export async function listPlayBundles({fetchFn = fetch, token} = {}) {
  // On this network a Node fetch over IPv6 can hang (2026-08-15). The callers run a plain
  // `node`, so the flag --dns-result-order=ipv4first is set here.
  setDefaultResultOrder('ipv4first');
  const auth =
    token ||
    (await (
      await import('./google-play-auth.mjs')
    ).getPlayAccessToken({scope: 'publisher'}));
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${ANDROID_PACKAGE_NAME}`;
  const call = async (method, path) => {
    const r = await fetchFn(`${base}/${path}`, {
      method,
      headers: {Authorization: `Bearer ${auth}`},
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok)
      throw new Error(`Play ${r.status} on ${method} ${path.split('/').pop()}`);
    return method === 'DELETE' ? null : r.json();
  };
  const edit = await call('POST', 'edits');
  try {
    const list = await call('GET', `edits/${edit.id}/bundles`);
    return (list?.bundles ?? []).map(b => ({
      versionCode: Number(b.versionCode),
      sha256: b.sha256,
    }));
  } finally {
    await call('DELETE', `edits/${edit.id}`).catch(() => null);
  }
}
