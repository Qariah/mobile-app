// @ai-generated
// Sentry QARIAHV2-65 ("Maximum update depth exceeded", #1395): a backlog of
// playlist progress writes ran on resume, and each write caused more than one
// render of this sheet. The sheet copied the store value into local state in an
// effect (a second, nested update for each write), and it subscribed to the
// whole download store (a render for each track progress tick). Each store
// write must now cause at most one commit of the sheet.
import React, {Profiler} from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

jest.mock('@/components/sheets/AdaptiveActionSheet', () => {
  const {View} = jest.requireActual('react-native');
  const ActionSheet = ({children}: {children: React.ReactNode}) => (
    <View>{children}</View>
  );
  return {__esModule: true, default: ActionSheet};
});
jest.mock('react-native-actions-sheet', () => ({
  SheetManager: {hide: jest.fn(), show: jest.fn()},
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: {value?: number}) =>
      opts?.value !== undefined ? `${key}:${opts.value}` : key,
  }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: {
      colors: {
        text: '#000000',
        textSecondary: '#666666',
        background: '#ffffff',
      },
    },
  }),
}));
jest.mock('@/store/playlistsStore', () => {
  const getPlaylistItems = () => Promise.resolve([]);
  return {usePlaylistsStore: () => ({getPlaylistItems})};
});
jest.mock('@/hooks/useCollectionDownloadState', () => ({
  useCollectionDownloadState: () => ({
    allDownloaded: false,
    hasNoTracks: false,
  }),
}));
jest.mock('@/utils/confirmDestructive', () => ({
  confirmDestructive: jest.fn(),
}));
jest.mock('@/components/Icons', () => ({CheckIcon: () => null}));
jest.mock('@expo/vector-icons', () => ({
  Feather: () => null,
  Ionicons: () => null,
}));
jest.mock('@/services/analytics/AnalyticsService', () => ({
  analyticsService: {
    trackDownloadStarted: jest.fn(),
    trackDownloadCompleted: jest.fn(),
  },
}));
jest.mock('@/services/downloadService', () => ({
  downloadSurah: jest.fn(),
  clearAllDownloads: jest.fn(),
  removeDownload: jest.fn(),
  extractFilename: (p: string) => p,
}));

import {PlaylistContextSheet} from '../PlaylistContextSheet';
import {useDownloadStore} from '@/services/player/store/downloadStore';

const PLAYLIST = 'playlist-1';

function renderSheet() {
  const commits = {count: 0};
  let renderer!: ReactTestRenderer;
  const props = {
    sheetId: 'playlist-context',
    payload: {playlistId: PLAYLIST, playlistName: 'Mine'},
  } as unknown as React.ComponentProps<typeof PlaylistContextSheet>;
  act(() => {
    renderer = create(
      <Profiler
        id="sheet"
        onRender={() => {
          commits.count += 1;
        }}>
        <PlaylistContextSheet {...props} />
      </Profiler>,
    );
  });
  return {commits, renderer};
}

const progressText = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll(node => typeof node.props.children === 'string')
    .map(node => node.props.children as string)
    .filter(text => text.startsWith('percent:'));

describe('PlaylistContextSheet progress renders', () => {
  beforeEach(() => {
    useDownloadStore.setState({playlistDownloads: {}});
  });

  it('commits once for each playlist progress write and shows the store value', () => {
    const {commits, renderer} = renderSheet();
    const {setPlaylistDownloadProgress} = useDownloadStore.getState();

    commits.count = 0;
    for (let i = 1; i <= 100; i++) {
      act(() => {
        setPlaylistDownloadProgress(PLAYLIST, {
          current: 1,
          total: 2,
          percentage: i * 0.5,
        });
      });
    }

    expect(commits.count).toBe(100);
    expect(progressText(renderer)).toContain('percent:50');
    act(() => renderer.unmount());
  });

  it('does not render for a track progress tick', () => {
    const {commits, renderer} = renderSheet();
    const {setDownloadProgress} = useDownloadStore.getState();

    jest.useFakeTimers();
    try {
      commits.count = 0;
      // The store throttles track progress (one write each 150 ms), so let
      // each tick reach the store.
      for (let i = 1; i <= 50; i++) {
        act(() => {
          setDownloadProgress('reciter-1-1', i / 50);
          jest.advanceTimersByTime(200);
        });
      }

      expect(commits.count).toBe(0);
    } finally {
      jest.useRealTimers();
    }
    act(() => renderer.unmount());
  });
});
