// @ai Qariah: react-native.config.js keeps onnxruntime-react-native out of the
// native builds. Importing that package calls its native module, so an import
// at load time crashes every screen that loads it (Mushaf loads the recitation
// service). These tests fail when such an import comes back, for example from
// an upstream sync.
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SKIP_DIRS = new Set([
  'node_modules',
  'ios',
  'android',
  '.git',
  '.claude',
  '.expo',
  '__tests__',
  '__mocks__',
  'dist',
  'build',
]);
const SOURCE = /\.(ts|tsx|js|jsx)$/;
// A value import or re-export at the top of a file. `import type` is fine,
// and so is a require() inside a function.
const EAGER_IMPORT =
  /^\s*(import|export)\s+(?!type\b)[^;]*?from\s+['"]onnxruntime-react-native['"]/m;
const BARE_IMPORT = /^\s*import\s+['"]onnxruntime-react-native['"]/m;
// Files that import it at the top, but that no file imports at load time:
// each is only require()d inside a function, once the engine starts (Qariah
// never starts it). The last test below checks that this stays so.
// (upstream sync 2026-12-11: the Tilawa 2.1 engine)
const LAZY_ONLY: Record<string, RegExp> = {
  'services/recitation/v1/engine.ts':
    /^\s*(import|export)\s+(?!type\b)[^;]*?from\s+['"][^'"]*v1\/engine['"]/m,
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        sourceFiles(path.join(dir, entry.name), out);
      }
    } else if (SOURCE.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

describe('onnxruntime-react-native without its native module', () => {
  it('is not linked into either native build', () => {
    const config = require(path.join(ROOT, 'react-native.config.js'));
    expect(config.dependencies['onnxruntime-react-native'].platforms).toEqual({
      ios: null,
      android: null,
    });
  });

  it('has no source file that imports it at load time', () => {
    const files = sourceFiles(ROOT);
    expect(files.length).toBeGreaterThan(100);
    const eager = files
      .filter(file => {
        const text = fs.readFileSync(file, 'utf8');
        return EAGER_IMPORT.test(text) || BARE_IMPORT.test(text);
      })
      .map(file => path.relative(ROOT, file))
      .filter(file => !(file in LAZY_ONLY));
    expect(eager).toEqual([]);
  });

  it('loads each lazy-only file with require() inside a function only', () => {
    const files = sourceFiles(ROOT).map(file => ({
      rel: path.relative(ROOT, file),
      text: fs.readFileSync(file, 'utf8'),
    }));
    for (const [lazy, staticImport] of Object.entries(LAZY_ONLY)) {
      const importers = files
        .filter(f => f.rel !== lazy && staticImport.test(f.text))
        .map(f => f.rel);
      expect({lazy, importers}).toEqual({lazy, importers: []});
    }
  });

  it('lets the recitation engine module load', () => {
    jest.isolateModules(() => {
      jest.doMock('onnxruntime-react-native', () => {
        throw new Error('Onnxruntime native module is not linked');
      });
      // @tilawa/core ships ESM-only exports that Jest cannot resolve.
      jest.doMock(
        '@tilawa/core',
        () => ({
          createZipformerSession: jest.fn(),
          DEFAULT_STRUCTURAL: {ayahOrder: true, similarVerse: true},
          costTable: jest.fn(),
        }),
        {virtual: true},
      );
      expect(() =>
        require('@/services/recitation/recitationEngine'),
      ).not.toThrow();
    });
  });
});
