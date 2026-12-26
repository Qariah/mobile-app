// @ai-generated
// Qariah (Lite mode, TECH_DEBT #197): downloads in Lite mode.
// - A download in Lite mode comes from server_lite, to the same file name.
// - A Lite copy that does not download gets the original, once, to that file.
// - With Lite mode off, the app finds and plays that file, and does not
//   download it again (owner rule, 2026-11-28).
import * as FileSystem from 'expo-file-system/legacy';
import {fetchAudioUrl} from '@/services/dataService';
import {downloadSurah} from '@/services/downloadService';
import {generateSmartAudioUrl} from '@/utils/audioUtils';
import {RECITERS} from '@/data/reciterData';

const mockLite = {on: true};
jest.mock('@/services/lite/liteMode', () => ({
  isLiteMode: () => mockLite.on,
}));

const mockFiles = new Set<string>();
const mockStatuses: number[] = [];
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  getInfoAsync: jest.fn(async (path: string) =>
    mockFiles.has(path) ? {exists: true, size: 5} : {exists: false},
  ),
  deleteAsync: jest.fn(async () => undefined),
  // @ai The download lands at <file>.part and is renamed when complete.
  moveAsync: jest.fn(async ({from, to}: {from: string; to: string}) => {
    mockFiles.delete(from);
    mockFiles.add(to);
  }),
  createDownloadResumable: jest.fn((_url: string, path: string) => ({
    downloadAsync: async () => {
      const status = mockStatuses.shift() ?? 200;
      if (status === 200) mockFiles.add(path);
      return {status, headers: {'Content-Length': '5'}};
    },
  })),
}));

const mockDownloads: {
  reciterId: string;
  surahId: string;
  rewayatId: string;
  filePath: string;
  status: string;
}[] = [];
jest.mock('@/services/player/store/downloadStore', () => ({
  useDownloadStore: {
    getState: () => ({
      getDownloadWithRewayat: (r: string, s: string, rw: string) =>
        mockDownloads.find(
          d => d.reciterId === r && d.surahId === s && d.rewayatId === rw,
        ),
      getDownload: (r: string, s: string) =>
        mockDownloads.find(d => d.reciterId === r && d.surahId === s),
    }),
  },
}));
jest.mock('@/services/analytics/failureTelemetry', () => ({
  DOWNLOAD_STALL_MS: 60000,
  reportDownloadFailed: jest.fn(),
  reportDownloadStalled: jest.fn(),
  httpStatusFromText: jest.requireActual(
    '@/services/analytics/failureTelemetry',
  ).httpStatusFromText,
}));
jest.mock('@/services/player/store/playerStore', () => ({
  usePlayerStore: {getState: () => ({cleanup: jest.fn()})},
}));
jest.mock('@/store/reciterStore', () => ({
  useReciterStore: {
    getState: () => ({catalogLoaded: jest.fn()}),
    setState: jest.fn(),
  },
}));

const SERVER = 'https://cdn.example/reciters/reciter/hafs';
const LITE = 'https://cdn.example/lite/reciters/reciter/hafs';

jest.mock('../../assets/data/catalog.json', () => [
  {
    id: 'r-1',
    name: 'Reciter',
    slug: 'reciter',
    date: null,
    image_url: null,
    rewayat: [
      {
        id: 'rw-1',
        reciter_id: 'r-1',
        name: 'Hafs',
        style: 'murattal',
        server: 'https://cdn.example/reciters/reciter/hafs',
        server_lite: 'https://cdn.example/lite/reciters/reciter/hafs',
        surah_total: 2,
        surah_list: [1, 2],
        source_type: 'qariah',
        created_at: '2026-01-01',
        surah_metadata: [
          {
            surah: 2,
            is_full: false,
            range: {from: 1, to: 16},
            audio_path: 'suffixed',
          },
        ],
      },
    ],
  },
]);

const realFetch = global.fetch;
beforeAll(() => {
  global.fetch = jest.fn(() =>
    Promise.reject(new Error('no network in tests')),
  ) as unknown as typeof fetch;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterAll(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});
beforeEach(() => {
  mockLite.on = true;
  mockFiles.clear();
  mockStatuses.length = 0;
  mockDownloads.length = 0;
  (FileSystem.createDownloadResumable as jest.Mock).mockClear();
});

const downloadedUrls = (): string[] =>
  (FileSystem.createDownloadResumable as jest.Mock).mock.calls.map(c => c[0]);

describe('Lite mode downloads (TECH_DEBT #197)', () => {
  it('fetchAudioUrl gives the Lite copy in Lite mode, the original with Lite mode off', async () => {
    await expect(fetchAudioUrl(1, 'r-1', 'rw-1')).resolves.toBe(
      `${LITE}/001.mp3`,
    );
    await expect(fetchAudioUrl(2, 'r-1', 'rw-1')).resolves.toBe(
      `${LITE}/002-1-16.mp3`,
    );
    mockLite.on = false;
    await expect(fetchAudioUrl(1, 'r-1', 'rw-1')).resolves.toBe(
      `${SERVER}/001.mp3`,
    );
  });

  it('a Lite mode download comes from server_lite, to the same file name', async () => {
    const result = await downloadSurah(1, 'r-1', 'rw-1');
    expect(downloadedUrls()).toEqual([`${LITE}/001.mp3`]);
    expect(result.filePath).toBe('001_r-1_rw-1.mp3');
  });

  it('a Lite copy that fails to download gets the original once, to the same file', async () => {
    mockStatuses.push(404, 200);
    const result = await downloadSurah(2, 'r-1', 'rw-1');
    expect(downloadedUrls()).toEqual([
      `${LITE}/002-1-16.mp3`,
      `${SERVER}/002-1-16.mp3`,
    ]);
    expect(result.filePath).toBe('002_r-1_rw-1.mp3');
  });

  it('an original download that fails is not retried', async () => {
    mockLite.on = false;
    mockStatuses.push(404);
    await expect(downloadSurah(1, 'r-1', 'rw-1')).rejects.toThrow('HTTP 404');
    expect(downloadedUrls()).toEqual([`${SERVER}/001.mp3`]);
  });

  it('with Lite mode off, the Lite download plays and is not downloaded again', async () => {
    const result = await downloadSurah(1, 'r-1', 'rw-1');
    mockDownloads.push({
      reciterId: 'r-1',
      surahId: '1',
      rewayatId: 'rw-1',
      filePath: result.filePath,
      status: 'completed',
    });

    mockLite.on = false;
    const reciter = RECITERS.find(r => r.id === 'r-1');
    if (!reciter) throw new Error('no reciter');
    expect(generateSmartAudioUrl(reciter, '1', 'rw-1')).toBe(
      'file:///docs/001_r-1_rw-1.mp3',
    );
    // The original is not fetched. (A second downloadSurah() call is no
    // longer a check here: upstream downloads again whenever it is called,
    // since its callers call it only for a surah with no download record.)
    expect(downloadedUrls()).toEqual([`${LITE}/001.mp3`]);
    // A surah with no download streams the original.
    expect(generateSmartAudioUrl(reciter, '2', 'rw-1')).toBe(
      `${SERVER}/002-1-16.mp3`,
    );
  });
});
