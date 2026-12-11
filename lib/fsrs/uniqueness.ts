import type { DatabaseExecutor } from "@/lib/database/types";

/**
 * Card Uniqueness Algorithm (§3.6.2)
 *
 * Problem: Some ayah texts repeat verbatim (e.g., "فبأي آلاء ربكما تكذبان" × 31 in Ar-Rahman).
 * The "front" of each card must be uniquely identifiable.
 *
 * 1. Check if ayah text_clean is unique across the entire Quran.
 * 2. If not, prepend the previous ayah text until the combo is unique.
 * 3. If still not unique after 2 ayahs of context, add surah name + ayah number.
 * 4. Always show surah name subtly as secondary context.
 */

/** One ayah shown before the card's own ayah, with its page-font glyphs so the front can draw it. */
export type UniqueFrontContextAyah = {
  surah: number;
  ayah: number;
  textUthmani: string;
  textQcf2: string;
  v2Page: number;
};

type UniqueFront = {
  /** The primary text to show (may include context ayahs) */
  text: string;
  /** The context ayahs before the card's own ayah, in order; empty when none are needed. */
  context: UniqueFrontContextAyah[];
  /** Surah name (always provided as secondary context) */
  surahName: string;
  /** The ayah number */
  ayahNumber: number;
  /** How many context ayahs were prepended (0, 1, or 2) */
  contextCount: number;
  /** Whether explicit surah+ayah label is needed for uniqueness */
  needsExplicitLabel: boolean;
};

// Cache of text_clean → occurrence count, scoped per database connection so closing/switching DBs frees it.
const duplicateCaches = new WeakMap<DatabaseExecutor, Map<string, number>>();

async function buildDuplicateCache(db: DatabaseExecutor): Promise<Map<string, number>> {
  const existing = duplicateCaches.get(db);
  if (existing) return existing;

  const rows = await db.getAllAsync<{ text_clean: string; cnt: number }>(
    "SELECT text_clean, COUNT(*) as cnt FROM quran_text GROUP BY text_clean HAVING cnt > 1"
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.text_clean, row.cnt);
  }
  duplicateCaches.set(db, map);
  return map;
}

/**
 * Compute the unique front text for a card.
 * Returns the minimum context needed to make this card's prompt unique.
 */
export async function computeUniqueFront(
  db: DatabaseExecutor,
  surah: number,
  ayah: number
): Promise<UniqueFront> {
  const dupes = await buildDuplicateCache(db);

  // Get the ayah's own text
  const row = await db.getFirstAsync<{ text_clean: string; text_uthmani: string }>(
    "SELECT text_clean, text_uthmani FROM quran_text WHERE surah = ? AND ayah = ?",
    [surah, ayah]
  );
  if (!row) {
    return { text: "", context: [], surahName: "", ayahNumber: ayah, contextCount: 0, needsExplicitLabel: false };
  }

  // Get surah name
  const surahRow = await db.getFirstAsync<{ name_arabic: string }>(
    "SELECT name_arabic FROM surahs WHERE number = ?",
    [surah]
  );
  const surahName = surahRow?.name_arabic ?? "";

  // If text_clean is unique, no extra context needed
  if (!dupes.has(row.text_clean)) {
    return {
      text: row.text_uthmani,
      context: [],
      surahName,
      ayahNumber: ayah,
      contextCount: 0,
      needsExplicitLabel: false,
    };
  }

  // Try prepending previous ayah(s) for uniqueness
  for (let ctx = 1; ctx <= 2; ctx++) {
    const prevAyah = ayah - ctx;
    if (prevAyah < 1) break;

    const prevRows = await db.getAllAsync<{ ayah: number; text_uthmani: string; text_clean: string; text_qcf2: string; v2_page: number }>(
      `SELECT ayah, text_uthmani, text_clean, text_qcf2, v2_page FROM quran_text
       WHERE surah = ? AND ayah >= ? AND ayah <= ?
       ORDER BY ayah`,
      [surah, ayah - ctx, ayah]
    );

    if (prevRows.length !== ctx + 1) break; // Can't go further back (start of surah)

    const combinedUthmani = prevRows.map((r) => r.text_uthmani).join(" ﴿...﴾ ");
    const context = prevRows.slice(0, -1).map((r) => ({
      surah,
      ayah: r.ayah,
      textUthmani: r.text_uthmani,
      textQcf2: r.text_qcf2,
      v2Page: r.v2_page,
    }));

    // For practical purposes, prepending even 1 ayah makes it unique in nearly all cases
    // The few remaining cases (e.g., repeated consecutive ayahs) get the explicit label
    if (ctx === 1) {
      // Check if prev+current combo still appears elsewhere
      const otherMatches = await db.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM quran_text a
         JOIN quran_text b ON a.surah = b.surah AND a.ayah = b.ayah - 1
         WHERE b.text_clean = ? AND a.text_clean = ?
           AND NOT (a.surah = ? AND a.ayah = ?)`,
        [row.text_clean, prevRows[0].text_clean, surah, ayah - 1]
      );
      if (!otherMatches || otherMatches.cnt === 0) {
        return {
          text: combinedUthmani,
          context,
          surahName,
          ayahNumber: ayah,
          contextCount: ctx,
          needsExplicitLabel: false,
        };
      }
    }

    if (ctx === 2) {
      // After 2 context ayahs, check again
      const prevClean0 = prevRows[0].text_clean;
      const prevClean1 = prevRows[1].text_clean;
      const otherMatches = await db.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM quran_text a
         JOIN quran_text b ON a.surah = b.surah AND a.ayah = b.ayah - 1
         JOIN quran_text c ON b.surah = c.surah AND b.ayah = c.ayah - 1
         WHERE c.text_clean = ? AND b.text_clean = ? AND a.text_clean = ?
           AND NOT (a.surah = ? AND a.ayah = ?)`,
        [row.text_clean, prevClean1, prevClean0, surah, ayah - 2]
      );
      if (!otherMatches || otherMatches.cnt === 0) {
        return {
          text: combinedUthmani,
          context,
          surahName,
          ayahNumber: ayah,
          contextCount: ctx,
          needsExplicitLabel: false,
        };
      }
    }
  }

  // Still not unique after 2 context ayahs → use explicit surah + ayah label
  return {
    text: row.text_uthmani,
    context: [],
    surahName,
    ayahNumber: ayah,
    contextCount: 0,
    needsExplicitLabel: true,
  };
}
