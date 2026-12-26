/**
 * Expo push tokens: where to reach this device when the app isn't running.
 *
 * The shared-book chat is delivered two ways. While the app is awake the
 * realtime socket brings a message in milliseconds; while it isn't, the socket
 * is closed and the only thing that can reach the phone is a push. The server
 * sends those (see supabase/shared-chat.sql) and needs a token to send them
 * to — which is all this file is for.
 *
 * EVERYTHING HERE IS BEST-EFFORT. A device with no notification permission, no
 * FCM credentials in the build, or no connection simply has no token row, and
 * the chat keeps working: messages still arrive over realtime and still show
 * an unread badge. A token is how the app gets louder, never how it works.
 *
 * See CHAT_SETUP.md for the one-time project setup a token needs to be usable.
 */

import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { getMutedBooks, subscribeMutedBooks } from '@/lib/muted-books';
import { getNotifyOff, subscribeNotifyPrefs } from '@/lib/notification-prefs';
import {
  ensureNotificationPermission,
  ensureSharedChannels,
  getReminderUtcMinute,
  reminderHandedOver,
  reminderKeptHere,
  setReminderListener,
} from '@/lib/notifications';
import { supabase } from '@/lib/supabase';

/** The token this device last registered, so sign-out can retire exactly it. */
let registered: string | null = null;

/**
 * What this phone has silenced, as the server needs it.
 *
 * Carried on the device's own token row because the server sends every
 * shared-book push, and when the app is closed Android shows a push without
 * asking the app — so a mute or a switch the server can't see is one that
 * never takes effect. The row is own-row only, so it stays private.
 */
function devicePrefs() {
  return {
    muted_books: [...getMutedBooks()],
    off_events: [...getNotifyOff()],
  };
}

/** PostgREST's "no such column" — the SQL that adds it hasn't been run yet. */
function isMissingColumn(error: { code?: string } | null): boolean {
  return error?.code === 'PGRST204';
}

/**
 * Push a changed mute or switch to the server straight away. A failure is
 * fine: registration sends the same lists again on the next launch.
 */
async function syncDevicePrefs(): Promise<void> {
  const token = registered;
  if (!token) return;
  try {
    await supabase
      .from('push_tokens')
      .update({ ...devicePrefs(), updated_at: new Date().toISOString() })
      .eq('id', token);
  } catch {
    // Offline. The next registration carries the current lists.
  }
}

/**
 * Tell the server when to send the daily reminder, straight after it changes.
 * Until that lands the phone's own alarm covers it (lib/notifications.ts), and
 * a failure is put right by the next registration.
 */
async function syncReminder(): Promise<void> {
  const token = registered;
  if (!token) return;
  try {
    const { error } = await supabase
      .from('push_tokens')
      .update({ remind_at: await getReminderUtcMinute(), updated_at: new Date().toISOString() })
      .eq('id', token);
    if (!error) await reminderHandedOver();
  } catch {
    // Offline. The phone's alarm stays.
  }
}

setReminderListener(() => void syncReminder());
subscribeMutedBooks(() => void syncDevicePrefs());
subscribeNotifyPrefs(() => void syncDevicePrefs());

/**
 * The EAS project the token belongs to.
 *
 * EAS Build injects this, but the docs recommend reading it explicitly rather
 * than relying on the default — a bare `getExpoPushTokenAsync()` in a build
 * where it is missing fails with an error about the project rather than about
 * the config.
 */
function projectId(): string | undefined {
  const fromConfig = Constants.expoConfig?.extra?.eas?.projectId;
  return (fromConfig ?? Constants.easConfig?.projectId) as string | undefined;
}

/**
 * Register this device for chat pushes, and store the token against `userId`.
 *
 * Call on sign-in and whenever the account is re-established: a token can be
 * rotated by the OS, and the row is keyed by the token itself, so re-running
 * this is how the server learns about the new one.
 */
export async function registerPushToken(userId: string): Promise<void> {
  try {
    // A simulator has no push service to register with, and asking produces an
    // error rather than a token.
    if (!Device.isDevice) return;

    // Android 13+ won't show the permission prompt until a channel exists, and
    // the token request itself must come after the channel. Order matters.
    await ensureSharedChannels();
    if (!(await ensureNotificationPermission())) return;

    const id = projectId();
    const { data: token } = await Notifications.getExpoPushTokenAsync(
      id ? { projectId: id } : undefined
    );
    if (!token) return;

    // `deleted` is set explicitly: a device that signs out and back in has a
    // retired row under the same token, and an upsert that left the flag alone
    // would leave it retired.
    const row = {
      id: token,
      user_id: userId,
      platform: Platform.OS,
      deleted: false,
      updated_at: new Date().toISOString(),
    };
    const prefs = { ...row, ...devicePrefs() };
    let { error } = await supabase
      .from('push_tokens')
      .upsert({ ...prefs, remind_at: await getReminderUtcMinute() });
    const serverReminds = !error;
    // A project that hasn't run daily-reminder.sql has no column for the
    // reminder, and one that hasn't run notifications.sql has none for the
    // lists. Registering without them still gets this phone its pushes: the
    // reminder stays an alarm on the phone, and nothing is filtered per phone,
    // until the SQL lands.
    if (isMissingColumn(error)) ({ error } = await supabase.from('push_tokens').upsert(prefs));
    if (isMissingColumn(error)) ({ error } = await supabase.from('push_tokens').upsert(row));
    if (error) return;

    registered = token;
    await (serverReminds ? reminderHandedOver() : reminderKeptHere());
  } catch {
    // Offline, no credentials in this build, or permission declined. Chat
    // still works over realtime — see the note at the top of this file.
  }
}

/**
 * Retire this device's token on sign-out.
 *
 * Soft-deleted rather than removed, for the same reason every other table here
 * uses tombstones: the row is what the server's trigger reads, and "gone" has
 * to be a value it can see. Without this, the next person to sign in on this
 * phone would be rung about the previous account's conversations.
 */
export async function unregisterPushToken(): Promise<void> {
  const token = registered;
  registered = null;
  if (!token) return;
  try {
    await supabase
      .from('push_tokens')
      .update({ deleted: true, updated_at: new Date().toISOString() })
      .eq('id', token);
  } catch {
    // Offline. The account is signed out locally either way; the stale token
    // is cleaned up the next time this device registers.
  }
}
