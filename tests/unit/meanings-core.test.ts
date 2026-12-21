import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  getDeckCardsForList,
  MEANINGS_DECK_ID,
  readDeckReviewSettings,
  writeDeckReviewSettings,
} from "@/lib/fsrs/queries";
import { localDateOf } from "@/lib/habit/dates";
import { applyPreset, DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import { pickMeaningCandidates } from "@/lib/meanings/candidates";
import { CHECK_BANK, type CheckItem } from "@/lib/meanings/check-bank";
import {
  bandOf,
  holdsStem,
  loadLemmaIndex,
  parseMeaningCardId,
  positionKey,
  sameWord,
  wordSkeleton,
  type LemmaEntry,
  type LemmaIndex,
  type MeaningLanguage,
  type WordPosition,
} from "@/lib/meanings/lemma-index";
import {
  answer,
  atOrAbove,
  checkResult,
  isFinished,
  languageForRating,
  levelForRating,
  MAX_QUESTIONS,
  MIN_QUESTIONS,
  nextBoundary,
  nextItem,
  priorFor,
  shuffledOptions,
  startCheck,
  updateLevels,
  type SelfRating,
} from "@/lib/meanings/level-check";
import { acceptLevelOffer, declineLevelOffer, recordFirstReview } from "@/lib/meanings/session";
import { MEANINGS_SETTING_KEYS, readMeaningsSettings } from "@/lib/meanings/settings";
import { mushafWordTexts } from "@/lib/mushaf/glyph-words";
import { buildDailyQueue, loadDailyReviewQueue } from "@/lib/study/daily-queue";
import { grammarPosition, meaningPosition } from "@/lib/word/source-positions";
import {
  fetchWordMeaningAr,
  fetchWordTranslation,
  fetchWordText,
  fetchWordIrab,
  upsertUserWordMeaning,
} from "@/lib/word/queries";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const BUNDLED_TABLES = new Set([
  "quran_text",
  "surahs",
  "word_roots",
  "word_irab",
  "word_meanings_ar",
  "word_translations",
]);
const LANGUAGES = ["ar", "en"] as const;
const at = (p: WordPosition) => positionKey(p.surah, p.ayah, p.pos);
const wordList = (text: string) => new Set(text.split(/\s+/).filter(Boolean));

let store: OutboxDatabase;
let index: LemmaIndex;
let userTables: string[] = [];

const eligible: Record<MeaningLanguage, Set<string>> = { ar: new Set(), en: new Set() };
const ayahLemmas = new Map<string, Set<string>>();
const ayahRoots = new Map<string, { pos: number; root: string }[]>();
const glosses = new Map<string, string>();
const arabicMeanings = new Map<string, string>();
const tags = new Map<string, string>();
const stems = new Map<string, string>();
const ayat = new Map<string, { uthmani: string; qcf2: string }>();

beforeAll(async () => {
  store = await openOutboxDatabase();
  store.sql.exec(`ATTACH DATABASE '${path.resolve(__dirname, "../../assets/data/quran.db")}' AS bundled`);
  store.sql.exec("BEGIN");
  for (const table of BUNDLED_TABLES) {
    store.sql.exec(`INSERT INTO main.${table} SELECT * FROM bundled.${table}`);
  }
  store.sql.exec("COMMIT");
  userTables = (
    store.sql
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
  )
    .map((r) => r.name)
    .filter((name) => !BUNDLED_TABLES.has(name));

  index = await loadLemmaIndex(store.db);
  for (const entry of index.lemmas) {
    for (const language of LANGUAGES) for (const p of entry.positions[language]) eligible[language].add(at(p));
  }
  for (const [key, entry] of index.lemmaAt) {
    const [surah, ayahNumber, pos] = key.split(":");
    const ayah = `${surah}:${ayahNumber}`;
    if (!ayahLemmas.has(ayah)) ayahLemmas.set(ayah, new Set());
    ayahLemmas.get(ayah)!.add(entry.key);
    if (!ayahRoots.has(ayah)) ayahRoots.set(ayah, []);
    if (entry.root) ayahRoots.get(ayah)!.push({ pos: Number(pos), root: entry.root });
  }
  type Row = { surah: number; ayah: number; word_pos: number; value: string | null };
  const load = (target: Map<string, string>, source: string) => {
    for (const row of store.sql.prepare(source).all() as Row[])
      target.set(positionKey(row.surah, row.ayah, row.word_pos), row.value ?? "");
  };
  load(glosses, "SELECT surah, ayah, word_pos, translation_en AS value FROM main.word_translations");
  load(arabicMeanings, "SELECT surah, ayah, word_pos, meaning AS value FROM main.word_meanings_ar");
  load(tags, "SELECT surah, ayah, word_pos, morphological_tag AS value FROM main.word_irab");
  load(stems, "SELECT surah, ayah, word_pos, word_text AS value FROM main.word_roots");
  for (const row of store.sql
    .prepare("SELECT surah, ayah, text_uthmani, text_qcf2 FROM main.quran_text")
    .all() as { surah: number; ayah: number; text_uthmani: string; text_qcf2: string }[]) {
    ayat.set(`${row.surah}:${row.ayah}`, { uthmani: row.text_uthmani, qcf2: row.text_qcf2 });
  }
}, 60_000);

afterAll(async () => {
  await store.close();
});

function clearUserTables() {
  for (const table of userTables) store.sql.exec(`DELETE FROM main.${table}`);
}

describe("word references across study sources", () => {
  afterEach(clearUserTables);

  it("keeps grammar, English and Arabic attached to the displayed word", async () => {
    const db = store.db;
    expect((await fetchWordIrab(db, 7, 61, 3))?.arabic_word).toBe("لَيْسَ");
    expect(await fetchWordText(db, 7, 61, 2)).toBe("يَٰقَوْمِ");
    expect(await fetchWordText(db, 7, 61, 10)).toBe("ٱلْعَٰلَمِينَ");
    expect((await fetchWordMeaningAr(db, 7, 61, 5))?.word).toBe("ضَلاَلَةٌ");
    expect((await fetchWordTranslation(db, 7, 61, 5))?.translation_en).toBe("error");
    expect((await fetchWordMeaningAr(db, 7, 61, 6))?.meaning).toBeNull();
    expect((await fetchWordMeaningAr(db, 3, 112, 6))?.word).toBe("ثُقِفُواْ");
    expect((await fetchWordMeaningAr(db, 5, 117, 28))?.meaning).toBeNull();
    expect((await fetchWordMeaningAr(db, 5, 117, 29))?.word).toBe("شَهِيدٌ");
    expect((await fetchWordMeaningAr(db, 2, 214, 4))?.meaning).toBeNull();
    expect((await fetchWordMeaningAr(db, 2, 214, 10))?.word).toBe("خَلَوْاْ");
    expect((await fetchWordMeaningAr(db, 18, 70, 2))?.meaning).toBeNull();
  });

  it("checks every relocated gloss and grammar span against the actual mushaf words", () => {
    const grammar = new Map<string, string>();
    const glosses = new Map<string, string>();
    for (const row of store.sql.prepare("SELECT surah,ayah,word_pos,arabic_word FROM word_irab").all())
      grammar.set([row.surah, row.ayah, row.word_pos].join(":"), String(row.arabic_word));
    for (const row of store.sql.prepare("SELECT surah,ayah,word_pos,word FROM word_meanings_ar").all())
      glosses.set([row.surah, row.ayah, row.word_pos].join(":"), String(row.word));
    const used = new Set<string>();
    const errors: string[] = [];
    let checked = 0;
    for (const [key, row] of ayat) {
      const [s, a] = key.split(":").map(Number);
      const words = mushafWordTexts(s, a, row.uthmani, row.qcf2);
      const spans = new Map<number, string[]>();
      words.forEach((word, i) => {
        const pos = i + 1;
        const ref = positionKey(s, a, pos);
        const target = grammarPosition(s, a, pos);
        spans.set(target, [...(spans.get(target) ?? []), word]);
        const m = meaningPosition(s, a, pos);
        if (m === null) return;
        const source = positionKey(s, a, m);
        const gloss = glosses.get(source);
        if (!gloss) return;
        used.add(source);
        if (m === pos) return;
        checked++;
        if (!gloss.split(/\s+/).some((part) => sameWord(part, word))) errors.push(ref);
      });
      for (const [p, span] of spans) {
        if (span.length === 1 && words[p - 1] === span[0]) continue;
        const ref = positionKey(s, a, p);
        const source = key === "7:61" && p === 3 ? grammar.get("7:61:2") + " " + grammar.get(ref) : grammar.get(ref);
        if (!source || !sameWord(span.join(" "), source)) errors.push(ref);
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(errors).toEqual([]);
    expect([...glosses.keys()].filter((k) => !used.has(k)).sort()).toEqual(
      ["18:70:2", "2:249:42", "42:15:15", "4:60:1"].sort(),
    );
  });

  it("keeps a custom meaning and saved card IDs at the reader position in individual and batch reads", async () => {
    await upsertUserWordMeaning(store.db, { surah: 7, ayah: 61, wordPos: 6, word: null, meaning: "private fixture" });
    expect(await fetchWordMeaningAr(store.db, 7, 61, 6)).toMatchObject({
      source: "custom",
      word_pos: 6,
      meaning: "private fixture",
    });
    await upsertUserWordMeaning(store.db, { surah: 7, ayah: 61, wordPos: 5, word: null, meaning: "existing note" });
    expect(await fetchWordMeaningAr(store.db, 7, 61, 5)).toMatchObject({ source: "custom", meaning: "existing note" });
    const now = new Date().toISOString();
    const ids = ["word:7:61:5", "word:7:61:6", "word:7:61:7", "word:3:112:6", "word:2:214:10"];
    for (const id of ids)
      store.sql
        .prepare(
          `INSERT INTO study_cards (id,deck_id,due,stability,difficulty,elapsed_days,scheduled_days,learning_steps,reps,lapses,state,created_at,updated_at)
      VALUES (?,?,?,0,0,0,0,0,0,0,0,?,?)`,
        )
        .run(id, MEANINGS_DECK_ID, now, now, now);
    const items = await getDeckCardsForList(store.db, MEANINGS_DECK_ID);
    expect(items.map((i) => i.id).sort()).toEqual(ids.sort());
    for (const item of items) {
      const [, s, a, p] = item.id.split(":").map(Number);
      const meaning = await fetchWordMeaningAr(store.db, s, a, p);
      expect(item.title).toBe(await fetchWordText(store.db, s, a, p));
      expect(item.preview).toBe(meaning?.meaning);
    }
    expect(store.sql.prepare("SELECT word_pos FROM user_word_meanings ORDER BY word_pos").all()).toEqual([
      { word_pos: 5 },
      { word_pos: 6 },
    ]);
  });
});

describe("meanings lemma index (SPEC 3.6)", () => {
  it("bands lemmas by occurrences, filters Arabic one-word entries, caches per DB, and enforces helpers", async () => {
    expect(index.lemmas).toHaveLength(4635);
    const perBand = [0, 0, 0, 0, 0, 0];
    const withArabic = [0, 0, 0, 0, 0, 0];
    for (const entry of index.lemmas) {
      perBand[entry.band] += 1;
      if (entry.positions.ar.length > 0) withArabic[entry.band] += 1;
    }
    expect(perBand).toEqual([129, 258, 330, 866, 1117, 1935]);
    expect(index.lemmas[0].occurrences).toBeGreaterThanOrEqual(index.lemmas[1].occurrences);
    expect(withArabic).toEqual([116, 246, 311, 762, 840, 1202]);
    expect(index.lemmas.every((entry) => entry.positions.en.length >= entry.positions.ar.length)).toBe(true);

    const english = new Set(index.lemmas.flatMap((entry) => entry.positions.en.map(at)));
    const arabic = new Set(index.lemmas.flatMap((entry) => entry.positions.ar.map(at)));
    expect([...index.lemmaAt.keys()].filter((position) => !english.has(position))).toEqual([]);
    expect(english.has("5:117:28")).toBe(true);
    for (const position of ["5:117:28", "2:214:4", "5:110:11", "46:3:12"]) expect(arabic.has(position)).toBe(false);

    expect(await loadLemmaIndex(store.db)).toBe(index);

    expect([70, 69, 23, 22, 11, 10, 4, 3, 2, 1].map(bandOf)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 5]);
    expect(wordSkeleton("بِسْمِ")).toBe("بسم");
    expect(wordSkeleton("ٱلرَّحْمَٰنِ")).toBe(wordSkeleton("الرَّحْمَنِ"));
    expect(sameWord("ٱلَّيْلِ", "اللَّيْلِ")).toBe(true);
    expect(sameWord("أَىُّ", "أَيُّ")).toBe(true);
    expect(sameWord("شَىْءٍ", "شَهِيدٌ")).toBe(false);
    expect(sameWord("كُلَّ", "كُلَّمَا")).toBe(false);
    expect(holdsStem("وَجُنُودِهِ", "جُنُودِ")).toBe(true);
    expect(holdsStem("ءَاوَوا۟", "ءَاوَ")).toBe(true);
    expect(holdsStem("شَهِيدٌ", "قَالُ")).toBe(false);
    expect(parseMeaningCardId("word:2:255:10")).toEqual({ surah: 2, ayah: 255, pos: 10 });
    expect(parseMeaningCardId("mutashabihat:2:255")).toBeNull();
  });
});

describe("meanings candidates & settings (SPEC 3.6)", () => {
  const now = new Date();
  const set = (key: string, value: string) =>
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)")
      .run(key, value, now.toISOString());
  const memorizePage = (page: number) =>
    store.sql
      .prepare(
        `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps,
          lapses, state, last_review, created_at, updated_at) VALUES (?, 'hifz-pages', ?, 30, 5, 1, 30, 0, 3, 0, 2, ?, ?, ?)`,
      )
      .run(
        `page:madani15:${page}`,
        new Date(now.getTime() + 20 * 86_400_000).toISOString(),
        now.toISOString(),
        now.toISOString(),
        now.toISOString(),
      );
  const pageOf = (surah: number, ayah: number) =>
    (store.sql.prepare("SELECT v2_page AS page FROM quran_text WHERE surah = ? AND ayah = ?").get(surah, ayah) as { page: number })
      .page;

  beforeEach(() => clearUserTables());
  afterEach(() => jest.restoreAllMocks());

  it("picks earliest band-0 English lemmas and band>=3 one-word Arabic lemmas", async () => {
    set(MEANINGS_SETTING_KEYS.language, "en");
    set(MEANINGS_SETTING_KEYS.level, "0");
    const pickedEn = await pickMeaningCandidates(store.db, { now, limit: 10 });
    expect(pickedEn).toHaveLength(10);
    expect(pickedEn.every((c) => c.band === 0)).toBe(true);
    expect(new Set(pickedEn.map((c) => c.lemmaKey)).size).toBe(10);
    for (const c of pickedEn) {
      expect(c.position).toEqual(index.lemmas.find((l) => l.key === c.lemmaKey)!.positions.en[0]);
    }

    set(MEANINGS_SETTING_KEYS.language, "ar");
    set(MEANINGS_SETTING_KEYS.level, "3");
    const pickedAr = await pickMeaningCandidates(store.db, { now, limit: 20 });
    expect(pickedAr).toHaveLength(20);
    expect(pickedAr.every((c) => c.band >= 3)).toBe(true);
    for (const c of pickedAr) {
      const entry = index.lemmas.find((l) => l.key === c.lemmaKey)!;
      expect(entry.positions.ar.some((p) => at(p) === at(c.position))).toBe(true);
    }
  });

  it("restricts to memorized pages with today's review pages first, and excludes existing/deleted lemmas", async () => {
    set(MEANINGS_SETTING_KEYS.language, "en");
    set(MEANINGS_SETTING_KEYS.level, "0");
    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "maintenance"));
    for (const page of [582, 583, 584]) memorizePage(page);
    set(
      "device_hifz_today_plan",
      JSON.stringify({ date: localDateOf(now), ids: ["page:madani15:584"], newLines: 0, unit: "page" }),
    );
    const picked = await pickMeaningCandidates(store.db, { now, limit: 200 });
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((c) => [582, 583, 584].includes(pageOf(c.position.surah, c.position.ayah)))).toBe(true);
    const firstOther = picked.findIndex((c) => !c.today);
    expect(firstOther).toBeGreaterThan(0);
    expect(picked.slice(0, firstOther).every((c) => pageOf(c.position.surah, c.position.ayah) === 584)).toBe(true);

    clearUserTables();
    set(MEANINGS_SETTING_KEYS.language, "en");
    set(MEANINGS_SETTING_KEYS.level, "0");
    const [first] = await pickMeaningCandidates(store.db, { now, limit: 1 });
    const { surah, ayah, pos } = first.position;
    store.sql
      .prepare(
        `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps,
          lapses, state, created_at, updated_at, deleted_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?, ?)`,
      )
      .run(`word:${surah}:${ayah}:${pos}`, MEANINGS_DECK_ID, now.toISOString(), now.toISOString(), now.toISOString(), now.toISOString());
    const after = await pickMeaningCandidates(store.db, { now, limit: 50 });
    expect(after.some((c) => c.lemmaKey === first.lemmaKey)).toBe(false);
  });

  it("fills daily queue read-only, creates session rows without badge events, and derives defaults without writing", async () => {
    set(MEANINGS_SETTING_KEYS.language, "en");
    await writeDeckReviewSettings(store.db, MEANINGS_DECK_ID, { newCardsLimit: 5, dailyReviewLimit: 20 });
    const queue = await buildDailyQueue(store.db, now);
    expect(queue.perDeck[MEANINGS_DECK_ID]).toBe(5);
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards WHERE id LIKE 'word:%'").get()).toEqual({ n: 0 });
    await loadDailyReviewQueue(store.db, now);
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards WHERE id LIKE 'word:%'").get()).toEqual({ n: 5 });
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM achievement_progress").get()).toEqual({ n: 0 });
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM achievement_unlocks").get()).toEqual({ n: 0 });

    clearUserTables();
    set("ui_language", "ar");
    expect(await readMeaningsSettings(store.db)).toEqual({
      language: "ar",
      level: 3,
      stored: { language: false, level: false },
    });
    expect((await readDeckReviewSettings(store.db, MEANINGS_DECK_ID)).newCardsLimit).toBe(5);
    expect(
      store.sql
        .prepare("SELECT key FROM user_settings WHERE key IN (?, ?, ?)")
        .all(MEANINGS_SETTING_KEYS.language, MEANINGS_SETTING_KEYS.level, `review_settings_${MEANINGS_DECK_ID}`),
    ).toEqual([]);
    set("ui_language", "en");
    expect(await readMeaningsSettings(store.db)).toMatchObject({ language: "en", level: 0 });
    set(MEANINGS_SETTING_KEYS.language, "ar");
    set("ui_language", "en");
    expect(await readMeaningsSettings(store.db)).toMatchObject({
      language: "ar",
      level: 3,
      stored: { language: true, level: false },
    });

    clearUserTables();
    jest.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      ...new Intl.DateTimeFormat("en-US").resolvedOptions(),
      locale: "ar-SA",
    });
    expect(await readMeaningsSettings(store.db)).toMatchObject({ language: "ar", level: 3 });
  });
});

describe("meanings level check model & first-review level offers (SPEC 3.6)", () => {
  const pos = (n: number) => ({ surah: 2, ayah: n, pos: 1 });
  const syntheticBank: CheckItem[] = [1, 2, 3, 4, 5].flatMap((boundary) =>
    Array.from({ length: 8 }, (_, i) => ({
      boundary: boundary as CheckItem["boundary"],
      language: "en" as const,
      word: pos(boundary * 10 + i),
      distractors: [pos(100 + i), pos(110 + i), pos(120 + i)] as const,
    })),
  );
  const ratings: SelfRating[] = [0, 1, 2, 3].flatMap((arabic) =>
    [0, 1, 2, 3].map((recited) => ({ arabic, recited }) as SelfRating),
  );

  it("computes priors, language suggestions, belief updates, boundaries, seeds, empty languages, and fair shuffles", () => {
    expect(ratings.map(levelForRating)).toEqual([0, 1, 2, 3, 1, 2, 3, 3, 2, 3, 3, 4, 3, 3, 4, 5]);
    for (const rating of ratings) {
      const prior = priorFor(rating);
      expect(prior).toHaveLength(6);
      expect(prior.reduce((sum, p) => sum + p, 0)).toBeCloseTo(1, 10);
      expect(prior.every((p) => p > 0)).toBe(true);
    }

    expect(languageForRating({ arabic: 3 })).toBe("ar");
    expect(languageForRating({ arabic: 2 })).toBe("ar");
    expect(languageForRating({ arabic: 0 })).toBe("en");
    expect(languageForRating({ arabic: 1 })).toBeNull();

    const prior = priorFor({ arabic: 1, recited: 1 });
    expect(atOrAbove(updateLevels(prior, 2, true), 2)).toBeGreaterThan(atOrAbove(prior, 2));
    expect(atOrAbove(updateLevels(prior, 2, false), 2)).toBeLessThan(atOrAbove(prior, 2));

    expect(nextBoundary([0, 0, 1, 0, 0, 0], new Set([1, 2, 3, 4, 5]))).toBe(1);
    expect(nextBoundary([0, 0, 0.5, 0.5, 0, 0], new Set([1, 2, 3, 4, 5]))).toBe(3);
    expect(nextBoundary([0, 0, 0.5, 0.5, 0, 0], new Set([1, 2]))).toBe(1);

    const order = (seed: number) => {
      let state = startCheck(syntheticBank, { language: "en", centre: levelForRating({ arabic: 1, recited: 1 }), seed });
      for (let item = nextItem(state); item; item = nextItem(state)) state = answer(state, item, item.boundary <= 2);
      return state.asked.map((item) => item.word.ayah);
    };
    expect(order(3)).toEqual(order(3));
    expect(order(3)).not.toEqual(order(4));
    expect(nextItem(startCheck(syntheticBank, { language: "ar", centre: 5, seed: 1 }))).toBeNull();

    const tally = [0, 0, 0, 0];
    for (let seed = 0; seed < 20_000; seed += 1) tally[shuffledOptions([0, 1, 2, 3], seed).indexOf(0)] += 1;
    for (const count of tally) expect(Math.abs(count / 20_000 - 0.25)).toBeLessThan(0.02);
    const runs = new Set<string>();
    for (const base of [1, 7920, 101]) {
      const run = Array.from({ length: 12 }, (_, asked) => shuffledOptions([0, 1, 2, 3], base + asked).indexOf(0));
      runs.add(run.join(""));
      expect(new Set(run.filter((_, i) => i % 2 === 0)).size).toBeGreaterThan(1);
    }
    expect(runs.size).toBe(3);
    expect(shuffledOptions(["a", "b", "c", "d"], 5)).toEqual(shuffledOptions(["a", "b", "c", "d"], 5));
  });

  it("places every learner level 0..5 from every self-rating in 6..12 unique questions", () => {
    for (const level of [0, 1, 2, 3, 4, 5]) {
      for (const rating of ratings) {
        let state = startCheck(syntheticBank, { language: "en", centre: levelForRating(rating), seed: 7 });
        for (let item = nextItem(state); item; item = nextItem(state)) state = answer(state, item, item.boundary <= level);
        expect(isFinished(state)).toBe(true);
        expect(state.asked.length).toBeGreaterThanOrEqual(MIN_QUESTIONS);
        expect(state.asked.length).toBeLessThanOrEqual(MAX_QUESTIONS);
        expect(checkResult(state)).toBe(level);
        expect(new Set(state.asked).size).toBe(state.asked.length);
      }
    }
  });

  it("triggers, resets, clamps, and suppresses level offers on first reviews", async () => {
    const now = new Date(2026, 10, 25, 9, 0, 0);
    const tomorrow = new Date(2026, 10, 26, 9, 0, 0);
    const resetOfferState = () => {
      clearUserTables();
      store.sql
        .prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)")
        .run(MEANINGS_SETTING_KEYS.level, "2", now.toISOString());
    };
    const record = async (outcome: "known" | "failed" | "other", times: number, atDate = now) => {
      let offer = null;
      for (let i = 0; i < times; i += 1) offer = (await recordFirstReview(store.db, outcome, atDate)) ?? offer;
      return offer;
    };

    resetOfferState();
    expect(await record("known", 4)).toBeNull();
    expect(await record("known", 1)).toBe("raise");
    expect(await record("failed", 2)).toBeNull();
    expect(await record("failed", 1)).toBe("lower");

    resetOfferState();
    await record("known", 4);
    await record("other", 1);
    expect(await record("known", 4)).toBeNull();

    resetOfferState();
    await acceptLevelOffer(store.db, "raise");
    expect((await readMeaningsSettings(store.db)).level).toBe(3);
    for (let i = 0; i < 4; i += 1) await acceptLevelOffer(store.db, "lower");
    expect((await readMeaningsSettings(store.db)).level).toBe(0);
    expect(await record("failed", 3)).toBeNull();

    resetOfferState();
    expect(await record("known", 5)).toBe("raise");
    await declineLevelOffer(store.db, "raise", now);
    expect(await record("known", 5)).toBeNull();
    expect(await record("known", 5, tomorrow)).toBe("raise");
  });
});

describe("meanings check bank fairness rules (SPEC 3.6)", () => {
  const BANK_FILE = path.resolve(__dirname, "../../lib/meanings/check-bank.ts");
  const MARKS = new RegExp("[\\u0610-\\u061A\\u064B-\\u065F\\u0670\\u06D6-\\u06ED\\u0640\\u200B-\\u200F]", "g");
  const bare = (text: string) =>
    text
      .replace(MARKS, "")
      .replace(/[ٱأإآ]/g, "ا")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/ء/g, "")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه");
  const meaningKeys = (meaning: string) => {
    const plain = bare(meaning).toLowerCase();
    const tidy = (t: string) => t.replace(/\s+/g, " ").trim();
    return [tidy(plain.replace(/\([^)]*\)/g, " ")), tidy(plain.replace(/[()]/g, " "))];
  };

  const FUNCTION_WORDS = wordList(`a an the and or nor but so then thus yet if as than that this these those there here
    what which who whom whose when where why how whether while until till since because though although unless lest
    of to in on at by for with from into onto upon over under about above below between among against without within
    through during before after behind beside besides near toward towards except like unlike beyond around up down
    out off away i me my mine we us our ours you your yours he him his she her hers it its they them their theirs
    myself yourself himself herself itself ourselves yourselves themselves one ones none anyone anything someone
    something everyone everything nothing no not never ever indeed surely verily certainly truly rather nay yes all
    every each some any both either neither other others another more most much many few less least very only also
    even just too again still now already is are was were be been being am will would shall should can could may
    might must do does did done has have had having let lo o oh behold`);
  const AR_STOP = new Set(
    [
      ...wordList(`الذي التي الذين اللاتي هو هي هم هما أنتم نحن ما من في على إلى عن أو ثم كل غير بعد قبل ذلك تلك هذا هذه
      هؤلاء الله المراد أي أن لا لم لن قد مع بين عند حتى إذا كان يكون شيء أمر بها به لها له لهم منه منها عليه عليها ونحوه`),
    ].map(bare),
  );
  const englishWords = (gloss: string) =>
    gloss
      .toLowerCase()
      .replace(/[()[\]]/g, " ")
      .split(/[^a-z'-]+/)
      .filter(Boolean);
  const stem = (word: string) =>
    word
      .replace(/'s$/, "")
      .replace(/ies$/, "y")
      .replace(/(?<=\w{3})s$/, "")
      .replace(/(?<=\w{3})ll$/, "l");
  const arabicCore = (word: string) => bare(word.replace(/^(?:[وفبك]?[اٱ]ل|لل|و)(?=\S{3})/, ""));
  const looseStems = (gloss: string) =>
    englishWords(gloss)
      .flatMap((w) => w.split("-"))
      .filter((w) => w && !FUNCTION_WORDS.has(w))
      .map((w) => stem(w).replace(/(?<=\w{4})e$/, ""));
  const sameStem = (a: string, b: string) => {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short === long || (short.length >= 4 && long.startsWith(short));
  };
  const shareStem = (a: string[], b: string[]) => a.some((w) => b.some((o) => sameStem(w, o)));
  function oneLetterApart(a: string, b: string): boolean {
    if (a === b || Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
  }
  function contentWords(language: MeaningLanguage, meaning: string): string[] {
    if (language === "en") return englishWords(meaning).filter((w) => !FUNCTION_WORDS.has(w)).map(stem);
    return meaning
      .replace(MARKS, "")
      .split(/[^ء-يٱ]+/)
      .filter((w) => w && !AR_STOP.has(bare(w)))
      .map(arabicCore)
      .filter((w) => w.length >= 3 && !AR_STOP.has(w));
  }

  const AR_NAMES = new Set(
    [
      ...wordList(`محمد أحمد النبي الرسول عيسى المسيح موسى إبراهيم مريم يوسف نوح هارون داود سليمان فرعون إبليس لوط يعقوب
      إسرائيل يونس زكريا يحيى إسحاق إسماعيل آدم شعيب إدريس أيوب لقمان قارون هامان جالوت طالوت عزير جبريل ميكال ميكائيل
      القرآن قرآن التوراة الإنجيل الزبور مكة بكة مصر يثرب الكعبة سيناء بابل جهنم الجنة الجحيم الفردوس سقر اليهود النصارى
      الملكة إسرافيل`),
    ].map(bare),
  );
  const AR_NOTE = new RegExp(
    [
      "عليه السلام|عليهما السلام|عليهم السلام|الصلاه والسلام|ملايك|اهل النار|اصحاب النار",
      "مراد|يراد|المقصود|كنايه|يعني|بمعني|يطلق|تطلق|في الايه|من اسماء|مفرد|؛",
      "(^|[^ء-ي])(و?قيل|اي|هنا|جمع)([^ء-ي]|$)",
      "(^|[^ء-ي])[وفبك]?ا?لله([^ء-ي]|$)",
    ].join("|"),
  );
  const namesOrExplains = (meaning: string) => {
    const text = bare(meaning);
    return AR_NOTE.test(text) || text.split(/[^ء-ي]+/).some((w) => AR_NAMES.has(w) || AR_NAMES.has(w.replace(/^[وفبلك]/, "")));
  };
  const EN_MALFORMED = /\[|,(?=\S)|[.;:!?"]|(^|[^A-Za-z])'|'(?![A-Za-z])/;
  const AR_MALFORMED = /[:"\\\u0640]|\s[،,]|[،,.;]\s*$|\s\s|[\u064B-\u064D]\S*[\u064B-\u064D]/;
  const TIED_PRONOUN =
    /^(?:[وف]?(?:(?:ل|ب|من|عن|في|علي|الي|مع|عند|لدي|ان|لان|كان)(?:ك|كم|كما|كن|نا|هم|هما|هن)|منا|عنا|لي|بي|مني|عني|معي|عندي)|انا|نحن|انت|انتم|انتما|انتن)$/;
  const tiesToAyah = (meaning: string) =>
    meaning
      .replace(MARKS, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .split(/[^ء-ي]+/)
      .some((w) => TIED_PRONOUN.test(w) || (w.length >= 5 && !w.startsWith("ال") && /(كم|هم)$/.test(w)));

  const LEAD_WORDS = wordList(`and so then but or nor while o a an any every no not the of to in on at by for with from
    into upon over about against like as than that those who whom which my our your his her its their i we you he she it
    they will shall would should can could may might must is are was were be been being am has have had do does did`);
  const OBJECT_WORDS = wordList("me us you him her it them");
  const ALWAYS_CAPITAL = wordList("I He Him His We Us Our Me My");
  function englishLead(gloss: string): { lead: string; rest: string } {
    const words = gloss.trim().split(/\s+/);
    const lead: string[] = [];
    let start = 0;
    for (; start < words.length - 1; start++) {
      if (/^\(.*\)$/.test(words[start])) continue;
      const letters = words[start].replace(/[^A-Za-z]/g, "");
      const lower = letters.toLowerCase();
      if (!LEAD_WORDS.has(lower)) break;
      lead.push(lower === "an" ? "a" : ALWAYS_CAPITAL.has(letters) ? letters : lower);
    }
    lead.push(...(gloss.toLowerCase().match(/\([^)]*\)/g) ?? []));
    if (/\b(surely|indeed|verily|certainly)\b/i.test(gloss)) lead.push("surely");
    if (words.slice(Math.max(start + 1, words.length - 2)).some((w) => OBJECT_WORDS.has(w.toLowerCase()))) lead.push("~obj");
    if (gloss.split(/[^A-Za-z]+/).some((w) => /^[A-Z]/.test(w) && !ALWAYS_CAPITAL.has(w))) lead.push("Aa");
    const rest = words.slice(start).join(" ").replace(/\([^)]*\)/g, " ");
    return { lead: lead.join(" "), rest: rest.trim() || gloss };
  }

  const NUMBER_WORDS = wordList(`two three four five six seven eight nine ten eleven twelve nineteen twenty thirty forty
    fifty sixty seventy eighty ninety hundred hundreds thousand thousands first second third fourth fifth sixth seventh
    eighth ninth tenth once twice thrice half double`);
  const COMPARATIVE_WORDS = wordList(`best worst better worse greater greatest higher highest lower lowest nearer nearest
    larger largest smaller smallest stronger strongest older oldest younger youngest closer closest farther farthest
    further furthest richer purer wiser wisest longer shorter harder deeper swifter faster quicker sooner finer kinder
    mightier mightiest easier easiest heavier truer dearer fewer lesser worthier`);
  const IRREGULAR_PAST = wordList(`made took taken came went gone gave given said saw seen knew known found brought
    thought told became began begun sent spent left kept held stood sat fell fallen felt built caught taught fought
    sought bought won ran rose risen wrote written spoke spoken broke broken chose chosen drove driven ate eaten drank
    drunk forgot forgotten forgave forgiven hid hidden led lost meant met paid laid slew slain swore sworn threw thrown
    understood wore worn struck stricken overtook overtaken withheld upheld did shown drew drawn grew grown flew flown
    blew blown bore born borne tore torn woke bound fed fled bred dealt dwelt knelt slept swept wept crept bent lent
    sold heard stuck strove striven shook shaken forsook forsaken beheld befell bade bidden sank sunk sang sung rang
    rung sprang sprung swam swum spun hung clung flung stung swung got gotten forbade forbidden sent`);
  const NOT_PAST = wordList(`need needs seed deed creed breed speed steed weed feed heed bleed proceed succeed exceed
    hundred sacred naked wicked kindred shed bed red wed`);
  const NOT_ING = wordList(`thing things nothing something anything everything offspring spring string sling bring
    cling fling sting swing king kings ring wing wings sing morning mornings evening evenings ceiling sibling`);
  const NOT_LY = wordList(`family assembly supply reply apply comply multiply ally rally belly jelly bully lily folly
    fly butterfly anomaly monopoly`);
  const NOT_PLURAL = wordList(`this thus was has his its hers ours yours theirs is as us yes less unless always perhaps
    news means chaos species series jesus moses whereas besides sometimes`);
  const ADJECTIVE_WORDS = wordList(`great good bad evil clear true right wrong wise new old near far high low big small
    little strong weak rich poor mighty severe firm straight pure equal blind deaf dumb dead alive free full empty open
    secret sure certain aware hard soft heavy dark black white green yellow red blue deep wide broad long short sweet
    bitter hot cold dry clean sincere just unjust kind gentle harsh proud humble holy sacred noble lawful unlawful
    manifest evident apparent obvious eternal everlasting abundant pleasant distant ignorant arrogant patient obedient
    disobedient innocent excellent sufficient permanent absent silent worthy ready happy angry guilty easy fair foul
    vile base fine dear late early wild calm safe sound secure false chaste upright same submissive steadfast private
    glad vain afraid difficult swift alone alike wealthy barren needy unaware averse lofty molten mad intense foremost
    distinct paternal maternal appropriate vast trustworthy superior inferior interior exterior subtle stealthy sick
    perfect obligatory moderate legal large impure ill foolish foreign enough embryonic diverse decisive blameworthy
    young supreme stingy stern steep sexual salty sacrificial polytheistic modest loud laden immortal idle hollow fresh
    exemplary appreciative ample asleep weary warm unintentional uneasy unchaste transitory tight thirsty thick
    temporary sunken stubborn stormy single similar sharp several remote quarrelsome prone precise perpetual obstinate
    obscure necessary narrow naked mutual murky lewd lazy lame inner immediate immature hostile haughty gradual
    extreme extinct extensive exclusive excessive eldest eastern decorative conclusive compassionate collective cloven
    ceremonial attractive additional abject rocky rhythmic wicked opposite solemn cool`);
  const ADJECTIVE_ENDING = /(ful|ous|less|ible|able|ical|[^m]ant|[^m]ent)$/;
  const NOT_ADJECTIVE = wordList(`table cable fable parable vegetable stable bible bless unless servant servants covenant
    parent descendant inhabitant merchant tenant giant elephant agent client talent event student president resident
    accident incident torrent current serpent continent opponent recipient ingredient instant infant plant grant want
    rent tent scent dent vent consent assent content intent extent percent garment tyrant tyrants migrant emigrant
    occupant claimant applicant assistant attendant defendant informant peasant warrant chant enchant implant recant
    supplant slant invent prevent repent relent resent represent dissent descent ascent accent advent cent component
    element adherent proponent`);

  function englishWordForm(word: string): string {
    const w = word.toLowerCase().replace(/[^a-z]/g, "");
    if (!w) return "";
    if (NUMBER_WORDS.has(w)) return "number";
    if (COMPARATIVE_WORDS.has(w) || /^(more|most)$/.test(w)) return "comparative";
    if (FUNCTION_WORDS.has(w)) return "function";
    if (ADJECTIVE_WORDS.has(w) || (ADJECTIVE_ENDING.test(w) && !NOT_ADJECTIVE.has(w))) return "adjective";
    if (IRREGULAR_PAST.has(w) || IRREGULAR_PAST.has(w.replace(/^un/, ""))) return "past";
    if (w.length >= 4 && w.endsWith("ed") && !NOT_PAST.has(w)) return "past";
    if (w.length >= 5 && w.endsWith("ing") && !NOT_ING.has(w)) return "ing";
    if (w.length >= 5 && w.endsWith("ly") && !NOT_LY.has(w)) return "ly";
    if (/^(men|women|people|children|feet|teeth|brethren|cattle)$/.test(w)) return "s";
    if (w.length >= 3 && /[^sui']s$/.test(w) && !NOT_PLURAL.has(w)) return "s";
    return "base";
  }
  const englishPlural = (gloss: string) => englishWordForm(englishLead(gloss).rest.split(/\s+/).at(-1) ?? "") === "s";

  function prefixUnits(prefix: string): string[] {
    const units: string[] = [];
    for (let rest = prefix; rest; ) {
      if (rest.startsWith("ال")) {
        units.push("ال");
        rest = rest.slice(2);
      } else if (rest === "ل" && units.at(-1) === "ل") {
        units.push("ال");
        rest = "";
      } else {
        units.push(rest[0]);
        rest = rest.slice(1);
      }
    }
    return units;
  }
  function arabicLead(prefix: string, meaning: string): { lead: string; rest: string } {
    let rest = meaning.replace(MARKS, "").trim();
    let doubled = meaning.replace(/(\S)[\u064B-\u0650\u0652]*\u0651/g, "$1$1").replace(MARKS, "").trim();
    const startsWith = (unit: string) => (unit === "ا" ? /^[اأإآٱ]/.test(rest) : rest.startsWith(unit));
    const lead: string[] = [];
    for (const unit of prefixUnits(prefix)) {
      if (unit === "ال" && lead.at(-1) === "ل" && rest.startsWith("ل") && !rest.startsWith("ال")) {
        lead.push(unit);
        rest = rest.slice(1);
        doubled = doubled.slice(1);
      } else if (startsWith(unit) && /^\S{3}/.test(doubled.slice(unit.length))) {
        lead.push(unit);
        rest = rest.slice(unit.length);
        doubled = doubled.slice(unit.length);
      }
    }
    const own = /^([بلك])(?=(?:[اٱ]ل|[أإآ])\S{2})/.exec(rest);
    if (own) {
      lead.push(`~${own[1]}`);
      rest = rest.slice(1);
    }
    if (!lead.includes("ال") && /^[اٱ]ل\S{2}/.test(rest) && !AR_STOP.has(bare(rest.split(/\s+/)[0]))) {
      lead.push("ال");
      rest = rest.slice(2);
    }
    const first = rest.split(/\s+/)[0] ?? "";
    if (AR_STOP.has(bare(first))) lead.push(`~${bare(first)}`);
    return { lead: lead.join("+"), rest };
  }

  const AR_ENDINGS = ["تموه", "تموها", "تموني", "تما", "هما", "كما", "ونا", "وني", "ون", "ين", "ات", "ان", "وا", "نا"]
    .concat(["تم", "تن", "ني", "ها", "هم", "هن", "كم", "ة", "ه", "ك", "ت", "ي", "ا"])
    .sort((a, b) => b.length - a.length);
  const QURAN_MARKS = /[\u06D6-\u06ED]/g;
  const TANWEEN: Record<string, string> = { "\u064B": "an", "\u064C": "un", "\u064D": "in" };
  const tanweenOf = (text: string) => [...new Set(text.match(/[\u064B-\u064D]/g) ?? [])].map((m) => TANWEEN[m]);
  const CASE_OF: Record<string, string> = { an: "a", un: "u", in: "i", "\u064E": "a", "\u064F": "u", "\u0650": "i", "\u0652": "o" };
  function arabicEnd(word: string) {
    const text = word.replace(QURAN_MARKS, "").replace(/[^\u0621-\u0652\u0670\u0671]/g, "");
    const letters = text.replace(MARKS, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي");
    const ending = AR_ENDINGS.find((end) => letters.length > end.length + 1 && letters.endsWith(end)) ?? "";
    const final = tanweenOf(text)[0] ?? /[\u064E-\u0652](?=\u0651?$)/.exec(text)?.[0] ?? "";
    const body = ending.length >= 2 ? letters.slice(0, -ending.length) : letters.replace(/(?<=\S{2})[ةا]$/, "");
    return { ending, final, rhyme: body.at(-1) ?? "" };
  }
  const voweled = (text: string) =>
    text
      .replace(QURAN_MARKS, "")
      .split(/\s+/)
      .some((w) => /[\u064E-\u0650\u0652]/.test(w.replace(/[\u064B-\u0652]*[اى]?[\u064B-\u0652]*$/, "")));
  const openingMark = (word: string) =>
    /^[\u0621-\u064A]\u0651?([\u064E-\u0650\u0652])/.exec(
      word.replace(QURAN_MARKS, "").replace(/^[وف][\u064B-\u0652]*(?=\S{3})/, ""),
    )?.[1] ?? "";
  const vowelOn = (word: string, idx: number) =>
    /[\u064E-\u0650\u0652]/.exec(
      (word.replace(/[\u0670\u06D6-\u06ED]/g, "").match(/[\u0621-\u064A\u0671][\u064B-\u0652]*/g) ?? [])[idx] ?? "",
    )?.[0] ?? "";
  function arabicShape(meaning: string) {
    const words = meaning.trim().split(/\s+/);
    const first = words.find((w) => !AR_STOP.has(bare(w))) ?? words[0];
    const { ending } = arabicEnd(first);
    return { first, shape: [words.length, ending.length >= 2 ? ending : "", /[ً-ٍ]/.test(meaning)].join(":") };
  }

  const WEAK = "اوي";
  function rootPattern(root: string): RegExp | null {
    const letters = [...root.replace(MARKS, "").replace(/[أإآءؤئٱ]/g, "ا").replace(/ى/g, "ي")];
    if (letters.length < 3) return null;
    if (letters.every((l) => WEAK.includes(l))) {
      const core = letters.includes("و") ? "او[اوي]?" : "اي?ي";
      return new RegExp(`^(?:[وف]?[بلك]?(?:ال)?)[يتنم]?${core}(?:ات|ين|ون|وا|نا|ها|هم|كم|ه|ت|ك|ي|ا)?$`);
    }
    if (letters.length === 3 && letters[1] === letters[2] && !WEAK.includes(letters[1])) {
      const head = WEAK.includes(letters[0]) ? "[اويت]" : letters[0];
      return new RegExp(`${head}.?${letters[1]}(.?${letters[1]}|[اويهت]?$)`);
    }
    let source = "";
    letters.forEach((l, i) => {
      if (WEAK.includes(l)) source += i === 0 ? "[اويت]" : i === letters.length - 1 ? "[اوي]" : "[اوي]?";
      else {
        if (i > 0 && !WEAK.includes(letters[i - 1])) source += ".?";
        source += l;
      }
    });
    return new RegExp(source);
  }
  function spellsRoot(root: string, text: string): boolean {
    const pattern = rootPattern(root);
    return (
      !!pattern &&
      text
        .replace(MARKS, "")
        .split(/[^ء-يٱ]+/)
        .filter((w) => w && !AR_STOP.has(bare(w)))
        .some((w) => pattern.test(bare(w)) || pattern.test(arabicCore(w)))
    );
  }

  const CORE_SUFFIXES = ["تموه", "تما", "هما", "كما", "ون", "ين", "ات", "ان", "وا", "نا", "تم", "تن", "ني", "ها", "هم"]
    .concat(["هن", "كم", "ه", "ك", "ت", "ي", "ا"])
    .map(bare);
  type Core = { core: string; radical: string; whole?: string };
  function arabicCoreForms(word: string): Core {
    const plain = word.replace(MARKS, "").replace(/^(?:[وف]?[بكل]?[اٱ]ل|[وف]?لل)(?=\S{2})/, "");
    let core = bare(plain.replace(/(?<=\S{2})ة$/, "")).replace(/^[وف](?=\S{3})/, "");
    const whole = core.length >= 4 ? core.replace(/^[يتنام]/, "") : core;
    const suffix = CORE_SUFFIXES.find((e) => core.length - e.length >= 3 && core.endsWith(e));
    if (suffix) core = core.slice(0, -suffix.length);
    if (core.length >= 4) core = core.replace(/^[يتنام]/, "");
    const rad = (t: string) => t.replace(/[اوي]/g, "").replace(/(.)\1+/g, "$1");
    return { core, radical: rad(core), whole: rad(whole) };
  }
  const arabicCores = (text: string): Core[] =>
    text
      .replace(MARKS, "")
      .split(/[^ء-يٱ]+/)
      .filter((w) => w && !AR_STOP.has(bare(w)))
      .map(arabicCoreForms);
  const sameCore = (a: Core, b: Core) => a.core === b.core || (a.radical.length >= 3 && a.radical === b.radical);
  const sameRadical = (a: Core, b: Core) =>
    [a.radical, a.whole ?? ""].some((r) => r.length >= 2 && (r === b.radical || r === b.whole));
  const longVowels = (word: string) => word.replace(/ٰ/g, "ا").replace(/ۥ/g, "و").replace(/ۦ/g, "ي");
  function arabicPattern(word: string, presentVerb = false) {
    let letters = bare(longVowels(word));
    const ending = AR_ENDINGS.find((e) => e.length >= 2 && letters.length - e.length >= 3 && letters.endsWith(bare(e)));
    if (ending) letters = letters.slice(0, -bare(ending).length);
    const shape = [...letters].map((l, i) => (i === 0 ? ("يتنما".includes(l) ? l : "C") : WEAK.includes(l) ? l : "C"));
    const inside = shape.slice(1, -1).some((l) => WEAK.includes(l));
    return { pattern: shape.join(""), distinctive: shape.length >= 4 && (inside || (!presentVerb && "ما".includes(shape[0]))) };
  }

  const glossAt = (p: WordPosition) => glosses.get(at(p))?.trim() ?? "";
  const meaningAt = (language: MeaningLanguage, p: WordPosition) =>
    language === "en" ? glossAt(p) : (arabicMeanings.get(at(p))?.trim() ?? "");
  const tagAt = (p: WordPosition) => tags.get(at(p)) ?? "";
  const shownWords = new Map<string, string[]>();
  function ayahWords(p: WordPosition): string[] {
    const key = `${p.surah}:${p.ayah}`;
    if (!shownWords.has(key)) {
      const row = ayat.get(key);
      shownWords.set(key, row ? mushafWordTexts(p.surah, p.ayah, row.uthmani, row.qcf2) : []);
    }
    return shownWords.get(key)!;
  }
  const highlightedWord = (p: WordPosition) => ayahWords(p)[p.pos - 1] ?? "";
  function affixesAt(p: WordPosition) {
    const word = bare(highlightedWord(p)).replace(/\s+/g, "");
    const stemText = bare(stems.get(at(p)) ?? "");
    const start = stemText ? word.indexOf(stemText) : -1;
    return start < 0 ? null : { prefix: word.slice(0, start), stem: stemText, suffix: word.slice(start + stemText.length) };
  }
  function wordClass(tag: string): string {
    const parts = tag.split("|");
    if (parts.some((p) => p.includes("NOUN_PROP"))) return "name";
    if (parts.some((p) => /^(PV|IV|CV)(_PASS)?$/.test(p) || /^IV\d/.test(p))) return "verb";
    if (parts.some((p) => p.startsWith("NOUN_NUM"))) return "number";
    if (parts.some((p) => p.startsWith("ADJ_COMP"))) return "comparative";
    if (parts.some((p) => p.startsWith("ADJ"))) return "adjective";
    if (parts.some((p) => p.startsWith("NOUN_ACTIVE_PART"))) return "active";
    if (parts.some((p) => p.startsWith("NOUN_PASSIVE_PART"))) return "passive";
    if (parts.some((p) => /^(NOUN|GERUND)/.test(p))) return "noun";
    return "other";
  }
  const tenseOf = (tag: string) =>
    tag.split("|").some((p) => /^CV/.test(p)) ? "command" : tag.split("|").some((p) => /^IV/.test(p)) ? "present" : "past";
  function spelledPassive(tense: string, word: string): boolean {
    const text = word.replace(/[\u06D6-\u06ED]/g, "").replace(/ى\u0670/g, "ى").replace(/\u0670/g, "ا");
    if (tense === "past")
      return /^(?:[وف]\u064E)?[\u0621-\u064A](?:\u064F[\u0621-\u064A](?:\u0651?\u0650|\u0650\u0651|\u0652[\u0621-\u064A]\u0650|(?:\u0651\u064E?|\u064E\u0651)$)|\u0650ي)/.test(
        text,
      );
    if (tense !== "present" || !/^(?:[وف]\u064E)?[يتنأ]\u064F/.test(text)) return false;
    const units = text.match(/[\u0621-\u064A][\u064B-\u0652]*/g) ?? [];
    const ending = /(ون|ين|ان|وا)$/.test(units.map((u) => u[0]).join("")) && units.length >= 5 ? 2 : 0;
    const before = units[units.length - ending - 2] ?? "";
    return before[0] === "ا" || before.includes("\u064E");
  }
  function wordShapeAt(p: WordPosition): string {
    const tag = tagAt(p);
    const cls = wordClass(tag);
    const affixes = affixesAt(p) ?? { prefix: "", stem: "", suffix: "" };
    const shown = highlightedWord(p);
    const tense = cls === "verb" ? tenseOf(tag) : "";
    const voice = /(^|\|)(PV|IV|CV)_PASS(\||$)/.test(tag) || cls === "passive" || spelledPassive(tense, shown) ? "passive" : "active";
    if (cls === "verb") {
      return [cls, tense, voice, tense === "present" ? affixes.stem[0] : "", affixes.suffix, /SUFF_FEM_TA|SUBJ:3FS/.test(tag) ? "f" : "", arabicEnd(shown).final].join(":");
    }
    const number = /_DU/.test(tag) ? "dual" : /_PL|SUBJ:\dMP|SUBJ:\dFP/.test(tag) || englishPlural(glossAt(p)) ? "plural" : "singular";
    const agrees = cls === "adjective" || cls === "active" || cls === "passive";
    const feminine = agrees && (/FEM/.test(tag) || /ة$/.test(shown.replace(/[^ء-ي]/g, ""))) ? "f" : "";
    return [cls, voice, number, affixes.suffix, feminine].join(":");
  }
  type Form = { lead: string; shape: string; first: string; opening: string };
  function formAt(language: MeaningLanguage, p: WordPosition): Form {
    const word = wordShapeAt(p);
    if (language === "en") {
      const { lead, rest } = englishLead(glossAt(p));
      return { lead, shape: `${word}|${rest.split(/\s+/).map(englishWordForm).join(" ")}`, first: "", opening: "" };
    }
    const meaning = meaningAt("ar", p);
    const { lead } = arabicLead(affixesAt(p)?.prefix ?? "", meaning);
    const { first, shape } = arabicShape(meaning);
    const tense = wordClass(tagAt(p)) === "verb" ? tenseOf(tagAt(p)) : "";
    return {
      lead,
      shape: `${word}|${shape}:${spelledPassive(tense, first) ? "passive" : ""}`,
      first,
      opening: tense === "present" ? openingMark(first) : "",
    };
  }
  const markRelation = (asked: string, own: string, same = (a: string, b: string) => a === b) =>
    asked === "" || own === "" ? "" : same(asked, own) ? "copy" : "clash";
  const sameCase = (a: string, b: string) => CASE_OF[a] === CASE_OF[b];
  function copiesFrom(asked: WordPosition): (form: Form) => string {
    const shown = highlightedWord(asked);
    const prefix = affixesAt(asked)?.prefix.length ?? 0;
    const core = bare(longVowels(shown)).replace(/\s+/g, "").slice(prefix);
    const presentVerb = wordClass(tagAt(asked)) === "verb" && tenseOf(tagAt(asked)) === "present";
    const word = { ...arabicEnd(shown), pattern: arabicPattern(core, presentVerb) };
    const opening = presentVerb ? vowelOn(shown, prefix) : "";
    return ({ first, opening: ownOpening }) => {
      const plain = first.replace(MARKS, "").replace(/^(?:[وف]?[بكل]?[اٱ]ل|[وف]?لل|[وف])(?=\S{3})/, "");
      const own = { ...arabicEnd(first), pattern: arabicPattern(plain) };
      return [
        word.ending !== "" && own.ending === word.ending,
        word.rhyme !== "" && own.rhyme === word.rhyme,
        markRelation(word.final, own.final, sameCase),
        word.pattern.distinctive && own.pattern.pattern === word.pattern.pattern,
        markRelation(opening, ownOpening),
      ].join();
    };
  }
  function oddOneOut(values: readonly unknown[]): boolean {
    const counts = new Map<unknown, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    return values.length === 4 && counts.size === 2 && [...counts.values()].includes(1);
  }
  function pointsTo(entry: LemmaEntry, p: WordPosition, meaning: string): boolean {
    const words = contentWords("ar", meaning);
    const stemText = bare(affixesAt(p)?.stem ?? "");
    const forms = [stemText, bare(entry.lemma)].filter((f) => f.length >= 3);
    const own = arabicCoreForms(highlightedWord(p));
    return (
      spellsRoot(entry.root, meaning) ||
      words.some((w) => forms.some((f) => w.includes(f))) ||
      words.some((w) => [...w].slice(3).some((_, i) => stemText.includes(w.slice(i, i + 4)))) ||
      arabicCores(meaning).some((c) => sameCore(c, own))
    );
  }
  function repeatsAyah(language: MeaningLanguage, asked: WordPosition, meaning: string): boolean {
    const words = ayahWords(asked);
    if (language === "ar") {
      const mine = arabicCores(meaning);
      if (words.some((w) => arabicCores(w).some((c) => mine.some((o) => sameCore(o, c))))) return true;
      return (ayahRoots.get(`${asked.surah}:${asked.ayah}`) ?? []).some(({ root }) => spellsRoot(root, meaning));
    }
    const mine = looseStems(meaning);
    return words.some((_, i) => i + 1 !== asked.pos && shareStem(mine, looseStems(glossAt({ ...asked, pos: i + 1 }))));
  }
  const rootInAyah = (asked: WordPosition, root: string) =>
    (ayahRoots.get(`${asked.surah}:${asked.ayah}`) ?? []).some((w) => w.pos !== asked.pos && w.root === root);
  const optionWords = (language: MeaningLanguage, meaning: string): Core[] =>
    language === "en" ? contentWords("en", meaning).map((w) => ({ core: w, radical: "" })) : arabicCores(meaning);
  const wordKey = (w: Core) => (w.radical.length >= 3 ? w.radical : w.core);

  type LemmaMeanings = {
    usual: { key: string; words: Core[] }[];
    frequent: Set<string>;
    usualWords: Set<string>;
    plainWords: Set<string>;
  };
  const lemmaMeanings = new Map<string, LemmaMeanings>();
  function meaningsOf(entry: LemmaEntry, language: MeaningLanguage): LemmaMeanings {
    const key = `${language}|${entry.key}`;
    if (!lemmaMeanings.has(key)) {
      const all = entry.positions[language]
        .filter((p) => affixesAt(p) && meaningAt(language, p))
        .map((p) => {
          const rest =
            language === "en" ? englishLead(glossAt(p)).rest : arabicLead(affixesAt(p)!.prefix, meaningAt("ar", p)).rest;
          return { key: meaningKeys(rest)[0], words: optionWords(language, rest) };
        });
      const counts = new Map<string, number>();
      for (const m of all) counts.set(m.key, (counts.get(m.key) ?? 0) + 1);
      const top = Math.max(0, ...counts.values());
      const usual = top >= 2 ? all.filter((m) => counts.get(m.key)! >= Math.max(2, top / 2)) : [];
      const wordCounts = new Map<string, number>();
      for (const m of all) for (const w of new Set(m.words.map(wordKey))) wordCounts.set(w, (wordCounts.get(w) ?? 0) + 1);
      const frequent = new Set([...wordCounts].filter(([, c]) => c >= 0.2 * all.length).map(([w]) => w));
      const usualWords = new Set(usual.flatMap((m) => m.words.map(wordKey)));
      const senses = entry.positions.en
        .filter((p) => affixesAt(p) && meaningAt(language, p))
        .map((p) => {
          const m = meaningAt(language, p);
          const rest = language === "en" ? englishLead(m).rest : arabicLead(affixesAt(p)!.prefix, m).rest;
          return new Set(optionWords(language, rest).map(wordKey));
        });
      const senseCounts = new Map<string, number>();
      for (const ws of senses) for (const w of ws) senseCounts.set(w, (senseCounts.get(w) ?? 0) + 1);
      const plainWords = new Set([...senseCounts].filter(([, c]) => c >= 0.2 * senses.length).map(([w]) => w));
      lemmaMeanings.set(key, { usual, frequent, usualWords, plainWords });
    }
    return lemmaMeanings.get(key)!;
  }
  function isUsual(language: MeaningLanguage, entry: LemmaEntry, meaning: string, prefix: string): boolean {
    const { usual } = meaningsOf(entry, language);
    if (usual.length === 0) return true;
    const rest = language === "en" ? englishLead(meaning).rest : arabicLead(prefix, meaning).rest;
    const mine = { key: meaningKeys(rest)[0], words: optionWords(language, rest) };
    return usual.some(
      (o) =>
        o.key === mine.key ||
        o.words.some((w) => mine.words.some((own) => (language === "en" ? w.core === own.core : sameCore(w, own)))),
    );
  }
  function isPlain(language: MeaningLanguage, entry: LemmaEntry, meaning: string, prefix: string): boolean {
    const { plainWords, usualWords } = meaningsOf(entry, language);
    const rest = language === "en" ? englishLead(meaning).rest : arabicLead(prefix, meaning).rest;
    return optionWords(language, rest).every((w) => plainWords.has(wordKey(w)) || usualWords.has(wordKey(w)));
  }
  const nearSynonyms = (a: LemmaEntry, b: LemmaEntry) =>
    LANGUAGES.some((l) => [...meaningsOf(b, l).frequent].some((w) => meaningsOf(a, l).frequent.has(w)));
  const letterCount = (meaning: string) => meaning.replace(MARKS, "").replace(/[\s()[\],،]/g, "").length;
  const VERB_OR_NOUN_TAG = /^(PV|IV|CV)(_PASS)?$|^IV\d|^(NOUN|ADJ|GERUND)/;

  async function problemsOf(item: CheckItem): Promise<string[]> {
    const problems: string[] = [];
    const name = `${item.boundary}/${item.language} ${at(item.word)}`;
    const positions = [item.word, ...item.distractors];
    if (item.distractors.length !== 3) problems.push(`${name}: ${item.distractors.length} distractors`);
    const asked = index.lemmaAt.get(at(item.word));
    const inAyah = ayahLemmas.get(`${item.word.surah}:${item.word.ayah}`) ?? new Set();
    const copies = item.language === "ar" ? copiesFrom(item.word) : () => "";
    const options: { entry: LemmaEntry; meaning: string; keys: string[]; words: Set<string>; cores: Core[]; stems: string[] }[] = [];
    const leads: string[] = [];
    const shapes: string[] = [];
    const copied: string[] = [];
    const marks: { voweled: boolean; final: string; opening: string; rhyme: string }[] = [];
    for (const [option, p] of positions.entries()) {
      const where = `${name} at ${at(p)}`;
      const entry = index.lemmaAt.get(at(p));
      if (!entry) {
        problems.push(`${where}: no lemma`);
        continue;
      }
      if (!eligible[item.language].has(at(p))) problems.push(`${where}: not eligible`);
      if (entry.band !== item.boundary - 1) problems.push(`${where}: band ${entry.band}`);
      if (!entry.root) problems.push(`${where}: no root`);
      if (option > 0 && inAyah.has(entry.key)) problems.push(`${where}: its lemma is in the asked ayah`);
      if (rootInAyah(item.word, entry.root)) problems.push(`${where}: its root ${entry.root} is in the asked ayah`);
      const shown = highlightedWord(p);
      const irabWord = (
        store.sql
          .prepare("SELECT arabic_word FROM main.word_irab WHERE surah = ? AND ayah = ? AND word_pos = ?")
          .get(p.surah, p.ayah, p.pos) as { arabic_word: string | null } | undefined
      )?.arabic_word;
      if (!sameWord(shown, irabWord ?? "")) problems.push(`${where}: highlights ${shown}, tables describe ${irabWord}`);
      const parts = tagAt(p).split("|");
      if (!parts.some((t) => VERB_OR_NOUN_TAG.test(t))) problems.push(`${where}: not a verb or noun`);
      if (parts.some((t) => t.startsWith("NOUN_PROP"))) problems.push(`${where}: a proper name`);
      let meaning = "";
      if (item.language === "ar") {
        const row = await fetchWordMeaningAr(store.db, p.surah, p.ayah, p.pos);
        meaning = row?.meaning?.trim() ?? "";
        if (row?.source !== "bundled") problems.push(`${where}: no bundled Arabic meaning`);
        if ((row?.word ?? "").trim().split(/\s+/).length !== 1) problems.push(`${where}: not a one-word entry`);
        if (!sameWord(shown, row?.word ?? "")) problems.push(`${where}: meaning is for ${row?.word}`);
        if (meaning.length > 60) problems.push(`${where}: Arabic meaning of ${meaning.length} characters`);
        if (meaning.includes("\n")) problems.push(`${where}: Arabic meaning of more than one line`);
        if (AR_MALFORMED.test(meaning)) problems.push(`${where}: malformed meaning ${meaning}`);
        if (namesOrExplains(meaning)) problems.push(`${where}: names a person or is a note: ${meaning}`);
        if (!/(^|\|)(POSS_PRON|OBJ_PRON)/.test(tagAt(p)) && tiesToAyah(meaning))
          problems.push(`${where}: has a pronoun of its ayah: ${meaning}`);
        if (asked && pointsTo(asked, item.word, meaning)) problems.push(`${where}: points to the asked word: ${meaning}`);
      } else {
        const row = await fetchWordTranslation(store.db, p.surah, p.ayah, p.pos);
        meaning = row?.translation_en?.trim() ?? "";
        if (meaning.length > 40) problems.push(`${where}: English gloss of ${meaning.length} characters`);
        if (EN_MALFORMED.test(meaning)) problems.push(`${where}: malformed gloss ${meaning}`);
      }
      if (!meaning) problems.push(`${where}: no meaning`);
      if (repeatsAyah(item.language, item.word, meaning)) problems.push(`${where}: repeats a word of the asked ayah`);
      if (option === 0 && !isUsual(item.language, entry, meaning, affixesAt(p)?.prefix ?? ""))
        problems.push(`${name}: not the word's usual sense: ${meaning}`);
      if (option === 0 && !isPlain(item.language, entry, meaning, affixesAt(p)?.prefix ?? ""))
        problems.push(`${name}: not the word's plain sense: ${meaning}`);
      const form = formAt(item.language, p);
      leads.push(form.lead || "-");
      shapes.push(form.shape);
      copied.push(copies(form));
      marks.push({
        voweled: item.language === "ar" && voweled(meaning),
        opening: form.opening,
        ...(item.language === "ar" ? arabicEnd(form.first) : { final: "", rhyme: "" }),
      });
      options.push({
        entry,
        meaning,
        keys: meaningKeys(meaning),
        words: new Set(contentWords(item.language, meaning)),
        cores: optionWords(item.language, meaning),
        stems: item.language === "en" ? looseStems(meaning) : [],
      });
    }
    if (new Set(leads).size > 1) problems.push(`${name}: options differ by lead (${leads.join(" | ")})`);
    if (new Set(shapes).size > 1) problems.push(`${name}: options differ by shape (${shapes.join(" | ")})`);
    if (new Set(copied).size > 1) problems.push(`${name}: options differ by what they copy from the asked word`);
    for (const mark of ["voweled", "final", "opening", "rhyme"] as const)
      if (oddOneOut(marks.map((o) => o[mark]))) problems.push(`${name}: one option stands out by its ${mark}`);
    const letters = options.map((o) => letterCount(o.meaning));
    if (Math.max(...letters) > 2 * Math.min(...letters) + 6) problems.push(`${name}: lengths ${letters.join(", ")}`);
    for (let i = 0; i < options.length; i++) {
      for (let j = i + 1; j < options.length; j++) {
        const [a, b] = [options[i], options[j]];
        if (a.entry.root === b.entry.root) problems.push(`${name}: options ${i} and ${j} share the root ${a.entry.root}`);
        if (a.keys.some((k) => b.keys.includes(k))) problems.push(`${name}: options ${i} and ${j} mean the same`);
        const shared = [...a.words].filter((w) => b.words.has(w));
        if (shared.length) problems.push(`${name}: options ${i} and ${j} share ${shared.join(", ")}`);
        if (shareStem(a.stems, b.stems)) problems.push(`${name}: options ${i} and ${j} share a stem`);
        if (a.stems.some((w) => b.stems.some((o) => oneLetterApart(w, o))))
          problems.push(`${name}: options ${i} and ${j} have words one letter apart`);
        if (item.language === "ar" && a.cores.some((c) => b.cores.some((o) => sameRadical(c, o))))
          problems.push(`${name}: options ${i} and ${j} share a root word`);
        if (nearSynonyms(a.entry, b.entry)) problems.push(`${name}: options ${i} and ${j} are near-synonyms`);
      }
    }
    return problems;
  }

  async function repeatedTexts(items: readonly CheckItem[]): Promise<string[]> {
    const seen = new Map<string, string>();
    const repeats: string[] = [];
    for (const item of items) {
      const texts = await Promise.all(
        [item.word, ...item.distractors].map(async (p) => {
          const meaning =
            item.language === "ar"
              ? ((await fetchWordMeaningAr(store.db, p.surah, p.ayah, p.pos))?.meaning?.trim() ?? "")
              : ((await fetchWordTranslation(store.db, p.surah, p.ayah, p.pos))?.translation_en?.trim() ?? "");
          return [...meaningKeys(meaning), contentWords(item.language, meaning).sort().join(" ")];
        }),
      );
      for (const [option, keys] of texts.entries()) {
        const where = `${item.boundary}/${item.language} ${at(item.word)} option ${option}`;
        const earlier = keys.map((k) => seen.get(k)).find(Boolean);
        if (earlier) repeats.push(`${where} repeats the text of ${earlier}: ${keys[0]}`);
        for (const k of keys) if (!seen.has(k)) seen.set(k, where);
      }
    }
    return repeats;
  }

  function ayahProblems(items: readonly CheckItem[]): string[] {
    const ayahOf = (p: WordPosition) => `${p.surah}:${p.ayah}`;
    const problems: string[] = [];
    for (const language of LANGUAGES) {
      const inLang = items.filter((i) => i.language === language);
      const asked = new Map<string, string>();
      for (const item of inLang) {
        const earlier = asked.get(ayahOf(item.word));
        if (earlier) problems.push(`${language} ${at(item.word)}: ayah asked again after ${earlier}`);
        asked.set(ayahOf(item.word), at(item.word));
      }
      for (const item of inLang)
        for (const p of item.distractors)
          if (asked.has(ayahOf(p)) && ayahOf(p) !== ayahOf(item.word))
            problems.push(`${language} ${at(item.word)}: wrong option ${at(p)} from the ayah ${asked.get(ayahOf(p))} asks`);
    }
    return problems;
  }

  const itemOf = (boundary: CheckItem["boundary"], language: MeaningLanguage, word: string, wrong: [string, string, string]): CheckItem => {
    const parse = (k: string) => {
      const [surah, ayah, pos] = k.split(":").map(Number);
      return { surah, ayah, pos };
    };
    return { boundary, language, word: parse(word), distractors: [parse(wrong[0]), parse(wrong[1]), parse(wrong[2])] };
  };

  it("satisfies group counts, content hash, ayah/lemma/text uniqueness, and every per-item rule", async () => {
    const SHORT_GROUPS: Record<string, number> = { "1ar": 7 };
    const counts: Record<string, number> = {};
    for (const item of CHECK_BANK) counts[`${item.boundary}${item.language}`] = (counts[`${item.boundary}${item.language}`] ?? 0) + 1;
    expect(counts).toEqual(
      Object.fromEntries(
        [1, 2, 3, 4, 5].flatMap((b) => LANGUAGES.map((l) => [`${b}${l}`, SHORT_GROUPS[`${b}${l}`] ?? 8])),
      ),
    );
    expect(ayahProblems(CHECK_BANK)).toEqual([]);

    const lines = CHECK_BANK.map((i) => [i.boundary, i.language, at(i.word), ...i.distractors.map(at)].join(" "));
    const hash = createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 12);
    expect(/content hash ([0-9a-f]{12})/.exec(readFileSync(BANK_FILE, "utf8"))?.[1]).toBe(hash);

    const lemmaOf = (p: WordPosition) => index.lemmaAt.get(at(p))?.key ?? at(p);
    for (const language of LANGUAGES) {
      const asked = CHECK_BANK.filter((i) => i.language === language).map((i) => lemmaOf(i.word));
      expect(new Set(asked).size).toBe(asked.length);
    }
    const lemmaProblems = [1, 2, 3, 4, 5].flatMap((boundary) =>
      LANGUAGES.flatMap((language) => {
        const group = CHECK_BANK.filter((i) => i.boundary === boundary && i.language === language);
        const asked = new Set(group.map((i) => lemmaOf(i.word)));
        const offered = group.flatMap((i) => i.distractors.map(lemmaOf));
        const twice = offered.filter((l, idx) => offered.indexOf(l) !== idx).map((l) => `${l} twice`);
        return [...offered.filter((l) => asked.has(l)).map((l) => `${l} asked`), ...twice].map((p) => `${boundary}/${language}: ${p}`);
      }),
    );
    expect(lemmaProblems).toEqual([]);
    expect((await Promise.all(CHECK_BANK.map(problemsOf))).flat()).toEqual([]);
    expect((await Promise.all(LANGUAGES.map((l) => repeatedTexts(CHECK_BANK.filter((i) => i.language === l))))).flat()).toEqual([]);
  });

  it("catches synthetic rule violations, malformed glosses, notes/names, weak roots, repeats, and every historical review finding", async () => {
    const enItem = CHECK_BANK.find((c) => c.language === "en")!;
    const broken = await problemsOf({
      ...enItem,
      boundary: enItem.boundary === 5 ? 4 : 5,
      distractors: [enItem.word, enItem.distractors[1], { surah: 5, ayah: 117, pos: 28 }],
    });
    for (const expected of ["band", "share the root", "mean the same", "share", "5:117:28: highlights"]) {
      expect(broken.some((p) => p.includes(expected))).toBe(true);
    }

    const arItem = CHECK_BANK.find((c) => c.language === "ar")!;
    const arabicBroken = await problemsOf({
      ...arItem,
      distractors: [
        { surah: 5, ayah: 117, pos: 28 },
        { surah: 6, ayah: 19, pos: 11 },
        { surah: 2, ayah: 16, pos: 3 },
      ],
    });
    for (const expected of [
      "5:117:28: not eligible",
      "5:117:28: meaning is for",
      "6:19:11: not a one-word entry",
      "2:16:3: Arabic meaning of 84 characters",
      "2:16:3: names a person or is a note",
    ]) {
      expect(arabicBroken.some((p) => p.includes(expected))).toBe(true);
    }

    const neighbour = [...index.lemmaAt.keys()].find(
      (k) =>
        k.startsWith(`${enItem.word.surah}:${enItem.word.ayah}:`) &&
        k !== at(enItem.word) &&
        index.lemmaAt.get(k)!.key !== index.lemmaAt.get(at(enItem.word))!.key,
    )!;
    const [surah, ayah, pos] = neighbour.split(":").map(Number);
    const fromAyah = await problemsOf({ ...enItem, distractors: [{ surah, ayah, pos }, enItem.distractors[1], enItem.distractors[2]] });
    expect(fromAyah.some((p) => p.includes(`${neighbour}: its lemma is in the asked ayah`))).toBe(true);

    for (const note of [
      "كان وزيرًا لفرعون موسى",
      "القرآن الكريم",
      "مكة المكرمة",
      "نار جهنم",
      "الجنة ونعيمها",
      "كناية عن الموت",
      "يعني الكفار",
      "بمعنى الخلق",
      "جمع رسول",
      "الهلاك؛ والعذاب",
      "وقيل الشرك",
      "أي الكافرون",
    ]) {
      expect(namesOrExplains(note)).toBe(true);
    }
    for (const bad of ['(said)," Take', "'Come to us.'", "(to) those who see (it).'", "will surely,encompass", "ten [i.e. twelve]"]) {
      expect(EN_MALFORMED.test(bad)).toBe(true);
    }
    for (const [m, r] of [
      ["آوى", "أوي"],
      ["مأواهم", "أوي"],
      ["بآيات", "أيي"],
      ["الآية", "أيي"],
    ] as const) {
      expect(spellsRoot(r, m)).toBe(true);
    }

    const ayahDup = ayahProblems([
      itemOf(1, "en", "25:3:20", ["7:162:5", "60:1:48", "10:61:13"]),
      itemOf(2, "en", "25:3:18", ["19:62:6", "6:74:13", "11:80:6"]),
      itemOf(3, "en", "16:81:21", ["10:5:20", "42:12:5", "6:57:18"]),
      itemOf(3, "en", "55:52:4", ["16:81:6", "2:226:7", "6:99:27"]),
    ]);
    expect(ayahDup.some((p) => p.includes("25:3:18: ayah asked again"))).toBe(true);
    expect(ayahDup.some((p) => p.includes("wrong option 16:81:6"))).toBe(true);

    const dupTexts = await repeatedTexts([
      itemOf(3, "en", "16:97:5", ["17:49:4", "16:67:2", "10:94:4"]),
      itemOf(3, "en", "55:52:4", ["63:4:14", "6:70:28", "2:226:7"]),
    ]);
    expect(dupTexts.some((p) => p.includes("fruit"))).toBe(true);

    const REVIEW_CASES: readonly [CheckItem["boundary"], MeaningLanguage, string, [string, string, string], string][] = [
      [2, "en", "13:9:3", ["2:107:17", "16:75:22", "24:57:11"], "differ by lead"],
      [3, "en", "15:84:2", ["2:63:4", "35:32:2", "17:47:4"], "differ by lead"],
      [1, "en", "16:29:4", ["2:106:8", "2:24:7", "4:89:11"], "differ by lead"],
      [5, "en", "73:11:4", ["29:54:5", "51:47:3", "29:41:9"], "malformed gloss"],
      [2, "ar", "26:86:2", ["7:87:3", "24:29:10", "7:163:3"], "differ by lead"],
      [4, "ar", "2:87:14", ["6:7:7", "50:31:1", "2:153:4"], "differ by lead"],
      [1, "ar", "29:31:3", ["2:174:12", "28:63:5", "10:104:9"], "names a person or is a note"],
      [2, "ar", "4:18:5", ["35:19:4", "22:65:22", "21:91:9"], "names a person or is a note"],
      [3, "ar", "10:45:20", ["31:32:7", "2:90:27", "21:53:5"], "10:45:20: points to the asked word"],
      [3, "ar", "10:45:20", ["31:32:7", "2:90:27", "21:53:5"], "differ by lead"],
      [3, "ar", "10:45:20", ["31:32:7", "2:90:27", "21:53:5"], "differ by shape"],
      [4, "ar", "28:4:3", ["16:13:2", "2:166:2", "28:48:22"], "28:4:3: points to the asked word"],
      [4, "ar", "39:20:20", ["18:9:5", "20:97:27", "40:36:9"], "39:20:20: points to the asked word"],
      [2, "ar", "2:212:1", ["72:19:3", "12:42:3", "3:164:7"], "differ by shape"],
      [5, "ar", "17:24:11", ["12:32:4", "92:2:3", "2:60:2"], "differ by shape"],
      [4, "ar", "2:247:23", ["78:38:5", "2:167:7", "2:236:13"], "2:247:23: repeats a word of the asked ayah"],
      [1, "ar", "8:68:2", ["10:79:6", "17:89:9", "6:143:2"], "not the word's usual sense"],
      [4, "ar", "13:21:2", ["36:42:6", "9:56:10", "12:105:7"], "9:56:10: repeats a word of the asked ayah"],
      [1, "ar", "21:53:2", ["20:38:2", "2:53:2", "2:8:5"], "share a root word"],
      [3, "ar", "2:114:25", ["20:81:11", "4:95:26", "5:108:2"], "names a person or is a note"],
      [1, "ar", "95:6:7", ["9:128:14", "2:10:9", "49:11:6"], "differ by shape"],
      [2, "ar", "22:3:4", ["2:211:10", "2:196:15", "9:107:22"], "differ by what they copy"],
      [3, "ar", "46:20:2", ["6:16:2", "35:22:8", "59:9:26"], "differ by shape"],
      [1, "en", "12:7:6", ["2:20:24", "7:44:12", "17:89:9"], "differ by shape"],
      [4, "en", "15:28:9", ["21:15:7", "13:5:11", "3:113:7"], "differ by shape"],
      [1, "en", "2:70:15", ["2:59:3", "2:29:3", "2:22:2"], "differ by shape"],
      [3, "en", "2:187:44", ["69:19:8", "38:39:5", "6:152:30"], "near-synonyms"],
      [5, "en", "12:84:10", ["7:195:7", "19:10:12", "2:96:5"], "differ by lead"],
      [2, "ar", "7:71:20", ["2:22:16", "26:83:4", "17:99:16"], "differ by what they copy"],
      [4, "ar", "15:26:5", ["38:59:2", "51:3:2", "28:38:18"], "differ by what they copy"],
      [1, "ar", "12:104:9", ["17:89:9", "2:7:11", "7:44:12"], "differ by what they copy"],
      [3, "ar", "5:52:5", ["2:124:11", "22:78:14", "4:141:17"], "differ by what they copy"],
      [4, "ar", "37:10:6", ["7:148:9", "19:10:13", "2:222:6"], "differ by what they copy"],
      [5, "ar", "4:25:5", ["27:70:7", "58:16:3", "78:9:3"], "differ by what they copy"],
      [5, "ar", "4:25:5", ["27:70:7", "58:16:3", "78:9:3"], "has a pronoun of its ayah"],
      [4, "ar", "41:13:5", ["33:12:13", "18:64:9", "24:16:13"], "differ by what they copy"],
      [5, "ar", "11:12:2", ["2:72:7", "28:88:13", "70:2:4"], "differ by what they copy"],
      [2, "ar", "17:66:5", ["7:163:3", "39:61:8", "42:15:34"], "differ by what they copy"],
      [5, "ar", "10:54:12", ["2:205:10", "55:27:6", "45:24:12"], "differ by what they copy"],
      [1, "ar", "60:1:18", ["4:117:2", "7:174:5", "5:37:1"], "differ by what they copy"],
      [4, "ar", "49:3:3", ["4:74:6", "9:56:10", "43:47:7"], "differ by what they copy"],
      [1, "ar", "33:36:10", ["6:14:5", "16:75:4", "4:150:22"], "stands out by its voweled"],
      [4, "ar", "30:35:6", ["10:11:2", "34:2:14", "2:261:19"], "stands out by its voweled"],
      [4, "ar", "9:48:16", ["36:71:12", "29:34:2", "23:4:4"], "stands out by its voweled"],
      [2, "en", "89:25:3", ["5:119:5", "10:17:13", "4:109:9"], "89:25:3: repeats a word of the asked ayah"],
      [2, "en", "89:25:3", ["5:119:5", "10:17:13", "4:109:9"], "89:25:3: its root"],
      [2, "en", "2:219:8", ["4:31:12", "27:22:3", "57:25:16"], "2:219:8: repeats a word of the asked ayah"],
      [5, "en", "2:19:7", ["54:24:10", "2:205:10", "10:90:9"], "2:19:7: repeats a word of the asked ayah"],
      [1, "ar", "2:179:4", ["2:248:5", "33:47:7", "3:85:5"], "not the word's plain sense"],
      [2, "ar", "72:19:7", ["9:87:1", "2:217:37", "28:39:8"], "malformed meaning"],
      [2, "ar", "5:71:4", ["8:2:14", "76:6:1", "27:23:10"], "names a person or is a note"],
      [4, "ar", "37:10:6", ["7:148:9", "19:10:13", "2:222:6"], "19:10:13: has a pronoun of its ayah"],
      [4, "ar", "15:26:5", ["38:59:2", "51:3:2", "28:38:18"], "38:59:2: names a person or is a note"],
      [5, "ar", "7:183:5", ["19:52:7", "14:34:14", "11:97:10"], "19:52:7: has a pronoun of its ayah"],
      [3, "en", "35:3:9", ["2:126:8", "47:13:13", "7:112:3"], "differ by shape"],
      [4, "en", "11:59:11", ["30:43:4", "4:21:11", "3:182:8"], "differ by shape"],
      [2, "en", "23:91:5", ["81:9:2", "76:13:8", "14:25:4"], "one letter apart"],
      [5, "ar", "72:6:11", ["3:154:7", "25:35:9", "18:51:13"], "share a root word"],
      [4, "ar", "18:64:9", ["41:13:5", "2:236:13", "4:38:16"], "18:64:9: repeats a word of the asked ayah"],
      [4, "ar", "58:8:15", ["7:157:5", "6:73:18", "22:30:19"], "differ by lead"],
      [4, "ar", "2:101:10", ["54:29:4", "29:48:12", "28:29:7"], "differ by lead"],
      [5, "ar", "7:55:4", ["9:98:7", "25:71:9", "72:9:13"], "72:9:13: malformed meaning"],
      [4, "ar", "7:203:17", ["35:35:10", "37:51:7", "7:41:4"], "37:51:7: has a pronoun of its ayah"],
      [4, "ar", "35:43:21", ["4:19:10", "27:61:4", "25:13:9"], "stands out by its rhyme"],
    ];
    for (const [b, l, word, wrong, expected] of REVIEW_CASES) {
      const problems = await problemsOf(itemOf(b, l, word, wrong));
      expect(problems.some((p) => p.includes(expected))).toBe(true);
    }
  });
});
