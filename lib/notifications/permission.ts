import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { reminderPlatform } from "@/lib/notifications/platform";
import type { PermissionState } from "@/lib/notifications/platform-types";
import { rescheduleReminders } from "@/lib/notifications/schedule";
import { LOCAL_KEYS, optInPromptsSchema, readLocalSetting, writeLocalSetting, type OptInPrompts } from "@/lib/notifications/settings";

/** ONB-03: at most 4 prompts. */
const MAX_PERMISSION_PROMPTS = 4;
const DAY_MS = 86_400_000;

/**
 * Spec 8.10. Ask again only after growing gaps: 2 days after the first prompt, 7 after the second,
 * 14 after the third, and never after the fourth.
 */
export function canAskNotificationPermission(count: number, lastShown: Date | null, now: Date): boolean {
  if (count >= MAX_PERMISSION_PROMPTS) return false;
  if (!lastShown) return true;
  const gapDays = count <= 1 ? 2 : count === 2 ? 7 : 14;
  return now.getTime() - lastShown.getTime() >= gapDays * DAY_MS;
}

export async function readOptInPrompts(db: DatabaseExecutor): Promise<OptInPrompts> {
  return (await readLocalSetting(db, LOCAL_KEYS.optInPrompts, optInPromptsSchema)) ?? { count: 0, last_shown_at: null };
}

export type PermissionPrompt = Readonly<{ number: number; action: "request" | "settings" }>;

function gapPassed(prompts: OptInPrompts, now: Date): boolean {
  // Old records do not distinguish an in-app refusal from a system dialog. Keep their original gap.
  const last = prompts.count === 1 && prompts.first_declined_in_app ? null : prompts.last_shown_at;
  return canAskNotificationPermission(prompts.count, last ? new Date(last) : null, now);
}

export async function readPermissionPrompt(db: DatabaseExecutor, { now = new Date() } = {}): Promise<PermissionPrompt | null> {
  if (!reminderPlatform.supportsScheduling) return null;
  const permission = await reminderPlatform.getPermission();
  if (permission.status === "granted" || permission.status === "unsupported") return null;
  const prompts = await readOptInPrompts(db);
  if (!gapPassed(prompts, now) || (!permission.canAskAgain && prompts.count < 2)) return null;
  const session = await db.getFirstAsync<{ found: number }>(
    `SELECT 1 AS found FROM review_sessions WHERE deleted_at IS NULL
     AND (cards_reviewed > 0 OR pages_reviewed > 0 OR new_lines > 0 OR minimum_met = 1) LIMIT 1`,
  );
  return session ? { number: prompts.count + 1, action: permission.canAskAgain ? "request" : "settings" } : null;
}

/**
 * D-13 ask 1 on the setup step (GR1-05, LR-7 fallback): the first ask, before any session, when the
 * OS can still show its dialog. Later asks keep readPermissionPrompt's session and gap rules.
 */
export async function readSetupPermissionPrompt(db: DatabaseExecutor): Promise<PermissionPrompt | null> {
  if (!reminderPlatform.supportsScheduling) return null;
  const permission = await reminderPlatform.getPermission();
  if (permission.status === "granted" || permission.status === "unsupported" || !permission.canAskAgain) return null;
  const prompts = await readOptInPrompts(db);
  return prompts.count === 0 ? { number: 1, action: "request" } : null;
}

/** Two surfaces may have loaded the same offer. Only the first answer consumes it. */
export async function answerPermissionPrompt(
  db: AppDatabase, prompt: PermissionPrompt, allow: boolean, { now = new Date() } = {},
): Promise<void> {
  const permission = await reminderPlatform.getPermission();
  if (permission.status === "granted" || permission.status === "unsupported") return;
  let previous: OptInPrompts | undefined;
  await db.withTransactionAsync(async (tx) => {
    const prompts = await readOptInPrompts(tx);
    if (prompts.count + 1 !== prompt.number || !gapPassed(prompts, now)) return;
    await writeLocalSetting(tx, LOCAL_KEYS.optInPrompts, {
      count: prompt.number,
      last_shown_at: now.toISOString(),
      ...(prompt.number === 1 && !allow ? { first_declined_in_app: true } : {}),
    });
    previous = prompts;
  });
  if (!previous || !allow) return;
  const restore = previous;
  try {
    if (prompt.action === "settings" || (!permission.canAskAgain && prompt.number >= 3)) {
      await openNotificationSystemSettings();
    } else if (permission.canAskAgain) {
      await requestNotificationPermission(db, { now });
    }
  } catch (error) {
    // Keep a later answer intact if the user opened this card on another surface in the meantime.
    await db.withTransactionAsync(async tx => {
      const current = await readOptInPrompts(tx);
      if (current.count === prompt.number && current.last_shown_at === now.toISOString()) {
        await writeLocalSetting(tx, LOCAL_KEYS.optInPrompts, restore);
      }
    });
    throw error;
  }
}

export function getNotificationPermission(): Promise<PermissionState> {
  return reminderPlatform.getPermission();
}

/** An explicit request, either from Settings or an answered card. */
export async function requestNotificationPermission(db: AppDatabase, { now = new Date() } = {}): Promise<PermissionState> {
  if (!reminderPlatform.supportsScheduling) return reminderPlatform.getPermission();
  const current = await reminderPlatform.getPermission();
  if (current.status === "granted") {
    await rescheduleReminders(db, { now });
    return current;
  }
  const result = await reminderPlatform.requestPermission();
  if (result.status === "granted") await rescheduleReminders(db, { now });
  return result;
}

/** When the OS will not prompt again, the settings section links to system settings instead. */
export function openNotificationSystemSettings(): Promise<void> {
  return reminderPlatform.openSystemSettings();
}
