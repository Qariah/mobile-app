// @ai-generated
/**
 * Qariah (#1115): previous / next ayah across a gap in the timings.
 *
 * Zaynab Talha's recording of Yunus skips ayah 101, so the timings go from
 * ayah 100 to ayah 102. "Next" from 100 goes to 102, and "previous" from 102
 * goes to 100. Before, the control looked up 101, found no entry and did
 * nothing.
 */
import type {AyahTimestamp} from '@/types/timestamps';

const mockPlayer = {
  loop: false,
  currentTime: 0,
  setPlaybackRate: jest.fn(),
  seekTo: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(),
  remove: jest.fn(),
  release: jest.fn(),
  addListener: jest.fn(() => ({remove: jest.fn()})),
};

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(() => mockPlayer),
}));
jest.mock('../AudioCoordinator', () => ({
  audioCoordinator: {mushafWillPlay: jest.fn()},
}));

import {mushafAudioService} from '../MushafAudioService';

function entry(ayahNumber: number, from: number): AyahTimestamp {
  return {
    surahNumber: 10,
    ayahNumber,
    timestampFrom: from,
    timestampTo: from + 1000,
    durationMs: 1000,
  };
}

const timings = [
  entry(99, 0),
  entry(100, 1000),
  entry(102, 2000),
  entry(103, 3000),
];

describe('MushafAudioService across a gap in the timings', () => {
  beforeEach(() => {
    mockPlayer.seekTo.mockClear();
    mushafAudioService.loadSurah(
      10,
      'https://example.invalid/010.mp3',
      timings,
    );
  });

  it('next from ayah 100 goes to ayah 102', () => {
    expect(mushafAudioService.seekToAyah(100)).toBe(true);
    mushafAudioService.seekToNextAyah();
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(2);
  });

  it('previous from ayah 102 goes to ayah 100', () => {
    expect(mushafAudioService.seekToAyah(102)).toBe(true);
    mushafAudioService.seekToPreviousAyah();
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(1);
  });

  it('next and previous without a gap still move by one ayah', () => {
    mushafAudioService.seekToAyah(102);
    mushafAudioService.seekToNextAyah();
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(3);
    mushafAudioService.seekToPreviousAyah();
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(2);
  });

  it('previous from the first entry stays on the first entry', () => {
    mushafAudioService.seekToAyah(99);
    mushafAudioService.seekToPreviousAyah();
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(0);
  });
});
