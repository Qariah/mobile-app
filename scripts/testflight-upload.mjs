#!/usr/bin/env node
// @ai
//
// scripts/testflight-upload.mjs — send ONE IPA to App Store Connect through the Build Upload
// API (App Store Connect API 4.1: buildUploads, buildUploadFiles).
//
//   node scripts/testflight-upload.mjs <path of the .ipa> [--rehearse]
//
// Why (#1643): `altool` cannot run inside the Claude Code sandbox. It looks for its own files in
// a place that it cannot read there, and it does not use the proxy of the sandbox. This script
// uses plain HTTPS from Node, so the whole build and upload stays inside.
//
// Callers: scripts/ios-archive.sh --upload and scripts/ios-upload-ipa.sh, when
// QARIAH_IOS_UPLOADER=api (scripts/lib/sandbox.sh sets it inside the sandbox). With no sandbox
// they use altool, as before. This script checks no release approval, so an autonomous run must
// not call it: .claude/hooks/qariah-publish-guard.sh denies that.
//
// The steps:
//   1. POST  /v1/buildUploads          reserve the version and the build number
//   2. POST  /v1/buildUploadFiles      reserve the file; the answer holds the parts to send
//   3. PUT   each part                 to the address and with the headers that Apple gave; the
//                                      token of the API is never sent there
//   4. PATCH /v1/buildUploadFiles/<id> uploaded: true. Now Apple makes the build.
//   5. GET   /v1/buildUploads/<id>     until COMPLETE or FAILED, 15 minutes at most
// An error before step 4 deletes the reservation, so no half upload stays.
//
// --rehearse does steps 1, 2 and 3, then deletes the reservation. It makes no build. It accepts
// only the internal beta app (com.qariah.app.beta), and it reserves the build number
// <build>.0.1, so the real number stays free.
//
// Inside the sandbox Node needs NODE_USE_ENV_PROXY=1 (scripts/lib/sandbox.sh sets it).
// Exit: 0 = uploaded (or the rehearsal passed), 1 = it failed, 2 = usage error.

import {execFileSync} from 'node:child_process';
import {open, stat} from 'node:fs/promises';
import {basename, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ascJwtFromSettings, resolveAppId} from './lib/asc-client.mjs';
import {redactSecrets} from './lib/redact.mjs';

const API = 'https://api.appstoreconnect.apple.com';
export const REHEARSAL_BUNDLE_ID = 'com.qariah.app.beta';
export const PART_TRIES = 5;
const PARALLEL_PARTS = 4;
// The token of ascJwt() lives 10 minutes, and an upload can take longer.
const TOKEN_MS = 8 * 60 * 1000;

const wait = ms => new Promise(r => setTimeout(r, ms));

/** The bundle id, the version and the build number in the Info.plist of the IPA (macOS). */
export function readIpa(ipa) {
  const list = execFileSync('unzip', ['-Z1', ipa], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const plist = list
    .split('\n')
    .find(n => /^Payload\/[^/]+\.app\/Info\.plist$/.test(n));
  if (!plist) throw new Error(`no Payload/*.app/Info.plist in ${ipa}`);
  const bytes = execFileSync('unzip', ['-p', ipa, plist]);
  const info = JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
      input: bytes,
      encoding: 'utf8',
    }),
  );
  return {
    bundleId: info.CFBundleIdentifier,
    version: info.CFBundleShortVersionString,
    build: info.CFBundleVersion,
  };
}

/** True when a new try can help: no answer, a rate limit, or an error on Apple's side. */
export function canRetry(status) {
  return !status || status === 429 || status >= 500;
}

/**
 * Upload the IPA. Every outside call is a parameter, so a test needs no network.
 * → {id, state, parts, warnings}. Throws on a failure.
 */
export async function uploadIpa({
  ipa,
  info,
  appId,
  token,
  rehearse = false,
  fetchImpl = fetch,
  sleep = wait,
  now = Date.now,
  log = console.log,
  pollMs = 10000,
  waitMs = 15 * 60 * 1000,
}) {
  if (rehearse && info.bundleId !== REHEARSAL_BUNDLE_ID) {
    throw new Error(
      `a rehearsal accepts only ${REHEARSAL_BUNDLE_ID}, not ${info.bundleId}`,
    );
  }
  const api = async (method, path, data) => {
    const jwt = token();
    const clean = s => redactSecrets(String(s), {values: [jwt]}).slice(0, 500);
    let r;
    try {
      r = await fetchImpl(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt}`,
          ...(data ? {'Content-Type': 'application/json'} : {}),
        },
        ...(data ? {body: JSON.stringify(data)} : {}),
      });
    } catch (e) {
      throw new Error(`${method} ${path}: ${clean(e?.cause?.message || e)}`);
    }
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const why = (body.errors || [])
        .map(x => x.detail || x.title)
        .filter(Boolean)
        .join('; ');
      const err = new Error(
        `${method} ${path}: HTTP ${r.status} ${clean(why)}`.trim(),
      );
      err.status = r.status;
      throw err;
    }
    return body;
  };

  const size = (await stat(ipa)).size;
  const upload = await api('POST', '/v1/buildUploads', {
    data: {
      type: 'buildUploads',
      attributes: {
        cfBundleShortVersionString: info.version,
        cfBundleVersion: rehearse ? `${info.build}.0.1` : info.build,
        platform: 'IOS',
      },
      relationships: {app: {data: {type: 'apps', id: appId}}},
    },
  });
  const id = upload.data.id;
  log(`Delivery UUID: ${id}`);

  let fileId;
  let parts;
  try {
    const file = await api('POST', '/v1/buildUploadFiles', {
      data: {
        type: 'buildUploadFiles',
        attributes: {
          assetType: 'ASSET',
          fileName: basename(ipa),
          fileSize: size,
          uti: 'com.apple.ipa',
        },
        relationships: {buildUpload: {data: {type: 'buildUploads', id}}},
      },
    });
    fileId = file.data.id;
    parts = file.data.attributes?.uploadOperations || [];
    const covered = parts.reduce((n, p) => n + p.length, 0);
    if (covered !== size) {
      throw new Error(
        `Apple gave ${parts.length} parts for ${covered} bytes, but the file has ${size} bytes`,
      );
    }
    log(`Sending ${size} bytes in ${parts.length} parts`);
    await sendParts({ipa, parts, fetchImpl, sleep, log});
  } catch (e) {
    await api('DELETE', `/v1/buildUploads/${id}`).then(
      () => log(`Deleted the reservation ${id}`),
      d => log(`Could not delete the reservation ${id}: ${d.message}`),
    );
    throw e;
  }

  if (rehearse) {
    await api('DELETE', `/v1/buildUploads/${id}`);
    log(`REHEARSAL PASSED: sent each part, then deleted the reservation ${id}`);
    return {id, state: 'REHEARSED', parts: parts.length, warnings: []};
  }

  // From here the build can exist, so nothing deletes the upload.
  for (let n = 1; ; n++) {
    try {
      await api('PATCH', `/v1/buildUploadFiles/${fileId}`, {
        data: {
          type: 'buildUploadFiles',
          id: fileId,
          attributes: {uploaded: true},
        },
      });
      break;
    } catch (e) {
      if (!canRetry(e.status) || n >= PART_TRIES) throw e;
      log(`${e.message}. Try ${n + 1} of ${PART_TRIES}`);
      await sleep(n * 5000);
    }
  }
  log('Sent. Apple checks the build now.');

  const end = now() + waitMs;
  let state = 'AWAITING_UPLOAD';
  for (;;) {
    let s = {};
    try {
      const got = await api(
        'GET',
        `/v1/buildUploads/${id}?fields[buildUploads]=state`,
      );
      s = got.data.attributes?.state || {};
      state = s.state || state;
    } catch (e) {
      if (!canRetry(e.status)) throw e;
      log(e.message);
    }
    const text = list =>
      (list || []).map(x => `${x.code || ''} ${x.description || ''}`.trim());
    if (state === 'FAILED') {
      throw new Error(
        `Apple refused the build: ${
          text(s.errors).join('; ') || 'no reason given'
        }`,
      );
    }
    if (state === 'COMPLETE') {
      const warnings = text(s.warnings);
      for (const w of warnings) log(`WARNING ${w}`);
      return {id, state, parts: parts.length, warnings};
    }
    if (now() >= end) break;
    await sleep(pollMs);
  }
  if (state === 'PROCESSING') {
    log('Apple still checks the build. The upload itself is complete.');
    return {id, state, parts: parts.length, warnings: []};
  }
  throw new Error(
    `App Store Connect did not start on the upload ${id} (state ${state}). Look at it before a new upload.`,
  );
}

/** PUT each part, some at a time, with new tries for a part that can pass later. */
async function sendParts({ipa, parts, fetchImpl, sleep, log}) {
  const fh = await open(ipa, 'r');
  const queue = parts.map((p, i) => ({...p, n: i + 1}));
  let failed = null;
  const worker = async () => {
    for (;;) {
      const p = failed ? null : queue.shift();
      if (!p) return;
      const bytes = Buffer.alloc(p.length);
      const {bytesRead} = await fh.read(bytes, 0, p.length, p.offset);
      if (bytesRead !== p.length) {
        throw new Error(`the file changed: part ${p.n} has ${bytesRead} bytes`);
      }
      const headers = Object.fromEntries(
        (p.requestHeaders || []).map(h => [h.name, h.value]),
      );
      for (let n = 1; ; n++) {
        let status = 0;
        let why = '';
        try {
          const r = await fetchImpl(p.url, {
            method: p.method || 'PUT',
            headers,
            body: bytes,
          });
          status = r.status;
          await r.arrayBuffer?.().catch(() => {});
          if (r.ok) break;
        } catch (e) {
          why = String(e?.cause?.message || e?.message || e).slice(0, 200);
        }
        const what = `part ${p.n} of ${parts.length}: ${
          status ? `HTTP ${status}` : why
        }`;
        if (!canRetry(status) || n >= PART_TRIES) throw new Error(what);
        log(`${what}. Try ${n + 1} of ${PART_TRIES}`);
        await sleep(n * 3000);
      }
    }
  };
  try {
    const runs = Array.from({length: PARALLEL_PARTS}, () =>
      worker().catch(e => {
        failed = failed || e;
      }),
    );
    await Promise.all(runs);
  } finally {
    await fh.close();
  }
  if (failed) throw failed;
}

async function main(argv) {
  const flags = argv.filter(a => a.startsWith('-'));
  const files = argv.filter(a => !a.startsWith('-'));
  if (files.length !== 1 || flags.some(f => f !== '--rehearse')) {
    console.error(
      'usage: node scripts/testflight-upload.mjs <path of the .ipa> [--rehearse]',
    );
    return 2;
  }
  let made = 0;
  let jwt = '';
  const token = () => {
    if (!jwt || Date.now() - made > TOKEN_MS) {
      jwt = ascJwtFromSettings();
      made = Date.now();
    }
    return jwt;
  };
  try {
    const ipa = resolve(files[0]);
    const info = readIpa(ipa);
    console.log(`${info.bundleId} ${info.version} (${info.build}): ${ipa}`);
    const appId = await resolveAppId(info.bundleId, token());
    if (!appId)
      throw new Error(`no App Store Connect app for ${info.bundleId}`);
    const r = await uploadIpa({
      ipa,
      info,
      appId,
      token,
      rehearse: flags.includes('--rehearse'),
    });
    if (r.state !== 'REHEARSED') console.log(`UPLOAD SUCCEEDED (${r.state})`);
    return 0;
  } catch (e) {
    console.error(`❌ UPLOAD FAILED: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
