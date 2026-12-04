import fs from "node:fs";
import path from "node:path";
import { computeMetrics, loadMetricInputs, returnsThrough, type MetricInputs } from "@/lib/engagement/metrics";
import { loadRhythm, rhythmOf, usualStartOf } from "@/lib/engagement/rhythm";
import { putUserSetting } from "@/lib/database/user-settings";
import { logEngagement } from "@/lib/engagement/log";
import type { EngagementEvent } from "@/lib/engagement/log";
import { rhythmLines } from "@/components/habit/RhythmSheet";
import type { LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { zonedClock } from "@/tests/jest/zoned-clock";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * 9.1 metrics from a fixture: tests/fixtures/engagement-metrics/history.json is a synthetic history
 * whose expected values are worked by hand from the definitions. Sources later packages write
 * (widget events, evenings, off-app entries, quick checks, months) appear as engagement_log rows.
 */
type Fixture = {
  now: string;
  timeZone: string;
  setupDate: LocalDate;
  sleepMinutes: number;
  days: HabitDay[];
  sessions: MetricInputs["sessions"];
  notifications: MetricInputs["notifications"];
  events: EngagementEvent[];
};

const fixture: Fixture = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "tests/fixtures/engagement-metrics/history.json"), "utf8"),
);
const clock = zonedClock(fixture.timeZone);
const inputs: MetricInputs = {
  now: new Date(fixture.now),
  clock,
  days: fixture.days,
  setupDate: fixture.setupDate,
  sessions: fixture.sessions,
  notifications: fixture.notifications,
  events: fixture.events,
  sleepMinutes: fixture.sleepMinutes,
};

/** Prayer times at fixed UTC clock times on every date. */
const prayers = (date: LocalDate): DayPrayerTimes => {
  const at = (hhmm: string) => new Date(`${date}T${hhmm}:00.000Z`);
  return { fajr: at("05:00"), sunrise: at("06:00"), dhuhr: at("12:00"), asr: at("15:00"), maghrib: at("17:00"), isha: at("19:00") };
};

describe("local metrics (9.1) from the fixture history", () => {
  const metrics = computeMetrics(inputs);

  it("M-01 and M-01b: 24 of 26 eligible days kept by cutoff, 23 of them on the day", () => {
    expect(metrics.m01).toEqual({ count: 24, of: 26, share: 24 / 26 });
    expect(metrics.m01b).toEqual({ count: 23, of: 24, share: 23 / 24 });
  });

  it("M-02: retained in days 22 to 28, not in 53 to 60, and 173 to 180 not reached", () => {
    expect(metrics.m02).toEqual({ days22to28: true, days53to60: false, days173to180: null });
  });

  it("M-03 and M-04: one of two gaps of 7+ returned within 14 days; both returns held their second week", () => {
    expect(metrics.m03).toEqual({ count: 1, of: 2, share: 0.5 });
    expect(metrics.m04).toEqual({ count: 2, of: 2, share: 1 });
    expect(returnsThrough(fixture.days, "2026-12-31")).toBe(2);
  });

  it("M-05 and M-06: three counted reminders fired in 90 days, two followed by a session, one by the minimum", () => {
    expect(metrics.m05).toEqual({ delivered: 3, started: 2, minimum: 1 });
    expect(metrics.m06.byTemplate).toEqual({
      notifTWirdZ1: { delivered: 2, started: 2, minimum: 1 },
      notifTGainZ3: { delivered: 1, started: 0, minimum: 0 },
    });
    expect(metrics.m06.firstSeen).toEqual({ delivered: 2, started: 1, minimum: 1 });
    expect(metrics.m06.repeat).toEqual({ delivered: 1, started: 1, minimum: 0 });
  });

  it("M-07 to M-10: widget kept, taps, opt-outs and late-night opens", () => {
    expect(metrics.m07).toEqual({ count: 1, of: 2, share: 0.5 });
    expect(metrics.m08).toEqual({ taps: { count: 1, of: 1, share: 1 }, later: { count: 0, of: 1, share: 0 } });
    expect(metrics.m09).toEqual({ show_zayt: 1 });
    expect(metrics.m10).toEqual({ opens: 2, nights: 1 });
  });

  it("M-11 to M-16: motivation index, lifetime growth, onboarding, comprehension and automaticity", () => {
    expect(metrics.m11).toEqual({ count: 1, of: 2, share: 0.5 });
    expect(metrics.m12).toBe(24);
    expect(metrics.m13).toBe(true);
    expect(metrics.m14).toBe(30);
    expect(metrics.m15).toEqual({ count: 2, of: 3, share: 2 / 3 });
    expect(metrics.m16).toBe(5);
  });

  it("M-17, M-18 and M-18b: link effect and evenings by stake class and kind", () => {
    expect(metrics.m17).toEqual({ linked: { count: 1, of: 1, share: 1 }, unlinked: { count: 1, of: 1, share: 1 } });
    expect(metrics.m18).toEqual({
      none: { evenings: 2, conversion: { delivered: 2, started: 2, minimum: 1 } },
      grace: { evenings: 1, conversion: { delivered: 1, started: 0, minimum: 0 } },
    });
    expect(metrics.m18b).toEqual({
      gain: { evenings: 2, conversion: { delivered: 2, started: 2, minimum: 1 }, sameDay: { count: 2, of: 2, share: 1 } },
      graceStake: { evenings: 1, conversion: { delivered: 1, started: 0, minimum: 0 }, sameDay: { count: 1, of: 1, share: 1 } },
    });
  });

  it("M-19 and M-20: four runs ended in 13 weeks, one within 3 days of an earned-back day; one month of two met", () => {
    expect(metrics.m19).toEqual({ ended: 4, userWeeks: 13, per100Weeks: (4 / 13) * 100, afterEarnBack: { count: 1, of: 4, share: 0.25 } });
    expect(metrics.m20).toEqual({ count: 1, of: 2, share: 0.5 });
  });

  it("M-21 to M-24: voice freshness per surface, off-app entries under stakes, no fade offer yet, offer acceptance", () => {
    expect(metrics.m21).toEqual({
      notification: { fresh: { count: 3, of: 3, share: 1 }, firstSeen: { count: 3, of: 3, share: 1 } },
      widget: { fresh: { count: 3, of: 5, share: 0.6 }, firstSeen: { count: 5, of: 5, share: 1 } },
    });
    expect(metrics.m22).toEqual({ stakeDays: { count: 1, of: 2, share: 0.5 }, otherDays: { count: 1, of: 1, share: 1 } });
    expect(metrics.m23).toBeNull();
    expect(metrics.m24).toEqual({ calm: { count: 0, of: 1, share: 0 } });
  });
});

describe("metrics with nothing recorded", () => {
  it("reports empty shares and null for every source that has no rows", () => {
    const empty = computeMetrics({ ...inputs, days: [], sessions: [], notifications: [], events: [], setupDate: null });
    expect(empty.m01).toEqual({ count: 0, of: 0, share: null });
    expect(empty.m02).toEqual({ days22to28: null, days53to60: null, days173to180: null });
    expect(empty.m05).toEqual({ delivered: 0, started: 0, minimum: 0 });
    for (const key of ["m07", "m08", "m11", "m13", "m14", "m15", "m16", "m17", "m18", "m18b", "m20", "m22", "m23"] as const) {
      expect({ key, value: empty[key] }).toEqual({ key, value: null });
    }
    expect(empty.m19.per100Weeks).toBeNull();
  });
});

describe("Your rhythm (9.2)", () => {
  it("shows wird days in the last 30, the usual start, reminders followed and returns", () => {
    const rhythm = rhythmOf(inputs, prayers);
    expect(rhythm).toEqual({
      kept: 25,
      usualStart: { kind: "prayer", prayer: "fajr" },
      reminders: { followed: 2, total: 3 },
      returns: 2,
    });
    expect(rhythmLines(rhythm, "en")).toEqual([
      "Wird days in the last 30: 25",
      "You usually begin after Fajr.",
      "Reminders followed by a session: 2 of 3",
      "Returns after a break: 2",
    ]);
    expect(rhythmLines(rhythm, "ar")).toEqual([
      "أيام الوِرد في آخر ٣٠ يومًا: ٢٥",
      "بدايتك في الغالب بعد الفجر.",
      "تذكيرات تلتها جلسة: ٢ من ٣",
      "مرات العودة بعد انقطاع: ٢",
    ]);
  });

  it("uses the median clock time without prayer times, and says nothing about it with under 3 starts", () => {
    expect(usualStartOf(inputs, () => null)).toEqual({ kind: "clock", minutes: 390 });
    const fewer = { ...inputs, sessions: inputs.sessions.slice(0, 2) };
    expect(usualStartOf(fewer, prayers)).toBeNull();
    const rhythm = { kept: 0, usualStart: { kind: "clock" as const, minutes: 390 }, reminders: { followed: 0, total: 0 }, returns: 0 };
    expect(rhythmLines(rhythm, "en")).toEqual([
      "Wird days in the last 30: 0",
      "You usually begin at 6:30 AM.",
      "Returns after a break: 0",
    ]);
  });

  it("reads this device's tables", async () => {
    const store = await openOutboxDatabase();
    try {
      await logEngagement(store.db, { kind: "motivation", data: { answer: "a5", automaticity: 7 }, now: new Date() });
      const loaded = await loadMetricInputs(store.db, { clock, sleepMinutes: 23 * 60 });
      expect(computeMetrics(loaded).m16).toBe(7);
      // The month goal is on by default (80 percent), but no month has ended or been met yet, so the
      // line stays away instead of reading 0 (GR1-01).
      expect(await loadRhythm(store.db)).toEqual({
        kept: 0,
        usualStart: null,
        reminders: { followed: 0, total: 0 },
        returns: 0,
        monthsMet: null,
        monthsPercent: null,
      });
      await putUserSetting(store.db, "habit_celebrated_g:2026-10_met", new Date().toISOString());
      expect(await loadRhythm(store.db)).toMatchObject({ monthsMet: 1, monthsPercent: 80 });
      const lines = rhythmLines({ kept: 3, usualStart: null, reminders: { followed: 0, total: 0 }, returns: 0, monthsMet: 1, monthsPercent: 80 }, "ar");
      expect(lines).toContain("أشهر تحقّق فيها هدف الشهر: ١");
      expect(lines.at(-1)).toContain("٨٠٪");
      // A 0 always comes with its rule.
      const zero = rhythmLines({ kept: 3, usualStart: null, reminders: { followed: 0, total: 0 }, returns: 0, monthsMet: 0, monthsPercent: 80 }, "en");
      expect(zero.slice(-2)).toEqual([
        "Months with the goal met: 0",
        "Each month since you started counts when 80% of its planned days were wird days, or when it met the month goal you had then. Rest, excused and paused days are not planned.",
      ]);
    } finally {
      await store.close();
    }
  });
});
