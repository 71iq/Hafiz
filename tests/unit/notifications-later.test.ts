/**
 * Engagement 2.8.1, D-40: the Later point rule that Home, the notification action and the native
 * receiver share, the cap rule for the Later action, and the offer the native receiver reads.
 */
import { engagementTimes } from "@/lib/engagement/clock";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { laterFallbackMarks, laterPointAt, laterPreferredPoints } from "@/lib/notifications/later";
import { buildLaterOffer, laterLabel, parseLaterLog } from "@/lib/notifications/later-offer";
import { homeLaterPoint } from "@/lib/engagement/home-load";
import { engagementClockOf, laterHasRoom, planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { renderNotification } from "@/lib/notifications/templates";
import { DEFAULT_REMINDER_PREFS, type PlannedSlot } from "@/lib/notifications/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import type { DayClock } from "@/lib/notifications/clock";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
const TODAY: LocalDate = "2026-11-12";
const WINTER = {
  fajr: 4 * 60 + 50,
  sunrise: 6 * 60 + 10,
  dhuhr: 11 * 60 + 45,
  asr: 14 * 60 + 50,
  maghrib: 17 * 60,
  isha: 18 * 60 + 30,
};

function prayerTimes(clock: DayClock) {
  return (date: LocalDate): DayPrayerTimes => ({
    fajr: clock.at(date, WINTER.fajr),
    sunrise: clock.at(date, WINTER.sunrise),
    dhuhr: clock.at(date, WINTER.dhuhr),
    asr: clock.at(date, WINTER.asr),
    maghrib: clock.at(date, WINTER.maghrib),
    isha: clock.at(date, WINTER.isha),
  });
}

function streak(count: number): HabitDay[] {
  return Array.from({ length: count }, (_, index) => ({
    localDate: addDays(TODAY, -1 - index),
    status: "done" as const,
    fullMet: false,
  })).reverse();
}

function input(overrides: Partial<PlannerInput> = {}): PlannerInput {
  return {
    now: RIYADH.at(TODAY, 3 * 60),
    clock: RIYADH,
    prefs: DEFAULT_REMINDER_PREFS,
    prayers: () => null,
    isRamadan: () => false,
    isRamadanStart: () => false,
    habit: { days: streak(5), pause: null },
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

const minutes = (value: Date) => RIYADH.minutesOf(value);
const hm = (value: number) => RIYADH.at(TODAY, value);
const timesOf = (planner: PlannerInput) => engagementTimes(engagementClockOf(planner), TODAY);

describe("the Later point (2.8.1)", () => {
  const prayerAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 10 } as const;

  it("honors a chosen backup before prayers, then falls back when it has passed or is too late", () => {
    const planner = input({ prayers: prayerTimes(RIYADH) });
    const when = { now: hm(9 * 60), times: timesOf(planner), prayers: planner.prayers(TODAY), anchor: prayerAnchor };
    const backupAt = hm(18 * 60);
    expect(laterPointAt({ ...when, backupAt })).toEqual({ at: backupAt, prayer: null });
    expect(laterPreferredPoints({ ...when, backupAt })[0]).toEqual({ at: backupAt, prayer: null });
    expect(laterPointAt({ ...when, backupAt: hm(8 * 60) })).toEqual(laterPointAt(when));
    expect(laterPointAt({ ...when, backupAt: hm(23 * 60) })).toEqual(laterPointAt(when));
  });

  it("is the next prayer after now plus the anchor's offset", () => {
    const planner = input({ prayers: prayerTimes(RIYADH) });
    const point = laterPointAt({
      now: hm(9 * 60),
      times: timesOf(planner),
      prayers: planner.prayers(TODAY),
      anchor: prayerAnchor,
    });
    expect(point && [minutes(point.at), point.prayer]).toEqual([11 * 60 + 55, "dhuhr"]);
    // Every prayer point still ahead, for the native offer.
    expect(
      laterPreferredPoints({
        now: hm(9 * 60),
        times: timesOf(planner),
        prayers: planner.prayers(TODAY),
        anchor: prayerAnchor,
      }).map((item) => item.prayer),
    ).toEqual(["dhuhr", "asr", "maghrib", "isha"]);
  });

  it("is two hours on, at the next 5-minute mark, without prayer times or once the last prayer passed", () => {
    const planner = input();
    const point = laterPointAt({
      now: hm(9 * 60 + 2),
      times: timesOf(planner),
      prayers: null,
      anchor: DEFAULT_REMINDER_PREFS.anchor,
    });
    expect(point && [minutes(point.at), point.prayer]).toEqual([11 * 60 + 5, null]);
    const withPrayers = input({ prayers: prayerTimes(RIYADH) });
    const late = laterPointAt({
      now: hm(19 * 60),
      times: timesOf(withPrayers),
      prayers: withPrayers.prayers(TODAY),
      anchor: prayerAnchor,
    });
    expect(late && [minutes(late.at), late.prayer]).toEqual([21 * 60, null]);
  });

  it("never lands after R_day − 30 min or in the quiet night, and is none when no point remains", () => {
    // R is 23:00: 20:31 + 2 h passes 22:30.
    const planner = input();
    expect(
      laterPointAt({
        now: hm(20 * 60 + 31),
        times: timesOf(planner),
        prayers: null,
        anchor: DEFAULT_REMINDER_PREFS.anchor,
      }),
    ).toBeNull();
    expect(
      laterPointAt({
        now: hm(20 * 60 + 30),
        times: timesOf(planner),
        prayers: null,
        anchor: DEFAULT_REMINDER_PREFS.anchor,
      })?.at,
    ).toEqual(hm(22 * 60 + 30));
    // 02:00 + 2 h is still in last night's quiet night, which ends at W.
    expect(
      laterPointAt({ now: hm(2 * 60), times: timesOf(planner), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor }),
    ).toBeNull();
    const marks = laterFallbackMarks(timesOf(planner), hm(9 * 60 + 2));
    expect(minutes(marks[0])).toBe(11 * 60 + 5);
    expect(minutes(marks.at(-1)!)).toBe(22 * 60 + 30);
    expect(
      marks.every((mark, index) => index === 0 || mark.getTime() - marks[index - 1].getTime() === 5 * 60_000),
    ).toBe(true);
  });
});

describe("the Later point while yesterday's make-up is open (STR-07)", () => {
  const prayerAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 15 } as const;

  it("never lands at or after the make-up cutoff from the make-up reminder at C − 90", () => {
    // With prayer times the cutoff is Dhuhr, 11:45; the make-up reminder comes at 10:15.
    const planner = input({ prayers: prayerTimes(RIYADH) });
    const times = timesOf(planner);
    expect(minutes(times.cutoffToday)).toBe(WINTER.dhuhr);
    const from = { now: hm(10 * 60 + 15), times, prayers: planner.prayers(TODAY), anchor: prayerAnchor, makeUpOpen: true };
    // Dhuhr + 15 min is past the cutoff, so the Later moves up to the last mark before C − 30.
    expect(laterPreferredPoints(from)).toEqual([]);
    const point = laterPointAt(from);
    expect(point && [minutes(point.at), point.prayer]).toEqual([11 * 60 + 15, null]);
    expect(point!.at.getTime()).toBeLessThan(times.cutoffToday.getTime());
    // A backup time after the limit waits too.
    expect(laterPointAt({ ...from, backupAt: hm(12 * 60) })?.at).toEqual(hm(11 * 60 + 15));
    // Under 30 minutes from C − 30, no Later remains.
    expect(laterPointAt({ ...from, now: hm(10 * 60 + 50) })).toBeNull();
    // Without the make-up the day's points stand.
    expect(laterPointAt({ ...from, makeUpOpen: false })?.prayer).toBe("dhuhr");
    // Without prayer times the cutoff is 12:30: from 11:00, two hours on is 13:00, so 12:00.
    const plain = input();
    const at = laterPointAt({ now: hm(11 * 60), times: timesOf(plain), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor, makeUpOpen: true });
    expect(at && minutes(at.at)).toBe(12 * 60);
  });

  it("limits Home's Later the same way", () => {
    const planner = input({ prayers: prayerTimes(RIYADH) });
    const home = homeLaterPoint({
      now: hm(10 * 60 + 15),
      times: timesOf(planner),
      prayers: planner.prayers(TODAY),
      anchor: prayerAnchor,
      makeUpOpen: true,
      language: "en",
    });
    expect(home && [minutes(home.at), home.prayerName]).toEqual([11 * 60 + 15, null]);
  });
});

describe("the Later action's room in the caps (3.5)", () => {
  it("is offered from the day's first wird reminder and not from its second", () => {
    const planner = input();
    const plan = planNotifications(planner);
    const today = plan.slots.filter((slot) => slot.localDate === TODAY);
    expect(today.map((slot) => slot.type)).toEqual(["wird_reminder", "streak_at_risk"]);
    expect(laterHasRoom(planner, plan.slots, today[0])).toBe(true);
    expect(laterHasRoom(planner, plan.slots, today[1])).toBe(false);
    // Once the morning was shown, the evening is the second either way.
    const shown = input({
      delivered: [{ type: "wird_reminder", templateId: today[0].templateId, localDate: TODAY, at: today[0].at }],
    });
    expect(laterHasRoom(shown, plan.slots, today[1])).toBe(false);
  });
});

describe("the native Later offer (D-40)", () => {
  const render = (slot: PlannedSlot) => {
    const { title, body } = renderNotification(slot, "en", () => null);
    return { title, body, publicTitle: null, contentKey: `${slot.type}|${slot.at.getTime()}|${body}` };
  };

  it("serializes the preferred backup first for a closed-app tap, with prayers still available after it", () => {
    const planner = input({
      now: hm(9 * 60), prayers: prayerTimes(RIYADH),
      prefs: { ...DEFAULT_REMINDER_PREFS, backup: 18 * 60 },
    });
    const offer = buildLaterOffer({ planner, log: [], scheduled: [], language: "en", showNumbers: true, render });
    expect(offer.points[0]).toMatchObject({ at: hm(18 * 60).getTime(), prayer: null });
    expect(offer.points.slice(1).some(point => point.prayer === "isha")).toBe(true);
  });

  it("carries each prayer point and the fallback's marks with the Later text and the evening the caps drop", () => {
    const planner = input({
      now: hm(9 * 60),
      prayers: prayerTimes(RIYADH),
      prefs: { ...DEFAULT_REMINDER_PREFS, anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 0 } },
      delivered: [{ type: "wird_reminder", templateId: "notifTWirdP1", localDate: TODAY, at: hm(WINTER.fajr) }],
    });
    const base = planNotifications(planner);
    const evening = base.slots.find((slot) => slot.type === "streak_at_risk" && slot.localDate === TODAY)!;
    expect(evening).toBeDefined();
    const scheduled = [
      {
        osId: "os-evening",
        data: {
          source: "hafiz-reminder" as const,
          logId: "log-evening",
          type: evening.type,
          localDate: TODAY,
          route: "wird" as const,
          at: evening.at.getTime(),
          contentKey: "k",
        },
      },
    ];
    const offer = buildLaterOffer({ planner, log: [], scheduled, language: "en", showNumbers: true, render });
    expect(offer).toMatchObject({
      version: 1,
      date: TODAY,
      from: RIYADH.at(TODAY, 0).getTime(),
      until: RIYADH.at(addDays(TODAY, 1), 0).getTime(),
      gateMs: 30 * 60_000,
      waiting: null,
    });
    expect(offer.points.map((point) => [minutes(new Date(point.at)), point.prayer])).toEqual([
      [WINTER.dhuhr, "dhuhr"],
      [WINTER.asr, "asr"],
      [WINTER.maghrib, "maghrib"],
      [WINTER.isha, "isha"],
    ]);
    for (const point of offer.points) {
      expect(point.title).toBe("Your reminder");
      expect(point.body.length).toBeGreaterThan(0);
      // The morning was shown, so the Later takes the evening's place in the wird cap (3.5). After
      // Isha the evening falls within 30 minutes of the Later: the collision drops it in the plan, and
      // the gate the receiver raises to Later + 30 min keeps it from showing.
      const nearEvening = Math.abs(point.at - evening.at.getTime()) < 30 * 60_000;
      expect([point.prayer, point.drops]).toEqual([point.prayer, nearEvening ? [] : ["os-evening"]]);
      expect(point.key).toBe(`remind_later|${point.at}|${point.body}`);
    }
    expect(offer.points[0].label).toBe("Later: 11:45 AM");
    // The fallback words no time, so one text serves every mark from 11:00 to 22:30.
    expect(offer.fallback).not.toBeNull();
    expect(offer.fallback!.body).not.toMatch(/\d:\d\d|after/i);
    expect(minutes(new Date(offer.fallback!.marks[0].at))).toBe(11 * 60);
    expect(offer.fallback!.marks.at(-1)!.label).toBe("Later: 10:30 PM");
    expect(offer.fallback!.marks.every((mark) => mark.key === `remind_later|${mark.at}|${offer.fallback!.body}`)).toBe(
      true,
    );
  });

  it("words a prayer point after its prayer and offers nothing once a Later was asked today", () => {
    const planner = input({ now: hm(9 * 60), prayers: prayerTimes(RIYADH) });
    const offer = buildLaterOffer({ planner, log: [], scheduled: [], language: "en", showNumbers: true, render });
    expect(offer.points.length).toBeGreaterThan(0);
    // 8.2.10 Z2 and P2 ("After {{prayer}}") are eligible only at a point that follows that prayer.
    const atDhuhr = planNotifications({
      ...planner,
      horizonDays: 1,
      remindLater: {
        at: new Date(offer.points[0].at).toISOString(),
        local_date: TODAY,
        fingerprint: offer.fingerprint,
        prayer: "dhuhr",
      },
    }).slots.find((slot) => slot.type === "remind_later")!;
    expect(atDhuhr.vars.prayer).toBe("dhuhr");
    expect(renderNotification({ ...atDhuhr, templateId: "notifTLaterP2" }, "en", () => null).body).toBe(
      "After Dhuhr: your wird is ready.",
    );
    const used = buildLaterOffer({
      planner: { ...planner, remindLater: { at: hm(11 * 60 + 45).toISOString(), local_date: TODAY, fingerprint: "f" } },
      log: [],
      scheduled: [],
      language: "en",
      showNumbers: true,
      planned: hm(11 * 60 + 45),
      render,
    });
    expect(used.points).toEqual([]);
    expect(used.fallback).toBeNull();
    expect(used.waiting).toEqual({
      from: used.from,
      until: used.until,
      at: hm(11 * 60 + 45).getTime(),
      label: "Later: 11:45 AM",
    });
    // The note follows the plan: a stored request the run's plan dropped shows none.
    expect(
      buildLaterOffer({
        planner: { ...planner, remindLater: { at: hm(11 * 60 + 45).toISOString(), local_date: TODAY, fingerprint: "f" } },
        log: [],
        scheduled: [],
        language: "en",
        showNumbers: true,
        planned: null,
        render,
      }).waiting,
    ).toBeNull();
    const logged = buildLaterOffer({
      planner,
      log: [{ type: "remind_later", local_date: TODAY }],
      scheduled: [],
      language: "en",
      showNumbers: true,
      render,
    });
    expect(logged.points).toEqual([]);
  });

  it("offers nothing on a done day, with reminders off, or with Later off", () => {
    const done = input({
      now: hm(9 * 60),
      habit: { days: [...streak(5), { localDate: TODAY, status: "done", fullMet: false }], pause: null },
    });
    expect(
      buildLaterOffer({ planner: done, log: [], scheduled: [], language: "en", showNumbers: true, render }),
    ).toMatchObject({ points: [], fallback: null });
    const off = input({ now: hm(9 * 60), prefs: { ...DEFAULT_REMINDER_PREFS, enabled: false } });
    expect(
      buildLaterOffer({ planner: off, log: [], scheduled: [], language: "en", showNumbers: true, render }).fallback,
    ).toBeNull();
    const laterOff = input({
      now: hm(9 * 60),
      prefs: { ...DEFAULT_REMINDER_PREFS, types: { ...DEFAULT_REMINDER_PREFS.types, remind_later: false } },
    });
    expect(
      buildLaterOffer({ planner: laterOff, log: [], scheduled: [], language: "en", showNumbers: true, render })
        .fallback,
    ).toBeNull();
  });

  it("labels in Arabic digits, and leaves the label empty with Show numbers off (WIDGET-07)", () => {
    expect(laterLabel(hm(18 * 60 + 35), RIYADH, "ar", true)).toBe("لاحقًا: ٦:٣٥ م");
    expect(laterLabel(hm(18 * 60 + 35), RIYADH, "en", false)).toBe("");
  });

  it("reads the receiver's log, keeping the ids of entries it cannot parse so they are acknowledged", () => {
    const good = {
      logId: "a",
      osId: "o",
      at: 1,
      date: TODAY,
      templateId: "notifTLaterP1",
      fingerprint: "f",
      source: "widget",
      tappedAt: 0,
    };
    const posted = { logId: "c", kind: "posted", fromLogId: "notif-1", postedAt: 5 };
    const { entries, posted: notes, ids } = parseLaterLog(JSON.stringify([good, { logId: "b", at: "bad" }, 7, posted]));
    expect(entries.map((entry) => entry.logId)).toEqual(["a"]);
    expect(notes).toEqual([posted]);
    expect(ids).toEqual(["a", "b", "c"]);
    expect(parseLaterLog("not json")).toEqual({ entries: [], posted: [], ids: [] });
  });
});
