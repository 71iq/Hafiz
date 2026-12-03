/**
 * Engagement spec v4, 2.4 monthGoal, D-36 and D-54: the month ring's counts (lib/engagement/month.ts)
 * and Home's next rebuild instant (lib/engagement/home-load.ts homeNextChange).
 */
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { monthGoalOf, type MonthGoalInput } from "@/lib/engagement/month";
import { homeMonthGoal, homeNextChange } from "@/lib/engagement/home-load";
import { engagementTimes } from "@/lib/engagement/clock";
import { deviceClock } from "@/lib/notifications/clock";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import { parseHabitSettings } from "@/lib/habit/settings";

const done = (date: LocalDate): HabitDay => ({ localDate: date, status: "done", fullMet: false });
const daysFrom = (first: LocalDate, count: number): HabitDay[] =>
  Array.from({ length: count }, (_, index) => done(addDays(first, index)));

const goal = (input: Partial<MonthGoalInput> & Pick<MonthGoalInput, "days" | "today">) =>
  monthGoalOf({ percent: 80, calendar: "gregorian", hijri: () => null, setAside: () => false, ...input });

describe("monthGoalOf (D-36, D-54)", () => {
  it("counts a mid-month starter's month from the plan start, not the 1st", () => {
    // Set up on 15 December, every day kept through the 23rd.
    const days = daysFrom("2026-12-15", 9);
    const month = goal({ days, today: "2026-12-23", start: "2026-12-15" })!;
    expect(month.planned).toBe(17);
    expect(month.target).toBe(14);
    expect(month.count).toBe(9);
    expect(month.stillPossible).toBe(true);
    expect(month.finishStrong).toBeNull();
    // A start before the month changes nothing.
    expect(goal({ days, today: "2026-12-23", start: "2026-11-01" })!.planned).toBe(31);
  });

  it("homeMonthGoal falls back to the first habit day as the plan start", () => {
    const settings = parseHabitSettings(new Map());
    const days = daysFrom("2026-12-15", 9);
    const month = homeMonthGoal({
      days,
      date: "2026-12-23",
      settings: { ...settings, monthGoal: 80 },
      language: "en",
      hijri: () => null,
    })!;
    expect(month.planned).toBe(17);
    expect(month.stillPossible).toBe(true);
  });

  it("keeps the goal possible while yesterday's make-up is open", () => {
    // Wird on 1 and 2 December, 3 to 8 missed, 9 open for make-up, today the 10th.
    const days = [done("2026-12-01"), done("2026-12-02")];
    const without = goal({ days, today: "2026-12-10" })!;
    expect(without).toMatchObject({ count: 2, left: 22, target: 25, stillPossible: false });
    const open = goal({ days, today: "2026-12-10", makeUpDate: "2026-12-09" })!;
    expect(open).toMatchObject({ count: 2, left: 22, stillPossible: true, finishStrong: null });
    // Once made up, the day counts and the goal stays reachable.
    expect(goal({ days: [...days, done("2026-12-09")], today: "2026-12-10" })!).toMatchObject({
      count: 3,
      stillPossible: true,
    });
  });

  it("does not size finish strong with fewer than 3 planned days left (8.3 {{m}} >= 3)", () => {
    // November: the goal (24 of 30) is out of reach and only the 29th and 30th remain.
    const days = daysFrom("2026-11-01", 20);
    expect(goal({ days, today: "2026-11-28" })!.finishStrong).toEqual({ k: 3, m: 3 });
    expect(goal({ days, today: "2026-11-29" })!.finishStrong).toBeNull();
    expect(goal({ days, today: "2026-11-30" })!.finishStrong).toBeNull();
  });
});

describe("homeNextChange", () => {
  it("rebuilds Home at V, where home.near starts on a milestone evening (2.9.1)", () => {
    const date = "2026-12-10";
    const times = engagementTimes(
      {
        clock: deviceClock,
        prayers: createPrayerTimesLookup(null),
        anchor: { kind: "clock", minutes: 7 * 60 },
        reviewAnchor: null,
        ramadanAnchor: null,
        isRamadan: () => false,
        // A 23:30 bedtime puts V (21:00 without prayer times) before R_day − 2 h.
        sleepMinutes: 23 * 60 + 30,
      },
      date,
    );
    const V = times.eveningAt!;
    const rDay = times.sleepDayAt.getTime();
    const hour = 3_600_000;
    // V sits between R_day − 5 h and the non-stake eager start at R_day − 2 h.
    expect(V.getTime()).toBeGreaterThan(rDay - 5 * hour);
    expect(V.getTime()).toBeLessThan(rDay - 2 * hour);
    const eagerStartsAt = new Date(rDay - 2 * hour);
    let at = new Date(rDay - 5 * hour);
    const stops: number[] = [];
    while (at.getTime() < V.getTime()) {
      at = homeNextChange({ now: at, times, eagerStartsAt })!;
      stops.push(at.getTime());
    }
    expect(stops).toContain(V.getTime());
  });
});

describe("month calendars and set-aside days (WP-19)", () => {
  /** A Hijri stub: months alternate 30 and 29 days from 2026-11-01 (1 of month 6, year 1448). */
  const LENGTHS = [30, 29, 30, 29];
  const stubHijri = (date: LocalDate) => {
    let offset = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse("2026-11-01T00:00:00Z")) / 86_400_000);
    if (offset < 0) return null;
    for (let index = 0; index < LENGTHS.length; index += 1) {
      if (offset < LENGTHS[index]) return { year: 1448, month: 6 + index, day: offset + 1 };
      offset -= LENGTHS[index];
    }
    return null;
  };

  it("spans a 30-day and a 29-day Hijri month and ids them by Hijri year and month", () => {
    const thirty = goal({ days: [], today: "2026-11-15", calendar: "hijri", hijri: stubHijri })!;
    expect(thirty).toMatchObject({ id: "h:1448-06", calendar: "hijri", first: "2026-11-01", last: "2026-11-30", planned: 30, target: 24 });
    const twentyNine = goal({ days: [], today: "2026-12-05", calendar: "hijri", hijri: stubHijri })!;
    expect(twentyNine).toMatchObject({ id: "h:1448-07", first: "2026-12-01", last: "2026-12-29", planned: 29, target: 24 });
    // The 1st of a Hijri month is its fresh start.
    expect(goal({ days: [], today: "2026-12-30", calendar: "hijri", hijri: stubHijri })!).toMatchObject({ month: 8, firstDay: true });
  });

  it("uses the Gregorian month without a Hijri calendar, February included", () => {
    const feb = goal({ days: [], today: "2027-02-10", calendar: "hijri", hijri: () => null })!;
    expect(feb).toMatchObject({ id: "g:2027-02", calendar: "gregorian", first: "2027-02-01", last: "2027-02-28", planned: 28, target: 23 });
    expect(goal({ days: [], today: "2028-02-10" })!).toMatchObject({ last: "2028-02-29", planned: 29 });
  });

  it("leaves rest, excused and paused days out of the planned days, but counts a wird done on a rest day", () => {
    const fridays = (date: LocalDate) => new Date(`${date}T12:00:00Z`).getUTCDay() === 5;
    const days: HabitDay[] = [
      { localDate: "2026-12-01", status: "excused", fullMet: false },
      { localDate: "2026-12-02", status: "paused", fullMet: false },
      // 4 December is a Friday, a rest day with a wird done.
      done("2026-12-04"),
    ];
    const month = goal({ days, today: "2026-12-05", setAside: fridays })!;
    // 31 days less the 3 Fridays without a wird (the 4th has one), the excused and the paused day.
    expect(month.planned).toBe(31 - 3 - 2);
    expect(month.count).toBe(1);
    expect(month.target).toBe(Math.ceil(0.8 * 26));
  });

  it("drops the target on the day it cannot fill and sizes finish strong from the days left (D-54)", () => {
    // December: wird days on the 1st, 4th, 7th and 10th; on the 12th 4 + 20 days left < 25.
    const days = ["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"].map(done);
    expect(goal({ days, today: "2026-12-11" })!).toMatchObject({ stillPossible: true, left: 21, finishStrong: null });
    expect(goal({ days, today: "2026-12-12" })!).toMatchObject({
      planned: 31,
      target: 25,
      count: 4,
      stillPossible: false,
      finishStrong: { k: 16, m: 20 },
    });
  });
});
