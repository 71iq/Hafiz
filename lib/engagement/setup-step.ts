import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { logEngagement } from "@/lib/engagement/log";
import { SETUP_OFFER_KEY, SETUP_SURFACE } from "@/lib/engagement/onboarding";
import { REASON_KEY } from "@/lib/engagement/session-end-load";
import { answeredKey, dismissUpgrade } from "@/lib/engagement/upgrade";
import { accountHonorsEngagementSettings, readHabitSettings, type HabitProfile } from "@/lib/habit/settings";
import { applyPreset, putHifzPlan, readHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { readSetupPermissionPrompt, type PermissionPrompt } from "@/lib/notifications/permission";
import { reminderPlatform } from "@/lib/notifications/platform";
import { readReminderPrefs } from "@/lib/notifications/settings";
import type { ReminderAnchor } from "@/lib/notifications/types";
import { webPushAvailable } from "@/lib/notifications/web-push-load";

/**
 * GR1-05, the LR-7 fallback (7.1, D-13, D-14): the engagement step app/onboarding.tsx shows after
 * HifzSetupFlow saves the plan and before the first session. HifzSetupFlow stays as it is; this step
 * reads what it saved and offers the rows LR-7 would place on its "when" and "pace" steps, plus the
 * reason question. Each part that fails to read is left out, so the step never blocks the start.
 */

export type SetupStepFacts = Readonly<{
  /** The reminder time the setup saved (the plan's "when"), or null when it could not be read. */
  anchor: ReminderAnchor | null;
  /** D-13 ask 1, when reminders are on and the OS can still ask. */
  prompt: PermissionPrompt | null;
  /** Reminders are already allowed on this device. */
  granted: boolean;
  /** On the web with browser reminders available: ob.permission.web instead of an ask. */
  webNote: boolean;
  /** The bedtime row: no bedtime stored or answered yet, on a client whose account honors it. */
  sleep: boolean;
  storedSleep: number | null;
  /** The reason question: not for a child, and only while no reason was kept or skipped. */
  reason: boolean;
}>;

const NONE: SetupStepFacts = {
  anchor: null,
  prompt: null,
  granted: false,
  webNote: false,
  sleep: false,
  storedSleep: null,
  reason: false,
};

async function quiet<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    console.warn("[Onboarding] The setup step could not read a part:", error);
    return fallback;
  }
}

export async function loadSetupStep(
  db: DatabaseExecutor,
  { profile, web }: Readonly<{ profile: HabitProfile; web: boolean }>,
): Promise<SetupStepFacts> {
  const [prefs, settings, permission, prompt, stored] = await Promise.all([
    quiet(readReminderPrefs(db), null),
    quiet(readHabitSettings(db), null),
    quiet(reminderPlatform.getPermission(), null),
    quiet(readSetupPermissionPrompt(db), null),
    quiet(
      db.getAllAsync<{ key: string }>("SELECT key FROM user_settings WHERE deleted_at IS NULL AND key IN (?, ?)", [
        REASON_KEY,
        answeredKey("sleep"),
      ]),
      null,
    ),
  ]);
  if (!prefs) return NONE;
  const keys = new Set((stored ?? []).map((row) => row.key));
  // Web writes the bedtime only for an account an engagement-aware Android client honors (P-13).
  const compatible = !web || (settings !== null && accountHonorsEngagementSettings(settings));
  return {
    anchor: prefs.anchor,
    prompt: prefs.enabled ? prompt : null,
    granted: reminderPlatform.supportsScheduling && prefs.enabled && permission?.status === "granted",
    webNote: web && prefs.enabled && webPushAvailable(),
    sleep:
      settings !== null &&
      stored !== null &&
      compatible &&
      settings.sleepTime === null &&
      !keys.has(answeredKey("sleep")),
    storedSleep: settings?.sleepTime ?? null,
    reason: profile !== "child" && stored !== null && !keys.has(REASON_KEY),
  };
}

/** 6.11: a pace worth the capacity note: one page or more of new lines a day, or an hour or more. */
export function isHighSetupPace(plan: HifzPlan): boolean {
  return plan.method === "standard" && (plan.newPerDay >= 1 || plan.dailyBudgetMin >= 60);
}

/** The lighter pace offered: the part-time preset on the same plan (unit, anchor and portion kept). */
export function lighterSetupPlan(plan: HifzPlan): HifzPlan {
  return applyPreset(plan, "part_time_adult");
}

/**
 * Saves the lighter pace when the stored plan is still the one the setup saved; otherwise the stored
 * plan wins (another device or tab changed it) and is returned unchanged.
 */
export async function saveSetupPace(db: AppDatabase, saved: HifzPlan, lighter: HifzPlan): Promise<HifzPlan> {
  let result = saved;
  await db.withTransactionAsync(async (tx) => {
    const live = await readHifzPlan(tx);
    if (!live || JSON.stringify(live) !== JSON.stringify(saved)) {
      if (live) result = live;
      return;
    }
    await putHifzPlan(tx, lighter);
    result = lighter;
  });
  return result;
}

/** The reason, kept on this device only (P-02), as the session end keeps it. */
export async function saveSetupReason(db: DatabaseExecutor, text: string): Promise<void> {
  const trimmed = text.trim();
  if (trimmed) await putUserSetting(db, REASON_KEY, trimmed);
}

/** Not now on the bedtime: Home's upgrade card does not ask again after the first session. */
export async function skipSetupSleep(db: AppDatabase): Promise<void> {
  await dismissUpgrade(db, "sleep");
}

/** M-24 and D-55: which rows the setup step showed, once. */
export async function recordSetupOffer(
  db: DatabaseExecutor,
  shown: Readonly<{ permission: boolean; sleep: boolean; pace: boolean; reason: boolean }>,
  now = new Date(),
): Promise<void> {
  await logEngagement(db, { kind: "offer", surface: SETUP_SURFACE, key: SETUP_OFFER_KEY, data: { ...shown }, now });
}
