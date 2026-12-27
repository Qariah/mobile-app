// @ai-generated
/**
 * The goal editor (Goals MVP, #1839; design-spec.md §3). It opens from a
 * ref, so the upstream sheet registry (components/sheets/sheets.tsx) does not
 * change. The title is the goal in words and changes with each choice. A longer
 * goal (#2076) has more rows; its calendar is a page of the same sheet. The
 * button stays at the bottom, and the rest scrolls.
 */
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import type {ActionSheetRef} from 'react-native-actions-sheet';
import {
  initialWindowMetrics,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import ActionSheet, {
  type AdaptiveActionSheetProps,
} from '@/components/sheets/AdaptiveActionSheet';
import {SheetFooter, SheetScrollView} from '@/components/sheets/SheetGestures';
import {NativeSegmentedControl} from '@/components/native/NativeSegmentedControl';
import {NativeSwitch} from '@/components/native/NativeSwitch';
import {Button} from '@/components/Button';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useResponsive} from '@/hooks/useResponsive';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {flipX} from '@/utils/rtl';
import {localizeDigits} from '@/i18n/format';
import {showToast} from '@/utils/toastUtils';
import {addDays, dayKey} from '@/services/goals/calendar';
import {
  clampAmount,
  firstFreeGoal,
  presetsFor,
} from '@/services/goals/goalOptions';
import {
  APP_NAME,
  formatGoalNumber,
  goalDate,
  goalSentence,
} from '@/services/goals/goalText';
import {
  DEFAULT_PERIOD_DAYS,
  goalWindow,
  isEnded,
  MAX_PERIOD_DAYS,
  minDays,
  startLimits,
  WEEK_DAYS,
} from '@/services/goals/period';
import {
  ramadanEnd,
  ramadanForButton,
  ramadanOfPeriod,
  ramadanPeriod,
  type Ramadan,
} from '@/services/goals/ramadan';
import {
  findSameGoal,
  MAX_GOALS,
  openGoals,
  useGoalsStore,
} from '@/services/goals/store';
import {
  UNITS_FOR_ACTIVITY,
  type Goal,
  type GoalActivity,
  type GoalPeriod,
  type GoalPeriodKind,
  type GoalUnit,
} from '@/services/goals/types';
import {GoalCalendar} from './GoalCalendar';
import {goalButton} from './goalButton';
import {GoalStepper} from './GoalStepper';
import {StepButton} from './StepButton';
import {useTodayKey} from './useGoalsToday';

export interface GoalSheetHandle {
  /** Opens the sheet: a new goal, or the editor of `goal`. */
  open: (goal?: Goal) => void;
  /** Opens a new goal with the dates of Ramadan (the Ramadan notice). */
  openRamadan: (ramadan: Ramadan) => void;
}

/** What the person sets in the sheet. A daily goal keeps no period. */
interface Draft {
  activity: GoalActivity;
  unit: GoalUnit;
  target: number;
  every: Every;
  start: string;
  days: number;
  repeat: boolean;
}

type Every = 'daily' | GoalPeriodKind;

const ACTIVITIES: GoalActivity[] = ['listen', 'read'];
const EVERY: Every[] = ['daily', 'weekly', 'custom'];

/** The goals that the Ramadan notice offers: the first one that is free. */
const RAMADAN_GOALS = [
  {activity: 'read', unit: 'juz', target: 30},
  {activity: 'listen', unit: 'minutes', target: 900},
  {activity: 'read', unit: 'pages', target: 300},
] as const;

/** The parts of the sheet around its scroll view: the handle and the button. */
const FRAME_HEIGHT = 12.5 + moderateScale(8 + 12 + 50 + 12);
// The library's CloseRequestType, which its entry does not export.
type CloseRequest = Parameters<
  NonNullable<AdaptiveActionSheetProps['onRequestClose']>
>[0];
const BACK_PRESS = 1 as CloseRequest;

const IS_IOS = Platform.OS === 'ios';

/** The dimmed strip above the sheet: a tap on it closes the sheet. */
const DIMMED_STRIP = 48;

function draftOf(goal: Goal, today: string): Draft {
  const window = goalWindow(goal, today);
  return {
    activity: goal.activity,
    unit: goal.unit,
    target: goal.target,
    every: goal.period?.kind ?? 'daily',
    // A goal that repeats shows its period of now; an ended goal starts again.
    start: window.phase === 'ended' ? today : window.start,
    days: goal.period ? goal.period.days : DEFAULT_PERIOD_DAYS,
    repeat: goal.period?.repeat ?? false,
  };
}

function periodOf(draft: Draft): GoalPeriod | undefined {
  const {every, start, days, repeat} = draft;
  if (every === 'daily') return undefined;
  return every === 'weekly'
    ? {kind: 'weekly', start, days: WEEK_DAYS, repeat: true}
    : {kind: 'custom', start, days, repeat};
}

export const GoalSheet = forwardRef<GoalSheetHandle>(
  function GoalSheet(_props, ref) {
    const {theme} = useTheme();
    const {t} = useTranslation('qariah');
    const insets = useSafeAreaInsets();
    const {height: windowHeight, isTablet} = useResponsive();
    // On an iPhone the inset of a tab screen holds the tab bar, and the sheet
    // covers it: only the home indicator counts.
    const iosBottom = initialWindowMetrics?.insets.bottom ?? 0;
    const bottom = IS_IOS ? iosBottom : insets.bottom;
    const styles = useMemo(() => createStyles(theme), [theme]);
    const sheet = useRef<ActionSheetRef>(null);
    const scroll = useRef<ScrollViewInstance>(null);
    const goals = useGoalsStore(s => s.goals);
    const today = useTodayKey();

    const [editing, setEditing] = useState<Goal | null>(null);
    const [draft, setDraft] = useState<Draft>(() => ({
      ...firstFreeGoal([]),
      every: 'daily',
      start: today,
      days: DEFAULT_PERIOD_DAYS,
      repeat: false,
    }));
    /** The day of the calendar page; null while the page is closed. */
    const [day, setDay] = useState<string | null>(null);

    const show = (goal: Goal | null, next: Draft) => {
      setEditing(goal);
      setDraft(next);
      setDay(null);
      sheet.current?.show();
    };
    useImperativeHandle(ref, () => ({
      open: (goal?: Goal) => {
        // Not `today` of the render: the sheet can stay mounted over midnight.
        const now = dayKey(new Date());
        if (goal) {
          show(goal, draftOf(goal, now));
          return;
        }
        show(null, {
          ...firstFreeGoal(useGoalsStore.getState().goals),
          every: 'daily',
          start: now,
          days: DEFAULT_PERIOD_DAYS,
          repeat: false,
        });
      },
      openRamadan: ramadan => {
        const period = ramadanPeriod(ramadan);
        const now = dayKey(new Date());
        const all = useGoalsStore.getState().goals;
        const free =
          RAMADAN_GOALS.find(g => !findSameGoal(all, {...g, period}, now)) ??
          RAMADAN_GOALS[0];
        show(null, {
          ...free,
          every: 'custom',
          start: period.start,
          days: period.days,
          repeat: false,
        });
      },
    }));

    // The amount is the last control: keep it above the keyboard.
    useEffect(() => {
      const sub = Keyboard.addListener('keyboardDidShow', () =>
        scroll.current?.scrollToEnd({animated: true}),
      );
      return () => sub.remove();
    }, []);

    const {activity, unit, target, every, start, days, repeat} = draft;
    const change = (patch: Partial<Draft>) =>
      setDraft(prev => ({...prev, ...patch}));

    const units = UNITS_FOR_ACTIVITY[activity];
    const kind = every === 'daily' ? undefined : every;
    const period = periodOf(draft);
    const periodDays = period?.days ?? 1;
    const past = start < today;
    const limits = kind ? startLimits(kind, days, repeat, today) : null;
    const input = {activity, unit, target, ...(period ? {period} : {})};
    const other = findSameGoal(goals, input, today, editing?.id);
    /** One more goal does not fit: a new one, or an ended one again. */
    const full =
      !other &&
      (!editing || isEnded(editing, today)) &&
      openGoals(goals, today).length >= MAX_GOALS;

    const ramadan = every === 'custom' ? ramadanForButton(today) : null;
    const ramadanOn =
      !!ramadan && !repeat && start === ramadan.start && days === ramadan.days;

    const chooseActivity = (index: number) => {
      const next = ACTIVITIES[index];
      if (!next || next === activity) return;
      const nextUnit = UNITS_FOR_ACTIVITY[next][0];
      change({
        activity: next,
        unit: nextUnit,
        target: presetsFor(nextUnit, kind)[1],
      });
    };

    const chooseUnit = (index: number) => {
      const next = units[index];
      if (!next || next === unit) return;
      change({unit: next, target: presetsFor(next, kind)[1]});
    };

    const chooseEvery = (index: number) => {
      const next = EVERY[index];
      if (!next || next === every) return;
      const nextDays =
        next === 'daily' ? 1 : next === 'weekly' ? WEEK_DAYS : days;
      const range =
        next === 'daily' ? null : startLimits(next, days, repeat, today);
      const keepStart =
        !ramadanOn && !!range && start >= range.min && start <= range.max;
      change({
        every: next,
        start: keepStart ? start : today,
        // The same pace: 20 minutes each day is 140 minutes each week.
        target: clampAmount(unit, (target / periodDays) * nextDays, nextDays),
      });
    };

    const chooseDays = (direction: 1 | -1) => {
      // A long press goes on after the button is disabled: keep the limits.
      const next = Math.min(
        MAX_PERIOD_DAYS,
        Math.max(minDays(start, repeat, today), days + direction),
      );
      change({days: next, target: clampAmount(unit, target, next)});
    };

    const toggleRepeat = () => {
      // With no repeat, the period of now is the only one.
      if (repeat && period) {
        change({repeat: false, start: goalWindow({period}, today).start});
      } else change({repeat: true});
    };

    const toggleRamadan = () => {
      if (!ramadan) return;
      const next = ramadanOn
        ? {start: today, days: DEFAULT_PERIOD_DAYS}
        : {start: ramadan.start, days: ramadan.days};
      change({
        ...next,
        repeat: false,
        target: clampAmount(unit, target, next.days),
      });
    };

    const close = useCallback(() => {
      Keyboard.dismiss();
      sheet.current?.hide();
    }, []);

    const save = () => {
      if (full) return;
      const store = useGoalsStore.getState();
      if (other) {
        // One goal for each kind, unit and period: change the one that exists.
        store.updateGoal(other.id, input);
        if (editing) store.removeGoal(editing.id);
      } else if (editing) {
        store.updateGoal(editing.id, input);
      } else {
        store.addGoal(input);
      }
      close();
    };

    const remove = () => {
      if (!editing) return;
      useGoalsStore.getState().removeGoal(editing.id);
      close();
      showToast(t('goals.deleted'));
    };

    const unitLabels: Record<GoalUnit, string> = {
      minutes: t('goals.unit.minutes'),
      ayahs: t('goals.unit.ayahs'),
      pages: t('goals.unit.pages'),
      juz: t('goals.unit.juz'),
    };

    const periodNote = () => {
      const counted = past
        ? t('goals.sheet.counted', {
            ...APP_NAME,
            date: goalDate(start, every === 'weekly' ? 'weekday' : 'long'),
          })
        : null;
      const parts =
        every === 'weekly'
          ? [
              t('goals.sheet.weekRuns', {
                first: goalDate(start, 'weekday'),
                last: goalDate(addDays(start, WEEK_DAYS - 1), 'weekday'),
              }),
              counted,
            ]
          : [
              repeat
                ? t('goals.sheet.startsAgain', {count: days})
                : t('goals.sheet.ends', {
                    date: goalDate(addDays(start, days - 1), 'long'),
                  }),
              counted,
              ramadanOfPeriod(period) ? t('goals.sheet.ramadanNote') : null,
            ];
      return parts.filter(Boolean).join(' ');
    };

    const daysText = t('goals.sheet.days', {count: days});
    const startText = goalDate(start, 'row');

    const editPage = (
      <View accessible={false} style={styles.stack} testID="goal-sheet">
        <Text style={styles.title} accessibilityRole="header">
          {goalSentence(t, input)}
        </Text>
        <NativeSegmentedControl
          values={[t('goals.kind.listen'), t('goals.kind.read')]}
          selectedIndex={ACTIVITIES.indexOf(activity)}
          onChange={chooseActivity}
          accessibilityLabel={t('goals.a11y.kind')}
          style={styles.segment}
          testID="goal-sheet-kind"
        />
        <NativeSegmentedControl
          values={units.map(u => unitLabels[u])}
          selectedIndex={Math.max(0, units.indexOf(unit))}
          onChange={chooseUnit}
          accessibilityLabel={t('goals.a11y.unit')}
          style={styles.segment}
          testID="goal-sheet-unit"
        />
        <NativeSegmentedControl
          values={[
            t('goals.sheet.daily'),
            t('goals.sheet.weekly'),
            t('goals.sheet.custom'),
          ]}
          selectedIndex={EVERY.indexOf(every)}
          onChange={chooseEvery}
          accessibilityLabel={t('goals.a11y.every')}
          style={styles.segment}
          testID="goal-sheet-every"
        />
        {activity === 'listen' && unit === 'ayahs' ? (
          <Text style={styles.caption}>{t('goals.sheet.hintAyahs')}</Text>
        ) : null}
        {ramadan ? (
          <Pressable
            onPress={toggleRamadan}
            accessibilityRole="button"
            accessibilityState={{selected: ramadanOn}}
            style={({pressed}) => [
              styles.chip,
              ramadanOn && styles.chipOn,
              pressed && styles.pressed,
            ]}
            testID="goal-sheet-ramadan">
            {ramadanOn ? (
              <Feather
                name="check"
                size={moderateScale(16)}
                color={theme.colors.text}
              />
            ) : null}
            <Text style={styles.label}>
              {t('goals.sheet.ramadan', {
                start: goalDate(ramadan.start, 'short'),
                end: goalDate(ramadanEnd(ramadan), 'short'),
              })}
            </Text>
          </Pressable>
        ) : null}
        {kind ? (
          <View style={styles.rows} accessible={false}>
            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setDay(start);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('goals.a11y.startsOn', {date: startText})}
              style={({pressed}) => [styles.kv, pressed && styles.pressed]}
              testID="goal-sheet-starts">
              <Text style={[styles.label, styles.grow]}>
                {t('goals.sheet.starts')}
              </Text>
              <Text style={styles.label}>{startText}</Text>
              <Feather
                name="chevron-right"
                size={moderateScale(16)}
                color={Color(theme.colors.text).alpha(0.55).toString()}
                style={flipX}
              />
            </Pressable>
            {kind === 'custom' ? (
              <>
                <View style={[styles.kv, styles.kvNext, styles.kvStepper]}>
                  <Text style={[styles.label, styles.grow]}>
                    {t('goals.sheet.length')}
                  </Text>
                  <StepButton
                    direction={-1}
                    onStep={chooseDays}
                    disabled={days <= minDays(start, repeat, today)}
                    label={t('goals.a11y.daysLess')}
                    size={18}
                    style={styles.daysButton}
                    testID="goal-days-less"
                  />
                  <Text style={styles.label} accessibilityLiveRegion="polite">
                    {daysText}
                  </Text>
                  <StepButton
                    direction={1}
                    onStep={chooseDays}
                    disabled={days >= MAX_PERIOD_DAYS}
                    label={t('goals.a11y.daysMore')}
                    size={18}
                    style={styles.daysButton}
                    testID="goal-days-more"
                  />
                </View>
                <Pressable
                  onPress={toggleRepeat}
                  accessibilityRole="switch"
                  accessibilityState={{checked: repeat}}
                  accessibilityLabel={t('goals.sheet.repeat')}
                  style={({pressed}) => [
                    styles.kv,
                    styles.kvNext,
                    pressed && styles.pressed,
                  ]}
                  testID="goal-sheet-repeat">
                  <Text style={[styles.label, styles.grow]}>
                    {t('goals.sheet.repeat')}
                  </Text>
                  <View
                    pointerEvents="none"
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants">
                    <NativeSwitch
                      value={repeat}
                      onValueChange={toggleRepeat}
                      accessibilityLabel={t('goals.sheet.repeat')}
                    />
                  </View>
                </Pressable>
              </>
            ) : null}
          </View>
        ) : null}
        {kind ? <Text style={styles.caption}>{periodNote()}</Text> : null}
        <View style={styles.presets}>
          {presetsFor(unit, kind).map(preset => {
            const selected = preset === target;
            return (
              <Pressable
                key={preset}
                onPress={() =>
                  change({target: clampAmount(unit, preset, periodDays)})
                }
                accessibilityRole="radio"
                accessibilityState={{selected}}
                accessibilityLabel={goalSentence(t, {...input, target: preset})}
                style={[styles.preset, selected && styles.presetSelected]}
                testID={`goal-preset-${preset}`}>
                <Text
                  style={[
                    styles.presetText,
                    selected && styles.presetTextSelected,
                  ]}>
                  {localizeDigits(formatGoalNumber(preset))}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <GoalStepper
          unit={unit}
          value={target}
          days={periodDays}
          onChange={value => change({target: value})}
        />
        {other || full ? (
          <Text style={styles.caption}>
            {other
              ? t('goals.sheet.replace')
              : t('goals.limit', {num: formatGoalNumber(MAX_GOALS)})}
          </Text>
        ) : null}
        {editing ? (
          <Pressable
            onPress={remove}
            accessibilityRole="button"
            style={({pressed}) => [styles.delete, pressed && styles.pressed]}
            testID="goal-sheet-delete">
            <Feather
              name="trash-2"
              size={moderateScale(16)}
              color={theme.colors.error}
            />
            <Text style={styles.label}>{t('goals.sheet.delete')}</Text>
          </Pressable>
        ) : null}
      </View>
    );

    const datePage =
      day !== null && limits ? (
        <View accessible={false} style={styles.stack} testID="goal-sheet-date">
          <View style={styles.dateHeader}>
            <Pressable
              onPress={() => setDay(null)}
              accessibilityRole="button"
              accessibilityLabel={t('goals.a11y.back')}
              style={({pressed}) => [styles.back, pressed && styles.pressed]}
              testID="goal-date-back">
              <Feather
                name="arrow-left"
                size={moderateScale(22)}
                color={theme.colors.text}
                style={flipX}
              />
            </Pressable>
            <Text style={styles.title} accessibilityRole="header">
              {t('goals.sheet.starts')}
            </Text>
          </View>
          <GoalCalendar
            value={day}
            today={today}
            min={limits.min}
            max={limits.max}
            onChange={setDay}
          />
          <Text style={styles.caption}>
            {t('goals.sheet.pastDay', APP_NAME)}
          </Text>
        </View>
      ) : null;

    return (
      <ActionSheet
        ref={sheet}
        containerStyle={styles.sheetContainer}
        indicatorStyle={styles.indicator}
        gestureEnabled
        keyboardHandlerEnabled
        useBottomSafeAreaPadding={!IS_IOS}
        // The back button of Android closes the calendar page first.
        onRequestClose={type => {
          if (type !== BACK_PRESS || day === null) return true;
          setDay(null);
          return false;
        }}
        tabletPresentation="card">
        <SheetScrollView
          ref={scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          style={[
            styles.scroll,
            isTablet
              ? null
              : {
                  maxHeight:
                    windowHeight -
                    insets.top -
                    bottom -
                    FRAME_HEIGHT -
                    DIMMED_STRIP,
                },
          ]}
          contentContainerStyle={styles.content}>
          {datePage ?? editPage}
        </SheetScrollView>
        <SheetFooter
          style={[
            styles.footer,
            // On Android the library adds the inset.
            IS_IOS && !isTablet && {paddingBottom: moderateScale(12) + bottom},
          ]}>
          {day !== null ? (
            <Button
              title={t('goals.sheet.done')}
              onPress={() => {
                change({start: day});
                setDay(null);
              }}
              size="large"
              backgroundColor={theme.colors.text}
              textColor={theme.colors.background}
              borderRadius={moderateScale(14)}
              style={styles.primary}
              testID="goal-date-done"
            />
          ) : (
            <Button
              title={
                editing || other
                  ? t('goals.sheet.save')
                  : t('goals.sheet.start')
              }
              onPress={save}
              disabled={full}
              size="large"
              backgroundColor={theme.colors.text}
              textColor={theme.colors.background}
              borderRadius={moderateScale(14)}
              style={styles.primary}
              testID="goal-sheet-save"
            />
          )}
        </SheetFooter>
      </ActionSheet>
    );
  },
);

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    sheetContainer: {
      backgroundColor: theme.colors.background,
      borderTopLeftRadius: moderateScale(20),
      borderTopRightRadius: moderateScale(20),
      paddingTop: moderateScale(8),
    },
    indicator: {
      backgroundColor: Color(theme.colors.text).alpha(0.3).toString(),
      width: moderateScale(40),
      height: 2.5,
    },
    // It gives way when the keyboard makes the sheet shorter.
    scroll: {flexShrink: 1},
    content: {
      paddingHorizontal: moderateScale(20),
      paddingVertical: moderateScale(8),
    },
    footer: {
      paddingHorizontal: moderateScale(20),
      paddingTop: moderateScale(4),
      paddingBottom: moderateScale(12),
    },
    stack: {gap: moderateScale(12)},
    grow: {flex: 1},
    label: {
      fontSize: moderateScale(14),
      lineHeight: moderateScale(18),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      textAlign: 'left',
      fontVariant: ['tabular-nums'],
    },
    chip: {
      height: moderateScale(44),
      borderRadius: moderateScale(22),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: moderateScale(8),
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
      borderWidth: 1.5,
      borderColor: 'transparent',
    },
    chipOn: {borderColor: theme.colors.text},
    rows: {
      borderRadius: moderateScale(14),
      overflow: 'hidden',
      backgroundColor: Color(theme.colors.text).alpha(0.04).toString(),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    kv: {
      minHeight: moderateScale(48),
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(6),
      paddingStart: moderateScale(14),
      paddingEnd: moderateScale(12),
    },
    kvNext: {
      borderTopWidth: 1,
      borderTopColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    kvStepper: {gap: 0, paddingEnd: 0},
    daysButton: {width: moderateScale(44), height: moderateScale(48)},
    dateHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(2),
    },
    back: {
      width: moderateScale(44),
      height: moderateScale(44),
      marginStart: moderateScale(-10),
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: moderateScale(22),
    },
    title: {
      fontSize: moderateScale(18),
      lineHeight: moderateScale(24),
      fontFamily: theme.fonts.bold,
      color: theme.colors.text,
      textAlign: 'left',
    },
    segment: {minHeight: moderateScale(44)},
    caption: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      textAlign: 'left',
    },
    presets: {flexDirection: 'row', gap: moderateScale(8)},
    preset: {
      flex: 1,
      height: moderateScale(44),
      borderRadius: moderateScale(22),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    presetSelected: {backgroundColor: theme.colors.text},
    presetText: {
      fontSize: moderateScale(14),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      fontVariant: ['tabular-nums'],
    },
    presetTextSelected: {color: theme.colors.background},
    primary: {...goalButton, height: moderateScale(50), width: '100%'},
    delete: {
      height: moderateScale(44),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: moderateScale(8),
      borderRadius: moderateScale(14),
    },
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
  });
