// @ai Qariah (#1343)
import type {SkParagraphBuilder} from '@shopify/react-native-skia';
import {releaseParagraphBuilder} from '../skiaParagraphBuilder';

describe('releaseParagraphBuilder', () => {
  it('calls dispose() on a builder that has it (the patched native class)', () => {
    const dispose = jest.fn();
    const builder = {dispose} as unknown as SkParagraphBuilder;
    releaseParagraphBuilder(builder);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(dispose.mock.contexts[0]).toBe(builder);
  });

  it('does nothing on a builder without dispose() (an unpatched binary)', () => {
    const builder = {build: jest.fn()} as unknown as SkParagraphBuilder;
    expect(() => releaseParagraphBuilder(builder)).not.toThrow();
  });
});
