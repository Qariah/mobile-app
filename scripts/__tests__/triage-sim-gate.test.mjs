#!/usr/bin/env node
// @ai
//
// scripts/__tests__/triage-sim-gate.test.mjs
// ------------------------------------------
// node:test suite for the simulator gate of the Sentry triage bot
// (scripts/lib/triage-sim-gate.mjs, wired into scripts/sentry-triage.mjs).
// GitHub #1357: Sentry QARIAHV2-9J (App Hang, level error) was filed as #1355,
// but all 4 of its events came from iOS simulators on train builds.
//
// Part 1 tests the pure functions. Part 2 runs the real sentry-triage.mjs in a
// child process with --dry-run. It gets a stub `fetch` (a --import preload) and
// a stub `gh` program, so the test calls neither Sentry nor GitHub.
//
// Run:  node --test scripts/__tests__/triage-sim-gate.test.mjs

import {describe, it, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  applySimGate,
  isSimulatorEvent,
  simulatorOnly,
  simulatorOnlySince,
} from '../lib/triage-sim-gate.mjs';

// The event shapes that Sentry returned on 2026-12-02 for QARIAHV2-9J (iOS
// simulator) and QARIAHV2-9H (the lab Pixel 3).
const SIM = {
  contexts: {
    device: {simulator: true, model_id: 'simulator', model: 'iPhone18,1'},
    app: {build_type: 'simulator'},
  },
  tags: [{key: 'device', value: 'iPhone18,1'}],
};
const PIXEL3 = {
  contexts: {
    device: {
      simulator: false,
      model_id: 'SP1A.210812.016.C2',
      model: 'Pixel 3',
    },
    app: {},
  },
  tags: [{key: 'device', value: 'Pixel 3'}],
};
const PHONE = {
  contexts: {device: {simulator: false, model: 'iPhone15,2'}, app: {}},
  tags: [{key: 'device', value: 'iPhone15,2'}],
};

describe('isSimulatorEvent', () => {
  it('is true for the QARIAHV2-9J event shape', () => {
    assert.equal(isSimulatorEvent(SIM), true);
  });

  it('is true when only one marker says simulator', () => {
    assert.equal(
      isSimulatorEvent({contexts: {device: {simulator: true}}}),
      true,
    );
    assert.equal(
      isSimulatorEvent({contexts: {app: {build_type: 'simulator'}}}),
      true,
    );
    assert.equal(
      isSimulatorEvent({contexts: {device: {model_id: 'simulator'}}}),
      true,
    );
    assert.equal(
      isSimulatorEvent({tags: [{key: 'device.simulator', value: 'true'}]}),
      true,
    );
    assert.equal(
      isSimulatorEvent({tags: [{key: 'build_type', value: 'simulator'}]}),
      true,
    );
  });

  it('is false for a physical device, the lab Pixel 3 too', () => {
    assert.equal(isSimulatorEvent(PIXEL3), false);
    assert.equal(isSimulatorEvent(PHONE), false);
  });

  it('is false for an event with no marker', () => {
    assert.equal(isSimulatorEvent({}), false);
    assert.equal(isSimulatorEvent(null), false);
  });
});

describe('simulatorOnly', () => {
  it('is true when every sampled event is a simulator', () => {
    assert.equal(simulatorOnly([SIM, SIM, SIM, SIM], 4), true);
    assert.equal(simulatorOnly([SIM, SIM], '2'), true);
  });

  it('is false for a mixed sample', () => {
    assert.equal(simulatorOnly([SIM, PHONE, SIM], 3), false);
  });

  it('is false for a physical lab device only', () => {
    assert.equal(simulatorOnly([PIXEL3, PIXEL3, PIXEL3, PIXEL3], 4), false);
  });

  it('is false for an empty or unreadable sample', () => {
    assert.equal(simulatorOnly([], 0), false);
    assert.equal(simulatorOnly(undefined), false);
    assert.equal(simulatorOnly({}), false);
  });

  it('is false when the issue count is missing or not a number', () => {
    assert.equal(simulatorOnly([SIM, SIM]), false);
    assert.equal(simulatorOnly([SIM, SIM], null), false);
    assert.equal(simulatorOnly([SIM, SIM], ''), false);
    assert.equal(simulatorOnly([SIM, SIM], 'many'), false);
  });

  it('is false when the sample does not cover every event', () => {
    assert.equal(simulatorOnly([SIM, SIM], '250'), false);
  });
});

describe('applySimGate', () => {
  const issue = (shortId, count) => ({id: shortId, shortId, count});

  it('skips the simulator-only issue and keeps the others', async () => {
    const events = {
      S: [SIM, SIM, SIM, SIM],
      M: [SIM, PHONE],
      P: [PIXEL3, PIXEL3],
    };
    const lines = [];
    const r = await applySimGate(
      [issue('S', '4'), issue('M', '2'), issue('P', '2')],
      {fetchEvents: async i => events[i.shortId], log: l => lines.push(l)},
    );
    assert.deepEqual(
      r.kept.map(i => i.shortId),
      ['M', 'P'],
    );
    assert.deepEqual(r.skipped, [{shortId: 'S', total: 4}]);
    assert.deepEqual(lines, ['  · skip S: simulator only (4 events)']);
  });

  it('keeps an issue with no count', async () => {
    const r = await applySimGate([{id: 'N', shortId: 'N'}], {
      fetchEvents: async () => [SIM, SIM],
    });
    assert.deepEqual(
      r.kept.map(i => i.shortId),
      ['N'],
    );
  });

  it('keeps an issue whose events cannot be read', async () => {
    const r = await applySimGate([issue('X', '3')], {
      fetchEvents: async () => {
        throw new Error('HTTP 500');
      },
    });
    assert.deepEqual(
      r.kept.map(i => i.shortId),
      ['X'],
    );
  });
});

// ---------------------------------------------------------------------------
// The real script, in a child process, with stub fetch and stub gh.
// ---------------------------------------------------------------------------
const SCRIPT = fileURLToPath(new URL('../sentry-triage.mjs', import.meta.url));

const sentryIssue = (id, shortId, title, level, count) => ({
  id,
  shortId,
  title,
  culprit: 'app/_layout',
  metadata: {type: 'App Hanging', value: title},
  level,
  count: String(count),
  userCount: 1,
  firstSeen: '2026-11-30T00:00:00Z',
  lastSeen: '2026-12-01T00:00:00Z',
  permalink: `https://qariah.sentry.test/issues/${id}/`,
});

const ISSUES = [
  // 1. the QARIAHV2-9J shape: an error, 4 of 4 events from simulators.
  sentryIssue(
    '1',
    'QARIAHV2-9J',
    'App hanging for at least 2000 ms.',
    'error',
    4,
  ),
  // 2. mixed: simulator events and a real phone.
  sentryIssue('2', 'QARIAHV2-MX', 'TypeError: x is undefined', 'error', 3),
  // 3. a crash from the lab Pixel 3 only: still filed.
  sentryIssue('3', 'QARIAHV2-9H', 'UnknownHostException: cdn', 'error', 4),
  // 4. the events cannot be read: filed as before.
  sentryIssue('4', 'QARIAHV2-NE', 'RangeError: bad length', 'fatal', 2),
];

// The stub answers the events request only when it asks for
// environment=production, so the sample matches the issue list and its count.
const EVENTS = {
  1: [SIM, SIM, SIM, SIM],
  2: [SIM, SIM, PHONE],
  3: [PIXEL3, PIXEL3, PIXEL3, PIXEL3],
  // 4: no entry, the stub answers HTTP 500.
};

describe('sentry-triage.mjs --dry-run with the simulator gate', () => {
  let dir;
  let stdout;

  before(() => {
    dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'triage-sim-test-'));
    writeFileSync(
      join(dir, 'fetch-stub.mjs'),
      `const issues = ${JSON.stringify(ISSUES)};
const events = ${JSON.stringify(EVENTS)};
const ok = body => ({ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body)});
const fail = status => ({ok: false, status, json: async () => ({}), text: async () => 'stub error'});
globalThis.fetch = async url => {
  const p = new URL(String(url)).pathname;
  if (p.endsWith('/projects/qariah/qariahv2/issues/')) return ok(issues);
  const e = p.match(/\\/issues\\/(\\d+)\\/events\\/$/);
  if (e) {
    if (new URL(String(url)).searchParams.get('environment') !== 'production') return fail(400);
    return events[e[1]] ? ok(events[e[1]]) : fail(500);
  }
  if (/\\/issues\\/\\d+\\/tags\\/[^/]+\\/$/.test(p)) return ok({totalValues: 0, topValues: []});
  return fail(404);
};
`,
    );
    // The stub gh answers every call with an empty list.
    writeFileSync(
      join(dir, 'gh'),
      `#!/usr/bin/env node
process.stdout.write('[]');
`,
    );
    chmodSync(join(dir, 'gh'), 0o755);
    const env = {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      SENTRY_READ_TOKEN: 'stub',
      SENTRY_ORG: 'qariah',
      SENTRY_PROJECT: 'qariahv2',
      SENTRY_REGION_HOST: 'https://sentry.test',
      GH_REPO: 'example/repo',
    };
    delete env.GITHUB_OUTPUT;
    delete env.NODE_OPTIONS;
    const r = spawnSync(
      process.execPath,
      ['--import', join(dir, 'fetch-stub.mjs'), SCRIPT, '--dry-run'],
      {encoding: 'utf8', env},
    );
    assert.equal(r.status, 0, r.stderr + r.stdout);
    stdout = r.stdout;
  });
  after(() => rmSync(dir, {recursive: true, force: true}));

  it('skips the simulator-only error issue (QARIAHV2-9J)', () => {
    assert.match(
      stdout,
      /^ {2}· skip QARIAHV2-9J: simulator only \(4 events\)$/m,
    );
    assert.doesNotMatch(stdout, /WOULD FILE: \[Sentry QARIAHV2-9J\]/);
  });

  it('files the mixed issue', () => {
    assert.match(stdout, /WOULD FILE: \[Sentry QARIAHV2-MX\]/);
  });

  it('files a crash from the physical lab Pixel 3', () => {
    assert.match(stdout, /WOULD FILE: \[Sentry QARIAHV2-9H\]/);
    assert.doesNotMatch(stdout, /skip QARIAHV2-9H/);
  });

  it('files an issue whose events cannot be read', () => {
    assert.match(stdout, /WOULD FILE: \[Sentry QARIAHV2-NE\]/);
  });

  it('counts the simulator-only issue out of the new signals', () => {
    assert.match(stdout, /new logical signal\(s\): 3/);
    assert.match(stdout, /would file 3/);
  });
});

// GitHub #1355: QARIAHV2-9J was closed on 2026-12-02 as lab noise and reopened
// on 2026-12-11 because train build 5423 sent the hang from two simulators.
describe('simulatorOnlySince (the reopen pass, #1355)', () => {
  const CLOSED = Date.parse('2026-12-02T06:18:25Z');
  const at = (ev, iso) => ({...ev, dateCreated: iso});
  const NEW_SIM = at(SIM, '2026-12-10T07:45:08Z');
  const OLD_SIM = at(SIM, '2026-12-01T05:45:16Z');
  const NEW_REAL = at(PIXEL3, '2026-12-10T07:45:08Z');

  it('keeps the issue closed when every event after the close is a simulator', () => {
    assert.equal(simulatorOnlySince([NEW_SIM, NEW_SIM, OLD_SIM], CLOSED), true);
  });
  it('reopens when one event after the close is a physical device', () => {
    assert.equal(
      simulatorOnlySince([NEW_SIM, NEW_REAL, OLD_SIM], CLOSED),
      false,
    );
  });
  it('ignores a real event from before the close', () => {
    const OLD_REAL = at(PIXEL3, '2026-11-30T00:00:00Z');
    assert.equal(simulatorOnlySince([NEW_SIM, OLD_REAL], CLOSED), true);
  });
  it('is unknown (reopens) when a full sample holds only new events', () => {
    assert.equal(simulatorOnlySince([NEW_SIM, NEW_SIM], CLOSED, 2), false);
  });
  it('is covered when a full sample reaches back to the close', () => {
    assert.equal(simulatorOnlySince([NEW_SIM, OLD_SIM], CLOSED, 2), true);
  });
  it('reopens on an empty or missing sample, or no event after the close', () => {
    assert.equal(simulatorOnlySince([], CLOSED), false);
    assert.equal(simulatorOnlySince(null, CLOSED), false);
    assert.equal(simulatorOnlySince([OLD_SIM], CLOSED), false);
    assert.equal(simulatorOnlySince([NEW_SIM], NaN), false);
  });
  it('treats an event with no date as new', () => {
    const NODATE = {...PIXEL3};
    assert.equal(simulatorOnlySince([NEW_SIM, NODATE, OLD_SIM], CLOSED), false);
  });
});
