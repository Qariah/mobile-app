// @ai
//
// scripts/lib/release-audit.mjs
// -----------------------------
// What the Release Auditor audits (scripts/release-audit.mjs). Pure functions,
// except checkLogos, which reads each URL through the fetch that it is given.

/* global AbortSignal, globalThis -- the Node 18+ globals, for the logo fetch of Gate 2 */
import {resultOf, sameBuild} from './train-hold.mjs';
import {isInternalCodeOf} from './play-version-code.mjs';
import {artifactsProblems} from './release-artifacts.mjs';

// A change only in these paths gives the same app, so it is not a reason for a
// new public beta. `scripts/` is here on purpose: a release script changes how
// the next build is made, but it gives testers nothing new.
const NON_APP = [
  /^planning\//,
  /^docs\//,
  /^\.claude\//,
  /^\.github\//,
  /^\.maestro\//,
  /^scripts\//,
  /\.md$/,
];

/** The changed paths that reach the app. */
export const appPaths = changed =>
  (changed || []).filter(p => !NON_APP.some(re => re.test(p)));

const DAY = 864e5;

// The audit tools (owner, 2026-12-08, D3 A). A change here after a NOT READY is a fix to the
// audit, so the Auditor re-runs the failed gates on the SAME build, with no new train.
const TOOL = [
  /^scripts\//,
  /^\.maestro\//,
  /^\.claude\/(skills|hooks)\//,
  /^docs\/operations\/regression-test-plan\.md$/,
  /^docs\/operations\/auto-sprint-policy\.json$/,
];
/** The changed paths that are audit tools. */
export const toolPaths = changed =>
  (changed || []).filter(p => TOOL.some(re => re.test(p)));

// The gates that a rebuild after a NOT READY always runs (D3 A, retro section 4: "an app fix:
// a new build, Gates 1–4 + X"). Gate 7 (the source mirror dry run) is added: it takes minutes,
// and a new commit can add a secret.
export const REBUILD_GATES = ['1', '2', '3', '4', '7'];

/**
 * The gates of a report table that did not pass: a row `| <gate> | … | FAIL |` or
 * `| <gate> | … | NOT RUN … |`. A gate is a number with an optional letter (`5a`). A row
 * marked `report-only` does not count (D1 A).
 */
export function failedGates(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(
    /^\|\s*(\d{1,2}[a-z]?)\s*\|.*\b(FAIL|NOT RUN)\b.*\|\s*$/gim,
  )) {
    if (/report-only/i.test(m[0])) continue;
    out.add(m[1].toLowerCase());
  }
  return [...out].sort(
    (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1),
  );
}

/**
 * The commit and the failed gates of a NOT READY comment. The first line is
 * `release-audit: NOT READY <action> <build> commit=<sha> [gates=5a,9]`. An older line has no
 * `gates=`: then the gates come from the report table in the body.
 * → {sha: string|null, gates: string[]}
 */
export function notReadyMeta(body) {
  const text = String(body || '');
  const first = text.split('\n')[0];
  const sha = (first.match(/\bcommit=([0-9a-f]{40})\b/) || [])[1] || null;
  const g = (first.match(/\bgates=([0-9a-z,]+)/i) || [])[1];
  const gates = g
    ? g.toLowerCase().split(',').filter(Boolean)
    : failedGates(text);
  return {sha, gates};
}

/** The newest READY or NOT READY event of an action, or null. */
export function lastVerdict(events, action) {
  return (
    (events || [])
      .filter(
        e =>
          (e.kind === 'ready' || e.kind === 'not-ready') && e.action === action,
      )
      .pop() || null
  );
}

/**
 * Should the Auditor audit `head` now, and how much of it?
 * @param {string[]|null} o.changed paths since the last public beta; null = no record of one.
 * @param {object|null} o.last the newest verdict (lastVerdict) with, for a NOT READY, `sha`,
 *   `gates` (notReadyMeta) and `changed` (the paths from its commit to head).
 * @param {boolean} o.rerun re-run the failed gates of a NOT READY on the same commit.
 * @param {{head?: string|null, last?: string|null}} o.spent why Play refuses the public-beta
 *   AAB of head, and of the last NOT READY (playCodeRefusal, #1763). Null = the code is free,
 *   or Play did not answer (the READY post checks again).
 * @returns {{audit: boolean, reason: string, mode?: 'full'|'partial'|'rebuild',
 *   gates?: string[]|'all', sha?: string, build?: string}}
 * mode `partial`: re-run only `gates`, on the build and the commit of the NOT READY (`sha`,
 * `build`), with the tools of head. mode `rebuild`: build head, run `gates`.
 */
export function decideCandidate({
  action,
  head,
  changed,
  events,
  everyDays,
  last = null,
  rerun = false,
  spent = {},
  now = Date.now(),
}) {
  const verdicts = (events || []).filter(
    e => (e.kind === 'ready' || e.kind === 'not-ready') && e.action === action,
  );
  if (verdicts.some(e => e.kind === 'ready' && e.sha === head))
    return {audit: false, reason: 'this commit already has a READY line'};
  if (changed && appPaths(changed).length === 0)
    return {audit: false, reason: 'no app change since the last public beta'};
  const lastReady = verdicts.filter(e => e.kind === 'ready').pop();
  if (
    lastReady &&
    now - Date.parse(lastReady.at) < everyDays * DAY - 6 * 36e5
  ) {
    return {
      audit: false,
      reason: `the last READY (${lastReady.build}) is less than ${everyDays} days old`,
    };
  }
  // After a NOT READY: re-run only what failed (owner, 2026-12-08, D3 A).
  if (
    last &&
    last.kind === 'not-ready' &&
    last.sha &&
    (last.gates || []).length
  ) {
    const since = last.changed || [];
    const rebuildGates = [...new Set([...REBUILD_GATES, ...last.gates])].sort(
      (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1),
    );
    // Play holds the version code of that build with another file: no re-run of a gate can
    // make it a public beta (#1763). A later commit has a new number, so build head.
    if (spent.last && appPaths(since).length === 0) {
      if (last.sha === head || spent.head)
        return {audit: false, reason: `${spent.head || spent.last}.`};
      return {
        audit: true,
        mode: 'rebuild',
        gates: rebuildGates,
        reason: `NOT READY ${last.build} cannot go out: ${
          spent.last
        }. Build head, run gates ${rebuildGates.join(', ')}`,
      };
    }
    if (last.sha === head && !rerun)
      return {
        audit: false,
        reason: `NOT READY ${
          last.build
        } already names this commit, and no commit came after it. Run with --rerun to re-run its failed gates (${last.gates.join(
          ', ',
        )})`,
      };
    if (last.sha === head || appPaths(since).length === 0) {
      if (last.sha !== head && !rerun && toolPaths(since).length === 0)
        return {
          audit: false,
          reason: `no app or audit-tool change since NOT READY ${last.build}`,
        };
      return {
        audit: true,
        mode: 'partial',
        gates: last.gates,
        sha: last.sha,
        build: last.build,
        reason: `re-run gates ${last.gates.join(', ')} of NOT READY ${
          last.build
        } on the same build${
          last.sha === head ? '' : ', with the audit tools of head'
        }`,
      };
    }
    if (spent.head) return {audit: false, reason: `${spent.head}.`};
    return {
      audit: true,
      mode: 'rebuild',
      gates: rebuildGates,
      reason: `${appPaths(since).length} app paths changed since NOT READY ${
        last.build
      }: build head, run gates ${rebuildGates.join(', ')}`,
    };
  }
  if (spent.head) return {audit: false, reason: `${spent.head}.`};
  return {
    audit: true,
    mode: 'full',
    gates: 'all',
    reason: changed
      ? `${appPaths(changed).length} app paths changed`
      : 'no record of a public beta',
  };
}

/** An adb serial: 8 or more upper-case letters and digits, with a digit (8BNX1CU9Z). */
const isAdbSerial = word => /^(?=.*\d)[A-Z0-9]{8,}$/.test(word);

/**
 * The evidence slug of an Android claim (`pixel3`, `a10s`), or null for an iOS
 * claim. The artifact name `android-<slug>-…` decides first; else the device name.
 */
export function androidSlug(r) {
  const base = String(r.artifact || '')
    .split('/')
    .pop();
  // A change-set run of the train names its artifacts `cs<N>-android-<slug>-…` or
  // `android-<slug>-cs<N>-…` (#1394, #1440); a batch run `batch-android-<slug>-…` or
  // `batch-2-android-<slug>-…` (owner, 2026-12-05, "batch A").
  const m = base.match(/^(?:(?:cs\d+|batch(?:-\d+)?)-)?android-([a-z0-9]+)-/);
  if (m) return m[1];
  const d = String(r.device || '');
  // An emulator claim (`android-emulator qariah_pixel_7`) has the slug `emulator` (#1439).
  if (/emulator/i.test(d) && /android/i.test(d)) return 'emulator';
  if (!/pixel|galaxy|samsung|android|a10s/i.test(d)) return null;
  // A device name can carry the adb serial after the model (`Pixel 3 8BNX1CU9Z`,
  // `Galaxy A10s R9AR20A7FPJ`): the slug is the model only (#1498 follow-up).
  return (
    d
      .split(/\s+/)
      .filter(word => !isAdbSerial(word))
      .join(' ')
      .toLowerCase()
      .replace(/galaxy|samsung/g, '')
      .replace(/[^a-z0-9]/g, '') || null
  );
}

/** The file that scripts/android-evidence-install.sh writes for a slug. */
export const installFileName = slug => `android-${slug}-install.txt`;

/**
 * The install files to read for an Android claim, first match wins. A change-set
 * artifact (`cs1210-android-pixel3-…` or `android-pixel3-cs1272-…`) reads the install
 * record of its change set first (`cs1210-android-pixel3-install.txt`,
 * `android-pixel3-cs1272-install.txt`), then the plain file of the head (#1394, #1440).
 * A batch artifact (`batch-android-pixel3-…`, `android-pixel3-batch-2-…`) reads
 * `batch-android-pixel3-install.txt` (or `android-pixel3-batch-2-install.txt`) first.
 */
export function installFileNames(r, slug) {
  const base = String(r.artifact || '')
    .split('/')
    .pop();
  const tag = 'cs\\d+|batch(?:-\\d+)?';
  const m = base.match(
    new RegExp(`^((?:${tag})-)?android-([a-z0-9]+)-((?:${tag})-)?`),
  );
  const out = [];
  if (m && m[2] === slug && m[1])
    out.push(`${m[1]}android-${slug}-install.txt`);
  if (m && m[2] === slug && m[3])
    out.push(`android-${slug}-${m[3]}install.txt`);
  out.push(installFileName(slug));
  return out;
}

/**
 * The directories to search for the install file of an artifact, nearest first: the
 * directory of the artifact, each parent directory up to the run directory, then the
 * run directory. A batch artifact in `batch/android-auth/` thus reads the install file
 * of `batch/` before the plain file of the head (#1498: the batch AUTH claims of
 * 5404 and 5459 printed the head's install record).
 */
export function installDirs(artifact, runDir) {
  const art = String(artifact || '');
  const out = [];
  if (art.startsWith(`${runDir}/`)) {
    let dir = art.slice(0, art.lastIndexOf('/'));
    while (dir.length > runDir.length) {
      out.push(dir);
      dir = dir.slice(0, dir.lastIndexOf('/'));
    }
  }
  out.push(runDir);
  return out;
}

/**
 * The build number of a claim build: a number (`5338`), or the number in parentheses
 * of the full text (`3.2.5 (5338) 30f88688f`, #1440). Null when the text has none.
 */
export function claimBuildNumber(build) {
  if (typeof build === 'number') return String(build);
  const t = String(build ?? '').trim();
  if (/^\d+$/.test(t)) return t;
  return (t.match(/\((\d+)\)/) || [])[1] || null;
}

/**
 * One line about the install file of an Android claim (issue #832). A missing
 * file means that the build on the device is not recorded.
 */
export function installLine(name, text, build) {
  if (text == null)
    return `  install: MISSING ${name}. The build on the device is not recorded, so this claim does not prove the build.`;
  // An upgrade record has a `before:` block (the old build) and an `after:`
  // block (the claim build). Read the `after:` block when it exists (#1067).
  const after = text.match(/^after:\s*$/m);
  const body = after ? text.slice(after.index) : text;
  const code = (body.match(/versionCode=(\d+)/) || [])[1];
  const ver = (body.match(/versionName=(\S+)/) || [])[1];
  if (!code) return `  install: ${name} has no versionCode. Open it.`;
  const same =
    build == null || build === '?'
      ? 'the claim has no build'
      : claimBuildNumber(build) == null
        ? `the claim build ${build} has no build number`
        : claimBuildNumber(build) === code
          ? 'equals the claim build'
          : // The internal AAB of a build has the next number as its Play code (#1763).
            isInternalCodeOf(code, [claimBuildNumber(build)])
            ? `is the internal Play code of the claim build ${build}`
            : `DIFFERS from the claim build ${build}`;
  return `  install: ${name} versionCode=${code} versionName=${
    ver || '?'
  } (${same})`;
}

/**
 * The `result:` line of a claim whose result has more text than PASS, and the `note:`
 * line of a claim with a note (#1342). Empty when the claim has neither.
 */
function noteLines(r) {
  let out = '';
  if (r.result !== 'PASS') out += `\n  result: ${r.result}`;
  if (r.note) out += `\n  note: ${r.note}`;
  return out;
}

/**
 * The claims in the lines of results.ndjson files, oldest directory first.
 * kind `cases`: each PASS, to run again. kind `artifacts`: each PASS with its
 * artifact, to open; a PASS with no artifact prints NO ARTIFACT, a failed claim.
 * A PASS is a result that starts with PASS (also "PASS (…)"). A PASS that is PARTIAL
 * by resultOf (a step or a part of the data did not run, #1342) is not a PASS claim, so
 * it is not sampled.
 * For an Android artifact claim, `readInstall(fileName, claim)` gives the text of the
 * install file in the directory of the artifact or in the evidence directory, or null; the claim then has an
 * `install:` line. A claim prints its longer result text and its note (#1342).
 */
export function claimsFrom(lines, kind, {readInstall} = {}) {
  const out = [];
  for (const line of lines) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (!r || !r.case || resultOf(r) !== 'PASS') continue;
    const id = `${r.case} ${r.device || '?'} ${r.build || '?'}`;
    let claim = kind === 'cases' ? id : `${id} ${r.artifact || 'NO ARTIFACT'}`;
    const slug = kind !== 'cases' && readInstall && androidSlug(r);
    if (slug) {
      // The first install file that exists; MISSING names the plain file.
      const names = installFileNames(r, slug);
      let name = names[names.length - 1];
      let text = null;
      for (const n of names) {
        const t = readInstall(n, r);
        if (t != null) {
          name = n;
          text = t;
          break;
        }
      }
      claim += `\n${installLine(name, text, r.build)}`;
    }
    claim += noteLines(r);
    out.push(claim);
  }
  return out;
}

/**
 * Why the open holds of the train stop a READY (owner, 2026-11-30, D1 A). `open` comes
 * from openHolds in scripts/lib/train-hold.mjs. Empty when nothing is on hold.
 */
export function holdRefusals(open) {
  return (open || []).map(
    h =>
      `${h.case}${h.part ? ` (${h.part})` : ''} on ${
        h.device
      } is on hold since build ${h.build}${
        h.issue ? ` (#${h.issue})` : ''
      }, and no PASS of it on that build or a later one is recorded: run it on the candidate and write the PASS line`,
  );
}

/**
 * Why the Promoter must not start this publish (null = it may). A public beta waits while a
 * hold is open, also a hold on a later build than the approved one: the hold says that the
 * case cannot be verified now (#1327: an iOS update stopped the lock of the test tool), and
 * the approved build runs on the same OS. A production start promotes an older public beta
 * that passed its own audit, so the hold does not stop it.
 */
export function promotionHoldRefusal(action, open) {
  if (action !== 'public-beta') return null;
  const why = holdRefusals(open);
  return why.length ? `refused: ${why.join('; ')}` : null;
}

/**
 * Why a report cannot go out as READY. Empty when it can.
 * - It needs the `### What to Test` section, and the `### Artifacts` section with the sha256 of
 *   the Gate 2 IPA and AAB (D4 A, scripts/lib/release-artifacts.mjs).
 * - A table row that says FAIL or NOT RUN refuses it. A row marked `report-only` does not: the
 *   Gate 5 artifact sample is report-only (owner, 2026-12-08, D1 A). A screen that the audit
 *   build cannot show is a `GAP`, not NOT RUN (D2 A).
 */
export function readyReportProblems(report) {
  const out = [];
  const text = String(report || '');
  if (!/^###\s+What to Test\s*$/im.test(text))
    out.push('it has no `### What to Test` section');
  out.push(...artifactsProblems(text));
  for (const m of text.matchAll(/^\|.*\b(FAIL|NOT RUN)\b.*\|\s*$/gm)) {
    if (/report-only/i.test(m[0])) continue;
    out.push(`a table row says ${m[1]}: ${m[0].slice(0, 80)}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gate 2b: a feature that soaks in the internal beta stays hidden in the public beta
// (#1839; owner, 2026-12-20: Goals stays in the internal beta until Omar replies
// `go goals`). @ai A flag in config/qariahFeatureFlags.ts whose value is
// `isInternalBetaBuild()` is on only in a build that an archive script marks as an
// internal beta. The Auditor proves it hidden on the candidate with the flow of its
// case (`.maestro/flows/audit/goals-hidden.yaml` for GOL-04) and writes the line in
// results.ndjson. With no PASS line on the candidate build, a READY is refused. When
// the flag becomes `true` (the `go goals` PR), the check stops by itself.

/** The case that proves each internal-beta flag hidden on a public-beta candidate. */
export const INTERNAL_BETA_CASES = Object.freeze({
  goals: 'GOL-04',
  goalsSync: 'GOL-04',
});

/**
 * The flags whose value is the internal-beta switch, from the text of
 * config/qariahFeatureFlags.ts.
 * @param {string} source
 * @returns {string[]}
 */
export function internalBetaFlags(source) {
  return [
    ...String(source || '').matchAll(
      /^\s*([A-Za-z0-9_]+)\s*:\s*isInternalBetaBuild\(\)/gm,
    ),
  ].map(m => m[1]);
}

/**
 * Why a READY must wait for the internal-beta flags (empty = it need not). For each
 * case, the last PASS or FAIL record on `build` of each device decides: at least one
 * device must PASS, and no device may FAIL. A flag with no case is refused too.
 * @param {string[]} flags from internalBetaFlags
 * @param {{name: string, records: object[]}[]} files from evidenceFiles
 * @param {string|number} build the candidate build
 * @param {Record<string, string>} [cases]
 * @returns {string[]}
 */
export function internalBetaRefusals(
  flags,
  files,
  build,
  cases = INTERNAL_BETA_CASES,
) {
  const out = [];
  const ids = new Set();
  for (const flag of flags || []) {
    if (cases[flag]) ids.add(cases[flag]);
    else
      out.push(
        `the flag ${flag} is on only in an internal beta, and no case proves it hidden on a public-beta candidate: add one to INTERNAL_BETA_CASES (scripts/lib/release-audit.mjs)`,
      );
  }
  const records = (files || []).flatMap(f => f.records || []);
  for (const id of ids) {
    const last = new Map();
    for (const r of records) {
      if (r.case !== id || !sameBuild(r.build, build)) continue;
      const res = resultOf(r);
      if (res === 'PASS' || res === 'FAIL')
        last.set(String(r.device || ''), res);
    }
    const failed = [...last].filter(([, res]) => res === 'FAIL');
    if (failed.length)
      out.push(
        `${id} FAILED on build ${build} (${failed
          .map(([d]) => d || 'no device')
          .join(
            ', ',
          )}): the candidate shows a feature that must stay in the internal beta`,
      );
    else if (![...last.values()].includes('PASS'))
      out.push(
        `no PASS of ${id} on build ${build}: run its flow on the Gate 2b APK and write the line in results.ndjson (an internal-beta feature must be hidden in the public beta)`,
      );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gate 2: the logo URL of each QF OAuth client (thread retro 2026-12-13, lesson
// 24). @ai The QF sign-in screen shows the logo that Qariah registered with
// QF for the client. On public beta 5477 (2026-12-09) the production logo URL
// https://qariah.app/icon.png redirected to an HTML page, and testers saw a
// broken image. The URLs are in `promotion.qfClientLogos` of
// docs/operations/auto-sprint-policy.json. The audit fetches each one, follows
// the redirects, and needs an HTTP 2xx answer with `Content-Type: image/*`.

/** The time limit of one logo fetch. */
export const LOGO_TIMEOUT_MS = 15000;

/**
 * The logo URLs of the policy: `promotion.qfClientLogos` → [{client, url}].
 * A key that starts with `_` is a comment.
 * @param {object} promotion the `promotion` object of the policy
 * @returns {{client: string, url: string}[]}
 */
export function logoTargets(promotion) {
  const map = (promotion && promotion.qfClientLogos) || {};
  return Object.entries(map)
    .filter(([k, v]) => !k.startsWith('_') && typeof v === 'string' && v)
    .map(([client, url]) => ({client, url}));
}

/**
 * The verdict for the answer to one logo URL.
 *   ok      — HTTP 2xx and `Content-Type: image/*`
 *   fail    — any other answer (an HTML page, a 404, no Content-Type): NOT READY
 *   not-run — no answer (a network error or the time limit): the gate did not
 *             run, and that also makes the verdict NOT READY
 * @param {{client: string, url: string, status?: number, contentType?: ?string,
 *   finalUrl?: ?string, error?: ?string}} a
 * @returns {{client: string, url: string, state: 'ok'|'fail'|'not-run', line: string}}
 */
export function logoVerdict(a) {
  const {client, url} = a;
  const name = `the ${client} QF client logo ${url}`;
  const via =
    a.finalUrl && a.finalUrl !== url ? ` (after redirects: ${a.finalUrl})` : '';
  if (a.error)
    return {
      client,
      url,
      state: 'not-run',
      line: `${name} did not answer: ${a.error}`,
    };
  const type = String(a.contentType || '').trim();
  const image = /^image\//i.test(type);
  const ok = Number(a.status) >= 200 && Number(a.status) < 300;
  if (ok && image)
    return {
      client,
      url,
      state: 'ok',
      line: `${name} answers ${a.status} ${type}${via}`,
    };
  return {
    client,
    url,
    state: 'fail',
    line: `${name} answers ${a.status} ${
      type || 'with no Content-Type'
    }${via}, not an image: the QF sign-in screen shows a broken logo`,
  };
}

/**
 * Fetch each logo URL (GET, redirects followed) and decide each one.
 * @param {{client: string, url: string}[]} targets
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [o]
 * @returns {Promise<ReturnType<typeof logoVerdict>[]>}
 */
export async function checkLogos(
  targets,
  {fetchImpl = globalThis.fetch, timeoutMs = LOGO_TIMEOUT_MS} = {},
) {
  const out = [];
  for (const {client, url} of targets) {
    let answer;
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      answer = {
        client,
        url,
        status: res.status,
        contentType: res.headers.get('content-type'),
        finalUrl: res.url || url,
      };
      // Only the headers count: do not download the body.
      if (res.body && typeof res.body.cancel === 'function')
        await res.body.cancel().catch(() => null);
    } catch (e) {
      const cause = e && e.cause && (e.cause.code || e.cause.message);
      const msg = String((e && e.message) || e).slice(0, 160);
      answer = {client, url, error: cause ? `${msg} (${cause})` : msg};
    }
    out.push(logoVerdict(answer));
  }
  return out;
}

/**
 * The refusals of a READY for the logo check: one line for each logo that is
 * not ok, and one line when the policy names no logo URL.
 * @param {ReturnType<typeof logoVerdict>[]} results
 * @returns {string[]}
 */
export function logoRefusals(results) {
  if (!results.length)
    return [
      'no QF client logo URL in promotion.qfClientLogos of docs/operations/auto-sprint-policy.json (Gate 2)',
    ];
  return results
    .filter(r => r.state !== 'ok')
    .map(r =>
      r.state === 'fail' ? r.line : `the logo check did not run: ${r.line}`,
    );
}
