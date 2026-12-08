// @ai-generated
// Qariah (Lite mode, TECH_DEBT #197): the smaller audio copy for Lite mode.
//
// A rewayah can have `server_lite`: a folder with the same file names as
// `server`, encoded smaller. In Lite mode (services/lite/liteMode.ts) a stream
// and a download use that folder. With no `server_lite`, or with Lite mode
// off, the URL does not change. Owner decision 2026-11-28 (D1 A, D2 A, D3 A,
// D4 B): streams and downloads, on each Lite mode phone, with no flag.
//
// A download keeps its file name (services/downloadService.ts), so a file
// that Lite mode downloaded stays the download of that surah when Lite mode
// goes off. The app plays it and does not download it again.
//
// A Lite copy that does not load falls back to the original once:
// - a stream: ExpoAudioService.loadSource loads `liteFallbackUrl(url)`;
// - a download: downloadSurah downloads it to the same file.
import {RECITERS, type Rewayat} from '@/data/reciterData';
import {recitationAudioUrl} from '@/utils/recitationAudioUrl';
import {isLiteMode} from './liteMode';

/** The Lite folder of a rewayah, or null when it has none that can work. */
export function liteServer(
  rewayat: Pick<Rewayat, 'server'> & {server_lite?: string | null},
): string | null {
  const lite = rewayat.server_lite;
  if (typeof lite !== 'string' || !lite.startsWith('https://')) return null;
  return lite === rewayat.server ? null : lite;
}

/**
 * The URL that the app streams or downloads for `surahId` in `rewayat`: the
 * Lite copy in Lite mode when the rewayah has one, else the original.
 */
export function playbackAudioUrl(
  rewayat: Pick<Rewayat, 'server' | 'surah_metadata' | 'server_lite'>,
  surahId: number | string,
  liteMode: boolean = isLiteMode(),
): string {
  const lite = liteMode ? liteServer(rewayat) : null;
  return recitationAudioUrl(rewayat, surahId, lite ?? rewayat.server);
}

/**
 * The original URL of a Lite copy URL, or null when `url` is not in the Lite
 * folder of a catalog rewayah. It reads the catalog, so a URL from a queue of
 * an earlier launch also finds its original.
 */
export function liteFallbackUrl(url: string): string | null {
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  for (const reciter of RECITERS) {
    for (const rewayat of reciter.rewayat ?? []) {
      const lite = liteServer(rewayat);
      if (lite && url.startsWith(`${lite}/`)) {
        return `${rewayat.server}${url.slice(lite.length)}`;
      }
    }
  }
  return null;
}
