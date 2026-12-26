// Tests of the link guard of the test iPhone driver (#1769, the cause of #1748): no touch may
// turn on airplane mode or cut the Wi-Fi link in another way. No device is necessary.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Wda} from '../iphone/lib/wda.mjs';

const el = (type, x, y, width, height, more = {}) => ({
  type: `XCUIElementType${type}`,
  rect: {x, y, width, height},
  ...more,
});

const screenWith = children => ({
  ...el('Application', 0, 0, 393, 852),
  children,
});

// Control Center: the airplane and Wi-Fi buttons as the lost run of 2026-12-16 read them, and
// the top row of iOS 27.2 (a simulator).
const CONTROL_CENTER = screenWith([
  el('Button', 38, 23, 29, 29, {label: 'Add Controls'}),
  el('Button', 335, 23, 29, 29, {label: 'Power'}),
  el('Other', 60, 92, 38, 18, {rawIdentifier: '3 of 3 Wi-Fi bars'}),
  el('Button', 120, 130, 154, 68, {
    rawIdentifier: 'airplane-button',
    label: 'Airplane Mode',
    value: 'Off',
  }),
  el('Button', 80, 255, 68, 68, {rawIdentifier: 'wifi-button', label: 'Wi-Fi'}),
  el('Switch', 38, 450, 68, 68, {
    rawIdentifier: 'flashlight',
    label: 'Flashlight',
  }),
  el('Button', 38, 545, 317, 68, {
    rawIdentifier: 'hotspot-button',
    label: 'Personal Hotspot',
  }),
  el('Button', 38, 660, 317, 68, {rawIdentifier: 'vpn-button', label: 'VPN'}),
  el('Other', 375, 380, 14, 92, {
    rawIdentifier: 'Page control',
    value: 'Page 3 of 3',
  }),
]);

/** A driver with a fake phone: `front` is the app in front, `source` its screen tree. */
function phone({
  front = 'com.apple.springboard',
  source = CONTROL_CENTER,
  ids,
} = {}) {
  const sent = [];
  const wda = new Wda({udid: 'mock', baseUrl: 'http://mock'});
  wda.sessionId = 'S';
  wda.send = async (method, path, body) => {
    sent.push({method, path, body});
    if (path === '/wda/activeAppInfo') {
      if (front instanceof Error) throw front;
      return {bundleId: front};
    }
    if (path === '/source?format=json') return source;
    if (path.endsWith('/wda/alert/buttons')) return [];
    if (path.endsWith('/element')) return {ELEMENT: ids?.[body.value]};
    return null;
  };
  const touches = () =>
    sent.filter(
      c => c.method === 'POST' && /wda\/|actions|click|accept/.test(c.path),
    );
  return {wda, sent, touches};
}

const refused = {name: 'LinkGuardError', message: /^REFUSED: .*rule R9/};

test('the tap of 2026-12-16 on the Airplane Mode button does not reach the phone', async () => {
  const {wda, touches} = phone();
  await assert.rejects(wda.tapPoint(71, 164), refused);
  assert.equal(touches().length, 0);
});

test('each kind of touch on the airplane and Wi-Fi buttons is refused', async () => {
  for (const touch of [
    w => w.tapPoint(197, 164),
    w => w.tapPoint(114, 289),
    w => w.tapPoint(349, 37),
    w => w.tapPoint(72, 579),
    w => w.tapPoint(72, 694),
    w => w.tap('Power', {timeoutMs: 10}),
    w => w.longPress(114, 289, 1),
    w => w.swipe({x: 197, y: 164}, {x: 300, y: 164}),
    w => w.tap('Airplane Mode', {timeoutMs: 10}),
    w => w.tap({id: 'wifi-button', index: 0}, {timeoutMs: 10}),
    w => w.s('POST', '/actions', {actions: []}),
    w => w.s('POST', '/wda/doubleTap', {x: 197, y: 164}),
    w => w.s('POST', '/wda/element/uuid-1/touchAndHold', {duration: 1}),
    w => w.clickElement('uuid-1'),
  ]) {
    const {wda, touches} = phone();
    await assert.rejects(touch(wda), refused, String(touch));
    assert.equal(touches().length, 0, String(touch));
  }
});

test('a tap by the id of the airplane button is refused', async () => {
  const {wda, touches} = phone({ids: {'airplane-button': 'uuid-a'}});
  const uuid = await wda.findIdFast('airplane-button');
  await assert.rejects(wda.clickElement(uuid), refused);
  assert.equal(touches().length, 0);
});

test('Control Center stays usable: the page indicator and the other controls', async () => {
  const {wda, touches} = phone();
  await wda.tapPoint(382, 400);
  await wda.tapPoint(52, 37);
  await wda.tapPoint(74, 484);
  await wda.swipe({x: 197, y: 800}, {x: 197, y: 164});
  assert.equal(touches().length, 4);
});

test('a tap on a known page indicator reads no second tree', async () => {
  const {wda, sent} = phone();
  await wda.tapPoint(382, 400, {node: {id: 'Page control', label: ''}});
  assert.deepEqual(
    sent.map(c => c.path),
    ['/session/S/wda/tap'],
  );
});

test('Settings: the rows that cut the link are refused, also in Arabic', async () => {
  for (const label of [
    'Airplane Mode',
    'Wi-Fi',
    'Wi-Fi, Home',
    'Forget This Network',
    'Erase All Content and Settings',
    'Reset Network Settings',
    'Shut Down',
    'نمط الطيران',
    'وضع الطيران',
  ]) {
    const {wda, touches} = phone({
      front: 'com.apple.Preferences',
      source: screenWith([el('Cell', 16, 300, 361, 52, {label})]),
    });
    await assert.rejects(wda.tapPoint(340, 326), refused, label);
    assert.equal(touches().length, 0, label);
    await wda.tapPoint(340, 500);
    assert.equal(touches().length, 1, label);
  }
});

test('Siri and a system alert cannot cut the link', async () => {
  const {wda, touches} = phone();
  const siri = text => wda.s('POST', '/wda/siri/activate', {text});
  await assert.rejects(siri('Turn on airplane mode'), refused);
  await assert.rejects(siri('Turn off Wi-Fi'), refused);
  await assert.rejects(siri('Restart my iPhone'), refused);
  await assert.rejects(wda.alertAccept('Turn On Airplane Mode'), refused);
  assert.equal(touches().length, 0);
  await siri('Set a timer for 6 seconds');
  await siri('Continue Qariah');
  await wda.alertAccept('Allow');
  assert.equal(touches().length, 3);
});

test('Qariah in front: one fast query and no tree read', async () => {
  for (const front of ['com.qariah.app', 'com.qariah.app.beta']) {
    const {wda, sent} = phone({front});
    await wda.tapPoint(71, 164);
    assert.deepEqual(
      sent.map(c => c.path),
      ['/wda/activeAppInfo', '/session/S/wda/tap'],
    );
  }
});

test('a tap on a known element with a harmless name adds no query', async () => {
  const {wda, sent} = phone({
    front: 'com.qariah.app',
    ids: {'mini-player-play-pause': 'uuid-p'},
  });
  const uuid = await wda.findIdFast('mini-player-play-pause');
  await wda.clickElement(uuid);
  await wda.tapNode({
    id: 'recitation-card',
    label: 'Al-Mulk',
    name: '',
    rect: {x: 10, y: 10, width: 10, height: 10},
  });
  assert.ok(!sent.some(c => /activeAppInfo|source/.test(c.path)));
});

test('a check that fails stops the touch', async () => {
  const {wda, touches} = phone({front: new Error('no answer')});
  await assert.rejects(wda.tapPoint(10, 10), /no answer/);
  assert.equal(touches().length, 0);
});

test('a touch right after the Control Center swipe waits until it is open', async () => {
  let front = 'com.qariah.app';
  const {wda} = phone();
  const send = wda.send;
  wda.send = async (method, path, body) => {
    if (path === '/wda/activeAppInfo') return {bundleId: front};
    if (/dragfromto/.test(path))
      setTimeout(() => (front = 'com.apple.springboard'), 800);
    return send(method, path, body);
  };
  await wda.swipe({x: 363, y: 5}, {x: 363, y: 470});
  await assert.rejects(wda.tapPoint(71, 164), refused);
});

test('each catalog case with airplane mode names the Android-only rule', () => {
  const plan = readFileSync(
    new URL('../../docs/operations/regression-test-plan.md', import.meta.url),
    'utf8',
  );
  assert.ok(plan.includes('- **R9.**'), 'rule R9 is in the plan');
  const rows = plan
    .split('\n')
    .filter(l => /^\| [A-Z0-9]+-\d+ \|/.test(l) && /airplane mode/i.test(l));
  assert.ok(rows.length >= 8, `${rows.length} rows`);
  for (const row of rows)
    assert.match(row, /Android only, rule R9/, row.slice(0, 80));
});
