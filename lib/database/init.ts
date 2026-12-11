import { Platform } from "react-native";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { insertPreparedRows } from "@/lib/database/bulk-insert";
import {
  MUTASHABIHAT_DATA_VERSION,
  MUTASHABIHAT_ROWS_FILE,
  RETIRED_SIMILAR_CARD_IDS,
  refreshMutashabihatRows,
  retireSimilarCards,
} from "@/lib/database/mutashabihat-rows";
import {
  addColumnIfMissing,
  createSchema,
  createQuranTextIndexes,
  hasColumn,
  migrateUserSchema,
  QF_SYNC_QUEUE_DDL,
  readTableColumns,
  SYNC_QUEUE_DDL,
  WARM_CONNECTION_PRAGMAS_SQL,
  type TableColumns,
} from "./schema";
import { reconcileLegacyHabitDaysOnce } from "@/lib/habit/reconcile";
import {
  compareAppVersions,
  HABIT_SETTING_KEYS,
  keepProfileOnDevice,
  markOldRulesRunsOnce,
  noteAndroidClientVersion,
  noteHabitRulesClientOnce,
} from "@/lib/habit/settings";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { protectExcuseReasons } from "@/lib/habit/excuse-privacy";
import { ENGAGEMENT_LOG_RETENTION_DAYS, pruneEngagementLog } from "@/lib/engagement/log";
import { installedAppVersion } from "@/lib/app-update/build-info";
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

// Platform-specific native asset loaders live in native-loaders.*.

// ─── Fetch cache ────────────────────────────────────────────
// Many importers load the same JSON (quran-data.json is used 4x). Caching
// the in-flight promise dedupes fetches AND lets us pre-warm loads in
// parallel while serialized SQLite inserts run. Cleared on importFinished().
const loadCache = new Map<string, Promise<any>>();
const tafseerCache = new Map<number, Promise<any>>();

function clearImportCaches() {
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

const loadData = (filename: string) =>
  cachedLoad(loadCache, filename, async (name) =>
    Platform.OS === "web" ? (await fetch(`/data/${name}`)).json() : loadNativeData(name),
  );

/** Drops a pre-warmed JSON promise once its final importer finishes so peak import heap stays bounded. */
function releaseData(filename: string): void {
  loadCache.delete(filename);
}

const loadTafseerFile = (surahNumber: number) =>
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

async function doLoadTafsirSourceFile(source: TafsirSourceId, surahNumber: number): Promise<any> {
  if (Platform.OS === "web") {
    const path = `/data/tafsir-sources/${source}/${surahNumber}.json`;
    const DecompressionStreamCtor = (globalThis as any).DecompressionStream;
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

// ─── Types & helpers ─────────────────────────────────────────

export type ImportProgress = {
  step: string;
  current: number;
  total: number;
  detail?: string;
};

type ProgressCallback = (progress: ImportProgress) => void;

// Bump this whenever a new import step is added so the progress bar caps at
// 100% and the step counter shows accurate "N / total" labels.
const TOTAL_STEPS = 22;

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, "").trim();
}

/** Strip Arabic diacritics (tashkeel) for search-friendly text */
const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0640]/g;
function stripDiacritics(text: string): string {
  return text.replace(ARABIC_DIACRITICS, "");
}

async function loadCanonicalWordsByAyah(db: DatabaseExecutor): Promise<Map<string, CanonicalWord[]>> {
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

async function isPopulated(db: DatabaseExecutor): Promise<boolean> {
  try {
    const result = await db.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM surahs");
    return (result?.count ?? 0) >= 114;
  } catch {
    return false;
  }
}

// Written only after a full first-launch import. Content tables alone cannot tell a finished import
// from one that Android killed halfway, because surahs are imported first.
const CONTENT_IMPORT_MARKER = "content_import_complete_v1";

// Tables filled by the first-launch import with plain INSERTs or partial rows. A resumed import
// clears them first so it cannot duplicate rows. User-owned tables are never listed here.
const FIRST_LAUNCH_CONTENT_TABLES = [
  "quran_text",
  "juz_map",
  "hizb_map",
  "word_roots",
  "translations",
  "page_map",
  "word_translations",
  "word_irab",
  "tajweed_rules",
  "page_lines",
] as const;

export type ContentImportState = "fresh" | "resume" | "complete";

async function countRows(db: DatabaseExecutor, sql: string): Promise<number> {
  try {
    const row = await db.getFirstAsync<{ count: number }>(sql);
    return row?.count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Decides whether the bundled Quran content must be imported. Installs from before the marker
 * existed count as complete when their core tables are full; anything else with surahs present
 * was interrupted and resumes.
 */
export async function resolveContentImportState(db: DatabaseExecutor): Promise<ContentImportState> {
  if (!(await isPopulated(db))) return "fresh";
  if ((await readSetting(db, CONTENT_IMPORT_MARKER).catch(() => null)) === "1") return "complete";

  const coreChecks = [
    ["SELECT COUNT(*) as count FROM quran_text", 6236],
    ["SELECT COUNT(*) as count FROM translations", 6236],
    ["SELECT COUNT(*) as count FROM tafseer WHERE source = 'muyassar'", 6236],
    ["SELECT COUNT(*) as count FROM juz_map", 1],
    ["SELECT COUNT(*) as count FROM hizb_map", 1],
    ["SELECT COUNT(*) as count FROM page_map", 604],
    ["SELECT COUNT(*) as count FROM word_roots", 1],
    ["SELECT COUNT(*) as count FROM word_translations", 1],
    ["SELECT COUNT(*) as count FROM word_irab", 1],
    ["SELECT COUNT(*) as count FROM tajweed_rules", 1],
  ] as const;
  for (const [sql, minimum] of coreChecks) {
    if ((await countRows(db, sql)) < minimum) return "resume";
  }
  await writeSetting(db, CONTENT_IMPORT_MARKER, "1");
  return "complete";
}

async function clearPartialContentImport(db: AppDatabase): Promise<void> {
  for (const table of FIRST_LAUNCH_CONTENT_TABLES) {
    await db.execAsync(`DELETE FROM ${table}`);
  }
  await db.execAsync("DELETE FROM tafseer WHERE source IN ('muyassar', 'zilal')");
}

const BASMALA_SEARCH_PREFIX = "بسم الله الرحمن الرحيم ";

function dropFirstWords(text: string, count: number): string {
  return text.split(" ").slice(count).join(" ");
}

/**
 * The bundled plain text once prefixed ayah 1 of every surah except Al-Fatiha and At-Tawba with the
 * Basmala, so copying, searching or reviewing 2:1 gave "بسم الله الرحمن الرحيم الم". The Basmala
 * opens the surah but is not part of that ayah (Al-Fatiha 1:1 is the exception). The bundled data is
 * corrected; this removes the prefix from databases imported before the correction.
 */
export async function removeBasmalaPrefixFromFirstAyahs(db: AppDatabase): Promise<number> {
  const probe = await db.getFirstAsync<{ text_search: string }>(
    "SELECT text_search FROM quran_text WHERE surah = 2 AND ayah = 1",
  );
  if (!probe?.text_search?.startsWith(BASMALA_SEARCH_PREFIX)) return 0;
  const rows = await db.getAllAsync<{ surah: number; text_uthmani: string; text_clean: string; text_search: string }>(
    "SELECT surah, text_uthmani, text_clean, text_search FROM quran_text WHERE ayah = 1 AND surah NOT IN (1, 9)",
  );
  const updates = rows
    .filter((row) => row.text_search.startsWith(BASMALA_SEARCH_PREFIX))
    .map((row) => [
      dropFirstWords(row.text_uthmani, 4),
      dropFirstWords(row.text_clean, 4),
      dropFirstWords(row.text_search, 4),
      row.surah,
    ]);
  await batchInsert(
    db,
    "UPDATE quran_text SET text_uthmani = ?, text_clean = ?, text_search = ? WHERE surah = ? AND ayah = 1",
    updates,
  );
  return updates.length;
}

async function batchInsert(db: AppDatabase, sql: string, rows: any[][], batchSize: number = 500): Promise<void> {
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    await db.withTransactionAsync((tx) => insertPreparedRows(tx, sql, batch));
  }
}

async function readSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [key]);
  return row?.value ?? null;
}

async function writeSetting(db: DatabaseExecutor, key: string, value: string): Promise<void> {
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

async function ensureDefaultSurahEnglishNames(db: AppDatabase): Promise<void> {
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

async function importTableRows(
  db: AppDatabase,
  onProgress: ProgressCallback,
  spec: { step: string; current: number; detail: string; logName: string; sql: string; rows: any[][] },
): Promise<void> {
  onProgress({ step: spec.step, current: spec.current, total: TOTAL_STEPS, detail: spec.detail });
  console.log(`[Import] Importing ${spec.rows.length} ${spec.logName} rows...`);
  await batchInsert(db, spec.sql, spec.rows);
  console.log(`[Import] ${spec.logName} done: ${spec.rows.length} rows`);
}

async function importSurahs(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const surahs = (await loadData("quran-data.json")).tables.surahs;
  await importTableRows(db, onProgress, {
    step: "Surahs",
    current: 1,
    detail: `${surahs.length} surahs`,
    logName: "surahs",
    sql: "INSERT OR IGNORE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, ?, ?)",
    rows: surahs.map((s: any) => [
      s.number,
      s.name_arabic,
      DEFAULT_SURAH_ENGLISH_NAMES.get(s.number) ?? s.name_english,
      s.ayah_count,
      s.revelation_type,
    ]),
  });
}

async function importSurahInfo(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = await loadData("surah-info.json");
  releaseData("surah-info.json");
  if (!Array.isArray(data)) throw new Error("Invalid surah-info.json");
  await importTableRows(db, onProgress, {
    step: "Surah Information",
    current: 22,
    detail: `${data.length} entries`,
    logName: "surah_info",
    sql: "INSERT OR REPLACE INTO surah_info (surah, language, summary, sections_json, source_name, source_url) VALUES (?, ?, ?, ?, ?, ?)",
    rows: data.map((entry: any) => [
      entry.surah,
      entry.language,
      entry.summary,
      JSON.stringify(Array.isArray(entry.sections) ? entry.sections : []),
      entry.sourceName,
      entry.sourceUrl ?? null,
    ]),
  });
}

async function importQuranText(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const [quranData, qcf2Data] = await Promise.all([loadData("quran-data.json"), loadData("quran-qcf2.json")]);
  releaseData("quran-qcf2.json");
  const texts = quranData.tables.quran_text;
  const qcf2Map = new Map<string, { code_v2: string; v2_page: number }>(
    qcf2Data.map((v: any) => [v.verse_key, { code_v2: v.code_v2, v2_page: v.v2_page }]),
  );
  await importTableRows(db, onProgress, {
    step: "Quran Text",
    current: 2,
    detail: `${texts.length} ayahs`,
    logName: "quran_text",
    sql: "INSERT OR IGNORE INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page, text_search) VALUES (?, ?, ?, ?, ?, ?, ?)",
    rows: texts.map((t: any) => {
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

async function importJuzAndHizb(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const { juz_map: juzMap, hizb_map: hizbMap } = (await loadData("quran-data.json")).tables;
  onProgress({
    step: "Juz & Hizb Maps",
    current: 3,
    total: TOTAL_STEPS,
    detail: `${juzMap.length} juz + ${hizbMap.length} hizb`,
  });
  await batchInsert(
    db,
    "INSERT INTO juz_map (juz, surah, ayah_start, ayah_end) VALUES (?, ?, ?, ?)",
    juzMap.map((j: any) => [j.juz, j.surah, j.ayah_start, j.ayah_end]),
  );
  await batchInsert(
    db,
    "INSERT INTO hizb_map (hizb, surah_start, ayah_start, surah_end, ayah_end) VALUES (?, ?, ?, ?, ?)",
    hizbMap.map((h: any) => [h.hizb, h.surah_start, h.ayah_start, h.surah_end, h.ayah_end]),
  );
}

async function importWordRoots(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const roots = (await loadData("quran-data.json")).tables.word_roots;
  // Final consumer of quran-data.json — release the ~8 MB parsed payload immediately.
  releaseData("quran-data.json");
  await importTableRows(db, onProgress, {
    step: "Word Roots",
    current: 4,
    detail: `${roots.length} words`,
    logName: "word_roots",
    sql: "INSERT INTO word_roots (surah, ayah, word_pos, word_text, root, lemma) VALUES (?, ?, ?, ?, ?, ?)",
    rows: roots.map((r: any) => [r.surah, r.ayah, r.word_pos, r.word_text, r.root ?? null, r.lemma ?? null]),
  });
}

async function importTafseer(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  // Fetch all 114 files in parallel instead of sequentially.
  const tafseerResults = await Promise.all(Array.from({ length: 114 }, (_, i) => loadTafseerFile(i + 1)));
  tafseerCache.clear();
  const rows = tafseerResults.flatMap((data, idx) =>
    (data.ayahs || data).map((entry: any) => [entry.surah ?? idx + 1, entry.ayah, "muyassar", entry.text]),
  );
  await importTableRows(db, onProgress, {
    step: "Tafsir",
    current: 5,
    detail: "Al-Muyassar (114 files)",
    logName: "tafseer (muyassar)",
    sql: "INSERT OR IGNORE INTO tafseer (surah, ayah, source, text) VALUES (?, ?, ?, ?)",
    rows,
  });
}

async function importZilal(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = (await loadData("zilal.json")).data;
  releaseData("zilal.json");
  const rows: any[][] = [];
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

async function importTranslations(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const translationData = await loadData("translation-sahih.json");
  releaseData("translation-sahih.json");
  const rows = translationData.flatMap((surah: any) => surah.verses.map((v: any) => [surah.id, v.id, v.translation]));
  await importTableRows(db, onProgress, {
    step: "Translations",
    current: 8,
    detail: "Sahih International",
    logName: "translations",
    sql: "INSERT OR IGNORE INTO translations (surah, ayah, text_en) VALUES (?, ?, ?)",
    rows,
  });
}

async function importPageMap(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const pageMapData = await loadData("page-map.json");
  releaseData("page-map.json");
  await importTableRows(db, onProgress, {
    step: "Page Map",
    current: 9,
    detail: "604 pages",
    logName: "page_map",
    sql: "INSERT OR IGNORE INTO page_map (page, surah_start, ayah_start, surah_end, ayah_end) VALUES (?, ?, ?, ?, ?)",
    rows: pageMapData.map((p: any) => [p.page, p.start.surah_number, p.start.verse, p.end.surah_number, p.end.verse]),
  });
}

async function importWordTranslations(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const wbwData = await loadData("wbw/wbw.json");
  releaseData("wbw/wbw.json");
  await importTableRows(db, onProgress, {
    step: "Word-by-Word",
    current: 10,
    detail: `${wbwData.length} words`,
    logName: "word_translations",
    sql: "INSERT OR IGNORE INTO word_translations (surah, ayah, word_pos, word_arabic, translation_en, transliteration) VALUES (?, ?, ?, ?, ?, ?)",
    rows: wbwData.map((w: any) => [w.surah_number, w.ayah_number, w.word_number, null, stripHtml(w.text), null]),
  });
}

async function importWordIrab(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const masaqData = await loadData("masaq/masaq-aggregated.json");
  releaseData("masaq/masaq-aggregated.json");
  await importTableRows(db, onProgress, {
    step: "Grammar (إعراب)",
    current: 11,
    detail: `${masaqData.length} words`,
    logName: "word_irab",
    sql: "INSERT OR IGNORE INTO word_irab (surah, ayah, word_pos, arabic_word, morphological_tag, syntactic_function, root, lemma, pattern) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    rows: masaqData.map((m: any) => [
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

async function importPageLines(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const pageLinesData = await loadData("layout/page-lines.json");
  releaseData("layout/page-lines.json");
  await importTableRows(db, onProgress, {
    step: "Page Layout",
    current: 13,
    detail: `${pageLinesData.length} lines`,
    logName: "page_lines",
    sql: "INSERT OR IGNORE INTO page_lines (page_number, line_number, line_type, is_centered, first_word_id, last_word_id, surah_number) VALUES (?, ?, ?, ?, ?, ?, ?)",
    rows: pageLinesData.map((l: any) => [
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

async function importTajweed(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const tajweedData = await loadData("tajweed.json");
  releaseData("tajweed.json");
  const rows = tajweedData.flatMap((ayah: any) =>
    (ayah.annotations ?? []).map((ann: any) => [ayah.surah, ayah.ayah, ann.rule, ann.start, ann.end]),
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

async function importWordMeaningsAr(
  db: AppDatabase,
  onProgress: ProgressCallback,
  sharedCanonicalByAyah?: Map<string, CanonicalWord[]>,
): Promise<void> {
  const data = await loadData("wbw-arabic-meanings.json");
  releaseData("wbw-arabic-meanings.json");
  if (!Array.isArray(data)) return;
  const canonicalByAyah = sharedCanonicalByAyah ?? (await loadCanonicalWordsByAyah(db));
  await importTableRows(db, onProgress, {
    step: "Arabic Meanings",
    current: 14,
    detail: `${data.length} words`,
    logName: "word_meanings_ar",
    sql: "INSERT OR REPLACE INTO word_meanings_ar (surah, ayah, word_pos, word, meaning) VALUES (?, ?, ?, ?, ?)",
    rows: mapRowsToCanonicalWords(
      canonicalByAyah,
      data,
      (w) => [`${w.surah}:${w.ayah}`],
      (w) => (w.meaning ? String(w.meaning) : null),
      "\n\n",
    ),
  });
}

async function importWordIrabDaas(
  db: AppDatabase,
  onProgress: ProgressCallback,
  sharedCanonicalByAyah?: Map<string, CanonicalWord[]>,
): Promise<void> {
  const data = await loadData("irab-per-word.json");
  releaseData("irab-per-word.json");
  if (!Array.isArray(data)) return;
  const canonicalByAyah = sharedCanonicalByAyah ?? (await loadCanonicalWordsByAyah(db));
  await importTableRows(db, onProgress, {
    step: "Da'as Iʿrab",
    current: 15,
    detail: `${data.length} words`,
    logName: "word_irab_daas",
    sql: "INSERT OR REPLACE INTO word_irab_daas (surah, ayah, word_pos, word, irab) VALUES (?, ?, ?, ?, ?)",
    rows: mapRowsToCanonicalWords(
      canonicalByAyah,
      data,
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
    mapRow: (key: string, value: any) => any[];
  },
): Promise<void> {
  const data = await loadData(spec.file);
  releaseData(spec.file);
  if (!data || typeof data !== "object") return;
  const keys = Object.keys(data).filter((k) => !k.startsWith("_"));
  await importTableRows(db, onProgress, {
    step: spec.step,
    current: spec.current,
    detail: `${keys.length} rules`,
    logName: spec.logName,
    sql: spec.sql,
    rows: keys.map((key) => spec.mapRow(key, (data as any)[key] ?? {})),
  });
}

const importTajweedRulesAr = (db: AppDatabase, onProgress: ProgressCallback) =>
  importTajweedRulesLocale(db, onProgress, {
    file: "tajweed-rules-ar.json",
    step: "Tajweed (AR)",
    current: 16,
    logName: "tajweed_rules_ar",
    sql: "INSERT OR REPLACE INTO tajweed_rules_ar (rule_key, name_ar, short_ar, description_ar) VALUES (?, ?, ?, ?)",
    mapRow: (key, v) => [key, v.name_ar ?? null, v.short_ar ?? null, v.description_ar ?? null],
  });

const importTajweedRulesEn = (db: AppDatabase, onProgress: ProgressCallback) =>
  importTajweedRulesLocale(db, onProgress, {
    file: "tajweed-rules-en.json",
    step: "Tajweed (EN)",
    current: 17,
    logName: "tajweed_rules_en",
    sql: "INSERT OR REPLACE INTO tajweed_rules_en (rule_key, name, name_ar, short, description) VALUES (?, ?, ?, ?, ?)",
    mapRow: (key, v) => [key, v.name ?? null, v.name_ar ?? null, v.short ?? null, v.description ?? null],
  });

async function importQiraatEncyclopedia(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = await loadData("al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json");
  releaseData("al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json");
  if (!data || typeof data !== "object") return;
  onProgress({ step: "Qiraʾat", current: 18, total: TOTAL_STEPS, detail: "…" });
  console.log(`[Import] Building qiraat_encyclopedia rows...`);

  // Two pass: first collect object entries (with text). Second pass: resolve string refs.
  type Entry = { text: string; group: string[] };
  const objects = new Map<string, Entry>();
  const refs: Array<[string, string]> = [];

  for (const key of Object.keys(data)) {
    const v = (data as any)[key];
    if (typeof v === "string") {
      refs.push([key, v]);
    } else if (v && typeof v === "object" && typeof v.text === "string") {
      const group = Array.isArray(v.ayah_keys) && v.ayah_keys.length > 0 ? v.ayah_keys.map(String) : [key];
      const plain = stripHtml(v.text);
      objects.set(key, { text: plain, group });
    }
  }

  // Rows for object entries — insert one row per key in ayah_keys (or just the entry key if no group)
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
    // Also make sure the primary key itself is present even if ayah_keys was empty
    const [sk, ak] = key.split(":").map((n) => parseInt(n, 10));
    if (Number.isFinite(sk) && Number.isFinite(ak) && !rowsByKey.has(key)) {
      rowsByKey.set(key, [sk, ak, text, groupJson]);
    }
  }

  // String refs: resolve to the target's text + group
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

async function importAsbabAlNuzul(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  const data = await loadData("asbab-al-nuzul.json");
  releaseData("asbab-al-nuzul.json");
  if (!data || typeof data !== "object" || data.schema_version !== "1.0") {
    throw new Error("Unsupported asbab_al_nuzul schema_version");
  }
  const source = typeof data.source?.repository === "string" ? data.source.repository : "asbab-al-nuzul-dataset";
  const rows = (Array.isArray(data.rows) ? data.rows : [])
    .map((row: any) => {
      const surah = Number(row.surah);
      const ayah = Number(row.ayah);
      const occasions = Array.isArray(row.occasions)
        ? row.occasions.map((text: unknown) => stripHtml(String(text ?? "")).trim()).filter(Boolean)
        : [];
      const ayahGroup = Array.isArray(row.ayah_group) ? row.ayah_group.map(String) : [`${surah}:${ayah}`];
      if (!Number.isInteger(surah) || !Number.isInteger(ayah) || occasions.length === 0) return null;
      return [surah, ayah, JSON.stringify(occasions), JSON.stringify(ayahGroup), source];
    })
    .filter(Boolean) as any[][];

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

async function importReflectionJourneyLevels(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  // Ayah counts come from the surahs table: parsing the 8 MB quran-data.json for them on every
  // native launch delayed startup.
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

async function runNewTabImports(db: AppDatabase, onProgress: ProgressCallback): Promise<boolean> {
  let allSucceeded = true;
  // Idempotent: only import tables that are empty. Safe to call on fresh
  // installs and existing installs alike. Wrap each in try/catch so a
  // single bad dataset doesn't block the rest.
  const tableExists = async (table: string): Promise<boolean> => {
    try {
      await db.getFirstAsync(`SELECT 1 FROM ${table} LIMIT 1`);
      return true;
    } catch {
      return false;
    }
  };

  const safeHasRows = async (table: string): Promise<boolean> => {
    try {
      const r = await db.getFirstAsync<{ found: number }>(`SELECT EXISTS(SELECT 1 FROM ${table}) AS found`);
      return Boolean(r?.found);
    } catch {
      return false;
    }
  };

  const safeHasAtLeast = async (table: string, minRows: number): Promise<boolean> => {
    try {
      const r = await db.getFirstAsync<{ c: number }>(
        `SELECT COUNT(*) AS c FROM (SELECT 1 FROM ${table} LIMIT ?)`,
        [minRows],
      );
      return (r?.c ?? 0) >= minRows;
    } catch {
      return false;
    }
  };

  const safeImport = async (label: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      allSucceeded = false;
      console.error(`[Import] ${label} failed:`, e);
    }
  };

  if (await tableExists("word_meanings_ar")) {
    const check = await db.getFirstAsync<{
      stale_word: string | null;
      has_canonical: number;
      has_any: number;
    }>(
      `SELECT
         (SELECT word FROM word_meanings_ar WHERE surah = 2 AND ayah = 255 AND word_pos = 1) AS stale_word,
         EXISTS(SELECT 1 FROM word_meanings_ar WHERE surah = 2 AND ayah = 255 AND word_pos = 6) AS has_canonical,
         EXISTS(SELECT 1 FROM word_meanings_ar) AS has_any`,
    );
    const stale = !!check?.stale_word || (Boolean(check?.has_any) && !check?.has_canonical);
    if (stale) {
      console.log("[Import] word_meanings_ar: stale source-position data detected — re-importing");
      await db.execAsync("DELETE FROM word_meanings_ar");
    }
  }
  const importIfEmpty = async (table: string, fn: () => Promise<void>) => {
    if (!(await safeHasRows(table))) await safeImport(table, fn);
  };
  let sharedCanonicalByAyah: Map<string, CanonicalWord[]> | undefined;
  const getCanonicalByAyah = async () => {
    sharedCanonicalByAyah ??= await loadCanonicalWordsByAyah(db);
    return sharedCanonicalByAyah;
  };
  await importIfEmpty("word_meanings_ar", async () =>
    importWordMeaningsAr(db, onProgress, await getCanonicalByAyah()),
  );

  // Detect old Da'as data. Earlier imports copied source positions directly,
  // so grouped Fatiha rows made 1:2 word 1 point at "اسْمَ" instead of
  // "الْحَمْدُ". Rebuild with canonical MASAQ word positions.
  if (await tableExists("word_irab_daas")) {
    const check = await db.getFirstAsync<{ fatiha_word: string | null; has_1_1: number }>(
      `SELECT
         (SELECT word FROM word_irab_daas WHERE surah = 1 AND ayah = 2 AND word_pos = 1) AS fatiha_word,
         EXISTS(SELECT 1 FROM word_irab_daas WHERE surah = 1 AND ayah = 1) AS has_1_1`,
    );
    const has11 = Boolean(check?.has_1_1);
    const stale =
      (has11 && check?.fatiha_word == null) ||
      (check?.fatiha_word != null && normalizeArabicWord(check.fatiha_word) !== normalizeArabicWord("الْحَمْدُ")) ||
      (has11 && !(await safeHasAtLeast("word_irab_daas", 1000)));
    if (stale) {
      console.log("[Import] word_irab_daas: stale source-position data detected — re-importing");
      await db.execAsync("DELETE FROM word_irab_daas");
    }
  }
  await importIfEmpty("word_irab_daas", async () =>
    importWordIrabDaas(db, onProgress, await getCanonicalByAyah()),
  );
  // Release the 77k-word lookup map as soon as both canonical-word importers finish.
  sharedCanonicalByAyah = undefined;
  await importIfEmpty("tajweed_rules_ar", () => importTajweedRulesAr(db, onProgress));
  await importIfEmpty("tajweed_rules_en", () => importTajweedRulesEn(db, onProgress));
  await importIfEmpty("qiraat_encyclopedia", () => importQiraatEncyclopedia(db, onProgress));
  await importIfEmpty("asbab_al_nuzul", () => importAsbabAlNuzul(db, onProgress));
  // The similar-verse rows come only from the generated rows file, never the raw NourQuran JSON,
  // whose passages are not aligned with the Quran text (lib/database/mutashabihat-rows.ts).
  await safeImport("mutashabihat", async () => {
    const refresh = await refreshMutashabihatRows(db, async () => {
      const rows = await loadData(MUTASHABIHAT_ROWS_FILE);
      releaseData(MUTASHABIHAT_ROWS_FILE);
      return rows;
    });
    if (refresh.replaced || refresh.retiredCards.length > 0) {
      console.log(
        `[Import] similar-verse rows ${refresh.replaced ? "refreshed" : "current"}; ${refresh.retiredCards.length} cards of retired slots deleted`,
      );
    }
  });
  if (Platform.OS !== "web") {
    await safeImport("reflection_journey_levels", () => importReflectionJourneyLevels(db, onProgress));
  }
  return allSucceeded;
}

async function ensureQfUserSyncSchema(db: DatabaseExecutor, columns: TableColumns): Promise<void> {
  const added: [table: string, column: string, definition: string][] = [
    ["bookmarks", "updated_at", "updated_at TEXT"],
    ["bookmarks", "deleted_at", "deleted_at TEXT"],
    ["bookmarks", "qf_bookmark_id", "qf_bookmark_id TEXT"],
    ["bookmarks", "qf_synced_at", "qf_synced_at TEXT"],
    ["bookmarks", "qf_sync_error", "qf_sync_error TEXT"],
    ["bookmarks", "qf_is_in_default_collection", "qf_is_in_default_collection INTEGER NOT NULL DEFAULT 0"],
    ["bookmarks", "qf_collections_count", "qf_collections_count INTEGER NOT NULL DEFAULT 0"],
    ["study_cards", "updated_at", "updated_at TEXT"],
    ["study_cards", "suspended_at", "suspended_at TEXT"],
    ["study_cards", "buried_until", "buried_until TEXT"],
    ["study_cards", "marked_at", "marked_at TEXT"],
    ["study_cards", "deleted_at", "deleted_at TEXT"],
    ["private_notes", "updated_at", "updated_at TEXT"],
    ["private_notes", "qf_note_id", "qf_note_id TEXT"],
    ["private_notes", "qf_synced_at", "qf_synced_at TEXT"],
    ["private_notes", "qf_sync_error", "qf_sync_error TEXT"],
    ["private_notes", "qf_ranges_json", "qf_ranges_json TEXT"],
    ["reflection_journey_entries", "updated_at", "updated_at TEXT"],
  ];
  for (const [table, column, definition] of added) {
    await addColumnIfMissing(db, columns, table, column, definition);
  }

  await db.execAsync(`
    UPDATE bookmarks SET updated_at = created_at WHERE updated_at IS NULL;
    UPDATE study_cards SET updated_at = created_at WHERE updated_at IS NULL;
    UPDATE private_notes SET updated_at = created_at WHERE updated_at IS NULL;
    UPDATE reflection_journey_entries SET updated_at = created_at WHERE updated_at IS NULL;
    ${QF_SYNC_QUEUE_DDL};
    CREATE INDEX IF NOT EXISTS idx_qf_sync_queue_status ON qf_sync_queue(status, id);
    CREATE INDEX IF NOT EXISTS idx_qf_sync_queue_local ON qf_sync_queue(entity_type, local_id);
    CREATE INDEX IF NOT EXISTS idx_bookmarks_updated ON bookmarks(updated_at);
    CREATE INDEX IF NOT EXISTS idx_bookmarks_qf_id ON bookmarks(qf_bookmark_id);
    CREATE INDEX IF NOT EXISTS idx_private_notes_qf_id ON private_notes(qf_note_id);
  `);
}

// ─── Warm-launch fast path ───────────────────────────────────
// Bump BOOT_SCHEMA_VERSION whenever schema.ts or init.ts adds a table, column, index, or
// content/data migration so existing installs re-run the full initialization once and re-stamp.
const BOOT_SCHEMA_VERSION = 1;
const BOOT_STAMP_SETTING = "device_boot_stamp_v1";

function expectedBootStamp(): string {
  return `v${BOOT_SCHEMA_VERSION}|${Platform.OS}|${MUTASHABIHAT_DATA_VERSION}|${installedAppVersion() ?? ""}`;
}

const RETIRED_IDS_PLACEHOLDERS = RETIRED_SIMILAR_CARD_IDS.map(() => "?").join(", ");

const WARM_BOOT_PROBE_SQL = `
  SELECT
    (SELECT user_version FROM pragma_user_version) AS user_version,
    (SELECT value FROM user_settings WHERE key = ?) AS boot_stamp,
    (SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL) AS client_min,
    EXISTS(SELECT 1 FROM habit_days WHERE reason IS NOT NULL AND reason <> 'other') AS has_unprotected_excuse,
    EXISTS(
      SELECT 1 FROM sync_queue
      WHERE table_name = 'habit_days'
        AND data NOT LIKE '%"reason":null%'
        AND data NOT LIKE '%"reason":"other"%'
    ) AS has_unprotected_queue,
    EXISTS(SELECT 1 FROM engagement_log WHERE local_date < ?) AS has_stale_engagement${
      RETIRED_SIMILAR_CARD_IDS.length > 0
        ? `,\n    EXISTS(SELECT 1 FROM study_cards WHERE deleted_at IS NULL AND id IN (${RETIRED_IDS_PLACEHOLDERS})) AS has_retired_cards`
        : ""
    }
`;

type WarmBootProbe = {
  user_version: number;
  boot_stamp: string | null;
  client_min: string | null;
  has_unprotected_excuse: number;
  has_unprotected_queue: number;
  has_stale_engagement: number;
  has_retired_cards?: number;
};

async function writeBootStamp(db: AppDatabase): Promise<void> {
  await writeSetting(db, BOOT_STAMP_SETTING, expectedBootStamp());
  await db.execAsync(`PRAGMA user_version = ${BOOT_SCHEMA_VERSION}`);
}

/**
 * On an already-initialized database matching this build's schema, content, and version stamp,
 * applies per-connection PRAGMAs and verifies every launch-time invariant in a single read-only
 * query. Any pending cleanup (excuse privacy, 180-day log retention, retired similar cards,
 * Android client version) runs only when detected, avoiding 170+ redundant DDL/scan statements
 * and unnecessary write transactions on every warm start.
 */
async function tryWarmBootFastPath(db: AppDatabase, onProgress: ProgressCallback): Promise<boolean> {
  await db.execAsync(WARM_CONNECTION_PRAGMAS_SQL);
  const stamp = expectedBootStamp();
  const now = new Date();
  const pruneCutoff = addDays(localDateOf(now), -ENGAGEMENT_LOG_RETENTION_DAYS);
  const params: string[] = [BOOT_STAMP_SETTING, HABIT_SETTING_KEYS.clientMin, pruneCutoff];
  if (RETIRED_SIMILAR_CARD_IDS.length > 0) {
    params.push(...RETIRED_SIMILAR_CARD_IDS);
  }
  let probe: WarmBootProbe | null = null;
  try {
    probe = await db.getFirstAsync<WarmBootProbe>(WARM_BOOT_PROBE_SQL, params);
  } catch {
    return false;
  }
  if (!probe || probe.user_version !== BOOT_SCHEMA_VERSION || probe.boot_stamp !== stamp) {
    return false;
  }

  const androidVersion = Platform.OS === "android" ? installedAppVersion() : null;
  const needsClientVersion =
    androidVersion !== null &&
    compareAppVersions(androidVersion, androidVersion) === 0 &&
    (probe.client_min === null || (compareAppVersions(probe.client_min, androidVersion) ?? -1) < 0);
  const needsExcuseProtection = Boolean(probe.has_unprotected_excuse || probe.has_unprotected_queue);
  const needsPrune = Boolean(probe.has_stale_engagement);
  const needsRetire = Boolean(probe.has_retired_cards);

  if (needsClientVersion || needsExcuseProtection || needsPrune || needsRetire) {
    await db.withTransactionAsync(async (tx) => {
      if (needsClientVersion) await noteAndroidClientVersion(tx, androidVersion);
      if (needsExcuseProtection) await protectExcuseReasons(tx);
      if (needsPrune) await pruneEngagementLog(tx, now);
      if (needsRetire) await retireSimilarCards(tx);
    });
  }

  onProgress({ step: "Complete", current: TOTAL_STEPS, total: TOTAL_STEPS, detail: "Already imported" });
  return true;
}

// ─── Main initialization ─────────────────────────────────────

export async function initializeDatabase(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  try {
    await runInitializeDatabase(db, onProgress);
  } finally {
    // Always free import caches even if an import step throws partway through.
    clearImportCaches();
  }
}

async function runInitializeDatabase(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  if (await tryWarmBootFastPath(db, onProgress)) {
    return;
  }

  console.log("[Import] Creating schema...");
  await createSchema(db);
  // One read of every table's columns replaces a probe query per column on each start.
  const columns = await readTableColumns(db);
  await migrateUserSchema(db, columns);
  await ensureQfUserSyncSchema(db, columns);
  await db.withTransactionAsync(async (tx) => {
    // Before reconcile writes days from logs, so a fresh install is not taken for an upgrade.
    await noteHabitRulesClientOnce(tx);
    await reconcileLegacyHabitDaysOnce(tx);
    // Before any reader or sync, so no streak is counted by the new rule on an upgraded device.
    await markOldRulesRunsOnce(tx);
    // P-13: web shows the settings older APKs ignore once this Android version has run on the account.
    if (Platform.OS === "android") await noteAndroidClientVersion(tx, installedAppVersion());
    // D-29: before any pull, true excuse reasons move to the device-only excuse_detail table.
    await protectExcuseReasons(tx);
    // D-27: before any pull or reader, the child choice moves off the synced settings.
    await keepProfileOnDevice(tx);
    await pruneEngagementLog(tx);
  });

  const importState = await resolveContentImportState(db);
  if (importState === "resume") {
    console.warn("[Import] Previous first-launch import was interrupted; importing again.");
    await clearPartialContentImport(db);
  }
  if (importState === "complete") {
    await ensureDefaultSurahEnglishNames(db);

    // Check if page_lines needs migration (added after initial import)
    const hasPageLines = await db.getFirstAsync<{ found: number }>(
      "SELECT EXISTS(SELECT 1 FROM page_lines) AS found",
    );
    if (!hasPageLines?.found) {
      console.log("[Import] Migrating: importing page_lines...");
      await importPageLines(db, onProgress);
    }

    // Ensure QCF2 columns exist (added after initial import)
    await addColumnIfMissing(db, columns, "quran_text", "text_qcf2", "text_qcf2 TEXT NOT NULL DEFAULT ''");
    await addColumnIfMissing(db, columns, "quran_text", "v2_page", "v2_page INTEGER NOT NULL DEFAULT 0");

    // Check if QCF2 data needs populating or updating (word grouping fix). Only "none" matters, so
    // this stops at the first populated row instead of counting all 6,236.
    const qcf2Check = await db.getFirstAsync<{ cnt: number }>(
      "SELECT EXISTS (SELECT 1 FROM quran_text WHERE text_qcf2 != '') as cnt",
    );
    // Detect old char-level splitting: verse 66:1 has 17 individual PUA chars
    // but should have 15 word groups (2 words use 2 PUA chars each).
    const needsQcf2Rewrite =
      (qcf2Check?.cnt ?? 0) > 0
        ? await db
            .getFirstAsync<{ text_qcf2: string }>("SELECT text_qcf2 FROM quran_text WHERE surah = 66 AND ayah = 1")
            .then((row) => {
              const tokens = (row?.text_qcf2 ?? "").split(/\s+/).filter(Boolean).length;
              return tokens === 17; // old data has 17 individual chars; correct data has 15 word groups
            })
        : false;

    if ((qcf2Check?.cnt ?? 0) === 0 || needsQcf2Rewrite) {
      console.log("[Import] Migrating: populating QCF2 text data...");
      const qcf2Data = await loadData("quran-qcf2.json");
      const qcf2Map = new Map<string, { code_v2: string; v2_page: number }>();
      for (const v of qcf2Data) {
        qcf2Map.set(v.verse_key, { code_v2: v.code_v2, v2_page: v.v2_page });
      }
      const updateRows: any[][] = [];
      for (const [key, val] of qcf2Map) {
        const [s, a] = key.split(":");
        updateRows.push([val.code_v2, val.v2_page, parseInt(s), parseInt(a)]);
      }
      await batchInsert(
        db,
        "UPDATE quran_text SET text_qcf2 = ?, v2_page = ? WHERE surah = ? AND ayah = ?",
        updateRows,
      );
      console.log(`[Import] QCF2 migration done: ${updateRows.length} rows updated`);
    }

    // Migrate tafseer table to multi-source schema if needed
    try {
      if (!hasColumn(columns, "tafseer", "source")) {
        console.log("[Import] Migrating tafseer table to multi-source schema...");
        await db.execAsync(`
          CREATE TABLE tafseer_new (
            surah INTEGER NOT NULL,
            ayah INTEGER NOT NULL,
            source TEXT NOT NULL DEFAULT 'muyassar',
            text TEXT NOT NULL,
            PRIMARY KEY (surah, ayah, source)
          );
          INSERT INTO tafseer_new (surah, ayah, source, text)
            SELECT surah, ayah, 'muyassar', text FROM tafseer;
          DROP TABLE tafseer;
          ALTER TABLE tafseer_new RENAME TO tafseer;
          CREATE INDEX IF NOT EXISTS idx_tafseer_source ON tafseer(source);
        `);
        console.log("[Import] Tafsir migration done.");
      }
    } catch (e) {
      console.warn("[Import] Tafsir migration check:", e);
    }

    // Import zilal if not yet imported
    const hasZilal = await db.getFirstAsync<{ found: number }>(
      "SELECT EXISTS(SELECT 1 FROM tafseer WHERE source = 'zilal') AS found",
    );
    if (!hasZilal?.found) {
      console.log("[Import] Importing zilal tafseer...");
      await importZilal(db, onProgress);
    }

    // Add text_search column for diacritics-stripped search (Phase 4 migration)
    await addColumnIfMissing(db, columns, "quran_text", "text_search", "text_search TEXT NOT NULL DEFAULT ''");
    const searchCheck = await db.getFirstAsync<{ text_search: string }>(
      "SELECT text_search FROM quran_text WHERE surah = 1 AND ayah = 1",
    );
    if (!searchCheck?.text_search) {
      console.log("[Import] Migrating: populating text_search column...");
      const allTexts = await db.getAllAsync<{ surah: number; ayah: number; text_clean: string }>(
        "SELECT surah, ayah, text_clean FROM quran_text",
      );
      const updateRows = allTexts.map((t) => [stripDiacritics(t.text_clean), t.surah, t.ayah]);
      await batchInsert(db, "UPDATE quran_text SET text_search = ? WHERE surah = ? AND ayah = ?", updateRows);
      console.log(`[Import] text_search migration done: ${updateRows.length} rows`);
    }

    await createQuranTextIndexes(db);

    const basmalaFixed = await removeBasmalaPrefixFromFirstAyahs(db);
    if (basmalaFixed > 0) console.log(`[Import] Removed the Basmala prefix from ${basmalaFixed} first ayahs`);

    // Migrate sync_queue table to add row_id, status, synced_at columns (Phase 6)
    if (!hasColumn(columns, "sync_queue", "row_id")) {
      console.log("[Import] Migrating sync_queue table...");
      try {
        await db.execAsync(`
          DROP TABLE IF EXISTS sync_queue;
          ${SYNC_QUEUE_DDL};
          CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(table_name);
          CREATE INDEX IF NOT EXISTS idx_sync_queue_status_id ON sync_queue(status, id);
          CREATE INDEX IF NOT EXISTS idx_sync_queue_status_synced ON sync_queue(status, synced_at);
          CREATE INDEX IF NOT EXISTS idx_sync_queue_table_row ON sync_queue(table_name, row_id);
        `);
        console.log("[Import] sync_queue migration done.");
      } catch (e) {
        console.warn("[Import] sync_queue migration error:", e);
      }
    }

    // Import new tab datasets if their tables are empty (migration for existing installs).
    const newTabsCurrent = await runNewTabImports(db, onProgress);
    const surahInfoCount = await db.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM surah_info");
    if ((surahInfoCount?.count ?? 0) < 228) {
      await importSurahInfo(db, onProgress);
    }

    if (newTabsCurrent) {
      await writeBootStamp(db);
    }
    clearImportCaches();
    console.log("[Import] Database already populated, skipping import.");
    onProgress({ step: "Complete", current: TOTAL_STEPS, total: TOTAL_STEPS, detail: "Already imported" });
    return;
  }

  console.log("[Import] Starting first-launch data import...");
  const startTime = Date.now();

  // Pre-warm: kick off every network fetch in parallel (web only — native
  // uses require() which is synchronous). Each call primes loadCache so
  // importers await already-in-flight promises instead of triggering fresh
  // sequential downloads.
  if (Platform.OS === "web") {
    const prewarmFiles = [
      "quran-data.json",
      "quran-qcf2.json",
      "surah-info.json",
      "reflection-journey.json",
      "zilal.json",
      "translation-sahih.json",
      "page-map.json",
      "wbw/wbw.json",
      "masaq/masaq-aggregated.json",
      "tajweed.json",
      "layout/page-lines.json",
      "wbw-arabic-meanings.json",
      "irab-per-word.json",
      "tajweed-rules-ar.json",
      "tajweed-rules-en.json",
      "al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json",
      "asbab-al-nuzul.json",
      MUTASHABIHAT_ROWS_FILE,
    ];
    for (const file of prewarmFiles) void loadData(file);
    for (let i = 1; i <= 114; i++) void loadTafseerFile(i);
  }

  await importSurahs(db, onProgress);
  await importQuranText(db, onProgress);
  await importJuzAndHizb(db, onProgress);
  await importWordRoots(db, onProgress);
  await importTafseer(db, onProgress);
  await importZilal(db, onProgress);
  await importTranslations(db, onProgress);
  await importPageMap(db, onProgress);
  await importWordTranslations(db, onProgress);
  await importWordIrab(db, onProgress);
  await importTajweed(db, onProgress);
  await importPageLines(db, onProgress);
  const newTabsCurrent = await runNewTabImports(db, onProgress);
  await importSurahInfo(db, onProgress);

  // Create tafseer source index (not in schema.ts to avoid error on old tables without source column)
  await db.execAsync("CREATE INDEX IF NOT EXISTS idx_tafseer_source ON tafseer(source)");

  await createQuranTextIndexes(db);

  // Free the fetch cache — the parsed JSON (~50MB) has been inserted into
  // SQLite and is no longer needed in memory.
  clearImportCaches();
  await writeSetting(db, CONTENT_IMPORT_MARKER, "1");
  if (newTabsCurrent) {
    await writeBootStamp(db);
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[Import] All imports complete in ${elapsed}s`);
  onProgress({ step: "Complete", current: TOTAL_STEPS, total: TOTAL_STEPS, detail: `Done in ${elapsed}s` });
}
