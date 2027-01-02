import * as Notifications from "expo-notifications";
import { Linking, Platform } from "react-native";
import {
  isReminderData,
  type PermissionState,
  type ReminderPlatform,
  type ReminderResponse,
} from "@/lib/notifications/platform-types";

/**
 * Native reminders through expo-notifications (NOT-01). Each reminder is one dated local
 * notification (NOT-04).
 *
 * Android exactness (3.13, D-19): expo-notifications 55 chooses per device, not per notification. It
 * uses an exact alarm when the app may schedule exact alarms and an inexact one otherwise. The app
 * declares SCHEDULE_EXACT_ALARM: Android 12 and 13 grant it on install, Android 14 and later only
 * once the user allows it (Settings > Reminders, the bedtime reminder, the Home reliability card).
 * Without it, the patched delegate gives a far alarm a 10-minute window (B3-FIX H4), which deep Doze
 * can still defer to its next maintenance window. The reminder run puts the grant in each
 * reminder's content key, so allowing or revoking it replaces the scheduled alarms.
 *
 * Channels (3.1): "wird-reminders" keeps its deployed ID, so the user's system choices for it
 * survive, and plays the system notification sound. "extras" is low importance and silent.
 */
const CHANNEL_ID = "wird-reminders";
const EXTRAS_CHANNEL_ID = "extras";
const CATEGORY_ID = "wird-reminder";
/**
 * 8.2.10: the Later action's identifier. On Android the expo-notifications patch sends it to the
 * native HafizLaterReceiver, which moves the reminder with Hafiz closed (D-40). Builds before WP-27
 * named it "remind_later"; a response with that name is still Later.
 */
const LATER_ACTION = "later";
const LEGACY_LATER_ACTION = "remind_later";

let handlerInstalled = false;

/**
 * A Halaqa encouragement reminder an earlier build scheduled. Halaqa is removed for now, and such a
 * reminder may belong to another account on this device, so it is never shown, and configure cancels
 * any still scheduled and clears any left in the tray. Later reminders never carry this type.
 */
function isRetiredEncouragement(data: unknown): boolean {
  if (data === null || typeof data !== "object") return false;
  const fields = data as Record<string, unknown>;
  return fields.source === "hafiz-reminder" && fields.type === "group_encouragement";
}

async function retireEncouragementReminders(): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const request of scheduled) {
    if (isRetiredEncouragement(request.content.data)) await Notifications.cancelScheduledNotificationAsync(request.identifier);
  }
  const presented = await Notifications.getPresentedNotificationsAsync();
  for (const notification of presented) {
    if (isRetiredEncouragement(notification.request.content.data)) {
      await Notifications.dismissNotificationAsync(notification.request.identifier);
    }
  }
}

function toPermission(response: Notifications.NotificationPermissionsStatus): PermissionState {
  const provisional = response.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
  if (response.granted || provisional) return { status: "granted", canAskAgain: response.canAskAgain };
  return { status: response.status === "denied" ? "denied" : "undetermined", canAskAgain: response.canAskAgain };
}

function toResponse(response: Notifications.NotificationResponse): ReminderResponse | null {
  const data = response.notification.request.content.data;
  if (!isReminderData(data)) return null;
  const postedAt = typeof response.notification.date === "number" ? response.notification.date : undefined;
  if (response.actionIdentifier === LATER_ACTION || response.actionIdentifier === LEGACY_LATER_ACTION) {
    return { data, action: "remind_later", osId: response.notification.request.identifier, postedAt };
  }
  if (response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) return { data, action: "open", postedAt };
  return null;
}

export const reminderPlatform: ReminderPlatform = {
  supportsScheduling: true,
  supportsZaytSender: Platform.OS === "android",
  badgeOnDelivery: Platform.OS === "ios",

  async getPermission() {
    return toPermission(await Notifications.getPermissionsAsync());
  },

  async requestPermission() {
    return toPermission(
      await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: false } }),
    );
  },

  async configure({ channelName, extrasChannelName, remindLaterAction }) {
    // Until this runs, expo-notifications shows nothing that arrives while the app is open.
    if (!handlerInstalled) {
      Notifications.setNotificationHandler({
        handleNotification: async (notification) => {
          const show = !isRetiredEncouragement(notification.request.content.data);
          return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: false, shouldSetBadge: false };
        },
      });
      handlerInstalled = true;
    }
    if (Platform.OS === "android") {
      // Android keeps a channel's sound and importance once created; only the name follows the language.
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: channelName,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
      await Notifications.setNotificationChannelAsync(EXTRAS_CHANNEL_ID, {
        name: extrasChannelName,
        importance: Notifications.AndroidImportance.LOW,
        sound: null,
        enableVibrate: false,
      });
    }
    // Later (2.8.1). On Android the patch broadcasts it to HafizLaterReceiver, which needs no app
    // process, so the action opens nothing (set.limits: "Later opens nothing"). On iOS its handler
    // (useReminderResponses) needs the database and no background task is registered, so it opens
    // the app and the launch response carries the action into the handler.
    await Notifications.setNotificationCategoryAsync(CATEGORY_ID, [
      { identifier: LATER_ACTION, buttonTitle: remindLaterAction, options: { opensAppToForeground: Platform.OS !== "android" } },
    ]);
    await retireEncouragementReminders();
  },

  async listScheduled() {
    const requests = await Notifications.getAllScheduledNotificationsAsync();
    return requests.flatMap((request) => {
      const data = request.content.data;
      return isReminderData(data) ? [{ osId: request.identifier, data }] : [];
    });
  },

  async listPresented() {
    const presented = await Notifications.getPresentedNotificationsAsync();
    return presented.flatMap((notification) => {
      const data = notification.request.content.data;
      return isReminderData(data)
        ? [{ osId: notification.request.identifier, data, postedAt: typeof notification.date === "number" ? notification.date : undefined }]
        : [];
    });
  },

  async schedule({ title, body, data, remindLaterAction, badge, channel }) {
    const wird = channel === "wird";
    return Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: { ...data },
        // 3.1, D-50: the system notification sound on Wird reminders; the channel decides on Android 8+,
        // and `false` would post the notification silent whatever the channel says.
        sound: wird ? "default" : false,
        ...(remindLaterAction ? { categoryIdentifier: CATEGORY_ID } : {}),
        // iOS sets the app-icon badge at delivery (3.12). Android would show the number on the
        // notification itself, and its launcher dot needs none.
        ...(badge && Platform.OS === "ios" ? { badge: 1 } : {}),
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: data.at,
        channelId: wird ? CHANNEL_ID : EXTRAS_CHANNEL_ID,
      },
    });
  },

  async cancel(osIds) {
    for (const id of osIds) await Notifications.cancelScheduledNotificationAsync(id);
  },

  async dismiss(osIds) {
    for (const id of osIds) await Notifications.dismissNotificationAsync(id);
  },

  async setBadge(count) {
    await Notifications.setBadgeCountAsync(count);
  },

  async openSystemSettings() {
    await Linking.openSettings();
  },

  subscribeResponses(listener) {
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const parsed = toResponse(response);
      if (!parsed) return;
      listener(parsed);
      // Expo keeps the last response for the next launch; this one is handled, so it must not replay.
      Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    });
    return () => subscription.remove();
  },

  async takeLaunchResponse() {
    const response = await Notifications.getLastNotificationResponseAsync();
    if (!response) return null;
    await Notifications.clearLastNotificationResponseAsync();
    return toResponse(response);
  },
};
