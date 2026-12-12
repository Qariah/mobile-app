// @ai
//
// scripts/lib/gh-identity.mjs — the GitHub identity of a script write.
// ---------------------------------------------------------------------------
// Rollout step 2 of "Qariah pipeline on GitHub": agents post as the bot, so an
// answer counts only when its author is the owner's login. Every GitHub write of
// scripts/lib/triage-common.mjs (and so of scripts/owner-queue.mjs, scripts/dispatcher.mjs
// and scripts/dispatcher-shadow.mjs) gets its `gh` environment from ghEnvFor().
//
//   - The bot: when QARIAH_BOT_APP_ID and QARIAH_BOT_PRIVATE_KEY_PATH have a value
//     (the environment, else `.env.local`, see scripts/lib/env.mjs), a write uses a
//     GitHub App installation token (GH_TOKEN). QARIAH_BOT_PRIVATE_KEY_PATH is a path
//     to the PEM file, or an `op://` reference that `$HOME/.claude/bin/op-auto read`
//     resolves (QARIAH_OP_AUTO overrides that path). QARIAH_BOT_INSTALLATION_ID is
//     optional: without it, the script asks GitHub for the installation of the repo.
//   - The owner: with no bot settings, a write uses the owner's `gh` login (no
//     change to the environment). This is the state until the owner makes the App.
//   - `as: 'owner'`: a write that records the owner's own words (an applied digest
//     reply, `owner-queue.mjs answer --by=owner`) always uses the owner's login.
//
// When the bot settings have a value and the token fails, the write fails. It does
// not fall back to the owner's login: a bot write under the owner's login could
// count as an owner answer.
//
// The token stays in the memory of the process. This module never prints it and
// never writes it to a file. A read (GET) keeps the owner's login.

import {createSign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {loadEnv} from './env.mjs';

export const BOT_NAMES = [
  'QARIAH_BOT_APP_ID',
  'QARIAH_BOT_PRIVATE_KEY_PATH',
  'QARIAH_BOT_INSTALLATION_ID',
  'QARIAH_BOT_LOGIN',
];

const API = 'https://api.github.com';
/** Get a new token when the cached one has less than this left. */
const REFRESH_MS = 5 * 60 * 1000;

let envLoaded = false;
let cache = null; // {token, expiresMs, key}

/** Forget the cached token and the loaded settings (the tests use it). */
export function resetIdentityCache() {
  cache = null;
  envLoaded = false;
}

/** The bot settings, or null when the bot is not set up. */
export function botConfig(
  env = process.env,
  {load = env === process.env} = {},
) {
  if (load && !envLoaded) {
    envLoaded = true;
    try {
      loadEnv({env, names: BOT_NAMES});
    } catch {
      // No .env.local: the environment alone decides.
    }
  }
  const appId = String(env.QARIAH_BOT_APP_ID || '').trim();
  const keyPath = String(env.QARIAH_BOT_PRIVATE_KEY_PATH || '').trim();
  if (!appId || !keyPath) return null;
  return {
    appId,
    keyPath,
    installationId: String(env.QARIAH_BOT_INSTALLATION_ID || '').trim() || null,
    login: String(env.QARIAH_BOT_LOGIN || '').trim() || null,
  };
}

/** The login that bot writes show (for the trust checks), or null. */
export function botLogin(env = process.env) {
  const c = botConfig(env);
  return c ? c.login : String(env.QARIAH_BOT_LOGIN || '').trim() || null;
}

const b64url = s =>
  Buffer.from(s)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

/** The App JWT (RS256, valid 9 minutes, issued 60 s back for clock skew). */
export function appJwt({
  appId,
  privateKeyPem,
  nowS = Math.floor(Date.now() / 1000),
}) {
  const head = b64url(JSON.stringify({alg: 'RS256', typ: 'JWT'}));
  const body = b64url(
    JSON.stringify({iat: nowS - 60, exp: nowS + 540, iss: String(appId)}),
  );
  const sign = createSign('RSA-SHA256');
  sign.update(`${head}.${body}`);
  const sig = sign
    .sign(privateKeyPem)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${head}.${body}.${sig}`;
}

/** The PEM text: a file, or an op:// reference through op-auto. */
export function readPrivateKey(
  keyPath,
  {env = process.env, run = execFileSync} = {},
) {
  if (/^op:\/\//.test(keyPath)) {
    const opAuto =
      env.QARIAH_OP_AUTO || join(homedir(), '.claude', 'bin', 'op-auto');
    return run(opAuto, ['read', keyPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    });
  }
  return readFileSync(keyPath, 'utf8');
}

/**
 * One HTTPS call with curl. The Authorization header goes on stdin (curl -K -),
 * so the JWT is never in the process list.
 * @returns {{status:number, body:any}}
 */
function curlJson(method, url, bearer) {
  const config = [
    `url = "${url}"`,
    `request = "${method}"`,
    `header = "Authorization: Bearer ${bearer}"`,
    'header = "Accept: application/vnd.github+json"',
    'header = "X-GitHub-Api-Version: 2022-11-28"',
    'silent',
    'show-error',
    'write-out = "\\n%{http_code}"',
  ].join('\n');
  const out = execFileSync('curl', ['-K', '-'], {
    input: config,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60000,
  });
  const cut = out.lastIndexOf('\n');
  const status = Number(out.slice(cut + 1));
  const text = out.slice(0, cut);
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return {status, body};
}

/**
 * An installation token of the bot. Cached in memory until 5 minutes before it ends.
 * @param {object} o
 * @param {object} o.config     botConfig()
 * @param {string} o.repo       owner/name
 * @param {(method:string, url:string, bearer:string) => {status:number, body:any}} [o.http]
 * @param {(keyPath:string) => string} [o.readKey]
 */
export function installationToken({
  config,
  repo,
  http = curlJson,
  readKey = p => readPrivateKey(p),
  now = Date.now,
}) {
  const key = `${config.appId}:${repo}`;
  if (cache && cache.key === key && cache.expiresMs - now() > REFRESH_MS)
    return cache.token;
  const jwt = appJwt({
    appId: config.appId,
    privateKeyPem: readKey(config.keyPath),
    nowS: Math.floor(now() / 1000),
  });
  let id = config.installationId;
  if (!id) {
    const r = http('GET', `${API}/repos/${repo}/installation`, jwt);
    if (r.status !== 200 || !r.body || !r.body.id)
      throw new Error(
        `bot: the App has no installation on ${repo} (HTTP ${r.status})`,
      );
    id = String(r.body.id);
  }
  const t = http('POST', `${API}/app/installations/${id}/access_tokens`, jwt);
  if (t.status !== 201 || !t.body || !t.body.token)
    throw new Error(`bot: no installation token (HTTP ${t.status})`);
  cache = {
    token: t.body.token,
    expiresMs: Date.parse(t.body.expires_at) || now() + 50 * 60 * 1000,
    key,
  };
  return cache.token;
}

/**
 * The environment for one `gh` call.
 * @param {object} o
 * @param {boolean} o.write   true for a POST, PATCH, PUT or DELETE (or a `gh` write)
 * @param {'bot'|'owner'} [o.as]  'owner' keeps the owner's login for this write
 * @param {string} o.repo
 * @returns {{env: object, identity: 'bot'|'owner'}}
 */
export function ghEnvFor({
  write,
  as,
  repo,
  env = process.env,
  token = installationToken,
}) {
  if (!write || as === 'owner') return {env, identity: 'owner'};
  const config = botConfig(env);
  if (!config) return {env, identity: 'owner'};
  // A cloud session gets its token from the GitHub proxy: keep it.
  if (env.CLAUDE_CODE_REMOTE === 'true') return {env, identity: 'owner'};
  const t = token({config, repo});
  return {env: {...env, GH_TOKEN: t, GITHUB_TOKEN: t}, identity: 'bot'};
}
