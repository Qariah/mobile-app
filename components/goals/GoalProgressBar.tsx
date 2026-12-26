// @ai-generated
/**
 * A 6 pt progress bar with no thumb (Goals MVP, #1839; design-spec.md §2).
 * It fills from the start edge: a row, so React Native mirrors it in RTL.
 */
import React, {useEffect} from 'react';
import {View} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Color from 'color';
import {moderateScale} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';

export function GoalProgressBar({ratio}: {ratio: number}) {
  const {theme} = useTheme();
  const reduceMotion = useReducedMotion();
  const clamped = Math.max(0, Math.min(1, ratio));
  const width = useSharedValue(clamped);

  useEffect(() => {
    width.value = reduceMotion ? clamped : withTiming(clamped, {duration: 200});
  }, [clamped, reduceMotion, width]);

  const fillStyle = useAnimatedStyle(() => ({
    width: `${width.value * 100}%`,
  }));

  const height = moderateScale(6);
  return (
    <View
      accessible={false}
      style={{
        height,
        borderRadius: height / 2,
        flexDirection: 'row',
        overflow: 'hidden',
        backgroundColor: Color(theme.colors.text).alpha(0.1).toString(),
      }}>
      <Animated.View
        style={[
          {
            height,
            borderRadius: height / 2,
            backgroundColor: theme.colors.text,
          },
          fillStyle,
        ]}
      />
    </View>
  );
}
