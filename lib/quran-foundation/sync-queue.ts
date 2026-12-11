import type { DatabaseExecutor } from "@/lib/database/types";
import { buildQfRange } from "./user-types";

export type QfEntityType = "bookmark" | "private_note";
export type QfOperation = "UPSERT" | "DELETE";

export type LocalBookmarkRow = {
  surah: number;
  ayah: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  qf_bookmark_id: string | null;
  qf_synced_at: string | null;
  qf_sync_error: string | null;
  qf_is_in_default_collection: number | null;
  qf_collections_count: number | null;
};

export type LocalPrivateNoteRow = {
  id: string;
  surah: number;
  ayah_start: number;
  ayah_end: number;
  content: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  qf_note_id: string | null;
  qf_synced_at: string | null;
  qf_sync_error: string | null;
  qf_ranges_json: string | null;
};

export async function enqueueQfSync(
  db: DatabaseExecutor,
  entityType: QfEntityType,
  operation: QfOperation,
  localId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO qf_sync_queue
      (entity_type, operation, local_id, data, status, attempt_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
    [entityType, operation, localId, JSON.stringify(data), now, now],
  );
}

export async function getPendingQfSyncCount(db: DatabaseExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    "SELECT COUNT(*) as count FROM qf_sync_queue WHERE status IN ('pending', 'failed')",
  );
  return row?.count ?? 0;
}

export function bookmarkToSyncPayload(row: LocalBookmarkRow): Record<string, unknown> {
  return {
    surah: row.surah,
    ayah: row.ayah,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
    qf_bookmark_id: row.qf_bookmark_id,
    qf_synced_at: row.qf_synced_at,
    qf_sync_error: row.qf_sync_error,
    qf_is_in_default_collection: Boolean(row.qf_is_in_default_collection),
    qf_collections_count: row.qf_collections_count ?? 0,
  };
}

export function noteToSyncPayload(
  row: LocalPrivateNoteRow,
  options?: { fallbackRange?: boolean },
): Record<string, unknown> {
  const fallback = options?.fallbackRange ? [buildQfRange(row.surah, row.ayah_start, row.ayah_end)] : null;
  let parsedRanges: unknown = fallback;
  if (row.qf_ranges_json) {
    try {
      parsedRanges = JSON.parse(row.qf_ranges_json);
    } catch {
      parsedRanges = options?.fallbackRange ? null : row.qf_ranges_json;
    }
  }
  return {
    id: row.id,
    surah: row.surah,
    ayah_start: row.ayah_start,
    ayah_end: row.ayah_end,
    content: row.content,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
    qf_note_id: row.qf_note_id,
    qf_synced_at: row.qf_synced_at,
    qf_sync_error: row.qf_sync_error,
    qf_ranges_json: parsedRanges,
  };
}
