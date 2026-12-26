// @ai-generated
/**
 * The goal editor (Goals MVP, #1839; design-spec.md §3). It opens from a
 * ref, so the upstream sheet registry (components/sheets/sheets.tsx) does not
 * change. The title is the goal in words and changes with each choice.
 */
import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {Keyboard, Pressable, Text, View} from 'react-native';
import type {ActionSheetRef} from 'react-native-actions-sheet';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import ActionSheet from '@/components/sheets/AdaptiveActionSheet';
import {SheetScrollView} from '@/components/sheets/SheetGestures';
import {NativeSegmentedControl} from '@/components/native/NativeSegmentedControl';
import {Button} from '@/components/Button';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {localizeDigits} from '@/i18n/format';
import {showToast} from '@/utils/toastUtils';
import {useGoalsStore} from '@/services/goals/store';
import {
  clampAmount,
  firstFreeGoal,
  UNIT_OPTIONS,
} from '@/services/goals/goalOptions';
import {formatGoalNumber, goalSentence} from '@/services/goals/goalText';
import {
  UNITS_FOR_ACTIVITY,
  type Goal,
  type GoalActivity,
  type GoalUnit,
} from '@/services/goals/types';
import {GoalStepper} from './GoalStepper';

export interface GoalSheetHandle {
  /** Opens the sheet: a new goal, or the editor of `goal`. */
  open: (goal?: Goal) => void;
}

const ACTIVITIES: GoalActivity[] = ['listen', 'read'];

export const GoalSheet = forwardRef<GoalSheetHandle>(
  function GoalSheet(_props, ref) {
    const {theme} = useTheme();
    const {t} = useTranslation('qariah');
    const insets = useSafeAreaInsets();
    const styles = useMemo(() => createStyles(theme), [theme]);
    const sheet = useRef<ActionSheetRef>(null);
    const goals = useGoalsStore(s => s.goals);

    const [editing, setEditing] = useState<Goal | null>(null);
    const [activity, setActivity] = useState<GoalActivity>('listen');
    const [unit, setUnit] = useState<GoalUnit>('minutes');
    const [target, setTarget] = useState(20);

    useImperativeHandle(ref, () => ({
      open: (goal?: Goal) => {
        const start = goal ?? firstFreeGoal(useGoalsStore.getState().goals);
        setEditing(goal ?? null);
        setActivity(start.activity);
        setUnit(start.unit);
        setTarget(start.target);
        sheet.current?.show();
      },
    }));

    const units = UNITS_FOR_ACTIVITY[activity];
    const other = goals.find(
      g => g.id !== editing?.id && g.activity === activity && g.unit === unit,
    );

    const chooseActivity = (index: number) => {
      const next = ACTIVITIES[index];
      if (!next || next === activity) return;
      const nextUnit = UNITS_FOR_ACTIVITY[next][0];
      setActivity(next);
      setUnit(nextUnit);
      setTarget(UNIT_OPTIONS[nextUnit].presets[1]);
    };

    const chooseUnit = (index: number) => {
      const next = units[index];
      if (!next || next === unit) return;
      setUnit(next);
      setTarget(UNIT_OPTIONS[next].presets[1]);
    };

    const close = useCallback(() => {
      Keyboard.dismiss();
      sheet.current?.hide();
    }, []);

    const save = () => {
      const store = useGoalsStore.getState();
      const amount = clampAmount(unit, target);
      if (other) {
        // One goal for each kind and unit: change the one that exists.
        store.updateGoal(other.id, {target: amount});
        if (editing) store.removeGoal(editing.id);
      } else if (editing) {
        store.updateGoal(editing.id, {activity, unit, target: amount});
      } else {
        store.addGoal({activity, unit, target: amount});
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

    return (
      <ActionSheet
        ref={sheet}
        containerStyle={styles.sheetContainer}
        indicatorStyle={styles.indicator}
        gestureEnabled
        keyboardHandlerEnabled
        tabletPresentation="card">
        <SheetScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            styles.content,
            {paddingBottom: moderateScale(12) + insets.bottom},
          ]}>
          <View accessible={false} style={styles.stack} testID="goal-sheet">
            <Text style={styles.title} accessibilityRole="header">
              {goalSentence(t, {activity, unit, target})}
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
            {activity === 'listen' && unit === 'ayahs' ? (
              <Text style={styles.caption}>{t('goals.sheet.hintAyahs')}</Text>
            ) : null}
            <View style={styles.presets}>
              {UNIT_OPTIONS[unit].presets.map(preset => {
                const selected = preset === target;
                return (
                  <Pressable
                    key={preset}
                    onPress={() => setTarget(preset)}
                    accessibilityRole="radio"
                    accessibilityState={{selected}}
                    accessibilityLabel={goalSentence(t, {
                      activity,
                      unit,
                      target: preset,
                    })}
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
            <GoalStepper unit={unit} value={target} onChange={setTarget} />
            {other ? (
              <Text style={styles.caption}>{t('goals.sheet.replace')}</Text>
            ) : null}
            <Button
              title={
                editing || other
                  ? t('goals.sheet.save')
                  : t('goals.sheet.start')
              }
              onPress={save}
              size="large"
              backgroundColor={theme.colors.text}
              textColor={theme.colors.background}
              borderRadius={moderateScale(14)}
              style={styles.primary}
              testID="goal-sheet-save"
            />
            {editing ? (
              <Pressable
                onPress={remove}
                accessibilityRole="button"
                style={({pressed}) => [
                  styles.delete,
                  pressed && styles.pressed,
                ]}
                testID="goal-sheet-delete">
                <Feather
                  name="trash-2"
                  size={moderateScale(16)}
                  color={theme.colors.error}
                />
                <Text style={styles.deleteText}>{t('goals.sheet.delete')}</Text>
              </Pressable>
            ) : null}
          </View>
        </SheetScrollView>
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
    content: {
      paddingHorizontal: moderateScale(20),
      paddingTop: moderateScale(8),
    },
    stack: {gap: moderateScale(12)},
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
    primary: {height: moderateScale(50), width: '100%'},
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
    deleteText: {
      fontSize: moderateScale(14),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
    },
  });
