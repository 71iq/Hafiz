import type { DatabaseExecutor } from "@/lib/database/types";

/**
 * Immutable structural metadata from the bundled Quran database (114 surahs, 604 pages,
 * 30 juz ranges, 60 hizb rows, 6,236 ayah-to-page rows).
 *
 * Caching invariants:
 * - Keyed by `WeakMap<DatabaseExecutor, ...>` so closed/GC'd databases never leak memory.
 * - Strictly guarded by completeness checks (114 surahs, 604 pages, 60 hizbs, 30 juzes,
 *   6,236 ayahs) so partial/synthetic test databases never receive cached results.
 * - Coalesces concurrent in-flight loads for the same database handle.
 */

export type SurahMetaRow = Readonly<{
  number: number;
  name_arabic: string;
  name_english: string;
  ayah_count: number;
  revelation_type: string;
}>;

export type SurahNameRow = Readonly<{
  number: number;
  name_arabic: string;
  name_english: string;
}>;

export type JuzMapRow = Readonly<{
  juz: number;
  surah: number;
  ayah_start: number;
  ayah_end: number;
}>;

export type HizbMapRow = Readonly<{
  hizb: number;
  surah_start: number;
  ayah_start: number;
  surah_end: number;
  ayah_end: number;
}>;

export type PageMapRow = Readonly<{
  page: number;
  surah_start: number;
  ayah_start: number;
  surah_end: number;
  ayah_end: number;
}>;

export type SurahPageBoundsRow = Readonly<{
  surah: number;
  first: number;
  last: number;
  ayahs: number;
}>;

export type SurahAyahCountRow = Readonly<{
  surah: number;
  ayahs: number;
}>;

export type QuranAyahPageRow = Readonly<{
  surah: number;
  ayah: number;
  v2_page: number;
}>;

const FULL_SURAH_COUNT = 114;
const FULL_JUZ_COUNT = 30;
const FULL_HIZB_COUNT = 60;
const FULL_PAGE_COUNT = 604;
const FULL_AYAH_COUNT = 6236;

type MetadataBucket = {
  surahs?: readonly SurahMetaRow[];
  surahsInFlight?: Promise<readonly SurahMetaRow[]>;
  surahNames?: readonly SurahNameRow[];
  surahNamesInFlight?: Promise<readonly SurahNameRow[]>;
  surahNameMap?: ReadonlyMap<number, SurahNameRow>;
  surahMetaMap?: ReadonlyMap<number, SurahMetaRow>;
  juzMap?: readonly JuzMapRow[];
  juzMapInFlight?: Promise<readonly JuzMapRow[]>;
  hizbMap?: readonly HizbMapRow[];
  hizbMapInFlight?: Promise<readonly HizbMapRow[]>;
  pageMap?: readonly PageMapRow[];
  pageMapInFlight?: Promise<readonly PageMapRow[]>;
  v2PageFirstSurah?: ReadonlyMap<number, number>;
  v2PageFirstSurahInFlight?: Promise<ReadonlyMap<number, number>>;
  surahPageBounds?: readonly SurahPageBoundsRow[];
  surahPageBoundsInFlight?: Promise<readonly SurahPageBoundsRow[]>;
  surahAyahCounts?: readonly SurahAyahCountRow[];
  surahAyahCountsInFlight?: Promise<readonly SurahAyahCountRow[]>;
  quranAyahPages?: readonly QuranAyahPageRow[];
  quranAyahPagesInFlight?: Promise<readonly QuranAyahPageRow[]>;
};

const metadataByDb = new WeakMap<DatabaseExecutor, MetadataBucket>();

function bucketOf(db: DatabaseExecutor): MetadataBucket {
  let bucket = metadataByDb.get(db);
  if (!bucket) {
    bucket = {};
    metadataByDb.set(db, bucket);
  }
  return bucket;
}

function hasAllJuz(rows: readonly JuzMapRow[]): boolean {
  if (rows.length < FULL_JUZ_COUNT) return false;
  let seenMask = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const j = rows[i].juz;
    if (j >= 1 && j <= FULL_JUZ_COUNT) seenMask |= 1 << (j - 1);
  }
  return seenMask === (1 << FULL_JUZ_COUNT) - 1;
}

/** All 114 surahs with ayah count and revelation type. Cached only for full bundled DBs. */
export async function loadSurahs(db: DatabaseExecutor): Promise<readonly SurahMetaRow[]> {
  const bucket = bucketOf(db);
  if (bucket.surahs) return bucket.surahs;
  if (bucket.surahsInFlight) return bucket.surahsInFlight;

  const promise = db
    .getAllAsync<SurahMetaRow>(
      "SELECT number, name_arabic, name_english, ayah_count, revelation_type FROM surahs ORDER BY number",
    )
    .then((rows) => {
      if (rows.length === FULL_SURAH_COUNT) {
        bucket.surahs = rows;
        bucket.surahNames = rows;
        const metaMap = new Map<number, SurahMetaRow>();
        for (let i = 0; i < rows.length; i += 1) metaMap.set(rows[i].number, rows[i]);
        bucket.surahMetaMap = metaMap;
        bucket.surahNameMap = metaMap;
      }
      return rows;
    })
    .finally(() => {
      bucket.surahsInFlight = undefined;
    });

  bucket.surahsInFlight = promise;
  return promise;
}

/** Surah number, Arabic name, and English name for all surahs. Reuses `loadSurahs` if loaded. */
export async function loadSurahNames(db: DatabaseExecutor): Promise<readonly SurahNameRow[]> {
  const bucket = bucketOf(db);
  if (bucket.surahNames) return bucket.surahNames;
  if (bucket.surahs) return bucket.surahs;
  if (bucket.surahNamesInFlight) return bucket.surahNamesInFlight;

  const promise = db
    .getAllAsync<SurahNameRow>("SELECT number, name_arabic, name_english FROM surahs ORDER BY number")
    .then((rows) => {
      if (rows.length === FULL_SURAH_COUNT) {
        bucket.surahNames = rows;
        const map = new Map<number, SurahNameRow>();
        for (let i = 0; i < rows.length; i += 1) map.set(rows[i].number, rows[i]);
        bucket.surahNameMap = map;
      }
      return rows;
    })
    .finally(() => {
      bucket.surahNamesInFlight = undefined;
    });

  bucket.surahNamesInFlight = promise;
  return promise;
}

/** Synchronous cache peek for callers that want O(1) lookup when full surahs are already loaded. */
export function getCachedSurahNameMap(db: DatabaseExecutor): ReadonlyMap<number, SurahNameRow> | null {
  return metadataByDb.get(db)?.surahNameMap ?? null;
}

/** Synchronous cache peek for callers that want O(1) lookup when full v2_page->surah map is already loaded. */
export function getCachedV2PageFirstSurahMap(db: DatabaseExecutor): ReadonlyMap<number, number> | null {
  return metadataByDb.get(db)?.v2PageFirstSurah ?? null;
}

/** Map of surah number -> { number, name_arabic, name_english }. Cached for full 114-surah DBs. */
export async function loadSurahNameMap(db: DatabaseExecutor): Promise<ReadonlyMap<number, SurahNameRow>> {
  const bucket = bucketOf(db);
  if (bucket.surahNameMap) return bucket.surahNameMap;
  const rows = await loadSurahNames(db);
  if (bucket.surahNameMap) return bucket.surahNameMap;
  const map = new Map<number, SurahNameRow>();
  for (let i = 0; i < rows.length; i += 1) map.set(rows[i].number, rows[i]);
  return map;
}

/** Look up one surah name from cache if full surahs are loaded, otherwise run a point query. */
export async function loadSurahNameByNumber(
  db: DatabaseExecutor,
  surahNumber: number,
): Promise<SurahNameRow | null> {
  const bucket = bucketOf(db);
  if (bucket.surahNameMap) return bucket.surahNameMap.get(surahNumber) ?? null;
  const row = await db.getFirstAsync<{ name_arabic: string; name_english: string }>(
    "SELECT name_arabic, name_english FROM surahs WHERE number = ?",
    [surahNumber],
  );
  return row ? { number: surahNumber, name_arabic: row.name_arabic, name_english: row.name_english } : null;
}

/** All juz_map rows ordered by juz, surah, ayah_start. Cached only when all 30 juzes exist. */
export async function loadJuzMap(db: DatabaseExecutor): Promise<readonly JuzMapRow[]> {
  const bucket = bucketOf(db);
  if (bucket.juzMap) return bucket.juzMap;
  if (bucket.juzMapInFlight) return bucket.juzMapInFlight;

  const promise = db
    .getAllAsync<JuzMapRow>("SELECT juz, surah, ayah_start, ayah_end FROM juz_map ORDER BY juz, surah, ayah_start")
    .then((rows) => {
      if (hasAllJuz(rows)) bucket.juzMap = rows;
      return rows;
    })
    .finally(() => {
      bucket.juzMapInFlight = undefined;
    });

  bucket.juzMapInFlight = promise;
  return promise;
}

/** All 60 hizb_map rows ordered by hizb. Cached only when all 60 rows exist. */
export async function loadHizbMap(db: DatabaseExecutor): Promise<readonly HizbMapRow[]> {
  const bucket = bucketOf(db);
  if (bucket.hizbMap) return bucket.hizbMap;
  if (bucket.hizbMapInFlight) return bucket.hizbMapInFlight;

  const promise = db
    .getAllAsync<HizbMapRow>("SELECT hizb, surah_start, ayah_start, surah_end, ayah_end FROM hizb_map ORDER BY hizb")
    .then((rows) => {
      if (rows.length === FULL_HIZB_COUNT) bucket.hizbMap = rows;
      return rows;
    })
    .finally(() => {
      bucket.hizbMapInFlight = undefined;
    });

  bucket.hizbMapInFlight = promise;
  return promise;
}

/** All 604 page_map rows ordered by page. Cached only when all 604 rows exist. */
export async function loadPageMap(db: DatabaseExecutor): Promise<readonly PageMapRow[]> {
  const bucket = bucketOf(db);
  if (bucket.pageMap) return bucket.pageMap;
  if (bucket.pageMapInFlight) return bucket.pageMapInFlight;

  const promise = db
    .getAllAsync<PageMapRow>(
      "SELECT page, surah_start, ayah_start, surah_end, ayah_end FROM page_map ORDER BY page",
    )
    .then((rows) => {
      if (rows.length === FULL_PAGE_COUNT) bucket.pageMap = rows;
      return rows;
    })
    .finally(() => {
      bucket.pageMapInFlight = undefined;
    });

  bucket.pageMapInFlight = promise;
  return promise;
}

/**
 * First surah appearing on each `v2_page` (ordered by surah, ayah).
 * Note: differs from `page_map.surah_start` on 6 pages (586, 590, 593, 595, 597, 598)
 * because v2_page layout assigns the first ayah differently, so this queries `quran_text` directly.
 * Cached only when all 604 pages are present.
 */
export async function loadV2PageFirstSurahMap(db: DatabaseExecutor): Promise<ReadonlyMap<number, number>> {
  const bucket = bucketOf(db);
  if (bucket.v2PageFirstSurah) return bucket.v2PageFirstSurah;
  if (bucket.v2PageFirstSurahInFlight) return bucket.v2PageFirstSurahInFlight;

  const promise = db
    .getAllAsync<{ page: number; first_key: number }>(
      "SELECT v2_page AS page, MIN(surah * 1000 + ayah) AS first_key FROM quran_text WHERE v2_page > 0 GROUP BY v2_page",
    )
    .then((rows) => {
      const map = new Map<number, number>();
      for (let i = 0; i < rows.length; i += 1) {
        map.set(rows[i].page, Math.floor(rows[i].first_key / 1000));
      }
      if (map.size === FULL_PAGE_COUNT) bucket.v2PageFirstSurah = map;
      return map;
    })
    .finally(() => {
      bucket.v2PageFirstSurahInFlight = undefined;
    });

  bucket.v2PageFirstSurahInFlight = promise;
  return promise;
}

/** Per-surah first/last v2_page and ayah count across all 114 surahs. Cached only for full DBs. */
export async function loadSurahPageBounds(db: DatabaseExecutor): Promise<readonly SurahPageBoundsRow[]> {
  const bucket = bucketOf(db);
  if (bucket.surahPageBounds) return bucket.surahPageBounds;
  if (bucket.surahPageBoundsInFlight) return bucket.surahPageBoundsInFlight;

  const promise = db
    .getAllAsync<SurahPageBoundsRow>(
      "SELECT surah, MIN(v2_page) AS first, MAX(v2_page) AS last, COUNT(*) AS ayahs FROM quran_text GROUP BY surah ORDER BY surah",
    )
    .then((rows) => {
      if (rows.length === FULL_SURAH_COUNT) bucket.surahPageBounds = rows;
      return rows;
    })
    .finally(() => {
      bucket.surahPageBoundsInFlight = undefined;
    });

  bucket.surahPageBoundsInFlight = promise;
  return promise;
}

/** Per-surah ayah counts via covering index idx_quran_text_surah (avoids full quran_text table scan). */
export async function loadSurahAyahCounts(db: DatabaseExecutor): Promise<readonly SurahAyahCountRow[]> {
  const bucket = bucketOf(db);
  if (bucket.surahAyahCounts) return bucket.surahAyahCounts;
  if (bucket.surahPageBounds) return bucket.surahPageBounds;
  if (bucket.surahAyahCountsInFlight) return bucket.surahAyahCountsInFlight;

  const promise = db
    .getAllAsync<SurahAyahCountRow>(
      "SELECT surah, COUNT(*) AS ayahs FROM quran_text GROUP BY surah ORDER BY surah",
    )
    .then((rows) => {
      if (rows.length === FULL_SURAH_COUNT) bucket.surahAyahCounts = rows;
      return rows;
    })
    .finally(() => {
      bucket.surahAyahCountsInFlight = undefined;
    });

  bucket.surahAyahCountsInFlight = promise;
  return promise;
}

/** All 6,236 (surah, ayah, v2_page) rows. Cached only when all 6,236 rows exist. */
export async function loadQuranAyahPages(db: DatabaseExecutor): Promise<readonly QuranAyahPageRow[]> {
  const bucket = bucketOf(db);
  if (bucket.quranAyahPages) return bucket.quranAyahPages;
  if (bucket.quranAyahPagesInFlight) return bucket.quranAyahPagesInFlight;

  const promise = db
    .getAllAsync<QuranAyahPageRow>("SELECT surah, ayah, v2_page FROM quran_text")
    .then((rows) => {
      if (rows.length === FULL_AYAH_COUNT) bucket.quranAyahPages = rows;
      return rows;
    })
    .finally(() => {
      bucket.quranAyahPagesInFlight = undefined;
    });

  bucket.quranAyahPagesInFlight = promise;
  return promise;
}
