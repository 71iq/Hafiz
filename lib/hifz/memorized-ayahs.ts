import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { HIFZ_PAGES_DECK_ID, PAGE_COUNT, parsePageUnit } from "./units";

export const DECLARED_WHOLE_QURAN_KEY = "habit_declared_whole_quran";
const DECLARED_PORTION = "habit_declared_memorized_portion";

/** Deck filters can change independently. Keep the learner's actual setup declaration with the plan. */
export async function recordMemorizedPortion(db: DatabaseExecutor, surahs: readonly number[], juz: readonly number[]) {
  if (surahs.length || juz.length) await putUserSetting(db, DECLARED_PORTION, JSON.stringify({ surahs, juz }));
}

export async function readMemorizedPageNumbers(db: DatabaseExecutor): Promise<Set<number>> {
  const rows = await db.getAllAsync<{ id: string; suspended_at: string | null }>(
    `SELECT id, suspended_at FROM study_cards
      WHERE deck_id = ? AND id >= 'page:' AND id < 'page;' AND deleted_at IS NULL`,
    [HIFZ_PAGES_DECK_ID],
  );
  return new Set(
    rows.flatMap((row) => {
      if (row.suspended_at && Date.parse(row.suspended_at) !== 0) return [];
      const unit = parsePageUnit(row.id);
      return unit?.kind === "page" ? [unit.page] : [];
    }),
  );
}

async function declaredOrAwardedWholeQuran(db: DatabaseExecutor, declared?: boolean): Promise<boolean> {
  if (declared === true) return true;
  if (declared === false) {
    return !!(await db.getFirstAsync(
      "SELECT 1 AS found FROM achievement_unlocks WHERE achievement_id = 'quran_complete' LIMIT 1",
    ));
  }
  const row = await db.getFirstAsync<{ full: number }>(
    `SELECT (
       EXISTS(SELECT 1 FROM user_settings WHERE key = ? AND deleted_at IS NULL AND value = 'true')
       OR EXISTS(SELECT 1 FROM achievement_unlocks WHERE achievement_id = 'quran_complete')
     ) AS full`,
    [DECLARED_WHOLE_QURAN_KEY],
  );
  return Boolean(row?.full);
}

export async function isFullHafiz(
  db: DatabaseExecutor,
  settings?: { declaredWholeQuran?: boolean; memorizedPages?: ReadonlySet<number> },
): Promise<boolean> {
  if (await declaredOrAwardedWholeQuran(db, settings?.declaredWholeQuran)) return true;
  const pages = settings?.memorizedPages ?? (await readMemorizedPageNumbers(db));
  return pages.size >= PAGE_COUNT;
}

const FULL_QURAN_AYAH_COUNT = 6236;
type StaticQuranAyahIndex = {
  byPage: Map<number, string[]>;
  bySurah: Map<number, string[]>;
  byJuz: Map<number, string[]>;
};
const staticQuranIndexCache = new WeakMap<object, StaticQuranAyahIndex>();

function addToMapArray(map: Map<number, string[]>, key: number, value: string): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(value);
}

/** null means the whole Quran. An empty set means no memorization has been recorded. */
export async function readMemorizedAyahs(
  db: DatabaseExecutor,
  preloadedPages?: ReadonlySet<number>,
): Promise<ReadonlySet<string> | null> {
  const state = await db.getFirstAsync<{ whole: number; portion: string | null }>(
    `SELECT (
       EXISTS(SELECT 1 FROM user_settings WHERE key = ? AND deleted_at IS NULL AND value = 'true')
       OR EXISTS(SELECT 1 FROM achievement_unlocks WHERE achievement_id = 'quran_complete')
     ) AS whole,
     (SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL) AS portion`,
    [DECLARED_WHOLE_QURAN_KEY, DECLARED_PORTION],
  );
  if (state?.whole) return null;
  const pages = [...(preloadedPages ?? (await readMemorizedPageNumbers(db)))];
  if (pages.length === PAGE_COUNT) return null;

  let declaredSurahs: number[] = [];
  let declaredJuz: number[] = [];
  if (state?.portion) {
    try {
      const parsed = JSON.parse(state.portion);
      if (Array.isArray(parsed?.surahs)) {
        declaredSurahs = parsed.surahs.filter((n: unknown): n is number => typeof n === "number" && Number.isInteger(n));
      }
      if (Array.isArray(parsed?.juz)) {
        declaredJuz = parsed.juz.filter((n: unknown): n is number => typeof n === "number" && Number.isInteger(n));
      }
    } catch {
      // Malformed JSON is treated as no declared portion.
    }
  }

  const cardRows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM study_cards
      WHERE id >= '0' AND id < ':' AND deleted_at IS NULL AND (reps > 0 OR last_review IS NOT NULL)`,
  );
  const known = new Set<string>();
  for (let i = 0; i < cardRows.length; i++) {
    const id = cardRows[i].id;
    if (/^\d+:\d+$/.test(id)) known.add(id);
  }

  if (pages.length === 0 && declaredSurahs.length === 0 && declaredJuz.length === 0) {
    return known;
  }

  let index = staticQuranIndexCache.get(db);
  if (!index) {
    const allAyahs = await db.getAllAsync<{ surah: number; ayah: number; v2_page: number | null }>(
      "SELECT surah, ayah, v2_page FROM quran_text",
    );
    if (allAyahs.length === FULL_QURAN_AYAH_COUNT) {
      const juzRows = await db.getAllAsync<{ juz: number; surah: number; ayah_start: number; ayah_end: number }>(
        "SELECT juz, surah, ayah_start, ayah_end FROM juz_map",
      );
      const byPage = new Map<number, string[]>();
      const bySurah = new Map<number, string[]>();
      const byJuz = new Map<number, string[]>();
      const juzBySurah = new Map<number, Array<{ juz: number; ayah_start: number; ayah_end: number }>>();
      for (let i = 0; i < juzRows.length; i++) {
        const seg = juzRows[i];
        let segs = juzBySurah.get(seg.surah);
        if (!segs) {
          segs = [];
          juzBySurah.set(seg.surah, segs);
        }
        segs.push(seg);
      }
      for (let i = 0; i < allAyahs.length; i++) {
        const row = allAyahs[i];
        const id = `${row.surah}:${row.ayah}`;
        if (row.v2_page != null) addToMapArray(byPage, row.v2_page, id);
        addToMapArray(bySurah, row.surah, id);
        const segs = juzBySurah.get(row.surah);
        if (segs) {
          for (let j = 0; j < segs.length; j++) {
            const seg = segs[j];
            if (row.ayah >= seg.ayah_start && row.ayah <= seg.ayah_end) {
              addToMapArray(byJuz, seg.juz, id);
            }
          }
        }
      }
      index = { byPage, bySurah, byJuz };
      staticQuranIndexCache.set(db, index);
    } else {
      const pageSet = new Set(pages);
      const surahSet = new Set(declaredSurahs);
      for (let i = 0; i < allAyahs.length; i++) {
        const row = allAyahs[i];
        if ((row.v2_page != null && pageSet.has(row.v2_page)) || surahSet.has(row.surah)) {
          known.add(`${row.surah}:${row.ayah}`);
        }
      }
      if (declaredJuz.length > 0) {
        const placeholders = declaredJuz.map(() => "?").join(", ");
        const juzAyahs = await db.getAllAsync<{ surah: number; ayah: number }>(
          `SELECT q.surah, q.ayah FROM juz_map j
             JOIN quran_text q ON q.surah = j.surah AND q.ayah BETWEEN j.ayah_start AND j.ayah_end
            WHERE j.juz IN (${placeholders})`,
          declaredJuz,
        );
        for (let i = 0; i < juzAyahs.length; i++) {
          known.add(`${juzAyahs[i].surah}:${juzAyahs[i].ayah}`);
        }
      }
      return known;
    }
  }

  for (let i = 0; i < pages.length; i++) {
    const list = index.byPage.get(pages[i]);
    if (list) for (let j = 0; j < list.length; j++) known.add(list[j]);
  }
  for (let i = 0; i < declaredSurahs.length; i++) {
    const list = index.bySurah.get(declaredSurahs[i]);
    if (list) for (let j = 0; j < list.length; j++) known.add(list[j]);
  }
  for (let i = 0; i < declaredJuz.length; i++) {
    const list = index.byJuz.get(declaredJuz[i]);
    if (list) for (let j = 0; j < list.length; j++) known.add(list[j]);
  }
  return known;
}

export function isMemorizedAyah(known: ReadonlySet<string> | null, ref: { surah: number; ayah: number }) {
  return known === null || known.has(`${ref.surah}:${ref.ayah}`);
}
