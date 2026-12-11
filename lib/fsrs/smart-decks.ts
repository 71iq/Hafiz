import type { SQLiteBindValue } from "expo-sqlite";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { enqueueSync, enqueueSyncBatch } from "@/lib/database/sync-queue";
import { HIFZ_NEW_LINES_DECK_ID, HIFZ_PAGES_DECK_ID } from "@/lib/hifz/units";
import { removeUserSetting } from "@/lib/database/user-settings";
import { createEmptyCard } from "./scheduler";
import { reviewDueCutoff } from "./review-transition";
import { stampsOverDeletedCards } from "./card-stamps";
import { readMemorizedAyahs } from "@/lib/hifz/memorized-ayahs";
import { resolveRecallCardIds } from "./matching-recalls";
import { similarCardId } from "./similar-card-id";
import { isExcludedSimilarCard } from "./similar-card-exclusions";
import { splitQuranWords, tailHiddenWordCount } from "./similar-card-text";
import {
  ALL_NEW_CARD_SORT_ORDERS,
  ALL_NEW_REVIEW_ORDERS,
  ALL_REVIEW_SORT_ORDERS,
  DEFAULT_DECK_NEW_CARD_LIMIT,
  DEFAULT_NEW_CARD_SORT_ORDER,
  DEFAULT_NEW_REVIEW_ORDER,
  DEFAULT_REVIEW_SORT_ORDER,
  type NewCardSortOrder,
  type NewReviewOrder,
  type ReviewSortOrder,
  type SurahAyahRange,
  type StudyCardRow,
} from "./types";
import {
  buildFilterClause,
  chunks,
  filterStudyRowsByDefaultDeckFilter,
  isSmartDeckId,
  normalizeSmartDeckFilter,
  putAllDecksFilter,
  putSmartDeckFilter,
  readDefaultDeckFilter,
  readJuzRanges,
  readSmartDeckFilter,
  readSmartDeckFilters,
  SMART_DECK_ID_LIST,
  SMART_DECK_IDS,
  writeAllDecksFilter,
  type BuiltInDeckFilter,
  type SmartDeckId,
} from "./smart-deck-filters";
import {
  getSmartCardContent,
  loadSmartCardContentBatch,
  type SmartCardContent,
  type SmartCardKind,
  type SmartDeckRef,
} from "./smart-card-content";

export {
  filterStudyRowsByDefaultDeckFilter,
  getSmartCardContent,
  isSmartDeckId,
  loadSmartCardContentBatch,
  putAllDecksFilter,
  putSmartDeckFilter,
  readDefaultDeckFilter,
  readSmartDeckFilter,
  readSmartDeckFilters,
  SMART_DECK_IDS,
  writeAllDecksFilter,
  type BuiltInDeckFilter,
  type SmartCardContent,
  type SmartCardKind,
  type SmartDeckId,
  type SmartDeckRef,
};

export type SmartDeckStats = {
  total: number;
  due: number;
  newCount: number;
};

/**
 * A deck's queue for the rest of today, split the way the Home deck row shows it. `due` is learning
 * plus review. `heldBack` counts due learning and review cards the daily limit keeps for a later day.
 */
export type DeckTodayStats = SmartDeckStats & {
  learningCount: number;
  reviewCount: number;
  heldBack: number;
};

/** Today's split of a deck's queue, and the due cards (new ones aside) the daily limit holds back. */
export function splitTodayQueue(
  total: number,
  queuedRows: readonly StudyCardRow[],
  dueRows: readonly StudyCardRow[],
): DeckTodayStats {
  // ts-fsrs State: 0 new, 1 learning, 2 review, 3 relearning.
  const learningCount = queuedRows.filter((row) => row.state === 1 || row.state === 3).length;
  const reviewCount = queuedRows.filter((row) => row.state === 2).length;
  const due = learningCount + reviewCount;
  return {
    total,
    due,
    newCount: queuedRows.filter((row) => row.state === 0).length,
    learningCount,
    reviewCount,
    heldBack: Math.max(0, dueRows.filter((row) => row.state !== 0).length - due),
  };
}

export type DueCardsForReviewOptions =
  | number
  | {
      limit?: number;
      newCardsLimit?: number;
      newReviewOrder?: NewReviewOrder;
      reviewSortOrder?: ReviewSortOrder;
      newCardSortOrder?: NewCardSortOrder;
      dueUntil?: string;
    };

const LEGACY_MUTASHABIHAT_DECK_ID = "mutashabihat";
const MEANINGS_DECK_ID = "meanings";
const SQLITE_PARAM_BATCH = 800;
const INSERT_BATCH = 500;
export const ACTIVE_CARD_SQL = "deleted_at IS NULL";
export const REVIEWABLE_CARD_SQL = `${ACTIVE_CARD_SQL} AND suspended_at IS NULL AND (buried_until IS NULL OR buried_until <= ?)`;
const retentionMigrationPromises = new WeakMap<AppDatabase, Promise<number>>();

// Static bundled Quran content caches keyed per database instance. Populated ONLY when a query
// observes the complete bundled Quran corpus (never on small synthetic test databases), so test
// fixtures that insert rows dynamically are never served stale results.
type StaticRefEntry = { id: string; surah: number; ayah: number };
type StaticSimilarRef = { group_id: string; group_order: number; sort_order: number; surah: number; ayah: number };
const staticRetentionCache = new WeakMap<object, readonly StaticRefEntry[]>();
const staticQiraatCache = new WeakMap<object, readonly StaticRefEntry[]>();
const staticAsbabCache = new WeakMap<object, readonly StaticRefEntry[]>();
const staticTailsCache = new WeakMap<object, readonly StaticRefEntry[]>();
const staticMutashabihatRefsCache = new WeakMap<object, readonly StaticSimilarRef[]>();
const FULL_QURAN_AYAH_COUNT = 6236;
const MIN_BUNDLED_STATIC_ROWS = 500;

function matchesStaticFilter(
  surah: number,
  ayah: number,
  filter: BuiltInDeckFilter,
  surahSet: Set<number> | null,
  rangeBySurah: Map<number, SurahAyahRange> | null,
  juzRangesBySurah: Map<number, Array<{ ayah_start: number; ayah_end: number }>> | null,
): boolean {
  if (filter.type === "all") return true;
  if (filter.type === "surah") {
    if (!surahSet!.has(surah)) return false;
    const range = rangeBySurah?.get(surah);
    return !range || (ayah >= range.ayahStart && ayah <= range.ayahEnd);
  }
  const list = juzRangesBySurah?.get(surah);
  if (!list) return false;
  for (let i = 0; i < list.length; i++) {
    if (ayah >= list[i].ayah_start && ayah <= list[i].ayah_end) return true;
  }
  return false;
}

async function filterStaticEntries(
  db: DatabaseExecutor,
  entries: readonly StaticRefEntry[],
  filter: BuiltInDeckFilter,
): Promise<string[]> {
  const normalized = normalizeSmartDeckFilter(filter);
  if (normalized.type === "all") return entries.map((e) => e.id);
  let surahSet: Set<number> | null = null;
  let rangeBySurah: Map<number, SurahAyahRange> | null = null;
  let juzRangesBySurah: Map<number, Array<{ ayah_start: number; ayah_end: number }>> | null = null;
  if (normalized.type === "surah") {
    surahSet = new Set(normalized.surahs);
    if (normalized.ranges && normalized.ranges.length > 0) {
      rangeBySurah = new Map(normalized.ranges.map((r) => [r.surah, r]));
    }
  } else {
    const ranges = await readJuzRanges(db, normalized.juzNumbers);
    juzRangesBySurah = new Map();
    for (const r of ranges) {
      let list = juzRangesBySurah.get(r.surah);
      if (!list) {
        list = [];
        juzRangesBySurah.set(r.surah, list);
      }
      list.push(r);
    }
  }
  const out: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (matchesStaticFilter(e.surah, e.ayah, normalized, surahSet, rangeBySurah, juzRangesBySurah)) {
      out.push(e.id);
    }
  }
  return out;
}

function isReviewableCard(row: StudyCardRow, nowIso: string): boolean {
  return !row.deleted_at && !row.suspended_at && (!row.buried_until || row.buried_until <= nowIso);
}

export function studyCardToSyncData(row: StudyCardRow): Record<string, unknown> {
  return {
    id: row.id,
    deck_id: row.deck_id,
    due: row.due,
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    last_review: row.last_review,
    suspended_at: row.suspended_at,
    buried_until: row.buried_until,
    marked_at: row.marked_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at ?? null,
    // Only page cards carry a tier; leaving the keys out keeps other cards' uploads unchanged.
    ...(row.tier ? { tier: row.tier, tier_changed_at: row.tier_changed_at ?? null } : {}),
  };
}

export function buildEmptyStudyCardRow(
  id: string,
  deckId: string,
  nowIso: string,
  emptyCard = createEmptyCard(),
  dueIso = emptyCard.due.toISOString(),
  updatedAt = nowIso,
): StudyCardRow {
  return {
    id,
    deck_id: deckId,
    due: dueIso,
    stability: emptyCard.stability,
    difficulty: emptyCard.difficulty,
    elapsed_days: emptyCard.elapsed_days,
    scheduled_days: emptyCard.scheduled_days,
    learning_steps: emptyCard.learning_steps,
    reps: emptyCard.reps,
    lapses: emptyCard.lapses,
    state: emptyCard.state,
    last_review: null,
    suspended_at: null,
    buried_until: null,
    marked_at: null,
    created_at: nowIso,
    updated_at: updatedAt,
    deleted_at: null,
  };
}

export const STUDY_CARD_COLUMNS =
  "id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, suspended_at, buried_until, marked_at, created_at, updated_at, deleted_at";

export const STUDY_CARD_CONFLICT_REVIVE_SQL = `ON CONFLICT(id) DO UPDATE SET
  deck_id = excluded.deck_id, due = excluded.due, stability = excluded.stability, difficulty = excluded.difficulty,
  elapsed_days = excluded.elapsed_days, scheduled_days = excluded.scheduled_days, learning_steps = excluded.learning_steps,
  reps = excluded.reps, lapses = excluded.lapses, state = excluded.state, last_review = excluded.last_review,
  suspended_at = excluded.suspended_at, buried_until = excluded.buried_until, marked_at = excluded.marked_at,
  created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = NULL
 WHERE study_cards.deleted_at IS NOT NULL`;

export function studyCardRowParams(row: StudyCardRow): SQLiteBindValue[] {
  return [
    row.id,
    row.deck_id,
    row.due,
    row.stability,
    row.difficulty,
    row.elapsed_days,
    row.scheduled_days,
    row.learning_steps,
    row.reps,
    row.lapses,
    row.state,
    row.last_review,
    row.suspended_at,
    row.buried_until,
    row.marked_at,
    row.created_at,
    row.updated_at,
    row.deleted_at ?? null,
  ];
}

function parseAyahCardId(id: string): { surah: number; ayah: number } | null {
  const [surahRaw, ayahRaw, extra] = id.split(":");
  if (extra !== undefined) return null;
  const surah = parseInt(surahRaw, 10);
  const ayah = parseInt(ayahRaw, 10);
  return Number.isFinite(surah) && Number.isFinite(ayah) ? { surah, ayah } : null;
}

function parseLegacyMutashabihatCardId(id: string): string | null {
  const [prefix, surahRaw, ayahRaw, extra] = id.split(":");
  if (prefix !== LEGACY_MUTASHABIHAT_DECK_ID || extra !== undefined) return null;
  const surah = parseInt(surahRaw, 10);
  const ayah = parseInt(ayahRaw, 10);
  return Number.isFinite(surah) && Number.isFinite(ayah) ? `${surah}:${ayah}` : null;
}

export async function migrateLegacyRetentionDecks(db: AppDatabase): Promise<number> {
  const running = retentionMigrationPromises.get(db);
  if (running) return running;
  const promise = runLegacyRetentionDeckMigration(db).finally(() => {
    retentionMigrationPromises.delete(db);
  });
  retentionMigrationPromises.set(db, promise);
  return promise;
}

/**
 * Move legacy retention cards into the smart deck and drop legacy deck settings. Every local change
 * and its queued upload commit in one transaction, so a queue failure leaves the legacy rows for retry.
 */
async function runLegacyRetentionDeckMigration(database: AppDatabase): Promise<number> {
  // Fast read-only probe before opening a write transaction: SELECT DISTINCT deck_id uses a loose
  // index scan over idx_study_cards_deck (a handful of hops instead of scanning every row).
  const check = await database.getFirstAsync<{ needed: number }>(
    `SELECT (
       EXISTS(
         SELECT 1 FROM (SELECT DISTINCT deck_id FROM study_cards)
          WHERE deck_id NOT IN (${SMART_DECK_ID_LIST.map(() => "?").join(",")}, ?, ?, ?)
       )
       OR EXISTS(
         SELECT 1 FROM user_settings
          WHERE key LIKE 'deck_%' AND key != 'deck_meanings'
       )
     ) AS needed`,
    [...SMART_DECK_ID_LIST, MEANINGS_DECK_ID, HIFZ_PAGES_DECK_ID, HIFZ_NEW_LINES_DECK_ID],
  );
  if (!check?.needed) return 0;

  let migrated = 0;
  await database.withTransactionAsync(async (tx) => {
    migrated = await migrateLegacyRetentionRows(tx);
  });
  return migrated;
}

async function migrateLegacyRetentionRows(db: DatabaseExecutor): Promise<number> {
  const now = new Date().toISOString();
  let migrated = 0;
  const syncOps: Array<{
    operation: "UPDATE" | "DELETE";
    rowId: string;
    data: Record<string, unknown>;
  }> = [];

  const rows = await db.getAllAsync<StudyCardRow>(
    `SELECT * FROM study_cards
      WHERE deleted_at IS NULL
        AND deck_id NOT IN (${SMART_DECK_ID_LIST.map(() => "?").join(",")})
        AND deck_id != ?
        AND id NOT LIKE 'word:%'`,
    [...SMART_DECK_ID_LIST, MEANINGS_DECK_ID],
  );

  for (const row of rows) {
    const legacyAyahId = parseLegacyMutashabihatCardId(row.id);
    if (legacyAyahId) {
      const existing = await db.getFirstAsync<StudyCardRow>(
        "SELECT * FROM study_cards WHERE id = ? AND deleted_at IS NULL",
        [legacyAyahId],
      );
      await db.runAsync("UPDATE study_log SET card_id = ? WHERE card_id = ?", [legacyAyahId, row.id]);
      if (existing?.id) {
        const markedAt = existing.marked_at ?? row.marked_at ?? now;
        await db.runAsync("UPDATE study_cards SET marked_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL", [
          markedAt,
          now,
          legacyAyahId,
        ]);
        syncOps.push({
          operation: "UPDATE",
          rowId: legacyAyahId,
          data: studyCardToSyncData({
            ...existing,
            marked_at: markedAt,
            updated_at: now,
          }),
        });
        await db.runAsync("UPDATE study_cards SET updated_at = ?, deleted_at = ? WHERE id = ? AND deleted_at IS NULL", [
          now,
          now,
          row.id,
        ]);
        syncOps.push({
          operation: "DELETE",
          rowId: row.id,
          data: {
            ...studyCardToSyncData(row),
            updated_at: now,
            deleted_at: now,
          },
        });
      } else {
        const markedAt = row.marked_at ?? now;
        await db.runAsync(
          "UPDATE study_cards SET id = ?, deck_id = ?, marked_at = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NULL",
          [legacyAyahId, SMART_DECK_IDS.retention, markedAt, now, row.id],
        );
        syncOps.push({
          operation: "UPDATE",
          rowId: legacyAyahId,
          data: studyCardToSyncData({
            ...row,
            id: legacyAyahId,
            deck_id: SMART_DECK_IDS.retention,
            marked_at: markedAt,
            updated_at: now,
            deleted_at: null,
          }),
        });
      }
      migrated++;
      continue;
    }

    if (!parseAyahCardId(row.id)) continue;
    if (row.deck_id === SMART_DECK_IDS.retention) continue;
    const markedAt = row.marked_at ?? now;
    await db.runAsync(
      "UPDATE study_cards SET deck_id = ?, marked_at = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NULL",
      [SMART_DECK_IDS.retention, markedAt, now, row.id],
    );
    syncOps.push({
      operation: "UPDATE",
      rowId: row.id,
      data: studyCardToSyncData({
        ...row,
        deck_id: SMART_DECK_IDS.retention,
        marked_at: markedAt,
        updated_at: now,
        deleted_at: null,
      }),
    });
    migrated++;
  }

  if (typeof enqueueSyncBatch === "function") {
    await enqueueSyncBatch(
      db,
      syncOps.map((op) => ({ tableName: "study_cards", operation: op.operation, rowId: op.rowId, data: op.data })),
    );
  } else {
    for (const op of syncOps) {
      await enqueueSync(db, "study_cards", op.operation, op.rowId, op.data);
    }
  }

  const deckSettings = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM user_settings WHERE key LIKE 'deck_%'",
  );
  for (const setting of deckSettings) {
    let deckId = setting.key.startsWith("deck_") ? setting.key.slice("deck_".length) : "";
    try {
      const deck = JSON.parse(setting.value);
      deckId = typeof deck?.id === "string" ? deck.id : deckId;
      if (deck?.id === MEANINGS_DECK_ID) continue;
    } catch {}
    await removeUserSetting(db, setting.key);
    if (deckId && deckId !== MEANINGS_DECK_ID) {
      await removeUserSetting(db, `review_settings_${deckId}`);
    }
  }

  return migrated;
}

export async function getSmartDeckCandidateCardIds(
  db: DatabaseExecutor,
  deckId: SmartDeckId,
  filter?: BuiltInDeckFilter,
  preloadedMemorizedPages?: Set<number>,
): Promise<string[]> {
  const activeFilter = filter ?? (await readSmartDeckFilter(db, deckId));
  const normalizedFilter = normalizeSmartDeckFilter(activeFilter);

  if (deckId === SMART_DECK_IDS.retention) {
    const cached = staticRetentionCache.get(db);
    if (cached) return filterStaticEntries(db, cached, normalizedFilter);
    const params: SQLiteBindValue[] = [];
    const clause = buildFilterClause("q", normalizedFilter, params);
    const rows = await db.getAllAsync<{ surah: number; ayah: number }>(
      `SELECT q.surah, q.ayah
         FROM quran_text q
        ${clause ? `WHERE ${clause}` : ""}
        ORDER BY q.surah, q.ayah`,
      params,
    );
    if (normalizedFilter.type === "all" && rows.length === FULL_QURAN_AYAH_COUNT) {
      const entries = rows.map((row) => ({ id: `${row.surah}:${row.ayah}`, surah: row.surah, ayah: row.ayah }));
      staticRetentionCache.set(db, entries);
      return entries.map((e) => e.id);
    }
    return rows.map((row) => `${row.surah}:${row.ayah}`);
  }
  if (deckId === SMART_DECK_IDS.reasonsOfRevelation) {
    const cached = staticAsbabCache.get(db);
    if (cached) return filterStaticEntries(db, cached, normalizedFilter);
    const params: SQLiteBindValue[] = [];
    const clause = buildFilterClause("an", normalizedFilter, params);
    const rows = await db.getAllAsync<{ surah: number; ayah: number }>(
      `SELECT an.surah, an.ayah
         FROM asbab_al_nuzul an
        WHERE TRIM(COALESCE(an.occasions_json, '')) != ''
          ${clause ? `AND ${clause}` : ""}
        ORDER BY an.surah, an.ayah`,
      params,
    );
    if (normalizedFilter.type === "all" && rows.length >= MIN_BUNDLED_STATIC_ROWS) {
      const entries = rows.map((row) => ({ id: `asbab:${row.surah}:${row.ayah}`, surah: row.surah, ayah: row.ayah }));
      staticAsbabCache.set(db, entries);
      return entries.map((e) => e.id);
    }
    return rows.map((row) => `asbab:${row.surah}:${row.ayah}`);
  }
  if (deckId === SMART_DECK_IDS.qiraat) {
    const cached = staticQiraatCache.get(db);
    if (cached) return filterStaticEntries(db, cached, normalizedFilter);
    const params: SQLiteBindValue[] = [];
    const clause = buildFilterClause("qe", normalizedFilter, params);
    const rows = await db.getAllAsync<{ surah: number; ayah: number }>(
      `SELECT qe.surah, qe.ayah
         FROM qiraat_encyclopedia qe
        WHERE TRIM(COALESCE(qe.text, '')) != ''
          ${clause ? `AND ${clause}` : ""}
        ORDER BY qe.surah, qe.ayah`,
      params,
    );
    if (normalizedFilter.type === "all" && rows.length >= MIN_BUNDLED_STATIC_ROWS) {
      const entries = rows.map((row) => ({ id: `qiraat:${row.surah}:${row.ayah}`, surah: row.surah, ayah: row.ayah }));
      staticQiraatCache.set(db, entries);
      return entries.map((e) => e.id);
    }
    return rows.map((row) => `qiraat:${row.surah}:${row.ayah}`);
  }

  if (deckId === SMART_DECK_IDS.mutashabihat) {
    const known = await readMemorizedAyahs(db, preloadedMemorizedPages);
    if (known?.size === 0) return [];
    let staticRefs = staticMutashabihatRefsCache.get(db);
    if (!staticRefs) {
      const allSimilar = await db.getAllAsync<StaticSimilarRef>(
        `SELECT r.group_id, g.sort_order AS group_order, r.sort_order, r.surah, r.ayah
           FROM mutashabihat_refs r JOIN mutashabihat_groups g ON g.id = r.group_id
          WHERE g.kind = 'similar'
          ORDER BY g.sort_order, r.sort_order`,
      );
      if (allSimilar.length >= MIN_BUNDLED_STATIC_ROWS) {
        staticMutashabihatRefsCache.set(db, allSimilar);
      }
      staticRefs = allSimilar;
    }
    // Count distinct memorized ayahs per group (a memorized partner can lie outside the deck filter).
    const groupAyahs = new Map<string, Set<string>>();
    const memorizedRows: StaticSimilarRef[] = [];
    for (let i = 0; i < staticRefs.length; i++) {
      const r = staticRefs[i];
      const key = `${r.surah}:${r.ayah}`;
      if (known && !known.has(key)) continue;
      memorizedRows.push(r);
      let set = groupAyahs.get(r.group_id);
      if (!set) {
        set = new Set();
        groupAyahs.set(r.group_id, set);
      }
      set.add(key);
    }
    const qualifiedEntries: StaticRefEntry[] = [];
    for (let i = 0; i < memorizedRows.length; i++) {
      const r = memorizedRows[i];
      if ((groupAyahs.get(r.group_id)?.size ?? 0) < 2) continue;
      const id = similarCardId("similar", r.group_id, r.sort_order);
      if (!isExcludedSimilarCard(id)) {
        qualifiedEntries.push({ id, surah: r.surah, ayah: r.ayah });
      }
    }
    const eligible = await filterStaticEntries(db, qualifiedEntries, normalizedFilter);
    return resolveRecallCardIds(db, eligible);
  }

  const cachedTails = staticTailsCache.get(db);
  if (cachedTails) return filterStaticEntries(db, cachedTails, normalizedFilter);

  const params: (string | number)[] = [];
  const clause = buildFilterClause("r", normalizedFilter, params);
  const rows = await db.getAllAsync<{
    id: string;
    ref_sort_order: number;
    surah: number;
    ayah: number;
    cue: string;
    tail_5: string | null;
    text_clean: string;
    text_uthmani: string;
  }>(
    `SELECT g.id, r.sort_order AS ref_sort_order, r.surah, r.ayah,
            g.cue, r.tail_5, qt.text_clean, qt.text_uthmani
       FROM mutashabihat_groups g
       JOIN mutashabihat_refs r ON r.group_id = g.id
       JOIN quran_text qt ON qt.surah = r.surah AND qt.ayah = r.ayah
      WHERE g.kind = 'tail'
        ${clause ? `AND ${clause}` : ""}
      ORDER BY g.sort_order, r.sort_order`,
    params,
  );
  // A tail card whose cue covers the whole ayah has no front to show.
  const entries = rows
    .filter(
      (row) => splitQuranWords(row.text_uthmani).length > tailHiddenWordCount(row.cue, row.tail_5, row.text_clean),
    )
    .map((row) => ({ id: `similar-tail:${row.id}:${row.ref_sort_order}`, surah: row.surah, ayah: row.ayah }));
  if (normalizedFilter.type === "all" && rows.length >= MIN_BUNDLED_STATIC_ROWS) {
    staticTailsCache.set(db, entries);
  }
  return entries.map((e) => e.id);
}

export async function getAllMatchingSmartCardIdSet(
  db: DatabaseExecutor,
  deckIds: readonly SmartDeckId[] = SMART_DECK_ID_LIST,
): Promise<Set<string>> {
  if (deckIds.length === 0) return new Set();
  const filters = await readSmartDeckFilters(db, deckIds);
  const ids = await Promise.all(deckIds.map((deckId) => getSmartDeckCandidateCardIds(db, deckId, filters.get(deckId))));
  return new Set(ids.flat());
}

export function normalizeEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && allowed.includes(value as T) ? (value as T) : fallback;
}

type NormalizedDueOptions = {
  limit: number;
  newCardsLimit: number;
  newReviewOrder: NewReviewOrder;
  reviewSortOrder: ReviewSortOrder;
  newCardSortOrder: NewCardSortOrder;
  dueUntil?: string;
};

function normalizeDueOptions(options?: DueCardsForReviewOptions): NormalizedDueOptions {
  if (typeof options === "number") {
    return {
      limit: options,
      newCardsLimit: DEFAULT_DECK_NEW_CARD_LIMIT,
      newReviewOrder: DEFAULT_NEW_REVIEW_ORDER,
      reviewSortOrder: DEFAULT_REVIEW_SORT_ORDER,
      newCardSortOrder: DEFAULT_NEW_CARD_SORT_ORDER,
    };
  }
  return {
    limit: options?.limit ?? 0,
    newCardsLimit:
      typeof options?.newCardsLimit === "number" && Number.isFinite(options.newCardsLimit)
        ? Math.max(0, options.newCardsLimit)
        : DEFAULT_DECK_NEW_CARD_LIMIT,
    newReviewOrder: normalizeEnum(options?.newReviewOrder, ALL_NEW_REVIEW_ORDERS, DEFAULT_NEW_REVIEW_ORDER),
    reviewSortOrder: normalizeEnum(options?.reviewSortOrder, ALL_REVIEW_SORT_ORDERS, DEFAULT_REVIEW_SORT_ORDER),
    newCardSortOrder: normalizeEnum(options?.newCardSortOrder, ALL_NEW_CARD_SORT_ORDERS, DEFAULT_NEW_CARD_SORT_ORDER),
    dueUntil: typeof options?.dueUntil === "string" ? options.dueUntil : undefined,
  };
}

function shuffleRows(rows: StudyCardRow[]): StudyCardRow[] {
  const next = [...rows];
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortReviewRows(rows: StudyCardRow[], sortOrder: ReviewSortOrder): StudyCardRow[] {
  if (sortOrder === "random") return shuffleRows(rows);
  return [...rows].sort((a, b) => {
    if (sortOrder === "oldest") return compareIso(a.last_review ?? a.created_at, b.last_review ?? b.created_at);
    if (sortOrder === "newest") return compareIso(b.last_review ?? b.created_at, a.last_review ?? a.created_at);
    return compareIso(a.due, b.due);
  });
}

function sortNewRows(rows: StudyCardRow[], sortOrder: NewCardSortOrder): StudyCardRow[] {
  if (sortOrder === "random") return shuffleRows(rows);
  return [...rows].sort((a, b) => compareIso(a.created_at, b.created_at));
}

function interleaveRows(first: StudyCardRow[], second: StudyCardRow[]): StudyCardRow[] {
  const rows: StudyCardRow[] = [];
  const max = Math.max(first.length, second.length);
  for (let i = 0; i < max; i++) {
    if (first[i]) rows.push(first[i]);
    if (second[i]) rows.push(second[i]);
  }
  return rows;
}

function applyReviewQueueOptions(rows: StudyCardRow[], options?: DueCardsForReviewOptions): StudyCardRow[] {
  const normalized = normalizeDueOptions(options);
  const limit = normalized.limit > 0 ? normalized.limit : rows.length;
  const reviews = sortReviewRows(
    rows.filter((row) => row.state !== 0),
    normalized.reviewSortOrder,
  );
  const newCards = sortNewRows(
    rows.filter((row) => row.state === 0),
    normalized.newCardSortOrder,
  ).slice(0, normalized.newCardsLimit);
  const ordered =
    normalized.newReviewOrder === "newFirst"
      ? [...newCards, ...reviews]
      : normalized.newReviewOrder === "mixed"
        ? interleaveRows(reviews, newCards)
        : [...reviews, ...newCards];
  return ordered.slice(0, limit);
}

export type SmartDeckCardStatRow = Readonly<{
  id: string;
  due: string;
  state: number;
  suspended_at: string | null;
  buried_until: string | null;
}>;

export async function getSmartDeckStats(
  db: AppDatabase,
  deckId: SmartDeckId,
  filter?: BuiltInDeckFilter,
  preloaded?: {
    liveIds?: ReadonlySet<string>;
    memorizedPages?: Set<number>;
    deckRows?: readonly SmartDeckCardStatRow[];
    skipRetentionMigration?: boolean;
  },
): Promise<SmartDeckStats> {
  if (deckId === SMART_DECK_IDS.retention && !preloaded?.skipRetentionMigration) {
    await migrateLegacyRetentionDecks(db);
  }
  const ids = await getSmartDeckCandidateCardIds(db, deckId, filter, preloaded?.memorizedPages);
  if (ids.length === 0) return { total: 0, due: 0, newCount: 0 };

  const now = new Date().toISOString();
  const dueCutoff = reviewDueCutoff();
  type CardStatRow = SmartDeckCardStatRow;
  let rows: readonly CardStatRow[];
  if (preloaded?.deckRows) {
    const wanted = new Set(ids);
    rows = preloaded.deckRows.filter((row) => wanted.has(row.id));
  } else if (ids.length > SQLITE_PARAM_BATCH) {
    const wanted = new Set(ids);
    const allDeckRows = await db.getAllAsync<CardStatRow>(
      "SELECT id, due, state, suspended_at, buried_until FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL",
      [deckId],
    );
    rows = allDeckRows.filter((row) => wanted.has(row.id));
  } else {
    const collected: CardStatRow[] = [];
    for (const chunk of chunks(ids, SQLITE_PARAM_BATCH)) {
      const placeholders = chunk.map(() => "?").join(",");
      collected.push(
        ...(await db.getAllAsync<CardStatRow>(
          `SELECT id, due, state, suspended_at, buried_until FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
          [deckId, ...chunk],
        )),
      );
    }
    rows = collected;
  }
  const inDeck = new Set<string>();
  let dueExisting = 0;
  let newExisting = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    inDeck.add(row.id);
    if (row.due <= dueCutoff && !row.suspended_at && (!row.buried_until || row.buried_until <= now)) {
      dueExisting++;
    }
    if (row.state === 0) newExisting++;
  }
  let missing = 0;
  if (preloaded?.liveIds) {
    const liveIds = preloaded.liveIds;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!inDeck.has(id) && !liveIds.has(id)) missing++;
    }
  } else {
    const candidatesOutsideDeck = ids.filter((id) => !inDeck.has(id));
    // A candidate live in another deck is that deck's card; materialization skips it, so it is not new here.
    const liveElsewhere =
      candidatesOutsideDeck.length > 0 ? await getLiveStudyCardIds(db, candidatesOutsideDeck) : new Set<string>();
    missing = candidatesOutsideDeck.length - liveElsewhere.size;
  }
  return {
    total: ids.length,
    due: dueExisting + missing,
    newCount: newExisting + missing,
  };
}

/**
 * A smart deck's cards for today, read-only: its reviewable due rows, sorted by due, and up to
 * `newCardsLimit` virtual new cards for candidates that have no row yet, in candidate order. Home's
 * counts and the daily queue read this; only a session that will show a virtual card creates its row
 * (materializeSmartCardIds).
 */
export async function getSmartDeckTodayRows(
  db: AppDatabase,
  deckId: SmartDeckId,
  newCardsLimit: number,
  preloaded?: { filter?: BuiltInDeckFilter; liveIds?: ReadonlySet<string>; memorizedPages?: Set<number> },
): Promise<{ total: number; dueRows: StudyCardRow[]; virtualNew: StudyCardRow[] }> {
  if (deckId === SMART_DECK_IDS.retention) {
    await migrateLegacyRetentionDecks(db);
  }
  const ids = await getSmartDeckCandidateCardIds(db, deckId, preloaded?.filter, preloaded?.memorizedPages);
  if (ids.length === 0) return { total: 0, dueRows: [], virtualNew: [] };

  const now = new Date().toISOString();
  const dueCutoff = reviewDueCutoff();
  // Only fetch due reviewable cards (via idx_study_cards_deck_active_due), never non-due rows.
  const [dueRows, liveIds] = await Promise.all([
    fetchSmartDeckDueRowsForIds(db, deckId, ids, dueCutoff, now),
    newCardsLimit > 0
      ? preloaded?.liveIds
        ? Promise.resolve(preloaded.liveIds)
        : getLiveStudyCardIds(db, ids)
      : Promise.resolve(null),
  ]);
  const emptyCard = createEmptyCard();
  const virtualIds: string[] = [];
  if (newCardsLimit > 0 && liveIds) {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!liveIds.has(id)) {
        virtualIds.push(id);
        if (virtualIds.length >= newCardsLimit) break;
      }
    }
  }
  const virtualNew = virtualIds.map((id) => buildEmptyStudyCardRow(id, deckId, now, emptyCard, now));
  return { total: ids.length, dueRows, virtualNew };
}

/** `options` null means the daily limit is used up: nothing is queued and every due card is held back. */
export async function getSmartDeckTodayStats(
  db: AppDatabase,
  deckId: SmartDeckId,
  options?: DueCardsForReviewOptions | null,
): Promise<DeckTodayStats> {
  const normalized = normalizeDueOptions(options ?? undefined);
  const { total, dueRows, virtualNew } = await getSmartDeckTodayRows(db, deckId, normalized.newCardsLimit);
  if (total === 0) return splitTodayQueue(0, [], []);
  const queuedRows = options === null ? [] : applyReviewQueueOptions([...dueRows, ...virtualNew], options);
  return splitTodayQueue(total, queuedRows, dueRows);
}

export async function materializeSmartDeckCards(
  db: AppDatabase,
  deckId: SmartDeckId,
  limit?: number,
  newCardsLimit = DEFAULT_DECK_NEW_CARD_LIMIT,
): Promise<number> {
  if (deckId === SMART_DECK_IDS.retention) {
    await migrateLegacyRetentionDecks(db);
  }
  const ids = await getSmartDeckCandidateCardIds(db, deckId);
  if (ids.length === 0) return 0;

  const nowIso = new Date().toISOString();
  const rows = await getStudyCardsByIds(db, ids, deckId);
  const existing = new Set(rows.map((row) => row.id));
  const targetDueCount = limit && limit > 0 ? Math.min(limit, ids.length) : ids.length;
  const safeNewCardsLimit = Number.isFinite(newCardsLimit) ? Math.max(0, newCardsLimit) : DEFAULT_DECK_NEW_CARD_LIMIT;
  const dueCutoff = reviewDueCutoff();
  const existingDueRows = rows.filter((row) => row.due <= dueCutoff && isReviewableCard(row, nowIso));
  const existingDueReviewCount = existingDueRows.filter((row) => row.state !== 0).length;
  const existingDueNewCount = existingDueRows.length - existingDueReviewCount;
  const targetDueNewCount = Math.min(safeNewCardsLimit, Math.max(0, targetDueCount - existingDueReviewCount));
  const createCount = Math.max(0, targetDueNewCount - existingDueNewCount);
  if (createCount === 0) return 0;

  const missingIds = ids.filter((id) => !existing.has(id)).slice(0, createCount);
  return materializeSmartCardIds(db, deckId, missingIds);
}

/**
 * Create the rows for these candidate ids of a smart deck, skipping ids that are live in any deck,
 * and queue their uploads in the same transaction. The daily session uses it for the virtual cards
 * that survive the budget cut, just before it shows them. Returns how many rows it inserted.
 */
/**
 * Creates rows for candidate card ids, skipping any id live in a deck now. Also used for the
 * meanings deck's generated word cards (lib/meanings), which are candidates in the same way.
 */
export async function materializeSmartCardIds(
  db: AppDatabase,
  deckId: SmartDeckId | typeof MEANINGS_DECK_ID,
  missingIds: readonly string[],
): Promise<number> {
  if (missingIds.length === 0) return 0;
  const nowIso = new Date().toISOString();

  const emptyCard = createEmptyCard();
  const due = emptyCard.due.toISOString();
  let insertedCount = 0;
  await db.withTransactionAsync(async (tx) => {
    const ids = deckId === SMART_DECK_IDS.mutashabihat ? await resolveRecallCardIds(tx, [...missingIds]) : missingIds;
    const createdRows = ids.map((id) => buildEmptyStudyCardRow(id, deckId, nowIso, emptyCard, due));
    // A card id is global. Skip ids that are live in any deck now, including rows a sync pull wrote
    // after the deck-scoped read above; queueing an empty card for them would overwrite real progress.
    const live = await getLiveStudyCardIds(
      tx,
      createdRows.map((row) => row.id),
    );
    const fresh = createdRows.filter((row) => !live.has(row.id));
    // A card created again over a deletion is stamped later than that deletion.
    const overDeleted = await stampsOverDeletedCards(
      tx,
      fresh.map((row) => row.id),
      new Date(nowIso),
    );
    const insertedRows = fresh.map((row) => {
      const stamp = overDeleted.get(row.id);
      return stamp ? { ...row, updated_at: stamp } : row;
    });
    insertedCount = insertedRows.length;
    for (let i = 0; i < insertedRows.length; i += INSERT_BATCH) {
      const batch = insertedRows.slice(i, i + INSERT_BATCH);
      const placeholders = batch.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(",");
      const params = batch.flatMap(studyCardRowParams);
      await tx.runAsync(
        `INSERT INTO study_cards (${STUDY_CARD_COLUMNS}) VALUES ${placeholders} ${STUDY_CARD_CONFLICT_REVIVE_SQL}`,
        params,
      );
    }
    // New cards and their queued uploads commit together or not at all.
    if (typeof enqueueSyncBatch === "function") {
      await enqueueSyncBatch(
        tx,
        insertedRows.map((row) => ({
          tableName: "study_cards",
          operation: "INSERT" as const,
          rowId: row.id,
          data: row,
        })),
      );
    } else {
      for (const row of insertedRows) {
        await enqueueSync(tx, "study_cards", "INSERT", row.id, row);
      }
    }
  });

  return insertedCount;
}

export async function getDueCardsForReview(
  db: AppDatabase,
  deckId?: string,
  options?: DueCardsForReviewOptions,
): Promise<StudyCardRow[]> {
  const now = new Date().toISOString();
  const dueUntil = normalizeDueOptions(options).dueUntil ?? reviewDueCutoff();

  if (isSmartDeckId(deckId)) {
    const rows = await getSmartDeckDueRows(db, deckId, dueUntil, now);
    return applyReviewQueueOptions(rows, options);
  }

  if (deckId) {
    const rows = await db.getAllAsync<StudyCardRow>(
      `SELECT * FROM study_cards WHERE deck_id = ? AND due <= ? AND ${REVIEWABLE_CARD_SQL}`,
      [deckId, dueUntil, now],
    );
    const filtered = deckId === MEANINGS_DECK_ID ? rows : await filterStudyRowsByDefaultDeckFilter(db, rows);
    return applyReviewQueueOptions(filtered, options);
  }

  const rows = await db.getAllAsync<StudyCardRow>(
    `SELECT * FROM study_cards WHERE due <= ? AND ${REVIEWABLE_CARD_SQL}`,
    [dueUntil, now],
  );
  const matchingSmartIds = await getAllMatchingSmartCardIdSet(db);
  const nonSmartRows = await filterStudyRowsByDefaultDeckFilter(
    db,
    rows.filter((row) => !isSmartDeckId(row.deck_id)),
  );
  const smartRows = rows.filter((row) => isSmartDeckId(row.deck_id) && matchingSmartIds.has(row.id));
  const filtered = [...nonSmartRows, ...smartRows];
  return applyReviewQueueOptions(filtered, options);
}

async function fetchSmartDeckDueRowsForIds(
  db: DatabaseExecutor,
  deckId: SmartDeckId,
  ids: string[],
  dueUntil: string,
  now: string,
): Promise<StudyCardRow[]> {
  if (ids.length === 0) return [];
  if (ids.length > SQLITE_PARAM_BATCH) {
    const wanted = new Set(ids);
    const allDue = await db.getAllAsync<StudyCardRow>(
      `SELECT * FROM study_cards
        WHERE deck_id = ? AND due <= ? AND ${REVIEWABLE_CARD_SQL}
        ORDER BY due`,
      [deckId, dueUntil, now],
    );
    return allDue.filter((row) => wanted.has(row.id));
  }
  const rows: StudyCardRow[] = [];
  for (const chunk of chunks(ids, SQLITE_PARAM_BATCH)) {
    const placeholders = chunk.map(() => "?").join(",");
    rows.push(
      ...(await db.getAllAsync<StudyCardRow>(
        `SELECT * FROM study_cards
        WHERE deck_id = ? AND due <= ? AND ${REVIEWABLE_CARD_SQL} AND id IN (${placeholders})
        ORDER BY due`,
        [deckId, dueUntil, now, ...chunk],
      )),
    );
  }
  return rows.sort((a, b) => compareIso(a.due, b.due));
}

async function getSmartDeckDueRows(
  db: AppDatabase,
  deckId: SmartDeckId,
  dueUntil: string,
  now: string,
): Promise<StudyCardRow[]> {
  if (deckId === SMART_DECK_IDS.retention) {
    await migrateLegacyRetentionDecks(db);
  }
  const ids = await getSmartDeckCandidateCardIds(db, deckId);
  return fetchSmartDeckDueRowsForIds(db, deckId, ids, dueUntil, now);
}

/** All live study card ids, read once via covering index for multi-deck callers like buildDailyQueue. */
export async function readAllLiveStudyCardIds(db: DatabaseExecutor): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ id: string }>("SELECT id FROM study_cards WHERE deleted_at IS NULL");
  const live = new Set<string>();
  for (const row of rows) live.add(row.id);
  return live;
}

async function getLiveStudyCardIds(db: DatabaseExecutor, ids: string[]): Promise<Set<string>> {
  const live = new Set<string>();
  // A deck over the whole Quran has thousands of candidates. Reading every live id once and keeping
  // the candidates replaces one statement per 800 of them; the answer is a set, so order is not at stake.
  if (ids.length > SQLITE_PARAM_BATCH) {
    const wanted = new Set(ids);
    const rows = await db.getAllAsync<{ id: string }>("SELECT id FROM study_cards WHERE deleted_at IS NULL");
    for (const row of rows) if (wanted.has(row.id)) live.add(row.id);
    return live;
  }
  for (const chunk of chunks(ids, SQLITE_PARAM_BATCH)) {
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM study_cards WHERE deleted_at IS NULL AND id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) live.add(row.id);
  }
  return live;
}

async function getStudyCardsByIds(db: DatabaseExecutor, ids: string[], deckId: SmartDeckId): Promise<StudyCardRow[]> {
  if (ids.length > SQLITE_PARAM_BATCH) {
    const wanted = new Set(ids);
    const deckRows = await db.getAllAsync<StudyCardRow>(
      "SELECT * FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL",
      [deckId],
    );
    return deckRows.filter((row) => wanted.has(row.id));
  }
  const rows: StudyCardRow[] = [];
  for (const chunk of chunks(ids, SQLITE_PARAM_BATCH)) {
    const placeholders = chunk.map(() => "?").join(",");
    rows.push(
      ...(await db.getAllAsync<StudyCardRow>(
        `SELECT * FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
        [deckId, ...chunk],
      )),
    );
  }
  return rows;
}
