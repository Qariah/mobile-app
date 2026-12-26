// @ai
//
// scripts/lib/asc-client.mjs
// --------------------------
// Minimal App Store Connect API client (ES256 JWT, no deps) shared by the iOS
// user-voice lanes: appstore-reviews-triage + testflight-feedback-triage.
//
// Auth (read-only use here):
//   CI    — APP_STORE_CONNECT_API_KEY_ID + _ISSUER_ID + _API_KEY_P8_B64 (base64 of the .p8)
//   local — APP_STORE_CONNECT_API_KEY_ID + _ISSUER_ID + the .p8 file at
//           ~/.appstoreconnect/private_keys/AuthKey_<id>.p8
//
// The JWT is signed locally and short-lived (10 min); the private key and the
// token are never logged. The same key the release pipeline uses for altool
// uploads also reads customerReviews + betaFeedback*Submissions (App Manager
// role) — no extra credential.
//
// ascJwt() reads the environment only, so its caller sources `.env.local`. A
// caller that must work in a shell with no sourced `.env.local` (the Promoter's
// TestFlight step: the publish guard admits only the plain command) uses
// ascJwtFromSettings(), which finds the settings itself (ascKeySettings()).

import {Buffer} from 'node:buffer';
import crypto from 'node:crypto';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {envLocalFiles, readEnvText, vaultFill} from './env.mjs';
import {redactSecrets} from './redact.mjs';

/** The names of the App Store Connect key settings. */
export const ASC_KEY_VARS = Object.freeze({
  keyId: 'APP_STORE_CONNECT_API_KEY_ID',
  issuer: 'APP_STORE_CONNECT_ISSUER_ID',
  p8B64: 'APP_STORE_CONNECT_API_KEY_P8_B64',
});

// The `.env.local` files that ascKeySettings() reads (this checkout, then the
// main checkout) and the parser of their lines live in the one loader,
// scripts/lib/env.mjs. They stay exported here for the callers of this module.
export {envLocalFiles, readEnvText};

/**
 * The App Store Connect key settings, in the order of the "Portable paths" rule
 * (CLAUDE.md): each name from the environment, then from the first `.env.local`
 * in `files` that has it. The private key then comes from
 * APP_STORE_CONNECT_API_KEY_P8_B64 or the documented default
 * ~/.appstoreconnect/private_keys/AuthKey_<keyId>.p8 (loadP8 below).
 *
 * → {keyId, issuer, p8B64, from, files}. `from` names the source of each
 * setting ('env' or a file path); it never holds a value.
 */
export function ascKeySettings({
  env = process.env,
  files: givenFiles,
  read = p => readFileSync(p, 'utf8'),
} = {}) {
  const files = givenFiles ?? envLocalFiles();
  const names = Object.values(ASC_KEY_VARS);
  const found = {};
  const from = {};
  for (const n of names) {
    if (env[n]) {
      found[n] = env[n];
      from[n] = 'env';
    }
  }
  for (const f of files) {
    if (names.every(n => found[n])) break;
    let text;
    try {
      text = read(f);
    } catch {
      continue;
    }
    const values = readEnvText(text, names);
    for (const n of names) {
      if (!found[n] && values[n]) {
        found[n] = values[n];
        from[n] = f;
      }
    }
  }
  // Secrets phase 4: with the default files, the vault fills a missing key id or
  // issuer (scripts/lib/env.mjs vaultFill; one request, once a process).
  const {keyId, issuer} = ASC_KEY_VARS;
  if (
    givenFiles === undefined &&
    process.env.QARIAH_ENV_FILES === undefined &&
    !(found[keyId] && found[issuer])
  ) {
    const got = {...found};
    for (const n of vaultFill({env: got, names}).set) {
      found[n] = got[n];
      from[n] = 'vault';
    }
  }
  return {
    keyId: found[ASC_KEY_VARS.keyId],
    issuer: found[ASC_KEY_VARS.issuer],
    p8B64: found[ASC_KEY_VARS.p8B64],
    from,
    files,
  };
}

/** ascJwt() with the settings that ascKeySettings() found. */
export function ascJwtFromSettings(settings = ascKeySettings()) {
  if (!settings.keyId || !settings.issuer) {
    // The file paths come first: a caller may cut a long message at 300 characters.
    throw new Error(
      `No App Store Connect key. Looked in: the environment, ${
        settings.files.join(', ') || '.env.local'
      }, the 1Password vault. ` +
        `Set ${ASC_KEY_VARS.keyId} and ${ASC_KEY_VARS.issuer} in one of them.`,
    );
  }
  return ascJwt({
    keyId: settings.keyId,
    issuer: settings.issuer,
    p8B64: settings.p8B64,
  });
}

const b64u = o =>
  Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString(
    'base64url',
  );

function loadP8(keyId, p8B64 = process.env.APP_STORE_CONNECT_API_KEY_P8_B64) {
  if (p8B64) {
    return Buffer.from(p8B64, 'base64').toString('utf8');
  }
  const p = `${homedir()}/.appstoreconnect/private_keys/AuthKey_${keyId}.p8`;
  try {
    return readFileSync(p, 'utf8');
  } catch {
    throw new Error(
      `No ASC private key: set APP_STORE_CONNECT_API_KEY_P8_B64 (base64 of the .p8) ` +
        `or place the key at ${p}.`,
    );
  }
}

// A caller with its own key (scripts/signals/asc-reports-copy.mjs uses a
// Sales-role key) passes {keyId, issuer, p8B64}; everyone else uses the
// APP_STORE_CONNECT_* variables.
export function ascJwt({
  keyId = process.env.APP_STORE_CONNECT_API_KEY_ID,
  issuer = process.env.APP_STORE_CONNECT_ISSUER_ID,
  p8B64,
} = {}) {
  if (!keyId || !issuer) {
    throw new Error(
      'Set APP_STORE_CONNECT_API_KEY_ID and APP_STORE_CONNECT_ISSUER_ID.',
    );
  }
  const p8 = loadP8(keyId, p8B64 || process.env.APP_STORE_CONNECT_API_KEY_P8_B64);
  const now = Math.floor(Date.now() / 1000);
  const header = b64u({alg: 'ES256', kid: keyId, typ: 'JWT'});
  const payload = b64u({
    iss: issuer,
    iat: now,
    exp: now + 600,
    aud: 'appstoreconnect-v1',
  });
  const sig = crypto
    .createSign('SHA256')
    .update(`${header}.${payload}`)
    .sign({key: p8, dsaEncoding: 'ieee-p1363'})
    .toString('base64url');
  return `${header}.${payload}.${sig}`;
}

// An error from ascGet has `status` (the HTTP status) and `path` (the path with no
// query). A network error (no answer) has no status and `network: true`.
// Each error text goes through redactSecrets (scripts/lib/redact.mjs): the JWT,
// an Authorization value and any JWT-shaped string become [REDACTED] (thread
// retro 2026-12-13, lesson 20: an ascGet error printed an ASC JWT). @ai
export async function ascGet(path, jwt, {fetchImpl = fetch} = {}) {
  const where = path.split('?')[0];
  let r;
  try {
    r = await fetchImpl(`https://api.appstoreconnect.apple.com${path}`, {
      headers: {Authorization: `Bearer ${jwt}`},
    });
  } catch (e) {
    const err = new Error(
      `ASC network error on ${where}: ${redactSecrets(String(e?.message || e), {
        values: [jwt],
      }).slice(0, 300)}`,
    );
    err.network = true;
    err.path = where;
    throw err;
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg =
      body.errors?.[0]?.detail || body.errors?.[0]?.title || `HTTP ${r.status}`;
    const err = new Error(
      `ASC ${r.status} on ${where}: ${redactSecrets(String(msg), {
        values: [jwt],
      }).slice(0, 300)}`,
    );
    err.status = r.status;
    err.path = where;
    throw err;
  }
  return body;
}

/**
 * True when an ascGet error is an outage on Apple's side: an HTTP 5xx or a
 * network error. A 4xx (auth, permission, a bad path) is our fault: false.
 */
export function isAscOutage(e) {
  return Boolean(e && (e.network || (e.status >= 500 && e.status <= 599)));
}

/** The waits before each new try of ascGetRetry, in milliseconds. */
export const ASC_RETRY_DELAYS_MS = Object.freeze([5000, 15000, 45000]);

/**
 * ascGet, and on an outage (isAscOutage) try again after each wait in `delaysMs`
 * (default 5 s, 15 s, 45 s: four tries in all). A 4xx throws at once. After the
 * last try it throws the last error, with `tries` set to the number of tries.
 */
export async function ascGetRetry(
  path,
  jwt,
  {
    fetchImpl = fetch,
    delaysMs = ASC_RETRY_DELAYS_MS,
    sleep = ms => new Promise(res => setTimeout(res, ms)),
    log = () => {},
  } = {},
) {
  for (let i = 0; ; i++) {
    try {
      return await ascGet(path, jwt, {fetchImpl});
    } catch (e) {
      if (!isAscOutage(e) || i >= delaysMs.length) {
        e.tries = i + 1;
        throw e;
      }
      log(
        `  ⚠ ${e.message} — try ${i + 2} of ${delaysMs.length + 1} in ${
          delaysMs[i] / 1000
        } s`,
      );
      await sleep(delaysMs[i]);
    }
  }
}

// POST a JSON:API document. Used by scripts/review-reply.mjs to create a
// customerReviewResponse (the developer reply under an App Store review).
export async function ascPost(path, data, jwt) {
  const r = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg =
      body.errors?.[0]?.detail || body.errors?.[0]?.title || `HTTP ${r.status}`;
    throw new Error(
      redactSecrets(`ASC ${r.status} on POST ${path}: ${String(msg)}`, {
        values: [jwt],
      }).slice(0, 400),
    );
  }
  return body;
}

// Resolve the numeric ASC app id for a bundle id (cached by the caller if needed).
// The bundleId filter also matches longer ids: the production bundle id
// returns the beta app (its id plus .beta) first. Match the bundle id exactly.
export async function resolveAppId(bundleId, jwt) {
  const body = await ascGet(
    `/v1/apps?filter[bundleId]=${encodeURIComponent(
      bundleId,
    )}&fields[apps]=bundleId&limit=20`,
    jwt,
  );
  return (body.data || []).find(a => a.attributes?.bundleId === bundleId)?.id || null;
}
