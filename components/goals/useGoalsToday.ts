// @ai-generated
/**
 * The goals and their progress now, for the card, the screen and the reader
 * pill (Goals MVP, #1839). The day key is read again when the app comes
 * back to the front, so a card left open over midnight shows the new day.
 */
import {useEffect, useMemo, useState} from 'react';
import {AppState} from 'react-native';
import {useGoalsStore} from '@/services/goals/store';
import {dayKey, progress} from '@/services/goals/progress';
import type {GoalProgress} from '@/services/goals/types';

export function useTodayKey(): string {
  const [today, setToday] = useState(() => dayKey(new Date()));
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') setToday(dayKey(new Date()));
    });
    return () => sub.remove();
  }, []);
  return today;
}

/** Every goal, also one that starts later or that ended a short time ago. */
export function useGoalsToday(): {today: string; items: GoalProgress[]} {
  const today = useTodayKey();
  const goals = useGoalsStore(s => s.goals);
  const days = useGoalsStore(s => s.days);
  return useMemo(
    () => ({today, items: goals.map(goal => progress(goal, days, today))}),
    [goals, days, today],
  );
}
