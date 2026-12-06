/**
 * WP-02 (engagement spec v4, 10.1): lib/engagement's clock, facts, deadline, step and evening kind,
 * and the 2.3 times in lib/notifications/day-times.ts.
 */
import { addDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import {
  meetsMinimum,
  tallyReviews,
  WIRD_MINIMUM_MINUTE_OPTIONS,
  WIRD_MINIMUM_PAGE_OPTIONS,
  type WirdMinimum,
} from "@/lib/habit/minimum";
import type { HabitRules } from "@/lib/habit/rules-date";
import { parseHabitSettings, parseSleepTime } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayMap } from "@/lib/habit/streak";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { formatNewLines } from "@/lib/i18n/count";
import { hasBuildingHistory, lifecycleOf, recentWirdDays } from "@/lib/engagement/lifecycle";
import { engagementTimes, sleepMinutesFor, type EngagementClockInput } from "@/lib/engagement/clock";
import { eagerStartOf, makeUpPhase, realDeadline, todayPhase, type TodayPhase } from "@/lib/engagement/deadline";
import {
  dayState,
  DAY_STATES,
  describe as describeDay,
  gapTier,
  withRestDay,
  type DayHeadlineKind,
} from "@/lib/engagement/describe";
import {
  EVENING_KINDS,
  eveningKind,
  settleEveningKind,
  type EveningFacts,
  type EveningKind,
} from "@/lib/engagement/evening";
import {
  afterDeadlineOf,
  countFullWeeks,
  deriveFacts,
  gapBefore,
  gapOn,
  graceStakeReal,
  isFullDaysMilestone,
  isLifetimeMilestone,
  isNightSitter,
  latestReturn,
  lifetimeTier,
  nextLifetimeMilestone,
  planStartOf,
  returnWeekDay,
  setupDateOf,
} from "@/lib/engagement/facts";
import {
  describeStep,
  forecastStep,
  formatStep,
  lighterStep,
  makeUpStep,
  minimumLeft,
  minuteSplit,
  wholeMinutes,
  type PlanUnit,
  type StepInput,
} from "@/lib/engagement/step";
import { eveningSlotAt, fallbackSlotAt, quietNight, sleepAt, type NightInput } from "@/lib/notifications/day-times";
import { DEFAULT_ANCHOR } from "@/lib/notifications/types";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import type { StudyStep } from "@/lib/study/resolve";
import { buildCase, loadFixtures, PLACES } from "@/tests/jest/engagement-lifecycle";
import { zonedClock } from "@/tests/jest/zoned-clock";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TODAY: LocalDate = "2027-03-10";
/** Every run in these cases is counted the deployed way unless a case says otherwise. */
const OLD_RULES: HabitRules = { from: "9999-12-31", oldRulesThrough: null };
const NEW_RULES: HabitRules = { from: "2000-01-01", oldRulesThrough: null };
const MIN: WirdMinimum = { pages: 1, minutes: 5 };

function history(entries: readonly [number, DayStatus][]): HabitDay[] {
  return entries
    .map(([offset, status]) => ({ localDate: addDays(TODAY, offset), status, fullMet: false }))
    .sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
}
function run(from: number, to: number, status: DayStatus = "done"): [number, DayStatus][] {
  const out: [number, DayStatus][] = [];
  for (let day = from; day <= to; day += 1) out.push([day, status]);
  return out;
}

const clock = zonedClock("Asia/Riyadh");
/**
 * A setup date that puts the history past its first week: more than 21 days ago, and no more than
 * 21 days before the first wird day, so the week did not start late (planStartOf).
 */
function establishedSetup(days: readonly HabitDay[]): LocalDate {
  return days.reduce<LocalDate>((min, day) => (day.localDate < min ? day.localDate : min), addDays(TODAY, -22));
}

function factsFor(
  days: HabitDay[],
  options: Partial<{
    now: Date;
    rules: HabitRules;
    profile: "self" | "child";
    showStreak: boolean;
    setupDate: LocalDate | null;
    restDay: boolean;
  }> = {},
) {
  const now = options.now ?? clock.at(TODAY, 19 * 60);
  const rules = options.rules ?? OLD_RULES;
  const snapshot = buildHabitSnapshot({
    days,
    today: TODAY,
    now,
    makeUpCutoff: clock.at(TODAY, 12 * 60 + 30),
    pause: null,
    goal: null,
    rules,
  });
  return deriveFacts({
    days,
    snapshot,
    rules,
    setupDate: options.setupDate === undefined ? establishedSetup(days) : options.setupDate,
    profile: options.profile ?? "self",
    showStreak: options.showStreak ?? true,
    minimum: MIN,
    restDay: options.restDay ?? false,
  });
}

// ---------------------------------------------------------------------------------------------

describe("2.3 times", () => {
  const SLEEP = { "23:00": 23 * 60, "00:30": 30, "01:30": 90, "04:00": 240 } as const;
  const cases = Object.entries(PLACES).flatMap(([place, { zone, location }]) =>
    (["2026-12-21", "2027-06-21"] as const).flatMap((date) =>
      Object.entries(SLEEP).map(([sleep, minutes]) => ({
        name: `${place} ${date} R=${sleep}`,
        zone,
        location,
        date,
        minutes,
      })),
    ),
  );

  it.each(cases.map((entry) => [entry.name, entry] as const))("%s", (_name, { zone, location, date, minutes }) => {
    const zoned = zonedClock(zone);
    const prayers = createPrayerTimesLookup(location ? { ...location, madhab: "shafi", source: "manual" } : null);
    const input: EngagementClockInput = {
      clock: zoned,
      prayers,
      anchor: DEFAULT_ANCHOR,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: minutes,
    };
    const t = engagementTimes(input, date);
    const E = zoned.at(addDays(date, 1), 0);
    // R is after midnight exactly when the sleep time is before noon.
    expect(t.sleepAt.getTime() > E.getTime()).toBe(minutes < 12 * 60);
    expect(t.sleepDayAt.getTime()).toBe(Math.min(t.sleepAt.getTime(), E.getTime()));
    expect(t.endsAt).toEqual(E);
    // W follows R by at least 5 hours and never comes before Fajr − 30 min.
    expect(t.wakeAt.getTime()).toBeGreaterThanOrEqual(t.sleepAt.getTime() + 5 * HOUR);
    const fajr = prayers(addDays(date, 1))?.fajr;
    if (fajr) expect(t.wakeAt.getTime()).toBeGreaterThanOrEqual(fajr.getTime() - 30 * MINUTE);
    expect(quietNight(input, date)).toEqual({ startsAt: t.sleepAt, endsAt: t.wakeAt });
    // V never follows R_day, and with the bedtime reminder on V <= L − 90 min.
    expect(t.eveningAt).not.toBeNull();
    const V = t.eveningAt!;
    expect(V.getTime()).toBeLessThanOrEqual(t.sleepDayAt.getTime());
    expect(V.getTime()).toBeLessThanOrEqual(t.bedtimeAt.getTime() - 90 * MINUTE);
    expect(t.bedtimeAt.getTime()).toBe(t.sleepDayAt.getTime() - 30 * MINUTE);
    if (prayers(date)) expect(zoned.minutesOf(V)).toBeGreaterThanOrEqual(17 * 60 + 30);
    else expect(zoned.minutesOf(V)).toBe(21 * 60);

    // Phases never go back during the day, and the evening always ends in last. The literal
    // table below pins where each phase starts.
    for (const evening of ["streakStake", "gain"] as const) {
      // D-48: the eager start is min(V, R_day − 2 h) on a stake evening, else R_day − 2 h.
      const twoBefore = t.sleepDayAt.getTime() - 2 * HOUR;
      expect(eagerStartOf(t, evening).getTime()).toBe(
        evening === "streakStake" ? Math.min(V.getTime(), twoBefore) : twoBefore,
      );
      const order: TodayPhase[] = ["morning", "sitting", "day", "evening", "eager", "last", "rest"];
      let previous = -1;
      for (let at = zoned.at(date, 0).getTime(); at < E.getTime(); at += 5 * MINUTE) {
        const phase = todayPhase(t, evening, new Date(at));
        expect(order.indexOf(phase)).toBeGreaterThanOrEqual(previous);
        previous = order.indexOf(phase);
      }
      expect(todayPhase(t, evening, new Date(t.sleepDayAt.getTime() - MINUTE))).toBe("last");
    }
  });

  // Where each today phase starts, stated as clock times from 2.3 and 2.5 by hand: sitting is A to
  // A + 2 h, evening from R_day − 5 h, eager from min(V, R_day − 2 h) on a stake evening and from
  // R_day − 2 h otherwise, last from R_day − 1 h, rest from R_day when R is before midnight.
  // A is Fajr + 20 (05:20 with no prayer times); V is Isha + 20, or 21:00 with no prayer times.
  it.each([
    [
      "none 2026-12-21 R=23:00",
      "none",
      "2026-12-21",
      23 * 60,
      "morning 00:00, sitting 05:20, day 07:20, evening 18:00, eager 21:00, last 22:00, rest 23:00",
      "morning 00:00, sitting 05:20, day 07:20, evening 18:00, eager 21:00, last 22:00, rest 23:00",
    ],
    [
      "none 2026-12-21 R=00:30",
      "none",
      "2026-12-21",
      30,
      "morning 00:00, sitting 05:20, day 07:20, evening 19:00, eager 21:00, last 23:00",
      "morning 00:00, sitting 05:20, day 07:20, evening 19:00, eager 22:00, last 23:00",
    ],
    [
      "london 2026-12-21 R=23:00 (V 18:11)",
      "london",
      "2026-12-21",
      23 * 60,
      "morning 00:00, sitting 06:19, day 08:19, evening 18:00, eager 18:11, last 22:00, rest 23:00",
      "morning 00:00, sitting 06:19, day 08:19, evening 18:00, eager 21:00, last 22:00, rest 23:00",
    ],
    [
      "riyadh 2027-06-21 R=01:30 (V 20:35)",
      "riyadh",
      "2027-06-21",
      90,
      "morning 00:00, sitting 03:53, day 05:53, evening 19:00, eager 20:35, last 23:00",
      "morning 00:00, sitting 03:53, day 05:53, evening 19:00, eager 22:00, last 23:00",
    ],
  ] as const)("%s: phases start at stated clock times", (_name, place, date, minutes, stake, ordinary) => {
    const { zone, location } = PLACES[place];
    const zoned = zonedClock(zone);
    const prayers = createPrayerTimesLookup(location ? { ...location, madhab: "shafi", source: "manual" } : null);
    const t = engagementTimes(
      {
        clock: zoned,
        prayers,
        anchor: DEFAULT_ANCHOR,
        ramadanAnchor: null,
        isRamadan: () => false,
        sleepMinutes: minutes,
      },
      date,
    );
    const starts = (table: string) =>
      table.split(", ").map((entry) => {
        const [phase, hhmm] = entry.split(" ");
        const [h, m] = hhmm.split(":").map(Number);
        return { phase, minute: h * 60 + m };
      });
    for (const [evening, table] of [
      ["streakStake", stake],
      ["gain", ordinary],
    ] as const) {
      const expected = starts(table);
      for (let minute = 0; minute < 24 * 60; minute += 1) {
        const want = expected.filter((entry) => entry.minute <= minute).at(-1)!.phase;
        const got = todayPhase(t, evening, zoned.at(date, minute));
        if (got !== want) throw new Error(`${evening} ${Math.floor(minute / 60)}:${minute % 60}: ${got}, want ${want}`);
      }
    }
  });

  it("the 2.3 stake fixtures escalate from min(V, R_day − 2 h), show ready in last and nothing in rest", () => {
    const stake = loadFixtures().filter((fixture) => fixture.covers.includes("2.3:stake"));
    expect(stake).toHaveLength(40);
    // Stated by hand: London 2026-12-21 R=23:00 has V at 18:11, so eager from 18:11, ready from
    // 22:00 and steady from 23:00; with no prayer times R=00:30 is eager from 21:00 and ready from
    // 23:00 to midnight.
    const literal = (place: string, sleepTime: string, points: [string, string][]) => {
      const fixture = stake.find(
        (entry) => entry.place === place && entry.today === "2026-12-21" && entry.sleepTime === sleepTime,
      )!;
      const { oracle, clock: zoned } = buildCase(fixture);
      for (const [hhmm, want] of points) {
        const [h, m] = hhmm.split(":").map(Number);
        expect([place, hhmm, oracle.deadlineAt(zoned.at(fixture.today, h * 60 + m)).escalation]).toEqual([
          place,
          hhmm,
          want,
        ]);
      }
    };
    literal("london", "23:00", [
      ["18:10", "steady"],
      ["18:11", "eager"],
      ["21:59", "eager"],
      ["22:00", "ready"],
      ["22:59", "ready"],
      ["23:00", "steady"],
    ]);
    literal("none", "00:30", [
      ["20:59", "steady"],
      ["21:00", "eager"],
      ["22:59", "eager"],
      ["23:00", "ready"],
      ["23:59", "ready"],
    ]);
    for (const fixture of stake) {
      const { oracle } = buildCase(fixture);
      expect(oracle.eveningKind).toBe("streakStake");
      const eager = oracle.eagerStart.getTime();
      const rday = oracle.Rday.getTime();
      for (let at = eager - 15 * MINUTE; at < oracle.E.getTime(); at += 15 * MINUTE) {
        const deadline = oracle.deadlineAt(new Date(at));
        const want = at >= rday ? "steady" : at >= rday - HOUR ? "ready" : at >= eager ? "eager" : "steady";
        expect([fixture.id, new Date(at).toISOString(), deadline.escalation]).toEqual([
          fixture.id,
          new Date(at).toISOString(),
          want,
        ]);
        expect(deadline.lossWords).toBe(at >= rday - HOUR && at < rday);
      }
    }
  });

  it("the 2.3 ordinary-evening fixtures never go eager, and their grace stake is not real", () => {
    const ordinary = loadFixtures().filter((fixture) => fixture.covers.includes("2.3:nonstake"));
    expect(ordinary).toHaveLength(40);
    for (const fixture of ordinary) {
      const { oracle } = buildCase(fixture);
      expect(oracle.eveningKind).toBe("gain");
      for (let at = oracle.V!.getTime(); at < oracle.E.getTime(); at += 15 * MINUTE) {
        expect(oracle.deadlineAt(new Date(at)).escalation).toBe("steady");
      }
    }
  });

  describe("sleep time", () => {
    it("defaults by profile and clamps to the profile's range", () => {
      expect(sleepMinutesFor("self", null)).toBe(23 * 60);
      expect(sleepMinutesFor("child", null)).toBe(20 * 60 + 30);
      expect(sleepMinutesFor("self", 20 * 60)).toBe(21 * 60 + 30);
      expect(sleepMinutesFor("self", 90)).toBe(90);
      expect(sleepMinutesFor("self", 3 * 60)).toBe(90);
      expect(sleepMinutesFor("child", 23 * 60)).toBe(22 * 60);
      expect(sleepMinutesFor("child", 18 * 60)).toBe(19 * 60);
    });

    it("reads habit_sleep_time as HH:MM and ignores anything else", () => {
      expect(parseSleepTime("00:30")).toBe(30);
      expect(parseSleepTime("22:45")).toBe(22 * 60 + 45);
      for (const bad of ["24:00", "7:30", "22:60", "", undefined, "late"]) expect(parseSleepTime(bad)).toBeNull();
      expect(parseHabitSettings(new Map([["habit_sleep_time", "23:30"]])).sleepTime).toBe(23 * 60 + 30);
      expect(parseHabitSettings(new Map()).sleepTime).toBeNull();
    });

    const night = (overrides: Partial<NightInput> = {}): NightInput => ({
      clock,
      prayers: createPrayerTimesLookup({
        latitude: 24.71,
        longitude: 46.68,
        method: "UmmAlQura",
        madhab: "shafi",
        source: "manual",
      }),
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 22 * 60,
      ...overrides,
    });

    it("moves R to Taraweeh + 60 min in Ramadan with the after-Taraweeh anchor, never earlier", () => {
      const base = night();
      const isha = base.prayers(TODAY)!.isha;
      const ramadan = night({ ramadanAnchor: "after_taraweeh", isRamadan: () => true });
      expect(sleepAt(ramadan, TODAY).getTime()).toBe(
        Math.max(clock.at(TODAY, 22 * 60).getTime(), isha.getTime() + 150 * MINUTE),
      );
      expect(sleepAt(night({ ramadanAnchor: "before_suhoor", isRamadan: () => true }), TODAY)).toEqual(
        clock.at(TODAY, 22 * 60),
      );
      expect(
        sleepAt(night({ ramadanAnchor: "after_taraweeh", sleepMinutes: 90, isRamadan: () => true }), TODAY),
      ).toEqual(clock.at(addDays(TODAY, 1), 90));
    });

    it("puts R at the night sitting's median start + 60 min, at most 04:00", () => {
      expect(sleepAt(night({ nightSitterStartMinutes: 60 }), TODAY)).toEqual(clock.at(addDays(TODAY, 1), 120));
      expect(sleepAt(night({ nightSitterStartMinutes: 210 }), TODAY)).toEqual(clock.at(addDays(TODAY, 1), 240));
    });

    it("drops V within 3 hours after the morning cue, clamps a learned V and F to their bounds", () => {
      const input = night({ prayers: () => null });
      expect(eveningSlotAt(input, TODAY, { morningCueAt: clock.at(TODAY, 19 * 60) })).toBeNull();
      expect(eveningSlotAt(input, TODAY, { morningCueAt: clock.at(TODAY, 17 * 60 + 1) })).toBeNull();
      expect(eveningSlotAt(input, TODAY, { morningCueAt: clock.at(TODAY, 17 * 60) })).toEqual(clock.at(TODAY, 20 * 60));
      expect(eveningSlotAt(input, TODAY, { morningCueAt: clock.at(TODAY, 6 * 60) })).toEqual(clock.at(TODAY, 20 * 60));
      // Learned: start − 20 min, no later than R_day − 2 h and no earlier than 17:30.
      expect(eveningSlotAt(input, TODAY, { learnedStart: clock.at(TODAY, 19 * 60) })).toEqual(
        clock.at(TODAY, 18 * 60 + 40),
      );
      expect(eveningSlotAt(input, TODAY, { learnedStart: clock.at(TODAY, 21 * 60 + 30) })).toEqual(
        clock.at(TODAY, 20 * 60),
      );
      expect(eveningSlotAt(input, TODAY, { learnedStart: clock.at(TODAY, 16 * 60) })).toEqual(
        clock.at(TODAY, 17 * 60 + 30),
      );
      expect(fallbackSlotAt(input, TODAY, clock.at(TODAY, 19 * 60))).toEqual(clock.at(TODAY, 20 * 60));
      expect(fallbackSlotAt(input, TODAY, clock.at(TODAY, 21 * 60 + 15))).toEqual(clock.at(TODAY, 21 * 60 + 30));
    });
  });
});

describe("2.4 stake classes", () => {
  const twoNoGrace = history(run(-2, -1));
  it.each([
    ["a run of 2 with no grace held", twoNoGrace, {}, { target: "today", stake: "streak", streakAtStake: true }],
    ["a run of 1", history(run(-1, -1)), {}, { target: "today", stake: "none" }],
    ["grace held", history(run(-5, -1)), {}, { stake: "grace", graceAtStake: true, graceHeld: 1 }],
    ["a child", twoNoGrace, { profile: "child" as const }, { stake: "none" }],
    ["the streak hidden", twoNoGrace, { showStreak: false }, { stake: "none" }],
    [
      "the first week (LS-2)",
      history(run(-6, -1)),
      { setupDate: addDays(TODAY, -10) },
      { stake: "none", firstWeekDay: 6 },
    ],
    ["a rest day", twoNoGrace, { restDay: true }, { target: null, stake: "none" }],
    ["today excused", history([...run(-2, -1), [0, "excused"]]), {}, { target: null, stake: "none" }],
    ["today done", history([...run(-2, -1), [0, "done"]]), {}, { target: null, stake: "none" }],
    [
      "yesterday's make-up open",
      history(run(-3, -2)),
      { now: clock.at(TODAY, 9 * 60) },
      { target: "yesterday", makeUp: true, stake: "streak" },
    ],
    [
      "a new-rule run holds its starting grace day",
      twoNoGrace,
      { rules: NEW_RULES },
      { stake: "grace", graceHeld: 1, nextGraceIn: 6 },
    ],
  ])("%s", (_name, days, options, want) => {
    expect(factsFor(days, options)).toMatchObject(want);
  });

  it("graceStakeReal: one held, or two or more with the next grant at least 4 wird days away (D-33)", () => {
    expect(graceStakeReal(0, 1)).toBe(false);
    expect(graceStakeReal(1, 1)).toBe(true);
    expect(graceStakeReal(2, 3)).toBe(false);
    expect(graceStakeReal(2, 4)).toBe(true);
    expect(graceStakeReal(3, 7)).toBe(true);
  });

  it("afterDeadline: grace covers, a run of 7+ goes on hold, a shorter one restarts, under 2 has none", () => {
    expect(afterDeadlineOf(10, 1)).toBe("grace");
    expect(afterDeadlineOf(1, 1)).toBe("grace");
    expect(afterDeadlineOf(7, 0)).toBe("hold");
    expect(afterDeadlineOf(6, 0)).toBe("restart");
    expect(afterDeadlineOf(2, 0)).toBe("restart");
    expect(afterDeadlineOf(1, 0)).toBe("none");
    expect(factsFor(history(run(-8, -1))).afterDeadline).toBe("grace");
    expect(factsFor(history([...run(-8, -1), [-7, "grace"], [-3, "grace"]])).afterDeadline).toBe("hold");
    expect(factsFor(history([...run(-2, -1), [0, "done"]])).afterDeadline).toBeNull();
  });

  it("realDeadline: today ends at E and can be made up until tomorrow's C, yesterday ends at today's C", () => {
    const input: EngagementClockInput = {
      clock,
      prayers: () => null,
      anchor: DEFAULT_ANCHOR,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 23 * 60,
    };
    const times = engagementTimes(input, TODAY);
    const yesterday = engagementTimes(input, addDays(TODAY, -1));
    const today = (minutes: number) =>
      realDeadline({
        facts: factsFor(twoNoGrace),
        times,
        yesterday,
        evening: "streakStake",
        now: clock.at(TODAY, minutes),
      });
    expect(today(19 * 60)).toMatchObject({
      target: "today",
      endsAt: times.endsAt,
      recoverableUntil: times.cutoffTomorrow,
      phase: "evening",
    });
    expect(today(21 * 60)).toMatchObject({ phase: "eager", escalation: "eager", lossWords: false, bedtime: true });
    expect(today(22 * 60)).toMatchObject({ phase: "last", escalation: "ready", lossWords: true, bedtime: true });
    expect(today(22 * 60 + 31)).toMatchObject({ phase: "last", bedtime: false });
    expect(today(23 * 60)).toMatchObject({ phase: "rest", escalation: "steady", lossWords: false });
    expect(clock.minutesOf(times.cutoffTomorrow)).toBe(12 * 60 + 30);
    const fresh = realDeadline({
      facts: factsFor(history([[-3, "done"]])),
      times,
      yesterday,
      evening: null,
      now: clock.at(TODAY, 19 * 60),
    });
    expect(fresh).toMatchObject({ target: "today", stake: "none", recoverableUntil: null, escalation: "steady" });
    const makeUp = (minutes: number) =>
      realDeadline({
        facts: factsFor(history(run(-3, -2)), { now: clock.at(TODAY, minutes) }),
        times,
        yesterday,
        evening: null,
        now: clock.at(TODAY, minutes),
      });
    expect(makeUp(8 * 60)).toMatchObject({
      target: "yesterday",
      endsAt: times.cutoffToday,
      phase: "makeup",
      escalation: "steady",
    });
    expect(makeUp(10 * 60)).toMatchObject({ phase: "makeupEager", escalation: "eager", lossWords: false });
    // Loss words from C − 90 min, the ready still from C − 1 h.
    expect(makeUp(11 * 60 + 15)).toMatchObject({ phase: "makeupEager", escalation: "eager", lossWords: true });
    expect(makeUp(11 * 60 + 45)).toMatchObject({ phase: "makeupLast", escalation: "ready", lossWords: true });
    expect(makeUpPhase(times, clock.at(TODAY, 9 * 60 + 29))).toBe("makeup");
  });

  it("a make-up of a day a grace row already covers stakes that grace day, never the streak", () => {
    // A device with an earlier cutoff wrote yesterday's grace row; this one's make-up is still open
    // until 12:30. Skipping the make-up leaves the run going, so no line may say it starts over.
    const input: EngagementClockInput = {
      clock,
      prayers: () => null,
      anchor: DEFAULT_ANCHOR,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 23 * 60,
    };
    const times = engagementTimes(input, TODAY);
    const yesterday = engagementTimes(input, addDays(TODAY, -1));
    const cases: [string, HabitDay[], HabitRules, number | null][] = [
      ["new rules, nothing else held", history([...run(-4, -2), [-1, "grace"]]), NEW_RULES, 0],
      [
        "old rules, nothing else held",
        history([...run(-12, -7), [-6, "grace"], ...run(-5, -2), [-1, "grace"]]),
        OLD_RULES,
        0,
      ],
      ["old rules, more grace held", history([...run(-20, -2), [-1, "grace"]]), OLD_RULES, null],
    ];
    for (const [name, days, rules, held] of cases) {
      for (const minutes of [9 * 60, 10 * 60 + 30, 11 * 60 + 15, 11 * 60 + 45]) {
        const now = clock.at(TODAY, minutes);
        const facts = factsFor(days, { now, rules });
        expect([name, minutes, facts]).toMatchObject([
          name,
          minutes,
          {
            target: "yesterday",
            makeUp: true,
            stake: "grace",
            streakAtStake: false,
            graceAtStake: true,
            afterDeadline: "grace",
          },
        ]);
        if (held !== null) expect(facts.graceHeld).toBe(held);
        else expect(facts.graceHeld).toBeGreaterThanOrEqual(1);
        expect([name, minutes, realDeadline({ facts, times, yesterday, evening: null, now })]).toMatchObject([
          name,
          minutes,
          { escalation: "steady", lossWords: false, graceStakeWords: true },
        ]);
      }
    }
  });

  it("grace-stake words come from the eager start at R_day − 2 h after an evening anchor", () => {
    // A clock anchor at 18:30 leaves V in the clock (21:00 with no prayer times): the planner, not
    // the clock, drops V near the morning cue it keeps (3.4). The graceStake evening's eager start
    // is R_day − 2 h = 21:00, and its words come with it.
    const input: EngagementClockInput = {
      clock,
      prayers: () => null,
      anchor: { kind: "clock", minutes: 18 * 60 + 30 },
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 23 * 60,
    };
    const times = engagementTimes(input, TODAY);
    expect(times.eveningAt).toEqual(clock.at(TODAY, 21 * 60));
    const yesterday = engagementTimes(input, addDays(TODAY, -1));
    const facts = factsFor(history(run(-5, -1)));
    expect(facts).toMatchObject({ stake: "grace", graceHeld: 1 });
    const at = (minutes: number) =>
      realDeadline({ facts, times, yesterday, evening: "graceStake", now: clock.at(TODAY, minutes) });
    expect(at(20 * 60 + 59)).toMatchObject({ escalation: "steady", graceStakeWords: false });
    expect(at(21 * 60)).toMatchObject({ escalation: "eager", graceStakeWords: true });
    expect(at(22 * 60 + 30)).toMatchObject({ escalation: "eager", graceStakeWords: true, lossWords: false });
  });
});

describe("2.4 makeUpStep against the make-up tally (D-34)", () => {
  const minimums = WIRD_MINIMUM_PAGE_OPTIONS.flatMap((pages) =>
    WIRD_MINIMUM_MINUTE_OPTIONS.map((minutes) => ({ pages, minutes })),
  );
  const options = { studyCounts: false, retentionCounts: false };

  it.each(minimums.map((minimum) => [`${minimum.pages} page, ${minimum.minutes} min`, minimum] as const))(
    "%s: the stated amount keeps both days and nothing less does",
    (_name, minimum) => {
      // Page plans: half pages, the first sessions going to the missed day until it is made up.
      const step = makeUpStep(minimum, minimum, "page");
      expect(step.unit).toBe("pages");
      const pages = step.unit === "pages" ? step.pages : 0;
      expect(pages).toBe(2 * minimum.pages);
      const halves = Math.round(pages * 2);
      const split = (count: number) => {
        const makeUp: { cardId: string; durationMs: number }[] = [];
        const tomorrow: { cardId: string; durationMs: number }[] = [];
        for (let index = 0; index < count; index += 1) {
          const review = { cardId: `half:${index}`, durationMs: 0 };
          if (meetsMinimum(tallyReviews(makeUp, options), minimum)) tomorrow.push(review);
          else makeUp.push(review);
        }
        return (
          meetsMinimum(tallyReviews(makeUp, options), minimum) && meetsMinimum(tallyReviews(tomorrow, options), minimum)
        );
      };
      expect(split(halves)).toBe(true);
      expect(split(halves - 1)).toBe(false);

      // Ayah plans: minutes, one-minute reviews.
      const minutesStep = makeUpStep(minimum, minimum, "ayah");
      expect(minutesStep).toEqual({ unit: "minutes", minutes: 2 * minimum.minutes });
      const byTime = (count: number) => {
        let makeUpMs = 0;
        let tomorrowMs = 0;
        for (let index = 0; index < count; index += 1) {
          if (makeUpMs >= minimum.minutes * MINUTE) tomorrowMs += MINUTE;
          else makeUpMs += MINUTE;
        }
        const met = (ms: number) => meetsMinimum({ pageUnits: 0, countedMs: ms, memorizeStep: false }, minimum);
        return met(makeUpMs) && met(tomorrowMs);
      };
      expect(byTime(2 * minimum.minutes)).toBe(true);
      expect(byTime(2 * minimum.minutes - 1)).toBe(false);
    },
  );

  it("is worded in the minimum's unit, never as the portion", () => {
    const words = (minimum: WirdMinimum, unit: PlanUnit) => {
      const step = makeUpStep(minimum, minimum, unit);
      return [formatStep(step, "en"), formatStep(step, "ar")];
    };
    expect(words({ pages: 1, minutes: 5 }, "page")).toEqual(["2 pages", "صفحتان"]);
    expect(words({ pages: 0.5, minutes: 5 }, "half")).toEqual(["1 page", "صفحة واحدة"]);
    expect(words({ pages: 3, minutes: 5 }, "page")).toEqual(["6 pages", "٦ صفحات"]);
    expect(words({ pages: 1, minutes: 5 }, "ayah")).toEqual(["10 minutes", "١٠ دقائق"]);
    expect(words({ pages: 1, minutes: 15 }, "ayah")).toEqual(["30 minutes", "٣٠ دقيقة"]);
  });
});

describe("2.5.1 evening kind", () => {
  const none: EveningFacts = {
    dayOpen: true,
    firstWeekEvening: false,
    child: false,
    streakAtStake: false,
    graceAtStake: false,
    graceStakeReal: false,
    buddyKeptToday: false,
    milestoneIn: 10,
    monthGoal: null,
    showStreak: true,
  };
  const holding: Record<EveningKind, Partial<EveningFacts>> = {
    firstWeek: { firstWeekEvening: true },
    calm: { calmEvenings: true },
    streakStake: { streakAtStake: true },
    buddy: { buddyKeptToday: true },
    milestone: { milestoneIn: 2 },
    month: { monthGoal: { on: true, stillPossible: true, need: 3 } },
    graceStake: { graceAtStake: true, graceStakeReal: true },
    gain: {},
  };

  it("picks the first kind that holds, in 2.5.1's order", () => {
    EVENING_KINDS.forEach((kind, index) => {
      const lower = EVENING_KINDS.slice(index).reduce<Partial<EveningFacts>>(
        (all, k) => ({ ...all, ...holding[k] }),
        {},
      );
      expect(eveningKind({ ...none, ...lower })).toBe(kind);
    });
  });

  it("gives no kind when today is not an open evening", () => {
    expect(eveningKind({ ...none, dayOpen: false, streakAtStake: true })).toBeNull();
  });

  it("caps streakStake at 4 and graceStake at 2 of the last 7 evenings", () => {
    const streak = { ...none, streakAtStake: true };
    expect(eveningKind(streak, ["gain", "streakStake", "gain", "streakStake", "streakStake", "gain", "gain"])).toBe(
      "streakStake",
    );
    expect(
      eveningKind(streak, ["streakStake", "streakStake", "gain", "streakStake", "streakStake", "gain", "gain"]),
    ).toBe("gain");
    // Only the last 7 count.
    expect(
      eveningKind(streak, ["streakStake", "streakStake", "gain", "streakStake", "streakStake", "gain", "gain", "gain"]),
    ).toBe("streakStake");
    const grace = { ...none, graceAtStake: true, graceStakeReal: true };
    expect(eveningKind(grace, ["graceStake", "gain", "gain", "gain", "gain", "gain", "milestone"])).toBe("graceStake");
    expect(eveningKind(grace, ["graceStake", "gain", "gain", "graceStake", "gain", "gain", "milestone"])).toBe("gain");
    expect(eveningKind({ ...none, graceAtStake: true, graceStakeReal: false })).toBe("gain");
  });

  it("skips a kind from 4 to 8 after 3 evenings in a row when a later kind is eligible", () => {
    const milestone = { ...none, milestoneIn: 1 };
    expect(eveningKind(milestone, ["milestone", "milestone"])).toBe("milestone");
    expect(eveningKind(milestone, ["milestone", "milestone", "milestone"])).toBe("gain");
    expect(eveningKind({ ...milestone, buddyKeptToday: true }, ["buddy", "buddy", "buddy"])).toBe("milestone");
    // gain has no later kind; streakStake and calm are not skipped.
    expect(eveningKind(none, ["gain", "gain", "gain"])).toBe("gain");
    expect(eveningKind({ ...none, streakAtStake: true }, ["streakStake", "streakStake", "streakStake"])).toBe(
      "streakStake",
    );
    expect(eveningKind({ ...none, child: true }, ["calm", "calm", "calm"])).toBe("calm");
    expect(eveningKind({ ...none, child: true, firstWeekEvening: true })).toBe("firstWeek");
  });

  it("never chooses a stake kind with the streak hidden, and no buddy for a child", () => {
    expect(
      eveningKind({ ...none, showStreak: false, streakAtStake: true, graceAtStake: true, graceStakeReal: true }),
    ).toBe("gain");
    expect(eveningKind({ ...none, child: true, buddyKeptToday: true })).toBe("calm");
  });

  it("P-17: a replan keeps the published kind while it holds, and drops it once it is false", () => {
    const stake = { ...none, streakAtStake: true };
    const at = clock.at(TODAY, 20 * 60);
    const published = { kind: "streakStake" as const, publishedAt: clock.at(TODAY, 19 * 60) };
    // A buddy keeping today after V does not change the evening.
    expect(settleEveningKind(published, { ...stake, buddyKeptToday: true }, [], at)).toBe("streakStake");
    // A grace day synced from another device ends the streak stake.
    expect(settleEveningKind(published, { ...none, graceAtStake: true, graceStakeReal: true }, [], at)).toBe(
      "graceStake",
    );
    expect(settleEveningKind(published, { ...stake, dayOpen: false }, [], at)).toBeNull();
    // Before the cue goes out the kind follows the facts.
    expect(settleEveningKind({ kind: "gain", publishedAt: null }, stake, [], at)).toBe("streakStake");
    expect(settleEveningKind(null, stake, [], at)).toBe("streakStake");
  });
});

describe("2.8 describeStep and forecastStep", () => {
  const zero = { pageUnits: 0, countedMs: 0, memorizeStep: false };
  const steps: Record<StudyStep["kind"] | "done" | "no_plan" | "failed", StudyStep> = {
    welcome_back: { kind: "welcome_back", href: "/hifz/review" },
    review: { kind: "review", href: "/hifz/review" },
    memorize: { kind: "memorize", href: "/hifz/memorize" },
    cards: { kind: "cards", href: "/flashcards/session" },
    home: { kind: "home", reason: "done" },
    done: { kind: "home", reason: "done" },
    no_plan: { kind: "home", reason: "no_plan" },
    failed: { kind: "home", reason: "failed" },
  };
  const text = (input: Partial<StepInput> & Pick<StepInput, "study">) => {
    const result = describeStep({ minimum: MIN, tally: zero, planUnit: "page", ...input });
    return {
      key: result.key,
      en: result.step && formatStep(result.step, "en"),
      ar: result.step && formatStep(result.step, "ar"),
      surah: result.surah,
    };
  };

  it.each([
    ["page", "1 page", "صفحة واحدة"],
    ["half", "1 page", "صفحة واحدة"],
    ["ayah", "5 minutes", "٥ دقائق"],
    [null, "1 page", "صفحة واحدة"],
  ] as const)("plan unit %s: review and welcome back state the minimum left", (unit, en, ar) => {
    expect(text({ study: { step: steps.review }, planUnit: unit, surah: 18 })).toEqual({
      key: "review",
      en,
      ar,
      surah: 18,
    });
    expect(text({ study: { step: steps.welcome_back }, planUnit: unit })).toMatchObject({
      key: "welcome_back",
      en,
      ar,
    });
  });

  it("words the pages and minutes left without understating them", () => {
    const left = (units: number) =>
      formatStep(minimumLeft({ pages: 2, minutes: 15 }, { ...zero, pageUnits: units }, "page")!, "en");
    expect(left(90)).toBe("half a page");
    expect(left(105)).toBe("less than a page");
    expect(left(30)).toBe("2 pages");
    expect(left(60)).toBe("1 page");
    expect(minimumLeft(MIN, { ...zero, pageUnits: 60 }, "page")).toBeNull();
    expect(minimumLeft(MIN, { ...zero, countedMs: 5 * MINUTE }, "page")).toBeNull();
    expect(minimumLeft(MIN, { ...zero, memorizeStep: true }, "ayah")).toBeNull();
    expect(formatStep(minimumLeft(MIN, { ...zero, countedMs: 2.4 * MINUTE }, "ayah")!, "en")).toBe("3 minutes");
    // 2.5 minutes are left: "2 minutes" would not keep the day (PHONE-1 review).
    expect(formatStep(minimumLeft(MIN, { ...zero, countedMs: 2.5 * MINUTE }, "ayah")!, "en")).toBe("3 minutes");
    expect(formatStep(minimumLeft(MIN, { ...zero, countedMs: 3.5 * MINUTE }, "ayah")!, "en")).toBe("2 minutes");
    // Nothing reads as finished before it is: a minute is left until the minimum is met.
    expect(formatStep(minimumLeft(MIN, { ...zero, countedMs: 4.9 * MINUTE }, "ayah")!, "en")).toBe("1 minute");
    expect(formatStep(minimumLeft({ pages: 1, minutes: 5 }, { ...zero, pageUnits: 30 }, "page")!, "ar")).toBe(
      "نصف صفحة",
    );
    expect(formatStep(minimumLeft({ pages: 1, minutes: 5 }, { ...zero, pageUnits: 45 }, "page")!, "ar")).toBe(
      "أقل من صفحة",
    );
  });

  it("splits the minutes done and left so they add up and the left is never understated (phone check F9)", () => {
    // 100 s against a 5-minute minimum: 200 s are left, so 3 minutes would not keep the day.
    const counted = 100_000;
    expect(wholeMinutes(counted)).toBe(2);
    expect(minuteSplit(5, counted)).toEqual({ done: 1, left: 4 });
    expect(minimumLeft(MIN, { ...zero, countedMs: counted }, "ayah")).toEqual({ unit: "minutes", minutes: 4 });
    for (let ms = 0; ms < 5 * MINUTE; ms += 7_000) {
      const { done, left } = minuteSplit(5, ms);
      expect(done + left).toBe(5);
      expect(left).toBeGreaterThanOrEqual(1);
      // Doing the stated minutes meets the minimum.
      expect(ms + left * MINUTE).toBeGreaterThanOrEqual(5 * MINUTE);
      expect(done * MINUTE).toBeLessThanOrEqual(ms);
    }
  });

  it("states new lines for a memorize step, else the minimum", () => {
    expect(text({ study: { step: steps.memorize }, newLines: 3 })).toEqual({
      key: "memorize",
      en: "3 new lines",
      ar: "٣ أسطر جديدة",
      surah: null,
    });
    expect(text({ study: { step: steps.memorize }, newLines: 0 })).toMatchObject({ key: "memorize", en: "1 page" });
  });

  it("states a few cards when cards alone meet the minimum, else the minutes left, and names no surah", () => {
    expect(text({ study: { step: steps.cards }, cardsMeetMinimum: true, surah: 2 })).toEqual({
      key: "cards",
      en: "a few cards",
      ar: "بطاقات قليلة",
      surah: null,
    });
    expect(text({ study: { step: steps.cards }, cardsMeetMinimum: false })).toMatchObject({
      en: "5 minutes",
      ar: "٥ دقائق",
    });
  });

  it.each(["done", "no_plan", "failed"] as const)("home, %s: no step", (reason) => {
    expect(text({ study: { step: steps[reason] } })).toEqual({ key: reason, en: null, ar: null, surah: null });
  });

  it("the lighter start is half the minimum, down to an option, never below the smallest", () => {
    const lighter = (minimum: WirdMinimum, unit: PlanUnit) => [
      formatStep(lighterStep(minimum, unit), "en"),
      formatStep(lighterStep(minimum, unit), "ar"),
    ];
    expect(lighter({ pages: 1, minutes: 5 }, "page")).toEqual(["half a page", "نصف صفحة"]);
    expect(lighter({ pages: 0.5, minutes: 5 }, "page")).toEqual(["half a page", "نصف صفحة"]);
    expect(lighter({ pages: 3, minutes: 5 }, "page")).toEqual(["1 page", "صفحة واحدة"]);
    expect(lighter({ pages: 1, minutes: 5 }, "ayah")).toEqual(["3 minutes", "٣ دقائق"]);
    expect(lighter({ pages: 1, minutes: 15 }, "ayah")).toEqual(["5 minutes", "٥ دقائق"]);
    // LR-6: in a lighter week the minimum itself is lighter, so the welcome-back step names it.
    expect(text({ study: { step: steps.welcome_back }, minimum: { pages: 0.5, minutes: 3 } })).toMatchObject({ en: "half a page" });
  });

  describe("forecastStep", () => {
    const today = describeStep({
      study: { step: steps.review },
      minimum: MIN,
      tally: { ...zero, pageUnits: 30 },
      planUnit: "page",
    });
    const plan = { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] } as const;
    const forecast = (overrides: Partial<Parameters<typeof forecastStep>[0]> = {}) =>
      forecastStep({
        date: addDays(TODAY, 1),
        today: TODAY,
        todayStep: today,
        plan,
        minimum: MIN,
        facts: { surah: 67, pages: 4, range: "67:1-5" },
        hasMemorized: true,
        ...overrides,
      });

    it("returns today's step for today", () => {
      expect(forecast({ date: TODAY })).toBe(today);
    });

    it("states the full minimum and the first due surah for a later date; pages and ranges are today-only", () => {
      expect(forecast()).toEqual({
        key: "review",
        step: { unit: "pages", pages: 1 },
        fullStep: null,
        lighterStep: { unit: "pages", pages: 0.5 },
        surah: 67,
      });
      expect(forecast({ plan: { ...plan, unit: "ayah" } }).step).toEqual({ unit: "minutes", minutes: 5 });
      expect(forecast({ plan: { ...plan, method: "review_only", newPerDay: 0 } }).key).toBe("review");
    });

    it("is a memorize step on a study day with nothing memorized yet, else review", () => {
      const date = addDays(TODAY, 1);
      // GR2-01: a memorize date names the plan's new lines, as Home's describeStep does that day.
      expect(forecast({ hasMemorized: false })).toMatchObject({
        key: "memorize",
        surah: null,
        step: { unit: "newLines", lines: 7 },
      });
      expect(forecast({ hasMemorized: false, plan: { ...plan, newPerDay: 1 } }).step).toEqual({ unit: "newLines", lines: 15 });
      // Below three lines a study day has no new lines (PLN-03), so the date names the minimum.
      expect(forecast({ hasMemorized: false, plan: { ...plan, newPerDay: 0.1 } }).step).toEqual({ unit: "pages", pages: 1 });
      const offDays = [0, 1, 2, 3, 4, 5, 6].filter((weekday) => weekday !== new Date(`${date}T12:00:00Z`).getUTCDay());
      expect(forecast({ hasMemorized: false, plan: { ...plan, studyDays: offDays } }).key).toBe("review");
      expect(forecast({ plan: null })).toMatchObject({ key: "no_plan", step: null });
    });
  });

  it("formatNewLines words every count form in both locales", () => {
    const cases: [number, string, string][] = [
      [1, "1 new line", "سطر واحد جديد"],
      [2, "2 new lines", "سطران جديدان"],
      [3, "3 new lines", "٣ أسطر جديدة"],
      [10, "10 new lines", "١٠ أسطر جديدة"],
      [11, "11 new lines", "١١ سطرًا جديدًا"],
      [12, "12 new lines", "١٢ سطرًا جديدًا"],
      [99, "99 new lines", "٩٩ سطرًا جديدًا"],
      [100, "100 new lines", "١٠٠ سطر جديد"],
      [101, "101 new lines", "١٠١ سطر جديد"],
      [103, "103 new lines", "١٠٣ أسطر جديدة"],
      [111, "111 new lines", "١١١ سطرًا جديدًا"],
    ];
    for (const [n, en, ar] of cases) expect([formatNewLines(n, "en"), formatNewLines(n, "ar")]).toEqual([en, ar]);
  });
});

describe("2.7 dayState", () => {
  const kinds: DayHeadlineKind[] = [
    "earn_back",
    "make_up_open",
    "done_today",
    "excused_today",
    "paused",
    "rest_day",
    "kept_today",
    "at_risk",
    "fresh_start",
    "start",
    "empty",
  ];

  it("is total over every headline and flag combination", () => {
    for (const kind of kinds)
      for (const planLeft of [0, 1, 3])
        for (const hasPlan of [true, false]) expect(DAY_STATES).toContain(dayState({ kind }, { planLeft, hasPlan }));
  });

  it("maps each headline to its 2.7 day state", () => {
    const at = (kind: DayHeadlineKind, planLeft = 0, hasPlan = true) => dayState({ kind }, { planLeft, hasPlan });
    expect(at("earn_back")).toBe("DAY-EARNBACK");
    expect(at("make_up_open")).toBe("DAY-MAKEUP");
    expect(at("done_today", 0)).toBe("DAY-DONE");
    expect(at("done_today", 2)).toBe("DAY-KEPT");
    expect(at("excused_today")).toBe("DAY-OFF");
    expect(at("rest_day")).toBe("DAY-OFF");
    expect(at("kept_today")).toBe("DAY-OFF");
    expect(at("paused")).toBe("DAY-PAUSED");
    expect(at("at_risk")).toBe("DAY-OPEN");
    expect(at("fresh_start")).toBe("DAY-FRESH");
    expect(at("start")).toBe("DAY-START");
    expect(at("empty", 0, true)).toBe("DAY-START");
    expect(at("empty", 0, false)).toBe("DAY-NOPLAN");
  });

  it("a rest weekday is DAY-OFF over every headline 2.7 orders after rest_day, and nothing before it", () => {
    const at = (kind: DayHeadlineKind, restDay: boolean) =>
      dayState(withRestDay({ kind }, restDay), { planLeft: 1, hasPlan: true });
    for (const kind of ["kept_today", "at_risk", "fresh_start", "start", "empty"] as const) {
      expect([kind, at(kind, true)]).toEqual([kind, "DAY-OFF"]);
    }
    expect(at("fresh_start", false)).toBe("DAY-FRESH");
    expect(at("empty", false)).toBe("DAY-START");
    expect(at("earn_back", true)).toBe("DAY-EARNBACK");
    expect(at("make_up_open", true)).toBe("DAY-MAKEUP");
    expect(at("done_today", true)).toBe("DAY-KEPT");
    expect(at("excused_today", true)).toBe("DAY-OFF");
    expect(at("paused", true)).toBe("DAY-PAUSED");
  });

  it("describe() reads one view of the day: a rest day is DAY-OFF with nothing at stake", () => {
    const days = history(run(-5, -1));
    const input: EngagementClockInput = {
      clock,
      prayers: () => null,
      anchor: DEFAULT_ANCHOR,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 23 * 60,
    };
    const now = clock.at(TODAY, 21 * 60 + 30);
    const snapshot = buildHabitSnapshot({
      days,
      today: TODAY,
      now,
      makeUpCutoff: clock.at(TODAY, 750),
      pause: null,
      goal: null,
      rules: OLD_RULES,
    });
    const base = {
      snapshot,
      days,
      rules: OLD_RULES,
      minimum: MIN,
      setupDate: addDays(TODAY, -22),
      step: describeStep({
        study: { step: { kind: "review", href: "/hifz/review" } },
        minimum: MIN,
        tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
        planUnit: "page",
      }),
      times: engagementTimes(input, TODAY),
      yesterdayTimes: engagementTimes(input, addDays(TODAY, -1)),
      prefs: { profile: "self" as const, showStreak: true, calmEvenings: false, weekStart: 6 },
      evening: "graceStake" as const,
      now,
      planLeft: 1,
      hasPlan: true,
    };
    const open = describeDay(base);
    expect(open).toMatchObject({
      dayState: "DAY-OPEN",
      evening: "graceStake",
      deadline: { stake: "grace", escalation: "eager", graceStakeWords: true },
    });
    const rest = describeDay({ ...base, restDay: true });
    expect(rest).toMatchObject({
      dayState: "DAY-OFF",
      evening: null,
      deadline: { target: null, stake: "none", escalation: "steady" },
    });
    expect(rest.flags.restDay).toBe(true);

    // A run that ended last week, opened on a rest weekday: DAY-OFF, no target and no gap tier.
    const snapshotOf = (days: HabitDay[]) =>
      buildHabitSnapshot({
        days,
        today: TODAY,
        now,
        makeUpCutoff: clock.at(TODAY, 750),
        pause: null,
        goal: null,
        rules: OLD_RULES,
      });
    const freshDays = history(run(-12, -9));
    const fresh = { ...base, snapshot: snapshotOf(freshDays), days: freshDays, evening: null };
    expect(fresh.snapshot.headline.kind).toBe("fresh_start");
    expect(describeDay(fresh)).toMatchObject({ dayState: "DAY-FRESH", flags: { gapTier: "7" } });
    expect(describeDay({ ...fresh, restDay: true })).toMatchObject({
      dayState: "DAY-OFF",
      facts: { target: null },
      flags: { restDay: true, gapTier: null },
    });
    const empty = { ...base, snapshot: snapshotOf([]), days: [], evening: null };
    expect(empty.snapshot.headline.kind).toBe("empty");
    expect(describeDay(empty)).toMatchObject({ dayState: "DAY-START", facts: { target: "today" } });
    expect(describeDay({ ...empty, restDay: true })).toMatchObject({ dayState: "DAY-OFF", facts: { target: null } });
  });
});

describe("2.4 facts", () => {
  it("lifetime tiers and milestones never skip a threshold", () => {
    expect([0, 9, 10, 39, 40, 100, 365, 999, 1000, 1499, 1500, 2000].map(lifetimeTier)).toEqual([
      0, 0, 1, 1, 2, 3, 5, 7, 8, 8, 9, 10,
    ]);
    expect([10, 40, 100, 200, 300, 365, 500, 700, 1000, 1500, 2000].every(isLifetimeMilestone)).toBe(true);
    expect([9, 250, 1001, 1250].some(isLifetimeMilestone)).toBe(false);
    expect(nextLifetimeMilestone(365)).toBe(500);
    expect(nextLifetimeMilestone(1000)).toBe(1500);
    expect([10, 30, 100, 200, 365, 730, 1095].every(isFullDaysMilestone)).toBe(true);
    expect([11, 400].some(isFullDaysMilestone)).toBe(false);
  });

  it("milestoneIn is the nearer of the streak and lifetime milestones, the streak's only while shown", () => {
    const days = history(run(-12, -1));
    expect(factsFor(days)).toMatchObject({
      streak: 12,
      nextMilestone: 14,
      streakMilestoneIn: 2,
      lifetimeMilestoneIn: 28,
      milestoneIn: 2,
      milestoneKind: "streak",
      eve: false,
    });
    expect(factsFor(days, { showStreak: false })).toMatchObject({
      streakMilestoneIn: null,
      milestoneIn: 28,
      milestoneKind: "lifetime",
    });
    // Streak 11 (14 is 3 wird days away) and lifetime 98 (100 is 2 away): the nearer is the
    // lifetime one, so a line counting 2 days must name 100 wird days, not a 14-day streak.
    expect(factsFor(history([...run(-120, -34), ...run(-11, -1)]))).toMatchObject({
      streak: 11,
      lifetime: 98,
      nextMilestone: 14,
      streakMilestoneIn: 3,
      nextLifetimeMilestone: 100,
      lifetimeMilestoneIn: 2,
      milestoneIn: 2,
      milestoneKind: "lifetime",
    });
    expect(factsFor(history(run(-13, -1)))).toMatchObject({ eve: true, milestoneIn: 1 });
  });

  it("full weeks need every day kept, wird days apart from excused and paused ones, and one wird day", () => {
    // Weeks start on the weekday of 7 days ago, so the last whole week is -7 to -1.
    const weekStart = weekdayOf(addDays(TODAY, -7));
    const week = (statuses: DayStatus[]) =>
      new Map(
        history(statuses.map((status, index) => [index - 7, status] as [number, DayStatus])).map((day) => [
          day.localDate,
          day,
        ]),
      );
    expect(
      countFullWeeks(week(["done", "done", "made_up", "excused", "paused", "done", "done"]), TODAY, weekStart),
    ).toBe(1);
    expect(countFullWeeks(week(["done", "done", "grace", "done", "done", "done", "done"]), TODAY, weekStart)).toBe(0);
    expect(
      countFullWeeks(
        week(["excused", "excused", "excused", "excused", "excused", "excused", "excused"]),
        TODAY,
        weekStart,
      ),
    ).toBe(0);
    expect(countFullWeeks(week(["done", "done", "done", "done", "done", "done"]), TODAY, weekStart)).toBe(0);
  });

  it("gap skips excused and paused days, and a return opens a 7-day return week", () => {
    const map = (days: HabitDay[]) => new Map(days.map((day) => [day.localDate, day]));
    expect(gapOn(map(history([[-1, "done"]])), TODAY)).toBe(1);
    expect(
      gapOn(
        map(
          history([
            [-4, "done"],
            [-3, "excused"],
            [-2, "paused"],
          ]),
        ),
        TODAY,
      ),
    ).toBe(2);
    expect(gapOn(map(history([[0, "done"]])), TODAY)).toBe(0);
    expect(gapOn(map([]), TODAY)).toBeNull();
    const returned = map(
      history([
        [-20, "done"],
        [-2, "done"],
        [-1, "done"],
        [0, "done"],
      ]),
    );
    expect(returnWeekDay(returned, TODAY)).toBe(3);
    expect(
      returnWeekDay(
        map(
          history([
            [-20, "done"],
            [0, "done"],
          ]),
        ),
        TODAY,
      ),
    ).toBe(1);
    expect(
      returnWeekDay(
        map(
          history([
            [-20, "done"],
            [-9, "done"],
          ]),
        ),
        TODAY,
      ),
    ).toBeNull();
    expect(
      factsFor(
        history([
          [-20, "done"],
          [0, "done"],
        ]),
      ),
    ).toMatchObject({ returnDay: true, returnWeekDay: 1 });
  });

  it("latestReturn agrees with the gap definition and visits each day a bounded number of times", () => {
    // The definition: the latest wird day whose gapBefore is 7+, unless a gap of 7+ is open today.
    const reference = (days: DayMap, today: LocalDate, rest: (date: LocalDate) => boolean) => {
      const wird = [...days.values()]
        .filter((day) => day.localDate <= today && (day.status === "done" || day.status === "made_up"))
        .map((day) => day.localDate)
        .sort();
      for (let index = wird.length - 1; index >= 1; index -= 1) {
        const gap = gapBefore(days, wird[index], rest);
        if (gap !== null && gap >= 7) {
          const open = gapOn(days, today, rest);
          return open !== null && open >= 7 ? null : wird[index];
        }
      }
      return null;
    };
    const statuses: (DayStatus | null)[] = ["done", "done", "made_up", "excused", "paused", "grace", null, null, null];
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let trial = 0; trial < 300; trial += 1) {
      const entries: [number, DayStatus][] = [];
      const blank = random() < 0.5 ? Math.floor(random() * 12) : 0;
      for (let offset = -60; offset <= 0; offset += 1) {
        const status = offset > -blank - 20 && offset < -20 ? null : statuses[Math.floor(random() * statuses.length)];
        if (status) entries.push([offset, status]);
      }
      const map: DayMap = new Map(history(entries).map((day) => [day.localDate, day]));
      const restWeekday = Math.floor(random() * 8);
      const rest = (date: LocalDate) => weekdayOf(date) === restWeekday;
      expect([trial, latestReturn(map, TODAY, rest)]).toEqual([trial, reference(map, TODAY, rest)]);
    }

    // Four years of daily wird: one pass, not a scan per wird day.
    class CountingMap<K, V> extends Map<K, V> {
      visits = 0;
      override get(key: K) {
        this.visits += 1;
        return super.get(key);
      }
      // A full pass over the values counts as one visit per day.
      override values() {
        this.visits += this.size;
        return super.values();
      }
    }
    const long = new CountingMap<LocalDate, HabitDay>(history(run(-1500, -1)).map((day) => [day.localDate, day]));
    expect(latestReturn(long, TODAY)).toBeNull();
    expect(long.visits).toBeLessThan(10 * 1500);
  });

  it("nightSitter needs 4 of the last 7 wird starts between 00:00 and 04:00", () => {
    expect(isNightSitter([30, 60, 200, 100, 600, 1300, 900])).toBe(true);
    expect(isNightSitter([30, 60, 200, 600, 700, 1300, 900])).toBe(false);
    expect(isNightSitter([30, 60, 200, 100, 600, 1300, 900, 700, 800, 900])).toBe(false);
  });

  it("firstWeekDay is lifetime 1 to 7 within 21 days of setup; the first-week evening is days 2 to 7", () => {
    const setupDate = addDays(TODAY, -5);
    expect(factsFor(history([[-1, "done"]]), { setupDate })).toMatchObject({
      firstWeekDay: 1,
      firstWeekEvening: true,
      wirdDayNumber: 2,
    });
    expect(factsFor(history(run(-6, -1)), { setupDate })).toMatchObject({ firstWeekDay: 6, firstWeekEvening: true });
    expect(factsFor(history(run(-7, -1)), { setupDate: addDays(TODAY, -8) })).toMatchObject({
      firstWeekDay: 7,
      firstWeekEvening: false,
    });
    expect(factsFor(history(run(-8, -1)), { setupDate: addDays(TODAY, -8) })).toMatchObject({ firstWeekDay: null });
    expect(factsFor(history([[-1, "done"]]), { setupDate: addDays(TODAY, -22) })).toMatchObject({
      firstWeekDay: null,
      firstWeekEvening: false,
    });
    expect(factsFor([], { setupDate })).toMatchObject({ firstWeekDay: null, lifetime: 0, wirdDayNumber: 1 });
  });

  it("starts the first week on a first wird day that comes after the setup window closed (2.6 LS-1, LS-10 to LS-2)", () => {
    // Set up 26 days ago, read only, and kept a first wird yesterday: 25 days after setup.
    const late = factsFor(history([[-1, "done"]]), { setupDate: addDays(TODAY, -26) });
    expect(late).toMatchObject({ firstWeekDay: 1, firstWeekEvening: true, wirdDayNumber: 2 });
    expect(lifecycleOf({ facts: late, days: new Map(), hasPlan: true }).state).toBe("LS-2");
    // Started within the 21 days: the window stays bounded by setup and has closed.
    const started = factsFor(history(run(-5, -1)), { setupDate: addDays(TODAY, -26) });
    expect(started.firstWeekDay).toBeNull();
    expect(lifecycleOf({ facts: started, days: new Map(), hasPlan: true }).state).toBe("LS-3");
  });

  it("reads the setup date from practice when a restored flag postdates it", () => {
    const days = history([[-30, "done"], [-29, "excused"], [-3, "done"]]);
    // A restored flag after the first habit day: the first habit day.
    expect(setupDateOf(addDays(TODAY, -2), days)).toBe(addDays(TODAY, -30));
    expect(planStartOf(addDays(TODAY, -2), days)).toBe(addDays(TODAY, -30));
    // No stored date: the first habit day.
    expect(setupDateOf(null, days)).toBe(addDays(TODAY, -30));
    // A first wird day 22 days after setup starts the plan there; the anniversary keeps setup. 21 days does not.
    const late = history([[-40, "excused"], [-18, "done"]]);
    expect(setupDateOf(addDays(TODAY, -40), late)).toBe(addDays(TODAY, -40));
    expect(planStartOf(addDays(TODAY, -40), late)).toBe(addDays(TODAY, -18));
    expect(planStartOf(addDays(TODAY, -40), history([[-19, "done"]]))).toBe(addDays(TODAY, -40));
  });

  it("firstRun and bestNotJustEnded", () => {
    expect(factsFor(history(run(-3, -1)))).toMatchObject({ firstRun: true, bestNotJustEnded: true });
    // The best run (5) is the one that just ended: the comeback line must not hold it up.
    const justEnded = history([...run(-10, -6), [-1, "done"]]);
    expect(factsFor(justEnded)).toMatchObject({ firstRun: false, bestNotJustEnded: false });
    // The best run (6) ended earlier than the most recent one (2).
    const earlier = history([...run(-20, -15), ...run(-6, -5), [-1, "done"]]);
    expect(factsFor(earlier).bestNotJustEnded).toBe(true);
    expect(factsFor([]).bestNotJustEnded).toBe(false);
  });

  it("gap tiers follow the lifecycle ladder", () => {
    expect([null, 0, 1, 6, 7, 13, 14, 29, 30, 119, 120].map(gapTier)).toEqual([
      null,
      null,
      "short",
      "short",
      "7",
      "7",
      "14",
      "14",
      "30",
      "30",
      "quiet",
    ]);
  });
});

describe("2.6 lifecycle states (WP-09)", () => {
  const TODAY: LocalDate = "2026-11-12";
  const mapOf = (entries: Record<LocalDate, DayStatus>): DayMap =>
    new Map(Object.entries(entries).map(([localDate, status]) => [localDate, { localDate, status, fullMet: false }]));
  const done = (from: number, to: number, status: DayStatus = "done"): Record<LocalDate, DayStatus> => {
    const out: Record<LocalDate, DayStatus> = {};
    for (let offset = from; offset <= to; offset += 1) out[addDays(TODAY, offset)] = status;
    return out;
  };
  const facts = (overrides: Partial<{ lifetime: number; firstWeekDay: number | null; gap: number | null; returnWeekDay: number | null }>) => ({
    today: TODAY,
    lifetime: 20,
    firstWeekDay: null,
    gap: 1,
    returnWeekDay: null,
    ...overrides,
  });
  const state = (input: Partial<Parameters<typeof lifecycleOf>[0]> & { f?: Parameters<typeof facts>[0] }) =>
    lifecycleOf({ facts: facts(input.f ?? {}), days: input.days ?? new Map(), hasPlan: input.hasPlan ?? true, startSince: input.startSince, restDays: input.restDays }).state;

  it("starts at setup, then the start state, then quiet after 28 days without a first wird day", () => {
    expect(state({ f: { lifetime: 0, gap: null }, hasPlan: false })).toBe("LS-0");
    expect(state({ f: { lifetime: 0, gap: null }, startSince: addDays(TODAY, -27) })).toBe("LS-1");
    expect(state({ f: { lifetime: 0, gap: null }, startSince: addDays(TODAY, -28) })).toBe("LS-10");
  });

  it("reads the gap tiers first, then a short lapse, the return week, the first week and the rest", () => {
    expect(state({ f: { gap: 120 } })).toBe("LS-10");
    expect(state({ f: { gap: 119 } })).toBe("LS-8");
    expect(state({ f: { gap: 30 } })).toBe("LS-8");
    expect(state({ f: { gap: 29 } })).toBe("LS-7");
    expect(state({ f: { gap: 14 } })).toBe("LS-7");
    expect(state({ f: { gap: 7, firstWeekDay: 3 } })).toBe("LS-6");
    expect(state({ f: { gap: 2, firstWeekDay: 3 } })).toBe("LS-5");
    expect(state({ f: { gap: 6, returnWeekDay: 3 } })).toBe("LS-5");
    expect(state({ f: { gap: 1, returnWeekDay: 3, lifetime: 70 } })).toBe("LS-9");
    expect(state({ f: { gap: 1, firstWeekDay: 4, lifetime: 4 } })).toBe("LS-2");
    expect(state({ f: { gap: 1, lifetime: 20 } })).toBe("LS-3");
  });

  it("is steady at 60 wird days with 20 of the last 28, where rest and excused days count as neither", () => {
    const steady = mapOf(done(-28, -1));
    expect(state({ f: { lifetime: 60 }, days: steady })).toBe("LS-4");
    expect(state({ f: { lifetime: 59 }, days: steady })).toBe("LS-3");
    // 19 of the last 28: building.
    const thin = mapOf({ ...done(-19, -1), ...done(-28, -20, "grace") });
    expect(recentWirdDays(thin, TODAY)).toBe(19);
    expect(state({ f: { lifetime: 80 }, days: thin })).toBe("LS-3");
    // Nine excused days are skipped, so the window reaches back to nine more wird days.
    const excused = mapOf({ ...done(-37, -10), ...done(-9, -1, "excused") });
    expect(recentWirdDays(excused, TODAY)).toBe(28);
    expect(state({ f: { lifetime: 80 }, days: excused })).toBe("LS-4");
    // A rest weekday is skipped the same way.
    const rest = (date: LocalDate) => weekdayOf(date) === 5;
    const restDays = mapOf(Object.fromEntries(Object.entries(done(-40, -1)).filter(([date]) => !rest(date))));
    expect(recentWirdDays(restDays, TODAY, rest)).toBe(28);
  });

  it("names L3+ history from 8 wird days, the LS-3 entry", () => {
    expect(hasBuildingHistory(7)).toBe(false);
    expect(hasBuildingHistory(8)).toBe(true);
  });
});
