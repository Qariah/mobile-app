// The link guard of the test iPhone driver (#1769, the cause of #1748).
//
// The Mac often controls the test iPhone over Wi-Fi only. Airplane mode, Wi-Fi off, a power off
// or a reset cuts that link, and then only a person at the phone can bring it back. On
// 2026-12-16 an agent tapped the Airplane Mode button in Control Center by its coordinates, and
// the phone was lost for all later runs. The owner cannot repair it each time.
//
// `Wda.call` sends each touch request through this guard, so a coordinate tap of an ad hoc
// script is checked too. There is no switch that turns the guard off. The guard is also active
// when a USB cable is attached: a cable can come loose, and the phone then stays offline.
// The functions are pure, so a test runs them without a device.

/** Elements that a touch can operate. A label or the status bar ("3 of 3 Wi-Fi bars") is not one. */
const CONTROL = /(Button|Switch|Toggle|Cell|Slider|Icon|MenuItem|CheckBox)$/;

/** Accessibility ids that do not change with the phone language (Control Center and Settings). */
const CUTTER_ID =
  /airplane|wi-?fi|hotspot|vpn-button|erase|factory|power-?(off|down)|shut-?down/i;

/** The visible text of the same controls, in English and in Arabic. */
const CUTTER_TEXT = [
  /\b(airplane|aeroplane|flight) mode\b/i,
  /^wi-?fi\b/i,
  /\bforget this network\b/i,
  /\b(erase all|reset (all|network))\b/i,
  /^(reset|transfer or reset iphone)$/i,
  /^power$/i, // the button at the top right of Control Center
  /\b(power off|shut ?down)\b/i,
  /^developer mode$/i,
  /(وضع|نمط) الطيران/,
  /^(واي فاي|شبكة wi-?fi)/i,
  /(إيقاف|إطفاء) (التشغيل|الآيفون|iphone)/i,
  /(مسح جميع|إعادة (تعيين|ضبط))/,
];

/** The words that Siri must not get. */
const CUTTER_SPEECH =
  /airplane|aeroplane|flight mode|wi-?fi|wireless|internet|network|power|shut|turn (it |the |my )?(i?phone |device )?off|restart|reboot|reset|erase|الطيران|واي فاي/i;

/** The requests that touch the screen. `activate` of an app and a key press are not touches. */
const TOUCH_PATH =
  /\/(wda\/(tap|doubleTap|twoFingerTap|tapWithNumberOfTaps|touchAndHold|forceTouch|dragfromtoforduration|pressAndDragWithVelocity|swipe|pinch|rotate|scroll)|actions|element\/[^/]+\/(click|value))$/;
const ELEMENT_TOUCH_PATH = /\/wda\/element\/[^/]+\/[A-Za-z]+$/;

export class LinkGuardError extends Error {
  constructor(what) {
    super(
      `REFUSED: ${what}. It can cut the network link of the test iPhone, and then only a person ` +
        'at the phone can repair it. Run the offline steps on an Android phone (rule R9 of ' +
        'docs/operations/regression-test-plan.md).',
    );
    this.name = 'LinkGuardError';
    this.linkGuard = true;
  }
}

/** True when the request touches the screen. */
export function isTouchRequest(method, path) {
  if (method !== 'POST') return false;
  return TOUCH_PATH.test(path) || ELEMENT_TOUCH_PATH.test(path);
}

/** True when the id or the text of an element names a link-cutting control, of any type. */
export function namesLinkCutter(node) {
  if (CUTTER_ID.test(node.id || '')) return true;
  return [node.label, node.name].some(
    text => text && CUTTER_TEXT.some(re => re.test(text.trim())),
  );
}

/** True when the element cuts the link when a person operates it. */
export function isLinkCutter(node) {
  return CONTROL.test(node.type) && namesLinkCutter(node);
}

/** The link-cutting controls of a flattened screen tree. */
export function linkCutters(nodes) {
  return nodes.filter(
    n => isLinkCutter(n) && n.rect.width > 0 && n.rect.height > 0,
  );
}

const isPoint = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);

/**
 * The point where a touch request puts the finger down, or null when the body does not give it.
 * Only the first point of a drag can operate a switch or a slider.
 */
export function touchPoint(path, body) {
  const b = body || {};
  if (/\/element\//.test(path) || /\/actions$/.test(path)) return null;
  const point = /dragfromtoforduration$|pressAndDragWithVelocity$/.test(path)
    ? {x: b.fromX, y: b.fromY}
    : {x: b.x, y: b.y};
  return isPoint(point) ? point : null;
}

const inside = (rect, p) =>
  p.x >= rect.x &&
  p.x <= rect.x + rect.width &&
  p.y >= rect.y &&
  p.y <= rect.y + rect.height;

/**
 * True when a touch at `p` can operate the control. The margin is wide, because a finger is.
 * For the network buttons of Control Center the whole row is closed: the icon of such a button
 * can be outside the rect that the tree gives.
 */
function isNear(node, p, margin = 24) {
  const r = node.rect;
  const inRow = p.y >= r.y - margin && p.y <= r.y + r.height + margin;
  const inColumn = p.x >= r.x - margin && p.x <= r.x + r.width + margin;
  return inRow && (inColumn || /airplane|wi-?fi|hotspot|vpn/i.test(node.id));
}

/**
 * Throws when a touch can operate a link-cutting control. The page indicator of Control Center
 * stays open. `point` null means that the place of the touch is not known: then one such
 * control anywhere in the tree refuses the touch.
 */
export function assertLinkSafe(nodes, point) {
  if (
    point &&
    nodes.some(n => n.id === 'Page control' && inside(n.rect, point))
  )
    return;
  const hit = linkCutters(nodes).find(n => point === null || isNear(n, point));
  if (!hit) return;
  const name = hit.label || hit.name || hit.id;
  throw new LinkGuardError(
    point === null
      ? `a touch with no known place while "${name}" is on the screen`
      : `a touch on "${name}" or very near it`,
  );
}

/** Throws when a request asks Siri, or a system alert button, to cut the link. */
export function assertWordsSafe(path, body) {
  if (/\/wda\/siri\/activate$/.test(path)) {
    const text = String(body?.text ?? '');
    if (CUTTER_SPEECH.test(text))
      throw new LinkGuardError(`the Siri request "${text}"`);
  }
  if (/\/alert\/accept$/.test(path)) {
    const name = String(body?.name ?? '');
    if (CUTTER_TEXT.some(re => re.test(name.trim())))
      throw new LinkGuardError(`the alert button "${name}"`);
  }
}

/**
 * The apps in which a touch cannot cut the link: Qariah, and Shortcuts. In Shortcuts an agent
 * makes the automation that turns airplane mode off again (rule R9), so it must be able to tap
 * the rows named "Airplane Mode" there.
 */
export function isSafeApp(bundleId) {
  return (
    /^com\.qariah\.app(\.|$)/.test(bundleId || '') ||
    bundleId === 'com.apple.shortcuts'
  );
}
