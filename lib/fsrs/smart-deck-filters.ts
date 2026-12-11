import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import type { SurahAyahRange } from "./types";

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

export const SMART_DECK_ID_LIST: SmartDeckId[] = [
  SMART_DECK_IDS.retention,
  SMART_DECK_IDS.mutashabihat,
  SMART_DECK_IDS.similarTails,
  SMART_DECK_IDS.qiraat,
  SMART_DECK_IDS.reasonsOfRevelation,
];

const MEANINGS_DECK_ID = "meanings";
const ALL_DECKS_FILTER_KEY = "smart_deck_filter_all_decks";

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

export function normalizeSmartDeckFilter(filter: unknown): BuiltInDeckFilter {
  if (!filter || typeof filter !== "object") return { type: "all" };
  const raw = filter as Record<string, unknown>;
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

export function buildFilterClause(alias: string, filter: BuiltInDeckFilter, params: unknown[]): string {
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

export async function readJuzRanges(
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

export function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}
