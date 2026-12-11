import type { SQLiteBindValue } from "expo-sqlite";
import { recallTaskId } from "./matching-recalls";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { createEmptyCard } from "./scheduler";
import {
  ALL_NEW_CARD_SORT_ORDERS,
  ALL_NEW_REVIEW_ORDERS,
  ALL_TEST_MODES,
  ALL_WORD_TEST_MODES,
  ALL_REVIEW_SORT_ORDERS,
  DEFAULT_DECK_ENABLE_FUZZ,
  DEFAULT_DECK_ENABLE_SHORT_TERM,
  DEFAULT_DECK_DAILY_REVIEW_LIMIT,
  DEFAULT_ENABLED_MODES,
  DEFAULT_DECK_LEARNING_STEPS,
  DEFAULT_DECK_MAXIMUM_INTERVAL,
  DEFAULT_DECK_NEW_CARD_LIMIT,
  DEFAULT_DECK_RELEARNING_STEPS,
  DEFAULT_DECK_REQUEST_RETENTION,
  DEFAULT_WORD_TEST_MODES,
  DEFAULT_NEW_CARD_SORT_ORDER,
  DEFAULT_NEW_REVIEW_ORDER,
  DEFAULT_REVIEW_SORT_ORDER,
  MAX_DECK_MAXIMUM_INTERVAL,
  MAX_DECK_REQUEST_RETENTION,
  MIN_DECK_MAXIMUM_INTERVAL,
  MIN_DECK_DAILY_REVIEW_LIMIT,
  MIN_DECK_NEW_CARD_LIMIT,
  MIN_DECK_REQUEST_RETENTION,
  type DeckReviewSettings,
  type DeckCardListItem,
  type SchedulerStep,
  type StudyCardRow,
  type TestMode,
  type WordTestMode,
} from "./types";
import { putUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { dayIndexFromLocalDateKey as dayIndexFromDateKey, formatLocalDateKey, todayBounds } from "@/lib/date";
import { reviewDueCutoff } from "./review-transition";
import {
  ACTIVE_CARD_SQL,
  buildEmptyStudyCardRow,
  filterStudyRowsByDefaultDeckFilter,
  getAllMatchingSmartCardIdSet,
  getDueCardsForReview,
  getSmartCardContent,
  getSmartDeckStats,
  getSmartDeckTodayStats,
  isSmartDeckId,
  loadSmartCardContentBatch,
  materializeSmartDeckCards,
  migrateLegacyRetentionDecks,
  normalizeEnum,
  readDefaultDeckFilter,
  REVIEWABLE_CARD_SQL,
  SMART_DECK_IDS,
  splitTodayQueue,
  type DeckTodayStats,
  type DueCardsForReviewOptions,
  type SmartCardContent,
  type SmartDeckId,
  getSmartDeckCandidateCardIds,
} from "./smart-decks";
import { formatAyahRef, toArabicNumber } from "@/lib/arabic";
import { HIFZ_PAGES_DECK_ID, HIFZ_NEW_LINES_DECK_ID } from "@/lib/hifz/units";
import { MEANINGS_DECK_ID, rowWithDefaultStatus } from "./card-mutations";

export {
  MEANINGS_DECK_ID,
  isMeaningCardSaved,
  fetchMeaningCardDue,
  addMeaningCard,
  deleteStudyCard,
  deleteStudyCardRow,
  setStudyCardSuspended,
  setStudyCardBuried,
  setStudyCardMarked,
  resetStudyCardProgress,
  setStudyCardDueDate,
  putCardRow,
  restoreDeletedStudyCard,
  newStudyCardRow,
  insertNewStudyCard,
  insertNewStudyCardsBatch,
  putStudyLogRow,
  publishReviewLogged,
  type StartingSchedule,
  type StudyLogInput,
} from "./card-mutations";

type ReviewActivityDay = { date: string; count: number };

export function buildLocalReviewCounts(rows: { reviewed_at: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const reviewedAt = new Date(row.reviewed_at);
    if (Number.isNaN(reviewedAt.getTime())) continue;
    const key = formatLocalDateKey(reviewedAt);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function calculateLongestStreak(dateKeys: string[]): number {
  let maxStreak = 0;
  let runStreak = 0;
  let prevIndex: number | null = null;

  for (const dateKey of dateKeys) {
    const dayIndex = dayIndexFromDateKey(dateKey);
    runStreak = prevIndex !== null && dayIndex - prevIndex === 1 ? runStreak + 1 : 1;
    maxStreak = Math.max(maxStreak, runStreak);
    prevIndex = dayIndex;
  }

  return maxStreak;
}

/**
 * Raw review facts by local calendar day. Derived figures (memorized share, average per active day,
 * consistency) are defined once in lib/progress/metrics.ts; consistency comes from lib/habit, never
 * from review-day counts.
 */
export type ReviewStats = {
  activity: ReviewActivityDay[];
  activeDays: number;
  totalReviews: number;
};

const SMART_CARD_SQL = `deck_id IN (${Object.values(SMART_DECK_IDS)
  .map((id) => `'${id}'`)
  .join(", ")})`;
const NON_SMART_CARD_SQL = `NOT ${SMART_CARD_SQL}`;

/**
 * New word-meaning cards a day for a user who never stored the meanings deck's settings (SPEC 3.6).
 * It is read as a default, never written, so a device that has not synced yet cannot replace a rate
 * chosen on another device, and a fresh device has nothing of its own to restore over.
 */
const DEFAULT_MEANINGS_NEW_CARD_LIMIT = 5;
export const MUTASHABIHAT_DECK_ID = "mutashabihat";
const DECK_REVIEW_SETTINGS_PREFIX = "review_settings_";

function deckReviewSettingsKey(deckId: string): string {
  return `${DECK_REVIEW_SETTINGS_PREFIX}${deckId}`;
}

function clampNumber(value: unknown, fallback: number, min: number, max?: number, float = false): number {
  const n = typeof value === "number" ? value : (float ? parseFloat : parseInt)(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return max !== undefined ? Math.max(min, Math.min(max, n)) : Math.max(min, n);
}

const clampReviewLimit = (v: unknown) => clampNumber(v, DEFAULT_DECK_DAILY_REVIEW_LIMIT, MIN_DECK_DAILY_REVIEW_LIMIT);
const clampNewCardLimit = (v: unknown) => clampNumber(v, DEFAULT_DECK_NEW_CARD_LIMIT, MIN_DECK_NEW_CARD_LIMIT);
const clampRetention = (v: unknown) =>
  clampNumber(v, DEFAULT_DECK_REQUEST_RETENTION, MIN_DECK_REQUEST_RETENTION, MAX_DECK_REQUEST_RETENTION, true);
const clampMaximumInterval = (v: unknown) =>
  clampNumber(v, DEFAULT_DECK_MAXIMUM_INTERVAL, MIN_DECK_MAXIMUM_INTERVAL, MAX_DECK_MAXIMUM_INTERVAL);

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

const SCHEDULER_STEP_RE = /^\d+(?:\.\d+)?[mhd]$/;

function isSchedulerStep(value: string): value is SchedulerStep {
  return SCHEDULER_STEP_RE.test(value);
}

function normalizeStepList(value: unknown, fallback: readonly SchedulerStep[]): SchedulerStep[] {
  if (!Array.isArray(value)) return [...fallback];
  if (value.length === 0) return [];
  const valid = value.map((step) => String(step).trim()).filter(isSchedulerStep);
  return valid.length > 0 ? valid : [...fallback];
}

function normalizeModeList<T extends string>(value: unknown, allowed: readonly T[], fallback: readonly T[]): T[] {
  if (!Array.isArray(value)) return [...fallback];
  const valid = value.filter((mode): mode is T => allowed.includes(mode as T));
  return valid.length > 0 ? valid : [...fallback];
}

function normalizeDeckReviewSettings(value: unknown, fallback?: DeckReviewSettings): DeckReviewSettings {
  const raw = value && typeof value === "object" ? (value as Partial<DeckReviewSettings>) : {};
  return {
    dailyReviewLimit: clampReviewLimit(raw.dailyReviewLimit ?? fallback?.dailyReviewLimit),
    newCardsLimit: clampNewCardLimit(raw.newCardsLimit ?? fallback?.newCardsLimit),
    requestRetention: clampRetention(raw.requestRetention ?? fallback?.requestRetention),
    maximumInterval: clampMaximumInterval(raw.maximumInterval ?? fallback?.maximumInterval),
    enableFuzz: normalizeBoolean(raw.enableFuzz, fallback?.enableFuzz ?? DEFAULT_DECK_ENABLE_FUZZ),
    enableShortTerm: normalizeBoolean(raw.enableShortTerm, fallback?.enableShortTerm ?? DEFAULT_DECK_ENABLE_SHORT_TERM),
    learningSteps: normalizeStepList(raw.learningSteps, fallback?.learningSteps ?? DEFAULT_DECK_LEARNING_STEPS),
    relearningSteps: normalizeStepList(raw.relearningSteps, fallback?.relearningSteps ?? DEFAULT_DECK_RELEARNING_STEPS),
    newReviewOrder: normalizeEnum(
      raw.newReviewOrder,
      ALL_NEW_REVIEW_ORDERS,
      fallback?.newReviewOrder ?? DEFAULT_NEW_REVIEW_ORDER,
    ),
    reviewSortOrder: normalizeEnum(
      raw.reviewSortOrder,
      ALL_REVIEW_SORT_ORDERS,
      fallback?.reviewSortOrder ?? DEFAULT_REVIEW_SORT_ORDER,
    ),
    newCardSortOrder: normalizeEnum(
      raw.newCardSortOrder,
      ALL_NEW_CARD_SORT_ORDERS,
      fallback?.newCardSortOrder ?? DEFAULT_NEW_CARD_SORT_ORDER,
    ),
    testModes: normalizeModeList<TestMode>(raw.testModes, ALL_TEST_MODES, fallback?.testModes ?? DEFAULT_ENABLED_MODES),
    wordTestModes: normalizeModeList<WordTestMode>(
      raw.wordTestModes,
      ALL_WORD_TEST_MODES,
      fallback?.wordTestModes ?? DEFAULT_WORD_TEST_MODES,
    ),
  };
}

const LEGACY_REVIEW_LIMIT_KEY = "daily_review_limit";
const LEGACY_TEST_MODES_KEY = "flashcard_test_modes";
const LEGACY_WORD_TEST_MODES_KEY = "word_flashcard_test_modes";

/** The review settings from before decks had their own, read from the stored setting values. */
function legacyReviewSettings(stored: ReadonlyMap<string, string>): DeckReviewSettings {
  let testModes: TestMode[] = DEFAULT_ENABLED_MODES;
  let wordTestModes: WordTestMode[] = DEFAULT_WORD_TEST_MODES;
  const testModesValue = stored.get(LEGACY_TEST_MODES_KEY);
  const wordModesValue = stored.get(LEGACY_WORD_TEST_MODES_KEY);

  if (testModesValue) {
    try {
      testModes = normalizeModeList<TestMode>(JSON.parse(testModesValue), ALL_TEST_MODES, DEFAULT_ENABLED_MODES);
    } catch {}
  }
  if (wordModesValue) {
    try {
      wordTestModes = normalizeModeList<WordTestMode>(
        JSON.parse(wordModesValue),
        ALL_WORD_TEST_MODES,
        DEFAULT_WORD_TEST_MODES,
      );
    } catch {}
  }

  return {
    dailyReviewLimit: clampReviewLimit(stored.get(LEGACY_REVIEW_LIMIT_KEY)),
    newCardsLimit: DEFAULT_DECK_NEW_CARD_LIMIT,
    requestRetention: DEFAULT_DECK_REQUEST_RETENTION,
    maximumInterval: DEFAULT_DECK_MAXIMUM_INTERVAL,
    enableFuzz: DEFAULT_DECK_ENABLE_FUZZ,
    enableShortTerm: DEFAULT_DECK_ENABLE_SHORT_TERM,
    learningSteps: [...DEFAULT_DECK_LEARNING_STEPS],
    relearningSteps: [...DEFAULT_DECK_RELEARNING_STEPS],
    newReviewOrder: DEFAULT_NEW_REVIEW_ORDER,
    reviewSortOrder: DEFAULT_REVIEW_SORT_ORDER,
    newCardSortOrder: DEFAULT_NEW_CARD_SORT_ORDER,
    testModes,
    wordTestModes,
  };
}

/** Batch-read review settings for several decks in one SQLite round-trip. */
export async function readDecksReviewSettings(
  db: DatabaseExecutor,
  deckIds: readonly string[],
): Promise<Map<string, DeckReviewSettings>> {
  const result = new Map<string, DeckReviewSettings>();
  if (deckIds.length === 0) return result;
  const uniqueIds = [...new Set(deckIds)];
  const keys = [
    LEGACY_REVIEW_LIMIT_KEY,
    LEGACY_TEST_MODES_KEY,
    LEGACY_WORD_TEST_MODES_KEY,
    ...uniqueIds.map(deckReviewSettingsKey),
  ];
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
    keys,
  );
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const legacy = legacyReviewSettings(stored);
  for (const deckId of uniqueIds) {
    const fallback =
      deckId === MEANINGS_DECK_ID ? { ...legacy, newCardsLimit: DEFAULT_MEANINGS_NEW_CARD_LIMIT } : legacy;
    const deckValue = stored.get(deckReviewSettingsKey(deckId));
    if (!deckValue) {
      result.set(deckId, fallback);
      continue;
    }
    try {
      result.set(deckId, normalizeDeckReviewSettings(JSON.parse(deckValue), fallback));
    } catch {
      result.set(deckId, fallback);
    }
  }
  return result;
}

export async function readDeckReviewSettings(
  db: DatabaseExecutor,
  deckId: string | null | undefined,
): Promise<DeckReviewSettings> {
  // One read for the three shared settings and this deck's own. Home and Flashcards ask for every
  // deck's settings, and four reads per deck were a quarter of those screens' database calls.
  if (deckId) {
    const map = await readDecksReviewSettings(db, [deckId]);
    return map.get(deckId)!;
  }
  const keys = [LEGACY_REVIEW_LIMIT_KEY, LEGACY_TEST_MODES_KEY, LEGACY_WORD_TEST_MODES_KEY];
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
    keys,
  );
  return legacyReviewSettings(new Map(rows.map((row) => [row.key, row.value])));
}

export async function writeDeckReviewSettings(
  db: AppDatabase,
  deckId: string,
  settings: Partial<DeckReviewSettings>,
): Promise<void> {
  const normalized = normalizeDeckReviewSettings(settings);
  await writeUserSetting(db, deckReviewSettingsKey(deckId), JSON.stringify(normalized));
}

/** writeDeckReviewSettings with the caller's executor, so the setting and its upload commit with the caller's other writes. */
export async function putDeckReviewSettings(
  db: DatabaseExecutor,
  deckId: string,
  settings: Partial<DeckReviewSettings>,
): Promise<void> {
  await putUserSetting(db, deckReviewSettingsKey(deckId), JSON.stringify(normalizeDeckReviewSettings(settings)));
}

// ─── Query helpers ───────────────────────────────────────────

export type TodayDeckReviewCounts = Readonly<{ total: number; newCount: number }>;

/**
 * Cards studied today, split into total and newly-introduced (state = 0) in a single query.
 * CROSS JOIN forces SQLite to drive from study_log(reviewed_at) (only today's rows) into
 * study_cards(id) PK lookups instead of scanning all cards of a deck first.
 */
export async function readDecksTodayReviewedCounts(
  db: DatabaseExecutor,
  deckIds?: readonly string[],
): Promise<Map<string, TodayDeckReviewCounts>> {
  const { start, end } = todayBounds();
  const hasDeckFilter = deckIds !== undefined && deckIds.length > 0;
  if (deckIds !== undefined && deckIds.length === 0) return new Map();
  const uniqueDecks = hasDeckFilter ? [...new Set(deckIds)] : [];
  const rows = await db.getAllAsync<{ card_id: string; deck_id: string; is_new: number }>(
    `SELECT sl.card_id, sc.deck_id, MAX(CASE WHEN sl.state = 0 THEN 1 ELSE 0 END) AS is_new
       FROM study_log sl
       CROSS JOIN study_cards sc ON sc.id = sl.card_id
      WHERE sl.reviewed_at >= ? AND sl.reviewed_at < ?
        AND sc.deleted_at IS NULL
        ${hasDeckFilter ? `AND sc.deck_id IN (${uniqueDecks.map(() => "?").join(", ")})` : ""}
      GROUP BY sl.card_id, sc.deck_id`,
    hasDeckFilter ? [start, end, ...uniqueDecks] : [start, end],
  );
  const totalByDeck = new Map<string, Set<string>>();
  const newByDeck = new Map<string, Set<string>>();
  for (const row of rows) {
    const logicalId = row.deck_id === SMART_DECK_IDS.mutashabihat ? recallTaskId(row.card_id) : row.card_id;
    let totalSet = totalByDeck.get(row.deck_id);
    if (!totalSet) {
      totalSet = new Set();
      totalByDeck.set(row.deck_id, totalSet);
    }
    totalSet.add(logicalId);
    if (row.is_new) {
      let newSet = newByDeck.get(row.deck_id);
      if (!newSet) {
        newSet = new Set();
        newByDeck.set(row.deck_id, newSet);
      }
      newSet.add(logicalId);
    }
  }
  const counts = new Map<string, TodayDeckReviewCounts>();
  for (const [deckId, totalSet] of totalByDeck) {
    counts.set(deckId, { total: totalSet.size, newCount: newByDeck.get(deckId)?.size ?? 0 });
  }
  return counts;
}

/**
 * Cards studied today. A card counts once however many learning steps or Again presses it took, so
 * learning one new card does not use up several places in the daily limit.
 */
async function getTodayReviewedCount(db: DatabaseExecutor, deckId?: string, newOnly = false): Promise<number> {
  if (deckId) {
    const counts = await readDecksTodayReviewedCounts(db, [deckId]);
    const entry = counts.get(deckId);
    return newOnly ? (entry?.newCount ?? 0) : (entry?.total ?? 0);
  }
  const { start, end } = todayBounds();
  const rows = await db.getAllAsync<{ card_id: string; deck_id: string }>(
    `SELECT DISTINCT sl.card_id, sc.deck_id
       FROM study_log sl
       CROSS JOIN study_cards sc ON sc.id = sl.card_id
      WHERE sl.reviewed_at >= ? AND sl.reviewed_at < ?
        AND sc.deleted_at IS NULL
        ${newOnly ? "AND sl.state = 0" : ""}`,
    [start, end],
  );
  return new Set(
    rows.map((row) => (row.deck_id === SMART_DECK_IDS.mutashabihat ? recallTaskId(row.card_id) : row.card_id)),
  ).size;
}

export async function getRemainingReviewLimit(
  db: DatabaseExecutor,
  deckId: string | undefined,
  limit: number,
): Promise<number> {
  return Math.max(0, clampReviewLimit(limit) - (await getTodayReviewedCount(db, deckId)));
}

export type DeckQueueOptions = Exclude<DueCardsForReviewOptions, number> & { limit: number; newCardsLimit: number };

/** Compute a deck's queue options from preloaded today counts without querying SQLite again. */
export function deckQueueOptionsFromCounts(
  settings: DeckReviewSettings,
  counts: TodayDeckReviewCounts | undefined,
): DeckQueueOptions | null {
  const limit = Math.max(0, clampReviewLimit(settings.dailyReviewLimit) - (counts?.total ?? 0));
  if (limit <= 0) return null;
  return {
    limit,
    newCardsLimit: Math.max(0, settings.newCardsLimit - (counts?.newCount ?? 0)),
    newReviewOrder: settings.newReviewOrder,
    reviewSortOrder: settings.reviewSortOrder,
    newCardSortOrder: settings.newCardSortOrder,
  };
}

/**
 * One deck's queue options for the rest of today: its review limit less the cards studied today and
 * its new-card limit less the new cards introduced today, so neither limit restarts with each
 * session. Null once the daily review limit is used up.
 */
export async function getDeckQueueOptions(
  db: DatabaseExecutor,
  deckId: string,
  settings: DeckReviewSettings,
): Promise<DeckQueueOptions | null> {
  const counts = await readDecksTodayReviewedCounts(db, [deckId]);
  return deckQueueOptionsFromCounts(settings, counts.get(deckId));
}

export type ReviewQueueItem = { card: StudyCardRow; settings: DeckReviewSettings };

/** The decks Home lists, in its order. Review all and the Home due headline cover exactly these. */
export const REVIEW_DECK_IDS: readonly string[] = [...Object.values(SMART_DECK_IDS), MEANINGS_DECK_ID];

/**
 * The cards a review session loads, each paired with its own deck's review settings, so grading,
 * interval previews and test modes follow the card's deck in Review all as in a single deck. Review
 * all is every deck's own queue in turn, with that deck's limits, so it offers what the deck rows
 * count, including new smart-deck cards that have no row yet.
 */
export async function loadReviewQueue(db: AppDatabase, deckId?: string): Promise<ReviewQueueItem[]> {
  if (!deckId) {
    const [allSettings, allTodayCounts] = await Promise.all([
      readDecksReviewSettings(db, REVIEW_DECK_IDS),
      readDecksTodayReviewedCounts(db, REVIEW_DECK_IDS),
    ]);
    const queue: ReviewQueueItem[] = [];
    for (const id of REVIEW_DECK_IDS) {
      const settings = allSettings.get(id)!;
      const options = deckQueueOptionsFromCounts(settings, allTodayCounts.get(id));
      if (!options) continue;
      if (isSmartDeckId(id)) {
        await materializeSmartDeckCards(db, id, options.limit, options.newCardsLimit);
      }
      const rows = await getDueCardsForReview(db, id, options);
      for (let i = 0; i < rows.length; i++) queue.push({ card: rows[i], settings });
    }
    return queue;
  }
  const settings = await readDeckReviewSettings(db, deckId);
  const options = await getDeckQueueOptions(db, deckId, settings);
  if (!options) return [];
  if (isSmartDeckId(deckId)) {
    await materializeSmartDeckCards(db, deckId, options.limit, options.newCardsLimit);
  }
  const rows = await getDueCardsForReview(db, deckId, options);
  return rows.map((card) => ({ card, settings }));
}

async function countStudyCards(
  db: AppDatabase,
  deckId: string | undefined,
  statKey: "due" | "total" | "newCount",
  whereSql: string,
  params: SQLiteBindValue[],
): Promise<number> {
  if (isSmartDeckId(deckId)) return (await getSmartDeckStats(db, deckId))[statKey];
  if (deckId) {
    // Meanings deck cards are never hidden by the default deck filter; count directly in SQL.
    if (deckId === MEANINGS_DECK_ID || (await readDefaultDeckFilter(db)).type === "all") {
      const row = await db.getFirstAsync<{ c: number }>(
        `SELECT COUNT(*) AS c FROM study_cards WHERE deck_id = ? AND ${whereSql}`,
        [deckId, ...params],
      );
      return row?.c ?? 0;
    }
    const rows = await db.getAllAsync<{ id: string; deck_id: string }>(
      `SELECT id, deck_id FROM study_cards WHERE deck_id = ? AND ${whereSql}`,
      [deckId, ...params],
    );
    return (await filterStudyRowsByDefaultDeckFilter(db, rows)).length;
  }
  const [nonSmartRows, smartRows] = await Promise.all([
    db.getAllAsync<{ id: string; deck_id: string }>(
      `SELECT id, deck_id FROM study_cards WHERE ${NON_SMART_CARD_SQL} AND ${whereSql}`,
      params,
    ),
    db.getAllAsync<{ id: string; deck_id: string }>(
      `SELECT id, deck_id FROM study_cards WHERE ${SMART_CARD_SQL} AND ${whereSql}`,
      params,
    ),
  ]);
  const relevantSmartDecks = Array.from(
    new Set(smartRows.map((row) => row.deck_id).filter(isSmartDeckId)),
  ) as SmartDeckId[];
  const [filteredNonSmart, matchingSmartIds] = await Promise.all([
    nonSmartRows.length > 0 ? filterStudyRowsByDefaultDeckFilter(db, nonSmartRows) : Promise.resolve([]),
    relevantSmartDecks.length > 0
      ? getAllMatchingSmartCardIdSet(db, relevantSmartDecks)
      : Promise.resolve(new Set<string>()),
  ]);
  let smartCount = 0;
  for (const row of smartRows) if (matchingSmartIds.has(row.id)) smartCount++;
  return filteredNonSmart.length + smartCount;
}

export async function getDueCount(db: AppDatabase, deckId?: string): Promise<number> {
  const now = new Date().toISOString();
  const dueCutoff = reviewDueCutoff();
  return countStudyCards(db, deckId, "due", `due <= ? AND ${REVIEWABLE_CARD_SQL}`, [dueCutoff, now]);
}

/**
 * A deck's queue for the rest of today as Home's deck row shows it: new, learning and review cards
 * (`dueCount` is learning plus review), what the daily limit holds back, and the deck's size for the
 * empty-deck checks. Review all loads exactly these queues (loadReviewQueue).
 */
export async function getDeckTodayStats(
  db: AppDatabase,
  deckId: string,
  settingsOrLimit: DeckReviewSettings | number,
): Promise<{
  total: number;
  dueCount: number;
  newCount: number;
  learningCount: number;
  reviewCount: number;
  heldBack: number;
}> {
  const settings =
    typeof settingsOrLimit === "number"
      ? normalizeDeckReviewSettings({ dailyReviewLimit: settingsOrLimit })
      : normalizeDeckReviewSettings(settingsOrLimit);
  const options = await getDeckQueueOptions(db, deckId, settings);

  let stats: DeckTodayStats;
  if (isSmartDeckId(deckId)) {
    stats = await getSmartDeckTodayStats(db, deckId, options);
  } else {
    // The last read is every due learning and review card, uncapped, for what the limit holds back.
    const [total, queued, due] = await Promise.all([
      getTotalCardCount(db, deckId),
      options ? getDueCardsForReview(db, deckId, options) : [],
      getDueCardsForReview(db, deckId, { limit: 0, newCardsLimit: 0 }),
    ]);
    stats = splitTodayQueue(total, queued, due);
  }
  return {
    total: stats.total,
    dueCount: stats.due,
    newCount: stats.newCount,
    learningCount: stats.learningCount,
    reviewCount: stats.reviewCount,
    heldBack: stats.heldBack,
  };
}

export async function getTotalCardCount(db: AppDatabase, deckId?: string): Promise<number> {
  return countStudyCards(db, deckId, "total", ACTIVE_CARD_SQL, []);
}

async function countAyahCards(db: AppDatabase, memorizedOnly: boolean): Promise<number> {
  await migrateLegacyRetentionDecks(db);
  const filter = await readDefaultDeckFilter(db);
  const whereSql = `deleted_at IS NULL
        ${memorizedOnly ? "AND (reps > 0 OR last_review IS NOT NULL)" : ""}
        AND id NOT LIKE 'word:%'
        AND (${NON_SMART_CARD_SQL} OR deck_id = ?)`;
  if (filter.type === "all") {
    const row = await db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM study_cards WHERE ${whereSql}`, [
      SMART_DECK_IDS.retention,
    ]);
    return row?.c ?? 0;
  }
  const rows = await db.getAllAsync<{ id: string; deck_id: string }>(
    `SELECT id, deck_id FROM study_cards WHERE ${whereSql}`,
    [SMART_DECK_IDS.retention],
  );
  return (await filterStudyRowsByDefaultDeckFilter(db, rows)).length;
}

export const getTotalAyahCardCount = (db: AppDatabase) => countAyahCards(db, false);
export const getMemorizedAyahCardCount = (db: AppDatabase) => countAyahCards(db, true);

export async function getNewCount(db: AppDatabase, deckId?: string): Promise<number> {
  const now = new Date().toISOString();
  return countStudyCards(db, deckId, "newCount", `state = 0 AND ${REVIEWABLE_CARD_SQL}`, [now]);
}

/**
 * The flashcard summary's next review: the earliest card the flashcard queues will show. Hifz page,
 * half-page, seam, gap and chunk cards are reviewed in the hifz flows, and a chunk past its day
 * keeps a due date no flow shows (SBQ-03), so their decks are left out. `deckIds` limits it to those
 * decks: the widget asks about Retention alone for an ayah plan, a session about its own decks.
 */
export async function getNextEligibleReviewDate(
  db: DatabaseExecutor,
  deckIds?: readonly string[],
): Promise<string | null> {
  if (deckIds && deckIds.length === 0) return null;
  type EligibleRow = { id: string; deck_id: string; due: string; buried_until: string | null };
  const rows = await db.getAllAsync<EligibleRow>(
    `SELECT id, deck_id, due, buried_until
       FROM study_cards
      WHERE deleted_at IS NULL
        AND suspended_at IS NULL
        AND deck_id NOT IN (?, ?)
        ${deckIds ? `AND deck_id IN (${deckIds.map(() => "?").join(", ")})` : ""}
      ORDER BY due ASC`,
    [HIFZ_PAGES_DECK_ID, HIFZ_NEW_LINES_DECK_ID, ...(deckIds ?? [])],
  );
  if (rows.length === 0) return null;
  const rawNonSmart: EligibleRow[] = [];
  const rawSmart: EligibleRow[] = [];
  const smartDeckSet = new Set<SmartDeckId>();
  for (const row of rows) {
    if (isSmartDeckId(row.deck_id)) {
      rawSmart.push(row);
      smartDeckSet.add(row.deck_id);
    } else {
      rawNonSmart.push(row);
    }
  }
  const [nonSmartRows, matchingSmartIds] = await Promise.all([
    rawNonSmart.length > 0 ? filterStudyRowsByDefaultDeckFilter(db, rawNonSmart) : Promise.resolve([]),
    smartDeckSet.size > 0 ? getAllMatchingSmartCardIdSet(db, [...smartDeckSet]) : Promise.resolve(new Set<string>()),
  ]);
  let earliest: string | null = null;
  for (const row of nonSmartRows) {
    const eligible = getReviewEligibleAt(row);
    if (earliest === null || eligible < earliest) earliest = eligible;
  }
  for (const row of rawSmart) {
    if (!matchingSmartIds.has(row.id)) continue;
    const eligible = getReviewEligibleAt(row);
    if (earliest === null || eligible < earliest) earliest = eligible;
  }
  return earliest;
}

function getReviewEligibleAt(row: { due: string; buried_until: string | null }): string {
  return row.buried_until && row.buried_until > row.due ? row.buried_until : row.due;
}

type WordListInfo = {
  word_arabic: string | null;
  translation_en: string | null;
  meaning_word: string | null;
  meaning_ar: string | null;
  arabic_word: string | null;
};

/**
 * Bulk-load word translations, Arabic meanings (bundled + custom) and i'rab word text for all word
 * cards in a list, eliminating the 6 queries-per-card N+1 loop on the meanings deck.
 */
async function loadWordListLookup(
  db: DatabaseExecutor,
  cardIds: readonly string[],
): Promise<{ ayahs: Map<string, AyahListInfo>; words: Map<string, WordListInfo> } | null> {
  const uniqueWords = new Map<string, { surah: number; ayah: number; wordPos: number }>();
  const uniqueAyahs = new Map<string, { surah: number; ayah: number }>();
  for (const id of cardIds) {
    const parsed = parseStudyCardId(id);
    if (parsed?.kind === "word" && parsed.wordPos) {
      const wKey = `${parsed.surah}:${parsed.ayah}:${parsed.wordPos}`;
      if (!uniqueWords.has(wKey)) {
        uniqueWords.set(wKey, { surah: parsed.surah, ayah: parsed.ayah, wordPos: parsed.wordPos });
      }
      const aKey = `${parsed.surah}:${parsed.ayah}`;
      if (!uniqueAyahs.has(aKey)) {
        uniqueAyahs.set(aKey, { surah: parsed.surah, ayah: parsed.ayah });
      }
    }
  }
  if (uniqueWords.size === 0) return null;

  const ayahs = new Map<string, AyahListInfo>();
  const ayahList = [...uniqueAyahs.values()];
  const AYAH_BATCH = 400; // 400 * 2 = 800 params < 999
  for (let i = 0; i < ayahList.length; i += AYAH_BATCH) {
    const batch = ayahList.slice(i, i + AYAH_BATCH);
    const valuesSql = batch.map(() => "(?, ?)").join(", ");
    const params: number[] = [];
    for (const a of batch) params.push(a.surah, a.ayah);
    const fetched = await db.getAllAsync<AyahListInfo & { surah: number; ayah: number }>(
      `SELECT q.surah, q.ayah, q.text_uthmani, q.text_search, s.name_arabic, s.name_english, t.text_en
         FROM quran_text q
         JOIN surahs s ON s.number = q.surah
         LEFT JOIN translations t ON t.surah = q.surah AND t.ayah = q.ayah
        WHERE (q.surah, q.ayah) IN (VALUES ${valuesSql})`,
      params,
    );
    for (const row of fetched) ayahs.set(`${row.surah}:${row.ayah}`, row);
  }

  const words = new Map<string, WordListInfo>();
  const ensure = (k: string): WordListInfo => {
    let entry = words.get(k);
    if (!entry) {
      entry = { word_arabic: null, translation_en: null, meaning_word: null, meaning_ar: null, arabic_word: null };
      words.set(k, entry);
    }
    return entry;
  };

  const wordList = [...uniqueWords.values()];
  const WORD_BATCH = 300; // 300 * 3 = 900 params < 999
  for (let i = 0; i < wordList.length; i += WORD_BATCH) {
    const batch = wordList.slice(i, i + WORD_BATCH);
    const valuesSql = batch.map(() => "(?, ?, ?)").join(", ");
    const params: number[] = [];
    for (const w of batch) params.push(w.surah, w.ayah, w.wordPos);
    const [wtRows, wmRows, uwmRows, wiRows] = await Promise.all([
      db.getAllAsync<{
        surah: number;
        ayah: number;
        word_pos: number;
        word_arabic: string | null;
        translation_en: string | null;
      }>(
        `SELECT surah, ayah, word_pos, word_arabic, translation_en FROM word_translations WHERE (surah, ayah, word_pos) IN (VALUES ${valuesSql})`,
        params,
      ),
      db.getAllAsync<{ surah: number; ayah: number; word_pos: number; word: string | null; meaning: string | null }>(
        `SELECT surah, ayah, word_pos, word, meaning FROM word_meanings_ar WHERE (surah, ayah, word_pos) IN (VALUES ${valuesSql})`,
        params,
      ),
      db.getAllAsync<{ surah: number; ayah: number; word_pos: number; word: string | null; meaning: string | null }>(
        `SELECT surah, ayah, word_pos, word, meaning FROM user_word_meanings WHERE (surah, ayah, word_pos) IN (VALUES ${valuesSql})`,
        params,
      ),
      db.getAllAsync<{ surah: number; ayah: number; word_pos: number; arabic_word: string | null }>(
        `SELECT surah, ayah, word_pos, arabic_word FROM word_irab WHERE (surah, ayah, word_pos) IN (VALUES ${valuesSql})`,
        params,
      ),
    ]);
    for (const row of wtRows) {
      const e = ensure(`${row.surah}:${row.ayah}:${row.word_pos}`);
      e.word_arabic = row.word_arabic;
      e.translation_en = row.translation_en;
    }
    for (const row of uwmRows) {
      const e = ensure(`${row.surah}:${row.ayah}:${row.word_pos}`);
      e.meaning_word = row.word;
      e.meaning_ar = row.meaning;
    }
    for (const row of wmRows) {
      const e = ensure(`${row.surah}:${row.ayah}:${row.word_pos}`);
      if (row.word && row.word.length > 0) e.meaning_word = row.word;
      if (row.meaning !== null && row.meaning.trim() !== "") e.meaning_ar = row.meaning;
    }
    for (const row of wiRows) {
      ensure(`${row.surah}:${row.ayah}:${row.word_pos}`).arabic_word = row.arabic_word;
    }
  }
  return { ayahs, words };
}

export async function getDeckCardsForList(db: AppDatabase, deckId: string): Promise<DeckCardListItem[]> {
  if (isSmartDeckId(deckId)) {
    if (deckId === SMART_DECK_IDS.retention) {
      await migrateLegacyRetentionDecks(db);
    }
    const [candidateIds, existingRows] = await Promise.all([
      getSmartDeckCandidateCardIds(db, deckId),
      db.getAllAsync<StudyCardRow>("SELECT * FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL", [deckId]),
    ]);
    const rowById = new Map(existingRows.map((row) => [row.id, rowWithDefaultStatus(row)]));
    const now = new Date();
    const emptyCard = createEmptyCard(now);
    const nowIso = now.toISOString();
    const items: DeckCardListItem[] = [];
    const [ayahLookup, smartContentLookup] = await Promise.all([
      loadAyahListLookup(db, candidateIds),
      loadSmartCardContentBatch(db, deckId, candidateIds),
    ]);
    for (const id of candidateIds) {
      const row = rowById.get(id) ?? buildEmptyStudyCardRow(id, deckId, nowIso, emptyCard, nowIso);
      items.push(await decorateDeckCardListItem(db, row, !rowById.has(id), ayahLookup, smartContentLookup, null));
    }
    return items;
  }

  const rows = await db.getAllAsync<StudyCardRow>(
    "SELECT * FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, id ASC",
    [deckId],
  );
  const filteredRows = deckId === MEANINGS_DECK_ID ? rows : await filterStudyRowsByDefaultDeckFilter(db, rows);
  const filteredIds = filteredRows.map((row) => row.id);
  const [ayahLookup, wordLookup] = await Promise.all([
    loadAyahListLookup(db, filteredIds),
    loadWordListLookup(db, filteredIds),
  ]);
  const items: DeckCardListItem[] = [];
  for (const row of filteredRows) {
    items.push(await decorateDeckCardListItem(db, rowWithDefaultStatus(row), false, ayahLookup, null, wordLookup));
  }
  return items;
}

type AyahListInfo = {
  text_uthmani: string;
  text_search: string | null;
  name_arabic: string;
  name_english: string;
  text_en: string | null;
};

/**
 * Ayah text, surah names and translation for every ayah, in one query. The retention deck lists up
 * to 6,236 ayah cards, and three single-row queries per card on the serialized connection kept the
 * card list loading for many seconds. Loaded only when the list holds ayah cards.
 */
async function loadAyahListLookup(db: DatabaseExecutor, cardIds: string[]): Promise<Map<string, AyahListInfo> | null> {
  if (!cardIds.some((id) => parseStudyCardId(id)?.kind === "ayah")) return null;
  const rows = await db.getAllAsync<AyahListInfo & { surah: number; ayah: number }>(
    `SELECT q.surah, q.ayah, q.text_uthmani, q.text_search, s.name_arabic, s.name_english, t.text_en
       FROM quran_text q
       JOIN surahs s ON s.number = q.surah
       LEFT JOIN translations t ON t.surah = q.surah AND t.ayah = q.ayah`,
  );
  return new Map(rows.map((row) => [`${row.surah}:${row.ayah}`, row]));
}

async function decorateDeckCardListItem(
  db: DatabaseExecutor,
  row: StudyCardRow,
  isVirtual: boolean,
  ayahLookup: Map<string, AyahListInfo> | null = null,
  smartContentLookup: Map<string, SmartCardContent> | null = null,
  wordLookup: { ayahs: Map<string, AyahListInfo>; words: Map<string, WordListInfo> } | null = null,
): Promise<DeckCardListItem> {
  const normalizedRow = rowWithDefaultStatus(row);
  const smartContent = smartContentLookup
    ? (smartContentLookup.get(normalizedRow.id) ?? null)
    : await getSmartCardContent(db, normalizedRow.id);
  if (smartContent?.targetRef) {
    const ref = smartContent.targetRef;
    const reference = `${ref.surah}:${ref.ayah}`;
    const title = `${reference} · ${ref.surahNameEn}`;
    const preview =
      smartContent.promptUthmani ?? smartContent.asbabOccasions?.[0] ?? smartContent.cue ?? ref.textUthmani;
    const searchText = [
      normalizedRow.id,
      reference,
      ref.surahNameAr,
      ref.surahNameEn,
      ref.textUthmani,
      ref.textClean,
      smartContent.cue,
      smartContent.promptUthmani,
      smartContent.hiddenAnswerUthmani,
      smartContent.qiraatText,
      ...(smartContent.qiraatGroup ?? []),
      ...(smartContent.asbabOccasions ?? []),
      ...(smartContent.asbabGroup ?? []),
    ]
      .filter(Boolean)
      .join(" ");
    return {
      ...normalizedRow,
      reference,
      title,
      subtitle: ref.surahNameAr,
      titleAr: formatAyahRef(true, ref.surah, ref.ayah),
      subtitleAr: ref.surahNameAr,
      preview,
      searchText,
      kind: "smart",
      isVirtual,
    };
  }

  const parsed = parseStudyCardId(normalizedRow.id);
  if (!parsed) {
    return {
      ...normalizedRow,
      reference: normalizedRow.id,
      title: normalizedRow.id,
      subtitle: normalizedRow.deck_id,
      titleAr: normalizedRow.id,
      subtitleAr: normalizedRow.deck_id,
      preview: "",
      searchText: `${normalizedRow.id} ${normalizedRow.deck_id}`,
      kind: "ayah",
      isVirtual,
    };
  }

  const cached =
    parsed.kind === "ayah"
      ? ayahLookup?.get(`${parsed.surah}:${parsed.ayah}`)
      : wordLookup?.ayahs.get(`${parsed.surah}:${parsed.ayah}`);
  const [ayahRow, surahRow, translationRow] = cached
    ? [cached, cached, cached.text_en == null ? null : { text_en: cached.text_en }]
    : wordLookup
      ? [null, null, null]
      : await Promise.all([
          db.getFirstAsync<{ text_uthmani: string; text_search: string | null }>(
            "SELECT text_uthmani, text_search FROM quran_text WHERE surah = ? AND ayah = ?",
            [parsed.surah, parsed.ayah],
          ),
          db.getFirstAsync<{ name_arabic: string; name_english: string }>(
            "SELECT name_arabic, name_english FROM surahs WHERE number = ?",
            [parsed.surah],
          ),
          db.getFirstAsync<{ text_en: string }>("SELECT text_en FROM translations WHERE surah = ? AND ayah = ?", [
            parsed.surah,
            parsed.ayah,
          ]),
        ]);

  const commonSearch = [
    surahRow?.name_arabic,
    surahRow?.name_english,
    ayahRow?.text_uthmani,
    ayahRow?.text_search,
    translationRow?.text_en,
  ];
  if (parsed.kind === "word" && parsed.wordPos) {
    const cachedWord = wordLookup?.words.get(`${parsed.surah}:${parsed.ayah}:${parsed.wordPos}`);
    const [wordRow, wordMeaningRow, wordIrabRow] = wordLookup
      ? [
          cachedWord ? { word_arabic: cachedWord.word_arabic, translation_en: cachedWord.translation_en } : null,
          cachedWord ? { word: cachedWord.meaning_word, meaning: cachedWord.meaning_ar } : null,
          cachedWord ? { arabic_word: cachedWord.arabic_word } : null,
        ]
      : await Promise.all([
          db.getFirstAsync<{ word_arabic: string | null; translation_en: string | null }>(
            "SELECT word_arabic, translation_en FROM word_translations WHERE surah = ? AND ayah = ? AND word_pos = ?",
            [parsed.surah, parsed.ayah, parsed.wordPos],
          ),
          db.getFirstAsync<{ word: string | null; meaning: string | null }>(
            `SELECT
               COALESCE(NULLIF(base.word, ''), custom.word) AS word,
               CASE
                 WHEN base.meaning IS NOT NULL AND TRIM(base.meaning) != '' THEN base.meaning
                 ELSE custom.meaning
               END AS meaning
             FROM (SELECT ? AS surah, ? AS ayah, ? AS word_pos) key
             LEFT JOIN word_meanings_ar base
               ON base.surah = key.surah AND base.ayah = key.ayah AND base.word_pos = key.word_pos
             LEFT JOIN user_word_meanings custom
               ON custom.surah = key.surah AND custom.ayah = key.ayah AND custom.word_pos = key.word_pos`,
            [parsed.surah, parsed.ayah, parsed.wordPos],
          ),
          db.getFirstAsync<{ arabic_word: string | null }>(
            "SELECT arabic_word FROM word_irab WHERE surah = ? AND ayah = ? AND word_pos = ?",
            [parsed.surah, parsed.ayah, parsed.wordPos],
          ),
        ]);
    const reference = `${parsed.surah}:${parsed.ayah}:${parsed.wordPos}`;
    const word = wordIrabRow?.arabic_word ?? wordMeaningRow?.word ?? wordRow?.word_arabic ?? reference;
    const preview = wordMeaningRow?.meaning ?? wordRow?.translation_en ?? ayahRow?.text_uthmani ?? "";
    const searchText = [
      normalizedRow.id,
      reference,
      word,
      preview,
      wordRow?.translation_en,
      wordMeaningRow?.meaning,
      ...commonSearch,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      ...normalizedRow,
      reference,
      title: word,
      subtitle: `${surahRow?.name_english ?? parsed.surah} · ${parsed.surah}:${parsed.ayah}`,
      titleAr: word,
      subtitleAr: `${surahRow?.name_arabic ?? toArabicNumber(parsed.surah)}، ${formatAyahRef(true, parsed.surah, parsed.ayah)}`,
      preview,
      searchText,
      kind: "word",
      isVirtual,
    };
  }

  const reference = `${parsed.surah}:${parsed.ayah}`;
  const preview = ayahRow?.text_uthmani ?? "";
  return {
    ...normalizedRow,
    reference,
    title: reference,
    subtitle: surahRow?.name_english ?? "",
    titleAr: formatAyahRef(true, parsed.surah, parsed.ayah),
    subtitleAr: surahRow?.name_arabic ?? "",
    preview,
    searchText: [normalizedRow.id, reference, ...commonSearch].filter(Boolean).join(" "),
    kind: "ayah",
    isVirtual,
  };
}

function parseStudyCardId(
  cardId: string,
): { kind: "ayah" | "word"; surah: number; ayah: number; wordPos?: number } | null {
  const parts = cardId.split(":");
  if (parts[0] === "word" && parts.length >= 4) {
    const surah = parseInt(parts[1], 10);
    const ayah = parseInt(parts[2], 10);
    const wordPos = parseInt(parts[3], 10);
    return Number.isFinite(surah) && Number.isFinite(ayah) && Number.isFinite(wordPos)
      ? { kind: "word", surah, ayah, wordPos }
      : null;
  }
  if (parts.length >= 2) {
    const surah = parseInt(parts[0], 10);
    const ayah = parseInt(parts[1], 10);
    return Number.isFinite(surah) && Number.isFinite(ayah) ? { kind: "ayah", surah, ayah } : null;
  }
  return null;
}

export async function getReviewStats(db: DatabaseExecutor, activityDays = 90): Promise<ReviewStats> {
  // Bucket standard UTC ISO timestamps into 1-hour intervals (whole-hour timezones) or 1-minute
  // intervals (fractional-hour timezones like UTC+5:30 / UTC+5:45) in SQL so every instant in a
  // bucket maps to the exact same local calendar day, avoiding 15k+ row transfers and Date parses.
  const wholeHourTz =
    new Date(2026, 0, 1).getTimezoneOffset() % 60 === 0 && new Date(2026, 6, 1).getTimezoneOffset() % 60 === 0;
  const bucketExpr = wholeHourTz
    ? "CASE WHEN length(reviewed_at) >= 20 AND substr(reviewed_at, -1) = 'Z' THEN substr(reviewed_at, 1, 13) || ':00:00Z' ELSE reviewed_at END"
    : "CASE WHEN length(reviewed_at) >= 20 AND substr(reviewed_at, -1) = 'Z' THEN substr(reviewed_at, 1, 16) || ':00Z' ELSE reviewed_at END";
  const rows = await db.getAllAsync<{ bucket: string; cnt: number }>(
    `SELECT ${bucketExpr} AS bucket, COUNT(*) AS cnt FROM study_log GROUP BY 1`,
  );
  const counts = new Map<string, number>();
  let totalReviews = 0;
  for (const row of rows) {
    const reviewedAt = new Date(row.bucket);
    if (Number.isNaN(reviewedAt.getTime())) continue;
    const key = formatLocalDateKey(reviewedAt);
    counts.set(key, (counts.get(key) ?? 0) + row.cnt);
    totalReviews += row.cnt;
  }
  const dateKeys = [...counts.keys()].sort();

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayIndex = dayIndexFromDateKey(formatLocalDateKey(today));
  const start = new Date(today);
  start.setDate(start.getDate() - Math.max(activityDays - 1, 0));
  const startIndex = dayIndexFromDateKey(formatLocalDateKey(start));

  const activity = dateKeys
    .filter((dateKey) => {
      const dayIndex = dayIndexFromDateKey(dateKey);
      return dayIndex >= startIndex && dayIndex <= todayIndex;
    })
    .map((date) => ({ date, count: counts.get(date) ?? 0 }));

  const activeDays = dateKeys.length;

  return { activity, activeDays, totalReviews };
}
