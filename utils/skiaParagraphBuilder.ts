// @ai-start Qariah (#1343)
import type {SkParagraphBuilder} from '@shopify/react-native-skia';

/**
 * Frees a paragraph builder after its last `build()`.
 *
 * Each `Skia.ParagraphBuilder.Make` call makes its own FontCollection. The
 * FontCollection keeps a ParagraphCache, and that cache keeps a copy of each
 * shaped paragraph. A builder reports only 256 bytes to Hermes, so Hermes
 * frees it only at a rare GC. Until then the copy stays in the native heap.
 * On Android 12 (scudo) the heap keeps the pages that it grew into, so the
 * Mushaf reader grew about 0.7 MB of PSS for each new page (STB-05, #1343).
 *
 * React Native Skia 2.14.0 declares `dispose()` on the builder type, but the
 * native class does not install it. `patches/@shopify+react-native-skia+2.14.0.patch`
 * adds it. A binary without the patch (or a test mock) has no `dispose`, so
 * this call checks first and then leaves the builder to the GC, as before.
 *
 * A built `SkParagraph` keeps its own reference to the FontCollection, so the
 * paragraph stays valid after this call.
 */
export function releaseParagraphBuilder(builder: SkParagraphBuilder): void {
  const {dispose} = builder as Partial<Pick<SkParagraphBuilder, 'dispose'>>;
  if (typeof dispose === 'function') {
    dispose.call(builder);
  }
}
// @ai-end
