import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { enqueueSync, enqueueSyncBatch } from "@/lib/database/sync-queue";
import { HIFZ_NEW_LINES_DECK_ID, HIFZ_PAGES_DECK_ID } from "@/lib/hifz/units";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { createEmptyCard } from "./scheduler";
import { reviewDueCutoff } from "./review-transition";
import { stampsOverDeletedCards } from "./card-stamps";
import { ayahGlyphs, glyphsBeforeWord, glyphsForWords, glyphsFromWord } from "@/lib/mushaf/glyph-words";
import { readMemorizedAyahs } from "@/lib/hifz/memorized-ayahs";
import { matchingRecallId, resolveRecallCardIds } from "./matching-recalls";
import { parseSimilarCardId, similarCardId } from "./similar-card-id";
import { isExcludedSimilarCard } from "./similar-card-exclusions";
import { mutashabihatFront, splitQuranWords, tailHiddenWordCount } from "./similar-card-text";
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

export const SMART_DECK_IDS = {
  retention: "default-retention",
  mutashabihat: "default-mutashabihat",
  similarTails: "default-similar-tails",
  qiraat: "default-qiraat",
  reasonsOfRevelation: "default-reasons-of-revelation",
} as const;

export type SmartDeckId = (typeof SMART_DECK_IDS)[keyof typeof SMART_DECK_IDS];

export type BuiltInDeckFilter =
  | { type: "all" }
  | { type: "surah"; surahs: number[]; ranges?: SurahAyahRange[] }
  | { type: "juz"; juzNumbers: number[] };

export type SmartCardKind = "mutashabihat" | "similarTail" | "qiraat" | "asbab";

export type SmartDeckRef = {
  groupId: string | null;
  sortOrder: number;
  surah: number;
  ayah: number;
  surahNameAr: string;
  surahNameEn: string;
  tail5: string | null;
  textUthmani: string;
  textClean: string;
  textQcf2: string;
  v2Page: number;
  preText?: string | null;
  similarText?: string | null;
  postText?: string | null;
};

export type SmartCardContent = {
  kind: SmartCardKind;
  cue: string;
  targetRef: SmartDeckRef;
  refs: SmartDeckRef[];
  promptContextQcf2?: string;
  promptContextUthmani?: string;
  promptContextV2Page?: number;
  promptQcf2?: string;
  promptUthmani?: string;
  hiddenAnswerQcf2?: string;
  hiddenAnswerUthmani?: string;
  prefixWordCount?: number;
  needsExplicitRefLabel?: boolean;
  /** What the back answers. "rest": the target ayah after the front (hiddenAnswer*). "nextAyah": the front is
   * the whole ayah; the answer is the ayah after it (nextAyah). "surahEnd": the front is the whole last ayah of
   * its surah; the answer is that the surah ends there. */
  answerKind?: "rest" | "nextAyah" | "surahEnd";
  nextAyah?: { surah: number; ayah: number; textQcf2: string; textUthmani: string; v2Page: number };
  qiraatText?: string;
  qiraatGroup?: string[];
  asbabOccasions?: string[];
  asbabGroup?: string[];
  asbabSource?: string;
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

const SMART_DECK_ID_LIST: SmartDeckId[] = [
  SMART_DECK_IDS.retention,
  SMART_DECK_IDS.mutashabihat,
  SMART_DECK_IDS.similarTails,
  SMART_DECK_IDS.qiraat,
  SMART_DECK_IDS.reasonsOfRevelation,
];

const LEGACY_MUTASHABIHAT_DECK_ID = "mutashabihat";
const MEANINGS_DECK_ID = "meanings";
const ALL_DECKS_FILTER_KEY = "smart_deck_filter_all_decks";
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

export function isReviewableCard(row: StudyCardRow, nowIso: string): boolean {
  return !row.deleted_at && !row.suspended_at && (!row.buried_until || row.buried_until <= nowIso);
}

export function studyCardToSyncData(row: StudyCardRow): Record<string, any> {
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

export function studyCardRowParams(row: StudyCardRow): any[] {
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

export function isSmartDeckId(deckId: string | undefined | null): deckId is SmartDeckId {
  return !!deckId && (SMART_DECK_ID_LIST as string[]).includes(deckId);
}

function smartDeckFilterKey(deckId: SmartDeckId): string {
  return `smart_deck_filter_${deckId}`;
}

/** The first of `keys`, in order, that holds a readable filter. One read covers every key. */
async function readFirstFilterSetting(db: DatabaseExecutor, keys: string[]): Promise<BuiltInDeckFilter | null> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
    keys,
  );
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  for (const key of keys) {
    const value = stored.get(key);
    if (!value) continue;
    try {
      return normalizeSmartDeckFilter(JSON.parse(value));
    } catch {
      // An unreadable filter is skipped, as if it were not set.
    }
  }
  return null;
}

function normalizeSmartDeckFilter(filter: unknown): BuiltInDeckFilter {
  if (!filter || typeof filter !== "object") return { type: "all" };
  const raw = filter as any;
  if (raw.type === "surah") {
    const surahs = Array.isArray(raw.surahs) ? normalizeNumbers(raw.surahs, 1, 114) : [];
    const ranges = Array.isArray(raw.ranges) ? normalizeRanges(raw.ranges, surahs) : [];
    return surahs.length > 0 ? { type: "surah", surahs, ...(ranges.length > 0 ? { ranges } : {}) } : { type: "all" };
  }
  if (raw.type === "surahRange") {
    const surahStart = Number(raw.surahStart);
    const surahEnd = Number(raw.surahEnd);
    if (
      Number.isInteger(surahStart) &&
      Number.isInteger(surahEnd) &&
      surahStart >= 1 &&
      surahEnd <= 114 &&
      surahStart <= surahEnd
    ) {
      return {
        type: "surah",
        surahs: Array.from({ length: surahEnd - surahStart + 1 }, (_, index) => surahStart + index),
      };
    }
    return { type: "all" };
  }
  if (raw.type === "juz") {
    const juzNumbers = Array.isArray(raw.juzNumbers) ? normalizeNumbers(raw.juzNumbers, 1, 30) : [];
    return juzNumbers.length > 0 ? { type: "juz", juzNumbers } : { type: "all" };
  }
  return { type: "all" };
}

export async function readSmartDeckFilter(db: DatabaseExecutor, deckId: SmartDeckId): Promise<BuiltInDeckFilter> {
  return (
    (await readFirstFilterSetting(db, [
      smartDeckFilterKey(deckId),
      ALL_DECKS_FILTER_KEY,
      smartDeckFilterKey(SMART_DECK_IDS.retention),
    ])) ?? { type: "all" }
  );
}

/** Read filters for several smart decks in one SQLite round-trip. */
export async function readSmartDeckFilters(
  db: DatabaseExecutor,
  deckIds: readonly SmartDeckId[],
): Promise<Map<SmartDeckId, BuiltInDeckFilter>> {
  const result = new Map<SmartDeckId, BuiltInDeckFilter>();
  if (deckIds.length === 0) return result;
  const keys = Array.from(
    new Set([
      ...deckIds.map(smartDeckFilterKey),
      ALL_DECKS_FILTER_KEY,
      smartDeckFilterKey(SMART_DECK_IDS.retention),
    ]),
  );
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
    keys,
  );
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const pickFirst = (candidateKeys: string[]): BuiltInDeckFilter => {
    for (const key of candidateKeys) {
      const value = stored.get(key);
      if (!value) continue;
      try {
        return normalizeSmartDeckFilter(JSON.parse(value));
      } catch {}
    }
    return { type: "all" };
  };
  for (const deckId of deckIds) {
    result.set(
      deckId,
      pickFirst([smartDeckFilterKey(deckId), ALL_DECKS_FILTER_KEY, smartDeckFilterKey(SMART_DECK_IDS.retention)]),
    );
  }
  return result;
}

/** Put a smart deck's filter inside the caller's transaction, so the filter commits with the deck's other settings. */
export async function putSmartDeckFilter(
  tx: DatabaseExecutor,
  deckId: SmartDeckId,
  filter: BuiltInDeckFilter,
): Promise<void> {
  await putUserSetting(tx, smartDeckFilterKey(deckId), JSON.stringify(normalizeSmartDeckFilter(filter)));
}

export async function readDefaultDeckFilter(db: DatabaseExecutor): Promise<BuiltInDeckFilter> {
  return (
    (await readFirstFilterSetting(db, [ALL_DECKS_FILTER_KEY, smartDeckFilterKey(SMART_DECK_IDS.retention)])) ?? {
      type: "all",
    }
  );
}

export async function writeAllDecksFilter(db: AppDatabase, filter: BuiltInDeckFilter): Promise<void> {
  // Every deck filter and its queued upload commit together, so no deck keeps a stale filter.
  await db.withTransactionAsync((tx) => putAllDecksFilter(tx, filter));
}

/** writeAllDecksFilter inside the caller's transaction, so the filters commit with its other writes. */
export async function putAllDecksFilter(tx: DatabaseExecutor, filter: BuiltInDeckFilter): Promise<void> {
  const value = JSON.stringify(normalizeSmartDeckFilter(filter));
  await putUserSetting(tx, ALL_DECKS_FILTER_KEY, value);
  for (const deckId of SMART_DECK_ID_LIST) {
    await putUserSetting(tx, smartDeckFilterKey(deckId), value);
  }
}

/**
 * The default surah filter chooses which memorized ayahs the ayah decks study. A word saved to the
 * meanings deck is the user's own pick from any surah, so the filter never hides it.
 */
export async function filterStudyRowsByDefaultDeckFilter<T extends { id: string; deck_id: string }>(
  db: DatabaseExecutor,
  rows: T[],
): Promise<T[]> {
  const filter = await readDefaultDeckFilter(db);
  const normalized = normalizeSmartDeckFilter(filter);
  if (normalized.type === "all") return rows;

  if (normalized.type === "surah") {
    const surahSet = new Set(normalized.surahs);
    const rangeBySurah =
      normalized.ranges && normalized.ranges.length > 0
        ? new Map(normalized.ranges.map((item) => [item.surah, item]))
        : null;
    const out: T[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.deck_id === MEANINGS_DECK_ID) {
        out.push(row);
        continue;
      }
      const ref = parseStudyCardRef(row.id);
      if (!ref || !surahSet.has(ref.surah)) continue;
      const range = rangeBySurah?.get(ref.surah);
      if (!range || (ref.ayah >= range.ayahStart && ref.ayah <= range.ayahEnd)) out.push(row);
    }
    return out;
  }

  const ranges = await readJuzRanges(db, normalized.juzNumbers);
  const rangesBySurah = new Map<number, Array<{ ayah_start: number; ayah_end: number }>>();
  for (const range of ranges) {
    let list = rangesBySurah.get(range.surah);
    if (!list) {
      list = [];
      rangesBySurah.set(range.surah, list);
    }
    list.push(range);
  }
  const out: T[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.deck_id === MEANINGS_DECK_ID) {
      out.push(row);
      continue;
    }
    const ref = parseStudyCardRef(row.id);
    if (!ref) continue;
    const list = rangesBySurah.get(ref.surah);
    if (!list) continue;
    for (let j = 0; j < list.length; j++) {
      if (ref.ayah >= list[j].ayah_start && ref.ayah <= list[j].ayah_end) {
        out.push(row);
        break;
      }
    }
  }
  return out;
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
    data: Record<string, any>;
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
    const params: any[] = [];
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
    const params: any[] = [];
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
    const params: any[] = [];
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
  const ids = await Promise.all(
    deckIds.map((deckId) => getSmartDeckCandidateCardIds(db, deckId, filters.get(deckId))),
  );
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

export async function getSmartCardContent(db: DatabaseExecutor, cardId: string): Promise<SmartCardContent | null> {
  if (cardId.startsWith("mutashabihat:")) {
    const parsed = parseSimilarCardId(cardId);
    if (!parsed) return null;
    const content = await getMutashabihatCardContent(db, parsed.groupId, parsed.sortOrder, "mutashabihat");
    const otherId = matchingRecallId(cardId);
    if (!content || !otherId) return content;
    const other = parseSimilarCardId(otherId);
    if (!other) return content;
    const comparison = await getMutashabihatCardContent(db, other.groupId, other.sortOrder, "mutashabihat");
    if (!comparison) return content;
    // Build each front in its own source group before collecting partners for the back.
    // Start with the selected target, so it occurs once and keeps its original identity.
    const refs = new Map<string, SmartDeckRef>();
    for (const ref of [content.targetRef, ...content.refs, ...comparison.refs]) {
      const key = `${ref.surah}:${ref.ayah}`;
      if (!refs.has(key)) refs.set(key, ref);
    }
    return { ...content, cue: [...new Set([content.cue, comparison.cue])].join("\n"), refs: [...refs.values()] };
  }
  if (cardId.startsWith("similar-tail:")) {
    const parsed = parseSimilarCardId(cardId);
    if (!parsed) return null;
    return getMutashabihatCardContent(db, parsed.groupId, parsed.sortOrder, "similarTail");
  }
  if (cardId.startsWith("qiraat:") || cardId.startsWith("asbab:")) {
    const [prefix, surahRaw, ayahRaw] = cardId.split(":");
    const surah = parseInt(surahRaw, 10);
    const ayah = parseInt(ayahRaw, 10);
    if (!Number.isFinite(surah) || !Number.isFinite(ayah)) return null;
    type SingleAyahRow = {
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      ayah_group: string | null;
    };
    const buildRef = (row: SingleAyahRow): SmartDeckRef => ({
      groupId: null,
      sortOrder: 0,
      surah,
      ayah,
      surahNameAr: row.name_arabic,
      surahNameEn: row.name_english,
      tail5: null,
      textUthmani: row.text_uthmani,
      textClean: row.text_clean,
      textQcf2: row.text_qcf2,
      v2Page: row.v2_page,
    });
    if (prefix === "qiraat") {
      const row = await db.getFirstAsync<SingleAyahRow & { qiraat_text: string }>(
        `SELECT qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page, s.name_arabic, s.name_english,
                qe.text AS qiraat_text, qe.ayah_group
           FROM qiraat_encyclopedia qe
           JOIN quran_text qt ON qt.surah = qe.surah AND qt.ayah = qe.ayah
           JOIN surahs s ON s.number = qe.surah
          WHERE qe.surah = ? AND qe.ayah = ? AND TRIM(COALESCE(qe.text, '')) != ''`,
        [surah, ayah],
      );
      if (!row) return null;
      const ref = buildRef(row);
      return {
        kind: "qiraat",
        cue: `${surah}:${ayah}`,
        targetRef: ref,
        refs: [ref],
        qiraatText: row.qiraat_text,
        qiraatGroup: parseStringArray(row.ayah_group),
      };
    }
    const row = await db.getFirstAsync<SingleAyahRow & { occasions_json: string; source: string | null }>(
      `SELECT qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page, s.name_arabic, s.name_english,
              an.occasions_json, an.ayah_group, an.source
         FROM asbab_al_nuzul an
         JOIN quran_text qt ON qt.surah = an.surah AND qt.ayah = an.ayah
         JOIN surahs s ON s.number = an.surah
        WHERE an.surah = ? AND an.ayah = ? AND TRIM(COALESCE(an.occasions_json, '')) != ''`,
      [surah, ayah],
    );
    if (!row) return null;
    const occasions = parseStringArray(row.occasions_json).filter((text) => text.trim().length > 0);
    if (occasions.length === 0) return null;
    const ref = buildRef(row);
    return {
      kind: "asbab",
      cue: `${surah}:${ayah}`,
      targetRef: ref,
      refs: [ref],
      asbabOccasions: occasions,
      asbabGroup: parseStringArray(row.ayah_group),
      asbabSource: row.source ?? undefined,
    };
  }
  return null;
}

async function getMutashabihatCardContent(
  db: DatabaseExecutor,
  groupId: string,
  targetSortOrder: number,
  kind: "mutashabihat" | "similarTail",
): Promise<SmartCardContent | null> {
  const rows = await db.getAllAsync<{
    cue: string;
    group_id: string;
    ref_sort_order: number;
    ref_surah: number;
    ref_ayah: number;
    surah_name_ar: string | null;
    tail_5: string | null;
    text_uthmani: string;
    text_clean: string;
    text_qcf2: string;
    text_search: string;
    v2_page: number;
    name_arabic: string;
    name_english: string;
    ayah_count: number;
    pre_text: string | null;
    similar_text: string | null;
    post_text: string | null;
  }>(
    `SELECT g.cue, g.id AS group_id, r.sort_order AS ref_sort_order,
            r.surah AS ref_surah, r.ayah AS ref_ayah, r.surah_name_ar, r.tail_5,
            r.pre_text, r.similar_text, r.post_text,
            qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.text_search, qt.v2_page,
            s.name_arabic, s.name_english, s.ayah_count
       FROM mutashabihat_groups g
       JOIN mutashabihat_refs r ON r.group_id = g.id
       JOIN quran_text qt ON qt.surah = r.surah AND qt.ayah = r.ayah
       JOIN surahs s ON s.number = r.surah
      WHERE g.id = ?
      ORDER BY r.sort_order`,
    [groupId],
  );
  if (rows.length === 0) return null;
  const refs: SmartDeckRef[] = rows.map((row) => ({
    groupId: row.group_id,
    sortOrder: row.ref_sort_order,
    surah: row.ref_surah,
    ayah: row.ref_ayah,
    surahNameAr: row.surah_name_ar ?? row.name_arabic,
    surahNameEn: row.name_english,
    tail5: row.tail_5,
    textUthmani: row.text_uthmani,
    textClean: row.text_clean,
    textQcf2: row.text_qcf2,
    v2Page: row.v2_page,
    preText: row.pre_text,
    similarText: row.similar_text,
    postText: row.post_text,
  }));
  const targetIndex = refs.findIndex((ref) => ref.sortOrder === targetSortOrder);
  if (targetIndex < 0) return null;
  const targetRef = refs[targetIndex];
  const targetRow = rows[targetIndex];

  if (kind === "similarTail") {
    const prompt = buildTailPrompt(rows[0].cue, targetRef);
    if (!prompt) return null;
    return {
      kind,
      cue: rows[0].cue,
      targetRef,
      refs,
      ...prompt,
    };
  }

  const { plainWordCount, previousAyah, ...prompt } = buildMutashabihatPrompt(targetRef, refs, rows[0].cue);
  const wholeAyah = prompt.answerKind !== "rest";
  // A front its group tells apart can still open another ayah elsewhere in the Quran; it is named too.
  // So is a whole first ayah, which has no ayah before it to set the scene: the label names its surah.
  const needsExplicitRefLabel =
    prompt.needsExplicitRefLabel ||
    (wholeAyah && targetRef.ayah === 1) ||
    (await frontOpensAnotherAyah(db, targetRef, targetRow.text_search, plainWordCount));
  const answerKind = wholeAyah && targetRef.ayah >= targetRow.ayah_count ? "surahEnd" : prompt.answerKind;
  const nextAyah = answerKind === "nextAyah" ? await getAyahPromptText(db, targetRef.surah, targetRef.ayah + 1) : null;
  // The ayah before sets the scene for a front that names its ayah or asks what follows it. A surah's
  // first ayah has none: the label names the surah instead.
  const previousAyahContext =
    (previousAyah ?? (wholeAyah || needsExplicitRefLabel)) ? await getPreviousAyahPromptContext(db, targetRef) : null;

  return {
    kind,
    cue: rows[0].cue,
    targetRef,
    refs,
    ...(previousAyahContext
      ? {
          promptContextQcf2: previousAyahContext.textQcf2,
          promptContextUthmani: previousAyahContext.textUthmani,
          promptContextV2Page: previousAyahContext.v2Page,
        }
      : {}),
    ...prompt,
    needsExplicitRefLabel,
    answerKind,
    ...(nextAyah ? { nextAyah: { surah: targetRef.surah, ayah: targetRef.ayah + 1, ...nextAyah } } : {}),
  };
}

/**
 * Whether the front's words (`plainWordCount` of them), in the diacritic-free `text_search` text, open another ayah of the
 * Quran. One lookup on the indexed column: the ayah whose text is the front, or starts with it and a
 * space ("!" is the character after the space). An empty `text_search` (a database not yet
 * migrated) reads as no.
 */
async function frontOpensAnotherAyah(
  db: DatabaseExecutor,
  targetRef: SmartDeckRef,
  textSearch: string | null | undefined,
  plainWordCount: number,
): Promise<boolean> {
  const words = (textSearch ?? "").split(" ").filter(Boolean);
  if (!plainWordCount || words.length === 0) return false;
  const front = words.slice(0, plainWordCount).join(" ");
  const row = await db.getFirstAsync<{ surah: number }>(
    `SELECT surah FROM quran_text
      WHERE (text_search = ? OR (text_search >= ? AND text_search < ?))
        AND NOT (surah = ? AND ayah = ?)
      LIMIT 1`,
    [front, `${front} `, `${front}!`, targetRef.surah, targetRef.ayah],
  );
  return !!row;
}

async function getAyahPromptText(
  db: DatabaseExecutor,
  surah: number,
  ayah: number,
): Promise<Pick<SmartDeckRef, "textQcf2" | "textUthmani" | "v2Page"> | null> {
  const row = await db.getFirstAsync<{ text_qcf2: string; text_uthmani: string; v2_page: number }>(
    "SELECT text_qcf2, text_uthmani, v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
    [surah, ayah],
  );
  // Without page glyphs the ayah still shows in Unicode (empty glyphs and page 0 mean none).
  if (!row?.text_uthmani) return null;
  return {
    textQcf2: row.text_qcf2 ?? "",
    textUthmani: row.text_uthmani,
    v2Page: row.v2_page ?? 0,
  };
}

/** The ayah before the target in its own surah, or null for a surah's first ayah. */
async function getPreviousAyahPromptContext(
  db: DatabaseExecutor,
  targetRef: SmartDeckRef,
): Promise<Pick<SmartDeckRef, "textQcf2" | "textUthmani" | "v2Page"> | null> {
  if (targetRef.ayah <= 1) return null;
  return getAyahPromptText(db, targetRef.surah, targetRef.ayah - 1);
}

function buildTailPrompt(
  cue: string,
  targetRef: SmartDeckRef,
): Pick<
  SmartCardContent,
  "promptQcf2" | "promptUthmani" | "hiddenAnswerQcf2" | "hiddenAnswerUthmani" | "prefixWordCount"
> | null {
  const uthmaniWords = splitQuranWords(targetRef.textUthmani);
  const hiddenCount = tailHiddenWordCount(cue, targetRef.tail5, targetRef.textClean);
  const prefixWordCount = uthmaniWords.length - hiddenCount;
  if (prefixWordCount <= 0) return null;

  // Mark glyphs and one two-word glyph shift some page-font boundaries (lib/mushaf/glyph-words).
  // Where a boundary cannot be drawn in glyphs, both sides stay Unicode.
  const layout = ayahGlyphs(targetRef.surah, targetRef.ayah, targetRef.textQcf2, uthmaniWords.length);
  const promptQcf2 = layout ? glyphsBeforeWord(layout, prefixWordCount) : null;
  const hiddenAnswerQcf2 = layout ? glyphsFromWord(layout, prefixWordCount) : null;
  const drawable = promptQcf2 !== null && hiddenAnswerQcf2 !== null;
  return {
    promptQcf2: drawable ? promptQcf2 : undefined,
    promptUthmani: uthmaniWords.slice(0, prefixWordCount).join(" "),
    hiddenAnswerQcf2: drawable ? hiddenAnswerQcf2 : undefined,
    hiddenAnswerUthmani: uthmaniWords.slice(prefixWordCount).join(" "),
    prefixWordCount,
  };
}

/**
 * A similar-verse card's front (lib/fsrs/similar-card-text) and what its back answers: the rest of
 * the ayah, or, when the front is the whole ayah, the ayah after it.
 */
function buildMutashabihatPrompt(
  targetRef: SmartDeckRef,
  refs: SmartDeckRef[],
  cue: string,
): Pick<
  SmartCardContent,
  | "promptQcf2"
  | "promptUthmani"
  | "prefixWordCount"
  | "needsExplicitRefLabel"
  | "hiddenAnswerQcf2"
  | "hiddenAnswerUthmani"
> & { answerKind: "rest" | "nextAyah"; plainWordCount: number; previousAyah?: boolean } {
  const front = mutashabihatFront(targetRef, refs, cue);
  const uthmaniWords = splitQuranWords(targetRef.textUthmani);
  const prompt = {
    ...buildPhrasePrompt(targetRef, uthmaniWords, front.skipWords ?? 0, front.prefixWordCount),
    previousAyah: front.previousAyah,
  };
  if (front.prefixWordCount >= uthmaniWords.length) {
    return {
      ...prompt,
      needsExplicitRefLabel: front.needsExplicitRefLabel,
      plainWordCount: front.plainWordCount,
      answerKind: "nextAyah",
    };
  }
  // As on a tail card, the rest of the ayah is drawn in glyphs only when the front is too.
  const layout = ayahGlyphs(targetRef.surah, targetRef.ayah, targetRef.textQcf2, uthmaniWords.length);
  const hiddenAnswerQcf2 =
    layout && prompt.promptQcf2 !== undefined ? glyphsFromWord(layout, front.prefixWordCount) : null;
  return {
    ...prompt,
    needsExplicitRefLabel: front.needsExplicitRefLabel,
    plainWordCount: front.plainWordCount,
    answerKind: "rest",
    hiddenAnswerUthmani: uthmaniWords.slice(front.prefixWordCount).join(" "),
    hiddenAnswerQcf2: hiddenAnswerQcf2 ?? undefined,
  };
}

/**
 * The prompt's selected words in the page font through lib/mushaf/glyph-words, which keeps a hizb mark
 * with the first word. A whole ayah is all of its word glyphs even when its layout is unknown.
 */
function buildPhrasePrompt(targetRef: SmartDeckRef, uthmaniWords: string[], start: number, prefixWordCount: number) {
  const layout = ayahGlyphs(targetRef.surah, targetRef.ayah, targetRef.textQcf2, uthmaniWords.length);
  const wholeAyah = start === 0 && prefixWordCount === uthmaniWords.length;
  const promptQcf2 = layout
    ? glyphsForWords(layout, start, prefixWordCount)
    : wholeAyah
      ? splitQcf2Words(targetRef.textQcf2).slice(0, -1).join(" ")
      : null;
  return {
    promptQcf2: promptQcf2 ?? undefined,
    promptUthmani: uthmaniWords.slice(start, prefixWordCount).join(" "),
    prefixWordCount,
  };
}

function splitQcf2Words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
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

/**
 * Bulk-load SmartCardContent for every candidate card of a smart deck in 1–2 queries instead of
 * N per-card queries (used by getDeckCardsForList). Returns null for decks with no smart content
 * (e.g. retention).
 */
export async function loadSmartCardContentBatch(
  db: DatabaseExecutor,
  deckId: SmartDeckId,
  cardIds: readonly string[],
): Promise<Map<string, SmartCardContent> | null> {
  if (deckId === SMART_DECK_IDS.retention || cardIds.length === 0) return null;
  const result = new Map<string, SmartCardContent>();
  const wanted = new Set(cardIds);

  if (deckId === SMART_DECK_IDS.qiraat) {
    const rows = await db.getAllAsync<{
      surah: number;
      ayah: number;
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      qiraat_text: string;
      ayah_group: string | null;
    }>(
      `SELECT qe.surah, qe.ayah, qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page,
              s.name_arabic, s.name_english, qe.text AS qiraat_text, qe.ayah_group
         FROM qiraat_encyclopedia qe
         JOIN quran_text qt ON qt.surah = qe.surah AND qt.ayah = qe.ayah
         JOIN surahs s ON s.number = qe.surah
        WHERE TRIM(COALESCE(qe.text, '')) != ''`,
    );
    for (const row of rows) {
      const id = `qiraat:${row.surah}:${row.ayah}`;
      if (!wanted.has(id)) continue;
      const ref: SmartDeckRef = {
        groupId: null,
        sortOrder: 0,
        surah: row.surah,
        ayah: row.ayah,
        surahNameAr: row.name_arabic,
        surahNameEn: row.name_english,
        tail5: null,
        textUthmani: row.text_uthmani,
        textClean: row.text_clean,
        textQcf2: row.text_qcf2,
        v2Page: row.v2_page,
      };
      result.set(id, {
        kind: "qiraat",
        cue: `${row.surah}:${row.ayah}`,
        targetRef: ref,
        refs: [ref],
        qiraatText: row.qiraat_text,
        qiraatGroup: parseStringArray(row.ayah_group),
      });
    }
    return result;
  }

  if (deckId === SMART_DECK_IDS.reasonsOfRevelation) {
    const rows = await db.getAllAsync<{
      surah: number;
      ayah: number;
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      occasions_json: string;
      ayah_group: string | null;
      source: string | null;
    }>(
      `SELECT an.surah, an.ayah, qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page,
              s.name_arabic, s.name_english, an.occasions_json, an.ayah_group, an.source
         FROM asbab_al_nuzul an
         JOIN quran_text qt ON qt.surah = an.surah AND qt.ayah = an.ayah
         JOIN surahs s ON s.number = an.surah
        WHERE TRIM(COALESCE(an.occasions_json, '')) != ''`,
    );
    for (const row of rows) {
      const id = `asbab:${row.surah}:${row.ayah}`;
      if (!wanted.has(id)) continue;
      const occasions = parseStringArray(row.occasions_json).filter((text) => text.trim().length > 0);
      if (occasions.length === 0) continue;
      const ref: SmartDeckRef = {
        groupId: null,
        sortOrder: 0,
        surah: row.surah,
        ayah: row.ayah,
        surahNameAr: row.name_arabic,
        surahNameEn: row.name_english,
        tail5: null,
        textUthmani: row.text_uthmani,
        textClean: row.text_clean,
        textQcf2: row.text_qcf2,
        v2Page: row.v2_page,
      };
      result.set(id, {
        kind: "asbab",
        cue: `${row.surah}:${row.ayah}`,
        targetRef: ref,
        refs: [ref],
        asbabOccasions: occasions,
        asbabGroup: parseStringArray(row.ayah_group),
        asbabSource: row.source ?? undefined,
      });
    }
    return result;
  }

  if (deckId === SMART_DECK_IDS.similarTails || deckId === SMART_DECK_IDS.mutashabihat) {
    const dbKind = deckId === SMART_DECK_IDS.similarTails ? "tail" : "similar";
    const cardKind: "similarTail" | "mutashabihat" = deckId === SMART_DECK_IDS.similarTails ? "similarTail" : "mutashabihat";
    type GroupRow = {
      cue: string;
      group_id: string;
      ref_sort_order: number;
      ref_surah: number;
      ref_ayah: number;
      surah_name_ar: string | null;
      tail_5: string | null;
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      text_search: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      ayah_count: number;
      pre_text: string | null;
      similar_text: string | null;
      post_text: string | null;
    };
    const [groupRows, allQuranRows] = await Promise.all([
      db.getAllAsync<GroupRow>(
        `SELECT g.cue, g.id AS group_id, r.sort_order AS ref_sort_order,
                r.surah AS ref_surah, r.ayah AS ref_ayah, r.surah_name_ar, r.tail_5,
                r.pre_text, r.similar_text, r.post_text,
                qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.text_search, qt.v2_page,
                s.name_arabic, s.name_english, s.ayah_count
           FROM mutashabihat_groups g
           JOIN mutashabihat_refs r ON r.group_id = g.id
           JOIN quran_text qt ON qt.surah = r.surah AND qt.ayah = r.ayah
           JOIN surahs s ON s.number = r.surah
          WHERE g.kind = ?
          ORDER BY g.id, r.sort_order`,
        [dbKind],
      ),
      cardKind === "mutashabihat"
        ? db.getAllAsync<{
            surah: number;
            ayah: number;
            text_search: string;
            text_qcf2: string;
            text_uthmani: string;
            v2_page: number;
          }>("SELECT surah, ayah, text_search, text_qcf2, text_uthmani, v2_page FROM quran_text ORDER BY text_search")
        : Promise.resolve([]),
    ]);

    const byGroup = new Map<string, { cue: string; refs: SmartDeckRef[]; rows: GroupRow[] }>();
    for (const row of groupRows) {
      let entry = byGroup.get(row.group_id);
      if (!entry) {
        entry = { cue: row.cue, refs: [], rows: [] };
        byGroup.set(row.group_id, entry);
      }
      entry.rows.push(row);
      entry.refs.push({
        groupId: row.group_id,
        sortOrder: row.ref_sort_order,
        surah: row.ref_surah,
        ayah: row.ref_ayah,
        surahNameAr: row.surah_name_ar ?? row.name_arabic,
        surahNameEn: row.name_english,
        tail5: row.tail_5,
        textUthmani: row.text_uthmani,
        textClean: row.text_clean,
        textQcf2: row.text_qcf2,
        v2Page: row.v2_page,
        preText: row.pre_text,
        similarText: row.similar_text,
        postText: row.post_text,
      });
    }

    if (cardKind === "similarTail") {
      for (const id of cardIds) {
        const parsed = parseSimilarCardId(id);
        if (!parsed) continue;
        const group = byGroup.get(parsed.groupId);
        if (!group) continue;
        const targetRef = group.refs.find((ref) => ref.sortOrder === parsed.sortOrder);
        if (!targetRef) continue;
        const prompt = buildTailPrompt(group.cue, targetRef);
        if (!prompt) continue;
        result.set(id, { kind: "similarTail", cue: group.cue, targetRef, refs: group.refs, ...prompt });
      }
      return result;
    }

    const ayahByKey = new Map<string, { textQcf2: string; textUthmani: string; v2Page: number }>();
    for (const row of allQuranRows) {
      if (row.text_uthmani) {
        ayahByKey.set(`${row.surah}:${row.ayah}`, {
          textQcf2: row.text_qcf2 ?? "",
          textUthmani: row.text_uthmani,
          v2Page: row.v2_page ?? 0,
        });
      }
    }
    const frontOpensAnotherInMem = (
      targetRef: SmartDeckRef,
      textSearch: string | null | undefined,
      plainWordCount: number,
    ): boolean => {
      const words = (textSearch ?? "").split(" ").filter(Boolean);
      if (!plainWordCount || words.length === 0) return false;
      const front = words.slice(0, plainWordCount).join(" ");
      const lowPrefix = `${front} `;
      const highPrefix = `${front}!`;
      // Binary search for first text_search >= front in sorted allQuranRows
      let lo = 0;
      let hi = allQuranRows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (allQuranRows[mid].text_search < front) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < allQuranRows.length; i++) {
        const ts = allQuranRows[i].text_search;
        if (ts >= highPrefix) break;
        if (ts === front || (ts >= lowPrefix && ts < highPrefix)) {
          if (allQuranRows[i].surah !== targetRef.surah || allQuranRows[i].ayah !== targetRef.ayah) return true;
        }
      }
      return false;
    };

    const buildOne = (groupId: string, targetSortOrder: number): SmartCardContent | null => {
      const group = byGroup.get(groupId);
      if (!group) return null;
      const targetIndex = group.refs.findIndex((ref) => ref.sortOrder === targetSortOrder);
      if (targetIndex < 0) return null;
      const targetRef = group.refs[targetIndex];
      const targetRow = group.rows[targetIndex];
      const { plainWordCount, previousAyah, ...prompt } = buildMutashabihatPrompt(targetRef, group.refs, group.cue);
      const wholeAyah = prompt.answerKind !== "rest";
      const needsExplicitRefLabel =
        prompt.needsExplicitRefLabel ||
        (wholeAyah && targetRef.ayah === 1) ||
        frontOpensAnotherInMem(targetRef, targetRow.text_search, plainWordCount);
      const answerKind = wholeAyah && targetRef.ayah >= targetRow.ayah_count ? "surahEnd" : prompt.answerKind;
      const nextAyah = answerKind === "nextAyah" ? (ayahByKey.get(`${targetRef.surah}:${targetRef.ayah + 1}`) ?? null) : null;
      const previousAyahContext =
        (previousAyah ?? (wholeAyah || needsExplicitRefLabel)) && targetRef.ayah > 1
          ? (ayahByKey.get(`${targetRef.surah}:${targetRef.ayah - 1}`) ?? null)
          : null;
      return {
        kind: "mutashabihat",
        cue: group.cue,
        targetRef,
        refs: group.refs,
        ...(previousAyahContext
          ? {
              promptContextQcf2: previousAyahContext.textQcf2,
              promptContextUthmani: previousAyahContext.textUthmani,
              promptContextV2Page: previousAyahContext.v2Page,
            }
          : {}),
        ...prompt,
        needsExplicitRefLabel,
        answerKind,
        ...(nextAyah ? { nextAyah: { surah: targetRef.surah, ayah: targetRef.ayah + 1, ...nextAyah } } : {}),
      };
    };

    for (const id of cardIds) {
      const parsed = parseSimilarCardId(id);
      if (!parsed) continue;
      const content = buildOne(parsed.groupId, parsed.sortOrder);
      if (!content) continue;
      const otherId = matchingRecallId(id);
      const other = otherId ? parseSimilarCardId(otherId) : null;
      const comparison = other ? buildOne(other.groupId, other.sortOrder) : null;
      if (!comparison) {
        result.set(id, content);
        continue;
      }
      const refs = new Map<string, SmartDeckRef>();
      for (const ref of [content.targetRef, ...content.refs, ...comparison.refs]) {
        const key = `${ref.surah}:${ref.ayah}`;
        if (!refs.has(key)) refs.set(key, ref);
      }
      result.set(id, { ...content, cue: [...new Set([content.cue, comparison.cue])].join("\n"), refs: [...refs.values()] });
    }
    return result;
  }

  return null;
}

function buildFilterClause(alias: string, filter: BuiltInDeckFilter, params: any[]): string {
  const normalized = normalizeSmartDeckFilter(filter);
  if (normalized.type === "surah") {
    const ranges = normalized.ranges ?? [];
    if (ranges.length === 0) {
      params.push(...normalized.surahs);
      return `${alias}.surah IN (${normalized.surahs.map(() => "?").join(",")})`;
    }
    const rangeSurahs = new Set(ranges.map((range) => range.surah));
    const wholeSurahs = normalized.surahs.filter((surah) => !rangeSurahs.has(surah));
    const clauses: string[] = [];
    if (wholeSurahs.length > 0) {
      params.push(...wholeSurahs);
      clauses.push(`${alias}.surah IN (${wholeSurahs.map(() => "?").join(",")})`);
    }
    for (const range of ranges) {
      params.push(range.surah, range.ayahStart, range.ayahEnd);
      clauses.push(`(${alias}.surah = ? AND ${alias}.ayah BETWEEN ? AND ?)`);
    }
    return `(${clauses.join(" OR ")})`;
  }
  if (normalized.type === "juz") {
    params.push(...normalized.juzNumbers);
    return `EXISTS (
      SELECT 1 FROM juz_map jm
       WHERE jm.juz IN (${normalized.juzNumbers.map(() => "?").join(",")})
         AND jm.surah = ${alias}.surah
         AND ${alias}.ayah BETWEEN jm.ayah_start AND jm.ayah_end
    )`;
  }
  return "";
}

function normalizeNumbers(values: unknown[], min: number, max: number): number[] {
  return Array.from(
    new Set(
      values.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value >= min && value <= max),
    ),
  ).sort((a, b) => a - b);
}

function normalizeRanges(values: unknown[], surahs: number[]): SurahAyahRange[] {
  const selected = new Set(surahs);
  const ranges = values
    .map((value) => {
      const range = value as Partial<SurahAyahRange>;
      return {
        surah: Number(range?.surah),
        ayahStart: Number(range?.ayahStart),
        ayahEnd: Number(range?.ayahEnd),
      };
    })
    .filter(
      (range) =>
        selected.has(range.surah) &&
        Number.isInteger(range.ayahStart) &&
        Number.isInteger(range.ayahEnd) &&
        range.ayahStart >= 1 &&
        range.ayahEnd <= 286 &&
        range.ayahStart <= range.ayahEnd,
    );
  const bySurah = new Map<number, SurahAyahRange>();
  for (const range of ranges) bySurah.set(range.surah, range);
  return Array.from(bySurah.values()).sort((a, b) => a.surah - b.surah);
}

async function readJuzRanges(
  db: DatabaseExecutor,
  juzNumbers: number[],
): Promise<Array<{ surah: number; ayah_start: number; ayah_end: number }>> {
  if (juzNumbers.length === 0) return [];
  const placeholders = juzNumbers.map(() => "?").join(",");
  return db.getAllAsync<{ surah: number; ayah_start: number; ayah_end: number }>(
    `SELECT surah, ayah_start, ayah_end
       FROM juz_map
      WHERE juz IN (${placeholders})`,
    juzNumbers,
  );
}

function parsePositiveIntSlice(str: string, start: number, end: number): number {
  if (start >= end) return Number.NaN;
  let value = 0;
  let hasDigit = false;
  for (let i = start; i < end; i++) {
    const d = str.charCodeAt(i) - 48;
    if (d < 0 || d > 9) {
      return hasDigit ? value : Number.NaN;
    }
    value = value * 10 + d;
    hasDigit = true;
  }
  return hasDigit ? value : Number.NaN;
}

function parseStudyCardRef(id: string): { surah: number; ayah: number } | null {
  const c1 = id.indexOf(":");
  if (c1 < 0) return null;
  const c2 = id.indexOf(":", c1 + 1);
  if (c2 < 0) {
    // Two-part "surah:ayah"
    const surah = parsePositiveIntSlice(id, 0, c1);
    const ayah = parsePositiveIntSlice(id, c1 + 1, id.length);
    return Number.isFinite(surah) && Number.isFinite(ayah) ? { surah, ayah } : null;
  }
  const c3 = id.indexOf(":", c2 + 1);
  if (id.startsWith("word:") && c3 >= 0) {
    const surah = parsePositiveIntSlice(id, c1 + 1, c2);
    const ayah = parsePositiveIntSlice(id, c2 + 1, c3);
    return Number.isFinite(surah) && Number.isFinite(ayah) ? { surah, ayah } : null;
  }
  if (id.startsWith("mutashabihat:") || id.startsWith("qiraat:") || id.startsWith("asbab:")) {
    const surah = parsePositiveIntSlice(id, c1 + 1, c2);
    const ayah = parsePositiveIntSlice(id, c2 + 1, c3 < 0 ? id.length : c3);
    return Number.isFinite(surah) && Number.isFinite(ayah) ? { surah, ayah } : null;
  }
  return null;
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

function parseStringArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
