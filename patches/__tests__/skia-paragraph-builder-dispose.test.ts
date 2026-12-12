// @ai
// DO NOT DROP — guards patches/@shopify+react-native-skia+2.14.0.patch (issue
// #1343, STB-05 on the Pixel 3).
//
// The defect: React Native Skia 2.14.0 declares `dispose()` on
// `SkParagraphBuilder` (through `SkJSIInstance`), but the native class
// `JsiSkParagraphBuilder` does not install it. Each builder owns a
// FontCollection with a ParagraphCache that keeps a copy of the shaped
// paragraph, and the builder reports only 256 bytes to Hermes, so the memory
// stays until a rare GC. The Mushaf reader makes two or more builders for each
// line (`components/mushaf/skia/SkiaLine.tsx`); on Android 12 the native heap
// grew about 0.7 MB for each new page.
//
// The patch installs `dispose()`, which frees the builder and its
// FontCollection, and makes each later call throw "Attempted to access a
// disposed object." The test reads the native source that the iOS and
// Android builds compile (both build the Skia JSI layer from node_modules).
import {readFileSync} from 'fs';
import {dirname, join} from 'path';

const HEADER = join(
  dirname(require.resolve('@shopify/react-native-skia/package.json')),
  'cpp',
  'api',
  'JsiSkParagraphBuilder.h',
);

describe('Skia ParagraphBuilder.dispose (issue #1343)', () => {
  const source = readFileSync(HEADER, 'utf8');

  it('installs dispose() on the native ParagraphBuilder', () => {
    if (!/installMethod\(\s*runtime,\s*prototype,\s*"dispose"/.test(source)) {
      throw new Error(
        'JsiSkParagraphBuilder has no native dispose(). Run `npx patch-package`: ' +
          'patches/@shopify+react-native-skia+2.14.0.patch is not applied, or a ' +
          'Skia upgrade dropped it (check that the new version installs dispose).',
      );
    }
  });

  it('frees the builder and the FontCollection in dispose()', () => {
    const body = source.match(/void dispose\(\)\s*\{([^}]*)\}/);
    expect(body?.[1]).toMatch(/_builder\.reset\(\)/);
    expect(body?.[1]).toMatch(/_fontCollection\.reset\(\)/);
  });

  it('guards every builder use after dispose()', () => {
    expect(source).not.toMatch(/_builder->/);
  });
});
