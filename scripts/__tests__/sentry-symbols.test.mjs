// @ai-generated
// scripts/sentry-symbols.mjs: keep the source map of a build, check Sentry, upload later.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {
  checkSymbols,
  findIosMap,
  mapDebugId,
  parseArgs,
  readMap,
  renderLines,
  uploadSymbols,
} from '../sentry-symbols.mjs';

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'sentry-symbols.mjs',
);
const ID = 'e9bef25a-849f-4359-b2b5-a6f204433556';
const UUID = '65b95a7a-4378-37a6-aeff-32e6ca5fea2d';
const R = {release: 'com.qariah.app@3.2.5+6224', dist: '6224'};
const S = {org: 'o', project: 'p', token: 'read'};
const tmp = () => mkdtempSync(join(tmpdir(), 'sentry-symbols-test-'));
const bundleRow = (release, dist) => [{associations: [{release, dist}]}];
/** A fake client: the answer for the maps, then for the dSYMs. */
const client = (maps, dsyms) => async path =>
  path.includes('/artifact-bundles/') ? maps() : dsyms();
const check = (over = {}) =>
  checkSymbols({
    sentry: client(
      () => bundleRow(R.release, R.dist),
      () => [{debugId: UUID}],
    ),
    S,
    ...R,
    debugId: ID,
    uuid: UUID,
    ios: true,
    canUpload: true,
    wait: () => Promise.resolve(),
    ...over,
  });

test('both kinds are in Sentry: two OK lines', async () => {
  const states = await check();
  assert.deepEqual(
    states.map(s => [s.kind, s.state]),
    [
      ['source map', 'ok'],
      ['dSYM', 'ok'],
    ],
  );
  assert.ok(
    renderLines(states, {release: R.release, next: ''}).every(
      l => !l.includes('WARNING'),
    ),
  );
});

test('no SENTRY_AUTH_TOKEN: one WARNING for each kind, with the reason', async () => {
  const states = await check({
    sentry: client(
      () => [],
      () => [],
    ),
    canUpload: false,
    wait: () => assert.fail('no wait when no upload ran'),
  });
  const lines = renderLines(states, {release: R.release, next: ' Upload: x'});
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.match(l, /WARNING: Sentry has no .* no SENTRY_AUTH_TOKEN/);
    assert.ok(!l.includes('\n'));
  }
});

test('a map of another release does not count; an upload that lists late does', async () => {
  const other = await check({
    sentry: client(
      () => bundleRow('com.qariah.app.beta@3.2.5+6224', '6224'),
      () => [{debugId: UUID}],
    ),
  });
  assert.equal(other[0].state, 'missing');
  let n = 0;
  const late = await check({
    sentry: client(
      () => (++n < 3 ? [] : bundleRow(R.release, R.dist)),
      () => [{debugId: UUID}],
    ),
  });
  assert.equal(late[0].state, 'ok');
});

test('a Sentry error or no read token is "not checked", never OK', async () => {
  const failed = await check({
    sentry: async () => {
      throw new Error('Sentry 401 on /x');
    },
  });
  const noToken = await check({S: {...S, token: undefined}});
  for (const s of [...failed, ...noToken]) assert.equal(s.state, 'unknown');
  assert.match(
    renderLines(failed, {release: R.release, next: ''})[0],
    /WARNING: not checked .*401/,
  );
});

test('readMap and mapDebugId read a plain and a gzip map', () => {
  const dir = tmp();
  const text = JSON.stringify({version: 3, debugId: ID});
  writeFileSync(join(dir, 'a.map'), text);
  writeFileSync(join(dir, 'a.map.gz'), gzipSync(text));
  for (const f of ['a.map', 'a.map.gz'])
    assert.equal(mapDebugId(readMap(join(dir, f))), ID);
  assert.equal(mapDebugId(Buffer.from('{}')), null);
});

test('findIosMap takes only the DerivedData of this workspace', () => {
  const dir = tmp();
  const make = (name, workspace) => {
    const at = join(
      dir,
      name,
      'Build/Intermediates.noindex/ArchiveIntermediates/Qariah/IntermediateBuildFilesPath/Qariah.build/Release-iphoneos/Qariah.build/DerivedSources',
    );
    mkdirSync(at, {recursive: true});
    writeFileSync(
      join(dir, name, 'info.plist'),
      `<key>WorkspacePath</key>\n<string>${workspace}</string>`,
    );
    writeFileSync(join(at, 'main.jsbundle.map'), '{}');
    return join(at, 'main.jsbundle.map');
  };
  const mine = make('Qariah-aaaa', '/w/one/ios/Qariah.xcworkspace');
  make('Qariah-bbbb', '/w/two/ios/Qariah.xcworkspace');
  const find = workspace => findIosMap({workspace, derivedData: dir});
  assert.equal(find('/w/one/ios/Qariah.xcworkspace'), mine);
  assert.equal(find('/w/three/ios/Qariah.xcworkspace'), null);
});

test('uploadSymbols names the bundle as the events do, and removes its folder', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'm.map.gz'), gzipSync('{"debugId":"x"}'));
  const calls = [];
  let folder;
  uploadSymbols(
    {
      platform: 'ios',
      ...R,
      map: join(dir, 'm.map.gz'),
      archive: '/a.xcarchive',
    },
    {
      cli: 'cli',
      S,
      run: (cmd, args) => {
        calls.push(args);
        if (args[0] !== 'sourcemaps') return;
        const map = args.at(-1);
        folder = dirname(map);
        assert.ok(args.at(-2).endsWith('/main.jsbundle'));
        assert.equal(readFileSync(map, 'utf8'), '{"debugId":"x"}');
      },
    },
  );
  assert.deepEqual(
    calls.map(a => a[0]),
    ['sourcemaps', 'debug-files'],
  );
  assert.equal(calls[1].at(-1), '/a.xcarchive/dSYMs');
  assert.ok(!existsSync(folder));
});

test('after-build keeps the map, warns, and exits 0; upload with no token exits 1', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'm.map'), JSON.stringify({debugId: ID}));
  const keep = join(dir, 'new', 'k.android.map.gz');
  const env = {PATH: process.env.PATH, HOME: dir};
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [SCRIPT, ...args, `--release=${R.release}`, '--dist=6224'],
      {encoding: 'utf8', env},
    );
  const map = `--map=${join(dir, 'm.map')}`;
  const after = run('after-build', '--platform=android', map, `--keep=${keep}`);
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /WARNING: not checked .*SENTRY_READ_TOKEN/);
  assert.equal(mapDebugId(readMap(keep)), ID);
  const broken = run('after-build', '--platform=windows');
  assert.equal(broken.status, 0);
  assert.match(broken.stdout, /WARNING/);
  const up = run('upload', '--platform=android', map);
  assert.equal(up.status, 1);
  assert.match(up.stdout, /no SENTRY_AUTH_TOKEN/);
});

test('parseArgs refuses an unknown argument and an upload with no map', () => {
  assert.throws(() => parseArgs(['upload', '--platform=ios', '--nope=1']));
  assert.throws(() =>
    parseArgs(['upload', '--platform=ios', '--release=r', '--dist=1']),
  );
});
