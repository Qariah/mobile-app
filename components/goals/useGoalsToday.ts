// @ai-generated
/**
 * Today's goals and their progress, for the card, the screen and the reader
 * pill (Goals MVP, #1839). The day key is read again when the app comes
 * back to the front, so a card left open over midnight shows the new day.
 */
import {useEffect, useMemo, useState} from 'react';
import {AppState} from 'react-native';
import {useGoalsStore} from '@/services/goals/store';
import {dayKey, progress} from '@/services/goals/progress';
import {
  emptyDay,
  type DayActivity,
  type Goal,
  type GoalProgress,
} from '@/services/goals/types';

export interface GoalWithProgress {
  goal: Goal;
  progress: GoalProgress;
}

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

export function useGoalsToday(): {
  today: string;
  day: DayActivity;
  items: GoalWithProgress[];
} {
  const today = useTodayKey();
  const goals = useGoalsStore(s => s.goals);
  const stored = useGoalsStore(s => s.days[today]);
  return useMemo(() => {
    const day = stored ?? emptyDay(today);
    return {
      today,
      day,
      items: goals.map(goal => ({goal, progress: progress(goal, day)})),
    };
  }, [goals, stored, today]);
}
