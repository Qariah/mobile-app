// @ai-generated
// Qariah (#1374): a tap that lands on the All Surahs screen after the router
// already focused the pushed screen must not push again. The relative
// './reciter/browse' would resolve against the new screen and match no route.
import React from 'react';
import {fireEvent, render} from '@testing-library/react-native';
import BrowseSurahs from '../BrowseSurahs';

const mockPush = jest.fn();
const mockIsFocused = jest.fn(() => true);

jest.mock('expo-router', () => ({
  useRouter: () => ({push: mockPush}),
  useNavigation: () => ({isFocused: mockIsFocused, setOptions: jest.fn()}),
  Stack: {Screen: () => null},
}));
jest.mock('react-native-reanimated', () => {
  const {View: MockView} = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: {View: MockView},
    FadeIn: {delay: () => undefined},
  };
});
jest.mock('expo-router/react-navigation', () => ({useHeaderHeight: () => 0}));
jest.mock('@expo/vector-icons', () => ({Feather: () => null}));
jest.mock('expo-glass-effect', () => ({GlassView: () => null}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  initReactI18next: {type: '3rdParty', init: jest.fn()},
}));
jest.mock('@/hooks/useGlassProps', () => ({
  USE_GLASS: false,
  useGlassColorScheme: () => 'light',
}));
jest.mock('@/hooks/useSettings', () => {
  const state = {
    askEveryTime: false,
    defaultReciterSelection: 'browseAll',
    browseViewMode: 'card',
    setBrowseViewMode: jest.fn(),
    browseSortOption: 'asc',
    setBrowseSortOption: jest.fn(),
  };
  return {
    useSettings: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});
jest.mock('@/store/reciterStore', () => ({
  useReciterStore: (selector: (s: {defaultReciter: null}) => unknown) =>
    selector({defaultReciter: null}),
}));
jest.mock('@/hooks/useReciterSelection', () => ({
  useReciterSelection: () => ({
    playWithReciter: jest.fn(),
    playWithRandomReciter: jest.fn(),
  }),
}));
jest.mock('react-native-actions-sheet', () => ({
  SheetManager: {show: jest.fn()},
}));
jest.mock('@/components/Header', () => () => null);
jest.mock('@/components/SearchInput', () => ({SearchInput: () => null}));
jest.mock('@/components/cards/SurahCard', () => {
  const {Pressable: P, Text: T} = jest.requireActual('react-native');
  return {
    SurahCard: ({name, onPress}: {name: string; onPress: () => void}) => (
      <P onPress={onPress}>
        <T>{name}</T>
      </P>
    ),
  };
});
jest.mock('@/components/SurahItem', () => ({SurahItem: () => null}));

const theme = {
  colors: {
    background: '#fff',
    text: '#000',
    textSecondary: '#333',
    card: '#eee',
    border: '#ddd',
    primary: '#000',
  },
} as never;

describe('BrowseSurahs focus guard (#1374)', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockIsFocused.mockReset();
  });

  it('pushes the reciter list while the screen is focused', () => {
    mockIsFocused.mockReturnValue(true);
    const {getByText} = render(
      <BrowseSurahs theme={theme} onBack={jest.fn()} forceBrowseAll />,
    );
    fireEvent.press(getByText('Al-Fatihah'));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: './reciter/browse',
      params: {view: 'all', surahId: 1},
    });
  });

  it('ignores a tap after the router focused another screen', () => {
    mockIsFocused.mockReturnValue(false);
    const {getByText} = render(
      <BrowseSurahs theme={theme} onBack={jest.fn()} forceBrowseAll />,
    );
    fireEvent.press(getByText('Al-Fatihah'));
    expect(mockPush).not.toHaveBeenCalled();
  });
});
