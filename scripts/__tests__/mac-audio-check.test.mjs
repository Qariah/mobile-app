#!/usr/bin/env node
// @ai
//
// Run:  node --test scripts/__tests__/mac-audio-check.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {REPAIR, judge, main} from '../mac-audio-check.mjs';

test('a sound that plays is OK', () => {
  assert.equal(judge({status: 0, stderr: ''}).code, 0);
});

test('the failure of 2026-12-21 is BROKEN, with the reason and the repair', () => {
  const v = judge({
    status: 1,
    stderr: 'Error: AudioQueueStart failed (-66681)\n',
  });
  assert.equal(v.code, 1);
  assert.match(v.line, /AudioQueueStart failed \(-66681\)/);
  assert.match(v.line, /test iPhone/);
  assert.ok(v.line.includes(REPAIR));
});

test('no answer and a missing afplay are BROKEN too', () => {
  assert.match(judge({status: null, signal: 'SIGTERM'}).line, /no answer/);
  assert.match(
    judge({status: null, error: new Error('spawn afplay ENOENT')}).line,
    /ENOENT/,
  );
});

test('main plays at volume 0, and does nothing on another system', () => {
  let args = null;
  const spawn = (_cmd, a) => {
    args = a;
    return {status: 0, stderr: ''};
  };
  assert.equal(
    main(spawn, 'darwin', () => null),
    0,
  );
  assert.deepEqual(args.slice(0, 2), ['-v', '0']);
  args = null;
  assert.equal(
    main(spawn, 'linux', () => null),
    2,
  );
  assert.equal(args, null);
});
