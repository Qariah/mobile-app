// @ai-generated
/**
 * One goal on the Goals screen (design-spec.md §2; #2076). A daily goal shows
 * its own last seven days. A longer goal shows the days left, the on-track
 * place, and its last periods. A tap opens the editor.
 */
import React, {useMemo} from 'react';
import {Pressable, Text, View} from 'react-native';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {flipX} from '@/utils/rtl';
import {
  formatGoalNumber,
  goalDate,
  goalSentence,
  paceLine,
  pastLine,
  progressLine,
} from '@/services/goals/goalText';
import {isDaily} from '@/services/goals/period';
import {
  daysInARow,
  lastSevenDays,
  pastPeriods,
  type DayMark,
} from '@/services/goals/progress';
import type {DayActivity, GoalProgress} from '@/services/goals/types';
import {GoalProgressBar, PACE_ALPHA} from './GoalProgressBar';

interface GoalCardProps {
  item: GoalProgress;
  days: Readonly<Record<string, DayActivity>>;
  today: string;
  /** The recitations of this phone have no ayah timings. */
  noTimings: boolean;
  onPress: () => void;
}

export function GoalCard({
  item,
  days,
  today,
  noTimings,
  onPress,
}: GoalCardProps) {
  const {goal, met, pace} = item;
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = useMemo(() => createStyles(theme), [theme]);
  const daily = isDaily(goal);
  const week = useMemo(
    () => (daily ? lastSevenDays(goal, days, today) : []),
    [daily, days, goal, today],
  );
  const run = useMemo(
    () => (daily ? daysInARow(goal, days, today) : 0),
    [daily, days, goal, today],
  );
  const past = useMemo(
    () => pastPeriods(goal, days, today),
    [days, goal, today],
  );

  const muted = Color(theme.colors.text).alpha(0.55).toString();
  const title = goalSentence(t, goal);
  const amount = progressLine(t, item);
  const track = paceLine(t, item);
  const pastText = past.length > 0 ? pastLine(t, goal, past) : null;
  const runText = run >= 2 ? t('goals.week.run', {count: run}) : null;
  const count = (mark: DayMark) =>
    formatGoalNumber(week.filter(d => d.mark === mark).length);
  const label = [
    title,
    amount.replace(/ · /g, ', ') + (met ? `, ${t('goals.met')}` : ''),
    track,
    daily
      ? t('goals.week.a11y', {
          met: count('met'),
          partial: count('partial'),
          missed: count('missed'),
        })
      : null,
    runText,
    // One past period: the circle says the result.
    pastText && past.length === 1
      ? `${pastText}: ${t(past[0] ? 'goals.met' : 'goals.notMet')}`
      : pastText,
  ]
    .filter(Boolean)
    .join('. ');

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t('goals.a11y.editHint')}
      style={({pressed}) => [styles.card, pressed && styles.pressed]}
      testID={`goal-card-${goal.activity}-${goal.unit}${
        goal.period ? `-${goal.period.kind}` : ''
      }`}>
      <View style={styles.row}>
        <Feather
          name={goal.activity === 'listen' ? 'headphones' : 'book-open'}
          size={moderateScale(18)}
          color={Color(theme.colors.text).alpha(0.7).toString()}
        />
        <Text style={styles.title} numberOfLines={2}>
          {title}
        </Text>
        <Feather
          name="chevron-right"
          size={moderateScale(16)}
          color={muted}
          style={flipX}
        />
      </View>
      <GoalProgressBar ratio={item.ratio} pace={pace?.ratio} />
      <View style={styles.amountRow}>
        <Text style={[styles.caption, styles.grow]} numberOfLines={2}>
          {amount}
          {noTimings ? ` · ${t('goals.noTimings')}` : ''}
        </Text>
        {met ? (
          <View style={styles.badge}>
            <Feather
              name="check"
              size={moderateScale(12)}
              color={theme.colors.text}
            />
            <Text style={styles.badgeText}>{t('goals.met')}</Text>
          </View>
        ) : null}
      </View>
      {track ? (
        <View style={styles.trackRow}>
          {pace && pace.behind > 0 ? <View style={styles.trackDot} /> : null}
          <Text style={[styles.caption, styles.shrink]}>{track}</Text>
        </View>
      ) : null}
      {daily ? (
        <View style={styles.week}>
          {week.map(day => (
            <View key={day.day} style={styles.day}>
              <Circle mark={day.mark} isToday={day.isToday} styles={styles} />
              <Text style={[styles.caption, day.isToday && styles.todayLetter]}>
                {goalDate(day.day, 'letter')}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {runText ? <Text style={styles.caption}>{runText}</Text> : null}
      {pastText ? (
        <View style={styles.past}>
          <View style={styles.pastCircles}>
            {past.map((periodMet, i) => (
              <Circle
                key={i}
                small
                mark={periodMet ? 'met' : 'missed'}
                styles={styles}
              />
            ))}
          </View>
          <Text style={[styles.caption, styles.shrink]}>{pastText}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

type Styles = ReturnType<typeof createStyles>;

/**
 * Met: a full circle with a check. In part: the start half is full. Missed:
 * an X. Nothing: empty. Today has a dashed edge until its goal is met.
 */
function Circle({
  mark,
  isToday = false,
  small = false,
  styles,
}: {
  mark: DayMark;
  isToday?: boolean;
  small?: boolean;
  styles: Styles;
}) {
  const {theme} = useTheme();
  const icon = moderateScale(small ? 11 : 14);
  return (
    <View
      style={[
        styles.circle,
        small && styles.circleSmall,
        mark === 'met'
          ? styles.circleMet
          : isToday
            ? styles.circleToday
            : mark === 'partial'
              ? styles.circlePartial
              : styles.circleEmpty,
        mark === 'partial' && styles.half,
      ]}>
      {mark === 'met' ? (
        <Feather name="check" size={icon} color={theme.colors.background} />
      ) : mark === 'partial' ? (
        // The start half: a row, so RTL mirrors it.
        <View style={styles.halfFill} />
      ) : mark === 'missed' ? (
        <Feather
          name="x"
          size={icon}
          color={Color(theme.colors.text).alpha(0.55).toString()}
        />
      ) : null}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    card: {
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
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(10),
    },
    title: {
      flex: 1,
      fontSize: moderateScale(14),
      lineHeight: moderateScale(18),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      textAlign: 'left',
    },
    amountRow: {
      minHeight: moderateScale(20),
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(10),
    },
    grow: {flex: 1},
    shrink: {flexShrink: 1},
    caption: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      textAlign: 'left',
      fontVariant: ['tabular-nums'],
    },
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
    trackRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(6),
    },
    // The same gray as the on-track part of the bar.
    trackDot: {
      width: moderateScale(8),
      height: moderateScale(8),
      borderRadius: moderateScale(4),
      backgroundColor: Color(theme.colors.text).alpha(PACE_ALPHA).toString(),
    },
    week: {flexDirection: 'row'},
    day: {flex: 1, alignItems: 'center', gap: moderateScale(6)},
    todayLetter: {fontFamily: theme.fonts.bold, color: theme.colors.text},
    past: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(10),
    },
    pastCircles: {flexDirection: 'row', gap: moderateScale(6)},
    circle: {
      width: moderateScale(24),
      height: moderateScale(24),
      borderRadius: moderateScale(12),
      borderWidth: 1.5,
      alignItems: 'center',
      justifyContent: 'center',
    },
    circleSmall: {
      width: moderateScale(18),
      height: moderateScale(18),
      borderRadius: moderateScale(9),
    },
    circleMet: {
      backgroundColor: theme.colors.text,
      borderColor: theme.colors.text,
    },
    circleEmpty: {
      borderColor: Color(theme.colors.text).alpha(0.25).toString(),
    },
    circlePartial: {borderColor: theme.colors.text},
    circleToday: {
      borderStyle: 'dashed',
      borderColor: Color(theme.colors.text).alpha(0.55).toString(),
    },
    half: {
      flexDirection: 'row',
      justifyContent: 'flex-start',
      alignItems: 'stretch',
      overflow: 'hidden',
    },
    halfFill: {width: '50%', backgroundColor: theme.colors.text},
  });
