// @ai-generated
/**
 * The Continue Reading cards (#2082, #2083): each entry keeps the surah that the reader
 * named, and one surah keeps one entry.
 */
import {mushafSessionStore} from '../MushafSessionStore';

const mockData = new Map<string, unknown>();
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => mockData.get(key),
    getNumber: (key: string) => mockData.get(key),
    set: (key: string, value: unknown) => mockData.set(key, value),
  }),
}));

const stops = () =>
  mushafSessionStore.getRecentPages().map(s => `${s.surahId ?? '?'}@${s.page}`);

const saveList = (list: unknown[]) =>
  mockData.set('lastReadPages', JSON.stringify(list));

beforeEach(() => mockData.clear());

describe('mushafSessionStore recent stops', () => {
  it('keeps the surah that the reader named (#2082)', () => {
    mushafSessionStore.setLastRead(440, 36);
    expect(stops()).toEqual(['36@440']);
  });

  it('keeps the other surahs after ten pages of one surah (#2083)', () => {
    mushafSessionStore.setLastRead(562, 67);
    mushafSessionStore.setLastRead(293, 18);
    mushafSessionStore.setLastRead(440, 36);
    for (let page = 50; page <= 60; page++) {
      mushafSessionStore.setLastRead(page, 3);
    }
    expect(stops()).toEqual(['3@60', '36@440', '18@293', '67@562']);
  });

  it('keeps two surahs that share a page', () => {
    mushafSessionStore.setLastRead(604, 112);
    mushafSessionStore.setLastRead(604, 114);
    expect(stops()).toEqual(['114@604', '112@604']);
  });

  it('replaces the entry of a page whose surah was not known', () => {
    mushafSessionStore.setLastReadPage(440);
    mushafSessionStore.setLastRead(440, 36);
    expect(stops()).toEqual(['36@440']);
  });

  it('takes the surah of the last page from an older version', () => {
    saveList([
      {page: 604, openedAt: 2},
      {page: 440, openedAt: 1},
    ]);
    mockData.set('lastReadPage', 604);
    mockData.set('lastReadSurahPage', 604);
    mockData.set('lastReadSurahId', 112);
    expect(stops()).toEqual(['112@604', '?@440']);
  });

  it('reads the list of an older version', () => {
    saveList(Array.from({length: 10}, (_, i) => ({page: 59 - i, openedAt: 1})));
    mushafSessionStore.setLastRead(440, 36);
    expect(stops()).toHaveLength(10);
    expect(stops().slice(0, 2)).toEqual(['36@440', '?@59']);
  });
});
