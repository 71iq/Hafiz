/**
 * Engagement spec v4, 6.6 (WP-19): the long-term records, roadmap, pace, revision cycle and the
 * surahs ready for prayer, and the M-20 month rows.
 */
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { parseHabitSettings } from "@/lib/habit/settings";
import type { PageCard } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN } from "@/lib/hifz/plan";
import { pagesOfJuz } from "@/lib/hifz/units";
import { readEngagementLog } from "@/lib/engagement/log";
import {
  endedMonthOf,
  hijriYearRecord,
  monthsMetFrom,
  progressRecordsOf,
  recordEndedMonth,
} from "@/lib/engagement/records";
import { prayerReadySurahs, revisionCycleOf, roadmapOf } from "@/lib/engagement/roadmap";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import {
  answerShawwal,
  isEidDay,
  reasonEchoDue,
  recapFiguresOf,
  recentAnniversary,
  seasonCardOf,
  seasonLinesOf,
  shareText,
  weeklyNoteOf,
} from "@/lib/engagement/long-term";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";

jest.mock("@/lib/hifz/pages", () => {
  const actual = jest.requireActual("@/lib/hifz/pages");
  return {
    ...actual,
    // Recall by page for the prayer-ready band; the FSRS state itself is the learning owner's.
    toPlanPage: (card: { page: number; recall?: number }) => ({ page: card.page, retrievability: card.recall ?? 0.95 }),
  };
});

const done = (date: LocalDate, status: HabitDay["status"] = "done"): HabitDay => ({
  localDate: date,
  status,
  fullMet: false,
});
const run = (first: LocalDate, count: number) =>
  Array.from({ length: count }, (_, index) => done(addDays(first, index)));

describe("records (6.6, D-04)", () => {
  it("counts months met from the celebration keys only", () => {
    const months = monthsMetFrom([
      "habit_celebrated_g:2026-10_met",
      "habit_celebrated_h:1448-05_met",
      "habit_celebrated_life_100",
      "habit_celebrated_2026-11-01_30",
      "habit_celebrated_g:2026-10_met",
    ]);
    expect([...months].sort()).toEqual(["g:2026-10", "h:1448-05"]);
  });

  const goalSettings = (setupDate: LocalDate, goal: string | null = "80") =>
    parseHabitSettings(
      new Map([["habit_month_calendar", "gregorian"], ...(goal === null ? [] : ([["habit_month_goal", goal]] as [string, string][]))]),
      setupDate,
    );

  it("adds the current month once it is met, and full weeks follow the week start", () => {
    const days = run("2026-11-01", 17);
    const records = progressRecordsOf({
      days,
      today: "2026-11-17",
      weekStart: 1,
      celebrated: ["habit_celebrated_g:2026-10_met"],
      // 60 percent of November's 30 planned days is 18: not met on the 17th, met on the 18th.
      settings: goalSettings("2026-11-01", "60"),
      language: "en",
      hijri: () => null,
    });
    expect(records).toEqual({ fullWeeks: 2, monthsMet: 1, monthsEnded: 0, hijriYear: null });
    const met = progressRecordsOf({
      days: run("2026-11-01", 18),
      today: "2026-11-18",
      weekStart: 1,
      celebrated: ["habit_celebrated_g:2026-10_met"],
      settings: goalSettings("2026-11-01", "60"),
      language: "en",
      hijri: () => null,
    });
    expect(met.monthsMet).toBe(2);
  });

  it("GR1-01: counts ended months that met the goal from the synced days, not only celebrated ones", () => {
    // Set up in August, before any celebration key existed: August and September kept every day,
    // October 10 days of 31 (below 80 percent), November not ended.
    const days = [...run("2026-08-01", 61), ...run("2026-10-01", 10), ...run("2026-11-01", 3)];
    const records = progressRecordsOf({
      days,
      today: "2026-11-03",
      weekStart: 1,
      celebrated: ["habit_celebrated_g:2026-09_met"],
      settings: goalSettings("2026-08-01"),
      language: "en",
      hijri: () => null,
    });
    expect([records.monthsMet, records.monthsEnded]).toEqual([2, 3]);
    // With the goal off, no share judges an ended month: only the celebrated one counts.
    const off = progressRecordsOf({
      days,
      today: "2026-11-03",
      weekStart: 1,
      celebrated: ["habit_celebrated_g:2026-09_met"],
      settings: goalSettings("2026-08-01", "off"),
      language: "en",
      hijri: () => null,
    });
    expect([off.monthsMet, off.monthsEnded]).toEqual([1, 0]);
  });

  it("GR1-01: counts months in one calendar when celebration keys came from the other", () => {
    // Umm al-Qura: Safar 1448 starts 2026-07-15, Rabi I 08-14, Rabi II 09-12, Jumada I 10-12, Jumada II 11-11.
    // An Arabic-UI user (calendar unset, so Hijri) kept every day and celebrated four Hijri months.
    const days = run("2026-07-15", 121);
    const celebrated = ["02", "03", "04", "05"].map((month) => `habit_celebrated_h:1448-${month}_met`);
    const settings = parseHabitSettings(new Map([["habit_month_goal", "80"]]), "2026-07-15");
    const view = (language: "en" | "ar") =>
      progressRecordsOf({ days, today: "2026-11-12", weekStart: 1, celebrated, settings, language, hijri: () => null });
    // English backfills July to October in Gregorian; each Hijri key falls in one of those, so 4, not 8.
    expect([view("en").monthsMet, view("en").monthsEnded]).toEqual([4, 4]);
    expect([view("ar").monthsMet, view("ar").monthsEnded]).toEqual([4, 4]);
    // A celebrated month in the other calendar still counts once when the backfill judged it unmet.
    const sparse = progressRecordsOf({
      days: run("2026-09-12", 30),
      today: "2026-11-12",
      weekStart: 1,
      celebrated: ["habit_celebrated_h:1448-04_met"],
      settings: parseHabitSettings(new Map([["habit_month_goal", "80"]]), "2026-09-01"),
      language: "en",
      hijri: () => null,
    });
    // September: 19 wird days of 30 planned, October 11 of 31, both under 80 percent; Rabi II counts as September.
    expect([sparse.monthsMet, sparse.monthsEnded]).toEqual([1, 2]);
  });

  it("counts this Hijri year's wird days from its first day only", () => {
    // A stub: 1 Muharram 1449 falls on 2027-06-06.
    const hijri = (date: LocalDate) =>
      date >= "2027-06-06" ? { year: 1449, month: 1, day: 1 } : { year: 1448, month: 12, day: 29 };
    const days = run("2027-06-01", 10);
    expect(hijriYearRecord(days, "2027-06-10", hijri)).toEqual({ year: 1449, count: 5 });
    expect(hijriYearRecord(days, "2027-06-10", () => null)).toBeNull();
  });
});

describe("M-20 month rows", () => {
  const settings = {
    ...parseHabitSettings(new Map()),
    monthGoal: 80,
    monthCalendar: "gregorian" as const,
    setupDate: "2026-10-01",
  };

  it("records the month that ended once, with whether its ring filled", async () => {
    const store = await openOutboxDatabase();
    try {
      const days = run("2026-11-01", 30);
      const ended = endedMonthOf({ days, today: "2026-12-02", settings, language: "en", hijri: () => null });
      expect(ended).toMatchObject({ id: "g:2026-11", met: true, count: 30, target: 24 });
      expect(await recordEndedMonth(store.db, ended, "2026-12-02")).toBe(true);
      expect(await recordEndedMonth(store.db, ended, "2026-12-03")).toBe(false);
      const rows = await readEngagementLog(store.db, { kinds: ["month"] });
      expect(rows.map((row) => [row.key, row.data.met])).toEqual([["g:2026-11", true]]);
    } finally {
      await store.close();
    }
  });

  it("has no ended month before the plan started", () => {
    const fresh = { ...settings, setupDate: "2026-12-01" };
    expect(
      endedMonthOf({ days: [], today: "2026-12-02", settings: fresh, language: "en", hijri: () => null }),
    ).toBeNull();
  });
});

describe("roadmap and pace (6.6)", () => {
  const plan = {
    ...DEFAULT_HIFZ_PLAN,
    method: "standard" as const,
    direction: "juz_amma_first" as const,
    unit: "page" as const,
  };
  const juz30 = pagesOfJuz(30);

  it("shows the current juz with memorized, in-progress and ahead pages in mushaf order", () => {
    // Juz 'Amma first starts at its last page: the last five pages are memorized.
    const memorized = new Set(juz30.slice(-5));
    const roadmap = roadmapOf({
      plan,
      memorized,
      partialLines: new Map([[juz30[juz30.length - 6], 6]]),
      recentNewLines: 0,
    })!;
    expect(roadmap).toMatchObject({ juz: 30, done: 5, total: 23, weeks: null });
    expect(roadmap.pages.map((page) => page.page)).toEqual(juz30);
    expect(roadmap.pages.filter((page) => page.state === "now").map((page) => page.page)).toEqual([
      juz30[juz30.length - 6],
    ]);
    expect(roadmap.pages.filter((page) => page.state === "ahead")).toHaveLength(17);
  });

  it("projects the juz from the last 28 days of new lines, only under 104 weeks and never for zero pace", () => {
    const memorized = new Set(juz30.slice(-5));
    // 18 pages left with 6 lines done: 18 × 15 − 6 = 264 lines. 56 lines in 28 days is 14 a week.
    const partialLines = new Map([[juz30[juz30.length - 6], 6]]);
    expect(roadmapOf({ plan, memorized, partialLines, recentNewLines: 56 })!.weeks).toBe(19);
    expect(roadmapOf({ plan, memorized, partialLines, recentNewLines: 1 })!.weeks).toBeNull();
    expect(roadmapOf({ plan, memorized, partialLines, recentNewLines: 0 })!.weeks).toBeNull();
    // Nearly done: at least one week, never zero.
    const almost = new Set(juz30.slice(1));
    expect(roadmapOf({ plan, memorized: almost, partialLines: new Map(), recentNewLines: 280 })!.weeks).toBe(1);
  });

  it("has no roadmap for review-only, Ottoman or ayah plans, or once every page is memorized", () => {
    const none = new Set<number>();
    const input = { memorized: none, partialLines: new Map(), recentNewLines: 10 };
    expect(roadmapOf({ ...input, plan: { ...plan, method: "review_only", newPerDay: 0 } })).toBeNull();
    expect(roadmapOf({ ...input, plan: { ...plan, method: "ottoman" } })).toBeNull();
    expect(roadmapOf({ ...input, plan: { ...plan, unit: "ayah" } })).toBeNull();
    const all = new Set(Array.from({ length: 604 }, (_, index) => index + 1));
    expect(roadmapOf({ ...input, memorized: all, plan })).toBeNull();
  });
});

const card = (
  page: number,
  tier: PageCard["tier"],
  grades: { date: LocalDate; rating: 1 | 2 | 3 | 4 }[],
  recall = 0.95,
): PageCard =>
  ({ page, tier, row: {} as never, history: { firstFluentDate: null, declared: true, grades }, recall }) as PageCard;

describe("revision cycle for a hafiz (LR-4 read from MST-04)", () => {
  it("counts long-term pages reviewed since the cycle start, and the cycle number", () => {
    const cards = [
      card(1, "long_term", [{ date: "2026-11-20", rating: 3 }]),
      card(2, "long_term", [{ date: "2026-11-01", rating: 3 }]),
      card(3, "long_term.needs_work", [{ date: "2026-11-15", rating: 2 }]),
      card(4, "recent", [{ date: "2026-11-21", rating: 3 }]),
    ];
    expect(
      revisionCycleOf({ cards, cycleStart: "2026-11-10", completedCycles: 2, today: "2026-11-21", pagesThisWeek: 9 }),
    ).toEqual({
      kind: "cycle",
      n: 3,
      covered: 2,
      total: 3,
    });
  });

  it("falls back to pages reviewed this week before any cycle starts", () => {
    expect(
      revisionCycleOf({ cards: [], cycleStart: null, completedCycles: 0, today: "2026-11-21", pagesThisWeek: 9 }),
    ).toEqual({
      kind: "week",
      pages: 9,
    });
  });
});

describe("surahs ready for prayer (6.6)", () => {
  const today = "2026-11-21";
  const spans = [
    { surah: 112, first: 604, last: 604, ayahs: 4 },
    { surah: 113, first: 604, last: 604, ayahs: 5 },
    { surah: 67, first: 562, last: 564, ayahs: 30 },
    { surah: 78, first: 582, last: 583, ayahs: 40 },
  ];
  const strong = (page: number) => card(page, "long_term", [{ date: "2026-11-15", rating: 3 }]);

  it("lists surahs whose every page was graded Good within 30 days and still recalls steadily", () => {
    const cards = [strong(604), strong(562), strong(563), strong(564), strong(582)];
    expect(prayerReadySurahs({ cards, spans, today, now: new Date() })).toEqual([67, 112, 113]);
  });

  it("leaves out a page last reviewed too long ago, graded Hard, or below the steady band", () => {
    expect(
      prayerReadySurahs({
        cards: [card(604, "long_term", [{ date: "2026-10-01", rating: 4 }])],
        spans,
        today,
        now: new Date(),
      }),
    ).toEqual([]);
    expect(
      prayerReadySurahs({
        cards: [card(604, "long_term", [{ date: "2026-11-20", rating: 2 }])],
        spans,
        today,
        now: new Date(),
      }),
    ).toEqual([]);
    expect(
      prayerReadySurahs({
        cards: [card(604, "long_term", [{ date: "2026-11-20", rating: 3 }], 0.8)],
        spans,
        today,
        now: new Date(),
      }),
    ).toEqual([]);
  });

  it("names at most five, the shortest first, in mushaf order", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      surah: 100 + index,
      first: 590 + index,
      last: 590 + index,
      ayahs: 10 + index,
    }));
    const cards = many.map((span) => strong(span.first));
    expect(prayerReadySurahs({ cards, spans: many, today, now: new Date() })).toEqual([100, 101, 102, 103, 104]);
  });
});

describe("weekly note (6.6)", () => {
  // 2026-11-16 is a Monday.
  const days = run("2026-11-09", 7);

  it("shows on the week-start day with last week's wird days, a full week and its row", () => {
    const note = weeklyNoteOf({ days, today: "2026-11-16", weekStart: 1, lifecycle: "LS-4", dismissedWeek: null })!;
    expect(note).toEqual({ week: "2026-11-09", wirdDays: 7, full: true, row: Array(7).fill(true), lines: true });
    const partial = weeklyNoteOf({
      days: days.slice(2),
      today: "2026-11-16",
      weekStart: 1,
      lifecycle: "LS-3",
      dismissedWeek: null,
    })!;
    expect(partial).toMatchObject({ wirdDays: 5, full: false, row: [false, false, true, true, true, true, true] });
  });

  it("is not shown on another day, in a lapse or return, or once closed; LS-2 gets the roadmap only", () => {
    const base = { days, weekStart: 1, dismissedWeek: null } as const;
    expect(weeklyNoteOf({ ...base, today: "2026-11-17", lifecycle: "LS-4" })).toBeNull();
    for (const lifecycle of ["LS-5", "LS-6", "LS-8", "LS-9", "LS-10"] as const) {
      expect(weeklyNoteOf({ ...base, today: "2026-11-16", lifecycle })).toBeNull();
    }
    expect(weeklyNoteOf({ ...base, today: "2026-11-16", lifecycle: "LS-4", dismissedWeek: "2026-11-09" })).toBeNull();
    expect(weeklyNoteOf({ ...base, today: "2026-11-16", lifecycle: "LS-2" })).toMatchObject({ lines: false });
  });
});

describe("reason echo (6.6)", () => {
  const days = run("2026-10-01", 60);
  const base = {
    reason: "For my mother",
    state: { hidden: false, shownOn: null },
    today: "2026-11-29",
    lifecycle: "LS-4" as const,
    days,
    child: false,
  };

  it("shows at most every 30 days, and all of the day it first shows", () => {
    expect(reasonEchoDue(base)).toBe(true);
    expect(reasonEchoDue({ ...base, state: { hidden: false, shownOn: "2026-11-29" } })).toBe(true);
    expect(reasonEchoDue({ ...base, state: { hidden: false, shownOn: "2026-11-01" } })).toBe(false);
    expect(reasonEchoDue({ ...base, state: { hidden: false, shownOn: "2026-10-30" } })).toBe(true);
    // Closed with X today: it stays closed for the rest of the day, and returns 30 days on.
    expect(reasonEchoDue({ ...base, state: { hidden: false, shownOn: base.today, closedOn: base.today } })).toBe(false);
  });

  it("never shows hidden, without a reason, for a child, in a lapse, or within 14 days of a return", () => {
    expect(reasonEchoDue({ ...base, state: { hidden: true, shownOn: null } })).toBe(false);
    expect(reasonEchoDue({ ...base, reason: "  " })).toBe(false);
    expect(reasonEchoDue({ ...base, child: true })).toBe(false);
    expect(reasonEchoDue({ ...base, lifecycle: "LS-5" })).toBe(false);
    // Away 10 days, back on the 20th: not before 14 days after the return.
    const returned = [...run("2026-10-01", 40), ...run("2026-11-20", 10)];
    expect(reasonEchoDue({ ...base, days: returned })).toBe(false);
    expect(reasonEchoDue({ ...base, days: returned, today: "2026-12-04" })).toBe(true);
  });
});

describe("yearly recap (6.6)", () => {
  it("is due on each setup anniversary for two weeks, and 29 February falls on the 28th", () => {
    expect(recentAnniversary("2027-03-10", "2026-03-10")).toEqual({ n: 1, on: "2027-03-10" });
    expect(recentAnniversary("2027-03-23", "2026-03-10")).toEqual({ n: 1, on: "2027-03-10" });
    expect(recentAnniversary("2027-03-24", "2026-03-10")).toBeNull();
    expect(recentAnniversary("2028-03-12", "2026-03-10")).toEqual({ n: 2, on: "2028-03-10" });
    expect(recentAnniversary("2026-12-01", "2026-03-10")).toBeNull();
    expect(recentAnniversary("2025-02-28", "2024-02-29")).toEqual({ n: 1, on: "2025-02-28" });
    expect(recentAnniversary("2027-03-10", null)).toBeNull();
  });

  it("counts the 12 months before the anniversary: wird days, longest streak and best month", () => {
    const days = [...run("2026-02-20", 20), ...run("2026-06-01", 25), done("2027-03-10")];
    const figures = recapFiguresOf({
      days,
      anniversary: "2027-03-01",
      rules: DEFAULT_HABIT_RULES,
      monthOf: (date) => ({ id: date.slice(0, 7), value: date.slice(0, 7) }),
      pagesReviewed: 120,
      juzCompleted: 1,
    });
    // 2026-02-20 to 2026-02-28 are before the window; 1 March to 11 March are inside.
    expect(figures).toMatchObject({ from: "2026-03-01", through: "2027-02-28", wirdDays: 11 + 25, longest: 25 });
    expect(figures.bestMonth).toEqual({ month: "2026-06", count: 25, calendar: "gregorian" });
  });
});

describe("seasons (6.8)", () => {
  const ramadan = (day: number) => ({ year: 1448, month: 9, day });
  const shawwal = (day: number) => ({ year: 1448, month: 10, day });

  it("offers the Ramadan plan from 1 to 3 Ramadan until answered, then asks in Shawwal once", () => {
    expect(seasonCardOf(ramadan(1), null, "LS-4")).toEqual({ kind: "ramadanOffer", year: 1448 });
    expect(seasonCardOf(ramadan(3), { year: 1447, pages: 5 }, "LS-4")).toEqual({ kind: "ramadanOffer", year: 1448 });
    expect(seasonCardOf(ramadan(4), null, "LS-4")).toBeNull();
    expect(seasonCardOf(ramadan(1), { year: 1448, pages: 0 }, "LS-4")).toBeNull();
    const plan = { year: 1448, pages: 5 };
    expect(seasonCardOf(shawwal(1), plan, "LS-4")).toBeNull();
    expect(seasonCardOf(shawwal(2), plan, "LS-4")).toEqual({ kind: "shawwalAsk", plan });
    expect(seasonCardOf(shawwal(2), { year: 1448, pages: 0 }, "LS-4")).toBeNull();
    expect(seasonCardOf(shawwal(2), answerShawwal(plan, "usual", "2027-03-11"), "LS-4")).toBeNull();
    expect(seasonCardOf(shawwal(9), plan, "LS-4")).toBeNull();
    expect(seasonCardOf(null, plan, "LS-4")).toBeNull();
  });

  it("offers the Ramadan plan to active users only, not in a lapse or the return week", () => {
    expect(seasonCardOf(ramadan(1), null, "LS-2")).toEqual({ kind: "ramadanOffer", year: 1448 });
    for (const lifecycle of ["LS-5", "LS-6", "LS-7", "LS-8", "LS-9", "LS-10"] as const) {
      expect(seasonCardOf(ramadan(1), null, lifecycle)).toBeNull();
    }
    // Back on 3 Ramadan after the return week: still within the offer window.
    expect(seasonCardOf(ramadan(3), null, "LS-3")).toEqual({ kind: "ramadanOffer", year: 1448 });
    // The Shawwal question still reaches a plan holder who has since lapsed.
    const plan = { year: 1448, pages: 5 };
    expect(seasonCardOf(shawwal(2), plan, "LS-8")).toEqual({ kind: "shawwalAsk", plan });
  });

  it("words the plan, its 30-day continuation, each evening of the last ten nights and Eid days", () => {
    const plan = { year: 1448, pages: 5 };
    expect(seasonLinesOf({ hijri: ramadan(7), plan, today: "2027-02-14", evening: false })).toEqual([
      { key: "home.season.ramadan", dayN: 7, pages: 5 },
    ]);
    expect(seasonLinesOf({ hijri: ramadan(20), plan: null, today: "2027-02-27", evening: false })).toEqual([]);
    expect(seasonLinesOf({ hijri: ramadan(20), plan: null, today: "2027-02-27", evening: true })).toEqual([
      { key: "home.season.lastTen" },
    ]);
    // GR1-06: every evening that begins one of the last ten nights, the 20th to the 29th, and no other.
    const evenings = Array.from({ length: 30 }, (_, index) => index + 1).filter(
      (day) => seasonLinesOf({ hijri: ramadan(day), plan: null, today: "2027-02-27", evening: true }).length > 0,
    );
    expect(evenings).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    // The first ten days of Dhul-Hijjah: one plain line on days 1 to 9; the 10th is Eid's own.
    const dhulHijjah = (day: number) => ({ year: 1448, month: 12, day });
    const dhKeys = (day: number) => seasonLinesOf({ hijri: dhulHijjah(day), plan: null, today: "2027-05-10", evening: false }).map((line) => line.key);
    expect(dhKeys(1)).toEqual(["home.season.dhulHijjah"]);
    expect(dhKeys(9)).toEqual(["home.season.dhulHijjah"]);
    expect(dhKeys(10)).toEqual(["home.season.eidDay"]);
    expect(dhKeys(15)).toEqual([]);
    const kept = answerShawwal(plan, "keep", "2027-03-11");
    expect(kept.after).toEqual({ choice: "keep", until: "2027-04-09" });
    expect(seasonLinesOf({ hijri: shawwal(3), plan: kept, today: "2027-03-12", evening: false })).toEqual([
      { key: "home.season.keep", pages: 5, until: "2027-04-09" },
      { key: "home.season.eidDay" },
    ]);
    expect(seasonLinesOf({ hijri: shawwal(29), plan: kept, today: "2027-04-10", evening: false })).toEqual([]);
    expect([
      isEidDay(shawwal(1)),
      isEidDay(shawwal(4)),
      isEidDay({ year: 1448, month: 12, day: 10 }),
      isEidDay({ year: 1448, month: 12, day: 14 }),
    ]).toEqual([true, false, true, false]);
  });
});

describe("share card text (6.9)", () => {
  const card = {
    headline: "Wird days last week: 5.",
    streak: "41-day streak with Hafiz",
    weekLabel: "My week",
    row: [true, true, false, true, true, true, false],
  };

  it("sends the headline, the streak unless removed, the week row and the optional line", () => {
    expect(shareText(card, { showStreak: true, line: "", link: "hafizquran.app" })).toBe(
      "Wird days last week: 5.\n41-day streak with Hafiz\nMy week: ●●○●●●○\nhafizquran.app",
    );
    expect(
      shareText(card, { showStreak: false, line: "  Please make du'a for my hifz. ", link: "hafizquran.app" }),
    ).toBe("Wird days last week: 5.\nMy week: ●●○●●●○\nPlease make du'a for my hifz.\nhafizquran.app");
  });
});
