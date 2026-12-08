// @ai #1480: the QP-08 claim decides each half from the full device dumps.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  qariahNotificationRecords,
  qariahSessionStates,
  qp08Verdict,
} from '../lib/qp08-dumps.mjs';

const session = (pkg, state) =>
  [
    `    tag ${pkg}/tag (userId=0)`,
    `      package=${pkg}`,
    `      state=PlaybackState {state=${state}, position=1, buffered position=2}`,
  ].join('\n');
const media = (...sessions) =>
  [
    'MEDIA SESSION SERVICE (dumpsys media_session)',
    'Sessions Stack - have 2 sessions:',
    ...sessions,
  ].join('\n');
const notif = (...pkgs) =>
  [
    'Current Notification Manager state:',
    '  Notification List:',
    ...pkgs.map(
      (p, i) =>
        `    NotificationRecord(0x${i}: pkg=${p} user=UserHandle{0} id=1 tag=null importance=2)`,
    ),
  ].join('\n');

test('reads the states of the Qariah sessions only', () => {
  const m = media(session('com.other.app', 3), session('com.qariah.app', 2));
  assert.deepEqual(qariahSessionStates(m), [2]);
});

test('counts the Qariah notification records only', () => {
  assert.equal(
    qariahNotificationRecords(notif('com.android.systemui', 'com.qariah.app'))
      .length,
    1,
  );
  assert.equal(
    qariahNotificationRecords(notif('com.android.systemui')).length,
    0,
  );
});

test('stops: PASS with full dumps, no Qariah state=3 and 0 Qariah records', () => {
  const v = qp08Verdict('stops', {
    flowExit: 0,
    media: media(session('com.other.app', 3), session('com.qariah.app', 2)),
    notification: notif('com.android.systemui'),
  });
  assert.equal(v.result, 'PASS');
  assert.match(v.note, /0 Qariah notification records/);
});

test('stops: FAIL when Qariah still plays or still has a notification', () => {
  assert.equal(
    qp08Verdict('stops', {
      flowExit: 0,
      media: media(session('com.qariah.app', 3)),
      notification: notif(),
    }).result,
    'FAIL',
  );
  assert.equal(
    qp08Verdict('stops', {
      flowExit: 0,
      media: media(session('com.qariah.app', 2)),
      notification: notif('com.qariah.app'),
    }).result,
    'FAIL',
  );
});

test('stops: FAIL when a dump is a grep, not a full dump (the 4920 Pixel 3 claim)', () => {
  const grep = '      state=PlaybackState {state=2, position=1}\n';
  const v = qp08Verdict('stops', {flowExit: 0, media: grep, notification: ''});
  assert.equal(v.result, 'FAIL');
  assert.match(v.note, /no full dumpsys media_session/);
  assert.match(v.note, /no full dumpsys notification/);
});

test('replay: PASS only when a Qariah session plays and the flow passed', () => {
  assert.equal(
    qp08Verdict('replay', {
      flowExit: 0,
      media: media(session('com.qariah.app', 3)),
    }).result,
    'PASS',
  );
  assert.equal(
    qp08Verdict('replay', {
      flowExit: 0,
      media: media(session('com.other.app', 3)),
    }).result,
    'FAIL',
  );
  assert.equal(
    qp08Verdict('replay', {
      flowExit: 1,
      media: media(session('com.qariah.app', 3)),
    }).result,
    'FAIL',
  );
});
