import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { DEVICE_ENGAGEMENT_PREFIX, readEngagementLog } from "@/lib/engagement/log";
import { reliabilityIssue, worseBucket, type ReliabilityIssue } from "@/lib/engagement/reliability";
import { readBackgroundStandby } from "@/lib/engagement/standby-store";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { readPostedReminders } from "@/lib/notifications/log";
import { getNotificationPermission, openNotificationSystemSettings } from "@/lib/notifications/permission";
import { reminderPlatform } from "@/lib/notifications/platform";
import { openExactAlarmSettings, readReliability } from "@/lib/notifications/reliability-platform";
import { readReminderPrefs } from "@/lib/notifications/settings";

/** Device-only: the local date the Home reliability card was last dismissed (3.13). */
export const RELIABILITY_DISMISSED_KEY = `${DEVICE_ENGAGEMENT_PREFIX}reliable_dismissed`;

async function readDismissedOn(db: DatabaseExecutor): Promise<LocalDate | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [RELIABILITY_DISMISSED_KEY],
  );
  return row && isLocalDate(row.value) ? row.value : null;
}

/**
 * 3.13: the Home reliability card's message for today, or null. Nothing where the platform schedules
 * no notifications (web). A failed read of the signals leaves only the permission and lateness.
 * Home is in the foreground, so its own bucket read is always Active; the bucket is the worse of
 * that and the one the periodic work last saw in the background.
 */
export async function loadReliabilityIssue(db: DatabaseExecutor, today: LocalDate): Promise<ReliabilityIssue | null> {
  if (!reminderPlatform.supportsScheduling) return null;
  const [prefs, permission, signals, posted, dismissedOn, background, restores] = await Promise.all([
    readReminderPrefs(db),
    getNotificationPermission().catch(() => null),
    readReliability().catch(() => null),
    readPostedReminders(db, new Date()).catch(() => []),
    readDismissedOn(db).catch(() => null),
    readBackgroundStandby(db, today).catch(() => null),
    readEngagementLog(db, { kinds: ["reminders_restored"], since: addDays(today, -13) }).catch(() => []),
  ]);
  return reliabilityIssue({
    remindersOn: prefs.enabled,
    permission: permission?.status ?? "undetermined",
    signals: signals ? { ...signals, standbyBucket: worseBucket(signals.standbyBucket, background) } : null,
    posted,
    restoredOn: restores.map((event) => event.localDate),
    dismissedOn,
    today,
  });
}

/** 3.13: a dismissed card stays away for 30 days. */
export async function dismissReliabilityCard(db: DatabaseExecutor, today: LocalDate): Promise<void> {
  await putUserSetting(db, RELIABILITY_DISMISSED_KEY, today);
}

/**
 * "Open settings": the exact-alarm page when allowing exact times is the fix, else Hafiz's own page
 * in system settings, which holds notifications and battery use.
 */
export async function openReliabilityFix(issue: ReliabilityIssue): Promise<void> {
  if (issue === "exact" && (await openExactAlarmSettings().catch(() => false))) return;
  await openNotificationSystemSettings();
}
