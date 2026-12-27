// @ai
// #2087: the cold-start replay opened the target path without the link's
// query, so an ayah link opened the start of the surah, and a recitation link
// lost its rewayah and its start time.

import {act, renderHook} from '@testing-library/react-native';
import * as Sentry from '@sentry/react-native';
import {deepLinkReplayHref, deepLinkTargetPath} from '../deepLinkWatchdog';
import {useDeepLinkColdStartReplay} from '../deepLinkColdStartReplay';

const mockReplace = jest.fn();

jest.mock('@/services/analytics/qariahEvents', () => ({qariahAnalytics: {}}));
jest.mock('@sentry/react-native', () => ({addBreadcrumb: jest.fn()}));
// The real link parser needs an app with its own scheme, as a store build is.
jest.mock('expo-constants', () => ({
  ...jest.requireActual('expo-constants'),
  __esModule: true,
  default: {executionEnvironment: 'bare', expoConfig: {}},
}));
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  getInitialURL: () => Promise.resolve('qariah://quran/2?ayah=255'),
}));
jest.mock('expo-router', () => {
  const router = {replace: (href: string) => mockReplace(href)};
  const navigationRef = {current: {isReady: () => true}};
  return {
    useRouter: () => router,
    useNavigationContainerRef: () => navigationRef,
  };
});

describe('deepLinkReplayHref', () => {
  it.each([
    ['qariah://quran/18?ayah=10', '/quran/18?ayah=10'],
    [
      'https://qariah.app/reciter/zaynab-talha/36?rewayah=Warsh&t=95',
      '/reciter/zaynab-talha/36?rewayah=Warsh&t=95',
    ],
    ['qariah://mushaf?page=50', '/mushaf?page=50'],
    ['qariah://search?q=a%26b%20c', '/search?q=a%26b%20c'],
    ['qariah://quran/18?ayah=10#top', '/quran/18?ayah=10'],
    ['qariah://mushaf/50', '/mushaf/50'],
    ['qariah://mushaf/50?', '/mushaf/50'],
    ['qariah://mushaf/50#a?b=1', '/mushaf/50'],
  ])('%s opens %s', (url, href) => {
    expect(deepLinkReplayHref(url)).toBe(href);
  });

  it.each(['', 'qariah://', 'com.qariah.app:/quranoauth2redirect?code=x'])(
    'is null for a link that is not a navigation: "%s"',
    url => {
      expect(deepLinkReplayHref(url)).toBeNull();
    },
  );

  it('leaves the query out of the path that the reports use', () => {
    expect(deepLinkTargetPath('qariah://quran/18?ayah=10')).toBe('quran/18');
  });
});

describe('useDeepLinkColdStartReplay', () => {
  it('replays a dropped launch link with its query, and logs only the path', async () => {
    renderHook(() => useDeepLinkColdStartReplay('/'));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockReplace.mock.calls).toEqual([['/quran/2?ayah=255']]);
    expect(Sentry.addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({message: 'deeplink:replayed quran/2'}),
    );
  });
});
