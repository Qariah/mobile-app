#!/usr/bin/env node
// @ai
//
// scripts/__tests__/redact.test.mjs
// ---------------------------------
// The redaction helper scripts/lib/redact.mjs, and the error path of `ascGet`
// in scripts/lib/asc-client.mjs (thread retro 2026-12-13, lesson 20: an ascGet
// error printed an App Store Connect JWT). Every token here is fake.
//
// Run:  node --test scripts/__tests__/redact.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {REDACTED, redactSecrets} from '../lib/redact.mjs';
import {ascGet, ascGetRetry} from '../lib/asc-client.mjs';
import {errorText} from '../lib/asc-phased-gate.mjs';

// A fake JWT: base64url of {"alg":"ES256","kid":"FAKE"} . {"iss":"fake"} . "signature-fake".
const FAKE_JWT =
  'eyJhbGciOiJFUzI1NiIsImtpZCI6IkZBS0UifQ.eyJpc3MiOiJmYWtlIn0.c2lnbmF0dXJlLWZha2U';
const FAKE_GH = `ghp_${'a1B2'.repeat(9)}`;
// Built at run time: scripts/check-url-leaks.sh flags a PEM header in source.
const PEM_BEGIN = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');

describe('redactSecrets', () => {
  it('redacts an Authorization header value in each common shape', () => {
    for (const text of [
      `Authorization: Bearer ${FAKE_JWT}`,
      `authorization: Basic dXNlcjpwYXNzd29yZA==`,
      `{"Authorization":"Bearer abc.def.ghi"}`,
      `headers: { authorization: 'token xyz-123' }`,
    ]) {
      const out = redactSecrets(text);
      assert.match(out, /authorization["']?\s*[:=]\s*["']?\[REDACTED\]/i, text);
      assert.doesNotMatch(out, /abc\.def|xyz-123|dXNlcjpw|eyJ/, text);
    }
  });

  it('redacts a Bearer token outside a header', () => {
    assert.equal(
      redactSecrets('send Bearer sk-fake-token-123, then stop'),
      `send Bearer ${REDACTED}, then stop`,
    );
  });

  it('redacts a JWT-shaped string, also one that a slice cut', () => {
    assert.equal(
      redactSecrets(`token ${FAKE_JWT} end`),
      `token ${REDACTED} end`,
    );
    assert.equal(
      redactSecrets(`cut ${FAKE_JWT.slice(0, 50)}`),
      `cut ${REDACTED}`,
    );
  });

  it('redacts known token prefixes, secret JSON fields and URL parameters', () => {
    assert.equal(redactSecrets(`gh: ${FAKE_GH} done`), `gh: ${REDACTED} done`);
    assert.equal(
      redactSecrets(
        '{"access_token":"ya29.fakefakefake","refresh_token":"1//0fake"}',
      ),
      `{"access_token":"${REDACTED}","refresh_token":"${REDACTED}"}`,
    );
    assert.equal(
      redactSecrets('https://x.test/y?access_token=abc123&page=2'),
      `https://x.test/y?access_token=${REDACTED}&page=2`,
    );
    assert.equal(
      redactSecrets(`${PEM_BEGIN}\nMIIEfake\n-----END PRIVATE KEY----- after`),
      `${REDACTED} after`,
    );
  });

  it('redacts a known value of the call, but not a short one', () => {
    assert.equal(
      redactSecrets('value supersecretvalue here', {
        values: ['supersecretvalue'],
      }),
      `value ${REDACTED} here`,
    );
    assert.equal(
      redactSecrets('a short abc', {values: ['abc', null, undefined]}),
      'a short abc',
    );
  });

  it('keeps ordinary error text', () => {
    for (const text of [
      'HTTP 401 on /v1/builds: NOT_AUTHORIZED',
      'the Authorization header goes on stdin',
      'fetch failed (ECONNRESET)',
      'pageToken=keepme',
    ])
      assert.equal(redactSecrets(text), text);
    assert.equal(redactSecrets(undefined), '');
  });
});

describe('ascGet error text has no token', () => {
  it('a network error that quotes the request headers', async () => {
    const fetchImpl = async (url, init) => {
      throw new Error(
        `request to ${url} failed, headers ${JSON.stringify(init.headers)}`,
      );
    };
    await assert.rejects(
      ascGet('/v1/apps?limit=1', FAKE_JWT, {fetchImpl}),
      e => {
        assert.equal(e.network, true);
        assert.equal(e.path, '/v1/apps');
        assert.ok(!e.message.includes(FAKE_JWT), e.message);
        assert.ok(!e.message.includes('eyJ'), e.message);
        assert.match(e.message, /^ASC network error on \/v1\/apps: /);
        assert.match(e.message, /\[REDACTED\]/);
        return true;
      },
    );
  });

  it('an HTTP error whose body echoes a token', async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 401,
      json: async () => ({
        errors: [
          {detail: `The token ${FAKE_JWT} is not valid (Bearer ${FAKE_JWT})`},
        ],
      }),
    });
    await assert.rejects(ascGet('/v1/builds', FAKE_JWT, {fetchImpl}), e => {
      assert.equal(e.status, 401);
      assert.ok(!e.message.includes(FAKE_JWT), e.message);
      assert.match(
        e.message,
        /^ASC 401 on \/v1\/builds: The token \[REDACTED\] is not valid/,
      );
      return true;
    });
  });

  it('the retry warning prints the redacted text', async () => {
    const lines = [];
    let n = 0;
    const fetchImpl = async () => {
      n++;
      throw new Error(`socket hang up, Authorization: Bearer ${FAKE_JWT}`);
    };
    await assert.rejects(
      ascGetRetry('/v1/apps', FAKE_JWT, {
        fetchImpl,
        delaysMs: [0],
        sleep: async () => null,
        log: l => lines.push(l),
      }),
      e => !e.message.includes(FAKE_JWT),
    );
    assert.equal(n, 2);
    assert.ok(lines.length >= 1);
    for (const l of lines) assert.ok(!l.includes(FAKE_JWT), l);
  });

  it('errorText of the phased-release gate redacts the cause too', () => {
    const e = new Error('fetch failed');
    e.cause = {message: `bad header Authorization: Bearer ${FAKE_JWT}`};
    assert.ok(!errorText(e).includes(FAKE_JWT));
    assert.match(
      errorText(e),
      /^fetch failed \(bad header Authorization: \[REDACTED\]\)$/,
    );
  });
});
