/**
 * WP-02: lib/engagement clock, facts, deadline, step, evening kind, dayState, and lifecycle states.
 */
import { addDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { meetsMinimum, tallyReviews, WIRD_MINIMUM_MINUTE_OPTIONS, WIRD_MINIMUM_PAGE_OPTIONS, type WirdMinimum } from "@/lib/habit/minimum";
import type { HabitRules } from "@/lib/habit/rules-date";
import { parseHabitSettings, parseSleepTime } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayMap } from "@/lib/habit/streak";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { formatNewLines } from "@/lib/i18n/count";
import { hasBuildingHistory, lifecycleOf, recentWirdDays } from "@/lib/engagement/lifecycle";
import { engagementTimes, sleepMinutesFor, type EngagementClockInput } from "@/lib/engagement/clock";
import { eagerStartOf, makeUpPhase, realDeadline, todayPhase, type TodayPhase } from "@/lib/engagement/deadline";
import { dayState, DAY_STATES, describe as describeDay, gapTier, withRestDay, type DayHeadlineKind } from "@/lib/engagement/describe";
import { EVENING_KINDS, eveningKind, settleEveningKind, type EveningFacts, type EveningKind } from "@/lib/engagement/evening";
import {
  afterDeadlineOf, countFullWeeks, deriveFacts, gapBefore, gapOn, graceStakeReal, isFullDaysMilestone,
  isLifetimeMilestone, isNightSitter, latestReturn, lifetimeTier, nextLifetimeMilestone, planStartOf,
  returnWeekDay, setupDateOf,
} from "@/lib/engagement/facts";
import { describeStep, forecastStep, formatStep, lighterStep, makeUpStep, minimumLeft, minuteSplit, wholeMinutes, type PlanUnit, type StepInput } from "@/lib/engagement/step";
import { eveningSlotAt, fallbackSlotAt, quietNight, sleepAt, type NightInput } from "@/lib/notifications/day-times";
import { DEFAULT_ANCHOR } from "@/lib/notifications/types";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import type { StudyStep } from "@/lib/study/resolve";
import { buildCaseOracle, loadFixtures, PLACES } from "@/tests/jest/engagement-lifecycle";
import { zonedClock } from "@/tests/jest/zoned-clock";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TODAY: LocalDate = "2027-03-10";
const OLD_RULES: HabitRules = { from: "9999-12-31", oldRulesThrough: null };
const NEW_RULES: HabitRules = { from: "2000-01-01", oldRulesThrough: null };
const MIN: WirdMinimum = { pages: 1, minutes: 5 };
const clock = zonedClock("Asia/Riyadh");
const baseClockInput = (overrides: Partial<EngagementClockInput> = {}): EngagementClockInput => ({
  clock, prayers: () => null, anchor: DEFAULT_ANCHOR, ramadanAnchor: null, isRamadan: () => false, sleepMinutes: 23 * 60, ...overrides,
});

const history = (entries: readonly [number, DayStatus][]): HabitDay[] =>
  entries.map(([offset, status]) => ({ localDate: addDays(TODAY, offset), status, fullMet: false })).sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
const run = (from: number, to: number, status: DayStatus = "done"): [number, DayStatus][] =>
  Array.from({ length: to - from + 1 }, (_, i) => [from + i, status]);
const establishedSetup = (days: readonly HabitDay[]): LocalDate =>
  days.reduce<LocalDate>((min, d) => (d.localDate < min ? d.localDate : min), addDays(TODAY, -22));

function factsFor(
  days: HabitDay[],
  options: Partial<{ now: Date; rules: HabitRules; profile: "self" | "child"; showStreak: boolean; setupDate: LocalDate | null; restDay: boolean }> = {},
) {
  const now = options.now ?? clock.at(TODAY, 19 * 60);
  const rules = options.rules ?? OLD_RULES;
  const snapshot = buildHabitSnapshot({ days, today: TODAY, now, makeUpCutoff: clock.at(TODAY, 12 * 60 + 30), pause: null, goal: null, rules });
  return deriveFacts({
    days, snapshot, rules,
    setupDate: options.setupDate === undefined ? establishedSetup(days) : options.setupDate,
    profile: options.profile ?? "self", showStreak: options.showStreak ?? true, minimum: MIN, restDay: options.restDay ?? false,
  });
}

describe("2.3 times", () => {
  const SLEEP = { "23:00": 23 * 60, "00:30": 30, "01:30": 90, "04:00": 240 } as const;
  const placeCases = Object.entries(PLACES).flatMap(([place, { zone, location }]) =>
    (["2026-12-21", "2027-06-21"] as const).flatMap((date) =>
      Object.entries(SLEEP).map(([sleep, minutes]) => [`${place} ${date} R=${sleep}`, { zone, location, date, minutes }] as const),
    ),
  );

  it("checks 2.3 times and monotonic phases across all 40 place/solstice/sleep combinations", () => {
    for (const [_name, { zone, location, date, minutes }] of placeCases) {
      const zoned = zonedClock(zone);
      const prayers = createPrayerTimesLookup(location ? { ...location, madhab: "shafi", source: "manual" } : null);
      const input = baseClockInput({ clock: zoned, prayers, sleepMinutes: minutes });
      const t = engagementTimes(input, date);
      const E = zoned.at(addDays(date, 1), 0);
      expect([t.sleepAt.getTime() > E.getTime(), t.sleepDayAt.getTime()]).toEqual([minutes < 12 * 60, Math.min(t.sleepAt.getTime(), E.getTime())]);
      expect(t.endsAt).toEqual(E);
      expect(t.wakeAt.getTime()).toBeGreaterThanOrEqual(t.sleepAt.getTime() + 5 * HOUR);
      const fajr = prayers(addDays(date, 1))?.fajr;
      if (fajr) expect(t.wakeAt.getTime()).toBeGreaterThanOrEqual(fajr.getTime() - 30 * MINUTE);
      expect(quietNight(input, date)).toEqual({ startsAt: t.sleepAt, endsAt: t.wakeAt });
      const V = t.eveningAt!;
      expect(V).not.toBeNull();
      expect(V.getTime()).toBeLessThanOrEqual(t.sleepDayAt.getTime());
      expect(V.getTime()).toBeLessThanOrEqual(t.bedtimeAt.getTime() - 90 * MINUTE);
      expect(t.bedtimeAt.getTime()).toBe(t.sleepDayAt.getTime() - 30 * MINUTE);
      if (prayers(date)) expect(zoned.minutesOf(V)).toBeGreaterThanOrEqual(17 * 60 + 30);
      else expect(zoned.minutesOf(V)).toBe(21 * 60);

      const order: TodayPhase[] = ["morning", "sitting", "day", "evening", "eager", "last", "rest"];
      const monoFailures: string[] = [];
      for (const evening of ["streakStake", "gain"] as const) {
        const twoBefore = t.sleepDayAt.getTime() - 2 * HOUR;
        expect(eagerStartOf(t, evening).getTime()).toBe(evening === "streakStake" ? Math.min(V.getTime(), twoBefore) : twoBefore);
        let prev = -1;
        for (let at = zoned.at(date, 0).getTime(); at < E.getTime(); at += 5 * MINUTE) {
          const idx = order.indexOf(todayPhase(t, evening, new Date(at)));
          if (idx < prev) monoFailures.push(`${_name} ${evening} ${at}: ${idx} < ${prev}`);
          prev = idx;
        }
        expect(todayPhase(t, evening, new Date(t.sleepDayAt.getTime() - MINUTE))).toBe("last");
      }
      expect(monoFailures).toEqual([]);
    }
  });

  it.each([
    ["none 2026-12-21 R=23:00", "none", "2026-12-21", 23 * 60, "morning 00:00, sitting 05:20, day 07:20, evening 18:00, eager 21:00, last 22:00, rest 23:00", "morning 00:00, sitting 05:20, day 07:20, evening 18:00, eager 21:00, last 22:00, rest 23:00"],
    ["none 2026-12-21 R=00:30", "none", "2026-12-21", 30, "morning 00:00, sitting 05:20, day 07:20, evening 19:00, eager 21:00, last 23:00", "morning 00:00, sitting 05:20, day 07:20, evening 19:00, eager 22:00, last 23:00"],
    ["london 2026-12-21 R=23:00", "london", "2026-12-21", 23 * 60, "morning 00:00, sitting 06:19, day 08:19, evening 18:00, eager 18:11, last 22:00, rest 23:00", "morning 00:00, sitting 06:19, day 08:19, evening 18:00, eager 21:00, last 22:00, rest 23:00"],
    ["riyadh 2027-06-21 R=01:30", "riyadh", "2027-06-21", 90, "morning 00:00, sitting 03:53, day 05:53, evening 19:00, eager 20:35, last 23:00", "morning 00:00, sitting 03:53, day 05:53, evening 19:00, eager 22:00, last 23:00"],
  ] as const)("%s: phases start at stated clock times", (_name, place, date, minutes, stake, ordinary) => {
    const { zone, location } = PLACES[place];
    const zoned = zonedClock(zone);
    const t = engagementTimes(baseClockInput({ clock: zoned, prayers: createPrayerTimesLookup(location ? { ...location, madhab: "shafi", source: "manual" } : null), sleepMinutes: minutes }), date);
    const parse = (table: string) => table.split(", ").map((e) => { const [phase, hhmm] = e.split(" "); const [h, m] = hhmm.split(":").map(Number); return { phase, minute: h * 60 + m }; });
    for (const [evening, table] of [["streakStake", stake], ["gain", ordinary]] as const) {
      const expected = parse(table);
      for (let m = 0; m < 24 * 60; m += 1) {
        const want = expected.filter((e) => e.minute <= m).at(-1)!.phase;
        const got = todayPhase(t, evening, zoned.at(date, m));
        if (got !== want) throw new Error(`${evening} ${Math.floor(m / 60)}:${m % 60}: ${got}, want ${want}`);
      }
    }
  });

  it("2.3 stake and nonstake fixtures escalate/stay steady as specified", () => {
    const all = loadFixtures();
    const stake = all.filter((f) => f.covers.includes("2.3:stake"));
    expect(stake).toHaveLength(40);
    const checkLiteral = (place: string, sleepTime: string, points: [string, string][]) => {
      const f = stake.find((e) => e.place === place && e.today === "2026-12-21" && e.sleepTime === sleepTime)!;
      const { oracle, clock: zoned } = buildCaseOracle(f);
      for (const [hhmm, want] of points) {
        const [h, m] = hhmm.split(":").map(Number);
        expect([place, hhmm, oracle.deadlineAt(zoned.at(f.today, h * 60 + m)).escalation]).toEqual([place, hhmm, want]);
      }
    };
    checkLiteral("london", "23:00", [["18:10", "steady"], ["18:11", "eager"], ["21:59", "eager"], ["22:00", "ready"], ["22:59", "ready"], ["23:00", "steady"]]);
    checkLiteral("none", "00:30", [["20:59", "steady"], ["21:00", "eager"], ["22:59", "eager"], ["23:00", "ready"], ["23:59", "ready"]]);
    const failures: string[] = [];
    for (const f of stake) {
      const { oracle } = buildCaseOracle(f);
      if (oracle.eveningKind !== "streakStake") failures.push(`${f.id}: eveningKind=${oracle.eveningKind}`);
      const [eager, rday] = [oracle.eagerStart.getTime(), oracle.Rday.getTime()];
      for (let at = eager - 15 * MINUTE; at < oracle.E.getTime(); at += 15 * MINUTE) {
        const dl = oracle.deadlineAt(new Date(at));
        const want = at >= rday ? "steady" : at >= rday - HOUR ? "ready" : at >= eager ? "eager" : "steady";
        if (dl.escalation !== want) failures.push(`${f.id} ${new Date(at).toISOString()}: escalation=${dl.escalation}, want=${want}`);
        if (dl.lossWords !== (at >= rday - HOUR && at < rday)) failures.push(`${f.id} ${new Date(at).toISOString()}: lossWords=${dl.lossWords}`);
      }
    }
    const ordinary = all.filter((f) => f.covers.includes("2.3:nonstake"));
    expect(ordinary).toHaveLength(40);
    for (const f of ordinary) {
      const { oracle } = buildCaseOracle(f);
      if (oracle.eveningKind !== "gain") failures.push(`${f.id}: eveningKind=${oracle.eveningKind}`);
      for (let at = oracle.V!.getTime(); at < oracle.E.getTime(); at += 15 * MINUTE) {
        if (oracle.deadlineAt(new Date(at)).escalation !== "steady") failures.push(`${f.id} ${new Date(at).toISOString()}: non-steady`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("sleep time defaults, clamping, parsing, Ramadan/night-sitter R, and V/F slot bounds", () => {
    expect([
      sleepMinutesFor("self", null), sleepMinutesFor("child", null), sleepMinutesFor("self", 20 * 60),
      sleepMinutesFor("self", 90), sleepMinutesFor("self", 3 * 60), sleepMinutesFor("child", 23 * 60), sleepMinutesFor("child", 18 * 60),
    ]).toEqual([23 * 60, 20 * 60 + 30, 21 * 60 + 30, 90, 90, 22 * 60, 19 * 60]);
    expect([parseSleepTime("00:30"), parseSleepTime("22:45")]).toEqual([30, 22 * 60 + 45]);
    for (const bad of ["24:00", "7:30", "22:60", "", undefined, "late"]) expect(parseSleepTime(bad)).toBeNull();
    expect(parseHabitSettings(new Map([["habit_sleep_time", "23:30"]])).sleepTime).toBe(23 * 60 + 30);
    expect(parseHabitSettings(new Map()).sleepTime).toBeNull();

    const night = (o: Partial<NightInput> = {}): NightInput => ({
      clock, prayers: createPrayerTimesLookup({ latitude: 24.71, longitude: 46.68, method: "UmmAlQura", madhab: "shafi", source: "manual" }),
      ramadanAnchor: null, isRamadan: () => false, sleepMinutes: 22 * 60, ...o,
    });
    const isha = night().prayers(TODAY)!.isha;
    expect(sleepAt(night({ ramadanAnchor: "after_taraweeh", isRamadan: () => true }), TODAY).getTime()).toBe(Math.max(clock.at(TODAY, 22 * 60).getTime(), isha.getTime() + 150 * MINUTE));
    expect(sleepAt(night({ ramadanAnchor: "before_suhoor", isRamadan: () => true }), TODAY)).toEqual(clock.at(TODAY, 22 * 60));
    expect(sleepAt(night({ ramadanAnchor: "after_taraweeh", sleepMinutes: 90, isRamadan: () => true }), TODAY)).toEqual(clock.at(addDays(TODAY, 1), 90));
    expect(sleepAt(night({ nightSitterStartMinutes: 60 }), TODAY)).toEqual(clock.at(addDays(TODAY, 1), 120));
    expect(sleepAt(night({ nightSitterStartMinutes: 210 }), TODAY)).toEqual(clock.at(addDays(TODAY, 1), 240));

    const plain = night({ prayers: () => null });
    expect(eveningSlotAt(plain, TODAY, { morningCueAt: clock.at(TODAY, 19 * 60) })).toBeNull();
    expect(eveningSlotAt(plain, TODAY, { morningCueAt: clock.at(TODAY, 17 * 60 + 1) })).toBeNull();
    expect(eveningSlotAt(plain, TODAY, { morningCueAt: clock.at(TODAY, 17 * 60) })).toEqual(clock.at(TODAY, 20 * 60));
    expect(eveningSlotAt(plain, TODAY, { morningCueAt: clock.at(TODAY, 6 * 60) })).toEqual(clock.at(TODAY, 20 * 60));
    expect(eveningSlotAt(plain, TODAY, { learnedStart: clock.at(TODAY, 19 * 60) })).toEqual(clock.at(TODAY, 18 * 60 + 40));
    expect(eveningSlotAt(plain, TODAY, { learnedStart: clock.at(TODAY, 21 * 60 + 30) })).toEqual(clock.at(TODAY, 20 * 60));
    expect(eveningSlotAt(plain, TODAY, { learnedStart: clock.at(TODAY, 16 * 60) })).toEqual(clock.at(TODAY, 17 * 60 + 30));
    expect(fallbackSlotAt(plain, TODAY, clock.at(TODAY, 19 * 60))).toEqual(clock.at(TODAY, 20 * 60));
    expect(fallbackSlotAt(plain, TODAY, clock.at(TODAY, 21 * 60 + 15))).toEqual(clock.at(TODAY, 21 * 60 + 30));
  });
});

describe("2.4 stake classes, deadlines, and makeUpStep", () => {
  const twoNoGrace = history(run(-2, -1));
  it("classifies 2.4 stake classes across runs, grace, child, hidden streak, LS-2, rest, done, and make-up", () => {
    for (const [name, days, options, want] of [
      ["run of 2 no grace", twoNoGrace, {}, { target: "today", stake: "streak", streakAtStake: true }],
      ["run of 1", history(run(-1, -1)), {}, { target: "today", stake: "none" }],
      ["grace held", history(run(-5, -1)), {}, { stake: "grace", graceAtStake: true, graceHeld: 1 }],
      ["child", twoNoGrace, { profile: "child" as const }, { stake: "none" }],
      ["streak hidden", twoNoGrace, { showStreak: false }, { stake: "none" }],
      ["first week LS-2", history(run(-6, -1)), { setupDate: addDays(TODAY, -10) }, { stake: "none", firstWeekDay: 6 }],
      ["rest day", twoNoGrace, { restDay: true }, { target: null, stake: "none" }],
      ["today excused", history([...run(-2, -1), [0, "excused"]]), {}, { target: null, stake: "none" }],
      ["today done", history([...run(-2, -1), [0, "done"]]), {}, { target: null, stake: "none" }],
      ["yesterday make-up", history(run(-3, -2)), { now: clock.at(TODAY, 9 * 60) }, { target: "yesterday", makeUp: true, stake: "streak" }],
      ["new-rule starting grace", twoNoGrace, { rules: NEW_RULES }, { stake: "grace", graceHeld: 1, nextGraceIn: 6 }],
    ] as const) {
      expect([name, factsFor(days, options)]).toMatchObject([name, want]);
    }
  });

  it("graceStakeReal, afterDeadline, realDeadline phases, grace-covered make-up, and evening anchor grace words", () => {
    expect([graceStakeReal(0, 1), graceStakeReal(1, 1), graceStakeReal(2, 3), graceStakeReal(2, 4), graceStakeReal(3, 7)]).toEqual([false, true, false, true, true]);
    expect([afterDeadlineOf(10, 1), afterDeadlineOf(1, 1), afterDeadlineOf(7, 0), afterDeadlineOf(6, 0), afterDeadlineOf(2, 0), afterDeadlineOf(1, 0)]).toEqual(["grace", "grace", "hold", "restart", "restart", "none"]);
    expect(factsFor(history(run(-8, -1))).afterDeadline).toBe("grace");
    expect(factsFor(history([...run(-8, -1), [-7, "grace"], [-3, "grace"]])).afterDeadline).toBe("hold");
    expect(factsFor(history([...run(-2, -1), [0, "done"]])).afterDeadline).toBeNull();

    const input = baseClockInput();
    const [times, yesterday] = [engagementTimes(input, TODAY), engagementTimes(input, addDays(TODAY, -1))];
    const todayAt = (m: number) => realDeadline({ facts: factsFor(twoNoGrace), times, yesterday, evening: "streakStake", now: clock.at(TODAY, m) });
    expect(todayAt(19 * 60)).toMatchObject({ target: "today", endsAt: times.endsAt, recoverableUntil: times.cutoffTomorrow, phase: "evening" });
    expect(todayAt(21 * 60)).toMatchObject({ phase: "eager", escalation: "eager", lossWords: false, bedtime: true });
    expect(todayAt(22 * 60)).toMatchObject({ phase: "last", escalation: "ready", lossWords: true, bedtime: true });
    expect(todayAt(22 * 60 + 31)).toMatchObject({ phase: "last", bedtime: false });
    expect(todayAt(23 * 60)).toMatchObject({ phase: "rest", escalation: "steady", lossWords: false });
    expect(clock.minutesOf(times.cutoffTomorrow)).toBe(12 * 60 + 30);
    expect(realDeadline({ facts: factsFor(history([[-3, "done"]])), times, yesterday, evening: null, now: clock.at(TODAY, 19 * 60) })).toMatchObject({ target: "today", stake: "none", recoverableUntil: null, escalation: "steady" });

    const muAt = (m: number) => realDeadline({ facts: factsFor(history(run(-3, -2)), { now: clock.at(TODAY, m) }), times, yesterday, evening: null, now: clock.at(TODAY, m) });
    expect(muAt(8 * 60)).toMatchObject({ target: "yesterday", endsAt: times.cutoffToday, phase: "makeup", escalation: "steady" });
    expect(muAt(10 * 60)).toMatchObject({ phase: "makeupEager", escalation: "eager", lossWords: false });
    expect(muAt(11 * 60 + 15)).toMatchObject({ phase: "makeupEager", escalation: "eager", lossWords: true });
    expect(muAt(11 * 60 + 45)).toMatchObject({ phase: "makeupLast", escalation: "ready", lossWords: true });
    expect(makeUpPhase(times, clock.at(TODAY, 9 * 60 + 29))).toBe("makeup");

    const graceMuCases: [string, HabitDay[], HabitRules, number | null][] = [
      ["new rules, 0 held", history([...run(-4, -2), [-1, "grace"]]), NEW_RULES, 0],
      ["old rules, 0 held", history([...run(-12, -7), [-6, "grace"], ...run(-5, -2), [-1, "grace"]]), OLD_RULES, 0],
      ["old rules, more held", history([...run(-20, -2), [-1, "grace"]]), OLD_RULES, null],
    ];
    for (const [name, days, rules, held] of graceMuCases) {
      for (const m of [9 * 60, 10 * 60 + 30, 11 * 60 + 15, 11 * 60 + 45]) {
        const now = clock.at(TODAY, m);
        const facts = factsFor(days, { now, rules });
        expect([name, m, facts]).toMatchObject([name, m, { target: "yesterday", makeUp: true, stake: "grace", streakAtStake: false, graceAtStake: true, afterDeadline: "grace" }]);
        if (held !== null) expect(facts.graceHeld).toBe(held); else expect(facts.graceHeld).toBeGreaterThanOrEqual(1);
        expect([name, m, realDeadline({ facts, times, yesterday, evening: null, now })]).toMatchObject([name, m, { escalation: "steady", lossWords: false, graceStakeWords: true }]);
      }
    }

    const evInput = baseClockInput({ anchor: { kind: "clock", minutes: 18 * 60 + 30 } });
    const [evTimes, evYest] = [engagementTimes(evInput, TODAY), engagementTimes(evInput, addDays(TODAY, -1))];
    expect(evTimes.eveningAt).toEqual(clock.at(TODAY, 21 * 60));
    const gFacts = factsFor(history(run(-5, -1)));
    expect(gFacts).toMatchObject({ stake: "grace", graceHeld: 1 });
    const gAt = (m: number) => realDeadline({ facts: gFacts, times: evTimes, yesterday: evYest, evening: "graceStake", now: clock.at(TODAY, m) });
    expect(gAt(20 * 60 + 59)).toMatchObject({ escalation: "steady", graceStakeWords: false });
    expect(gAt(21 * 60)).toMatchObject({ escalation: "eager", graceStakeWords: true });
    expect(gAt(22 * 60 + 30)).toMatchObject({ escalation: "eager", graceStakeWords: true, lossWords: false });
  });

  it("makeUpStep D-34 keeps both days across all page/minute minimums and nothing less does", () => {
    const minimums = WIRD_MINIMUM_PAGE_OPTIONS.flatMap((pages) => WIRD_MINIMUM_MINUTE_OPTIONS.map((minutes) => [`${pages}p,${minutes}m`, { pages, minutes }] as const));
    for (const [, minimum] of minimums) {
      const opts = { studyCounts: false, retentionCounts: false };
      const step = makeUpStep(minimum, minimum, "page");
      expect(step).toEqual({ unit: "pages", pages: 2 * minimum.pages });
      const split = (count: number) => {
        const [mu, tm]: { cardId: string; durationMs: number }[][] = [[], []];
        for (let i = 0; i < count; i += 1) (meetsMinimum(tallyReviews(mu, opts), minimum) ? tm : mu).push({ cardId: `half:${i}`, durationMs: 0 });
        return meetsMinimum(tallyReviews(mu, opts), minimum) && meetsMinimum(tallyReviews(tm, opts), minimum);
      };
      const halves = Math.round(2 * minimum.pages * 2);
      expect([split(halves), split(halves - 1)]).toEqual([true, false]);

      expect(makeUpStep(minimum, minimum, "ayah")).toEqual({ unit: "minutes", minutes: 2 * minimum.minutes });
      const byTime = (count: number) => {
        let [muMs, tmMs] = [0, 0];
        for (let i = 0; i < count; i += 1) if (muMs >= minimum.minutes * MINUTE) tmMs += MINUTE; else muMs += MINUTE;
        const met = (ms: number) => meetsMinimum({ pageUnits: 0, countedMs: ms, memorizeStep: false }, minimum);
        return met(muMs) && met(tmMs);
      };
      expect([byTime(2 * minimum.minutes), byTime(2 * minimum.minutes - 1)]).toEqual([true, false]);
    }
  });

  it("makeUpStep is worded in the minimum's unit", () => {
    const words = (m: WirdMinimum, u: PlanUnit) => { const s = makeUpStep(m, m, u); return [formatStep(s, "en"), formatStep(s, "ar")]; };
    expect(words({ pages: 1, minutes: 5 }, "page")).toEqual(["2 pages", "صفحتان"]);
    expect(words({ pages: 0.5, minutes: 5 }, "half")).toEqual(["1 page", "صفحة واحدة"]);
    expect(words({ pages: 3, minutes: 5 }, "page")).toEqual(["6 pages", "٦ صفحات"]);
    expect(words({ pages: 1, minutes: 5 }, "ayah")).toEqual(["10 minutes", "١٠ دقائق"]);
    expect(words({ pages: 1, minutes: 15 }, "ayah")).toEqual(["30 minutes", "٣٠ دقيقة"]);
  });
});

describe("2.5.1 evening kind", () => {
  const none: EveningFacts = { dayOpen: true, firstWeekEvening: false, child: false, streakAtStake: false, graceAtStake: false, graceStakeReal: false, buddyKeptToday: false, milestoneIn: 10, monthGoal: null, showStreak: true };
  const holding: Record<EveningKind, Partial<EveningFacts>> = {
    firstWeek: { firstWeekEvening: true }, calm: { calmEvenings: true }, streakStake: { streakAtStake: true },
    buddy: { buddyKeptToday: true }, milestone: { milestoneIn: 2 }, month: { monthGoal: { on: true, stillPossible: true, need: 3 } },
    graceStake: { graceAtStake: true, graceStakeReal: true }, gain: {},
  };

  it("enforces priority order, closed day, weekly caps, 3-in-a-row skip, child/hidden-streak rules, and P-17 settle", () => {
    EVENING_KINDS.forEach((kind, i) => {
      const lower = EVENING_KINDS.slice(i).reduce<Partial<EveningFacts>>((all, k) => ({ ...all, ...holding[k] }), {});
      expect(eveningKind({ ...none, ...lower })).toBe(kind);
    });
    expect(eveningKind({ ...none, dayOpen: false, streakAtStake: true })).toBeNull();

    const streak = { ...none, streakAtStake: true };
    expect(eveningKind(streak, ["gain", "streakStake", "gain", "streakStake", "streakStake", "gain", "gain"])).toBe("streakStake");
    expect(eveningKind(streak, ["streakStake", "streakStake", "gain", "streakStake", "streakStake", "gain", "gain"])).toBe("gain");
    expect(eveningKind(streak, ["streakStake", "streakStake", "gain", "streakStake", "streakStake", "gain", "gain", "gain"])).toBe("streakStake");
    const grace = { ...none, graceAtStake: true, graceStakeReal: true };
    expect(eveningKind(grace, ["graceStake", "gain", "gain", "gain", "gain", "gain", "milestone"])).toBe("graceStake");
    expect(eveningKind(grace, ["graceStake", "gain", "gain", "graceStake", "gain", "gain", "milestone"])).toBe("gain");
    expect(eveningKind({ ...none, graceAtStake: true, graceStakeReal: false })).toBe("gain");

    const milestone = { ...none, milestoneIn: 1 };
    expect(eveningKind(milestone, ["milestone", "milestone"])).toBe("milestone");
    expect(eveningKind(milestone, ["milestone", "milestone", "milestone"])).toBe("gain");
    expect(eveningKind({ ...milestone, buddyKeptToday: true }, ["buddy", "buddy", "buddy"])).toBe("milestone");
    expect(eveningKind(none, ["gain", "gain", "gain"])).toBe("gain");
    expect(eveningKind(streak, ["streakStake", "streakStake", "streakStake"])).toBe("streakStake");
    expect(eveningKind({ ...none, child: true }, ["calm", "calm", "calm"])).toBe("calm");
    expect(eveningKind({ ...none, child: true, firstWeekEvening: true })).toBe("firstWeek");
    expect(eveningKind({ ...none, showStreak: false, streakAtStake: true, graceAtStake: true, graceStakeReal: true })).toBe("gain");
    expect(eveningKind({ ...none, child: true, buddyKeptToday: true })).toBe("calm");

    const at = clock.at(TODAY, 20 * 60);
    const pub = { kind: "streakStake" as const, publishedAt: clock.at(TODAY, 19 * 60) };
    expect(settleEveningKind(pub, { ...streak, buddyKeptToday: true }, [], at)).toBe("streakStake");
    expect(settleEveningKind(pub, grace, [], at)).toBe("graceStake");
    expect(settleEveningKind(pub, { ...streak, dayOpen: false }, [], at)).toBeNull();
    expect(settleEveningKind({ kind: "gain", publishedAt: null }, streak, [], at)).toBe("streakStake");
    expect(settleEveningKind(null, streak, [], at)).toBe("streakStake");
  });
});

describe("2.8 describeStep, forecastStep & 2.7 dayState", () => {
  const zero = { pageUnits: 0, countedMs: 0, memorizeStep: false };
  const steps: Record<StudyStep["kind"] | "done" | "no_plan" | "failed", StudyStep> = {
    welcome_back: { kind: "welcome_back", href: "/hifz/review" }, review: { kind: "review", href: "/hifz/review" },
    memorize: { kind: "memorize", href: "/hifz/memorize" }, cards: { kind: "cards", href: "/flashcards/session" },
    home: { kind: "home", reason: "done" }, done: { kind: "home", reason: "done" }, no_plan: { kind: "home", reason: "no_plan" }, failed: { kind: "home", reason: "failed" },
  };
  const text = (input: Partial<StepInput> & Pick<StepInput, "study">) => {
    const r = describeStep({ minimum: MIN, tally: zero, planUnit: "page", ...input });
    return { key: r.key, en: r.step && formatStep(r.step, "en"), ar: r.step && formatStep(r.step, "ar"), surah: r.surah };
  };

  it("describes steps, minimumLeft, minuteSplit, lighterStep, forecastStep, and formatNewLines", () => {
    for (const [unit, en, ar] of [["page", "1 page", "صفحة واحدة"], ["half", "1 page", "صفحة واحدة"], ["ayah", "5 minutes", "٥ دقائق"], [null, "1 page", "صفحة واحدة"]] as const) {
      expect(text({ study: { step: steps.review }, planUnit: unit, surah: 18 })).toEqual({ key: "review", en, ar, surah: 18 });
      expect(text({ study: { step: steps.welcome_back }, planUnit: unit })).toMatchObject({ key: "welcome_back", en, ar });
    }
    const left = (u: number) => formatStep(minimumLeft({ pages: 2, minutes: 15 }, { ...zero, pageUnits: u }, "page")!, "en");
    expect([left(90), left(105), left(30), left(60)]).toEqual(["half a page", "less than a page", "2 pages", "1 page"]);
    expect([minimumLeft(MIN, { ...zero, pageUnits: 60 }, "page"), minimumLeft(MIN, { ...zero, countedMs: 5 * MINUTE }, "page"), minimumLeft(MIN, { ...zero, memorizeStep: true }, "ayah")]).toEqual([null, null, null]);
    expect([2.4, 2.5, 3.5, 4.9].map((m) => formatStep(minimumLeft(MIN, { ...zero, countedMs: m * MINUTE }, "ayah")!, "en"))).toEqual(["3 minutes", "3 minutes", "2 minutes", "1 minute"]);
    expect(formatStep(minimumLeft(MIN, { ...zero, pageUnits: 30 }, "page")!, "ar")).toBe("نصف صفحة");
    expect(formatStep(minimumLeft(MIN, { ...zero, pageUnits: 45 }, "page")!, "ar")).toBe("أقل من صفحة");

    expect(wholeMinutes(100_000)).toBe(2);
    expect(minuteSplit(5, 100_000)).toEqual({ done: 1, left: 4 });
    expect(minimumLeft(MIN, { ...zero, countedMs: 100_000 }, "ayah")).toEqual({ unit: "minutes", minutes: 4 });
    for (let ms = 0; ms < 5 * MINUTE; ms += 7_000) {
      const { done, left: l } = minuteSplit(5, ms);
      expect(done + l).toBe(5);
      expect(l).toBeGreaterThanOrEqual(1);
      expect(ms + l * MINUTE).toBeGreaterThanOrEqual(5 * MINUTE);
      expect(done * MINUTE).toBeLessThanOrEqual(ms);
    }

    expect(text({ study: { step: steps.memorize }, newLines: 3 })).toEqual({ key: "memorize", en: "3 new lines", ar: "٣ أسطر جديدة", surah: null });
    expect(text({ study: { step: steps.memorize }, newLines: 0 })).toMatchObject({ key: "memorize", en: "1 page" });
    expect(text({ study: { step: steps.cards }, cardsMeetMinimum: true, surah: 2 })).toEqual({ key: "cards", en: "a few cards", ar: "بطاقات قليلة", surah: null });
    expect(text({ study: { step: steps.cards }, cardsMeetMinimum: false })).toMatchObject({ en: "5 minutes", ar: "٥ دقائق" });
    for (const reason of ["done", "no_plan", "failed"] as const) expect(text({ study: { step: steps[reason] } })).toEqual({ key: reason, en: null, ar: null, surah: null });

    const lighter = (m: WirdMinimum, u: PlanUnit) => [formatStep(lighterStep(m, u), "en"), formatStep(lighterStep(m, u), "ar")];
    expect(lighter({ pages: 1, minutes: 5 }, "page")).toEqual(["half a page", "نصف صفحة"]);
    expect(lighter({ pages: 0.5, minutes: 5 }, "page")).toEqual(["half a page", "نصف صفحة"]);
    expect(lighter({ pages: 3, minutes: 5 }, "page")).toEqual(["1 page", "صفحة واحدة"]);
    expect(lighter({ pages: 1, minutes: 5 }, "ayah")).toEqual(["3 minutes", "٣ دقائق"]);
    expect(lighter({ pages: 1, minutes: 15 }, "ayah")).toEqual(["5 minutes", "٥ دقائق"]);
    expect(text({ study: { step: steps.welcome_back }, minimum: { pages: 0.5, minutes: 3 } })).toMatchObject({ en: "half a page" });

    const todayStep = describeStep({ study: { step: steps.review }, minimum: MIN, tally: { ...zero, pageUnits: 30 }, planUnit: "page" });
    const plan = { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] } as const;
    const fc = (o: Partial<Parameters<typeof forecastStep>[0]> = {}) => forecastStep({
      date: addDays(TODAY, 1), today: TODAY, todayStep, plan, minimum: MIN, facts: { surah: 67, pages: 4, range: "67:1-5" }, hasMemorized: true, ...o,
    });
    expect(fc({ date: TODAY })).toBe(todayStep);
    expect(fc()).toEqual({ key: "review", step: { unit: "pages", pages: 1 }, fullStep: null, lighterStep: { unit: "pages", pages: 0.5 }, surah: 67 });
    expect(fc({ plan: { ...plan, unit: "ayah" } }).step).toEqual({ unit: "minutes", minutes: 5 });
    expect(fc({ plan: { ...plan, method: "review_only", newPerDay: 0 } }).key).toBe("review");
    expect(fc({ hasMemorized: false })).toMatchObject({ key: "memorize", surah: null, step: { unit: "newLines", lines: 7 } });
    expect(fc({ hasMemorized: false, plan: { ...plan, newPerDay: 1 } }).step).toEqual({ unit: "newLines", lines: 15 });
    expect(fc({ hasMemorized: false, plan: { ...plan, newPerDay: 0.1 } }).step).toEqual({ unit: "pages", pages: 1 });
    const offDays = [0, 1, 2, 3, 4, 5, 6].filter((w) => w !== new Date(`${addDays(TODAY, 1)}T12:00:00Z`).getUTCDay());
    expect(fc({ hasMemorized: false, plan: { ...plan, studyDays: offDays } }).key).toBe("review");
    expect(fc({ plan: null })).toMatchObject({ key: "no_plan", step: null });

    for (const [n, en, ar] of [
      [1, "1 new line", "سطر واحد جديد"], [2, "2 new lines", "سطران جديدان"], [3, "3 new lines", "٣ أسطر جديدة"],
      [10, "10 new lines", "١٠ أسطر جديدة"], [11, "11 new lines", "١١ سطرًا جديدًا"], [12, "12 new lines", "١٢ سطرًا جديدًا"],
      [99, "99 new lines", "٩٩ سطرًا جديدًا"], [100, "100 new lines", "١٠٠ سطر جديد"], [101, "101 new lines", "١٠١ سطر جديد"],
      [103, "103 new lines", "١٠٣ أسطر جديدة"], [111, "111 new lines", "١١١ سطرًا جديدًا"],
    ] as [number, string, string][]) {
      expect([formatNewLines(n, "en"), formatNewLines(n, "ar")]).toEqual([en, ar]);
    }
  });

  it("dayState totality, headline mapping, withRestDay precedence, and describe()", () => {
    const kinds: DayHeadlineKind[] = ["earn_back", "make_up_open", "done_today", "excused_today", "paused", "rest_day", "kept_today", "at_risk", "fresh_start", "start", "empty"];
    for (const kind of kinds) for (const planLeft of [0, 1, 3]) for (const hasPlan of [true, false]) expect(DAY_STATES).toContain(dayState({ kind }, { planLeft, hasPlan }));
    const at = (kind: DayHeadlineKind, planLeft = 0, hasPlan = true) => dayState({ kind }, { planLeft, hasPlan });
    expect([
      at("earn_back"), at("make_up_open"), at("done_today", 0), at("done_today", 2), at("excused_today"),
      at("rest_day"), at("kept_today"), at("paused"), at("at_risk"), at("fresh_start"), at("start"), at("empty", 0, true), at("empty", 0, false),
    ]).toEqual(["DAY-EARNBACK", "DAY-MAKEUP", "DAY-DONE", "DAY-KEPT", "DAY-OFF", "DAY-OFF", "DAY-OFF", "DAY-PAUSED", "DAY-OPEN", "DAY-FRESH", "DAY-START", "DAY-START", "DAY-NOPLAN"]);

    const wr = (kind: DayHeadlineKind, restDay: boolean) => dayState(withRestDay({ kind }, restDay), { planLeft: 1, hasPlan: true });
    for (const kind of ["kept_today", "at_risk", "fresh_start", "start", "empty"] as const) expect([kind, wr(kind, true)]).toEqual([kind, "DAY-OFF"]);
    expect([wr("fresh_start", false), wr("empty", false), wr("earn_back", true), wr("make_up_open", true), wr("done_today", true), wr("excused_today", true), wr("paused", true)]).toEqual([
      "DAY-FRESH", "DAY-START", "DAY-EARNBACK", "DAY-MAKEUP", "DAY-KEPT", "DAY-OFF", "DAY-PAUSED",
    ]);

    const days = history(run(-5, -1));
    const input = baseClockInput();
    const now = clock.at(TODAY, 21 * 60 + 30);
    const snapOf = (d: HabitDay[]) => buildHabitSnapshot({ days: d, today: TODAY, now, makeUpCutoff: clock.at(TODAY, 750), pause: null, goal: null, rules: OLD_RULES });
    const base = {
      snapshot: snapOf(days), days, rules: OLD_RULES, minimum: MIN, setupDate: addDays(TODAY, -22),
      step: describeStep({ study: { step: steps.review }, minimum: MIN, tally: zero, planUnit: "page" }),
      times: engagementTimes(input, TODAY), yesterdayTimes: engagementTimes(input, addDays(TODAY, -1)),
      prefs: { profile: "self" as const, showStreak: true, calmEvenings: false, weekStart: 6 },
      evening: "graceStake" as const, now, planLeft: 1, hasPlan: true,
    };
    expect(describeDay(base)).toMatchObject({ dayState: "DAY-OPEN", evening: "graceStake", deadline: { stake: "grace", escalation: "eager", graceStakeWords: true } });
    expect(describeDay({ ...base, restDay: true })).toMatchObject({ dayState: "DAY-OFF", evening: null, deadline: { target: null, stake: "none", escalation: "steady" }, flags: { restDay: true } });
    const freshDays = history(run(-12, -9));
    const fresh = { ...base, snapshot: snapOf(freshDays), days: freshDays, evening: null };
    expect(fresh.snapshot.headline.kind).toBe("fresh_start");
    expect(describeDay(fresh)).toMatchObject({ dayState: "DAY-FRESH", flags: { gapTier: "7" } });
    expect(describeDay({ ...fresh, restDay: true })).toMatchObject({ dayState: "DAY-OFF", facts: { target: null }, flags: { restDay: true, gapTier: null } });
    const empty = { ...base, snapshot: snapOf([]), days: [], evening: null };
    expect(empty.snapshot.headline.kind).toBe("empty");
    expect(describeDay(empty)).toMatchObject({ dayState: "DAY-START", facts: { target: "today" } });
    expect(describeDay({ ...empty, restDay: true })).toMatchObject({ dayState: "DAY-OFF", facts: { target: null } });
  });
});

describe("2.4 facts & 2.6 lifecycle states", () => {
  it("lifetime tiers/milestones, milestoneIn, full weeks, gap/return week, nightSitter, firstWeek, setupDate, firstRun, gapTier", () => {
    expect([0, 9, 10, 39, 40, 100, 365, 999, 1000, 1499, 1500, 2000].map(lifetimeTier)).toEqual([0, 0, 1, 1, 2, 3, 5, 7, 8, 8, 9, 10]);
    expect([10, 40, 100, 200, 300, 365, 500, 700, 1000, 1500, 2000].every(isLifetimeMilestone)).toBe(true);
    expect([9, 250, 1001, 1250].some(isLifetimeMilestone)).toBe(false);
    expect([nextLifetimeMilestone(365), nextLifetimeMilestone(1000)]).toEqual([500, 1500]);
    expect([10, 30, 100, 200, 365, 730, 1095].every(isFullDaysMilestone)).toBe(true);
    expect([11, 400].some(isFullDaysMilestone)).toBe(false);

    const d12 = history(run(-12, -1));
    expect(factsFor(d12)).toMatchObject({ streak: 12, nextMilestone: 14, streakMilestoneIn: 2, lifetimeMilestoneIn: 28, milestoneIn: 2, milestoneKind: "streak", eve: false });
    expect(factsFor(d12, { showStreak: false })).toMatchObject({ streakMilestoneIn: null, milestoneIn: 28, milestoneKind: "lifetime" });
    expect(factsFor(history([...run(-120, -34), ...run(-11, -1)]))).toMatchObject({ streak: 11, lifetime: 98, nextMilestone: 14, streakMilestoneIn: 3, nextLifetimeMilestone: 100, lifetimeMilestoneIn: 2, milestoneIn: 2, milestoneKind: "lifetime" });
    expect(factsFor(history(run(-13, -1)))).toMatchObject({ eve: true, milestoneIn: 1 });

    const ws = weekdayOf(addDays(TODAY, -7));
    const week = (s: DayStatus[]) => new Map(history(s.map((st, i) => [i - 7, st] as [number, DayStatus])).map((d) => [d.localDate, d]));
    expect(countFullWeeks(week(["done", "done", "made_up", "excused", "paused", "done", "done"]), TODAY, ws)).toBe(1);
    expect(countFullWeeks(week(["done", "done", "grace", "done", "done", "done", "done"]), TODAY, ws)).toBe(0);
    expect(countFullWeeks(week(["excused", "excused", "excused", "excused", "excused", "excused", "excused"]), TODAY, ws)).toBe(0);
    expect(countFullWeeks(week(["done", "done", "done", "done", "done", "done"]), TODAY, ws)).toBe(0);

    const toMap = (days: HabitDay[]) => new Map(days.map((d) => [d.localDate, d]));
    expect(gapOn(toMap(history([[-1, "done"]])), TODAY)).toBe(1);
    expect(gapOn(toMap(history([[-4, "done"], [-3, "excused"], [-2, "paused"]])), TODAY)).toBe(2);
    expect(gapOn(toMap(history([[0, "done"]])), TODAY)).toBe(0);
    expect(gapOn(toMap([]), TODAY)).toBeNull();
    expect(returnWeekDay(toMap(history([[-20, "done"], [-2, "done"], [-1, "done"], [0, "done"]])), TODAY)).toBe(3);
    expect(returnWeekDay(toMap(history([[-20, "done"], [0, "done"]])), TODAY)).toBe(1);
    expect(returnWeekDay(toMap(history([[-20, "done"], [-9, "done"]])), TODAY)).toBeNull();
    expect(factsFor(history([[-20, "done"], [0, "done"]]))).toMatchObject({ returnDay: true, returnWeekDay: 1 });

    expect(isNightSitter([30, 60, 200, 100, 600, 1300, 900])).toBe(true);
    expect(isNightSitter([30, 60, 200, 600, 700, 1300, 900])).toBe(false);
    expect(isNightSitter([30, 60, 200, 100, 600, 1300, 900, 700, 800, 900])).toBe(false);

    const setup = addDays(TODAY, -5);
    expect(factsFor(history([[-1, "done"]]), { setupDate: setup })).toMatchObject({ firstWeekDay: 1, firstWeekEvening: true, wirdDayNumber: 2 });
    expect(factsFor(history(run(-6, -1)), { setupDate: setup })).toMatchObject({ firstWeekDay: 6, firstWeekEvening: true });
    expect(factsFor(history(run(-7, -1)), { setupDate: addDays(TODAY, -8) })).toMatchObject({ firstWeekDay: 7, firstWeekEvening: false });
    expect(factsFor(history(run(-8, -1)), { setupDate: addDays(TODAY, -8) })).toMatchObject({ firstWeekDay: null });
    expect(factsFor(history([[-1, "done"]]), { setupDate: addDays(TODAY, -22) })).toMatchObject({ firstWeekDay: null, firstWeekEvening: false });
    expect(factsFor([], { setupDate: setup })).toMatchObject({ firstWeekDay: null, lifetime: 0, wirdDayNumber: 1 });

    const late = factsFor(history([[-1, "done"]]), { setupDate: addDays(TODAY, -26) });
    expect(late).toMatchObject({ firstWeekDay: 1, firstWeekEvening: true, wirdDayNumber: 2 });
    expect(lifecycleOf({ facts: late, days: new Map(), hasPlan: true }).state).toBe("LS-2");
    const started = factsFor(history(run(-5, -1)), { setupDate: addDays(TODAY, -26) });
    expect(started.firstWeekDay).toBeNull();
    expect(lifecycleOf({ facts: started, days: new Map(), hasPlan: true }).state).toBe("LS-3");

    const pDays = history([[-30, "done"], [-29, "excused"], [-3, "done"]]);
    expect([setupDateOf(addDays(TODAY, -2), pDays), planStartOf(addDays(TODAY, -2), pDays), setupDateOf(null, pDays)]).toEqual([addDays(TODAY, -30), addDays(TODAY, -30), addDays(TODAY, -30)]);
    const lateDays = history([[-40, "excused"], [-18, "done"]]);
    expect([setupDateOf(addDays(TODAY, -40), lateDays), planStartOf(addDays(TODAY, -40), lateDays), planStartOf(addDays(TODAY, -40), history([[-19, "done"]]))]).toEqual([addDays(TODAY, -40), addDays(TODAY, -18), addDays(TODAY, -40)]);

    expect(factsFor(history(run(-3, -1)))).toMatchObject({ firstRun: true, bestNotJustEnded: true });
    expect(factsFor(history([...run(-10, -6), [-1, "done"]]))).toMatchObject({ firstRun: false, bestNotJustEnded: false });
    expect(factsFor(history([...run(-20, -15), ...run(-6, -5), [-1, "done"]])).bestNotJustEnded).toBe(true);
    expect(factsFor([]).bestNotJustEnded).toBe(false);
    expect([null, 0, 1, 6, 7, 13, 14, 29, 30, 119, 120].map(gapTier)).toEqual([null, null, "short", "short", "7", "7", "14", "14", "30", "30", "quiet"]);
  });

  it("latestReturn agrees with the gap definition and visits each day a bounded number of times", () => {
    const reference = (days: DayMap, today: LocalDate, rest: (d: LocalDate) => boolean) => {
      const wird = [...days.values()].filter((d) => d.localDate <= today && (d.status === "done" || d.status === "made_up")).map((d) => d.localDate).sort();
      for (let i = wird.length - 1; i >= 1; i -= 1) {
        const gap = gapBefore(days, wird[i], rest);
        if (gap !== null && gap >= 7) { const open = gapOn(days, today, rest); return open !== null && open >= 7 ? null : wird[i]; }
      }
      return null;
    };
    const statuses: (DayStatus | null)[] = ["done", "done", "made_up", "excused", "paused", "grace", null, null, null];
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let trial = 0; trial < 300; trial += 1) {
      const entries: [number, DayStatus][] = [];
      const blank = rand() < 0.5 ? Math.floor(rand() * 12) : 0;
      for (let o = -60; o <= 0; o += 1) {
        const st = o > -blank - 20 && o < -20 ? null : statuses[Math.floor(rand() * statuses.length)];
        if (st) entries.push([o, st]);
      }
      const map: DayMap = new Map(history(entries).map((d) => [d.localDate, d]));
      const restW = Math.floor(rand() * 8);
      const rest = (d: LocalDate) => weekdayOf(d) === restW;
      expect([trial, latestReturn(map, TODAY, rest)]).toEqual([trial, reference(map, TODAY, rest)]);
    }
    class CountingMap<K, V> extends Map<K, V> {
      visits = 0;
      override get(k: K) { this.visits += 1; return super.get(k); }
      override values() { this.visits += this.size; return super.values(); }
    }
    const long = new CountingMap<LocalDate, HabitDay>(history(run(-1500, -1)).map((d) => [d.localDate, d]));
    expect(latestReturn(long, TODAY)).toBeNull();
    expect(long.visits).toBeLessThan(10 * 1500);
  });

  it("2.6 lifecycle states: LS-0..LS-10, steady 20-of-28 window, and hasBuildingHistory", () => {
    const D: LocalDate = "2026-11-12";
    const mapOf = (e: Record<LocalDate, DayStatus>): DayMap => new Map(Object.entries(e).map(([localDate, status]) => [localDate, { localDate, status, fullMet: false }]));
    const done = (from: number, to: number, st: DayStatus = "done"): Record<LocalDate, DayStatus> =>
      Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [addDays(D, from + i), st]));
    const state = (input: Partial<Parameters<typeof lifecycleOf>[0]> & { f?: Partial<{ lifetime: number; firstWeekDay: number | null; gap: number | null; returnWeekDay: number | null }> }) =>
      lifecycleOf({ facts: { today: D, lifetime: 20, firstWeekDay: null, gap: 1, returnWeekDay: null, ...input.f }, days: input.days ?? new Map(), hasPlan: input.hasPlan ?? true, startSince: input.startSince, restDays: input.restDays }).state;

    expect([
      state({ f: { lifetime: 0, gap: null }, hasPlan: false }),
      state({ f: { lifetime: 0, gap: null }, startSince: addDays(D, -27) }),
      state({ f: { lifetime: 0, gap: null }, startSince: addDays(D, -28) }),
      state({ f: { gap: 120 } }), state({ f: { gap: 119 } }), state({ f: { gap: 30 } }), state({ f: { gap: 29 } }), state({ f: { gap: 14 } }),
      state({ f: { gap: 7, firstWeekDay: 3 } }), state({ f: { gap: 2, firstWeekDay: 3 } }), state({ f: { gap: 6, returnWeekDay: 3 } }),
      state({ f: { gap: 1, returnWeekDay: 3, lifetime: 70 } }), state({ f: { gap: 1, firstWeekDay: 4, lifetime: 4 } }), state({ f: { gap: 1, lifetime: 20 } }),
    ]).toEqual(["LS-0", "LS-1", "LS-10", "LS-10", "LS-8", "LS-8", "LS-7", "LS-7", "LS-6", "LS-5", "LS-5", "LS-9", "LS-2", "LS-3"]);

    const steady = mapOf(done(-28, -1));
    expect([state({ f: { lifetime: 60 }, days: steady }), state({ f: { lifetime: 59 }, days: steady })]).toEqual(["LS-4", "LS-3"]);
    const thin = mapOf({ ...done(-19, -1), ...done(-28, -20, "grace") });
    expect([recentWirdDays(thin, D), state({ f: { lifetime: 80 }, days: thin })]).toEqual([19, "LS-3"]);
    const excused = mapOf({ ...done(-37, -10), ...done(-9, -1, "excused") });
    expect([recentWirdDays(excused, D), state({ f: { lifetime: 80 }, days: excused })]).toEqual([28, "LS-4"]);
    const rest = (d: LocalDate) => weekdayOf(d) === 5;
    expect(recentWirdDays(mapOf(Object.fromEntries(Object.entries(done(-40, -1)).filter(([d]) => !rest(d)))), D, rest)).toBe(28);
    expect([hasBuildingHistory(7), hasBuildingHistory(8)]).toEqual([false, true]);
  });
});
