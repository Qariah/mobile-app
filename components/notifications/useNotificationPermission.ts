// @ai-generated
// Qariah (Sprint 48, S48.7; #1997): the system permission for notifications,
// read on focus and when the app comes back to the foreground, and the action
// that turns it on. The Notifications page and the "Daily reminder" switch of
// the Goals screen use it.
import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {useFocusEffect} from 'expo-router';
import type {NotificationPermissionsStatus} from 'expo-notifications';
import {
  notificationPermissionAction,
  type NotificationPermissionAction,
} from '@/services/notifications/permissionAction';
import {openNotificationSettings} from '@/services/notifications/notificationSettingsLink';
import type {NotificationPermissionSource} from '@/services/analytics/qariahEvents';

/**
 * expo-notifications, required on first use: expo-router loads each route
 * module at startup, and the page must not add the native module to the cold
 * start (PERF-01). services/notifications/launchPermission.ts loads it on
 * demand too. A `require`, not `import()`: Jest runs without ESM dynamic
 * imports.
 */
function notificationsModule(): typeof import('expo-notifications') {
  return require('expo-notifications') as typeof import('expo-notifications');
}

/** The notification analytics, required on first use (as expo-notifications). */
function analyticsModule(): typeof import('@/services/notifications/notificationAnalytics') {
  return require('@/services/notifications/notificationAnalytics') as typeof import('@/services/notifications/notificationAnalytics');
}

/** The iOS options of the request (GATE 1: no badge). */
const IOS_PERMISSION_REQUEST = {
  ios: {allowAlert: true, allowSound: true, allowBadge: false},
} as const;

export interface NotificationPermissionControl {
  /** `none`: allowed, or not read yet. */
  action: NotificationPermissionAction;
  /**
   * Shows the system dialog while the system can still ask, else opens the
   * system settings of the app. Never rejects.
   */
  turnOn: () => Promise<void>;
}

/** `active` false (the holdout): nothing is read. */
export function useNotificationPermission(
  active: boolean,
  source: NotificationPermissionSource,
): NotificationPermissionControl {
  const [permission, setPermission] =
    useState<NotificationPermissionsStatus | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const readPermission = useCallback(async () => {
    try {
      const next = await notificationsModule().getPermissionsAsync();
      if (mountedRef.current) setPermission(next);
    } catch (error) {
      // Keep the last value: no banner is better than a wrong one.
      if (__DEV__) {
        console.warn('[notifications] permission read failed', error);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (active) void readPermission();
    }, [active, readPermission]),
  );

  useEffect(() => {
    if (!active) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void readPermission();
    });
    return () => subscription.remove();
  }, [active, readPermission]);

  const action = permission ? notificationPermissionAction(permission) : 'none';

  const turnOn = useCallback(async () => {
    if (action === 'ask') {
      try {
        void analyticsModule().trackPermissionPrompted(source);
        const next = await notificationsModule().requestPermissionsAsync(
          IOS_PERMISSION_REQUEST,
        );
        void analyticsModule().trackPermissionResult(source, 'system', next);
        if (mountedRef.current) setPermission(next);
        // A grant registers the background task and schedules the reminders
        // now, not at the next start (S48.6).
        if (next.granted || next.status === 'granted') {
          const {syncNotifications} =
            require('@/services/notifications/notificationsSync') as typeof import('@/services/notifications/notificationsSync');
          void syncNotifications('permission_granted');
        }
        return;
      } catch (error) {
        // Fall through: the system settings can still turn them on.
        if (__DEV__) {
          console.warn('[notifications] permission request failed', error);
        }
      }
    }
    try {
      // iOS 27+: the notification settings URL (TECH_DEBT #348); else openSettings().
      await openNotificationSettings();
    } catch (error) {
      if (__DEV__) {
        console.warn('[notifications] openSettings failed', error);
      }
    }
  }, [action, source]);

  return {action, turnOn};
}
