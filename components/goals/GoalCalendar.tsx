// @ai-generated
/**
 * One month of days, to choose the start day of a goal (#2076). The app draws
 * it, so it has the colors, the digits and the size of the goal sheet on both
 * platforms, and the approved mock shows it (planning/ux/goals-periods/).
 */
import React, {useMemo, useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import {getCalendars} from 'expo-localization';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {flipX} from '@/utils/rtl';
import {localizeDigits} from '@/i18n/format';
import {addDays, dateOfDay, dayKey} from '@/services/goals/calendar';
import {goalDate} from '@/services/goals/goalText';

/** The first day of the week on this phone, 0 = Sunday. */
function firstWeekday(): number {
  try {
    return ((getCalendars()[0]?.firstWeekday ?? 1) - 1) % 7;
  } catch {
    return 0;
  }
}

function monthOf(key: string): Date {
  const date = dateOfDay(key);
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

interface GoalCalendarProps {
  value: string;
  today: string;
  /** The first and the last day that a tap can choose. */
  min: string;
  max: string;
  onChange: (day: string) => void;
}

export function GoalCalendar({
  value,
  today,
  min,
  max,
  onChange,
}: GoalCalendarProps) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [month, setMonth] = useState(() => monthOf(value));
  const weekStart = useMemo(firstWeekday, []);

  const first = dayKey(month);
  const next = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const last = addDays(dayKey(next), -1);
  const blanks = (month.getDay() - weekStart + 7) % 7;
  const days = Array.from({length: dateOfDay(last).getDate()}, (_, i) =>
    addDays(first, i),
  );
  // Seven days that start on the first day of the week.
  const weekdays = Array.from({length: 7}, (_, i) =>
    addDays(first, i - blanks),
  );

  const arrow = (direction: 1 | -1) => {
    const disabled = direction === 1 ? last >= max : first <= min;
    return (
      <Pressable
        onPress={() =>
          setMonth(
            new Date(month.getFullYear(), month.getMonth() + direction, 1),
          )
        }
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={t(
          direction === 1 ? 'goals.a11y.nextMonth' : 'goals.a11y.prevMonth',
        )}
        accessibilityState={{disabled}}
        style={({pressed}) => [
          styles.arrow,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}
        testID={direction === 1 ? 'goal-month-next' : 'goal-month-prev'}>
        <Feather
          name={direction === 1 ? 'chevron-right' : 'chevron-left'}
          size={moderateScale(20)}
          color={theme.colors.text}
          style={flipX}
        />
      </Pressable>
    );
  };

  return (
    <View accessible={false} testID="goal-calendar">
      <View style={styles.header}>
        {arrow(-1)}
        <Text style={styles.month} accessibilityLiveRegion="polite">
          {goalDate(first, 'month')}
        </Text>
        {arrow(1)}
      </View>
      <View style={styles.grid}>
        {weekdays.map(day => (
          <Text
            key={day}
            style={[styles.cell, styles.weekday]}
            accessibilityElementsHidden
            importantForAccessibility="no">
            {goalDate(day, 'letter')}
          </Text>
        ))}
      </View>
      <View style={styles.grid}>
        {Array.from({length: blanks}, (_, i) => (
          <View key={`blank-${i}`} style={styles.cell} />
        ))}
        {days.map(day => {
          const selected = day === value;
          const disabled = day < min || day > max;
          return (
            <View key={day} style={styles.cell}>
              <Pressable
                onPress={() => onChange(day)}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={goalDate(day, 'full')}
                accessibilityState={{selected, disabled}}
                style={({pressed}) => [
                  styles.day,
                  pressed && styles.pressed,
                  day === today && styles.today,
                  selected && styles.selected,
                  disabled && styles.disabled,
                ]}
                testID={`goal-day-${day}`}>
                <Text
                  style={[
                    styles.dayText,
                    (selected || day === today) && styles.dayStrong,
                    selected && styles.selectedText,
                  ]}>
                  {localizeDigits(dateOfDay(day).getDate())}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    header: {flexDirection: 'row', alignItems: 'center'},
    arrow: {
      width: moderateScale(44),
      height: moderateScale(44),
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: moderateScale(22),
    },
    month: {
      flex: 1,
      fontSize: moderateScale(14),
      lineHeight: moderateScale(18),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      textAlign: 'center',
    },
    grid: {flexDirection: 'row', flexWrap: 'wrap'},
    cell: {width: `${100 / 7}%`, alignItems: 'center'},
    weekday: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      paddingVertical: moderateScale(4),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    day: {
      width: moderateScale(44),
      height: moderateScale(44),
      borderRadius: moderateScale(22),
      alignItems: 'center',
      justifyContent: 'center',
    },
    today: {
      borderWidth: 1.5,
      borderColor: Color(theme.colors.text).alpha(0.55).toString(),
    },
    selected: {backgroundColor: theme.colors.text},
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    disabled: {opacity: 0.3},
    dayText: {
      fontSize: moderateScale(14),
      lineHeight: moderateScale(18),
      fontFamily: theme.fonts.medium,
      color: theme.colors.text,
      fontVariant: ['tabular-nums'],
    },
    dayStrong: {fontFamily: theme.fonts.bold},
    selectedText: {color: theme.colors.background},
  });
