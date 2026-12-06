import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { DEVICE_ENGAGEMENT_PREFIX } from "@/lib/engagement/log";
import { STANDBY_BUCKETS, type StandbyBucket } from "@/lib/engagement/reliability";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";

/**
 * Device-only: the standby bucket the periodic work last read while Hafiz was in the background, with
 * its local date (3.13). Android moves an app to Active as soon as one of its screens opens, so a
 * read from Home never sees Rare or Restricted; only the background run can.
 */
export const BACKGROUND_STANDBY_KEY = `${DEVICE_ENGAGEMENT_PREFIX}standby_background`;

/**
 * The periodic work runs about once a day, and less often in Restricted. A reading older than this
 * no longer says where Android keeps the app.
 */
export const BACKGROUND_STANDBY_DAYS = 3;

export type BackgroundStandby = Readonly<{ bucket: StandbyBucket; date: LocalDate }>;

export async function noteBackgroundStandby(db: DatabaseExecutor, reading: BackgroundStandby): Promise<void> {
  await putUserSetting(db, BACKGROUND_STANDBY_KEY, JSON.stringify(reading));
}

/** The last background reading, or null when there is none, it is unreadable or it is stale. */
export async function readBackgroundStandby(db: DatabaseExecutor, today: LocalDate): Promise<StandbyBucket | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [BACKGROUND_STANDBY_KEY],
  );
  if (!row) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { bucket, date } = parsed as Record<string, unknown>;
  if (!isLocalDate(date) || typeof bucket !== "string" || !(STANDBY_BUCKETS as readonly string[]).includes(bucket))
    return null;
  if (date <= addDays(today, -BACKGROUND_STANDBY_DAYS) || date > addDays(today, 1)) return null;
  return bucket as StandbyBucket;
}
