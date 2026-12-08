// @ai-generated
/**
 * #1502 (audit 5461 F2): on iOS the update sheet's page list takes the native
 * direction, the direction of FlatList's index math. With the app language
 * RTL and the native direction LTR (the lab language switch), an RTL list
 * scrolled from page two back to page one.
 */

import React, {act, createRef} from 'react';
import TestRenderer, {type ReactTestRenderer} from 'react-test-renderer';
import {I18nManager, Platform, ScrollView, StyleSheet} from 'react-native';
import {WhatsNewModal, type WhatsNewModalRef} from '..';

jest.mock('@/utils/rtl', () => ({
  ...jest.requireActual('@/utils/rtl'),
  isRTL: true,
  appDirection: 'rtl',
  appLayoutDirection: {direction: 'rtl'},
}));
jest.mock('react-native-reanimated', () => {
  const {View: MockView, FlatList: MockFlatList} =
    jest.requireActual('react-native');
  return {
    __esModule: true,
    default: {View: MockView, FlatList: MockFlatList},
    ZoomIn: {duration: () => ({springify: () => undefined})},
    useSharedValue: (v: number) => ({value: v}),
    useAnimatedStyle: () => ({}),
    useAnimatedScrollHandler: () => undefined,
    interpolate: () => 0,
  };
});
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: {
      isDarkMode: false,
      colors: {
        text: '#111111',
        textSecondary: '#666666',
        backgroundSecondary: '#ffffff',
      },
    },
  }),
}));
jest.mock('@expo/vector-icons', () => {
  const {View: MockView} = jest.requireActual('react-native');
  return {Ionicons: MockView};
});
jest.mock('@/components/Icons', () => {
  const {View: MockView} = jest.requireActual('react-native');
  return new Proxy({}, {get: () => MockView});
});
jest.mock('@/utils/versionUtils', () => ({
  hasVersionChanged: jest.fn(async () => false),
  markVersionAsSeen: jest.fn(async () => undefined),
  getLastSeenVersion: jest.fn(async () => null),
  filterPagesByVersion: <T,>(pages: T[]) => pages,
  getCurrentVersion: () => '0.0.0',
}));

const roots: ReactTestRenderer[] = [];
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  act(() => roots.splice(0).forEach(root => root.unmount()));
  act(() => jest.runOnlyPendingTimers());
  jest.useRealTimers();
});

function pagerDirection(): unknown {
  const ref = createRef<WhatsNewModalRef>();
  let root!: ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<WhatsNewModal ref={ref} />);
  });
  roots.push(root);
  act(() => ref.current?.show());
  act(() => jest.runOnlyPendingTimers());
  const pager = root.root.findAll(
    node => node.type === (ScrollView as unknown) && node.props.horizontal,
  )[0];
  return StyleSheet.flatten(pager.props.style).direction;
}

describe("What's New pager direction on iOS with an RTL app language", () => {
  it('is LTR when the native direction is LTR (the lab language switch)', () => {
    // Jest runs as iOS, and the native direction is LTR.
    expect(Platform.OS).toBe('ios');
    expect(I18nManager.isRTL).toBe(false);
    expect(pagerDirection()).toBe('ltr');
  });
});
