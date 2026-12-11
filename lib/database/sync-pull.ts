import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { decodeSyncPage, type SyncRows, type SyncTable } from "@/lib/database/sync-payloads";
import { compareSyncTimestamps, syncTimestampKey } from "@/lib/database/sync-timestamps";
import { readUserSettings } from "@/lib/database/setting-reads";
import { backfillAchievements, insertRemoteAchievementUnlock } from "@/lib/achievements/queries";
import { isRetiredSimilarCard, retireSimilarCards } from "@/lib/database/mutashabihat-rows";
import { errorMessage } from "@/lib/error-message";
import { applyRemoteHabitDay } from "@/lib/habit/queries";
import { reconcileHabitDaysFromLogs } from "@/lib/habit/reconcile";
import { reconcileUnitAfterSync, unitReconcileNeeded } from "@/lib/hifz/unit-applied";
import { createWeakSpotCards, parseClozeCardId, removeClearedWeakSpotCards, weakSpotIds } from "@/lib/hifz/weak-spots";
import type { HabitDayRow } from "@/lib/habit/types";
import { deviceTimeZone, localDateOf, type LocalDate } from "@/lib/habit/dates";
import {
  habitPullKey,
  highlightSyncId,
  markBackfillComplete,
  PULL_EPOCH,
  REMOTE_FETCH_CONCURRENCY,
  reviewedLater,
  SYNC_SELECT_COLUMNS,
  type RemoteAccountRows,
  type SyncOwner,
} from "@/lib/database/sync-common";

export type PullResult = { pulled: number; complete: boolean };

const PULL_BATCH_SIZE = 500;

type FirstPageOutcome<K extends SyncTable> = { ok: true; page: SyncRows[K][] } | { ok: false; error: unknown };

type PullPrefetcher = {
  take: <K extends SyncTable>(tableName: K) => Promise<FirstPageOutcome<K>> | null;
  abort: () => void;
  settled: Promise<void>;
};

type ErrorLocationRow = { surah: number; ayah: number | null; word: number | null };

/**
 * Pull remote changes from Supabase to local SQLite.
 * For multi-device support: fetches data updated after last sync.
 */
export async function pullRemoteChanges(db: AppDatabase, owner: SyncOwner): Promise<PullResult> {
  if (!isSupabaseConfigured()) return { pulled: 0, complete: false };

  owner.requireCurrent();
  const { userId } = owner;

  // Read pull cursor and habit-pull marker in one query so all 12 first pages can prefetch together.
  const habitPullMarkerKey = habitPullKey(userId);
  const pullSettings = await readUserSettings(db, ["last_pull_at", habitPullMarkerKey]);
  owner.requireCurrent();
  const lastPullAt = pullSettings.get("last_pull_at") ?? PULL_EPOCH;
  const habitTablesPulled = pullSettings.get(habitPullMarkerKey) === "true";
  const habitSince = habitTablesPulled ? lastPullAt : PULL_EPOCH;
  const pullStartedAt = new Date().toISOString();

  // Prefetch page 0 of every sync table concurrently while applying local merges in dependency order.
  const pullPlan: readonly { table: SyncTable; since: string }[] = [
    { table: "user_settings", since: lastPullAt },
    { table: "user_word_meanings", since: lastPullAt },
    { table: "study_cards", since: lastPullAt },
    { table: "habit_days", since: habitSince },
    { table: "review_sessions", since: habitSince },
    { table: "recitation_errors", since: habitSince },
    { table: "study_log", since: lastPullAt },
    { table: "bookmarks", since: lastPullAt },
    { table: "highlights", since: lastPullAt },
    { table: "private_notes", since: lastPullAt },
    { table: "reflection_journey_entries", since: lastPullAt },
    { table: "achievement_unlocks", since: lastPullAt },
  ];
  const prefetcher = prefetchPullFirstPages(pullPlan, userId, owner);

  let totalPulled = 0;
  let complete = false;
  const onPageApplied = (count: number) => {
    totalPulled += count;
  };
  let wordMeaningsComplete = true;

  try {
    // Pull syncable deck/review settings before cards so decks exist when rows arrive.
    await pullTable(
      db,
      "user_settings",
      userId,
      lastPullAt,
      upsertUserSetting,
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );

    // Pull user-supplied word meanings before cards so vocabulary previews resolve.
    try {
      await pullTable(
        db,
        "user_word_meanings",
        userId,
        lastPullAt,
        upsertUserWordMeaning,
        owner,
        onPageApplied,
        undefined,
        prefetcher,
      );
    } catch (err) {
      owner.requireCurrent();
      wordMeaningsComplete = false;
      console.warn("[Sync] Pull user_word_meanings skipped:", errorMessage(err));
    }

    // Pull study_cards. A cloze card deleted on another device is checked again once the errors are
    // in: a device missing some of a weak spot's errors can delete a card that should stay.
    const deletedClozeLocations: { surah: number; ayah: number; word: number }[] = [];
    await pullTable(
      db,
      "study_cards",
      userId,
      lastPullAt,
      async (tx, row) => {
        await upsertStudyCard(tx, row);
        const cloze = row.deleted_at ? parseClozeCardId(row.id) : null;
        if (cloze) deletedClozeLocations.push(cloze);
      },
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );

    // Wird days come before the review log, so reconciling pulled reviews sees the merged days.
    // Wird days merge by status precedence; sessions and errors keep the newer row. These tables are
    // newer than the shared cursor, so each account pulls them in full once: rows another device
    // uploaded before this device's last pull would otherwise never arrive.
    await pullTable(db, "habit_days", userId, habitSince, upsertHabitDay, owner, onPageApplied, undefined, prefetcher);
    await pullTable(
      db,
      "review_sessions",
      userId,
      habitSince,
      upsertReviewSession,
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );
    // ERR-06: errors from other devices can make a weak spot here, so their locations get cloze
    // cards, and a dismissal from another device can end one. Each page settles its own locations in
    // its transaction. A card is deleted only when a pulled dismissal ends a weak spot this device
    // held, never because this device has fewer of its errors than the device that made the card.
    let pageErrorLocations: ErrorLocationRow[] = [];
    let pageEndedWeakSpots: ErrorLocationRow[] = [];
    await pullTable(
      db,
      "recitation_errors",
      userId,
      habitSince,
      async (tx, row) => {
        const location = { surah: row.surah, ayah: row.ayah ?? null, word: row.word ?? null };
        const endsWeakSpot =
          row.deleted_at != null &&
          (await isLiveRecitationError(tx, row.id)) &&
          (await weakSpotIds(tx, [location])).size > 0;
        await upsertRecitationError(tx, row);
        pageErrorLocations.push(location);
        if (endsWeakSpot && !(await isLiveRecitationError(tx, row.id))) pageEndedWeakSpots.push(location);
      },
      owner,
      onPageApplied,
      async (tx) => {
        const [locations, ended] = [pageErrorLocations, pageEndedWeakSpots];
        pageErrorLocations = [];
        pageEndedWeakSpots = [];
        await createWeakSpotCards(tx, locations, new Date());
        await removeClearedWeakSpotCards(tx, ended);
      },
      prefetcher,
    );
    if (deletedClozeLocations.length > 0) {
      owner.requireCurrent();
      await db.withTransactionAsync(async (tx) => {
        owner.requireCurrent();
        await createWeakSpotCards(tx, deletedClozeLocations, new Date());
      });
    }

    // Pull study_log. Pulled reviews can complete a day's minimum together with this device's own
    // (or come from an older app version without wird days), so their days are reconciled after.
    const pulledReviewDates = new Set<LocalDate>();
    await pullTable(
      db,
      "study_log",
      userId,
      lastPullAt,
      async (tx, row) => {
        pulledReviewDates.add(row.local_date ?? localDateOf(new Date(row.reviewed_at)));
        if (row.makeup_for) pulledReviewDates.add(row.makeup_for);
        await upsertStudyLog(tx, row);
      },
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );

    // Pull bookmarks
    await pullTable(db, "bookmarks", userId, lastPullAt, upsertBookmark, owner, onPageApplied, undefined, prefetcher);

    // Pull highlights
    await pullTable(db, "highlights", userId, lastPullAt, upsertHighlight, owner, onPageApplied, undefined, prefetcher);

    // Pull private notes
    await pullTable(
      db,
      "private_notes",
      userId,
      lastPullAt,
      upsertPrivateNote,
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );

    // Pull Reflection Journey entries
    await pullTable(
      db,
      "reflection_journey_entries",
      userId,
      lastPullAt,
      upsertReflectionJourneyEntry,
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );

    // Pull public badge unlocks. Pulled badges are already seen locally.
    await pullTable(
      db,
      "achievement_unlocks",
      userId,
      lastPullAt,
      upsertAchievementUnlock,
      owner,
      onPageApplied,
      undefined,
      prefetcher,
    );

    if (pulledReviewDates.size > 0) {
      owner.requireCurrent();
      await db.withTransactionAsync(async (tx) => {
        owner.requireCurrent();
        await reconcileHabitDaysFromLogs(tx, { now: new Date(), dates: pulledReviewDates });
      });
    }

    // 7.6: a plan saved on another device with the other kind of review brings the cards here in line.
    owner.requireCurrent();
    if (await unitReconcileNeeded(db)) {
      await db.withTransactionAsync(async (tx) => {
        owner.requireCurrent();
        await reconcileUnitAfterSync(tx, new Date());
      });
    }

    owner.requireCurrent();
    await backfillAchievements(db, { notify: false });
    owner.requireCurrent();

    // Keep the old cursor if any table was incomplete, so its unseen rows remain eligible for retry.
    owner.requireCurrent();
    if (wordMeaningsComplete) {
      await db.runAsync("INSERT OR REPLACE INTO user_settings (key, value) VALUES ('last_pull_at', ?)", [
        pullStartedAt,
      ]);
      owner.requireCurrent();
      if (!habitTablesPulled) await markBackfillComplete(db, habitPullMarkerKey);
      owner.requireCurrent();
      complete = true;
    }
  } catch (err) {
    prefetcher.abort();
    await prefetcher.settled;
    owner.requireCurrent();
    console.warn("[Sync] Pull failed:", errorMessage(err));
  } finally {
    prefetcher.abort();
    await prefetcher.settled;
  }

  return { pulled: totalPulled, complete };
}

// ─── Account restore row application ───────────────────────────

const STUDY_CARD_RESTORE_COLS = [
  "id",
  "deck_id",
  "due",
  "stability",
  "difficulty",
  "elapsed_days",
  "scheduled_days",
  "learning_steps",
  "reps",
  "lapses",
  "state",
  "last_review",
  "suspended_at",
  "buried_until",
  "marked_at",
  "created_at",
  "updated_at",
  "deleted_at",
  "tier",
  "tier_changed_at",
] as const;

const STUDY_LOG_RESTORE_COLS = [
  "card_id",
  "rating",
  "state",
  "due",
  "stability",
  "difficulty",
  "elapsed_days",
  "scheduled_days",
  "reviewed_at",
  "sync_status",
  "session_id",
  "duration_ms",
  "support_level",
  "proposed_rating",
  "grader",
  "local_date",
  "tz",
  "error_count",
  "makeup_for",
] as const;

async function batchInsertRows(
  db: DatabaseExecutor,
  table: string,
  columns: readonly string[],
  rowValues: (string | number | null)[][],
): Promise<void> {
  if (rowValues.length === 0) return;
  const maxRows = Math.max(1, Math.floor(950 / columns.length));
  const tuple = `(${columns.map(() => "?").join(", ")})`;
  const colList = columns.join(", ");
  for (let i = 0; i < rowValues.length; i += maxRows) {
    const batch = rowValues.slice(i, i + maxRows);
    const placeholders = batch.map(() => tuple).join(", ");
    await db.runAsync(`INSERT INTO ${table} (${colList}) VALUES ${placeholders}`, batch.flat());
  }
}

export async function applyRemoteAccountRows(
  db: DatabaseExecutor,
  rows: RemoteAccountRows,
  studyLogKeysByCard: Map<string, Set<string>>,
): Promise<void> {
  for (const row of rows.user_settings) await upsertUserSetting(db, row);
  for (const row of rows.user_word_meanings) await upsertUserWordMeaning(db, row);

  // Local tables are freshly cleared before applyRemoteAccountRows: batch-insert unique study_cards
  // and study_log rows directly, falling back to per-row merge only for duplicate ids in the snapshot.
  const seenCardIds = new Set<string>();
  const cardInsertValues: (string | number | null)[][] = [];
  const duplicateCards: SyncRows["study_cards"][] = [];
  const retiredIds: string[] = [];
  for (const row of rows.study_cards) {
    if (isRetiredSimilarCard(row.id)) retiredIds.push(row.id);
    if (seenCardIds.has(row.id)) {
      duplicateCards.push(row);
      continue;
    }
    seenCardIds.add(row.id);
    const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;
    if (!remoteUpdatedAt) throw new Error("Invalid synced study_cards payload");
    const deleted = row.deleted_at != null;
    cardInsertValues.push([
      row.id,
      deleted ? (row.deck_id ?? "deleted") : row.deck_id!,
      deleted ? (row.due ?? remoteUpdatedAt) : row.due!,
      deleted ? (row.stability ?? 0) : row.stability!,
      deleted ? (row.difficulty ?? 0) : row.difficulty!,
      deleted ? (row.elapsed_days ?? 0) : row.elapsed_days!,
      deleted ? (row.scheduled_days ?? 0) : row.scheduled_days!,
      deleted ? (row.learning_steps ?? 0) : row.learning_steps!,
      deleted ? (row.reps ?? 0) : row.reps!,
      deleted ? (row.lapses ?? 0) : row.lapses!,
      deleted ? (row.state ?? 0) : row.state!,
      row.last_review ?? null,
      row.suspended_at ?? null,
      row.buried_until ?? null,
      row.marked_at ?? null,
      deleted ? (row.created_at ?? remoteUpdatedAt) : row.created_at!,
      remoteUpdatedAt,
      row.deleted_at ?? null,
      deleted ? null : (row.tier ?? null),
      deleted ? null : (row.tier_changed_at ?? null),
    ]);
  }
  await batchInsertRows(db, "study_cards", STUDY_CARD_RESTORE_COLS, cardInsertValues);
  for (const row of duplicateCards) await mergeStudyCard(db, row);
  if (retiredIds.length > 0) await retireSimilarCards(db, [...new Set(retiredIds)]);

  const logInsertValues: (string | number | null)[][] = [];
  const seenLiteralLogs = new Set<string>();
  for (const row of rows.study_log) {
    const restoreKey = syncTimestampKey(row.reviewed_at);
    const seenRestoreKeys = studyLogKeysByCard.get(row.card_id);
    if (restoreKey !== null && seenRestoreKeys?.has(restoreKey)) continue;
    const literalKey = `${row.card_id}\0${row.reviewed_at}`;
    if (seenLiteralLogs.has(literalKey)) continue;
    seenLiteralLogs.add(literalKey);
    if (restoreKey !== null) {
      let keys = seenRestoreKeys;
      if (!keys) {
        keys = new Set<string>();
        studyLogKeysByCard.set(row.card_id, keys);
      }
      keys.add(restoreKey);
    }
    const reviewedAt = new Date(row.reviewed_at);
    logInsertValues.push([
      row.card_id,
      row.rating,
      row.state,
      row.due,
      row.stability,
      row.difficulty,
      row.elapsed_days,
      row.scheduled_days,
      row.reviewed_at,
      "synced",
      row.session_id ?? null,
      row.duration_ms ?? null,
      row.support_level ?? null,
      row.proposed_rating ?? null,
      row.grader ?? null,
      row.local_date ?? localDateOf(reviewedAt),
      row.tz ?? (row.local_date ? null : deviceTimeZone(reviewedAt)),
      row.error_count ?? 0,
      row.makeup_for ?? null,
    ]);
  }
  await batchInsertRows(db, "study_log", STUDY_LOG_RESTORE_COLS, logInsertValues);

  for (const row of rows.bookmarks) await upsertBookmark(db, row);
  for (const row of rows.highlights) await upsertHighlight(db, row);
  for (const row of rows.private_notes) await upsertPrivateNote(db, row);
  for (const row of rows.reflection_journey_entries) await upsertReflectionJourneyEntry(db, row);
  for (const row of rows.achievement_unlocks) await upsertAchievementUnlock(db, row);
  for (const row of rows.habit_days) await upsertHabitDay(db, row);
  for (const row of rows.review_sessions) await upsertReviewSession(db, row);
  for (const row of rows.recitation_errors) await upsertRecitationError(db, row);
}

// ─── Pull helpers (remote -> local SQLite) ─────────────────────

async function fetchPullPage<K extends SyncTable>(
  tableName: K,
  userId: string,
  since: string,
  offset: number,
  owner: SyncOwner,
): Promise<SyncRows[K][]> {
  owner.requireCurrent();
  const { data, error } = await supabase
    .from(tableName)
    .select(SYNC_SELECT_COLUMNS[tableName])
    .eq("user_id", userId)
    .gt("synced_at", since)
    .order("synced_at", { ascending: true })
    .range(offset, offset + PULL_BATCH_SIZE - 1);
  owner.requireCurrent();
  if (error) throw error;
  return decodeSyncPage(tableName, data, userId);
}

/**
 * Prefetches page 0 for every table in the pull plan with bounded concurrency. Each table gets a
 * promise that resolves to an outcome (never rejects) so early errors leave zero unhandled promises.
 */
function prefetchPullFirstPages(
  plan: readonly { table: SyncTable; since: string }[],
  userId: string,
  owner: SyncOwner,
): PullPrefetcher {
  let aborted = false;
  let nextIndex = 0;
  const resolvers = new Map<SyncTable, (outcome: FirstPageOutcome<SyncTable>) => void>();
  const outcomes = new Map<SyncTable, Promise<FirstPageOutcome<SyncTable>>>();
  for (const item of plan) {
    outcomes.set(
      item.table,
      new Promise<FirstPageOutcome<SyncTable>>((resolve) => {
        resolvers.set(item.table, resolve);
      }),
    );
  }
  const workerCount = Math.min(REMOTE_FETCH_CONCURRENCY, plan.length);
  const settled = Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!aborted) {
        const index = nextIndex;
        if (index >= plan.length) return;
        nextIndex += 1;
        const item = plan[index]!;
        const resolve = resolvers.get(item.table)!;
        try {
          const page = await fetchPullPage(item.table, userId, item.since, 0, owner);
          resolve({ ok: true, page });
        } catch (error) {
          resolve({ ok: false, error });
        }
      }
    }),
  ).then(() => {
    // Resolve any unstarted slots so awaiting them can never hang.
    for (let i = nextIndex; i < plan.length; i += 1) {
      resolvers.get(plan[i]!.table)?.({ ok: false, error: new Error("Sync pull aborted") });
    }
  });
  return {
    take: <K extends SyncTable>(tableName: K) => {
      const promise = outcomes.get(tableName) as Promise<FirstPageOutcome<K>> | undefined;
      outcomes.delete(tableName);
      return promise ?? null;
    },
    abort: () => {
      aborted = true;
    },
    settled,
  };
}

async function pullTable<K extends SyncTable>(
  db: AppDatabase,
  tableName: K,
  userId: string,
  since: string,
  upsertFn: (db: DatabaseExecutor, row: SyncRows[K]) => Promise<void>,
  owner: SyncOwner,
  onPageApplied: (count: number) => void,
  /** Runs in each page's transaction after its rows, so derived state commits with them. */
  afterPage?: (db: DatabaseExecutor) => Promise<void>,
  prefetcher?: PullPrefetcher,
): Promise<void> {
  let offset = 0;

  while (true) {
    let page: SyncRows[K][];
    if (offset === 0 && prefetcher) {
      const prefetched = prefetcher.take(tableName);
      if (prefetched) {
        const outcome = await prefetched;
        owner.requireCurrent();
        if (!outcome.ok) throw outcome.error;
        page = outcome.page;
      } else {
        page = await fetchPullPage(tableName, userId, since, offset, owner);
      }
    } else {
      page = await fetchPullPage(tableName, userId, since, offset, owner);
    }

    if (page.length === 0) break;

    await db.withTransactionAsync(async (tx) => {
      owner.requireCurrent();
      for (const row of page) {
        owner.requireCurrent();
        await upsertFn(tx, row);
        owner.requireCurrent();
      }
      if (afterPage) await afterPage(tx);
      owner.requireCurrent();
    });

    owner.requireCurrent();
    onPageApplied(page.length);
    if (page.length < PULL_BATCH_SIZE) break;
    offset += page.length;
  }
}

async function isLocalRowNewer(
  db: DatabaseExecutor,
  table: string,
  whereSql: string,
  params: (string | number)[],
  remoteUpdatedAt: string | null | undefined,
): Promise<boolean> {
  if (!remoteUpdatedAt) return false;
  const local = await db.getFirstAsync<{ updated_at: string | null }>(
    `SELECT updated_at FROM ${table} WHERE ${whereSql}`,
    params,
  );
  return Boolean(local?.updated_at && compareSyncTimestamps(local.updated_at, remoteUpdatedAt) >= 0);
}

async function writeRow(
  db: DatabaseExecutor,
  table: string,
  record: Record<string, string | number | null>,
  mode: "INSERT" | "INSERT OR REPLACE" = "INSERT OR REPLACE",
): Promise<void> {
  const columns = Object.keys(record);
  await db.runAsync(
    `${mode} INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    Object.values(record),
  );
}

async function upsertUserSetting(db: DatabaseExecutor, row: SyncRows["user_settings"]): Promise<void> {
  if (row.kind === "ignored") return;
  const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;
  if (await isLocalRowNewer(db, "user_settings", "key = ?", [row.key], remoteUpdatedAt)) return;
  if (row.deleted_at != null) {
    await db.runAsync("DELETE FROM user_settings WHERE key = ?", [row.key]);
    return;
  }
  if (typeof row.value !== "string") throw new Error("Invalid synced user_settings payload");
  await writeRow(db, "user_settings", {
    key: row.key,
    value: row.value,
    updated_at: remoteUpdatedAt ?? new Date().toISOString(),
    deleted_at: null,
  });
}

async function upsertUserWordMeaning(db: DatabaseExecutor, row: SyncRows["user_word_meanings"]): Promise<void> {
  const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;
  const keyParams = [row.surah, row.ayah, row.word_pos];
  if (
    await isLocalRowNewer(
      db,
      "user_word_meanings",
      "surah = ? AND ayah = ? AND word_pos = ?",
      keyParams,
      remoteUpdatedAt,
    )
  )
    return;
  if (row.deleted_at != null) {
    await db.runAsync("DELETE FROM user_word_meanings WHERE surah = ? AND ayah = ? AND word_pos = ?", keyParams);
    return;
  }
  if (typeof row.meaning !== "string") throw new Error("Invalid synced user_word_meanings payload");
  const now = remoteUpdatedAt ?? new Date().toISOString();
  await writeRow(db, "user_word_meanings", {
    surah: row.surah,
    ayah: row.ayah,
    word_pos: row.word_pos,
    word: row.word ?? null,
    meaning: row.meaning,
    created_at: row.created_at ?? now,
    updated_at: now,
  });
}

/** Columns that come from the version reviewed later. */
const CARD_SCHEDULE_COLUMNS = [
  "due",
  "stability",
  "difficulty",
  "elapsed_days",
  "scheduled_days",
  "learning_steps",
  "reps",
  "lapses",
  "state",
  "last_review",
] as const;
/** Columns that come, with updated_at and deleted_at, from the version written later. */
const CARD_STATUS_COLUMNS = [
  "deck_id",
  "suspended_at",
  "buried_until",
  "marked_at",
  "tier",
  "tier_changed_at",
  "created_at",
] as const;
const NULLABLE_CARD_COLUMNS: ReadonlySet<string> = new Set([
  "last_review",
  "suspended_at",
  "buried_until",
  "marked_at",
  "tier",
  "tier_changed_at",
]);

/**
 * A pulled card merges with this device's copy in two groups, as private.study_cards_merge_schedule
 * does on the server. The schedule comes from the version reviewed later, so a suspension, bury, mark,
 * due-date change or unit switch made on a device holding an older schedule never replaces a review
 * made since on another device. Every other column comes with updated_at from the version written
 * later, as before. Equal review times, both null included, keep whole-row last write wins, and no
 * review counts as the earliest.
 */
async function mergeStudyCard(db: DatabaseExecutor, row: SyncRows["study_cards"]): Promise<void> {
  const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;
  if (!remoteUpdatedAt) throw new Error("Invalid synced study_cards payload");
  const local = await db.getFirstAsync<{ updated_at: string; last_review: string | null }>(
    "SELECT updated_at, last_review FROM study_cards WHERE id = ?",
    [row.id],
  );
  if (!local) {
    await insertRemoteStudyCard(db, row, remoteUpdatedAt);
    return;
  }

  const statusFromRemote = compareSyncTimestamps(local.updated_at, remoteUpdatedAt) < 0;
  const remoteReview = row.last_review ?? null;
  const scheduleFromRemote =
    reviewedLater(remoteReview, local.last_review) ||
    (statusFromRemote && !reviewedLater(local.last_review, remoteReview));

  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  const take = (column: string, value: string | number | null | undefined) => {
    if (value === undefined || (value === null && !NULLABLE_CARD_COLUMNS.has(column))) return;
    assignments.push(`${column} = ?`);
    values.push(value);
  };
  if (scheduleFromRemote) for (const column of CARD_SCHEDULE_COLUMNS) take(column, row[column]);
  if (statusFromRemote) {
    for (const column of CARD_STATUS_COLUMNS) take(column, row[column]);
    take("updated_at", remoteUpdatedAt);
    take("deleted_at", row.deleted_at ?? null);
  }
  if (assignments.length === 0) return;
  await db.runAsync(`UPDATE study_cards SET ${assignments.join(", ")} WHERE id = ?`, [...values, row.id]);
}

async function upsertStudyCard(db: DatabaseExecutor, row: SyncRows["study_cards"]): Promise<void> {
  await mergeStudyCard(db, row);
  if (isRetiredSimilarCard(row.id)) await retireSimilarCards(db, [row.id]);
}

/** A pulled card this device does not hold yet. */
async function insertRemoteStudyCard(
  db: DatabaseExecutor,
  row: SyncRows["study_cards"],
  remoteUpdatedAt: string,
): Promise<void> {
  const deleted = row.deleted_at != null;
  await writeRow(
    db,
    "study_cards",
    {
      id: row.id,
      deck_id: deleted ? (row.deck_id ?? "deleted") : row.deck_id!,
      due: deleted ? (row.due ?? remoteUpdatedAt) : row.due!,
      stability: deleted ? (row.stability ?? 0) : row.stability!,
      difficulty: deleted ? (row.difficulty ?? 0) : row.difficulty!,
      elapsed_days: deleted ? (row.elapsed_days ?? 0) : row.elapsed_days!,
      scheduled_days: deleted ? (row.scheduled_days ?? 0) : row.scheduled_days!,
      learning_steps: deleted ? (row.learning_steps ?? 0) : row.learning_steps!,
      reps: deleted ? (row.reps ?? 0) : row.reps!,
      lapses: deleted ? (row.lapses ?? 0) : row.lapses!,
      state: deleted ? (row.state ?? 0) : row.state!,
      last_review: row.last_review ?? null,
      suspended_at: row.suspended_at ?? null,
      buried_until: row.buried_until ?? null,
      marked_at: row.marked_at ?? null,
      created_at: deleted ? (row.created_at ?? remoteUpdatedAt) : row.created_at!,
      updated_at: remoteUpdatedAt,
      deleted_at: row.deleted_at ?? null,
      tier: deleted ? null : (row.tier ?? null),
      tier_changed_at: deleted ? null : (row.tier_changed_at ?? null),
    },
    "INSERT",
  );
}

async function upsertStudyLog(
  db: DatabaseExecutor,
  row: SyncRows["study_log"],
  restoreKeysByCard?: Map<string, Set<string>>,
): Promise<void> {
  const restoreKey = restoreKeysByCard ? syncTimestampKey(row.reviewed_at) : null;
  const seenRestoreKeys = restoreKeysByCard?.get(row.card_id);
  if (restoreKey !== null && seenRestoreKeys?.has(restoreKey)) return;

  const rememberRestoreKey = () => {
    if (restoreKeysByCard === undefined || restoreKey === null) return;
    const keys = restoreKeysByCard.get(row.card_id) ?? new Set<string>();
    keys.add(restoreKey);
    restoreKeysByCard.set(row.card_id, keys);
  };

  const existing = await db.getFirstAsync<{ id: number }>(
    "SELECT id FROM study_log WHERE card_id = ? AND reviewed_at = ?",
    [row.card_id, row.reviewed_at],
  );
  if (existing) {
    rememberRestoreKey();
    return;
  }

  if (restoreKeysByCard === undefined) {
    const sameCardRows = await db.getAllAsync<{ reviewed_at: string }>(
      "SELECT reviewed_at FROM study_log WHERE card_id = ?",
      [row.card_id],
    );
    const incomingKey = syncTimestampKey(row.reviewed_at);
    if (sameCardRows.some((local) => syncTimestampKey(local.reviewed_at) === incomingKey)) {
      return;
    }
  }

  const reviewedAt = new Date(row.reviewed_at);
  await writeRow(
    db,
    "study_log",
    {
      card_id: row.card_id,
      rating: row.rating,
      state: row.state,
      due: row.due,
      stability: row.stability,
      difficulty: row.difficulty,
      elapsed_days: row.elapsed_days,
      scheduled_days: row.scheduled_days,
      reviewed_at: row.reviewed_at,
      sync_status: "synced",
      session_id: row.session_id ?? null,
      duration_ms: row.duration_ms ?? null,
      support_level: row.support_level ?? null,
      proposed_rating: row.proposed_rating ?? null,
      grader: row.grader ?? null,
      local_date: row.local_date ?? localDateOf(reviewedAt),
      tz: row.tz ?? (row.local_date ? null : deviceTimeZone(reviewedAt)),
      error_count: row.error_count ?? 0,
      makeup_for: row.makeup_for ?? null,
    },
    "INSERT",
  );
  rememberRestoreKey();
}

function syncFlag(value: boolean | 0 | 1 | null | undefined): number {
  return value === true || value === 1 ? 1 : 0;
}

/** DB-02: a pulled wird day merges with the local one by status precedence. */
async function upsertHabitDay(db: DatabaseExecutor, row: SyncRows["habit_days"]): Promise<void> {
  const remote: HabitDayRow = {
    local_date: row.local_date,
    status: row.status,
    earned_status: row.earned_status,
    reason: row.reason,
    excuse_updated_at: row.excuse_updated_at ?? null,
    minimum_met: syncFlag(row.minimum_met),
    full_met: syncFlag(row.full_met),
    manzil_cycle_completed: syncFlag(row.manzil_cycle_completed),
    source_session_id: row.source_session_id ?? null,
    credited_through: row.credited_through ?? null,
    tz: row.tz ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  await applyRemoteHabitDay(db, remote);
}

/** DB-03: sessions keep the newer row by updated_at. */
async function upsertReviewSession(db: DatabaseExecutor, row: SyncRows["review_sessions"]): Promise<void> {
  if (await isLocalRowNewer(db, "review_sessions", "id = ?", [row.id], row.updated_at)) return;
  await writeRow(db, "review_sessions", {
    id: row.id,
    kind: row.kind,
    deck_id: row.deck_id ?? null,
    started_at: row.started_at,
    ended_at: row.ended_at ?? null,
    duration_ms: row.duration_ms,
    local_date: row.local_date,
    tz: row.tz,
    cards_reviewed: row.cards_reviewed,
    pages_reviewed: row.pages_reviewed,
    new_lines: row.new_lines,
    clean_pages: row.clean_pages,
    errors: row.errors,
    minimum_met: syncFlag(row.minimum_met),
    full_met: syncFlag(row.full_met),
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at ?? null,
  });
}

async function isLiveRecitationError(db: DatabaseExecutor, id: string): Promise<boolean> {
  return (await db.getFirstAsync("SELECT 1 FROM recitation_errors WHERE id = ? AND deleted_at IS NULL", [id])) != null;
}

/** DB-03: recitation errors keep the newer row by updated_at, so inbox progress converges. */
async function upsertRecitationError(db: DatabaseExecutor, row: SyncRows["recitation_errors"]): Promise<void> {
  if (await isLocalRowNewer(db, "recitation_errors", "id = ?", [row.id], row.updated_at)) return;
  await writeRow(db, "recitation_errors", {
    id: row.id,
    card_id: row.card_id,
    session_id: row.session_id ?? null,
    surah: row.surah,
    ayah: row.ayah ?? null,
    word: row.word ?? null,
    type: row.type,
    severity: row.severity,
    corrected: row.corrected,
    sibling_ref: row.sibling_ref ?? null,
    local_date: row.local_date,
    clean_count: row.clean_count,
    last_clean_date: row.last_clean_date ?? null,
    resolved_at: row.resolved_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at ?? null,
  });
}

async function upsertBookmark(db: DatabaseExecutor, row: SyncRows["bookmarks"]): Promise<void> {
  const remoteUpdatedAt = row.updated_at ?? row.created_at;
  if (await isLocalRowNewer(db, "bookmarks", "surah = ? AND ayah = ?", [row.surah, row.ayah], remoteUpdatedAt)) return;
  await writeRow(db, "bookmarks", {
    surah: row.surah,
    ayah: row.ayah,
    created_at: row.created_at,
    updated_at: remoteUpdatedAt,
    deleted_at: row.deleted_at ?? null,
    qf_bookmark_id: row.qf_bookmark_id ?? null,
    qf_synced_at: row.qf_synced_at ?? null,
    qf_sync_error: row.qf_sync_error ?? null,
    qf_is_in_default_collection: row.qf_is_in_default_collection ? 1 : 0,
    qf_collections_count: row.qf_collections_count ?? 0,
  });
}

async function upsertHighlight(db: DatabaseExecutor, row: SyncRows["highlights"]): Promise<void> {
  const syncId = row.sync_id ?? highlightSyncId(row);
  const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;

  if (row.deleted_at != null) {
    const identityPredicate =
      "(sync_id = ? OR (surah = ? AND ayah = ? AND color = ? AND word_start IS ? AND word_end IS ?))";
    const identityParams = [syncId, row.surah, row.ayah, row.color, row.word_start ?? null, row.word_end ?? null];
    if (!remoteUpdatedAt) {
      await db.runAsync("DELETE FROM highlights WHERE " + identityPredicate, identityParams);
      return;
    }

    const targets = await db.getAllAsync<{ id: number; updated_at: string | null }>(
      "SELECT id, updated_at FROM highlights WHERE " + identityPredicate,
      identityParams,
    );
    const eligibleTargets = targets.filter(
      (target) => !target.updated_at || compareSyncTimestamps(target.updated_at, remoteUpdatedAt) < 0,
    );
    for (const target of eligibleTargets) {
      await db.runAsync("DELETE FROM highlights WHERE id = ? AND updated_at IS ? AND " + identityPredicate, [
        target.id,
        target.updated_at,
        ...identityParams,
      ]);
    }
    return;
  }
  if (typeof row.created_at !== "string" || remoteUpdatedAt == null)
    throw new Error("Invalid synced highlights payload");
  const liveUpdatedAt = remoteUpdatedAt || row.created_at;
  const existing = await db.getFirstAsync<{ id: number; updated_at: string | null }>(
    `SELECT id, updated_at FROM highlights
     WHERE sync_id = ?
        OR (surah = ? AND ayah = ? AND color = ? AND word_start IS ? AND word_end IS ?)
     LIMIT 1`,
    [syncId, row.surah, row.ayah, row.color, row.word_start ?? null, row.word_end ?? null],
  );
  if (existing?.updated_at && compareSyncTimestamps(existing.updated_at, liveUpdatedAt) >= 0) return;

  const fields = {
    sync_id: syncId,
    surah: row.surah,
    ayah: row.ayah,
    word_start: row.word_start ?? null,
    word_end: row.word_end ?? null,
    color: row.color,
    created_at: row.created_at,
    updated_at: liveUpdatedAt,
    deleted_at: null,
  };
  if (existing) {
    const sets = Object.keys(fields)
      .map((col) => `${col} = ?`)
      .join(", ");
    await db.runAsync(`UPDATE highlights SET ${sets} WHERE id = ?`, [...Object.values(fields), existing.id]);
  } else {
    await writeRow(db, "highlights", fields, "INSERT");
  }
}

async function upsertPrivateNote(db: DatabaseExecutor, row: SyncRows["private_notes"]): Promise<void> {
  const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;
  if (await isLocalRowNewer(db, "private_notes", "id = ?", [row.id], remoteUpdatedAt)) return;
  const qfRangesJson =
    typeof row.qf_ranges_json === "string"
      ? row.qf_ranges_json
      : row.qf_ranges_json
        ? JSON.stringify(row.qf_ranges_json)
        : null;
  await writeRow(db, "private_notes", {
    id: row.id,
    surah: row.surah,
    ayah_start: row.ayah_start,
    ayah_end: row.ayah_end,
    content: row.content,
    created_at: row.created_at,
    updated_at: remoteUpdatedAt ?? null,
    deleted_at: row.deleted_at ?? null,
    qf_note_id: row.qf_note_id ?? null,
    qf_synced_at: row.qf_synced_at ?? null,
    qf_sync_error: row.qf_sync_error ?? null,
    qf_ranges_json: qfRangesJson,
  });
}

async function upsertReflectionJourneyEntry(
  db: DatabaseExecutor,
  row: SyncRows["reflection_journey_entries"],
): Promise<void> {
  const remoteUpdatedAt = row.updated_at ?? row.created_at ?? row.synced_at;
  if (await isLocalRowNewer(db, "reflection_journey_entries", "level_id = ?", [row.level_id], remoteUpdatedAt)) return;
  await writeRow(db, "reflection_journey_entries", {
    level_id: row.level_id,
    status: row.status,
    response_text: row.response_text,
    created_at: row.created_at,
    updated_at: remoteUpdatedAt ?? null,
    completed_at: row.completed_at ?? null,
  });
}

async function upsertAchievementUnlock(db: DatabaseExecutor, row: SyncRows["achievement_unlocks"]): Promise<void> {
  await insertRemoteAchievementUnlock(db, {
    achievement_id: row.achievement_id,
    unlocked_at: row.unlocked_at,
    public_payload: row.public_payload,
  });
}
