import {
  loadHizbMap,
  loadJuzMap,
  loadPageMap,
  loadSurahNames,
} from "@/lib/database/quran-metadata";
import type { DatabaseExecutor } from "@/lib/database/types";

type JuzRow = {
  juz: number;
  surah: number;
  ayah_start: number;
  ayah_end: number;
};

type HizbRow = {
  hizb: number;
  surah_start: number;
  ayah_start: number;
  surah_end: number;
  ayah_end: number;
};

type SurahMeta = {
  number: number;
  name_arabic: string;
  name_english: string;
};

type PageRow = {
  page: number;
  surah_start: number;
  ayah_start: number;
  surah_end: number;
  ayah_end: number;
};

/** Snapshot loaded once and cached so the indicator does not re-query SQLite per scroll tick. */
export type MushafIndex = {
  juzRows: JuzRow[];
  hizbRows: HizbRow[];
  surahByNumber: Map<number, SurahMeta>;
  pageByNumber: Map<number, PageRow>;
};

const cachedIndexByDb = new WeakMap<DatabaseExecutor, MushafIndex>();

export async function loadMushafIndex(db: DatabaseExecutor): Promise<MushafIndex> {
  const existing = cachedIndexByDb.get(db);
  if (existing) return existing;
  const [juzRows, hizbRows, surahs, pages] = await Promise.all([
    loadJuzMap(db),
    loadHizbMap(db),
    loadSurahNames(db),
    loadPageMap(db),
  ]);

  const surahByNumber = new Map<number, SurahMeta>();
  for (const s of surahs) surahByNumber.set(s.number, s);

  const pageByNumber = new Map<number, PageRow>();
  for (const p of pages) pageByNumber.set(p.page, p);

  const index: MushafIndex = {
    juzRows: juzRows as JuzRow[],
    hizbRows: hizbRows as HizbRow[],
    surahByNumber,
    pageByNumber,
  };
  // Only cache complete bundled Quran indexes so partial test fixtures stay isolated.
  if (surahs.length === 114 && pages.length === 604 && hizbRows.length === 60) {
    cachedIndexByDb.set(db, index);
  }
  return index;
}

type PageBound = { page: number; start: number; end: number };
type HizbBound = { hizb: number; start: number; end: number };
type FastMushafLookup = {
  juzBySurah: Map<number, JuzRow[]>;
  pages: PageBound[];
  pagesMonotonic: boolean;
  hizbs: HizbBound[];
  hizbsMonotonic: boolean;
};

const fastLookupCache = new WeakMap<MushafIndex, FastMushafLookup>();

function getFastLookup(index: MushafIndex): FastMushafLookup {
  let cached = fastLookupCache.get(index);
  if (cached) return cached;

  const juzBySurah = new Map<number, JuzRow[]>();
  for (const r of index.juzRows) {
    let list = juzBySurah.get(r.surah);
    if (!list) {
      list = [];
      juzBySurah.set(r.surah, list);
    }
    list.push(r);
  }

  const pages: PageBound[] = [];
  let pagesMonotonic = true;
  let prevStart = -1;
  let prevEnd = -1;
  for (const row of index.pageByNumber.values()) {
    const start = row.surah_start * 1000 + row.ayah_start;
    const end = row.surah_end * 1000 + row.ayah_end;
    if (start < prevStart || end < prevEnd) pagesMonotonic = false;
    prevStart = start;
    prevEnd = end;
    pages.push({ page: row.page, start, end });
  }

  const hizbs: HizbBound[] = [];
  let hizbsMonotonic = true;
  let prevHizbStart = -1;
  let prevHizbEnd = -1;
  for (const r of index.hizbRows) {
    const start = r.surah_start * 1000 + r.ayah_start;
    const end = r.surah_end * 1000 + r.ayah_end;
    if (start < prevHizbStart || end < prevHizbEnd) hizbsMonotonic = false;
    prevHizbStart = start;
    prevHizbEnd = end;
    hizbs.push({ hizb: r.hizb, start, end });
  }

  cached = { juzBySurah, pages, pagesMonotonic, hizbs, hizbsMonotonic };
  fastLookupCache.set(index, cached);
  return cached;
}

/** Return the first inclusive match in the supplied order. Callers own fallback policy. */
export function findJuzRangeForAyah(ranges: readonly JuzRow[], surah: number, ayah: number): JuzRow | undefined {
  return ranges.find((range) => range.surah === surah && ayah >= range.ayah_start && ayah <= range.ayah_end);
}

export function findJuzForAyah(index: MushafIndex, surah: number, ayah: number): number {
  const { juzBySurah } = getFastLookup(index);
  const candidates = juzBySurah.get(surah);
  if (candidates) {
    for (let i = 0; i < candidates.length; i++) {
      const r = candidates[i];
      if (ayah >= r.ayah_start && ayah <= r.ayah_end) return r.juz;
    }
  }
  // Fallback: pick the latest juz whose first row precedes (surah, ayah).
  let best = 1;
  for (const r of index.juzRows) {
    if (r.surah < surah || (r.surah === surah && r.ayah_start <= ayah)) {
      best = r.juz;
    }
  }
  return best;
}

export function findHizbForAyah(index: MushafIndex, surah: number, ayah: number): number {
  const { hizbs, hizbsMonotonic } = getFastLookup(index);
  const target = surah * 1000 + ayah;
  if (hizbsMonotonic && hizbs.length > 0) {
    let lo = 0;
    let hi = hizbs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (hizbs[mid].end < target) lo = mid + 1;
      else hi = mid;
    }
    if (lo < hizbs.length && target >= hizbs[lo].start && target <= hizbs[lo].end) {
      return hizbs[lo].hizb;
    }
  } else {
    for (let i = 0; i < hizbs.length; i++) {
      const h = hizbs[i];
      if (target >= h.start && target <= h.end) return h.hizb;
    }
  }
  let best = 1;
  for (let i = 0; i < hizbs.length; i++) {
    if (target >= hizbs[i].start) best = hizbs[i].hizb;
  }
  return best;
}

export function topmostAyahForPage(index: MushafIndex, page: number): { surah: number; ayah: number } | null {
  const row = index.pageByNumber.get(page);
  if (!row) return null;
  return { surah: row.surah_start, ayah: row.ayah_start };
}

/** The page an ayah sits on (the first one, when an ayah spans two pages), or null. */
export function pageForAyah(index: MushafIndex, surah: number, ayah: number): number | null {
  const { pages, pagesMonotonic } = getFastLookup(index);
  const target = surah * 1000 + ayah;
  if (pagesMonotonic && pages.length > 0) {
    // Find lowest index whose `end >= target` (preserving "the first page when an ayah spans two").
    let lo = 0;
    let hi = pages.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pages[mid].end < target) lo = mid + 1;
      else hi = mid;
    }
    if (lo < pages.length && target >= pages[lo].start && target <= pages[lo].end) {
      return pages[lo].page;
    }
    return null;
  }
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (target >= p.start && target <= p.end) return p.page;
  }
  return null;
}

/** The first page of each juz (30 pages), from the existing juz and page mappings. */
export function juzStartPages(index: MushafIndex): Set<number> {
  const firstByJuz = new Map<number, { surah: number; ayah: number }>();
  for (const row of index.juzRows) {
    const current = firstByJuz.get(row.juz);
    if (!current || row.surah < current.surah || (row.surah === current.surah && row.ayah_start < current.ayah)) {
      firstByJuz.set(row.juz, { surah: row.surah, ayah: row.ayah_start });
    }
  }
  const pages = new Set<number>();
  for (const start of firstByJuz.values()) {
    const page = pageForAyah(index, start.surah, start.ayah);
    if (page !== null) pages.add(page);
  }
  return pages;
}

export type ReaderPositionLike = { mode: "page"; page: number } | { mode: "verse"; surah: number; ayah: number };

/**
 * Converts a saved position to another view: a saved page opens verse view at that page's first
 * ayah, and a saved ayah opens page view at its page. Null when the mapping has no answer.
 */
export function positionForMode(
  index: MushafIndex,
  position: ReaderPositionLike,
  mode: "page" | "verse",
): ReaderPositionLike | null {
  if (position.mode === mode) return position;
  if (position.mode === "page") {
    const top = topmostAyahForPage(index, position.page);
    return top ? { mode: "verse", surah: top.surah, ayah: top.ayah } : null;
  }
  const page = pageForAyah(index, position.surah, position.ayah);
  return page ? { mode: "page", page } : null;
}

type PageLineForEstimate = {
  line_number: number;
  line_type: string;
  first_word_id: number | null;
  last_word_id: number | null;
  surah_number: number | null;
};

/**
 * Estimates where an ayah starts on its page as a fraction of the page's lines (0 = top), from the
 * page's line layout. A surah's first ayah is placed at its surah header line, so the header shows
 * above it. Falls back to the share of glyphs before the ayah when the layout cannot place it.
 */
export function estimateAyahLineFraction(
  ayahs: readonly { surah: number; ayah: number; glyphCount: number }[],
  target: { surah: number; ayah: number },
  lineLayout?: readonly PageLineForEstimate[],
  globalWordOffset?: number,
): number | null {
  const targetIndex = ayahs.findIndex((ayah) => ayah.surah === target.surah && ayah.ayah === target.ayah);
  if (targetIndex < 0) return null;
  const before = ayahs.slice(0, targetIndex).reduce((sum, ayah) => sum + ayah.glyphCount, 0);
  const total = ayahs.reduce((sum, ayah) => sum + ayah.glyphCount, 0);
  if (lineLayout && lineLayout.length > 0) {
    const lineCount = Math.max(...lineLayout.map((line) => line.line_number));
    if (target.ayah === 1) {
      const header = lineLayout.find((line) => line.line_type === "surah_name" && line.surah_number === target.surah);
      if (header && lineCount > 0) return (header.line_number - 1) / lineCount;
    }
    if (typeof globalWordOffset === "number" && lineCount > 0) {
      const wordId = globalWordOffset + before + 1;
      const line = lineLayout.find(
        (row) =>
          row.line_type === "ayah" &&
          typeof row.first_word_id === "number" &&
          typeof row.last_word_id === "number" &&
          wordId >= row.first_word_id &&
          wordId <= row.last_word_id,
      );
      if (line) return (line.line_number - 1) / lineCount;
    }
  }
  return total > 0 ? before / total : null;
}
