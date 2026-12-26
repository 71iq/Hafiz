/**
 * WP-19 long-term records/roadmap/seasons/share, 9.1 local metrics & rhythm, and home setup/upgrade offers.
 */
import fs from "node:fs";
import path from "node:path";
import { rhythmLines } from "@/components/habit/RhythmSheet";
import { isSyncableUserSetting, putUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import {
  answerShawwal, isEidDay, reasonEchoDue, recapFiguresOf, recentAnniversary,
  seasonCardOf, seasonLinesOf, shareText, weeklyNoteOf,
} from "@/lib/engagement/long-term";
import { logEngagement, readEngagementLog, type EngagementEvent } from "@/lib/engagement/log";
import { computeMetrics, loadMetricInputs, returnsThrough, type MetricInputs } from "@/lib/engagement/metrics";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { endedMonthOf, hijriYearRecord, monthsMetFrom, progressRecordsOf, recordEndedMonth } from "@/lib/engagement/records";
import { loadRhythm, rhythmOf, usualStartOf } from "@/lib/engagement/rhythm";
import { prayerReadySurahs, revisionCycleOf, roadmapOf } from "@/lib/engagement/roadmap";
import { answeredKey, dismissUpgrade, loadHomeSetupOffer } from "@/lib/engagement/upgrade";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import * as permission from "@/lib/notifications/permission";
import { loadHabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { parseHabitSettings, ZAYT_TALKS_KEY } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import type { PageCard } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN } from "@/lib/hifz/plan";
import { pagesOfJuz } from "@/lib/hifz/units";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { zonedClock } from "@/tests/jest/zoned-clock";

jest.mock("@/lib/hifz/pages", () => ({
  ...jest.requireActual("@/lib/hifz/pages"),
  toPlanPage: (card: { page: number; recall?: number }) => ({ page: card.page, retrievability: card.recall ?? 0.95 }),
}));
jest.mock("@/lib/notifications/platform", () => ({ reminderPlatform: { supportsScheduling: false } }));

const done = (localDate: LocalDate, status: HabitDay["status"] = "done"): HabitDay => ({ localDate, status, fullMet: false });
const run = (first: LocalDate, count: number) => Array.from({ length: count }, (_, i) => done(addDays(first, i)));
const card = (page: number, tier: PageCard["tier"], grades: { date: LocalDate; rating: 1 | 2 | 3 | 4 }[], recall = 0.95): PageCard =>
  ({ page, tier, row: {} as never, history: { firstFluentDate: null, declared: true, grades }, recall }) as PageCard;

describe("WP-19 records, roadmap, revision cycle, prayer-ready, weekly note, recap, seasons & share", () => {
  const goalSettings = (setupDate: LocalDate, goal: string | null = "80") =>
    parseHabitSettings(new Map([["habit_month_calendar", "gregorian"], ...(goal === null ? [] : ([["habit_month_goal", goal]] as [string, string][]))]), setupDate);

  it("progress records, cross-calendar backfill, Hijri year, and M-20 ended months", async () => {
    expect([...monthsMetFrom([
      "habit_celebrated_g:2026-10_met", "habit_celebrated_h:1448-05_met", "habit_celebrated_life_100",
      "habit_celebrated_2026-11-01_30", "habit_celebrated_g:2026-10_met",
    ])].sort()).toEqual(["g:2026-10", "h:1448-05"]);

    expect(progressRecordsOf({ days: run("2026-11-01", 17), today: "2026-11-17", weekStart: 1, celebrated: ["habit_celebrated_g:2026-10_met"], settings: goalSettings("2026-11-01", "60"), language: "en", hijri: () => null })).toEqual({ fullWeeks: 2, monthsMet: 1, monthsEnded: 0, hijriYear: null });
    expect(progressRecordsOf({ days: run("2026-11-01", 18), today: "2026-11-18", weekStart: 1, celebrated: ["habit_celebrated_g:2026-10_met"], settings: goalSettings("2026-11-01", "60"), language: "en", hijri: () => null }).monthsMet).toBe(2);

    const hist = [...run("2026-08-01", 61), ...run("2026-10-01", 10), ...run("2026-11-01", 3)];
    const rOn = progressRecordsOf({ days: hist, today: "2026-11-03", weekStart: 1, celebrated: ["habit_celebrated_g:2026-09_met"], settings: goalSettings("2026-08-01"), language: "en", hijri: () => null });
    const rOff = progressRecordsOf({ days: hist, today: "2026-11-03", weekStart: 1, celebrated: ["habit_celebrated_g:2026-09_met"], settings: goalSettings("2026-08-01", "off"), language: "en", hijri: () => null });
    expect([rOn.monthsMet, rOn.monthsEnded, rOff.monthsMet, rOff.monthsEnded]).toEqual([2, 3, 1, 0]);

    const cDays = run("2026-07-15", 121);
    const cel4 = ["02", "03", "04", "05"].map((m) => `habit_celebrated_h:1448-${m}_met`);
    const cSet = parseHabitSettings(new Map([["habit_month_goal", "80"]]), "2026-07-15");
    const view = (language: "en" | "ar") => progressRecordsOf({ days: cDays, today: "2026-11-12", weekStart: 1, celebrated: cel4, settings: cSet, language, hijri: () => null });
    expect([view("en").monthsMet, view("en").monthsEnded, view("ar").monthsMet, view("ar").monthsEnded]).toEqual([4, 4, 4, 4]);
    const sparse = progressRecordsOf({ days: run("2026-09-12", 30), today: "2026-11-12", weekStart: 1, celebrated: ["habit_celebrated_h:1448-04_met"], settings: parseHabitSettings(new Map([["habit_month_goal", "80"]]), "2026-09-01"), language: "en", hijri: () => null });
    expect([sparse.monthsMet, sparse.monthsEnded]).toEqual([1, 2]);

    const stubH = (d: LocalDate) => (d >= "2027-06-06" ? { year: 1449, month: 1, day: 1 } : { year: 1448, month: 12, day: 29 });
    expect(hijriYearRecord(run("2027-06-01", 10), "2027-06-10", stubH)).toEqual({ year: 1449, count: 5 });
    expect(hijriYearRecord(run("2027-06-01", 10), "2027-06-10", () => null)).toBeNull();

    const mSet = { ...parseHabitSettings(new Map()), monthGoal: 80, monthCalendar: "gregorian" as const, setupDate: "2026-10-01" };
    expect(endedMonthOf({ days: [], today: "2026-12-02", settings: { ...mSet, setupDate: "2026-12-01" }, language: "en", hijri: () => null })).toBeNull();
    const store = await openOutboxDatabase();
    try {
      const ended = endedMonthOf({ days: run("2026-11-01", 30), today: "2026-12-02", settings: mSet, language: "en", hijri: () => null });
      expect(ended).toMatchObject({ id: "g:2026-11", met: true, count: 30, target: 24 });
      expect([await recordEndedMonth(store.db, ended, "2026-12-02"), await recordEndedMonth(store.db, ended, "2026-12-03")]).toEqual([true, false]);
      expect((await readEngagementLog(store.db, { kinds: ["month"] })).map((r) => [r.key, r.data.met])).toEqual([["g:2026-11", true]]);
    } finally {
      await store.close();
    }
  });

  it("roadmap, revision cycle, and prayer-ready surahs", () => {
    const plan = { ...DEFAULT_HIFZ_PLAN, method: "standard" as const, direction: "juz_amma_first" as const, unit: "page" as const };
    const juz30 = pagesOfJuz(30);
    const mem = new Set(juz30.slice(-5));
    const partial = new Map([[juz30[juz30.length - 6], 6]]);
    const rm = roadmapOf({ plan, memorized: mem, partialLines: partial, recentNewLines: 0 })!;
    expect(rm).toMatchObject({ juz: 30, done: 5, total: 23, weeks: null });
    expect(rm.pages.map((p) => p.page)).toEqual(juz30);
    expect(rm.pages.filter((p) => p.state === "now").map((p) => p.page)).toEqual([juz30[juz30.length - 6]]);
    expect(rm.pages.filter((p) => p.state === "ahead")).toHaveLength(17);
    expect([
      roadmapOf({ plan, memorized: mem, partialLines: partial, recentNewLines: 56 })!.weeks,
      roadmapOf({ plan, memorized: mem, partialLines: partial, recentNewLines: 1 })!.weeks,
      roadmapOf({ plan, memorized: mem, partialLines: partial, recentNewLines: 0 })!.weeks,
      roadmapOf({ plan, memorized: new Set(juz30.slice(1)), partialLines: new Map(), recentNewLines: 280 })!.weeks,
    ]).toEqual([19, null, null, 1]);
    const noneIn = { memorized: new Set<number>(), partialLines: new Map(), recentNewLines: 10 };
    expect([
      roadmapOf({ ...noneIn, plan: { ...plan, method: "review_only", newPerDay: 0 } }),
      roadmapOf({ ...noneIn, plan: { ...plan, method: "ottoman" } }),
      roadmapOf({ ...noneIn, plan: { ...plan, unit: "ayah" } }),
      roadmapOf({ ...noneIn, memorized: new Set(Array.from({ length: 604 }, (_, i) => i + 1)), plan }),
    ]).toEqual([null, null, null, null]);

    expect(revisionCycleOf({
      cards: [card(1, "long_term", [{ date: "2026-11-20", rating: 3 }]), card(2, "long_term", [{ date: "2026-11-01", rating: 3 }]), card(3, "long_term.needs_work", [{ date: "2026-11-15", rating: 2 }]), card(4, "recent", [{ date: "2026-11-21", rating: 3 }])],
      cycleStart: "2026-11-10", completedCycles: 2, today: "2026-11-21", pagesThisWeek: 9,
    })).toEqual({ kind: "cycle", n: 3, covered: 2, total: 3 });
    expect(revisionCycleOf({ cards: [], cycleStart: null, completedCycles: 0, today: "2026-11-21", pagesThisWeek: 9 })).toEqual({ kind: "week", pages: 9 });

    const today = "2026-11-21";
    const spans = [{ surah: 112, first: 604, last: 604, ayahs: 4 }, { surah: 113, first: 604, last: 604, ayahs: 5 }, { surah: 67, first: 562, last: 564, ayahs: 30 }, { surah: 78, first: 582, last: 583, ayahs: 40 }];
    const strong = (p: number) => card(p, "long_term", [{ date: "2026-11-15", rating: 3 }]);
    expect(prayerReadySurahs({ cards: [604, 562, 563, 564, 582].map(strong), spans, today, now: new Date() })).toEqual([67, 112, 113]);
    expect(prayerReadySurahs({ cards: [card(604, "long_term", [{ date: "2026-10-01", rating: 4 }])], spans, today, now: new Date() })).toEqual([]);
    expect(prayerReadySurahs({ cards: [card(604, "long_term", [{ date: "2026-11-20", rating: 2 }])], spans, today, now: new Date() })).toEqual([]);
    expect(prayerReadySurahs({ cards: [card(604, "long_term", [{ date: "2026-11-20", rating: 3 }], 0.8)], spans, today, now: new Date() })).toEqual([]);
    const many = Array.from({ length: 8 }, (_, i) => ({ surah: 100 + i, first: 590 + i, last: 590 + i, ayahs: 10 + i }));
    expect(prayerReadySurahs({ cards: many.map((s) => strong(s.first)), spans: many, today, now: new Date() })).toEqual([100, 101, 102, 103, 104]);
  });

  it("weekly note, reason echo, yearly recap, seasons, and share text", () => {
    const wDays = run("2026-11-09", 7);
    expect(weeklyNoteOf({ days: wDays, today: "2026-11-16", weekStart: 1, lifecycle: "LS-4", dismissedWeek: null })).toEqual({ week: "2026-11-09", wirdDays: 7, full: true, row: Array(7).fill(true), lines: true });
    expect(weeklyNoteOf({ days: wDays.slice(2), today: "2026-11-16", weekStart: 1, lifecycle: "LS-3", dismissedWeek: null })).toMatchObject({ wirdDays: 5, full: false, row: [false, false, true, true, true, true, true] });
    expect(weeklyNoteOf({ days: wDays, today: "2026-11-17", weekStart: 1, lifecycle: "LS-4", dismissedWeek: null })).toBeNull();
    for (const lc of ["LS-5", "LS-6", "LS-8", "LS-9", "LS-10"] as const) expect(weeklyNoteOf({ days: wDays, today: "2026-11-16", weekStart: 1, lifecycle: lc, dismissedWeek: null })).toBeNull();
    expect(weeklyNoteOf({ days: wDays, today: "2026-11-16", weekStart: 1, lifecycle: "LS-4", dismissedWeek: "2026-11-09" })).toBeNull();
    expect(weeklyNoteOf({ days: wDays, today: "2026-11-16", weekStart: 1, lifecycle: "LS-2", dismissedWeek: null })).toMatchObject({ lines: false });

    const rBase = { reason: "For my mother", state: { hidden: false, shownOn: null as LocalDate | null }, today: "2026-11-29", lifecycle: "LS-4" as const, days: run("2026-10-01", 60), child: false };
    const returned = [...run("2026-10-01", 40), ...run("2026-11-20", 10)];
    expect([
      reasonEchoDue(rBase), reasonEchoDue({ ...rBase, state: { hidden: false, shownOn: "2026-11-29" } }),
      reasonEchoDue({ ...rBase, state: { hidden: false, shownOn: "2026-11-01" } }),
      reasonEchoDue({ ...rBase, state: { hidden: false, shownOn: "2026-10-30" } }),
      reasonEchoDue({ ...rBase, state: { hidden: false, shownOn: rBase.today, closedOn: rBase.today } }),
      reasonEchoDue({ ...rBase, state: { hidden: true, shownOn: null } }), reasonEchoDue({ ...rBase, reason: "  " }),
      reasonEchoDue({ ...rBase, child: true }), reasonEchoDue({ ...rBase, lifecycle: "LS-5" }),
      reasonEchoDue({ ...rBase, days: returned }), reasonEchoDue({ ...rBase, days: returned, today: "2026-12-04" }),
    ]).toEqual([true, true, false, true, false, false, false, false, false, false, true]);

    expect([
      recentAnniversary("2027-03-10", "2026-03-10"), recentAnniversary("2027-03-23", "2026-03-10"),
      recentAnniversary("2027-03-24", "2026-03-10"), recentAnniversary("2028-03-12", "2026-03-10"),
      recentAnniversary("2026-12-01", "2026-03-10"), recentAnniversary("2025-02-28", "2024-02-29"), recentAnniversary("2027-03-10", null),
    ]).toEqual([{ n: 1, on: "2027-03-10" }, { n: 1, on: "2027-03-10" }, null, { n: 2, on: "2028-03-10" }, null, { n: 1, on: "2025-02-28" }, null]);
    const figs = recapFiguresOf({
      days: [...run("2026-02-20", 20), ...run("2026-06-01", 25), done("2027-03-10")],
      anniversary: "2027-03-01", rules: DEFAULT_HABIT_RULES,
      monthOf: (d) => ({ id: d.slice(0, 7), value: d.slice(0, 7) }), pagesReviewed: 120, juzCompleted: 1,
    });
    expect(figs).toMatchObject({ from: "2026-03-01", through: "2027-02-28", wirdDays: 36, longest: 25, bestMonth: { month: "2026-06", count: 25, calendar: "gregorian" } });

    const ram = (day: number) => ({ year: 1448, month: 9, day });
    const sh = (day: number) => ({ year: 1448, month: 10, day });
    const plan = { year: 1448, pages: 5 };
    expect([
      seasonCardOf(ram(1), null, "LS-4"), seasonCardOf(ram(3), { year: 1447, pages: 5 }, "LS-4"),
      seasonCardOf(ram(4), null, "LS-4"), seasonCardOf(ram(1), { year: 1448, pages: 0 }, "LS-4"),
      seasonCardOf(sh(1), plan, "LS-4"), seasonCardOf(sh(2), plan, "LS-4"),
      seasonCardOf(sh(2), { year: 1448, pages: 0 }, "LS-4"), seasonCardOf(sh(2), answerShawwal(plan, "usual", "2027-03-11"), "LS-4"),
      seasonCardOf(sh(9), plan, "LS-4"), seasonCardOf(null, plan, "LS-4"),
      seasonCardOf(ram(1), null, "LS-2"), seasonCardOf(ram(3), null, "LS-3"), seasonCardOf(sh(2), plan, "LS-8"),
    ]).toEqual([
      { kind: "ramadanOffer", year: 1448 }, { kind: "ramadanOffer", year: 1448 }, null, null, null, { kind: "shawwalAsk", plan },
      null, null, null, null, { kind: "ramadanOffer", year: 1448 }, { kind: "ramadanOffer", year: 1448 }, { kind: "shawwalAsk", plan },
    ]);
    for (const lc of ["LS-5", "LS-6", "LS-7", "LS-8", "LS-9", "LS-10"] as const) expect(seasonCardOf(ram(1), null, lc)).toBeNull();

    expect(seasonLinesOf({ hijri: ram(7), plan, today: "2027-02-14", evening: false })).toEqual([{ key: "home.season.ramadan", dayN: 7, pages: 5 }]);
    expect(seasonLinesOf({ hijri: ram(20), plan: null, today: "2027-02-27", evening: false })).toEqual([]);
    expect(seasonLinesOf({ hijri: ram(20), plan: null, today: "2027-02-27", evening: true })).toEqual([{ key: "home.season.lastTen" }]);
    expect(Array.from({ length: 30 }, (_, i) => i + 1).filter((d) => seasonLinesOf({ hijri: ram(d), plan: null, today: "2027-02-27", evening: true }).length > 0)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    const dhKeys = (d: number) => seasonLinesOf({ hijri: { year: 1448, month: 12, day: d }, plan: null, today: "2027-05-10", evening: false }).map((l) => l.key);
    expect([dhKeys(1), dhKeys(9), dhKeys(10), dhKeys(15)]).toEqual([["home.season.dhulHijjah"], ["home.season.dhulHijjah"], ["home.season.eidDay"], []]);
    const kept = answerShawwal(plan, "keep", "2027-03-11");
    expect(kept.after).toEqual({ choice: "keep", until: "2027-04-09" });
    expect(seasonLinesOf({ hijri: sh(3), plan: kept, today: "2027-03-12", evening: false })).toEqual([{ key: "home.season.keep", pages: 5, until: "2027-04-09" }, { key: "home.season.eidDay" }]);
    expect(seasonLinesOf({ hijri: sh(29), plan: kept, today: "2027-04-10", evening: false })).toEqual([]);
    expect([isEidDay(sh(1)), isEidDay(sh(4)), isEidDay({ year: 1448, month: 12, day: 10 }), isEidDay({ year: 1448, month: 12, day: 14 })]).toEqual([true, false, true, false]);

    const sc = { headline: "Wird days last week: 5.", streak: "41-day streak with Hafiz", weekLabel: "My week", row: [true, true, false, true, true, true, false] };
    expect(shareText(sc, { showStreak: true, line: "", link: "hafizquran.app" })).toBe("Wird days last week: 5.\n41-day streak with Hafiz\nMy week: ●●○●●●○\nhafizquran.app");
    expect(shareText(sc, { showStreak: false, line: "  Please make du'a for my hifz. ", link: "hafizquran.app" })).toBe("Wird days last week: 5.\nMy week: ●●○●●●○\nPlease make du'a for my hifz.\nhafizquran.app");
  });
});

describe("9.1 local metrics and 9.2 Your rhythm", () => {
  type Fixture = { now: string; timeZone: string; setupDate: LocalDate; sleepMinutes: number; days: HabitDay[]; sessions: MetricInputs["sessions"]; notifications: MetricInputs["notifications"]; events: EngagementEvent[] };
  const fixture: Fixture = JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests/fixtures/engagement-metrics/history.json"), "utf8"));
  const clock = zonedClock(fixture.timeZone);
  const inputs: MetricInputs = { now: new Date(fixture.now), clock, days: fixture.days, setupDate: fixture.setupDate, sessions: fixture.sessions, notifications: fixture.notifications, events: fixture.events, sleepMinutes: fixture.sleepMinutes };
  const prayers = (date: LocalDate): DayPrayerTimes => {
    const at = (hhmm: string) => new Date(`${date}T${hhmm}:00.000Z`);
    return { fajr: at("05:00"), sunrise: at("06:00"), dhuhr: at("12:00"), asr: at("15:00"), maghrib: at("17:00"), isha: at("19:00") };
  };

  it("computes M-01..M-24 from fixture, handles empty inputs, and formats/loads Your rhythm", async () => {
    const m = computeMetrics(inputs);
    expect(m).toMatchObject({
      m01: { count: 24, of: 26, share: 24 / 26 }, m01b: { count: 23, of: 24, share: 23 / 24 },
      m02: { days22to28: true, days53to60: false, days173to180: null },
      m03: { count: 1, of: 2, share: 0.5 }, m04: { count: 2, of: 2, share: 1 },
      m05: { delivered: 3, started: 2, minimum: 1 },
      m06: { byTemplate: { notifTWirdZ1: { delivered: 2, started: 2, minimum: 1 }, notifTGainZ3: { delivered: 1, started: 0, minimum: 0 } }, firstSeen: { delivered: 2, started: 1, minimum: 1 }, repeat: { delivered: 1, started: 1, minimum: 0 } },
      m07: { count: 1, of: 2, share: 0.5 }, m08: { taps: { count: 1, of: 1, share: 1 }, later: { count: 0, of: 1, share: 0 } },
      m09: { show_zayt: 1 }, m10: { opens: 2, nights: 1 }, m11: { count: 1, of: 2, share: 0.5 },
      m12: 24, m13: true, m14: 30, m15: { count: 2, of: 3, share: 2 / 3 }, m16: 5,
      m17: { linked: { count: 1, of: 1, share: 1 }, unlinked: { count: 1, of: 1, share: 1 } },
      m18: { none: { evenings: 2, conversion: { delivered: 2, started: 2, minimum: 1 } }, grace: { evenings: 1, conversion: { delivered: 1, started: 0, minimum: 0 } } },
      m18b: { gain: { evenings: 2, conversion: { delivered: 2, started: 2, minimum: 1 }, sameDay: { count: 2, of: 2, share: 1 } }, graceStake: { evenings: 1, conversion: { delivered: 1, started: 0, minimum: 0 }, sameDay: { count: 1, of: 1, share: 1 } } },
      m19: { ended: 4, userWeeks: 13, per100Weeks: (4 / 13) * 100, afterEarnBack: { count: 1, of: 4, share: 0.25 } },
      m20: { count: 1, of: 2, share: 0.5 },
      m21: { notification: { fresh: { count: 3, of: 3, share: 1 }, firstSeen: { count: 3, of: 3, share: 1 } }, widget: { fresh: { count: 3, of: 5, share: 0.6 }, firstSeen: { count: 5, of: 5, share: 1 } } },
      m22: { stakeDays: { count: 1, of: 2, share: 0.5 }, otherDays: { count: 1, of: 1, share: 1 } },
      m23: null, m24: { calm: { count: 0, of: 1, share: 0 } },
    });
    expect(returnsThrough(fixture.days, "2026-12-31")).toBe(2);

    const empty = computeMetrics({ ...inputs, days: [], sessions: [], notifications: [], events: [], setupDate: null });
    expect(empty.m01).toEqual({ count: 0, of: 0, share: null });
    expect(empty.m02).toEqual({ days22to28: null, days53to60: null, days173to180: null });
    expect(empty.m05).toEqual({ delivered: 0, started: 0, minimum: 0 });
    expect(empty.m19.per100Weeks).toBeNull();
    for (const k of ["m07", "m08", "m11", "m13", "m14", "m15", "m16", "m17", "m18", "m18b", "m20", "m22", "m23"] as const) expect({ k, v: empty[k] }).toEqual({ k, v: null });

    const rhythm = rhythmOf(inputs, prayers);
    expect(rhythm).toEqual({ kept: 25, usualStart: { kind: "prayer", prayer: "fajr" }, reminders: { followed: 2, total: 3 }, returns: 2 });
    expect(rhythmLines(rhythm, "en")).toEqual(["Wird days in the last 30: 25", "You usually begin after Fajr.", "Reminders followed by a session: 2 of 3", "Returns after a break: 2"]);
    expect(rhythmLines(rhythm, "ar")).toEqual(["أيام الوِرد في آخر ٣٠ يومًا: ٢٥", "بدايتك في الغالب بعد الفجر.", "تذكيرات تلتها جلسة: ٢ من ٣", "مرات العودة بعد انقطاع: ٢"]);
    expect([usualStartOf(inputs, () => null), usualStartOf({ ...inputs, sessions: inputs.sessions.slice(0, 2) }, prayers)]).toEqual([{ kind: "clock", minutes: 390 }, null]);
    expect(rhythmLines({ kept: 0, usualStart: { kind: "clock", minutes: 390 }, reminders: { followed: 0, total: 0 }, returns: 0 }, "en")).toEqual(["Wird days in the last 30: 0", "You usually begin at 6:30 AM.", "Returns after a break: 0"]);

    const store = await openOutboxDatabase();
    try {
      await logEngagement(store.db, { kind: "motivation", data: { answer: "a5", automaticity: 7 }, now: new Date() });
      expect(computeMetrics(await loadMetricInputs(store.db, { clock, sleepMinutes: 23 * 60 })).m16).toBe(7);
      expect(await loadRhythm(store.db)).toEqual({ kept: 0, usualStart: null, reminders: { followed: 0, total: 0 }, returns: 0, monthsMet: null, monthsPercent: null });
      await putUserSetting(store.db, "habit_celebrated_g:2026-10_met", new Date().toISOString());
      expect(await loadRhythm(store.db)).toMatchObject({ monthsMet: 1, monthsPercent: 80 });
      const arLines = rhythmLines({ kept: 3, usualStart: null, reminders: { followed: 0, total: 0 }, returns: 0, monthsMet: 1, monthsPercent: 80 }, "ar");
      expect(arLines).toContain("أشهر تحقّق فيها هدف الشهر: ١");
      expect(arLines.at(-1)).toContain("٨٠٪");
      expect(rhythmLines({ kept: 3, usualStart: null, reminders: { followed: 0, total: 0 }, returns: 0, monthsMet: 0, monthsPercent: 80 }, "en").slice(-2)).toEqual([
        "Months with the goal met: 0",
        "Each month since you started counts when 80% of its planned days were wird days, or when it met the month goal you had then. Rest, excused and paused days are not planned.",
      ]);
    } finally {
      await store.close();
    }
  });
});

describe("home setup/upgrade offers (upgrade)", () => {
  const withStore = async (fn: (store: OutboxDatabase, offer: (day: number, web?: boolean, lang?: "en" | "ar") => Promise<unknown>) => Promise<void>) => {
    const store = await openOutboxDatabase();
    const offer = async (day: number, web = false, language: "en" | "ar" = "en") => {
      const now = new Date(2026, 10, day, 9);
      return loadHomeSetupOffer(store.db, await loadHabitOverview(store.db, { now }), language, web, now);
    };
    try { await fn(store, offer); } finally { await store.close(); }
  };

  it("never uses a hidden grace day to ask for reminder permission", async () => {
    await withStore(async (s) => {
      await writeUserSetting(s.db, "onboarding_completed", "true");
      const now = new Date(2026, 10, 4, 9);
      const overview = await loadHabitOverview(s.db, { now });
      const prompt = jest.spyOn(permission, "readPermissionPrompt").mockResolvedValue({ number: 3, action: "request" });
      const offer = (showStreak: boolean) => loadHomeSetupOffer(s.db, {
        ...overview,
        days: [{ localDate: "2026-11-03", status: "grace", fullMet: false }],
        settings: { ...overview.settings, showStreak },
      }, "en", false, now);
      try {
        expect(await offer(true)).toMatchObject({ step: "gracePermission" });
        expect(await offer(false)).toBeNull();
      } finally {
        prompt.mockRestore();
      }
    });
  });

  it("walks upgrade steps per day, keeps Zayt answer device-only, respects web/language/onboarding/backup gates", async () => {
    await withStore(async (s, offer) => {
      await writeUserSetting(s.db, "onboarding_completed", "true");
      expect([await offer(2), await offer(2)]).toEqual([{ step: "zayt" }, { step: "zayt" }]);
      await dismissUpgrade(s.db, "zayt");
      expect([await offer(2), await offer(3)]).toEqual([null, { step: "rules" }]);
      await dismissUpgrade(s.db, "rules");
      expect(await offer(4)).toEqual({ step: "sleep" });
      await writeUserSetting(s.db, "habit_sleep_time", "23:30");
      expect([await offer(4), await offer(5)]).toEqual([null, { step: "month" }]);
    });

    await withStore(async (s, offer) => {
      await writeUserSetting(s.db, "onboarding_completed", "true");
      expect(await offer(2)).toEqual({ step: "zayt" });
      await writeUserSetting(s.db, ZAYT_TALKS_KEY, "false");
      await dismissUpgrade(s.db, "zayt");
      expect([isSyncableUserSetting(answeredKey("zayt")), isSyncableUserSetting(answeredKey("rules"))]).toEqual([false, true]);
      expect(s.sql.prepare("SELECT row_id FROM sync_queue").all().map((r) => r.row_id)).not.toContain(answeredKey("zayt"));
      expect(await offer(3)).toEqual({ step: "rules" });
      s.sql.exec("DELETE FROM user_settings WHERE substr(key, 1, 7) = 'device_'");
      s.sql.exec("DELETE FROM engagement_log");
      expect(await offer(4)).toEqual({ step: "zayt" });
    });

    await withStore(async (s, offer) => {
      await writeUserSetting(s.db, "onboarding_completed", "true");
      for (const k of ["habit_hide_zayt", "habit_upgrade_answered_rules", "habit_month_goal"]) await writeUserSetting(s.db, k, "true");
      expect(await offer(2, true, "ar")).toEqual({ step: "profile" });
      await dismissUpgrade(s.db, "profile");
      expect(await offer(2, true, "ar")).toBeNull();
      await writeUserSetting(s.db, "habit_month_calendar", "gregorian");
      expect(await offer(3, true, "en")).toEqual({ step: "monthCalendar" });
      await dismissUpgrade(s.db, "monthCalendar");
      expect(await offer(3, true, "en")).toBeNull();
      await writeUserSetting(s.db, "habit_client_min", "1.0.22");
      expect(await offer(4, true, "ar")).toEqual({ step: "sleep" });
    });

    await withStore(async (s, offer) => {
      expect(await offer(2)).toBeNull();
      await completeOnboarding(s.db, "child", null);
      expect(await offer(2)).toBeNull();
    });

    await withStore(async (s, offer) => {
      await completeOnboarding(s.db, "self", null);
      await writeUserSetting(s.db, "device_engagement_used_later", "true");
      expect([await offer(2, true), await offer(2)]).toEqual([null, { step: "backup" }]);
      await writeUserSetting(s.db, "notif_pref_backup", "off");
      expect(await offer(2)).toBeNull();
    });
  });
});
