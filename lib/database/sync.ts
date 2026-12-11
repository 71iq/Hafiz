import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuthStore } from "@/lib/auth/store";
import { authCommands } from "@/lib/auth/commands";
import { getAuthSessionIdentity } from "@/lib/auth/session-identity";
import {
  decodeSyncPage,
  decodeSyncQueueEntry,
  decodeSyncFreshness,
  decodeStudyCardFreshness,
  decodeSyncedStudyLogExists,
  type SyncRows,
  type SyncTable,
} from "@/lib/database/sync-payloads";
import { compareSyncTimestamps, syncTimestampKey } from "@/lib/database/sync-timestamps";
import {
  getPendingSyncEntries,
  getPendingSyncCount,
  markSynced,
  markFailed,
  cleanSyncedEntries,
  enqueueSync,
  enqueueSyncBatch,
  type SyncQueueEntry,
  type SyncQueueInsert,
} from "./sync-queue";
import { readUserSettings } from "@/lib/database/setting-reads";
import { backfillAchievements, insertRemoteAchievementUnlock } from "@/lib/achievements/queries";
import { isSyncableUserSetting, putUserSetting, userSettingToSyncData } from "@/lib/database/user-settings";
import { isRetiredSimilarCard, retireSimilarCards } from "@/lib/database/mutashabihat-rows";
import { errorMessage } from "@/lib/error-message";
import { applyRemoteHabitDay, habitDaySyncData } from "@/lib/habit/queries";
import { reconcileHabitDaysFromLogs } from "@/lib/habit/reconcile";
import { markUnitAppliedFromPlan, reconcileUnitAfterSync, unitReconcileNeeded } from "@/lib/hifz/unit-applied";
import {
  createWeakSpotCards,
  parseClozeCardId,
  removeClearedWeakSpotCards,
  removeDismissedWeakSpotCards,
  weakSpotIds,
} from "@/lib/hifz/weak-spots";
import type { HabitDayRow } from "@/lib/habit/types";
import { deviceTimeZone, localDateOf, type LocalDate } from "@/lib/habit/dates";

export type SyncStatus = "idle" | "syncing" | "synced" | "error" | "offline";

type SyncOwner = Readonly<{ userId: string; requireCurrent: () => void }>;

function captureSyncOwner(): SyncOwner | null {
  const { user, session } = useAuthStore.getState();
  if (!user) return null;
  const identity = getAuthSessionIdentity(session);
  if (identity.kind !== "identified" || identity.userId !== user.id.toLowerCase()) return null;
  const authOwner = authCommands.captureOwner();
  return {
    userId: user.id,
    requireCurrent: () => {
      if (!authOwner.isCurrent() || useAuthStore.getState().user?.id !== user.id) {
        throw new Error("Sync account changed");
      }
    },
  };
}

const INITIAL_BACKFILL_VERSION = "20260525_sync_v1";
const USER_SETTINGS_BACKFILL_VERSION = "20260528_user_settings_v1";
const ACCOUNT_RESTORE_VERSION = "20260614_account_restore_v1";
const HABIT_BACKFILL_VERSION = "20261113_habit_v1";
const REMOTE_FETCH_CONCURRENCY = 6;
const PUSH_TABLE_CONCURRENCY = 4;
const PUSH_ROW_CONCURRENCY = 6;

const SYNC_SELECT_COLUMNS: Record<SyncTable, string> = {
  user_settings: "user_id, key, value, created_at, updated_at, deleted_at, synced_at",
  user_word_meanings: "user_id, surah, ayah, word_pos, word, meaning, created_at, updated_at, deleted_at, synced_at",
  study_cards:
    "user_id, id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, suspended_at, buried_until, marked_at, created_at, updated_at, deleted_at, synced_at, tier, tier_changed_at",
  study_log:
    "user_id, id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, synced_at, session_id, duration_ms, support_level, proposed_rating, grader, local_date, tz, error_count, makeup_for",
  bookmarks:
    "user_id, surah, ayah, created_at, updated_at, deleted_at, qf_bookmark_id, qf_synced_at, qf_sync_error, qf_is_in_default_collection, qf_collections_count, synced_at",
  highlights: "user_id, id, sync_id, surah, ayah, word_start, word_end, color, created_at, updated_at, deleted_at, synced_at",
  private_notes:
    "user_id, id, surah, ayah_start, ayah_end, content, created_at, updated_at, deleted_at, qf_note_id, qf_synced_at, qf_sync_error, qf_ranges_json, synced_at",
  reflection_journey_entries: "user_id, level_id, status, response_text, created_at, updated_at, completed_at, synced_at",
  achievement_unlocks: "user_id, achievement_id, unlocked_at, public_payload, synced_at",
  habit_days:
    "user_id, local_date, status, earned_status, reason, excuse_updated_at, minimum_met, full_met, manzil_cycle_completed, source_session_id, credited_through, tz, created_at, updated_at, synced_at",
  review_sessions:
    "user_id, id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed, pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at, synced_at",
  recitation_errors:
    "user_id, id, card_id, session_id, surah, ayah, word, type, severity, corrected, sibling_ref, local_date, clean_count, last_clean_date, resolved_at, created_at, updated_at, deleted_at, synced_at",
};

/** Runs async work across items with bounded concurrency, stopping launches on the first error. */
async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown = null;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed) {
        const index = nextIndex;
        if (index >= items.length) return;
        nextIndex += 1;
        try {
          await worker(items[index]!);
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
          return;
        }
      }
    }),
  );
  if (failed) throw firstError;
}

const REMOTE_RESTORE_TABLES = [
  "user_settings",
  "user_word_meanings",
  "study_cards",
  "study_log",
  "bookmarks",
  "highlights",
  "private_notes",
  "reflection_journey_entries",
  "achievement_unlocks",
  "habit_days",
  "review_sessions",
  "recitation_errors",
] as const;

type RemoteAccountRows = { [K in SyncTable]: SyncRows[K][] };
type AccountRestoreResult = {
  pulled: number;
  /** Data came down from the account and replaced what this device held. */
  accountRestored: boolean;
  localDataReplaced: boolean;
  /**
   * This sync finished the account's restore on this device, with or without remote data. From then
   * on the local data belongs to this account, so features that waited for it (board reporting) start.
   */
  restoreCompleted?: boolean;
};

type SyncCounts = AccountRestoreResult & { pushed: number };

/** A stored restore pause. Either value stops every sync until the account owner retries. */
export type RestorePauseState = "pending_consent" | "cancelled";

/** Study categories named in the restore confirmation. */
export type RestoreCategory =
  | "studyCards"
  | "reviewHistory"
  | "bookmarks"
  | "highlights"
  | "notes"
  | "journey"
  | "achievements"
  | "wordMeanings"
  | "habitDays"
  | "reviewSessions"
  | "recitationErrors"
  | "settings";

type RestoreConsentSummary = Readonly<{
  categories: readonly Readonly<{ key: RestoreCategory; count: number }>[];
  pendingChanges: number;
}>;

/**
 * What the confirmation shows. The token is opaque and only means something to acceptRestoreConsent
 * in this process; the snapshot and local fingerprint it stands for never leave this module.
 */
export type RestoreConsentRequest = Readonly<{
  token: string;
  userId: string;
  accountEmail: string | null;
  summary: RestoreConsentSummary;
  preparedAt: number;
  expiresAt: number;
}>;

export type SyncResult =
  | (SyncCounts & { status: "synced" | "partial" | "failed" | "not_connected" })
  /** Replacing local data needs the owner's consent. Nothing was cleared, pushed or pulled. */
  | (SyncCounts & { status: "needs_restore_consent"; request: RestoreConsentRequest })
  /** A stored pause stopped this run before any remote request. */
  | (SyncCounts & { status: "sync_paused"; pause: RestorePauseState })
  /** Local data changed after consent was prepared. Nothing was cleared; prepare consent again. */
  | (SyncCounts & { status: "restore_consent_stale" })
  /** The token was expired, used, cancelled or belonged to another account or session. */
  | (SyncCounts & { status: "restore_consent_invalid" });

type PushResult = { pushed: number; failed: number; hadSuccessfulEntry: boolean };
type PullResult = { pulled: number; complete: boolean };

function highlightSyncId(row: {
  surah: number;
  ayah: number;
  word_start?: number | null;
  word_end?: number | null;
  color: string;
}): string {
  return `highlight:${row.surah}:${row.ayah}:${row.word_start ?? "ayah"}:${row.word_end ?? "ayah"}:${row.color}`;
}

/**
 * Process the local sync queue — push pending changes to Supabase.
 * Retains group acknowledgement counts and whether any entry completed before a failure.
 */
async function pushSyncQueue(db: AppDatabase, owner: SyncOwner): Promise<PushResult> {
  const empty = { pushed: 0, failed: 0, hadSuccessfulEntry: false };
  if (!isSupabaseConfigured()) return empty;

  owner.requireCurrent();
  const { userId } = owner;

  const initialKey = `sync_initial_backfill_${userId}_${INITIAL_BACKFILL_VERSION}`;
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

/**
 * Pull remote changes from Supabase to local SQLite.
 * For multi-device support: fetches data updated after last sync.
 */
async function pullRemoteChanges(db: AppDatabase, owner: SyncOwner): Promise<PullResult> {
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
    await pullTable(db, "user_settings", userId, lastPullAt, upsertUserSetting, owner, onPageApplied, undefined, prefetcher);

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

const NO_COUNTS: SyncCounts = { pushed: 0, pulled: 0, accountRestored: false, localDataReplaced: false };

/**
 * Full sync: restore account state before any upload, then run normal queue sync.
 *
 * A stored restore pause returns before any remote request unless `resume` is set, which only the
 * owner's explicit Resume sync passes. A first restore that would replace local study data returns
 * `needs_restore_consent` before replacement, push or pull.
 */
export async function fullSync(db: AppDatabase, options: { resume?: boolean } = {}): Promise<SyncResult> {
  const empty: SyncResult = { status: "not_connected", ...NO_COUNTS };
  if (!isSupabaseConfigured()) return empty;
  const owner = captureSyncOwner();
  if (!owner) return empty;
  owner.requireCurrent();
  const pause = await readRestorePause(db, owner.userId);
  owner.requireCurrent();
  if (pause && !options.resume) return { status: "sync_paused", pause, ...NO_COUNTS };
  const restored = await restoreAccountDataIfNeeded(db, owner, pause !== null);
  owner.requireCurrent();
  if ("consent" in restored) return { status: "needs_restore_consent", request: restored.consent, ...NO_COUNTS };
  return runOrdinarySync(db, owner, restored);
}

/** Push, pull and report, after the account restore has completed for this owner. */
async function runOrdinarySync(db: AppDatabase, owner: SyncOwner, restored: AccountRestoreResult): Promise<SyncResult> {
  const pushed = await pushSyncQueue(db, owner);
  owner.requireCurrent();
  const pulled = await pullRemoteChanges(db, owner);
  owner.requireCurrent();
  const pending = await getPendingSyncCount(db);
  owner.requireCurrent();
  const totalPulled = restored.pulled + pulled.pulled;
  const failed = !pulled.complete || pushed.failed > 0;
  const madeProgress = pushed.hadSuccessfulEntry || totalPulled > 0 || restored.accountRestored;
  const status = !failed && pending === 0 ? "synced" : failed && !madeProgress ? "failed" : "partial";
  return {
    status,
    pushed: pushed.pushed,
    pulled: totalPulled,
    accountRestored: restored.accountRestored,
    localDataReplaced: restored.localDataReplaced,
    ...(restored.restoreCompleted ? { restoreCompleted: true } : {}),
  };
}

// ─── Internal helpers ──────────────────────────────────────────

function accountRestoreKey(userId: string): string {
  return `sync_account_restore_${userId}_${ACCOUNT_RESTORE_VERSION}`;
}

function isSyncInternalSetting(key: string): boolean {
  return (
    key === "last_pull_at" ||
    key.startsWith("sync_initial_backfill_") ||
    key.startsWith("sync_user_settings_backfill_") ||
    key.startsWith("sync_habit_backfill_") ||
    key.startsWith("sync_habit_pull_") ||
    key.startsWith("sync_account_restore_")
  );
}

export async function hasCompletedAccountRestore(db: DatabaseExecutor, userId: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    accountRestoreKey(userId),
  ]);
  return row?.value === "true";
}

async function markAccountRestoreComplete(
  db: DatabaseExecutor,
  userId: string,
  restoredFromRemote: boolean,
  snapshotStartedAt: string,
  owner: SyncOwner,
): Promise<void> {
  const now = new Date().toISOString();
  const flagKeys = [
    accountRestoreKey(userId),
    habitPullKey(userId),
    ...(restoredFromRemote
      ? [
          `sync_initial_backfill_${userId}_${INITIAL_BACKFILL_VERSION}`,
          habitBackfillKey(userId),
          userSettingsBackfillKey(userId),
        ]
      : []),
  ];
  owner.requireCurrent();
  const allRows: Array<[string, string, string]> = [
    ["last_pull_at", snapshotStartedAt, now],
    ...flagKeys.map((key): [string, string, string] => [key, "true", now]),
  ];
  const placeholders = allRows.map(() => "(?, ?, ?, NULL)").join(", ");
  await db.runAsync(
    `INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES ${placeholders}`,
    allRows.flat(),
  );
  owner.requireCurrent();
}

type RestoreOutcome = AccountRestoreResult | { consent: RestoreConsentRequest };

async function restoreAccountDataIfNeeded(
  db: AppDatabase,
  owner: SyncOwner,
  hadPause: boolean,
): Promise<RestoreOutcome> {
  if (!isSupabaseConfigured()) return { pulled: 0, accountRestored: false, localDataReplaced: false };

  owner.requireCurrent();
  const { userId } = owner;

  const completed = await hasCompletedAccountRestore(db, userId);
  owner.requireCurrent();
  if (completed) {
    // Another tab may have finished this account's restore while this one was paused.
    if (hadPause) await clearRestorePause(db, userId);
    owner.requireCurrent();
    return { pulled: 0, accountRestored: false, localDataReplaced: false };
  }

  // The whole snapshot is fetched and decoded before anything local changes. A failed page throws.
  const snapshotStartedAt = new Date().toISOString();
  const remoteRows = await fetchRemoteAccountRows(userId, owner);
  owner.requireCurrent();
  const remoteRowCount = countRemoteRows(remoteRows);
  if (remoteRowCount === 0) {
    // Unchanged remote-empty behavior: local rows stay and ordinary sync uploads them.
    await markAccountRestoreComplete(db, userId, false, snapshotStartedAt, owner);
    owner.requireCurrent();
    if (hadPause) await clearRestorePause(db, userId);
    owner.requireCurrent();
    return { pulled: 0, accountRestored: false, localDataReplaced: false, restoreCompleted: true };
  }

  if (!hadPause && !(await requiresRestoreConsent(db))) {
    owner.requireCurrent();
    let replaced = false;
    await db.withTransactionAsync(async (tx) => {
      owner.requireCurrent();
      // The same trigger again, inside the transaction that would clear: a change admitted since the
      // first check turns this into a consent request instead of a silent replacement.
      if (await requiresRestoreConsent(tx)) return;
      owner.requireCurrent();
      await replaceLocalAccountData(tx, remoteRows, owner, snapshotStartedAt);
      replaced = true;
    });
    owner.requireCurrent();
    if (replaced) {
      return { pulled: remoteRowCount, accountRestored: true, localDataReplaced: false, restoreCompleted: true };
    }
  }
  owner.requireCurrent();
  return { consent: await prepareRestoreConsent(db, owner, remoteRows, snapshotStartedAt) };
}

function countRemoteRows(rows: RemoteAccountRows): number {
  return REMOTE_RESTORE_TABLES.reduce((sum, tableName) => sum + rows[tableName].length, 0);
}

/**
 * Clear the replaced local scope and apply the account snapshot, with the existing reconciliation and
 * restore markers. Runs only inside a transaction, so a failure or owner change rolls all of it back.
 */
async function replaceLocalAccountData(
  tx: DatabaseExecutor,
  remoteRows: RemoteAccountRows,
  owner: SyncOwner,
  snapshotStartedAt: string,
): Promise<void> {
  const { userId } = owner;
  owner.requireCurrent();
  // A device that finished onboarding stays past it even when the account predates the synced flag.
  const onboarded =
    (await tx.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = 'onboarding_completed'"))
      ?.value === "true";
  await clearLocalSyncableData(tx);
  owner.requireCurrent();
  const studyLogKeysByCard = new Map<string, Set<string>>();
  await applyRemoteAccountRows(tx, remoteRows, studyLogKeysByCard);
  owner.requireCurrent();
  if (onboarded) await putUserSetting(tx, "onboarding_completed", "true");
  owner.requireCurrent();
  // Reviews from app versions before wird days were synced still count for their days.
  await reconcileHabitDaysFromLogs(tx, { now: new Date() });
  owner.requireCurrent();
  // The restored cards are as the restored plan left them.
  await markUnitAppliedFromPlan(tx, new Date());
  owner.requireCurrent();
  // ERR-06: weak spots that formed across devices get their cloze card from the restored errors,
  // and a card whose weak spot restored dismissals ended goes.
  const restoredErrors = remoteRows.recitation_errors.map((row) => ({
    location: { surah: row.surah, ayah: row.ayah ?? null, word: row.word ?? null },
    dismissed: row.deleted_at != null,
  }));
  await createWeakSpotCards(
    tx,
    restoredErrors.map((error) => error.location),
    new Date(),
  );
  await removeDismissedWeakSpotCards(
    tx,
    restoredErrors.filter((error) => error.dismissed).map((error) => error.location),
  );
  owner.requireCurrent();
  await markAccountRestoreComplete(tx, userId, true, snapshotStartedAt, owner);
  await clearRestorePause(tx, userId);
  owner.requireCurrent();
}

async function fetchRemoteAccountRows(userId: string, owner: SyncOwner): Promise<RemoteAccountRows> {
  const result = {} as Record<SyncTable, SyncRows[SyncTable][]>;
  // Fetch the first table before fanning out so an expired session, offline error or account
  // switch stops after one request instead of firing a burst of remote queries.
  const [firstTable, ...remainingTables] = REMOTE_RESTORE_TABLES;
  result[firstTable] = await fetchRemoteRows(firstTable, userId, owner);
  await runBounded(remainingTables, REMOTE_FETCH_CONCURRENCY, async (table) => {
    result[table] = await fetchRemoteRows(table, userId, owner);
  });
  return result as RemoteAccountRows;
}

async function fetchRemoteRows<K extends SyncTable>(
  tableName: K,
  userId: string,
  owner: SyncOwner,
): Promise<SyncRows[K][]> {
  const batchSize = 500;
  const rows: SyncRows[K][] = [];
  let offset = 0;
  while (true) {
    owner.requireCurrent();
    const { data, error } = await supabase
      .from(tableName)
      .select(SYNC_SELECT_COLUMNS[tableName])
      .eq("user_id", userId)
      .order("synced_at", { ascending: true })
      .range(offset, offset + batchSize - 1);
    owner.requireCurrent();
    if (error) throw error;
    const page = decodeSyncPage(tableName, data, userId);
    rows.push(...page);
    if (page.length < batchSize) break;
    offset += page.length;
  }
  return rows;
}

const ONBOARDING_SETTING = "onboarding_completed";

/**
 * Whether replacing local data with a nonempty account snapshot needs the owner's consent: any
 * replaced study row, any syncable setting, or any sync_queue row (the replacement clears the queue). Completed onboarding alone
 * does not count, because the restore keeps it. Derived/internal settings and qf_sync_queue alone
 * never prompt, though they are still replaced and still part of the exact fingerprint.
 */
async function requiresRestoreConsent(db: DatabaseExecutor): Promise<boolean> {
  const studyTables = REPLACED_LOCAL_TABLES.filter((t) => t.category);
  const existsExprs = [
    `EXISTS(SELECT 1 FROM sync_queue WHERE NOT (table_name = 'user_settings' AND row_id = '${ONBOARDING_SETTING}'))`,
    ...studyTables.map(({ table }) => `EXISTS(SELECT 1 FROM ${table})`),
  ];
  const [settings, anyRow] = await Promise.all([
    db.getAllAsync<{ key: string }>("SELECT key FROM user_settings"),
    db.getFirstAsync<{ found: number }>(`SELECT (${existsExprs.join(" OR ")}) AS found`),
  ]);
  return (
    Boolean(anyRow?.found) ||
    settings.some((row) => row.key !== ONBOARDING_SETTING && isSyncableUserSetting(row.key))
  );
}

/**
 * The tables an account restore replaces, in full, each with the key that orders its rows. This list
 * and isReplacedUserSetting are the one definition of replaced state: clearLocalSyncableData deletes
 * exactly this scope and the consent fingerprint reads exactly this scope.
 */
const REPLACED_LOCAL_TABLES: readonly Readonly<{ table: string; orderBy: string; category?: RestoreCategory }>[] = [
  { table: "study_cards", orderBy: "id", category: "studyCards" },
  { table: "study_log", orderBy: "id", category: "reviewHistory" },
  { table: "bookmarks", orderBy: "surah, ayah", category: "bookmarks" },
  { table: "highlights", orderBy: "id", category: "highlights" },
  { table: "private_notes", orderBy: "id", category: "notes" },
  { table: "reflection_journey_entries", orderBy: "level_id", category: "journey" },
  { table: "achievement_unlocks", orderBy: "achievement_id", category: "achievements" },
  { table: "user_word_meanings", orderBy: "surah, ayah, word_pos", category: "wordMeanings" },
  { table: "habit_days", orderBy: "local_date", category: "habitDays" },
  { table: "review_sessions", orderBy: "id", category: "reviewSessions" },
  { table: "recitation_errors", orderBy: "id", category: "recitationErrors" },
  { table: "sync_queue", orderBy: "id" },
  { table: "qf_sync_queue", orderBy: "id" },
];

/** Settings an account restore replaces: syncable, sync-internal and account-derived device keys. */
function isReplacedUserSetting(key: string): boolean {
  return isSyncableUserSetting(key) || isSyncInternalSetting(key) || isAccountDerivedDeviceSetting(key);
}

async function clearLocalSyncableData(db: DatabaseExecutor): Promise<void> {
  for (const { table } of REPLACED_LOCAL_TABLES) await db.runAsync(`DELETE FROM ${table}`);

  const settings = await db.getAllAsync<{ key: string }>("SELECT key FROM user_settings");
  const keysToDelete = settings.filter((row) => isReplacedUserSetting(row.key)).map((row) => row.key);
  for (let i = 0; i < keysToDelete.length; i += 500) {
    const batch = keysToDelete.slice(i, i + 500);
    const placeholders = batch.map(() => "?").join(", ");
    await db.runAsync(`DELETE FROM user_settings WHERE key IN (${placeholders})`, batch);
  }
}

type ReplacedLocalState = { fingerprint: string; summary: RestoreConsentSummary };

/** One stored value with its storage type, so 1, "1", null and an empty string all differ. */
function canonicalValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return ["n", Object.is(value, -0) ? "-0" : String(value)];
  if (typeof value === "string") return ["s", value];
  if (typeof value === "bigint") return ["i", value.toString()];
  if (typeof value === "boolean") return ["b", value ? 1 : 0];
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    return ["x", Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")];
  }
  return ["?", String(value)];
}

function canonicalRow(row: Record<string, unknown>): unknown[] {
  return Object.keys(row)
    .sort()
    .map((column) => [column, canonicalValue(row[column])]);
}

function isUnsentUserChange(row: Record<string, unknown>): boolean {
  return (
    (row.status === "pending" || row.status === "failed") &&
    !(row.table_name === "user_settings" && row.row_id === ONBOARDING_SETTING)
  );
}

/**
 * Read the whole replaced scope once: the exact canonical fingerprint (every column of every row, in
 * key order) and the counts the confirmation shows. The fingerprint holds private data; it stays in
 * memory and is never logged or returned to UI.
 */
async function readReplacedLocalState(db: DatabaseExecutor): Promise<ReplacedLocalState> {
  const parts: unknown[] = [];
  const categories: { key: RestoreCategory; count: number }[] = [];
  let pendingChanges = 0;
  for (const { table, orderBy, category } of REPLACED_LOCAL_TABLES) {
    const rows = await db.getAllAsync<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY ${orderBy}`);
    parts.push([table, rows.map(canonicalRow)]);
    if (category) {
      const live = rows.filter((row) => row.deleted_at == null).length;
      if (live > 0) categories.push({ key: category, count: live });
    }
    if (table === "sync_queue") pendingChanges = rows.filter(isUnsentUserChange).length;
  }
  const settings = (await db.getAllAsync<Record<string, unknown>>("SELECT * FROM user_settings ORDER BY key")).filter(
    (row) => isReplacedUserSetting(String(row.key)),
  );
  parts.push(["user_settings", settings.map(canonicalRow)]);
  const shownSettings = settings.filter(
    (row) => row.key !== ONBOARDING_SETTING && isSyncableUserSetting(String(row.key)) && row.deleted_at == null,
  ).length;
  if (shownSettings > 0) categories.push({ key: "settings", count: shownSettings });
  return { fingerprint: JSON.stringify(parts), summary: { categories, pendingChanges } };
}

/**
 * Device-only state built from the replaced account's data: today's hifz page list, the monthly
 * check, today's extras and pending reminder follow-ups. Rebuilt from the restored account.
 *
 * Halaqa encouragement rows from earlier builds (notif_group_pending and the per-account
 * device_halaqa_encouragements_acked:* keys) stay untouched. Nothing reads or writes them, and the
 * server rows they point to were dropped with Halaqa (migration 20261120120000), so they can never
 * show anything again. They are not built from the restored account, and removing them would need a
 * cleanup write on every device for rows that do nothing.
 */
const ACCOUNT_DERIVED_DEVICE_KEYS = new Set([
  "device_hifz_today_plan",
  "device_monthly_check",
  "device_wird_extras",
  "device_daily_study_extra",
  "device_meanings_offer",
  "device_meanings_first_reviews",
  // GR3 review: the widget's last resolver step (lib/widget/study-step.ts).
  "device_widget_study_step",
  "notif_remind_later",
  "notif_banner_dismissed",
]);

function isAccountDerivedDeviceSetting(key: string): boolean {
  return ACCOUNT_DERIVED_DEVICE_KEYS.has(key);
}

// ─── Restore pause and consent ─────────────────────────────────

const RESTORE_PAUSE_VERSION = 1;
const RESTORE_PAUSE_STATES: ReadonlySet<string> = new Set<RestorePauseState>(["pending_consent", "cancelled"]);
/** How long a prepared consent request stays valid. */
export const RESTORE_CONSENT_TTL_MS = 5 * 60_000;

/** Device-only and outside every syncable prefix, so the pause never uploads or restores. */
export function restorePauseKey(userId: string): string {
  return `device_sync_restore_pause_${userId}`;
}

function decodeRestorePause(value: string | null | undefined): RestorePauseState | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return null;
    const { version, state } = parsed as { version?: unknown; state?: unknown };
    if (version !== RESTORE_PAUSE_VERSION || typeof state !== "string" || !RESTORE_PAUSE_STATES.has(state)) return null;
    return state as RestorePauseState;
  } catch {
    return null;
  }
}

/** This account's stored pause on this device. A pause for another account never applies. */
export async function readRestorePause(db: DatabaseExecutor, userId: string): Promise<RestorePauseState | null> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    restorePauseKey(userId),
  ]);
  return decodeRestorePause(row?.value);
}

async function writeRestorePause(db: DatabaseExecutor, userId: string, state: RestorePauseState): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync(
    "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
    [restorePauseKey(userId), JSON.stringify({ version: RESTORE_PAUSE_VERSION, state, updated_at: now }), now],
  );
}

async function clearRestorePause(db: DatabaseExecutor, userId: string): Promise<void> {
  await db.runAsync("DELETE FROM user_settings WHERE key = ?", [restorePauseKey(userId)]);
}

type PreparedConsent = {
  token: string;
  owner: SyncOwner;
  remoteRows: RemoteAccountRows;
  remoteRowCount: number;
  snapshotStartedAt: string;
  fingerprint: string;
  expiresAt: number;
  consumed: boolean;
};

/** At most one request exists, in memory only. A new preparation, cancel or account change retires it. */
let preparedConsent: PreparedConsent | null = null;

function newConsentToken(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return (
    random ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
  );
}

/** Refresh an open confirmation without applying a snapshot or running ordinary sync. */
export async function refreshRestoreConsent(db: AppDatabase) {
  const owner = captureSyncOwner();
  if (!owner || !isSupabaseConfigured()) throw new Error("Restore account unavailable");
  const snapshotStartedAt = new Date().toISOString();
  const remoteRows = await fetchRemoteAccountRows(owner.userId, owner);
  owner.requireCurrent();
  // Another tab may have cancelled or finished the restore during the fetch.
  const captured: { pause: RestorePauseState | null; state?: ReplacedLocalState } = { pause: null };
  await db.withTransactionAsync(async (tx) => {
    captured.pause = await readRestorePause(tx, owner.userId);
    if (captured.pause === "pending_consent" && countRemoteRows(remoteRows) > 0) {
      captured.state = await readReplacedLocalState(tx);
    }
  });
  owner.requireCurrent();
  return {
    pause: captured.pause,
    request: captured.state ? createPreparedRequest(owner, remoteRows, snapshotStartedAt, captured.state) : null,
  };
}

async function prepareRestoreConsent(
  db: AppDatabase,
  owner: SyncOwner,
  remoteRows: RemoteAccountRows,
  snapshotStartedAt: string,
): Promise<RestoreConsentRequest> {
  preparedConsent = null;
  const captured: { state?: ReplacedLocalState } = {};
  // The pause is written first, then the fingerprint is read, in one short serialized transaction that
  // closes before any UI is shown.
  await db.withTransactionAsync(async (tx) => {
    owner.requireCurrent();
    await writeRestorePause(tx, owner.userId, "pending_consent");
    captured.state = await readReplacedLocalState(tx);
    owner.requireCurrent();
  });
  owner.requireCurrent();
  const state = captured.state;
  if (!state) throw new Error("Restore consent was not prepared");
  return createPreparedRequest(owner, remoteRows, snapshotStartedAt, state);
}

function createPreparedRequest(
  owner: SyncOwner,
  remoteRows: RemoteAccountRows,
  snapshotStartedAt: string,
  state: ReplacedLocalState,
): RestoreConsentRequest {
  const preparedAt = Date.now();
  const token = newConsentToken();
  preparedConsent = {
    token,
    owner,
    remoteRows,
    remoteRowCount: countRemoteRows(remoteRows),
    snapshotStartedAt,
    fingerprint: state.fingerprint,
    expiresAt: preparedAt + RESTORE_CONSENT_TTL_MS,
    consumed: false,
  };
  return {
    token,
    userId: owner.userId,
    accountEmail: useAuthStore.getState().user?.email ?? null,
    summary: state.summary,
    preparedAt,
    expiresAt: preparedAt + RESTORE_CONSENT_TTL_MS,
  };
}

function isOwnerCurrent(owner: SyncOwner): boolean {
  try {
    owner.requireCurrent();
    return true;
  } catch {
    return false;
  }
}

/**
 * Replace local data with the prepared account snapshot after the owner's explicit consent. Inside one
 * serialized transaction this rechecks the owner and token, recomputes the exact local fingerprint and
 * clears/applies only if it is unchanged. No network request runs inside it. On success the pause is
 * cleared with the restore markers and ordinary sync runs under the same owner.
 */
export async function acceptRestoreConsent(db: AppDatabase, token: string): Promise<SyncResult> {
  const invalid: SyncResult = { status: "restore_consent_invalid", ...NO_COUNTS };
  const prepared = preparedConsent;
  if (!isSupabaseConfigured() || !prepared || prepared.token !== token || prepared.consumed) return invalid;
  const current = captureSyncOwner();
  if (
    Date.now() >= prepared.expiresAt ||
    !current ||
    current.userId !== prepared.owner.userId ||
    !isOwnerCurrent(prepared.owner)
  ) {
    preparedConsent = null;
    return invalid;
  }
  const { owner } = prepared;
  let outcome = "stale" as "stale" | "replaced";
  try {
    await db.withTransactionAsync(async (tx) => {
      owner.requireCurrent();
      if (preparedConsent !== prepared || prepared.consumed || Date.now() >= prepared.expiresAt) {
        throw new Error("Restore consent is no longer valid");
      }
      const local = await readReplacedLocalState(tx);
      owner.requireCurrent();
      if (local.fingerprint !== prepared.fingerprint) return;
      prepared.consumed = true;
      await replaceLocalAccountData(tx, prepared.remoteRows, owner, prepared.snapshotStartedAt);
      outcome = "replaced";
    });
  } finally {
    // One use: replaced, stale, rolled back or thrown, this token never authorizes again.
    prepared.consumed = true;
    if (preparedConsent === prepared) preparedConsent = null;
  }
  owner.requireCurrent();
  if (outcome === "stale") return { status: "restore_consent_stale", ...NO_COUNTS };
  return runOrdinarySync(db, owner, {
    pulled: prepared.remoteRowCount,
    accountRestored: true,
    localDataReplaced: true,
    restoreCompleted: true,
  });
}

/**
 * Cancel sync: retire the in-memory request and store `cancelled` for the current account. Local rows,
 * both queues and the restore markers stay as they are. Only an explicit Resume sync runs again.
 */
export async function cancelRestoreConsent(db: AppDatabase): Promise<boolean> {
  preparedConsent = null;
  const owner = captureSyncOwner();
  if (!owner) return false;
  await writeRestorePause(db, owner.userId, "cancelled");
  return isOwnerCurrent(owner);
}

/** Forget any prepared request. Called on every account or session transition. */
export function clearRestoreConsentRequests(): void {
  preparedConsent = null;
}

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

async function applyRemoteAccountRows(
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

function applyKeyFilter<Q extends { eq: (col: string, value: any) => Q }>(
  query: Q,
  tableName: SyncTable,
  row: Record<string, any>,
): Q | null {
  if (tableName === "highlights") return row.sync_id ? query.eq("sync_id", row.sync_id) : query.eq("id", row.id);
  let next = query;
  for (const col of SYNC_TABLE_SPECS[tableName].keys) {
    if (col === "id" && !row.id) return null;
    next = next.eq(col, row[col]);
  }
  return next;
}

function applyRowIdFilter<Q extends { eq: (col: string, value: any) => Q }>(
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

async function pushUpsert(tableName: SyncTable, data: Record<string, any>, userId: string): Promise<void> {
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

async function pushStudyLog(row: Record<string, any>, userId: string): Promise<void> {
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

function normalizeRemoteRow(tableName: SyncTable, row: Record<string, any>): Record<string, any> {
  if (tableName === "highlights") {
    if (!row.sync_id && row.surah && row.ayah && row.color) row.sync_id = highlightSyncId(row as any);
    if (row.sync_id) delete row.id;
    // Legacy local highlights can carry an empty updated_at. The server column is TIMESTAMPTZ and the
    // freshness check needs a real instant, so use the row's own deletion or creation time.
    if (row.updated_at === "") row.updated_at = row.deleted_at || row.created_at;
  }
  if (SYNC_TABLE_SPECS[tableName].softDelete) row.deleted_at = row.deleted_at ?? null;
  return row;
}

function rowTimestamp(row: Record<string, any>, tableName: SyncTable): string | null {
  if (tableName === "achievement_unlocks") return row.unlocked_at ?? row.synced_at ?? null;
  return row.updated_at ?? row.created_at ?? row.synced_at ?? null;
}

async function remoteIsNewer(tableName: SyncTable, row: Record<string, any>, userId: string): Promise<boolean> {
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
    return !reviewedLater(row.last_review ?? null, remote.lastReview);
  }
  const remoteTimestamp = decodeSyncFreshness(tableName, data, userId);
  return Boolean(remoteTimestamp && compareSyncTimestamps(remoteTimestamp, localTimestamp) > 0);
}

function tombstonePayload(
  tableName: SyncTable,
  rowId: string,
  deletedAt: string,
  data: Record<string, any>,
): Record<string, any> | null {
  const stamped = { updated_at: data.updated_at ?? deletedAt, deleted_at: deletedAt };
  if (tableName === "user_settings") return { key: data.key ?? rowId, value: data.value ?? "", ...stamped };
  if (tableName === "user_word_meanings" && data.surah && data.ayah && data.word_pos) return { ...data, ...stamped };
  if (tableName === "study_cards" && data.deck_id) return { ...data, ...stamped };
  if (tableName === "highlights" && (data.sync_id || data.surah)) {
    return { ...data, sync_id: data.sync_id ?? highlightSyncId(data as any), ...stamped };
  }
  return null;
}

async function pushDelete(
  tableName: SyncTable,
  rowId: string,
  userId: string,
  queuedAt: string,
  data: Record<string, any> = {},
): Promise<void> {
  // A legacy entry without deleted_at was deleted no later than it was queued. Stamping the push time
  // instead would let a stale delete beat a newer edit from another device.
  const deletedAt = data.deleted_at ?? queuedAt;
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
  if (data.deleted_at) {
    if (tableName === "highlights") {
      query = query.or(`updated_at.is.null,updated_at.lte."${data.deleted_at}"`);
    } else {
      query = query.lte(tableName === "achievement_unlocks" ? "unlocked_at" : "updated_at", data.deleted_at);
    }
  }

  const { error } = await query;
  if (error) throw error;
}

// ─── Pull helpers (remote → local SQLite) ──────────────────────

const PULL_BATCH_SIZE = 500;

type FirstPageOutcome<K extends SyncTable> =
  | { ok: true; page: SyncRows[K][] }
  | { ok: false; error: unknown };

type PullPrefetcher = {
  take: <K extends SyncTable>(tableName: K) => Promise<FirstPageOutcome<K>> | null;
  abort: () => void;
  settled: Promise<void>;
};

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
  const resolvers = new Map<SyncTable, (outcome: FirstPageOutcome<any>) => void>();
  const outcomes = new Map<SyncTable, Promise<FirstPageOutcome<any>>>();
  for (const item of plan) {
    outcomes.set(
      item.table,
      new Promise<FirstPageOutcome<any>>((resolve) => {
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
 *
 * A deletion is one of the other columns: a card deleted on a device behind on reviews is deleted
 * here with this device's later schedule, which is what comes back if the card is restored (a cloze
 * card whose word is still weak here, lib/hifz/weak-spots.ts). A partial tombstone's omitted fields
 * keep this device's values.
 *
 * The merge is not queued for upload: the server already holds the pulled version and merges this
 * device's pending upload the same way.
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

/**
 * A card from the account, restored or pulled, merged with this device's copy (mergeStudyCard). A
 * card of a retired similar-verse slot (lib/database/mutashabihat-rows.ts) that arrives live, made on
 * the old rows before this device refreshed or by a device still on them, is deleted in the same
 * transaction with its upload queued. A pull never makes a deleted card live again, so it stays
 * deleted here.
 */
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
  // The cached page tier travels with live cards, so a restored device knows its long-term pages.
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

  // A review from an app version before local dates were recorded takes this device's date for its
  // instant, as the old streak did.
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

type ErrorLocationRow = { surah: number; ayah: number | null; word: number | null };

/** Whether `remote` is a later review than `local`; a review beats none. */
function reviewedLater(remote: string | null, local: string | null): boolean {
  if (!remote) return false;
  if (!local) return true;
  return compareSyncTimestamps(remote, local) > 0;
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
  // An empty updated_at is only a deletion contract. A live row falls back to its creation time so the
  // freshness check still applies and no empty timestamp is stored.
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

function safeJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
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
  const backfillKey = `sync_initial_backfill_${userId}_${INITIAL_BACKFILL_VERSION}`;
  const settingsBackfillKey = userSettingsBackfillKey(userId);
  await runOnceBackfill(database, backfillKey, async (db) => {
    await enqueueSyncableSettings(db);
    const [cards, logs, bookmarks, highlights, privateNotes, journeyEntries, achievements, userWordMeanings] =
      await Promise.all([
        db.getAllAsync<Record<string, any>>("SELECT * FROM study_cards"),
        db.getAllAsync<Record<string, any>>(
          `SELECT card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
                session_id, duration_ms, support_level, proposed_rating, grader, local_date, tz, error_count, makeup_for
         FROM study_log`,
        ),
        db.getAllAsync<Record<string, any>>("SELECT * FROM bookmarks"),
        db.getAllAsync<Record<string, any>>("SELECT * FROM highlights"),
        db.getAllAsync<Record<string, any>>("SELECT * FROM private_notes"),
        db.getAllAsync<Record<string, any>>("SELECT * FROM reflection_journey_entries"),
        db.getAllAsync<Record<string, any>>(
          "SELECT achievement_id, unlocked_at, public_payload FROM achievement_unlocks",
        ),
        db.getAllAsync<Record<string, any>>(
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
      const syncId = row.sync_id ?? highlightSyncId(row as any);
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

const PULL_EPOCH = "1970-01-01T00:00:00Z";
const habitPullKey = (userId: string) => `sync_habit_pull_${userId}_${HABIT_BACKFILL_VERSION}`;
const habitBackfillKey = (userId: string) => `sync_habit_backfill_${userId}_${HABIT_BACKFILL_VERSION}`;
const userSettingsBackfillKey = (userId: string) =>
  `sync_user_settings_backfill_${userId}_${USER_SETTINGS_BACKFILL_VERSION}`;

async function markBackfillComplete(db: DatabaseExecutor, key: string, now = new Date().toISOString()): Promise<void> {
  await db.runAsync(
    "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, 'true', ?, NULL)",
    [key, now],
  );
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
      db.getAllAsync<Record<string, any>>("SELECT * FROM review_sessions"),
      db.getAllAsync<Record<string, any>>("SELECT * FROM recitation_errors"),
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

async function isBackfillComplete(db: DatabaseExecutor, key: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [key]);
  return row?.value === "true";
}

async function enqueueSyncableUserSettingsForSync(database: AppDatabase, userId: string): Promise<void> {
  await runOnceBackfill(database, userSettingsBackfillKey(userId), enqueueSyncableSettings);
}
