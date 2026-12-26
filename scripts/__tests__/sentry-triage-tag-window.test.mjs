// @ai
// #1608: Sentry ignores `statsPeriod` on the issue tag endpoint, so the tag
// counts in a filed issue are lifetime counts. The issue body must not label
// them with the run window ("Affected (last 24h)"), and the request must not
// send a parameter that implies a window.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const src = readFileSync(
  fileURLToPath(new URL('../sentry-triage.mjs', import.meta.url)),
  'utf8',
);

test('the issue body labels the tag counts as all time', () => {
  assert.match(src, /### Affected \(all time\)/);
  assert.doesNotMatch(src, /### Affected \(last /);
});

test('fetchTag sends no statsPeriod to the issue tag endpoint', () => {
  const start = src.indexOf('async function fetchTag(');
  assert.ok(start >= 0, 'fetchTag exists');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.match(body, /\/issues\/\$\{issueId\}\/tags\//);
  assert.doesNotMatch(body, /statsPeriod/);
});
