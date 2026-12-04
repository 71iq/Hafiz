/**
 * Engagement spec v4, 7.4, 2.6 LS-E and 3.10: what the welcome back on Home reads and writes. The
 * answer to "what got in the way" stays on this device in engagement_log (`return_answer`), keyed by
 * the return episode, which is the last wird day before the gap. "I keep my wird elsewhere now" is the
 * synced `habit_elsewhere`, so every device stops; turning reminders back on clears it.
 */
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { deleteUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { readEngagementLog, logEngagement } from "@/lib/engagement/log";
import type { WbAnswer, WelcomeBackTier } from "@/lib/engagement/welcome-back";
import type { LocalDate } from "@/lib/habit/dates";
import type { LighterStart } from "@/lib/habit/minimum";
import { HABIT_SETTING_KEYS, readHabitSettings } from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { getNotificationPermission } from "@/lib/notifications/permission";
import { reminderPlatform } from "@/lib/notifications/platform";
import { readReminderPrefs, writeReminderPref } from "@/lib/notifications/settings";

export type WelcomeBackState = Readonly<{
  /** The question was answered in this return episode on this device. */
  answered: boolean;
  /** Reminders are off, the morning wird reminder is off, or the wird is kept elsewhere. */
  remindersStopped: boolean;
}>;

export async function readWelcomeBackState(db: DatabaseExecutor, episode: LocalDate): Promise<WelcomeBackState> {
  const [answers, prefs, settings] = await Promise.all([
    readEngagementLog(db, { kinds: ["return_answer"], since: episode }),
    readReminderPrefs(db),
    readHabitSettings(db),
  ]);
  return {
    answered: answers.some((event) => event.data.episode === episode),
    remindersStopped: !prefs.enabled || !prefs.types.wird_reminder || settings.elsewhere !== null,
  };
}

/** 7.4: the answer, stored only in engagement_log. */
export async function recordReturnAnswer(
  db: DatabaseExecutor,
  { answer, episode, tier, now = new Date() }: { answer: WbAnswer; episode: LocalDate; tier: WelcomeBackTier; now?: Date },
): Promise<void> {
  await logEngagement(db, { kind: "return_answer", key: answer, surface: "home", data: { episode, tier }, now });
}

/** LS-E: "I keep my wird elsewhere now", from today, on every device. The planner then stops. */
export async function keepWirdElsewhere(db: AppDatabase, today: LocalDate): Promise<void> {
  await writeUserSetting(db, HABIT_SETTING_KEYS.elsewhere, today);
  emitHabitChanged();
}

/**
 * LR-6: the welcome back's lighter week. Synced as `habit_lighter`, so every v4 device counts the
 * same days; 1.0.17 to 1.0.21 ignore it and never lower a kept day (decisions.md, GR1-03). The
 * saved minimum is not written. A habit change replans the reminders with the lighter step.
 */
export async function chooseLighterWeek(db: AppDatabase, week: LighterStart): Promise<void> {
  await writeUserSetting(db, HABIT_SETTING_KEYS.lighter, JSON.stringify(week));
  emitHabitChanged();
}

/**
 * wb.reminders and home.elsewhere.back: reminders on, the morning wird reminder on, and LS-E ended.
 * A habit change replans the reminders. True when this device still needs notification permission,
 * so the caller can open the reminder settings where it is asked.
 */
export async function turnRemindersBackOn(db: AppDatabase): Promise<{ needsPermission: boolean }> {
  await writeReminderPref(db, { kind: "enabled", value: true });
  await writeReminderPref(db, { kind: "type", type: "wird_reminder", value: true });
  await deleteUserSetting(db, HABIT_SETTING_KEYS.elsewhere);
  emitHabitChanged();
  if (!reminderPlatform.supportsScheduling) return { needsPermission: false };
  const permission = await getNotificationPermission();
  return { needsPermission: permission.status !== "granted" };
}

/** Device-only: the LS-E date whose home.elsewhere.back note was closed here. */
export const ELSEWHERE_BACK_SEEN_KEY = "device_elsewhere_back_seen";
