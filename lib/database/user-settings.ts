import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { enqueueSync } from "@/lib/database/sync-queue";

// Spec 7.6: plan, habit and personal-weight settings sync. Hifz plan keys are listed one by one
// because hifz_auto_delay_ms and hifz_auto_advance_page are reader preferences that stay on the device.
// Device-only keys use "device_" or "notif_" names outside these lists (the prayer location never
// leaves the device).
const SYNCABLE_SETTING_PREFIXES = [
  "deck_",
  "review_settings_",
  "smart_deck_filter_",
  "card_answer_",
  "habit_",
  "fsrs_weights_",
  "notif_pref_",
];
const SYNCABLE_SETTING_KEYS = new Set([
  "daily_review_limit",
  "last_mushaf_position",
  "onboarding_completed",
  "hifz_plan",
  "hifz_minimum_wird",
  "hifz_meanings_count",
  "hifz_t_new",
  "hifz_t_rev",
  "hifz_manzil_cycle_start",
  // UNIT-02: the ayah deck's new-card limit before a switch to page review, restored on switching back.
  "hifz_ayah_new_cards_limit",
]);

export type UserSettingRow = {
  key: string;
  value: string;
  updated_at: string | null;
  deleted_at?: string | null;
};

/**
 * Keys earlier builds synced that now stay on the device: habit_profile, the child setup choice
 * (engagement D-27, owner decision 2026-11-30; lib/habit/settings.ts LEGACY_PROFILE_KEY). They are
 * never queued, uploaded with a value, pulled or restored. The only upload allowed is the empty
 * tombstone keepProfileOnDevice queues to remove the server copy.
 */
const RETIRED_SYNCED_SETTING_KEYS: ReadonlySet<string> = new Set(["habit_profile"]);

export function isRetiredSyncedSetting(key: string): boolean {
  return RETIRED_SYNCED_SETTING_KEYS.has(key);
}

export function isSyncableUserSetting(key: string): boolean {
  if (isRetiredSyncedSetting(key)) return false;
  return SYNCABLE_SETTING_KEYS.has(key) || SYNCABLE_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function userSettingToSyncData(row: UserSettingRow): Record<string, string | null> {
  return {
    key: row.key,
    value: row.value,
    updated_at: row.updated_at ?? new Date().toISOString(),
    deleted_at: row.deleted_at ?? null,
  };
}

/**
 * The updated_at of a default the app settles on its own (not a user's choice). Keep-newer sync on
 * both sides lets any real write beat it, including an older choice from another device that this
 * device has not pulled yet.
 */
export const SETTLED_DEFAULT_AT = "1970-01-01T00:00:00.000Z";

/**
 * Write one setting with the given executor. A syncable key also queues its upload, so pass a
 * transaction when the two writes must commit together. `updatedAt` defaults to now; pass
 * SETTLED_DEFAULT_AT for a default the user did not choose.
 */
export async function putUserSetting(
  db: DatabaseExecutor,
  key: string,
  value: string,
  updatedAt: string = new Date().toISOString(),
): Promise<void> {
  await db.runAsync(
    "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
    [key, value, updatedAt],
  );
  if (!isSyncableUserSetting(key)) return;
  await enqueueSync(db, "user_settings", "UPDATE", key, {
    key,
    value,
    updated_at: updatedAt,
    deleted_at: null,
  });
}

/** Delete one setting with the given executor, queueing a syncable key's tombstone. */
export async function removeUserSetting(db: DatabaseExecutor, key: string): Promise<void> {
  const deletedAt = new Date().toISOString();
  await db.runAsync("DELETE FROM user_settings WHERE key = ?", [key]);
  if (!isSyncableUserSetting(key)) return;
  await enqueueSync(db, "user_settings", "DELETE", key, {
    key,
    value: "",
    updated_at: deletedAt,
    deleted_at: deletedAt,
  });
}

/** Save a setting. A syncable key and its queued upload commit together or not at all. */
export async function writeUserSetting(db: AppDatabase, key: string, value: string): Promise<void> {
  if (!isSyncableUserSetting(key)) return putUserSetting(db, key, value);
  await db.withTransactionAsync((tx) => putUserSetting(tx, key, value));
}

/** Delete a setting. A syncable key and its queued tombstone commit together or not at all. */
export async function deleteUserSetting(db: AppDatabase, key: string): Promise<void> {
  if (!isSyncableUserSetting(key)) return removeUserSetting(db, key);
  await db.withTransactionAsync((tx) => removeUserSetting(tx, key));
}
