import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { compareSyncTimestamps, syncTimestampSchema } from "@/lib/database/sync-timestamps";
import { enqueueSync } from "@/lib/database/sync-queue";
import { readUserSetting } from "@/lib/database/setting-reads";
import { errorMessage } from "@/lib/error-message";
import { useAuthStore } from "@/lib/auth/store";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { getQfConnectionStatus, invokeQfUser } from "./user";
import { captureQfRequestOwner, type QfSessionOwner } from "./request-owner";
import {
  readQfBookmarkAcknowledgement,
  readQfBookmarkRow,
  readQfNoteAcknowledgement,
  readQfNoteRow,
  requireQfDeleteAcknowledgement,
} from "./user-payloads";
import {
  QF_DEFAULT_MUSHAF_ID,
  buildQfRange,
  isQfSyncableNoteContent,
  parseQfRange,
  type QfBookmark,
  type QfNote,
  type QfUserResponse,
} from "./user-types";

type QfEntityType = "bookmark" | "private_note";
type QfOperation = "UPSERT" | "DELETE";
type QfSyncConnectionState = "connected" | "not_connected" | "needs_reauth" | "failed";

export type QfSyncResult = {
  status: "synced" | "not_connected" | "needs_reauth" | "failed";
  pushed: number;
  pulled: number;
  message?: string;
};

type QfSyncQueueEntry = {
  id: number;
  entity_type: QfEntityType;
  operation: QfOperation;
  local_id: string;
  data: string;
  status: string;
  attempt_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
};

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

type QfSyncOwner = QfSessionOwner;

function compareQfTimestamps(left: string, right: string): -1 | 0 | 1 {
  if (syncTimestampSchema.safeParse(left).success && syncTimestampSchema.safeParse(right).success) {
    return compareSyncTimestamps(left, right);
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

function captureQfSyncOwner(): QfSyncOwner | null {
  if (!isSupabaseConfigured()) return null;
  return captureQfRequestOwner({
    getState: useAuthStore.getState,
    readSession: () => supabase.auth.getSession(),
  });
}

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

// Serialize Quran Foundation sync runs per database so automatic background sync and manual/initial
// sync never read the same qf_sync_queue rows or enqueue initial local rows concurrently.
const qfSyncChains = new WeakMap<AppDatabase, Promise<unknown>>();

function serializeQfSync<T>(db: AppDatabase, work: () => Promise<T>): Promise<T> {
  const previous = qfSyncChains.get(db) ?? Promise.resolve();
  const run = previous.then(work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  qfSyncChains.set(db, settled);
  void settled.then(() => {
    if (qfSyncChains.get(db) === settled) qfSyncChains.delete(db);
  });
  return run;
}

async function runInitialSyncSequence(owner: QfSyncOwner, db: AppDatabase): Promise<QfSyncResult> {
  const firstPull = await pullQfRemoteChanges(owner, db);
  owner.requireCurrent();
  await enqueueAllActiveLocalRows(owner, db);
  owner.requireCurrent();
  await markInitialLocalEnqueueDone(owner, db);
  owner.requireCurrent();
  const pushed = await pushQfSyncQueue(owner, db);
  owner.requireCurrent();
  const secondPull = await pullQfRemoteChanges(owner, db);
  owner.requireCurrent();
  return readQfSyncResult(owner, db, pushed, firstPull + secondPull);
}

export async function runInitialQfUserSync(
  db: AppDatabase,
  initiatingOwner?: QfSessionOwner | null,
): Promise<QfSyncResult> {
  const owner = initiatingOwner === undefined ? captureQfSyncOwner() : initiatingOwner;
  if (!owner) return { status: "not_connected", pushed: 0, pulled: 0 };
  owner.requireCurrent();
  return serializeQfSync(db, async () => {
    owner.requireCurrent();
    const connection = await getQfSyncConnectionState(owner);
    owner.requireCurrent();
    if (connection !== "connected") return { status: connection, pushed: 0, pulled: 0 };
    return runInitialSyncSequence(owner, db);
  });
}

export async function fullQfUserSync(db: AppDatabase): Promise<QfSyncResult> {
  const owner = captureQfSyncOwner();
  if (!owner) return { status: "not_connected", pushed: 0, pulled: 0 };
  return serializeQfSync(db, async () => {
    owner.requireCurrent();
    const connection = await getQfSyncConnectionState(owner);
    owner.requireCurrent();
    if (connection !== "connected") return { status: connection, pushed: 0, pulled: 0 };
    const needsInitial = await needsInitialLocalEnqueue(owner, db);
    owner.requireCurrent();
    let result: QfSyncResult;
    if (needsInitial) {
      result = await runInitialSyncSequence(owner, db);
    } else {
      const pushed = await pushQfSyncQueue(owner, db);
      owner.requireCurrent();
      const pulled = await pullQfRemoteChanges(owner, db);
      owner.requireCurrent();
      result = await readQfSyncResult(owner, db, pushed, pulled);
    }
    owner.requireCurrent();
    if (result.status === "synced") {
      await db.runAsync("INSERT OR REPLACE INTO user_settings (key, value) VALUES ('qf_last_sync_at', ?)", [
        new Date().toISOString(),
      ]);
      owner.requireCurrent();
    }
    return result;
  });
}

async function readQfSyncResult(
  owner: QfSyncOwner,
  db: DatabaseExecutor,
  pushed: number,
  pulled: number,
): Promise<QfSyncResult> {
  owner.requireCurrent();
  const pending = await getPendingQfSyncCount(db);
  owner.requireCurrent();
  return { status: pending === 0 ? "synced" : "failed", pushed, pulled };
}

async function needsInitialLocalEnqueue(owner: QfSyncOwner, db: DatabaseExecutor): Promise<boolean> {
  owner.requireCurrent();
  const value = await readUserSetting(db, "qf_initial_local_enqueue_done");
  owner.requireCurrent();
  return value !== "true";
}

async function markInitialLocalEnqueueDone(owner: QfSyncOwner, db: DatabaseExecutor): Promise<void> {
  owner.requireCurrent();
  await db.runAsync(
    "INSERT OR REPLACE INTO user_settings (key, value) VALUES ('qf_initial_local_enqueue_done', 'true')",
  );
  owner.requireCurrent();
}

async function getQfSyncConnectionState(owner: QfSyncOwner): Promise<QfSyncConnectionState> {
  owner.requireCurrent();
  if (!isSupabaseConfigured()) return "not_connected";
  if (!useAuthStore.getState().user) return "not_connected";
  const status = await getQfConnectionStatus(owner);
  owner.requireCurrent();
  if (!status.ok) return status.code === "needs_reauth" ? "needs_reauth" : "failed";
  if (status.status === "needs_reauth") return "needs_reauth";
  return status.status === "connected" ? "connected" : "not_connected";
}

async function enqueueAllActiveLocalRows(owner: QfSyncOwner, db: DatabaseExecutor): Promise<void> {
  owner.requireCurrent();
  const bookmarks = await db.getAllAsync<LocalBookmarkRow>("SELECT * FROM bookmarks WHERE deleted_at IS NULL");
  owner.requireCurrent();
  for (const bookmark of bookmarks) {
    await enqueueQfSync(db, "bookmark", "UPSERT", bookmarkLocalId(bookmark.surah, bookmark.ayah), {
      surah: bookmark.surah,
      ayah: bookmark.ayah,
    });
    owner.requireCurrent();
  }

  const notes = await db.getAllAsync<LocalPrivateNoteRow>("SELECT * FROM private_notes WHERE deleted_at IS NULL");
  owner.requireCurrent();
  for (const note of notes) {
    await enqueueQfSync(db, "private_note", "UPSERT", note.id, noteToPayload(note));
    owner.requireCurrent();
  }
}

const QF_PUSH_CONCURRENCY = 4;

async function pushQfSyncQueue(owner: QfSyncOwner, db: DatabaseExecutor): Promise<number> {
  owner.requireCurrent();
  const entries = await db.getAllAsync<QfSyncQueueEntry>(
    `SELECT * FROM qf_sync_queue
     WHERE status IN ('pending', 'failed') AND attempt_count < 5
     ORDER BY id ASC
     LIMIT 100`,
  );
  owner.requireCurrent();
  let pushed = 0;

  // Preserve FIFO order per (entity_type, local_id) while uploading distinct entities concurrently.
  const lanesByEntity = new Map<string, QfSyncQueueEntry[]>();
  for (const entry of entries) {
    const key = `${entry.entity_type}\0${entry.local_id}`;
    const lane = lanesByEntity.get(key);
    if (lane) lane.push(entry);
    else lanesByEntity.set(key, [entry]);
  }
  const lanes = Array.from(lanesByEntity.values());
  let nextLane = 0;
  let ownerFailure: unknown = null;
  let ownerLost = false;
  const workerCount = Math.min(QF_PUSH_CONCURRENCY, lanes.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!ownerLost) {
        const index = nextLane;
        if (index >= lanes.length) return;
        nextLane += 1;
        for (const entry of lanes[index]!) {
          if (ownerLost) return;
          try {
            if (entry.entity_type === "bookmark") {
              await pushBookmarkEntry(owner, db, entry);
              owner.requireCurrent();
            } else {
              await pushPrivateNoteEntry(owner, db, entry);
              owner.requireCurrent();
            }
            if (entry.operation === "UPSERT") {
              await enqueueCurrentQfRow(owner, db, entry);
              owner.requireCurrent();
            }
            await markQfSynced(owner, db, entry.id);
            owner.requireCurrent();
            pushed += 1;
          } catch (error) {
            try {
              await markQfFailed(owner, db, entry.id, errorMessage(error) ?? String(error));
              owner.requireCurrent();
            } catch (ownerError) {
              if (!ownerLost) {
                ownerLost = true;
                ownerFailure = ownerError;
              }
              return;
            }
          }
        }
      }
    }),
  );
  if (ownerLost) throw ownerFailure;

  await cleanSyncedQfEntries(owner, db);
  owner.requireCurrent();
  return pushed;
}

async function enqueueCurrentQfRow(owner: QfSyncOwner, db: DatabaseExecutor, entry: QfSyncQueueEntry): Promise<void> {
  owner.requireCurrent();
  if (entry.entity_type === "bookmark") {
    const parsedId = parseBookmarkLocalId(entry.local_id);
    if (!parsedId) return;
    const row = await db.getFirstAsync<LocalBookmarkRow>("SELECT * FROM bookmarks WHERE surah = ? AND ayah = ?", [
      parsedId.surah,
      parsedId.ayah,
    ]);
    owner.requireCurrent();
    if (!row) return;
    await enqueueSync(db, "bookmarks", "UPDATE", bookmarkLocalId(row.surah, row.ayah), bookmarkToSyncPayload(row));
    owner.requireCurrent();
    return;
  }

  const row = await db.getFirstAsync<LocalPrivateNoteRow>("SELECT * FROM private_notes WHERE id = ?", [entry.local_id]);
  owner.requireCurrent();
  if (!row) return;
  await enqueueSync(db, "private_notes", "UPDATE", row.id, noteToPayload(row));
  owner.requireCurrent();
}

async function pushBookmarkEntry(owner: QfSyncOwner, db: DatabaseExecutor, entry: QfSyncQueueEntry): Promise<void> {
  owner.requireCurrent();
  const parsedId = parseBookmarkLocalId(entry.local_id);
  if (!parsedId) return;
  const local = await db.getFirstAsync<LocalBookmarkRow>("SELECT * FROM bookmarks WHERE surah = ? AND ayah = ?", [
    parsedId.surah,
    parsedId.ayah,
  ]);
  owner.requireCurrent();

  if (entry.operation === "DELETE") {
    const data = safeJson<Record<string, unknown>>(entry.data) ?? {};
    const qfBookmarkId =
      stringOrNull(data.qfBookmarkId) ??
      local?.qf_bookmark_id ??
      (await findRemoteBookmarkId(owner, parsedId.surah, parsedId.ayah));
    owner.requireCurrent();
    if (!qfBookmarkId) return;

    const isInDefaultCollection =
      booleanFromUnknown(data.qfIsInDefaultCollection) || Boolean(local?.qf_is_in_default_collection);
    const collectionsCount = numberFromUnknown(data.qfCollectionsCount) ?? local?.qf_collections_count ?? 0;
    if (isInDefaultCollection || collectionsCount > 0) return;

    const response = await invokeQfUser({ action: "delete-bookmark", qfBookmarkId }, owner);
    owner.requireCurrent();
    if (!response.ok) throw new Error(response.message);
    requireQfDeleteAcknowledgement(response);
    await db.runAsync(
      `UPDATE bookmarks
       SET qf_bookmark_id = NULL, qf_synced_at = ?, qf_sync_error = NULL
       WHERE surah = ? AND ayah = ?`,
      [new Date().toISOString(), parsedId.surah, parsedId.ayah],
    );
    owner.requireCurrent();
    return;
  }

  if (!local || local.deleted_at) return;
  if (local.qf_bookmark_id) {
    await db.runAsync("UPDATE bookmarks SET qf_synced_at = ?, qf_sync_error = NULL WHERE surah = ? AND ayah = ?", [
      new Date().toISOString(),
      local.surah,
      local.ayah,
    ]);
    owner.requireCurrent();
    return;
  }

  const response = await invokeQfUser(
    {
      action: "upsert-bookmark",
      bookmark: { surah: local.surah, ayah: local.ayah, mushafId: QF_DEFAULT_MUSHAF_ID },
    },
    owner,
  );
  owner.requireCurrent();
  if (!response.ok) throw new Error(response.message);
  const bookmark = readQfBookmarkAcknowledgement(response, local);
  await attachQfBookmark(db, local, bookmark, {
    updateActiveState: false,
    requireCurrent: owner.requireCurrent,
  });
  owner.requireCurrent();
}

async function pushPrivateNoteEntry(owner: QfSyncOwner, db: DatabaseExecutor, entry: QfSyncQueueEntry): Promise<void> {
  owner.requireCurrent();
  const local = await db.getFirstAsync<LocalPrivateNoteRow>("SELECT * FROM private_notes WHERE id = ?", [
    entry.local_id,
  ]);
  owner.requireCurrent();

  if (entry.operation === "DELETE") {
    const data = safeJson<Record<string, unknown>>(entry.data) ?? {};
    const qfNoteId = stringOrNull(data.qfNoteId) ?? local?.qf_note_id;
    if (!qfNoteId) return;
    const response = await invokeQfUser({ action: "delete-note", qfNoteId }, owner);
    owner.requireCurrent();
    if (!response.ok) throw new Error(response.message);
    requireQfDeleteAcknowledgement(response);
    await db.runAsync("UPDATE private_notes SET qf_synced_at = ?, qf_sync_error = NULL WHERE id = ?", [
      new Date().toISOString(),
      entry.local_id,
    ]);
    owner.requireCurrent();
    return;
  }

  if (!local || local.deleted_at) return;
  if (!isQfSyncableNoteContent(local.content)) {
    await db.runAsync("UPDATE private_notes SET qf_sync_error = ?, qf_synced_at = ? WHERE id = ?", [
      "Quran Foundation notes must be 6 to 10000 characters.",
      new Date().toISOString(),
      local.id,
    ]);
    owner.requireCurrent();
    return;
  }

  const range = buildQfRange(local.surah, local.ayah_start, local.ayah_end);
  const response = local.qf_note_id
    ? await invokeQfUser(
        {
          action: "update-note",
          qfNoteId: local.qf_note_id,
          body: local.content,
          saveToQR: false,
        },
        owner,
      )
    : await invokeQfUser(
        {
          action: "create-note",
          note: { body: local.content, ranges: [range], saveToQR: false },
        },
        owner,
      );
  owner.requireCurrent();
  if (!response.ok) throw new Error(response.message);
  const note = readQfNoteAcknowledgement(response, local.qf_note_id || undefined);
  await attachQfNote(db, local.id, note, [range], {
    enqueueSupabase: false,
    requireCurrent: owner.requireCurrent,
  });
  owner.requireCurrent();
}

async function pullQfRemoteChanges(owner: QfSyncOwner, db: AppDatabase): Promise<number> {
  owner.requireCurrent();
  const startedAt = new Date().toISOString();
  const [bookmarks, notes] = await Promise.all([listAllQfBookmarks(owner), listAllQfNotes(owner)]);
  owner.requireCurrent();

  let pulled = 0;
  await db.withTransactionAsync(async (tx) => {
    // The owned reservation admits this merge as one transaction.
    if (!owner.isCurrent()) return;
    for (const bookmark of bookmarks) {
      if (await mergeRemoteBookmark(tx, bookmark)) pulled += 1;
    }
    await tombstoneMissingRemoteBookmarks(tx, bookmarks, startedAt);

    for (const note of notes) {
      if (await mergeRemoteNote(tx, note)) pulled += 1;
    }
    await tombstoneMissingRemoteNotes(tx, notes, startedAt);
  });
  owner.requireCurrent();

  return pulled;
}

async function listAllQfPages<T>(
  owner: QfSyncOwner,
  field: "bookmarks" | "notes",
  label: string,
  fetchPage: (cursor: string | undefined) => Promise<QfUserResponse>,
  decodeRow: (row: unknown) => T,
): Promise<T[]> {
  owner.requireCurrent();
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const response = await fetchPage(cursor);
    owner.requireCurrent();
    if (!response.ok) throw new Error(response.message);
    const pageRecord = response as Record<string, unknown>;
    const rawItems = pageRecord[field];
    const nextCursor = pageRecord.nextCursor;
    if (!(field in pageRecord) || !Array.isArray(rawItems) || (nextCursor != null && typeof nextCursor !== "string")) {
      throw new Error(`Incomplete Quran Foundation ${label} list.`);
    }
    items.push(...Array.from(rawItems, decodeRow));
    cursor = nextCursor ?? undefined;
    if (!cursor) return items;
  }
  throw new Error(`Incomplete Quran Foundation ${label} list.`);
}

const listAllQfBookmarks = (owner: QfSyncOwner) =>
  listAllQfPages(
    owner,
    "bookmarks",
    "bookmarks",
    (after) => invokeQfUser({ action: "list-bookmarks", after }, owner),
    readQfBookmarkRow,
  );

const listAllQfNotes = (owner: QfSyncOwner) =>
  listAllQfPages(
    owner,
    "notes",
    "notes",
    (cursor) => invokeQfUser({ action: "list-notes", cursor, limit: 50, sortBy: "newest" }, owner),
    readQfNoteRow,
  );

async function mergeRemoteBookmark(db: DatabaseExecutor, remote: QfBookmark): Promise<boolean> {
  const local = await db.getFirstAsync<LocalBookmarkRow>("SELECT * FROM bookmarks WHERE surah = ? AND ayah = ?", [
    remote.surah,
    remote.ayah,
  ]);
  const remoteCreatedAt = remote.createdAt || new Date().toISOString();

  if (local?.deleted_at && compareQfTimestamps(local.updated_at, remoteCreatedAt) > 0) {
    return false;
  }

  if (local) {
    await attachQfBookmark(db, local, remote, { updateActiveState: true });
    return true;
  }

  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO bookmarks
      (surah, ayah, created_at, updated_at, deleted_at, qf_bookmark_id, qf_synced_at,
       qf_sync_error, qf_is_in_default_collection, qf_collections_count)
     VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?)`,
    [
      remote.surah,
      remote.ayah,
      remoteCreatedAt,
      remoteCreatedAt,
      remote.id,
      now,
      remote.isInDefaultCollection ? 1 : 0,
      remote.collectionsCount,
    ],
  );
  await enqueueSync(
    db,
    "bookmarks",
    "INSERT",
    bookmarkLocalId(remote.surah, remote.ayah),
    bookmarkToSyncPayload({
      surah: remote.surah,
      ayah: remote.ayah,
      created_at: remoteCreatedAt,
      updated_at: remoteCreatedAt,
      deleted_at: null,
      qf_bookmark_id: remote.id,
      qf_synced_at: now,
      qf_sync_error: null,
      qf_is_in_default_collection: remote.isInDefaultCollection ? 1 : 0,
      qf_collections_count: remote.collectionsCount,
    }),
  );
  return true;
}

async function attachQfBookmark(
  db: DatabaseExecutor,
  local: LocalBookmarkRow,
  remote: QfBookmark,
  options: { updateActiveState: boolean; requireCurrent?: () => void },
): Promise<void> {
  options.requireCurrent?.();
  const now = new Date().toISOString();
  const updatedAt =
    options.updateActiveState && compareQfTimestamps(local.updated_at, remote.createdAt) < 0
      ? remote.createdAt
      : local.updated_at;
  const nextDeletedAt = options.updateActiveState ? null : local.deleted_at;
  if (options.updateActiveState) {
    await db.runAsync(
      `UPDATE bookmarks
       SET updated_at = ?, deleted_at = ?, qf_bookmark_id = ?, qf_synced_at = ?,
           qf_sync_error = NULL, qf_is_in_default_collection = ?, qf_collections_count = ?
       WHERE surah = ? AND ayah = ?`,
      [
        updatedAt,
        nextDeletedAt,
        remote.id,
        now,
        remote.isInDefaultCollection ? 1 : 0,
        remote.collectionsCount,
        local.surah,
        local.ayah,
      ],
    );
  } else {
    await db.runAsync(
      `UPDATE bookmarks
       SET qf_bookmark_id = ?, qf_synced_at = ?, qf_sync_error = NULL,
           qf_is_in_default_collection = ?, qf_collections_count = ?
       WHERE surah = ? AND ayah = ?`,
      [remote.id, now, remote.isInDefaultCollection ? 1 : 0, remote.collectionsCount, local.surah, local.ayah],
    );
  }
  options.requireCurrent?.();
  const shouldEnqueueSupabase =
    options.updateActiveState &&
    (local.qf_bookmark_id !== remote.id ||
      local.deleted_at !== nextDeletedAt ||
      updatedAt !== local.updated_at ||
      Boolean(local.qf_is_in_default_collection) !== remote.isInDefaultCollection ||
      (local.qf_collections_count ?? 0) !== remote.collectionsCount);
  if (shouldEnqueueSupabase) {
    await enqueueSync(
      db,
      "bookmarks",
      "UPDATE",
      bookmarkLocalId(local.surah, local.ayah),
      bookmarkToSyncPayload({
        ...local,
        updated_at: updatedAt,
        deleted_at: nextDeletedAt,
        qf_bookmark_id: remote.id,
        qf_synced_at: now,
        qf_sync_error: null,
        qf_is_in_default_collection: remote.isInDefaultCollection ? 1 : 0,
        qf_collections_count: remote.collectionsCount,
      }),
    );
    options.requireCurrent?.();
  }
}

async function tombstoneMissingRemoteBookmarks(
  db: DatabaseExecutor,
  remoteBookmarks: QfBookmark[],
  startedAt: string,
): Promise<void> {
  const remoteIds = new Set(remoteBookmarks.map((bookmark) => bookmark.id));
  const pending = await getPendingQfLocalIds(db, "bookmark");
  const rows = await db.getAllAsync<LocalBookmarkRow>(
    "SELECT * FROM bookmarks WHERE qf_bookmark_id IS NOT NULL AND deleted_at IS NULL",
  );
  const now = new Date().toISOString();
  for (const row of rows) {
    if (!row.qf_bookmark_id || remoteIds.has(row.qf_bookmark_id)) continue;
    const localId = bookmarkLocalId(row.surah, row.ayah);
    if (pending.has(localId) || compareQfTimestamps(row.updated_at, startedAt) >= 0) continue;
    await db.runAsync(
      "UPDATE bookmarks SET updated_at = ?, deleted_at = ?, qf_synced_at = ?, qf_sync_error = NULL WHERE surah = ? AND ayah = ?",
      [now, now, now, row.surah, row.ayah],
    );
    await enqueueSync(
      db,
      "bookmarks",
      "UPDATE",
      localId,
      bookmarkToSyncPayload({ ...row, updated_at: now, deleted_at: now, qf_synced_at: now, qf_sync_error: null }),
    );
  }
}

async function mergeRemoteNote(db: DatabaseExecutor, remote: QfNote): Promise<boolean> {
  const parsedRange = remote.ranges.map(parseQfRange).find((range) => range !== null);
  if (!parsedRange) return false;
  const remoteBody = remote.body.trim();
  if (!remoteBody) return false;

  const localByQfId = await db.getFirstAsync<LocalPrivateNoteRow>("SELECT * FROM private_notes WHERE qf_note_id = ?", [
    remote.id,
  ]);
  const updatedAt = remote.updatedAt || remote.createdAt || new Date().toISOString();
  const rangesJson = JSON.stringify(remote.ranges);

  if (localByQfId) {
    if (compareQfTimestamps(localByQfId.updated_at, updatedAt) >= 0) {
      await attachQfNote(db, localByQfId.id, remote, remote.ranges, {
        enqueueSupabase: false,
      });
      return false;
    }
    const duplicateLocal = await findExactLocalNote(
      db,
      parsedRange.surah,
      parsedRange.ayahStart,
      parsedRange.ayahEnd,
      remoteBody,
      localByQfId.id,
    );
    if (duplicateLocal) {
      await tombstoneLocalQfDuplicate(db, localByQfId);
      return true;
    }
    await db.runAsync(
      `UPDATE private_notes
       SET surah = ?, ayah_start = ?, ayah_end = ?, content = ?, updated_at = ?,
           deleted_at = NULL, qf_note_id = ?, qf_synced_at = ?, qf_sync_error = NULL,
           qf_ranges_json = ?
       WHERE id = ?`,
      [
        parsedRange.surah,
        parsedRange.ayahStart,
        parsedRange.ayahEnd,
        remoteBody,
        updatedAt,
        remote.id,
        new Date().toISOString(),
        rangesJson,
        localByQfId.id,
      ],
    );
    await enqueueSync(db, "private_notes", "UPDATE", localByQfId.id, {
      id: localByQfId.id,
      surah: parsedRange.surah,
      ayah_start: parsedRange.ayahStart,
      ayah_end: parsedRange.ayahEnd,
      content: remoteBody,
      created_at: localByQfId.created_at,
      updated_at: updatedAt,
      deleted_at: null,
      qf_note_id: remote.id,
      qf_synced_at: new Date().toISOString(),
      qf_sync_error: null,
      qf_ranges_json: remote.ranges,
    });
    return true;
  }

  const exactLocal = await findExactLocalNote(
    db,
    parsedRange.surah,
    parsedRange.ayahStart,
    parsedRange.ayahEnd,
    remoteBody,
  );
  if (exactLocal) {
    if (exactLocal.qf_note_id && exactLocal.qf_note_id !== remote.id) return false;
    await attachQfNote(db, exactLocal.id, remote, remote.ranges, {
      enqueueSupabase: true,
    });
    return true;
  }

  const localId = `qf:${remote.id}`;
  const createdAt = remote.createdAt || updatedAt;
  await db.runAsync(
    `INSERT OR REPLACE INTO private_notes
      (id, surah, ayah_start, ayah_end, content, created_at, updated_at, deleted_at,
       qf_note_id, qf_synced_at, qf_sync_error, qf_ranges_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)`,
    [
      localId,
      parsedRange.surah,
      parsedRange.ayahStart,
      parsedRange.ayahEnd,
      remoteBody,
      createdAt,
      updatedAt,
      remote.id,
      new Date().toISOString(),
      rangesJson,
    ],
  );
  await enqueueSync(db, "private_notes", "INSERT", localId, {
    id: localId,
    surah: parsedRange.surah,
    ayah_start: parsedRange.ayahStart,
    ayah_end: parsedRange.ayahEnd,
    content: remoteBody,
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at: null,
    qf_note_id: remote.id,
    qf_synced_at: new Date().toISOString(),
    qf_sync_error: null,
    qf_ranges_json: remote.ranges,
  });
  return true;
}

async function attachQfNote(
  db: DatabaseExecutor,
  localId: string,
  remote: QfNote,
  fallbackRanges: string[],
  options: { enqueueSupabase: boolean; requireCurrent?: () => void },
): Promise<void> {
  options.requireCurrent?.();
  await db.runAsync(
    "UPDATE private_notes SET qf_note_id = ?, qf_synced_at = ?, qf_sync_error = NULL, qf_ranges_json = ? WHERE id = ?",
    [
      remote.id,
      new Date().toISOString(),
      JSON.stringify(remote.ranges.length > 0 ? remote.ranges : fallbackRanges),
      localId,
    ],
  );
  options.requireCurrent?.();
  if (!options.enqueueSupabase) return;
  const row = await db.getFirstAsync<LocalPrivateNoteRow>("SELECT * FROM private_notes WHERE id = ?", [localId]);
  options.requireCurrent?.();
  if (row) {
    await enqueueSync(db, "private_notes", "UPDATE", localId, noteToPayload(row));
    options.requireCurrent?.();
  }
}

async function findExactLocalNote(
  db: DatabaseExecutor,
  surah: number,
  ayahStart: number,
  ayahEnd: number,
  body: string,
  excludeId?: string,
): Promise<LocalPrivateNoteRow | null> {
  return db.getFirstAsync<LocalPrivateNoteRow>(
    `SELECT * FROM private_notes
     WHERE deleted_at IS NULL AND surah = ? AND ayah_start = ? AND ayah_end = ? AND content = ?
       AND (? IS NULL OR id != ?)
     ORDER BY qf_note_id IS NULL DESC, updated_at DESC
     LIMIT 1`,
    [surah, ayahStart, ayahEnd, body.trim(), excludeId ?? null, excludeId ?? null],
  );
}

async function tombstoneLocalNote(
  db: DatabaseExecutor,
  row: LocalPrivateNoteRow,
  now = new Date().toISOString(),
): Promise<void> {
  await db.runAsync(
    "UPDATE private_notes SET updated_at = ?, deleted_at = ?, qf_synced_at = ?, qf_sync_error = NULL WHERE id = ?",
    [now, now, now, row.id],
  );
  await enqueueSync(
    db,
    "private_notes",
    "UPDATE",
    row.id,
    noteToPayload({ ...row, updated_at: now, deleted_at: now, qf_synced_at: now, qf_sync_error: null }),
  );
}

async function tombstoneLocalQfDuplicate(db: DatabaseExecutor, row: LocalPrivateNoteRow): Promise<void> {
  if (!row.deleted_at) await tombstoneLocalNote(db, row);
}

async function tombstoneMissingRemoteNotes(
  db: DatabaseExecutor,
  remoteNotes: QfNote[],
  startedAt: string,
): Promise<void> {
  const remoteIds = new Set(remoteNotes.map((note) => note.id));
  const pending = await getPendingQfLocalIds(db, "private_note");
  const rows = await db.getAllAsync<LocalPrivateNoteRow>(
    "SELECT * FROM private_notes WHERE qf_note_id IS NOT NULL AND deleted_at IS NULL",
  );
  const now = new Date().toISOString();
  for (const row of rows) {
    if (!row.qf_note_id || remoteIds.has(row.qf_note_id)) continue;
    if (pending.has(row.id) || compareQfTimestamps(row.updated_at, startedAt) >= 0) continue;
    await tombstoneLocalNote(db, row, now);
  }
}

async function getPendingQfLocalIds(db: DatabaseExecutor, entityType: QfEntityType): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ local_id: string }>(
    "SELECT DISTINCT local_id FROM qf_sync_queue WHERE entity_type = ? AND status IN ('pending', 'failed')",
    [entityType],
  );
  return new Set(rows.map((row) => row.local_id));
}

async function findRemoteBookmarkId(owner: QfSyncOwner, surah: number, ayah: number): Promise<string | null> {
  owner.requireCurrent();
  const bookmarks = await listAllQfBookmarks(owner);
  owner.requireCurrent();
  const match = bookmarks.find(
    (bookmark) =>
      bookmark.surah === surah &&
      bookmark.ayah === ayah &&
      !bookmark.isInDefaultCollection &&
      bookmark.collectionsCount === 0,
  );
  return match?.id ?? null;
}

async function markQfSynced(owner: QfSyncOwner, db: DatabaseExecutor, id: number): Promise<void> {
  owner.requireCurrent();
  await db.runAsync(
    "UPDATE qf_sync_queue SET status = 'synced', synced_at = ?, updated_at = ?, last_error = NULL WHERE id = ?",
    [new Date().toISOString(), new Date().toISOString(), id],
  );
  owner.requireCurrent();
}

async function markQfFailed(owner: QfSyncOwner, db: DatabaseExecutor, id: number, message: string): Promise<void> {
  owner.requireCurrent();
  await db.runAsync(
    `UPDATE qf_sync_queue
     SET status = 'failed', attempt_count = attempt_count + 1, last_error = ?, updated_at = ?
     WHERE id = ?`,
    [message, new Date().toISOString(), id],
  );
  owner.requireCurrent();
}

async function cleanSyncedQfEntries(owner: QfSyncOwner, db: DatabaseExecutor): Promise<void> {
  owner.requireCurrent();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  await db.runAsync("DELETE FROM qf_sync_queue WHERE status = 'synced' AND synced_at < ?", [cutoff.toISOString()]);
  owner.requireCurrent();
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

function noteToPayload(row: LocalPrivateNoteRow): Record<string, unknown> {
  return noteToSyncPayload(row, { fallbackRange: true });
}

function bookmarkLocalId(surah: number, ayah: number): string {
  return `${surah}:${ayah}`;
}

function parseBookmarkLocalId(localId: string): { surah: number; ayah: number } | null {
  const [surah, ayah] = localId.split(":").map(Number);
  if (!Number.isInteger(surah) || !Number.isInteger(ayah)) return null;
  return { surah, ayah };
}

function safeJson<T>(value: string): T | null {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function numberFromUnknown(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function booleanFromUnknown(value: unknown): boolean {
  return value === true || value === 1;
}
