import path from "node:path";
import type { AppDatabase } from "@/lib/database/types";
import { MEANINGS_DECK_ID, writeDeckReviewSettings } from "@/lib/fsrs/queries";
import { SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { addDays, localDateOf } from "@/lib/habit/dates";
import * as memorize from "@/lib/hifz/memorize";
import { loadTodayWird, newMemorizationOpen, type TodayWird } from "@/lib/hifz/pages";
import { applyPreset, DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import { writeMeaningsInDailyStudy } from "@/lib/study/daily-decks";
import type { DailyQueue, DailyQueueItem } from "@/lib/study/daily-queue";
import { DAILY_SESSION_HREF, loadStudyState, resolveStudy } from "@/lib/study/resolve";
import { queueCardCounts, shortfallCards, todayParts } from "@/lib/study/today";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const MUT = SMART_DECK_IDS.mutashabihat;
const TAILS = SMART_DECK_IDS.similarTails;

describe("todayParts, queueCardCounts & shortfallCards (SPEC 3.3)", () => {
  const makeWird = (o: Partial<{ unit: "page" | "ayah"; todo: number; total: number; newLines: number; linesToday: number; backlog: boolean }> = {}): TodayWird => {
    const page = { cardId: "page:madani15:1", tier: "recent" };
    const newLines = o.newLines ?? 0;
    const linesToday = o.linesToday ?? 0;
    return {
      plan: { unit: o.unit ?? "page" },
      daily: { backlog: o.backlog ?? false },
      todo: Array.from({ length: o.todo ?? 0 }, () => page),
      done: [],
      total: o.total ?? o.todo ?? 0,
      newLines,
      memorizeLinesToday: linesToday,
      memorizeDoneToday: newLines > 0 && linesToday >= newLines,
    } as unknown as TodayWird;
  };
  const makeItem = (deckId: string, state: number, virtual = false) =>
    ({ card: { id: `${deckId}:${state}`, deck_id: deckId, state }, settings: {}, virtual }) as unknown as DailyQueueItem;
  const makeQueue = (o: Partial<DailyQueue> = {}): DailyQueue => ({
    planCards: [], cards: [], heldBack: 0, streakCards: 10, baseBudget: 20, budget: 20,
    studiedToday: 0, deckIds: [MUT, TAILS, MEANINGS_DECK_ID], perDeck: {}, studiedPerDeck: {}, leftAtBase: 0, ...o,
  });
  const open = { remediationDue: 0, memorizeOpen: true } as const;

  it("orders review, new lines, and daily decks; omits unstudied empty decks, closed targets, and backlog lessons", () => {
    expect(todayParts(
      makeWird({ todo: 2, total: 3, newLines: 7, linesToday: 4 }),
      { remediationDue: 1, memorizeOpen: true },
      makeQueue({ perDeck: { [MUT]: 6, [TAILS]: 4 }, studiedPerDeck: { [MEANINGS_DECK_ID]: 3 } }),
    )).toEqual([
      { kind: "review", count: 3, unit: "pages", done: false },
      { kind: "memorize", count: 3, done: false },
      { kind: "deck", deckId: MUT, count: 6, done: false },
      { kind: "deck", deckId: TAILS, count: 4, done: false },
      { kind: "deck", deckId: MEANINGS_DECK_ID, count: 0, done: true },
    ]);

    expect(todayParts(makeWird(), open, makeQueue({ perDeck: { [MUT]: 2 } }))).toEqual([{ kind: "deck", deckId: MUT, count: 2, done: false }]);

    const noTarget = { remediationDue: 0, memorizeOpen: false } as const;
    expect(todayParts(makeWird({ total: 0, newLines: 5 }), noTarget, makeQueue({ deckIds: [] }))).toEqual([]);
    expect(todayParts(makeWird({ total: 0, newLines: 5, linesToday: 5 }), noTarget, makeQueue({ deckIds: [] }))).toEqual([{ kind: "memorize", count: 0, done: true }]);

    expect(todayParts(makeWird({ unit: "ayah" }), open, makeQueue({ planCards: [makeItem(SMART_DECK_IDS.retention, 2)], deckIds: [] }))).toEqual([
      { kind: "review", count: 1, unit: "ayahs", done: false },
    ]);

    expect(todayParts(makeWird({ todo: 0, total: 4, newLines: 5, linesToday: 5 }), open, makeQueue({ deckIds: [] }))).toEqual([
      { kind: "review", count: 0, unit: "pages", done: true },
      { kind: "memorize", count: 0, done: true },
    ]);
    expect(todayParts(makeWird({ total: 0, newLines: 5, backlog: true }), open, makeQueue({ deckIds: [] }))).toEqual([]);
  });

  it("counts due vs new (including virtual) cards and computes streak shortfall floor of 1", () => {
    expect(queueCardCounts(makeQueue({ cards: [makeItem(MUT, 2), makeItem(MUT, 1), makeItem(TAILS, 0), makeItem(TAILS, 0, true)] }))).toEqual({
      total: 4, due: 2, fresh: 2,
    });
    expect([0, 0.55, 0.99, 2].map((p) => shortfallCards(makeQueue(), p))).toEqual([10, 5, 1, 1]);
  });
});

describe("resolveStudy & loadStudyState (SPEC 3.1)", () => {
  let store: OutboxDatabase;
  const now = new Date();
  const today = localDateOf(now);
  const reviewOnly = applyPreset(DEFAULT_HIFZ_PLAN, "maintenance");
  const iso = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    store.sql.exec(`ATTACH DATABASE '${path.resolve(__dirname, "../../assets/data/quran.db")}' AS bundled`);
    for (const table of ["quran_text", "surahs", "page_map", "mutashabihat_groups", "mutashabihat_refs"]) {
      store.sql.exec(`DELETE FROM main.${table}`);
      store.sql.exec(`INSERT INTO main.${table} SELECT * FROM bundled.${table}`);
    }
  });
  afterEach(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  const insertCard = (id: string, deckId: string, state: number, due: string) =>
    store.sql.prepare(
      `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps,
        lapses, state, last_review, created_at, updated_at) VALUES (?, ?, ?, 20, 5, 1, 1, 0, 3, 0, ?, ?, ?, ?)`,
    ).run(id, deckId, due, state, iso(86_400_000 * 30), iso(86_400_000 * 60), iso(86_400_000 * 60));

  it("falls back to Home with no plan or read error, and routes empty-plan decks to cards then done", async () => {
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "home", reason: "no_plan" });
    const broken = { ...store.db, getFirstAsync: () => Promise.reject(new Error("disk")) } as unknown as AppDatabase;
    expect(await resolveStudy(broken, now)).toEqual({ kind: "home", reason: "failed" });

    store.sql.exec("DELETE FROM study_cards; DELETE FROM user_settings");
    await writeHifzPlan(store.db, reviewOnly);
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "cards", href: DAILY_SESSION_HREF });
    await writeMeaningsInDailyStudy(store.db, false);
    for (const deckId of [MUT, TAILS]) await writeDeckReviewSettings(store.db, deckId, { newCardsLimit: 0, dailyReviewLimit: 20 });
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "home", reason: "done" });
  });

  it("prioritizes ayah Retention review, page review, welcome_back, new lines, and second looks", async () => {
    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "short_surahs"));
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.retention, { newCardsLimit: 0, dailyReviewLimit: 20 });
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "memorize", href: "/hifz/memorize" });
    insertCard("2:255", SMART_DECK_IDS.retention, 2, iso(86_400_000));
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "review", href: DAILY_SESSION_HREF });

    store.sql.exec("DELETE FROM study_cards");
    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult"));
    expect(await loadStudyState(store.db, now)).toMatchObject({ step: { kind: "memorize", href: "/hifz/memorize" }, memorizeOpen: true, planLeft: 1 });

    store.sql.exec("DELETE FROM study_cards; DELETE FROM user_settings");
    await writeHifzPlan(store.db, reviewOnly);
    const looksSpy = jest.spyOn(memorize, "countSecondLooks").mockResolvedValue({ due: 1, nextAt: null, offeredAt: null });
    expect(await loadStudyState(store.db, now)).toMatchObject({ step: { kind: "memorize", href: "/hifz/memorize" }, secondLooksDue: 1, planLeft: 1 });
    looksSpy.mockRestore();

    store.sql.exec("DELETE FROM user_settings");
    await writeHifzPlan(store.db, reviewOnly);
    insertCard("page:madani15:582", "hifz-pages", 2, iso(86_400_000));
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "review", href: "/hifz/review" });

    store.sql.prepare(
      `INSERT INTO habit_days (local_date, status, earned_status, minimum_met, full_met, manzil_cycle_completed, created_at, updated_at)
       VALUES (?, 'done', 'done', 1, 0, 0, ?, ?)`,
    ).run(addDays(today, -9), iso(86_400_000 * 9), iso(86_400_000 * 9));
    expect(await resolveStudy(store.db, now)).toEqual({ kind: "welcome_back", href: { pathname: "/hifz/review", params: { mode: "welcome_back" } } });
  });

  it("counts the return gap from practice, including grace and excluding days set aside", async () => {
    await writeHifzPlan(store.db, reviewOnly);
    insertCard("page:madani15:582", "hifz-pages", 2, iso(86_400_000));
    const add = store.sql.prepare(
      `INSERT INTO habit_days (local_date, status, earned_status, minimum_met, full_met, manzil_cycle_completed, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
    );
    const day = (ago: number, status: "done" | "grace" | "paused") =>
      add.run(addDays(today, -ago), status, status, Number(status === "done"), iso(ago * 86_400_000), iso(ago * 86_400_000));
    day(7, "done");
    day(6, "grace");
    expect((await resolveStudy(store.db, now)).kind).toBe("welcome_back");
    day(4, "paused");
    expect((await resolveStudy(store.db, now)).kind).toBe("review");
  });

  it("skips memorization once all 604 pages are memorized even while daily new lines stay open", async () => {
    await writeHifzPlan(store.db, { ...applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult"), dailyBudgetMin: 240, cycleDays: 60 });
    const steady = store.sql.prepare(
      `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps,
        lapses, state, last_review, created_at, updated_at) VALUES (?, 'hifz-pages', ?, 365, 3, 1, 300, 0, 5, 0, 2, ?, ?, ?)`,
    );
    const memorizeAll = () => {
      for (let p = 1; p <= 604; p += 1) steady.run(`page:madani15:${p}`, iso(-86_400_000 * 300), iso(86_400_000), iso(86_400_000 * 400), iso(86_400_000));
    };
    memorizeAll();
    store.sql.prepare("DELETE FROM study_cards WHERE id = ?").run(`page:madani15:${memorize.newPageOrder(DEFAULT_HIFZ_PLAN).at(-1)}`);
    expect(await loadTodayWird(store.db, now).then((w) => w && newMemorizationOpen(w))).toBe(true);
    expect((await loadStudyState(store.db, now)).memorizeOpen).toBe(true);

    store.sql.exec("DELETE FROM study_cards");
    memorizeAll();
    expect(await loadTodayWird(store.db, now).then((w) => w && newMemorizationOpen(w))).toBe(true);
    const state = await loadStudyState(store.db, now);
    expect(state.memorizeOpen).toBe(false);
    expect(state.step.kind).not.toBe("memorize");
  });
});
