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

jest.mock("@/lib/hifz/pages", () => {
  const actual = jest.requireActual("@/lib/hifz/pages");
  return {
    ...actual,
    // Recall by page for the prayer-ready band; the FSRS state itself is the learning owner's.
    toPlanPage: (card: { page: number; recall?: number }) => ({ page: card.page, retrievability: card.recall ?? 0.95 }),
  };
});

const done = (date: LocalDate, status: HabitDay["status"] = "done"): HabitDay => ({ localDate: date, status, fullMet: false });
const run = (first: LocalDate, count: number) => Array.from({ length: count }, (_, index) => done(addDays(first, index)));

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

  it("adds the current month once it is met, and full weeks follow the week start", () => {
    const days = run("2026-11-02", 14);
    const records = progressRecordsOf({
      days,
      today: "2026-11-15",
      weekStart: 1,
      celebrated: ["habit_celebrated_g:2026-10_met"],
      month: { id: "g:2026-11", met: true } as never,
      hijri: () => null,
    });
    expect(records).toEqual({ fullWeeks: 2, monthsMet: 2, hijriYear: null });
  });

  it("counts this Hijri year's wird days from its first day only", () => {
    // A stub: 1 Muharram 1449 falls on 2027-06-06.
    const hijri = (date: LocalDate) => (date >= "2027-06-06" ? { year: 1449, month: 1, day: 1 } : { year: 1448, month: 12, day: 29 });
    const days = run("2027-06-01", 10);
    expect(hijriYearRecord(days, "2027-06-10", hijri)).toEqual({ year: 1449, count: 5 });
    expect(hijriYearRecord(days, "2027-06-10", () => null)).toBeNull();
  });
});

describe("M-20 month rows", () => {
  const settings = { ...parseHabitSettings(new Map()), monthGoal: 80, monthCalendar: "gregorian" as const, setupDate: "2026-10-01" };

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
    expect(endedMonthOf({ days: [], today: "2026-12-02", settings: fresh, language: "en", hijri: () => null })).toBeNull();
  });
});

describe("roadmap and pace (6.6)", () => {
  const plan = { ...DEFAULT_HIFZ_PLAN, method: "standard" as const, direction: "juz_amma_first" as const, unit: "page" as const };
  const juz30 = pagesOfJuz(30);

  it("shows the current juz with memorized, in-progress and ahead pages in mushaf order", () => {
    // Juz 'Amma first starts at its last page: the last five pages are memorized.
    const memorized = new Set(juz30.slice(-5));
    const roadmap = roadmapOf({ plan, memorized, partialLines: new Map([[juz30[juz30.length - 6], 6]]), recentNewLines: 0 })!;
    expect(roadmap).toMatchObject({ juz: 30, done: 5, total: 23, weeks: null });
    expect(roadmap.pages.map((page) => page.page)).toEqual(juz30);
    expect(roadmap.pages.filter((page) => page.state === "now").map((page) => page.page)).toEqual([juz30[juz30.length - 6]]);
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
): PageCard => ({ page, tier, row: {} as never, history: { firstFluentDate: null, declared: true, grades }, recall }) as PageCard;

describe("revision cycle for a hafiz (LR-4 read from MST-04)", () => {
  it("counts long-term pages reviewed since the cycle start, and the cycle number", () => {
    const cards = [
      card(1, "long_term", [{ date: "2026-11-20", rating: 3 }]),
      card(2, "long_term", [{ date: "2026-11-01", rating: 3 }]),
      card(3, "long_term.needs_work", [{ date: "2026-11-15", rating: 2 }]),
      card(4, "recent", [{ date: "2026-11-21", rating: 3 }]),
    ];
    expect(revisionCycleOf({ cards, cycleStart: "2026-11-10", completedCycles: 2, today: "2026-11-21", pagesThisWeek: 9 })).toEqual({
      kind: "cycle",
      n: 3,
      covered: 2,
      total: 3,
    });
  });

  it("falls back to pages reviewed this week before any cycle starts", () => {
    expect(revisionCycleOf({ cards: [], cycleStart: null, completedCycles: 0, today: "2026-11-21", pagesThisWeek: 9 })).toEqual({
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
    expect(prayerReadySurahs({ cards: [card(604, "long_term", [{ date: "2026-10-01", rating: 4 }])], spans, today, now: new Date() })).toEqual([]);
    expect(prayerReadySurahs({ cards: [card(604, "long_term", [{ date: "2026-11-20", rating: 2 }])], spans, today, now: new Date() })).toEqual([]);
    expect(prayerReadySurahs({ cards: [card(604, "long_term", [{ date: "2026-11-20", rating: 3 }], 0.8)], spans, today, now: new Date() })).toEqual([]);
  });

  it("names at most five, the shortest first, in mushaf order", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ surah: 100 + index, first: 590 + index, last: 590 + index, ayahs: 10 + index }));
    const cards = many.map((span) => strong(span.first));
    expect(prayerReadySurahs({ cards, spans: many, today, now: new Date() })).toEqual([100, 101, 102, 103, 104]);
  });
});
