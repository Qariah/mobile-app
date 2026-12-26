#!/usr/bin/env node
// @ai
//
// scripts/__tests__/device-ask-probe.test.mjs
// -------------------------------------------
// Tests for scripts/lib/device-ask-probe.mjs and the device check of
// `scripts/owner-queue.mjs ask` (#1650, lesson 7). The probe is injected: no test
// runs adb or xcrun, and no test calls GitHub (the CLI tests use --dry-run, or stop
// at the refusal before any GitHub call).
//
// Run:  node --test scripts/__tests__/device-ask-probe.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  OVERRIDE_FLAG,
  PROBE_FILE_ENV,
  adbPath,
  askProse,
  checkDeviceAsk,
  deviceAskTargets,
  deviceState,
  probeFromFile,
  probeQuote,
  probeSection,
  probedDevices,
  refusalText,
  runProbe,
} from '../lib/device-ask-probe.mjs';
import {ownerQueueArgs, ownerQueueBody} from '../lib/device-lease.mjs';

const CLI = fileURLToPath(new URL('../owner-queue.mjs', import.meta.url));
const POLICY = fileURLToPath(
  new URL('../../docs/operations/auto-sprint-policy.json', import.meta.url),
);
// The real broker block: the tests break when a serial or a label changes there.
const BROKER = JSON.parse(readFileSync(POLICY, 'utf8')).deviceBroker;
const PIXEL = BROKER.devices.pixel3.serial;
const A10S = BROKER.devices.a10s.serial;
const IPHONE = BROKER.devices.iphone.serial;

const ADB_PIXEL = `List of devices attached\n${PIXEL}\tdevice\n\n`;
const ADB_NONE = 'List of devices attached\n\n';
const XC_ONLINE = [
  '== Devices ==',
  "Omar's MacBook Pro (11111111-2222-3333-4444-555555555555)",
  `iPhone 15 Pro (26.1) (${IPHONE})`,
  '',
  '== Simulators ==',
  'iPhone 16 Simulator (26.0) (AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE)',
  '',
].join('\n');
const XC_OFFLINE = [
  '== Devices ==',
  "Omar's MacBook Pro (11111111-2222-3333-4444-555555555555)",
  '',
  '== Devices Offline ==',
  `iPhone 15 Pro (26.1) (${IPHONE})`,
  '',
].join('\n');

const targets = (title, body = '', key = '') =>
  deviceAskTargets({title, body, key, broker: BROKER});

const fakeProbe = ({adb = null, xctrace = null} = {}) => {
  const calls = [];
  const fn = ({need}) => {
    calls.push(need);
    return {
      adb: need.adb
        ? {cmd: 'adb devices', text: adb, error: adb == null ? 'ENOENT' : null}
        : null,
      xctrace: need.xctrace
        ? {
            cmd: 'xcrun xctrace list devices',
            text: xctrace,
            error: xctrace == null ? 'ENOENT' : null,
          }
        : null,
    };
  };
  fn.calls = calls;
  return fn;
};

describe('probedDevices', () => {
  it('lists the phones and the emulator, not the simulator', () => {
    const ids = probedDevices(BROKER).map(d => d.id);
    assert.deepEqual(ids.sort(), [
      'a10s',
      'android-emulator',
      'iphone',
      'pixel3',
    ]);
  });
  it('gives nothing for a missing broker block', () => {
    assert.deepEqual(probedDevices(null), []);
    assert.deepEqual(targets('The Pixel 3 is not attached'), ['pixel3']);
    assert.deepEqual(
      deviceAskTargets({title: 'The Pixel 3 is not attached', broker: null}),
      [],
    );
  });
});

describe('deviceAskTargets: a device ask', () => {
  it('reads the key of the Device Broker presence check', () => {
    assert.deepEqual(targets('x', 'y', 'device-missing-a10s'), ['a10s']);
    assert.deepEqual(targets('x', 'y', 'device-missing-nothing'), []);
  });
  it('reads the ask that `device-lease.mjs presence` files', () => {
    const row = {device: 'pixel3', label: 'Pixel 3', detail: 'x'};
    const args = ownerQueueArgs({row, run: 'triage', bodyFile: 'b.md'});
    const title = args.find(a => a.startsWith('--title=')).slice(8);
    assert.deepEqual(
      targets(title, ownerQueueBody(row, '2026-12-13T00:00:00Z')),
      ['pixel3'],
    );
  });
  it('finds a present-tense absence, also for a list of devices', () => {
    assert.deepEqual(
      targets('The Pixel 3 and the Galaxy A10s are not attached.'),
      ['pixel3', 'a10s'],
    );
    assert.deepEqual(targets('Device check', 'A10s: not in adb devices'), [
      'a10s',
    ]);
    assert.deepEqual(targets('The test iPhone is offline'), ['iphone']);
    assert.deepEqual(targets(`Serial ${PIXEL} is not connected`), ['pixel3']);
    assert.deepEqual(targets('Pixel3 is still not attached'), ['pixel3']);
  });
  it('finds a request to attach a device', () => {
    assert.deepEqual(targets('Action', 'Connect the test iPhone to the Mac.'), [
      'iphone',
    ]);
    assert.deepEqual(targets('Please attach the A10s'), ['a10s']);
    assert.deepEqual(targets('Plug in the Pixel 3 and reply go'), ['pixel3']);
  });
  it('finds a check that did not find a device', () => {
    assert.deepEqual(targets('x', 'The probe did not find the Pixel 3.'), [
      'pixel3',
    ]);
    assert.deepEqual(targets('x', "adb doesn't see the Galaxy A10s."), [
      'a10s',
    ]);
  });
  it('finds the emulator', () => {
    assert.deepEqual(targets('The emulator is not running'), [
      'android-emulator',
    ]);
    assert.deepEqual(targets('Start the Android emulator, then reply go'), [
      'android-emulator',
    ]);
  });
  it('finds "no device is attached"', () => {
    assert.deepEqual(targets('No Android device is attached'), [
      'pixel3',
      'a10s',
      'android-emulator',
    ]);
    assert.deepEqual(targets('no iOS device attached'), ['iphone']);
    assert.deepEqual(targets('No iPhone is attached'), ['iphone']);
  });
});

describe('deviceAskTargets: a normal ask is never a device ask', () => {
  const normal = [
    ['Publish public beta 3790?', 'READY on 3790. Gates 9/9.'],
    [
      'QP-04 failed on the Pixel 3',
      'The Mushaf froze on the Pixel 3 after 20 s.',
    ],
    ['Release build', 'The Pixel 3 is not running the release build yet.'],
    ['History', 'On 12-05 the A10s was not attached, so the audit skipped it.'],
    ['Rule', 'If the Pixel 3 is not attached, the run skips it.'],
    ['Rule', 'When the test iPhone is offline, the train waits.'],
    [
      'Owner text',
      '> are you sure theyre not attached, i see them in my terminal',
    ],
    ['Log', '```\nPixel 3 is not attached\n```\nThe run passed.'],
    ['Simulator', 'The iPhone simulator is not booted.'],
    ['Logs', 'The Pixel 3 run is missing logs.'],
    [
      'TestFlight',
      'If you do not see the iPhone build in TestFlight, reply hold.',
    ],
    ['Lease', 'The A10s is busy: the train holds its lease until 14:00.'],
    [
      'Two sentences',
      'We tested the Pixel 3. The upload is not attached to the issue.',
    ],
  ];
  for (const [title, body] of normal)
    it(`${title}: ${body.slice(0, 50)}`, () => {
      assert.deepEqual(targets(title, body), []);
    });
});

describe('askProse', () => {
  it('drops fenced code and quoted lines', () => {
    assert.equal(
      askProse('a\n```\nb\n```\n> c\nd').replace(/\n+/g, ' ').trim(),
      'a d',
    );
  });
});

describe('deviceState', () => {
  const dev = id => probedDevices(BROKER).find(d => d.id === id);
  const probe = (adb, xctrace) => ({
    adb: {cmd: 'adb devices', text: adb, error: adb == null ? 'ENOENT' : null},
    xctrace: {
      cmd: 'xcrun xctrace list devices',
      text: xctrace,
      error: xctrace == null ? 'ENOENT' : null,
    },
  });
  it('counts only the adb state `device` as present', () => {
    assert.equal(deviceState(dev('pixel3'), probe(ADB_PIXEL)).present, true);
    const un = deviceState(
      dev('pixel3'),
      probe(`List of devices attached\n${PIXEL}\tunauthorized\n`),
    );
    assert.equal(un.present, false);
    assert.match(un.detail, /unauthorized/);
    assert.equal(deviceState(dev('a10s'), probe(ADB_PIXEL)).present, false);
    assert.equal(
      deviceState(dev('a10s'), probe(`${ADB_PIXEL.trim()}\n${A10S}\tdevice\n`))
        .present,
      true,
    );
    assert.match(
      deviceState(dev('a10s'), probe(null)).detail,
      /adb did not run/,
    );
  });
  it('sees any running emulator', () => {
    const p = probe('List of devices attached\nemulator-5556\tdevice\n');
    assert.equal(deviceState(dev('android-emulator'), p).present, true);
    assert.equal(
      deviceState(dev('android-emulator'), probe(ADB_PIXEL)).present,
      false,
    );
  });
  it('reads the xctrace sections for the iPhone', () => {
    assert.equal(
      deviceState(dev('iphone'), probe(null, XC_ONLINE)).present,
      true,
    );
    const off = deviceState(dev('iphone'), probe(null, XC_OFFLINE));
    assert.equal(off.present, false);
    assert.match(off.detail, /offline/);
    assert.match(
      deviceState(dev('iphone'), probe(null, null)).detail,
      /did not run/,
    );
  });
});

describe('checkDeviceAsk', () => {
  it('runs no probe for a normal ask', () => {
    const p = fakeProbe({adb: ADB_PIXEL});
    const c = checkDeviceAsk({
      title: 'Publish 3790?',
      body: 'READY',
      broker: BROKER,
      probe: p,
    });
    assert.deepEqual(c.targets, []);
    assert.equal(p.calls.length, 0);
  });
  it('runs only adb for an Android ask, and finds the device', () => {
    const p = fakeProbe({adb: ADB_PIXEL, xctrace: XC_ONLINE});
    const c = checkDeviceAsk({
      title: 'Pixel 3 is not attached',
      body: 'x',
      broker: BROKER,
      probe: p,
    });
    assert.deepEqual(p.calls, [{adb: true, xctrace: false}]);
    assert.deepEqual(
      c.present.map(d => d.id),
      ['pixel3'],
    );
    assert.match(c.quote, new RegExp(`${PIXEL}\\tdevice`));
    assert.match(refusalText(c), /refused/);
    assert.match(refusalText(c), new RegExp(`--${OVERRIDE_FLAG}=`));
  });
  it('lets an ask through when the device is absent', () => {
    const c = checkDeviceAsk({
      title: 'The Pixel 3 and the test iPhone are not attached',
      body: 'x',
      broker: BROKER,
      probe: fakeProbe({adb: ADB_NONE, xctrace: XC_OFFLINE}),
    });
    assert.deepEqual(c.targets, ['pixel3', 'iphone']);
    assert.deepEqual(c.present, []);
    const section = probeSection(c, {at: '2026-12-13T00:00:00Z'});
    assert.match(section, /## Device probe/);
    assert.match(section, /Pixel 3 \(pixel3\): absent/);
    assert.match(section, /```text\n\$ adb devices\nList of devices attached/);
    assert.doesNotMatch(section, /Simulators/);
  });
  it('writes the override reason in the section', () => {
    const c = checkDeviceAsk({
      title: 'The test iPhone is not attached',
      broker: BROKER,
      probe: fakeProbe({xctrace: XC_ONLINE}),
    });
    assert.deepEqual(
      c.present.map(d => d.id),
      ['iphone'],
    );
    const section = probeSection(c, {override: 'the phone is   locked'});
    assert.match(section, /because: the phone is locked/);
    assert.match(section, /PRESENT/);
  });
});

describe('probeQuote', () => {
  it('drops the simulators of the xctrace list', () => {
    const q = probeQuote({
      adb: null,
      xctrace: {
        cmd: 'xcrun xctrace list devices',
        text: XC_ONLINE,
        error: null,
      },
    });
    assert.match(q, new RegExp(IPHONE));
    assert.doesNotMatch(q, /Simulator/);
  });
  it('says why a tool gave no output', () => {
    const q = probeQuote({
      adb: {cmd: 'adb devices', text: null, error: 'ENOENT'},
    });
    assert.match(q, /\(no output: ENOENT\)/);
  });
});

describe('adbPath and runProbe (injected spawn)', () => {
  it('takes $ANDROID_HOME first, then the default SDK folder, then PATH', () => {
    const has = set => p => set.has(p);
    assert.equal(
      adbPath({
        env: {ANDROID_HOME: '/sdk'},
        home: '/h',
        exists: has(
          new Set([
            '/sdk/platform-tools/adb',
            '/h/Library/Android/sdk/platform-tools/adb',
          ]),
        ),
      }),
      '/sdk/platform-tools/adb',
    );
    assert.equal(
      adbPath({
        env: {ANDROID_HOME: '/sdk'},
        home: '/h',
        exists: has(new Set(['/h/Library/Android/sdk/platform-tools/adb'])),
      }),
      '/h/Library/Android/sdk/platform-tools/adb',
    );
    assert.equal(adbPath({env: {}, home: '/h', exists: () => false}), 'adb');
  });
  it('runs the tools that `need` names, and reports a failure', () => {
    const seen = [];
    const spawn = (file, args) => {
      seen.push([file, ...args].join(' '));
      if (file === 'xcrun') return {status: 0, stdout: XC_ONLINE, stderr: ''};
      return {
        error: Object.assign(new Error('spawn adb ENOENT'), {code: 'ENOENT'}),
      };
    };
    const r = runProbe({
      need: {adb: true, xctrace: true},
      spawn,
      env: {},
      home: '/h',
      exists: () => false,
      platform: 'darwin',
    });
    assert.deepEqual(seen, ['adb devices', 'xcrun xctrace list devices']);
    assert.equal(r.adb.text, null);
    assert.equal(r.adb.error, 'ENOENT');
    assert.equal(r.xctrace.text, XC_ONLINE);
    const only = runProbe({
      need: {adb: false, xctrace: true},
      spawn,
      platform: 'linux',
    });
    assert.equal(only.adb, null);
    assert.equal(only.xctrace.error, 'not a Mac');
  });
  it('wakes a sleeping iPhone before it reads the list again (#1778)', () => {
    const seen = [];
    const spawn = (file, args) => {
      seen.push(args[0]);
      const awake = seen.includes('devicectl');
      return {status: 0, stdout: awake ? XC_ONLINE : XC_OFFLINE, stderr: ''};
    };
    const r = runProbe({
      need: {adb: false, xctrace: true, iphones: [IPHONE]},
      spawn,
      platform: 'darwin',
    });
    assert.deepEqual(seen, ['xctrace', 'devicectl', 'xctrace']);
    assert.equal(r.xctrace.text, XC_ONLINE);
  });
  it('reports a non-zero exit', () => {
    const r = runProbe({
      need: {adb: true},
      spawn: () => ({status: 1, stdout: '', stderr: 'daemon not running'}),
      env: {},
      exists: () => false,
    });
    assert.match(r.adb.error, /exit 1: daemon not running/);
  });
});

describe('owner-queue.mjs ask with a canned probe (no GitHub call)', () => {
  const withDir = fn => {
    const dir = mkdtempSync(join(tmpdir(), 'device-ask-probe-'));
    try {
      return fn(dir);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  };
  const setup = (dir, {adb = ADB_PIXEL, xctrace = XC_OFFLINE, body} = {}) => {
    const probe = join(dir, 'probe.json');
    writeFileSync(probe, JSON.stringify({adb, xctrace}));
    const bodyFile = join(dir, 'body.md');
    writeFileSync(bodyFile, body || 'The train needs the device.\n');
    return {probe, bodyFile};
  };
  const run = (args, probe) =>
    spawnSync('node', [CLI, ...args], {
      encoding: 'utf8',
      env: {...process.env, [PROBE_FILE_ENV]: probe},
    });
  const askArgs = (bodyFile, title = 'Pixel 3 is not attached') => [
    'ask',
    '--kind=action',
    `--title=${title}`,
    `--body-file=${bodyFile}`,
    '--run=session',
  ];

  it('refuses a device ask when the probe shows the device, and quotes the output', () =>
    withDir(dir => {
      const {probe, bodyFile} = setup(dir);
      // No --dry-run: the refusal comes before any GitHub call.
      const r = run(askArgs(bodyFile), probe);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /refused/);
      assert.ok(r.stderr.includes(`${PIXEL}\tdevice`), r.stderr);
      assert.equal(r.stdout, '');
    }));
  it('files it with the override, and the body quotes the probe output', () =>
    withDir(dir => {
      const {probe, bodyFile} = setup(dir);
      const r = run(
        [
          ...askArgs(bodyFile),
          `--${OVERRIDE_FLAG}=the phone is attached but locked`,
          '--dry-run',
        ],
        probe,
      );
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /## Device probe/);
      assert.match(r.stdout, /because: the phone is attached but locked/);
      assert.ok(r.stdout.includes(`${PIXEL}\tdevice`), r.stdout);
      // The probe section comes before the reply.
      assert.ok(
        r.stdout.indexOf('## Device probe') < r.stdout.indexOf('## Reply'),
      );
    }));
  it('needs a reason with the override', () =>
    withDir(dir => {
      const {probe, bodyFile} = setup(dir);
      const r = run(
        [...askArgs(bodyFile), `--${OVERRIDE_FLAG}`, '--dry-run'],
        probe,
      );
      assert.equal(r.status, 2);
      assert.match(r.stderr, /needs a reason/);
    }));
  it('files a device ask when the device is absent, with the probe output', () =>
    withDir(dir => {
      const {probe, bodyFile} = setup(dir, {adb: ADB_NONE});
      const r = run([...askArgs(bodyFile), '--dry-run'], probe);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Pixel 3 \(pixel3\): absent/);
    }));
  it('leaves a normal ask alone, also when every device is attached', () =>
    withDir(dir => {
      const {probe, bodyFile} = setup(dir, {
        xctrace: XC_ONLINE,
        body: 'READY on 3790.\n',
      });
      const r = run(
        [...askArgs(bodyFile, 'Publish public beta 3790?'), '--dry-run'],
        probe,
      );
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /Device probe/);
    }));
  it('does not probe a hook item (a stopped run quotes its last message)', () =>
    withDir(dir => {
      const {probe, bodyFile} = setup(dir, {
        body: 'The run stopped: the Pixel 3 is not attached.\n',
      });
      const r = run(
        [
          'ask',
          '--kind=info',
          '--title=a run failed: triage',
          `--body-file=${bodyFile}`,
          '--run=hook',
          '--dry-run',
        ],
        probe,
      );
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /Device probe/);
    }));
});

describe('probeFromFile', () => {
  it('reads canned output, and a null tool is absent', () => {
    const p = probeFromFile('x', () =>
      JSON.stringify({adb: ADB_PIXEL, xctrace: null}),
    );
    const r = p({need: {adb: true, xctrace: true}});
    assert.equal(r.adb.text, ADB_PIXEL);
    assert.equal(r.xctrace.text, null);
    assert.equal(p({need: {adb: false, xctrace: false}}).adb, null);
  });
});
