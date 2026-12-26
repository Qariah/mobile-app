// Device cases that a `.maestro` flow cannot express on the test iPhone (TECH_DEBT #299):
// a lock for 60 s, the system media controls, a tap in the first second after a launch.
// `scripts/iphone-device-test.sh <CASE-ID>` runs one of these when the case has no flow.
//
// iOS blanks every screenshot of the locked screen, so these cases read the system media
// controls in Control Center (the Now Playing module). They use the same remote commands
// (MPRemoteCommandCenter) as the controls on the lock screen.

import {findOne, findAll, center} from './lib/hierarchy.mjs';
import {IOS_BUNDLE_ID} from '../lib/app-ids.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * The track of the QP-07 start state (PLY-04 step 1). The recitation is about 6 min long, so a
 * pause after a few seconds leaves it mid-track. @ai
 */
export const LONG_SURAH = {
  surah: 'Al-Mulk',
  search: 'Mulk',
  qariah: 'Zaynab Talha',
};

export class CaseFail extends Error {}

function check(condition, message) {
  if (!condition) throw new CaseFail(message);
}

/** "2:18", "1:02:03" or "−57:17" → seconds (the sign is ignored). */
export function parseClock(text) {
  const m = String(text || '').match(/(\d+):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return m[3] !== undefined
    ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    : Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Opens Control Center at its Now Playing page. Control Center opens at the page that was last
 * shown, and its pages scroll vertically, so the function swipes between pages in the middle of
 * the screen until the Now Playing module shows. It never taps on a page: the Connectivity page
 * has the Wi-Fi and Airplane Mode switches.
 */
async function openControlCenter(wda) {
  const {screen} = await wda.snapshot({alerts: false});
  await wda.swipe(
    {x: screen.width - 30, y: 5},
    {x: screen.width - 30, y: screen.height * 0.55},
    0.3,
  );
  await sleep(1500);
  // The page indicator on the right edge has one slot for each page. A tap on a slot shows
  // that page. Tap only the indicator, slot by slot, until the Now Playing page shows.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const {nodes, screen: cc} = await wda.snapshot({alerts: false});
    // The other pages are in the tree too: test only the elements on screen. Page 1 can
    // have a small Now Playing tile with no clock; the full module has the position slider.
    if (findOne(nodes, 'Track position', cc)) return;
    const pager = nodes.find(n => n.id === 'Page control');
    const m = String(pager?.value || '').match(/Page (\d+) of (\d+)/);
    if (!pager || !m)
      throw new CaseFail('Control Center has no page indicator');
    const count = Number(m[2]);
    const slot = (attempt % count) + 1;
    const {x, y, width, height} = pager.rect;
    const vertical = height >= width;
    await wda.tapPoint(
      vertical ? x + width / 2 : x + (width * (slot - 0.5)) / count,
      vertical ? y + (height * (slot - 0.5)) / count : y + height / 2,
      {node: pager}, // known from the tree above: the link guard reads no second tree
    );
    await sleep(1000);
  }
  throw new CaseFail('the Now Playing page of Control Center did not show');
}

/** Closes Control Center with the Home command, then brings Qariah to the front again. */
async function closeControlCenter(wda) {
  await wda.home();
  await sleep(800);
  await wda.activate(IOS_BUNDLE_ID);
  await sleep(1200);
}

/** The Now Playing module: { title, elapsed (s), playing, node map }. */
async function nowPlaying(wda) {
  const {nodes, screen} = await wda.snapshot({alerts: false});
  const module = findOne(nodes, {id: 'Now Playing'}, screen);
  const pause = findOne(nodes, 'Pause', screen);
  const play = findOne(nodes, 'Play', screen);
  const clock = nodes.find(
    n => /StaticText$/.test(n.type) && /^\d+:\d{2}(:\d{2})?$/.test(n.label),
  );
  // The title is the first text inside the module's rect.
  const r = module?.rect;
  const title = r
    ? nodes.find(
        n =>
          /StaticText$/.test(n.type) &&
          n.label &&
          !/^[-\u200e\u2212]?\d+:\d{2}/.test(n.label) &&
          n.rect.x >= r.x &&
          n.rect.y >= r.y &&
          n.rect.x + n.rect.width <= r.x + r.width &&
          n.rect.y + n.rect.height <= r.y + r.height,
      )
    : null;
  return {
    present: Boolean(module),
    title: title && /StaticText$/.test(title.type) ? title.label : null,
    elapsed: clock ? parseClock(clock.label) : null,
    playing: Boolean(pause) && !play,
    pause,
    play,
  };
}

/**
 * Scrolls the screen down, then up, until a tap can reach the selector. A row behind the
 * floating mini player is in the tree, but a tap on it opens the full player, so the scroll
 * goes on. On 2026-12-20 the new Goals row moved "Storage" there on the Pixel 3, and QP-08
 * failed (#1839). @ai
 */
export async function scrollTo(
  wda,
  selector,
  {maxSwipes = 6, settleMs = 800} = {},
) {
  for (const dir of ['DOWN', 'UP']) {
    for (let i = 0; i <= maxSwipes; i += 1) {
      const {node, nodes, screen} = await wda.find(selector);
      const bar = node && findOne(nodes, {id: 'mini-player-bar'}, screen);
      if (node && !(bar && center(node.rect).y >= bar.rect.y)) return;
      const x = screen.width / 2;
      const [y0, y1] = dir === 'DOWN' ? [0.7, 0.35] : [0.35, 0.7];
      await wda.swipe(
        {x, y: screen.height * y0},
        {x, y: screen.height * y1},
        0.3,
      );
      await sleep(settleMs);
    }
  }
  throw new CaseFail(`not found after scrolling: ${selector}`);
}

/**
 * Goes back to the root screen of the selected tab. It returns the number of taps.
 *
 * A tab keeps its stack. QP-05 (`play-pause.yaml`) leaves "All Surahs" (with the search
 * "Mulk" open) and "Browse Qariahs - Al-Mulk" open on Listen, and the tab bar shows on these
 * pushed screens. So a tap on the Listen tab can show a pushed screen, not the root with the
 * recitation cards (#1212).
 *
 * iOS pops the stack of a tab to its root when the user taps the selected tab again. That
 * also works on "All Surahs" in search mode, which has no Back button. So the function taps
 * `tab` once. Then it taps Back until `rootSelector` shows or the screen has no Back button.
 */
export async function popToRoot(
  wda,
  rootSelector,
  {tab = null, maxPops = 4, settleMs = 1200} = {},
) {
  let reselected = false;
  for (let taps = 0; taps < maxPops; taps += 1) {
    if ((await wda.find(rootSelector)).node) return taps;
    let target = null;
    if (tab && !reselected) {
      reselected = true;
      target = (await wda.find(tab)).node;
    }
    target =
      target ||
      (await wda.find({id: 'BackButton'})).node ||
      (await wda.find('Back')).node;
    if (!target) return taps;
    await wda.tapNode(target);
    await sleep(settleMs);
  }
  return maxPops;
}

/**
 * Brings Qariah to the front with its tab bar on screen. It closes an open alert, goes back
 * from a pushed screen and closes the full player. It returns the last screen tree.
 */
async function toTabBar(ctx) {
  const {wda} = ctx;
  await wda.activate(IOS_BUNDLE_ID);
  await sleep(1500);
  // Close an open alert first (for example "Cache has been cleared." from QP-08): it
  // covers the tab bar and the mini player.
  for (let i = 0; i < 2; i += 1) {
    const buttons = await wda.alertButtons();
    if (buttons.length === 0) break;
    await wda.alertAccept(buttons.includes('OK') ? 'OK' : undefined);
    await sleep(800);
  }
  let {nodes, screen} = await wda.snapshot();
  // A pushed screen (for example the Mushaf reader) hides the tab bar: go back first.
  for (let i = 0; i < 3 && !(await wda.find('.*Listen')).node; i += 1) {
    const back =
      (await wda.find({id: 'BackButton'})).node ||
      (await wda.find('Back')).node;
    if (!back) break;
    await wda.tapNode(back);
    await sleep(1200);
  }
  ({nodes, screen} = await wda.snapshot());
  // An open full player hides the tab bar and the mini player: close it.
  const close = findOne(nodes, {id: 'player-close'}, screen);
  if (close) {
    await wda.tapNode(close);
    await sleep(1500);
    ({nodes, screen} = await wda.snapshot());
  }
  return {nodes, screen};
}

/** Makes sure that a Qariah track plays and the app shows its mini player. */
async function ensurePlaying(ctx) {
  const {wda} = ctx;
  let {nodes, screen} = await toTabBar(ctx);
  if (!findOne(nodes, {id: 'mini-player-play-pause'}, screen)) {
    await wda.tap('.*Listen', {timeoutMs: 10000});
    await sleep(1500);
    // The Listen tab keeps its stack: go back to its root first (#1212).
    const taps = await popToRoot(
      wda,
      {id: 'recitation-card'},
      {tab: '.*Listen'},
    );
    if (taps > 0) ctx.log(`  Listen: ${taps} tap(s) to the root`);
    // The Listen tab keeps its scroll position: go back to its top.
    for (
      let i = 0;
      i < 3 && !(await wda.find({id: 'recitation-card'})).node;
      i += 1
    ) {
      const {screen: s2} = await wda.snapshot({alerts: false});
      await wda.swipe(
        {x: s2.width / 2, y: s2.height * 0.3},
        {x: s2.width / 2, y: s2.height * 0.8},
        0.25,
      );
      await sleep(800);
    }
    await wda.tap({id: 'recitation-card', index: 0}, {timeoutMs: 15000});
    await sleep(4000);
    const close = await wda.find('Close');
    if (close.node) await wda.tapNode(close.node);
    await sleep(1500);
    ({nodes, screen} = await wda.snapshot());
  }
  const button = findOne(nodes, {id: 'mini-player-play-pause'}, screen);
  check(button, 'no mini player after a play');
  if (button.label === 'Play') {
    await wda.tapNode(button);
    await sleep(2000);
  }
  await ctx.shot('playing');
}

/**
 * Qariah in front, on the root of the Listen tab. The tab keeps its stack, so a tap on it can
 * show a pushed screen (#1212). @ai
 */
async function toListenRoot(ctx) {
  const {wda} = ctx;
  await toTabBar(ctx);
  await wda.tap('.*Listen', {timeoutMs: 10000});
  await sleep(1500);
  const taps = await popToRoot(wda, {id: 'recitation-card'}, {tab: '.*Listen'});
  if (taps > 0) ctx.log(`  Listen: ${taps} tap(s) to the root`);
}

/**
 * The first element of `selector` that a tap can reach above the mini player, or null. The
 * mini player shows the title and the qariah of its track, so a text selector can match it
 * too: on 2026-11-30 ".*Zaynab Talha.*" matched the mini player of Al-Qalam, not the row of
 * Al-Mulk (#1327). The mini player cannot close (TECH_DEBT #227). An element in the top
 * quarter (under the header of a list) does not count either. @ai
 */
export function aboveMiniPlayer(nodes, selector, screen) {
  const bar =
    findOne(nodes, {id: 'mini-player-bar'}, screen) ||
    findOne(nodes, {id: 'mini-player-expand'}, screen);
  const bottom = bar ? bar.rect.y : screen.y + screen.height * 0.8;
  const top = screen.y + screen.height * 0.25;
  return (
    findAll(nodes, selector, screen).find(n => {
      const {y} = center(n.rect);
      return y > top && y < bottom;
    }) || null
  );
}

/** Scrolls a list down until a tap can reach `selector` above the mini player, then taps it. */
async function tapAboveMiniPlayer(wda, selector, {maxSwipes = 25} = {}) {
  for (let i = 0; i <= maxSwipes; i += 1) {
    const {nodes, screen} = await wda.snapshot({alerts: false});
    const node = aboveMiniPlayer(nodes, selector, screen);
    if (node) {
      await wda.tapNode(node);
      return node;
    }
    const x = screen.width / 2;
    await wda.swipe(
      {x, y: screen.height * 0.7},
      {x, y: screen.height * 0.3},
      0.3,
    );
    await sleep(800);
  }
  throw new CaseFail(`not found above the mini player: ${selector}`);
}

/**
 * Plays `LONG_SURAH` from the root of the Listen tab, on the path of
 * `.maestro/subflows/play-al-mulk.yaml`. That subflow cannot tell the row of the qariah from
 * the mini player (see `aboveMiniPlayer`), so the case does the steps itself. @ai
 */
async function playLongSurah(ctx) {
  const {wda} = ctx;
  // The background-playback prompt (S33) can come up over any screen.
  const notNow = (await wda.find('NOT NOW')).node;
  if (notNow) {
    await wda.tapNode(notNow);
    await sleep(800);
  }
  // The "Surahs" tile is at the top of the Listen root.
  for (let i = 0; i < 3 && !(await wda.find('Surahs')).node; i += 1) {
    const {screen} = await wda.snapshot({alerts: false});
    const x = screen.width / 2;
    await wda.swipe(
      {x, y: screen.height * 0.3},
      {x, y: screen.height * 0.8},
      0.25,
    );
    await sleep(800);
  }
  await wda.tap('Surahs', {timeoutMs: 10000});
  await sleep(1500);
  // The search keeps its last text, so find the field by its placeholder or by that text.
  await wda.tap(`(Search surahs.*|${LONG_SURAH.search})`, {timeoutMs: 10000});
  await wda.eraseText(30);
  await wda.type(LONG_SURAH.search);
  await wda.hideKeyboard();
  await sleep(800);
  await wda.tap(`.*${LONG_SURAH.surah}.*`, {timeoutMs: 10000});
  await sleep(3000);
  // The qariahs are in alphabetical order, so the row can be at the end of the list.
  await tapAboveMiniPlayer(wda, `.*${LONG_SURAH.qariah}.*`);
  await sleep(3000);
  // On iOS a tap on a recitation opens the full player. Close it to reach the mini player.
  const close = (await wda.find({id: 'player-close'})).node;
  if (close) {
    await wda.tapNode(close);
    await sleep(1500);
  }
}

/**
 * Clears the reader restore of the next launch (`lastScreenWasMushaf`, app/mushaf.tsx): it
 * opens the reader from the Mushaf tab, then closes it with Back. The reader writes `false`
 * when it unmounts, so the next cold launch opens on the tabs, not in the reader. Why: at the
 * trains of 2026-12-02-2 and 2026-12-04, QP-07 failed its first try after the smoke batch.
 * `03-mushaf-open` leaves the flag true. The runner's `clearState` reinstalls the app but the
 * phone keeps the App Group container (TECH_DEBT #289, .maestro/subflows/leave-restored-reader.yaml),
 * and the onboarding launch does not restore the reader. So the stale flag waits until the
 * force-quit and launch of QP-07, which restore the reader; the reader has no mini player.
 * `prepare` is for the unit tests. @ai
 */
export async function clearReaderRestore(
  ctx,
  {
    tabLabel = 'Mushaf',
    surah = '.*Al-Fatihah.*',
    marker = {id: 'mushaf-settings-button'},
    prepare = toTabBar,
    settleMs = 1500,
    openMs = 10000,
  } = {},
) {
  const {wda, log} = ctx;
  await prepare(ctx);
  const tab = (await wda.find(tabLabel)).node;
  if (tab) {
    await wda.tapNode(tab);
    await sleep(settleMs);
  }
  // The Mushaf tab shows the surah list (2026-12-04, build 5342): open the reader from its
  // first row, so that the reader mounts and then unmounts. Only the unmount writes false.
  let opened = Boolean((await wda.find(marker)).node);
  if (!opened) {
    const row = (await wda.find(surah)).node;
    check(row, `no "${surah}" row on the ${tabLabel} tab to open the reader`);
    await wda.tapNode(row);
    const seen = await wda
      .waitFor(marker, {timeoutMs: openMs})
      .catch(() => null);
    check(seen, 'the Mushaf reader did not open from the surah list');
    opened = true;
  }
  let backs = 0;
  for (let i = 0; i < 3 && (await wda.find(marker)).node; i += 1) {
    const back =
      (await wda.find({id: 'BackButton'})).node ||
      (await wda.find('Back')).node;
    if (!back) break;
    await wda.tapNode(back);
    backs += 1;
    await sleep(settleMs);
  }
  check(
    !(await wda.find(marker)).node,
    'the Mushaf reader is still open after Back (the next launch restores it)',
  );
  log(
    `  reader restore cleared (${
      tab ? 'Mushaf tab' : 'no Mushaf tab'
    }, reader opened, ${backs} Back)`,
  );
}

/**
 * The start state of QP-07, as in PLY-04 step 1 (#1327): a long surah plays, then it pauses
 * mid-track. Without it the case plays the track that the last run left. On 2026-11-30 that
 * was An-Nas at its end: the play ended the track at once, and the case failed 3 times.
 * `prepare` and `play` are for the unit tests. @ai
 */
export async function playLongSurahThenPause(
  ctx,
  {playMs = 5000, prepare = toListenRoot, play = playLongSurah} = {},
) {
  const {wda, log} = ctx;
  await prepare(ctx);
  await play(ctx);
  // The mini player offers Pause when the audio plays.
  const pause = await wda.waitFor(
    {id: 'mini-player-play-pause', text: 'Pause'},
    {timeoutMs: 10000},
  );
  const track = (await wda.find({id: 'mini-player-expand'})).node?.label;
  check(
    new RegExp(`${LONG_SURAH.surah}.*${LONG_SURAH.qariah}`).test(track || ''),
    `the start state plays "${track}", not ${LONG_SURAH.surah} by ${LONG_SURAH.qariah}`,
  );
  await sleep(playMs);
  await wda.tapNode(pause.node);
  await wda.waitFor(
    {id: 'mini-player-play-pause', text: 'Play'},
    {timeoutMs: 5000},
  );
  log(`  start state: "${track}" paused after ${playMs / 1000} s`);
  await ctx.shot('start-state-paused');
}

export const CASES = {
  /** QP-06 → BGA-01, BGA-02: the audio continues while locked; the system controls work. */
  'QP-06': async ctx => {
    const {wda, log} = ctx;
    await ensurePlaying(ctx);
    await openControlCenter(wda);
    const before = await nowPlaying(wda);
    await ctx.shot('control-center-before-lock');
    check(
      before.present && before.playing,
      `Now Playing is not playing Qariah before the lock (${JSON.stringify(
        before.title,
      )})`,
    );
    log(`  before the lock: "${before.title}" at ${before.elapsed} s, playing`);
    await closeControlCenter(wda);
    await wda.lock();
    log('  locked for 60 s');
    await sleep(60000);
    await wda.unlock();
    await sleep(1500);
    await openControlCenter(wda);
    const after = await nowPlaying(wda);
    await ctx.shot('control-center-after-60s-lock');
    log(`  after 60 s locked: at ${after.elapsed} s, playing=${after.playing}`);
    check(after.playing, 'the audio stopped while the phone was locked');
    // The track can end during the lock and the next one start (its clock restarts).
    const moved =
      after.title && before.title && after.title !== before.title
        ? true
        : after.elapsed != null &&
          before.elapsed != null &&
          after.elapsed - before.elapsed >= 50;
    check(
      moved,
      `the position moved ${after.elapsed - before.elapsed} s in 60 s (title ${
        before.title
      } → ${after.title})`,
    );
    // BGA-02: pause and play from the system controls.
    await wda.tapNode(after.pause);
    await sleep(2000);
    const paused1 = await nowPlaying(wda);
    await sleep(4000);
    const paused2 = await nowPlaying(wda);
    await ctx.shot('control-center-paused');
    check(
      !paused2.playing && paused2.elapsed === paused1.elapsed,
      `Pause did not stop the audio (${paused1.elapsed} → ${paused2.elapsed} s)`,
    );
    await wda.tapNode(paused2.play);
    await sleep(4000);
    const resumed = await nowPlaying(wda);
    await ctx.shot('control-center-resumed');
    check(
      resumed.playing && resumed.elapsed > paused2.elapsed,
      'Play did not resume the audio',
    );
    await closeControlCenter(wda);
    log(
      `  system Pause held the position at ${paused2.elapsed} s; Play resumed to ${resumed.elapsed} s`,
    );
  },

  /** QP-07 → PLY-04: after a force-quit, a tap on play in the first second starts the audio. */
  'QP-07': async ctx => {
    const {wda, log} = ctx;
    await clearReaderRestore(ctx);
    await playLongSurahThenPause(ctx);
    await wda.terminate(IOS_BUNDLE_ID);
    await sleep(1500);
    const started = Date.now();
    await wda.launch(IOS_BUNDLE_ID);
    // Tap as soon as the mini player shows (the restore), in the first second if possible.
    // A find by accessibility id is much faster than a read of the whole screen tree.
    let tappedAt = null;
    while (Date.now() - started < 15000) {
      const uuid = await wda.findIdFast('mini-player-play-pause');
      if (uuid) {
        await wda.clickElement(uuid);
        tappedAt = Date.now() - started;
        break;
      }
      await sleep(50);
    }
    check(tappedAt !== null, 'the mini player did not show after the launch');
    log(
      `  tapped play ${tappedAt} ms after the launch command (the restored mini player showed then)`,
    );
    await sleep(3000);
    const after = await wda.find({id: 'mini-player-play-pause'});
    await ctx.shot('after-early-tap');
    check(
      after.node?.label === 'Pause',
      `the button shows "${after.node?.label}", not Pause`,
    );
    await openControlCenter(wda);
    const np1 = await nowPlaying(wda);
    await sleep(3000);
    const np2 = await nowPlaying(wda);
    await ctx.shot('control-center');
    await closeControlCenter(wda);
    check(
      np2.playing && np2.elapsed > np1.elapsed,
      'the audio does not advance after the early tap',
    );
  },

  /** QP-08 (iOS part): "Clear cache" while audio plays stops it and removes the system card. */
  'QP-08': async ctx => {
    const {wda, log} = ctx;
    await ensurePlaying(ctx);
    await wda.tap('.*Settings', {timeoutMs: 10000});
    await sleep(1500);
    // The Settings tab keeps its stack (an earlier run can leave Storage open): go back to
    // the root first.
    for (let i = 0; i < 3; i += 1) {
      const back =
        (await wda.find({id: 'BackButton'})).node ||
        (await wda.find('Back')).node;
      if (!back) break;
      await wda.tapNode(back);
      await sleep(1200);
    }
    // Settings → Storage → "Clear cache" → "Clear".
    await scrollTo(wda, 'Storage, View and manage storage.*');
    await wda.tap('Storage, View and manage storage.*', {timeoutMs: 10000});
    await sleep(1500);
    // The row has the title "Clear cache" and a button "Clear"; the dialog has "Clear" too.
    await scrollTo(wda, 'Clear');
    await wda.tap('Clear', {timeoutMs: 10000});
    await sleep(1000);
    await ctx.shot('clear-dialog');
    check(
      (await wda.alertButtons()).includes('Clear'),
      'the "Clear cache" dialog did not open',
    );
    await wda.alertAccept('Clear');
    const t0 = Date.now();
    await wda.waitFor('.*Cache has been cleared.*', {timeoutMs: 10000});
    log(`  "Cache has been cleared." after ${Date.now() - t0} ms`);
    await ctx.shot('cleared');
    const ok = await wda.find('OK');
    if (ok.node) await wda.tapNode(ok.node);
    await sleep(1000);
    const mini = await wda.find({id: 'mini-player-play-pause'});
    check(!mini.node, 'the mini player is still on screen');
    await openControlCenter(wda);
    const np = await nowPlaying(wda);
    await ctx.shot('control-center-after-clear');
    await closeControlCenter(wda);
    check(
      !(np.present && np.playing),
      `the system still shows "${np.title}" playing`,
    );
    log(
      `  Now Playing after the clear: ${
        np.present ? `"${np.title}", playing=${np.playing}` : 'no Qariah card'
      }`,
    );
    // The new play works (#235).
    await ensurePlaying(ctx);
  },

  /**
   * MSH-12 (#876): after "Play from Here" starts the Mushaf audio at once (no sheet), the
   * reader still takes touches. Before the fix the verse sheet's Modal stayed presented,
   * and its empty full-screen view took every touch until a restart.
   */
  'MSH-12': async ctx => {
    const {wda, log} = ctx;
    await wda.activate(IOS_BUNDLE_ID);
    await sleep(1500);
    await wda.openUrl('qariah://mushaf?page=440');
    await sleep(4000);
    await stopMushafAudio(wda);
    // 1. Play once through the Playback Settings sheet, so that the player remembers a
    // qariah. 2. Stop.
    await wda.tap('Play', {timeoutMs: 10000});
    await wda.waitFor('Playback Settings', {timeoutMs: 10000});
    // A new install has no qariah yet: Zaynab Talha has verse timings.
    const select = (await wda.find('Select Qariah, .*')).node;
    if (select) {
      await wda.tapNode(select);
      await wda.tap('Zaynab Talha.*', {timeoutMs: 10000});
      await wda.waitFor('Playback Settings', {timeoutMs: 10000});
    }
    await wda.tap('.*, Play', {timeoutMs: 10000}); // the sheet's play button
    await sleep(4000);
    await ctx.shot('played-from-the-sheet');
    check((await wda.find('Stop')).node, 'the sheet did not start the audio');
    await stopMushafAudio(wda);
    for (let round = 1; round <= 3; round += 1) {
      // 3. Long-press a verse → "Play from Here": the audio starts at once.
      const {screen} = await wda.snapshot({alerts: false});
      await wda.longPress(screen.width / 2, screen.height * 0.55, 1.0);
      await wda.waitFor('Play from Here', {timeoutMs: 10000});
      // A tap while the sheet still slides up can miss the moving row.
      await sleep(1500);
      await wda.tap('Play from Here', {timeoutMs: 5000});
      await wda.waitFor('Play from Here', {not: true, timeoutMs: 5000});
      await sleep(2000);
      const top = await mainWindowLayers(wda);
      await ctx.shot(`round-${round}-playing`);
      check(
        top === 1,
        `round ${round}: ${top} full-screen views on the main window (the sheet's Modal stayed)`,
      );
      // 4. Pause: the button shows Play. 5. Stop: the toolbar goes back to idle.
      const pause = await waitToolbarButton(wda, 'Pause', 15000);
      check(
        pause,
        `round ${round}: the toolbar shows no Pause (the audio did not start)`,
      );
      await wda.tapNode(pause);
      await sleep(1500);
      check(
        (await waitToolbarButton(wda, 'Play', 3000)) &&
          (await wda.find('Stop')).node,
        `round ${round}: Pause did not pause the audio (the reader ignores touches)`,
      );
      await stopMushafAudio(wda);
      log(`  round ${round}: one window layer; Pause and Stop work`);
    }
  },
};

/**
 * A Mushaf toolbar button by its label, or null after `timeoutMs`. On iOS 26 XCUITest reports
 * the middle group (Previous ayah, Play or Pause, Next ayah) as not visible, so this does not
 * filter on visibility. The idle toolbar's Play is its own group, and it is visible.
 */
async function waitToolbarButton(wda, label, timeoutMs) {
  const end = Date.now() + timeoutMs;
  do {
    const {nodes} = await wda.snapshot({alerts: false});
    const node = nodes.find(n => /Button$/.test(n.type) && n.label === label);
    if (node) return node;
    await sleep(500);
  } while (Date.now() < end);
  return null;
}

/** Taps the Mushaf toolbar's Stop while it shows, and checks that the toolbar goes idle. */
async function stopMushafAudio(wda) {
  const stop = (await wda.find('Stop')).node;
  if (!stop) return;
  await wda.tapNode(stop);
  await sleep(1500);
  check(
    !(await wda.find('Stop')).node && (await wda.find('Search')).node,
    'Stop did not stop the Mushaf audio',
  );
}

/**
 * The full-screen views directly on the main window. 1 is the app; a presented view
 * controller (a React Native Modal) adds one.
 */
async function mainWindowLayers(wda) {
  const raw = await wda.s('GET', '/source?format=description', undefined, {
    timeoutMs: 60000,
  });
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  const start = text.indexOf('Attributes: Window (Main)');
  const end = text.indexOf('Path to element:', start);
  return text
    .slice(start, end)
    .split('\n')
    .filter(l => /^ {4}\S/.test(l)).length;
}
