import {readFileSync} from 'fs';
import {join} from 'path';
import {Platform} from 'react-native';
import {surahGlyphBox} from '@/utils/surahGlyphBox';
import {surahGlyphMap} from '@/utils/surahGlyphMap';

/** The metrics of the bundled font, in em. */
function readFont() {
  const font = readFileSync(
    join(__dirname, '../../assets/fonts/surah_names.ttf'),
  );
  const tables: Record<string, number> = {};
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const record = 12 + 16 * i;
    tables[font.toString('latin1', record, record + 4)] = font.readUInt32BE(
      record + 8,
    );
  }
  const unitsPerEm = font.readUInt16BE(tables.head + 18);
  const longOffsets = font.readInt16BE(tables.head + 50) === 1;

  const glyphIds = new Map<number, number>();
  for (let i = 0; i < font.readUInt16BE(tables.cmap + 2); i++) {
    const sub = tables.cmap + font.readUInt32BE(tables.cmap + 8 + 8 * i);
    if (font.readUInt16BE(sub) !== 4) continue;
    const segX2 = font.readUInt16BE(sub + 6);
    for (let s = 0; s < segX2; s += 2) {
      const end = font.readUInt16BE(sub + 14 + s);
      const start = font.readUInt16BE(sub + 16 + segX2 + s);
      const delta = font.readUInt16BE(sub + 16 + 2 * segX2 + s);
      const rangeAt = sub + 16 + 3 * segX2 + s;
      const range = font.readUInt16BE(rangeAt);
      for (let code = start; code <= end && code !== 0xffff; code++) {
        glyphIds.set(
          code,
          range === 0
            ? (code + delta) & 0xffff
            : font.readUInt16BE(rangeAt + range + 2 * (code - start)),
        );
      }
    }
  }

  const bounds = (char: string) => {
    const id = glyphIds.get(char.charCodeAt(0));
    if (!id) throw new Error('The font has no glyph for this surah');
    const offset = longOffsets
      ? font.readUInt32BE(tables.loca + 4 * id)
      : 2 * font.readUInt16BE(tables.loca + 2 * id);
    const glyph = tables.glyf + offset;
    return {
      top: font.readInt16BE(glyph + 8) / unitsPerEm,
      bottom: font.readInt16BE(glyph + 4) / unitsPerEm,
    };
  };
  return {
    ascent: font.readInt16BE(tables.hhea + 4) / unitsPerEm,
    descent: -font.readInt16BE(tables.hhea + 6) / unitsPerEm,
    fontTop: font.readInt16BE(tables.head + 42) / unitsPerEm,
    bounds,
  };
}

describe('surahGlyphBox', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });

  const font = readFont();
  const surahs = Array.from({length: 114}, (_, i) => i + 1);

  it('holds all 114 names on iOS, which the declared ascent does not', () => {
    Platform.OS = 'ios';
    const halfLeading =
      ((surahGlyphBox(1).lineHeight ?? 0) - (font.ascent + font.descent)) / 2;
    const glyphs = surahs.map(id => font.bounds(surahGlyphMap[id]));

    expect(glyphs.some(g => g.top > font.ascent)).toBe(true);
    expect(
      surahs.filter(
        (_, i) =>
          glyphs[i].top > font.ascent + halfLeading ||
          -glyphs[i].bottom > font.descent + halfLeading,
      ),
    ).toEqual([]);
  });

  it('keeps the space that the glyph takes in the layout on iOS', () => {
    Platform.OS = 'ios';
    const box = surahGlyphBox(20, {marginTop: 3, marginBottom: 2});
    const total =
      Number(box.lineHeight) + Number(box.marginTop) + Number(box.marginBottom);
    expect(total).toBeCloseTo(20 * (font.ascent + font.descent) + 3 + 2);
  });

  it('leaves Android alone: its line box already holds the tallest name', () => {
    Platform.OS = 'android';
    expect(surahGlyphBox(20, {marginBottom: 2})).toEqual({
      marginTop: 0,
      marginBottom: 2,
    });
    const tallest = Math.max(
      ...surahs.map(id => font.bounds(surahGlyphMap[id]).top),
    );
    expect(font.fontTop).toBeGreaterThanOrEqual(tallest);
  });
});
