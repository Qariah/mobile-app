// @ai
// TECH_DEBT #265 — List + Horizontal mode in landscape showed an empty grey page.
//
// The pager in main.tsx lays out its items `metrics.screenWidth` apart
// (`getItemLayout`), and `metrics` follows the rotation. ReadingPageView sized
// itself from SCREEN_WIDTH / SCREEN_HEIGHT, the window at module load (the
// portrait window). In landscape each page stayed portrait-sized while the
// list placed it one landscape width along, so the screen showed the grey
// list background. The page took its size from `metrics`; since the 2026-11
// upstream sync it takes upstream's `pageSize` (the pager item, main.tsx's
// `readingPageSize`), and centres its text in a reading column no wider than
// READING_COLUMN_MAX_WIDTH. Qariah keeps the text out of the side insets
// (the cutouts, a side navigation bar): the column is centred in the safe
// span, read from the safe area.
//
// The children and the stores are stubs: this suite checks the page size and
// the content width only. The Hafs and verse-unit suites cover the rows.

import {readFileSync} from 'fs';
import {join} from 'path';
import React from 'react';
import {StyleSheet} from 'react-native';
import {render} from '@testing-library/react-native';

const mockDividerWidths: number[] = [];

jest.mock('@/components/player/v2/PlayerContent/QuranView/VerseItem', () => ({
  VerseItem: () => null,
}));
jest.mock(
  '@/components/player/v2/PlayerContent/QuranView/BasmalaHeader',
  () => ({__esModule: true, default: () => null}),
);
jest.mock(
  '@/components/player/v2/PlayerContent/QuranView/SurahDivider',
  () => ({
    __esModule: true,
    default: (props: {width: number}) => {
      mockDividerWidths.push(props.width);
      return null;
    },
  }),
);
jest.mock('@/components/mushaf/PageEdgeDecoration', () => ({
  __esModule: true,
  default: () => null,
  EDGE_BORDER_RADIUS: 40,
  EDGE_HORIZONTAL_INSET: 4,
}));
jest.mock('react-native-size-matters', () => ({
  moderateScale: (value: number) => value,
}));
// Pass D: ReadingPageView takes moderateScale from upstream's utils/scale.
jest.mock('@/utils/scale', () => ({
  moderateScale: (value: number) => value,
}));
const mockInsets = {top: 0, bottom: 0, left: 0, right: 0};
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockInsets,
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({theme: {isDarkMode: false}, isDarkMode: false}),
}));
jest.mock('@/hooks/useMushafFontMgr', () => ({useMushafFontMgr: () => null}));
jest.mock('@/services/mushaf/MushafPreloadService', () => ({
  mushafPreloadService: {initialized: false},
}));
jest.mock('@/services/mushaf/DigitalKhattDataService', () => ({
  digitalKhattDataService: {initialized: false},
}));
jest.mock('@/services/mushaf/ThemeDataService', () => ({
  themeDataService: {getThemeForVerse: () => undefined},
}));
jest.mock('@/services/mushaf/MushafVerseMapService', () => ({
  shownVerseUnitsOf: () => [],
}));
jest.mock('@/utils/translationLookup', () => ({
  ...jest.requireActual('@/utils/translationLookup'),
  getTranslationName: () => 'Translation',
}));
// One surah header, so the content width shows in the divider's width.
jest.mock('@/utils/mushafPageVerses', () => ({
  getReadingPageItems: () => [
    {type: 'surah_header', surahNumber: 2, showBismillah: true},
  ],
}));
jest.mock('@/store/mushafSettingsStore', () => {
  const settings = {
    showTranslation: false,
    showTransliteration: false,
    showTajweed: false,
    showWBW: false,
    wbwShowTranslation: false,
    wbwShowTransliteration: false,
    arabicFontSize: 24,
    arabicTextWeight: 'normal',
    showAllahNameHighlight: false,
    allahNameHighlightColor: 'default',
    translationFontSize: 14,
    transliterationFontSize: 14,
    mushafRenderer: 'dk_v1',
    showThemes: false,
    selectedTranslationId: 1,
    rewayah: 'hafs',
  };
  return {
    useMushafSettingsStore: (selector: (s: typeof settings) => unknown) =>
      selector(settings),
    getDkFontFamily: () => 'DK',
  };
});
jest.mock('@/store/mushafPlayerStore', () => ({
  useMushafPlayerStore: (selector: (s: object) => unknown) =>
    selector({currentVerseKey: null, playbackState: 'idle'}),
  usePlaybackVerseKeys: () => [],
  usePlaybackBasmalaSurah: () => null, // Pass D: upstream's basmala intro
}));
jest.mock('@/store/tajweedStore', () => ({
  useTajweedStore: (selector: (s: object) => unknown) =>
    selector({indexedTajweedData: null}),
}));
jest.mock('@/store/verseAnnotationsStore', () => ({
  useVerseAnnotationsStore: (selector: (s: object) => unknown) =>
    selector({loadAnnotationsForSurah: () => undefined}),
}));
jest.mock('@/hooks/useRewayahVerseUnits', () => ({
  useRewayahVerseUnits: () => ({units: null, status: 'ready'}),
}));
jest.mock('@/components/mushaf/skia/playbackBand', () => ({
  usePlaybackBand: () => null,
}));
jest.mock('@/components/mushaf/skia/verseHighlightLayers', () => ({
  playbackBandUnitKeys: () => [],
}));
jest.mock('@/components/mushaf/reading/VerseUnitsPending', () => ({
  VerseUnitsPending: () => null,
}));

import ReadingPageView from '../ReadingPageView';
import {
  PAGE_PADDING_HORIZONTAL,
  READING_COLUMN_MAX_WIDTH,
  readingColumnPadding,
} from '../../constants';

// iPhone 17 Pro, as in readerListKey.test.ts.
const PORTRAIT = {width: 402, height: 874};
const LANDSCAPE = {width: 874, height: 402};
// A small Android phone in landscape (Galaxy A10s class), the 3-button
// navigation bar on the left: the centred column alone reaches under it.
const SMALL_LANDSCAPE = {width: 760, height: 360};
const NAV_BAR = 48;
const PAD = PAGE_PADDING_HORIZONTAL + 8;
// The book card: the column, its padding (12) and the edge insets (4).
const BOOK_SHEET = READING_COLUMN_MAX_WIDTH + (12 + 4) * 2;

beforeEach(() => {
  Object.assign(mockInsets, {top: 0, bottom: 0, left: 0, right: 0});
});

function renderPage(
  pageSize: {width: number; height: number},
  isBookLayout = false,
) {
  mockDividerWidths.length = 0;
  const screen = render(
    <ReadingPageView
      pageNumber={2}
      textColor="#111111"
      surahLabel="Al-Baqarah"
      juzLabel="Juz 1"
      pageLabel="2"
      labelColor="#666666"
      borderColor="#cccccc"
      cardColor="#ffffff"
      bgColor="#eeeeee"
      isBookLayout={isBookLayout}
      pageSize={pageSize}
    />,
  );
  const root = screen.toJSON();
  if (!root || Array.isArray(root)) {
    throw new Error('expected one root view');
  }
  lastScreen = screen;
  return StyleSheet.flatten(root.props.style);
}

let lastScreen: ReturnType<typeof render> | null = null;

/** The list layout's scroll content padding: where the text starts. */
function listPadding(): {left: number; right: number} {
  const scroll = lastScreen!.UNSAFE_root.find(
    n => n.props.contentContainerStyle !== undefined,
  );
  const style = StyleSheet.flatten(scroll.props.contentContainerStyle);
  return {
    left: style.paddingLeft as number,
    right: style.paddingRight as number,
  };
}

/** The book layout's card sheet (centred, `width` set). */
function bookSheet() {
  const sheet = lastScreen!.UNSAFE_root.find(n => {
    const style = StyleSheet.flatten(n.props.style);
    return (n.type as unknown) === 'View' && style?.alignSelf === 'center';
  });
  return StyleSheet.flatten(sheet.props.style);
}

describe('ReadingPageView page size (TECH_DEBT #265)', () => {
  it('fills one landscape pager item: 874 x 402', () => {
    // The reading page scrolls inside itself: it takes the pager item.
    const style = renderPage(LANDSCAPE);

    expect(style.width).toBe(874);
    expect(style.height).toBe(402);
  });

  it('fills one portrait pager item: 402 x 874', () => {
    const style = renderPage(PORTRAIT);

    expect(style.width).toBe(402);
    expect(style.height).toBe(874);
  });

  it('sizes the content from the page width (list and book layout)', () => {
    // Portrait phone: narrower than the column, the edge padding only.
    renderPage(PORTRAIT);
    expect(mockDividerWidths[0]).toBe(402 - PAD * 2);
    // Book layout: the card is the page minus the edge inset (4 here), and
    // the content has 12 on each side.
    renderPage(PORTRAIT, true);
    expect(mockDividerWidths[0]).toBe(402 - 4 - 12 * 2);

    // No cutout, wider than the column: the centred reading column.
    renderPage(LANDSCAPE);
    expect(mockDividerWidths[0]).toBe(READING_COLUMN_MAX_WIDTH);
    renderPage(LANDSCAPE, true);
    expect(mockDividerWidths[0]).toBe(READING_COLUMN_MAX_WIDTH);
  });

  it('keeps the text out of the landscape cutouts (notch, Dynamic Island)', () => {
    Object.assign(mockInsets, {left: 62, right: 62, bottom: 21});
    // The page stays one pager item wide (getItemLayout needs it); the safe
    // span is [62, 812].
    const style = renderPage(LANDSCAPE);
    expect(style.width).toBe(874);
    const column = readingColumnPadding(874 - 62 - 62, PAD);
    expect(listPadding()).toEqual({left: 62 + column, right: 62 + column});
    expect(mockDividerWidths[0]).toBe(874 - 62 - 62 - column * 2);

    renderPage(LANDSCAPE, true);
    expect(bookSheet()).toMatchObject({marginLeft: 62, marginRight: 62});
    expect(bookSheet().width).toBe(Math.min(874 - 62 - 62, BOOK_SHEET));
  });

  it('keeps the text out of a side navigation bar the centred column reaches', () => {
    Object.assign(mockInsets, {left: NAV_BAR});
    // Without the inset the column would start (760 - 680) / 2 = 40 from the
    // left edge: under the 48 pt bar.
    expect(readingColumnPadding(760, PAD)).toBeLessThan(NAV_BAR);

    renderPage(SMALL_LANDSCAPE);
    const column = readingColumnPadding(760 - NAV_BAR, PAD);
    expect(listPadding()).toEqual({left: NAV_BAR + column, right: column});
    expect(listPadding().left).toBeGreaterThanOrEqual(NAV_BAR + PAD);
    expect(mockDividerWidths[0]).toBe(760 - NAV_BAR - column * 2);

    // Book layout: the card spans the safe span, one edge inset.
    renderPage(SMALL_LANDSCAPE, true);
    expect(bookSheet()).toMatchObject({
      width: 760 - NAV_BAR,
      marginLeft: NAV_BAR,
      marginRight: 0,
    });
    expect(mockDividerWidths[0]).toBe(760 - NAV_BAR - 4 - 12 * 2);
  });
});

describe('main.tsx gives ReadingPageView the live pager size (TECH_DEBT #265)', () => {
  it('passes pageSize={readingPageSize} to the reading page', () => {
    const source = readFileSync(
      join(__dirname, '..', '..', 'main.tsx'),
      'utf8',
    );
    const start = source.indexOf('<ReadingPageView');
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf('/>', start);
    expect(end).toBeGreaterThan(start);

    expect(source.slice(start, end)).toMatch(/\bpageSize=\{readingPageSize\}/);
    // readingPageSize follows the window (TECH_DEBT #265: not the module-
    // load size).
    expect(source).toMatch(
      /const readingPageSize = useMemo\([\s\S]{0,80}width: metrics\.screenWidth/,
    );
  });
});
