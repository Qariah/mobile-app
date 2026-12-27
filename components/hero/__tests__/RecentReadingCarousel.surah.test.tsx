// @ai-generated
/**
 * #2082: a card names the surah that the reader named, not the first surah on the page
 * (page 440 ends Fatir and starts Ya-Sin).
 */
import React from 'react';
import {render} from '@testing-library/react-native';
import type {RecentPage} from '@/services/mushaf/MushafSessionStore';

let mockRecent: RecentPage[] = [];
let mockPageToSurah: Record<number, number> | null = null;

jest.mock('expo-router', () => ({useFocusEffect: () => undefined}));
jest.mock('@/services/mushaf/MushafSessionStore', () => ({
  mushafSessionStore: {getRecentPages: () => mockRecent},
}));
jest.mock('@/services/mushaf/DigitalKhattDataService', () => ({
  digitalKhattDataService: {
    get initialized() {
      return mockPageToSurah !== null;
    },
    getPageToSurah: () => mockPageToSurah ?? {},
  },
}));
jest.mock('@/hooks/useResponsive', () => ({
  useResponsive: () => ({isTablet: false}),
}));
jest.mock('../HeroSection', () => ({
  HeroSection: ({mainHero}: {mainHero: React.ReactNode}) => mainHero,
}));
jest.mock('../SurahsHero', () => {
  const {Text} = require('react-native');
  return {
    SurahHeroSection: (p: {surah: {id: number}; resumePage: number}) => (
      <Text testID="card">{`${p.surah.id}@${p.resumePage}`}</Text>
    ),
  };
});

import {RecentReadingCarousel} from '../RecentReadingCarousel';

const cards = () =>
  render(<RecentReadingCarousel historySize={5} />)
    .getAllByTestId('card')
    .map(card => card.props.children);

beforeEach(() => {
  mockPageToSurah = null;
});

describe('RecentReadingCarousel surah', () => {
  it('names the surah saved with the page', () => {
    mockRecent = [
      {page: 440, openedAt: 2, surahId: 36},
      {page: 604, openedAt: 1, surahId: 112},
    ];
    mockPageToSurah = {440: 36, 604: 114};
    expect(cards()).toEqual(['36@440', '112@604']);
  });

  it('names the surah of the reader for a page saved alone', () => {
    mockRecent = [{page: 440, openedAt: 1}];
    expect(cards()).toEqual(['36@440']);
    mockPageToSurah = {440: 36};
    expect(cards()).toEqual(['36@440']);
  });

  it('shows one card for the pages of one surah in an older list', () => {
    mockRecent = [
      {page: 440, openedAt: 3, surahId: 36},
      {page: 442, openedAt: 2},
      {page: 293, openedAt: 1},
    ];
    expect(cards()).toEqual(['36@440', '18@293']);
  });
});
