// @ai
//
// scripts/lib/gmail-client.mjs
// ----------------------------
// A small Gmail REST client for the tech@qariah.org mailbox. The support-mail
// collector (scripts/support-mail-triage.mjs) uses it.
//
// WHY NOT THE MCP SERVER. The google-qariah MCP server gives Gmail tools only
// to a Claude session. A Claude session stops when the usage limit stops the
// Mac tasks. This client is plain Node, so a LaunchAgent can run the collector
// with no Claude session.
//
// CREDENTIALS. It uses the token that the google-qariah MCP server already
// keeps (no new credential, no new consent):
//   $WORKSPACE_MCP_CREDENTIALS_DIR/<email>.json
//   (default $HOME/.google_workspace_mcp/qariah/tech@qariah.org.json)
// The file holds the refresh token, the client ID and the client secret. When
// the file has no client ID or secret, the client reads them from the login
// keychain, service `google-qariah-mcp` (as ~/.claude/bin/google-qariah-mcp.sh
// does). The client refreshes the access token in memory only: it never writes
// the token file, so it cannot break the MCP server's copy.
// To sign in again: ~/.claude/bin/google-qariah-mcp.sh --auth
//
// It reads with GET (messages.list, messages.get). It has ONE write call,
// sendMessage (messages.send, scope gmail.send, which the token has). Two
// callers use it. The suggested-reply phase: support-reply.mjs checks the
// recipient against supportMail.forwarders before it builds the message. The
// urgent email (scripts/urgent-email.mjs): it sends only to tech@ itself. It
// never prints a token or a secret.

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
// One copy of the token endpoint (scripts/__tests__/script-helper-guard.test.mjs).
import {TOKEN_URL as DEFAULT_TOKEN_URI} from './google-play-auth.mjs';
import {redactSecrets} from './redact.mjs';

export const DEFAULT_MAILBOX = 'tech@qariah.org';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** The path of the token file of a mailbox. */
export function tokenPath(email = DEFAULT_MAILBOX, env = process.env) {
  const dir =
    env.WORKSPACE_MCP_CREDENTIALS_DIR ||
    join(homedir(), '.google_workspace_mcp', 'qariah');
  return join(dir, `${email}.json`);
}

/**
 * The expiry of the token file as ms since epoch. google-auth writes a naive
 * UTC time ("2026-12-04T06:42:11.123456"), so a time with no zone is UTC.
 */
export function parseExpiry(s) {
  if (!s) return 0;
  const str = String(s);
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(str) ? str : `${str}Z`);
  return Number.isFinite(t) ? t : 0;
}

function keychain(account) {
  try {
    return execFileSync(
      'security',
      ['find-generic-password', '-s', 'google-qariah-mcp', '-a', account, '-w'],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']},
    ).trim();
  } catch {
    return '';
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class GmailError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * Make a client.
 * @param {{email?:string, fetchImpl?:typeof fetch, now?:()=>number, readFile?:(p:string)=>string}} o
 */
export function makeGmailClient(o = {}) {
  const email = o.email || process.env.SUPPORT_MAIL_MAILBOX || DEFAULT_MAILBOX;
  const doFetch = o.fetchImpl || fetch;
  const now = o.now || Date.now;
  const readFile = o.readFile || (p => readFileSync(p, 'utf8'));
  let access = null;
  let accessUntil = 0;

  function credentials() {
    const p = tokenPath(email);
    let j;
    try {
      j = JSON.parse(readFile(p));
    } catch (e) {
      // A JSON error quotes part of the file, which holds the tokens. @ai
      throw new GmailError(
        `cannot read the Gmail token file ${p} (${
          e.code || redactSecrets(e.message)
        }). Run ~/.claude/bin/google-qariah-mcp.sh --auth`,
        0,
      );
    }
    return {
      token: j.token,
      expiry: parseExpiry(j.expiry),
      refresh: j.refresh_token,
      uri: j.token_uri || DEFAULT_TOKEN_URI,
      id: j.client_id || keychain('client_id'),
      secret: j.client_secret || keychain('client_secret'),
    };
  }

  async function accessToken() {
    if (access && accessUntil - 60_000 > now()) return access;
    const c = credentials();
    // The MCP server refreshes the file too: use its token while it is valid.
    if (c.token && c.expiry - 60_000 > now()) {
      access = c.token;
      accessUntil = c.expiry;
      return access;
    }
    if (!c.refresh || !c.id || !c.secret)
      throw new GmailError(
        'the Gmail token file has no refresh token, or no client ID or secret was found. Run ~/.claude/bin/google-qariah-mcp.sh --auth',
        0,
      );
    const res = await doFetch(c.uri, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: c.refresh,
        client_id: c.id,
        client_secret: c.secret,
      }).toString(),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token)
      throw new GmailError(
        `the Google token refresh failed: HTTP ${res.status} ${
          j.error || ''
        }. Run ~/.claude/bin/google-qariah-mcp.sh --auth`,
        res.status,
      );
    access = j.access_token;
    accessUntil = now() + (Number(j.expires_in) || 3600) * 1000;
    return access;
  }

  async function get(path, query) {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
    return call('GET', `${API}${path}${qs}`, path);
  }

  async function call(method, url, path, body) {
    let last;
    // A 5xx or a network error gets two more tries. A send is not tried again
    // after a 5xx or a network error: Gmail can have sent it (no double mail).
    const tries = method === 'GET' ? 3 : 1;
    for (let i = 0; i < tries; i++) {
      let res;
      try {
        res = await doFetch(url, {
          method,
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            ...(body ? {'content-type': 'application/json'} : {}),
          },
          ...(body ? {body: JSON.stringify(body)} : {}),
        });
      } catch (e) {
        if (e instanceof GmailError) throw e;
        last = new GmailError(
          `Gmail ${method} ${path}: ${redactSecrets(e.message, {
            values: [access],
          })}`,
          0,
        ); // @ai
        continue;
      }
      if (res.ok) return res.json();
      last = new GmailError(
        `Gmail ${method} ${path}: HTTP ${res.status}`,
        res.status,
      );
      if (res.status === 401) access = null;
      else if (res.status === 429) await sleep(2000 * (i + 1));
      else if (res.status < 500) throw last;
    }
    throw last;
  }

  return {
    email,
    /** The ids of the messages that match a Gmail query (newest first). */
    async listMessageIds(q, {max = 200} = {}) {
      const ids = [];
      let pageToken;
      do {
        const page = await get('/messages', {
          q,
          maxResults: String(Math.min(100, max)),
          ...(pageToken ? {pageToken} : {}),
        });
        for (const m of page.messages || []) ids.push(m);
        pageToken = page.nextPageToken;
      } while (pageToken && ids.length < max);
      return ids.slice(0, max);
    },
    /** One message, format=full. */
    getMessage(id) {
      return get(`/messages/${encodeURIComponent(id)}`, {format: 'full'});
    },
    /**
     * Send one message (messages.send). `raw` is a base64url RFC 2822 message
     * from buildRaw() in support-reply.mjs; `threadId` puts it in a thread.
     * @returns {Promise<{id:string, threadId:string}>}
     */
    sendMessage({raw, threadId}) {
      return call('POST', `${API}/messages/send`, '/messages/send', {
        raw,
        ...(threadId ? {threadId} : {}),
      });
    },
  };
}
