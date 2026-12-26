import React, {useCallback} from 'react'; // @ai
import {View, ActivityIndicator} from 'react-native';
import {useLocalSearchParams, useRouter} from 'expo-router';
import {useTheme} from '@/hooks/useTheme';
import {useReciterStore} from '@/store/reciterStore';
import {getReciterBySlug} from '@/services/dataService';
import {generateSmartAudioUrl} from '@/utils/audioUtils';
import {getReciterArtwork} from '@/utils/artworkUtils';
import {SURAHS} from '@/data/surahData';
import {usePlayerStore} from '@/services/player/store/playerStore';
// @ai-start
import i18n from '@/i18n';
import {getSurahDisplayName} from '@/i18n/format';
import {useLeaveLinkRoute} from '@/hooks/useLeaveLinkRoute';
import type {Track} from '@/types/audio';
import {findRewayatForSurah} from '@/utils/rewayatForSurah'; // Qariah (#732)
import {showToast} from '@/utils/toastUtils'; // Qariah (#732)
// @ai-end

// @ai-start
/**
 * What a recitation link names: null when it does not name a reciter and a
 * surah (an unknown reciter, a surah outside 1 to 114: ".../115" used to
 * queue a "Surah 115" that then failed to load). `track` is null when no
 * rewayah of the reciter has the surah.
 */
function resolveLinkedTrack(
  slug: string | undefined,
  surah: string | undefined,
  rewayah: string | undefined,
): {reciterId: string; track: Track | null} | null {
  if (!slug || !surah) return null;

  const reciter = getReciterBySlug(slug);
  if (!reciter) return null;

  const surahNum = /^\d{1,3}$/.test(surah) ? parseInt(surah, 10) : NaN;
  const surahMeta = SURAHS.find(s => s.id === surahNum);
  if (!surahMeta) return null;

  // Qariah (#732): the requested rewayah when it has the surah, else the
  // first rewayah that has it. A reciter's first rewayah need not have every
  // surah: a track for a rewayah without the surah gives a player that
  // cannot play.
  const rw = findRewayatForSurah(reciter, surahNum, rewayah);
  if (!rw) return {reciterId: reciter.id, track: null};

  const track: Track = {
    id: `${reciter.id}:${surahNum}`,
    url: generateSmartAudioUrl(reciter, surahNum.toString(), rw.id),
    title: getSurahDisplayName(surahMeta),
    artist: reciter.name,
    reciterId: reciter.id,
    artwork: getReciterArtwork(reciter),
    surahId: surahNum.toString(),
    reciterName: reciter.name,
    rewayatId: rw.id,
  };
  return {reciterId: reciter.id, track};
}

/** Runs `task` now, or as soon as the reciter catalogue has loaded. */
function whenCatalogueLoaded(task: () => void): void {
  if (useReciterStore.getState().isInitialized) {
    task();
    return;
  }
  const unsubscribe = useReciterStore.subscribe(state => {
    if (!state.isInitialized) return;
    unsubscribe();
    task();
  });
}

// A recitation link (app.thebayaan.com/reciter/<slug>/<surah>): play that
// surah and show the reciter.
export default function RecitationDeepLinkReceiver(): React.ReactElement {
  const {slug, surah, rewayah, t} = useLocalSearchParams<{
    slug: string;
    surah: string;
    rewayah?: string;
    t?: string;
  }>();
  const router = useRouter();
  const {theme} = useTheme();

  // Runs once this route has stepped off the root stack, so the tabs the
  // user already had are showing. The route used to redirect to the Home tab
  // instead, which stacks a second copy of the whole tab navigator on top of
  // the first: Back from Home then led to another Home, and every link
  // opened added one more.
  const openRecitation = useCallback(() => {
    whenCatalogueLoaded(() => {
      const linked = resolveLinkedTrack(slug, surah, rewayah);
      // Not a recitation: stay on the screen underneath, as an unknown link
      // does.
      if (!linked) return;

      // Opens the profile after the step back has settled, as before; on
      // the rewayah that plays (Qariah, #732).
      const openReciterProfile = (rewayatId?: string): void => {
        setTimeout(() => {
          router.push({
            pathname: '/(tabs)/(a.home)/reciter/[id]',
            params: {id: linked.reciterId, ...(rewayatId ? {rewayatId} : {})},
          });
        }, 100);
      };

      const {track} = linked;
      // Qariah (#732): no rewayah has the surah. Say so, and show the
      // reciter.
      if (!track) {
        showToast(
          i18n.t('qariah:deepLink.recitationUnavailableTitle'),
          i18n.t('qariah:deepLink.recitationUnavailableBody'),
          'error',
        );
        openReciterProfile();
        return;
      }

      const startPlayback = async (): Promise<void> => {
        await usePlayerStore.getState().updateQueue([track], 0);

        const tSec = t ? parseInt(t, 10) : NaN;
        if (!Number.isNaN(tSec) && tSec > 0) {
          try {
            await usePlayerStore.getState().seekTo(tSec);
          } catch {
            // Seek failures are non-fatal — playback still starts at 0.
          }
        }
      };
      startPlayback();

      openReciterProfile(track.rewayatId);
    });
  }, [slug, surah, rewayah, t, router]);

  useLeaveLinkRoute(openRecitation);

  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.background,
      }}>
      <ActivityIndicator color={theme.colors.text} />
    </View>
  );
}
// @ai-end
