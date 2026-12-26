#!/usr/bin/env node
// @ai
//
// scripts/__tests__/ci-scope.test.mjs
// Run:  node --test scripts/__tests__/ci-scope.test.mjs

import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  ALWAYS_APP,
  decide,
  indexNames,
  isCommentLine,
  nameKeys,
  nameTokens,
  refsFrom,
  role,
  zone,
} from '../lib/ci-scope.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

const refsOf = files => refsFrom(indexNames(files));

describe('ci-scope zone', () => {
  it('puts docs, outside and app files in their zones', () => {
    assert.equal(zone('planning/plan.md'), 'docs');
    assert.equal(zone('.claude/skills/x/SKILL.md'), 'docs');
    assert.equal(zone('docs/operations/system-map.html'), 'docs');
    assert.equal(zone('.claude/hooks/test-guards.sh'), 'outside');
    assert.equal(zone('.claude/hooks/qariah-run-limits.cjs'), 'outside');
    assert.equal(zone('.github/workflows/pr-contract.yml'), 'outside');
    assert.equal(zone('docs/operations/auto-sprint-policy.json'), 'outside');
    assert.equal(zone('.maestro/flows/smoke/01.yaml'), 'outside');
    assert.equal(zone('scripts/owner-queue.mjs'), 'outside');
    assert.equal(zone('scripts/lib/env.sh'), 'outside');
    assert.equal(zone('scripts/__tests__/train.test.mjs'), 'outside');
    assert.equal(zone('components/Icons.tsx'), 'app');
    assert.equal(zone('package.json'), 'app');
    assert.equal(zone('patches/expo-audio+1.0.0.patch'), 'app');
  });

  it('counts every .js/.jsx/.ts/.tsx file outside .claude as app (tsc allowJs, tree walks)', () => {
    assert.equal(zone('scripts/generate-version.js'), 'app');
    assert.equal(zone('scripts/add-new-reciters.ts'), 'app');
    assert.equal(zone('scripts/__tests__/verify-version-sync.test.js'), 'app');
    assert.equal(zone('docs/operations/page.js'), 'app');
    assert.equal(zone('.claude/hooks/x.ts'), 'app');
    assert.equal(zone('.claude/hooks/x.js'), 'outside');
  });

  it('always runs for the workflows that it decides and for its own code', () => {
    for (const p of ALWAYS_APP) assert.equal(zone(p), 'app', p);
  });
});

describe('ci-scope role', () => {
  it('makes app code and root config readers, outside code links, and the rest nothing', () => {
    assert.equal(role('services/x.ts'), 'reader');
    assert.equal(role('app.config.js'), 'reader');
    assert.equal(role('package.json'), 'reader');
    assert.equal(role('packages/bayaan-audio/package.json'), 'reader');
    assert.equal(role('tsconfig.json'), 'reader');
    assert.equal(role('assets/data/catalog.json'), 'none');
    assert.equal(role('scripts/run-end.sh'), 'link');
    assert.equal(role('scripts/lib/train.mjs'), 'link');
    assert.equal(role('.claude/hooks/qariah-run-limits.cjs'), 'link');
    assert.equal(role('.github/workflows/qariah-checks.yml'), 'none');
    assert.equal(role('docs/operations/lessons.ndjson'), 'none');
    assert.equal(role('.github/workflows/test.yml'), 'none');
    assert.equal(role('scripts/ci-scope.mjs'), 'none');
  });
});

describe('ci-scope names', () => {
  it('keys a file by its base name, and a CommonJS file also by its quoted stem', () => {
    assert.deepEqual(nameKeys('scripts/lib/train.mjs'), ['train.mjs']);
    assert.deepEqual(nameKeys('scripts/x.cjs'), ['x.cjs', 'q:x']);
    assert.deepEqual(nameKeys('scripts/tool/index.cjs'), [
      'index.cjs',
      'q:index',
      'q:tool',
    ]);
  });

  it('finds file names and quoted names on a line', () => {
    const t = nameTokens(
      `const s = path.join(ROOT, 'scripts', 'rewayah', 'gen-manifest.mjs'); require('./x');`,
    );
    assert.ok(t.has('gen-manifest.mjs'));
    assert.ok(t.has('q:x'));
    assert.ok(nameTokens('bash scripts/lib/env.sh').has('env.sh'));
    assert.ok(nameTokens("cp '.eslintrc.cjs' a").has('.eslintrc.cjs'));
    // A longer name is one token: generate-version.js does not name version.js.
    assert.ok(
      !nameTokens("require('./generate-version.js')").has('version.js'),
    );
  });

  it('skips whole-line comments only', () => {
    assert.equal(isCommentLine('a.ts', '  // see scripts/x.mjs'), true);
    assert.equal(isCommentLine('a.ts', ' * scripts/x.mjs'), true);
    assert.equal(isCommentLine('a.ts', "run('x.mjs'); // why"), false);
    assert.equal(isCommentLine('a.sh', '# calls x.mjs'), true);
    assert.equal(isCommentLine('a.sh', 'node x.mjs # why'), false);
    assert.equal(isCommentLine('package.json', '"x": "x.mjs"'), false);
  });
});

describe('ci-scope decide', () => {
  const tree = [
    {
      path: 'services/judge.test.ts',
      text: "import j from '../scripts/judge.mjs';",
    },
    {path: 'scripts/judge.mjs', text: "import c from './ctc.mjs';"},
    {path: 'scripts/ctc.mjs', text: 'export default 1;'},
    {path: 'scripts/lonely.mjs', text: "import './loop-b.mjs';"},
    {path: 'scripts/loop-b.mjs', text: "import './lonely.mjs';"},
    {
      path: 'app.config.js',
      text: '// built by scripts/build.sh\nmodule.exports = {};',
    },
    {path: 'scripts/build.sh', text: 'node scripts/lonely.mjs'},
    {
      path: '.github/workflows/qariah-checks.yml',
      text: 'run: bash scripts/lonely.mjs',
    },
  ];
  const refs = refsOf(tree);

  it('runs when an app file changes', () => {
    const v = decide(['scripts/lonely.mjs', 'components/A.tsx'], refs);
    assert.equal(v.run, true);
    assert.match(v.reason, /components\/A\.tsx/);
  });

  it('skips a docs-only change', () => {
    assert.deepEqual(decide(['planning/a.md', 'docs/x.html'], refs), {
      run: false,
      reason: 'the pull request changes docs only',
    });
  });

  it('runs when a reader names the file through links, and names the chain', () => {
    const v = decide(['scripts/ctc.mjs'], refs);
    assert.equal(v.run, true);
    assert.match(
      v.reason,
      /scripts\/ctc\.mjs ← scripts\/judge\.mjs ← services\/judge\.test\.ts/,
    );
  });

  it('skips when only links, workflows and comments name the file (a cycle ends)', () => {
    const v = decide(['scripts/lonely.mjs', '.claude/routines/x.md'], refs);
    assert.equal(v.run, false);
  });

  it('runs when nothing changed or the search is too deep', () => {
    assert.equal(decide([], refs).run, true);
    const chain = Array.from({length: 120}, (_, i) => ({
      path: `scripts/c${i}.mjs`,
      text: `import './c${i - 1}.mjs';`,
    }));
    const v = decide(['scripts/c0.mjs'], refsOf(chain));
    assert.equal(v.run, true);
    assert.match(v.reason, /to be safe/);
  });
});

describe('ci-scope CLI', () => {
  const run = args =>
    execFileSync(
      process.execPath,
      [join(REPO, 'scripts/ci-scope.mjs'), ...args],
      {
        encoding: 'utf8',
        env: {...process.env, GITHUB_OUTPUT: out},
      },
    );
  const dir = mkdtempSync(join(tmpdir(), 'ci-scope-'));
  const out = join(dir, 'output');

  it('writes run=false for a pipeline-only change and run=true for app code', () => {
    try {
      const a = run([
        '--files=.claude/routines/qariah-weekly-retro.md,scripts/lib/actions-minutes.mjs',
      ]);
      assert.match(a, /ci-scope: run=false/);
      assert.match(a, /::notice title=Jest and tsc skipped::/);
      const b = run(['--files=scripts/generate-version.js']);
      assert.match(b, /ci-scope: run=true/);
      assert.deepEqual(readFileSync(out, 'utf8').trim().split('\n'), [
        'run=false',
        'run=true',
      ]);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('writes run=true when git cannot give the diff', () => {
    const d = mkdtempSync(join(tmpdir(), 'ci-scope-'));
    try {
      const o = execFileSync(
        process.execPath,
        [join(REPO, 'scripts/ci-scope.mjs'), '--base=no-such-rev-1676'],
        {
          encoding: 'utf8',
          env: {...process.env, GITHUB_OUTPUT: join(d, 'o')},
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      assert.match(o, /ci-scope: run=true \(the check failed/);
      assert.equal(readFileSync(join(d, 'o'), 'utf8'), 'run=true\n');
    } finally {
      rmSync(d, {recursive: true, force: true});
    }
  });
});
