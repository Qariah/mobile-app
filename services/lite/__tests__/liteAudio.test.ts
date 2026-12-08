// @ai-generated
// Qariah (Lite mode, TECH_DEBT #197): the URL choice for the Lite copy
// (`server_lite`) and the original URL of a Lite copy for the fallback.
const mockLite = {on: false};
jest.mock('../liteMode', () => ({
  isLiteMode: () => mockLite.on,
}));

import {RECITERS, type Reciter, type Rewayat} from '@/data/reciterData';
import {liteFallbackUrl, liteServer, playbackAudioUrl} from '../liteAudio';

const SERVER = 'https://cdn.example/reciters/reciter/hafs';
const LITE = 'https://cdn.example/lite/reciters/reciter/hafs';

function rewaya(extra: Partial<Rewayat> = {}): Rewayat {
  return {
    id: 'rw-1',
    reciter_id: 'r-1',
    name: 'Hafs',
    style: 'murattal',
    server: SERVER,
    surah_total: 3,
    surah_list: [1, 2, 18],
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
    ...extra,
  };
}

afterEach(() => {
  mockLite.on = false;
  RECITERS.splice(0, RECITERS.length);
});

describe('playbackAudioUrl', () => {
  it('Lite mode on and server_lite present: the Lite copy', () => {
    mockLite.on = true;
    expect(playbackAudioUrl(rewaya({server_lite: LITE}), 1)).toBe(
      `${LITE}/001.mp3`,
    );
    expect(playbackAudioUrl(rewaya({server_lite: LITE}), '114')).toBe(
      `${LITE}/114.mp3`,
    );
  });

  it('Lite mode on: a range file keeps its suffixed name in the Lite folder', () => {
    mockLite.on = true;
    expect(playbackAudioUrl(rewaya({server_lite: LITE}), 2)).toBe(
      `${LITE}/002-1-16.mp3`,
    );
  });

  it('Lite mode off: the original, also for a range file', () => {
    expect(playbackAudioUrl(rewaya({server_lite: LITE}), 1)).toBe(
      `${SERVER}/001.mp3`,
    );
    expect(playbackAudioUrl(rewaya({server_lite: LITE}), 2)).toBe(
      `${SERVER}/002-1-16.mp3`,
    );
  });

  it('server_lite missing, null, empty or not https: the original', () => {
    mockLite.on = true;
    for (const server_lite of [undefined, null, '', 'http://cdn.example/x']) {
      expect(playbackAudioUrl(rewaya({server_lite}), 1)).toBe(
        `${SERVER}/001.mp3`,
      );
      expect(playbackAudioUrl(rewaya({server_lite}), 2)).toBe(
        `${SERVER}/002-1-16.mp3`,
      );
    }
  });

  it('liteServer ignores a server_lite that is the same as server', () => {
    expect(liteServer({server: SERVER, server_lite: SERVER})).toBeNull();
    expect(liteServer({server: SERVER, server_lite: LITE})).toBe(LITE);
  });
});

describe('liteFallbackUrl', () => {
  function load(rw: Rewayat): void {
    const reciter: Reciter = {
      id: 'r-1',
      name: 'Reciter',
      date: null,
      image_url: null,
      rewayat: [rw],
    };
    RECITERS.splice(0, RECITERS.length, reciter);
  }

  it('gives the original of a Lite copy URL, for a full and a range file', () => {
    load(rewaya({server_lite: LITE}));
    expect(liteFallbackUrl(`${LITE}/001.mp3`)).toBe(`${SERVER}/001.mp3`);
    expect(liteFallbackUrl(`${LITE}/002-1-16.mp3`)).toBe(
      `${SERVER}/002-1-16.mp3`,
    );
  });

  it('gives null for an original URL, a local file and a rewayah with no Lite copy', () => {
    load(rewaya({server_lite: LITE}));
    expect(liteFallbackUrl(`${SERVER}/001.mp3`)).toBeNull();
    expect(liteFallbackUrl('file:///docs/001_r-1_rw-1.mp3')).toBeNull();
    load(rewaya());
    expect(liteFallbackUrl(`${LITE}/001.mp3`)).toBeNull();
  });

  it('does not match a folder that only starts with the Lite folder name', () => {
    load(rewaya({server_lite: LITE}));
    expect(liteFallbackUrl(`${LITE}-other/001.mp3`)).toBeNull();
  });
});
