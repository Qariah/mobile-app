// @ai-generated
/** The minus or plus button of a stepper. A long press repeats each 100 ms. */
import React, {useEffect, useRef} from 'react';
import {Pressable, type StyleProp, type ViewStyle} from 'react-native';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {moderateScale} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';

const REPEAT_MS = 100;
const LONG_PRESS_MS = 350;

interface StepButtonProps {
  direction: 1 | -1;
  onStep: (direction: 1 | -1) => void;
  disabled: boolean;
  label: string;
  size?: number;
  style: StyleProp<ViewStyle>;
  testID?: string;
}

export function StepButton({
  direction,
  onStep,
  disabled,
  label,
  size = 20,
  style,
  testID,
}: StepButtonProps) {
  const {theme} = useTheme();
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // The repeat calls the step of the last render: the value changes under it.
  const stepRef = useRef(onStep);
  stepRef.current = onStep;

  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  // A button that gets disabled under the finger may have no press-out.
  useEffect(() => {
    if (disabled) stop();
  }, [disabled]);

  return (
    <Pressable
      onPress={() => onStep(direction)}
      onLongPress={() => {
        stop();
        timer.current = setInterval(
          () => stepRef.current(direction),
          REPEAT_MS,
        );
      }}
      onPressOut={stop}
      delayLongPress={LONG_PRESS_MS}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{disabled}}
      style={({pressed}) => [
        {
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: moderateScale(14),
        },
        style,
        pressed && {
          backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
        },
        disabled && {opacity: 0.3},
      ]}
      testID={testID}>
      <Feather
        name={direction === 1 ? 'plus' : 'minus'}
        size={moderateScale(size)}
        color={theme.colors.text}
      />
    </Pressable>
  );
}
