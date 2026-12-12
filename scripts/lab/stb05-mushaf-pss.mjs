#!/usr/bin/env node
// @ai-generated
// stb05-mushaf-pss.mjs — the repeatable STB-05 case (regression-test-plan.md, STB — stability).
//
// STB-05: on an Android release build, turn 300 Mushaf pages and read TOTAL PSS at pages
// 20, 50, 100, 150, 200, 250 and 300. Pass: PSS at page 300 is 10% or less above page 150,
// and no low-memory kill.
//
// Why page 150 to 300 (#1343, owner choice A on 2026-12-04; recorded on PR #1438 on 2026-12-08): the reader's bounded caches and the
// Android allocator fill up over the first pages and then stop. A window that starts at page 20
// sees that fill and reads it as growth. A leak keeps its slope after page 150; a fill does not.
// The pages before 150 are still read, to show where the memory went.
//
// Pace: the script swipes up to --blind pages (default 10) with --gap seconds (default 2) between
// swipes, and then reads the page from the reader once. Each page still shows and draws. A
// uiautomator read costs about 3 s, so one read for each page made a 300-page run take about
// 20 min; this pace takes about 14 min on the Pixel 3 and 16 min on the Galaxy A10s.
// Do not make the gap shorter than 2 s. At 1 s the A10s held native memory that waits for a
// JS GC: page 150 to 300 read +38% (FAIL), against +3.5% at 2 s and at the slow pace (#1445).
//
// Why a script (#1343): the ad-hoc audit script counted swipes, not pages. The reader restored
// the last page at the next launch, so its second run made 9 swipes and measured nothing.
// This script:
//   * starts each run from a fresh process (force-stop, then a cold deep link),
//   * opens a FIXED start page with the deep link <scheme>://mushaf/<page>,
//   * reads the page number from the reader (the view id `mushaf-page-<n>`), never from a swipe count,
//   * runs the case N times (default 2) and writes one result line per run plus the meminfo
//     App Summary at each checkpoint (so a failure shows WHICH part of the memory grew).
//
// Run it inside the device lock, on a release APK that is already installed (hard rule #15):
//   scripts/with-device-lock.sh --serial=8BNX1CU9Z --label=stb05 -- \
//     node scripts/lab/stb05-mushaf-pss.mjs --serial=8BNX1CU9Z --out="$HOME/claude/.scratch/stb05"
//
// Options:
//   --serial=S        adb serial (else ANDROID_SERIAL; the device lock exports it)
//   --pkg=P           package (default: the Android package in config/branding.js)
//   --scheme=S        URL scheme of the build (default qariah; the iOS internal beta differs, Android does not)
//   --start=N         start page (default 1)
//   --pages=N         pages to turn (default 300)
//   --checkpoints=L   page offsets to read PSS at (default 20,50,100,150,200,250,300)
//   --base=N          the checkpoint that the growth starts from (default 150)
//   --runs=N          runs, each from a fresh process (default 1)
//   --limit=P         pass limit in percent, last checkpoint vs --base (default 10)
//   --blind=N         swipes before each page read (default 10; 1 = read after each swipe)
//   --gap=S           seconds between swipes (default 2; see Pace)
//   --settle=S        seconds to wait before each PSS read (default 3)
//   --out=DIR         output folder (default "${TMPDIR:-/tmp}/stb05-<time>")
//
// Exit: 0 = every run PASS · 1 = a run FAIL (growth over the limit, a low-memory kill, or a
// crash; a FAIL wins over INVALID and over a later adb error) · 2 = a run INVALID (the reader
// did not open, a page missed its target, or the run took more than 4 s for each page)
// · 3 = an adb or device error · 64 = bad arguments.
//
// The pure helpers are exported for scripts/__tests__/stb05-mushaf-pss.test.mjs.

import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync, appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {ANDROID_PACKAGE_NAME, APP_URL_SCHEME} from '../lib/app-ids.mjs';

/** The page that fills the screen, from a uiautomator dump. null when no reader page is visible. */
export function readVisiblePage(xml) {
  const re =
    /resource-id="mushaf-page-(\d+)"[^>]*?bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/g;
  let best = null;
  for (const m of xml.matchAll(re)) {
    const [x1, y1, x2, y2] = m.slice(2, 6).map(Number);
    const area = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    if (!best || area > best.area) best = {page: Number(m[1]), area};
  }
  return best ? best.page : null;
}

/** The "Not now" button of a dialog over the reader, with its centre. null when none shows. */
export function findDismissButton(xml) {
  const m = xml.match(
    /text="(NOT NOW|Not now)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/,
  );
  if (!m) return null;
  const [x1, y1, x2, y2] = m.slice(2, 6).map(Number);
  return {
    text: m[1],
    x: Math.round((x1 + x2) / 2),
    y: Math.round((y1 + y2) / 2),
  };
}

/** TOTAL PSS (kB) and the App Summary rows from `dumpsys meminfo <pkg>`. */
export function parseMeminfo(text) {
  const total =
    text.match(/TOTAL PSS:\s+(\d+)/) || text.match(/^\s*TOTAL\s+(\d+)/m);
  const summary = {};
  // The App Summary up to its TOTAL line; the Objects section after it is not memory.
  const block = (text.split('App Summary')[1] || '').split(/TOTAL PSS/)[0];
  for (const line of block.split('\n')) {
    const m = line.match(/^\s*([A-Za-z ]+):(\s+)(\d+)/);
    // A row with only an Rss value (Unknown) has its number far right: skip it.
    if (m && m[0].length <= 40) summary[m[1].trim()] = Number(m[3]);
  }
  return {totalPssKb: total ? Number(total[1]) : null, summary};
}

/** Low-memory kill lines of the package. A force-stop ("stop <pkg>") is not one. */
export function lowMemoryKills(logcat, pkg) {
  return logcat
    .split('\n')
    .filter(l => /lowmemorykiller|am_kill/i.test(l) && l.includes(pkg))
    .filter(l => !/\bstop \S+ due to/.test(l) && !/\badbd\b/.test(l));
}

/** Growth of the last checkpoint over the base checkpoint, in percent (one decimal). */
export function growthPct(first, last) {
  if (!first || last == null) return null;
  return Math.round(((last - first) / first) * 1000) / 10;
}

/** STB-05 turns 300 pages in 20 min: 4 s for each page. The default pace needs about 3.3 s. */
export const SECONDS_PER_PAGE = 4;

/**
 * PASS / FAIL / INVALID for one run.
 * FAIL: a low-memory kill, a crash (the process is gone or new), or growth over the limit.
 * INVALID: only a fault of the test — a page that missed its target, or a run slower
 * than SECONDS_PER_PAGE for each page.
 */
export function verdict({
  checkpoints,
  pidStart,
  pidEnd,
  limitPct,
  lmkCount = 0,
  elapsedS = 0,
  pages = 300,
  baseIndex = 0,
}) {
  if (lmkCount > 0) return 'FAIL';
  if (pidStart && pidStart !== pidEnd) return 'FAIL';
  if (
    !pidStart ||
    !checkpoints.length ||
    checkpoints.some(c => c.pssKb == null || c.pageRead !== c.pageTarget)
  ) {
    return 'INVALID';
  }
  if (elapsedS > pages * SECONDS_PER_PAGE) return 'INVALID';
  const g = growthPct(
    checkpoints[baseIndex]?.pssKb,
    checkpoints[checkpoints.length - 1].pssKb,
  );
  return g != null && g <= limitPct ? 'PASS' : 'FAIL';
}

/**
 * The exit code of a set of runs: 1 when any run is FAIL (a real fail is never hidden
 * by a later INVALID run), else 2 when any run is INVALID, else 0.
 */
export function combineVerdicts(list) {
  if (list.includes('FAIL')) return 1;
  if (list.includes('INVALID')) return 2;
  return 0;
}

export function parseArgs(argv, env = process.env) {
  const o = {
    serial: env.ANDROID_SERIAL || '',
    pkg: ANDROID_PACKAGE_NAME,
    scheme: APP_URL_SCHEME,
    start: 1,
    pages: 300,
    checkpoints: [20, 50, 100, 150, 200, 250, 300],
    base: 150,
    runs: 1,
    limit: 10,
    blind: 10,
    gap: 2,
    settle: 3,
    out: '',
  };
  for (const a of argv) {
    const m = a.match(/^--([a-z]+)=(.*)$/);
    if (!m) throw new Error(`unknown argument: ${a}`);
    const [, k, v] = m;
    if (!(k in o)) throw new Error(`unknown option: --${k}`);
    if (k === 'checkpoints') o.checkpoints = v.split(',').map(Number);
    else if (typeof o[k] === 'number') o[k] = Number(v);
    else o[k] = v;
  }
  if (!o.serial)
    throw new Error(
      'no device: pass --serial=<serial> or run inside with-device-lock.sh',
    );
  if (o.checkpoints.some(c => !(c > 0 && c <= o.pages)))
    throw new Error('each checkpoint must be 1..--pages');
  o.checkpoints.sort((a, b) => a - b);
  if (!o.checkpoints.includes(o.base))
    throw new Error('--base must be one of the checkpoints');
  if (!(o.blind >= 1)) throw new Error('--blind must be 1 or more');
  if (!o.out)
    o.out = join(
      env.TMPDIR || tmpdir(),
      `stb05-${new Date().toISOString().replace(/[:.]/g, '-')}`,
    );
  return o;
}

// ---- device side ---------------------------------------------------------------------------

const sleep = s => new Promise(r => setTimeout(r, s * 1000));

function main(o, verdicts = []) {
  const adb = (...args) =>
    execFileSync('adb', ['-s', o.serial, ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
  const sh = cmd => adb('shell', cmd);
  // A system dialog over the reader (the "Keep audio playing in the background" prompt
  // shows after a recorded kill) eats the swipes. Answer it "Not now" and read again.
  const dumpPage = () => {
    let xml;
    try {
      xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
    } catch {
      return null;
    }
    const button = findDismissButton(xml);
    if (button) {
      sh(`input tap ${button.x} ${button.y}`);
      console.log(`  dismissed a dialog ("${button.text}")`);
      return null;
    }
    return readVisiblePage(xml);
  };
  const pidOf = () => sh(`pidof ${o.pkg} || true`).trim().split(/\s+/)[0] || '';
  const meminfo = () => adb('shell', 'dumpsys', 'meminfo', o.pkg);

  mkdirSync(o.out, {recursive: true});
  const log = join(o.out, 'stb05.txt');
  const say = line => {
    console.log(line);
    appendFileSync(log, line + '\n');
  };
  const build = sh(`dumpsys package ${o.pkg} | grep -m1 versionCode`).trim();
  const model = sh('getprop ro.product.model').trim();
  say(
    `STB-05 ${new Date().toISOString()} device=${model} serial=${o.serial} ${build}`,
  );
  say(
    `start=${o.start} pages=${o.pages} checkpoints=${o.checkpoints.join(',')} base=${o.base} limit=${o.limit}% blind=${o.blind} gap_s=${o.gap}`,
  );

  // Keep the screen on for the run, and put the owner's setting back after it.
  const stayOn =
    sh('settings get global stay_on_while_plugged_in').trim() || '0';
  return (async () => {
    try {
      for (let run = 1; run <= o.runs; run++) {
        sh(
          'settings put global stay_on_while_plugged_in 7; input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard',
        );
        sh(`am force-stop ${o.pkg}`);
        await sleep(2);
        // Read the kill log only from after the force-stop: our own stop is an am_kill line too.
        const since = sh("date +'%m-%d %H:%M:%S.000'").trim();
        sh(
          `am start -W -a android.intent.action.VIEW -d '${o.scheme}://mushaf/${o.start}' ${o.pkg}`,
        );
        let page = null;
        for (let i = 0; i < 15 && page !== o.start; i++) {
          await sleep(2);
          page = dumpPage();
        }
        const pidStart = pidOf();
        if (page !== o.start) {
          say(
            `run ${run}: INVALID — the reader did not open at page ${o.start} (read ${page})`,
          );
          verdicts.push('INVALID');
          continue;
        }
        await sleep(o.settle + 2);
        const base = parseMeminfo(meminfo());
        say(
          `run ${run}: pid=${pidStart} start_page=${page} pss_start_kb=${base.totalPssKb}`,
        );
        const t0 = Date.now();
        const checkpoints = [];
        let misses = 0;
        let elapsedS = 0;
        for (const offset of o.checkpoints) {
          const target = o.start + offset;
          while (page !== null && page < target && misses < 10) {
            // Swipe up to --blind pages without a read (never past the target), then read once.
            const blind = Math.min(o.blind, target - page);
            for (let k = 0; k < blind; k++) {
              sh('input swipe 200 1000 900 1000 150');
              await sleep(o.gap);
            }
            if (blind > 1) await sleep(0.5);
            const next = dumpPage();
            if (next === null || next <= page) misses++;
            else misses = 0;
            if (next !== null) page = next;
          }
          await sleep(o.settle);
          const raw = meminfo();
          writeFileSync(join(o.out, `run${run}-p${offset}-meminfo.txt`), raw);
          const mi = parseMeminfo(raw);
          const cp = {
            pageTarget: target,
            pageRead: dumpPage(),
            pssKb: mi.totalPssKb,
            summary: mi.summary,
          };
          checkpoints.push(cp);
          elapsedS = Math.round((Date.now() - t0) / 1000);
          const parts = Object.entries(mi.summary)
            .map(([k, v]) => `${k.replace(/ /g, '_')}=${v}`)
            .join(' ');
          say(
            `  checkpoint +${offset} target=${target} page_read=${cp.pageRead} elapsed_s=${elapsedS} pss_kb=${cp.pssKb} ${parts}`,
          );
          if (cp.pageRead !== target) break;
        }
        const pidEnd = pidOf();
        const lmk = lowMemoryKills(
          adb('logcat', '-d', '-b', 'main,system,events', '-T', since),
          o.pkg,
        ).join('\n');
        const lmkCount = lmk ? lmk.split('\n').length : 0;
        const baseIndex = o.checkpoints.indexOf(o.base);
        const v = verdict({
          checkpoints,
          pidStart,
          pidEnd,
          limitPct: o.limit,
          lmkCount,
          elapsedS,
          pages: o.pages,
          baseIndex,
        });
        const g = growthPct(
          checkpoints[baseIndex]?.pssKb,
          checkpoints[checkpoints.length - 1]?.pssKb,
        );
        say(
          `run ${run}: ${v} growth=${g}% (page +${o.base} to +${o.checkpoints[o.checkpoints.length - 1]}) pid_end=${pidEnd} lmk_lines=${lmkCount} elapsed_s=${elapsedS}`,
        );
        if (lmk) writeFileSync(join(o.out, `run${run}-lmk.txt`), lmk);
        verdicts.push(v);
      }
    } finally {
      try {
        sh(`settings put global stay_on_while_plugged_in ${stayOn}`);
      } catch {
        console.error(
          `stb05: could not restore stay_on_while_plugged_in=${stayOn}`,
        );
      }
    }
    say(`result_file=${log}`);
    return combineVerdicts(verdicts);
  })();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`stb05: ${e.message}`);
    process.exit(64);
  }
  const verdicts = [];
  Promise.resolve()
    .then(() => main(o, verdicts))
    .then(
      code => process.exit(code),
      e => {
        // An adb or device error is a fault of the test, never a FAIL of the app.
        console.error(`stb05: ERROR — ${e.message}`);
        // An earlier run that failed stays a FAIL.
        process.exit(verdicts.includes('FAIL') ? 1 : 3);
      },
    );
}
