// @ai-generated
/**
 * The read-goal pill in the Mushaf reader chrome (Goals MVP, #1839;
 * design-spec.md §5): "12 / 20 pages". It shows only when a read goal
 * exists, takes no tap, and is away with the chrome in the immersive mode.
 * It shows one goal: a daily one first, then a weekly, then a custom one.
 * When the goal is met it says "Goal met" for 4 seconds (one Light haptic,
 * one screen-reader announcement), then the number comes back with a check.
 * Each new page past the goal gives one Light haptic too (#1997).
 *
 * A haptic always has a visible reason (#1997). In the immersive mode the pill
 * fades in with the old count, moves to the new count with the haptic, and
 * fades out. While the ayah card covers its place, the moment waits.
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AccessibilityInfo, View} from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  useReducedMotion,
} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {screenTreeIsRTL} from '@/components/mushaf/readerSideInsets';
import {useTheme} from '@/hooks/useTheme';
import {USE_GLASS} from '@/hooks/useGlassProps';
import type {Theme} from '@/utils/themeUtils';
import {lightHaptics} from '@/utils/haptics';
import {isGoalsOn} from '@/services/goals/goalsSwitch';
import {
  formatGoalNumber,
  goalCell,
  shortAmount,
} from '@/services/goals/goalText';
import {isDaily} from '@/services/goals/period';
import {
  readerMoment,
  type ReaderMoment,
  type SeenProgress,
} from '@/services/goals/readerMoment';
import type {GoalProgress, GoalUnit} from '@/services/goals/types';
import {useGoalsStore} from '@/services/goals/store';
import {GoalRing} from './GoalRing';
import {glassPillOffset} from './glassPillOffset';
import {useGoalsToday} from './useGoalsToday';

const UNIT_ORDER: GoalUnit[] = ['pages', 'juz', 'ayahs'];
const PERIOD_ORDER = [undefined, 'weekly', 'custom'] as const;

/** The read goal of the pill: the shortest period, then the unit order. */
function pillGoal(items: readonly GoalProgress[]): GoalProgress | undefined {
  const open = items.filter(
    i => i.goal.activity === 'read' && i.window.phase === 'active',
  );
  for (const kind of PERIOD_ORDER) {
    for (const unit of UNIT_ORDER) {
      const found = open.find(
        i => i.goal.period?.kind === kind && i.goal.unit === unit,
      );
      if (found) return found;
    }
  }
  return undefined;
}
const MET_TEXT_MS = 4000;
/** The flash in the immersive mode: the old count shows for this time. */
const FLASH_LEAD_MS = 400;
/** The ring fills before the check and "Goal met" replace it. */
const FLASH_FILL_MS = 350;
/** The time that the new count stays on the screen. */
const FLASH_STAY_MS: Record<ReaderMoment, number> = {met: 2400, past: 1300};

interface GoalsReaderPillProps {
  /** The ayah card is open: no pill, and its moments wait. */
  hidden: boolean;
  /** The immersive mode: the pill shows only as a short flash. */
  immersive: boolean;
  /** The chrome fade (overlayAnimatedStyle of components/mushaf/main.tsx). */
  animatedStyle?: React.ComponentProps<typeof Animated.View>['style'];
}

export function GoalsReaderPill(props: GoalsReaderPillProps) {
  if (!isGoalsOn()) return null;
  return <GoalsReaderPillGate {...props} />;
}

/** No read goal (the most common case): no pill, and no animation hooks. */
function GoalsReaderPillGate(props: GoalsReaderPillProps) {
  const hasReadGoal = useGoalsStore(s =>
    s.goals.some(g => g.activity === 'read'),
  );
  return hasReadGoal ? <GoalsReaderPillInner {...props} /> : null;
}

/** What the pill shows now, and the timers of its two moments. */
function usePillMoments(
  seen: SeenProgress | null,
  progress: GoalProgress | undefined,
  hidden: boolean,
  immersive: boolean,
): {shown: GoalProgress | undefined; flash: boolean; showMet: boolean} {
  const {t} = useTranslation('qariah');
  const [flash, setFlash] = useState(false);
  const [showMet, setShowMet] = useState(false);
  /** The count of the flash while it is not the count of now. */
  const [held, setHeld] = useState<GoalProgress | null>(null);
  const last = useRef<{seen: SeenProgress; progress: GoalProgress} | null>(
    null,
  );
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // Through refs: a language or chrome change must not start the effect again.
  const tRef = useRef(t);
  tRef.current = t;
  const immersiveRef = useRef(immersive);
  immersiveRef.current = immersive;

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);

  const key = seen
    ? `${seen.goalId}|${seen.target}|${seen.value}|${seen.met}`
    : '';
  useEffect(() => {
    if (!seen || !progress || hidden) return;
    const previous = last.current;
    last.current = {seen, progress};
    const moment = readerMoment(previous?.seen ?? null, seen);
    if (!moment || !previous) return;

    clearTimers();
    const after = (ms: number, run: () => void) => {
      timers.current.push(setTimeout(run, ms));
    };
    const signal = () => {
      lightHaptics();
      if (moment === 'met') {
        AccessibilityInfo.announceForAccessibility(tRef.current('goals.met'));
      }
    };
    if (!immersiveRef.current) {
      setFlash(false);
      setHeld(null);
      setShowMet(moment === 'met');
      signal();
      if (moment === 'met') after(MET_TEXT_MS, () => setShowMet(false));
      return;
    }
    setShowMet(false);
    setHeld(previous.progress);
    setFlash(true);
    after(FLASH_LEAD_MS, () => {
      signal();
      if (moment === 'past') {
        setHeld(null);
        return;
      }
      // The ring fills first; then the check and the words.
      setHeld({...progress, met: false});
      after(FLASH_FILL_MS, () => {
        setHeld(null);
        setShowMet(true);
      });
    });
    after(FLASH_LEAD_MS + FLASH_STAY_MS[moment], () => {
      setFlash(false);
      setShowMet(false);
    });
    // `key` stands for `seen` and `progress`: they are new objects each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, hidden]);

  return {shown: held ?? progress, flash, showMet};
}

function GoalsReaderPillInner({
  hidden,
  immersive,
  animatedStyle,
}: GoalsReaderPillProps) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {items} = useGoalsToday();
  const item = pillGoal(items);
  const {shown, flash, showMet} = usePillMoments(
    item
      ? {
          goalId: item.goal.id,
          target: item.goal.target,
          value: item.value,
          met: item.met,
          daily: isDaily(item.goal),
        }
      : null,
    item,
    hidden,
    immersive,
  );

  if (!item || !shown || hidden || (immersive && !flash)) return null;
  const {goal} = item;
  const cell = goalCell(t, goal, shown.value);

  return (
    <Animated.View
      // A flash and the chrome pill are two views: each has its own fade.
      key={immersive ? 'flash' : 'chrome'}
      pointerEvents="none"
      entering={immersive && !reduceMotion ? FadeIn.duration(250) : undefined}
      exiting={immersive && !reduceMotion ? FadeOut.duration(350) : undefined}
      style={[
        styles.wrap,
        {
          // Above the bottom bar. In the immersive mode there is no bar: a
          // flash goes beside the page number, below the last line of text.
          bottom:
            insets.bottom +
            (immersive
              ? moderateScale(10)
              : USE_GLASS
                ? glassPillOffset(insets.bottom)
                : moderateScale(76)),
          // Landscape: clear of the side navigation bar and the cutout.
          end:
            moderateScale(16) +
            (screenTreeIsRTL() ? insets.left : insets.right),
        },
        immersive ? null : animatedStyle,
      ]}>
      <View
        style={styles.pill}
        accessible
        accessibilityRole="text"
        accessibilityLabel={t(
          isDaily(goal) ? 'goals.a11y.readerPill' : 'goals.a11y.readerPillLong',
          {
            value: formatGoalNumber(shown.value),
            target: shortAmount(t, goal.unit, goal.target),
          },
        )}
        testID="goals-reader-pill">
        {shown.met ? (
          <Feather
            name="check"
            size={moderateScale(14)}
            color={theme.colors.text}
          />
        ) : (
          <GoalRing
            ratio={shown.ratio}
            size={moderateScale(14)}
            stroke={moderateScale(2.5)}
          />
        )}
        <Animated.Text
          key={showMet ? 'met' : cell}
          entering={reduceMotion ? undefined : FadeIn.duration(200)}
          style={[styles.text, showMet && styles.metText]}>
          {showMet ? t('goals.met') : cell}
        </Animated.Text>
      </View>
    </Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    wrap: {
      position: 'absolute',
      zIndex: 11,
    },
    pill: {
      height: moderateScale(24),
      borderRadius: moderateScale(12),
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(6),
      paddingStart: moderateScale(5),
      paddingEnd: moderateScale(8),
      backgroundColor: theme.colors.backgroundSecondary,
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.1).toString(),
    },
    text: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    metText: {fontFamily: theme.fonts.semiBold, color: theme.colors.text},
  });
