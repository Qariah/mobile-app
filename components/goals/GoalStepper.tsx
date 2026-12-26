// @ai-generated
/**
 * The amount stepper of the goal sheet (design-spec.md §3, item 7): minus,
 * a typed value with its short unit, plus. A long press repeats each 100 ms.
 * On blur the value is held to the limits and rounded to the step.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, Text, TextInput, View} from 'react-native';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {localizeDigits} from '@/i18n/format';
import {
  clampAmount,
  parseAmount,
  UNIT_OPTIONS,
} from '@/services/goals/goalOptions';
import {formatGoalNumber, shortAmount} from '@/services/goals/goalText';
import type {GoalUnit} from '@/services/goals/types';

interface GoalStepperProps {
  unit: GoalUnit;
  value: number;
  onChange: (value: number) => void;
}

export function GoalStepper({unit, value, onChange}: GoalStepperProps) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = createStyles(theme);
  const options = UNIT_OPTIONS[unit];
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(() =>
    localizeDigits(formatGoalNumber(value)),
  );
  const repeat = useRef<ReturnType<typeof setInterval> | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    if (!focused) setText(localizeDigits(formatGoalNumber(value)));
  }, [focused, value]);

  useEffect(() => () => stopRepeat(), []);

  const step = useCallback(
    (direction: 1 | -1) => {
      const next = clampAmount(
        unit,
        valueRef.current + direction * options.step,
      );
      if (next !== valueRef.current) onChange(next);
    },
    [onChange, options.step, unit],
  );

  function stopRepeat() {
    if (repeat.current) clearInterval(repeat.current);
    repeat.current = null;
  }

  const startRepeat = (direction: 1 | -1) => {
    stopRepeat();
    repeat.current = setInterval(() => step(direction), 100);
  };

  const commit = () => {
    setFocused(false);
    const parsed = parseAmount(text);
    const next = Number.isNaN(parsed) ? value : clampAmount(unit, parsed);
    setText(localizeDigits(formatGoalNumber(next)));
    if (next !== value) onChange(next);
  };

  const atMin = value <= options.min;
  const atMax = value >= options.max;
  const unitWord = shortAmount(t, unit, value)
    .replace(/[0-9٠-٩۰-۹.,٫٬\s]+/g, ' ')
    .trim();

  const renderButton = (direction: 1 | -1) => {
    const disabled = direction === 1 ? atMax : atMin;
    return (
      <Pressable
        onPress={() => step(direction)}
        onLongPress={() => startRepeat(direction)}
        onPressOut={stopRepeat}
        delayLongPress={350}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={
          direction === 1 ? t('goals.a11y.increase') : t('goals.a11y.decrease')
        }
        accessibilityState={{disabled}}
        style={({pressed}) => [
          styles.button,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}>
        <Feather
          name={direction === 1 ? 'plus' : 'minus'}
          size={moderateScale(20)}
          color={theme.colors.text}
        />
      </Pressable>
    );
  };

  return (
    <View>
      <View style={[styles.box, focused && styles.boxFocused]}>
        {renderButton(-1)}
        <View style={styles.valueRow}>
          <TextInput
            value={text}
            onChangeText={setText}
            onFocus={() => setFocused(true)}
            onBlur={commit}
            onSubmitEditing={commit}
            keyboardType={unit === 'juz' ? 'decimal-pad' : 'number-pad'}
            selectTextOnFocus
            returnKeyType="done"
            style={styles.input}
            accessibilityLabel={t('goals.a11y.amount')}
            accessibilityValue={{text: shortAmount(t, unit, value)}}
            testID="goal-stepper-input"
          />
          <Text style={styles.unit} numberOfLines={1}>
            {unitWord}
          </Text>
        </View>
        {renderButton(1)}
      </View>
      {focused ? (
        <Text style={styles.range}>
          {t('goals.sheet.range', {
            min: formatGoalNumber(options.min),
            max: formatGoalNumber(options.max),
          })}
        </Text>
      ) : null}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    box: {
      height: moderateScale(52),
      borderRadius: moderateScale(14),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.2).toString(),
      flexDirection: 'row',
      alignItems: 'center',
    },
    boxFocused: {
      borderWidth: 2,
      borderColor: theme.colors.text,
    },
    button: {
      width: moderateScale(52),
      height: moderateScale(50),
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: moderateScale(14),
    },
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    disabled: {opacity: 0.3},
    valueRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'center',
      gap: moderateScale(6),
    },
    input: {
      minWidth: moderateScale(40),
      fontSize: moderateScale(18),
      lineHeight: moderateScale(24),
      fontFamily: theme.fonts.bold,
      color: theme.colors.text,
      textAlign: 'center',
      paddingVertical: 0,
      fontVariant: ['tabular-nums'],
    },
    unit: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
    },
    range: {
      marginTop: moderateScale(6),
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      textAlign: 'left',
    },
  });
