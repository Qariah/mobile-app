// @ai-generated
// TECH_DEBT #221 (issue #910): no persisted store may pass a custom `merge`.
//
// The pre-hydration write replay (GitHub #457,
// services/storage/hydrationGuardedStorage.ts) writes
// `{...deferredState, ...storedState}`. That is zustand's DEFAULT merge, so
// the blob on disk matches what hydration puts in memory. A store with a
// custom `merge` (a deep merge, say) would write a blob that differs from its
// state in memory until the next ordinary write.
//
// The scan parses each source file and reports each `persist(` call whose
// options object names `merge`, or whose options are not an object literal
// that the scan can read.
//
// ALLOWED_CUSTOM_MERGE names the stores that may pass a custom `merge`, and
// the test that proves the replay is safe for each one. Owner answer `accept`
// on GitHub #1561 (2026-12-11) added the two per-language reading-aids stores
// of upstream sync e7495f2ed.
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import * as ts from 'typescript';

const ROOT = join(__dirname, '..', '..', '..');
const DIRS = ['store', 'services', 'components', 'hooks', 'app'];

/**
 * The stores whose custom `merge` the replay is proved safe for. Their merge
 * (store/readingAidsByLanguage `merge`) is zustand's shallow merge, stored
 * keys over current, except that the reading aids load from the entry of this
 * session's UI language. The replay writes the same top-level keys that
 * memory gets, stored wins, so no stored value is lost. Only that exact merge,
 * in the one persist() call of each file, is allowed (allowedCustomMerge).
 * services/storage/__tests__/persistCustomMergeReplay.test.ts proves it on
 * the real stores, and records the one gap: a reading aid set before
 * hydration, which the stored entry of this session's UI language lacks (no
 * entry, or a partial one), reaches the disk only at the next ordinary write.
 */
const ALLOWED_CUSTOM_MERGE: Record<string, string> = {
  'store/adhkarSettingsStore.ts':
    'services/storage/__tests__/persistCustomMergeReplay.test.ts',
  'store/mushafSettingsStore.ts':
    'services/storage/__tests__/persistCustomMergeReplay.test.ts',
};

/** The one merge the allowed stores may pass, as the scan prints it. */
const READING_AIDS_MERGE =
  '(persisted, current) => readingAids.merge(persisted, current)';

/**
 * True for the one persist() call of an allowed file that passes exactly the
 * reading-aids merge and does not spread its options. A second persist() in
 * that file, or another merge, still fails.
 */
function allowedCustomMerge(
  file: string,
  list: PersistSite[],
  site: PersistSite,
): boolean {
  return (
    file in ALLOWED_CUSTOM_MERGE &&
    list.length === 1 &&
    site.merge === READING_AIDS_MERGE &&
    !site.options?.includes('...')
  );
}

const MERGE_HELP =
  'A persist() call passes a custom `merge` (TECH_DEBT #221). The ' +
  'pre-hydration write replay in services/storage/hydrationGuardedStorage.ts ' +
  "reproduces zustand's DEFAULT merge only. Either teach the adapter about the " +
  'custom merge (pass it down, or move the replay above the JSON layer), or ' +
  'make that store opt out of the replay. Then update this test.';

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

interface PersistSite {
  line: number;
  /** The option names, or null when the options are not an object literal. */
  options: string[] | null;
  /** The source text of the `merge` option, or null when it has none. */
  merge: string | null;
}

function propertyName(prop: ts.ObjectLiteralElementLike): string {
  if (ts.isSpreadAssignment(prop)) return '...';
  const name = prop.name;
  if (!name) return '?';
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return '?';
}

function persistSites(text: string, path = 'x.ts'): PersistSite[] {
  if (!text.includes('persist(')) return [];
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const sites: PersistSite[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'persist'
    ) {
      const opts = node.arguments[1];
      const mergeProp =
        opts && ts.isObjectLiteralExpression(opts)
          ? opts.properties.find(p => propertyName(p) === 'merge')
          : undefined;
      sites.push({
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        options:
          opts && ts.isObjectLiteralExpression(opts)
            ? opts.properties.map(propertyName)
            : null,
        merge:
          mergeProp && ts.isPropertyAssignment(mergeProp)
            ? mergeProp.initializer.getText(source).replace(/\s+/g, ' ')
            : null,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
}

function badSite(site: PersistSite): string | null {
  if (site.options === null) return 'options are not an object literal';
  if (site.options.includes('merge')) return 'passes `merge`';
  if (site.options.includes('...')) return 'spreads its options';
  return null;
}

describe('persisted stores use the default merge (TECH_DEBT #221)', () => {
  const sites: Record<string, PersistSite[]> = {};
  for (const dir of DIRS) {
    for (const path of sourceFiles(join(ROOT, dir))) {
      const found = persistSites(readFileSync(path, 'utf8'), path);
      if (found.length) sites[relative(ROOT, path)] = found;
    }
  }

  it('finds the persisted stores', () => {
    // A scan that finds nothing proves nothing.
    expect(Object.keys(sites)).toEqual(
      expect.arrayContaining([
        'store/arabicOnlyStore.ts',
        'store/mushafSettingsStore.ts',
        'services/player/store/favoriteRecitersStore.ts',
      ]),
    );
  });

  it('no persist() call passes a custom merge', () => {
    const bad = Object.entries(sites).flatMap(([file, list]) =>
      list
        .map(site => ({site, why: badSite(site)}))
        .filter(({why}) => why !== null)
        .filter(({site}) => !allowedCustomMerge(file, list, site))
        .map(({site, why}) => `${file}:${site.line} ${why}`),
    );
    if (bad.length) throw new Error(`${MERGE_HELP}\n${bad.join('\n')}`);
  });

  // A stale entry would let a later custom merge in that file pass unseen.
  it('each allowed store still passes a custom merge, and its proof exists', () => {
    for (const [file, proof] of Object.entries(ALLOWED_CUSTOM_MERGE)) {
      const merges = (sites[file] ?? []).map(s => s.merge);
      expect({file, merges}).toEqual({file, merges: [READING_AIDS_MERGE]});
      expect(statSync(join(ROOT, proof)).isFile()).toBe(true);
    }
  });

  // This proves that the scan sees a custom merge.
  it('reports a persist() call with a merge option', () => {
    const [site] = persistSites(
      'const s = create()(persist(fn, {name: "a", merge: (a, b) => b}));',
    );
    expect(badSite(site)).toBe('passes `merge`');
    const [plain] = persistSites(
      'const s = create()(persist(fn, {name: "a", version: 1}));',
    );
    expect(badSite(plain)).toBeNull();
    // An allowed file with another merge, or a second persist(), still fails.
    const [deep] = persistSites(
      'persist(fn, {name: "a", merge: (a, b) => deepMerge(a, b)});',
    );
    expect(
      allowedCustomMerge('store/mushafSettingsStore.ts', [deep], deep),
    ).toBe(false);
    const two = persistSites(
      `persist(fn, {name: "a", merge: ${READING_AIDS_MERGE}});` +
        `persist(fn, {name: "b", merge: ${READING_AIDS_MERGE}});`,
    );
    expect(
      allowedCustomMerge('store/mushafSettingsStore.ts', two, two[0]),
    ).toBe(false);
    expect(
      allowedCustomMerge('store/mushafSettingsStore.ts', [two[0]], two[0]),
    ).toBe(true);
  });
});
