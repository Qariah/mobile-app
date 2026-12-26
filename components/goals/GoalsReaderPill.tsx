// @ai-generated
/**
 * The read-goal pill in the Mushaf reader chrome (Goals MVP, #1839;
 * design-spec.md §5): "12 / 20 pages". It shows only when a read goal
 * exists, takes no tap, and fades out with the chrome in the immersive mode.
 * When the goal is met it says "Goal met" for 4 seconds (one Light haptic,
 * one screen-reader announcement), then the number comes back with a check.
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AccessibilityInfo, View} from 'react-native';
import Animated, {FadeIn, useReducedMotion} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import {USE_GLASS} from '@/hooks/useGlassProps';
import type {Theme} from '@/utils/themeUtils';
import {lightHaptics} from '@/utils/haptics';
import {isQariahFeatureEnabled} from '@/config/qariahFeatureFlags';
import {
  formatGoalNumber,
  goalCell,
  shortAmount,
} from '@/services/goals/goalText';
import type {GoalUnit} from '@/services/goals/types';
import {useGoalsStore} from '@/services/goals/store';
import {GoalRing} from './GoalRing';
import {useGoalsToday} from './useGoalsToday';

const UNIT_ORDER: GoalUnit[] = ['pages', 'juz', 'ayahs'];
const MET_TEXT_MS = 4000;

interface GoalsReaderPillProps {
  /** The immersive mode or the ayah card: no pill. */
  hidden: boolean;
  /** The chrome fade (overlayAnimatedStyle of components/mushaf/main.tsx). */
  animatedStyle?: React.ComponentProps<typeof Animated.View>['style'];
}

export function GoalsReaderPill(props: GoalsReaderPillProps) {
  if (!isQariahFeatureEnabled('goals')) return null;
  return <GoalsReaderPillGate {...props} />;
}

/** No read goal (the most common case): no pill, and no animation hooks. */
function GoalsReaderPillGate(props: GoalsReaderPillProps) {
  const hasReadGoal = useGoalsStore(s =>
    s.goals.some(g => g.activity === 'read'),
  );
  return hasReadGoal ? <GoalsReaderPillInner {...props} /> : null;
}

function GoalsReaderPillInner({hidden, animatedStyle}: GoalsReaderPillProps) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {items} = useGoalsToday();
  const item = UNIT_ORDER.map(unit =>
    items.find(i => i.goal.activity === 'read' && i.goal.unit === unit),
  ).find(Boolean);
  const met = item?.progress.met ?? false;
  const [showMet, setShowMet] = useState(false);
  const wasMet = useRef<boolean | null>(null);
  // Through a ref: a language change must not cancel the 4 s timer.
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    // Only a change to met while the reader is open: not a goal met before.
    if (wasMet.current === false && met) {
      setShowMet(true);
      lightHaptics();
      AccessibilityInfo.announceForAccessibility(tRef.current('goals.met'));
      const timer = setTimeout(() => setShowMet(false), MET_TEXT_MS);
      wasMet.current = met;
      return () => clearTimeout(timer);
    }
    wasMet.current = met;
    return undefined;
  }, [met]);

  if (!item || hidden) return null;
  const {goal, progress} = item;
  const cell = goalCell(t, goal, progress.value);

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.wrap,
        {bottom: insets.bottom + moderateScale(USE_GLASS ? 64 : 76)},
        animatedStyle,
      ]}>
      <View
        style={styles.pill}
        accessible
        accessibilityRole="text"
        accessibilityLabel={t('goals.a11y.readerPill', {
          value: formatGoalNumber(progress.value),
          target: shortAmount(t, goal.unit, goal.target),
        })}
        testID="goals-reader-pill">
        {met ? (
          <Feather
            name="check"
            size={moderateScale(14)}
            color={theme.colors.text}
          />
        ) : (
          <GoalRing
            ratio={progress.ratio}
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
      end: moderateScale(16),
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
