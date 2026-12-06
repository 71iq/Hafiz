import type { DatabaseExecutor } from "@/lib/database/types";
import { compareSyncTimestamps } from "@/lib/database/sync-timestamps";
import type { LocalDate } from "@/lib/habit/dates";
import type { ExcuseReason, HabitDayRow } from "@/lib/habit/types";

/**
 * D-29 excuse privacy: the excuse syncs, the reason does not. habit_days and every upload carry
 * `'other'` for an excused day; the true reason lives only in the device-only excuse_detail table,
 * which only the break sheet reads. A detail row belongs to one excuse: it holds that excuse's
 * excuse_updated_at, so an excuse written later elsewhere, or another account's restored day, never
 * shows this device's reason.
 */
export const SHARED_EXCUSE_REASON: ExcuseReason = "other";

/** The reason that may leave the device or be stored in habit_days: 'other' for any excuse. */
export function sharedReason(reason: ExcuseReason | null): ExcuseReason | null {
  return reason === null ? null : SHARED_EXCUSE_REASON;
}

/** The instant a detail row is keyed to: the excuse's write time, or the row's for a legacy row with none. */
export function excuseInstantOf(row: Pick<HabitDayRow, "excuse_updated_at" | "updated_at">): string {
  return row.excuse_updated_at ?? row.updated_at;
}

/** The row as habit_days stores it: the reason is 'other' whenever there is one. */
export function storedHabitRow(row: HabitDayRow): HabitDayRow {
  const reason = sharedReason(row.reason);
  return reason === row.reason ? row : { ...row, reason };
}

type DetailRow = { local_date: LocalDate; reason: ExcuseReason; updated_at: string };

/**
 * Keep excuse_detail in step with a row about to be written. A true reason is kept for that excuse;
 * a withdrawn excuse drops its detail, and a detail row for an earlier excuse is dropped once a
 * different excuse replaces it.
 */
export async function recordExcuseDetail(db: DatabaseExecutor, row: HabitDayRow): Promise<void> {
  if (row.reason === null) {
    await db.runAsync("DELETE FROM excuse_detail WHERE local_date = ?", [row.local_date]);
    return;
  }
  const instant = excuseInstantOf(row);
  if (row.reason !== SHARED_EXCUSE_REASON) {
    await db.runAsync("INSERT OR REPLACE INTO excuse_detail (local_date, reason, updated_at) VALUES (?, ?, ?)", [
      row.local_date,
      row.reason,
      instant,
    ]);
    return;
  }
  const detail = await db.getFirstAsync<DetailRow>(
    "SELECT local_date, reason, updated_at FROM excuse_detail WHERE local_date = ?",
    [row.local_date],
  );
  if (detail && compareSyncTimestamps(detail.updated_at, instant) !== 0) {
    await db.runAsync("DELETE FROM excuse_detail WHERE local_date = ?", [row.local_date]);
  }
}

/** The reason the break sheet shows: this device's own for the same excuse, else the stored one. */
export function shownReason(
  row: Pick<HabitDayRow, "reason" | "excuse_updated_at" | "updated_at">,
  detail: Pick<DetailRow, "reason" | "updated_at"> | null,
): ExcuseReason | null {
  if (row.reason === null) return null;
  if (detail && compareSyncTimestamps(detail.updated_at, excuseInstantOf(row)) === 0) return detail.reason;
  return row.reason;
}

/**
 * D-29 first run, and every start after it: before any pull, every true reason still in habit_days
 * (an install upgraded from 1.0.21 or older, or a row pulled from an older client before the server
 * backstop) is copied to excuse_detail and the row keeps 'other'. Queue entries are rewritten too,
 * so a reason queued by the older version never leaves the device, and a sent entry kept until the
 * queue is pruned no longer holds one. Timestamps and statuses are
 * unchanged and nothing is queued, so the merge and other devices see the same excuse.
 */
export async function protectExcuseReasons(db: DatabaseExecutor): Promise<void> {
  const rows = await db.getAllAsync<Pick<HabitDayRow, "local_date" | "reason" | "excuse_updated_at" | "updated_at">>(
    "SELECT local_date, reason, excuse_updated_at, updated_at FROM habit_days WHERE reason IS NOT NULL AND reason <> ?",
    [SHARED_EXCUSE_REASON],
  );
  for (const row of rows) {
    await db.runAsync("INSERT OR REPLACE INTO excuse_detail (local_date, reason, updated_at) VALUES (?, ?, ?)", [
      row.local_date,
      row.reason,
      excuseInstantOf(row),
    ]);
    await db.runAsync("UPDATE habit_days SET reason = ? WHERE local_date = ?", [SHARED_EXCUSE_REASON, row.local_date]);
  }

  const queued = await db.getAllAsync<{ id: number; data: string }>(
    // Payloads are JSON.stringify output, so these patterns skip entries with no reason or 'other'.
    `SELECT id, data FROM sync_queue WHERE table_name = 'habit_days'
       AND data NOT LIKE '%"reason":null%' AND data NOT LIKE '%"reason":"other"%'`,
  );
  for (const entry of queued) {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(entry.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (payload.reason === null || payload.reason === undefined || payload.reason === SHARED_EXCUSE_REASON) continue;
    await db.runAsync("UPDATE sync_queue SET data = ? WHERE id = ?", [
      JSON.stringify({ ...payload, reason: SHARED_EXCUSE_REASON }),
      entry.id,
    ]);
  }
}

/** The true reasons by date, for the break sheet. */
export async function readExcuseDetails(
  db: DatabaseExecutor,
  from: LocalDate,
  to: LocalDate,
): Promise<Map<LocalDate, DetailRow>> {
  const rows = await db.getAllAsync<DetailRow>(
    "SELECT local_date, reason, updated_at FROM excuse_detail WHERE local_date >= ? AND local_date <= ?",
    [from, to],
  );
  return new Map(rows.map((row) => [row.local_date, row]));
}
