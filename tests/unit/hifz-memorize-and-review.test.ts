import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import { DEFAULT_REVIEW_SAVE_CONTEXT, persistReviewTransition } from "@/lib/fsrs/persist-review";
import { getDeckTodayStats, loadReviewQueue, readDeckReviewSettings, REVIEW_DECK_IDS, setStudyCardMarked } from "@/lib/fsrs/queries";
import { startReviewSession } from "@/lib/fsrs/review-sessions";
import { calculateReviewTransition, REVIEW_LEARN_AHEAD_MS } from "@/lib/fsrs/review-transition";
import { Rating, State, type Grade } from "@/lib/fsrs/scheduler";
import { getSmartDeckCandidateCardIds, readSmartDeckFilter, SMART_DECK_IDS, writeAllDecksFilter } from "@/lib/fsrs/smart-decks";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { readHabitDayRow } from "@/lib/habit/queries";
import { parseHabitSettings } from "@/lib/habit/settings";
import {
  countMistakeInbox,
  dismissInboxItem,
  readMistakeInbox,
  readWeakSpots,
  recordDrillResult,
  type RecitationErrorInput,
} from "@/lib/hifz/errors";
import { proposeRating } from "@/lib/hifz/grading";
import {
  addCoveredMemorizedPages,
  completeMemorizeChunk,
  countSecondLooks,
  loadSecondLooks,
  newPageOrder,
  nextMemorizeTarget,
  saveMemorizeCleanRun,
  saveSecondLook,
  type MemorizeTarget,
} from "@/lib/hifz/memorize";
import { loadRecitationPage, type PageLine, type PageToken, type RecitationPage } from "@/lib/hifz/page-data";
import * as pagesMod from "@/lib/hifz/pages";
import { declareMemorizedPages, derivePageTiers, loadPageCard, loadPageCards, loadTodayWird, type TodayWird } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import * as remediationMod from "@/lib/hifz/remediation";
import {
  countDueRemediation,
  errorHalf,
  halfLineNumbers,
  loadDueRemediation,
  nextRemediationAt,
  remediateHalf,
} from "@/lib/hifz/remediation";
import {
  attemptErrors,
  attemptEvents,
  combineHalves,
  emptyAttempt,
  endOfLineAt,
  LONG_TERM_CYCLE_START_KEY,
  nextHiddenWord,
  proposedHalvesRating,
  proposedRating,
  recordReviewPace,
  savePageGrade,
  saveRemediationGrade,
  type Attempt,
  type AttemptMark,
} from "@/lib/hifz/review";
import { loadReviewLeft } from "@/lib/hifz/review-left";
import * as unitSwitch from "@/lib/hifz/unit-switch";
import { filterCoveringSpans, switchToPageReview, UNIT_SWITCH_SUSPENDED_AT } from "@/lib/hifz/unit-switch";
import { chunkCardId, PAGE_COUNT, pageCardId, parsePageUnit } from "@/lib/hifz/units";
import { clozeCardId, createWeakSpotCards, parseClozeCardId } from "@/lib/hifz/weak-spots";
import * as dailyQueueMod from "@/lib/study/daily-queue";
import type { AppDatabase } from "@/lib/database/types";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const TODAY = "2026-11-13";
const MINUTE = 60_000;
const pageWords = () => null;
const makeToken = (ayah: number, wordPos: number | null, isMarker = false): PageToken => ({
  glyph: `g${ayah}-${wordPos ?? "m"}`,
  surah: 2,
  ayah,
  wordPos,
  isMarker,
  firstLetter: isMarker ? null : "ب",
});

describe("pure memorize, review, grading and remediation helpers", () => {
  it("orders new pages for standard and Ottoman methods (3.3)", () => {
    for (const plan of [
      { method: "standard" as const, direction: "juz_amma_first" as const },
      { method: "standard" as const, direction: "from_fatiha" as const },
      { method: "ottoman" as const, direction: "juz_amma_first" as const },
    ]) {
      const order = newPageOrder(plan);
      expect(order).toHaveLength(PAGE_COUNT);
      expect(new Set(order).size).toBe(PAGE_COUNT);
    }
    const juzFirst = newPageOrder({ method: "standard", direction: "juz_amma_first" });
    expect([juzFirst[0], juzFirst[1], juzFirst[22], juzFirst[23], juzFirst[42], juzFirst[43]]).toEqual([604, 603, 582, 581, 562, 1]);
    const ottoman = newPageOrder({ method: "ottoman", direction: "juz_amma_first" });
    expect([...ottoman.slice(0, 3), ottoman[29], ottoman[30]]).toEqual([21, 41, 61, 604, 20]);
  });

  it("expands or preserves ayah deck scope for memorized spans (UNIT-02)", () => {
    const span = (surah: number, first: number, last: number, count: number) => ({ surah, first, last, count });
    const filter = { type: "surah" as const, surahs: [2], ranges: [{ surah: 2, ayahStart: 6, ayahEnd: 16 }] };
    expect(filterCoveringSpans(filter, [span(1, 1, 7, 7), span(78, 31, 40, 40)])).toEqual({
      type: "surah",
      surahs: [1, 2, 78],
      ranges: [{ surah: 2, ayahStart: 6, ayahEnd: 16 }, { surah: 78, ayahStart: 31, ayahEnd: 40 }],
    });
    expect(filterCoveringSpans(filter, [span(2, 1, 5, 286)])).toEqual({
      type: "surah",
      surahs: [2],
      ranges: [{ surah: 2, ayahStart: 1, ayahEnd: 16 }],
    });
    expect(
      filterCoveringSpans({ type: "surah", surahs: [78], ranges: [{ surah: 78, ayahStart: 31, ayahEnd: 40 }] }, [span(78, 1, 30, 40)]),
    ).toEqual({ type: "surah", surahs: [78] });
    expect(filterCoveringSpans({ type: "surah", surahs: [1] }, [span(1, 1, 7, 7)])).toBeNull();
    expect(filterCoveringSpans({ type: "surah", surahs: [2], ranges: [{ surah: 2, ayahStart: 1, ayahEnd: 16 }] }, [span(2, 6, 16, 286)])).toBeNull();
    expect(filterCoveringSpans({ type: "all" }, [span(1, 1, 7, 7)])).toBeNull();
    expect(filterCoveringSpans({ type: "juz", juzNumbers: [30] }, [span(1, 1, 7, 7)])).toBeNull();
  });

  it("computes recitation peeks, line ends, proposed ratings and error logs (GRD-01 to GRD-03)", () => {
    const lines: PageLine[] = [
      { lineNumber: 1, kind: "ayah", centered: false, surahNumber: null, tokens: [makeToken(1, 1), makeToken(1, 2), makeToken(1, null, true)] },
      { lineNumber: 2, kind: "ayah", centered: false, surahNumber: null, tokens: [makeToken(2, 1), makeToken(2, 2), makeToken(2, 3)] },
    ];
    const tokens = lines.flatMap((l) => l.tokens);
    expect(nextHiddenWord(tokens, 2)).toBe(3);
    expect(nextHiddenWord(tokens, 6)).toBe(-1);
    expect(endOfLineAt(lines, 0)).toBe(3);
    expect(endOfLineAt(lines, 4)).toBe(6);

    expect(proposedRating(emptyAttempt(4))).toBe(Rating.Good);
    expect(proposedRating({ ...emptyAttempt(4), peeked: [tokens[0]] })).toBe(Rating.Hard);
    expect(proposedRating({ ...emptyAttempt(4), shown: [tokens[0]] })).toBe(Rating.Again);
    expect([proposedRating(emptyAttempt(2)), proposedRating(emptyAttempt(1)), proposedRating(emptyAttempt(0))]).toEqual([Rating.Good, Rating.Hard, 0]);

    const marks = new Map<string, AttemptMark>([
      ["a", { token: tokens[0], type: "wrong_word" }],
      ["b", { token: tokens[1], type: "tajweed" }],
    ]);
    const attempt: Attempt = { ...emptyAttempt(4), marks };
    expect(attemptEvents(attempt)).toMatchObject({ uncorrectedJali: 1, skippedAyah: false });
    expect(proposedRating(attempt)).toBe(Rating.Hard);
    expect(proposedRating({ ...attempt, marks: new Map([...marks, ["c", { token: tokens[3], type: "harakah" }]]) })).toBe(Rating.Again);
    expect(proposedRating({ ...attempt, marks: new Map([["d", { token: tokens[3], type: "mutashabih_drift" as const }]]) })).toBe(Rating.Again);
    expect(proposeRating(attemptEvents({ ...emptyAttempt(4), slips: 2 }), 4, { fluent: true })).toBe(Rating.Good);

    const rich: Attempt = {
      ...emptyAttempt(4),
      peeked: [tokens[0]],
      shown: [tokens[3]],
      slips: 1,
      marks: new Map([["x", { token: tokens[4], type: "harakah" as const }]]),
    };
    expect(attemptErrors(rich, tokens[0])).toEqual([
      { type: "skip_word", corrected: "tanbih", surah: 2, ayah: 1, word: 1 },
      { type: "skip_word", corrected: "fath", surah: 2, ayah: 2, word: 1 },
      { type: "harakah", corrected: "none", surah: 2, ayah: 2, word: 2 },
      { type: "wrong_word", corrected: "self", surah: 2, ayah: null, word: null },
    ]);
  });

  it("splits half pages, detects single-half errors, and parses cloze ids and weak-spot setting (SCH-08, ERR-06)", () => {
    const page: RecitationPage = {
      page: 5,
      lines: Array.from({ length: 15 }, (_, i): PageLine => ({
        lineNumber: i + 1,
        kind: "ayah",
        centered: false,
        surahNumber: null,
        tokens: [makeToken(i + 1, 1), makeToken(i + 1, 2)],
      })),
      ayahs: Array.from({ length: 15 }, (_, i) => ({ surah: 2, ayah: i + 1 })),
    };
    const wordOn = (line: number) => page.lines[line - 1].tokens[0];
    expect([...halfLineNumbers(page, "a")]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...halfLineNumbers(page, "b")]).toEqual([9, 10, 11, 12, 13, 14, 15]);
    expect(errorHalf(page, [])).toBeNull();
    expect(errorHalf(page, [wordOn(2), wordOn(8)])).toBe("a");
    expect(errorHalf(page, [wordOn(9), wordOn(15)])).toBe("b");
    expect(errorHalf(page, [wordOn(8), wordOn(9)])).toBeNull();

    expect(parseClozeCardId("cloze:2:255:4")).toEqual({ surah: 2, ayah: 255, word: 4 });
    expect(parseClozeCardId("cloze:115:1:1")).toBeNull();
    expect(parseClozeCardId("page:madani15:5")).toBeNull();
    expect(parseHabitSettings(new Map()).showWeakSpots).toBe(true);
    expect(parseHabitSettings(new Map([["habit_hide_weak_spots", "true"]])).showWeakSpots).toBe(false);
  });

  it("reports today's review left for page and ayah plans (REMIND-07)", async () => {
    const db = {} as AppDatabase;
    const now = new Date("2026-11-12T09:00:00Z");
    const wird = (unit: "page" | "ayah", todo: number) =>
      ({ plan: { unit }, todo: Array.from({ length: todo }, () => ({})) }) as unknown as TodayWird;
    const loadWirdSpy = jest.spyOn(pagesMod, "loadTodayWird");
    const remSpy = jest.spyOn(remediationMod, "countDueRemediation").mockResolvedValue(0);
    const ayahSpy = jest.spyOn(dailyQueueMod, "countAyahReviewsDue").mockResolvedValue(0);
    try {
      loadWirdSpy.mockResolvedValue(null);
      expect(await loadReviewLeft(db, now)).toEqual({ hasPlan: false, left: false });

      loadWirdSpy.mockResolvedValue(wird("ayah", 0));
      expect(await loadReviewLeft(db, now)).toEqual({ hasPlan: true, left: false });
      ayahSpy.mockResolvedValue(4);
      expect(await loadReviewLeft(db, now)).toEqual({ hasPlan: true, left: true });

      ayahSpy.mockResolvedValue(0);
      loadWirdSpy.mockResolvedValue(wird("page", 0));
      expect((await loadReviewLeft(db, now)).left).toBe(false);
      remSpy.mockResolvedValue(1);
      expect((await loadReviewLeft(db, now)).left).toBe(true);
      remSpy.mockResolvedValue(0);
      ayahSpy.mockResolvedValue(9);
      expect((await loadReviewLeft(db, now)).left).toBe(false);

      loadWirdSpy.mockResolvedValue(wird("page", 2));
      expect(await loadReviewLeft(db, now)).toEqual({ hasPlan: true, left: true });
    } finally {
      jest.restoreAllMocks();
    }
  });
});

describe("memorize chunks, provenance and second looks (SBQ-02, SBQ-03)", () => {
  let store: OutboxDatabase;
  const plan = { ...DEFAULT_HIFZ_PLAN, method: "standard" as const, direction: "from_fatiha" as const };
  const at = (minutes: number, date = TODAY) => atLocalTime(date, minutes);
  const count = (sql: string, ...params: string[]) => (store.sql.prepare(sql).get(...params) as { count: number }).count;
  const logCount = (id: string) => count("SELECT COUNT(*) AS count FROM study_log WHERE card_id = ?", id);
  const cardDue = (id: string) => new Date((store.sql.prepare("SELECT due FROM study_cards WHERE id = ?").get(id) as { due: string }).due);
  const lookPage = (cardId: string) => {
    const unit = parsePageUnit(cardId);
    if (unit?.kind !== "chunk") throw new Error(`Not a chunk: ${cardId}`);
    return loadRecitationPage(store.db, unit.page, null);
  };

  async function learn(target: MemorizeTarget, rating: Grade, checkAt: Date, lessonPlan = plan) {
    const session = startReviewSession("sabaq", { now: new Date(checkAt.getTime() - 10 * MINUTE) });
    const cleanRun = await saveMemorizeCleanRun(store.db, {
      target,
      plan: lessonPlan,
      session,
      durationMs: MINUTE,
      now: new Date(checkAt.getTime() - 5 * MINUTE),
    });
    const check = await completeMemorizeChunk(store.db, { target, plan: lessonPlan, rating, session, durationMs: MINUTE, now: checkAt });
    return { cleanRun, check, session };
  }

  async function passPartialChunk(rating: Grade = Rating.Good) {
    const target = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    const { check } = await learn(target, rating, at(9 * 60));
    return { id: chunkCardId(1, target.fromLine, target.toLine), lookAt: check.secondLookAt!, saved: check };
  }

  const tierOf = async (today = TODAY) => {
    const [all, one, derived] = await Promise.all([
      loadPageCards(store.db, { today, plan }),
      loadPageCard(store.db, pageCardId(1), { today, plan }),
      derivePageTiers(store.db, [pageCardId(1)], { today, plan }),
    ]);
    expect(all.map((c) => c.tier)).toEqual([one?.tier]);
    expect(derived.get(pageCardId(1))).toBe(one?.tier);
    return one;
  };

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    store.sql.exec("INSERT INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (1, 'الفاتحة', 'Al-Fatihah', 7, 'Meccan')");
    store.sql.exec("INSERT INTO page_lines (page_number, line_number, line_type, is_centered, first_word_id, last_word_id, surah_number) VALUES (1, 1, 'surah_name', 1, NULL, NULL, 1)");
    for (let ayah = 1; ayah <= 7; ayah += 1) {
      store.sql
        .prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (1, ?, ?, ?, ?, 1)")
        .run(ayah, `كلمة${ayah} أخرى`, `w${ayah}`, `a${ayah} b${ayah} m${ayah}`);
      const first = (ayah - 1) * 3 + 1;
      store.sql
        .prepare("INSERT INTO page_lines (page_number, line_number, line_type, is_centered, first_word_id, last_word_id, surah_number) VALUES (1, ?, 'ayah', 0, ?, ?, NULL)")
        .run(ayah + 1, first, first + 2);
    }
  });
  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  it("advances chunk by chunk, adds the page at the last clean run, and counts session once", async () => {
    const first = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    expect(first).toMatchObject({ page: 1, fromLine: 2, toLine: 5, completesPage: false });
    expect(first.ayahs.map((a) => a.ayah)).toEqual([1, 2, 3, 4]);

    const firstSave = await learn(first, Rating.Good, at(9 * 60));
    expect([firstSave.cleanRun.pageAdded, firstSave.check.pageAdded]).toEqual([false, false]);
    expect(firstSave.cleanRun.wird.kind).toBe("minimum_met");
    expect(store.sql.prepare("SELECT cards_reviewed FROM review_sessions WHERE id = ?").get(firstSave.session.id)).toEqual({ cards_reviewed: 1 });

    await writeHifzPlan(store.db, { ...plan, newPerDay: 1, dailyBudgetMin: 240 });
    const wird = (await loadTodayWird(store.db, at(9 * 60 + 30)))!;
    expect(wird.memorizeLinesToday).toBe(4);
    expect(wird.memorizeDoneToday).toBe(wird.newLines <= 4 && wird.newLines > 0);

    const second = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    expect(second).toMatchObject({ page: 1, fromLine: 6, toLine: 8, completesPage: true });
    expect(second.linkPages).toHaveLength(1);
    expect(second.linkPages[0].pageData).toBe(second.pageData);
    expect(second.linkPages[0].ayahs).toEqual([{ surah: 1, ayah: 3 }, { surah: 1, ayah: 4 }]);
    const secondSave = await learn(second, Rating.Good, at(600));
    expect([secondSave.cleanRun.pageAdded, secondSave.check.pageAdded]).toEqual([true, false]);
    expect(logCount(chunkCardId(1, 6, 8))).toBe(2);
    expect(count("SELECT COUNT(*) AS count FROM sync_queue WHERE table_name = 'study_cards' AND operation = 'INSERT' AND row_id = ?", pageCardId(1))).toBe(1);

    expect((await loadPageCards(store.db, { today: TODAY, plan })).map((c) => [c.row.id, c.tier])).toEqual([[pageCardId(1), "recent"]]);
    expect(await loadPageCard(store.db, pageCardId(1), { today: TODAY, plan })).toMatchObject({ tier: "recent", history: { declared: false, firstFluentDate: TODAY } });
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords })).toBeNull();
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
  });

  it("defers a page completed today to tomorrow's wird and counts it memorized", async () => {
    await writeHifzPlan(store.db, plan);
    const whole = (await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords }))!;
    expect(whole.completesPage).toBe(true);
    expect((await learn(whole, Rating.Good, at(600))).cleanRun.pageAdded).toBe(true);
    const today = (await loadTodayWird(store.db, at(630)))!;
    expect(today.cards.map((c) => [c.row.id, c.tier])).toEqual([[pageCardId(1), "recent"]]);
    expect(today.memorizedPages).toBe(1);
    expect(today.daily.recent).toEqual([]);
    expect(today.todo).toEqual([]);
    const tomorrow = (await loadTodayWird(store.db, at(9 * 60, addDays(TODAY, 1))))!;
    expect(tomorrow.todo.map((p) => p.cardId)).toEqual([pageCardId(1)]);
  });

  it("sets completed page aside in ayah review, creates ayah cards in scope, and rolls back on failure (UNIT-02)", async () => {
    const ayahPlan = { ...plan, unit: "ayah" as const };
    await writeHifzPlan(store.db, ayahPlan);
    await writeAllDecksFilter(store.db, { type: "surah", surahs: [2] });
    const whole = (await nextMemorizeTarget(store.db, { plan: ayahPlan, wantLines: 10, pageWords }))!;

    jest.spyOn(unitSwitch, "addMemorizedPageToAyahReview").mockRejectedValueOnce(new Error("Synthetic ayah card failure"));
    await expect(saveMemorizeCleanRun(store.db, { target: whole, plan: ayahPlan, session: null, durationMs: MINUTE })).rejects.toThrow("Synthetic ayah card failure");
    expect(await readSmartDeckFilter(store.db, SMART_DECK_IDS.retention)).toEqual({ type: "surah", surahs: [2] });
    expect(count("SELECT COUNT(*) AS count FROM study_cards")).toBe(0);

    // Existing ayah card 1:7 keeps its schedule.
    store.sql
      .prepare(
        `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, created_at, updated_at)
         VALUES ('1:7', ?, '2026-11-20T00:00:00.000Z', 30, 4, 0, 7, 0, 3, 0, 2, '2026-11-10T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
      )
      .run(SMART_DECK_IDS.retention);
    const now = at(600);
    expect((await saveMemorizeCleanRun(store.db, { target: whole, plan: ayahPlan, session: null, durationMs: 600_000, now })).pageAdded).toBe(true);
    expect(store.sql.prepare("SELECT tier, created_at, suspended_at FROM study_cards WHERE id = ?").get(pageCardId(1))).toEqual({
      tier: "sabqi",
      created_at: now.toISOString(),
      suspended_at: UNIT_SWITCH_SUSPENDED_AT,
    });
    const tomorrow = at(9 * 60, addDays(TODAY, 1));
    expect((await loadTodayWird(store.db, tomorrow))!).toMatchObject({ todo: [], total: 0 });
    expect(await nextMemorizeTarget(store.db, { plan: ayahPlan, wantLines: 10, pageWords })).toBeNull();

    const chunk = store.sql.prepare("SELECT stability, difficulty FROM study_cards WHERE id LIKE 'chunk:%'").get() as { stability: number; difficulty: number };
    const due = at(0, addDays(TODAY, 1)).toISOString();
    expect(store.sql.prepare("SELECT id, state, stability, difficulty, due, suspended_at FROM study_cards WHERE deck_id = ? ORDER BY id").all(SMART_DECK_IDS.retention)).toEqual([
      ...[1, 2, 3, 4, 5, 6].map((a) => ({ id: `1:${a}`, state: State.Review, ...chunk, due, suspended_at: null })),
      { id: "1:7", state: State.Review, stability: 30, difficulty: 4, due: "2026-11-20T00:00:00.000Z", suspended_at: null },
    ]);
    expect(await readSmartDeckFilter(store.db, SMART_DECK_IDS.retention)).toEqual({ type: "surah", surahs: [1, 2] });
    expect(await getSmartDeckCandidateCardIds(store.db, SMART_DECK_IDS.retention)).toEqual([1, 2, 3, 4, 5, 6, 7].map((a) => `1:${a}`));

    await writeHifzPlan(store.db, plan);
    await store.db.withTransactionAsync(async (tx) => { await switchToPageReview(tx, { previousUnit: "ayah", now: at(8 * 60, addDays(TODAY, 1)) }); });
    expect((await loadTodayWird(store.db, tomorrow))!.todo.map((p) => [p.cardId, p.tier])).toEqual([[pageCardId(1), "recent"]]);
  });

  it("handles step 6 rollback, standalone step 6, standalone fluent check, concurrent saves and overlapping chunks", async () => {
    const partial = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    store.failQueueInsert(3);
    await expect(saveMemorizeCleanRun(store.db, { target: partial, plan, session: null, durationMs: 600_000 })).rejects.toThrow("Synthetic sync_queue write failure");
    expect(count("SELECT COUNT(*) AS count FROM study_cards WHERE id LIKE 'chunk:%'")).toBe(0);
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords })).toMatchObject({ fromLine: partial.fromLine });

    // Standalone step 6 leaves chunk, credit, next target and look in an hour.
    const saved6 = await saveMemorizeCleanRun(store.db, { target: partial, plan, session: null, durationMs: MINUTE, now: at(9 * 60) });
    const id = chunkCardId(1, 2, 5);
    expect(store.sql.prepare("SELECT rating, duration_ms, support_level FROM study_log WHERE card_id = ?").all(id)).toEqual([{ rating: Rating.Good, duration_ms: MINUTE, support_level: 4 }]);
    expect(store.sql.prepare("SELECT deck_id, tier, deleted_at FROM study_cards WHERE id = ?").get(id)).toEqual({ deck_id: "hifz-sabaq", tier: "sabaq", deleted_at: null });
    expect(saved6.wird.kind).toBe("minimum_met");
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords })).toMatchObject({ fromLine: 6, toLine: 8 });
    expect(await countSecondLooks(store.db, at(9 * 60 + 5))).toMatchObject({ due: 0, nextAt: at(10 * 60) });
    expect((await loadSecondLooks(store.db, { now: at(10 * 60), pageWords })).due.map((l) => l.cardId)).toEqual([id]);

    // Overlapping chunks from two devices count once per line.
    store.sql.prepare("DELETE FROM study_log WHERE card_id = ?").run(id);
    await writeHifzPlan(store.db, { ...plan, newPerDay: 1, dailyBudgetMin: 240 });
    const pass = store.sql.prepare(
      "INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date) VALUES (?, 3, 1, ?, 1, 5, 0, 0, ?, ?)",
    );
    const stamp = at(9 * 60).toISOString();
    pass.run(chunkCardId(5, 1, 4), stamp, stamp, TODAY);
    pass.run(chunkCardId(5, 1, 6), stamp, stamp, TODAY);
    const wird = (await loadTodayWird(store.db, at(10 * 60)))!;
    expect(wird.memorizeLinesToday).toBe(6);
    expect(wird.newLines).toBeGreaterThan(6);
    expect(wird.memorizeDoneToday).toBe(false);
  });

  it("commits page atomically with last chunk's clean run, handles fluent check without step 6 and concurrent checks", async () => {
    const whole = (await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords }))!;
    store.failQueueInsert(4);
    await expect(saveMemorizeCleanRun(store.db, { target: whole, plan, session: null, durationMs: MINUTE })).rejects.toThrow("Synthetic sync_queue write failure");
    expect(count("SELECT COUNT(*) AS count FROM study_cards")).toBe(0);
    expect(count("SELECT COUNT(*) AS count FROM study_log")).toBe(0);

    const now = at(9 * 60);
    expect((await saveMemorizeCleanRun(store.db, { target: whole, plan, session: null, durationMs: MINUTE, now })).pageAdded).toBe(true);
    expect(store.sql.prepare("SELECT tier, created_at FROM study_cards WHERE id = ?").get(pageCardId(1))).toEqual({ tier: "sabqi", created_at: now.toISOString() });
    expect(store.sql.prepare("SELECT reviewed_at FROM study_log WHERE card_id = ?").get(chunkCardId(1, 2, 8))).toEqual({ reviewed_at: now.toISOString() });

    // Clean DB for fluent-check-only and concurrent check saves.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM sync_queue;");
    const partial = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    const pid = chunkCardId(partial.page, partial.fromLine, partial.toLine);
    const [a, b] = await Promise.all([
      completeMemorizeChunk(store.db, { target: partial, plan, rating: Rating.Again, session: null, durationMs: MINUTE, now: at(9 * 60) }),
      completeMemorizeChunk(store.db, { target: partial, plan, rating: Rating.Good, session: null, durationMs: MINUTE, now: at(9 * 60 + 1) }),
    ]);
    expect(logCount(pid)).toBe(2);
    expect(store.sql.prepare("SELECT reps, lapses FROM study_cards WHERE id = ?").get(pid)).toEqual({ reps: 2, lapses: 0 });
    expect(b.transition.updatedCard.reps).toBe(a.transition.updatedCard.reps + 1);

    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    expect((await completeMemorizeChunk(store.db, { target: whole, plan, rating: Rating.Good, session: null, durationMs: MINUTE, now })).pageAdded).toBe(true);
    expect(await loadPageCard(store.db, pageCardId(1), { today: TODAY, plan })).toMatchObject({ tier: "recent", history: { declared: false, firstFluentDate: TODAY } });
  });

  it("handles failed checks, failed second looks, stale completion and cross-device chunk recovery", async () => {
    // Failed check on completing chunk still keeps page added at clean run.
    const whole = (await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords }))!;
    const failedWhole = await learn(whole, Rating.Again, at(9 * 60));
    expect([failedWhole.cleanRun.pageAdded, failedWhole.check.pageAdded]).toEqual([true, false]);
    expect(await loadPageCard(store.db, pageCardId(1), { today: TODAY, plan })).toMatchObject({ tier: "recent", history: { declared: false, firstFluentDate: TODAY } });
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords })).toBeNull();

    // Failed partial check offers same lines on same card, advances once passed.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const t1 = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    await learn(t1, Rating.Again, at(9 * 60));
    const again = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    expect(again).toMatchObject({ page: 1, fromLine: t1.fromLine, toLine: t1.toLine, completesPage: false });
    await learn(again, Rating.Good, at(9 * 60, addDays(TODAY, 1)));
    expect(count("SELECT COUNT(*) AS count FROM study_cards WHERE id LIKE 'chunk:%'")).toBe(1);
    expect(logCount(chunkCardId(1, 2, 5))).toBe(4);
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords })).toMatchObject({ fromLine: 6, toLine: 8 });

    // Failed second look on earlier chunk re-offers it and defers page completion until it passes.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const first = (await nextMemorizeTarget(store.db, { plan, wantLines: 3, pageWords }))!;
    const { check } = await learn(first, Rating.Good, at(9 * 60));
    const second = (await nextMemorizeTarget(store.db, { plan, wantLines: 3, pageWords }))!;
    expect(second).toMatchObject({ fromLine: 5, toLine: 7, completesPage: false });
    await learn(second, Rating.Good, at(9 * 60 + 30));
    const id1 = chunkCardId(1, 2, 4);
    await saveSecondLook(store.db, { cardId: id1, pageData: await lookPage(id1), plan, rating: Rating.Again, session: null, durationMs: MINUTE, now: check.secondLookAt! });
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords })).toMatchObject({ fromLine: 2, toLine: 4, completesPage: false });
    await saveSecondLook(store.db, { cardId: id1, pageData: await lookPage(id1), plan, rating: Rating.Good, session: null, durationMs: MINUTE, now: cardDue(id1) });
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords })).toMatchObject({ fromLine: 8, toLine: 8, completesPage: true });
  });

  it("defers stale page completion when an earlier look failed and recovers merged device pages (including timezone day)", async () => {
    // Stale target chosen before earlier chunk's look failed.
    const first = (await nextMemorizeTarget(store.db, { plan, wantLines: 3, pageWords }))!;
    const { check } = await learn(first, Rating.Good, at(9 * 60));
    const last = (await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords }))!;
    expect(last).toMatchObject({ fromLine: 5, toLine: 8, completesPage: true });
    const firstId = chunkCardId(1, first.fromLine, first.toLine);
    await saveSecondLook(store.db, { cardId: firstId, pageData: await lookPage(firstId), plan, rating: Rating.Again, session: null, durationMs: MINUTE, now: check.secondLookAt! });
    expect((await saveMemorizeCleanRun(store.db, { target: last, plan, session: null, durationMs: MINUTE, now: at(10 * 60 + 5) })).pageAdded).toBe(false);
    expect(count("SELECT COUNT(*) AS count FROM study_cards WHERE id = ?", pageCardId(1))).toBe(0);
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords })).toMatchObject({ fromLine: 2, toLine: 4, completesPage: true });
    expect((await saveSecondLook(store.db, { cardId: firstId, pageData: await lookPage(firstId), plan, rating: Rating.Good, session: null, durationMs: MINUTE, now: cardDue(firstId) })).pageAdded).toBe(true);
    expect(store.sql.prepare("SELECT tier FROM study_cards WHERE id = ?").get(pageCardId(1))).toEqual({ tier: "sabqi" });

    // Cross-device merged chunk pass: same day, then previous local_date (timezone change).
    for (const [repassLocalDate, expectedDue] of [
      [TODAY, at(0, addDays(TODAY, 1)).toISOString()],
      [addDays(TODAY, -1), at(0, TODAY).toISOString()],
    ] as const) {
      store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM user_settings;");
      const c1 = (await nextMemorizeTarget(store.db, { plan, wantLines: 3, pageWords }))!;
      const { check: chk } = await learn(c1, Rating.Good, at(9 * 60));
      const c2 = (await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords }))!;
      const c1Id = chunkCardId(1, c1.fromLine, c1.toLine);
      await saveSecondLook(store.db, { cardId: c1Id, pageData: await lookPage(c1Id), plan, rating: Rating.Again, session: null, durationMs: MINUTE, now: chk.secondLookAt! });
      expect((await saveMemorizeCleanRun(store.db, { target: c2, plan, session: null, durationMs: MINUTE, now: at(10 * 60 + 5) })).pageAdded).toBe(false);
      const repass = at(10 * 60 + 30).toISOString();
      store.sql
        .prepare("INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, grader, duration_ms) VALUES (?, 3, 1, ?, 1, 5, 0, 0, ?, ?, 'self', 60000)")
        .run(c1Id, repass, repass, repassLocalDate);
      expect(count("SELECT COUNT(*) AS count FROM study_cards WHERE id = ?", pageCardId(1))).toBe(0);
      expect(await nextMemorizeTarget(store.db, { plan, wantLines: 10, pageWords })).toBeNull();
      expect(await addCoveredMemorizedPages(store.db, { plan, pageWords })).toBe(1);
      expect(store.sql.prepare("SELECT tier, created_at, due FROM study_cards WHERE id = ?").get(pageCardId(1))).toEqual({
        tier: "sabqi",
        created_at: repass,
        due: expectedDue,
      });
      await writeHifzPlan(store.db, plan);
      expect((await loadTodayWird(store.db, at(11 * 60)))!.memorizedPages).toBe(1);
      expect(await addCoveredMemorizedPages(store.db, { plan, pageWords })).toBe(0);
    }
  });

  it("derives page provenance across declared partials, midnight completion, chunk ratings and re-declaration (SBQ-02)", async () => {
    // Declared after failed partial chunk -> unverified.
    const partial = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    await learn(partial, Rating.Again, at(9 * 60));
    await declareMemorizedPages(store.db, { pages: [1], cycleDays: 30, now: at(10 * 60) });
    expect(await tierOf()).toMatchObject({ tier: "long_term.unverified", history: { declared: true, firstFluentDate: null } });

    // Declared after passing partial chunk -> unverified.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    await learn(partial, Rating.Good, at(9 * 60));
    await declareMemorizedPages(store.db, { pages: [1], cycleDays: 30, now: at(8 * 60, addDays(TODAY, 1)) });
    expect(await tierOf(addDays(TODAY, 1))).toMatchObject({ tier: "long_term.unverified", history: { declared: true, firstFluentDate: null } });

    // Completing chunk dated by clean run before midnight; stays recent after chunk deletion.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const day2 = addDays(TODAY, 1);
    const f1 = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    await learn(f1, Rating.Again, at(9 * 60));
    await learn(f1, Rating.Good, at(9 * 60 + 30));
    const f2 = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    const { cleanRun, check } = await learn(f2, Rating.Good, at(2, day2));
    expect([cleanRun.pageAdded, check.pageAdded]).toEqual([true, false]);
    expect(await tierOf(day2)).toMatchObject({ tier: "recent", history: { declared: false, firstFluentDate: TODAY } });
    store.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id LIKE 'chunk:%'").run(at(10 * 60, day2).toISOString());
    expect(await tierOf(day2)).toMatchObject({ tier: "recent", history: { declared: false, firstFluentDate: TODAY } });

    // Page starts from chunks' ratings (min stability, mean difficulty), queued upload matches, check leaves page unchanged, re-declare makes declared.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM sync_queue;");
    await learn(f1, Rating.Easy, at(9 * 60));
    const last = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    const finishedAt = at(9 * 60 + 30);
    const session = startReviewSession("sabaq", { now: at(9 * 60 + 20) });
    expect((await saveMemorizeCleanRun(store.db, { target: last, plan, session, durationMs: MINUTE, now: finishedAt })).pageAdded).toBe(true);
    const chunks = store.sql.prepare("SELECT stability, difficulty FROM study_cards WHERE id LIKE 'chunk:%' AND deleted_at IS NULL").all() as { stability: number; difficulty: number }[];
    expect(chunks).toHaveLength(2);
    const page = store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(pageCardId(1)) as unknown as StudyCardRow;
    expect(page).toMatchObject({
      state: State.Review,
      stability: Math.min(...chunks.map((c) => c.stability)),
      last_review: finishedAt.toISOString(),
      scheduled_days: 1,
      due: at(0, addDays(TODAY, 1)).toISOString(),
      tier: "sabqi",
    });
    expect(page.stability).toBeGreaterThan(0);
    expect(page.difficulty).toBeCloseTo((chunks[0].difficulty + chunks[1].difficulty) / 2, 6);
    const upload = store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = 'study_cards' AND row_id = ? ORDER BY id DESC LIMIT 1").get(pageCardId(1)) as { data: string };
    expect(JSON.parse(upload.data)).toMatchObject({ state: State.Review, stability: page.stability, last_review: page.last_review });
    expect(await tierOf()).toMatchObject({ tier: "recent", history: { declared: false, firstFluentDate: TODAY } });
    await completeMemorizeChunk(store.db, { target: last, plan, rating: Rating.Easy, session, durationMs: MINUTE, now: at(9 * 60 + 35) });
    expect(store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(pageCardId(1))).toEqual(page);

    store.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id = ?").run(at(10 * 60).toISOString(), pageCardId(1));
    await declareMemorizedPages(store.db, { pages: [1], cycleDays: 30, now: at(11 * 60) });
    expect(await tierOf()).toMatchObject({ tier: "long_term.unverified", history: { declared: true } });
  });

  it("schedules, counts, saves, skips, relearns and expires second looks (SBQ-03)", async () => {
    const { id, lookAt, saved } = await passPartialChunk();
    expect(localDateOf(new Date(saved.transition.updatedCard.due)) > TODAY).toBe(true);
    expect(lookAt).toEqual(at(10 * 60));
    const offeredAt = new Date(lookAt.getTime() - REVIEW_LEARN_AHEAD_MS);
    expect(await countSecondLooks(store.db, at(9 * 60 + 5))).toEqual({ due: 0, nextAt: lookAt, offeredAt });
    expect(await countSecondLooks(store.db, offeredAt)).toEqual({ due: 1, nextAt: null, offeredAt: null });
    expect((await loadSecondLooks(store.db, { now: offeredAt, pageWords })).due).toHaveLength(1);
    expect(await loadSecondLooks(store.db, { now: at(9 * 60 + 5), pageWords })).toEqual({ due: [], nextAt: lookAt });

    // Skipped look stays available in the evening, never on a later day.
    const looks = await loadSecondLooks(store.db, { now: lookAt, pageWords });
    expect(looks.nextAt).toBeNull();
    expect(looks.due[0]).toMatchObject({ cardId: id, page: 1, fromLine: 2, toLine: 5 });
    expect([...looks.due[0].lineNumbers]).toEqual([2, 3, 4, 5]);
    expect(logCount(id)).toBe(2);
    expect((await loadSecondLooks(store.db, { now: at(21 * 60), pageWords })).due.map((l) => l.cardId)).toEqual([id]);
    expect(await loadSecondLooks(store.db, { now: cardDue(id), pageWords })).toEqual({ due: [], nextAt: null });

    // Grading Good logs review, closes day, and advances past today.
    const before = store.sql.prepare("SELECT reps FROM study_cards WHERE id = ?").get(id) as { reps: number };
    const res = await saveSecondLook(store.db, { cardId: id, pageData: await lookPage(id), plan, rating: Rating.Good, session: null, durationMs: 90_000, now: lookAt });
    expect(logCount(id)).toBe(3);
    expect(store.sql.prepare("SELECT rating, local_date, duration_ms, support_level FROM study_log WHERE card_id = ? ORDER BY reviewed_at DESC LIMIT 1").get(id)).toEqual({
      rating: Rating.Good,
      local_date: TODAY,
      duration_ms: 90_000,
      support_level: 4,
    });
    const after = store.sql.prepare("SELECT reps, due, last_review FROM study_cards WHERE id = ?").get(id) as { reps: number; due: string; last_review: string };
    expect(after).toMatchObject({ reps: before.reps + 1, last_review: lookAt.toISOString(), due: res.transition.updatedCard.due });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
    expect(localDateOf(new Date(after.due)) > TODAY).toBe(true);
    expect(await loadSecondLooks(store.db, { now: at(23 * 60), pageWords })).toEqual({ due: [], nextAt: null });

    // Deleted chunk throws StudyCardDeletedError.
    store.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id = ?").run(lookAt.toISOString(), id);
    await expect(saveSecondLook(store.db, { cardId: id, pageData: await lookPage(id), plan, rating: Rating.Good, session: null, durationMs: MINUTE, now: lookAt })).rejects.toBeInstanceOf(StudyCardDeletedError);
    expect(logCount(id)).toBe(3);
    expect(store.sql.prepare("SELECT deleted_at IS NOT NULL AS deleted FROM study_cards WHERE id = ?").get(id)).toEqual({ deleted: 1 });

    // Grading a look Again brings it back with its relearning step the same day.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const againChunk = await passPartialChunk();
    await saveSecondLook(store.db, { cardId: againChunk.id, pageData: await lookPage(againChunk.id), plan, rating: Rating.Again, session: null, durationMs: MINUTE, now: againChunk.lookAt });
    const relearn = cardDue(againChunk.id);
    expect(localDateOf(relearn)).toBe(TODAY);
    expect((await loadSecondLooks(store.db, { now: relearn, pageWords })).due.map((l) => l.cardId)).toEqual([againChunk.id]);
  });

  it("handles second look edge cases: Easy, Again/Hard checks, retry next day, late evening, read failure, and next-day isolation", async () => {
    // Easy check offers look once.
    const easy = await passPartialChunk(Rating.Easy);
    expect(easy.lookAt).toEqual(at(10 * 60));
    expect(await countSecondLooks(store.db, at(9 * 60 + 5))).toEqual({ due: 0, nextAt: easy.lookAt, offeredAt: new Date(easy.lookAt.getTime() - REVIEW_LEARN_AHEAD_MS) });
    await saveSecondLook(store.db, { cardId: easy.id, pageData: await lookPage(easy.id), plan, rating: Rating.Good, session: null, durationMs: 90_000, now: easy.lookAt });
    expect(await loadSecondLooks(store.db, { now: at(21 * 60), pageWords })).toEqual({ due: [], nextAt: null });

    // Late evening promises no look past midnight.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const target = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    const late = await learn(target, Rating.Good, at(23 * 60 + 30));
    expect([late.check.secondLookAt, late.check.secondLookNow]).toEqual([null, false]);

    // Failed check opens look immediately (learn-ahead), re-learning same day or next day schedules +1h; Hard promises nextAt.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const id = chunkCardId(1, target.fromLine, target.toLine);
    const failed = await learn(target, Rating.Again, at(9 * 60));
    expect(cardDue(id).getTime() - at(9 * 60).getTime()).toBeLessThan(REVIEW_LEARN_AHEAD_MS);
    expect([failed.check.secondLookAt, failed.check.secondLookNow]).toEqual([null, true]);
    expect((await loadSecondLooks(store.db, { now: at(9 * 60 + 1), pageWords })).due.map((l) => l.cardId)).toEqual([id]);
    expect(await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords })).toMatchObject({ fromLine: target.fromLine, toLine: target.toLine });

    const relearnedSameDay = await learn(target, Rating.Good, at(10 * 60 + 15));
    expect(relearnedSameDay.check.secondLookAt).toEqual(at(11 * 60 + 15));
    expect(await countSecondLooks(store.db, at(10 * 60 + 20))).toMatchObject({ due: 0, nextAt: at(11 * 60 + 15) });
    expect((await loadSecondLooks(store.db, { now: at(11 * 60 + 15), pageWords })).due.map((l) => l.cardId)).toEqual([id]);

    // Passing a failed check via its relearning second look also advances to the next lines; Hard check promises nextAt.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    await learn(target, Rating.Again, at(9 * 60));
    await saveSecondLook(store.db, { cardId: id, pageData: await lookPage(id), plan, rating: Rating.Good, session: null, durationMs: MINUTE, now: cardDue(id) });
    const next = (await nextMemorizeTarget(store.db, { plan, wantLines: 4, pageWords }))!;
    expect(next).toMatchObject({ fromLine: 6, toLine: 8 });
    const hard = await learn(next, Rating.Hard, at(11 * 60));
    expect(hard.check.secondLookAt).not.toBeNull();
    expect(hard.check.secondLookNow).toBe(false);
    expect((await countSecondLooks(store.db, at(11 * 60 + 1))).nextAt).toEqual(hard.check.secondLookAt);

    // Failed check day 1, relearned day 2 -> look offered day 2.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    await learn(target, Rating.Again, at(9 * 60));
    const day2 = addDays(TODAY, 1);
    const d2 = await learn(target, Rating.Good, at(9 * 60, day2));
    expect(d2.check.secondLookAt).toEqual(at(10 * 60, day2));
    expect((await loadSecondLooks(store.db, { now: at(10 * 60, day2), pageWords })).due.map((l) => l.cardId)).toEqual([id]);

    // Committed check resolves even if post-commit look read throws.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const session = startReviewSession("sabaq", { now: at(8 * 60 + 50) });
    await saveMemorizeCleanRun(store.db, { target, plan, session, durationMs: MINUTE, now: at(8 * 60 + 55) });
    const origGetAll = store.db.getAllAsync.bind(store.db);
    const spy = jest.spyOn(store.db, "getAllAsync").mockImplementation(((sql: string, params?: unknown) =>
      sql.includes("c.buried_until <= ?") ? Promise.reject(new Error("Synthetic read failure")) : origGetAll(sql, params as never)
    ) as typeof store.db.getAllAsync);
    const chk = await completeMemorizeChunk(store.db, { target, plan, rating: Rating.Good, session, durationMs: MINUTE, now: at(9 * 60) });
    spy.mockRestore();
    expect(chk).toMatchObject({ secondLookAt: null, secondLookNow: false });
    expect(logCount(id)).toBe(2);

    // Next-day isolation: chunk cards stay out of every due count and queue.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    await writeHifzPlan(store.db, plan);
    const { id: chunkId } = await passPartialChunk();
    const tomorrow = at(8 * 60, addDays(TODAY, 1));
    jest.useFakeTimers({ now: tomorrow, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    try {
      const counts = async () => {
        const deckStats = [];
        for (const deckId of REVIEW_DECK_IDS) deckStats.push(await getDeckTodayStats(store.db, deckId, await readDeckReviewSettings(store.db, deckId)));
        const wird = (await loadTodayWird(store.db, tomorrow))!;
        return {
          reviewAll: (await loadReviewQueue(store.db)).map((i) => i.card.id).sort(),
          deckStats,
          remediation: await countDueRemediation(store.db, tomorrow),
          wird: [...wird.todo.map((p) => p.cardId), ...wird.done.map((p) => p.cardId), ...wird.cards.map((c) => c.row.id)],
        };
      };
      expect(REVIEW_DECK_IDS).not.toContain("hifz-sabaq");
      const withChunk = await counts();
      expect(withChunk.reviewAll).not.toContain(chunkId);
      expect(withChunk.wird).not.toContain(chunkId);
      expect(withChunk.remediation).toBe(0);
      store.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id = ?").run(tomorrow.toISOString(), chunkId);
      expect(await counts()).toEqual(withChunk);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("page review grading, cycle completion, history and mistake inbox", () => {
  let store: OutboxDatabase;
  const plan = { ...DEFAULT_HIFZ_PLAN, cycleDays: 2 };
  const firstTok = makeToken(1, 1);

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  const getCard = async (page: number) => (await loadPageCards(store.db, { today: TODAY, plan })).find((c) => c.page === page)!;
  const gradeGood = async (pageNumber: number, now: Date) => {
    const page = await getCard(pageNumber);
    return savePageGrade(store.db, { card: page.row, history: page.history, plan, attempt: emptyAttempt(4), rating: Rating.Good, firstToken: firstTok, session: null, durationMs: MINUTE, now });
  };
  const cycleStart = () => store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(LONG_TERM_CYCLE_START_KEY);
  const travelEast = () =>
    store.sql.prepare("UPDATE study_cards SET created_at = ? WHERE id LIKE 'page:%'").run(atLocalTime(addDays(TODAY, 1), 30).toISOString());

  it("caps grades by support level, grades against merged sync history, and logs salah recitations", async () => {
    const now = atLocalTime(TODAY, 600);
    await declareMemorizedPages(store.db, { pages: [5, 6], cycleDays: 30, now });
    const p5 = await getCard(5);
    const res = await savePageGrade(store.db, {
      card: p5.row,
      history: p5.history,
      plan,
      attempt: { ...emptyAttempt(1), marks: new Map([["k", { token: firstTok, type: "wrong_word" as const }]]) },
      rating: Rating.Easy,
      firstToken: firstTok,
      session: null,
      durationMs: 2 * MINUTE,
      now,
    });
    expect(res.tier).toBe("long_term");
    expect(res.wird.kind).toBe("minimum_met");
    expect(store.sql.prepare("SELECT rating, support_level, proposed_rating, error_count FROM study_log WHERE card_id = ?").get(p5.row.id)).toEqual({
      rating: Rating.Hard,
      support_level: 1,
      proposed_rating: Rating.Hard,
      error_count: 1,
    });
    expect(store.sql.prepare("SELECT tier FROM study_cards WHERE id = ?").get(p5.row.id)).toEqual({ tier: "manzil" });
    expect(await countMistakeInbox(store.db, TODAY)).toBe(1);

    // Salah recitation (REV-02).
    const p6 = await getCard(6);
    await savePageGrade(store.db, { card: p6.row, history: p6.history, plan, attempt: emptyAttempt(4), rating: Rating.Good, firstToken: firstTok, session: null, durationMs: 0, grader: "salah", now });
    expect(store.sql.prepare("SELECT rating, grader, support_level, error_count FROM study_log WHERE card_id = ?").get(p6.row.id)).toEqual({
      rating: Rating.Good,
      grader: "salah",
      support_level: null,
      error_count: 0,
    });

    // Grading against fresher synced card + history rather than stale screen copy.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    const yesterday = addDays(TODAY, -1);
    await declareMemorizedPages(store.db, { pages: [5], cycleDays: 30, now: atLocalTime(yesterday, 500) });
    const loaded = await getCard(5);
    const synced = calculateReviewTransition({ card: loaded.row, rating: Rating.Again, reviewedAt: atLocalTime(yesterday, 600) }).updatedCard;
    store.sql
      .prepare("UPDATE study_cards SET due = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?, state = ?, last_review = ?, updated_at = ? WHERE id = ?")
      .run(synced.due, synced.stability, synced.difficulty, synced.reps, synced.lapses, synced.state, synced.last_review, synced.updated_at, synced.id);
    store.sql
      .prepare("INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date) VALUES (?, 1, 0, ?, ?, ?, 0, 0, ?, ?)")
      .run(synced.id, synced.due, synced.stability, synced.difficulty, synced.last_review, yesterday);
    const merged = await savePageGrade(store.db, { card: loaded.row, history: loaded.history, plan, attempt: emptyAttempt(4), rating: Rating.Good, firstToken: firstTok, session: null, durationMs: MINUTE, now });
    expect(store.sql.prepare("SELECT reps, lapses, tier FROM study_cards WHERE id = ?").get(synced.id)).toEqual({
      reps: synced.reps + 1,
      lapses: synced.lapses,
      tier: "manzil.needs_work",
    });
    expect(merged.tier).toBe("long_term.needs_work");
    expect(merged.transition.updatedCard.reps).toBe(synced.reps + 1);
  });

  it("tracks long-term cycle completion with stale tiers and stable start across timezone travel (MST-04)", async () => {
    const now = atLocalTime(TODAY, 600);
    await declareMemorizedPages(store.db, { pages: [7, 8], cycleDays: 2, now });
    expect(cycleStart()).toEqual({ value: TODAY });
    expect(store.sql.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE table_name = 'user_settings' AND row_id = ?").get(LONG_TERM_CYCLE_START_KEY)).toEqual({ count: 1 });
    // Stale cached tier on page 8 still counts toward cycle.
    store.sql.prepare("UPDATE study_cards SET tier = 'sabaq' WHERE id = ?").run(pageCardId(8));
    await gradeGood(7, atLocalTime(TODAY, 601));
    expect((await readHabitDayRow(store.db, TODAY))?.manzil_cycle_completed).toBe(0);
    await gradeGood(8, atLocalTime(TODAY, 602));
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ manzil_cycle_completed: 1, status: "done" });
    expect(cycleStart()).toEqual({ value: addDays(TODAY, 1) });

    // Stored cycle start resists travel east; missing cycle start is persisted on first needed grade and resists travel too.
    for (const deleteStart of [false, true]) {
      store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM user_settings; DELETE FROM habit_days;");
      await declareMemorizedPages(store.db, { pages: [7, 8], cycleDays: 2, now });
      if (deleteStart) store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(LONG_TERM_CYCLE_START_KEY);
      else travelEast();
      await gradeGood(8, atLocalTime(TODAY, 601));
      expect(cycleStart()).toEqual({ value: TODAY });
      if (deleteStart) travelEast();
      await gradeGood(7, atLocalTime(addDays(TODAY, 1), 600));
      expect(await readHabitDayRow(store.db, addDays(TODAY, 1))).toMatchObject({ manzil_cycle_completed: 1 });
    }
  });

  it("resolves inbox drills after clean drills on two later days, updates review pace, and reads history accurately", async () => {
    const now = atLocalTime(TODAY, 600);
    await declareMemorizedPages(store.db, { pages: [9], cycleDays: 30, now });
    const p9 = await getCard(9);
    await savePageGrade(store.db, {
      card: p9.row,
      history: p9.history,
      plan,
      attempt: { ...emptyAttempt(4), shown: [firstTok] },
      rating: Rating.Again,
      firstToken: firstTok,
      session: null,
      durationMs: MINUTE,
      now,
    });
    const [item] = await readMistakeInbox(store.db, TODAY);
    expect(await recordDrillResult(store.db, { id: item.id, clean: true, now: atLocalTime(TODAY, 700) })).toEqual({ resolved: false });
    expect(await recordDrillResult(store.db, { id: item.id, clean: false, now: atLocalTime(addDays(TODAY, 1), 700) })).toEqual({ resolved: false });
    expect(await recordDrillResult(store.db, { id: item.id, clean: true, now: atLocalTime(addDays(TODAY, 1), 800) })).toEqual({ resolved: false });
    expect(await recordDrillResult(store.db, { id: item.id, clean: true, now: atLocalTime(addDays(TODAY, 2), 700) })).toEqual({ resolved: true });
    expect(await countMistakeInbox(store.db, addDays(TODAY, 2))).toBe(0);

    // Moving average review pace (PLN-05).
    await recordReviewPace(store.db, { minutes: 20, pages: 4, current: 3 });
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = 'hifz_t_rev'").get()).toEqual({ value: "3.4" });
    await recordReviewPace(store.db, { minutes: 0, pages: 4, current: 3.4 });
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = 'hifz_t_rev'").get()).toEqual({ value: "3.4" });

    // Review log ordering by instant across offsets & chunk-free loadPageCard.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    await declareMemorizedPages(store.db, { pages: [5], cycleDays: 30, now: atLocalTime(addDays(TODAY, -3), 600) });
    const id = pageCardId(5);
    const ins = store.sql.prepare(
      "INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, grader) VALUES (?, ?, 2, ?, 1, 1, 0, 1, ?, ?, 'self')",
    );
    ins.run(id, Rating.Again, `${addDays(TODAY, -1)}T10:00:00.000+02:00`, `${addDays(TODAY, -1)}T10:00:00.000+02:00`, addDays(TODAY, -1));
    ins.run(id, Rating.Good, `${addDays(TODAY, -1)}T08:10:00.000Z`, `${addDays(TODAY, -1)}T08:10:00.000Z`, addDays(TODAY, -1));
    ins.run(id, Rating.Good, `${addDays(TODAY, -1)}T08:20:00.000Z`, `${addDays(TODAY, -1)}T08:20:00.000Z`, addDays(TODAY, -1));
    const [all] = await loadPageCards(store.db, { today: TODAY, plan: DEFAULT_HIFZ_PLAN });
    const queries: string[] = [];
    const recording = new Proxy(store.db, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return (sql: string, ...rest: unknown[]) => {
          if (typeof sql === "string") queries.push(sql);
          return value.call(target, sql, ...rest);
        };
      },
    });
    const one = await loadPageCard(recording, id, { today: TODAY, plan: DEFAULT_HIFZ_PLAN });
    const derived = await derivePageTiers(store.db, [id], { today: TODAY, plan: DEFAULT_HIFZ_PLAN });
    expect(all.history.grades.map((g) => g.rating)).toEqual([Rating.Again, Rating.Good, Rating.Good]);
    expect(one?.history.grades.map((g) => g.rating)).toEqual([Rating.Again, Rating.Good, Rating.Good]);
    expect([all.tier, one?.tier, derived.get(id)]).toEqual(["long_term", "long_term", "long_term"]);
    expect(queries.some((sql) => sql.includes("LIKE 'chunk:%'"))).toBe(false);
  });
});

describe("remediation: half pages, seams, weak spots and next due time (SCH-06, SCH-08, ERR-06)", () => {
  let store: OutboxDatabase;
  const plan = { ...DEFAULT_HIFZ_PLAN, cycleDays: 30 };
  const start = atLocalTime(TODAY, 600);
  const page: RecitationPage = {
    page: 5,
    lines: Array.from({ length: 15 }, (_, i): PageLine => ({
      lineNumber: i + 1,
      kind: "ayah",
      centered: false,
      surahNumber: null,
      tokens: [makeToken(i + 1, 1), makeToken(i + 1, 2)],
    })),
    ayahs: Array.from({ length: 15 }, (_, i) => ({ surah: 2, ayah: i + 1 })),
  };
  const wordOn = (line: number) => page.lines[line - 1].tokens[0];
  const dueIds = async (at: Date) => (await loadDueRemediation(store.db, at)).map((u) => u.row.id);
  const logCount = () => Number(store.sql.prepare("SELECT COUNT(*) AS count FROM study_log").get()?.count);

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  async function gradePage5(attempt: Attempt, rating: Rating, now = start) {
    const card = (await loadPageCards(store.db, { today: TODAY, plan })).find((c) => c.page === 5)!;
    return savePageGrade(store.db, {
      card: card.row,
      history: card.history,
      plan,
      attempt,
      rating: rating as Grade,
      firstToken: wordOn(1),
      session: null,
      durationMs: 3 * MINUTE,
      now,
      page,
    });
  }

  it("relearns a failing half in 10m and 1d, skips spanning/non-Again errors, and handles nextRemediationAt", async () => {
    await declareMemorizedPages(store.db, { pages: [5, 6], cycleDays: 30, now: start });
    await gradePage5({ ...emptyAttempt(4), shown: [wordOn(2), wordOn(12)] }, Rating.Again);
    await gradePage5({ ...emptyAttempt(4), peeked: [wordOn(2)] }, Rating.Hard, atLocalTime(TODAY, 700));
    expect(store.sql.prepare("SELECT COUNT(*) AS count FROM study_cards WHERE id LIKE 'half:%'").get()).toEqual({ count: 0 });

    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log;");
    await declareMemorizedPages(store.db, { pages: [5, 6], cycleDays: 30, now: start });
    const res = await gradePage5({ ...emptyAttempt(4), shown: [wordOn(11)], peeked: [wordOn(13)] }, Rating.Again);
    expect(res.remediation).toEqual({ half: "b", seam: null });
    expect(logCount()).toBe(1);
    expect(await dueIds(new Date(start.getTime() + 5 * MINUTE))).toEqual([]);
    const tenMin = new Date(start.getTime() + 10 * MINUTE);
    expect(await dueIds(tenMin)).toEqual(["half:madani15:5:b"]);

    const gradeRem = (row: StudyCardRow, at: Date) =>
      saveRemediationGrade(store.db, { card: row, rating: Rating.Good, attempt: emptyAttempt(4), firstToken: wordOn(9), session: null, durationMs: 2 * MINUTE, now: at });
    const [unit] = await loadDueRemediation(store.db, tenMin);
    await gradeRem(unit.row, tenMin);
    expect(logCount()).toBe(2);
    expect(await dueIds(new Date(tenMin.getTime() + 60 * MINUTE))).toEqual([]);
    const nextDay = new Date(tenMin.getTime() + 24 * 60 * MINUTE);
    const [again] = await loadDueRemediation(store.db, nextDay);
    expect(again?.row.id).toBe("half:madani15:5:b");
    await gradeRem(again.row, nextDay);
    expect(await dueIds(new Date(nextDay.getTime() + 40 * 24 * 60 * MINUTE))).toEqual([]);

    // nextRemediationAt returns earliest step due after now, null once due.
    const now = new Date("2026-11-14T09:00:00.000Z");
    await remediateHalf(store.db, { page: 5, half: "a", now });
    const due = new Date((store.sql.prepare("SELECT due FROM study_cards WHERE id = 'half:madani15:5:a'").get() as { due: string }).due);
    expect(due.getTime()).toBeGreaterThan(now.getTime());
    await expect(nextRemediationAt(store.db, new Date(now.getTime() + MINUTE))).resolves.toEqual(due);
    await expect(nextRemediationAt(store.db, due)).resolves.toBeNull();
  });

  it("grades a page recited in halves once using the lower half's proposal and support cap (UNIT-02)", async () => {
    await declareMemorizedPages(store.db, { pages: [5], cycleDays: 30, now: start });
    const a: Attempt = emptyAttempt(4);
    const b: Attempt = { ...emptyAttempt(1), shown: [wordOn(12)], slips: 1 };
    expect(proposedHalvesRating({ a, b })).toBe(Rating.Again);
    expect(proposedHalvesRating({ a, b: { ...emptyAttempt(4), peeked: [wordOn(10)] } })).toBe(Rating.Hard);
    expect(proposedHalvesRating({ a: emptyAttempt(0), b })).toBe(0);
    expect(combineHalves({ a: emptyAttempt(4), b: emptyAttempt(1) }).level).toBe(1);

    const card = (await loadPageCards(store.db, { today: TODAY, plan })).find((c) => c.page === 5)!;
    const res = await savePageGrade(store.db, { card: card.row, history: card.history, plan, halves: { a, b }, rating: Rating.Again, firstToken: wordOn(1), session: null, durationMs: 3 * MINUTE, now: start, page });
    expect(res.remediation).toEqual({ half: "b", seam: null });
    expect(store.sql.prepare("SELECT card_id, rating, support_level, proposed_rating, error_count FROM study_log").all()).toEqual([
      { card_id: card.row.id, rating: Rating.Again, support_level: 1, proposed_rating: Rating.Again, error_count: 2 },
    ]);
    expect(await dueIds(new Date(start.getTime() + 10 * MINUTE))).toEqual(["half:madani15:5:b"]);

    // Lower half's support level caps Easy -> Hard.
    store.sql.exec("DELETE FROM study_log;");
    await savePageGrade(store.db, {
      card: card.row,
      history: card.history,
      plan,
      halves: { a: emptyAttempt(1), b: { ...emptyAttempt(4), seam: { clean: true, surah: 2, ayah: 16 } } },
      rating: Rating.Easy,
      firstToken: wordOn(1),
      session: null,
      durationMs: 3 * MINUTE,
      now: start,
      page,
    });
    expect(store.sql.prepare("SELECT rating, support_level, proposed_rating FROM study_log").get()).toEqual({
      rating: Rating.Hard,
      support_level: 1,
      proposed_rating: Rating.Hard,
    });
  });

  it("handles clean, stumbled, refreshed, concurrent and skipped seams (SCH-06)", async () => {
    await declareMemorizedPages(store.db, { pages: [5], cycleDays: 30, now: start });
    const seam = { surah: 2, ayah: 16 };

    // Clean seam after Hard page or salah is ignored.
    expect((await gradePage5({ ...emptyAttempt(4), seam: { clean: true, ...seam } }, Rating.Hard)).remediation.seam).toBeNull();
    const p5 = (await loadPageCards(store.db, { today: TODAY, plan })).find((c) => c.page === 5)!;
    const salah = await savePageGrade(store.db, { card: p5.row, history: p5.history, plan, attempt: { ...emptyAttempt(4), seam: { clean: true, ...seam } }, rating: Rating.Good, firstToken: wordOn(1), session: null, durationMs: 0, grader: "salah", now: atLocalTime(TODAY, 700), page });
    expect(salah.remediation).toEqual({ half: null, seam: null });
    expect(store.sql.prepare("SELECT COUNT(*) AS count FROM study_cards WHERE id LIKE 'seam:%'").get()).toEqual({ count: 0 });

    // Clean continuation does not surface seam; stumbled seam relearns in 10m without inbox; clean after stumble keeps next-day step.
    expect((await gradePage5({ ...emptyAttempt(4), seam: { clean: true, ...seam } }, Rating.Good)).remediation).toEqual({ half: null, seam: "clean" });
    expect(store.sql.prepare("SELECT learning_steps FROM study_cards WHERE id = 'seam:madani15:5'").get()).toEqual({ learning_steps: 0 });
    expect(await dueIds(atLocalTime(TODAY, 600 + 30 * 24 * 60))).toEqual([]);

    const later = atLocalTime(TODAY, 900);
    expect((await gradePage5({ ...emptyAttempt(4), seam: { clean: false, ...seam } }, Rating.Again, later)).remediation.seam).toBe("lapsed");
    expect(await dueIds(new Date(later.getTime() + 10 * MINUTE))).toEqual(["seam:madani15:5"]);
    expect(store.sql.prepare("SELECT type FROM recitation_errors").all()).toEqual([{ type: "seam" }]);
    expect(await countMistakeInbox(store.db, TODAY)).toBe(0);

    const [queued] = await loadDueRemediation(store.db, new Date(later.getTime() + 10 * MINUTE));
    expect(queued.kind).toBe("seam");
    // Clean continuation counts as 10-minute step while keeping next-day step.
    const cleanAfter = new Date(later.getTime() + 11 * MINUTE);
    await gradePage5({ ...emptyAttempt(4), seam: { clean: true, ...seam } }, Rating.Good, cleanAfter);
    expect(await dueIds(new Date(cleanAfter.getTime() + 60 * MINUTE))).toEqual([]);
    expect(await dueIds(new Date(cleanAfter.getTime() + 24 * 60 * MINUTE + MINUTE))).toEqual(["seam:madani15:5"]);

    // Queued seam grades from latest row, and concurrent grades apply sequentially.
    const before = store.sql.prepare("SELECT reps FROM study_cards WHERE id = 'seam:madani15:5'").get() as { reps: number };
    const gradeSeam = (mins: number) =>
      saveRemediationGrade(store.db, { card: queued.row, rating: Rating.Good, attempt: { ...emptyAttempt(4), seam: { clean: true, ...seam } }, firstToken: null, session: null, durationMs: MINUTE, now: new Date(later.getTime() + mins * MINUTE) });
    await gradeSeam(12);
    expect(store.sql.prepare("SELECT reps FROM study_cards WHERE id = 'seam:madani15:5'").get()).toEqual({ reps: before.reps + 1 });
    await Promise.all([gradeSeam(13), gradeSeam(14)]);
    expect(store.sql.prepare("SELECT reps FROM study_cards WHERE id = 'seam:madani15:5'").get()).toEqual({ reps: before.reps + 3 });
  });

  it("creates, dismisses, restores, batches and sync-creates weak spot cloze cards (ERR-06)", async () => {
    const wrongWord = (word: number, overrides: Partial<RecitationErrorInput> = {}): RecitationErrorInput => ({
      type: "wrong_word",
      corrected: "none",
      surah: 2,
      ayah: 255,
      word,
      ...overrides,
    });
    const gradeWithErrors = async (day: number, errors: RecitationErrorInput[]) => {
      const at = atLocalTime(addDays(TODAY, day), 600);
      const card = await setStudyCardMarked(store.db, "default-retention", "2:255", false);
      const transition = calculateReviewTransition({ card, rating: Rating.Again, reviewedAt: at });
      await persistReviewTransition({ db: store.db, cardId: "2:255", transition, context: { ...DEFAULT_REVIEW_SAVE_CONTEXT, session: startReviewSession("wird", { now: at }), supportLevel: 4, errors } });
    };
    const liveCards = () => store.sql.prepare("SELECT id FROM study_cards WHERE id LIKE 'cloze:%' AND deleted_at IS NULL ORDER BY id").all();

    // Non-qualifying errors never create cloze cards.
    for (let day = 0; day < 3; day += 1) {
      await gradeWithErrors(day, [wrongWord(5, { type: "tajweed" }), wrongWord(6, { type: "hesitation" }), wrongWord(7, { corrected: "self" })]);
    }
    expect(liveCards()).toEqual([]);
    expect(await readWeakSpots(store.db)).toEqual([]);
    store.sql.exec("DELETE FROM recitation_errors; DELETE FROM study_cards; DELETE FROM study_log;");

    // 3rd distinct session creates one cloze card; 4th keeps one.
    await gradeWithErrors(0, [wrongWord(4)]);
    await gradeWithErrors(1, [wrongWord(4), wrongWord(4)]);
    expect(liveCards()).toEqual([]);
    await gradeWithErrors(2, [wrongWord(4)]);
    const clozeId = clozeCardId(2, 255, 4);
    expect(liveCards()).toEqual([{ id: clozeId }]);
    expect(await readWeakSpots(store.db)).toEqual([{ surah: 2, ayah: 255, word: 4 }]);
    const [unit] = await loadDueRemediation(store.db, atLocalTime(addDays(TODAY, 3), 700));
    expect(unit).toMatchObject({ kind: "cloze", surah: 2, ayah: 255, word: 4 });

    // Batch query check: skips existing cloze card and counts remaining in 1 query (0 when all exist).
    await gradeWithErrors(3, [wrongWord(5)]);
    const queries: string[] = [];
    await store.db.withTransactionAsync(async (tx) => {
      const counting = new Proxy(tx, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          return (sql: string, ...rest: unknown[]) => {
            if ((key === "getAllAsync" || key === "getFirstAsync") && sql.includes("FROM recitation_errors")) queries.push(sql);
            return value.call(target, sql, ...rest);
          };
        },
      });
      expect(await createWeakSpotCards(counting, [wrongWord(4), wrongWord(5), wrongWord(6), wrongWord(5)], atLocalTime(addDays(TODAY, 3), 700))).toBe(0);
      expect(queries).toHaveLength(1);
      queries.length = 0;
      expect(await createWeakSpotCards(counting, [wrongWord(4)], atLocalTime(addDays(TODAY, 3), 700))).toBe(0);
      expect(queries).toHaveLength(0);
    });
    store.sql.prepare("DELETE FROM recitation_errors WHERE word = 5").run();

    // Dismissing when 4 sessions exist keeps cloze card; dismissing down to 2 soft-deletes & queues DELETE; becoming weak again restores reps/stability.
    await gradeWithErrors(3, [wrongWord(4)]);
    const inbox4 = await readMistakeInbox(store.db, addDays(TODAY, 3));
    const day3Item = inbox4.find((i) => i.localDate === addDays(TODAY, 3))!;
    await dismissInboxItem(store.db, { id: day3Item.id, now: atLocalTime(addDays(TODAY, 3), 700) });
    expect(liveCards()).toEqual([{ id: clozeId }]);

    store.sql.prepare("UPDATE study_cards SET reps = 4, stability = 9 WHERE id = ?").run(clozeId);
    const inbox3 = await readMistakeInbox(store.db, addDays(TODAY, 3));
    const day2Item = inbox3.find((i) => i.localDate === addDays(TODAY, 2))!;
    await dismissInboxItem(store.db, { id: day2Item.id, now: atLocalTime(addDays(TODAY, 3), 710) });
    expect(liveCards()).toEqual([]);
    expect(await readWeakSpots(store.db)).toEqual([]);
    expect(await loadDueRemediation(store.db, atLocalTime(addDays(TODAY, 3), 800))).toEqual([]);
    const delUpload = store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = 'study_cards' AND operation = 'DELETE' AND row_id = ?").get(clozeId) as { data: string } | undefined;
    expect(JSON.parse(delUpload?.data ?? "{}")).toMatchObject({ id: clozeId, deck_id: "hifz-pages", deleted_at: expect.any(String) });

    await gradeWithErrors(4, [wrongWord(4)]);
    expect(liveCards()).toEqual([{ id: clozeId }]);
    expect(store.sql.prepare("SELECT reps, stability FROM study_cards WHERE id = ?").get(clozeId)).toEqual({ reps: 4, stability: 9 });
    const restoreUpload = store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = 'study_cards' AND row_id = ? ORDER BY id DESC LIMIT 1").get(clozeId) as { data: string };
    expect(JSON.parse(restoreUpload.data)).toMatchObject({ id: clozeId, reps: 4, deleted_at: null });

    // Pulled errors from other devices create a cloze card via createWeakSpotCards.
    const insErr = store.sql.prepare(
      "INSERT INTO recitation_errors (id, card_id, session_id, surah, ayah, word, type, severity, corrected, local_date, created_at, updated_at) VALUES (?, '2:255', ?, 2, 255, 7, 'wrong_word', 'jali', 'none', ?, ?, ?)",
    );
    for (let day = 0; day < 3; day += 1) {
      const ts = atLocalTime(addDays(TODAY, day), 600).toISOString();
      insErr.run(`err-pulled-${day}`, `session-device-${day}`, addDays(TODAY, day), ts, ts);
    }
    const pulled = store.sql.prepare("SELECT surah, ayah, word FROM recitation_errors WHERE word = 7").all() as { surah: number; ayah: number; word: number }[];
    let created = 0;
    await store.db.withTransactionAsync(async (tx) => {
      created = await createWeakSpotCards(tx, pulled, atLocalTime(addDays(TODAY, 2), 700));
    });
    expect(created).toBe(1);
    expect(liveCards()).toEqual([{ id: clozeId }, { id: clozeCardId(2, 255, 7) }]);
  });
});
