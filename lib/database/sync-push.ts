import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  decodeSyncQueueEntry,
  decodeSyncFreshness,
  decodeStudyCardFreshness,
  decodeSyncedStudyLogExists,
  type SyncTable,
} from "@/lib/database/sync-payloads";
import { compareSyncTimestamps } from "@/lib/database/sync-timestamps";
import {
  getPendingSyncEntries,
  markSynced,
  markFailed,
  cleanSyncedEntries,
  enqueueSync,
  enqueueSyncBatch,
  type SyncQueueEntry,
  type SyncQueueInsert,
} from "./sync-queue";
import { readUserSettings } from "@/lib/database/setting-reads";
import { isSyncableUserSetting, userSettingToSyncData } from "@/lib/database/user-settings";
import { errorMessage } from "@/lib/error-message";
import { habitDaySyncData } from "@/lib/habit/queries";
import type { HabitDayRow } from "@/lib/habit/types";
import {
  habitBackfillKey,
  highlightSyncId,
  initialBackfillKey,
  markBackfillComplete,
  reviewedLater,
  runBounded,
  userSettingsBackfillKey,
  type SyncOwner,
} from "@/lib/database/sync-common";

const PUSH_TABLE_CONCURRENCY = 4;
const PUSH_ROW_CONCURRENCY = 6;

export type PushResult = { pushed: number; failed: number; hadSuccessfulEntry: boolean };

/**
 * Process the local sync queue — push pending changes to Supabase.
 * Retains group acknowledgement counts and whether any entry completed before a failure.
 */
export async function pushSyncQueue(db: AppDatabase, owner: SyncOwner): Promise<PushResult> {
  const empty = { pushed: 0, failed: 0, hadSuccessfulEntry: false };
  if (!isSupabaseConfigured()) return empty;

  owner.requireCurrent();
  const { userId } = owner;

  const initialKey = initialBackfillKey(userId);
  const settingsKey = userSettingsBackfillKey(userId);
  const habitKey = habitBackfillKey(userId);
  const backfillFlags = await readUserSettings(db, [initialKey, settingsKey, habitKey]);
  owner.requireCurrent();

  if (backfillFlags.get(initialKey) !== "true") {
    await enqueueInitialLocalDataForSync(db, userId);
    owner.requireCurrent();
  }
  if (backfillFlags.get(settingsKey) !== "true") {
    await enqueueSyncableUserSettingsForSync(db, userId);
    owner.requireCurrent();
  }
  if (backfillFlags.get(habitKey) !== "true") {
    await enqueueHabitDataForSync(db, userId);
    owner.requireCurrent();
  }

  const entries = await getPendingSyncEntries(db, 10000);
  owner.requireCurrent();
  if (entries.length === 0) return empty;

  // Group entries by table for batch operations
  const groups = groupByTable(entries);
  const syncedIds: number[] = [];
  const failedIds: number[] = [];
  let hadSuccessfulEntry = false;

  const tableEntriesList = Array.from(groups.entries());
  let studyCardsDone: Promise<void> | null = null;
  let resolveStudyCardsDone: (() => void) | null = null;
  if (groups.has("study_cards") && groups.has("study_log")) {
    // Place study_cards ahead of study_log so it always starts first and can never starve a worker.
    const cardsIndex = tableEntriesList.findIndex(([name]) => name === "study_cards");
    const logIndex = tableEntriesList.findIndex(([name]) => name === "study_log");
    if (cardsIndex > logIndex) {
      const [cardsGroup] = tableEntriesList.splice(cardsIndex, 1);
      tableEntriesList.splice(logIndex, 0, cardsGroup!);
    }
    studyCardsDone = new Promise<void>((resolve) => {
      resolveStudyCardsDone = resolve;
    });
  }

  await runBounded(tableEntriesList, PUSH_TABLE_CONCURRENCY, async ([tableName, tableEntries]) => {
    // Keep study_cards ahead of study_log so new cards land before their review log entries.
    if (tableName === "study_log" && studyCardsDone) await studyCardsDone;
    owner.requireCurrent();
    try {
      await pushTableEntries(tableEntries, userId, () => {
        hadSuccessfulEntry = true;
      });
      owner.requireCurrent();
      syncedIds.push(...tableEntries.map((e) => e.id));
    } catch (err) {
      owner.requireCurrent();
      console.warn("[Sync] Failed to push queued changes:", errorMessage(err));
      failedIds.push(...tableEntries.map((e) => e.id));
    } finally {
      if (tableName === "study_cards") resolveStudyCardsDone?.();
    }
  });

  owner.requireCurrent();
  // Mark results
  if (syncedIds.length > 0) await markSynced(db, syncedIds);
  owner.requireCurrent();
  if (failedIds.length > 0) await markFailed(db, failedIds);
  owner.requireCurrent();

  // Clean up old synced entries periodically
  await cleanSyncedEntries(db);

  return { pushed: syncedIds.length, failed: failedIds.length, hadSuccessfulEntry };
}

function groupByTable(entries: SyncQueueEntry[]): Map<string, SyncQueueEntry[]> {
  const groups = new Map<string, SyncQueueEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.table_name) ?? [];
    group.push(entry);
    groups.set(entry.table_name, group);
  }
  return groups;
}

async function pushTableEntries(
  entries: SyncQueueEntry[],
  userId: string,
  onEntryCompleted: () => void,
): Promise<void> {
  // Validate the entire group before its first remote write. Never ACK stripped future fields.
  const decoded = entries.map((entry) => decodeSyncQueueEntry(entry, userId));
  // Entries for the same row_id stay strictly FIFO; distinct rows upload with bounded concurrency.
  const lanesByRowId = new Map<string, (typeof decoded)[number][]>();
  for (const entry of decoded) {
    const lane = lanesByRowId.get(entry.rowId);
    if (lane) lane.push(entry);
    else lanesByRowId.set(entry.rowId, [entry]);
  }
  await runBounded(Array.from(lanesByRowId.values()), PUSH_ROW_CONCURRENCY, async (lane) => {
    for (const entry of lane) {
      if (entry.operation === "DELETE") {
        await pushDelete(entry.table, entry.rowId, userId, entry.queuedAt, entry.data);
      } else {
        await pushUpsert(entry.table, entry.data, userId);
      }
      onEntryCompleted();
    }
  });
}

type SyncKeyColumns = readonly string[];
type SyncTableSpec = {
  /** Key columns used for onConflict (`user_id,<cols>`) and equality filters. */
  keys: SyncKeyColumns;
  /** Whether deleted_at is normalized to `null` on upload. */
  softDelete?: boolean;
};

const SYNC_TABLE_SPECS: Record<SyncTable, SyncTableSpec> = {
  user_settings: { keys: ["key"], softDelete: true },
  user_word_meanings: { keys: ["surah", "ayah", "word_pos"], softDelete: true },
  study_cards: { keys: ["id"], softDelete: true },
  study_log: { keys: ["id"] },
  bookmarks: { keys: ["surah", "ayah"] },
  highlights: { keys: ["id"], softDelete: true },
  private_notes: { keys: ["id"] },
  reflection_journey_entries: { keys: ["level_id"] },
  achievement_unlocks: { keys: ["achievement_id"] },
  habit_days: { keys: ["local_date"] },
  review_sessions: { keys: ["id"], softDelete: true },
  recitation_errors: { keys: ["id"], softDelete: true },
};

type SyncRow = Record<string, unknown>;

function stringField(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function applyKeyFilter<Q extends { eq: (col: string, value: unknown) => Q }>(
  query: Q,
  tableName: SyncTable,
  row: SyncRow,
): Q | null {
  if (tableName === "highlights") return row.sync_id ? query.eq("sync_id", row.sync_id) : query.eq("id", row.id);
  let next = query;
  for (const col of SYNC_TABLE_SPECS[tableName].keys) {
    if (col === "id" && !row.id) return null;
    next = next.eq(col, row[col]);
  }
  return next;
}

function applyRowIdFilter<Q extends { eq: (col: string, value: unknown) => Q }>(
  query: Q,
  tableName: SyncTable,
  rowId: string,
): Q {
  if (tableName === "highlights") {
    return rowId.startsWith("highlight:") ? query.eq("sync_id", rowId) : query.eq("id", rowId);
  }
  const keys = SYNC_TABLE_SPECS[tableName].keys;
  if (keys.length === 1) return query.eq(keys[0], rowId);
  const parts = rowId.split(":").map(Number);
  return keys.reduce((q, col, index) => q.eq(col, parts[index]), query);
}

async function pushUpsert(tableName: SyncTable, data: SyncRow, userId: string): Promise<void> {
  const syncedAt = new Date().toISOString();
  const row = normalizeRemoteRow(tableName, { ...data, user_id: userId, synced_at: syncedAt });
  if (tableName === "study_log") {
    await pushStudyLog(row, userId);
    return;
  }

  const onConflict =
    tableName === "highlights" && row.sync_id
      ? "user_id,sync_id"
      : `user_id,${SYNC_TABLE_SPECS[tableName].keys.join(",")}`;

  // Habit days merge on the server (private.merge_habit_day), so an older upload still contributes.
  if (tableName !== "habit_days" && (await remoteIsNewer(tableName, row, userId))) return;

  const { error } = await supabase.from(tableName).upsert(row, { onConflict });
  if (error) throw error;
}

async function pushStudyLog(row: SyncRow, userId: string): Promise<void> {
  const { data: existing, error: existingError } = await supabase
    .from("study_log")
    .select("id")
    .eq("user_id", userId)
    .eq("card_id", row.card_id)
    .eq("reviewed_at", row.reviewed_at)
    .limit(1)
    .maybeSingle();

  if (existingError) throw existingError;
  if (decodeSyncedStudyLogExists(existing, userId)) return;

  const { error: logError } = await supabase.from("study_log").insert(row);
  if (logError && !logError.message.includes("duplicate")) throw logError;
}

function normalizeRemoteRow(tableName: SyncTable, row: SyncRow): SyncRow {
  if (tableName === "highlights") {
    if (!row.sync_id && row.surah && row.ayah && row.color) row.sync_id = highlightSyncId(row);
    if (row.sync_id) delete row.id;
    // Legacy local highlights can carry an empty updated_at. The server column is TIMESTAMPTZ and the
    // freshness check needs a real instant, so use the row's own deletion or creation time.
    if (row.updated_at === "") row.updated_at = row.deleted_at || row.created_at;
  }
  if (SYNC_TABLE_SPECS[tableName].softDelete) row.deleted_at = row.deleted_at ?? null;
  return row;
}

function rowTimestamp(row: SyncRow, tableName: SyncTable): string | null {
  if (tableName === "achievement_unlocks") return stringField(row.unlocked_at) ?? stringField(row.synced_at);
  return stringField(row.updated_at) ?? stringField(row.created_at) ?? stringField(row.synced_at);
}

async function remoteIsNewer(tableName: SyncTable, row: SyncRow, userId: string): Promise<boolean> {
  const localTimestamp = rowTimestamp(row, tableName);
  if (!localTimestamp || tableName === "study_log") return false;

  const timestampColumns =
    tableName === "achievement_unlocks"
      ? "unlocked_at, synced_at"
      : tableName === "study_cards"
        ? "updated_at, created_at, synced_at, last_review"
        : "updated_at, created_at, synced_at";
  const baseQuery = supabase.from(tableName).select(timestampColumns).eq("user_id", userId).limit(1);
  const query = applyKeyFilter(baseQuery, tableName, row);
  if (!query) return false;

  const { data, error } = await query;
  if (error) throw error;
  if (tableName === "study_cards") {
    // A card written later remotely still takes this upload's schedule when this device reviewed it
    // later (private.study_cards_merge_schedule), so only an upload reviewed no later is skipped.
    const remote = decodeStudyCardFreshness(data, userId);
    if (!remote || compareSyncTimestamps(remote.at, localTimestamp) <= 0) return false;
    return !reviewedLater(stringField(row.last_review), remote.lastReview);
  }
  const remoteTimestamp = decodeSyncFreshness(tableName, data, userId);
  return Boolean(remoteTimestamp && compareSyncTimestamps(remoteTimestamp, localTimestamp) > 0);
}

function tombstonePayload(tableName: SyncTable, rowId: string, deletedAt: string, data: SyncRow): SyncRow | null {
  const stamped = { updated_at: data.updated_at ?? deletedAt, deleted_at: deletedAt };
  if (tableName === "user_settings") return { key: data.key ?? rowId, value: data.value ?? "", ...stamped };
  if (tableName === "user_word_meanings" && data.surah && data.ayah && data.word_pos) return { ...data, ...stamped };
  if (tableName === "study_cards" && data.deck_id) return { ...data, ...stamped };
  if (tableName === "highlights" && (data.sync_id || data.surah)) {
    return { ...data, sync_id: data.sync_id ?? highlightSyncId(data), ...stamped };
  }
  return null;
}

async function pushDelete(
  tableName: SyncTable,
  rowId: string,
  userId: string,
  queuedAt: string,
  data: SyncRow = {},
): Promise<void> {
  // A legacy entry without deleted_at was deleted no later than it was queued. Stamping the push time
  // instead would let a stale delete beat a newer edit from another device.
  const explicitDeletedAt = stringField(data.deleted_at);
  const deletedAt = explicitDeletedAt ?? queuedAt;
  const tombstone = tombstonePayload(tableName, rowId, deletedAt, data);
  if (tombstone) {
    await pushUpsert(tableName, tombstone, userId);
    return;
  }

  let query = applyRowIdFilter(supabase.from(tableName).delete().eq("user_id", userId), tableName, rowId);

  // With an explicit deletion time the freshness condition is part of the DELETE itself, so a newer row
  // written by another device between queueing and pushing survives. Equal times delete, matching the
  // upload rule. Legacy entries without deleted_at keep the unrestricted delete: their rows could carry a
  // server-default time later than the queue time, and a conditional delete would bring them back.
  if (explicitDeletedAt) {
    if (tableName === "highlights") {
      query = query.or(`updated_at.is.null,updated_at.lte."${explicitDeletedAt}"`);
    } else {
      query = query.lte(tableName === "achievement_unlocks" ? "unlocked_at" : "updated_at", explicitDeletedAt);
    }
  }

  const { error } = await query;
  if (error) throw error;
}

// ─── One-time local -> queue backfills ─────────────────────────

function safeJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

async function isBackfillComplete(db: DatabaseExecutor, key: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [key]);
  return row?.value === "true";
}

/**
 * Queue every local row once per account. The queue rows and completion markers commit together,
 * so a failed queue write leaves the backfill incomplete and the next sync retries it in full.
 */
async function runOnceBackfill(
  database: AppDatabase,
  backfillKey: string,
  task: (db: DatabaseExecutor) => Promise<void>,
): Promise<void> {
  if (await isBackfillComplete(database, backfillKey)) return;
  await database.withTransactionAsync(async (db) => {
    // Another tab sharing this database may have completed the backfill while this one waited.
    if (await isBackfillComplete(db, backfillKey)) return;
    await task(db);
    await markBackfillComplete(db, backfillKey);
  });
}

async function enqueueSyncableSettings(db: DatabaseExecutor): Promise<void> {
  const settings = await db.getAllAsync<{
    key: string;
    value: string;
    updated_at: string | null;
    deleted_at: string | null;
  }>("SELECT key, value, updated_at, deleted_at FROM user_settings");
  for (const row of settings) {
    if (isSyncableUserSetting(row.key)) {
      await enqueueSync(db, "user_settings", "UPDATE", row.key, userSettingToSyncData(row));
    }
  }
}

async function enqueueInitialLocalDataForSync(database: AppDatabase, userId: string): Promise<void> {
  const backfillKey = initialBackfillKey(userId);
  const settingsBackfillKey = userSettingsBackfillKey(userId);
  await runOnceBackfill(database, backfillKey, async (db) => {
    await enqueueSyncableSettings(db);
    const [cards, logs, bookmarks, highlights, privateNotes, journeyEntries, achievements, userWordMeanings] =
      await Promise.all([
        db.getAllAsync<SyncRow & { id: string }>("SELECT * FROM study_cards"),
        db.getAllAsync<SyncRow & { card_id: string; reviewed_at: string }>(
          `SELECT card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
                session_id, duration_ms, support_level, proposed_rating, grader, local_date, tz, error_count, makeup_for
         FROM study_log`,
        ),
        db.getAllAsync<SyncRow & { surah: number; ayah: number }>("SELECT * FROM bookmarks"),
        db.getAllAsync<
          SyncRow & {
            sync_id?: string | null;
            surah?: number;
            ayah?: number;
            word_start?: number | null;
            word_end?: number | null;
            color?: string;
            updated_at?: string | null;
            created_at?: string | null;
            deleted_at?: string | null;
          }
        >("SELECT * FROM highlights"),
        db.getAllAsync<SyncRow & { id: string; qf_ranges_json?: unknown }>("SELECT * FROM private_notes"),
        db.getAllAsync<SyncRow & { level_id: string }>("SELECT * FROM reflection_journey_entries"),
        db.getAllAsync<SyncRow & { achievement_id: string; unlocked_at: string; public_payload?: unknown }>(
          "SELECT achievement_id, unlocked_at, public_payload FROM achievement_unlocks",
        ),
        db.getAllAsync<SyncRow & { surah: number; ayah: number; word_pos: number }>(
          "SELECT surah, ayah, word_pos, word, meaning, created_at, updated_at FROM user_word_meanings",
        ),
      ]);

    const batch: SyncQueueInsert[] = [];
    for (const row of userWordMeanings) {
      batch.push({
        tableName: "user_word_meanings",
        operation: "UPDATE",
        rowId: `${row.surah}:${row.ayah}:${row.word_pos}`,
        data: row,
      });
    }
    for (const row of cards) batch.push({ tableName: "study_cards", operation: "UPDATE", rowId: row.id, data: row });
    for (const row of logs) {
      batch.push({
        tableName: "study_log",
        operation: "INSERT",
        rowId: `${row.card_id}:${row.reviewed_at}`,
        data: row,
      });
    }
    for (const row of bookmarks) {
      batch.push({ tableName: "bookmarks", operation: "UPDATE", rowId: `${row.surah}:${row.ayah}`, data: row });
    }
    for (const row of highlights) {
      const syncId = row.sync_id ?? highlightSyncId(row);
      batch.push({
        tableName: "highlights",
        operation: "UPDATE",
        rowId: syncId,
        data: {
          ...row,
          sync_id: syncId,
          updated_at: row.updated_at ?? row.created_at,
          deleted_at: row.deleted_at ?? null,
        },
      });
    }
    for (const row of privateNotes) {
      batch.push({
        tableName: "private_notes",
        operation: "UPDATE",
        rowId: row.id,
        data: {
          ...row,
          qf_ranges_json: row.qf_ranges_json ? safeJson(row.qf_ranges_json) : null,
        },
      });
    }
    for (const row of journeyEntries) {
      batch.push({ tableName: "reflection_journey_entries", operation: "UPDATE", rowId: row.level_id, data: row });
    }
    for (const row of achievements) {
      batch.push({
        tableName: "achievement_unlocks",
        operation: "INSERT",
        rowId: row.achievement_id,
        data: {
          achievement_id: row.achievement_id,
          unlocked_at: row.unlocked_at,
          public_payload: safeJson(row.public_payload) ?? {},
        },
      });
    }
    await enqueueSyncBatch(db, batch);
    await markBackfillComplete(db, settingsBackfillKey);
  });
}

/**
 * Queue wird days, sessions and recitation errors once per account, for local rows written before
 * sign-in or before these tables were synced. Restored accounts mark this done because their rows
 * came from the server.
 */
async function enqueueHabitDataForSync(database: AppDatabase, userId: string): Promise<void> {
  await runOnceBackfill(database, habitBackfillKey(userId), async (db) => {
    const [days, sessions, errors] = await Promise.all([
      db.getAllAsync<HabitDayRow>("SELECT * FROM habit_days"),
      db.getAllAsync<SyncRow & { id: string }>("SELECT * FROM review_sessions"),
      db.getAllAsync<SyncRow & { id: string }>("SELECT * FROM recitation_errors"),
    ]);
    const batch: SyncQueueInsert[] = [];
    for (const day of days) {
      batch.push({ tableName: "habit_days", operation: "UPDATE", rowId: day.local_date, data: habitDaySyncData(day) });
    }
    for (const session of sessions) {
      batch.push({
        tableName: "review_sessions",
        operation: "UPDATE",
        rowId: session.id,
        data: {
          ...session,
          minimum_met: session.minimum_met === 1,
          full_met: session.full_met === 1,
        },
      });
    }
    for (const error of errors) {
      batch.push({ tableName: "recitation_errors", operation: "UPDATE", rowId: error.id, data: error });
    }
    await enqueueSyncBatch(db, batch);
  });
}

async function enqueueSyncableUserSettingsForSync(database: AppDatabase, userId: string): Promise<void> {
  await runOnceBackfill(database, userSettingsBackfillKey(userId), enqueueSyncableSettings);
}
