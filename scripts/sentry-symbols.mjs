#!/usr/bin/env node
// @ai
//
// scripts/sentry-symbols.mjs
// --------------------------
// The symbols of a store build in Sentry: keep the JS source map, check, upload later
// (owner queue #1751). The Sentry build steps upload the source map and the dSYMs during
// the build, and SENTRY_ALLOW_FAILURE=true hides a failure. From 2026-11-29 to 2026-12-16
// each build uploaded nothing, and no summary said so.
//
//   # the archive scripts call it after the build. It copies the map to --keep (gzip),
//   # asks Sentry for the symbols, and prints one OK line or one WARNING line for each
//   # kind. It never fails a build: exit 0 always.
//   node scripts/sentry-symbols.mjs after-build --platform=ios|android \
//     --release=<app id>@<version>+<build> --dist=<build> \
//     --keep=<path>.map.gz [--map=<path> | --archive=<.xcarchive>]
//
//   # upload the kept symbols of one build. It needs SENTRY_AUTH_TOKEN. Exit 1 on a failure.
//   ~/.claude/bin/qariah-run -C "$PWD" node scripts/sentry-symbols.mjs upload \
//     --platform=ios|android --release=… --dist=… --map=<path>.map[.gz] [--archive=<.xcarchive>]
//
// The check asks for the debug ID of the map and for the UUID of the app's dSYM with
// SENTRY_READ_TOKEN, so it reports each cause: no token, a revoked token, no network.
// The upload needs no JS bundle: Sentry stores only the name of a Hermes bundle. Sentry
// finds the map by the release, the dist and that name (~/main.jsbundle or
// ~/index.android.bundle), because the events of a Hermes build carry no debug ID.

import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync, gzipSync} from 'node:zlib';
import {redactSecrets} from './lib/redact.mjs';
import {createSentryClient, sentryConfig} from './lib/sentry-client.mjs';

export const BUNDLE_NAME = {
  ios: 'main.jsbundle',
  android: 'index.android.bundle',
};
const USAGE =
  'usage: sentry-symbols.mjs after-build|upload --platform=ios|android --release=<r> --dist=<d> [--map=<p>] [--archive=<p>] [--keep=<p>.map.gz]';

/** {mode, opts} from the arguments; throws with the usage text. */
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const opts = {};
  for (const a of rest) {
    const m = /^--(platform|release|dist|map|archive|keep)=(.+)$/.exec(a);
    if (!m) throw new Error(`unknown argument ${a}\n${USAGE}`);
    opts[m[1]] = m[2];
  }
  const ok =
    ['after-build', 'upload'].includes(mode) &&
    BUNDLE_NAME[opts.platform] &&
    opts.release &&
    opts.dist &&
    (mode !== 'upload' || opts.map);
  if (!ok) throw new Error(USAGE);
  return {mode, opts};
}

/** The text of a map file, plain or gzip. */
export function readMap(path) {
  const raw = readFileSync(path);
  return raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
}

/** The debug ID that the Sentry Metro serializer wrote in the map, or null. */
export function mapDebugId(buf) {
  const map = JSON.parse(buf.toString('utf8'));
  return map.debugId || map.debug_id || null;
}

/**
 * The map that `xcodebuild archive` left for this archive: the newest
 * DerivedSources/main.jsbundle.map in the DerivedData of `workspace`. The archive action
 * writes it only as an intermediate, so the next build replaces it.
 */
export function findIosMap({
  workspace,
  derivedData = join(homedir(), 'Library/Developer/Xcode/DerivedData'),
}) {
  let best = null;
  for (const name of existsSync(derivedData) ? readdirSync(derivedData) : []) {
    const info = join(derivedData, name, 'info.plist');
    if (!existsSync(info)) continue;
    if (!readFileSync(info, 'latin1').includes(workspace)) continue;
    const app = name.replace(/-[a-z]+$/, '');
    const path = join(
      derivedData,
      name,
      'Build/Intermediates.noindex/ArchiveIntermediates',
      app,
      'IntermediateBuildFilesPath',
      `${app}.build/Release-iphoneos/${app}.build/DerivedSources/main.jsbundle.map`,
    );
    if (!existsSync(path)) continue;
    const at = statSync(path).mtimeMs;
    if (!best || at > best.at) best = {path, at};
  }
  return best ? best.path : null;
}

/** The UUID of the app's own dSYM in an .xcarchive, in lower case, or null. */
export function appDsymUuid(archive, run = execFileSync) {
  const dir = join(archive, 'dSYMs');
  const app = existsSync(dir)
    ? readdirSync(dir).find(n => n.endsWith('.app.dSYM'))
    : null;
  if (!app) return null;
  const out = run('dwarfdump', ['--uuid', join(dir, app)], {encoding: 'utf8'});
  const m = /UUID: ([0-9A-F-]{36})/.exec(out);
  return m ? m[1].toLowerCase() : null;
}

/** Does Sentry hold the map (its debug ID, linked to this release and dist)? */
export async function hasMap(sentry, S, {debugId, release, dist}) {
  const rows = await sentry(
    `/projects/${S.org}/${S.project}/files/artifact-bundles/?query=${debugId}`,
  );
  return (rows || []).some(r =>
    (r.associations || []).some(
      a => a.release === release && String(a.dist) === String(dist),
    ),
  );
}

/** Does Sentry hold the dSYM? */
export async function hasDsym(sentry, S, uuid) {
  const rows = await sentry(
    `/projects/${S.org}/${S.project}/files/dsyms/?query=${uuid}`,
  );
  return (rows || []).some(r => r.debugId === uuid);
}

/**
 * The state of each kind of symbols: [{kind, state: 'ok'|'missing'|'unknown', why}].
 * Sentry needs some seconds to list a new upload, so a missing kind is read again
 * `tries` times, but only when a token for the upload exists.
 */
export async function checkSymbols({
  sentry,
  S,
  release,
  dist,
  debugId,
  uuid,
  ios,
  canUpload,
  tries = 4,
  wait = () => new Promise(r => setTimeout(r, 10_000)),
}) {
  const kinds = [
    {
      kind: 'source map',
      id: debugId,
      has: () => hasMap(sentry, S, {debugId, release, dist}),
    },
  ];
  if (ios)
    kinds.push({kind: 'dSYM', id: uuid, has: () => hasDsym(sentry, S, uuid)});
  const out = [];
  for (const k of kinds) {
    if (!k.id) {
      out.push({
        kind: k.kind,
        state: 'unknown',
        why: 'this build left no file',
      });
      continue;
    }
    if (!S.token) {
      out.push({kind: k.kind, state: 'unknown', why: 'no SENTRY_READ_TOKEN'});
      continue;
    }
    try {
      let found = await k.has();
      for (let i = 1; !found && canUpload && i < tries; i++) {
        await wait();
        found = await k.has();
      }
      let why = '';
      if (!found)
        why = canUpload
          ? 'the upload failed (search the build log for "sentry-cli")'
          : 'no SENTRY_AUTH_TOKEN';
      out.push({kind: k.kind, state: found ? 'ok' : 'missing', why});
    } catch (e) {
      out.push({
        kind: k.kind,
        state: 'unknown',
        why: String(e.message).slice(0, 160),
      });
    }
  }
  return out;
}

/** One line for each kind. */
export function renderLines(states, {release, next}) {
  return states.map(s =>
    s.state === 'ok'
      ? `✅ Sentry has the ${s.kind} of ${release}.`
      : `⚠️  WARNING: ${
          s.state === 'missing'
            ? `Sentry has no ${s.kind} of ${release}`
            : `not checked if Sentry has the ${s.kind} of ${release}`
        }: ${s.why}. Crash reports can lack function names.${next}`,
  );
}

function sentryCli() {
  const req = createRequire(
    createRequire(import.meta.url).resolve('@sentry/react-native/package.json'),
  );
  return join(
    dirname(req.resolve('@sentry/cli/package.json')),
    'bin/sentry-cli',
  );
}

/** Upload the map, and the dSYMs of the archive. Throws when sentry-cli fails. */
export function uploadSymbols(
  {platform, release, dist, map, archive},
  {run = execFileSync, cli = sentryCli(), S = sentryConfig()} = {},
) {
  const io = {stdio: 'inherit'};
  const target = ['--org', S.org, '--project', S.project];
  const dir = mkdtempSync(join(tmpdir(), 'sentry-symbols-'));
  try {
    const bundle = join(dir, BUNDLE_NAME[platform]);
    // An empty bundle: only its name goes to Sentry (see the top of this file).
    writeFileSync(bundle, '');
    writeFileSync(`${bundle}.map`, readMap(map));
    run(
      cli,
      [
        ...[
          'sourcemaps',
          'upload',
          ...target,
          '--debug-id-reference',
          '--strict',
        ],
        ...['--release', release, '--dist', dist, bundle, `${bundle}.map`],
      ],
      io,
    );
    if (archive)
      run(
        cli,
        ['debug-files', 'upload', ...target, join(archive, 'dSYMs')],
        io,
      );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

async function main(argv) {
  const {mode, opts} = parseArgs(argv);
  const ios = opts.platform === 'ios';
  const S = sentryConfig();
  const sentry = createSentryClient(S);
  const canUpload = Boolean(process.env.SENTRY_AUTH_TOKEN);

  if (mode === 'upload' && !canUpload)
    throw new Error('no SENTRY_AUTH_TOKEN (the scope is org:ci)');
  if (mode === 'upload') uploadSymbols(opts, {S});

  let map = opts.map;
  if (!map && ios)
    map = findIosMap({
      workspace: join(process.cwd(), 'ios/Qariah.xcworkspace'),
    });
  let debugId = null;
  let next = '';
  if (map && existsSync(map)) {
    const buf = readMap(map);
    debugId = mapDebugId(buf);
    if (opts.keep) {
      mkdirSync(dirname(opts.keep), {recursive: true});
      writeFileSync(opts.keep, gzipSync(buf));
      console.log(`🗄  Source map kept: ${opts.keep}`);
      next = ` Upload: node scripts/sentry-symbols.mjs upload --platform=${
        opts.platform
      } --release=${opts.release} --dist=${opts.dist} --map=${opts.keep}${
        opts.archive ? ` --archive=${opts.archive}` : ''
      }`;
    }
  }
  const states = await checkSymbols({
    sentry,
    S,
    ...opts,
    ios: ios && Boolean(opts.archive),
    debugId,
    uuid: ios && opts.archive ? appDsymUuid(opts.archive) : null,
    canUpload,
  });
  for (const l of renderLines(states, {release: opts.release, next}))
    console.log(l);
  if (mode === 'upload' && states.some(s => s.state !== 'ok'))
    process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch(e => {
    const text = redactSecrets(String(e.message), {
      values: [
        process.env.SENTRY_AUTH_TOKEN,
        process.env.SENTRY_READ_TOKEN,
      ].filter(Boolean),
    });
    console.log(`⚠️  WARNING: sentry-symbols: ${text}`);
    // after-build never fails a build.
    process.exitCode = process.argv[2] === 'after-build' ? 0 : 1;
  });
}
