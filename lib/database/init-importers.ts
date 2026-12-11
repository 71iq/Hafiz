import { Platform } from "react-native";
import type { SQLiteBindParams, SQLiteBindValue } from "expo-sqlite";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { insertPreparedRows } from "@/lib/database/bulk-insert";
import { normalizeArabicCore, normalizeArabicWord } from "@/lib/arabic";
import { mapRowsToCanonicalWords, type CanonicalWord } from "@/lib/database/word-mapping";
import {
  buildAyahCountIndex,
  computeReflectionJourneyFingerprint,
  loadAndValidateReflectionJourneySeed,
} from "@/lib/reflection-journey/schema";
import { TAFSIR_SOURCES, type TafsirSourceConfig, type TafsirSourceId } from "@/lib/tafsir/sources";
import surahEnglishNameRows from "../../assets/data/surah-english-names.json";
import { loadNativeData, loadNativeTafseer, nativeTafsirSourceLoader } from "./native-loaders";

// ─── Fetch cache ────────────────────────────────────────────
// Many importers load the same JSON (quran-data.json is used 4x). Caching
// the in-flight promise dedupes fetches AND lets us pre-warm loads in
// parallel while serialized SQLite inserts run. Cleared on importFinished().
const loadCache = new Map<string, Promise<unknown>>();
const tafseerCache = new Map<number, Promise<unknown>>();

export function clearImportCaches() {
  loadCache.clear();
  tafseerCache.clear();
}

function cachedLoad<K, V>(cache: Map<K, Promise<V>>, key: K, loader: (k: K) => Promise<V>): Promise<V> {
  let p = cache.get(key);
  if (!p) {
    p = loader(key);
    cache.set(key, p);
  }
  return p;
}

export const loadData = <T = unknown>(filename: string): Promise<T> =>
  cachedLoad(loadCache, filename, async (name) =>
    Platform.OS === "web" ? (await fetch(`/data/${name}`)).json() : loadNativeData(name),
  ) as Promise<T>;

/** Drops a pre-warmed JSON promise once its final importer finishes so peak import heap stays bounded. */
export function releaseData(filename: string): void {
  loadCache.delete(filename);
}

export const loadTafseerFile = (surahNumber: number): Promise<unknown> =>
  cachedLoad(tafseerCache, surahNumber, async (num) =>
    Platform.OS === "web" ? (await fetch(`/data/tafseer/${num}.json`)).json() : loadNativeTafseer(num),
  );

const WEB_ASSET_FETCH_TIMEOUT_MS = 20_000;
const TAFSIR_FETCH_CONCURRENCY = 6;

async function fetchWithTimeout(url: string, timeoutMs = WEB_ASSET_FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function doLoadTafsirSourceFile(source: TafsirSourceId, surahNumber: number): Promise<unknown> {
  if (Platform.OS === "web") {
    const path = `/data/tafsir-sources/${source}/${surahNumber}.json`;
    const DecompressionStreamCtor = (
      globalThis as unknown as {
        DecompressionStream?: new (format: string) => ReadableWritablePair<Uint8Array, Uint8Array>;
      }
    ).DecompressionStream;
    if (typeof DecompressionStreamCtor === "function") {
      const compressedResp = await fetchWithTimeout(`${path}.gz`);
      if (compressedResp.ok && compressedResp.body) {
        const stream = compressedResp.body.pipeThrough(new DecompressionStreamCtor("gzip"));
        return new Response(stream).json();
      }
    }
    const resp = await fetchWithTimeout(path);
    if (!resp.ok) {
      throw new Error("Failed to load tafsir source " + source + " surah " + surahNumber + ": HTTP " + resp.status);
    }
    return resp.json();
  }
  const loader = nativeTafsirSourceLoader(source, surahNumber);
  return loader ? loader() : null;
}

export type ImportProgress = {
  step: string;
  current: number;
  total: number;
  detail?: string;
};

export type ProgressCallback = (progress: ImportProgress) => void;

// Bump this whenever a new import step is added so the progress bar caps at
// 100% and the step counter shows accurate "N / total" labels.
export const TOTAL_STEPS = 22;

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, "").trim();
}

/** Strip Arabic diacritics (tashkeel) for search-friendly text */
const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0640]/g;
export function stripDiacritics(text: string): string {
  return text.replace(ARABIC_DIACRITICS, "");
}

export async function loadCanonicalWordsByAyah(db: DatabaseExecutor): Promise<Map<string, CanonicalWord[]>> {
  const rows = await db.getAllAsync<{
    surah: number;
    ayah: number;
    word_pos: number;
    arabic_word: string | null;
  }>("SELECT surah, ayah, word_pos, arabic_word FROM word_irab ORDER BY surah, ayah, word_pos");
  const byAyah = new Map<string, CanonicalWord[]>();
  for (const row of rows) {
    if (!row.arabic_word) continue;
    const key = `${row.surah}:${row.ayah}`;
    let words = byAyah.get(key);
    if (!words) {
      words = [];
      byAyah.set(key, words);
    }
    words.push({
      pos: row.word_pos,
      word: row.arabic_word,
      normalized: normalizeArabicWord(row.arabic_word),
      core: normalizeArabicCore(row.arabic_word),
    });
  }
  return byAyah;
}

export async function batchInsert(
  db: AppDatabase,
  sql: string,
  rows: readonly SQLiteBindParams[],
  batchSize: number = 500,
): Promise<void> {
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    await db.withTransactionAsync((tx) => insertPreparedRows(tx, sql, batch));
  }
}

export async function readSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [key]);
  return row?.value ?? null;
}

export async function writeSetting(db: DatabaseExecutor, key: string, value: string): Promise<void> {
  await db.runAsync("INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)", [key, value]);
}

type SurahEnglishNameRow = { number: number; name_english: string };

const DEFAULT_SURAH_ENGLISH_NAMES = new Map(
  (surahEnglishNameRows as SurahEnglishNameRow[])
    .filter(
      (row) => Number.isInteger(row.number) && typeof row.name_english === "string" && row.name_english.length > 0,
    )
    .map((row) => [row.number, row.name_english]),
);

export async function ensureDefaultSurahEnglishNames(db: AppDatabase): Promise<void> {
  const baqaraName = DEFAULT_SURAH_ENGLISH_NAMES.get(2);
  if (!baqaraName) return;

  const current = await db.getFirstAsync<{ name_english: string }>("SELECT name_english FROM surahs WHERE number = 2");
  if (current?.name_english === baqaraName) return;

  await batchInsert(
    db,
    "UPDATE surahs SET name_english = ? WHERE number = ?",
    Array.from(DEFAULT_SURAH_ENGLISH_NAMES, ([number, name]) => [name, number]),
  );
}

// ─── Import functions ────────────────────────────────────────

type QuranDataPayload = {
  tables: {
    surahs: Array<{
      number: number;
      name_arabic: string;
      name_english: string;
      ayah_count: number;
      revelation_type: string;
    }>;
    quran_text: Array<{
      surah: number;
      ayah: number;
      text_uthmani: string;
      text_clean: string;
    }>;
    juz_map: Array<{ juz: number; surah: number; ayah_start: number; ayah_end: number }>;
    hizb_map: Array<{ hizb: number; surah_start: number; ayah_start: number; surah_end: number; ayah_end: number }>;
    word_roots: Array<{
      surah: number;
      ayah: number;
      word_pos: number;
      word_text: string;
      root?: string | null;
      lemma?: string | null;
    }>;
  };
};

type SurahInfoEntry = {
  surah: number;
  language: string;
  summary: string;
  sections?: unknown[];
  sourceName: string;
  sourceUrl?: string | null;
};

type Qcf2Entry = { verse_key: string; code_v2: string; v2_page: number };
type MuyassarEntry = { surah?: number; ayah: number; text: string };
type ZilalPayload = { data: Record<string, { ayahs?: Record<string, { tafsir?: string }> }> };
type TranslationSurah = { id: number; verses: Array<{ id: number; translation: string }> };
type PageMapEntry = {
  page: number;
  start: { surah_number: number; verse: number };
  end: { surah_number: number; verse: number };
};
type WbwEntry = { surah_number: number; ayah_number: number; word_number: number; text: string };
type MasaqEntry = {
  surah: number;
  ayah: number;
  word_pos: number;
  arabic_word?: string | null;
  morphological_tag?: string | null;
  syntactic_function?: string | null;
};
type PageLineEntry = {
  page_number: number;
  line_number: number;
  line_type: string;
  is_centered: number;
  first_word_id: number | "";
  last_word_id: number | "";
  surah_number: number | "";
};
type TajweedAyahEntry = {
  surah: number;
  ayah: number;
  annotations?: Array<{ rule: string; start: number; end: number }>;
};
type WordMeaningArEntry = { surah: number; ayah: number; word?: string | null; meaning?: string | null };
type WordIrabDaasEntry = {
  surah: number;
  ayah: number;
  ayah_group?: unknown[];
  word?: string | null;
  irab?: string | null;
};
type AsbabPayload = {
  schema_version?: unknown;
  source?: { repository?: unknown };
  rows?: Record<string, unknown>[];
};

async function importTableRows(
  db: AppDatabase,
  onProgress: ProgressCallback,
  spec: {
    step: string;
    current: number;
    detail: string;
    logName: string;
    sql: string;
    rows: readonly SQLiteBindParams[];
  },
): Promise<void> {
  onProgress({ step: spec.step, current: spec.current, total: TOTAL_STEPS, detail: spec.detail });
  console.log(`[Import] Importing ${spec.rows.length} ${spec.logName} rows...`);
  await batchInsert(db, spec.sql, spec.rows);
  console.log(`[Import] ${spec.logName} done: ${spec.rows.length} rows`);
}

export async function importSurahs(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const surahs = (await loadData<QuranDataPayload>("quran-data.json")).tables.surahs;
  await importTableRows(db, onProgress, {
    step: "Surahs",
    current: 1,
    detail: `${surahs.length} surahs`,
    logName: "surahs",
    sql: "INSERT OR IGNORE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, ?, ?)",
    rows: surahs.map((s) => [
      s.number,
      s.name_arabic,
      DEFAULT_SURAH_ENGLISH_NAMES.get(s.number) ?? s.name_english,
      s.ayah_count,
      s.revelation_type,
    ]),
  });
}

export async function importSurahInfo(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = await loadData<unknown>("surah-info.json");
  releaseData("surah-info.json");
  if (!Array.isArray(data)) throw new Error("Invalid surah-info.json");
  const entries = data as SurahInfoEntry[];
  await importTableRows(db, onProgress, {
    step: "Surah Information",
    current: 22,
    detail: `${entries.length} entries`,
    logName: "surah_info",
    sql: "INSERT OR REPLACE INTO surah_info (surah, language, summary, sections_json, source_name, source_url) VALUES (?, ?, ?, ?, ?, ?)",
    rows: entries.map((entry) => [
      entry.surah,
      entry.language,
      entry.summary,
      JSON.stringify(Array.isArray(entry.sections) ? entry.sections : []),
      entry.sourceName,
      entry.sourceUrl ?? null,
    ]),
  });
}

export async function importQuranText(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const [quranData, qcf2Data] = await Promise.all([
    loadData<QuranDataPayload>("quran-data.json"),
    loadData<Qcf2Entry[]>("quran-qcf2.json"),
  ]);
  releaseData("quran-qcf2.json");
  const texts = quranData.tables.quran_text;
  const qcf2Map = new Map<string, { code_v2: string; v2_page: number }>(
    qcf2Data.map((v) => [v.verse_key, { code_v2: v.code_v2, v2_page: v.v2_page }]),
  );
  await importTableRows(db, onProgress, {
    step: "Quran Text",
    current: 2,
    detail: `${texts.length} ayahs`,
    logName: "quran_text",
    sql: "INSERT OR IGNORE INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page, text_search) VALUES (?, ?, ?, ?, ?, ?, ?)",
    rows: texts.map((t) => {
      const qcf2 = qcf2Map.get(`${t.surah}:${t.ayah}`);
      return [
        t.surah,
        t.ayah,
        t.text_uthmani,
        t.text_clean,
        qcf2?.code_v2 ?? "",
        qcf2?.v2_page ?? 0,
        stripDiacritics(t.text_clean),
      ];
    }),
  });
}

export async function importJuzAndHizb(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const { juz_map: juzMap, hizb_map: hizbMap } = (await loadData<QuranDataPayload>("quran-data.json")).tables;
  onProgress({
    step: "Juz & Hizb Maps",
    current: 3,
    total: TOTAL_STEPS,
    detail: `${juzMap.length} juz + ${hizbMap.length} hizb`,
  });
  await batchInsert(
    db,
    "INSERT INTO juz_map (juz, surah, ayah_start, ayah_end) VALUES (?, ?, ?, ?)",
    juzMap.map((j) => [j.juz, j.surah, j.ayah_start, j.ayah_end]),
  );
  await batchInsert(
    db,
    "INSERT INTO hizb_map (hizb, surah_start, ayah_start, surah_end, ayah_end) VALUES (?, ?, ?, ?, ?)",
    hizbMap.map((h) => [h.hizb, h.surah_start, h.ayah_start, h.surah_end, h.ayah_end]),
  );
}

export async function importWordRoots(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const roots = (await loadData<QuranDataPayload>("quran-data.json")).tables.word_roots;
  // Final consumer of quran-data.json — release the ~8 MB parsed payload immediately.
  releaseData("quran-data.json");
  await importTableRows(db, onProgress, {
    step: "Word Roots",
    current: 4,
    detail: `${roots.length} words`,
    logName: "word_roots",
    sql: "INSERT INTO word_roots (surah, ayah, word_pos, word_text, root, lemma) VALUES (?, ?, ?, ?, ?, ?)",
    rows: roots.map((r) => [r.surah, r.ayah, r.word_pos, r.word_text, r.root ?? null, r.lemma ?? null]),
  });
}

export async function importTafseer(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  // Fetch all 114 files in parallel instead of sequentially.
  const tafseerResults = await Promise.all(Array.from({ length: 114 }, (_, i) => loadTafseerFile(i + 1)));
  tafseerCache.clear();
  const rows = tafseerResults.flatMap((data, idx) => {
    const entries = (
      Array.isArray(data) ? data : isTafsirSourceRecord(data) && Array.isArray(data.ayahs) ? data.ayahs : []
    ) as MuyassarEntry[];
    return entries.map((entry): SQLiteBindValue[] => [entry.surah ?? idx + 1, entry.ayah, "muyassar", entry.text]);
  });
  await importTableRows(db, onProgress, {
    step: "Tafsir",
    current: 5,
    detail: "Al-Muyassar (114 files)",
    logName: "tafseer (muyassar)",
    sql: "INSERT OR IGNORE INTO tafseer (surah, ayah, source, text) VALUES (?, ?, ?, ?)",
    rows,
  });
}

export async function importZilal(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = (await loadData<ZilalPayload>("zilal.json")).data;
  releaseData("zilal.json");
  const rows: SQLiteBindValue[][] = [];
  for (const surahNum of Object.keys(data)) {
    const ayahs = data[surahNum]?.ayahs;
    if (!ayahs) continue;
    for (const ayahNum of Object.keys(ayahs)) {
      const text = ayahs[ayahNum]?.tafsir;
      if (text && text.trim() !== "") rows.push([parseInt(surahNum), parseInt(ayahNum), "zilal", text]);
    }
  }
  await importTableRows(db, onProgress, {
    step: "Tafsir",
    current: 6,
    detail: "Fi Zilal al-Quran",
    logName: "tafseer (zilal)",
    sql: "INSERT OR IGNORE INTO tafseer (surah, ayah, source, text) VALUES (?, ?, ?, ?)",
    rows,
  });
}

type TafsirSourceCandidateRow = [surah: number, ayah: number, source: TafsirSourceId, text: string];

function isTafsirSourceRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

async function loadSurahRowTafsirSourceCandidate(source: TafsirSourceConfig): Promise<TafsirSourceCandidateRow[]> {
  console.log("[Import] Staging tafseer (" + source.id + ") from 114 surah files...");

  // Download surah files with bounded concurrency, then merge in surah order (1..114) so duplicate
  // coordinate precedence stays identical to sequential loading.
  const payloads: unknown[] = new Array(114);
  let nextSurah = 1;
  let failed = false;
  let firstError: unknown = null;
  await Promise.all(
    Array.from({ length: TAFSIR_FETCH_CONCURRENCY }, async () => {
      while (!failed) {
        const surahNumber = nextSurah;
        if (surahNumber > 114) return;
        nextSurah += 1;
        try {
          payloads[surahNumber - 1] = await doLoadTafsirSourceFile(source.id, surahNumber);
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

  const rowsByCoordinate = new Map<number, TafsirSourceCandidateRow>();
  for (let surahNumber = 1; surahNumber <= 114; surahNumber++) {
    const data: unknown = payloads[surahNumber - 1];
    payloads[surahNumber - 1] = undefined;
    if (!isUnknownArray(data)) continue;
    for (const row of data) {
      let surah: unknown;
      let ayah: unknown;
      let text: unknown;
      if (Array.isArray(row)) {
        [surah, ayah, text] = row;
      } else if (isTafsirSourceRecord(row)) {
        surah = row.surah;
        ayah = row.ayah;
        text = row.text;
      } else {
        continue;
      }
      if (typeof surah !== "number" || !Number.isInteger(surah)) continue;
      if (typeof ayah !== "number" || !Number.isInteger(ayah)) continue;
      const cleanText = stripHtml(String(text ?? ""));
      if (cleanText.length === 0) continue;
      const candidateRow: TafsirSourceCandidateRow = [surah, ayah, source.id, cleanText];
      rowsByCoordinate.set(surah * 1000 + ayah, candidateRow);
    }
  }

  const result = Array.from(rowsByCoordinate.values());
  rowsByCoordinate.clear();
  return result;
}

export async function ensureTafsirSourceImported(db: AppDatabase, sourceId: TafsirSourceId): Promise<void> {
  const source = TAFSIR_SOURCES.find((item) => item.id === sourceId);
  if (!source || source.importKind !== "surahRows") return;

  const sourceCount = await db.getFirstAsync<{ count: number }>(
    "SELECT COUNT(*) as count FROM tafseer WHERE source = ?",
    [source.id],
  );
  if ((sourceCount?.count ?? 0) >= (source.expectedRows ?? 6236)) return;

  const candidateRows = await loadSurahRowTafsirSourceCandidate(source);
  if (candidateRows.length < (source.expectedRows ?? 6236)) {
    throw new Error("Tafsir source " + source.id + " is unavailable");
  }

  await db.withTransactionAsync(async (tx) => {
    await tx.runAsync("DELETE FROM tafseer WHERE source = ?", [source.id]);
    await insertPreparedRows(
      tx,
      "INSERT OR REPLACE INTO tafseer (surah, ayah, source, text) VALUES (?, ?, ?, ?)",
      candidateRows,
    );
  });
  console.log("[Import] Tafsir (" + source.id + ") done: " + candidateRows.length + " rows");
}

export async function importTranslations(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const translationData = await loadData<TranslationSurah[]>("translation-sahih.json");
  releaseData("translation-sahih.json");
  const rows = translationData.flatMap((surah) => surah.verses.map((v) => [surah.id, v.id, v.translation]));
  await importTableRows(db, onProgress, {
    step: "Translations",
    current: 8,
    detail: "Sahih International",
    logName: "translations",
    sql: "INSERT OR IGNORE INTO translations (surah, ayah, text_en) VALUES (?, ?, ?)",
    rows,
  });
}

export async function importPageMap(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const pageMapData = await loadData<PageMapEntry[]>("page-map.json");
  releaseData("page-map.json");
  await importTableRows(db, onProgress, {
    step: "Page Map",
    current: 9,
    detail: "604 pages",
    logName: "page_map",
    sql: "INSERT OR IGNORE INTO page_map (page, surah_start, ayah_start, surah_end, ayah_end) VALUES (?, ?, ?, ?, ?)",
    rows: pageMapData.map((p) => [p.page, p.start.surah_number, p.start.verse, p.end.surah_number, p.end.verse]),
  });
}

export async function importWordTranslations(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const wbwData = await loadData<WbwEntry[]>("wbw/wbw.json");
  releaseData("wbw/wbw.json");
  await importTableRows(db, onProgress, {
    step: "Word-by-Word",
    current: 10,
    detail: `${wbwData.length} words`,
    logName: "word_translations",
    sql: "INSERT OR IGNORE INTO word_translations (surah, ayah, word_pos, word_arabic, translation_en, transliteration) VALUES (?, ?, ?, ?, ?, ?)",
    rows: wbwData.map((w) => [w.surah_number, w.ayah_number, w.word_number, null, stripHtml(w.text), null]),
  });
}

export async function importWordIrab(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const masaqData = await loadData<MasaqEntry[]>("masaq/masaq-aggregated.json");
  releaseData("masaq/masaq-aggregated.json");
  await importTableRows(db, onProgress, {
    step: "Grammar (إعراب)",
    current: 11,
    detail: `${masaqData.length} words`,
    logName: "word_irab",
    sql: "INSERT OR IGNORE INTO word_irab (surah, ayah, word_pos, arabic_word, morphological_tag, syntactic_function, root, lemma, pattern) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    rows: masaqData.map((m) => [
      m.surah,
      m.ayah,
      m.word_pos,
      m.arabic_word ?? null,
      m.morphological_tag ?? null,
      m.syntactic_function ?? null,
      null,
      null,
      null,
    ]),
  });
}

export async function importPageLines(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const pageLinesData = await loadData<PageLineEntry[]>("layout/page-lines.json");
  releaseData("layout/page-lines.json");
  await importTableRows(db, onProgress, {
    step: "Page Layout",
    current: 13,
    detail: `${pageLinesData.length} lines`,
    logName: "page_lines",
    sql: "INSERT OR IGNORE INTO page_lines (page_number, line_number, line_type, is_centered, first_word_id, last_word_id, surah_number) VALUES (?, ?, ?, ?, ?, ?, ?)",
    rows: pageLinesData.map((l) => [
      l.page_number,
      l.line_number,
      l.line_type,
      l.is_centered,
      l.first_word_id === "" ? null : l.first_word_id,
      l.last_word_id === "" ? null : l.last_word_id,
      l.surah_number === "" ? null : l.surah_number,
    ]),
  });
}

export async function importTajweed(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const tajweedData = await loadData<TajweedAyahEntry[]>("tajweed.json");
  releaseData("tajweed.json");
  const rows = tajweedData.flatMap((ayah) =>
    (ayah.annotations ?? []).map((ann) => [ayah.surah, ayah.ayah, ann.rule, ann.start, ann.end]),
  );
  await importTableRows(db, onProgress, {
    step: "Tajweed Rules",
    current: 12,
    detail: `${tajweedData.length} ayahs`,
    logName: "tajweed_rules",
    sql: "INSERT INTO tajweed_rules (surah, ayah, rule, start_offset, end_offset) VALUES (?, ?, ?, ?, ?)",
    rows,
  });
}

// ─── New tab dataset importers ───────────────────────────────

export async function importWordMeaningsAr(
  db: AppDatabase,
  onProgress: ProgressCallback,
  sharedCanonicalByAyah?: Map<string, CanonicalWord[]>,
): Promise<void> {
  const data = await loadData<unknown>("wbw-arabic-meanings.json");
  releaseData("wbw-arabic-meanings.json");
  if (!Array.isArray(data)) return;
  const entries = data as WordMeaningArEntry[];
  const canonicalByAyah = sharedCanonicalByAyah ?? (await loadCanonicalWordsByAyah(db));
  await importTableRows(db, onProgress, {
    step: "Arabic Meanings",
    current: 14,
    detail: `${entries.length} words`,
    logName: "word_meanings_ar",
    sql: "INSERT OR REPLACE INTO word_meanings_ar (surah, ayah, word_pos, word, meaning) VALUES (?, ?, ?, ?, ?)",
    rows: mapRowsToCanonicalWords(
      canonicalByAyah,
      entries,
      (w) => [`${w.surah}:${w.ayah}`],
      (w) => (w.meaning ? String(w.meaning) : null),
      "\n\n",
    ),
  });
}

export async function importWordIrabDaas(
  db: AppDatabase,
  onProgress: ProgressCallback,
  sharedCanonicalByAyah?: Map<string, CanonicalWord[]>,
): Promise<void> {
  const data = await loadData<unknown>("irab-per-word.json");
  releaseData("irab-per-word.json");
  if (!Array.isArray(data)) return;
  const entries = data as WordIrabDaasEntry[];
  const canonicalByAyah = sharedCanonicalByAyah ?? (await loadCanonicalWordsByAyah(db));
  await importTableRows(db, onProgress, {
    step: "Da'as Iʿrab",
    current: 15,
    detail: `${entries.length} words`,
    logName: "word_irab_daas",
    sql: "INSERT OR REPLACE INTO word_irab_daas (surah, ayah, word_pos, word, irab) VALUES (?, ?, ?, ?, ?)",
    rows: mapRowsToCanonicalWords(
      canonicalByAyah,
      entries,
      (w) =>
        Array.isArray(w.ayah_group) && w.ayah_group.length > 0 ? w.ayah_group.map(String) : [`${w.surah}:${w.ayah}`],
      (w) => (w.irab ? stripHtml(String(w.irab)) : null),
      "\n",
    ),
  });
}

async function importTajweedRulesLocale(
  db: AppDatabase,
  onProgress: ProgressCallback,
  spec: {
    file: string;
    step: string;
    current: number;
    logName: string;
    sql: string;
    mapRow: (key: string, value: Record<string, string | null | undefined>) => SQLiteBindValue[];
  },
): Promise<void> {
  const data = await loadData(spec.file);
  releaseData(spec.file);
  if (!data || typeof data !== "object") return;
  const record = data as Record<string, Record<string, string | null | undefined> | undefined>;
  const keys = Object.keys(record).filter((k) => !k.startsWith("_"));
  await importTableRows(db, onProgress, {
    step: spec.step,
    current: spec.current,
    detail: `${keys.length} rules`,
    logName: spec.logName,
    sql: spec.sql,
    rows: keys.map((key) => spec.mapRow(key, record[key] ?? {})),
  });
}

export const importTajweedRulesAr = (db: AppDatabase, onProgress: ProgressCallback) =>
  importTajweedRulesLocale(db, onProgress, {
    file: "tajweed-rules-ar.json",
    step: "Tajweed (AR)",
    current: 16,
    logName: "tajweed_rules_ar",
    sql: "INSERT OR REPLACE INTO tajweed_rules_ar (rule_key, name_ar, short_ar, description_ar) VALUES (?, ?, ?, ?)",
    mapRow: (key, v) => [key, v.name_ar ?? null, v.short_ar ?? null, v.description_ar ?? null],
  });

export const importTajweedRulesEn = (db: AppDatabase, onProgress: ProgressCallback) =>
  importTajweedRulesLocale(db, onProgress, {
    file: "tajweed-rules-en.json",
    step: "Tajweed (EN)",
    current: 17,
    logName: "tajweed_rules_en",
    sql: "INSERT OR REPLACE INTO tajweed_rules_en (rule_key, name, name_ar, short, description) VALUES (?, ?, ?, ?, ?)",
    mapRow: (key, v) => [key, v.name ?? null, v.name_ar ?? null, v.short ?? null, v.description ?? null],
  });

export async function importQiraatEncyclopedia(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = await loadData("al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json");
  releaseData("al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json");
  if (!data || typeof data !== "object") return;
  onProgress({ step: "Qiraʾat", current: 18, total: TOTAL_STEPS, detail: "…" });
  console.log(`[Import] Building qiraat_encyclopedia rows...`);

  type Entry = { text: string; group: string[] };
  const objects = new Map<string, Entry>();
  const refs: Array<[string, string]> = [];

  const record = data as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const v = record[key];
    if (typeof v === "string") {
      refs.push([key, v]);
    } else if (v && typeof v === "object" && "text" in v && typeof v.text === "string") {
      const ayahKeys = "ayah_keys" in v && Array.isArray(v.ayah_keys) ? v.ayah_keys : null;
      const group = ayahKeys && ayahKeys.length > 0 ? ayahKeys.map(String) : [key];
      const plain = stripHtml(v.text);
      objects.set(key, { text: plain, group });
    }
  }

  const rowsByKey = new Map<string, [number, number, string, string]>();
  for (const [key, entry] of objects) {
    const { text, group } = entry;
    const groupJson = JSON.stringify(group);
    for (const k of group) {
      const [s, a] = k.split(":").map((n) => parseInt(n, 10));
      if (Number.isFinite(s) && Number.isFinite(a)) {
        rowsByKey.set(k, [s, a, text, groupJson]);
      }
    }
    const [sk, ak] = key.split(":").map((n) => parseInt(n, 10));
    if (Number.isFinite(sk) && Number.isFinite(ak) && !rowsByKey.has(key)) {
      rowsByKey.set(key, [sk, ak, text, groupJson]);
    }
  }

  for (const [key, target] of refs) {
    const resolved = rowsByKey.get(target);
    if (!resolved) continue;
    const [sk, ak] = key.split(":").map((n) => parseInt(n, 10));
    if (!Number.isFinite(sk) || !Number.isFinite(ak)) continue;
    rowsByKey.set(key, [sk, ak, resolved[2], resolved[3]]);
  }

  const rows = Array.from(rowsByKey.values());
  await batchInsert(
    db,
    "INSERT OR REPLACE INTO qiraat_encyclopedia (surah, ayah, text, ayah_group) VALUES (?, ?, ?, ?)",
    rows,
  );
  console.log(`[Import] qiraat_encyclopedia done: ${rows.length} rows`);
}

export async function importAsbabAlNuzul(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = await loadData<AsbabPayload | null>("asbab-al-nuzul.json");
  releaseData("asbab-al-nuzul.json");
  if (!data || typeof data !== "object" || data.schema_version !== "1.0") {
    throw new Error("Unsupported asbab_al_nuzul schema_version");
  }
  const source = typeof data.source?.repository === "string" ? data.source.repository : "asbab-al-nuzul-dataset";
  const rows = (Array.isArray(data.rows) ? data.rows : [])
    .map((row: Record<string, unknown>): [number, number, string, string, string] | null => {
      const surah = Number(row.surah);
      const ayah = Number(row.ayah);
      const occasions = Array.isArray(row.occasions)
        ? row.occasions.map((text: unknown) => stripHtml(String(text ?? "")).trim()).filter(Boolean)
        : [];
      const ayahGroup = Array.isArray(row.ayah_group) ? row.ayah_group.map(String) : [`${surah}:${ayah}`];
      if (!Number.isInteger(surah) || !Number.isInteger(ayah) || occasions.length === 0) return null;
      return [surah, ayah, JSON.stringify(occasions), JSON.stringify(ayahGroup), source];
    })
    .filter(
      (row: [number, number, string, string, string] | null): row is [number, number, string, string, string] =>
        row !== null,
    );

  onProgress({
    step: "Asbab al-Nuzul",
    current: 19,
    total: TOTAL_STEPS,
    detail: `${rows.length} ayahs`,
  });

  await batchInsert(
    db,
    "INSERT OR REPLACE INTO asbab_al_nuzul (surah, ayah, occasions_json, ayah_group, source) VALUES (?, ?, ?, ?, ?)",
    rows,
  );
  console.log(`[Import] asbab_al_nuzul done: ${rows.length} rows`);
}

export async function importReflectionJourneyLevels(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const [seedData, surahRows, storedFingerprint, existingCountRow] = await Promise.all([
    loadData("reflection-journey.json"),
    db.getAllAsync<{ number: number; ayah_count: number }>("SELECT number, ayah_count FROM surahs"),
    readSetting(db, "reflection_journey_content_fingerprint"),
    db.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM reflection_journey_levels"),
  ]);
  releaseData("reflection-journey.json");

  const ayahCountIndex = buildAyahCountIndex({ surahs: surahRows });
  const parsed = loadAndValidateReflectionJourneySeed(seedData, ayahCountIndex);
  const fingerprint = computeReflectionJourneyFingerprint(parsed);
  const existingCount = existingCountRow?.count ?? 0;
  const shouldReimport = storedFingerprint !== fingerprint || existingCount !== parsed.levels.length;

  onProgress({
    step: "Reflection Journey",
    current: 21,
    total: TOTAL_STEPS,
    detail: `${parsed.levels.length} levels`,
  });

  if (!shouldReimport) {
    return;
  }

  await db.withTransactionAsync(async (tx) => {
    await tx.runAsync("DELETE FROM reflection_journey_levels");
    if (parsed.levels.length > 0) {
      await insertPreparedRows(
        tx,
        `INSERT INTO reflection_journey_levels
          (id, slug, order_index, title_en, title_ar, summary_en, summary_ar, response_prompt_en, response_prompt_ar, estimated_minutes, content_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        parsed.levels.map((level) => [
          level.id,
          level.slug,
          level.order,
          level.title.en,
          level.title.ar,
          level.summary?.en ?? null,
          level.summary?.ar ?? null,
          level.responsePrompt.en,
          level.responsePrompt.ar,
          level.estimatedMinutes ?? null,
          JSON.stringify(level.blocks),
        ]),
      );
    }
    await writeSetting(tx, "reflection_journey_content_fingerprint", fingerprint);
  });

  console.log(`[Import] Reflection Journey done: ${parsed.levels.length} levels`);
}
