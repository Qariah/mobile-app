// @ai-generated
/**
 * A 6 pt progress bar with no thumb (Goals MVP, #1839; design-spec.md §2).
 * It fills from the start edge: a row, so React Native mirrors it in RTL.
 * A longer goal has a gray part behind the fill, to the on-track place (#2076).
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

/** The gray of the on-track place: 3:1 against the track and the progress. */
export const PACE_ALPHA = 0.48;

interface GoalProgressBarProps {
  /** 0 to 1. */
  ratio: number;
  /** The on-track place, 0 to 1. */
  pace?: number;
}

export function GoalProgressBar({ratio, pace = 0}: GoalProgressBarProps) {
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
      {pace > clamped ? (
        <View
          style={{
            position: 'absolute',
            start: 0,
            height,
            width: `${Math.min(1, pace) * 100}%`,
            borderRadius: height / 2,
            backgroundColor: Color(theme.colors.text)
              .alpha(PACE_ALPHA)
              .toString(),
          }}
        />
      ) : null}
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
