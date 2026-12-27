// @ai-generated
/**
 * The Today card on the Listen tab (Goals MVP, #1839; design-spec.md §1).
 * ListenTabTopGrid.tsx (a Qariah file) renders it under the "Browse by"
 * card. With goals: one ring for each goal, and a tap opens the Goals screen.
 * With a longer goal (#2076) each ring has a line with its time or its pace.
 * With no goal: the first-run card, which opens the goal sheet and can be
 * hidden. Hidden and no goal: nothing.
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Link, type Href} from 'expo-router';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {flipX} from '@/utils/rtl';
import {formatList} from '@/i18n/qariahList';
import {localizeDigits} from '@/i18n/format';
import {isGoalsOn} from '@/services/goals/goalsSwitch';
import {useGoalsStore} from '@/services/goals/store';
import {isDaily} from '@/services/goals/period';
import type {GoalProgress} from '@/services/goals/types';
import {
  APP_NAME,
  formatGoalNumber,
  goalDate,
  kindLabel,
  paceLine,
  ringLine,
  shortAmount,
  timeLeft,
} from '@/services/goals/goalText';
import {GoalRing} from './GoalRing';
import type {GoalSheetHandle} from './GoalSheet';
import {useGoalsToday} from './useGoalsToday';

export const GOALS_LISTEN_HREF = '/(tabs)/(a.home)/goals' as Href;

/** True once the stored goals have loaded (no first-run flash). */
export function useGoalsHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() =>
    useGoalsStore.persist.hasHydrated(),
  );
  useEffect(() => {
    if (hydrated) return;
    return useGoalsStore.persist.onFinishHydration(() => setHydrated(true));
  }, [hydrated]);
  return hydrated;
}

export function GoalsTodayCard() {
  if (!isGoalsOn()) return null;
  return <GoalsTodayCardInner />;
}

function GoalsTodayCardInner() {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const [pressed, setPressed] = useState(false);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const hydrated = useGoalsHydrated();
  const cardHidden = useGoalsStore(s => s.cardHidden);
  const {items: all} = useGoalsToday();
  // An ended goal shows on the Goals screen only.
  const items = all.filter(i => i.window.phase !== 'ended');
  const sheet = useRef<GoalSheetHandle>(null);
  // The sheet (and the action-sheet library) loads on the first tap only.
  const [sheetMounted, setSheetMounted] = useState(false);
  useEffect(() => {
    if (sheetMounted) sheet.current?.open();
  }, [sheetMounted]);
  const openSheet = () => {
    if (sheetMounted) sheet.current?.open();
    else setSheetMounted(true);
  };
  const GoalSheet = sheetMounted
    ? (require('./GoalSheet') as typeof import('./GoalSheet')).GoalSheet
    : null;

  if (!hydrated) return null;

  if (items.length === 0) {
    if (cardHidden || all.length > 0) return null;
    return (
      <View style={[styles.card, styles.firstRun]} accessible={false}>
        <Pressable
          onPress={openSheet}
          accessibilityRole="button"
          accessibilityLabel={`${t('goals.empty.title')}. ${t(
            'goals.card.emptyBody',
            APP_NAME,
          )}`}
          style={({pressed}) => [styles.firstMain, pressed && styles.pressed]}
          testID="goals-first-run">
          <View style={styles.targetCircle}>
            <Feather
              name="target"
              size={moderateScale(20)}
              color={Color(theme.colors.text).alpha(0.7).toString()}
            />
          </View>
          <View style={styles.firstText}>
            <Text style={styles.label}>{t('goals.empty.title')}</Text>
            <Text style={styles.caption} numberOfLines={2}>
              {t('goals.card.emptyBody', APP_NAME)}
            </Text>
          </View>
        </Pressable>
        <Pressable
          onPress={() => useGoalsStore.getState().setCardHidden(true)}
          accessibilityRole="button"
          accessibilityLabel={t('goals.a11y.hideCard')}
          style={({pressed}) => [styles.hide, pressed && styles.pressed]}
          testID="goals-first-run-hide">
          <Feather
            name="x"
            size={moderateScale(18)}
            color={Color(theme.colors.text).alpha(0.55).toString()}
          />
        </Pressable>
        {GoalSheet ? <GoalSheet ref={sheet} /> : null}
      </View>
    );
  }

  const longer = items.some(i => !isDaily(i.goal));
  const itemLabel = (item: GoalProgress) => {
    const {goal, window, met} = item;
    const amount = t(met ? 'goals.a11y.cardGoalMet' : 'goals.a11y.cardGoal', {
      kind: kindLabel(t, goal.activity),
      value: formatGoalNumber(item.value),
      target: shortAmount(t, goal.unit, goal.target),
    });
    if (isDaily(goal)) {
      return longer ? `${amount}, ${t('goals.card.title')}` : amount;
    }
    const when =
      window.phase === 'future'
        ? t('goals.starts', {date: goalDate(window.start, 'full')})
        : timeLeft(t, window);
    return [amount, when, paceLine(t, item)].filter(Boolean).join(', ');
  };
  const label = [t('goals.a11y.card'), formatList(items.map(itemLabel))].join(
    '. ',
  );

  return (
    <View style={styles.outer}>
      <Link href={GOALS_LISTEN_HREF} asChild>
        <Pressable
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t('goals.a11y.cardHint')}
          // A `Link asChild` (Slot) rejects an array style (SDK 58): flatten it.
          style={StyleSheet.flatten([
            styles.cardInner,
            pressed && styles.cardPressed,
          ])}
          testID="goals-today-card">
          <View style={styles.header}>
            <Text style={styles.label}>
              {t(longer ? 'goals.card.titleLong' : 'goals.card.title')}
            </Text>
            <View style={styles.headerEnd}>
              <Text style={styles.caption}>{t('goals.title')}</Text>
              <Feather
                name="chevron-right"
                size={moderateScale(14)}
                color={Color(theme.colors.text).alpha(0.55).toString()}
                style={flipX}
              />
            </View>
          </View>
          <View style={styles.rings}>
            {items.map(item => (
              <View key={item.goal.id} style={styles.ringCol}>
                <GoalRing
                  ratio={item.ratio}
                  pace={item.pace?.ratio}
                  size={moderateScale(40)}
                  stroke={moderateScale(4)}>
                  <Feather
                    name={
                      item.met
                        ? 'check'
                        : item.goal.activity === 'listen'
                          ? 'headphones'
                          : 'book-open'
                    }
                    size={moderateScale(16)}
                    color={
                      item.met
                        ? theme.colors.text
                        : Color(theme.colors.text).alpha(0.7).toString()
                    }
                  />
                </GoalRing>
                <Text style={styles.cell} numberOfLines={1}>
                  {item.window.phase === 'future' ? null : (
                    <>
                      <Text style={styles.cellValue}>
                        {localizeDigits(formatGoalNumber(item.value))}
                      </Text>
                      {'\u00a0/\u00a0'}
                    </>
                  )}
                  {shortAmount(t, item.goal.unit, item.goal.target)}
                </Text>
                {longer ? (
                  <Text style={styles.cell} numberOfLines={1}>
                    {ringLine(t, item)}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        </Pressable>
      </Link>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    outer: {
      marginHorizontal: moderateScale(16),
      marginBottom: moderateScale(16),
    },
    card: {
      marginHorizontal: moderateScale(16),
      marginBottom: moderateScale(16),
      borderRadius: moderateScale(14),
      backgroundColor: Color(theme.colors.text).alpha(0.04).toString(),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    cardInner: {
      minHeight: moderateScale(116),
      padding: moderateScale(14),
      borderRadius: moderateScale(14),
      backgroundColor: Color(theme.colors.text).alpha(0.04).toString(),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    cardPressed: {
      transform: [{scale: 0.97}],
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    header: {
      height: moderateScale(18),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: moderateScale(10),
    },
    headerEnd: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(2),
    },
    label: {
      fontSize: moderateScale(14),
      lineHeight: moderateScale(18),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      textAlign: 'left',
    },
    caption: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      textAlign: 'left',
    },
    rings: {
      flexDirection: 'row',
      gap: moderateScale(8),
      maxWidth: moderateScale(420),
    },
    ringCol: {flex: 1, alignItems: 'center', gap: moderateScale(4)},
    cell: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    cellValue: {fontFamily: theme.fonts.bold, color: theme.colors.text},
    firstRun: {
      flexDirection: 'row',
      minHeight: moderateScale(68),
      overflow: 'hidden',
    },
    firstMain: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(12),
      padding: moderateScale(14),
      paddingEnd: moderateScale(4),
    },
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    targetCircle: {
      width: moderateScale(40),
      height: moderateScale(40),
      borderRadius: moderateScale(20),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    firstText: {flex: 1, gap: moderateScale(2)},
    hide: {
      width: moderateScale(44),
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
