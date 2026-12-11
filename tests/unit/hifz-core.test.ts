import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { formatSecondsPerWord } from "@/components/mushaf/HifzControls";
import { keepPageReveals, NO_VERSE_REVEALS, setVerseReveal } from "@/components/mushaf/verse-reveals";
import type { DatabaseExecutor } from "@/lib/database/types";
import { getNextEligibleReviewDate, setStudyCardMarked } from "@/lib/fsrs/queries";
import { recordSessionProgress, startReviewSession } from "@/lib/fsrs/review-sessions";
import { fsrs } from "ts-fsrs";
import { Rating, State } from "@/lib/fsrs/scheduler";
import { SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { addDays, atLocalTime } from "@/lib/habit/dates";
import { DRIFT_FOLLOW_UP_SESSIONS, loadDriftDrills, readMistakeInbox } from "@/lib/hifz/errors";
import {
  INTERLEAVE_AFTER_PAGES,
  INTERLEAVE_PROMPTS_PER_SESSION,
  interleaveIndex,
  loadInterleaveCandidates,
  pickInterleavePair,
} from "@/lib/hifz/interleave";
import { readMemorizedAyahs, recordMemorizedPortion } from "@/lib/hifz/memorized-ayahs";
import { buildRecitationPage, firstLetterOf, loadRecitationPage, type PageToken, type PageWordsLines } from "@/lib/hifz/page-data";
import { declareMemorizedPages, loadPageCards, loadTodayWird, retrievabilityFromFields } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import { importQulPhrases } from "@/lib/hifz/qul-import";
import { emptyAttempt, savePageGrade, type Attempt } from "@/lib/hifz/review";
import {
  bringSimilarCardsForward,
  pairKey,
  pickDriftSibling,
  similarGroupsForAyahs,
  similarGroupsOnPages,
  withMemorizedSiblings,
  type SimilarGroup,
  type SimilarRef,
} from "@/lib/hifz/similar";
import { chunkCardId, halfCardId, HIFZ_PAGES_DECK_ID, juzOfPage, PAGE_COUNT, pageCardId, pagesOfJuz, parsePageUnit } from "@/lib/hifz/units";
import { getLocalSurahProgress } from "@/lib/profile/progress";
import { DECLARED_WHOLE_QURAN_KEY } from "@/lib/study/daily-decks";
import { insertRow, makeStudyCardRow, putSetting } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const TODAY = "2026-11-13";
const STAMP = "2026-11-01T00:00:00.000Z";
const ROOT = process.cwd();
const pageWords = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/layout/page-words.json"), "utf8")) as PageWordsLines[];

const makeRef = (surah: number, ayah: number, page: number): SimilarRef => ({
  surah,
  ayah,
  page,
  surahName: "",
  pre: "",
  similar: "x",
  post: "",
});
const makeGroup = (groupId: string, self: SimilarRef, siblings: SimilarRef[]): SimilarGroup => ({
  groupId,
  kind: "similar",
  self,
  siblings,
});
const makeToken = (ayah: number, wordPos: number): PageToken => ({
  glyph: `g${ayah}-${wordPos}`,
  surah: 2,
  ayah,
  wordPos,
  isMarker: false,
  firstLetter: "ب",
});

function seedSimilarGroup(
  sql: DatabaseSync,
  refs: readonly (readonly [number, number, number, string, string, string, string, number])[],
) {
  sql.exec("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES ('g1', 'similar', 'cue', 'test', 0)");
  const insRef = sql.prepare(
    "INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, pre_text, similar_text, post_text) VALUES ('g1', ?, ?, ?, ?, ?, ?, ?)",
  );
  const insQuran = sql.prepare(
    "INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, 'x', 'x', 'x', ?)",
  );
  for (const [order, surah, ayah, name, pre, similar, post, page] of refs) {
    insRef.run(order, surah, ayah, name, pre, similar, post);
    insQuran.run(surah, ayah, page);
  }
}

const BAQARAH_LUQMAN = [
  [0, 2, 5, "البقرة", "أُو۟لَٰٓئِكَ", "عَلَىٰ هُدًى", "مِّن رَّبِّهِمْ", 2],
  [1, 31, 5, "لقمان", "أُو۟لَٰٓئِكَ", "عَلَىٰ هُدًى", "مِّن رَّبِّهِمْ", 411],
] as const;

describe("pure hifz helpers: reveal state, QUL import, page units and bundled data", () => {
  it("keeps reveals on same-page jumps, prunes on page change, and formats speed labels", () => {
    let reveals = setVerseReveal(NO_VERSE_REVEALS, 2, 255, 42, true);
    reveals = setVerseReveal(reveals, 2, 256, 42, true);
    reveals = setVerseReveal(reveals, 2, 257, 43, true);
    const pageOnly = setVerseReveal(reveals, 2, 257, 43, false);
    expect(keepPageReveals(pageOnly, 42)).toBe(pageOnly);
    expect([...pageOnly.keys()]).toEqual(["2:255", "2:256"]);
    expect([...keepPageReveals(reveals, 43).keys()]).toEqual(["2:257"]);

    const one = setVerseReveal(NO_VERSE_REVEALS, 1, 1, 1, true);
    expect(setVerseReveal(one, 1, 1, 1, true)).toBe(one);
    expect(setVerseReveal(one, 1, 1, 1, false).size).toBe(0);
    expect(keepPageReveals(NO_VERSE_REVEALS, 5)).toBe(NO_VERSE_REVEALS);

    expect(formatSecondsPerWord(500, false, "{{seconds}}s")).toBe("0.5s");
    expect(formatSecondsPerWord(5000, false, "{{seconds}}s")).toBe("5s");
    expect(formatSecondsPerWord(1250, false, "{{seconds}}s")).toBe("1.25s");
    expect(formatSecondsPerWord(500, true, "{{seconds}} ث")).toBe("٠٫٥ ث");
  });

  it("imports QUL similar phrases, recomputes counts, deduplicates and reports issues (MUT-08 to MUT-11)", () => {
    const fixture = {
      "7": {
        surahs: 2,
        ayahs: 9,
        count: 99,
        source: { key: "2:5", from: 1, to: 4 },
        ayah: { "2:5": [[1, 4]], "31:5": [[1, 4], [1, 4]], "3:200": [[2, 50]] },
      },
      "9": {
        source: { key: "1:1", from: 1, to: 3 },
        ayah: { "1:2": [[1, 3]], "9:999": [[1, 2]], "1:3": [[3, 1]] },
      },
    };
    const words: Record<string, number> = { "2:5": 12, "31:5": 10, "3:200": 15, "1:1": 4, "1:2": 4, "1:3": 2 };
    const result = importQulPhrases(fixture, (key) => words[key] ?? null);
    expect(result.phrases.find((p) => p.id === 7)).toMatchObject({ ayahs: 2, count: 2, lengthWords: 4 });
    expect(result.occurrences.filter((r) => r.phraseId === 7 && r.surah === 31)).toEqual([
      { phraseId: 7, surah: 31, ayah: 5, wordFrom: 1, wordTo: 4 },
    ]);
    expect(result.occurrences.filter((r) => r.phraseId === 9).map((r) => `${r.surah}:${r.ayah}`)).toEqual(["1:1", "1:2"]);
    expect(result.issues).toEqual([
      { phraseId: 7, key: "3:200", reason: "out_of_range" },
      { phraseId: 9, key: "1:3", reason: "reversed" },
      { phraseId: 9, key: "9:999", reason: "unknown_ayah" },
    ]);
    expect(() => importQulPhrases({ x: {} }, () => 1)).toThrow();
  });

  it("round-trips page units, maps juz, extracts first letters and falls back on unmatched glyphs (UNIT-03)", () => {
    expect(parsePageUnit(pageCardId(582))).toEqual({ kind: "page", page: 582 });
    expect(parsePageUnit(halfCardId(1, "b"))).toEqual({ kind: "half", page: 1, half: "b" });
    expect(parsePageUnit(chunkCardId(10, 1, 5))).toEqual({ kind: "chunk", page: 10, fromLine: 1, toLine: 5 });
    for (const bad of ["page:madani15:605", "page:indopak:5", "chunk:madani15:10:5-1", "2:255"]) {
      expect(parsePageUnit(bad)).toBeNull();
    }

    expect([pagesOfJuz(1).length, pagesOfJuz(30).length, pagesOfJuz(15).length]).toEqual([21, 23, 20]);
    const all = Array.from({ length: 30 }, (_, i) => pagesOfJuz(i + 1)).flat();
    expect(all).toEqual(Array.from({ length: PAGE_COUNT }, (_, i) => i + 1));
    expect(all.every((page) => pagesOfJuz(juzOfPage(page)).includes(page))).toBe(true);

    expect(firstLetterOf("ٱللَّهِ")).toBe("ٱ");
    expect(firstLetterOf("إِنَّ")).toBe("إِ");
    expect(firstLetterOf("ٱلْكِتَٰبَ")).toBe("ٱ");
    expect(firstLetterOf("بِسْمِ")).toBe("بِ");

    const fallback = buildRecitationPage(
      9,
      [{ surah: 1, ayah: 1, text_qcf2: "a b c", text_uthmani: "بِسْمِ" }],
      [
        { line_number: 1, line_type: "ayah", is_centered: 0, surah_number: null, first_word_id: 1, last_word_id: 2 },
        { line_number: 2, line_type: "ayah", is_centered: 1, surah_number: null, first_word_id: 3, last_word_id: 3 },
      ],
      { "1": "a", "2": "z" },
    );
    expect(fallback.lines.map((l) => l.tokens.map((t) => t.glyph))).toEqual([["a", "b"], ["c"]]);
    expect(fallback.lines[0].tokens.every((t) => t.text === undefined && t.firstLetter === null)).toBe(true);
    expect(fallback.lines[1].centered).toBe(true);
  });

  it("lays out all 604 bundled Quran pages in order with aligned words and unaligned markers", async () => {
    const sql = new DatabaseSync(path.join(ROOT, "assets/data/quran.db"), { readOnly: true });
    const stmtCache = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
    const stmt = (q: string) => {
      let s = stmtCache.get(q);
      if (!s) {
        s = sql.prepare(q);
        stmtCache.set(q, s);
      }
      return s;
    };
    const db = {
      getAllAsync: async (q: string, p: unknown[] = []) => stmt(q).all(...(p as never[])),
      getFirstAsync: async (q: string, p: unknown[] = []) => stmt(q).get(...(p as never[])) ?? null,
    } as unknown as DatabaseExecutor;
    try {
      const expectedByPage = new Map<number, string[]>();
      for (const row of sql
        .prepare("SELECT v2_page, text_qcf2 FROM quran_text ORDER BY v2_page, surah, ayah")
        .all() as { v2_page: number; text_qcf2: string }[]) {
        let list = expectedByPage.get(row.v2_page);
        if (!list) {
          list = [];
          expectedByPage.set(row.v2_page, list);
        }
        for (const glyph of row.text_qcf2.split(" ")) if (glyph) list.push(glyph);
      }

      const failures: string[] = [];
      for (let page = 1; page <= PAGE_COUNT; page += 1) {
        const built = await loadRecitationPage(db, page, pageWords[page - 1]);
        const expected = expectedByPage.get(page) ?? [];
        const glyphs = built.lines.flatMap((l) => l.tokens.map((t) => t.glyph));
        if (glyphs.length !== expected.length || !glyphs.every((g, i) => g === expected[i])) {
          failures.push(`page ${page}: glyph mismatch (${glyphs.length} vs ${expected.length})`);
        }
        const ayahLines = built.lines.filter((l) => l.kind === "ayah");
        if (ayahLines.length > 15) failures.push(`page ${page}: >15 ayah lines (${ayahLines.length})`);
        if (new Set(ayahLines.map((l) => l.lineNumber)).size !== ayahLines.length) {
          failures.push(`page ${page}: duplicate line numbers`);
        }
        if (!ayahLines.every((l) => l.tokens.length > 0)) failures.push(`page ${page}: empty ayah line`);
      }
      expect(failures).toEqual([]);

      const page3 = await loadRecitationPage(db, 3, pageWords[2]);
      expect(page3.lines[0].tokens[0]).toMatchObject({ surah: 2, ayah: 6, wordPos: 1, isMarker: false, text: "إِنَّ", firstLetter: "إِ" });
      const marker = page3.lines.flatMap((l) => l.tokens).find((t) => t.isMarker)!;
      expect(marker).toMatchObject({ wordPos: null, firstLetter: null });
      expect(marker.text).toBeUndefined();
    } finally {
      sql.close();
    }
  });

  it("picks interleave prompts, places them, and chooses drift siblings (MUT-03, MUT-04)", () => {
    const none = { groups: new Set<string>(), pairs: new Set<string>() };
    const g1 = makeGroup("g1", makeRef(2, 5, 2), [makeRef(31, 5, 411)]);
    const g2 = makeGroup("g2", makeRef(2, 6, 2), [makeRef(7, 52, 157), makeRef(31, 6, 411)]);
    expect(pickInterleavePair([g1, g2], none, 0)).toMatchObject({ groupId: "g1", sibling: { surah: 31, ayah: 5 } });
    expect(pickInterleavePair([g1, g2], { groups: new Set(["g1"]), pairs: new Set() }, 0)?.groupId).toBe("g2");
    const asked = { groups: new Set(["g1"]), pairs: new Set([pairKey({ surah: 7, ayah: 52 }, { surah: 2, ayah: 6 })]) };
    expect(pickInterleavePair([g1, g2], asked, 0)?.sibling).toMatchObject({ surah: 31, ayah: 6 });

    const sameAndOther = makeGroup("g", makeRef(8, 75, 186), [makeRef(8, 74, 186), makeRef(9, 115, 205)]);
    expect(pickInterleavePair([sameAndOther], none, 0)?.sibling).toMatchObject({ surah: 9, ayah: 115 });
    expect(pickInterleavePair([makeGroup("g", makeRef(8, 75, 186), [makeRef(8, 74, 186)])], none, 0)?.sibling).toMatchObject({
      surah: 8,
      ayah: 74,
    });

    expect(pickInterleavePair([g1], none, INTERLEAVE_PROMPTS_PER_SESSION - 1)).not.toBeNull();
    expect(pickInterleavePair([g1], none, INTERLEAVE_PROMPTS_PER_SESSION)).toBeNull();

    const isPage = (item: string) => item.startsWith("page");
    expect(INTERLEAVE_AFTER_PAGES).toBe(2);
    expect(interleaveIndex(["page2", "page3", "drill", "page4", "page5"], 0, isPage)).toBe(4);
    expect(interleaveIndex(["page2", "page3", "drill"], 0, isPage)).toBe(3);
    expect(interleaveIndex(["page2"], 0, isPage)).toBe(1);

    const self = makeRef(2, 5, 2);
    const groups = [makeGroup("a", self, [makeRef(31, 5, 411), makeRef(7, 52, 157)]), makeGroup("b", self, [makeRef(10, 57, 215)])];
    const memorized = new Set([411, 157, 215]);
    expect(pickDriftSibling(groups, memorized, new Map([[411, 4], [157, 30], [215, 12]]))).toMatchObject({ surah: 7, ayah: 52 });
    expect(pickDriftSibling(groups, memorized, new Map())).toMatchObject({ surah: 31, ayah: 5 });
    expect(pickDriftSibling(groups, new Set([215]), new Map([[411, 99]]))).toMatchObject({ surah: 10, ayah: 57 });
    expect(
      pickDriftSibling([makeGroup("a", self, [makeRef(31, 5, 411)]), makeGroup("b", self, [makeRef(31, 5, 411)])], new Set(), new Map()),
    ).toMatchObject({ surah: 31 });
    expect(pickDriftSibling([makeGroup("a", self, [makeRef(31, 5, 411), makeRef(7, 52, 157)])], new Set(), new Map())).toBeNull();
  });
});

describe("SQLite deck isolation, memorized ayahs and surah progress", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
  });
  afterEach(async () => {
    await store.close();
  });

  const addCard = (id: string, deck_id: string, overrides: Record<string, string | number | null> = {}) =>
    insertRow(store.sql, "study_cards", makeStudyCardRow(id, { deck_id, reps: 0, last_review: null, ...overrides }));

  it("excludes hifz pages and chunks from flashcard next review date (SBQ-03)", async () => {
    addCard("chunk:madani15:5:1-4", "hifz-sabaq", { due: "2026-01-01T00:00:00.000Z", reps: 1 });
    addCard("page:madani15:5", "hifz-pages", { due: "2026-01-02T00:00:00.000Z", reps: 1 });
    addCard("word:2:255:3", "meanings", { due: "2026-02-01T00:00:00.000Z", reps: 1 });
    await expect(getNextEligibleReviewDate(store.db)).resolves.toBe("2026-02-01T00:00:00.000Z");
  });

  it("counts ayah cards by surah and omits hifz/non-surah ids in local surah progress", async () => {
    store.sql.exec("INSERT INTO surahs VALUES (78, 'النبإ', 'An-Naba', 40, 'Meccan'), (80, 'عبس', 'Abasa', 42, 'Meccan')");
    for (const [id, deck, reps] of [
      ["78:1", "default-ayah", 2],
      ["78:2", "default-ayah", 0],
      ["80:24", "default-ayah", 1],
      ["page:madani15:582", "hifz-pages", 3],
      ["half:madani15:582:a", "hifz-pages", 1],
      ["seam:madani15:582", "hifz-pages", 0],
      ["chunk:madani15:581:1-7", "hifz-sabaq", 1],
      ["cloze:78:3:4", "hifz-pages", 0],
      ["0:1", "default-ayah", 0],
      ["115:1", "default-ayah", 0],
      ["7a:1", "default-ayah", 0],
    ] as const) {
      addCard(id, deck, { reps });
    }
    const rows = await getLocalSurahProgress(store.db);
    expect(rows.map(({ surah, totalCards, memorized }) => ({ surah, totalCards, memorized }))).toEqual([
      { surah: 78, totalCards: 2, memorized: 1 },
      { surah: 80, totalCards: 1, memorized: 1 },
    ]);
    expect(rows.every((r) => r.surah >= 1 && r.surah <= 114)).toBe(true);
  });

  it("reads memorized ayahs from pages, reviewed retention cards and declared portions", async () => {
    addCard("2:5", SMART_DECK_IDS.retention, { deleted_at: STAMP });
    addCard("2:6:1", SMART_DECK_IDS.retention);
    addCard("3:7bad", SMART_DECK_IDS.retention);
    addCard("word:4:8:1", "meanings");
    addCard("mutashabihat:fixture:0", SMART_DECK_IDS.mutashabihat);
    addCard(pageCardId(602), HIFZ_PAGES_DECK_ID, { suspended_at: STAMP });
    addCard("2:11", SMART_DECK_IDS.retention);
    expect(await readMemorizedAyahs(store.db)).toEqual(new Set());

    store.sql.exec(`DELETE FROM study_cards;
      INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES
        (105, 1, '', '', 601), (106, 1, '', '', 602), (107, 1, '', '', 602), (108, 1, '', '', 602)`);
    addCard(pageCardId(602), HIFZ_PAGES_DECK_ID);
    addCard("2:10", SMART_DECK_IDS.retention, { suspended_at: STAMP, reps: 1 });
    addCard("3:1", SMART_DECK_IDS.retention, { reps: 1 });
    expect(await readMemorizedAyahs(store.db)).toEqual(new Set(["2:10", "3:1", "106:1", "107:1", "108:1"]));

    store.sql.exec(`DELETE FROM study_cards; DELETE FROM quran_text;
      INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES
        (2, 141, '', '', 21), (2, 142, '', '', 22), (3, 1, '', '', 50);
      INSERT INTO juz_map (juz, surah, ayah_start, ayah_end) VALUES (1, 2, 1, 141)`);
    await recordMemorizedPortion(store.db, [3], [1]);
    await recordMemorizedPortion(store.db, [], []);
    expect(await readMemorizedAyahs(store.db)).toEqual(new Set(["2:141", "3:1"]));
  });

  it.each(["declared", "pages", "badge"])("recognizes the whole Quran (%s)", async (source) => {
    if (source === "declared") putSetting(store.sql, DECLARED_WHOLE_QURAN_KEY, "true", STAMP);
    else if (source === "pages") for (let p = 1; p <= PAGE_COUNT; p += 1) addCard(pageCardId(p), HIFZ_PAGES_DECK_ID);
    else store.sql.prepare("INSERT INTO achievement_unlocks (achievement_id, unlocked_at) VALUES ('quran_complete', ?)").run(STAMP);
    expect(await readMemorizedAyahs(store.db)).toBeNull();
  });
});

describe("similar verses, interleave candidates and drift drills (MUT-01, MUT-03, MUT-04, SCH-07)", () => {
  const plan = { ...DEFAULT_HIFZ_PLAN, cycleDays: 30 };
  let store: OutboxDatabase;

  const driftAttempt = (ayah = 5): Attempt => ({
    ...emptyAttempt(4),
    marks: new Map([["drift", { token: makeToken(ayah, 3), type: "mutashabih_drift" as const }]]),
  });

  async function gradeDrift(now: Date, attempt = driftAttempt()) {
    const page = (await loadPageCards(store.db, { today: TODAY, plan })).find((c) => c.page === 2)!;
    return savePageGrade(store.db, {
      card: page.row,
      history: page.history,
      plan,
      attempt,
      rating: Rating.Again,
      firstToken: makeToken(5, 1),
      session: startReviewSession("wird", { now: new Date(now.getTime() - 60_000) }),
      durationMs: 60_000,
      now,
    });
  }

  async function sessionAt(at: Date, kind: "wird" | "mistakes" | "sabaq" = "wird") {
    await store.db.withTransactionAsync(async (tx) => {
      await recordSessionProgress(tx, startReviewSession(kind, { now: at }), { cards: 1 }, at);
    });
  }

  const count = (sql: string) => Number(store.sql.prepare(sql).get()?.count);
  const siblingRefs = () => store.sql.prepare("SELECT sibling_ref FROM recitation_errors WHERE type = 'mutashabih_drift'").all();

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    seedSimilarGroup(store.sql, BAQARAH_LUQMAN);
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  it("finds siblings, strips stray full stops, brings pair cards forward and loads interleave candidates", async () => {
    store.sql.prepare("UPDATE mutashabihat_refs SET post_text = ? WHERE surah = 31 AND ayah = 5").run("مِّن رَّبِّهِمْ.");
    const groups2 = await similarGroupsForAyahs(store.db, [{ surah: 2, ayah: 5 }]);
    expect(groups2[0].siblings[0].post).toBe("مِّن رَّبِّهِمْ");
    expect(pickDriftSibling(groups2, new Set(), new Map())).toMatchObject({ surah: 31, ayah: 5 });

    const groups31 = await similarGroupsForAyahs(store.db, [{ surah: 31, ayah: 5 }]);
    expect(groups31).toHaveLength(1);
    expect(groups31[0].self).toMatchObject({ surah: 31, ayah: 5, similar: "عَلَىٰ هُدًى", page: 411 });
    expect(groups31[0].siblings.map((s) => [s.surah, s.ayah])).toEqual([[2, 5]]);
    expect(withMemorizedSiblings(groups31, new Set([2]))).toHaveLength(1);
    expect(withMemorizedSiblings(groups31, new Set([100]))).toHaveLength(0);
    expect(await similarGroupsForAyahs(store.db, [{ surah: 1, ayah: 1 }])).toEqual([]);

    const card = await setStudyCardMarked(store.db, "default-mutashabihat", "mutashabihat:g1:1", false);
    store.sql.prepare("UPDATE study_cards SET due = ? WHERE id = ?").run("2027-01-01T00:00:00.000Z", card.id);
    const now = atLocalTime(TODAY, 600);
    const queued = count("SELECT COUNT(*) AS count FROM sync_queue");
    await store.db.withTransactionAsync(async (tx) => {
      expect(await bringSimilarCardsForward(tx, { surah: 2, ayah: 5, now })).toBe(1);
    });
    expect(new Date(String(store.sql.prepare("SELECT due FROM study_cards WHERE id = ?").get(card.id)?.due)).getTime()).toBe(
      now.getTime() + 86_400_000,
    );
    expect(count("SELECT COUNT(*) AS count FROM sync_queue")).toBe(queued + 1);

    // Interleave candidates filter to memorized siblings and deduplicate pages.
    store.sql
      .prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, pre_text, similar_text, post_text) VALUES ('g1', 2, 7, 52, 'x', 'a', 'b', 'c')")
      .run();
    store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (7, 52, 'x', 'x', 'x', 157)").run();
    const onPage2 = await similarGroupsOnPages(store.db, [2, 2, 3]);
    expect(onPage2.map((e) => [e.self.surah, e.self.ayah])).toEqual([[2, 5]]);
    expect(onPage2[0].siblings).toHaveLength(2);
    expect(await loadInterleaveCandidates(store.db, [2])).toEqual(new Map());
    await declareMemorizedPages(store.db, { pages: [2, 411], cycleDays: 30 });
    const candidates = await loadInterleaveCandidates(store.db, [2, 3]);
    expect([...candidates.keys()]).toEqual([2]);
    expect(candidates.get(2)?.[0].siblings.map((s) => s.page)).toEqual([411]);
    expect(await loadInterleaveCandidates(store.db, [])).toEqual(new Map());
  });

  it("logs drift sibling, drills sibling page next session and pair for three sessions", async () => {
    await declareMemorizedPages(store.db, { pages: [2, 411], cycleDays: 30, now: atLocalTime(addDays(TODAY, -1), 600) });
    const card = await setStudyCardMarked(store.db, "default-mutashabihat", "mutashabihat:g1:1", false);
    store.sql.prepare("UPDATE study_cards SET due = ? WHERE id = ?").run("2027-01-01T00:00:00.000Z", card.id);
    const now = atLocalTime(TODAY, 600);
    await gradeDrift(now);

    expect(siblingRefs()).toEqual([{ sibling_ref: "31:5" }]);
    const due = String(store.sql.prepare("SELECT due FROM study_cards WHERE id = ?").get(card.id)?.due);
    expect(new Date(due).getTime()).toBeLessThanOrEqual(now.getTime() + 86_400_000);
    expect(await readMistakeInbox(store.db, TODAY)).toMatchObject([{ surah: 2, ayah: 5, type: "mutashabih_drift", siblingRef: "31:5" }]);

    const first = await loadDriftDrills(store.db, TODAY);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ siblingPage: 411, sessionsSince: 0 });
    expect(first[0].pair.self).toMatchObject({ surah: 2, ayah: 5, page: 2 });
    expect(first[0].pair.sibling).toMatchObject({ surah: 31, ayah: 5, page: 411, similar: "عَلَىٰ هُدًى" });

    // sabaq consumes no follow-up; wird/mistakes consume 3 follow-ups.
    await sessionAt(new Date(now.getTime() + 30 * 60_000), "sabaq");
    expect(await loadDriftDrills(store.db, TODAY)).toMatchObject([{ siblingPage: 411, sessionsSince: 0 }]);
    for (let session = 1; session <= DRIFT_FOLLOW_UP_SESSIONS; session += 1) {
      await sessionAt(new Date(now.getTime() + session * 3_600_000), session === 2 ? "mistakes" : "wird");
      const drills = await loadDriftDrills(store.db, TODAY);
      if (session < DRIFT_FOLLOW_UP_SESSIONS) expect(drills).toMatchObject([{ siblingPage: null, sessionsSince: session }]);
      else expect(drills).toEqual([]);
    }
    expect(await readMistakeInbox(store.db, TODAY)).toHaveLength(1);
  });

  it("keeps today's list count when an outside sibling page is reviewed", async () => {
    await declareMemorizedPages(store.db, { pages: [2, 411], cycleDays: 30, now: atLocalTime(addDays(TODAY, -1), 600) });
    await writeHifzPlan(store.db, plan);
    const now = atLocalTime(TODAY, 600);
    putSetting(store.sql, "device_hifz_today_plan", JSON.stringify({ date: TODAY, ids: ["page:madani15:2"], newLines: 0, unit: "page" }), now.toISOString());
    const sibling = (await loadPageCards(store.db, { today: TODAY, plan })).find((c) => c.page === 411)!;
    await savePageGrade(store.db, {
      card: sibling.row,
      history: sibling.history,
      plan,
      attempt: emptyAttempt(4),
      rating: Rating.Good,
      firstToken: makeToken(5, 1),
      session: startReviewSession("mistakes", { now }),
      durationMs: 60_000,
      now,
    });
    const wird = (await loadTodayWird(store.db, new Date(now.getTime() + 60_000)))!;
    expect(wird.done).toEqual([]);
    expect(wird.total).toBe(1);
    expect(wird.todo.map((p) => p.page)).toEqual([2]);
  });

  it("orders drifts by instant across offsets, drops dismissed or groupless drifts, and rolls back atomically", async () => {
    await declareMemorizedPages(store.db, { pages: [2, 411], cycleDays: 30, now: atLocalTime(addDays(TODAY, -1), 600) });
    await gradeDrift(new Date("2026-11-13T08:00:00.000Z"));
    await sessionAt(new Date("2026-11-13T08:10:00.000Z"));
    await gradeDrift(new Date("2026-11-13T08:30:00.000Z"));
    const ids = store.sql.prepare("SELECT id FROM recitation_errors WHERE type = 'mutashabih_drift' ORDER BY created_at").all() as { id: string }[];
    expect(ids).toHaveLength(2);
    store.sql.prepare("UPDATE recitation_errors SET created_at = ? WHERE id = ?").run("2026-11-13T10:00:00.000+02:00", ids[0].id);
    expect(await loadDriftDrills(store.db, TODAY)).toMatchObject([{ errorId: ids[1].id, sessionsSince: 0, siblingPage: 411 }]);

    // Dismissing all drifts drops follow-ups.
    store.sql.prepare("UPDATE recitation_errors SET deleted_at = ? WHERE type = 'mutashabih_drift'").run(new Date().toISOString());
    expect(await loadDriftDrills(store.db, TODAY)).toEqual([]);

    // Groupless ayah 2:6 leaves sibling_ref null and no drills.
    store.sql.prepare("DELETE FROM recitation_errors").run();
    store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (2, 6, 'x', 'x', 'x', 2)").run();
    await gradeDrift(atLocalTime(TODAY, 600), driftAttempt(6));
    expect(siblingRefs()).toEqual([{ sibling_ref: null }]);
    expect(await loadDriftDrills(store.db, TODAY)).toEqual([]);
  });

  it("commits the drift sibling atomically with the grade, rolling back on outbox failure", async () => {
    await declareMemorizedPages(store.db, { pages: [2, 411], cycleDays: 30, now: atLocalTime(addDays(TODAY, -1), 600) });
    const now = atLocalTime(TODAY, 600);
    const probe = await openOutboxDatabase();
    try {
      seedSimilarGroup(probe.sql, BAQARAH_LUQMAN);
      await declareMemorizedPages(probe.db, { pages: [2, 411], cycleDays: 30, now: atLocalTime(addDays(TODAY, -1), 600) });
      probe.failQueueInsert(Number.MAX_SAFE_INTEGER);
      const page = (await loadPageCards(probe.db, { today: TODAY, plan })).find((c) => c.page === 2)!;
      await savePageGrade(probe.db, {
        card: page.row,
        history: page.history,
        plan,
        attempt: driftAttempt(),
        rating: Rating.Again,
        firstToken: makeToken(5, 1),
        session: startReviewSession("wird", { now: new Date(now.getTime() - 60_000) }),
        durationMs: 60_000,
        now,
      });
      const uploads = probe.queueInsertAttempts();
      const logsBefore = count("SELECT COUNT(*) AS count FROM study_log");
      store.failQueueInsert(uploads);
      await expect(gradeDrift(now)).rejects.toThrow("Synthetic sync_queue write failure");
      expect(count("SELECT COUNT(*) AS count FROM recitation_errors")).toBe(0);
      expect(count("SELECT COUNT(*) AS count FROM study_log")).toBe(logsBefore);
      expect(await loadDriftDrills(store.db, TODAY)).toEqual([]);
      await gradeDrift(now);
      expect(siblingRefs()).toEqual([{ sibling_ref: "31:5" }]);
    } finally {
      await probe.close();
    }
  });

  it("computes retrievabilityFromFields bit-for-bit identically to ts-fsrs get_retrievability", () => {
    const scheduler = fsrs();
    const now = new Date("2026-11-12T08:00:00.000Z");
    const samples = [
      { state: State.New, stability: 0, daysAgo: 0 },
      { state: State.Learning, stability: 2.34567891, daysAgo: 1 },
      { state: State.Review, stability: 14.5, daysAgo: 10 },
      { state: State.Review, stability: 42.123456789, daysAgo: 30 },
      { state: State.Relearning, stability: 5.25, daysAgo: 0 },
      { state: State.Review, stability: 100.0, daysAgo: 365 },
    ];
    for (const s of samples) {
      const lastReview = new Date(now.getTime() - s.daysAgo * 86_400_000);
      const expected = scheduler.get_retrievability(
        {
          due: now,
          stability: s.stability,
          difficulty: 5,
          elapsed_days: s.daysAgo,
          scheduled_days: 10,
          learning_steps: 0,
          reps: s.state === State.New ? 0 : 3,
          lapses: 0,
          state: s.state,
          last_review: lastReview,
        },
        now,
        false,
      );
      expect(retrievabilityFromFields(s.state, s.stability, lastReview.getTime(), now.getTime())).toBe(expected);
    }
    expect(retrievabilityFromFields(State.Review, 10, Number.NaN, now.getTime())).toBeNull();
  });
});
