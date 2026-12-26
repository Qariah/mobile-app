// @ai
// Unit tests for the age of stuck issues in the Daily Triage Digest
// (scripts/triage-digest.mjs; TECH_DEBT #200, item 5).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BUCKETS} from '../lib/triage-taxonomy.mjs';
import {ageDays, renderBody} from '../triage-digest.mjs';

const NOW = Date.parse('2026-12-12T15:00:00Z');
const counts = {memberCounts: new Map(), waitingCounts: new Map()};
const item = (number, createdAt, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: [],
  severity: 'unknown',
  createdAt,
  ...extra,
});
const empty = () => Object.fromEntries(Object.keys(BUCKETS).map(k => [k, []]));

test('ageDays counts whole days and rejects a missing time', () => {
  assert.equal(ageDays('2026-12-12T14:00:00Z', NOW), 0);
  assert.equal(ageDays('2026-12-10T16:00:00Z', NOW), 1);
  assert.equal(ageDays('2026-12-02T15:00:00Z', NOW), 10);
  assert.equal(ageDays('2026-12-13T15:00:00Z', NOW), 0);
  assert.equal(ageDays(undefined, NOW), null);
  assert.equal(ageDays('not a date', NOW), null);
});

test('awaiting-merge and investigation lines show the age, oldest first', () => {
  const b = empty();
  b['awaiting-merge'] = [
    item(10, '2026-12-11T15:00:00Z'),
    item(11, '2026-11-12T15:00:00Z'),
    item(12, undefined),
  ];
  b.investigation = [item(20, '2026-12-05T15:00:00Z')];
  const body = renderBody(b, [], counts, 'x', [], NOW);
  assert.match(body, /- #11 — Issue 11 · open 30d/);
  assert.match(body, /- #10 — Issue 10 · open 1d/);
  assert.match(body, /- #12 — Issue 12$/m);
  assert.match(body, /- #20 — Issue 20 · open 7d/);
  assert.ok(body.indexOf('#11 ') < body.indexOf('#10 '));
  assert.ok(body.indexOf('#10 ') < body.indexOf('#12 '));
});

test('severity still comes before age, so the cap never hides a severe issue', () => {
  const b = empty();
  b.investigation = [
    item(40, '2026-09-01T15:00:00Z', {severity: 'low'}),
    item(41, '2026-12-11T15:00:00Z', {severity: 'high'}),
  ];
  const body = renderBody(b, [], counts, 'x', [], NOW);
  assert.ok(body.indexOf('#41 ') < body.indexOf('#40 '));
});

test('other buckets show no age and keep the severity order', () => {
  const b = empty();
  b.review = [item(30, '2026-11-01T15:00:00Z')];
  const body = renderBody(b, [], counts, 'x', [], NOW);
  assert.match(body, /- #30 — Issue 30$/m);
});
