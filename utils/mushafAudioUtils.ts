/**
 * Mushaf Audio Utilities
 *
 * Resolves audio URLs for mushaf playback.
 */

import {RECITERS, type Reciter} from '@/data/reciterData';
import {playbackAudioUrl} from '@/services/lite/liteAudio'; // Qariah (TECH_DEBT #70, #197)

/**
 * Resolve the audio URL for a given rewayat and surah number.
 */
export function resolveMushafAudioUrl(
  rewayatId: string,
  surahNumber: number,
): string {
  const reciter = RECITERS.find(r => r.rewayat.some(rw => rw.id === rewayatId));
  if (reciter) {
    const rewayat = reciter.rewayat.find(rw => rw.id === rewayatId);
    if (rewayat) {
      // Qariah (TECH_DEBT #70, #197): a partial can be at its suffixed path; Lite mode uses server_lite.
      return playbackAudioUrl(rewayat, surahNumber);
    }
  }

  throw new Error(`Cannot resolve audio URL for rewayat ${rewayatId}`);
}

/**
 * Find the reciter and rewayat info for a given rewayat ID.
 */
export function findReciterForRewayat(rewayatId: string): {
  reciter: Reciter;
  rewayatName: string;
  style: string;
} | null {
  for (const reciter of RECITERS) {
    const rewayat = reciter.rewayat.find(rw => rw.id === rewayatId);
    if (rewayat) {
      return {
        reciter,
        rewayatName: rewayat.name,
        style: rewayat.style,
      };
    }
  }
  return null;
}
