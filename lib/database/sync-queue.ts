import type { DatabaseExecutor } from "@/lib/database/types";
import { emitSyncQueued } from "@/lib/sync/events";

export type SyncQueueInsert = {
  tableName: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  rowId: string;
  data: Record<string, any>;
  queuedAt?: string;
};

// 150 rows * 5 bound params = 750 params (< SQLite's 999 parameter limit).
const ENQUEUE_BATCH_SIZE = 150;

/**
 * Enqueue a sync operation. Called after every write to a syncable table.
 */
export async function enqueueSync(
  db: DatabaseExecutor,
  tableName: string,
  operation: "INSERT" | "UPDATE" | "DELETE",
  rowId: string,
  data: Record<string, any>,
  /** The queue time. A deletion passes its own deletion time so the entry and payload agree. */
  queuedAt: string = new Date().toISOString()
): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_queue (table_name, operation, row_id, data, status, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
    [tableName, operation, rowId, JSON.stringify(data), queuedAt]
  );
  emitSyncQueued();
}

/**
 * Enqueue many sync operations in multi-row INSERT batches, emitting once at the end.
 */
export async function enqueueSyncBatch(
  db: DatabaseExecutor,
  entries: readonly SyncQueueInsert[],
  defaultQueuedAt: string = new Date().toISOString()
): Promise<void> {
  if (entries.length === 0) return;
  for (let i = 0; i < entries.length; i += ENQUEUE_BATCH_SIZE) {
    const batch = entries.slice(i, i + ENQUEUE_BATCH_SIZE);
    const placeholders = batch.map(() => "(?, ?, ?, ?, 'pending', ?)").join(", ");
    const params: string[] = [];
    for (const entry of batch) {
      params.push(
        entry.tableName,
        entry.operation,
        entry.rowId,
        JSON.stringify(entry.data),
        entry.queuedAt ?? defaultQueuedAt
      );
    }
    await db.runAsync(
      `INSERT INTO sync_queue (table_name, operation, row_id, data, status, created_at)
       VALUES ${placeholders}`,
      params
    );
  }
  emitSyncQueued();
}

/** Get count of pending sync entries */
export async function getPendingSyncCount(db: DatabaseExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    "SELECT COUNT(*) as count FROM sync_queue WHERE status IN ('pending', 'failed')"
  );
  return row?.count ?? 0;
}

/** Get pending sync entries (oldest first) */
export async function getPendingSyncEntries(
  db: DatabaseExecutor,
  limit: number = 50
): Promise<SyncQueueEntry[]> {
  return db.getAllAsync<SyncQueueEntry>(
    "SELECT * FROM sync_queue WHERE status IN ('pending', 'failed') ORDER BY id ASC LIMIT ?",
    [limit]
  );
}

/** Mark entries as synced */
export async function markSynced(
  db: DatabaseExecutor,
  ids: number[]
): Promise<void> {
  if (ids.length === 0) return;
  const syncedAt = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    const placeholders = batch.map(() => "?").join(",");
    await db.runAsync(
      `UPDATE sync_queue SET status = 'synced', synced_at = ? WHERE id IN (${placeholders})`,
      [syncedAt, ...batch]
    );
  }
}

/** Mark entries as failed */
export async function markFailed(
  db: DatabaseExecutor,
  ids: number[]
): Promise<void> {
  if (ids.length === 0) return;
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    const placeholders = batch.map(() => "?").join(",");
    await db.runAsync(
      `UPDATE sync_queue SET status = 'failed' WHERE id IN (${placeholders})`,
      batch
    );
  }
}

/** Clean up old synced entries (keep last 7 days) */
export async function cleanSyncedEntries(db: DatabaseExecutor): Promise<void> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  await db.runAsync(
    "DELETE FROM sync_queue WHERE status = 'synced' AND synced_at < ?",
    [cutoff.toISOString()]
  );
}

export type SyncQueueEntry = {
  id: number;
  table_name: string;
  operation: string;
  row_id: string;
  data: string;
  status: string;
  created_at: string;
  synced_at: string | null;
};
