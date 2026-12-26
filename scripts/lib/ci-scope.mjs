// @ai
//
// scripts/lib/ci-scope.mjs: the pure rules of scripts/ci-scope.mjs (work order #1676, the
// owner reply "ci all" on the #1649 options page).
//
// A pull request runs Jest and tsc (since #1843, two steps of the qariah-checks.yml job) only
// when it changes a file that Jest or tsc reads, or a file that such a file names. Each
// changed file falls in one zone:
//
//   docs     planning/, *.md, docs/**/*.html. The workflows already ignore these (paths-ignore).
//   outside  .claude/ (not .ts/.tsx), and in .github/, docs/, .maestro/ and scripts/ every file
//            that is not .js, .jsx, .ts or .tsx: .mjs, .cjs, .sh, .py, .json, .yml and others.
//            Qariah checks still runs on them (script tests, guard tests, the duplicate-key
//            parse of every .js/.cjs/.mjs file, the Qariah-owned ESLint).
//   app      everything else, and the files in ALWAYS_APP.
//
// An outside file still counts when a reader names it (its base name, or its stem in an import
// without an extension), directly or through links. A reader is an app file that runs or
// configures code: a .js/.jsx/.ts/.tsx/.cjs/.mjs file, package.json, tsconfig*.json or app.json.
// A link is an outside code file (.mjs, .cjs, .js, .jsx, .sh, .py) that may run or import the
// file. A data file, a workflow or a doc that names a file does not run it, so the search does
// not follow it, and a whole-line comment names nothing. The CLI reads each reader and link
// once into a name index (indexNames). The search stops at MAX_DEPTH levels or MAX_FILES
// files, and then the jobs run.

export const ALWAYS_APP = new Set([
  // A change of these files must run the jobs that they define or decide.
  '.github/workflows/test.yml',
  '.github/workflows/lint.yml',
  // qariah-checks.yml runs the Jest and TypeScript steps on a pull request, through
  // ci-local.mjs (#1843).
  '.github/workflows/qariah-checks.yml',
  'scripts/ci-local.mjs',
  'scripts/ci-scope.mjs',
  'scripts/lib/ci-scope.mjs',
]);

export const MAX_DEPTH = 100;
export const MAX_FILES = 5000;

const TS = /\.(ts|tsx)$/; // .d.ts too
const SOURCE = /\.(js|jsx|ts|tsx)$/;
const JS_LIKE = /\.(js|jsx|cjs)$/; // CommonJS and JSX: an import may leave out the extension

/** Pure: the zone of a repository path. */
export function zone(path) {
  if (ALWAYS_APP.has(path)) return 'app';
  if (/\.md$/i.test(path) || path.startsWith('planning/')) return 'docs';
  if (path.startsWith('docs/') && path.endsWith('.html')) return 'docs';
  if (path.startsWith('.claude/')) return TS.test(path) ? 'app' : 'outside';
  // tsc (allowJs, include **/*.ts and scripts/**/*) and the Jest tests that walk the tree
  // (recitationNativeModuleAbsent: every .js/.jsx/.ts/.tsx outside the dot folders) read these.
  if (SOURCE.test(path)) return 'app';
  if (
    path.startsWith('.github/') ||
    path.startsWith('docs/') ||
    path.startsWith('.maestro/') ||
    path.startsWith('scripts/')
  )
    return 'outside';
  return 'app';
}

const CODE = /\.(js|jsx|ts|tsx|cjs|mjs)$/;
const LINK = /\.(js|jsx|cjs|mjs|sh|bash|py)$/;
const CONFIG = /(^|\/)(package\.json|tsconfig[^/]*\.json|app\.json)$/;

/** The git pathspecs of the files that can be a reader or a link. */
export const SEARCH_PATHS = [
  '*.js',
  '*.jsx',
  '*.ts',
  '*.tsx',
  '*.cjs',
  '*.mjs',
  '*.sh',
  '*.bash',
  '*.py',
  'package.json',
  '*/package.json',
  'tsconfig*.json',
  'app.json',
];

/** Pure: the role of a file that names a changed file: reader, link or none. */
export function role(path) {
  if (ALWAYS_APP.has(path)) return 'none'; // the workflows and this check do not run app code
  const z = zone(path);
  if (z === 'app')
    return CODE.test(path) || CONFIG.test(path) ? 'reader' : 'none';
  if (z === 'outside') return LINK.test(path) ? 'link' : 'none';
  return 'none';
}

/**
 * Pure: the index keys that name `path`: its base name, and for a file that an import may
 * name without its extension, the quoted stem (`q:name`), or the quoted folder of an index file.
 */
export function nameKeys(path) {
  const parts = path.split('/');
  const base = parts[parts.length - 1];
  const keys = [base];
  if (JS_LIKE.test(base)) {
    const stem = base.replace(JS_LIKE, '');
    keys.push(`q:${stem}`);
    if (stem === 'index' && parts.length > 1)
      keys.push(`q:${parts[parts.length - 2]}`);
  }
  return keys;
}

const BASE_TOKEN = /[.\w@+-][\w.@+-]*\.[A-Za-z0-9]+/g;
const QUOTED_TOKEN = /[/'"]([\w.@+-]+)['"]/g;

/** Pure: the index keys on one line: each file-like name, and each quoted name (`q:name`). */
export function nameTokens(line) {
  const out = new Set();
  for (const m of line.matchAll(BASE_TOKEN)) out.add(m[0]);
  for (const m of line.matchAll(QUOTED_TOKEN)) out.add(`q:${m[1]}`);
  return out;
}

/**
 * Pure: the name index of the readers and links: key → the files that name it on a line that
 * is not a whole-line comment.
 * @param {Iterable<{path: string, text: string}>} files
 */
export function indexNames(files) {
  const index = new Map();
  for (const {path, text} of files) {
    if (role(path) === 'none') continue;
    for (const line of text.split('\n')) {
      if (isCommentLine(path, line)) continue;
      for (const key of nameTokens(line)) {
        if (!index.has(key)) index.set(key, new Set());
        index.get(key).add(path);
      }
    }
  }
  return index;
}

/** Pure: the refs function of decide() over a name index. */
export const refsFrom = index => frontier =>
  new Map(
    frontier.map(f => {
      const by = new Set();
      for (const k of nameKeys(f))
        for (const p of index.get(k) || []) if (p !== f) by.add(p);
      return [f, [...by].sort()];
    }),
  );

/**
 * Pure: true when a line is a whole-line comment, which runs nothing: `//`, `/*` or `*` in a
 * JavaScript or TypeScript file, `#` in a shell or Python file. A comment after code on the
 * same line still counts as a name, so the rule can only skip a real reference that sits on a
 * comment line.
 */
export function isCommentLine(path, text) {
  const t = text.trimStart();
  if (CODE.test(path))
    return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*');
  if (/\.(sh|bash|py)$/.test(path)) return t.startsWith('#');
  return false;
}

/**
 * Pure: run the jobs or not.
 * @param {string[]} changed the changed paths (renames as a delete and an add)
 * @param {(frontier: string[]) => Map<string, string[]>} refs the files that name each file
 * @returns {{run: boolean, reason: string}}
 */
export function decide(changed, refs) {
  const files = [...new Set(changed.filter(Boolean))];
  if (files.length === 0)
    return {
      run: true,
      reason: 'no changed file was found; the jobs run to be safe',
    };
  const app = files.filter(f => zone(f) === 'app');
  if (app.length)
    return {
      run: true,
      reason: `${app[0]} is a file that Jest or tsc reads${
        app.length > 1 ? ` (${app.length - 1} more)` : ''
      }`,
    };
  const outside = files.filter(f => zone(f) === 'outside');
  if (outside.length === 0)
    return {run: false, reason: 'the pull request changes docs only'};

  const via = new Map(outside.map(f => [f, null])); // file → the file that it names
  const chain = f => {
    const names = [];
    for (let x = f; x !== null; x = via.get(x)) names.push(x);
    return names.reverse().join(' ← ');
  };
  let frontier = outside;
  for (let depth = 0; frontier.length; depth += 1) {
    if (depth >= MAX_DEPTH || via.size > MAX_FILES)
      return {
        run: true,
        reason: `the name search passed ${MAX_DEPTH} levels or ${MAX_FILES} files; the jobs run to be safe`,
      };
    const found = refs(frontier);
    const next = [];
    for (const f of frontier)
      for (const r of found.get(f) || []) {
        if (via.has(r)) continue;
        const kind = role(r);
        if (kind === 'none') continue;
        via.set(r, f);
        if (kind === 'reader')
          return {
            run: true,
            reason: `${chain(
              r,
            )}: each file names the one before it, and Jest or tsc reads the last`,
          };
        next.push(r);
      }
    frontier = next;
  }
  return {
    run: false,
    reason: `no file that Jest or tsc reads names the ${outside.length} changed file(s), directly or through other files`,
  };
}
