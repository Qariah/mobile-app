// @ai-generated
// Qariah (Goals MVP, #1839): the Goals screen in the (d.settings) stack, so each
// entry (Settings › Goals, the Today card on the Listen tab) goes back to its
// own tab. components/goals/GoalsScreen.tsx is the screen.
import React from 'react';
import {Redirect} from 'expo-router';
import {isQariahFeatureEnabled} from '@/config/qariahFeatureFlags';
import {GoalsScreen} from '@/components/goals/GoalsScreen';

export default function GoalsRoute() {
  if (!isQariahFeatureEnabled('goals')) return <Redirect href="/" />;
  return <GoalsScreen />;
}
