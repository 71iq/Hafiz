import { localDateOf } from "@/lib/habit/dates";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { writeAddressForm, type AddressForm } from "@/lib/engagement/address";
import { HABIT_SETTING_KEYS, type HabitProfile } from "@/lib/habit/settings";

/** Completed the Welcome screen that includes profile choice. Older completions are eligible for the upgrade series. */
export const ENGAGEMENT_ONBOARDING_KEY = "habit_engagement_onboarded";

export async function completeOnboarding(
  db: AppDatabase,
  profile: HabitProfile | null,
  address: AddressForm | null,
): Promise<void> {
  await db.withTransactionAsync(async (tx) => {
    if (profile !== null) await putUserSetting(tx, HABIT_SETTING_KEYS.profile, profile);
    if (address !== null) await writeAddressForm(tx, address);
    await putUserSetting(tx, ENGAGEMENT_ONBOARDING_KEY, "true");
    await putUserSetting(tx, "onboarding_completed", "true");
  });
}

/** End the first visit when it backgrounds, or on the next cold start if the OS killed it first. */
export async function recordFirstVisitEnd(db: DatabaseExecutor, at: Date): Promise<void> {
  await db.runAsync(
    `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, key, data)
     SELECT 'onboarding:first_run_end', 'onboarding', ?, ?, 'first_run_end', '{}'
     WHERE EXISTS (SELECT 1 FROM engagement_log WHERE id = 'onboarding:first_launch' AND at <= ?)`,
    [localDateOf(at), at.toISOString(), at.toISOString()],
  );
}

/** M-13 and M-14 are local to a new install. A second mount in this launch must keep the original start. */
export async function recordFirstVisit(db: AppDatabase, launchedAt: Date): Promise<void> {
  const stamp = launchedAt.toISOString();
  await db.withTransactionAsync(async (tx) => {
    const first = await tx.getFirstAsync<{ at: string }>(
      "SELECT at FROM engagement_log WHERE id = 'onboarding:first_launch'",
    );
    if (first) {
      if (first.at < stamp) await recordFirstVisitEnd(tx, launchedAt);
      return;
    }
    // A restored account, a pre-onboarding install with sessions, or a first visit whose log aged
    // out of the 180-day window must never get a new onboarding measurement.
    const result = await tx.runAsync(
      `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, key, data)
       SELECT 'onboarding:first_launch', 'onboarding', ?, ?, 'first_launch', '{}'
       WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key = 'device_onboarding_visit_seen'
                         OR (key = 'onboarding_completed' AND value = 'true' AND deleted_at IS NULL))
         AND NOT EXISTS (SELECT 1 FROM review_sessions LIMIT 1)`,
      [localDateOf(launchedAt), stamp],
    );
    if (result.changes) await putUserSetting(tx, "device_onboarding_visit_seen", "true");
  });
}
