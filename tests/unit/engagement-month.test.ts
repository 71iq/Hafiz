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
