import type { AppDatabase } from "@/lib/database/types";

/** 3.13: a holder that never released the lock (a killed process) loses it after 2 minutes. */
export const ENGAGEMENT_LOCK_TTL_MS = 2 * 60 * 1000;

/**
 * 3.13: take the single-flight lock that foreground replans and periodic work share, as one row in
 * engagement_lock taken with INSERT ... WHERE NOT EXISTS in a transaction. Returns whether `owner`
 * holds it now. A lock older than 2 minutes is taken over; the same owner may take it again.
 */
export async function acquireEngagementLock(
  database: AppDatabase,
  owner: string,
  now: Date = new Date(),
): Promise<boolean> {
  let held = false;
  await database.withTransactionAsync(async (db) => {
    await db.runAsync("DELETE FROM engagement_lock WHERE acquired_at < ?", [
      new Date(now.getTime() - ENGAGEMENT_LOCK_TTL_MS).toISOString(),
    ]);
    await db.runAsync("UPDATE engagement_lock SET acquired_at = ? WHERE owner = ?", [now.toISOString(), owner]);
    await db.runAsync(
      "INSERT INTO engagement_lock (id, owner, acquired_at) SELECT 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM engagement_lock)",
      [owner, now.toISOString()],
    );
    const row = await db.getFirstAsync<{ owner: string }>("SELECT owner FROM engagement_lock WHERE id = 1");
    held = row?.owner === owner;
  });
  return held;
}

export async function releaseEngagementLock(database: AppDatabase, owner: string): Promise<void> {
  await database.runAsync("DELETE FROM engagement_lock WHERE owner = ?", [owner]);
}

/**
 * Run `work` under the lock, or return null without running it while another owner holds it. The
 * lock is released however `work` ends.
 */
export async function withEngagementLock<T>(
  database: AppDatabase,
  owner: string,
  work: () => Promise<T>,
  now: Date = new Date(),
): Promise<T | null> {
  if (!(await acquireEngagementLock(database, owner, now))) return null;
  try {
    return await work();
  } finally {
    await releaseEngagementLock(database, owner);
  }
}
