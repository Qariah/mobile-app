// @ai-generated
// #1871: the AppState at JS start, and the read of the platform's own state.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import * as ReactNative from 'react-native';

const {AppState, TurboModuleRegistry} = ReactNative;

const appState = AppState as unknown as {currentState: string | null};

function load(state: string | null): typeof import('../launchState') {
  appState.currentState = state;
  let mod!: typeof import('../launchState');
  jest.isolateModules(() => {
    // The same AppState mock for the fresh copy of the module.
    jest.doMock('react-native', () => ReactNative);
    mod = require('../launchState');
  });
  return mod;
}

afterEach(() => jest.restoreAllMocks());

it('keeps the state at JS start, and reads the current one for each event', () => {
  const {launchStateProps} = load('background');
  appState.currentState = 'active';
  expect(launchStateProps()).toEqual({
    launch_state: 'background',
    app_state: 'active',
  });
  expect(launchStateProps('inactive').app_state).toBe('inactive');
});

it('no state yet reads as unknown', () => {
  expect(load(null).launchStateProps()).toEqual({
    launch_state: 'unknown',
    app_state: 'unknown',
  });
});

it('only `background` is not in front', () => {
  const {isInFront} = load('active');
  expect(
    ['active', 'inactive', 'unknown', 'background'].map(isInFront),
  ).toEqual([true, true, true, false]);
});

it('entry.ts reads the state before the router loads', () => {
  // inlineRequires moves a normal import to its first use, after the boot. A
  // side-effect import stays in place.
  const entry = readFileSync(join(__dirname, '../../../entry.ts'), 'utf8');
  const at = entry.indexOf("import './services/diagnostics/launchState';");
  expect(at).toBeGreaterThan(-1);
  expect(at).toBeLessThan(entry.indexOf("import 'expo-router/entry';"));
});

describe('readNativeAppState', () => {
  const read = (native: unknown): string[] => {
    const {readNativeAppState} = load('background');
    jest.spyOn(TurboModuleRegistry, 'get').mockImplementation((() => {
      if (native instanceof Error) throw native;
      return native;
    }) as unknown as typeof TurboModuleRegistry.get);
    const seen: string[] = [];
    readNativeAppState(state => seen.push(state));
    return seen;
  };
  type OnState = (data?: {app_state: string}) => void;

  it('gives the state of the platform', () => {
    expect(
      read({
        getCurrentAppState: (onState: OnState) =>
          onState({app_state: 'active'}),
      }),
    ).toEqual(['active']);
  });

  it('gives unknown when the platform cannot answer', () => {
    expect(read(null)).toEqual(['unknown']);
    expect(read(new Error('no module'))).toEqual(['unknown']);
    expect(
      read({
        getCurrentAppState: (_onState: OnState, onError: () => void) =>
          onError(),
      }),
    ).toEqual(['unknown']);
    expect(read({getCurrentAppState: (onState: OnState) => onState()})).toEqual(
      ['unknown'],
    );
  });
});
