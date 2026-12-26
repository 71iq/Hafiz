import type { AppDatabase } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { ENGAGEMENT_ONBOARDING_KEY } from "@/lib/engagement/onboarding";
import { addDays } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { accountHonorsEngagementSettings, HABIT_SETTING_KEYS, PROFILE_KEY, ZAYT_TALKS_KEY } from "@/lib/habit/settings";
import { readPermissionPrompt, type PermissionPrompt } from "@/lib/notifications/permission";
import { hijriDateOf } from "@/lib/notifications/ramadan";
import { readReminderPrefs } from "@/lib/notifications/settings";
import type { ReminderAnchor } from "@/lib/notifications/types";

const STEPS = ["zayt", "rules", "sleep", "month", "profile", "restDays", "permission", "monthCalendar"] as const;
export type UpgradeStep = (typeof STEPS)[number];
export type HomeSetupOffer =
  | { step: Exclude<UpgradeStep, "permission"> | "backup" }
  | { step: "permission" | "gracePermission"; prompt: PermissionPrompt; anchor: ReminderAnchor };

const SETTING: Partial<Record<UpgradeStep, string>> = {
  zayt: ZAYT_TALKS_KEY,
  sleep: HABIT_SETTING_KEYS.sleepTime,
  month: HABIT_SETTING_KEYS.monthGoal,
  profile: PROFILE_KEY,
  restDays: HABIT_SETTING_KEYS.restWeekdays,
  monthCalendar: HABIT_SETTING_KEYS.monthCalendar,
};

/**
 * A step whose setting stays on this device keeps its answer there too, so a restored account does
 * not mark the question answered while the choice it saved is missing. The Zayt marker shares its
 * setting's device_engagement_ prefix, so "Clear my engagement data" resets both together.
 */
const DEVICE_ANSWERED: Partial<Record<UpgradeStep, string>> = {
  zayt: "device_engagement_upgrade_answered_zayt",
  profile: "device_upgrade_answered_profile",
};
export const answeredKey = (step: UpgradeStep) => DEVICE_ANSWERED[step] ?? `habit_upgrade_answered_${step}`;
const KEYS = [
  "onboarding_completed",
  "device_engagement_used_later",
  ENGAGEMENT_ONBOARDING_KEY,
  ...Object.values(SETTING),
  ...STEPS.map(answeredKey),
];

/** One Home offer per date. Answered steps are independent keys, synced unless the step's setting is device-only. */
export async function loadHomeSetupOffer(
  db: AppDatabase,
  overview: HabitOverview,
  language: "en" | "ar",
  web: boolean,
  now = new Date(),
): Promise<HomeSetupOffer | null> {
  const { today, settings } = overview;
  if (!web && settings.settingsLocked) return null;
  const [prompt, prefs] = await Promise.all([readPermissionPrompt(db, { now }).catch(() => null), readReminderPrefs(db)]);
  const firstGrace = overview.days.find((day) => day.status === "grace");
  const graceDue =
    settings.showStreak && prefs.enabled && prompt?.number === 3 && firstGrace?.localDate === addDays(today, -1) && now.getHours() < 12;
  const compatible = !web || accountHonorsEngagementSettings(settings);
  let result: HomeSetupOffer | null = null;
  await db.withTransactionAsync(async (tx) => {
    const rows = await tx.getAllAsync<{ key: string; value: string }>(
      `SELECT key, value FROM user_settings WHERE deleted_at IS NULL AND key IN (${KEYS.map(() => "?").join(",")})`,
      KEYS,
    );
    const values = new Map(rows.map((row) => [row.key, row.value]));
    if (values.get("onboarding_completed") !== "true") return;
    if (
      !web &&
      prefs.enabled &&
      prefs.types.remind_later &&
      prefs.backup === null &&
      values.get("device_engagement_used_later") === "true"
    ) {
      result = { step: "backup" };
      return;
    }
    const impressionId = `upgrade:${today}`;
    const shown = await tx.getFirstAsync<{ key: string }>("SELECT key FROM engagement_log WHERE id = ?", [
      impressionId,
    ]);
    const upgraded = values.get(ENGAGEMENT_ONBOARDING_KEY) !== "true";
    const eligible: Record<UpgradeStep, boolean> = {
      zayt: settings.showZayt,
      rules: true,
      sleep: compatible,
      month: true,
      // D-27: the profile stays on this device, so no compatible Android client is needed.
      profile: true,
      restDays: compatible,
      permission: prefs.enabled && prompt !== null,
      monthCalendar:
        language === "en" &&
        settings.monthGoal !== null &&
        prefs.enabled &&
        prefs.types.comeback &&
        hijriDateOf(today) !== null,
    };
    // With the learning-owned setup unchanged, new learners can choose bedtime after their first session.
    const firstDaySleep =
      !upgraded &&
      compatible &&
      !values.has(HABIT_SETTING_KEYS.sleepTime) &&
      !!(await tx.getFirstAsync("SELECT 1 FROM review_sessions WHERE deleted_at IS NULL LIMIT 1"));
    const step =
      graceDue && (!shown || shown.key === "gracePermission")
        ? "gracePermission"
        : STEPS.find(
            (id) =>
              (!shown || shown.key === id) &&
              (upgraded || (id === "sleep" && firstDaySleep)) &&
              eligible[id] &&
              !values.has(answeredKey(id)) &&
              // GR2-01: Home and the recap store the language's calendar at their first read, so a
              // stored calendar alone is not an answer; the question and Settings write its key.
              (!SETTING[id] || id === "monthCalendar" || !values.has(SETTING[id]!)),
          );
    if (!step) return;
    if (step === "permission" || step === "gracePermission") {
      if (!prompt) return;
      result = { step, prompt, anchor: prefs.anchor };
    } else {
      result = { step };
    }
    if (!shown) {
      await tx.runAsync(
        `INSERT INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
         VALUES (?, 'offer', ?, ?, 'home', 'upgrade', ?, '{}')`,
        [impressionId, today, now.toISOString(), step],
      );
    }
  });
  return result;
}

export async function dismissUpgrade(db: AppDatabase, step: UpgradeStep): Promise<void> {
  await db.withTransactionAsync((tx) => putUserSetting(tx, answeredKey(step), "true"));
}
