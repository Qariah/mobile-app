// @ai-generated
/**
 * "Choose a reciter for <surah>": picking a reciter goes back once, straight
 * away. It used to go back only after the audio had loaded, so a second tap
 * or the user's own Back popped an extra screen.
 *
 * Qariah (2026-11-25 sync): with a surahId, Qariah's BrowseReciters lists one
 * tap-to-play row per recitation of the surah (LegendList + ReciterItem)
 * instead of upstream's reciter grid, and a row opens the player sheet in
 * place of going back. The grid's surah pick that upstream fixed is not on
 * screen in Qariah, so these tests pick through the Qariah rows.
 */
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import type {Reciter} from '@/data/reciterData';
import type {Theme} from '@/utils/themeUtils';
import type {FilterOptions} from '../FilterModal';

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockUpdateQueue = jest.fn();
const mockPlay = jest.fn();
const mockStartNewChain = jest.fn();
const mockExpandPlayerSheet = jest.fn();
const mockSetReciterPreference = jest.fn();
let mockReciters: Reciter[] = [];
const mockRows: {press: Map<string, () => void>; labels: string[]} = {
  press: new Map(),
  labels: [],
};
const mockFilterModal: {apply?: (filters: FilterOptions) => void} = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({back: mockBack, push: mockPush}),
}));
jest.mock('@/hooks/usePlayerActions', () => ({
  usePlayerActions: () => ({updateQueue: mockUpdateQueue, play: mockPlay}),
}));
jest.mock('@/services/player/store/recentlyPlayedStore', () => ({
  useRecentlyPlayedStore: (
    selector: (state: {startNewChain: jest.Mock}) => unknown,
  ) => selector({startNewChain: mockStartNewChain}),
}));
jest.mock('@/hooks/useSettings', () => {
  const state = {
    reciterPreferences: {},
    setReciterPreference: (...args: unknown[]) =>
      mockSetReciterPreference(...args),
  };
  const useSettings = () => state;
  useSettings.getState = () => state;
  return {useSettings};
});
jest.mock('@/services/dataService', () => ({
  getSurahById: (id: number) => ({id, name: `Surah ${id}`}),
}));
jest.mock('@/utils/track', () => ({
  createTracksForReciter: async (
    reciter: {id: string},
    surahs: {id: number}[],
    rewayatId: string,
  ) => surahs.map(s => ({id: `${reciter.id}-${s.id}`, rewayatId})),
}));
jest.mock('../BrowseGrid', () => ({__esModule: true, default: () => null}));
jest.mock('@/data/reciterData', () => ({
  get RECITERS() {
    return mockReciters;
  },
}));
// The recitation rows: every row is rendered, and its press is kept by key.
jest.mock('@legendapp/list', () => {
  const ReactActual = jest.requireActual('react');
  return {
    LegendList: (props: {
      data: {key: string}[];
      renderItem: (info: {item: unknown}) => React.ReactNode;
    }) =>
      ReactActual.createElement(
        ReactActual.Fragment,
        null,
        props.data.map(item =>
          ReactActual.createElement(
            ReactActual.Fragment,
            {key: item.key},
            props.renderItem({item}),
          ),
        ),
      ),
  };
});
jest.mock('@/components/ReciterItem', () => ({
  ReciterItem: (props: {
    item: {id: string};
    onPress: () => void;
    secondaryText?: string;
  }) => {
    mockRows.press.set(props.item.id, props.onPress);
    mockRows.labels.push(`${props.item.id}: ${props.secondaryText}`);
    return null;
  },
}));
jest.mock('@/services/player/sheetRef', () => ({
  expandPlayerSheet: () => mockExpandPlayerSheet(),
}));
jest.mock('../FilterModal', () => ({
  __esModule: true,
  default: (props: {onApplyFilters: (filters: FilterOptions) => void}) => {
    mockFilterModal.apply = props.onApplyFilters;
    return null;
  },
}));
jest.mock('@/components/SearchInput', () => ({SearchInput: () => null}));
jest.mock('@/components/Header', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/hooks/useFavoriteReciters', () => ({
  useFavoriteReciters: () => ({}),
}));
jest.mock('@/hooks/useTabReciterPath', () => ({
  useReciterProfilePathname: () => '/(tabs)/(a.home)/reciter/[id]',
}));
jest.mock('@/hooks/useResponsive', () => ({
  useResponsive: () => ({isTablet: false, width: 390}),
}));
jest.mock('@/hooks/useGlassProps', () => ({USE_GLASS: false}));
jest.mock('@/hooks/useGlassHeaderHeight', () => ({
  useGlassHeaderHeight: () => 0,
}));
jest.mock('@/hooks/useBottomInset', () => ({useBottomInset: () => 0}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@/utils/reciterImageLookup', () => ({
  getLocalReciterImage: () => undefined,
}));
jest.mock('@expo/vector-icons', () => ({Feather: () => null}));
jest.mock('react-native-reanimated', () => {
  const {View} = jest.requireActual('react-native');
  const transition = {duration: () => transition};
  return {
    __esModule: true,
    default: {View},
    FadeIn: transition,
    FadeOut: transition,
    LinearTransition: transition,
  };
});

import BrowseReciters from '../BrowseReciters';
import {resolveRewayatName} from '@/data/rewayat';

const theme = {
  colors: {text: '#000000', textSecondary: '#666666', background: '#ffffff'},
} as unknown as Theme;

const reciter = (id: string) =>
  ({
    id,
    name: `Reciter ${id}`,
    rewayat: [
      {id: `${id}-hafs`, name: '', style: 'murattal', surah_list: [36]},
    ],
  }) as unknown as Reciter;

function renderForSurah() {
  act(() => {
    TestRenderer.create(
      <BrowseReciters theme={theme} onBack={jest.fn()} surahId={36} />,
    );
  });
}

async function pick(...reciters: Reciter[]) {
  await act(async () => {
    reciters.forEach(r => mockRows.press.get(r.id)!());
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRows.press.clear();
  mockRows.labels = [];
  mockReciters = [reciter('a'), reciter('b')];
  mockUpdateQueue.mockResolvedValue(undefined);
  mockPlay.mockResolvedValue(undefined);
});

it('lists one row for each recitation of the surah', () => {
  mockReciters = [
    reciter('a'),
    {
      ...reciter('c'),
      rewayat: [{id: 'c-hafs', name: '', style: 'murattal', surah_list: [1]}],
    } as unknown as Reciter,
  ];
  renderForSurah();

  expect([...mockRows.press.keys()]).toEqual(['a']);
});

it('plays the picked recitation and opens the player, without going back', async () => {
  renderForSurah();
  await pick(reciter('a'));

  expect(mockSetReciterPreference).toHaveBeenCalledWith('a', 'a-hafs');
  expect(mockUpdateQueue).toHaveBeenCalledWith(
    [{id: 'a-36', rewayatId: 'a-hafs'}],
    0,
  );
  expect(mockStartNewChain).toHaveBeenCalledWith(
    expect.objectContaining({id: 'a'}),
    expect.objectContaining({id: 36}),
    0,
    0,
    'a-hafs',
  );
  expect(mockExpandPlayerSheet).toHaveBeenCalledTimes(1);
  expect(mockBack).not.toHaveBeenCalled();
});

it('neither records nor opens the player when the audio fails to load', async () => {
  mockUpdateQueue.mockRejectedValue(new Error('offline'));
  const error = jest
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);
  renderForSurah();
  await pick(reciter('a'));

  expect(mockStartNewChain).not.toHaveBeenCalled();
  expect(mockExpandPlayerSheet).not.toHaveBeenCalled();
  error.mockRestore();
});

describe('the filters apply to each recitation, not to the reciter (#2084)', () => {
  const HAFS = "Hafs A'n Assem";
  const WARSH = "Warsh A'n Nafi'";
  const recitation = (id: string, name: string, surahs: number[]) => ({
    id,
    name,
    style: 'murattal',
    surah_list: surahs,
  });

  beforeEach(() => {
    mockReciters = [
      {
        ...reciter('two'),
        rewayat: [
          recitation('two-hafs', HAFS, [36]),
          recitation('two-warsh', WARSH, [36]),
        ],
      },
      // Her Warsh recitation does not have the surah.
      {
        ...reciter('other'),
        rewayat: [
          recitation('other-hafs', HAFS, [36]),
          recitation('other-warsh', WARSH, [1]),
        ],
      },
    ] as unknown as Reciter[];
  });

  it('lists every rewayah with no filter', () => {
    renderForSurah();
    expect(mockRows.labels).toHaveLength(3);
  });

  it('lists only the filtered rewayah, and a tap plays it', async () => {
    renderForSurah();
    mockRows.labels = [];
    mockRows.press.clear();
    act(() =>
      mockFilterModal.apply!({
        styles: [],
        rewayat: ['warsh'],
        sortBy: 'featured',
      }),
    );

    expect(mockRows.labels).toEqual([expect.stringMatching(/^two: .*Warsh/)]);
    await act(async () => mockRows.press.get('two')!());
    expect(mockSetReciterPreference).toHaveBeenCalledWith('two', 'two-warsh');
  });

  it('applies the teacher and student chips to each recitation', () => {
    const warsh = resolveRewayatName(WARSH)!;
    act(() => {
      TestRenderer.create(
        <BrowseReciters
          theme={theme}
          onBack={jest.fn()}
          surahId={36}
          initialTeacher={warsh.teacher}
          initialStudent={warsh.student}
        />,
      );
    });
    expect(mockRows.labels).toEqual([expect.stringMatching(/^two: .*Warsh/)]);
  });
});
