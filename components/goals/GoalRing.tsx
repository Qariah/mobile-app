// @ai-generated
/**
 * A progress ring (Goals MVP, #1839; design-spec.md §1). Two SVG circles:
 * the track and the fill. The arc starts at the top and goes clockwise; in
 * RTL it goes counter-clockwise (the SVG only is mirrored, not the icon).
 * A longer goal has a gray arc behind the fill, to the on-track place (#2076).
 */
import React, {useEffect} from 'react';
import {StyleSheet, View} from 'react-native';
import Svg, {Circle} from 'react-native-svg';
import Animated, {
  useAnimatedProps,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Color from 'color';
import {useTheme} from '@/hooks/useTheme';
import {isRTL} from '@/utils/rtl';
import {PACE_ALPHA} from './GoalProgressBar';

// Made on first use, not at import: the Listen tab tests mock reanimated
// without createAnimatedComponent, and they import this file.
let AnimatedCircleType: React.ComponentType<any> | null = null;
function animatedCircle(): React.ComponentType<any> {
  AnimatedCircleType ??= Animated.createAnimatedComponent(Circle);
  return AnimatedCircleType;
}

interface GoalRingProps {
  /** 0 to 1. */
  ratio: number;
  size: number;
  stroke: number;
  /** The on-track place, 0 to 1. */
  pace?: number;
  children?: React.ReactNode;
}

export function GoalRing({
  ratio,
  size,
  stroke,
  pace = 0,
  children,
}: GoalRingProps) {
  const {theme} = useTheme();
  const reduceMotion = useReducedMotion();
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, ratio));
  const progress = useSharedValue(clamped);

  useEffect(() => {
    progress.value = reduceMotion
      ? clamped
      : withTiming(clamped, {duration: 200});
  }, [clamped, progress, reduceMotion]);

  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.value),
  }));

  const AnimatedCircle = animatedCircle();
  return (
    <View style={{width: size, height: size}}>
      <Svg
        width={size}
        height={size}
        style={[styles.svg, isRTL && styles.mirror]}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={Color(theme.colors.text).alpha(0.1).toString()}
          strokeWidth={stroke}
          fill="none"
        />
        {pace > clamped ? (
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={Color(theme.colors.text).alpha(PACE_ALPHA).toString()}
            strokeWidth={stroke}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={`${circumference * Math.min(1, pace)} ${circumference}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        ) : null}
        <AnimatedCircle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={theme.colors.text}
          strokeWidth={stroke}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${circumference} ${circumference}`}
          animatedProps={animatedProps}
          // Start at the top: SVG starts at 3 o'clock.
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          opacity={clamped > 0 ? 1 : 0}
        />
      </Svg>
      {children ? <View style={styles.center}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  svg: {position: 'absolute'},
  mirror: {transform: [{scaleX: -1}]},
  center: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
