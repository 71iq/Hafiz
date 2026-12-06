/**
 * Engagement spec v4 WP-12: the comeback ladder per gap tier (3.11), the landmarks for someone away
 * 31 to 119 days with the 1 Ramadan, 1 Shawwal and 1 Muharram exclusions, the day-119 stop note and
 * the back-off quiet notices (3.10), and the adjusted Hijri date (D-32) under a stubbed Intl with
 * offsets of −2 to +2.
 */
import {
  comebackStep,
  datedLandmarkOn,
  isSetupAnniversary,
  landmarkOn,
  type LandmarkContext,
} from "@/lib/engagement/comeback";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { backoffLevel, planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { seasonOnDate } from "@/lib/notifications/schedule";
import {
  adjustedHijriDateOf,
  hijriCheckMonthOn,
  hijriDateOf,
  hijriLandmarkOf,
  hijriOffsetForAnswer,
  ramadanOn,
  resetHijriCalendarForTests,
  type HijriDate,
} from "@/lib/notifications/ramadan";
import { renderNotification, templateById } from "@/lib/notifications/templates";
import { COUNTED_FOR_BACKOFF, DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
/** A Thursday. */
const TODAY: LocalDate = "2026-11-12";
/** Monday, as weekStart. */
const MONDAY = 1;

/**
 * A made-up Hijri calendar for the tests: 1 Muharram 1448 on EPOCH, months of 30 and 29 days in
 * turn, 354 days a year. It is not Umm al-Qura; the code under test only reads year, month and day.
 */
const EPOCH: LocalDate = "2026-06-16";
const MONTH_LENGTHS = [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, 29];

function fakeHijri(date: LocalDate): HijriDate {
  let days = diffDays(EPOCH, date);
  let year = 1448;
  while (days < 0) {
    year -= 1;
    days += 354;
  }
  while (days >= 354) {
    year += 1;
    days -= 354;
  }
  let month = 0;
  while (days >= MONTH_LENGTHS[month]) {
    days -= MONTH_LENGTHS[month];
    month += 1;
  }
  return { year, month: month + 1, day: days + 1 };
}

/** The first civil date of a fake Hijri month on or after `from`. */
function firstOf(month: number, from: LocalDate = TODAY): LocalDate {
  for (let offset = 0; offset < 400; offset += 1) {
    const date = addDays(from, offset);
    const hijri = fakeHijri(date);
    if (hijri.month === month && hijri.day === 1) return date;
  }
  throw new Error(`no month ${month}`);
}

function dateOfHijri(month: number, day: number, from: LocalDate = TODAY): LocalDate {
  return addDays(firstOf(month, from), day - 1);
}

describe("the adjusted Hijri date under a stubbed Intl (D-32)", () => {
  const RealDateTimeFormat = Intl.DateTimeFormat;
  let calendar = "islamic-umalqura";

  beforeEach(() => {
    calendar = "islamic-umalqura";
    class StubFormat {
      formatToParts(at: Date) {
        const hijri = fakeHijri(at.toISOString().slice(0, 10));
        return [
          { type: "month", value: String(hijri.month) },
          { type: "literal", value: "/" },
          { type: "day", value: String(hijri.day) },
          { type: "literal", value: "/" },
          { type: "year", value: String(hijri.year) },
        ];
      }
      resolvedOptions() {
        return { calendar };
      }
    }
    (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = StubFormat;
    resetHijriCalendarForTests();
  });

  afterEach(() => {
    (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = RealDateTimeFormat;
    resetHijriCalendarForTests();
  });

  it("reads the calendar through Intl and moves it by offsets of −2 to +2", () => {
    const first = firstOf(9);
    expect(hijriDateOf(first)).toEqual({ year: 1448, month: 9, day: 1 });
    for (const offset of [-2, -1, 0, 1, 2]) {
      // With +1 the month began a day earlier where the user lives: the day before reads as day 1.
      expect({ offset, hijri: adjustedHijriDateOf(addDays(first, -offset), offset) }).toEqual({
        offset,
        hijri: { year: 1448, month: 9, day: 1 },
      });
    }
  });

  it("starts Ramadan for the anchor and the banner on the adjusted date, and names 2 Shawwal for a plan (WP-19)", () => {
    const first = firstOf(9);
    expect([ramadanOn(0)(addDays(first, -1)), ramadanOn(0)(first)]).toEqual([false, true]);
    // +1: the month began a day earlier where the user lives.
    expect(ramadanOn(1)(addDays(first, -1))).toBe(true);
    expect(ramadanOn(-1)(first)).toBe(false);
    const second = addDays(firstOf(10), 1);
    const plan = { year: 1448, pages: 5 };
    expect(seasonOnDate(second, 0, plan)).toBe("shawwal");
    expect(seasonOnDate(second, 0, null)).toBeNull();
    expect(seasonOnDate(second, 0, { ...plan, pages: 0 })).toBeNull();
    expect(seasonOnDate(second, 0, { ...plan, after: { choice: "usual" } })).toBeNull();
    expect(seasonOnDate(addDays(second, -1), 1, plan)).toBe("shawwal");
    // GR1-06: 1 Dhul-Hijjah on the adjusted date carries its invitation.
    const dhulHijjah = firstOf(12);
    expect(seasonOnDate(dhulHijjah, 0, null)).toBe("dhulHijjah");
    expect(seasonOnDate(addDays(dhulHijjah, 1), 0, null)).toBeNull();
    expect(seasonOnDate(addDays(dhulHijjah, -1), 1, null)).toBe("dhulHijjah");
  });

  it("returns null where the runtime has no Hijri calendar, so landmarks are skipped", () => {
    calendar = "gregory";
    resetHijriCalendarForTests();
    expect(hijriDateOf(firstOf(9))).toBeNull();
    expect(adjustedHijriDateOf(firstOf(9), 1)).toBeNull();
    expect(hijriLandmarkOf(null)).toBeNull();
  });

  it("asks on 29 Sha'ban and 29 Ramadan, and sets the offset that puts day 1 where the answer says", () => {
    const eve = dateOfHijri(8, 29);
    expect(hijriCheckMonthOn(eve, 0)).toEqual({ month: 9, year: 1448 });
    expect(hijriCheckMonthOn(dateOfHijri(9, 29), 0)).toEqual({ month: 10, year: 1448 });
    expect(hijriCheckMonthOn(dateOfHijri(8, 28), 0)).toBeNull();
    expect(hijriCheckMonthOn(dateOfHijri(5, 29), 0)).toBeNull();
    // Sha'ban has 29 days here, so tomorrow is already 1 Ramadan: Yes keeps 0, Not yet moves it to −1.
    expect(hijriOffsetForAnswer(eve, 0, "yes", { month: 9, year: 1448 })).toBe(0);
    expect(hijriOffsetForAnswer(eve, 0, "no", { month: 9, year: 1448 })).toBe(-1);
    // Ramadan has 30 days: on its 29th, Yes means the month ended a day early where the user lives.
    const ramadan29 = dateOfHijri(9, 29);
    expect(hijriOffsetForAnswer(ramadan29, 0, "yes", { month: 10, year: 1448 })).toBe(1);
    expect(hijriOffsetForAnswer(ramadan29, 0, "no", { month: 10, year: 1448 })).toBe(0);
    // With an offset already set, the date asked about is the adjusted one.
    expect(hijriCheckMonthOn(addDays(eve, -1), 1)).toEqual({ month: 9, year: 1448 });
    expect(hijriOffsetForAnswer(addDays(eve, -1), 1, "yes", { month: 9, year: 1448 })).toBe(1);
  });
});

describe("Hijri landmarks (3.11, 6.8)", () => {
  it("makes the 1st of every month a landmark except Ramadan, Shawwal, Dhul-Hijjah and Muharram, which have their own", () => {
    const kinds = Array.from({ length: 12 }, (_, index) => hijriLandmarkOf({ year: 1448, month: index + 1, day: 1 }));
    expect(kinds).toEqual([
      { kind: "muharram" },
      { kind: "month", month: 2 },
      { kind: "month", month: 3 },
      { kind: "month", month: 4 },
      { kind: "month", month: 5 },
      { kind: "month", month: 6 },
      { kind: "month", month: 7 },
      { kind: "month", month: 8 },
      { kind: "ramadan" },
      null,
      { kind: "month", month: 11 },
      // GR1-06: 1 Dhul-Hijjah opens the first ten days with its own season invitation.
      { kind: "dhulHijjah" },
    ]);
    expect(hijriLandmarkOf({ year: 1448, month: 10, day: 4 })).toEqual({ kind: "afterEid" });
    expect(hijriLandmarkOf({ year: 1448, month: 12, day: 14 })).toEqual({ kind: "afterEid" });
    for (const day of [2, 3, 10, 13, 15]) expect(hijriLandmarkOf({ year: 1448, month: 12, day })).toBeNull();
    expect(hijriLandmarkOf({ year: 1448, month: 10, day: 1 })).toBeNull();
  });

  it("finds the first setup anniversary only, and 28 February for a 29 February start", () => {
    expect(isSetupAnniversary("2027-03-04", "2026-03-04")).toBe(true);
    // Both anniversary lines say one year, so the second and later anniversaries are not landmarks.
    expect(isSetupAnniversary("2028-03-04", "2026-03-04")).toBe(false);
    expect(isSetupAnniversary("2026-03-04", "2026-03-04")).toBe(false);
    expect(isSetupAnniversary("2027-03-05", "2026-03-04")).toBe(false);
    expect(isSetupAnniversary("2025-02-28", "2024-02-29")).toBe(true);
    expect(isSetupAnniversary("2028-02-29", "2024-02-29")).toBe(false);
    expect(isSetupAnniversary("2028-02-28", "2024-02-29")).toBe(false);
    expect(isSetupAnniversary("2027-03-04", null)).toBe(false);
    // The planner, away 40 days on the second anniversary: no one-year line.
    const plan = (setupDate: LocalDate) =>
      planNotifications(
        input({ habit: { days: done(5, addDays(TODAY, -40)), pause: null }, setupDate, horizonDays: 1 }),
      ).slots.map((slot) => slot.templateId);
    expect(plan("2025-11-12")).toEqual(["notifTLandAnnivP"]);
    expect(plan("2024-11-12")).not.toContain("notifTLandAnnivP");
  });

  it("gives a date with two landmarks only one: the new year, then the anniversary, Eid, the month", () => {
    const newYear = firstOf(1);
    expect(datedLandmarkOn(newYear, { hijri: fakeHijri, setupDate: addDays(newYear, -365) })).toEqual({ kind: "year" });
    const rajab = firstOf(7);
    expect(datedLandmarkOn(rajab, { hijri: fakeHijri, setupDate: addDays(rajab, -365) })).toEqual({
      kind: "anniversary",
    });
    expect(datedLandmarkOn(rajab, { hijri: fakeHijri, setupDate: null })).toEqual({ kind: "month", month: 7 });
    expect(datedLandmarkOn(dateOfHijri(10, 4), { hijri: fakeHijri, setupDate: null })).toEqual({ kind: "eid" });
  });
});

/** A context for someone whose last wird day was `last`, with no excused or rest days. */
function away(last: LocalDate, overrides: Partial<LandmarkContext> = {}): LandmarkContext {
  return {
    gapOn: (date) => (date > last ? diffDays(last, date) : null),
    hijri: fakeHijri,
    setupDate: null,
    weekStart: MONDAY,
    ...overrides,
  };
}

describe("the comeback ladder per gap tier (3.11)", () => {
  it("sends the short note daily from gap 2 to 6, then the notes on 7, 10, 14, 21 and 30, and the stop note on 119", () => {
    const last = "2026-01-04";
    // No Hijri calendar, so only the week-start line is a landmark.
    const context = away(last, { hijri: () => null });
    const steps = new Map<number, string>();
    for (let gap = 1; gap <= 140; gap += 1) {
      const step = comebackStep(addDays(last, gap), context);
      if (step)
        steps.set(
          gap,
          step.kind === "note"
            ? `${step.family}${step.backoff ? " backoff" : ""}`
            : step.kind === "landmark"
              ? step.landmark.kind
              : "stop",
        );
    }
    const notes = [...steps].filter(([gap]) => gap <= 30);
    expect(notes).toEqual([
      [2, "comebackShort backoff"],
      [3, "comebackShort backoff"],
      [4, "comebackShort backoff"],
      [5, "comebackShort backoff"],
      [6, "comebackShort backoff"],
      [7, "comeback7"],
      [10, "comeback7"],
      [14, "comeback14"],
      [21, "comeback14"],
      [30, "comeback30"],
    ]);
    expect(steps.get(119)).toBe("stop");
    expect([...steps.keys()].filter((gap) => gap > 119)).toEqual([]);
    // From gap 31 to 118: the week-start line on Mondays only.
    const landmarks = [...steps].filter(([gap]) => gap >= 31 && gap < 119);
    expect(landmarks.length).toBeGreaterThanOrEqual(12);
    for (const [gap, kind] of landmarks) {
      expect([gap, kind, RIYADH.weekdayOf(addDays(last, gap))]).toEqual([gap, "week", MONDAY]);
    }
  });

  it("sends at most one landmark a week and never two on one day, the week's first winning", () => {
    const last = "2026-08-01";
    const context = away(last, { setupDate: "2025-11-20" });
    const byWeek = new Map<LocalDate, LocalDate[]>();
    for (let gap = 31; gap < 119; gap += 1) {
      const date = addDays(last, gap);
      if (!landmarkOn(date, context)) continue;
      const week = addDays(date, -((RIYADH.weekdayOf(date) - MONDAY + 7) % 7));
      byWeek.set(week, [...(byWeek.get(week) ?? []), date]);
    }
    for (const [week, dates] of byWeek) expect([week, dates.length]).toEqual([week, 1]);
    // A Hijri month start replaces that week's week-start line.
    const month = firstOf(4, addDays(last, 31));
    const monthWeek = addDays(month, -((RIYADH.weekdayOf(month) - MONDAY + 7) % 7));
    expect(landmarkOn(month, context)).toEqual({ kind: "month", month: 4 });
    if (monthWeek !== month) expect(landmarkOn(monthWeek, context)).toBeNull();
    // The anniversary in its week.
    expect(landmarkOn("2026-11-20", context)).toEqual({ kind: "anniversary" });
  });

  it("lets the 30-day note and a 1 Ramadan invitation count as their week's one", () => {
    // The 30-day note lands on a Tuesday; the week's Hijri month start on Thursday waits a week.
    const ramadan = firstOf(9);
    const context = away(addDays(ramadan, -40), { seasonOn: (date) => date === ramadan });
    expect(landmarkOn(ramadan, context)).toBeNull();
    const week = addDays(ramadan, -((RIYADH.weekdayOf(ramadan) - MONDAY + 7) % 7));
    for (let offset = 0; offset < 7; offset += 1) expect(landmarkOn(addDays(week, offset), context)).toBeNull();
  });
});

function done(count: number, last: LocalDate): HabitDay[] {
  return Array.from({ length: count }, (_, index) => ({
    localDate: addDays(last, -index),
    status: "done" as const,
    fullMet: false,
  }));
}

function input(overrides: Partial<PlannerInput> = {}): PlannerInput {
  return {
    now: RIYADH.at(TODAY, 3 * 60),
    clock: RIYADH,
    prefs: DEFAULT_REMINDER_PREFS,
    prayers: () => null,
    isRamadan: () => false,
    isRamadanStart: () => false,
    habit: { days: done(10, addDays(TODAY, -1)), pause: null },
    minimum: { pages: 1, minutes: 5 },
    weekStart: MONDAY,
    backoff: 0,
    delivered: [],
    remindLater: null,
    facts: () => ({}),
    random: () => 0,
    ...overrides,
  };
}

describe("the planner's ladder and landmarks (WP-12)", () => {
  it("words a Hijri month start with the month in both locales, and the genitive ذو months in Arabic", () => {
    // Away 40 days on the 1st of Dhul-Qadah. 1 Dhul-Hijjah has its own season invitation (GR1-06).
    const month = firstOf(11);
    const habit = { days: done(5, addDays(month, -40)), pause: null };
    const plan = planNotifications(input({ habit, now: RIYADH.at(month, 3 * 60), hijri: fakeHijri, horizonDays: 1 }));
    expect(plan.lifecycle).toBe("LS-8");
    const [slot] = plan.slots;
    expect([slot.type, templateById(slot.templateId)?.family, slot.route, slot.sensitive]).toEqual([
      "comeback",
      "landmark",
      "home",
      true,
    ]);
    expect(renderNotification(slot, "en", () => null)).toEqual({
      title: "Your wird",
      body: "Dhul-Qadah starts today. A good day to begin again.",
    });
    expect(renderNotification(slot, "ar", () => null).body).toBe("اليوم أول ذي القعدة، يوم طيّب لبداية جديدة.");
    // With Show Zayt on, Zayt's line and the wave.
    const zayt = planNotifications(
      input({ habit, now: RIYADH.at(month, 3 * 60), hijri: fakeHijri, horizonDays: 1, showZayt: true }),
    );
    expect([zayt.slots[0].templateId, zayt.slots[0].largeIcon]).toEqual(["notifTLandHijriZ", "zayt_n_wave"]);
  });

  it("sends no landmark on 1 Shawwal, the Eid line on 4 Shawwal, and the new-year line on 1 Muharram", () => {
    const at = (date: LocalDate, gap: number) =>
      planNotifications(
        input({
          habit: { days: done(5, addDays(date, -gap)), pause: null },
          now: RIYADH.at(date, 3 * 60),
          hijri: fakeHijri,
          horizonDays: 1,
        }),
      ).slots.map((slot) => slot.templateId);
    const shawwal = firstOf(10);
    // A Tuesday-or-later 1 Shawwal with no week-start day before it in range: nothing that day.
    expect(at(shawwal, 50).filter((id) => id.startsWith("notifTLandHijri"))).toEqual([]);
    expect(at(addDays(shawwal, 3), 50)).toEqual(expect.arrayContaining(["notifTLandEidP"]));
    expect(at(firstOf(1), 50)).toEqual(["notifTLandYearP"]);
    // 1 Ramadan for someone away 40 days is the season invitation, not a landmark.
    const ramadan = firstOf(9);
    const season = planNotifications(
      input({
        habit: { days: done(5, addDays(ramadan, -40)), pause: null },
        now: RIYADH.at(ramadan, 3 * 60),
        hijri: fakeHijri,
        seasonOn: (date) => (date === ramadan ? "ramadan" : null),
        horizonDays: 1,
      }),
    );
    expect(season.slots.map((slot) => slot.templateId)).toEqual(["notifTSeasonRamadan"]);
  });

  it("sends the plain stop note on day 119 and only season invitations after it (3.10)", () => {
    const last = addDays(TODAY, -118);
    const plan = planNotifications(
      input({ habit: { days: done(5, last), pause: null }, horizonDays: 7, showZayt: true }),
    );
    const stop = plan.slots.find((slot) => slot.type === "quiet_notice")!;
    expect(diffDays(last, stop.localDate)).toBe(119);
    expect([stop.templateId, stop.largeIcon, stop.route]).toEqual(["notifTQuietStopP", undefined, "home"]);
    expect(renderNotification(stop, "ar", () => null)).toEqual({
      title: "تذكيراتك",
      body: "توقفت التذكيرات، وسجلّك باقٍ في حافظ.",
    });
    expect(plan.slots.filter((slot) => slot.localDate > stop.localDate)).toEqual([]);
  });

  it("announces every-other-day back-off once, in place of that day's first plain reminder (3.10)", () => {
    // Six ignored so far: today's morning reminder is the seventh, so tomorrow starts at level 1.
    const base = input({ backoff: backoffLevel(6), ignoredCount: 6, horizonDays: 7 });
    const plan = planNotifications(base);
    const notices = plan.slots.filter((slot) => slot.type === "quiet_notice");
    expect(notices).toHaveLength(1);
    expect(notices[0].localDate).toBe(addDays(TODAY, 1));
    expect(renderNotification(notices[0], "en", () => null)).toEqual({
      title: "Your reminders",
      body: "Reminders will come every other day for now. One session brings them back to daily.",
    });
    expect(notices[0].largeIcon).toBeUndefined();
    // Once announced, the next plan sends no second ease notice.
    expect(
      planNotifications({ ...base, quietAnnounced: 1 }).slots.filter((slot) => slot.templateId === "notifTQuietEaseP"),
    ).toEqual([]);
    // A session resets the tally: no notice.
    expect(
      planNotifications(input({ backoff: 0, ignoredCount: 0, horizonDays: 3 })).slots.some(
        (slot) => slot.type === "quiet_notice",
      ),
    ).toBe(false);
  });

  it("announces the weekly cadence with the week-start day's name (3.10)", () => {
    const plan = planNotifications(input({ backoff: 1, ignoredCount: 13, quietAnnounced: 1, horizonDays: 7 }));
    const notice = plan.slots.find((slot) => slot.type === "quiet_notice")!;
    expect(notice.templateId).toBe("notifTQuietWeeklyP");
    expect(renderNotification(notice, "en", () => null).body).toBe(
      "Reminders will come once a week for now, on Monday.",
    );
    expect(renderNotification(notice, "ar", () => null).body).toBe(
      "ستصل التذكيرات مرة في الأسبوع في الوقت الحالي، يوم الاثنين.",
    );
    // After it, only the week-start day keeps a back-off reminder.
    for (const slot of plan.slots.filter(
      (item) => item.localDate > notice.localDate && item.type === "wird_reminder",
    )) {
      expect(RIYADH.weekdayOf(slot.localDate)).toBe(MONDAY);
    }
  });

  it("keeps the weekly notice true: after it, ladder notes and landmarks come on the week-start day only", () => {
    // Away 21 days on Thursday, 14 ignored: today's gap-21 note becomes the weekly notice.
    const habit = { days: done(5, addDays(TODAY, -21)), pause: null };
    const plan = planNotifications(
      input({ habit, backoff: 2, ignoredCount: 14, quietAnnounced: 1, hijri: fakeHijri, horizonDays: 30 }),
    );
    const notice = plan.slots.find((slot) => slot.type === "quiet_notice")!;
    expect([notice.templateId, notice.localDate]).toEqual(["notifTQuietWeeklyP", TODAY]);
    const after = plan.slots.filter((slot) => slot.localDate > notice.localDate && COUNTED_FOR_BACKOFF.has(slot.type));
    for (const slot of after)
      expect([slot.localDate, RIYADH.weekdayOf(slot.localDate)]).toEqual([slot.localDate, MONDAY]);
    // Each Monday still carries the week's one: the gap-30 note moves from Saturday to Monday, and
    // the week of 1 Rajab (Thursday 10 December) gets the week-start line.
    const mondays = [16, 23, 30].map((day) => `2026-11-${day}`).concat(["2026-12-07"]);
    expect(after.map((slot) => slot.localDate)).toEqual(mondays);
    expect(templateById(after[0].templateId)?.family).toBe("comeback30");
    for (const slot of after.slice(1)) expect(templateById(slot.templateId)?.family).toBe("landmark");
    // Without weekly back-off the stand-ins are not sent and the dated days keep their own.
    const daily = planNotifications(input({ habit, hijri: fakeHijri, horizonDays: 30 }));
    expect(daily.slots.map((slot) => slot.localDate)).toEqual([
      TODAY,
      "2026-11-21",
      "2026-11-23",
      "2026-11-30",
      firstOf(7),
    ]);
  });

  it("never replaces a make-up reminder with a quiet notice; the day's next plain cue carries it", () => {
    // Yesterday was missed after a run: this morning is a make-up morning, on a day every-other-day
    // back-off keeps.
    const day = addDays(TODAY, 1);
    const habit = { days: done(10, addDays(day, -2)), pause: null };
    const plan = planNotifications(
      input({ habit, now: RIYADH.at(day, 3 * 60), backoff: 1, ignoredCount: 7, quietAnnounced: 0, horizonDays: 3 }),
    );
    // The make-up morning keeps its cutoff; the evening cue, with no stake, becomes the notice.
    expect(plan.slots.filter((slot) => slot.localDate === day).map((slot) => slot.type)).toEqual([
      "makeup_window",
      "quiet_notice",
    ]);
    expect(plan.slots.filter((slot) => slot.type === "quiet_notice")).toHaveLength(1);
  });
});
