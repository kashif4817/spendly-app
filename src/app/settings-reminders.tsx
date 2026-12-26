/**
 * Notifications: the daily nudge to log what you spent, and a switch for each
 * kind of shared-book notification.
 *
 * Turning the reminder on needs the OS notification permission, which can be
 * refused — so that switch only moves once `applyReminder` says the reminder
 * was actually scheduled, rather than showing "on" for something that will
 * never fire.
 *
 * The shared-book switches are all on until turned off, and apply to this
 * phone only. The server is told too (lib/push.ts), since it is the one that
 * sends them — see lib/notification-prefs.ts for why that has to be so.
 */

import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useNotifyOff } from '@/hooks/use-notify-prefs';
import { useTheme } from '@/hooks/use-theme';
import { notify } from '@/lib/confirm';
import {
  NOTIFY_OPTIONS,
  setNotifyEnabled,
  type NotifyGroup,
} from '@/lib/notification-prefs';
import {
  applyReminder,
  formatTime,
  getReminderPrefs,
  notificationsAllowed,
} from '@/lib/notifications';

/** The shared-book switches, a card per group. */
const GROUP_TITLES: Record<NotifyGroup, string> = {
  Chat: 'Shared book chat',
  Entries: 'Shared book entries',
  Members: 'Shared book members',
};
const GROUPS = Object.keys(GROUP_TITLES) as NotifyGroup[];

const TIME_PRESETS = [
  { h: 8, m: 0 },
  { h: 13, m: 0 },
  { h: 18, m: 0 },
  { h: 21, m: 0 },
];

export default function SettingsNotificationsScreen() {
  const theme = useTheme();
  const off = useNotifyOff();
  const [reminder, setReminder] = useState({ enabled: false, hour: 21, minute: 0 });
  const [blocked, setBlocked] = useState(false);

  const refresh = useCallback(() => {
    notificationsAllowed()
      .then((allowed) => setBlocked(!allowed))
      .catch(() => setBlocked(false));
  }, []);

  useEffect(() => {
    getReminderPrefs().then(setReminder);
  }, []);

  // On focus, not just on mount: "Phone settings" sends the user out to change
  // the very thing this reports.
  useFocusEffect(refresh);

  const toggleReminder = async (on: boolean) => {
    const ok = await applyReminder(on, reminder.hour, reminder.minute);
    if (on && !ok) {
      notify('Couldn’t set the reminder', 'Allow notifications for Spendly in your phone settings.');
      refresh();
      return;
    }
    setReminder((r) => ({ ...r, enabled: on }));
    refresh();
  };

  const pickTime = async (h: number, m: number) => {
    setReminder((r) => ({ ...r, hour: h, minute: m }));
    if (reminder.enabled) await applyReminder(true, h, m);
    refresh();
  };

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Notifications' }} />
      <SafeAreaView edges={['bottom']} style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {/* Only when it matters: nothing below can arrive until this is fixed. */}
          {blocked && (
            <Pressable
              onPress={() => Linking.openSettings()}
              accessibilityRole="button"
              style={({ pressed }) => [styles.blocked, theme.glass, pressed && styles.pressed]}>
              <MaterialIcons name="notifications-off" size={20} color={theme.moneyText.out} />
              <ThemedText type="smallBold" style={styles.copy}>
                Notifications are off for Spendly
              </ThemedText>
              <ThemedText type="smallBold" style={{ color: theme.accentTint }}>
                Phone settings
              </ThemedText>
            </Pressable>
          )}

          <ThemedText type="smallBold" themeColor="textSecondary" style={styles.section}>
            DAILY REMINDER
          </ThemedText>
          <ThemedView type="backgroundElement" style={styles.card}>
            <View style={styles.row}>
              <View style={styles.copy}>
                <ThemedText type="smallBold">Remind me each day</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  A nudge to log today&apos;s spending
                </ThemedText>
              </View>
              <Switch
                value={reminder.enabled}
                onValueChange={toggleReminder}
                trackColor={{ true: theme.accent }}
              />
            </View>

            {reminder.enabled && (
              <View style={styles.timeRow}>
                {TIME_PRESETS.map((t) => {
                  const active = reminder.hour === t.h && reminder.minute === t.m;
                  return (
                    <Pressable
                      key={`${t.h}:${t.m}`}
                      onPress={() => pickTime(t.h, t.m)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={[
                        styles.timeChip,
                        active ? { backgroundColor: theme.accent } : theme.glassWeak,
                      ]}>
                      <ThemedText type="small" style={{ color: active ? '#ffffff' : theme.text }}>
                        {formatTime(t.h, t.m)}
                      </ThemedText>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </ThemedView>

          {GROUPS.map((group) => (
            <View key={group}>
              <ThemedText type="smallBold" themeColor="textSecondary" style={styles.section}>
                {GROUP_TITLES[group]}
              </ThemedText>
              <ThemedView type="backgroundElement" style={styles.card}>
                {NOTIFY_OPTIONS.filter((option) => option.group === group).map((option) => (
                  <View key={option.event} style={styles.row}>
                    <View style={styles.copy}>
                      <ThemedText type="smallBold">{option.label}</ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {option.hint}
                      </ThemedText>
                    </View>
                    <Switch
                      value={!off.has(option.event)}
                      onValueChange={(on) => setNotifyEnabled(option.event, on)}
                      trackColor={{ true: theme.accent }}
                      accessibilityLabel={option.label}
                    />
                  </View>
                ))}
              </ThemedView>
            </View>
          ))}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: {
    flex: 1,
    alignSelf: 'center',
    width: '100%',
    maxWidth: MaxContentWidth,
  },
  content: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.six,
  },
  section: {
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    fontSize: 11,
    marginTop: Spacing.four,
    marginBottom: Spacing.two,
    marginLeft: Spacing.half,
  },
  card: {
    borderRadius: Radius.card,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  copy: {
    flex: 1,
    gap: 1,
  },
  timeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  timeChip: {
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  blocked: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Radius.card,
    padding: Spacing.three,
  },
  pressed: {
    opacity: 0.7,
  },
});
