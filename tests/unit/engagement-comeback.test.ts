/**
 * WP-12 comeback ladder, Hijri landmarks, backoff quiet notices, adjusted Hijri (D-32),
 * and WP-19 month ring counts (D-36, D-54) & homeNextChange (2.9.1).
 */
import { comebackStep, datedLandmarkOn, isSetupAnniversary, landmarkOn, type LandmarkContext } from "@/lib/engagement/comeback";
import { engagementTimes } from "@/lib/engagement/clock";
import { homeMonthGoal, homeNextChange } from "@/lib/engagement/home-load";
import { monthGoalOf, type MonthGoalInput } from "@/lib/engagement/month";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { parseHabitSettings } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import { deviceClock } from "@/lib/notifications/clock";
import { backoffLevel, planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import {
  adjustedHijriDateOf, hijriCheckMonthOn, hijriDateOf, hijriLandmarkOf, hijriOffsetForAnswer,
  ramadanOn, resetHijriCalendarForTests, type HijriDate,
} from "@/lib/notifications/ramadan";
import { seasonOnDate } from "@/lib/notifications/schedule";
import { renderNotification, templateById } from "@/lib/notifications/templates";
import { COUNTED_FOR_BACKOFF, DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
const TODAY: LocalDate = "2026-11-12";
const MONDAY = 1;
const EPOCH: LocalDate = "2026-06-16";
const MONTH_LENGTHS = [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, 29];

function fakeHijri(date: LocalDate): HijriDate {
  let days = diffDays(EPOCH, date);
  let year = 1448;
  while (days < 0) { year -= 1; days += 354; }
  while (days >= 354) { year += 1; days -= 354; }
  let month = 0;
  while (days >= MONTH_LENGTHS[month]) { days -= MONTH_LENGTHS[month]; month += 1; }
  return { year, month: month + 1, day: days + 1 };
}

function firstOf(month: number, from: LocalDate = TODAY): LocalDate {
  for (let o = 0; o < 400; o += 1) {
    const d = addDays(from, o);
    const h = fakeHijri(d);
    if (h.month === month && h.day === 1) return d;
  }
  throw new Error(`no month ${month}`);
}
const dateOfHijri = (month: number, day: number, from: LocalDate = TODAY) => addDays(firstOf(month, from), day - 1);
const doneRun = (count: number, last: LocalDate): HabitDay[] =>
  Array.from({ length: count }, (_, i) => ({ localDate: addDays(last, -i), status: "done" as const, fullMet: false }));
const away = (last: LocalDate, overrides: Partial<LandmarkContext> = {}): LandmarkContext => ({
  gapOn: (d) => (d > last ? diffDays(last, d) : null), hijri: fakeHijri, setupDate: null, weekStart: MONDAY, ...overrides,
});
const planInput = (overrides: Partial<PlannerInput> = {}): PlannerInput => ({
  now: RIYADH.at(TODAY, 3 * 60), clock: RIYADH, prefs: DEFAULT_REMINDER_PREFS, prayers: () => null,
  isRamadan: () => false, isRamadanStart: () => false, habit: { days: doneRun(10, addDays(TODAY, -1)), pause: null },
  minimum: { pages: 1, minutes: 5 }, weekStart: MONDAY, backoff: 0, delivered: [], remindLater: null,
  facts: () => ({}), random: () => 0, ...overrides,
});

describe("adjusted Hijri date under stubbed Intl (D-32)", () => {
  const RealDateTimeFormat = Intl.DateTimeFormat;
  let calendar = "islamic-umalqura";

  beforeEach(() => {
    calendar = "islamic-umalqura";
    class StubFormat {
      formatToParts(at: Date) {
        const h = fakeHijri(at.toISOString().slice(0, 10));
        return [
          { type: "month", value: String(h.month) }, { type: "literal", value: "/" },
          { type: "day", value: String(h.day) }, { type: "literal", value: "/" },
          { type: "year", value: String(h.year) },
        ];
      }
      resolvedOptions() { return { calendar }; }
    }
    (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = StubFormat;
    resetHijriCalendarForTests();
  });

  afterEach(() => {
    (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = RealDateTimeFormat;
    resetHijriCalendarForTests();
  });

  it("handles offsets -2..+2, Ramadan/Shawwal/Dhul-Hijjah seasons, missing calendar fallback, and eve checks", () => {
    const first = firstOf(9);
    expect(hijriDateOf(first)).toEqual({ year: 1448, month: 9, day: 1 });
    for (const offset of [-2, -1, 0, 1, 2]) {
      expect({ offset, hijri: adjustedHijriDateOf(addDays(first, -offset), offset) }).toEqual({ offset, hijri: { year: 1448, month: 9, day: 1 } });
    }
    expect([ramadanOn(0)(addDays(first, -1)), ramadanOn(0)(first), ramadanOn(1)(addDays(first, -1)), ramadanOn(-1)(first)]).toEqual([false, true, true, false]);
    const second = addDays(firstOf(10), 1);
    const plan = { year: 1448, pages: 5 };
    expect([
      seasonOnDate(second, 0, plan), seasonOnDate(second, 0, null), seasonOnDate(second, 0, { ...plan, pages: 0 }),
      seasonOnDate(second, 0, { ...plan, after: { choice: "usual" } }), seasonOnDate(addDays(second, -1), 1, plan),
    ]).toEqual(["shawwal", null, null, null, "shawwal"]);
    const dh = firstOf(12);
    expect([seasonOnDate(dh, 0, null), seasonOnDate(addDays(dh, 1), 0, null), seasonOnDate(addDays(dh, -1), 1, null)]).toEqual(["dhulHijjah", null, "dhulHijjah"]);

    const eve = dateOfHijri(8, 29);
    const ram29 = dateOfHijri(9, 29);
    expect([hijriCheckMonthOn(eve, 0), hijriCheckMonthOn(ram29, 0), hijriCheckMonthOn(dateOfHijri(8, 28), 0), hijriCheckMonthOn(dateOfHijri(5, 29), 0)]).toEqual([
      { month: 9, year: 1448 }, { month: 10, year: 1448 }, null, null,
    ]);
    expect([
      hijriOffsetForAnswer(eve, 0, "yes", { month: 9, year: 1448 }), hijriOffsetForAnswer(eve, 0, "no", { month: 9, year: 1448 }),
      hijriOffsetForAnswer(ram29, 0, "yes", { month: 10, year: 1448 }), hijriOffsetForAnswer(ram29, 0, "no", { month: 10, year: 1448 }),
      hijriOffsetForAnswer(addDays(eve, -1), 1, "yes", { month: 9, year: 1448 }),
    ]).toEqual([0, -1, 1, 0, 1]);
    expect(hijriCheckMonthOn(addDays(eve, -1), 1)).toEqual({ month: 9, year: 1448 });

    calendar = "gregory";
    resetHijriCalendarForTests();
    expect([hijriDateOf(first), adjustedHijriDateOf(first, 1), hijriLandmarkOf(null)]).toEqual([null, null, null]);
  });
});

describe("landmarks, comeback ladder, and planner backoff notices (WP-12)", () => {
  it("classifies Hijri landmarks, setup anniversary, priority, ladder steps, and weekly landmark cap", () => {
    expect(Array.from({ length: 12 }, (_, i) => hijriLandmarkOf({ year: 1448, month: i + 1, day: 1 }))).toEqual([
      { kind: "muharram" }, { kind: "month", month: 2 }, { kind: "month", month: 3 }, { kind: "month", month: 4 },
      { kind: "month", month: 5 }, { kind: "month", month: 6 }, { kind: "month", month: 7 }, { kind: "month", month: 8 },
      { kind: "ramadan" }, null, { kind: "month", month: 11 }, { kind: "dhulHijjah" },
    ]);
    expect([hijriLandmarkOf({ year: 1448, month: 10, day: 4 }), hijriLandmarkOf({ year: 1448, month: 12, day: 14 }), hijriLandmarkOf({ year: 1448, month: 10, day: 1 })]).toEqual([
      { kind: "afterEid" }, { kind: "afterEid" }, null,
    ]);
    for (const day of [2, 3, 10, 13, 15]) expect(hijriLandmarkOf({ year: 1448, month: 12, day })).toBeNull();

    expect([
      isSetupAnniversary("2027-03-04", "2026-03-04"), isSetupAnniversary("2028-03-04", "2026-03-04"),
      isSetupAnniversary("2026-03-04", "2026-03-04"), isSetupAnniversary("2027-03-05", "2026-03-04"),
      isSetupAnniversary("2025-02-28", "2024-02-29"), isSetupAnniversary("2028-02-29", "2024-02-29"),
      isSetupAnniversary("2028-02-28", "2024-02-29"), isSetupAnniversary("2027-03-04", null),
    ]).toEqual([true, false, false, false, true, false, false, false]);
    const annivPlan = (setupDate: LocalDate) => planNotifications(planInput({ habit: { days: doneRun(5, addDays(TODAY, -40)), pause: null }, setupDate, horizonDays: 1 })).slots.map((s) => s.templateId);
    expect(annivPlan("2025-11-12")).toEqual(["notifTLandAnnivP"]);
    expect(annivPlan("2024-11-12")).not.toContain("notifTLandAnnivP");

    const [ny, rajab] = [firstOf(1), firstOf(7)];
    expect([
      datedLandmarkOn(ny, { hijri: fakeHijri, setupDate: addDays(ny, -365) }),
      datedLandmarkOn(rajab, { hijri: fakeHijri, setupDate: addDays(rajab, -365) }),
      datedLandmarkOn(rajab, { hijri: fakeHijri, setupDate: null }),
      datedLandmarkOn(dateOfHijri(10, 4), { hijri: fakeHijri, setupDate: null }),
    ]).toEqual([{ kind: "year" }, { kind: "anniversary" }, { kind: "month", month: 7 }, { kind: "eid" }]);

    const last = "2026-01-04";
    const steps = new Map<number, string>();
    for (let gap = 1; gap <= 140; gap += 1) {
      const s = comebackStep(addDays(last, gap), away(last, { hijri: () => null }));
      if (s) steps.set(gap, s.kind === "note" ? `${s.family}${s.backoff ? " backoff" : ""}` : s.kind === "landmark" ? s.landmark.kind : "stop");
    }
    expect([...steps].filter(([g]) => g <= 30)).toEqual([
      [2, "comebackShort backoff"], [3, "comebackShort backoff"], [4, "comebackShort backoff"], [5, "comebackShort backoff"],
      [6, "comebackShort backoff"], [7, "comeback7"], [10, "comeback7"], [14, "comeback14"], [21, "comeback14"], [30, "comeback30"],
    ]);
    expect(steps.get(119)).toBe("stop");
    expect([...steps.keys()].filter((g) => g > 119)).toEqual([]);
    const lm = [...steps].filter(([g]) => g >= 31 && g < 119);
    expect(lm.length).toBeGreaterThanOrEqual(12);
    for (const [g, k] of lm) expect([g, k, RIYADH.weekdayOf(addDays(last, g))]).toEqual([g, "week", MONDAY]);

    const ctx = away("2026-08-01", { setupDate: "2025-11-20" });
    const byWeek = new Map<LocalDate, LocalDate[]>();
    for (let gap = 31; gap < 119; gap += 1) {
      const d = addDays("2026-08-01", gap);
      if (!landmarkOn(d, ctx)) continue;
      const w = addDays(d, -((RIYADH.weekdayOf(d) - MONDAY + 7) % 7));
      byWeek.set(w, [...(byWeek.get(w) ?? []), d]);
    }
    for (const [w, ds] of byWeek) expect([w, ds.length]).toEqual([w, 1]);
    const m4 = firstOf(4, addDays("2026-08-01", 31));
    const m4w = addDays(m4, -((RIYADH.weekdayOf(m4) - MONDAY + 7) % 7));
    expect(landmarkOn(m4, ctx)).toEqual({ kind: "month", month: 4 });
    if (m4w !== m4) expect(landmarkOn(m4w, ctx)).toBeNull();
    expect(landmarkOn("2026-11-20", ctx)).toEqual({ kind: "anniversary" });

    const ram = firstOf(9);
    const ramCtx = away(addDays(ram, -40), { seasonOn: (d) => d === ram });
    const ramW = addDays(ram, -((RIYADH.weekdayOf(ram) - MONDAY + 7) % 7));
    for (let o = 0; o < 7; o += 1) expect(landmarkOn(addDays(ramW, o), ramCtx)).toBeNull();
  });

  it("planner renders Hijri month/Eid/new-year/Ramadan, day-119 stop, ease/weekly backoff, and preserves make-up", () => {
    const m11 = firstOf(11);
    const h40 = { days: doneRun(5, addDays(m11, -40)), pause: null };
    const plan = planNotifications(planInput({ habit: h40, now: RIYADH.at(m11, 3 * 60), hijri: fakeHijri, horizonDays: 1 }));
    expect(plan.lifecycle).toBe("LS-8");
    const [slot] = plan.slots;
    expect([slot.type, templateById(slot.templateId)?.family, slot.route, slot.sensitive]).toEqual(["comeback", "landmark", "home", true]);
    expect(renderNotification(slot, "en", () => null)).toEqual({ title: "Your wird", body: "Dhul-Qadah starts today. A good day to begin again." });
    expect(renderNotification(slot, "ar", () => null).body).toBe("اليوم أول ذي القعدة، يوم طيّب لبداية جديدة.");
    const zayt = planNotifications(planInput({ habit: h40, now: RIYADH.at(m11, 3 * 60), hijri: fakeHijri, horizonDays: 1, showZayt: true }));
    expect([zayt.slots[0].templateId, zayt.slots[0].largeIcon]).toEqual(["notifTLandHijriZ", "zayt_n_wave"]);

    const idsAt = (date: LocalDate, gap: number) =>
      planNotifications(planInput({ habit: { days: doneRun(5, addDays(date, -gap)), pause: null }, now: RIYADH.at(date, 3 * 60), hijri: fakeHijri, horizonDays: 1 })).slots.map((s) => s.templateId);
    const sh = firstOf(10);
    expect(idsAt(sh, 50).filter((id) => id.startsWith("notifTLandHijri"))).toEqual([]);
    expect(idsAt(addDays(sh, 3), 50)).toEqual(expect.arrayContaining(["notifTLandEidP"]));
    expect(idsAt(firstOf(1), 50)).toEqual(["notifTLandYearP"]);
    const ram = firstOf(9);
    expect(planNotifications(planInput({ habit: { days: doneRun(5, addDays(ram, -40)), pause: null }, now: RIYADH.at(ram, 3 * 60), hijri: fakeHijri, seasonOn: (d) => (d === ram ? "ramadan" : null), horizonDays: 1 })).slots.map((s) => s.templateId)).toEqual(["notifTSeasonRamadan"]);

    const stopLast = addDays(TODAY, -118);
    const stopPlan = planNotifications(planInput({ habit: { days: doneRun(5, stopLast), pause: null }, horizonDays: 7, showZayt: true }));
    const stop = stopPlan.slots.find((s) => s.type === "quiet_notice")!;
    expect([diffDays(stopLast, stop.localDate), stop.templateId, stop.largeIcon, stop.route]).toEqual([119, "notifTQuietStopP", undefined, "home"]);
    expect(renderNotification(stop, "ar", () => null)).toEqual({ title: "تذكيراتك", body: "توقفت التذكيرات، وسجلّك باقٍ في حافظ." });
    expect(stopPlan.slots.filter((s) => s.localDate > stop.localDate)).toEqual([]);

    const easeBase = planInput({ backoff: backoffLevel(6), ignoredCount: 6, horizonDays: 7 });
    const easeNotices = planNotifications(easeBase).slots.filter((s) => s.type === "quiet_notice");
    expect(easeNotices).toHaveLength(1);
    expect([easeNotices[0].localDate, easeNotices[0].largeIcon]).toEqual([addDays(TODAY, 1), undefined]);
    expect(renderNotification(easeNotices[0], "en", () => null)).toEqual({ title: "Your reminders", body: "Reminders will come every other day for now. One session brings them back to daily." });
    expect(planNotifications({ ...easeBase, quietAnnounced: 1 }).slots.filter((s) => s.templateId === "notifTQuietEaseP")).toEqual([]);
    expect(planNotifications(planInput({ backoff: 0, ignoredCount: 0, horizonDays: 3 })).slots.some((s) => s.type === "quiet_notice")).toBe(false);

    const wkPlan = planNotifications(planInput({ backoff: 1, ignoredCount: 13, quietAnnounced: 1, horizonDays: 7 }));
    const wkNotice = wkPlan.slots.find((s) => s.type === "quiet_notice")!;
    expect(wkNotice.templateId).toBe("notifTQuietWeeklyP");
    expect(renderNotification(wkNotice, "en", () => null).body).toBe("Reminders will come once a week for now, on Monday.");
    expect(renderNotification(wkNotice, "ar", () => null).body).toBe("ستصل التذكيرات مرة في الأسبوع في الوقت الحالي، يوم الاثنين.");
    for (const s of wkPlan.slots.filter((i) => i.localDate > wkNotice.localDate && i.type === "wird_reminder")) expect(RIYADH.weekdayOf(s.localDate)).toBe(MONDAY);

    const h21 = { days: doneRun(5, addDays(TODAY, -21)), pause: null };
    const wk21 = planNotifications(planInput({ habit: h21, backoff: 2, ignoredCount: 14, quietAnnounced: 1, hijri: fakeHijri, horizonDays: 30 }));
    const n21 = wk21.slots.find((s) => s.type === "quiet_notice")!;
    expect([n21.templateId, n21.localDate]).toEqual(["notifTQuietWeeklyP", TODAY]);
    const after = wk21.slots.filter((s) => s.localDate > n21.localDate && COUNTED_FOR_BACKOFF.has(s.type));
    expect(after.map((s) => s.localDate)).toEqual(["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"]);
    expect(templateById(after[0].templateId)?.family).toBe("comeback30");
    for (const s of after.slice(1)) expect(templateById(s.templateId)?.family).toBe("landmark");
    expect(planNotifications(planInput({ habit: h21, hijri: fakeHijri, horizonDays: 30 })).slots.map((s) => s.localDate)).toEqual([TODAY, "2026-11-21", "2026-11-23", "2026-11-30", firstOf(7)]);

    const muDay = addDays(TODAY, 1);
    const muPlan = planNotifications(planInput({ habit: { days: doneRun(10, addDays(muDay, -2)), pause: null }, now: RIYADH.at(muDay, 3 * 60), backoff: 1, ignoredCount: 7, quietAnnounced: 0, horizonDays: 3 }));
    expect(muPlan.slots.filter((s) => s.localDate === muDay).map((s) => s.type)).toEqual(["makeup_window", "quiet_notice"]);
    expect(muPlan.slots.filter((s) => s.type === "quiet_notice")).toHaveLength(1);
  });
});

describe("monthGoalOf, homeNextChange, Hijri/Gregorian calendars & set-aside days (WP-19)", () => {
  const d = (date: LocalDate): HabitDay => ({ localDate: date, status: "done", fullMet: false });
  const daysFrom = (first: LocalDate, count: number) => Array.from({ length: count }, (_, i) => d(addDays(first, i)));
  const goal = (input: Partial<MonthGoalInput> & Pick<MonthGoalInput, "days" | "today">) =>
    monthGoalOf({ percent: 80, calendar: "gregorian", hijri: () => null, setAside: () => false, ...input })!;

  it("handles mid-month start, make-up open, finish-strong floor, Hijri/Gregorian lengths, set-aside, and homeNextChange at V", () => {
    const mid = daysFrom("2026-12-15", 9);
    expect(goal({ days: mid, today: "2026-12-23", start: "2026-12-15" })).toMatchObject({ planned: 17, target: 14, count: 9, stillPossible: true, finishStrong: null });
    expect(goal({ days: mid, today: "2026-12-23", start: "2026-11-01" }).planned).toBe(31);
    expect(homeMonthGoal({ days: mid, date: "2026-12-23", settings: { ...parseHabitSettings(new Map()), monthGoal: 80 }, language: "en", hijri: () => null })).toMatchObject({ planned: 17, stillPossible: true });

    const dec = [d("2026-12-01"), d("2026-12-02")];
    expect(goal({ days: dec, today: "2026-12-10" })).toMatchObject({ count: 2, left: 22, target: 25, stillPossible: false });
    expect(goal({ days: dec, today: "2026-12-10", makeUpDate: "2026-12-09" })).toMatchObject({ count: 2, left: 22, stillPossible: true, finishStrong: null });
    expect(goal({ days: [...dec, d("2026-12-09")], today: "2026-12-10" })).toMatchObject({ count: 3, stillPossible: true });

    const nov = daysFrom("2026-11-01", 20);
    expect(goal({ days: nov, today: "2026-11-28" }).finishStrong).toEqual({ k: 3, m: 3 });
    expect([goal({ days: nov, today: "2026-11-29" }).finishStrong, goal({ days: nov, today: "2026-11-30" }).finishStrong]).toEqual([null, null]);

    const LENGTHS = [30, 29, 30, 29];
    const stubHijri = (date: LocalDate) => {
      let off = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse("2026-11-01T00:00:00Z")) / 86_400_000);
      if (off < 0) return null;
      for (let i = 0; i < LENGTHS.length; i += 1) { if (off < LENGTHS[i]) return { year: 1448, month: 6 + i, day: off + 1 }; off -= LENGTHS[i]; }
      return null;
    };
    expect(goal({ days: [], today: "2026-11-15", calendar: "hijri", hijri: stubHijri })).toMatchObject({ id: "h:1448-06", calendar: "hijri", first: "2026-11-01", last: "2026-11-30", planned: 30, target: 24 });
    expect(goal({ days: [], today: "2026-12-05", calendar: "hijri", hijri: stubHijri })).toMatchObject({ id: "h:1448-07", first: "2026-12-01", last: "2026-12-29", planned: 29, target: 24 });
    expect(goal({ days: [], today: "2026-12-30", calendar: "hijri", hijri: stubHijri })).toMatchObject({ month: 8, firstDay: true });
    expect(goal({ days: [], today: "2027-02-10", calendar: "hijri", hijri: () => null })).toMatchObject({ id: "g:2027-02", calendar: "gregorian", first: "2027-02-01", last: "2027-02-28", planned: 28, target: 23 });
    expect(goal({ days: [], today: "2028-02-10" })).toMatchObject({ last: "2028-02-29", planned: 29 });

    const fridays = (date: LocalDate) => new Date(`${date}T12:00:00Z`).getUTCDay() === 5;
    const setAsideMonth = goal({
      days: [{ localDate: "2026-12-01", status: "excused", fullMet: false }, { localDate: "2026-12-02", status: "paused", fullMet: false }, d("2026-12-04")],
      today: "2026-12-05", setAside: fridays,
    });
    expect([setAsideMonth.planned, setAsideMonth.count, setAsideMonth.target]).toEqual([26, 1, Math.ceil(0.8 * 26)]);

    const sparse = ["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"].map(d);
    expect(goal({ days: sparse, today: "2026-12-11" })).toMatchObject({ stillPossible: true, left: 21, finishStrong: null });
    expect(goal({ days: sparse, today: "2026-12-12" })).toMatchObject({ planned: 31, target: 25, count: 4, stillPossible: false, finishStrong: { k: 16, m: 20 } });

    const times = engagementTimes({
      clock: deviceClock, prayers: createPrayerTimesLookup(null), anchor: { kind: "clock", minutes: 7 * 60 },
      reviewAnchor: null, ramadanAnchor: null, isRamadan: () => false, sleepMinutes: 23 * 60 + 30,
    }, "2026-12-10");
    const V = times.eveningAt!;
    const rDay = times.sleepDayAt.getTime();
    const hour = 3_600_000;
    expect(V.getTime()).toBeGreaterThan(rDay - 5 * hour);
    expect(V.getTime()).toBeLessThan(rDay - 2 * hour);
    let at = new Date(rDay - 5 * hour);
    const stops: number[] = [];
    while (at.getTime() < V.getTime()) { at = homeNextChange({ now: at, times, eagerStartsAt: new Date(rDay - 2 * hour) })!; stops.push(at.getTime()); }
    expect(stops).toContain(V.getTime());
  });
});
