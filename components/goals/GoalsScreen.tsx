// @ai-generated
/**
 * The Goals screen (Goals MVP, #1839; design-spec.md §2). Two routes render
 * it: app/(tabs)/(d.settings)/goals.tsx (Settings › Goals) and
 * app/(tabs)/(a.home)/goals.tsx (the Today card on the Listen tab), so each
 * entry goes back to its own tab.
 */
import React, {useCallback, useMemo, useRef, useState} from 'react';
import {Pressable, ScrollView, Text, View} from 'react-native';
import {Stack, useFocusEffect} from 'expo-router';
import {Feather} from '@expo/vector-icons';
import {GlassView} from 'expo-glass-effect';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import {useBottomInset} from '@/hooks/useBottomInset';
import {USE_GLASS, useGlassColorScheme} from '@/hooks/useGlassProps';
import type {Theme} from '@/utils/themeUtils';
import {flipX} from '@/utils/rtl';
import {currentLanguage} from '@/i18n/language';
import {Button} from '@/components/Button';
import {isQariahFeatureEnabled} from '@/config/qariahFeatureFlags';
import {useGoalsStore, MAX_GOALS} from '@/services/goals/store';
import {daysInARow, lastSevenDays} from '@/services/goals/progress';
import {useGoalsLiveStore} from '@/services/goals/liveState';
import {requestGoalsSync} from '@/services/goals/syncRunner';
import {
  APP_NAME,
  formatGoalNumber,
  goalName,
  goalSentence,
  shortAmount,
} from '@/services/goals/goalText';
import {GoalProgressBar} from './GoalProgressBar';
import {GoalSheet, type GoalSheetHandle} from './GoalSheet';
import {GoalsSyncRow, GoalsSyncSheet} from './GoalsSync';
import {useGoalsHydrated} from './GoalsTodayCard';
import {useGoalsToday} from './useGoalsToday';

const FALLBACK_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** The narrow weekday letter in the app language (0 = Sunday). */
function weekdayLetter(weekday: number): string {
  try {
    // 2026-01-04 is a Sunday.
    const date = new Date(2026, 0, 4 + weekday, 12);
    return new Intl.DateTimeFormat(currentLanguage, {weekday: 'narrow'}).format(
      date,
    );
  } catch {
    return FALLBACK_LETTERS[weekday] ?? '';
  }
}

export function GoalsScreen() {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = useMemo(() => createStyles(theme), [theme]);
  const bottomInset = useBottomInset();
  const glassColorScheme = useGlassColorScheme();
  const hydrated = useGoalsHydrated();
  const {today, items} = useGoalsToday();
  const goals = useGoalsStore(s => s.goals);
  const days = useGoalsStore(s => s.days);
  const listenTimings = useGoalsLiveStore(s => s.listenTimings);
  const sheet = useRef<GoalSheetHandle>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const syncOn = isQariahFeatureEnabled('goalsSync');

  useFocusEffect(
    useCallback(() => {
      if (syncOn) void requestGoalsSync();
    }, [syncOn]),
  );

  const week = useMemo(
    // `today` changes the window when the day changes.
    () => lastSevenDays(goals, days, new Date()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [goals, days, today],
  );
  const run = useMemo(
    () => daysInARow(goals, days, new Date()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [goals, days, today],
  );
  const metDays = week.filter(d => d.met).length;

  const renderCard = (children: React.ReactNode, style?: object) =>
    USE_GLASS ? (
      <GlassView
        style={[styles.card, style]}
        glassEffectStyle="regular"
        colorScheme={glassColorScheme}>
        {children}
      </GlassView>
    ) : (
      <View style={[styles.card, style]}>{children}</View>
    );

  const syncRow = syncOn
    ? renderCard(
        <GoalsSyncRow onPress={() => setSyncOpen(true)} />,
        styles.syncCard,
      )
    : null;

  const header = (
    <Stack.Screen
      options={{
        title: t('goals.title'),
        headerTintColor: theme.colors.text,
        headerTitleStyle: {
          fontFamily: 'Manrope-SemiBold',
          color: theme.colors.text,
        },
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        // The Listen stack makes each header transparent; with no glass the
        // page needs a plain header, as in Settings.
        headerTransparent: USE_GLASS,
        headerStyle: USE_GLASS
          ? {backgroundColor: 'transparent'}
          : {backgroundColor: theme.colors.background},
      }}
    />
  );

  if (!hydrated) {
    return <View style={styles.container}>{header}</View>;
  }

  return (
    <View style={styles.container}>
      {header}
      <ScrollView
        style={styles.scroll}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.scrollContent,
          {paddingBottom: bottomInset + moderateScale(40)},
        ]}
        accessible={false}
        testID="goals-screen">
        {items.length === 0 ? (
          <View style={styles.empty} accessible={false}>
            <View style={styles.emptyCircle}>
              <Feather
                name="target"
                size={moderateScale(26)}
                color={Color(theme.colors.text).alpha(0.7).toString()}
              />
            </View>
            <Text style={styles.title}>{t('goals.empty.title')}</Text>
            <Text style={styles.emptyBody}>
              {t('goals.empty.body', APP_NAME)}
            </Text>
            <Button
              title={t('goals.new')}
              onPress={() => sheet.current?.open()}
              size="large"
              backgroundColor={theme.colors.text}
              textColor={theme.colors.background}
              borderRadius={moderateScale(14)}
              icon={
                <Feather
                  name="plus"
                  size={moderateScale(18)}
                  color={theme.colors.background}
                />
              }
              style={styles.emptyButton}
              testID="goals-empty-new"
            />
          </View>
        ) : (
          <>
            {items.map(({goal, progress}) => {
              const value = formatGoalNumber(progress.value);
              const target = shortAmount(t, goal.unit, goal.target);
              const showNoTimings =
                goal.activity === 'listen' &&
                goal.unit === 'ayahs' &&
                listenTimings === 'no';
              return (
                <Pressable
                  key={goal.id}
                  onPress={() => sheet.current?.open(goal)}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    progress.met
                      ? 'goals.a11y.goalCardMet'
                      : 'goals.a11y.goalCard',
                    {goal: goalName(t, goal), value, target},
                  )}
                  accessibilityHint={t('goals.a11y.editHint')}
                  style={({pressed}) => [
                    styles.goalCard,
                    pressed && styles.pressed,
                  ]}
                  testID={`goal-card-${goal.activity}-${goal.unit}`}>
                  <View style={styles.goalRow}>
                    <Feather
                      name={
                        goal.activity === 'listen' ? 'headphones' : 'book-open'
                      }
                      size={moderateScale(18)}
                      color={Color(theme.colors.text).alpha(0.7).toString()}
                    />
                    <Text style={styles.goalTitle} numberOfLines={1}>
                      {goalSentence(t, goal)}
                    </Text>
                    {progress.met ? (
                      <View style={styles.badge}>
                        <Feather
                          name="check"
                          size={moderateScale(12)}
                          color={theme.colors.text}
                        />
                        <Text style={styles.badgeText}>{t('goals.met')}</Text>
                      </View>
                    ) : null}
                    <View style={styles.spacer} />
                    <Feather
                      name="chevron-right"
                      size={moderateScale(16)}
                      color={Color(theme.colors.text).alpha(0.55).toString()}
                      style={flipX}
                    />
                  </View>
                  <GoalProgressBar ratio={progress.ratio} />
                  <Text style={styles.caption} numberOfLines={2}>
                    {t('goals.progress', {value, target})}
                    {showNoTimings ? ` · ${t('goals.noTimings')}` : ''}
                  </Text>
                </Pressable>
              );
            })}
            {goals.length < MAX_GOALS ? (
              <Pressable
                onPress={() => sheet.current?.open()}
                accessibilityRole="button"
                style={({pressed}) => [
                  styles.newRow,
                  pressed && styles.pressed,
                ]}
                testID="goals-new">
                <Feather
                  name="plus"
                  size={moderateScale(18)}
                  color={theme.colors.text}
                />
                <Text style={styles.label}>{t('goals.new')}</Text>
              </Pressable>
            ) : (
              <Text style={[styles.caption, styles.centered]}>
                {t('goals.limit', {num: formatGoalNumber(MAX_GOALS)})}
              </Text>
            )}
            {renderCard(
              <View style={styles.weekInner}>
                <Text style={styles.label}>{t('goals.week.title')}</Text>
                <View
                  style={styles.weekRow}
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={t('goals.week.daysMet', {
                    num: formatGoalNumber(metDays),
                  })}>
                  {week.map(day => (
                    <View key={day.day} style={styles.dayCol}>
                      <View
                        style={[
                          styles.dayCircle,
                          day.met
                            ? styles.dayMet
                            : day.isToday
                              ? styles.dayToday
                              : styles.dayMissed,
                        ]}>
                        {day.met ? (
                          <Feather
                            name="check"
                            size={moderateScale(14)}
                            color={theme.colors.background}
                          />
                        ) : null}
                      </View>
                      <Text
                        style={[
                          styles.caption,
                          day.isToday && styles.todayLetter,
                        ]}>
                        {weekdayLetter(day.weekday)}
                      </Text>
                    </View>
                  ))}
                </View>
                <Text style={styles.label}>
                  {t('goals.week.daysMet', {num: formatGoalNumber(metDays)})}
                  {run >= 2 ? ` · ${t('goals.week.run', {count: run})}` : ''}
                </Text>
                <Text style={styles.caption}>{t('goals.week.rule')}</Text>
              </View>,
            )}
          </>
        )}
        {syncRow}
      </ScrollView>
      <GoalSheet ref={sheet} />
      {syncOn ? (
        <GoalsSyncSheet visible={syncOpen} onClose={() => setSyncOpen(false)} />
      ) : null}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    container: {flex: 1, backgroundColor: theme.colors.background},
    scroll: {flex: 1},
    scrollContent: {
      paddingHorizontal: moderateScale(16),
      paddingTop: moderateScale(4),
      gap: moderateScale(10),
    },
    card: {
      borderRadius: moderateScale(14),
      overflow: 'hidden',
      backgroundColor: USE_GLASS
        ? undefined
        : Color(theme.colors.text).alpha(0.04).toString(),
      borderWidth: USE_GLASS ? 0 : 1,
      borderColor: USE_GLASS
        ? undefined
        : Color(theme.colors.text).alpha(0.06).toString(),
    },
    syncCard: {marginTop: moderateScale(6)},
    goalCard: {
      minHeight: moderateScale(80),
      paddingVertical: moderateScale(12),
      paddingHorizontal: moderateScale(14),
      borderRadius: moderateScale(14),
      backgroundColor: Color(theme.colors.text).alpha(0.04).toString(),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.06).toString(),
      gap: moderateScale(8),
    },
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    goalRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(10),
    },
    goalTitle: {
      flexShrink: 1,
      fontSize: moderateScale(14),
      lineHeight: moderateScale(18),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      textAlign: 'left',
    },
    spacer: {flex: 1},
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(4),
      paddingHorizontal: moderateScale(6),
      paddingVertical: moderateScale(2),
      borderRadius: moderateScale(6),
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    badgeText: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.text,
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
      fontVariant: ['tabular-nums'],
    },
    centered: {textAlign: 'center', paddingVertical: moderateScale(8)},
    newRow: {
      height: moderateScale(48),
      borderRadius: moderateScale(14),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.2).toString(),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: moderateScale(8),
    },
    weekInner: {
      paddingVertical: moderateScale(12),
      paddingHorizontal: moderateScale(14),
      gap: moderateScale(10),
    },
    weekRow: {flexDirection: 'row'},
    dayCol: {flex: 1, alignItems: 'center', gap: moderateScale(6)},
    dayCircle: {
      width: moderateScale(24),
      height: moderateScale(24),
      borderRadius: moderateScale(12),
      alignItems: 'center',
      justifyContent: 'center',
    },
    dayMet: {backgroundColor: theme.colors.text},
    dayMissed: {
      borderWidth: 1.5,
      borderColor: Color(theme.colors.text).alpha(0.25).toString(),
    },
    dayToday: {
      borderWidth: 1.5,
      borderStyle: 'dashed',
      borderColor: Color(theme.colors.text).alpha(0.55).toString(),
    },
    todayLetter: {fontFamily: theme.fonts.bold, color: theme.colors.text},
    empty: {
      alignItems: 'center',
      paddingTop: moderateScale(28),
      paddingBottom: moderateScale(12),
      gap: moderateScale(12),
    },
    emptyCircle: {
      width: moderateScale(56),
      height: moderateScale(56),
      borderRadius: moderateScale(28),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    title: {
      fontSize: moderateScale(18),
      lineHeight: moderateScale(24),
      fontFamily: theme.fonts.bold,
      color: theme.colors.text,
      textAlign: 'center',
    },
    emptyBody: {
      maxWidth: moderateScale(300),
      fontSize: moderateScale(14),
      lineHeight: moderateScale(20),
      fontFamily: theme.fonts.regular,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    emptyButton: {alignSelf: 'stretch', height: moderateScale(50)},
  });
