import type { SQLInputValue } from "node:sqlite";
import * as fc from "fast-check";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { persistReviewTransition } from "@/lib/fsrs/persist-review";
import {
  getDeckTodayStats,
  readDeckReviewSettings,
  resetStudyCardProgress,
  setStudyCardSuspended,
  writeDeckReviewSettings,
} from "@/lib/fsrs/queries";
import { calculateReviewTransition } from "@/lib/fsrs/review-transition";
import { Rating, State, type Grade } from "@/lib/fsrs/scheduler";
import { getDueCardsForReview, SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import {
  DEFAULT_DECK_DAILY_REVIEW_LIMIT,
  DEFAULT_DECK_NEW_CARD_LIMIT,
  DEFAULT_ENABLED_MODES,
  DEFAULT_NEW_CARD_SORT_ORDER,
  DEFAULT_NEW_REVIEW_ORDER,
  DEFAULT_REVIEW_SORT_ORDER,
  DEFAULT_WORD_TEST_MODES,
  type DeckReviewSettings,
  type StudyCardRow,
} from "@/lib/fsrs/types";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { buildDailyPlan, type PlanPage } from "@/lib/hifz/daily-plan";
import type { PageToken } from "@/lib/hifz/page-data";
import {
  declareMemorizedPages,
  isMemorized,
  loadPageCards,
  loadTodayWird,
  readMemorizedPageNumbers,
  reviewLeftToday,
  toPlanPage,
  type PageCard,
} from "@/lib/hifz/pages";
import {
  applyPreset,
  DEFAULT_HIFZ_PLAN,
  MEMORIZE_REPETITION_PRESETS,
  memorizeRepetitionPresetOf,
  parseHifzPlan,
  readHifzPlan,
  writeHifzPlan,
  type HifzPlan,
} from "@/lib/hifz/plan";
import { completedJuz, monthlyCheckCandidates, monthlyCheckDue, pickMonthlyCheck, strengthBands } from "@/lib/hifz/progress";
import { loadDueRemediation } from "@/lib/hifz/remediation";
import { emptyAttempt, savePageGrade } from "@/lib/hifz/review";
import { applyHifzSetup } from "@/lib/hifz/setup";
import { meaningsRateFor, startingDeckLimits } from "@/lib/hifz/starting-limits";
import { pagePolicy, storedTier, tierFor, tierFromStored, type GradeEvent, type Tier } from "@/lib/hifz/tiers";
import { markUnitAppliedFromPlan, reconcileUnitAfterSync, unitReconcileNeeded } from "@/lib/hifz/unit-applied";
import { AYAH_NEW_CARDS_LIMIT_KEY, UNIT_SWITCH_RESUMED_BURIED_UNTIL, UNIT_SWITCH_SUSPENDED_AT } from "@/lib/hifz/unit-switch";
import { HIFZ_PAGES_DECK_ID, pageCardId } from "@/lib/hifz/units";
import { MEANINGS_SETTING_KEYS } from "@/lib/meanings/settings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const TODAY = "2026-11-13";
const DAY = 86_400_000;
const RETENTION = SMART_DECK_IDS.retention;
const USER_SUSPENDED_AT = "2026-11-01T08:00:00.000Z";
const plan = DEFAULT_HIFZ_PLAN;
const FIRST_TOKEN: PageToken = { glyph: "g", surah: 1, ayah: 1, wordPos: 1, isMarker: false, firstLetter: "ب" };
const DEFAULT_DECK_REVIEW_SETTINGS: DeckReviewSettings = {
  dailyReviewLimit: 100,
  newCardsLimit: 20,
  requestRetention: 0.9,
  maximumInterval: 365,
  enableFuzz: true,
  enableShortTerm: true,
  learningSteps: ["1m", "10m"],
  relearningSteps: ["10m"],
  newReviewOrder: DEFAULT_NEW_REVIEW_ORDER,
  reviewSortOrder: DEFAULT_REVIEW_SORT_ORDER,
  newCardSortOrder: DEFAULT_NEW_CARD_SORT_ORDER,
  testModes: DEFAULT_ENABLED_MODES,
  wordTestModes: DEFAULT_WORD_TEST_MODES,
};

const grade = (daysAgo: number, rating: GradeEvent["rating"]): GradeEvent => ({ date: addDays(TODAY, -daysAgo), rating });
const planPage = (n: number, overrides: Partial<PlanPage> = {}): PlanPage => ({
  cardId: pageCardId(n),
  page: n,
  tier: "long_term",
  lastReviewDate: addDays(TODAY, -5),
  reviewedToday: false,
  dueDate: addDays(TODAY, 10),
  retrievability: 0.97,
  ...overrides,
});
const planInput = (pages: PlanPage[], overrides: Partial<Parameters<typeof buildDailyPlan>[0]> = {}) => ({
  pages,
  plan: { ...plan, cycleDays: 30, dailyBudgetMin: 60 },
  today: TODAY,
  studyDay: true,
  minutesPerNewPage: 30,
  minutesPerReviewPage: 3,
  ...overrides,
});

describe("tiers, daily plan, plan parsing, progress and starting limits", () => {
  it("maps stored tiers, derives page tiers across lifecycle, and caps policy intervals (3.2, 8.6, TIER-01, SCH-02/03)", () => {
    const saved: Record<Tier, string> = {
      new: "sabaq",
      recent: "sabqi",
      long_term: "manzil",
      "long_term.needs_work": "manzil.needs_work",
      "long_term.unverified": "manzil.unverified",
    };
    for (const [tier, value] of Object.entries(saved) as [Tier, string][]) {
      expect(storedTier(tier)).toBe(value);
      expect(tierFromStored(value)).toBe(tier);
    }
    expect([tierFromStored(null), tierFromStored("long_term")]).toEqual([null, null]);

    const declared = (grades: GradeEvent[]) => tierFor({ declared: true, firstFluentDate: null, grades }, TODAY, plan);
    expect(declared([])).toBe("long_term.unverified");
    expect(declared([grade(1, 3)])).toBe("long_term");
    expect(declared([grade(5, 3), grade(3, 1)])).toBe("long_term.needs_work");
    expect(declared([grade(5, 3), grade(3, 1), grade(2, 3)])).toBe("long_term.needs_work");
    expect(declared([grade(5, 3), grade(3, 1), grade(2, 3), grade(1, 2), grade(0, 3)])).toBe("long_term.needs_work");
    expect(declared([grade(5, 3), grade(3, 1), grade(2, 3), grade(1, 4)])).toBe("long_term");
    expect(tierFor({ declared: false, fromAyahReviews: true, firstFluentDate: null, grades: [] }, TODAY, plan)).toBe("long_term");
    expect(tierFor({ declared: true, fromAyahReviews: true, firstFluentDate: null, grades: [] }, TODAY, plan)).toBe("long_term");
    expect(declared([grade(0, 1)])).toBe("long_term.needs_work");

    const mem = (daysAgo: number, grades: GradeEvent[]) => tierFor({ declared: false, firstFluentDate: addDays(TODAY, -daysAgo), grades }, TODAY, plan);
    expect(mem(3, [grade(2, 3), grade(1, 3)])).toBe("recent");
    expect(mem(20, [grade(3, 3), grade(2, 3), grade(1, 3)])).toBe("long_term");
    expect(mem(20, [grade(3, 3), grade(2, 2), grade(1, 3)])).toBe("recent");
    expect(mem(5, [grade(2, 1), grade(1, 1)])).toBe("new");
    expect(tierFor({ declared: false, firstFluentDate: null, grades: [] }, TODAY, plan)).toBe("new");

    const grad = [grade(12, 3), grade(11, 3), grade(10, 3)];
    expect([mem(30, grad), mem(30, [...grad, grade(5, 2)]), mem(30, [...grad, grade(5, 1)]), mem(30, [...grad, grade(5, 1), grade(4, 3), grade(3, 3)])]).toEqual([
      "long_term",
      "long_term",
      "long_term.needs_work",
      "long_term",
    ]);

    // Time-based graduation before next grade (TIER-01) and relearning from new.
    const early = [grade(29, 3), grade(28, 3), grade(27, 3)];
    expect([mem(30, early), mem(30, [...early, grade(5, 1)]), mem(30, [...early, grade(5, 1), grade(4, 1)]), mem(30, [...early, grade(26, 1), grade(25, 1)])]).toEqual([
      "long_term",
      "long_term.needs_work",
      "long_term.needs_work",
      "new",
    ]);
    const failed = [grade(29, 3), grade(28, 1), grade(27, 1)];
    expect([
      mem(30, failed),
      mem(30, [...failed, grade(26, 2)]),
      mem(30, [...failed, grade(26, 3)]),
      mem(30, [...failed, grade(26, 3), grade(20, 3), grade(10, 3)]),
      mem(30, [...failed, grade(5, 3)]),
    ]).toEqual(["new", "new", "recent", "long_term", "recent"]);

    expect(pagePolicy("long_term", { cycleDays: 20, retention: 0.95 }, DEFAULT_DECK_REVIEW_SETTINGS)).toMatchObject({
      maximumInterval: 20,
      requestRetention: 0.95,
      learningSteps: [],
      relearningSteps: ["10m", "1d"],
    });
    expect(pagePolicy("recent", plan, DEFAULT_DECK_REVIEW_SETTINGS)).toMatchObject({ maximumInterval: 1 });
  });

  it("builds daily plans, respects floor/extras/trims/backlog/budget and reviewLeftToday (4.3.1, GOAL-04, SCH-05, PLN-01 to PLN-03)", () => {
    const longTerm = Array.from({ length: 40 }, (_, i) => planPage(i + 1, { lastReviewDate: addDays(TODAY, -(i % 25) - 1) }));
    const overdue = planPage(100, { lastReviewDate: addDays(TODAY, -33), retrievability: 0.6 });
    const recent = planPage(200, { tier: "recent", lastReviewDate: addDays(TODAY, -1) });
    const floorRes = buildDailyPlan(planInput([...longTerm, overdue, recent]));
    expect([floorRes.review[0], floorRes.floor[0], floorRes.floor.length, floorRes.overdueCount]).toEqual([recent, overdue, 2, 1]);

    // reviewLeftToday (GOAL-04).
    const pageDay = { todo: [], plan: { unit: "page" as const } };
    const ayahDay = { todo: [], plan: { unit: "ayah" as const } };
    expect(reviewLeftToday(pageDay, { remediationDue: 0, ayahReviewsDue: 20 })).toBe(false);
    expect(reviewLeftToday(pageDay, { remediationDue: 1, ayahReviewsDue: 0 })).toBe(true);
    expect(reviewLeftToday({ ...pageDay, todo: [planPage(1)] }, { remediationDue: 0, ayahReviewsDue: 0 })).toBe(true);
    expect(reviewLeftToday(ayahDay, { remediationDue: 0, ayahReviewsDue: 20 })).toBe(true);
    expect(reviewLeftToday(ayahDay, { remediationDue: 0, ayahReviewsDue: 0 })).toBe(false);

    // Ordering within floor (SCH-05), relearn-first, fresh recent due date, and extras.
    const strong = planPage(1, { lastReviewDate: addDays(TODAY, -25), retrievability: 0.99 });
    const weak = planPage(2, { lastReviewDate: addDays(TODAY, -25), retrievability: 0.1 });
    const unchecked = planPage(3, { tier: "long_term.unverified", lastReviewDate: null, retrievability: null });
    const others = Array.from({ length: 60 }, (_, i) => planPage(10 + i, { lastReviewDate: addDays(TODAY, -(i % 20) - 1) }));
    expect(buildDailyPlan(planInput([strong, weak, unchecked, ...others])).floor.slice(0, 3).map((p) => p.page)).toEqual([3, 2, 1]);

    const relearn = planPage(300, { tier: "new", lastReviewDate: addDays(TODAY, -1) });
    expect(buildDailyPlan(planInput([planPage(1), recent, relearn])).review.slice(0, 2)).toEqual([relearn, recent]);

    const fresh = planPage(200, { tier: "recent", lastReviewDate: null, dueDate: addDays(TODAY, 1), retrievability: null });
    expect(buildDailyPlan(planInput([fresh])).recent).toEqual([]);
    const dueToday = { ...fresh, dueDate: TODAY };
    expect(buildDailyPlan(planInput([dueToday])).recent).toEqual([dueToday]);

    const extraRes = buildDailyPlan(
      planInput(
        [planPage(5, { retrievability: 0.8 }), planPage(6, { tier: "long_term.needs_work" }), planPage(7, { retrievability: 0.99, lastReviewDate: addDays(TODAY, -20) })],
        { plan: { ...plan, cycleDays: 1000, dailyBudgetMin: 60 } },
      ),
    );
    expect(extraRes.extra.map((p) => p.page)).toEqual([6, 5]);

    // Trimming (PLN-01), backlog (PLN-02), budget/studyDay (PLN-03), reviewed-today retention.
    const trimRes = buildDailyPlan(
      planInput(
        [planPage(1, { lastReviewDate: addDays(TODAY, -40) }), planPage(2, { lastReviewDate: addDays(TODAY, -31) }), ...Array.from({ length: 5 }, (_, i) => planPage(10 + i, { retrievability: 0.5 }))],
        { plan: { ...plan, cycleDays: 30, dailyBudgetMin: 4 } },
      ),
    );
    expect(trimRes.review.map((p) => p.page)).toEqual([1]);
    expect(trimRes.deferred.map((p) => p.page)).toEqual([14, 13, 12, 11, 10, 2]);
    expect(trimRes.newLines).toBe(0);

    const behind = Array.from({ length: 6 }, (_, i) => planPage(i + 1, { lastReviewDate: addDays(TODAY, -40) }));
    expect(buildDailyPlan(planInput(behind))).toMatchObject({ backlog: true, newLines: 0 });
    expect(buildDailyPlan(planInput([])).newLines).toBe(7);
    expect(buildDailyPlan(planInput([], { plan: { ...plan, dailyBudgetMin: 5 } })).newLines).toBe(0);
    expect(buildDailyPlan(planInput([], { studyDay: false })).newLines).toBe(0);

    const thirty = Array.from({ length: 30 }, (_, i) => planPage(i + 1, { lastReviewDate: addDays(TODAY, -1 - i) }));
    const first = buildDailyPlan(planInput(thirty));
    expect(first.review).toHaveLength(1);
    const after = buildDailyPlan(planInput(thirty.map((p) => (p.cardId === first.review[0].cardId ? { ...p, reviewedToday: true } : p))));
    expect([after.done.length, after.review.length]).toEqual([1, 0]);
  });

  it("never exceeds review budget except for long-overdue pages (property check)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ ago: fc.integer({ min: 0, max: 60 }), r: fc.double({ min: 0.3, max: 1, noNaN: true }) }), { maxLength: 80 }),
        fc.constantFrom(10, 20, 30, 60),
        (specs, budget) => {
          const pages = specs.map((s, i) => planPage(i + 1, { lastReviewDate: addDays(TODAY, -s.ago - 1), retrievability: s.r }));
          const res = buildDailyPlan(planInput(pages, { plan: { ...plan, cycleDays: 30, dailyBudgetMin: budget } }));
          const protectedCount = res.review.filter((p) => p.lastReviewDate! < addDays(TODAY, -33)).length;
          return res.reviewMinutes <= budget || res.review.length === protectedCount;
        },
      ),
    );
  });

  it("parses plans, validates memorize repetitions, computes progress/monthly checks and starting limits", () => {
    const counts = (v: Partial<HifzPlan["memorizeRepetitions"]>) => ({ ...plan.memorizeRepetitions, ...v });
    expect(parseHifzPlan(JSON.stringify({ newPerDay: 1 }))).toMatchObject({ newPerDay: 1, cycleDays: 30 });
    for (const bad of [JSON.stringify({ cycleDays: 0 }), "not json", null]) expect(parseHifzPlan(bad)).toBeNull();

    const { memorizeRepetitions: _omitted, ...older } = DEFAULT_HIFZ_PLAN;
    expect(parseHifzPlan(JSON.stringify({ ...older, newPerDay: 1 }))).toMatchObject({ newPerDay: 1, memorizeRepetitions: { listen: 3, looking: 10, cleanInARow: 3 } });
    expect(parseHifzPlan(JSON.stringify({ sabaqRepetitions: { looking: 20 } }))?.memorizeRepetitions).toEqual({ listen: 3, looking: 20, cleanInARow: 3 });
    for (const edge of [counts({ listen: 1, looking: 1, cleanInARow: 1 }), counts({ listen: 5, looking: 30, cleanInARow: 10 })]) {
      expect(parseHifzPlan(JSON.stringify({ sabaqRepetitions: edge }))?.memorizeRepetitions).toEqual(edge);
    }
    for (const invalid of [{ listen: 0 }, { listen: 6 }, { looking: 0 }, { looking: 31 }, { looking: 10.5 }, { cleanInARow: 0 }, { cleanInARow: 11 }]) {
      expect(parseHifzPlan(JSON.stringify({ sabaqRepetitions: counts(invalid) }))).toBeNull();
    }
    for (const bad of ["twenty", null, [20]]) expect(parseHifzPlan(JSON.stringify({ sabaqRepetitions: bad }))).toBeNull();

    expect(MEMORIZE_REPETITION_PRESETS).toEqual({ looking_then_memory: { listen: 3, looking: 10, cleanInARow: 3 }, twenty_times: { listen: 3, looking: 20, cleanInARow: 3 } });
    expect(DEFAULT_HIFZ_PLAN.memorizeRepetitions).toEqual(MEMORIZE_REPETITION_PRESETS.looking_then_memory);
    expect([memorizeRepetitionPresetOf(counts({ looking: 20 })), memorizeRepetitionPresetOf(counts({})), memorizeRepetitionPresetOf(counts({ looking: 20, cleanInARow: 5 }))]).toEqual([
      "twenty_times",
      "looking_then_memory",
      null,
    ]);

    // Progress views (MST-01 to MST-03) and monthly check (MST-05).
    const mkCard = (page: number, tier: PageCard["tier"], ratings: number[], daysAgo = 1): PageCard => ({
      row: {} as PageCard["row"],
      page,
      tier,
      history: { declared: true, firstFluentDate: null, grades: ratings.map((r, i) => ({ date: addDays(TODAY, -daysAgo - i), rating: r as 1 | 2 | 3 | 4 })) },
    });
    expect([
      isMemorized(mkCard(1, "long_term", [3])),
      isMemorized(mkCard(1, "long_term.unverified", [])),
      isMemorized(mkCard(1, "long_term.needs_work", [1])),
      isMemorized(mkCard(1, "new", [4])),
    ]).toEqual([true, false, false, false]);
    expect(strengthBands([0.95, 0.9, 0.8, 0.75, 0.5])).toEqual({ steady: 2, fair: 2, needsReview: 1 });
    const juz30 = new Set(Array.from({ length: 23 }, (_, i) => 582 + i));
    expect(completedJuz(juz30)).toEqual([30]);
    juz30.delete(600);
    expect(completedJuz(juz30)).toEqual([]);

    const monthly = [mkCard(1, "long_term", [3], 20), mkCard(2, "long_term", [3], 15), mkCard(3, "long_term", [3], 14), mkCard(4, "long_term", [1], 30), mkCard(5, "long_term", [3], 40), mkCard(6, "long_term", [3], 50), mkCard(7, "long_term", [3], 60)];
    expect(monthlyCheckCandidates(monthly, TODAY).map((c) => c.page)).toEqual([1, 2, 5, 6, 7]);
    expect(pickMonthlyCheck(monthlyCheckCandidates(monthly, TODAY), () => 0)).toHaveLength(5);
    expect([monthlyCheckDue(null, TODAY, 5), monthlyCheckDue("2026-11", TODAY, 5), monthlyCheckDue("2026-10", TODAY, 4)]).toEqual([true, false, false]);

    // Starting deck limits & meanings rate across paces (SPEC 3.6, 3.7).
    for (const [budget, exp] of [
      [10, { retention: 5, mutashabihat: 0, similarTails: 0, daily: 10 }],
      [20, { retention: 10, mutashabihat: 5, similarTails: 0, daily: 20 }],
      [30, { retention: 10, mutashabihat: 5, similarTails: 0, daily: 20 }],
      [60, { retention: 15, mutashabihat: 5, similarTails: 5, daily: 30 }],
      [90, { retention: 15, mutashabihat: 5, similarTails: 5, daily: 30 }],
    ] as const) {
      const lim = startingDeckLimits({ dailyBudgetMin: budget });
      expect(lim[RETENTION]?.newCardsLimit).toBe(exp.retention);
      expect(lim[SMART_DECK_IDS.mutashabihat]?.newCardsLimit).toBe(exp.mutashabihat);
      expect(lim[SMART_DECK_IDS.similarTails]?.newCardsLimit).toBe(exp.similarTails);
      expect([lim[SMART_DECK_IDS.qiraat], lim[SMART_DECK_IDS.reasonsOfRevelation]]).toEqual([undefined, undefined]);
      expect(meaningsRateFor({ dailyBudgetMin: budget })).toBe(budget > 30 ? 10 : 5);
      for (const id of [RETENTION, SMART_DECK_IDS.mutashabihat, SMART_DECK_IDS.similarTails]) {
        expect(lim[id]!.dailyReviewLimit).toBe(exp.daily);
        expect(lim[id]!.dailyReviewLimit % 10).toBe(0);
        expect(lim[id]!.dailyReviewLimit).toBeGreaterThanOrEqual(10);
        expect(lim[id]!.newCardsLimit % 5).toBe(0);
      }
    }
  });
});

describe("SQLite plan persistence, today's wird and setup limits (ONB-04, PLAN-01, SBQ-01, SPEC 3.6/3.7)", () => {
  let store: OutboxDatabase;
  const now = atLocalTime(TODAY, 9 * 60);
  const pagePlan = applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult");
  const shortSurahs = applyPreset(DEFAULT_HIFZ_PLAN, "short_surahs");

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  const stored = (key: string) => (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  const limits = async (deckId: string) => {
    const { newCardsLimit, dailyReviewLimit } = await readDeckReviewSettings(store.db, deckId);
    return { newCardsLimit, dailyReviewLimit };
  };
  const lastQueued = (rowId: string): Record<string, unknown> | null => {
    const row = store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = 'user_settings' AND row_id = ? ORDER BY id DESC LIMIT 1").get(rowId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  };
  const seedTwoPages = () => {
    const ins = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, 'x', 'x', 'x', ?)");
    for (const n of [1, 2, 3, 4]) ins.run(1, n, 1);
    for (const n of [1, 2, 3]) ins.run(2, n, 2);
  };

  it("saves legacy sync keys, rejects out-of-range plan writes, and spreads/stabilizes declared pages and relearning steps", async () => {
    // Legacy sync key serialization & validation.
    const counts = { ...plan.memorizeRepetitions, looking: 20 };
    const legacy = { ...DEFAULT_HIFZ_PLAN, sabqiDays: 7, sabqiEvery: 2, sabaqRepetitions: counts } as Record<string, unknown>;
    for (const f of ["recentDays", "recentEvery", "memorizeRepetitions"]) delete legacy[f];
    const parsed = parseHifzPlan(JSON.stringify(legacy))!;
    expect(parsed).toMatchObject({ recentDays: 7, recentEvery: 2, memorizeRepetitions: counts });
    expect(parseHifzPlan(JSON.stringify({ recentDays: 3 }))?.recentDays).toBe(DEFAULT_HIFZ_PLAN.recentDays);
    await writeHifzPlan(store.db, parsed);
    const saved = JSON.parse(String(lastQueued("hifz_plan")!.value));
    expect(saved).toMatchObject({ sabqiDays: 7, sabqiEvery: 2, sabaqRepetitions: counts });
    expect(saved).not.toHaveProperty("recentDays");
    expect(saved).not.toHaveProperty("recentEvery");
    expect(saved).not.toHaveProperty("memorizeRepetitions");
    expect((await readHifzPlan(store.db))?.memorizeRepetitions).toEqual(counts);
    await expect(writeHifzPlan(store.db, { ...plan, memorizeRepetitions: { ...counts, looking: 31 } })).rejects.toThrow();
    expect((await readHifzPlan(store.db))?.memorizeRepetitions.looking).toBe(20);

    // Spreads declared pages over cycle (idempotent) & stabilizes daily list.
    store.sql.exec("DELETE FROM sync_queue;");
    const pages = Array.from({ length: 23 }, (_, i) => 582 + i);
    expect(await declareMemorizedPages(store.db, { pages, cycleDays: 30, now })).toBe(23);
    expect(await declareMemorizedPages(store.db, { pages, cycleDays: 30, now })).toBe(0);
    const dues = store.sql.prepare("SELECT due, tier FROM study_cards ORDER BY id").all() as { due: string; tier: string }[];
    const dates = dues.map((r) => localDateOf(new Date(r.due)));
    expect(new Set(dates).size).toBeGreaterThan(15);
    expect(dates.every((d) => d >= TODAY && d < addDays(TODAY, 30))).toBe(true);
    expect(dues.every((r) => r.tier === "manzil.unverified")).toBe(true);
    expect(Number(store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE table_name = 'study_cards'").get()?.n)).toBe(23);

    store.sql.exec("DELETE FROM study_cards; DELETE FROM user_settings;");
    const wirdPlan: HifzPlan = { ...plan, cycleDays: 10, newPerDay: 0, method: "review_only" };
    await writeHifzPlan(store.db, wirdPlan);
    await declareMemorizedPages(store.db, { pages: Array.from({ length: 20 }, (_, i) => i + 1), cycleDays: 10, now: atLocalTime(TODAY, 600) });
    const first = (await loadTodayWird(store.db, atLocalTime(TODAY, 600)))!;
    expect(first.todo).toHaveLength(2);
    const target = first.todo[0];
    const row = store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(target.cardId) as never;
    const tr = calculateReviewTransition({ card: row, rating: Rating.Good, reviewedAt: atLocalTime(TODAY, 610), reviewPolicy: pagePolicy("long_term.unverified", wirdPlan, DEFAULT_DECK_REVIEW_SETTINGS) });
    await persistReviewTransition({ db: store.db, cardId: target.cardId, transition: tr });
    const second = (await loadTodayWird(store.db, atLocalTime(TODAY, 620)))!;
    expect(second.todo.map((p) => p.cardId)).toEqual([first.todo[1].cardId]);
    expect(second.done.map((p) => p.cardId)).toEqual([target.cardId]);

    // Relearning page graded Again returns at 10m step, stays covered, and reports nextStepAt when step is later.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM user_settings;");
    const start = addDays(TODAY, -12);
    await writeHifzPlan(store.db, wirdPlan);
    await declareMemorizedPages(store.db, { pages: [1, 2], cycleDays: 10, now: atLocalTime(start, 600) });
    const gradeP = async (p: number, rating: Grade, at: Date) => {
      const c = (await loadPageCards(store.db, { today: localDateOf(at), plan: wirdPlan })).find((x) => x.page === p)!;
      return savePageGrade(store.db, { card: c.row, history: c.history, plan: wirdPlan, attempt: emptyAttempt(4), rating, firstToken: FIRST_TOKEN, session: null, durationMs: 60_000, now: at });
    };
    await gradeP(1, Rating.Good, atLocalTime(start, 610));
    expect((await loadTodayWird(store.db, atLocalTime(TODAY, 600)))!.todo.map((p) => p.page).sort()).toEqual([1, 2]);
    expect((await gradeP(1, Rating.Again, atLocalTime(TODAY, 610))).transition.updatedCard.state).toBe(State.Relearning);
    const due = (await loadTodayWird(store.db, atLocalTime(TODAY, 630)))!;
    expect(due.todo.map((p) => p.cardId)).toEqual([pageCardId(2), pageCardId(1)]);
    expect(due.done.map((p) => p.cardId)).toEqual([pageCardId(1)]);
    expect(due.total).toBe(2);
    expect(due.remainingMinutes).toBe(2 * due.minutesPerReviewPage);
    expect(due.daily.done.map((p) => p.cardId)).toEqual([pageCardId(1)]);

    // Later learning step reports nextStepAt until back in learn-ahead window.
    store.sql.prepare("UPDATE study_cards SET due = ? WHERE id = ?").run(atLocalTime(TODAY, 780).toISOString(), pageCardId(1));
    const waiting = (await loadTodayWird(store.db, atLocalTime(TODAY, 631)))!;
    expect(waiting.todo.map((p) => p.cardId)).toEqual([pageCardId(2)]);
    expect(waiting.nextStepAt).toEqual(atLocalTime(TODAY, 780));
    const back = (await loadTodayWird(store.db, atLocalTime(TODAY, 770)))!;
    expect(back.todo.map((p) => p.cardId)).toContain(pageCardId(1));
    expect(back.nextStepAt).toBeNull();

    const good = await gradeP(1, Rating.Good, atLocalTime(TODAY, 771));
    expect(localDateOf(new Date(good.transition.updatedCard.due)) > TODAY).toBe(true);
    const after = (await loadTodayWird(store.db, atLocalTime(TODAY, 780)))!;
    expect(after.todo.map((p) => p.cardId)).toEqual([pageCardId(2)]);
    expect(after.done.map((p) => p.cardId)).toEqual([pageCardId(1)]);
    expect(after.total).toBe(2);
  });

  it("writes starting limits on first setup for page/ayah plans, respects edits, prior reviews and existing settings", async () => {
    seedTwoPages();
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [1, 2], memorizedJuz: [], now });
    expect(await limits(RETENTION)).toEqual({ newCardsLimit: 0, dailyReviewLimit: 20 });
    expect(stored(AYAH_NEW_CARDS_LIMIT_KEY)).toBe("10");
    expect(await limits(SMART_DECK_IDS.mutashabihat)).toEqual({ newCardsLimit: 5, dailyReviewLimit: 20 });
    expect(await limits(SMART_DECK_IDS.similarTails)).toEqual({ newCardsLimit: 0, dailyReviewLimit: 20 });
    expect([stored(`review_settings_${SMART_DECK_IDS.qiraat}`), stored(`review_settings_${SMART_DECK_IDS.reasonsOfRevelation}`), stored("review_settings_meanings")]).toEqual([null, null, null]);
    expect(await limits("meanings")).toEqual({ newCardsLimit: 5, dailyReviewLimit: DEFAULT_DECK_DAILY_REVIEW_LIMIT });
    for (const id of [RETENTION, SMART_DECK_IDS.mutashabihat, SMART_DECK_IDS.similarTails]) {
      expect(JSON.parse(String(lastQueued(`review_settings_${id}`)!.value))).toMatchObject(await limits(id));
    }
    expect(lastQueued(AYAH_NEW_CARDS_LIMIT_KEY)).toMatchObject({ value: "10" });

    // Later setup keeps smart deck limits & AYAH_NEW_CARDS_LIMIT_KEY, updates meanings rate for pace, no-op on same pace.
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.mutashabihat, { ...(await readDeckReviewSettings(store.db, SMART_DECK_IDS.mutashabihat)), newCardsLimit: 15 });
    const qCount = (rowId: string) => (store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE row_id = ?").get(rowId) as { n: number }).n;
    const smartQ = () => (store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE row_id LIKE 'review_settings_%' AND row_id != 'review_settings_meanings'").get() as { n: number }).n;
    const beforeSmart = smartQ();
    const beforeMeanings = qCount("review_settings_meanings");
    await applyHifzSetup(store.db, { plan: applyPreset(DEFAULT_HIFZ_PLAN, "full_time"), memorizedSurahs: [1, 2], memorizedJuz: [], now: new Date(now.getTime() + 60_000) });
    expect(await limits(SMART_DECK_IDS.mutashabihat)).toEqual({ newCardsLimit: 15, dailyReviewLimit: 20 });
    expect(await limits(SMART_DECK_IDS.similarTails)).toEqual({ newCardsLimit: 0, dailyReviewLimit: 20 });
    expect(stored(AYAH_NEW_CARDS_LIMIT_KEY)).toBe("10");
    expect(smartQ()).toBe(beforeSmart);
    expect((await limits("meanings")).newCardsLimit).toBe(10);
    expect(qCount("review_settings_meanings")).toBe(beforeMeanings + 1);
    await applyHifzSetup(store.db, { plan: applyPreset(DEFAULT_HIFZ_PLAN, "full_time"), memorizedSurahs: [1, 2], memorizedJuz: [], now: new Date(now.getTime() + 120_000) });
    expect(qCount("review_settings_meanings")).toBe(beforeMeanings + 1);

    // Fresh DB: ayah review starts at pace's new-card limit with only retention rows.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM user_settings; DELETE FROM sync_queue;");
    await applyHifzSetup(store.db, { plan: shortSurahs, memorizedSurahs: [1, 2], memorizedJuz: [], now });
    expect(await limits(RETENTION)).toEqual({ newCardsLimit: 5, dailyReviewLimit: 10 });
    expect(await getDeckTodayStats(store.db, RETENTION, await readDeckReviewSettings(store.db, RETENTION))).toMatchObject({ newCount: 5, dueCount: 0, heldBack: 0, total: 7 });
    expect(store.sql.prepare("SELECT deck_id, COUNT(*) AS n FROM study_cards GROUP BY deck_id").all()).toEqual([{ deck_id: RETENTION, n: 5 }]);

    // Fresh DB with prior review: keeps defaults except stopping retention new cards.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM user_settings; DELETE FROM sync_queue;");
    store.sql.prepare("INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at) VALUES ('1:1', 3, 2, ?, 1, 1, 0, 1, ?)").run(now.toISOString(), new Date(now.getTime() - DAY).toISOString());
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [1, 2], memorizedJuz: [], now });
    expect(await limits(RETENTION)).toEqual({ newCardsLimit: 0, dailyReviewLimit: DEFAULT_DECK_DAILY_REVIEW_LIMIT });
    expect(stored(AYAH_NEW_CARDS_LIMIT_KEY)).toBe(String(DEFAULT_DECK_NEW_CARD_LIMIT));
    for (const id of Object.values(SMART_DECK_IDS).filter((x) => x !== RETENTION)) expect(stored(`review_settings_${id}`)).toBeNull();

    // Preserves pre-existing stored deck settings while lightening others.
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM user_settings; DELETE FROM sync_queue;");
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.qiraat, { newCardsLimit: 15, dailyReviewLimit: 50 });
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [1, 2], memorizedJuz: [], now });
    expect(await limits(SMART_DECK_IDS.qiraat)).toEqual({ newCardsLimit: 15, dailyReviewLimit: 50 });
    expect(await limits(SMART_DECK_IDS.mutashabihat)).toEqual({ newCardsLimit: 5, dailyReviewLimit: 20 });
  });

  it("persists meanings choices minimally and manages the full-hafiz flag (SPEC 3.6, 3.7)", async () => {
    store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES ('ui_language', 'en', ?)").run(now.toISOString());
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [], meanings: { inDailyStudy: true, language: "en", languagePicked: false, level: null }, now });
    expect(store.sql.prepare("SELECT row_id FROM sync_queue WHERE row_id IN ('habit_study_meanings', ?, ?)").all(MEANINGS_SETTING_KEYS.language, MEANINGS_SETTING_KEYS.level)).toEqual([]);
    expect([stored("habit_study_meanings"), stored(MEANINGS_SETTING_KEYS.language)]).toEqual([null, null]);

    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [], meanings: { inDailyStudy: true, language: "en", languagePicked: true, level: null }, now });
    expect(stored(MEANINGS_SETTING_KEYS.language)).toBe("en");

    const meaningsSetup = { inDailyStudy: false, language: "ar", languagePicked: true, level: 2 } as const;
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [], meanings: meaningsSetup, now });
    expect([stored("habit_study_meanings"), stored(MEANINGS_SETTING_KEYS.language), stored(MEANINGS_SETTING_KEYS.level)]).toEqual(["false", "ar", "2"]);
    const mQueued = () => (store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE row_id IN ('habit_study_meanings', ?, ?)").get(MEANINGS_SETTING_KEYS.language, MEANINGS_SETTING_KEYS.level) as { n: number }).n;
    const before = mQueued();
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [], meanings: { ...meaningsSetup, level: null }, now });
    expect([mQueued(), stored(MEANINGS_SETTING_KEYS.level)]).toEqual([before, "2"]);
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [], now });
    expect([mQueued(), stored("habit_study_meanings")]).toEqual([before, "false"]);

    // Full-hafiz flag over 604 pages.
    const ins = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (2, ?, 'x', 'x', 'x', ?)");
    for (let p = 1; p <= 604; p += 1) ins.run(p, p);
    const allJuz = Array.from({ length: 30 }, (_, i) => i + 1);
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [30], now });
    expect([stored("habit_declared_whole_quran"), stored("habit_study_qiraat")]).toEqual(["false", null]);
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: allJuz, now });
    expect([stored("habit_declared_whole_quran"), stored("habit_study_qiraat"), stored("habit_study_reasons")]).toEqual(["true", "on", "on"]);
    expect((await readDeckReviewSettings(store.db, SMART_DECK_IDS.qiraat)).newCardsLimit).toBe(DEFAULT_DECK_NEW_CARD_LIMIT);
    await applyHifzSetup(store.db, { plan: pagePlan, memorizedSurahs: [], memorizedJuz: [], now });
    expect(stored("habit_declared_whole_quran")).toBe("true");
  });
});

describe("switching the recitation unit and cross-device reconciliation (UNIT-02, 7.6)", () => {
  let store: OutboxDatabase;
  const devices: OutboxDatabase[] = [];
  const now = atLocalTime(TODAY, 9 * 60);
  const pagePlan: HifzPlan = { ...DEFAULT_HIFZ_PLAN, unit: "page" };
  const ayahPlan: HifzPlan = { ...DEFAULT_HIFZ_PLAN, unit: "ayah" };
  const days = (count: number) => new Date(now.getTime() + count * DAY).toISOString();
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

  function insertCard(id: string, v: { state: number; stability: number; difficulty: number; due: string; lastReview: string | null; suspendedAt: string | null }) {
    store.sql
      .prepare(
        `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses,
           state, last_review, suspended_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 0, ?, ?, ?, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
      )
      .run(id, RETENTION, v.due, v.stability, v.difficulty, v.state === 0 ? 0 : 3, v.state, v.lastReview, v.suspendedAt);
  }
  const reviewed = (id: string, v: { stability: number; difficulty: number; due: string; lastReview: string; suspendedAt?: string }) =>
    insertCard(id, { state: 2, suspendedAt: null, ...v });

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const ins = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, 'x', 'x', 'x', ?)");
    for (const n of [1, 2, 3, 4]) ins.run(1, n, 1);
    for (const n of [1, 2, 3]) ins.run(2, n, 2);
    reviewed("1:1", { stability: 2, difficulty: 3, due: days(5), lastReview: days(-10) });
    reviewed("1:2", { stability: 8, difficulty: 4, due: days(1), lastReview: days(-3) });
    reviewed("1:3", { stability: 12, difficulty: 6, due: days(20), lastReview: days(-1) });
    reviewed("1:4", { stability: 40, difficulty: 7, due: days(9), lastReview: days(-20), suspendedAt: USER_SUSPENDED_AT });
    reviewed("2:1", { stability: 5, difficulty: 5, due: days(2), lastReview: days(-2) });
    reviewed("2:2", { stability: 6, difficulty: 5, due: days(3), lastReview: days(-2) });
    insertCard("2:3", { state: 0, stability: 0, difficulty: 0, due: days(0), lastReview: null, suspendedAt: null });
    await writeHifzPlan(store.db, ayahPlan);
    await writeDeckReviewSettings(store.db, RETENTION, { ...(await readDeckReviewSettings(store.db, RETENTION)), newCardsLimit: 7 });
  });

  afterEach(async () => {
    for (const device of devices.splice(0)) await device.close();
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  const rowOf = (device: OutboxDatabase, id: string) => device.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(id) as unknown as StudyCardRow;
  const cardRow = (id: string) => rowOf(store, id);
  const suspendedAt = (id: string) => cardRow(id).suspended_at;
  const newCardsLimit = async () => (await readDeckReviewSettings(store.db, RETENTION)).newCardsLimit;
  const lastQueued = (table: string, rowId: string): Record<string, unknown> | null => {
    const r = store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = ? AND row_id = ? ORDER BY id DESC LIMIT 1").get(table, rowId) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : null;
  };
  const setup = (p: HifzPlan, at = now) => applyHifzSetup(store.db, { plan: p, memorizedSurahs: [1, 2], memorizedJuz: [], now: at });

  it("migrates reviewed ayahs to a page card, declares incomplete pages, switches round-trip and preserves manual resumes", async () => {
    await expect(setup(pagePlan)).resolves.toEqual({ declaredPages: 1, migratedPages: 1 });
    expect(cardRow(pageCardId(1))).toMatchObject({
      stability: 10,
      difficulty: 5,
      due: days(1),
      last_review: days(-1),
      scheduled_days: 2,
      state: 2,
      tier: "manzil",
      suspended_at: null,
    });
    for (const id of ["1:1", "1:2", "1:3"]) {
      expect(suspendedAt(id)).toBe(UNIT_SWITCH_SUSPENDED_AT);
      expect(lastQueued("study_cards", id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT });
    }
    expect([suspendedAt("1:4"), lastQueued("study_cards", "1:4")]).toEqual([USER_SUSPENDED_AT, null]);
    expect(cardRow(pageCardId(2))).toMatchObject({ state: 0, stability: 0, tier: "manzil.unverified" });
    for (const id of ["2:1", "2:2", "2:3"]) expect(suspendedAt(id)).toBeNull();
    expect(await newCardsLimit()).toBe(0);
    expect(lastQueued("study_cards", pageCardId(1))).toMatchObject({ stability: 10, difficulty: 5, due: days(1), state: 2, tier: "manzil" });
    expect(JSON.parse(String(lastQueued("user_settings", `review_settings_${RETENTION}`)?.value))).toMatchObject({ newCardsLimit: 0 });

    // Migrated vs declared metadata & syncability.
    const cards = await loadPageCards(store.db, { today: TODAY, plan: pagePlan });
    const migrated = cards.find((c) => c.page === 1)!;
    expect(migrated).toMatchObject({ tier: "long_term", history: { declared: false, fromAyahReviews: true, grades: [] } });
    expect(isMemorized(migrated)).toBe(true);
    expect(toPlanPage(migrated, TODAY, now).lastReviewDate).toBe(localDateOf(new Date(migrated.row.last_review!)));
    expect(isSyncableUserSetting(AYAH_NEW_CARDS_LIMIT_KEY)).toBe(true);
    const declared = cards.find((c) => c.page === 2)!;
    expect(declared).toMatchObject({ tier: "long_term.unverified", history: { declared: true, fromAyahReviews: false } });
    expect(isMemorized(declared)).toBe(false);

    // Plan edit or page->half keeps manual resume.
    store.sql.prepare("UPDATE study_cards SET suspended_at = NULL WHERE id = '1:2'").run();
    await expect(setup({ ...pagePlan, dailyBudgetMin: 45 }, minutes(1))).resolves.toMatchObject({ migratedPages: 0 });
    expect(suspendedAt("1:2")).toBeNull();
    await setup({ ...pagePlan, unit: "half" }, minutes(2));
    expect(suspendedAt("1:2")).toBeNull();

    // Switch back to ayah restores suspended ayahs + limit, suspends pages; switching back restores kept page cards.
    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = '1:2'").run(UNIT_SWITCH_SUSPENDED_AT);
    const later = new Date(now.getTime() + 2 * DAY);
    await setup(ayahPlan, later);
    for (const id of ["1:1", "1:2", "1:3"]) {
      expect(suspendedAt(id)).toBeNull();
      expect(lastQueued("study_cards", id)).toMatchObject({ suspended_at: null });
    }
    expect(cardRow("1:2")).toMatchObject({ stability: 8, due: days(1) });
    expect(suspendedAt("1:4")).toBe(USER_SUSPENDED_AT);
    expect(await newCardsLimit()).toBe(7);
    expect(JSON.parse(String(lastQueued("user_settings", `review_settings_${RETENTION}`)?.value))).toMatchObject({ newCardsLimit: 7 });
    expect(store.sql.prepare("SELECT 1 FROM user_settings WHERE key = ?").get(AYAH_NEW_CARDS_LIMIT_KEY)).toBeUndefined();
    expect(cardRow(pageCardId(1))).toMatchObject({ stability: 10, deleted_at: null, suspended_at: UNIT_SWITCH_SUSPENDED_AT });
    expect(lastQueued("study_cards", pageCardId(1))).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT });
    expect(cardRow(pageCardId(2))).toMatchObject({ deleted_at: null, suspended_at: UNIT_SWITCH_SUSPENDED_AT });

    await expect(setup(pagePlan, new Date(later.getTime() + DAY))).resolves.toMatchObject({ migratedPages: 0 });
    expect(cardRow(pageCardId(1))).toMatchObject({ stability: 10, due: days(1), suspended_at: null });
    expect(cardRow(pageCardId(2))).toMatchObject({ tier: "manzil.unverified", suspended_at: null });
    for (const id of ["1:1", "1:2", "1:3"]) expect(suspendedAt(id)).toBe(UNIT_SWITCH_SUSPENDED_AT);
    expect(await newCardsLimit()).toBe(0);
  });

  it("suspends half/seam cards in ayah review, keeps known pages, handles unreviewed declared pages, default limit fallback and rollback", async () => {
    // Atomic rollback mid-switch.
    store.failQueueInsert(3);
    await expect(setup(pagePlan)).rejects.toThrow("Synthetic sync_queue write failure");
    expect((await readHifzPlan(store.db))?.unit).toBe("ayah");
    expect(store.sql.prepare("SELECT 1 FROM study_cards WHERE id = ?").get(pageCardId(1))).toBeUndefined();
    for (const id of ["1:1", "1:2", "1:3"]) expect(suspendedAt(id)).toBeNull();
    expect(await newCardsLimit()).toBe(7);

    // Declared unreviewed page 1 inherits reviewed ayahs' schedule while keeping created_at.
    store.failQueueInsert(Number.MAX_SAFE_INTEGER);
    await declareMemorizedPages(store.db, { pages: [1], cycleDays: 30, now: new Date(now.getTime() - 5 * DAY) });
    const declared = cardRow(pageCardId(1));
    expect(declared).toMatchObject({ state: 0, tier: "manzil.unverified" });
    await expect(setup(pagePlan)).resolves.toMatchObject({ migratedPages: 1 });
    expect(cardRow(pageCardId(1))).toMatchObject({ stability: 10, difficulty: 5, due: days(1), state: 2, tier: "manzil", created_at: declared.created_at });
    expect(lastQueued("study_cards", pageCardId(1))).toMatchObject({ stability: 10, tier: "manzil" });

    // Sets page, half-page and seam aside in ayah review while preserving user-suspended page 4, and brings all back.
    await declareMemorizedPages(store.db, { pages: [3, 4], cycleDays: 1, now });
    expect((await loadTodayWird(store.db, now))!.todo.length).toBeGreaterThan(0);
    for (const id of ["half:madani15:3:b", "seam:madani15:3"]) {
      store.sql
        .prepare("INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, created_at, updated_at) VALUES (?, 'hifz-pages', ?, 1, 5, 0, 0, 1, 1, 1, 3, ?, ?)")
        .run(id, now.toISOString(), now.toISOString(), now.toISOString());
    }
    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = ?").run(USER_SUSPENDED_AT, pageCardId(4));
    await setup(ayahPlan, minutes(1));
    for (const id of [pageCardId(1), pageCardId(2), pageCardId(3), "half:madani15:3:b", "seam:madani15:3"]) {
      expect(suspendedAt(id)).toBe(UNIT_SWITCH_SUSPENDED_AT);
      expect(lastQueued("study_cards", id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT });
    }
    expect(suspendedAt(pageCardId(4))).toBe(USER_SUSPENDED_AT);
    expect((await loadTodayWird(store.db, minutes(1)))!).toMatchObject({ todo: [], done: [], total: 0 });
    expect(await loadDueRemediation(store.db, new Date(now.getTime() + DAY))).toEqual([]);

    // Known pages include switch-suspended page 1, exclude user-suspended page 4; live synced page 5 still produces no wird in ayah review.
    const known = await readMemorizedPageNumbers(store.db);
    expect([known.has(1), known.has(4)]).toEqual([true, false]);
    await declareMemorizedPages(store.db, { pages: [5], cycleDays: 1, now: minutes(2) });
    expect(suspendedAt(pageCardId(5))).toBeNull();
    expect((await loadTodayWird(store.db, minutes(2)))!).toMatchObject({ todo: [], total: 0 });

    // Switching back to page review builds today's wird even though today's list started in ayah review.
    await setup(pagePlan, minutes(3));
    for (const id of [pageCardId(1), pageCardId(2), pageCardId(3), "half:madani15:3:b", "seam:madani15:3"]) expect(suspendedAt(id)).toBeNull();
    expect(suspendedAt(pageCardId(4))).toBe(USER_SUSPENDED_AT);
    const afterWird = (await loadTodayWird(store.db, minutes(4)))!;
    expect(afterWird.total).toBeGreaterThan(0);
    expect(afterWird.daily.review.map((p) => p.cardId)).toEqual(expect.arrayContaining(afterWird.todo.map((p) => p.cardId)));
    expect(afterWird.todo.length).toBe(afterWird.daily.review.length);

    // Fallback default new-card limit when switching to ayah from 0 without stored AYAH_NEW_CARDS_LIMIT_KEY.
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(AYAH_NEW_CARDS_LIMIT_KEY);
    await writeDeckReviewSettings(store.db, RETENTION, { ...(await readDeckReviewSettings(store.db, RETENTION)), newCardsLimit: 0 });
    await setup(ayahPlan, minutes(5));
    expect(await newCardsLimit()).toBe(DEFAULT_DECK_NEW_CARD_LIMIT);
  });

  it("reconciles synced plan changes, restore marks, no-op states and losing-switch suspensions", async () => {
    const cardsAndQueue = () => ({
      cards: store.sql.prepare("SELECT * FROM study_cards ORDER BY id").all(),
      queued: (store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue").get() as { n: number }).n,
    });
    const expectNoOp = async (at: Date) => {
      expect(await unitReconcileNeeded(store.db)).toBe(false);
      const before = cardsAndQueue();
      await store.db.withTransactionAsync((tx) => reconcileUnitAfterSync(tx, at));
      expect(cardsAndQueue()).toEqual(before);
    };

    // Switch -> ayah -> page -> reset 1:3 -> page: reconcile stays a no-op throughout.
    await setup(pagePlan);
    await setup(ayahPlan, minutes(1));
    for (const id of ["1:1", "1:2", "1:3"]) expect(cardRow(id)).toMatchObject({ suspended_at: null, buried_until: UNIT_SWITCH_RESUMED_BURIED_UNTIL });
    expect(cardRow(pageCardId(1))).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
    await expectNoOp(minutes(2));

    await setup(pagePlan, minutes(3));
    expect(cardRow(pageCardId(1))).toMatchObject({ suspended_at: null, buried_until: UNIT_SWITCH_RESUMED_BURIED_UNTIL });
    for (const id of ["1:1", "1:2", "1:3"]) expect(cardRow(id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
    await expectNoOp(minutes(4));

    // Restoring losing switch marks with alternate ISO offset format.
    store.sql.prepare("UPDATE study_cards SET suspended_at = NULL, buried_until = ? WHERE id = '1:1'").run(UNIT_SWITCH_RESUMED_BURIED_UNTIL);
    store.sql.prepare("UPDATE study_cards SET suspended_at = NULL, buried_until = '1970-01-01T00:00:00+00:00' WHERE id = '1:2'").run();
    store.sql.prepare("UPDATE study_cards SET suspended_at = '1970-01-01T00:00:00+00:00' WHERE id = ?").run(pageCardId(1));
    expect(await unitReconcileNeeded(store.db)).toBe(true);
    await store.db.withTransactionAsync((tx) => markUnitAppliedFromPlan(tx, minutes(5)));
    for (const id of ["1:1", "1:2"]) {
      expect(cardRow(id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
      expect(lastQueued("study_cards", id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
    }
    expect(cardRow(pageCardId(1))).toMatchObject({ suspended_at: null, buried_until: UNIT_SWITCH_RESUMED_BURIED_UNTIL });
    for (const id of ["2:1", "2:2", "2:3"]) expect(suspendedAt(id)).toBeNull();
    expect(await unitReconcileNeeded(store.db)).toBe(false);

    // Losing switch on page plan sets page aside -> reconcile brings it back while keeping ayah cards suspended.
    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = ?").run(UNIT_SWITCH_SUSPENDED_AT, pageCardId(1));
    await store.db.withTransactionAsync((tx) => reconcileUnitAfterSync(tx, minutes(6)));
    expect([suspendedAt(pageCardId(1)), suspendedAt("1:1")]).toEqual([null, UNIT_SWITCH_SUSPENDED_AT]);

    // Synced ayah plan aligns cards & second pass queues nothing; losing switch ayah suspensions cleared preserving 1:4.
    await writeHifzPlan(store.db, { ...ayahPlan, dailyBudgetMin: 50 });
    await store.db.withTransactionAsync((tx) => reconcileUnitAfterSync(tx, minutes(7)));
    expect([suspendedAt("1:1"), suspendedAt(pageCardId(1))]).toEqual([null, UNIT_SWITCH_SUSPENDED_AT]);
    await expectNoOp(minutes(8));

    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id IN ('1:1', '1:2')").run(UNIT_SWITCH_SUSPENDED_AT);
    await store.db.withTransactionAsync((tx) => reconcileUnitAfterSync(tx, minutes(9)));
    expect([suspendedAt("1:1"), suspendedAt("1:2"), suspendedAt("1:4")]).toEqual([null, null, USER_SUSPENDED_AT]);
    expect(lastQueued("study_cards", "1:1")).toMatchObject({ suspended_at: null });

    // Resetting 1:3 drops resume mark on switch back to page review.
    await resetStudyCardProgress(store.db, RETENTION, "1:3");
    await setup(pagePlan, minutes(10));
    for (const id of ["1:1", "1:2", "1:3"]) expect(cardRow(id)).toMatchObject({ suspended_at: null, buried_until: null });
    await expectNoOp(minutes(11));
  });

  describe("two-device losing switch conflict resolution", () => {
    const FAR = "2100-01-01T00:00:00.000Z";
    const rowsOf = (d: OutboxDatabase, table: string) => d.sql.prepare(`SELECT * FROM ${table}`).all() as Record<string, SQLInputValue>[];
    const putRow = (d: OutboxDatabase, table: string, row: Record<string, SQLInputValue>) => {
      const cols = Object.keys(row);
      d.sql.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...Object.values(row));
    };
    async function secondDevice(): Promise<OutboxDatabase> {
      const d = await openOutboxDatabase();
      devices.push(d);
      for (const table of ["quran_text", "study_cards", "user_settings"]) for (const r of rowsOf(store, table)) putRow(d, table, r);
      return d;
    }
    function pullCards(to: OutboxDatabase, from: OutboxDatabase) {
      for (const r of rowsOf(from, "study_cards")) {
        const local = to.sql.prepare("SELECT updated_at FROM study_cards WHERE id = ?").get(r.id) as { updated_at: string } | undefined;
        if (!local || Date.parse(local.updated_at) < Date.parse(String(r.updated_at))) putRow(to, "study_cards", r);
      }
    }
    const reconcileAsSync = async (d: OutboxDatabase, at: Date) => {
      if (await unitReconcileNeeded(d.db)) await d.db.withTransactionAsync((tx) => reconcileUnitAfterSync(tx, at));
    };
    const ayahQueue = async (d: OutboxDatabase) => (await getDueCardsForReview(d.db, RETENTION, { dueUntil: FAR, limit: 100 })).map((c) => c.id).sort();
    const activePages = (d: OutboxDatabase) =>
      d.sql.prepare("SELECT id FROM study_cards WHERE deck_id = ? AND suspended_at IS NULL AND deleted_at IS NULL ORDER BY id").all(HIFZ_PAGES_DECK_ID).map((c) => c.id);

    it("leaves only page review active when a page plan edit beats a switch to ayah review", async () => {
      await setup(pagePlan);
      const deviceB = await secondDevice();
      await applyHifzSetup(deviceB.db, { plan: ayahPlan, memorizedSurahs: [1, 2], memorizedJuz: [], now: minutes(1) });
      expect(rowOf(deviceB, "1:1")).toMatchObject({ suspended_at: null, buried_until: UNIT_SWITCH_RESUMED_BURIED_UNTIL });
      await setStudyCardSuspended(store.db, RETENTION, "1:2", false);
      expect(rowOf(store, "1:2")).toMatchObject({ suspended_at: null, buried_until: null });
      const edited = { ...pagePlan, dailyBudgetMin: 45 };
      await setup(edited, minutes(3));

      pullCards(store, deviceB);
      expect(await unitReconcileNeeded(store.db)).toBe(true);
      await reconcileAsSync(store, minutes(4));
      expect(await ayahQueue(store)).toEqual(["1:2", "2:1", "2:2", "2:3"]);
      expect((await loadTodayWird(store.db, minutes(4)))!.total).toBeGreaterThan(0);
      expect(activePages(store)).toEqual([pageCardId(1), pageCardId(2)]);
      for (const id of ["1:1", "1:3"]) {
        expect(rowOf(store, id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
        expect(lastQueued("study_cards", id)).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
      }
      expect(rowOf(store, "1:4").suspended_at).toBe(USER_SUSPENDED_AT);
      expect(await unitReconcileNeeded(store.db)).toBe(false);

      await writeHifzPlan(deviceB.db, edited);
      pullCards(deviceB, store);
      await reconcileAsSync(deviceB, minutes(5));
      const queueB = await ayahQueue(deviceB);
      for (const id of ["1:1", "1:3"]) expect(queueB).not.toContain(id);
      expect((await loadTodayWird(deviceB.db, minutes(5)))!.total).toBeGreaterThan(0);
      expect(activePages(deviceB)).toEqual([pageCardId(1), pageCardId(2)]);
      expect(await unitReconcileNeeded(deviceB.db)).toBe(false);
    });

    it("leaves only ayah review active when an ayah plan edit beats a switch to page review", async () => {
      await setup(pagePlan);
      await setup(ayahPlan, minutes(1));
      const deviceB = await secondDevice();
      await applyHifzSetup(deviceB.db, { plan: pagePlan, memorizedSurahs: [1, 2], memorizedJuz: [], now: minutes(2) });
      expect(rowOf(deviceB, pageCardId(1))).toMatchObject({ suspended_at: null, buried_until: UNIT_SWITCH_RESUMED_BURIED_UNTIL });
      await setStudyCardSuspended(store.db, HIFZ_PAGES_DECK_ID, pageCardId(2), false);
      const edited = { ...ayahPlan, dailyBudgetMin: 45 };
      await setup(edited, minutes(3));

      pullCards(store, deviceB);
      expect(await unitReconcileNeeded(store.db)).toBe(true);
      await reconcileAsSync(store, minutes(4));
      expect(activePages(store)).toEqual([pageCardId(2)]);
      expect(rowOf(store, pageCardId(1))).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT, buried_until: null });
      expect(lastQueued("study_cards", pageCardId(1))).toMatchObject({ suspended_at: UNIT_SWITCH_SUSPENDED_AT });
      expect(await ayahQueue(store)).toEqual(expect.arrayContaining(["1:1", "1:2", "1:3"]));
      expect(await unitReconcileNeeded(store.db)).toBe(false);

      await writeHifzPlan(deviceB.db, edited);
      pullCards(deviceB, store);
      await reconcileAsSync(deviceB, minutes(5));
      expect(activePages(deviceB)).toEqual([]);
      expect(await ayahQueue(deviceB)).toEqual(expect.arrayContaining(["1:1", "1:2", "1:3"]));
      expect(await unitReconcileNeeded(deviceB.db)).toBe(false);
    });
  });
});
