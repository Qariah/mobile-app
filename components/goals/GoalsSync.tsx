// @ai-generated
/**
 * The Quran Foundation sync row of the Goals screen and its sheet (Goals
 * MVP, #1839; design-spec.md §2 item 4 and §4).
 *
 * What syncs (deviation from design-spec.md §4, recorded in the PR): only the
 * reading activity goes to QF (POST /activity-days, type QURAN). QF has no
 * listening type, and the goal list is not sent in this build, so both rows
 * say "On this phone only" and the signed-out sheet promises the reading
 * activity only.
 */
import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, Text, View, useWindowDimensions} from 'react-native';
import {Feather} from '@expo/vector-icons';
import Color from 'color';
import {useTranslation} from 'react-i18next';
import QariahBottomSheetModal from '@/components/auth/QariahBottomSheetModal';
import {Button} from '@/components/Button';
import {moderateScale, ScaledSheet} from '@/utils/scale';
import {useTheme} from '@/hooks/useTheme';
import {useBottomInset} from '@/hooks/useBottomInset';
import type {Theme} from '@/utils/themeUtils';
import {flipX} from '@/utils/rtl';
import {isolate} from '@/i18n/qariahBidi';
import {useAuth} from '@/services/auth';
import {useGoalsSyncStore, type GoalsSyncStatus} from '@/services/goals/sync';
import {requestGoalsSync} from '@/services/goals/syncRunner';
import {APP_NAME, relativeTime} from '@/services/goals/goalText';

type SheetState = 'on' | 'signedOut' | 'reauth' | 'error';

/** The sync state that the row and the sheet show. */
export function useGoalsSyncView(): {
  status: GoalsSyncStatus;
  sheet: SheetState;
  syncing: boolean;
  lastSyncedAt: number | null;
} {
  const {status: authStatus} = useAuth();
  const status = useGoalsSyncStore(s => s.status);
  const syncing = useGoalsSyncStore(s => s.syncing);
  const lastSyncedAt = useGoalsSyncStore(s => s.lastSyncedAt);

  // A sign-in or a sign-out changes what the next sync can do.
  useEffect(() => {
    if (authStatus !== 'loading') void requestGoalsSync(true);
  }, [authStatus]);

  const signedOut =
    authStatus === 'unauthenticated' ||
    (authStatus === 'authenticated' ? false : status === 'signedOut');
  const sheet: SheetState = signedOut
    ? 'signedOut'
    : status === 'needsSignIn'
      ? 'reauth'
      : status === 'error'
        ? 'error'
        : 'on';
  return {status, sheet, syncing, lastSyncedAt};
}

export function GoalsSyncRow({onPress}: {onPress: () => void}) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {status, sheet, lastSyncedAt} = useGoalsSyncView();

  let icon: React.ComponentProps<typeof Feather>['name'] = 'refresh-cw';
  let iconColor = Color(theme.colors.text).alpha(0.7).toString();
  let description: string;
  if (sheet === 'signedOut') {
    icon = 'cloud-off';
    description = t('goals.sync.rowOff');
  } else if (sheet === 'reauth') {
    icon = 'log-in';
    description = t('goals.sync.rowReauth');
  } else if (sheet === 'error') {
    icon = 'alert-circle';
    iconColor = theme.colors.error;
    description = t('goals.sync.rowError');
  } else if (status === 'offline') {
    description = t('goals.sync.rowOffline');
  } else if (lastSyncedAt) {
    description = t('goals.sync.rowOn', {when: relativeTime(t, lastSyncedAt)});
  } else {
    description = t('goals.sync.rowIdle');
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t('goals.sync.title')}. ${description}`}
      style={({pressed}) => [styles.row, pressed && styles.pressed]}
      testID="goals-sync-row">
      <View style={styles.icon}>
        <Feather name={icon} size={moderateScale(18)} color={iconColor} />
      </View>
      <View style={styles.text}>
        <Text style={styles.rowTitle}>{t('goals.sync.title')}</Text>
        <Text style={styles.rowDesc}>{description}</Text>
      </View>
      <Feather
        name="chevron-right"
        size={moderateScale(16)}
        color={Color(theme.colors.text).alpha(0.55).toString()}
        style={flipX}
      />
    </Pressable>
  );
}

export function GoalsSyncSheet({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const {theme} = useTheme();
  const {t} = useTranslation('qariah');
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {signIn} = useAuth();
  const {sheet, syncing, lastSyncedAt} = useGoalsSyncView();
  const [signingIn, setSigningIn] = useState(false);
  // The sheet sits in the screen, under the floating tab bar and the mini
  // player: pad the content by their height, and make the sheet that much
  // taller (Pixel 3, 2026-12-19: the tab bar covered both buttons).
  const bottomInset = useBottomInset();
  const {height: windowHeight} = useWindowDimensions();
  const contentHeight = moderateScale(
    sheet === 'on'
      ? 460
      : sheet === 'error'
        ? 440
        : sheet === 'reauth'
          ? 300
          : 340,
  );
  const snapPoint = `${Math.min(
    92,
    Math.ceil(((contentHeight + bottomInset) / windowHeight) * 100),
  )}%`;
  const qf = isolate('Quran Foundation');
  const qfCom = isolate('Quran.com');
  const fix = (text: string) =>
    text.split('Quran Foundation').join(qf).split('Quran.com').join(qfCom);

  const startSignIn = async () => {
    setSigningIn(true);
    try {
      await signIn();
      const result = await requestGoalsSync(true);
      if (result === 'ok') onClose();
    } finally {
      setSigningIn(false);
    }
  };

  const itemRow = (
    label: string,
    state: string,
    synced: boolean,
    last: boolean,
  ) => (
    <View key={label} style={[styles.item, !last && styles.itemDivider]}>
      <Text style={styles.itemName}>{label}</Text>
      <View style={styles.itemState}>
        {synced ? (
          <Feather
            name="check"
            size={moderateScale(14)}
            color={theme.colors.textSecondary}
          />
        ) : null}
        <Text style={styles.caption}>{state}</Text>
      </View>
    </View>
  );

  const signInButtons = (
    <>
      <Button
        title={t('signIn.withQF')}
        onPress={startSignIn}
        loading={signingIn}
        disabled={signingIn}
        size="large"
        backgroundColor={theme.colors.text}
        textColor={theme.colors.background}
        borderRadius={moderateScale(14)}
        style={styles.primary}
        testID="goals-sync-signin"
      />
      <Pressable
        onPress={onClose}
        accessibilityRole="button"
        style={({pressed}) => [styles.textButton, pressed && styles.pressed]}>
        <Text style={styles.textButtonLabel}>{t('common.notNow')}</Text>
      </Pressable>
    </>
  );

  const readSynced = lastSyncedAt !== null;
  let content: React.ReactNode;
  if (sheet === 'signedOut' || sheet === 'reauth') {
    const off = sheet === 'signedOut';
    content = (
      <>
        <Text style={styles.title} accessibilityRole="header">
          {fix(off ? t('goals.sync.offTitle') : t('goals.sync.reauthTitle'))}
        </Text>
        <Text style={styles.body}>
          {fix(off ? t('goals.sync.offBody') : t('goals.sync.reauthBody'))}
        </Text>
        {off ? (
          <View style={styles.checkLine}>
            <Feather
              name="check"
              size={moderateScale(16)}
              color={theme.colors.text}
            />
            <Text style={styles.itemName}>{t('goals.sync.items.read')}</Text>
          </View>
        ) : null}
        {signInButtons}
      </>
    );
  } else if (sheet === 'error') {
    content = (
      <>
        <Text style={styles.title} accessibilityRole="header">
          {fix(t('goals.sync.title'))}
        </Text>
        <View style={styles.banner} accessibilityRole="alert">
          <Feather
            name="alert-circle"
            size={moderateScale(18)}
            color={theme.colors.error}
          />
          <Text style={[styles.body, styles.bannerText]}>
            {fix(t('goals.sync.errorBody', APP_NAME))}
          </Text>
        </View>
        <View>
          {itemRow(
            t('goals.sync.items.read'),
            t('goals.sync.notSynced'),
            false,
            true,
          )}
        </View>
        <Text style={styles.caption}>
          {lastSyncedAt
            ? t('goals.sync.last', {when: relativeTime(t, lastSyncedAt)})
            : t('goals.sync.never')}
        </Text>
        <Button
          title={t('goals.sync.retry')}
          onPress={() => void requestGoalsSync(true)}
          loading={syncing}
          disabled={syncing}
          size="large"
          backgroundColor={theme.colors.text}
          textColor={theme.colors.background}
          borderRadius={moderateScale(14)}
          style={styles.primary}
          icon={
            <Feather
              name="refresh-cw"
              size={moderateScale(16)}
              color={theme.colors.background}
            />
          }
          testID="goals-sync-retry"
        />
      </>
    );
  } else {
    content = (
      <>
        <Text style={styles.title} accessibilityRole="header">
          {fix(t('goals.sync.title'))}
        </Text>
        <Text style={styles.body}>{fix(t('goals.sync.body'))}</Text>
        <View>
          {itemRow(
            t('goals.sync.items.goals'),
            t('goals.sync.phoneOnly'),
            false,
            false,
          )}
          {itemRow(
            t('goals.sync.items.read'),
            readSynced ? t('goals.sync.synced') : t('goals.sync.never'),
            readSynced,
            false,
          )}
          {itemRow(
            t('goals.sync.items.listen'),
            t('goals.sync.phoneOnly'),
            false,
            false,
          )}
          {itemRow(
            fix(t('goals.sync.items.qfGoal')),
            t('goals.sync.notChanged'),
            false,
            true,
          )}
        </View>
        <Text style={styles.caption}>
          {fix(t('goals.sync.note', APP_NAME))}
        </Text>
        <Button
          title={t('goals.sync.now')}
          onPress={() => void requestGoalsSync(true)}
          loading={syncing}
          disabled={syncing}
          size="large"
          backgroundColor="transparent"
          textColor={theme.colors.text}
          borderWidth={1}
          borderColor={Color(theme.colors.text).alpha(0.2).toString()}
          borderRadius={moderateScale(14)}
          style={styles.outlined}
          icon={
            <Feather
              name="refresh-cw"
              size={moderateScale(16)}
              color={theme.colors.text}
            />
          }
          testID="goals-sync-now"
        />
      </>
    );
  }

  return (
    <QariahBottomSheetModal
      isVisible={visible}
      onClose={onClose}
      snapPoints={[snapPoint]}
      contentContainerStyle={styles.sheet}>
      <View
        accessible={false}
        style={[styles.stack, {paddingBottom: bottomInset}]}
        testID="goals-sync-sheet">
        {content}
      </View>
    </QariahBottomSheetModal>
  );
}

const createStyles = (theme: Theme) =>
  ScaledSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: moderateScale(56),
      paddingVertical: moderateScale(12),
      paddingHorizontal: moderateScale(14),
    },
    pressed: {
      backgroundColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    icon: {
      marginEnd: moderateScale(12),
      width: moderateScale(24),
      alignItems: 'center',
    },
    text: {flex: 1, marginEnd: moderateScale(10)},
    rowTitle: {
      textAlign: 'left',
      fontSize: moderateScale(13.5),
      fontFamily: theme.fonts.medium,
      color: theme.colors.text,
    },
    rowDesc: {
      textAlign: 'left',
      fontSize: moderateScale(11),
      fontFamily: theme.fonts.regular,
      color: theme.colors.textSecondary,
      marginTop: moderateScale(1),
    },
    sheet: {paddingHorizontal: moderateScale(20)},
    stack: {gap: moderateScale(12), paddingTop: moderateScale(4)},
    title: {
      fontSize: moderateScale(18),
      lineHeight: moderateScale(24),
      fontFamily: theme.fonts.bold,
      color: theme.colors.text,
      textAlign: 'left',
    },
    body: {
      fontSize: moderateScale(14),
      lineHeight: moderateScale(20),
      fontFamily: theme.fonts.regular,
      color: theme.colors.text,
      textAlign: 'left',
    },
    caption: {
      fontSize: moderateScale(12),
      lineHeight: moderateScale(16),
      fontFamily: theme.fonts.medium,
      color: theme.colors.textSecondary,
      textAlign: 'left',
    },
    item: {
      height: moderateScale(44),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    itemDivider: {
      borderBottomWidth: 1,
      borderBottomColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    itemName: {
      fontSize: moderateScale(14),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
      textAlign: 'left',
    },
    itemState: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(4),
    },
    checkLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: moderateScale(10),
      minHeight: moderateScale(32),
    },
    banner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: moderateScale(10),
      padding: moderateScale(12),
      paddingHorizontal: moderateScale(14),
      borderRadius: moderateScale(14),
      backgroundColor: Color(theme.colors.text).alpha(0.04).toString(),
      borderWidth: 1,
      borderColor: Color(theme.colors.text).alpha(0.06).toString(),
    },
    bannerText: {flex: 1},
    primary: {height: moderateScale(50), width: '100%'},
    outlined: {height: moderateScale(48), width: '100%'},
    textButton: {
      height: moderateScale(44),
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: moderateScale(14),
    },
    textButtonLabel: {
      fontSize: moderateScale(14),
      fontFamily: theme.fonts.semiBold,
      color: theme.colors.text,
    },
  });
