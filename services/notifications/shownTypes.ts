// @ai-generated
// Qariah (#1997): the notification types that this build shows to the person
// (the switches of Settings › Notifications, the Android channels).
import {isGoalsOn} from '@/services/goals/goalsSwitch';
import {NOTIFICATION_TYPES, type NotificationType} from './types';

/** `false` for the goal reminder while the flag `goals` is off. */
export function isNotificationTypeShown(type: NotificationType): boolean {
  return type !== 'goal_reminder' || isGoalsOn();
}

export function shownNotificationTypes(): NotificationType[] {
  return NOTIFICATION_TYPES.filter(isNotificationTypeShown);
}
