// @ai Qariah (#918): the background hold of a store selector.
import {AppState} from 'react-native';
import {act, renderHook} from '@testing-library/react-native';
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';
import {createForegroundHold, foregroundHoldOf} from '../foregroundHold';

interface VerseState {
  verseKey: string;
  page: number;
}

const changeAppState = (nextState: string) => {
  (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .forEach(([, listener]) => listener(nextState));
};

const makeStore = (platform = 'android') => {
  const store = create<VerseState>(() => ({verseKey: '2:1', page: 2}));
  const hold = createForegroundHold(store, platform);
  return {store, selectVerseKey: hold((s: VerseState) => s.verseKey)};
};

describe('createForegroundHold', () => {
  // Each test reads only the listeners of the stores that it makes.
  beforeEach(() => (AppState.addEventListener as jest.Mock).mockClear());
  afterEach(() => changeAppState('active'));

  it('follows the store while the app is active', () => {
    const {store, selectVerseKey} = makeStore();
    store.setState({verseKey: '2:5'});
    expect(selectVerseKey(store.getState())).toBe('2:5');
  });

  it('holds the value in the background, and the store stays live', () => {
    const {store, selectVerseKey} = makeStore();
    store.setState({verseKey: '2:6'});
    changeAppState('background');
    store.setState({verseKey: '2:30', page: 5});
    expect(store.getState().verseKey).toBe('2:30');
    expect(selectVerseKey(store.getState())).toBe('2:6');
  });

  it('gives each background change the same value, so no render follows', () => {
    const {store, selectVerseKey} = makeStore();
    changeAppState('background');
    const seen = new Set<string>();
    const unsubscribe = store.subscribe(state =>
      seen.add(selectVerseKey(state)),
    );
    for (let ayah = 2; ayah < 40; ayah++) {
      store.setState({verseKey: `2:${ayah}`});
    }
    unsubscribe();
    expect([...seen]).toEqual(['2:1']);
  });

  it('notifies subscribers once with the live value on return', () => {
    const {store, selectVerseKey} = makeStore();
    changeAppState('background');
    store.setState({verseKey: '2:40'});
    const seen: string[] = [];
    const unsubscribe = store.subscribe(state =>
      seen.push(selectVerseKey(state)),
    );
    changeAppState('active');
    unsubscribe();
    expect(seen).toEqual(['2:40']);
  });

  it('does not notify on a return with nothing held', () => {
    const {store} = makeStore();
    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);
    changeAppState('active');
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });

  it('renders a persisted store once on return, not on each background tick', () => {
    const store = create<VerseState>()(
      persist(() => ({verseKey: '3:1', page: 50}), {
        name: 'foreground-hold-test',
        storage: createJSONStorage(() => ({
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
        })),
      }),
    );
    const selectVerseKey = createForegroundHold(
      store,
      'android',
    )((s: VerseState) => s.verseKey);
    const rendered: string[] = [];
    renderHook(() => {
      const verseKey = store(selectVerseKey);
      rendered.push(verseKey);
      return verseKey;
    });
    act(() => changeAppState('background'));
    act(() => {
      for (let ayah = 2; ayah <= 30; ayah++) {
        store.setState({verseKey: `3:${ayah}`});
      }
    });
    expect(rendered).toEqual(['3:1']);
    act(() => changeAppState('active'));
    expect(rendered).toEqual(['3:1', '3:30']);
  });

  it('shares one hold for each store', () => {
    const store = create<VerseState>(() => ({verseKey: '2:1', page: 2}));
    expect(foregroundHoldOf(store)).toBe(foregroundHoldOf(store));
  });

  it('holds nothing on iOS', () => {
    const {store, selectVerseKey} = makeStore('ios');
    changeAppState('background');
    store.setState({verseKey: '2:50'});
    expect(selectVerseKey(store.getState())).toBe('2:50');
  });
});
