// @ai-generated
/**
 * The amount stepper of the goal sheet (design-spec.md §3, item 7): minus,
 * a typed value with its short unit, plus. A long press repeats each 100 ms.
 * On blur the value is held to the limits and rounded to the step.
 */
import React, {useEffect, useRef, useState} from 'react';
import {Text, TextInput, View} from 'react-native';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {localizeDigits} from '@/i18n/format';
import {
  clampAmount,
  maxAmount,
  parseAmount,
  UNIT_OPTIONS,
} from '@/services/goals/goalOptions';
import {formatGoalNumber, shortAmount} from '@/services/goals/goalText';
import type {GoalUnit} from '@/services/goals/types';
import {StepButton} from './StepButton';

interface GoalStepperProps {
  unit: GoalUnit;
  value: number;
  /** The days of the goal: the limit is for one day. */
  days: number;
  onChange: (value: number) => void;
}

export function GoalStepper({unit, value, days, onChange}: GoalStepperProps) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = createStyles(theme);
  const options = UNIT_OPTIONS[unit];
  const max = maxAmount(unit, days);
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(() =>
    localizeDigits(formatGoalNumber(value)),
  );
  /** The amount of the typed text: it does not write the text again. */
  const typed = useRef<number | null>(null);
  useEffect(() => {
    // A preset, a step or another unit: also while the field has the focus.
    if (value !== typed.current) {
      setText(localizeDigits(formatGoalNumber(value)));
    }
    typed.current = null;
  }, [value]);

  const step = (direction: 1 | -1) => {
    const next = clampAmount(unit, value + direction * options.step, days);
    if (next !== value) onChange(next);
  };

  /** Each typed amount counts at once: "Save goal" does not blur the field. */
  const type = (next: string) => {
    setText(next);
    const parsed = parseAmount(next);
    if (Number.isNaN(parsed) || parsed <= 0) return;
    const amount = clampAmount(unit, parsed, days);
    if (amount === value) return;
    typed.current = amount;
    onChange(amount);
  };

  const commit = () => {
    setFocused(false);
    const parsed = parseAmount(text);
    const next = Number.isNaN(parsed) ? value : clampAmount(unit, parsed, days);
    setText(localizeDigits(formatGoalNumber(next)));
    if (next !== value) onChange(next);
  };

  const unitWord = shortAmount(t, unit, value)
    .replace(/[0-9٠-٩۰-۹.,٫٬\s]+/g, ' ')
    .trim();

  return (
    <View>
      <View style={[styles.box, focused && styles.boxFocused]}>
        <StepButton
          direction={-1}
          onStep={step}
          disabled={value <= options.min}
          label={t('goals.a11y.decrease')}
          style={styles.button}
        />
        <View style={styles.valueRow}>
          <TextInput
            value={text}
            onChangeText={type}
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
        <StepButton
          direction={1}
          onStep={step}
          disabled={value >= max}
          label={t('goals.a11y.increase')}
          style={styles.button}
        />
      </View>
      {focused ? (
        <Text style={styles.range}>
          {t('goals.sheet.range', {
            min: formatGoalNumber(options.min),
            max: formatGoalNumber(max),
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
    },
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
