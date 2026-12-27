// @ai-generated
/**
 * The Goals screen (Goals MVP, #1839; design-spec.md §2). Two routes render
 * it: app/(tabs)/(d.settings)/goals.tsx (Settings › Goals) and
 * app/(tabs)/(a.home)/goals.tsx (the Today card on the Listen tab), so each
 * entry goes back to its own tab.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Pressable, ScrollView, Text, View} from 'react-native';
import {Stack, useFocusEffect, useLocalSearchParams} from 'expo-router';
import {Feather} from '@expo/vector-icons';
import {GlassView} from 'expo-glass-effect';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import {useBottomInset} from '@/hooks/useBottomInset';
import {USE_GLASS, useGlassColorScheme} from '@/hooks/useGlassProps';
import type {Theme} from '@/utils/themeUtils';
import {Button} from '@/components/Button';
import {isGoalsSyncOn} from '@/services/goals/goalsSwitch';
import {useNotificationsHoldout} from '@/components/settings/notificationsSettingsItem';
import {MAX_GOALS, openGoals, useGoalsStore} from '@/services/goals/store';
import {hasRamadanGoal, ramadanForButton} from '@/services/goals/ramadan';
import {useGoalsLiveStore} from '@/services/goals/liveState';
import {requestGoalsSync} from '@/services/goals/syncRunner';
import {APP_NAME, formatGoalNumber} from '@/services/goals/goalText';
import {goalButton} from './goalButton';
import {GoalCard} from './GoalCard';
import {GoalSheet, type GoalSheetHandle} from './GoalSheet';
import {GoalsReminderRow} from './GoalsReminderRow';
import {GoalsSyncRow, GoalsSyncSheet} from './GoalsSync';
import {useGoalsHydrated} from './GoalsTodayCard';
import {useGoalsToday} from './useGoalsToday';

const SHEET_AFTER_PUSH_MS = 500;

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
  const syncOn = isGoalsSyncOn();
  const holdout = useNotificationsHoldout();

  useFocusEffect(
    useCallback(() => {
      useGoalsStore.getState().removeGoneGoals();
      if (syncOn) void requestGoalsSync();
    }, [syncOn]),
  );

  // The tap on a Ramadan notice (tapRouter.ts) opens the sheet, one time.
  const {ramadan: fromNotice} = useLocalSearchParams<{ramadan?: string}>();
  const invited = useRef(false);
  useEffect(() => {
    if (!hydrated || !fromNotice || invited.current) return;
    invited.current = true;
    const ramadan = ramadanForButton(today);
    if (
      !ramadan ||
      hasRamadanGoal(goals, ramadan) ||
      openGoals(goals, today).length >= MAX_GOALS
    ) {
      return;
    }
    // After the push of the screen: iOS drops a sheet that opens during it.
    setTimeout(() => sheet.current?.openRamadan(ramadan), SHEET_AFTER_PUSH_MS);
  }, [fromNotice, goals, hydrated, today]);

  const renderCard = (children: React.ReactNode) =>
    USE_GLASS ? (
      <GlassView
        style={styles.card}
        glassEffectStyle="regular"
        colorScheme={glassColorScheme}>
        {children}
      </GlassView>
    ) : (
      <View style={styles.card}>{children}</View>
    );

  const syncRow = syncOn
    ? renderCard(<GoalsSyncRow onPress={() => setSyncOpen(true)} />)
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
            {items.map(item => (
              <GoalCard
                key={item.goal.id}
                item={item}
                days={days}
                today={today}
                noTimings={
                  item.goal.activity === 'listen' &&
                  item.goal.unit === 'ayahs' &&
                  listenTimings === 'no'
                }
                onPress={() => sheet.current?.open(item.goal)}
              />
            ))}
            {openGoals(goals, today).length < MAX_GOALS ? (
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
            {holdout ? null : renderCard(<GoalsReminderRow />)}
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
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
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
    emptyButton: {
      ...goalButton,
      alignSelf: 'stretch',
      height: moderateScale(50),
    },
  });
