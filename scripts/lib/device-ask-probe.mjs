// @ai
//
// scripts/lib/device-ask-probe.mjs — the device probe of `owner-queue.mjs ask` (#1650, lesson 7).
// ---------------------------------------------------------------------------
// A device ask tells the owner that a device is absent, or that he must attach it:
// the Pixel 3, the Galaxy A10s, the test iPhone or the Android emulator. Before
// `scripts/owner-queue.mjs ask` files such an ask, it runs the probe here:
//   - `adb devices` ($ANDROID_HOME/platform-tools/adb, else $ANDROID_SDK_ROOT/…,
//     else ~/Library/Android/sdk/platform-tools/adb, else `adb` on PATH);
//   - `xcrun xctrace list devices`, the iPhone probe of
//     `scripts/device-lease.mjs presence`.
// When the probe shows a device that the ask names, the ask is refused, and the
// refusal quotes the probe output. `--device-probe-override=<reason>` files it
// anyway (for example, the phone is attached but locked); the body then quotes
// the probe output.
//
// The detection is narrow on purpose. A normal ask must never be refused. An ask
// is a device ask only when one of these is true:
//   - its key is `device-missing-<device>` (the presence check of the Device Broker);
//   - a sentence names a device and says, in the present tense, that it is absent
//     ("the Pixel 3 is not attached", "A10s: not in adb devices");
//   - a sentence asks to attach a device ("connect the test iPhone to the Mac");
//   - a sentence says that a check did not find a device ("did not find the A10s");
//   - a sentence says that no device is attached ("no Android device is attached").
// Fenced code blocks and quoted lines (`>`) do not count.
//
// The probe is injectable: `runProbe` takes the spawn function, and
// `probeFromFile` reads canned tool output (the CLI reads the path from
// QARIAH_DEVICE_PROBE_FILE, for the tests). The tests are in
// scripts/__tests__/device-ask-probe.test.mjs.
//
// History (lesson 7 of planning/retro-thread-2026-11-26-graph-v2.md): the owner
// wrote "are you sure theyre not attached, i see them in my terminal" (2026-12-05).

import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {
  parseAdbDevices,
  parseXctraceDevices,
  wakeIphoneArgs,
  wakeOfflineIphones,
} from './device-lease.mjs';

/** The CLI flag that files a device ask when the probe shows the device. */
export const OVERRIDE_FLAG = 'device-probe-override';
/** The environment variable that points the CLI at canned probe output (tests). */
export const PROBE_FILE_ENV = 'QARIAH_DEVICE_PROBE_FILE';

// The kinds of broker device that the probe can see. Simulators are not in the list:
// they are always available, and nobody asks the owner to attach one.
const PROBED_KINDS = new Set(['android', 'ios', 'android-emulator']);

// More names for a broker device. The label and the serial of the device are names too.
const EXTRA_NAMES = {
  pixel3: ['Pixel 3', 'Pixel3'],
  a10s: ['Samsung Galaxy A10s', 'Galaxy A10s', 'Samsung A10s', 'A10s'],
  iphone: ['test iPhone', 'iPhone 15 Pro', 'iPhone'],
  'android-emulator': ['Android emulator', 'emulator'],
};

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "Pixel 3" also matches "Pixel3" and "Pixel  3".
const namePattern = name => esc(name).replace(/\s+/g, '\\s*');

/** The broker devices that the probe can see, each with its names. */
export function probedDevices(broker) {
  return Object.entries((broker && broker.devices) || {})
    .filter(([, d]) => PROBED_KINDS.has(d.kind))
    .map(([id, d]) => {
      const names = [
        ...new Set(
          [d.label, ...(EXTRA_NAMES[id] || []), d.serial].filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      // An "iPhone simulator" is not the test iPhone.
      const tail = d.kind === 'ios' ? '(?!\\s*(?:simulator|sim)\\b)' : '';
      const re = `(?<![\\w-])(?:${names
        .map(namePattern)
        .join('|')})(?![\\w-])${tail}`;
      return {id, label: d.label || id, kind: d.kind, serial: d.serial, re};
    });
}

// The present-tense words for "the device is not there".
const ABSENT =
  '(?:not\\s+(?:attached|connected|plugged\\s+in|detected|found|visible|paired|online|in\\s+(?:the\\s+)?`?adb\\s+devices`?)|disconnected|unplugged|absent|missing|offline)';
// "the emulator is not running" names the emulator only. "The Pixel 3 is not running
// the release build" is not a device ask.
const EMU_ABSENT = '(?:not\\s+(?:running|booted|started|up))';
const VERB =
  '(?:\\s+(?:is|are|seems(?:\\s+to\\s+be)?|appears(?:\\s+to\\s+be)?|remains|stays)(?:\\s+(?:still|currently|now))?)?';
const ARTICLE = '(?:(?:the|your|a|an|any|both)\\s+)?';
const GENERIC = {
  android: ['android', 'android-emulator'],
  ios: ['ios'],
  physical: ['android', 'ios'],
  usb: ['android', 'ios'],
  test: ['android', 'ios'],
  '': ['android', 'ios', 'android-emulator'],
};

// "If the Pixel 3 is not attached, the run skips it." is a rule, not a claim. A match
// that a clause with if, when or unless starts is not a device ask.
function conditional(sentence, index) {
  const clause = sentence.slice(0, index).split(/[,;:]/).pop();
  return /\b(?:if|when|whenever|unless|in\s+case)\b/i.test(clause);
}

/** The text that counts: no fenced code block, no quoted line. */
export function askProse(text) {
  return String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .split('\n')
    .filter(l => !/^\s*>/.test(l))
    .join('\n');
}

/**
 * The broker device ids that an ask names as absent, or that it asks the owner to
 * attach. → [id] (empty for a normal ask).
 */
export function deviceAskTargets({title = '', body = '', key = '', broker}) {
  const devices = probedDevices(broker);
  if (!devices.length) return [];
  const found = new Set();
  const km = String(key || '').match(/^device-missing-(.+)$/);
  if (km && devices.some(d => d.id === km[1])) found.add(km[1]);

  const one = `(?:${devices
    .map(d => d.re)
    .join('|')})(?:\\s*\\([^)\\n]{0,40}\\))?`;
  const list = `${ARTICLE}${one}(?:\\s*(?:,|and|or|&|\\+)\\s*${ARTICLE}${one})*`;
  const emu = devices.filter(d => d.kind === 'android-emulator');
  const emuOne = emu.length ? `(?:${emu.map(d => d.re).join('|')})` : null;
  const patterns = [
    // "The Pixel 3 and the A10s are not attached." "A10s: not in adb devices."
    `${list}\\s*[:—–-]?${VERB}\\s+${ABSENT}\\b`,
    // "Connect the test iPhone to the Mac." "Please attach the Pixel 3."
    `\\b(?:attach|connect|re-?attach|re-?connect|plug\\s+in|plug)\\s+(?:in\\s+)?(?:the\\s+usb\\s+cable\\s+(?:of|to|for)\\s+)?${list}`,
    // "The presence check did not find the Pixel 3."
    `\\b(?:did\\s+not|didn't|does\\s+not|doesn't|cannot|can't|can\\s+not|could\\s+not|couldn't)\\s+(?:find|see|detect)\\s+${list}`,
    // "No iPhone is attached."
    `\\bno\\s+${list}\\s+(?:is\\s+|are\\s+)?(?:attached|connected|found|detected|plugged\\s+in)`,
  ];
  if (emuOne)
    patterns.push(
      `${ARTICLE}${emuOne}${VERB}\\s+${EMU_ABSENT}\\b`,
      `\\b(?:start|boot|launch)\\s+${ARTICLE}${emuOne}`,
    );

  const prose = askProse(`${title}\n${body}`);
  // One sentence at a time, so that a device and an absence word in two sentences
  // do not make a device ask.
  const sentences = prose.split(/(?<=[.!?])\s+|\n+/);
  for (const s of sentences) {
    for (const p of patterns) {
      for (const m of s.matchAll(new RegExp(p, 'gi'))) {
        if (conditional(s, m.index)) continue;
        for (const d of devices)
          if (new RegExp(d.re, 'i').test(m[0])) found.add(d.id);
      }
    }
    const g = s.match(
      /\bno\s+(?:(android|ios|physical|usb|test)\s+)?(?:devices?|phones?)\s+(?:is\s+|are\s+)?(?:attached|connected|found|detected|plugged\s+in|in\s+`?adb\s+devices`?)/i,
    );
    if (g && !conditional(s, g.index)) {
      const kinds = GENERIC[(g[1] || '').toLowerCase()];
      for (const d of devices) if (kinds.includes(d.kind)) found.add(d.id);
    }
  }
  return devices.filter(d => found.has(d.id)).map(d => d.id);
}

/** The adb binary: $ANDROID_HOME, $ANDROID_SDK_ROOT, the default SDK folder, else PATH. */
export function adbPath({
  env = process.env,
  home = homedir(),
  exists = existsSync,
} = {}) {
  const candidates = [
    env.ANDROID_HOME && join(env.ANDROID_HOME, 'platform-tools', 'adb'),
    env.ANDROID_SDK_ROOT && join(env.ANDROID_SDK_ROOT, 'platform-tools', 'adb'),
    join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
  ].filter(Boolean);
  return candidates.find(p => exists(p)) || 'adb';
}

/**
 * Run the probe. `need` says which tools to run (the xctrace call takes seconds).
 * `need.iphones` names the phones to wake when xctrace lists them as offline.
 * → {adb: {cmd, text, error} | null, xctrace: {cmd, text, error} | null}
 * `text` is the stdout, or null when the tool did not run or failed.
 */
export function runProbe({
  need = {adb: true, xctrace: true},
  spawn = spawnSync,
  env = process.env,
  home = homedir(),
  exists = existsSync,
  platform = process.platform,
} = {}) {
  const call = (file, args, timeout) => {
    const cmd = [file, ...args].join(' ');
    const r = spawn(file, args, {encoding: 'utf8', timeout});
    if (r.error)
      return {cmd, text: null, error: r.error.code || r.error.message};
    if (r.status !== 0)
      return {
        cmd,
        text: null,
        error: `exit ${r.status}${
          r.stderr ? `: ${String(r.stderr).trim()}` : ''
        }`,
      };
    return {cmd, text: String(r.stdout || ''), error: null};
  };
  const out = {adb: null, xctrace: null};
  if (need.adb)
    out.adb = call(adbPath({env, home, exists}), ['devices'], 15_000);
  if (need.xctrace && platform !== 'darwin')
    out.xctrace = {
      cmd: 'xcrun xctrace list devices',
      text: null,
      error: 'not a Mac',
    };
  else if (need.xctrace) {
    const read = () => call('xcrun', ['xctrace', 'list', 'devices'], 30_000);
    out.xctrace = read();
    out.xctrace.text = wakeOfflineIphones({
      text: out.xctrace.text,
      serials: need.iphones,
      wake: udid => call('xcrun', wakeIphoneArgs(udid), 30_000),
      read: () => read().text,
    });
  }
  return out;
}

/**
 * A probe that reads canned output: {"adb": "<stdout>" | null, "xctrace": "<stdout>" | null}.
 * A null value is a tool that is not on the machine.
 */
export function probeFromFile(path, read = readFileSync) {
  const raw = JSON.parse(read(path, 'utf8'));
  const one = (cmd, text) =>
    typeof text === 'string'
      ? {cmd, text, error: null}
      : {cmd, text: null, error: 'not on this machine (probe file)'};
  return ({need = {adb: true, xctrace: true}} = {}) => ({
    adb: need.adb ? one('adb devices', raw.adb) : null,
    xctrace: need.xctrace
      ? one('xcrun xctrace list devices', raw.xctrace)
      : null,
  });
}

/** What the probe shows for one device → {present, detail}. */
export function deviceState(device, probe) {
  if (device.kind === 'android' || device.kind === 'android-emulator') {
    if (!probe.adb || probe.adb.text == null)
      return {
        present: false,
        detail: `adb did not run (${
          (probe.adb && probe.adb.error) || 'no probe'
        })`,
      };
    const adb = parseAdbDevices(probe.adb.text);
    if (device.kind === 'android-emulator') {
      const on = Object.entries(adb).find(
        ([s, st]) => /^emulator-\d+$/.test(s) && st === 'device',
      );
      return on
        ? {present: true, detail: `adb shows ${on[0]} as device`}
        : {present: false, detail: 'adb shows no running emulator'};
    }
    const st = adb[device.serial];
    // Only the `device` state is "attached and ready". `unauthorized` and `offline`
    // need the owner, so the ask goes through.
    return st === 'device'
      ? {present: true, detail: `adb shows ${device.serial} as device`}
      : {
          present: false,
          detail: st
            ? `adb state of ${device.serial}: ${st}`
            : `${device.serial} is not in adb devices`,
        };
  }
  if (device.kind === 'ios') {
    if (!probe.xctrace || probe.xctrace.text == null)
      return {
        present: false,
        detail: `xctrace did not run (${
          (probe.xctrace && probe.xctrace.error) || 'no probe'
        })`,
      };
    const xc = parseXctraceDevices(probe.xctrace.text);
    if (xc.online.includes(device.serial))
      return {
        present: true,
        detail: `xctrace lists ${device.serial} under "== Devices =="`,
      };
    return {
      present: false,
      detail: xc.offline.includes(device.serial)
        ? `xctrace lists ${device.serial} as offline (not attached, or locked)`
        : `${device.serial} is not in the xctrace list`,
    };
  }
  return {
    present: false,
    detail: `the probe does not see the kind ${device.kind}`,
  };
}

/** The probe output, ready to quote. The xctrace list loses its simulators. */
export function probeQuote(probe) {
  const parts = [];
  for (const k of ['adb', 'xctrace']) {
    const r = probe[k];
    if (!r) continue;
    let text = r.text;
    if (k === 'xctrace' && text != null)
      text = text.split(/^==\s*Simulators\s*==\s*$/m)[0];
    parts.push(
      `$ ${r.cmd}\n${
        text == null ? `(no output: ${r.error})` : text.trimEnd()
      }`,
    );
  }
  return parts.join('\n\n');
}

/**
 * The check. `probe` is a function ({need}) → probe result (runProbe or probeFromFile).
 * It runs only for a device ask.
 * → {targets: [id], devices: [{id, label, present, detail}], present: [...], probe, quote}
 */
export function checkDeviceAsk({title, body, key, broker, probe = runProbe}) {
  const targets = deviceAskTargets({title, body, key, broker});
  if (!targets.length)
    return {targets, devices: [], present: [], probe: null, quote: ''};
  const all = probedDevices(broker).filter(d => targets.includes(d.id));
  const need = {
    adb: all.some(d => d.kind !== 'ios'),
    xctrace: all.some(d => d.kind === 'ios'),
  };
  const iphones = all.filter(d => d.kind === 'ios').map(d => d.serial);
  if (iphones.length) need.iphones = iphones;
  const result = probe({need});
  const devices = all.map(d => ({
    id: d.id,
    label: d.label,
    ...deviceState(d, result),
  }));
  return {
    targets,
    devices,
    present: devices.filter(d => d.present),
    probe: result,
    quote: probeQuote(result),
  };
}

/** The refusal text (stderr) for a device ask when the probe shows the device. */
export function refusalText(check) {
  return [
    '❌ owner-queue ask refused: the ask says that a device is absent, but the probe shows it.',
    ...check.present.map(d => `   ${d.label} (${d.id}): ${d.detail}`),
    '',
    'The probe output:',
    check.quote,
    '',
    'Use the device yourself. If the device is attached but cannot do the work (for example,',
    `the phone is locked), ask again with --${OVERRIDE_FLAG}="<reason>".`,
    'The filed body then quotes this probe output.',
  ].join('\n');
}

/** The `## Device probe` section that a filed device ask gets at the end of its body. */
export function probeSection(check, {at, override} = {}) {
  const L = [
    '## Device probe',
    '',
    `\`scripts/owner-queue.mjs ask\` ran the device probe${
      at ? ` at ${at}` : ''
    }.`,
    '',
    ...check.devices.map(
      d =>
        `- ${d.label} (${d.id}): ${d.present ? 'PRESENT' : 'absent'}, ${
          d.detail
        }`,
    ),
  ];
  if (override)
    L.push(
      `- The asker used \`--${OVERRIDE_FLAG}\`, because: ${String(override)
        .replace(/\s+/g, ' ')
        .trim()}`,
    );
  L.push('', '```text', check.quote, '```');
  return L.join('\n');
}
