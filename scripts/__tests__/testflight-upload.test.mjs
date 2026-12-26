// @ai-generated
// scripts/testflight-upload.mjs (#1643): the upload through the Build Upload API. Each test uses
// a fake App Store Connect, so none needs the network.
// Run:  node --test scripts/__tests__/testflight-upload.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PART_TRIES, canRetry, uploadIpa} from '../testflight-upload.mjs';

const SCRIPT = fileURLToPath(
  new URL('../testflight-upload.mjs', import.meta.url),
);
const BYTES = Buffer.from('0123456789');
const INFO = {bundleId: 'com.qariah.app.beta', version: '3.2.9', build: '6400'};

/** A fake App Store Connect. `over` replaces an answer: {'PUT part-2': [503, 200]}. */
function store({states = ['PROCESSING', 'COMPLETE'], over = {}, parts} = {}) {
  const calls = [];
  const left = Object.fromEntries(
    Object.entries(over).map(([k, v]) => [k, [...v]]),
  );
  const answer = (status, body = {}) => ({
    ok: status < 400,
    status,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const u = new URL(url);
    const key = `${method} ${u.pathname
      .replace('/v1/', '')
      .replace(/^\//, '')}`;
    calls.push({
      key,
      headers: init.headers,
      body: init.body,
      json: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    });
    const forced = left[key]?.shift();
    if (forced === 'network') throw new TypeError('fetch failed');
    if (forced && forced >= 400) {
      return answer(forced, {errors: [{detail: `forced ${forced}`}]});
    }
    if (key === 'POST buildUploads') return answer(201, {data: {id: 'U1'}});
    if (key === 'POST buildUploadFiles') {
      return answer(201, {
        data: {
          id: 'F1',
          attributes: {
            uploadOperations: parts || [
              {
                method: 'PUT',
                url: 'https://cdn.example/part-1',
                offset: 0,
                length: 6,
                requestHeaders: [{name: 'x-part', value: '1'}],
              },
              {
                method: 'PUT',
                url: 'https://cdn.example/part-2',
                offset: 6,
                length: 4,
                requestHeaders: [],
              },
            ],
          },
        },
      });
    }
    if (key === 'GET buildUploads/U1') {
      const state = states.length > 1 ? states.shift() : states[0];
      return answer(200, {
        data: {
          attributes: {
            state: {
              state,
              errors:
                state === 'FAILED'
                  ? [{code: '90189', description: 'Redundant Binary Upload'}]
                  : [],
            },
          },
        },
      });
    }
    return answer(200);
  };
  return {calls, fetchImpl, keys: () => calls.map(c => c.key)};
}

async function run(s, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'testflight-upload-'));
  const ipa = join(dir, 'app.ipa');
  writeFileSync(ipa, BYTES);
  const logs = [];
  let clock = 0;
  try {
    const result = await uploadIpa({
      ipa,
      info: INFO,
      appId: 'A1',
      token: () => 'secret-token',
      fetchImpl: s.fetchImpl,
      sleep: async ms => {
        clock += ms;
      },
      now: () => clock,
      log: l => logs.push(l),
      ...extra,
    });
    return {result, logs};
  } catch (error) {
    return {error, logs};
  } finally {
    rmSync(dir, {recursive: true});
  }
}

test('it reserves, sends each byte range, commits, and waits for COMPLETE', async () => {
  const s = store();
  const {result} = await run(s);
  assert.deepEqual(
    {id: result.id, state: result.state, parts: result.parts},
    {id: 'U1', state: 'COMPLETE', parts: 2},
  );
  const [up, file] = s.calls;
  assert.deepEqual(up.json.data.attributes, {
    cfBundleShortVersionString: '3.2.9',
    cfBundleVersion: '6400',
    platform: 'IOS',
  });
  assert.equal(up.json.data.relationships.app.data.id, 'A1');
  assert.deepEqual(file.json.data.attributes, {
    assetType: 'ASSET',
    fileName: 'app.ipa',
    fileSize: 10,
    uti: 'com.apple.ipa',
  });
  const sent = Object.fromEntries(
    s.calls.filter(c => c.key.startsWith('PUT')).map(c => [c.key, c]),
  );
  assert.equal(sent['PUT part-1'].body.toString(), '012345');
  assert.equal(sent['PUT part-2'].body.toString(), '6789');
  assert.deepEqual(sent['PUT part-1'].headers, {'x-part': '1'});
  const commit = s.calls.find(c => c.key === 'PATCH buildUploadFiles/F1');
  assert.deepEqual(commit.json.data.attributes, {uploaded: true});
  assert.ok(!s.keys().some(k => k.startsWith('DELETE')));
});

test('the API token never goes to the address of a part', async () => {
  const s = store();
  await run(s);
  for (const c of s.calls.filter(x => x.key.startsWith('PUT'))) {
    assert.ok(!JSON.stringify(c.headers).includes('secret-token'));
  }
});

test('a part that fails for a moment goes again', async () => {
  const s = store({over: {'PUT part-2': [503, 'network', 429]}});
  const {result} = await run(s);
  assert.equal(result.state, 'COMPLETE');
  assert.equal(s.keys().filter(k => k === 'PUT part-2').length, 4);
});

test('a part that never passes stops the upload and deletes the reservation', async () => {
  for (const [codes, tries] of [
    [[403], 1],
    [Array(PART_TRIES).fill(500), PART_TRIES],
  ]) {
    const s = store({over: {'PUT part-1': codes}});
    const {error} = await run(s);
    assert.match(error.message, /part 1 of 2: HTTP/);
    assert.equal(s.keys().filter(k => k === 'PUT part-1').length, tries);
    assert.ok(s.keys().includes('DELETE buildUploads/U1'));
    assert.ok(!s.keys().some(k => k.startsWith('PATCH')), 'no commit');
  }
});

test('parts that do not cover the file stop the upload', async () => {
  const s = store({
    parts: [
      {method: 'PUT', url: 'https://cdn.example/p', offset: 0, length: 6},
    ],
  });
  const {error} = await run(s);
  assert.match(error.message, /6 bytes, but the file has 10 bytes/);
  assert.ok(!s.keys().some(k => k.startsWith('PUT')));
  assert.ok(s.keys().includes('DELETE buildUploads/U1'));
});

test('a rehearsal sends the parts, deletes the reservation and never commits', async () => {
  const s = store();
  const {result} = await run(s, {rehearse: true});
  assert.equal(result.state, 'REHEARSED');
  assert.equal(s.calls[0].json.data.attributes.cfBundleVersion, '6400.0.1');
  assert.equal(s.keys().at(-1), 'DELETE buildUploads/U1');
  assert.ok(!s.keys().some(k => k.startsWith('PATCH')));
});

test('a rehearsal refuses the production app before it calls Apple', async () => {
  const s = store();
  const {error} = await run(s, {
    rehearse: true,
    info: {...INFO, bundleId: 'com.qariah.app'},
  });
  assert.match(error.message, /only com\.qariah\.app\.beta/);
  assert.equal(s.calls.length, 0);
});

test('a build that Apple refuses is an error with the reason of Apple', async () => {
  const {error} = await run(store({states: ['PROCESSING', 'FAILED']}));
  assert.match(error.message, /90189 Redundant Binary Upload/);
});

test('after the commit nothing deletes the upload', async () => {
  const s = store({over: {'PATCH buildUploadFiles/F1': [409]}});
  const {error} = await run(s);
  assert.match(error.message, /HTTP 409 forced 409/);
  assert.ok(!s.keys().some(k => k.startsWith('DELETE')));
});

test('at the time limit PROCESSING is a success and AWAITING_UPLOAD is an error', async () => {
  const ok = await run(store({states: ['PROCESSING']}), {waitMs: 30000});
  assert.equal(ok.result.state, 'PROCESSING');
  const no = await run(store({states: ['AWAITING_UPLOAD']}), {waitMs: 30000});
  assert.match(no.error.message, /did not start on the upload U1/);
});

test('an error text never holds the token', async () => {
  const s = store();
  const {error} = await run({
    ...s,
    fetchImpl: async () => {
      throw new Error('bad header Bearer secret-token');
    },
  });
  assert.ok(!error.message.includes('secret-token'), error.message);
});

test('canRetry and the usage error', () => {
  assert.deepEqual([0, 429, 500, 503, 400, 403, 409].map(canRetry), [
    true,
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
  for (const args of [[], ['a.ipa', 'b.ipa'], ['a.ipa', '--prod']]) {
    assert.equal(spawnSync('node', [SCRIPT, ...args]).status, 2);
  }
});
