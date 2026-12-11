import { loadSurahNameMap } from "@/lib/database/quran-metadata";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import {
  getDueCount,
  getNewCount,
  getTotalCardCount,
  MEANINGS_DECK_ID,
  MUTASHABIHAT_DECK_ID,
} from "@/lib/fsrs/queries";
import { reviewDueCutoff } from "@/lib/fsrs/review-transition";
import {
  getSmartDeckStats,
  migrateLegacyRetentionDecks,
  readSmartDeckFilters,
  SMART_DECK_IDS,
  type SmartDeckCardStatRow,
  type SmartDeckId,
} from "@/lib/fsrs/smart-decks";
import { readHabitSettings } from "@/lib/habit/settings";
import { HIFZ_PAGES_DECK_ID, parsePageUnit } from "@/lib/hifz/units";
import { readDailyDeckIds } from "@/lib/study/daily-decks";

export type ProfileSurahProgress = {
  surah: number;
  nameArabic: string;
  nameEnglish: string;
  totalCards: number;
  memorized: number;
};

export type DefaultDeckProgressKey = "retention" | "mutashabihat" | "similarTails" | "qiraat" | "reasonsOfRevelation" | "vocabulary";

export type DefaultDeckProgressItem = {
  key: DefaultDeckProgressKey;
  deckId: string;
  isSmartDeck: boolean;
  total: number;
  newCount: number;
  startedCount: number;
  dueCount: number;
  color: string;
  /**
   * In today's daily study (SPEC 3.3): a daily deck, or Retention for a plan that reviews by ayah. A
   * deck turned off, or Retention under another plan, is only in All decks, so its due count is not
   * shown as work waiting.
   */
  daily: boolean;
};

/** The decks in daily study, or null when they cannot be read, so every deck shows as before. */
async function readDailyStudyDecks(
  db: AppDatabase,
  memorizedPages?: Set<number>,
): Promise<Set<string> | null> {
  try {
    const [deckIds, habit] = await Promise.all([readDailyDeckIds(db, memorizedPages), readHabitSettings(db)]);
    return new Set(habit.retentionCounts ? [...deckIds, SMART_DECK_IDS.retention] : deckIds);
  } catch (error) {
    console.warn("[Progress] Failed to read the daily study decks:", error);
    return null;
  }
}

export async function getDefaultDeckProgress(db: AppDatabase): Promise<DefaultDeckProgressItem[]> {
  const decks: Pick<DefaultDeckProgressItem, "key" | "deckId" | "isSmartDeck" | "color">[] = [
    { key: "retention", deckId: SMART_DECK_IDS.retention, isSmartDeck: true, color: "#14b8a6" },
    { key: "mutashabihat", deckId: SMART_DECK_IDS.mutashabihat, isSmartDeck: true, color: "#0d9488" },
    { key: "similarTails", deckId: SMART_DECK_IDS.similarTails, isSmartDeck: true, color: "#ca8a04" },
    { key: "qiraat", deckId: SMART_DECK_IDS.qiraat, isSmartDeck: true, color: "#2563eb" },
    { key: "reasonsOfRevelation", deckId: SMART_DECK_IDS.reasonsOfRevelation, isSmartDeck: true, color: "#d97706" },
    { key: "vocabulary", deckId: MEANINGS_DECK_ID, isSmartDeck: false, color: "#be123c" },
  ];
  const smartDeckIds = decks.filter((d) => d.isSmartDeck).map((d) => d.deckId as SmartDeckId);
  await migrateLegacyRetentionDecks(db).catch(() => undefined);

  // Single scan of active study_cards supplies liveIds, memorizedPages, and per-deck stat rows
  // for all 5 smart decks + vocabulary instead of 10+ separate study_cards queries.
  type LiveRow = SmartDeckCardStatRow & { deck_id: string };
  const [allCardRows, filters] = await Promise.all([
    db
      .getAllAsync<LiveRow>(
        "SELECT id, deck_id, due, state, suspended_at, buried_until FROM study_cards WHERE deleted_at IS NULL",
      )
      .catch(() => null),
    readSmartDeckFilters(db, smartDeckIds).catch(() => undefined),
  ]);

  const liveIds = allCardRows ? new Set<string>() : undefined;
  const memorizedPages = allCardRows ? new Set<number>() : undefined;
  const rowsByDeck = allCardRows ? new Map<string, SmartDeckCardStatRow[]>() : undefined;
  if (allCardRows && liveIds && memorizedPages && rowsByDeck) {
    for (let i = 0; i < allCardRows.length; i += 1) {
      const row = allCardRows[i];
      liveIds.add(row.id);
      let list = rowsByDeck.get(row.deck_id);
      if (!list) {
        list = [];
        rowsByDeck.set(row.deck_id, list);
      }
      list.push(row);
      if (row.deck_id === HIFZ_PAGES_DECK_ID && row.id.startsWith("page:")) {
        if (!row.suspended_at || Date.parse(row.suspended_at) === 0) {
          const unit = parsePageUnit(row.id);
          if (unit?.kind === "page") memorizedPages.add(unit.page);
        }
      }
    }
  }
  const dailyDecks = await readDailyStudyDecks(db, memorizedPages);
  const nowIso = new Date().toISOString();
  const dueCutoff = reviewDueCutoff();

  return Promise.all(decks.map(async (base) => {
    const deck = { ...base, daily: dailyDecks?.has(base.deckId) ?? true };
    try {
      if (deck.isSmartDeck) {
        const smartId = deck.deckId as SmartDeckId;
        const stats = await getSmartDeckStats(db, smartId, filters?.get(smartId), {
          liveIds,
          memorizedPages,
          deckRows: rowsByDeck ? (rowsByDeck.get(smartId) ?? []) : undefined,
          skipRetentionMigration: true,
        });
        const newCount = Math.max(0, Math.min(stats.total, stats.newCount));
        return {
          ...deck,
          total: stats.total,
          newCount,
          startedCount: Math.max(0, stats.total - newCount),
          dueCount: Math.max(0, Math.min(stats.total, stats.due)),
        };
      }

      if (rowsByDeck) {
        const deckRows = rowsByDeck.get(deck.deckId) ?? [];
        const total = deckRows.length;
        let rawNewCount = 0;
        let rawDueCount = 0;
        for (let i = 0; i < deckRows.length; i += 1) {
          const row = deckRows[i];
          const reviewable = !row.suspended_at && (!row.buried_until || row.buried_until <= nowIso);
          if (!reviewable) continue;
          if (row.state === 0) rawNewCount += 1;
          if (row.due <= dueCutoff) rawDueCount += 1;
        }
        const newCount = Math.max(0, Math.min(total, rawNewCount));
        return {
          ...deck,
          total,
          newCount,
          startedCount: Math.max(0, total - newCount),
          dueCount: Math.max(0, Math.min(total, rawDueCount)),
        };
      }

      const [total, rawNewCount, rawDueCount] = await Promise.all([
        getTotalCardCount(db, deck.deckId),
        getNewCount(db, deck.deckId),
        getDueCount(db, deck.deckId),
      ]);
      const newCount = Math.max(0, Math.min(total, rawNewCount));
      return {
        ...deck,
        total,
        newCount,
        startedCount: Math.max(0, total - newCount),
        dueCount: Math.max(0, Math.min(total, rawDueCount)),
      };
    } catch (error) {
      console.warn(`[Progress] Failed to load default deck progress for ${deck.deckId}:`, error);
      return {
        ...deck,
        total: 0,
        newCount: 0,
        startedCount: 0,
        dueCount: 0,
      };
    }
  }));
}

export async function getLocalSurahProgress(db: DatabaseExecutor): Promise<ProfileSurahProgress[]> {
  const surahRows = await db.getAllAsync<{
    surah: number;
    total: number;
    memorized: number;
  }>(
    `WITH ayah_cards AS (
       SELECT
         CASE
           WHEN sc.deck_id = ? AND sc.id LIKE ? THEN SUBSTR(sc.id, LENGTH(?) + 2)
           ELSE sc.id
         END as ayah_key,
         sc.reps,
         sc.last_review
       FROM study_cards sc
       WHERE sc.deleted_at IS NULL
         AND sc.id NOT LIKE 'word:%'
         AND sc.deck_id NOT IN (?, ?, ?, ?)
     ),
     -- As private.hafiz_public_surah_from_card on the server: a surah is the digits before the first
     -- colon, from 1 to 114. Page, half, seam, chunk and cloze cards ("page:madani15:582") have none,
     -- and one such row would fail the whole upload of this account's surah progress.
     surah_cards AS (
       SELECT SUBSTR(ayah_key, 1, INSTR(ayah_key, ':') - 1) as surah_text, reps, last_review
       FROM ayah_cards
       WHERE INSTR(ayah_key, ':') > 1
     )
     SELECT
       CAST(surah_text AS INTEGER) as surah,
       COUNT(*) as total,
       SUM(CASE WHEN reps > 0 OR last_review IS NOT NULL THEN 1 ELSE 0 END) as memorized
     FROM surah_cards
     WHERE surah_text NOT GLOB '*[^0-9]*'
       AND CAST(surah_text AS INTEGER) BETWEEN 1 AND 114
     GROUP BY surah
     ORDER BY surah`,
    [
      MUTASHABIHAT_DECK_ID,
      `${MUTASHABIHAT_DECK_ID}:%`,
      MUTASHABIHAT_DECK_ID,
      SMART_DECK_IDS.mutashabihat,
      SMART_DECK_IDS.similarTails,
      SMART_DECK_IDS.qiraat,
      SMART_DECK_IDS.reasonsOfRevelation,
    ]
  );

  return attachSurahNames(db, surahRows.map((row) => ({
    surah: row.surah,
    totalCards: row.total,
    memorized: row.memorized,
  })));
}

async function attachSurahNames(
  db: DatabaseExecutor,
  rows: Array<{ surah: number; totalCards: number; memorized: number }>
): Promise<ProfileSurahProgress[]> {
  if (rows.length === 0) return [];

  const nameMap = await loadSurahNameMap(db);

  return rows.map((row) => ({
    surah: row.surah,
    nameArabic: nameMap.get(row.surah)?.name_arabic ?? `Surah ${row.surah}`,
    nameEnglish: nameMap.get(row.surah)?.name_english ?? "",
    totalCards: row.totalCards,
    memorized: row.memorized,
  }));
}
