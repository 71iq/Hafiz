import * as fc from "fast-check";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import type { DayClock } from "@/lib/notifications/clock";
import { engagementTimes } from "@/lib/engagement/clock";
import { buildDayTimes, isQuietAt } from "@/lib/notifications/day-times";
import { projectHabit } from "@/lib/notifications/habit-projection";
import {
  backoffLevel,
  engagementClockOf,
  inQuietNight,
  IOS_PENDING_LIMIT,
  PLAN_HORIZON_DAYS,
  planNotifications,
  startDayKept,
  streakFingerprint,
  type DeliveredReminder,
  type PlannerInput,
} from "@/lib/notifications/planner";
import { chooseTemplate, decodeStep, renderNotification, templateById } from "@/lib/notifications/templates";
import { monthGoalForSettings, type MonthGoal } from "@/lib/engagement/month";
import { strings } from "@/lib/i18n/strings";
import { DEFAULT_REMINDER_PREFS, WIRD_TYPES, type NotificationType, type ReminderAnchor, type ReminderPrefs } from "@/lib/notifications/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { zonedClock } from "@/tests/jest/zoned-clock";
import { buildCase, loadFixtures, wp03HabitInputs, type Case } from "@/tests/jest/engagement-lifecycle";

const RIYADH = zonedClock("Asia/Riyadh");
const LONDON = zonedClock("Europe/London");
const NEW_YORK = zonedClock("America/New_York");

/** 2026-11-12 is a Thursday. */
const TODAY: LocalDate = "2026-11-12";

function days(statuses: Record<LocalDate, DayStatus>): HabitDay[] {
  return Object.entries(statuses)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([localDate, status]) => ({ localDate, status, fullMet: false }));
}

/** `count` done days ending `endOffset` days from TODAY. */
function streak(count: number, endOffset = -1, status: DayStatus = "done"): Record<LocalDate, DayStatus> {
  const result: Record<LocalDate, DayStatus> = {};
  for (let i = 0; i < count; i += 1) result[addDays(TODAY, endOffset - i)] = status;
  return result;
}

/**
 * A run of 10 past the first week with no grace day left: 5 done days, two grace days, then 3 done
 * days to yesterday. Tonight the streak itself is at stake (D-33).
 */
function atStake(): Record<LocalDate, DayStatus> {
  return { ...streak(5, -6), [addDays(TODAY, -5)]: "grace", [addDays(TODAY, -4)]: "grace", ...streak(3) };
}

/** A 1-day streak long after the first week: 10 done days a month ago, then yesterday. */
function oneDayAfterFirstWeek(endOffset = -1): Record<LocalDate, DayStatus> {
  return { ...streak(10, -30), ...streak(1, endOffset) };
}

function prefsWith(overrides: Omit<Partial<ReminderPrefs>, "types"> & { types?: Partial<ReminderPrefs["types"]> } = {}): ReminderPrefs {
  return {
    ...DEFAULT_REMINDER_PREFS,
    ...overrides,
    types: { ...DEFAULT_REMINDER_PREFS.types, ...(overrides.types ?? {}) },
  };
}

function input(overrides: Partial<PlannerInput> = {}): PlannerInput {
  const clock = overrides.clock ?? RIYADH;
  return {
    now: clock.at(TODAY, 3 * 60),
    clock,
    prefs: DEFAULT_REMINDER_PREFS,
    prayers: () => null,
    isRamadan: () => false,
    isRamadanStart: () => false,
    habit: { days: days(streak(5)), pause: null },
    minimum: { pages: 1, minutes: 5 },
    weekStart: 1,
    backoff: 0,
    delivered: [],
    remindLater: null,
    facts: () => ({}),
    random: () => 0,
    ...overrides,
  };
}

function summary(result: ReturnType<typeof planNotifications>, clock: DayClock = RIYADH) {
  return result.slots.map((slot) => `${slot.localDate} ${String(Math.floor(clock.minutesOf(slot.at) / 60)).padStart(2, "0")}:${String(clock.minutesOf(slot.at) % 60).padStart(2, "0")} ${slot.type}`);
}

function prayerTimes(clock: DayClock, minutes: Record<"fajr" | "sunrise" | "dhuhr" | "asr" | "maghrib" | "isha", number>) {
  return (date: LocalDate): DayPrayerTimes => ({
    fajr: clock.at(date, minutes.fajr),
    sunrise: clock.at(date, minutes.sunrise),
    dhuhr: clock.at(date, minutes.dhuhr),
    asr: clock.at(date, minutes.asr),
    maghrib: clock.at(date, minutes.maghrib),
    isha: clock.at(date, minutes.isha),
  });
}

const WINTER = { fajr: 4 * 60 + 50, sunrise: 6 * 60 + 10, dhuhr: 11 * 60 + 45, asr: 14 * 60 + 50, maghrib: 17 * 60, isha: 18 * 60 + 30 };

describe("planNotifications", () => {
  it("plans the wird reminder after Fajr and the evening at-risk reminder on an open day", () => {
    const result = planNotifications(input());
    expect(summary(result).slice(0, 2)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`]);
  });

  it("follows a missed day with the make-up reminder, then keeps the streak through a grace day", () => {
    const result = planNotifications(input());
    const tomorrow = addDays(TODAY, 1);
    expect(summary(result).filter((line) => line.startsWith(tomorrow))).toEqual([
      `${tomorrow} 05:20 makeup_window`,
      `${tomorrow} 21:00 streak_at_risk`,
    ]);
  });

  it("sends no make-up or wird reminder on a rest day that follows a missed day (D-28, 3.3)", () => {
    // Rest Fridays from long ago. Thursday (TODAY) is missed, so Friday morning shows yesterday's
    // make-up, and no rest row goes in after a miss, but Friday is still a rest day.
    const rest = { weekdays: [5 as const], from: "2026-01-01", previous: null };
    const friday = addDays(TODAY, 1);
    const result = planNotifications(input({ habit: { days: days(streak(5)), pause: null, rest } }));
    expect(result.slots.filter((slot) => slot.localDate === friday && WIRD_TYPES.has(slot.type))).toEqual([]);
    // The same history with Friday excused gets none either, and without rest days Friday gets the make-up.
    const excused = planNotifications(input({ habit: { days: days({ ...streak(5), [friday]: "excused" }), pause: null } }));
    expect(excused.slots.filter((slot) => slot.localDate === friday && WIRD_TYPES.has(slot.type))).toEqual([]);
    expect(summary(planNotifications(input()))).toContain(`${friday} 05:20 makeup_window`);
  });

  it("sends nothing about the wird on a day already done, excused or paused (NOT-05)", () => {
    for (const status of ["done", "excused", "paused"] as const) {
      const habit = { days: days({ ...streak(5), [TODAY]: status }), pause: null };
      const result = planNotifications(input({ habit }));
      expect(result.slots.filter((slot) => slot.localDate === TODAY && WIRD_TYPES.has(slot.type))).toEqual([]);
    }
  });

  it("puts the make-up reminder 90 minutes before the cutoff when the anchor is later", () => {
    const prefs = prefsWith({ anchor: { kind: "clock", minutes: 20 * 60 } });
    const habit = { days: days(streak(5, -2)), pause: null };
    const result = planNotifications(input({ prefs, habit }));
    expect(summary(result)[0]).toBe(`${TODAY} 11:00 makeup_window`);
  });

  it("uses prayer times for the anchor, Dhuhr cutoff and at-risk time", () => {
    const prayers = prayerTimes(RIYADH, { ...WINTER, isha: 21 * 60 + 30 });
    const habit = { days: days(streak(5, -2)), pause: null };
    const result = planNotifications(input({ prayers, habit }));
    const lines = summary(result).filter((line) => line.startsWith(TODAY));
    // V is Isha + 20 min, but never later than R_day − 2 h: 21:00 for the default 23:00 (2.3).
    expect(lines).toEqual([`${TODAY} 05:10 makeup_window`, `${TODAY} 21:00 streak_at_risk`]);
    expect(result.slots[0].vars.cutoff).toBe("dhuhr");
  });

  it("sends the at-risk reminder after Isha, before quiet hours start an hour after Isha (NOT-08)", () => {
    const prayers = prayerTimes(RIYADH, WINTER);
    const result = planNotifications(input({ prayers }));
    expect(summary(result)).toContain(`${TODAY} 18:50 streak_at_risk`);
    expect(summary(result)).not.toContain(`${TODAY} 21:00 streak_at_risk`);

    // Isha is 18:30, so 20:00 is in quiet hours with prayer times, but the user chose that time for
    // the wird reminder, so it is sent either way.
    const evening = prefsWith({ anchor: { kind: "clock", minutes: 20 * 60 } });
    expect(summary(planNotifications(input({ prefs: evening, prayers })))).toContain(`${TODAY} 20:00 wird_reminder`);
    expect(summary(planNotifications(input({ prefs: evening })))).toContain(`${TODAY} 20:00 wird_reminder`);
  });

  it("ends quiet hours 30 minutes before Fajr, and uses 05:00 only without prayer times (NOT-08)", () => {
    const prayers = prayerTimes(RIYADH, WINTER);
    // Fajr is 04:50, so quiet hours end at 04:20 with prayer times and at 05:00 without them. The
    // at-risk reminder is not chosen by the user, so it follows the window.
    const times = (prayersFor: typeof prayers | (() => null)) =>
      buildDayTimes({ clock: RIYADH, prayers: prayersFor, anchor: DEFAULT_REMINDER_PREFS.anchor, ramadanAnchor: null, isRamadan: () => false }, TODAY);
    expect(isQuietAt(times(prayers), RIYADH.at(TODAY, 4 * 60 + 30))).toBe(false);
    expect(isQuietAt(times(() => null), RIYADH.at(TODAY, 4 * 60 + 30))).toBe(true);
    // The wird reminder at a chosen 04:30 is sent in both cases.
    const early = prefsWith({ anchor: { kind: "clock", minutes: 4 * 60 + 30 } });
    const now = RIYADH.at(TODAY, 0);
    expect(summary(planNotifications(input({ prefs: early, prayers, now })))).toContain(`${TODAY} 04:30 wird_reminder`);
    expect(summary(planNotifications(input({ prefs: early, now })))).toContain(`${TODAY} 04:30 wird_reminder`);
  });

  it("builds the quiet window from prayer times, with clock fallbacks only without them", () => {
    const times = buildDayTimes(
      { clock: RIYADH, prayers: prayerTimes(RIYADH, WINTER), anchor: DEFAULT_REMINDER_PREFS.anchor, ramadanAnchor: null, isRamadan: () => false },
      TODAY,
    );
    expect([times.quietEndsAt, times.atRiskAt, times.quietStartsAt].map((at) => RIYADH.minutesOf(at))).toEqual([
      4 * 60 + 20,
      18 * 60 + 50,
      19 * 60 + 30,
    ]);
    const fallback = buildDayTimes(
      { clock: RIYADH, prayers: () => null, anchor: DEFAULT_REMINDER_PREFS.anchor, ramadanAnchor: null, isRamadan: () => false },
      TODAY,
    );
    expect([fallback.quietEndsAt, fallback.atRiskAt, fallback.quietStartsAt].map((at) => RIYADH.minutesOf(at))).toEqual([
      5 * 60,
      21 * 60,
      23 * 60,
    ]);
  });

  it("does not send the evening reminder for a 1-day streak after the first week", () => {
    const habit = { days: days(oneDayAfterFirstWeek()), pause: null };
    const result = planNotifications(input({ habit }));
    expect(result.slots.filter((slot) => slot.localDate === TODAY).map((slot) => slot.type)).toEqual(["wird_reminder"]);
  });

  it("sends the first-week evening at V on lifetime day 2, with its day in the title (2.3, D-15)", () => {
    const habit = { days: days(streak(1)), pause: null };
    const result = planNotifications(input({ habit }));
    const evening = result.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")!;
    expect(summary({ ...result, slots: [evening] })).toEqual([`${TODAY} 21:00 streak_at_risk`]);
    expect(templateById(evening.templateId)?.family).toBe("firstWeekEvening");
    expect(evening.vars.dayOrd).toBe(2);
    expect(renderNotification(evening, "en", () => null).title).toBe("Day 2 of 7");
    expect(renderNotification(evening, "ar", () => null).title).toBe("اليوم الثاني من سبعة");
  });

  it("adds the opt-in bedtime reminder at L when the streak itself is at stake, the third of the day (2.3, 3.5)", () => {
    const prefs = prefsWith({ types: { late_reminder: true } });
    const habit = { days: days(atStake()), pause: null };
    const base = input({ prefs, habit });
    expect(projectHabit(base, TODAY, RIYADH.at(TODAY, 22 * 60 + 30)).snapshot.graceHeld).toBe(0);
    const result = planNotifications(base);
    expect(summary(result).filter((line) => line.startsWith(TODAY))).toEqual([
      `${TODAY} 05:20 wird_reminder`,
      `${TODAY} 21:00 streak_at_risk`,
      `${TODAY} 22:30 late_reminder`,
    ]);
    // L follows the sleep time: R at 00:30 is after midnight, so R_day is midnight and L 23:30.
    const lateSleeper = planNotifications({ ...base, sleepMinutes: 30 });
    expect(summary(lateSleeper)).toContain(`${TODAY} 23:30 late_reminder`);
    // A stake line names the streak in the title; the evening is the streak evening.
    const bedtime = result.slots.find((slot) => slot.type === "late_reminder" && slot.localDate === TODAY)!;
    // A run of 7 or more goes on hold if tonight and tomorrow's make-up pass (2.4 afterDeadline).
    expect(bedtime.vars).toEqual(expect.objectContaining({ lossWords: 1, hold: 1 }));
    const evening = result.slots.find((slot) => slot.type === "streak_at_risk" && slot.localDate === TODAY)!;
    expect(templateById(evening.templateId)?.family).toBe("streakEvening");
    expect(renderNotification(evening, "en", () => null).title).toBe("Your 10-day streak");
  });

  it("sends no bedtime reminder and no streak stake when a held grace day covers tonight (D-33)", () => {
    const prefs = prefsWith({ types: { late_reminder: true } });
    // Ten done days to yesterday hold two grace days.
    const habit = { days: days(streak(10)), pause: null };
    const result = planNotifications(input({ prefs, habit }));
    expect(projectHabit(input({ habit }), TODAY, RIYADH.at(TODAY, 21 * 60)).snapshot.graceHeld).toBeGreaterThan(0);
    // Today and tomorrow a held grace day still covers the night. Later dates are forecasts in which
    // today and tomorrow went unrecited, so they may be at stake; any session replans them.
    const covered = (slot: { localDate: LocalDate }) => slot.localDate <= addDays(TODAY, 1);
    expect(result.slots.filter((slot) => slot.type === "late_reminder" && covered(slot))).toEqual([]);
    for (const slot of result.slots.filter((item) => item.type === "streak_at_risk" && covered(item))) {
      expect(templateById(slot.templateId)?.family).not.toBe("streakEvening");
      for (const language of ["en", "ar"] as const) {
        expect(renderNotification(slot, language, () => null).body).not.toMatch(/starts over|goes on hold|تبدأ من جديد|تُعلَّق/);
      }
    }
  });

  it("sends the bedtime reminder at most twice in any 7 days (3.5)", () => {
    const prefs = prefsWith({ types: { late_reminder: true } });
    const habit = { days: days(atStake()), pause: null };
    const bedtimes = [3, 5].map((ago) => ({
      type: "late_reminder",
      templateId: "notifTLateP1",
      localDate: addDays(TODAY, -ago),
      at: RIYADH.at(addDays(TODAY, -ago), 22 * 60 + 30),
    }));
    const result = planNotifications(input({ prefs, habit, delivered: bedtimes }));
    expect(result.slots.filter((slot) => slot.type === "late_reminder" && slot.localDate === TODAY)).toEqual([]);
    // Seven days after the first of them, one more may come.
    const older = bedtimes.map((item, index) => (index === 1 ? { ...item, localDate: addDays(TODAY, -7) } : item));
    expect(planNotifications(input({ prefs, habit, delivered: older })).slots.some((slot) => slot.type === "late_reminder" && slot.localDate === TODAY)).toBe(true);
  });

  it("plans no new bedtime reminder within 15 minutes of L, only keeps one already set", () => {
    const prefs = prefsWith({ types: { late_reminder: true } });
    const habit = { days: days(atStake()), pause: null };
    const result = planNotifications(input({ prefs, habit, now: RIYADH.at(TODAY, 22 * 60 + 20) }));
    expect(result.slots.filter((slot) => slot.localDate === TODAY)).toEqual([
      expect.objectContaining({ type: "late_reminder", existingOnly: true }),
    ]);
    // Earlier in the evening it is an ordinary slot.
    const evening = planNotifications(input({ prefs, habit, now: RIYADH.at(TODAY, 21 * 60 + 30) }));
    expect(evening.slots.find((slot) => slot.type === "late_reminder" && slot.localDate === TODAY)?.existingOnly).toBeUndefined();
  });

  it("keeps no bedtime reminder once today's wird is done", () => {
    const prefs = prefsWith({ types: { late_reminder: true } });
    const habit = { days: days({ ...atStake(), [TODAY]: "done" }), pause: null };
    const result = planNotifications(input({ prefs, habit, now: RIYADH.at(TODAY, 22 * 60 + 20) }));
    expect(result.slots.some((slot) => slot.type === "late_reminder" && slot.localDate === TODAY)).toBe(false);
  });

  it("never sends a child the bedtime reminder or a stake evening (2.1, 2.9.5)", () => {
    const prefs = prefsWith({ types: { late_reminder: true } });
    const habit = { days: days(atStake()), pause: null };
    const result = planNotifications(input({ prefs, habit, profile: "child", sleepMinutes: 20 * 60 + 30 }));
    expect(result.slots.filter((slot) => slot.type === "late_reminder")).toEqual([]);
    const evening = result.slots.find((slot) => slot.type === "streak_at_risk" && slot.localDate === TODAY)!;
    expect(templateById(evening.templateId)?.family).toBe("calm");
    // R at 20:30 puts V at 18:30 at the latest.
    expect(summary({ ...result, slots: [evening] })).toEqual([`${TODAY} 18:30 streak_at_risk`]);
  });

  it("keeps Friday al-Kahf beside the two wird reminders, counting those that already fired (3.5, D8)", () => {
    const prefs = prefsWith({ types: { friday_kahf: true } });
    const friday = addDays(TODAY, 1);
    const now = RIYADH.at(friday, 8 * 60);
    const habit = { days: days(streak(6, 0)), pause: null };
    const delivered = [
      { type: "makeup_window", templateId: "makeup_window.1", localDate: friday, at: RIYADH.at(friday, 5 * 60 + 20) },
    ];
    const result = planNotifications(input({ prefs, now, habit, delivered }));
    const fridaySlots = result.slots.filter((slot) => slot.localDate === friday).map((slot) => slot.type);
    expect(fridaySlots).toEqual(["friday_kahf", "streak_at_risk"]);
    // A second wird-type reminder already fired: the evening has no place left, al-Kahf still does.
    const twice = [...delivered, { type: "comeback", templateId: "notifTBackSP1", localDate: friday, at: RIYADH.at(friday, 6 * 60) }];
    const full = planNotifications(input({ prefs, now, habit, delivered: twice }));
    expect(full.slots.filter((slot) => slot.localDate === friday).map((slot) => slot.type)).toEqual(["friday_kahf"]);
    expect(full.skipped).toContainEqual(expect.objectContaining({ type: "streak_at_risk", localDate: friday, reason: "cap" }));
  });

  it("drops the morning cue on a Friday that would reach 4, and al-Kahf carries its step (3.5)", () => {
    const prefs = prefsWith({ types: { friday_kahf: true, late_reminder: true } });
    const friday = addDays(TODAY, 1);
    const habit = { days: days({ ...atStake(), [TODAY]: "done" }), pause: null };
    const base = input({ prefs, habit, now: RIYADH.at(friday, 3 * 60) });
    expect(projectHabit(base, friday, RIYADH.at(friday, 22 * 60 + 30)).snapshot.graceHeld).toBe(0);
    const result = planNotifications(base);
    expect(summary(result).filter((line) => line.startsWith(friday))).toEqual([
      `${friday} 09:00 friday_kahf`,
      `${friday} 21:00 streak_at_risk`,
      `${friday} 22:30 late_reminder`,
    ]);
    const kahf = result.slots.find((slot) => slot.type === "friday_kahf")!;
    expect(kahf.templateId).toBe("notifTKahfMerged");
    expect(kahf.route).toBe("kahf");
    expect(renderNotification(kahf, "en", () => null).body).toBe("Surah al-Kahf, then today's wird: 1 page.");
    expect(result.skipped).toContainEqual(expect.objectContaining({ type: "wird_reminder", localDate: friday, reason: "cap" }));
  });

  it("merges al-Kahf with a morning wird reminder within 2 hours, at the chosen time (3.4)", () => {
    const prefs = prefsWith({ types: { friday_kahf: true }, anchor: { kind: "clock", minutes: 8 * 60 } });
    const friday = addDays(TODAY, 1);
    const habit = { days: days(streak(6, 0)), pause: null };
    const result = planNotifications(input({ prefs, habit, now: RIYADH.at(friday, 3 * 60) }));
    const morning = summary(result).filter((line) => line.startsWith(friday));
    expect(morning).toEqual([`${friday} 08:00 friday_kahf`, `${friday} 21:00 streak_at_risk`]);
    expect(result.slots.find((slot) => slot.type === "friday_kahf")?.templateId).toBe("notifTKahfMerged");
  });

  it("counts follow-ups toward the daily cap, and lets one displace a later reminder (NOT-07)", () => {
    const now = RIYADH.at(TODAY, 5 * 60 + 30);
    const wird = { type: "wird_reminder", templateId: "wird_reminder.1", localDate: TODAY, at: RIYADH.at(TODAY, 5 * 60 + 20) };
    const base = input({ now, delivered: [wird] });
    const fingerprint = streakFingerprint(projectHabit(base, TODAY, now).snapshot);
    const remindLater = { at: RIYADH.at(TODAY, 6 * 60 + 30).toISOString(), local_date: TODAY, fingerprint };

    // One reminder fired: the follow-up takes the second place and the evening reminder gives way.
    const displaced = planNotifications({ ...base, remindLater });
    expect(summary(displaced).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 06:30 remind_later`]);
    expect(displaced.skipped).toContainEqual(expect.objectContaining({ type: "streak_at_risk", localDate: TODAY, reason: "cap" }));

    // Two fired, one of them a follow-up: no more follow-ups, and the bedtime reminder is the third.
    const later = RIYADH.at(TODAY, 10 * 60);
    const fired = [wird, { type: "remind_later", templateId: "remind_later.1", localDate: TODAY, at: RIYADH.at(TODAY, 6 * 60 + 30) }];
    const stake = { days: days(atStake()), pause: null };
    const stakeBase = input({ now: later, habit: stake });
    const capped = planNotifications({
      ...stakeBase,
      prefs: prefsWith({ types: { late_reminder: true } }),
      delivered: fired,
      remindLater: {
        at: RIYADH.at(TODAY, 11 * 60).toISOString(),
        local_date: TODAY,
        fingerprint: streakFingerprint(projectHabit(stakeBase, TODAY, later).snapshot),
      },
    });
    expect(summary(capped).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 22:30 late_reminder`]);
    expect(capped.skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "cap" }));
  });

  it("does not send a reminder type twice on one date when its time moves after it fired", () => {
    const now = RIYADH.at(TODAY, 7 * 60);
    const delivered = [{ type: "wird_reminder", templateId: "wird_reminder.1", localDate: TODAY, at: RIYADH.at(TODAY, 5 * 60 + 20) }];
    const prefs = prefsWith({ anchor: { kind: "clock", minutes: 8 * 60 } });
    const result = planNotifications(input({ now, prefs, delivered }));
    expect(summary(result).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 21:00 streak_at_risk`]);
    expect(result.skipped).toContainEqual(expect.objectContaining({ type: "wird_reminder", localDate: TODAY, reason: "sent" }));
  });

  it("sends Friday al-Kahf when opted in, even after the wird is done", () => {
    const prefs = prefsWith({ types: { friday_kahf: true } });
    const friday = addDays(TODAY, 1);
    const habit = { days: days({ ...streak(5, 0), [friday]: "done" }), pause: null };
    const result = planNotifications(input({ prefs, habit, now: RIYADH.at(friday, 6 * 60) }));
    expect(summary(result).filter((line) => line.startsWith(friday))).toEqual([`${friday} 09:00 friday_kahf`]);
    expect(result.slots[0].route).toBe("kahf");
  });

  it("stops everything when the master switch is off, and one type off leaves the others", () => {
    expect(planNotifications(input({ prefs: prefsWith({ enabled: false }) })).slots).toEqual([]);
    const result = planNotifications(input({ prefs: prefsWith({ types: { streak_at_risk: false } }) }));
    expect(result.slots.some((slot) => slot.type === "streak_at_risk")).toBe(false);
    expect(result.slots.some((slot) => slot.type === "wird_reminder")).toBe(true);
  });

  it("sends a reminder at the time the user chose even inside quiet hours", () => {
    const prefs = prefsWith({ anchor: { kind: "clock", minutes: 4 * 60 } });
    const result = planNotifications(input({ prefs, now: RIYADH.at(TODAY, 60) }));
    expect(summary(result)).toContain(`${TODAY} 04:00 wird_reminder`);
  });

  it("lets a Ramadan anchor the user chose fall before Suhoor (NOT-10)", () => {
    const prefs = prefsWith({ ramadanAnchor: "before_suhoor" });
    const prayers = prayerTimes(RIYADH, WINTER);
    const result = planNotifications(input({ prefs, prayers, isRamadan: () => true, now: RIYADH.at(TODAY, 60) }));
    expect(summary(result)[0]).toBe(`${TODAY} 03:50 wird_reminder`);
  });

  it("backs off to every other day after 7 ignored and weekly after 14 (NOT-09)", () => {
    expect([0, 6, 7, 13, 14, 40].map(backoffLevel)).toEqual([0, 0, 1, 1, 2, 2]);
    const habit = { days: [], pause: null };
    const everyOther = planNotifications(input({ habit, backoff: 1, horizonDays: 7 })).slots.map((slot) => slot.localDate);
    expect(new Set(everyOther).size).toBeLessThanOrEqual(4);
    const weekly = planNotifications(input({ habit, backoff: 2, weekStart: 1, horizonDays: 7 })).slots;
    expect(weekly.map((slot) => RIYADH.weekdayOf(slot.localDate))).toEqual([1]);
  });

  it("projects the ignored tally through the batch: the seventh unanswered reminder starts back-off (NOT-09)", () => {
    // Six ignored since the latest session; a fresh week of daily reminders with no session.
    const plain = planNotifications(input({ backoff: backoffLevel(6), horizonDays: 7 })).slots.map((slot) => slot.localDate);
    const projected = planNotifications(input({ backoff: backoffLevel(6), ignoredCount: 6, horizonDays: 7 })).slots.map(
      (slot) => slot.localDate,
    );
    // Without the projection every day keeps its reminders; with it, today's first reminder is the
    // seventh, and from then on only every other day keeps one.
    expect(new Set(plain).size).toBe(7);
    expect(projected[0]).toBe(TODAY);
    expect(new Set(projected).size).toBeLessThan(7);
    expect(new Set(projected).size).toBeGreaterThanOrEqual(3);
    // A session resets the tally (the next plan starts from 0): every day comes back.
    expect(new Set(planNotifications(input({ backoff: 0, ignoredCount: 0, horizonDays: 2 })).slots.map((slot) => slot.localDate)).size).toBe(2);
  });

  it("counts only reminders the daily cap keeps toward back-off (NOT-07, NOT-09)", () => {
    // Today is a day every-other-day back-off keeps and tomorrow one it skips, so a miscount shows.
    const today = addDays(TODAY, 1);
    const tomorrow = addDays(today, 1);
    // Five ignored; a comeback note already took one of today's two wird places.
    const delivered = [{ type: "comeback" as const, templateId: "notifTBackSP1", localDate: today, at: RIYADH.at(today, 2 * 60) }];
    const result = planNotifications(
      input({ now: RIYADH.at(today, 3 * 60), habit: { days: days(streak(5, 0)), pause: null }, backoff: backoffLevel(5), ignoredCount: 5, delivered }),
    );
    const counted = (slot: { type: string }) => slot.type === "wird_reminder" || slot.type === "streak_at_risk";
    // Today keeps one counted reminder; the other is capped, never sent, and so never ignored.
    expect(result.slots.filter((slot) => slot.localDate === today && counted(slot))).toHaveLength(1);
    expect(result.skipped.some((slot) => slot.localDate === today && slot.reason === "cap")).toBe(true);
    // So tomorrow's first reminder is the seventh sent, and tomorrow is not backed off before it.
    const first = result.slots.filter((slot) => slot.localDate === tomorrow).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
    expect(first).toBeDefined();
    expect(result.skipped.filter((slot) => slot.localDate === tomorrow && slot.reason === "backoff" && slot.at < first.at)).toEqual([]);
  });

  it("sends the earn-back note once, on window day 1 after the cutoff, then the earn-back day lines (3.2, D2)", () => {
    // Excused days count toward the streak but earn no grace, so the break is not covered. Yesterday
    // was missed, so today is window day 1: the make-up comes at the anchor and the note after C.
    const habit = { days: days(streak(10, -2, "excused")), pause: null };
    const result = planNotifications(input({ habit }));
    expect(summary(result).filter((line) => line.startsWith(TODAY))).toEqual([
      `${TODAY} 05:20 makeup_window`,
      `${TODAY} 13:00 earnback_open`,
    ]);
    const note = result.slots.find((slot) => slot.type === "earnback_open")!;
    // Three days are left, so the path offers both ways back (8.2.9).
    expect(note.vars.path).toBe("path.either3");

    // Day 2, the note already sent: the morning reminder carries the path that is still open.
    const tomorrow = addDays(TODAY, 1);
    const delivered = [{ type: "earnback_open", templateId: "notifTEarnP2", localDate: TODAY, at: RIYADH.at(TODAY, 13 * 60) }];
    const later = planNotifications(input({ habit, now: RIYADH.at(tomorrow, 3 * 60), delivered }));
    expect(later.slots.some((slot) => slot.type === "earnback_open")).toBe(false);
    const day2 = later.slots.find((slot) => slot.localDate === tomorrow && slot.type === "wird_reminder")!;
    expect(templateById(day2.templateId)?.family).toBe("earnBackDay");
    expect(day2.vars).toEqual(expect.objectContaining({ dayOrd: 2, path: "path.full2" }));
    expect(renderNotification(day2, "en", () => null).body).toBe("On the way back: The full wird today and tomorrow.");
  });

  it("sends the earn-back note at the anchor on window day 1 when the anchor is after the cutoff", () => {
    const habit = { days: days(streak(10, -2, "excused")), pause: null };
    const prefs = prefsWith({ anchor: { kind: "clock", minutes: 17 * 60 } });
    const result = planNotifications(input({ habit, prefs }));
    expect(summary(result).filter((line) => line.startsWith(TODAY))).toEqual([
      `${TODAY} 11:00 makeup_window`,
      `${TODAY} 17:00 earnback_open`,
    ]);
  });

  it("sends no make-up reminder on an excused day, though yesterday can still be made up", () => {
    const habit = { days: days({ ...streak(6, -2), [TODAY]: "excused" }), pause: null };
    const types = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: true };
    const result = planNotifications(input({ habit, prefs: prefsWith({ types }), now: RIYADH.at(TODAY, 0) }));
    expect(result.slots.filter((slot) => slot.localDate === TODAY && slot.type === "makeup_window")).toEqual([]);
  });

  it("reminds about yesterday's open make-up on a day another device already recorded as done (STR-07)", () => {
    // Another device with an earlier cutoff settled yesterday as grace and recorded today's wird; this
    // device's window for yesterday is still open.
    const habit = { days: days({ ...streak(6, -2), [addDays(TODAY, -1)]: "grace", [TODAY]: "done" }), pause: null };
    const types = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: true };
    const result = planNotifications(input({ habit, prefs: prefsWith({ types }), now: RIYADH.at(TODAY, 0) }));
    expect(result.slots.filter((slot) => slot.localDate === TODAY && WIRD_TYPES.has(slot.type)).map((slot) => slot.type)).toEqual([
      "makeup_window",
    ]);
  });

  it("lets a late make-up alarm go once the cutoff has passed, so the OS does not ring it after", () => {
    const habit = { days: days({ ...streak(6, -2), [addDays(TODAY, -1)]: "grace", [TODAY]: "done" }), pause: null };
    const types = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: true };
    const makeUpSlots = (minutes: number) => {
      const result = planNotifications(input({ habit, prefs: prefsWith({ types }), now: RIYADH.at(TODAY, minutes) }));
      return {
        planned: result.slots.filter((slot) => slot.localDate === TODAY && slot.type === "makeup_window").length,
        keptAsPast: result.skipped.filter((slot) => slot.localDate === TODAY && slot.type === "makeup_window" && slot.reason === "past").length,
      };
    };
    // At 11:30 the 11:00 reminder has passed but yesterday can still be made up: a late alarm stays.
    expect(makeUpSlots(11 * 60 + 30)).toEqual({ planned: 0, keptAsPast: 1 });
    // At 13:00 the 12:30 cutoff has passed: nothing keeps it.
    expect(makeUpSlots(13 * 60)).toEqual({ planned: 0, keptAsPast: 0 });
  });

  it("sends no earn-back reminder on a day whose wird is already done", () => {
    // The earn-back headline leads on Home even when today is done; the planner must still see today as covered.
    const habit = { days: days({ ...streak(10, -3, "excused"), [TODAY]: "done" }), pause: null };
    const result = planNotifications(input({ habit, now: RIYADH.at(TODAY, 0) }));
    expect(result.slots.filter((slot) => slot.localDate === TODAY && WIRD_TYPES.has(slot.type))).toEqual([]);
  });

  it("names the grace days left in a grace note only while one is left (GR1-03)", () => {
    const habit = { days: days(streak(8, -2)), pause: null };
    const types = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: false, wird_reminder: false };
    // Every grace line is tried by its random pick; none may say "Grace days left: 0".
    for (let pick = 0; pick < 12; pick += 1) {
      const result = planNotifications(input({ habit, prefs: prefsWith({ types }), now: RIYADH.at(TODAY, 0), random: () => pick / 12 }));
      const grace = result.slots.find((slot) => slot.type === "grace_used");
      expect(grace?.vars.g).toBeUndefined();
      for (const language of ["en", "ar"] as const) {
        expect(renderNotification(grace!, language, () => null).body).not.toMatch(/Grace days left|أيام السماح المتبقية/);
      }
    }
  });

  it("notes a grace day the day it settles, after the cutoff, never two days late (8.2.7, D12)", () => {
    // Yesterday was missed with a grace day held. With no morning reminder, the grace note comes half
    // an hour after today's cutoff, when the grace day has covered yesterday, and opens the step.
    const habit = { days: days(streak(8, -2)), pause: null };
    const types = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: false, wird_reminder: false };
    const result = planNotifications(input({ habit, prefs: prefsWith({ types }), now: RIYADH.at(TODAY, 0) }));
    const grace = result.slots.filter((slot) => slot.type === "grace_used");
    expect(grace.map((slot) => slot.localDate)).toEqual([TODAY]);
    expect(grace[0].at.getTime()).toBeGreaterThan(RIYADH.at(TODAY, 12 * 60).getTime());
    expect(grace[0].route).toBe("wird");
    expect(grace[0].vars.graceYesterday).toBe(1);
    // The next morning is an ordinary wird reminder, not a stale grace note.
    expect(summary(result).filter((line) => line.startsWith(addDays(TODAY, 1)) && line.endsWith("grace_used"))).toEqual(
      [],
    );
    // With the morning wird reminder on, the evening cue keeps its place under the wird cap of 2.
    const capped = planNotifications(
      input({ habit, prefs: prefsWith({ types: { ...types, wird_reminder: true } }), now: RIYADH.at(TODAY, 0) }),
    );
    expect(summary(capped).filter((line) => line.startsWith(TODAY))).toEqual([
      `${TODAY} 05:20 wird_reminder`,
      `${TODAY} 21:00 streak_at_risk`,
    ]);
    expect(capped.skipped).toContainEqual(expect.objectContaining({ type: "grace_used", localDate: TODAY, reason: "cap" }));
    // With the make-up reminder on, its grace lines carried the news that morning: no second note.
    const folded = planNotifications(input({ habit, now: RIYADH.at(TODAY, 0) }));
    expect(folded.slots.filter((slot) => slot.type === "grace_used")).toEqual([]);
    const makeUp = folded.slots.find((slot) => slot.type === "makeup_window" && slot.localDate === TODAY);
    expect(makeUp?.vars.graceCovers).toBe(1);
  });

  it("keeps one grace note per grace day whatever the time of the plan (8.2.7, REMIND-04)", () => {
    // Yesterday was missed with a grace day held; the evening cue is off, so the wird cap hides nothing.
    const habit = { days: days(streak(8, -2)), pause: null };
    const prefs = prefsWith({ types: { streak_at_risk: false } });
    const morning = planNotifications(input({ habit, prefs, now: RIYADH.at(TODAY, 3 * 60) }));
    expect(summary(morning).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 05:20 makeup_window`]);
    const makeUp = morning.slots.find((slot) => slot.type === "makeup_window")!;
    // A replan after the cutoff, with that make-up reminder shown, sends no second note.
    const delivered = [{ type: makeUp.type, templateId: makeUp.templateId, localDate: TODAY, at: makeUp.at }];
    const replan = planNotifications(input({ habit, prefs, delivered, now: RIYADH.at(TODAY, 12 * 60 + 40) }));
    expect(replan.slots.filter((slot) => slot.type === "grace_used")).toEqual([]);
    // With no make-up reminder shown, the replan still sends the grace note.
    const unseen = planNotifications(input({ habit, prefs, now: RIYADH.at(TODAY, 12 * 60 + 40) }));
    expect(summary(unseen).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 13:00 grace_used`]);
    // When back-off drops the make-up reminder, the grace note carries the news instead.
    const backedOff = planNotifications(input({ habit, prefs, backoff: 2, now: RIYADH.at(TODAY, 3 * 60) }));
    expect(summary(backedOff).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 13:00 grace_used`]);
    expect(backedOff.skipped).toContainEqual(
      expect.objectContaining({ type: "makeup_window", localDate: TODAY, reason: "backoff" }),
    );
  });

  it("sends no grace note after the day it settled, and the ordinary morning reminder instead", () => {
    // Yesterday was covered by grace at 12:30 today, and today's wird is done.
    const habit = { days: days({ ...streak(6, -2), [addDays(TODAY, -1)]: "grace", [TODAY]: "done" }), pause: null };
    const tomorrow = addDays(TODAY, 1);
    for (const showStreak of [true, false]) {
      const plan = planNotifications(input({ habit, showStreak, showZayt: false, now: RIYADH.at(TODAY, 20 * 60) }));
      expect(plan.slots.filter((slot) => slot.type === "grace_used")).toEqual([]);
      expect(summary(plan)).toContain(`${tomorrow} 05:20 wird_reminder`);
      expect(plan.skipped.filter((slot) => slot.reason === "no_template")).toEqual([]);
    }
  });

  it("sends the morning reminder at the time the user chose, even before W after a late night (WP-15 review)", () => {
    // R at 01:30, so W is 06:30, after the 06:00 anchor. Show Zayt off, no prayer times, a 12-day streak.
    const prefs = prefsWith({ anchor: { kind: "clock", minutes: 6 * 60 } });
    const base = { prefs, sleepMinutes: 90, showZayt: false, now: RIYADH.at(TODAY, 3 * 60) };
    const wird = planNotifications(input({ ...base, habit: { days: days(streak(12)), pause: null } }));
    expect(summary(wird)[0]).toBe(`${TODAY} 06:00 wird_reminder`);
    // The user chose 06:00, so the whole morning family, not only its `*` line, may say "today".
    expect(wird.slots[0].vars.awake).toBe(1);
    expect(wird.skipped.filter((slot) => slot.reason === "no_template")).toEqual([]);
    // A new user with no plan gets the start family at the same hour.
    const start = planNotifications(input({ ...base, habit: { days: [], pause: null } }));
    expect(summary(start)[0]).toBe(`${TODAY} 06:00 wird_reminder`);
    expect(start.skipped.filter((slot) => slot.reason === "no_template")).toEqual([]);
  });

  it("keeps the chosen evening anchor and drops the evening cue within 3 hours of it, either side (3.4)", () => {
    for (const minutes of [19 * 60, 20 * 60, 22 * 60, 23 * 60 + 30]) {
      const prefs = prefsWith({ anchor: { kind: "clock", minutes } });
      const result = planNotifications(input({ prefs, habit: { days: days(streak(10)), pause: null } }));
      const today = result.slots.filter((slot) => slot.localDate === TODAY).map((slot) => slot.type);
      expect({ minutes, today }).toEqual({ minutes, today: ["wird_reminder"] });
    }
    // The dropped evening is recorded.
    const anchored = planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 19 * 60 } }), habit: { days: days(streak(10)), pause: null } }));
    expect(anchored.skipped).toContainEqual(expect.objectContaining({ type: "streak_at_risk", localDate: TODAY, reason: "merged" }));
    // Three hours or more before V, both come.
    const morning = prefsWith({ anchor: { kind: "clock", minutes: 18 * 60 } });
    expect(planNotifications(input({ prefs: morning, habit: { days: days(streak(10)), pause: null } })).slots.filter((slot) => slot.localDate === TODAY).map((slot) => slot.type)).toEqual([
      "wird_reminder",
      "streak_at_risk",
    ]);
  });

  it("keeps the evening near an evening anchor when no morning cue is planned there (3.4)", () => {
    const anchor: ReminderAnchor = { kind: "clock", minutes: 19 * 60 };
    // The daily wird reminder off, the evening reminder on: every open evening still gets its cue.
    const off = prefsWith({ anchor, types: { wird_reminder: false } });
    const quiet = planNotifications(input({ prefs: off, habit: { days: days(streak(10)), pause: null } }));
    expect(summary(quiet).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 21:00 streak_at_risk`]);
    // A make-up morning at C − 90 leaves 19:00 empty, so the 21:00 evening comes too.
    const tomorrow = addDays(TODAY, 1);
    const makeUp = planNotifications(input({ prefs: prefsWith({ anchor }) }));
    expect(summary(makeUp).filter((line) => line.startsWith(tomorrow))).toEqual([
      `${tomorrow} 11:00 makeup_window`,
      `${tomorrow} 21:00 streak_at_risk`,
    ]);
  });

  it("drops the evening cue within 3 hours of a morning cue already shown that day (3.4)", () => {
    const prefs = prefsWith({ anchor: { kind: "clock", minutes: 19 * 60 } });
    const now = RIYADH.at(TODAY, 19 * 60 + 30);
    const delivered = [{ type: "wird_reminder" as const, templateId: "wird.wird.1", localDate: TODAY, at: RIYADH.at(TODAY, 19 * 60) }];
    const result = planNotifications(input({ prefs, now, delivered, habit: { days: days(streak(10)), pause: null } }));
    expect(result.slots.filter((slot) => slot.localDate === TODAY)).toEqual([]);
  });

  it("drops a follow-up or evening cue the planner would place inside the quiet night (3.6, 2.8.1)", () => {
    // R at 21:30: V is at most 19:30 and Later no later than 21:00.
    const habit = { days: days(streak(10)), pause: null };
    const result = planNotifications(input({ habit, sleepMinutes: 21 * 60 + 30 }));
    expect(summary(result)).toContain(`${TODAY} 19:30 streak_at_risk`);
    const now = RIYADH.at(TODAY, 20 * 60 + 15);
    const base = input({ habit, sleepMinutes: 21 * 60 + 30, now });
    const fingerprint = streakFingerprint(projectHabit(base, TODAY, now).snapshot);
    const remindLater = { at: RIYADH.at(TODAY, 21 * 60 + 15).toISOString(), local_date: TODAY, fingerprint };
    const late = planNotifications({ ...base, remindLater });
    expect(late.skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "quiet" }));
  });

  it("sends a calm evening when the user chose calm evenings (D-53)", () => {
    const habit = { days: days(atStake()), pause: null };
    const result = planNotifications(input({ habit, calmEvenings: true }));
    const evening = result.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")!;
    expect(templateById(evening.templateId)?.family).toBe("calm");
    expect(renderNotification(evening, "en", () => null).title).toBe("This evening");
  });

  it("plans a calm evening only on the dates calmEveningsOn names (WP-23)", () => {
    const habit = { days: days(atStake()), pause: null };
    const kindOn = (result: ReturnType<typeof planNotifications>) =>
      templateById(result.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")!.templateId)
        ?.family;
    expect(kindOn(planNotifications(input({ habit, calmEveningsOn: (date) => date === TODAY })))).toBe("calm");
    expect(kindOn(planNotifications(input({ habit, calmEveningsOn: (date) => date !== TODAY })))).not.toBe("calm");
  });

  it("caps the grace-stake evening at 2 in 7 and gives the streak growing instead (2.5.1, D-33)", () => {
    // 16 wird days with one grace day spent: one grace day held, a 17-day streak, no milestone near.
    const habit = { days: days({ ...streak(12, -6), [addDays(TODAY, -5)]: "grace", ...streak(4) }), pause: null };
    const grace = (ago: number) => ({
      type: "streak_at_risk",
      templateId: "notifTGsP1",
      localDate: addDays(TODAY, -ago),
      at: RIYADH.at(addDays(TODAY, -ago), 21 * 60),
    });
    const family = (result: ReturnType<typeof planNotifications>) =>
      templateById(result.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")!.templateId)?.family;
    const free = planNotifications(input({ habit }));
    expect(family(free)).toBe("graceStake");
    const evening = free.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")!;
    expect(renderNotification(evening, "en", () => null).title).toBe("Your grace day");
    expect(family(planNotifications(input({ habit, delivered: [grace(2), grace(4)] })))).toBe("gain");
    // Eight days back is outside the 7, so the kind comes back.
    expect(family(planNotifications(input({ habit, delivered: [grace(2), grace(8)] })))).toBe("graceStake");
  });

  it("sends nothing about the wird but Later and al-Kahf while the wird is kept elsewhere (LS-E)", () => {
    const prefs = prefsWith({ types: { friday_kahf: true } });
    const result = planNotifications(input({ prefs, elsewhere: TODAY, habit: { days: days(streak(10)), pause: null } }));
    expect([...new Set(result.slots.map((slot) => slot.type))]).toEqual(["friday_kahf"]);
  });

  it("tapers the start reminder before the first wird day: daily to 7, even days to 14, then 21 (2.6)", () => {
    expect(Array.from({ length: 30 }, (_, index) => index + 1).filter(startDayKept)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 21,
    ]);
  });

  it("keeps a remind-later follow-up only while its date, state and open day hold (NOT-05b)", () => {
    const now = RIYADH.at(TODAY, 9 * 60);
    const base = input({ now });
    const fingerprint = streakFingerprint(projectHabit(base, TODAY, now).snapshot);
    const pending = { at: RIYADH.at(TODAY, 10 * 60).toISOString(), local_date: TODAY, fingerprint };
    expect(planNotifications({ ...base, remindLater: pending }).slots.map((slot) => slot.type)).toContain("remind_later");

    const changed = planNotifications({ ...base, remindLater: { ...pending, fingerprint: "other" } });
    expect(changed.skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "state_changed" }));

    const past = planNotifications({ ...base, now: RIYADH.at(addDays(TODAY, 1), 3 * 60), remindLater: pending });
    expect(past.skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "expired" }));

    const done = { days: days({ ...streak(5), [TODAY]: "done" }), pause: null };
    expect(planNotifications({ ...base, habit: done, remindLater: pending }).slots.some((slot) => slot.type === "remind_later")).toBe(false);
  });

  it("opens Home from a comeback note after 7 or more days away, where the welcome back opens the step (7.4)", () => {
    const routes = (endOffset: number) =>
      planNotifications(input({ habit: { days: days(streak(3, endOffset)), pause: null } }))
        .slots.filter((slot) => slot.type === "comeback" && slot.localDate === TODAY)
        .map((slot) => [slot.templateId?.slice(0, 10), slot.route]);
    // Away 3 days: the short comeback opens today's step.
    expect(routes(-4)).toEqual([[expect.stringMatching(/^notifTBack/), "wird"]]);
    // Away 30 days (the 30-day note, 3.11): Home.
    expect(routes(-30)).toEqual([[expect.stringMatching(/^notifTBack/), "home"]]);
    const ramadan = planNotifications(
      input({ habit: { days: days(streak(3, -200)), pause: null }, isRamadanStart: (date) => date === TODAY }),
    );
    expect(ramadan.slots.map((slot) => slot.route)).toEqual(["home"]);
  });

  it("uses the Ramadan template for the dormant invitation", () => {
    const habit = { days: days(streak(3, -200)), pause: null };
    const result = planNotifications(input({ habit, isRamadanStart: (date) => date === TODAY }));
    expect(result.slots.map((slot) => slot.templateId)).toEqual(["notifTSeasonRamadan"]);
  });

  it("places reminders on the right instant across a daylight-saving change", () => {
    const springForward = "2026-03-29";
    const result = planNotifications(
      input({ clock: LONDON, now: LONDON.at(springForward, 0), habit: { days: [], pause: null }, horizonDays: 1 }),
    );
    expect(result.slots[0].at.toISOString()).toBe("2026-03-29T04:20:00.000Z");
    const fallBack = "2026-11-01";
    const ny = planNotifications(input({ clock: NEW_YORK, now: NEW_YORK.at(fallBack, 0), habit: { days: [], pause: null }, horizonDays: 1 }));
    expect(ny.slots[0].at.toISOString()).toBe("2026-11-01T10:20:00.000Z");
  });

  it("words the full revision portion only on today's reminders, in the plan's unit (WP-25)", () => {
    const HZ = new Set(["notifTWirdP6", "notifTWirdZ10"]);
    // Past the first week, so the morning reminder comes from the wird family.
    const plans = (revisionToday: PlannerInput["revisionToday"], showZayt: boolean, doneToday = false) =>
      Array.from({ length: 10 }, (_, i) =>
        planNotifications(
          input({
            habit: { days: days(streak(40, doneToday ? 0 : -1)), pause: null },
            setupDate: addDays(TODAY, -60),
            revisionToday,
            showZayt,
            random: () => i / 10,
          }),
        ),
      ).flatMap((result) => result.slots);
    const hz = (slots: ReturnType<typeof plans>) => slots.filter((slot) => HZ.has(slot.templateId));
    for (const showZayt of [false, true]) {
      const pages = hz(plans({ unit: "pages", pages: 3 }, showZayt));
      expect(pages.length).toBeGreaterThan(0);
      for (const slot of pages) {
        expect(slot.localDate).toBe(TODAY);
        expect(slot.vars.fullStep).toBe("pages:3");
      }
    }
    const ayahs = hz(plans({ unit: "ayahs", ayahs: 12 }, false));
    expect(ayahs.length).toBeGreaterThan(0);
    for (const slot of ayahs) {
      expect(slot.localDate).toBe(TODAY);
      expect(slot.vars.fullStep).toBe("ayahs:12");
      expect(renderNotification(slot, "en", () => null).body).toContain("12 ayahs");
    }
    expect(hz(plans(null, false))).toEqual([]);
    // With today done, tomorrow's ordinary morning reminders never carry today's portion.
    const tomorrow = plans({ unit: "pages", pages: 3 }, true, true);
    expect(tomorrow.some((slot) => slot.localDate === addDays(TODAY, 1) && templateById(slot.templateId)?.family === "wird")).toBe(true);
    expect(hz(tomorrow)).toEqual([]);
  });

  it("chooses templates that only mention known values, and not one page when the minimum is higher", () => {
    const result = planNotifications(input({ minimum: { pages: 2, minutes: 10 } }));
    for (const slot of result.slots) {
      const template = templateById(slot.templateId)!;
      expect(template.needs).not.toContain("onePage");
      expect(template.needs).not.toContain("fiveMinutes");
      expect(template.needs).not.toContain("surah");
    }
  });
});

describe("lighter week in reminders (LR-6, GR1-03)", () => {
  it("names the lighter minimum on the week's dates and the saved one after it", () => {
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(TODAY, 1), previous: { pages: 1, minutes: 5 } };
    const result = planNotifications(input({ lighter, horizonDays: 4 }));
    const stepOn = (date: LocalDate) => result.slots.find((slot) => slot.localDate === date && slot.vars.step !== undefined)?.vars.step;
    const half = stepOn(TODAY);
    expect(half).toBeDefined();
    expect(stepOn(addDays(TODAY, 1))).toBe(half);
    expect(stepOn(addDays(TODAY, 2))).toBeDefined();
    expect(stepOn(addDays(TODAY, 2))).not.toBe(half);
    // Without the week, today names the saved minimum, as the date after the week does.
    expect(planNotifications(input({ horizonDays: 4 })).slots.find((slot) => slot.localDate === TODAY && slot.vars.step !== undefined)?.vars.step).toBe(stepOn(addDays(TODAY, 2)));
  });

  it("prices waiting by both days' own minimums, so the week's last day names the saved minimum for the day after", () => {
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(TODAY, 1), previous: { pages: 1, minutes: 5 } };
    const result = planNotifications(input({ lighter, horizonDays: 4 }));
    const makeUpOn = (date: LocalDate) =>
      decodeStep(result.slots.find((slot) => slot.localDate === date && slot.vars.makeUpStep !== undefined)?.vars.makeUpStep);
    // Inside the week: half a page for the missed day and half for the next.
    expect(makeUpOn(TODAY)).toEqual({ unit: "pages", pages: 1 });
    // The last day: half a page for it and the saved page after it, 1.5 pages, named as 2, never 1.
    expect(makeUpOn(addDays(TODAY, 1))).toEqual({ unit: "pages", pages: 2 });
    expect(makeUpOn(addDays(TODAY, 2))).toEqual({ unit: "pages", pages: 2 });
  });
});

describe("the full planner (WP-09)", () => {
  const titleOf = (slot: { type: NotificationType; templateId: string; vars: Readonly<Record<string, string | number>> }) =>
    renderNotification(slot, "en", () => null).title;
  const todayOf = (result: ReturnType<typeof planNotifications>, type: NotificationType) =>
    result.slots.find((slot) => slot.localDate === TODAY && slot.type === type);
  const familyOf = (slot: { templateId: string } | undefined) => (slot ? templateById(slot.templateId)?.family : undefined);
  // A run of 16 wird days with one grace day spent: one grace day held, no milestone within 3 days.
  const graceHeld = () => ({ days: days({ ...streak(12, -6), [addDays(TODAY, -5)]: "grace", ...streak(4) }), pause: null });
  const longAgo = addDays(TODAY, -90);

  describe("lifecycle states (2.6)", () => {
    it("words the first week's morning by the next wird day, with its own title (LS-2, 8.2.3)", () => {
      const habit = { days: days(streak(3)), pause: null };
      const result = planNotifications(input({ habit, setupDate: addDays(TODAY, -4) }));
      expect(result.lifecycle).toBe("LS-2");
      const morning = todayOf(result, "wird_reminder")!;
      expect(familyOf(morning)).toBe("firstWeekMorning");
      expect(morning.vars.dayOrd).toBe(4);
      expect(titleOf(morning)).toBe("Your first week");
      // After the first week the morning is the regular one.
      const later = planNotifications(input({ habit: { days: days(streak(10)), pause: null }, setupDate: longAgo }));
      expect(familyOf(todayOf(later, "wird_reminder"))).toBe("wird");
      expect(later.lifecycle).toBe("LS-3");
    });

    it("never says 'in a row' on day 2 unless the run is the first (8.2.3 twins)", () => {
      for (let roll = 0; roll < 1; roll += 0.05) {
        const second = chooseTemplate({ type: "wird_reminder", family: "firstWeekMorning", at: RIYADH.at(TODAY, 300), vars: { step: "pages:1", dayOrd: 2, zayt: 1, awake: 1 }, history: [], random: () => roll })!;
        expect(["notifTFirstZ1", "notifTFirstP4"]).not.toContain(second.id);
        const first = chooseTemplate({ type: "wird_reminder", family: "firstWeekMorning", at: RIYADH.at(TODAY, 300), vars: { step: "pages:1", dayOrd: 2, first: 1, zayt: 1, awake: 1 }, history: [], random: () => roll })!;
        expect(["notifTFirstZ1b", "notifTFirstP4b"]).not.toContain(first.id);
      }
    });

    it("words the return week's mornings as the days back, days 2 to 7 (LS-9, 8.2.13)", () => {
      // Ten wird days a month and more ago, then a return two days ago: today is day 3 back.
      const habit = { days: days({ ...streak(10, -40), ...streak(2) }), pause: null };
      const result = planNotifications(input({ habit, setupDate: longAgo }));
      expect(result.lifecycle).toBe("LS-9");
      const morning = todayOf(result, "wird_reminder")!;
      expect(familyOf(morning)).toBe("returning");
      expect(morning.vars.dayOrd).toBe(3);
      expect(titleOf(morning)).toBe("Welcome back");
      expect(renderNotification(morning, "en", () => null).body).toMatch(/^(Day 3 since you returned|Your wird is ready today too)/);
    });

    it("keeps lines about the record for 8 wird days or more (L3+, 3.3)", () => {
      const preferredTemplates = new Map([[`wird_reminder|${TODAY}`, "notifTWirdP8"]]);
      const at = (count: number) =>
        todayOf(planNotifications(input({ habit: { days: days(streak(count)), pause: null }, setupDate: longAgo, preferredTemplates })), "wird_reminder")!.templateId;
      expect(at(5)).not.toBe("notifTWirdP8");
      expect(at(8)).toBe("notifTWirdP8");
    });

    it("sends LS-10 nothing but the season invitations: 1 Ramadan and 1 Muharram within a year (3.11, 8.2.15)", () => {
      const away = (gap: number) => ({ days: days(streak(5, -gap)), pause: null });
      const season = (gap: number, which: "ramadan" | "muharram", prefs = DEFAULT_REMINDER_PREFS) =>
        planNotifications(input({ habit: away(gap), prefs, seasonOn: (date) => (date === TODAY ? which : null), setupDate: longAgo }));
      const ramadan = season(200, "ramadan");
      expect(ramadan.lifecycle).toBe("LS-10");
      expect(ramadan.slots.map((slot) => [slot.type, slot.route, slot.templateId])).toEqual([["season", "home", "notifTSeasonRamadan"]]);
      const text = renderNotification(ramadan.slots[0], "en", () => null);
      expect(text).toEqual({ title: "Ramadan", body: "Ramadan is here. An easy way back: 1 page a day." });
      expect(renderNotification(ramadan.slots[0], "ar", () => null).title).toBe("رمضان");
      const muharram = season(200, "muharram");
      expect(muharram.slots.map((slot) => slot.templateId)).toEqual(["notifTSeasonMuharram"]);
      expect(renderNotification(muharram.slots[0], "en", () => null).title).toBe("Muharram");
      // 1 Ramadan reaches someone away 30 days or more (LS-8); 1 Muharram only LS-10.
      const ls8 = season(40, "ramadan");
      expect(ls8.lifecycle).toBe("LS-8");
      expect(ls8.slots.filter((slot) => slot.localDate === TODAY).map((slot) => slot.type)).toEqual(["season"]);
      expect(season(40, "muharram").slots.some((slot) => slot.type === "season")).toBe(false);
      // GR1-06: 1 Dhul-Hijjah reaches LS-8 only, in the generic month landmark's place, plain.
      const dhulHijjah = (gap: number) =>
        planNotifications(input({ habit: away(gap), seasonOn: (date) => (date === TODAY ? "dhulHijjah" : null), setupDate: longAgo }));
      const dh = dhulHijjah(40);
      const dhToday = dh.slots.filter((slot) => slot.localDate === TODAY);
      expect(dhToday.map((slot) => [slot.type, slot.templateId])).toEqual([["season", "notifTSeasonDhulHijjah"]]);
      expect(renderNotification(dhToday[0], "en", () => null)).toEqual({
        title: "Dhul-Hijjah",
        body: "The first ten days of Dhul-Hijjah start today. An easy way back: 1 page a day.",
      });
      expect(renderNotification(dhToday[0], "ar", () => null).title).toBe("ذو الحجة");
      expect(dhulHijjah(200).slots).toEqual([]);
      // After a year, nothing; with the comeback switch off, nothing.
      expect(season(400, "ramadan").slots).toEqual([]);
      expect(season(200, "ramadan", prefsWith({ types: { comeback: false } })).slots).toEqual([]);
      // No comeback reminders in LS-10 on other days.
      expect(planNotifications(input({ habit: away(130), setupDate: longAgo, horizonDays: 7 })).slots).toEqual([]);
    });

    it("asks an active user with a Ramadan plan on 2 Shawwal in place of the morning cue (6.8, 8.2.15)", () => {
      const active = { days: days(streak(20)), pause: null };
      const result = planNotifications(
        input({ habit: active, setupDate: longAgo, horizonDays: 1, seasonOn: (date) => (date === TODAY ? "shawwal" : null) }),
      );
      expect(result.slots.map((slot) => slot.type)).toContain("season");
      const shawwal = result.slots.find((slot) => slot.type === "season")!;
      expect([shawwal.templateId, shawwal.route]).toEqual(["notifTSeasonShawwal", "home"]);
      expect(renderNotification(shawwal, "en", () => null)).toEqual({
        title: "Shawwal",
        body: "Ramadan has ended. Keep the Ramadan pace, or back to your usual wird? Choose in Hafiz.",
      });
      expect(renderNotification(shawwal, "ar", () => null).title).toBe("شوال");
      expect(result.slots.filter((slot) => slot.localDate === TODAY && slot.type === "wird_reminder")).toEqual([]);
    });

    it("sends no 'way back' Ramadan invitation to someone who never started, but keeps 1 Muharram (LS-10, 8.2.15)", () => {
      const habit = { days: [], pause: null, hasPlan: true };
      const startSince = addDays(TODAY, -60);
      const season = (which: "ramadan" | "muharram") =>
        planNotifications(input({ habit, startSince, setupDate: startSince, seasonOn: (date) => (date === TODAY ? which : null), horizonDays: 1 }));
      const ramadan = season("ramadan");
      expect(ramadan.lifecycle).toBe("LS-10");
      expect(ramadan.slots).toEqual([]);
      expect(season("muharram").slots.map((slot) => slot.templateId)).toEqual(["notifTSeasonMuharram"]);
    });

    it("keeps the morning comeback note when the caps drop the season invitation for al-Kahf (3.4, 3.5)", () => {
      const friday = addDays(TODAY, 1);
      const prefs = prefsWith({ types: { friday_kahf: true } });
      // The last wird day is 30 days before Friday: LS-8, and the 30-day comeback note is due.
      const habit = { days: days(streak(3, -29)), pause: null };
      const base = { prefs, habit, now: RIYADH.at(friday, 3 * 60), setupDate: longAgo, horizonDays: 1 };
      const plain = planNotifications(input(base));
      expect(plain.slots.map((slot) => slot.type)).toEqual(["comeback", "friday_kahf"]);
      const result = planNotifications(input({ ...base, seasonOn: (date) => (date === friday ? "ramadan" : null) }));
      expect(result.lifecycle).toBe("LS-8");
      expect(result.slots.map((slot) => slot.type)).toEqual(["comeback", "friday_kahf"]);
      expect(result.skipped).toContainEqual(expect.objectContaining({ type: "season", localDate: friday, reason: "cap" }));
      // Without al-Kahf the invitation still takes the morning's place.
      const alone = planNotifications(input({ ...base, prefs: DEFAULT_REMINDER_PREFS, seasonOn: (date) => (date === friday ? "ramadan" : null) }));
      expect(alone.slots.map((slot) => slot.type)).toEqual(["season"]);
    });
  });

  it("words the month evening with the ring's need and count (2.5.1 month, 8.2.4)", () => {
    const goal = { need: 3, count: 21, target: 24, stillPossible: true, met: false } as unknown as MonthGoal;
    const result = planNotifications(input({ habit: graceHeld(), monthGoal: () => goal }));
    const evening = todayOf(result, "streak_at_risk")!;
    expect(familyOf(evening)).toBe("monthEvening");
    expect(result.evenings.find((item) => item.localDate === TODAY)?.kind).toBe("month");
    expect(titleOf(evening)).toBe("This month's ring");
    expect(renderNotification(evening, "en", () => null).body).toMatch(/3 wird days|21 of 24/);
    // A ring that can no longer fill, or one already met, is no month evening.
    const missed = planNotifications(input({ habit: graceHeld(), monthGoal: () => ({ ...goal, stillPossible: false }) }));
    expect(familyOf(todayOf(missed, "streak_at_risk"))).not.toBe("monthEvening");
  });

  it("gives a seven-day evening sitter at least three evening kinds (2.5.1 expected mix)", () => {
    // Every day since 1 October, and the last week of November ahead: the ring needs a few days,
    // a grace day is held, and the streak grows.
    const start = "2026-11-21";
    const history: HabitDay[] = [];
    for (let date = "2026-10-01"; date < start; date = addDays(date, 1)) history.push({ localDate: date, status: "done", fullMet: false });
    const settings = { monthGoal: 90, monthCalendar: "gregorian" as const, hijriOffset: 0, restWeekdays: null, pause: null, setupDate: "2026-10-01" };
    const monthGoal = (settled: readonly HabitDay[], date: LocalDate, makeUpDate: LocalDate | null) =>
      monthGoalForSettings({ days: settled, date, settings, language: "en", hijri: () => null, makeUpDate });
    const delivered: DeliveredReminder[] = [];
    const kinds: string[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(start, offset);
      const result = planNotifications(
        input({ now: RIYADH.at(date, 3 * 60), habit: { days: history, pause: null }, delivered, monthGoal, setupDate: "2026-10-01", horizonDays: 1 }),
      );
      const evening = result.slots.find((slot) => slot.localDate === date && slot.type === "streak_at_risk");
      expect([date, evening !== undefined]).toEqual([date, true]);
      kinds.push(result.evenings.find((item) => item.localDate === date)!.kind);
      for (const slot of result.slots) delivered.push({ type: slot.type, templateId: slot.templateId, localDate: slot.localDate, at: slot.at });
      history.push({ localDate: date, status: "done", fullMet: false });
    }
    expect(new Set(kinds).size).toBeGreaterThanOrEqual(3);
    expect(kinds.filter((kind) => kind === "graceStake").length).toBeLessThanOrEqual(2);
  });

  describe("one reminder device per account (D-59, 2.9.3)", () => {
    it("plans no wird reminder on another device, only its Later and its extras", () => {
      const prefs = prefsWith({ types: { friday_kahf: true, late_reminder: true }, reviewAnchor: { kind: "clock", minutes: 20 * 60 } });
      const friday = addDays(TODAY, 1);
      const habit = { days: days(atStake()), pause: null };
      const remindLater = { at: RIYADH.at(TODAY, 10 * 60).toISOString(), local_date: TODAY, fingerprint: streakFingerprint(projectHabit(input({ habit }), TODAY, RIYADH.at(TODAY, 3 * 60)).snapshot) };
      const other = planNotifications(input({ prefs, habit: { days: days(atStake()), pause: null }, reminderDevice: false, remindLater, reviewLeft: () => true }));
      expect(other.slots.filter((slot) => WIRD_TYPES.has(slot.type) && slot.type !== "remind_later")).toEqual([]);
      expect(other.slots.some((slot) => slot.type === "remind_later")).toBe(true);
      expect(other.slots.some((slot) => slot.type === "friday_kahf" && slot.localDate === friday)).toBe(true);
      expect(other.slots.some((slot) => slot.type === "review_reminder")).toBe(true);
      const reminder = planNotifications(input({ prefs, habit: { days: days(atStake()), pause: null }, remindLater, reviewLeft: () => true }));
      // The reminder device plans them: the morning beside Later fills today's two (3.5).
      expect(reminder.slots.some((slot) => slot.localDate === TODAY && slot.type === "wird_reminder")).toBe(true);
      expect(reminder.slots.some((slot) => slot.localDate === friday && slot.type === "makeup_window")).toBe(true);
    });

    it("uses only cond lines in the evening, bedtime and make-up families under multiDevice", () => {
      const prefs = prefsWith({ types: { late_reminder: true } });
      for (const habit of [graceHeld(), { days: days(atStake()), pause: null }]) {
        for (let roll = 0; roll < 1; roll += 0.1) {
          const result = planNotifications(input({ prefs, habit, multiDevice: true, showZayt: true, random: () => roll }));
          for (const slot of result.slots.filter((item) => ["streak_at_risk", "late_reminder", "makeup_window"].includes(item.type))) {
            expect([slot.templateId, templateById(slot.templateId)?.cond]).toEqual([slot.templateId, true]);
          }
        }
      }
    });
  });

  describe("what the D-40 patch reads (3.1, 3.2, 3.18)", () => {
    it("sets the gate on every wird-type notification but Later, and on no extra", () => {
      const prefs = prefsWith({ types: { friday_kahf: true } });
      const result = planNotifications(input({ prefs }));
      for (const slot of result.slots) {
        const wird = WIRD_TYPES.has(slot.type) && slot.type !== "remind_later";
        expect([slot.type, slot.gate]).toEqual([slot.type, wird ? `wird:${slot.localDate}` : undefined]);
      }
    });

    it("picks the large icon by the mood at the instant, and none with Show Zayt off", () => {
      const prefs = prefsWith({ types: { late_reminder: true } });
      const stake = planNotifications(input({ prefs, habit: { days: days(atStake()), pause: null }, showZayt: true }));
      expect(todayOf(stake, "streak_at_risk")?.largeIcon).toBe("zayt_n_eager");
      expect(todayOf(stake, "late_reminder")?.largeIcon).toBe("zayt_n_ready");
      const gain = planNotifications(input({ showZayt: true, horizonDays: 1 }));
      expect(todayOf(gain, "wird_reminder")?.largeIcon).toBe("zayt_n_warm");
      const comeback = planNotifications(input({ habit: { days: days(streak(3, -4)), pause: null }, showZayt: true }));
      expect(todayOf(comeback, "comeback")?.largeIcon).toBe("zayt_n_wave");
      const plain = planNotifications(input({ prefs, habit: { days: days(atStake()), pause: null } }));
      expect(plain.slots.every((slot) => slot.largeIcon === undefined)).toBe(true);
    });

    it("gives al-Kahf no Zayt, merged with the morning or not (8.2.14, P-10)", () => {
      const friday = addDays(TODAY, 1);
      const now = RIYADH.at(friday, 3 * 60);
      const habit = { days: days(streak(6, 0)), pause: null };
      // One Friday each: the 14-day plan would hold a second one.
      const merged = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true }, anchor: { kind: "clock", minutes: 8 * 60 } }), habit, now, showZayt: true, horizonDays: 7 }));
      const alone = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true } }), habit, now, showZayt: true, horizonDays: 7 }));
      const kahf = [...merged.slots, ...alone.slots].filter((slot) => slot.type === "friday_kahf");
      expect(kahf.map((slot) => slot.templateId).sort()).toEqual(["notifTKahf1", "notifTKahfMerged"].sort());
      expect(kahf.map((slot) => slot.largeIcon)).toEqual([undefined, undefined]);
    });

    it("marks make-up, grace, earn-back and comeback notifications sensitive, and the rest not", () => {
      const result = planNotifications(input({ habit: { days: days(streak(5, -2)), pause: null } }));
      for (const slot of result.slots) {
        const family = templateById(slot.templateId)!.family;
        const sensitive = ["makeUp", "graceUsed", "earnBack", "earnBackDay", "comebackShort", "comeback7", "comeback14", "comeback30", "returning"].includes(family);
        expect([slot.templateId, slot.sensitive === true]).toEqual([slot.templateId, sensitive]);
      }
    });
  });

  describe("cheers inside reminders (3.17)", () => {
    const cheer = { kind: "wave" as const, buddy: "Maryam", localDate: TODAY };

    it("rides the next wird-type notification today with the slot's own clause, so a stake stays", () => {
      const result = planNotifications(input({ habit: { days: days(atStake()), pause: null }, cheer, now: RIYADH.at(TODAY, 12 * 60), showZayt: true }));
      expect(result.cheerPlaced).toBe(true);
      const carried = result.slots.filter((slot) => slot.cheer);
      expect(carried.map((slot) => [slot.type, slot.cheer?.clause])).toEqual([["streak_at_risk", "clause.streak"]]);
      expect(carried[0].sensitive).toBe(true);
      expect(carried[0].largeIcon).toBe("zayt_n_shimmer");
      expect(renderNotification(carried[0], "en", () => null).body).toBe("⁨Maryam⁩ sent a wave. Do 1 page tonight to keep the streak going.");
      expect(renderNotification(carried[0], "ar", () => null).body).toBe("تلويحة من ⁨Maryam⁩. يكفي صفحة واحدة الليلة لتمضي السلسلة.");
      // A grace-stake evening keeps its grace clause; an ordinary morning the step.
      const grace = planNotifications(input({ habit: graceHeld(), cheer, now: RIYADH.at(TODAY, 12 * 60) }));
      expect(grace.slots.find((slot) => slot.cheer)?.cheer?.clause).toBe("clause.grace");
      // The 05:20 morning falls before W, inside the quiet night, so the cheer waits for the evening;
      // a morning at 08:00 carries it.
      const early = planNotifications(input({ cheer }));
      expect(early.slots.find((slot) => slot.cheer)?.type).toBe("streak_at_risk");
      const morning = planNotifications(input({ cheer, prefs: prefsWith({ anchor: { kind: "clock", minutes: 8 * 60 } }) }));
      expect(morning.slots.find((slot) => slot.cheer)?.type).toBe("wird_reminder");
      expect(morning.slots.find((slot) => slot.cheer)?.cheer?.clause).toBe("clause.step");
    });

    it("skips the merged al-Kahf notification, whose text and tap are al-Kahf's (2.9.1)", () => {
      const friday = addDays(TODAY, 1);
      const prefs = prefsWith({ types: { friday_kahf: true }, anchor: { kind: "clock", minutes: 8 * 60 } });
      const habit = { days: days(streak(6, 0)), pause: null };
      const result = planNotifications(input({ prefs, habit, now: RIYADH.at(friday, 7 * 60), cheer: { ...cheer, localDate: friday } }));
      expect(result.slots.find((slot) => slot.type === "friday_kahf")?.templateId).toBe("notifTKahfMerged");
      expect(result.cheerPlaced).toBe(true);
      expect(result.slots.filter((slot) => slot.cheer).map((slot) => slot.type)).toEqual(["streak_at_risk"]);
    });

    it("lets a wave reach a buddy who is away on the next reminder within 3 days, a comeback note included (GR1-03)", () => {
      // Away since 8 days ago: no reminder is left tonight, so a wave waits for the comeback note in 2 days.
      const habit = { days: days(streak(20, -8)), pause: null };
      const now = RIYADH.at(TODAY, 21 * 60 + 30);
      const until = new Date(now.getTime() + 3 * 86_400_000);
      const wave = { kind: "wave" as const, buddy: "Maryam", localDate: TODAY, until };
      // An 08:00 anchor: the 05:20 default falls inside the quiet night, which a cheer never rides.
      const prefs = prefsWith({ anchor: { kind: "clock", minutes: 8 * 60 } });
      const result = planNotifications(input({ habit, now, prefs, cheer: wave }));
      const carried = result.slots.filter((slot) => slot.cheer);
      expect(result.cheerPlaced).toBe(true);
      expect(carried).toHaveLength(1);
      expect(carried[0].localDate > TODAY).toBe(true);
      expect(carried[0].at.getTime()).toBeLessThan(until.getTime());
      expect(carried[0].type).toBe("comeback");
      // The first wird-type reminder after now carries it, whatever its type.
      const first = result.slots.find((slot) => slot.at.getTime() > now.getTime() && WIRD_TYPES.has(slot.type) && !slot.existingOnly);
      expect(carried[0].at).toEqual(first!.at);
      // Any other cheer is for its own day only.
      const plain = planNotifications(input({ habit, now, prefs, cheer: { ...wave, kind: "cheer", until: null } }));
      expect(plain.cheerPlaced).toBe(false);
      // And a wave whose 3 days end before the next reminder waits for Home.
      const late = planNotifications(input({ habit, now, prefs, cheer: { ...wave, until: new Date(now.getTime() + 3_600_000) } }));
      expect(late.cheerPlaced).toBe(false);
    });

    it("never adds a notification, and waits for Home when nothing is left today", () => {
      const without = planNotifications(input({ now: RIYADH.at(TODAY, 21 * 60 + 30) }));
      const result = planNotifications(input({ cheer, now: RIYADH.at(TODAY, 21 * 60 + 30) }));
      expect(result.slots.length).toBe(without.slots.length);
      expect(result.cheerPlaced).toBe(false);
      expect(result.slots.some((slot) => slot.cheer)).toBe(false);
      // A day already kept drops the cheer.
      const done = planNotifications(input({ cheer, habit: { days: days({ ...streak(5), [TODAY]: "done" }), pause: null } }));
      expect(done.cheerPlaced).toBe(false);
    });
  });

  describe("the buddy evening (2.5.1, D-51)", () => {
    const buddy = { name: "Maryam", togetherDays: null };
    // Past the first week, with grace held, so no earlier kind (first week, streak stake) comes first.
    const settled = { habit: { days: days(streak(20)), pause: null }, setupDate: addDays(TODAY, -60) };
    const eveningOf = (result: ReturnType<typeof planNotifications>) =>
      result.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk");

    it("words today's evening as the buddy kind when a linked person kept today, with no added notification", () => {
      const without = planNotifications(input({ ...settled, showZayt: true }));
      const result = planNotifications(input({ ...settled, buddy, showZayt: true }));
      expect(result.slots.length).toBe(without.slots.length);
      expect(result.evenings.find((item) => item.localDate === TODAY)?.kind).toBe("buddy");
      const evening = eveningOf(result)!;
      expect(templateById(evening.templateId)?.family).toBe("buddyEvening");
      // 3.18 and D-48: a person's name stays off a secure lock screen, and the icon is the shimmer.
      expect(evening.sensitive).toBe(true);
      expect(evening.largeIcon).toBe("zayt_n_shimmer");
      const en = renderNotification(evening, "en", () => null);
      expect(en.title).toBe("With \u2068Maryam\u2069");
      expect(en.body).toContain("\u2068Maryam\u2069");
      const ar = renderNotification(evening, "ar", () => null);
      expect(ar.title).toBe("مع \u2068Maryam\u2069");
      // Later dates are forecasts: the buddy kind is decided for today only.
      expect(result.evenings.filter((item) => item.kind === "buddy").map((item) => item.localDate)).toEqual([TODAY]);
    });

    it("names one person: a cheer from someone else that takes the body also takes the title (GR1-01)", () => {
      const result = planNotifications(
        input({ ...settled, buddy: { name: "Sara", togetherDays: null }, cheer: { kind: "wave", buddy: "Maryam", localDate: TODAY }, now: RIYADH.at(TODAY, 12 * 60), showZayt: true }),
      );
      const evening = eveningOf(result)!;
      expect(templateById(evening.templateId)?.family).toBe("buddyEvening");
      expect(evening.cheer?.buddy).toBe("Maryam");
      const en = renderNotification(evening, "en", () => null);
      expect(en.title).toBe("With ⁨Maryam⁩");
      expect(en.body.startsWith("⁨Maryam⁩ sent a wave.")).toBe(true);
      expect(`${en.title} ${en.body}`).not.toContain("Sara");
      const ar = renderNotification(evening, "ar", () => null);
      expect(ar.title).toBe("مع ⁨Maryam⁩");
      expect(ar.body.startsWith("تلويحة من ⁨Maryam⁩.")).toBe(true);
      expect(`${ar.title} ${ar.body}`).not.toContain("Sara");
    });

    it("names the days kept together only when both share them (notifTBuddyZ4)", () => {
      const keys = new Set<string>();
      for (let pick = 0; pick < 40; pick += 1) {
        const result = planNotifications(input({ ...settled, buddy: { name: "Maryam", togetherDays: 12 }, showZayt: true, random: () => pick / 40 }));
        keys.add(eveningOf(result)!.templateId);
      }
      expect(keys.has("notifTBuddyZ4")).toBe(true);
      const hidden = new Set<string>();
      for (let pick = 0; pick < 40; pick += 1) {
        hidden.add(eveningOf(planNotifications(input({ ...settled, buddy, showZayt: true, random: () => pick / 40 })))!.templateId);
      }
      expect(hidden.has("notifTBuddyZ4")).toBe(false);
    });

    it("uses the cond lines with another active device, and never picks buddy for a child or a kept day", () => {
      const multi = eveningOf(planNotifications(input({ ...settled, buddy, multiDevice: true, showZayt: false })))!;
      expect(multi.templateId).toBe("notifTBuddyP2");
      const child = planNotifications(input({ ...settled, buddy, profile: "child" }));
      expect(child.evenings.find((item) => item.localDate === TODAY)?.kind).not.toBe("buddy");
      const done = planNotifications(input({ ...settled, buddy, habit: { days: days({ ...streak(20), [TODAY]: "done" }), pause: null } }));
      expect(done.slots.some((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")).toBe(false);
    });
  });

  describe("the fallback slot F after the fade (2.3, D-49)", () => {
    it("moves the evening cue to F and sends it only while no session has started today", () => {
      const fadeUsualStart = (date: LocalDate) => RIYADH.at(date, 20 * 60);
      const result = planNotifications(input({ fadeUsualStart }));
      expect(summary(result)).toContain(`${TODAY} 21:00 streak_at_risk`);
      const started = planNotifications(input({ fadeUsualStart, sessionStartedToday: true }));
      expect(started.slots.some((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk")).toBe(false);
      expect(started.slots.some((slot) => slot.localDate === addDays(TODAY, 1) && slot.type === "streak_at_risk")).toBe(true);
    });

    it("keeps the bedtime reminder 90 minutes from the evening cue, and drops it when F comes closer", () => {
      const prefs = prefsWith({ types: { late_reminder: true } });
      const habit = { days: days(atStake()), pause: null };
      const close = planNotifications(input({ prefs, habit, fadeUsualStart: (date) => RIYADH.at(date, 21 * 60 + 30) }));
      expect(summary(close).filter((line) => line.startsWith(TODAY))).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 22:30 streak_at_risk`]);
      const apart = planNotifications(input({ prefs, habit }));
      expect(summary(apart).filter((line) => line.startsWith(TODAY))).toEqual([
        `${TODAY} 05:20 wird_reminder`,
        `${TODAY} 21:00 streak_at_risk`,
        `${TODAY} 22:30 late_reminder`,
      ]);
    });
  });
});

/**
 * CP3 section 5 (spec 10.1 WP-00, WP-09): the notification plan for every missing state the review
 * named, built from the lifecycle fixtures as the honesty suite builds them.
 */
describe("CP3 section 5 notification states (WP-09)", () => {
  const cp3 = loadFixtures().filter((fixture) => fixture.file.includes("cp3-states"));
  const caseFor = (id: string) => {
    const fixture = cp3.find((entry) => entry.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return buildCase(fixture, { habit: wp03HabitInputs(fixture) });
  };
  const ahead = (c: Case) => c.todaySlots.filter(({ slot }) => slot.at.getTime() > c.now.getTime());
  const eveningOf = (c: Case) => ahead(c).find(({ slot }) => slot.type === "streak_at_risk");
  const familyAt = (c: Case) => templateById(eveningOf(c)?.slot.templateId ?? "")?.family;
  const STAKE = new Set(["graceStake", "streakEvening"]);

  const rows: readonly Readonly<{ id: string; check: (c: Case) => void }>[] = [
    {
      id: "cp3-day3-starting-grace",
      // A new user holding the starting grace day gets the first-week evening, no stake.
      check: (c) => {
        expect(familyAt(c)).toBe("firstWeekEvening");
        expect(eveningOf(c)!.text.en).toMatch(/^Day 3 of 7: /);
      },
    },
    {
      id: "cp3-portion-5-min-1-stake",
      // The make-up step is twice the minimum, never the portion.
      check: (c) => {
        expect(familyAt(c)).toBe("streakEvening");
        expect(eveningOf(c)!.slot.vars.makeUpStep).toBe("pages:2");
      },
    },
    { id: "cp3-hafiz-juz", check: (c) => expect(eveningOf(c)!.slot.vars.makeUpStep).toBe("pages:2") },
    { id: "cp3-grace-cap-refill", check: (c) => expect(familyAt(c)).toBe("gain") },
    { id: "cp3-grace-cap-2-in-7", check: (c) => expect(familyAt(c)).toBe("gain") },
    {
      id: "cp3-show-streak-off-grace",
      check: (c) => {
        expect(familyAt(c)).toBe("gain");
        expect(eveningOf(c)!.text.en).toMatch(/^Tonight's wird: /);
        // No stake family and no streak count anywhere (D-17); plain forms such as earn-back's
        // "Your streak can come back" stay, as on Home.
        for (const { slot, text } of c.slots) {
          const template = templateById(slot.templateId)!;
          expect([slot.templateId, STAKE.has(template.family), template.needs.includes("streakShown")]).toEqual([slot.templateId, false, false]);
          expect(text.en).not.toMatch(/\d+-day streak|Streak: \d/);
        }
      },
    },
    // At 19:30 in a London winter, V (18:11) has passed: nothing more today.
    { id: "cp3-london-winter-stake", check: (c) => expect(ahead(c)).toEqual([]) },
    { id: "cp3-london-winter-nonstake", check: (c) => expect(ahead(c)).toEqual([]) },
    {
      id: "cp3-child-gap-10",
      check: (c) => {
        for (const { slot } of c.slots) {
          expect([slot.templateId, templateById(slot.templateId)!.needs.includes("adult")]).toEqual([slot.templateId, false]);
          expect(slot.type).not.toBe("late_reminder");
        }
      },
    },
    { id: "cp3-month-impossible-day-12", check: (c) => expect(familyAt(c)).not.toBe("monthEvening") },
    {
      id: "cp3-buddy-pause-60",
      check: (c) => {
        expect(c.plan.cheerPlaced).toBe(false);
        expect(c.slots.some(({ slot }) => slot.cheer)).toBe(false);
      },
    },
    { id: "cp3-buddy-together-30-break", check: (c) => expect(familyAt(c)).toBe("gain") },
    // At 23:45 the evening has passed and the off-app entry adds no notification.
    { id: "cp3-offapp-2345-stake", check: (c) => expect(ahead(c)).toEqual([]) },
    { id: "cp3-day7-session-end", check: (c) => expect(eveningOf(c)!.text.en).toMatch(/^Day 7 of 7: /) },
    { id: "cp3-feel-bad-answer", check: (c) => expect(familyAt(c)).toBe("graceStake") },
    { id: "cp3-five-home-opens", check: (c) => expect(familyAt(c)).toBe("graceStake") },
    {
      id: "cp3-month-2-no-pack",
      check: (c) => {
        for (const { slot } of c.slots) expect(templateById(slot.templateId)?.family).toBe("start");
      },
    },
    {
      id: "v4-rest-weekday-after-missed-week",
      // Friday is a rest weekday: no wird reminder on any Friday of the plan.
      check: (c) => {
        const fridays = c.slots.filter(({ slot }) => c.clock.weekdayOf(slot.localDate) === 5);
        expect(fridays.filter(({ slot }) => WIRD_TYPES.has(slot.type))).toEqual([]);
      },
    },
    {
      id: "v4-two-replans",
      check: (c) => {
        const again = planNotifications(c.planner);
        expect(again.slots).toEqual(c.plan.slots);
      },
    },
  ];

  it("has a row for every CP3 fixture with a notification state", () => {
    const covered = new Set(rows.map((row) => row.id));
    const missing = cp3
      .map((fixture) => fixture.id)
      .filter((id) => !covered.has(id) && !["v4-unmemorized-similar-pair", "v4-mixed-version-grace", "wp06-milestone-evening-late-bed"].includes(id));
    expect(missing).toEqual([]);
  });

  for (const row of rows) {
    it(row.id, () => row.check(caseFor(row.id)));
  }
});

describe("the second sitting for review (REMIND-07)", () => {
  const MAGHRIB: ReminderAnchor = { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 };
  const clockAt = (minutes: number): ReminderAnchor => ({ kind: "clock", minutes });
  const withReview = (reviewAnchor: ReminderAnchor = MAGHRIB, extra: Omit<Partial<ReminderPrefs>, "types"> & { types?: Partial<ReminderPrefs["types"]> } = {}) =>
    prefsWith({ reviewAnchor, ...extra });
  const left = () => true;
  const habitOf = (statuses: Record<LocalDate, DayStatus>, pause: { start: LocalDate; end: LocalDate } | null = null) => ({ days: days(statuses), pause });
  /** Five done days to yesterday and today's minimum met. */
  const doneToday = habitOf({ ...streak(5), [TODAY]: "done" });
  /** A one-day streak after the first week, which has no evening reminder, so later dates have room for the review reminder. */
  const oneDay = habitOf(oneDayAfterFirstWeek());
  const on = (result: ReturnType<typeof planNotifications>, date: LocalDate = TODAY) => summary(result).filter((line) => line.startsWith(date));
  const reviews = (result: ReturnType<typeof planNotifications>) => result.slots.filter((slot) => slot.type === "review_reminder");

  it("stays due after today's minimum while review is left, at the time the user chose", () => {
    const result = planNotifications(input({ prefs: withReview(), habit: doneToday, reviewLeft: left, now: RIYADH.at(TODAY, 9 * 60) }));
    expect(on(result)).toEqual([`${TODAY} 18:20 review_reminder`]);
    const slot = reviews(result).find((item) => item.localDate === TODAY)!;
    expect(slot.route).toBe("wird");
    expect(slot.vars.reviewLeft).toBe(1);
  });

  it("stays due after today's minimum during an open earn-back", () => {
    const habit = habitOf({ ...streak(10, -3, "excused"), [TODAY]: "done" });
    const now = RIYADH.at(TODAY, 9 * 60);
    expect(projectHabit(input({ habit }), TODAY, now).snapshot.headline.kind).toBe("earn_back");
    expect(on(planNotifications(input({ prefs: withReview(), habit, reviewLeft: left, now })))).toEqual([`${TODAY} 18:20 review_reminder`]);
  });

  it("sends nothing once today's review is finished, and keeps later dates' copy conditional", () => {
    const reviewLeft = (date: LocalDate) => date !== TODAY;
    // Tomorrow's streak is at risk; with the evening at-risk reminder off, the review reminder fits the cap.
    const prefs = withReview(MAGHRIB, { types: { streak_at_risk: false } });
    const result = planNotifications(input({ prefs, habit: doneToday, reviewLeft, now: RIYADH.at(TODAY, 9 * 60) }));
    expect(reviews(result).some((slot) => slot.localDate === TODAY)).toBe(false);
    const later = reviews(result).filter((slot) => slot.localDate > TODAY);
    expect(later.length).toBeGreaterThan(0);
    for (const slot of later) {
      expect(slot.vars.reviewLeft).toBeUndefined();
      expect(templateById(slot.templateId)?.needs).not.toContain("reviewLeft");
    }
  });

  it("is off without a plan, and off when the second sitting is off", () => {
    expect(reviews(planNotifications(input({ prefs: withReview(), habit: oneDay })))).toEqual([]);
    expect(reviews(planNotifications(input({ prefs: prefsWith({}), habit: oneDay, reviewLeft: left })))).toEqual([]);
  });

  it("sends nothing on an excused or paused day", () => {
    for (const status of ["excused", "paused"] as const) {
      const result = planNotifications(input({ prefs: withReview(), habit: habitOf({ ...streak(5), [TODAY]: status }), reviewLeft: left }));
      expect(on(result).filter((line) => line.endsWith("review_reminder"))).toEqual([]);
    }
    const paused = planNotifications(input({ prefs: withReview(), habit: habitOf(streak(5), { start: TODAY, end: addDays(TODAY, 2) }), reviewLeft: left }));
    expect(reviews(paused).filter((slot) => slot.localDate <= addDays(TODAY, 2))).toEqual([]);
  });

  it("sends a dormant user, a fresh start or someone who never recited no review reminder in the 7-day plan", () => {
    for (const statuses of [streak(3, -60), streak(3, -10), {}]) {
      expect(reviews(planNotifications(input({ prefs: withReview(), habit: habitOf(statuses), reviewLeft: left })))).toEqual([]);
    }
  });

  it("does not remind an open earn-back before today's minimum", () => {
    const habit = habitOf(streak(10, -3, "excused"));
    expect(reviews(planNotifications(input({ prefs: withReview(), habit, reviewLeft: left })))).toEqual([]);
  });

  it("is an extra beside the two wird reminders, and gives way when the day would reach 4 (3.5)", () => {
    const result = planNotifications(input({ prefs: withReview(), reviewLeft: left }));
    expect(on(result)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 18:20 review_reminder`, `${TODAY} 21:00 streak_at_risk`]);
    const withBedtime = planNotifications(
      input({ prefs: withReview(MAGHRIB, { types: { late_reminder: true } }), habit: habitOf(atStake()), reviewLeft: left }),
    );
    expect(on(withBedtime)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`, `${TODAY} 22:30 late_reminder`]);
    expect(withBedtime.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "cap" }));
  });

  it("sends one message when it falls within 30 minutes of the streak at risk, with the streak wording", () => {
    const result = planNotifications(input({ prefs: withReview(clockAt(20 * 60 + 45)), reviewLeft: left }));
    expect(on(result)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`]);
    expect(result.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "merged" }));
    // Without a streak at risk, the review reminder keeps its own time.
    const calm = planNotifications(input({ prefs: withReview(clockAt(20 * 60 + 45)), habit: oneDay, reviewLeft: left }));
    expect(on(calm)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 20:45 review_reminder`]);
  });

  it("plans nothing on a day its time is at or before the main sitting", () => {
    // The main time edited to equal the saved review time.
    const equal = planNotifications(input({ prefs: withReview(MAGHRIB, { anchor: MAGHRIB }), habit: doneToday, reviewLeft: left }));
    expect(reviews(equal)).toEqual([]);
    // An evening main with a review time that resolves earlier.
    const earlier = planNotifications(input({ prefs: withReview(MAGHRIB, { anchor: clockAt(20 * 60) }), habit: doneToday, reviewLeft: left }));
    expect(reviews(earlier)).toEqual([]);
  });

  it("merges with a main clock time within 30 minutes of its prayer time, and comes on its own once the minimum is met", () => {
    const prefs = withReview({ kind: "prayer", prayer: "dhuhr", offsetMinutes: 20 }, { anchor: clockAt(12 * 60 + 30) });
    const open = planNotifications(input({ prefs, habit: oneDay, reviewLeft: left }));
    expect(on(open)).toEqual([`${TODAY} 12:30 wird_reminder`]);
    expect(open.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "merged" }));
    const done = planNotifications(input({ prefs, habit: habitOf({ ...streak(1), [TODAY]: "done" }), reviewLeft: left, now: RIYADH.at(TODAY, 9 * 60) }));
    expect(on(done)).toEqual([`${TODAY} 12:50 review_reminder`]);
  });

  it("keeps its own time in Ramadan and merges with a Ramadan main time near it", () => {
    const prefs = withReview(clockAt(22 * 60), { ramadanAnchor: "after_taraweeh" });
    const ramadan = { isRamadan: () => true, reviewLeft: left };
    // After Taraweeh is Isha + 90 minutes, 21:30 with the fallback times, half an hour before the review time.
    const open = planNotifications(input({ prefs, habit: oneDay, ...ramadan }));
    expect(on(open)).toEqual([`${TODAY} 21:30 wird_reminder`]);
    const done = planNotifications(input({ prefs, habit: habitOf({ ...streak(1), [TODAY]: "done" }), now: RIYADH.at(TODAY, 9 * 60), ...ramadan }));
    expect(on(done)).toEqual([`${TODAY} 22:00 review_reminder`]);
  });

  it("is sent at its chosen time inside quiet hours", () => {
    const result = planNotifications(input({ prefs: withReview(clockAt(23 * 60 + 10)), habit: doneToday, reviewLeft: left, now: RIYADH.at(TODAY, 9 * 60) }));
    expect(on(result)).toEqual([`${TODAY} 23:10 review_reminder`]);
  });

  it("ranks below Friday al-Kahf, and merges with it when the two are close", () => {
    const friday = addDays(TODAY, 1);
    const kahf = { friday_kahf: true };
    // The main reminder already fired on Friday; al-Kahf takes the one extra place.
    const delivered = [{ type: "wird_reminder", templateId: "wird_reminder.9", localDate: friday, at: RIYADH.at(friday, 5 * 60 + 20) }];
    const capped = planNotifications(
      input({ prefs: withReview(MAGHRIB, { types: kahf }), habit: habitOf(oneDayAfterFirstWeek(0)), reviewLeft: left, delivered, now: RIYADH.at(friday, 6 * 60) }),
    );
    expect(on(capped, friday)).toEqual([`${friday} 09:00 friday_kahf`]);
    expect(capped.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: friday, reason: "cap" }));
    // With the minimum met and a review time at 09:15, one message is sent, with the Kahf wording.
    const near = planNotifications(
      input({ prefs: withReview(clockAt(9 * 60 + 15), { types: kahf }), habit: habitOf({ ...streak(5, 0), [friday]: "done" }), reviewLeft: left, now: RIYADH.at(friday, 6 * 60) }),
    );
    expect(on(near, friday)).toEqual([`${friday} 09:00 friday_kahf`]);
  });

  it("does not follow a main reminder already shown within 30 minutes, across replans", () => {
    // The main reminder fired at 07:40, the minimum was met at 07:50, and the review time is 08:00.
    const delivered = [{ type: "wird_reminder", templateId: "wird_reminder.9", localDate: TODAY, at: RIYADH.at(TODAY, 7 * 60 + 40) }];
    const prefs = withReview(clockAt(8 * 60), { anchor: clockAt(7 * 60 + 40) });
    const result = planNotifications(input({ prefs, habit: doneToday, reviewLeft: left, delivered, now: RIYADH.at(TODAY, 7 * 60 + 55) }));
    expect(reviews(result).filter((slot) => slot.localDate === TODAY)).toEqual([]);
    expect(result.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "merged" }));
  });
});

describe("planNotifications properties", () => {
  const statusArb = fc.constantFrom<DayStatus | null>(null, null, "done", "done", "done", "excused", "grace", "made_up");
  const historyArb = fc.array(statusArb, { minLength: 0, maxLength: 40 });
  const typesArb = fc.record({
    late_reminder: fc.boolean(),
    friday_kahf: fc.boolean(),
    makeup_window: fc.boolean(),
    streak_at_risk: fc.boolean(),
  });
  const anchorArb = fc.oneof(
    fc.record({
      kind: fc.constant("prayer" as const),
      prayer: fc.constantFrom("fajr" as const, "dhuhr" as const, "asr" as const, "maghrib" as const, "isha" as const),
      offsetMinutes: fc.integer({ min: 0, max: 120 }),
    }),
    fc.record({ kind: fc.constant("clock" as const), minutes: fc.integer({ min: 0, max: 1439 }) }),
  );
  const scenarioArb = fc.record({
    history: historyArb,
    types: typesArb,
    anchor: anchorArb,
    nowMinutes: fc.integer({ min: 0, max: 1439 }),
    withPrayers: fc.boolean(),
    backoff: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
    clock: fc.constantFrom(RIYADH, LONDON, NEW_YORK),
    deliveredToday: fc.array(fc.constantFrom<NotificationType>("wird_reminder", "remind_later", "friday_kahf", "streak_at_risk"), {
      maxLength: 3,
    }),
    followUp: fc.boolean(),
  });

  type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

  function build(scenario: Scenario): PlannerInput {
    const { clock } = scenario;
    const record: Record<LocalDate, DayStatus> = {};
    scenario.history.forEach((status, index) => {
      if (status) record[addDays(TODAY, -scenario.history.length + index)] = status;
    });
    const now = clock.at(TODAY, scenario.nowMinutes);
    const base = input({
      clock,
      now,
      prefs: prefsWith({ anchor: scenario.anchor, types: scenario.types }),
      prayers: scenario.withPrayers ? prayerTimes(clock, WINTER) : () => null,
      habit: { days: days(record), pause: null },
      backoff: scenario.backoff,
      delivered: scenario.deliveredToday.map((type, index) => ({
        type,
        templateId: `${type}.${index + 2}`,
        localDate: TODAY,
        at: new Date(now.getTime() - (index + 1) * 60_000),
      })),
      random: () => 0.5,
    });
    const followUpAt = new Date(now.getTime() + 60 * 60_000);
    if (!scenario.followUp || clock.dateOf(followUpAt) !== TODAY) return base;
    const fingerprint = streakFingerprint(projectHabit(base, TODAY, now).snapshot);
    return { ...base, remindLater: { at: followUpAt.toISOString(), local_date: TODAY, fingerprint } };
  }

  it("never plans past the 3.5 caps, follow-ups and what already fired included", () => {
    // 2 wird-type, 1 bedtime, 1 extra (al-Kahf, the second sitting), and 3 in all. A merged al-Kahf
    // is the morning cue, so it counts as wird-type.
    const bucket = (type: string, templateId: string) =>
      type === "late_reminder"
        ? "bedtime"
        : type === "review_reminder" || (type === "friday_kahf" && templateId !== "notifTKahfMerged")
          ? "extra"
          : "wird";
    const caps = { wird: 2, bedtime: 1, extra: 1 } as const;
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const plannerInput = build(scenario);
        const result = planNotifications(plannerInput);
        const dates = new Set(result.slots.map((slot) => slot.localDate));
        for (const date of dates) {
          const fired = plannerInput.delivered.filter((item) => item.localDate === date);
          const planned = result.slots.filter((slot) => slot.localDate === date);
          expect(planned.length).toBeLessThanOrEqual(Math.max(0, 3 - fired.length));
          for (const name of ["wird", "bedtime", "extra"] as const) {
            const used = fired.filter((item) => bucket(item.type, item.templateId) === name).length;
            const more = planned.filter((slot) => bucket(slot.type, slot.templateId) === name).length;
            expect({ name, more: more <= Math.max(0, caps[name] - used) }).toEqual({ name, more: true });
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("never plans two wird-type notifications within 3 hours, or any two within 30 minutes (3.4)", () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = planNotifications(build(scenario));
        for (const slot of result.slots) {
          for (const other of result.slots) {
            if (other === slot || other.localDate !== slot.localDate) continue;
            const gap = Math.abs(other.at.getTime() - slot.at.getTime());
            const pair = new Set([slot.type, other.type]);
            if (pair.has("streak_at_risk") && pair.has("late_reminder")) {
              expect(gap).toBeGreaterThanOrEqual(90 * 60_000);
              continue;
            }
            expect(gap).toBeGreaterThan(30 * 60_000);
            const morning = ["wird_reminder", "makeup_window", "grace_used", "comeback", "quiet_notice"];
            if (pair.has("streak_at_risk") && morning.some((type) => pair.has(type as NotificationType))) {
              expect(gap).toBeGreaterThanOrEqual(3 * 60 * 60_000);
            }
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("sends the at-risk reminder after Isha and before quiet hours when prayer times are set (5.8.2, NOT-08)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 17 * 60, max: 22 * 60 + 20 }),
        fc.integer({ min: 3 * 60, max: 6 * 60 + 30 }),
        fc.constantFrom(RIYADH, LONDON, NEW_YORK),
        (isha, fajr, clock) => {
          const prayers = prayerTimes(clock, { ...WINTER, fajr, isha });
          const times = buildDayTimes({ clock, prayers, anchor: DEFAULT_REMINDER_PREFS.anchor, ramadanAnchor: null, isRamadan: () => false }, TODAY);
          const ishaAt = prayers(TODAY).isha.getTime();
          expect(times.atRiskAt.getTime()).toBeGreaterThan(ishaAt);
          expect(times.atRiskAt.getTime()).toBeLessThan(times.quietStartsAt.getTime());
          expect(times.quietStartsAt.getTime()).toBe(ishaAt + 60 * 60_000);
          expect(times.quietEndsAt.getTime()).toBe(prayers(TODAY).fajr.getTime() - 30 * 60_000);
          expect(isQuietAt(times, times.atRiskAt)).toBe(false);
        },
      ),
    );
  });

  it("never plans inside the quiet night except at a time the user chose (3.6)", () => {
    fc.assert(
      fc.property(scenarioArb, fc.constantFrom(22 * 60, 23 * 60, 30, 90), (scenario, sleepMinutes) => {
        const plannerInput = { ...build(scenario), sleepMinutes };
        for (const slot of planNotifications(plannerInput).slots) {
          const times = engagementTimes(engagementClockOf(plannerInput), slot.localDate);
          if (slot.at.getTime() === times.anchorAt.getTime()) continue;
          expect({ type: slot.type, quiet: inQuietNight(times, slot.at) }).toEqual({ type: slot.type, quiet: false });
          // The bedtime reminder and Later come before R_day by construction (3.6).
          if (slot.type === "late_reminder" || slot.type === "remind_later") {
            expect(slot.at.getTime()).toBeLessThanOrEqual(times.sleepDayAt.getTime() - 30 * 60_000);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("never reminds about the wird on a day already covered, and keeps each slot in the future and on its own date", () => {
    fc.assert(
      fc.property(scenarioArb, fc.constantFrom<DayStatus>("done", "excused"), (scenario, todayStatus) => {
        const plannerInput = build(scenario);
        const habit = { days: [...plannerInput.habit.days, { localDate: TODAY, status: todayStatus, fullMet: false }], pause: null };
        const result = planNotifications({ ...plannerInput, habit });
        // A day already done is not set aside: yesterday's open make-up may still be reminded when
        // another device recorded today while yesterday is makeable here (STR-07). An excused day
        // gets nothing about the wird.
        for (const slot of result.slots) {
          expect(slot.at.getTime()).toBeGreaterThan(plannerInput.now.getTime());
          expect(plannerInput.clock.dateOf(slot.at)).toBe(slot.localDate);
          if (slot.localDate !== TODAY || !WIRD_TYPES.has(slot.type)) continue;
          const headline = projectHabit({ ...plannerInput, habit }, TODAY, slot.at).snapshot.headline.kind;
          expect({ type: slot.type, todayStatus, headline }).toEqual({ type: "makeup_window", todayStatus: "done", headline: "make_up_open" });
        }
      }),
      { numRuns: 150 },
    );
  });

  it("is deterministic for the same input", () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const first = planNotifications(build(scenario));
        const second = planNotifications(build(scenario));
        expect(second.slots).toEqual(first.slots);
      }),
      { numRuns: 50 },
    );
  });
});

describe("the 14-day horizon and standby buckets (3.13)", () => {
  const everything = prefsWith({
    reviewAnchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
    types: { late_reminder: true, friday_kahf: true },
  });

  it("plans 14 days, never past the iOS limit of 64 pending notifications", () => {
    expect(PLAN_HORIZON_DAYS).toBe(14);
    const result = planNotifications(
      input({
        prefs: everything,
        prayers: prayerTimes(RIYADH, WINTER),
        habit: { days: days(atStake()), pause: null },
        remindLater: null,
        reviewLeft: () => true,
      }),
    );
    const dates = new Set(result.slots.map((slot) => slot.localDate));
    // Two Fridays, so al-Kahf comes in the second week too, and nothing past day 14.
    const fridays = result.slots.filter((slot) => slot.type === "friday_kahf" || slot.templateId === "notifTKahfMerged");
    expect(new Set(fridays.map((slot) => slot.localDate)).size).toBe(2);
    expect([...dates].sort().at(-1)! <= addDays(TODAY, 13)).toBe(true);
    expect([...dates].some((date) => date >= addDays(TODAY, 7))).toBe(true);
    // 3.5 caps 3 a day, so 14 days hold at most 42, plus one Later.
    expect(result.slots.length).toBeLessThanOrEqual(3 * 14 + 1);
    expect(3 * PLAN_HORIZON_DAYS + 1).toBeLessThan(IOS_PENDING_LIMIT);
    for (const date of dates) expect(result.slots.filter((slot) => slot.localDate === date).length).toBeLessThanOrEqual(3);
  });

  it("plans only each day's first wird reminder in the Restricted bucket, and the full plan in Rare", () => {
    const base = { prefs: everything, prayers: prayerTimes(RIYADH, WINTER), habit: { days: days(streak(12)), pause: null } };
    const full = planNotifications(input(base));
    const rare = planNotifications(input({ ...base, standby: "rare" }));
    expect(summary(rare)).toEqual(summary(full));
    const restricted = planNotifications(input({ ...base, standby: "restricted" }));
    const byDate = new Map<string, string[]>();
    for (const slot of restricted.slots) byDate.set(slot.localDate, [...(byDate.get(slot.localDate) ?? []), slot.type]);
    const cueDates = new Set(full.slots.filter((slot) => WIRD_TYPES.has(slot.type)).map((slot) => slot.localDate));
    expect(new Set(byDate.keys())).toEqual(cueDates);
    expect([...cueDates].some((date) => date >= addDays(TODAY, 7))).toBe(true);
    for (const types of byDate.values()) expect(types).toHaveLength(1);
    // The one kept is the day's first wird reminder in the full plan: the morning cue.
    for (const [date, types] of byDate) {
      const first = full.slots.find((slot) => slot.localDate === date && WIRD_TYPES.has(slot.type));
      expect(types[0]).toBe(first?.type);
    }
    expect(restricted.skipped.some((slot) => slot.reason === "standby" && slot.type === "streak_at_risk")).toBe(true);
    // An extra (al-Kahf alone on a Friday) gives way too.
    expect(full.slots.some((slot) => slot.templateId === "notifTKahf1" || slot.templateId === "notifTKahf2")).toBe(true);
    expect(restricted.slots.some((slot) => slot.templateId === "notifTKahf1" || slot.templateId === "notifTKahf2")).toBe(false);
  });
});
