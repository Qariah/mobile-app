// @ai-generated
import {moderateScale} from '@/utils/scale';
import {glassPillOffset} from '../glassPillOffset';

describe('glassPillOffset (#2055)', () => {
  // The top of the toolbar buttons on a portrait iPhone (iOS 26 and 27).
  const TOOLBAR_TOP = 76;

  it.each([
    ['an iPhone with a home indicator', 34],
    ['an iPhone SE', 0],
  ])('clears the toolbar buttons on %s', (_name, inset) => {
    expect(inset + glassPillOffset(inset)).toBe(TOOLBAR_TOP + 2);
  });

  it('keeps the first place on an iPad and in phone landscape', () => {
    expect(glassPillOffset(20)).toBe(moderateScale(64));
    expect(glassPillOffset(21)).toBe(moderateScale(64));
  });
});
