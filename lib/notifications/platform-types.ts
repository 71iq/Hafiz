import { isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { NOTIFICATION_TYPES, type NotificationType, type ReminderRoute } from "@/lib/notifications/types";

export type PermissionState = Readonly<{
  status: "granted" | "denied" | "undetermined" | "unsupported";
  /** False when the OS will not show its prompt again, so only system settings can turn it on. */
  canAskAgain: boolean;
}>;

/** What every Hafiz reminder carries in its notification data, so it can be matched on later runs. */
export type ReminderData = Readonly<{
  source: "hafiz-reminder";
  logId: string;
  type: NotificationType;
  localDate: LocalDate;
  route: ReminderRoute;
  /** The scheduled instant in milliseconds, kept here because OS triggers differ by platform. */
  at: number;
  /** Changes whenever the time or text changes, so an unchanged reminder is left in place. */
  contentKey: string;
  /**
   * Read by the expo-notifications patch (3.1, D-40, WP-27) and ignored without it: the presentation
   * gate `wird:<date>`, the Zayt large icon's drawable name, and for a sensitive family the private
   * lock-screen visibility with `publicTitle` as the public version (3.18).
   */
  gate?: string;
  largeIcon?: string;
  /** Android sender and avatar follow the reminder language, independent of the device locale. */
  zaytLanguage?: "en" | "ar";
  sensitive?: boolean;
  publicTitle?: string;
  /** 3.18 set.lockText: the patch posts it with VISIBILITY_SECRET, off a secure lock screen. */
  lockHidden?: boolean;
}>;

export type ScheduledReminder = Readonly<{ osId: string; data: ReminderData }>;
/** `postedAt` is when the OS posted it, in milliseconds, where the platform reports it (3.13). */
export type PresentedReminder = Readonly<{ osId: string; data: ReminderData; postedAt?: number }>;

/**
 * 3.1: "Wird reminders" keeps its deployed channel ID and the system notification sound; "Extras"
 * (al-Kahf, the second sitting, season invitations and quiet notes) is low importance with no sound.
 */
export type ReminderChannel = "wird" | "extras";

export type ReminderRequest = Readonly<{
  title: string;
  body: string;
  data: ReminderData;
  /** Adds the "Remind me in 1 hour" action (NOT-05b). */
  remindLaterAction: boolean;
  /**
   * 3.12: the notification sets the app-icon badge to 1 when it is delivered, where the platform
   * supports it (badgeOnDelivery). The app clears it once the day is covered.
   */
  badge: boolean;
  channel: ReminderChannel;
}>;

export type ReminderResponse = Readonly<{
  data: ReminderData;
  action: "open" | "remind_later";
  /** The notification acted on, so the remind-later action can take it out of the tray. */
  osId?: string;
  /** When the OS posted the notification acted on, in milliseconds (3.13). */
  postedAt?: number;
}>;

/**
 * The platform contract. Native schedules local notifications through expo-notifications; web
 * schedules nothing and shows the in-app banner instead (NOT-03).
 */
export type ReminderPlatform = Readonly<{
  supportsScheduling: boolean;
  supportsZaytSender: boolean;
  /**
   * 3.12: a scheduled notification can carry the app-icon badge, so it shows while the app is closed.
   * iOS only. On Android the launcher's dot follows the notification in the tray, and Hafiz puts no
   * count in a notification.
   */
  badgeOnDelivery: boolean;
  getPermission: () => Promise<PermissionState>;
  requestPermission: () => Promise<PermissionState>;
  /** Channels, category and foreground handler. Safe to call repeatedly. */
  configure: (
    options: Readonly<{ channelName: string; extrasChannelName: string; remindLaterAction: string }>,
  ) => Promise<void>;
  listScheduled: () => Promise<ScheduledReminder[]>;
  listPresented: () => Promise<PresentedReminder[]>;
  schedule: (request: ReminderRequest) => Promise<string>;
  cancel: (osIds: readonly string[]) => Promise<void>;
  dismiss: (osIds: readonly string[]) => Promise<void>;
  setBadge: (count: number) => Promise<void>;
  openSystemSettings: () => Promise<void>;
  /** Taps and actions. Returns an unsubscribe function. */
  subscribeResponses: (listener: (response: ReminderResponse) => void) => () => void;
  /** The response that cold-started the app, once. */
  takeLaunchResponse: () => Promise<ReminderResponse | null>;
}>;

/**
 * Engagement 2.8.1, D-40: the native Later (HafizLaterReceiver) exists on Android only. Elsewhere the
 * notification action and Home's Later run in JavaScript, and nothing native holds an offer, a log
 * or a presentation gate.
 */
export type LaterPlatform = Readonly<{
  supported: boolean;
  /** Today's offer as JSON, or null for none; `readAt` is when the run read the receiver's log. */
  setOffer: (json: string | null, readAt: number) => Promise<void>;
  /** The receiver's log as JSON, oldest first. */
  readLog: () => Promise<string>;
  ackLog: (logIds: readonly string[]) => Promise<void>;
  /** Replace today's coverage on each replan. An open day has no cutoff. */
  setDayCoverage: (date: string, until: number, allowMakeUp: boolean) => Promise<void>;
}>;

const ROUTES: readonly string[] = ["home", "wird", "kahf"] satisfies readonly ReminderRoute[];

/** Notification data comes back from the OS untyped; accept only what Hafiz wrote. */
export function isReminderData(value: unknown): value is ReminderData {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return (
    data.source === "hafiz-reminder" &&
    typeof data.logId === "string" &&
    (NOTIFICATION_TYPES as readonly unknown[]).includes(data.type) &&
    isLocalDate(data.localDate) &&
    ROUTES.includes(String(data.route)) &&
    typeof data.at === "number" &&
    Number.isFinite(data.at) &&
    typeof data.contentKey === "string"
  );
}
