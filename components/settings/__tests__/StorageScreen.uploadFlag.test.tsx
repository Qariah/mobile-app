// @ai-generated
/**
 * Storage settings: the Uploads row and its bar segment follow the
 * `userUploads` flag, and the uploads size is not read while it is off.
 */
import React from 'react';
import {StyleSheet} from 'react-native';
import {render, waitFor} from '@testing-library/react-native';

let mockUploads = false;
jest.mock('@/config/featureFlags', () => ({
  isFeatureEnabled: (flag: string) =>
    flag === 'userUploads' ? mockUploads : false,
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: {
      colors: {
        text: '#111111',
        textTertiary: '#666666',
        background: '#ffffff',
        error: '#ff0000',
      },
    },
  }),
}));
jest.mock('@/i18n', () => ({__esModule: true, default: {t: (k: string) => k}}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
}));
jest.mock('@expo/vector-icons', () => ({Feather: () => null}));
jest.mock('@/services/player/store/downloadStore', () => ({
  useDownloadStore: {getState: () => ({clearAllDownloads: jest.fn()})},
}));
jest.mock('@/services/player/utils/storage', () => ({
  clearPlayerCache: jest.fn(),
}));
jest.mock('@/services/storageService', () => ({
  clearCacheDirectory: jest.fn(),
  getDeviceStorage: async () => ({total: 1000, free: 300, used: 700}),
  getDownloadsStorage: async () => 100,
  getCacheStorage: async () => 110,
  formatBytes: (n: number) => `${n} B`,
}));
const mockUploadsSize = jest.fn(async () => 150);
jest.mock('@/services/uploads/UploadsService', () => ({
  uploadsService: {getTotalStorageSize: () => mockUploadsSize()},
}));

import StorageScreen from '@/app/(tabs)/(d.settings)/storage';

const UPLOADS_COLOR = '#FF9500';

async function renderScreen() {
  const screen = render(<StorageScreen />);
  await waitFor(() => expect(screen.getByText('storage.cache')).toBeTruthy());
  // The row's dot and the bar segment both use the color.
  const uploadsViews = screen.root.findAll(
    node =>
      typeof node.type === 'string' &&
      StyleSheet.flatten(node.props.style)?.backgroundColor === UPLOADS_COLOR,
  );
  return {screen, uploadsViews};
}

beforeEach(() => mockUploadsSize.mockClear());

it('shows no Uploads row or segment while userUploads is off', async () => {
  mockUploads = false;
  const {screen, uploadsViews} = await renderScreen();
  expect(screen.queryByText('common:terms.uploads')).toBeNull();
  expect(uploadsViews).toHaveLength(0);
  expect(mockUploadsSize).not.toHaveBeenCalled();
  // Other apps: 700 used - 100 downloads - 110 cache.
  expect(screen.getByText('490 B')).toBeTruthy();
});

it('shows the Uploads row and segment while userUploads is on', async () => {
  mockUploads = true;
  const {screen, uploadsViews} = await renderScreen();
  expect(screen.getByText('common:terms.uploads')).toBeTruthy();
  expect(screen.getByText('150 B')).toBeTruthy();
  expect(uploadsViews).toHaveLength(2);
});
