// @ai-generated
/**
 * The "Daily reminder" row of the Goals screen (#1997; design-spec.md §2 item
 * 5). The switch is the `goal_reminder` switch of Settings › Notifications.
 * It shows off while the system does not allow notifications; then a tap asks
 * for the permission, or opens the system settings. The engine
 * (services/notifications/goalReminder.ts) follows the switch.
 *
 * A person in the notifications holdout gets no notices, so no row.
 */
import React, {useCallback, useMemo, useState} from 'react';
import {Switch, Text, View} from 'react-native';
import {useFocusEffect} from 'expo-router';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import type {Theme} from '@/utils/themeUtils';
import {useNotificationPermission} from '@/components/notifications/useNotificationPermission';
import {
  useNotificationPrefsStore,
  whenNotificationPrefsHydrated,
} from '@/services/notifications/prefsStore';

export function GoalsReminderRow() {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = useMemo(() => createStyles(theme), [theme]);
  const wanted = useNotificationPrefsStore(s => s.goal_reminder);
  const setTypeEnabled = useNotificationPrefsStore(s => s.setTypeEnabled);
  const {action, turnOn} = useNotificationPermission(true, 'goals');
  // As on the Notifications page: no change before the stored choices are read.
  const [prefsRead, setPrefsRead] = useState(() =>
    useNotificationPrefsStore.persist.hasHydrated(),
  );
  useFocusEffect(
    useCallback(() => {
      let live = true;
      void whenNotificationPrefsHydrated().then(ok => {
        if (live) setPrefsRead(ok);
      });
      return () => {
        live = false;
      };
    }, []),
  );

  const allowed = action === 'none';
  const on = wanted && allowed;
  const title = t('goals.reminder.title');
  // The text says 7:00 PM: `GOAL_REMINDER_HOUR` (a test keeps them equal).
  const description = t(
    allowed ? 'goals.reminder.desc' : 'goals.reminder.blocked',
  );

  const onValueChange = (value: boolean) => {
    setTypeEnabled('goal_reminder', value);
    if (value && !allowed) void turnOn();
  };

  return (
    <View style={styles.row} testID="goals-reminder-row">
      <View style={styles.icon}>
        <Feather
          name={on ? 'bell' : 'bell-off'}
          size={moderateScale(18)}
          color={Color(theme.colors.text).alpha(0.7).toString()}
        />
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
      </View>
      <Switch
        testID="goals-reminder-switch"
        accessibilityLabel={title}
        accessibilityHint={description}
        value={on}
        disabled={!prefsRead}
        onValueChange={onValueChange}
        trackColor={{
          false: Color(theme.colors.text).alpha(0.1).toString(),
          true: Color(theme.colors.text).alpha(0.65).toString(),
        }}
        thumbColor="#FFFFFF"
        ios_backgroundColor={Color(theme.colors.text).alpha(0.1).toString()}
        style={styles.switch}
      />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    row: {
      minHeight: moderateScale(56),
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: moderateScale(10),
      paddingHorizontal: moderateScale(14),
      gap: moderateScale(10),
    },
    icon: {width: moderateScale(24), alignItems: 'center'},
    text: {flex: 1},
    title: {
      fontSize: moderateScale(13.5),
      fontFamily: theme.fonts.medium,
      color: theme.colors.text,
      textAlign: 'left',
    },
    description: {
      fontSize: moderateScale(11),
      fontFamily: theme.fonts.regular,
      color: theme.colors.textSecondary,
      textAlign: 'left',
      marginTop: moderateScale(1),
    },
    // The size of the switches on the Notifications page.
    switch: {transform: [{scaleX: 0.8}, {scaleY: 0.8}]},
  });
