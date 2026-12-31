import * as fc from "fast-check";
import { engagementTimes } from "@/lib/engagement/clock";
import { monthGoalForSettings, type MonthGoal } from "@/lib/engagement/month";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import type { DayClock } from "@/lib/notifications/clock";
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
import { DEFAULT_REMINDER_PREFS, WIRD_TYPES, type NotificationType, type ReminderAnchor, type ReminderPrefs } from "@/lib/notifications/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { buildCase, loadFixtures, wp03HabitInputs, type Case } from "@/tests/jest/engagement-lifecycle";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
const LONDON = zonedClock("Europe/London");
const NEW_YORK = zonedClock("America/New_York");
const TODAY: LocalDate = "2026-11-12"; // Thursday
const WINTER = { fajr: 290, sunrise: 370, dhuhr: 705, asr: 890, maghrib: 1020, isha: 1110 };

const days = (statuses: Record<LocalDate, DayStatus>): HabitDay[] =>
  Object.entries(statuses).sort(([a], [b]) => (a < b ? -1 : 1)).map(([localDate, status]) => ({ localDate, status, fullMet: false }));
const streak = (count: number, endOffset = -1, status: DayStatus = "done"): Record<LocalDate, DayStatus> =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [addDays(TODAY, endOffset - i), status]));
const atStake = (): Record<LocalDate, DayStatus> => ({ ...streak(5, -6), [addDays(TODAY, -5)]: "grace", [addDays(TODAY, -4)]: "grace", ...streak(3) });
const oneDayAfterFirstWeek = (endOffset = -1): Record<LocalDate, DayStatus> => ({ ...streak(10, -30), ...streak(1, endOffset) });
const prefsWith = (o: Omit<Partial<ReminderPrefs>, "types"> & { types?: Partial<ReminderPrefs["types"]> } = {}): ReminderPrefs => ({
  ...DEFAULT_REMINDER_PREFS, ...o, types: { ...DEFAULT_REMINDER_PREFS.types, ...(o.types ?? {}) },
});
const input = (o: Partial<PlannerInput> = {}): PlannerInput => {
  const clock = o.clock ?? RIYADH;
  return {
    now: clock.at(TODAY, 180), clock, prefs: DEFAULT_REMINDER_PREFS, prayers: () => null,
    isRamadan: () => false, isRamadanStart: () => false, habit: { days: days(streak(5)), pause: null },
    minimum: { pages: 1, minutes: 5 }, weekStart: 1, backoff: 0, delivered: [], remindLater: null, facts: () => ({}), random: () => 0, ...o,
  };
};
const summary = (res: ReturnType<typeof planNotifications>, clock: DayClock = RIYADH) =>
  res.slots.map((s) => `${s.localDate} ${String(Math.floor(clock.minutesOf(s.at) / 60)).padStart(2, "0")}:${String(clock.minutesOf(s.at) % 60).padStart(2, "0")} ${s.type}`);
const onDate = (res: ReturnType<typeof planNotifications>, date: LocalDate = TODAY, clock: DayClock = RIYADH) =>
  summary(res, clock).filter((l) => l.startsWith(date));
const todayOf = (res: ReturnType<typeof planNotifications>, type: NotificationType) =>
  res.slots.find((s) => s.localDate === TODAY && s.type === type);
const familyOf = (slot: { templateId: string } | undefined) => (slot ? templateById(slot.templateId)?.family : undefined);
const titleOf = (slot: { type: NotificationType; templateId: string; vars: Readonly<Record<string, string | number>> }) =>
  renderNotification(slot, "en", () => null).title;
const prayerTimes = (clock: DayClock, m: Record<"fajr" | "sunrise" | "dhuhr" | "asr" | "maghrib" | "isha", number>) =>
  (date: LocalDate): DayPrayerTimes => ({ fajr: clock.at(date, m.fajr), sunrise: clock.at(date, m.sunrise), dhuhr: clock.at(date, m.dhuhr), asr: clock.at(date, m.asr), maghrib: clock.at(date, m.maghrib), isha: clock.at(date, m.isha) });

describe("planNotifications core rules", () => {
  it("plans open/missed/rest/covered days, prayer times, quiet windows, DST & Ramadan anchors", () => {
    const base = planNotifications(input());
    expect(summary(base).slice(0, 2)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`]);
    const tomorrow = addDays(TODAY, 1);
    expect(onDate(base, tomorrow)).toEqual([`${tomorrow} 05:20 makeup_window`, `${tomorrow} 21:00 streak_at_risk`]);

    const rest = { weekdays: [5 as const], from: "2026-01-01", previous: null };
    expect(planNotifications(input({ habit: { days: days(streak(5)), pause: null, rest } })).slots.filter((s) => s.localDate === tomorrow && WIRD_TYPES.has(s.type))).toEqual([]);
    expect(planNotifications(input({ habit: { days: days({ ...streak(5), [tomorrow]: "excused" }), pause: null } })).slots.filter((s) => s.localDate === tomorrow && WIRD_TYPES.has(s.type))).toEqual([]);

    for (const status of ["done", "excused", "paused"] as const) {
      expect(planNotifications(input({ habit: { days: days({ ...streak(5), [TODAY]: status }), pause: null } })).slots.filter((s) => s.localDate === TODAY && WIRD_TYPES.has(s.type))).toEqual([]);
    }

    expect(summary(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 1200 } }), habit: { days: days(streak(5, -2)), pause: null } })))[0]).toBe(`${TODAY} 11:00 makeup_window`);

    const lateIsha = planNotifications(input({ prayers: prayerTimes(RIYADH, { ...WINTER, isha: 1290 }), habit: { days: days(streak(5, -2)), pause: null } }));
    expect(onDate(lateIsha)).toEqual([`${TODAY} 05:10 makeup_window`, `${TODAY} 21:00 streak_at_risk`]);
    expect(lateIsha.slots[0].vars.cutoff).toBe("dhuhr");

    const wp = prayerTimes(RIYADH, WINTER);
    const wPlan = planNotifications(input({ prayers: wp }));
    expect(summary(wPlan)).toContain(`${TODAY} 18:50 streak_at_risk`);
    expect(summary(wPlan)).not.toContain(`${TODAY} 21:00 streak_at_risk`);
    const eve20 = prefsWith({ anchor: { kind: "clock", minutes: 1200 } });
    expect(summary(planNotifications(input({ prefs: eve20, prayers: wp })))).toContain(`${TODAY} 20:00 wird_reminder`);
    expect(summary(planNotifications(input({ prefs: eve20 })))).toContain(`${TODAY} 20:00 wird_reminder`);

    const dt = (p: typeof wp | (() => null)) => buildDayTimes({ clock: RIYADH, prayers: p, anchor: DEFAULT_REMINDER_PREFS.anchor, ramadanAnchor: null, isRamadan: () => false }, TODAY);
    expect([isQuietAt(dt(wp), RIYADH.at(TODAY, 270)), isQuietAt(dt(() => null), RIYADH.at(TODAY, 270))]).toEqual([false, true]);
    expect([dt(wp).quietEndsAt, dt(wp).atRiskAt, dt(wp).quietStartsAt].map((a) => RIYADH.minutesOf(a))).toEqual([260, 1130, 1170]);
    expect([dt(() => null).quietEndsAt, dt(() => null).atRiskAt, dt(() => null).quietStartsAt].map((a) => RIYADH.minutesOf(a))).toEqual([300, 1260, 1380]);
    const early = prefsWith({ anchor: { kind: "clock", minutes: 270 } });
    expect(summary(planNotifications(input({ prefs: early, prayers: wp, now: RIYADH.at(TODAY, 0) })))).toContain(`${TODAY} 04:30 wird_reminder`);
    expect(summary(planNotifications(input({ prefs: early, now: RIYADH.at(TODAY, 0) })))).toContain(`${TODAY} 04:30 wird_reminder`);
    expect(summary(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 240 } }), now: RIYADH.at(TODAY, 60) })))).toContain(`${TODAY} 04:00 wird_reminder`);
    expect(summary(planNotifications(input({ prefs: prefsWith({ ramadanAnchor: "before_suhoor" }), prayers: wp, isRamadan: () => true, now: RIYADH.at(TODAY, 60) })))[0]).toBe(`${TODAY} 03:50 wird_reminder`);

    // Chosen 06:00 before W (sleep 01:30 -> W 06:30) still sets awake: 1 and works for new users.
    const lateWake = { prefs: prefsWith({ anchor: { kind: "clock", minutes: 360 } }), sleepMinutes: 90, showZayt: false };
    const wirdLW = planNotifications(input({ ...lateWake, habit: { days: days(streak(12)), pause: null } }));
    expect([summary(wirdLW)[0], wirdLW.slots[0].vars.awake, wirdLW.skipped.filter((s) => s.reason === "no_template")]).toEqual([`${TODAY} 06:00 wird_reminder`, 1, []]);
    const startLW = planNotifications(input({ ...lateWake, habit: { days: [], pause: null } }));
    expect([summary(startLW)[0], startLW.skipped.filter((s) => s.reason === "no_template")]).toEqual([`${TODAY} 06:00 wird_reminder`, []]);

    expect(planNotifications(input({ clock: LONDON, now: LONDON.at("2026-03-29", 0), habit: { days: [], pause: null }, horizonDays: 1 })).slots[0].at.toISOString()).toBe("2026-03-29T04:20:00.000Z");
    expect(planNotifications(input({ clock: NEW_YORK, now: NEW_YORK.at("2026-11-01", 0), habit: { days: [], pause: null }, horizonDays: 1 })).slots[0].at.toISOString()).toBe("2026-11-01T10:20:00.000Z");
    expect(planNotifications(input({ prefs: prefsWith({ enabled: false }) })).slots).toEqual([]);
    const noRisk = planNotifications(input({ prefs: prefsWith({ types: { streak_at_risk: false } }) }));
    expect([noRisk.slots.some((s) => s.type === "streak_at_risk"), noRisk.slots.some((s) => s.type === "wird_reminder")]).toEqual([false, true]);
  });

  it("handles evening eligibility, bedtime stake/caps/existingOnly, child profile, calm evenings & grace caps", () => {
    expect(planNotifications(input({ habit: { days: days(oneDayAfterFirstWeek()), pause: null } })).slots.filter((s) => s.localDate === TODAY).map((s) => s.type)).toEqual(["wird_reminder"]);

    const fw = planNotifications(input({ habit: { days: days(streak(1)), pause: null } }));
    const fwEve = todayOf(fw, "streak_at_risk")!;
    expect([summary({ ...fw, slots: [fwEve] }), familyOf(fwEve), fwEve.vars.dayOrd]).toEqual([[`${TODAY} 21:00 streak_at_risk`], "firstWeekEvening", 2]);
    expect([renderNotification(fwEve, "en", () => null).title, renderNotification(fwEve, "ar", () => null).title]).toEqual(["Day 2 of 7", "اليوم الثاني من سبعة"]);

    const prefs = prefsWith({ types: { late_reminder: true } });
    const stakeHabit = { days: days(atStake()), pause: null };
    const stakeBase = input({ prefs, habit: stakeHabit });
    expect(projectHabit(stakeBase, TODAY, RIYADH.at(TODAY, 1350)).snapshot.graceHeld).toBe(0);
    const stakePlan = planNotifications(stakeBase);
    expect(onDate(stakePlan)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`, `${TODAY} 22:30 late_reminder`]);
    expect(summary(planNotifications({ ...stakeBase, sleepMinutes: 30 }))).toContain(`${TODAY} 23:30 late_reminder`);
    expect(todayOf(stakePlan, "late_reminder")!.vars).toEqual(expect.objectContaining({ lossWords: 1, hold: 1 }));
    expect([familyOf(todayOf(stakePlan, "streak_at_risk")), titleOf(todayOf(stakePlan, "streak_at_risk")!)]).toEqual(["streakEvening", "Your 10-day streak"]);

    // Held grace covers tonight/tomorrow -> no bedtime or streak stake (D-33)
    const coveredHabit = { days: days(streak(10)), pause: null };
    expect(projectHabit(input({ habit: coveredHabit }), TODAY, RIYADH.at(TODAY, 1260)).snapshot.graceHeld).toBeGreaterThan(0);
    const coveredPlan = planNotifications(input({ prefs, habit: coveredHabit }));
    const cov = (s: { localDate: LocalDate }) => s.localDate <= addDays(TODAY, 1);
    expect(coveredPlan.slots.filter((s) => s.type === "late_reminder" && cov(s))).toEqual([]);
    for (const s of coveredPlan.slots.filter((i) => i.type === "streak_at_risk" && cov(i))) {
      expect(familyOf(s)).not.toBe("streakEvening");
      for (const l of ["en", "ar"] as const) expect(renderNotification(s, l, () => null).body).not.toMatch(/starts over|goes on hold|تبدأ من جديد|تُعلَّق/);
    }

    // Bedtime 2-in-7 cap, 15-min existingOnly window, done today, child profile
    const bedtimes = [3, 5].map((ago) => ({ type: "late_reminder", templateId: "notifTLateP1", localDate: addDays(TODAY, -ago), at: RIYADH.at(addDays(TODAY, -ago), 1350) }));
    expect(planNotifications(input({ prefs, habit: stakeHabit, delivered: bedtimes })).slots.filter((s) => s.type === "late_reminder" && s.localDate === TODAY)).toEqual([]);
    expect(planNotifications(input({ prefs, habit: stakeHabit, delivered: [bedtimes[0], { ...bedtimes[1], localDate: addDays(TODAY, -7) }] })).slots.some((s) => s.type === "late_reminder" && s.localDate === TODAY)).toBe(true);
    expect(planNotifications(input({ prefs, habit: stakeHabit, now: RIYADH.at(TODAY, 1340) })).slots.filter((s) => s.localDate === TODAY)).toEqual([expect.objectContaining({ type: "late_reminder", existingOnly: true })]);
    expect(todayOf(planNotifications(input({ prefs, habit: stakeHabit, now: RIYADH.at(TODAY, 1290) })), "late_reminder")?.existingOnly).toBeUndefined();
    expect(planNotifications(input({ prefs, habit: { days: days({ ...atStake(), [TODAY]: "done" }), pause: null }, now: RIYADH.at(TODAY, 1340) })).slots.some((s) => s.type === "late_reminder" && s.localDate === TODAY)).toBe(false);

    const child = planNotifications(input({ prefs, habit: stakeHabit, profile: "child", sleepMinutes: 1230 }));
    expect(child.slots.filter((s) => s.type === "late_reminder")).toEqual([]);
    const childEve = todayOf(child, "streak_at_risk")!;
    expect([familyOf(childEve), summary({ ...child, slots: [childEve] })]).toEqual(["calm", [`${TODAY} 18:30 streak_at_risk`]]);

    // Calm evenings & grace-stake 2-in-7 cap
    const calm = todayOf(planNotifications(input({ habit: stakeHabit, calmEvenings: true })), "streak_at_risk")!;
    expect([familyOf(calm), titleOf(calm)]).toEqual(["calm", "This evening"]);
    expect(familyOf(todayOf(planNotifications(input({ habit: stakeHabit, calmEveningsOn: (d) => d === TODAY })), "streak_at_risk"))).toBe("calm");
    expect(familyOf(todayOf(planNotifications(input({ habit: stakeHabit, calmEveningsOn: (d) => d !== TODAY })), "streak_at_risk"))).not.toBe("calm");

    const graceHabit = { days: days({ ...streak(12, -6), [addDays(TODAY, -5)]: "grace", ...streak(4) }), pause: null };
    const gDel = (ago: number) => ({ type: "streak_at_risk", templateId: "notifTGsP1", localDate: addDays(TODAY, -ago), at: RIYADH.at(addDays(TODAY, -ago), 1260) });
    const freeGrace = todayOf(planNotifications(input({ habit: graceHabit })), "streak_at_risk")!;
    expect([familyOf(freeGrace), titleOf(freeGrace)]).toEqual(["graceStake", "Your grace day"]);
    expect(familyOf(todayOf(planNotifications(input({ habit: graceHabit, delivered: [gDel(2), gDel(4)] })), "streak_at_risk"))).toBe("gain");
    expect(familyOf(todayOf(planNotifications(input({ habit: graceHabit, delivered: [gDel(2), gDel(8)] })), "streak_at_risk"))).toBe("graceStake");
  });

  it("enforces caps, al-Kahf merges, evening-anchor spacing, follow-ups, moved anchors, quiet drops & elsewhere", () => {
    const friday = addDays(TODAY, 1);
    const kahfPrefs = prefsWith({ types: { friday_kahf: true } });
    const del1 = [{ type: "makeup_window", templateId: "makeup_window.1", localDate: friday, at: RIYADH.at(friday, 320) }];
    expect(planNotifications(input({ prefs: kahfPrefs, now: RIYADH.at(friday, 480), habit: { days: days(streak(6, 0)), pause: null }, delivered: del1 })).slots.filter((s) => s.localDate === friday).map((s) => s.type)).toEqual(["friday_kahf", "streak_at_risk"]);
    const del2 = [...del1, { type: "comeback", templateId: "notifTBackSP1", localDate: friday, at: RIYADH.at(friday, 360) }];
    const full = planNotifications(input({ prefs: kahfPrefs, now: RIYADH.at(friday, 480), habit: { days: days(streak(6, 0)), pause: null }, delivered: del2 }));
    expect(full.slots.filter((s) => s.localDate === friday).map((s) => s.type)).toEqual(["friday_kahf"]);
    expect(full.skipped).toContainEqual(expect.objectContaining({ type: "streak_at_risk", localDate: friday, reason: "cap" }));

    const fri4 = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true, late_reminder: true } }), habit: { days: days({ ...atStake(), [TODAY]: "done" }), pause: null }, now: RIYADH.at(friday, 180) }));
    expect(onDate(fri4, friday)).toEqual([`${friday} 09:00 friday_kahf`, `${friday} 21:00 streak_at_risk`, `${friday} 22:30 late_reminder`]);
    const k4 = fri4.slots.find((s) => s.type === "friday_kahf")!;
    expect([k4.templateId, k4.route, renderNotification(k4, "en", () => null).body]).toEqual(["notifTKahfMerged", "kahf", "Surah al-Kahf, then today's wird: 1 page."]);
    expect(fri4.skipped).toContainEqual(expect.objectContaining({ type: "wird_reminder", localDate: friday, reason: "cap" }));

    const merged = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true }, anchor: { kind: "clock", minutes: 480 } }), habit: { days: days(streak(6, 0)), pause: null }, now: RIYADH.at(friday, 180) }));
    expect(onDate(merged, friday)).toEqual([`${friday} 08:00 friday_kahf`, `${friday} 21:00 streak_at_risk`]);
    expect(merged.slots.find((s) => s.type === "friday_kahf")?.templateId).toBe("notifTKahfMerged");

    const doneKahf = planNotifications(input({ prefs: kahfPrefs, habit: { days: days({ ...streak(5, 0), [friday]: "done" }), pause: null }, now: RIYADH.at(friday, 360) }));
    expect([onDate(doneKahf, friday), doneKahf.slots[0].route]).toEqual([[`${friday} 09:00 friday_kahf`], "kahf"]);

    // Follow-up cap, displacement, fingerprint/expiry/done/quiet checks
    const now530 = RIYADH.at(TODAY, 330);
    const wird = { type: "wird_reminder", templateId: "wird_reminder.1", localDate: TODAY, at: RIYADH.at(TODAY, 320) };
    const fBase = input({ now: now530, delivered: [wird] });
    const fp = streakFingerprint(projectHabit(fBase, TODAY, now530).snapshot);
    const disp = planNotifications({ ...fBase, remindLater: { at: RIYADH.at(TODAY, 390).toISOString(), local_date: TODAY, fingerprint: fp } });
    expect(onDate(disp)).toEqual([`${TODAY} 06:30 remind_later`]);
    expect(disp.skipped).toContainEqual(expect.objectContaining({ type: "streak_at_risk", localDate: TODAY, reason: "cap" }));

    const later10 = RIYADH.at(TODAY, 600);
    const stakeBase = input({ now: later10, habit: { days: days(atStake()), pause: null } });
    const capped = planNotifications({
      ...stakeBase, prefs: prefsWith({ types: { late_reminder: true } }),
      delivered: [wird, { type: "remind_later", templateId: "remind_later.1", localDate: TODAY, at: RIYADH.at(TODAY, 390) }],
      remindLater: { at: RIYADH.at(TODAY, 660).toISOString(), local_date: TODAY, fingerprint: streakFingerprint(projectHabit(stakeBase, TODAY, later10).snapshot) },
    });
    expect(onDate(capped)).toEqual([`${TODAY} 22:30 late_reminder`]);
    expect(capped.skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "cap" }));

    const now9 = RIYADH.at(TODAY, 540);
    const rlBase = input({ now: now9 });
    const pending = { at: RIYADH.at(TODAY, 600).toISOString(), local_date: TODAY, fingerprint: streakFingerprint(projectHabit(rlBase, TODAY, now9).snapshot) };
    expect(planNotifications({ ...rlBase, remindLater: pending }).slots.map((s) => s.type)).toContain("remind_later");
    expect(planNotifications({ ...rlBase, remindLater: { ...pending, fingerprint: "other" } }).skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "state_changed" }));
    expect(planNotifications({ ...rlBase, now: RIYADH.at(addDays(TODAY, 1), 180), remindLater: pending }).skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "expired" }));
    expect(planNotifications({ ...rlBase, habit: { days: days({ ...streak(5), [TODAY]: "done" }), pause: null }, remindLater: pending }).slots.some((s) => s.type === "remind_later")).toBe(false);

    const moved = planNotifications(input({ now: RIYADH.at(TODAY, 420), prefs: prefsWith({ anchor: { kind: "clock", minutes: 480 } }), delivered: [wird] }));
    expect(onDate(moved)).toEqual([`${TODAY} 21:00 streak_at_risk`]);
    expect(moved.skipped).toContainEqual(expect.objectContaining({ type: "wird_reminder", localDate: TODAY, reason: "sent" }));

    // Evening anchor 3h spacing, quiet night & elsewhere
    for (const m of [1140, 1200, 1320, 1410]) {
      expect({ m, t: planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: m } }), habit: { days: days(streak(10)), pause: null } })).slots.filter((s) => s.localDate === TODAY).map((s) => s.type) }).toEqual({ m, t: ["wird_reminder"] });
    }
    expect(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 1140 } }), habit: { days: days(streak(10)), pause: null } })).skipped).toContainEqual(expect.objectContaining({ type: "streak_at_risk", localDate: TODAY, reason: "merged" }));
    expect(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 1080 } }), habit: { days: days(streak(10)), pause: null } })).slots.filter((s) => s.localDate === TODAY).map((s) => s.type)).toEqual(["wird_reminder", "streak_at_risk"]);
    expect(onDate(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 1140 }, types: { wird_reminder: false } }), habit: { days: days(streak(10)), pause: null } })))).toEqual([`${TODAY} 21:00 streak_at_risk`]);
    expect(onDate(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 1140 } }) })), friday)).toEqual([`${friday} 11:00 makeup_window`, `${friday} 21:00 streak_at_risk`]);
    expect(planNotifications(input({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 1140 } }), now: RIYADH.at(TODAY, 1170), delivered: [{ type: "wird_reminder", templateId: "wird.wird.1", localDate: TODAY, at: RIYADH.at(TODAY, 1140) }], habit: { days: days(streak(10)), pause: null } })).slots.filter((s) => s.localDate === TODAY)).toEqual([]);

    const earlyBed = input({ habit: { days: days(streak(10)), pause: null }, sleepMinutes: 1290 });
    expect(summary(planNotifications(earlyBed))).toContain(`${TODAY} 19:30 streak_at_risk`);
    const qNow = RIYADH.at(TODAY, 1215);
    const qBase = { ...earlyBed, now: qNow };
    expect(planNotifications({ ...qBase, remindLater: { at: RIYADH.at(TODAY, 1275).toISOString(), local_date: TODAY, fingerprint: streakFingerprint(projectHabit(qBase, TODAY, qNow).snapshot) } }).skipped).toContainEqual(expect.objectContaining({ type: "remind_later", reason: "quiet" }));

    expect([...new Set(planNotifications(input({ prefs: kahfPrefs, elsewhere: TODAY, habit: { days: days(streak(10)), pause: null } })).slots.map((s) => s.type))]).toEqual(["friday_kahf"]);
  });

  it("handles back-off, earn-back, make-up/grace notes, comeback routes, revision portions, minimums & lighter week", () => {
    expect([0, 6, 7, 13, 14, 40].map(backoffLevel)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(Array.from({ length: 30 }, (_, i) => i + 1).filter(startDayKept)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 21]);
    expect(new Set(planNotifications(input({ habit: { days: [], pause: null }, backoff: 1, horizonDays: 7 })).slots.map((s) => s.localDate)).size).toBeLessThanOrEqual(4);
    expect(planNotifications(input({ habit: { days: [], pause: null }, backoff: 2, weekStart: 1, horizonDays: 7 })).slots.map((s) => RIYADH.weekdayOf(s.localDate))).toEqual([1]);

    const plain7 = planNotifications(input({ backoff: backoffLevel(6), horizonDays: 7 })).slots.map((s) => s.localDate);
    const proj7 = planNotifications(input({ backoff: backoffLevel(6), ignoredCount: 6, horizonDays: 7 })).slots.map((s) => s.localDate);
    expect(new Set(plain7).size).toBe(7);
    expect(proj7[0]).toBe(TODAY);
    expect(new Set(proj7).size).toBeLessThan(7);
    expect(new Set(proj7).size).toBeGreaterThanOrEqual(3);
    expect(new Set(planNotifications(input({ backoff: 0, ignoredCount: 0, horizonDays: 2 })).slots.map((s) => s.localDate)).size).toBe(2);

    // Capped reminders do not count toward backoff
    const d1 = addDays(TODAY, 1), d2 = addDays(d1, 1);
    const boCap = planNotifications(input({ now: RIYADH.at(d1, 180), habit: { days: days(streak(5, 0)), pause: null }, backoff: backoffLevel(5), ignoredCount: 5, delivered: [{ type: "comeback", templateId: "notifTBackSP1", localDate: d1, at: RIYADH.at(d1, 120) }] }));
    expect(boCap.slots.filter((s) => s.localDate === d1 && (s.type === "wird_reminder" || s.type === "streak_at_risk"))).toHaveLength(1);
    expect(boCap.skipped.some((s) => s.localDate === d1 && s.reason === "cap")).toBe(true);
    const firstD2 = boCap.slots.filter((s) => s.localDate === d2).sort((a, b) => a.at.getTime() - b.at.getTime())[0]!;
    expect(boCap.skipped.filter((s) => s.localDate === d2 && s.reason === "backoff" && s.at < firstD2.at)).toEqual([]);

    // Earn-back & make-up edge cases
    const ebHabit = { days: days(streak(10, -2, "excused")), pause: null };
    const eb1 = planNotifications(input({ habit: ebHabit }));
    expect(onDate(eb1)).toEqual([`${TODAY} 05:20 makeup_window`, `${TODAY} 13:00 earnback_open`]);
    expect(eb1.slots.find((s) => s.type === "earnback_open")!.vars.path).toBe("path.either3");
    const eb2 = planNotifications(input({ habit: ebHabit, now: RIYADH.at(d1, 180), delivered: [{ type: "earnback_open", templateId: "notifTEarnP2", localDate: TODAY, at: RIYADH.at(TODAY, 780) }] }));
    expect(eb2.slots.some((s) => s.type === "earnback_open")).toBe(false);
    const day2 = eb2.slots.find((s) => s.localDate === d1 && s.type === "wird_reminder")!;
    expect([familyOf(day2), day2.vars.dayOrd, day2.vars.path, renderNotification(day2, "en", () => null).body]).toEqual(["earnBackDay", 2, "path.full2", "On the way back: The full wird today and tomorrow."]);
    expect(onDate(planNotifications(input({ habit: ebHabit, prefs: prefsWith({ anchor: { kind: "clock", minutes: 1020 } }) })))).toEqual([`${TODAY} 11:00 makeup_window`, `${TODAY} 17:00 earnback_open`]);
    expect(planNotifications(input({ habit: { days: days({ ...streak(10, -3, "excused"), [TODAY]: "done" }), pause: null }, now: RIYADH.at(TODAY, 0) })).slots.filter((s) => s.localDate === TODAY && WIRD_TYPES.has(s.type))).toEqual([]);

    const muTypes = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: true };
    expect(planNotifications(input({ habit: { days: days({ ...streak(6, -2), [TODAY]: "excused" }), pause: null }, prefs: prefsWith({ types: muTypes }), now: RIYADH.at(TODAY, 0) })).slots.filter((s) => s.localDate === TODAY && s.type === "makeup_window")).toEqual([]);
    const crossDevice = { days: days({ ...streak(6, -2), [addDays(TODAY, -1)]: "grace", [TODAY]: "done" }), pause: null };
    expect(planNotifications(input({ habit: crossDevice, prefs: prefsWith({ types: muTypes }), now: RIYADH.at(TODAY, 0) })).slots.filter((s) => s.localDate === TODAY && WIRD_TYPES.has(s.type)).map((s) => s.type)).toEqual(["makeup_window"]);
    const muAt = (m: number) => {
      const r = planNotifications(input({ habit: crossDevice, prefs: prefsWith({ types: muTypes }), now: RIYADH.at(TODAY, m) }));
      return { planned: r.slots.filter((s) => s.localDate === TODAY && s.type === "makeup_window").length, keptAsPast: r.skipped.filter((s) => s.localDate === TODAY && s.type === "makeup_window" && s.reason === "past").length };
    };
    expect([muAt(690), muAt(780)]).toEqual([{ planned: 0, keptAsPast: 1 }, { planned: 0, keptAsPast: 0 }]);

    // Grace note rules (GR1-03, 8.2.7, REMIND-04)
    const gMiss = { days: days(streak(8, -2)), pause: null };
    const noAm = { ...DEFAULT_REMINDER_PREFS.types, makeup_window: false, wird_reminder: false };
    for (let pick = 0; pick < 12; pick += 1) {
      const g = planNotifications(input({ habit: gMiss, prefs: prefsWith({ types: noAm }), now: RIYADH.at(TODAY, 0), random: () => pick / 12 })).slots.find((s) => s.type === "grace_used")!;
      expect(g.vars.g).toBeUndefined();
      for (const l of ["en", "ar"] as const) expect(renderNotification(g, l, () => null).body).not.toMatch(/Grace days left|أيام السماح المتبقية/);
    }
    const gPlan = planNotifications(input({ habit: gMiss, prefs: prefsWith({ types: noAm }), now: RIYADH.at(TODAY, 0) }));
    const gSlots = gPlan.slots.filter((s) => s.type === "grace_used");
    expect([gSlots.map((s) => s.localDate), gSlots[0].route, gSlots[0].vars.graceYesterday]).toEqual([[TODAY], "wird", 1]);
    expect(gSlots[0].at.getTime()).toBeGreaterThan(RIYADH.at(TODAY, 720).getTime());
    expect(onDate(gPlan, d1).filter((l) => l.endsWith("grace_used"))).toEqual([]);
    const gCap = planNotifications(input({ habit: gMiss, prefs: prefsWith({ types: { ...noAm, wird_reminder: true } }), now: RIYADH.at(TODAY, 0) }));
    expect(onDate(gCap)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`]);
    expect(gCap.skipped).toContainEqual(expect.objectContaining({ type: "grace_used", localDate: TODAY, reason: "cap" }));
    const gFold = planNotifications(input({ habit: gMiss, now: RIYADH.at(TODAY, 0) }));
    expect(gFold.slots.filter((s) => s.type === "grace_used")).toEqual([]);
    expect(gFold.slots.find((s) => s.type === "makeup_window" && s.localDate === TODAY)?.vars.graceCovers).toBe(1);

    const noEve = prefsWith({ types: { streak_at_risk: false } });
    const gMorning = planNotifications(input({ habit: gMiss, prefs: noEve, now: RIYADH.at(TODAY, 180) }));
    const mu = gMorning.slots.find((s) => s.type === "makeup_window")!;
    expect(onDate(gMorning)).toEqual([`${TODAY} 05:20 makeup_window`]);
    expect(planNotifications(input({ habit: gMiss, prefs: noEve, delivered: [{ type: mu.type, templateId: mu.templateId, localDate: TODAY, at: mu.at }], now: RIYADH.at(TODAY, 760) })).slots.filter((s) => s.type === "grace_used")).toEqual([]);
    expect(onDate(planNotifications(input({ habit: gMiss, prefs: noEve, now: RIYADH.at(TODAY, 760) })))).toEqual([`${TODAY} 13:00 grace_used`]);
    const gBo = planNotifications(input({ habit: gMiss, prefs: noEve, backoff: 2, now: RIYADH.at(TODAY, 180) }));
    expect(onDate(gBo)).toEqual([`${TODAY} 13:00 grace_used`]);
    expect(gBo.skipped).toContainEqual(expect.objectContaining({ type: "makeup_window", localDate: TODAY, reason: "backoff" }));

    for (const showStreak of [true, false]) {
      const p = planNotifications(input({ habit: crossDevice, showStreak, showZayt: false, now: RIYADH.at(TODAY, 1200) }));
      expect([p.slots.filter((s) => s.type === "grace_used"), p.skipped.filter((s) => s.reason === "no_template")]).toEqual([[], []]);
      expect(summary(p)).toContain(`${d1} 05:20 wird_reminder`);
    }

    // Comeback routes, dormant Ramadan, WP-25 revision portion, higher minimum & lighter week
    const routes = (end: number) => planNotifications(input({ habit: { days: days(streak(3, end)), pause: null } })).slots.filter((s) => s.type === "comeback" && s.localDate === TODAY).map((s) => [s.templateId?.slice(0, 10), s.route]);
    expect(routes(-4)).toEqual([[expect.stringMatching(/^notifTBack/), "wird"]]);
    expect(routes(-30)).toEqual([[expect.stringMatching(/^notifTBack/), "home"]]);
    const dorm = planNotifications(input({ habit: { days: days(streak(3, -200)), pause: null }, isRamadanStart: (d) => d === TODAY }));
    expect([dorm.slots.map((s) => s.route), dorm.slots.map((s) => s.templateId)]).toEqual([["home"], ["notifTSeasonRamadan"]]);

    const HZ = new Set(["notifTWirdP6", "notifTWirdZ10"]);
    const hzPlans = (revisionToday: PlannerInput["revisionToday"], showZayt: boolean, doneToday = false) =>
      Array.from({ length: 10 }, (_, i) => planNotifications(input({ habit: { days: days(streak(40, doneToday ? 0 : -1)), pause: null }, setupDate: addDays(TODAY, -60), revisionToday, showZayt, random: () => i / 10 }))).flatMap((r) => r.slots);
    for (const z of [false, true]) {
      const p = hzPlans({ unit: "pages", pages: 3 }, z).filter((s) => HZ.has(s.templateId));
      expect(p.length).toBeGreaterThan(0);
      for (const s of p) expect([s.localDate, s.vars.fullStep]).toEqual([TODAY, "pages:3"]);
    }
    const ayahs = hzPlans({ unit: "ayahs", ayahs: 12 }, false).filter((s) => HZ.has(s.templateId));
    expect(ayahs.length).toBeGreaterThan(0);
    for (const s of ayahs) { expect([s.localDate, s.vars.fullStep]).toEqual([TODAY, "ayahs:12"]); expect(renderNotification(s, "en", () => null).body).toContain("12 ayahs"); }
    expect(hzPlans(null, false).filter((s) => HZ.has(s.templateId))).toEqual([]);
    const tmrwHz = hzPlans({ unit: "pages", pages: 3 }, true, true);
    expect(tmrwHz.some((s) => s.localDate === d1 && familyOf(s) === "wird")).toBe(true);
    expect(tmrwHz.filter((s) => HZ.has(s.templateId))).toEqual([]);

    for (const s of planNotifications(input({ minimum: { pages: 2, minutes: 10 } })).slots) {
      const n = templateById(s.templateId)!.needs;
      expect(n).not.toContain("onePage");
      expect(n).not.toContain("fiveMinutes");
      expect(n).not.toContain("surah");
    }

    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: d1, previous: { pages: 1, minutes: 5 } };
    const lPlan = planNotifications(input({ lighter, horizonDays: 4 }));
    const stepOn = (d: LocalDate) => lPlan.slots.find((s) => s.localDate === d && s.vars.step !== undefined)?.vars.step;
    const makeUpOn = (d: LocalDate) => decodeStep(lPlan.slots.find((s) => s.localDate === d && s.vars.makeUpStep !== undefined)?.vars.makeUpStep);
    expect(stepOn(TODAY)).toBeDefined();
    expect(stepOn(d1)).toBe(stepOn(TODAY));
    expect(stepOn(d2)).not.toBe(stepOn(TODAY));
    expect(planNotifications(input({ horizonDays: 4 })).slots.find((s) => s.localDate === TODAY && s.vars.step !== undefined)?.vars.step).toBe(stepOn(d2));
    expect([makeUpOn(TODAY), makeUpOn(d1), makeUpOn(d2)]).toEqual([{ unit: "pages", pages: 1 }, { unit: "pages", pages: 2 }, { unit: "pages", pages: 2 }]);
  });
});

describe("full planner WP-09 (lifecycles, month/mix, multi-device, patch, cheers, buddy, fade)", () => {
  const graceHeld = () => ({ days: days({ ...streak(12, -6), [addDays(TODAY, -5)]: "grace", ...streak(4) }), pause: null });
  const longAgo = addDays(TODAY, -90);

  it("handles LS-2/LS-3/LS-9/L3+/LS-10/LS-8/Shawwal lifecycles and month evening + 7-day mix", () => {
    const ls2 = planNotifications(input({ habit: { days: days(streak(3)), pause: null }, setupDate: addDays(TODAY, -4) }));
    const ls2Am = todayOf(ls2, "wird_reminder")!;
    expect([ls2.lifecycle, familyOf(ls2Am), ls2Am.vars.dayOrd, titleOf(ls2Am)]).toEqual(["LS-2", "firstWeekMorning", 4, "Your first week"]);
    const ls3 = planNotifications(input({ habit: { days: days(streak(10)), pause: null }, setupDate: longAgo }));
    expect([ls3.lifecycle, familyOf(todayOf(ls3, "wird_reminder"))]).toEqual(["LS-3", "wird"]);

    for (let r = 0; r < 1; r += 0.05) {
      expect(["notifTFirstZ1", "notifTFirstP4"]).not.toContain(chooseTemplate({ type: "wird_reminder", family: "firstWeekMorning", at: RIYADH.at(TODAY, 300), vars: { step: "pages:1", dayOrd: 2, zayt: 1, awake: 1 }, history: [], random: () => r })!.id);
      expect(["notifTFirstZ1b", "notifTFirstP4b"]).not.toContain(chooseTemplate({ type: "wird_reminder", family: "firstWeekMorning", at: RIYADH.at(TODAY, 300), vars: { step: "pages:1", dayOrd: 2, first: 1, zayt: 1, awake: 1 }, history: [], random: () => r })!.id);
    }

    const ls9 = planNotifications(input({ habit: { days: days({ ...streak(10, -40), ...streak(2) }), pause: null }, setupDate: longAgo }));
    const ls9Am = todayOf(ls9, "wird_reminder")!;
    expect([ls9.lifecycle, familyOf(ls9Am), ls9Am.vars.dayOrd, titleOf(ls9Am)]).toEqual(["LS-9", "returning", 3, "Welcome back"]);
    expect(renderNotification(ls9Am, "en", () => null).body).toMatch(/^(Day 3 since you returned|Your wird is ready today too)/);

    const pref8 = new Map([[`wird_reminder|${TODAY}`, "notifTWirdP8"]]);
    const atCount = (c: number) => todayOf(planNotifications(input({ habit: { days: days(streak(c)), pause: null }, setupDate: longAgo, preferredTemplates: pref8 })), "wird_reminder")!.templateId;
    expect(atCount(5)).not.toBe("notifTWirdP8");
    expect(atCount(8)).toBe("notifTWirdP8");

    const away = (gap: number) => ({ days: days(streak(5, -gap)), pause: null });
    const season = (gap: number, which: "ramadan" | "muharram" | "dhulHijjah" | "shawwal", prefs = DEFAULT_REMINDER_PREFS) =>
      planNotifications(input({ habit: away(gap), prefs, seasonOn: (d) => (d === TODAY ? which : null), setupDate: longAgo }));
    const ram = season(200, "ramadan");
    expect([ram.lifecycle, ram.slots.map((s) => [s.type, s.route, s.templateId])]).toEqual(["LS-10", [["season", "home", "notifTSeasonRamadan"]]]);
    expect(renderNotification(ram.slots[0], "en", () => null)).toEqual({ title: "Ramadan", body: "Ramadan is here. An easy way back: 1 page a day." });
    expect(renderNotification(ram.slots[0], "ar", () => null).title).toBe("رمضان");
    const muh = season(200, "muharram");
    expect([muh.slots.map((s) => s.templateId), renderNotification(muh.slots[0], "en", () => null).title]).toEqual([["notifTSeasonMuharram"], "Muharram"]);
    const ls8 = season(40, "ramadan");
    expect([ls8.lifecycle, ls8.slots.filter((s) => s.localDate === TODAY).map((s) => s.type)]).toEqual(["LS-8", ["season"]]);
    expect(season(40, "muharram").slots.some((s) => s.type === "season")).toBe(false);
    const dh = season(40, "dhulHijjah").slots.filter((s) => s.localDate === TODAY);
    expect(dh.map((s) => [s.type, s.templateId])).toEqual([["season", "notifTSeasonDhulHijjah"]]);
    expect(renderNotification(dh[0], "en", () => null)).toEqual({ title: "Dhul-Hijjah", body: "The first ten days of Dhul-Hijjah start today. An easy way back: 1 page a day." });
    expect(renderNotification(dh[0], "ar", () => null).title).toBe("ذو الحجة");
    expect(season(200, "dhulHijjah").slots).toEqual([]);
    expect(season(400, "ramadan").slots).toEqual([]);
    expect(season(200, "ramadan", prefsWith({ types: { comeback: false } })).slots).toEqual([]);
    expect(planNotifications(input({ habit: away(130), setupDate: longAgo, horizonDays: 7 })).slots).toEqual([]);

    const shaw = planNotifications(input({ habit: { days: days(streak(20)), pause: null }, setupDate: longAgo, horizonDays: 1, seasonOn: (d) => (d === TODAY ? "shawwal" : null) }));
    const sSlot = shaw.slots.find((s) => s.type === "season")!;
    expect([sSlot.templateId, sSlot.route, renderNotification(sSlot, "en", () => null), renderNotification(sSlot, "ar", () => null).title]).toEqual([
      "notifTSeasonShawwal", "home", { title: "Shawwal", body: "Ramadan has ended. Keep the Ramadan pace, or back to your usual wird? Choose in Hafiz." }, "شوال",
    ]);
    expect(shaw.slots.filter((s) => s.localDate === TODAY && s.type === "wird_reminder")).toEqual([]);

    const neverStarted = { days: [], pause: null, hasPlan: true };
    const startSince = addDays(TODAY, -60);
    const nsRam = planNotifications(input({ habit: neverStarted, startSince, setupDate: startSince, seasonOn: (d) => (d === TODAY ? "ramadan" : null), horizonDays: 1 }));
    expect([nsRam.lifecycle, nsRam.slots]).toEqual(["LS-10", []]);
    expect(planNotifications(input({ habit: neverStarted, startSince, setupDate: startSince, seasonOn: (d) => (d === TODAY ? "muharram" : null), horizonDays: 1 })).slots.map((s) => s.templateId)).toEqual(["notifTSeasonMuharram"]);

    const friday = addDays(TODAY, 1);
    const friBase = { prefs: prefsWith({ types: { friday_kahf: true } }), habit: { days: days(streak(3, -29)), pause: null }, now: RIYADH.at(friday, 180), setupDate: longAgo, horizonDays: 1 };
    expect(planNotifications(input(friBase)).slots.map((s) => s.type)).toEqual(["comeback", "friday_kahf"]);
    const friSeason = planNotifications(input({ ...friBase, seasonOn: (d) => (d === friday ? "ramadan" : null) }));
    expect([friSeason.lifecycle, friSeason.slots.map((s) => s.type)]).toEqual(["LS-8", ["comeback", "friday_kahf"]]);
    expect(friSeason.skipped).toContainEqual(expect.objectContaining({ type: "season", localDate: friday, reason: "cap" }));
    expect(planNotifications(input({ ...friBase, prefs: DEFAULT_REMINDER_PREFS, seasonOn: (d) => (d === friday ? "ramadan" : null) })).slots.map((s) => s.type)).toEqual(["season"]);

    // Month evening & 7-day evening mix
    const goal = { need: 3, count: 21, target: 24, stillPossible: true, met: false } as unknown as MonthGoal;
    const mPlan = planNotifications(input({ habit: graceHeld(), monthGoal: () => goal }));
    const mEve = todayOf(mPlan, "streak_at_risk")!;
    expect([familyOf(mEve), mPlan.evenings.find((i) => i.localDate === TODAY)?.kind, titleOf(mEve)]).toEqual(["monthEvening", "month", "This month's ring"]);
    expect(renderNotification(mEve, "en", () => null).body).toMatch(/3 wird days|21 of 24/);
    expect(familyOf(todayOf(planNotifications(input({ habit: graceHeld(), monthGoal: () => ({ ...goal, stillPossible: false }) })), "streak_at_risk"))).not.toBe("monthEvening");

    const start = "2026-11-21";
    const hist: HabitDay[] = [];
    for (let d = "2026-10-01"; d < start; d = addDays(d, 1)) hist.push({ localDate: d, status: "done", fullMet: false });
    const mSettings = { monthGoal: 90, monthCalendar: "gregorian" as const, hijriOffset: 0, restWeekdays: null, pause: null, setupDate: "2026-10-01" };
    const monthGoal = (settled: readonly HabitDay[], date: LocalDate, makeUpDate: LocalDate | null) =>
      monthGoalForSettings({ days: settled, date, settings: mSettings, language: "en", hijri: () => null, makeUpDate });
    const del: DeliveredReminder[] = [];
    const kinds: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const date = addDays(start, i);
      const r = planNotifications(input({ now: RIYADH.at(date, 180), habit: { days: hist, pause: null }, delivered: del, monthGoal, setupDate: "2026-10-01", horizonDays: 1 }));
      expect(r.slots.some((s) => s.localDate === date && s.type === "streak_at_risk")).toBe(true);
      kinds.push(r.evenings.find((e) => e.localDate === date)!.kind);
      for (const s of r.slots) del.push({ type: s.type, templateId: s.templateId, localDate: s.localDate, at: s.at });
      hist.push({ localDate: date, status: "done", fullMet: false });
    }
    expect(new Set(kinds).size).toBeGreaterThanOrEqual(3);
    expect(kinds.filter((k) => k === "graceStake").length).toBeLessThanOrEqual(2);
  });

  it("enforces multi-device ownership, D-40 patch fields, cheers (3.17), buddy evenings (D-51) & fade F (D-49)", () => {
    const friday = addDays(TODAY, 1);
    const mdPrefs = prefsWith({ types: { friday_kahf: true, late_reminder: true }, reviewAnchor: { kind: "clock", minutes: 1200 } });
    const stakeHabit = { days: days(atStake()), pause: null };
    const rl = { at: RIYADH.at(TODAY, 600).toISOString(), local_date: TODAY, fingerprint: streakFingerprint(projectHabit(input({ habit: stakeHabit }), TODAY, RIYADH.at(TODAY, 180)).snapshot) };
    const other = planNotifications(input({ prefs: mdPrefs, habit: stakeHabit, reminderDevice: false, remindLater: rl, reviewLeft: () => true }));
    expect(other.slots.filter((s) => WIRD_TYPES.has(s.type) && s.type !== "remind_later")).toEqual([]);
    expect([other.slots.some((s) => s.type === "remind_later"), other.slots.some((s) => s.type === "friday_kahf" && s.localDate === friday), other.slots.some((s) => s.type === "review_reminder")]).toEqual([true, true, true]);
    const owner = planNotifications(input({ prefs: mdPrefs, habit: stakeHabit, remindLater: rl, reviewLeft: () => true }));
    expect([owner.slots.some((s) => s.localDate === TODAY && s.type === "wird_reminder"), owner.slots.some((s) => s.localDate === friday && s.type === "makeup_window")]).toEqual([true, true]);

    for (const habit of [graceHeld(), stakeHabit]) {
      for (let roll = 0; roll < 1; roll += 0.1) {
        for (const s of planNotifications(input({ prefs: prefsWith({ types: { late_reminder: true } }), habit, multiDevice: true, showZayt: true, random: () => roll })).slots.filter((i) => ["streak_at_risk", "late_reminder", "makeup_window"].includes(i.type))) {
          expect([s.templateId, templateById(s.templateId)?.cond]).toEqual([s.templateId, true]);
        }
      }
    }

    // D-40 patch fields (gate, largeIcon, al-Kahf no Zayt, sensitive)
    for (const s of planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true } }) })).slots) {
      expect([s.type, s.gate]).toEqual([s.type, WIRD_TYPES.has(s.type) && s.type !== "remind_later" ? `wird:${s.localDate}` : undefined]);
    }
    const stakeZ = planNotifications(input({ prefs: prefsWith({ types: { late_reminder: true } }), habit: stakeHabit, showZayt: true }));
    expect([todayOf(stakeZ, "streak_at_risk")?.largeIcon, todayOf(stakeZ, "late_reminder")?.largeIcon]).toEqual(["zayt_n_eager", "zayt_n_ready"]);
    expect(todayOf(planNotifications(input({ showZayt: true, horizonDays: 1 })), "wird_reminder")?.largeIcon).toBe("zayt_n_warm");
    expect(todayOf(planNotifications(input({ habit: { days: days(streak(3, -4)), pause: null }, showZayt: true })), "comeback")?.largeIcon).toBe("zayt_n_wave");
    expect(planNotifications(input({ prefs: prefsWith({ types: { late_reminder: true } }), habit: stakeHabit })).slots.every((s) => s.largeIcon === undefined)).toBe(true);

    const kMerged = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true }, anchor: { kind: "clock", minutes: 480 } }), habit: { days: days(streak(6, 0)), pause: null }, now: RIYADH.at(friday, 180), showZayt: true, horizonDays: 7 }));
    const kAlone = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true } }), habit: { days: days(streak(6, 0)), pause: null }, now: RIYADH.at(friday, 180), showZayt: true, horizonDays: 7 }));
    const kahfs = [...kMerged.slots, ...kAlone.slots].filter((s) => s.type === "friday_kahf");
    expect(kahfs.map((s) => s.templateId).sort()).toEqual(["notifTKahf1", "notifTKahfMerged"].sort());
    expect(kahfs.map((s) => s.largeIcon)).toEqual([undefined, undefined]);

    for (const s of planNotifications(input({ habit: { days: days(streak(5, -2)), pause: null } })).slots) {
      const sens = ["makeUp", "graceUsed", "earnBack", "earnBackDay", "comebackShort", "comeback7", "comeback14", "comeback30", "returning"].includes(templateById(s.templateId)!.family);
      expect([s.templateId, s.sensitive === true]).toEqual([s.templateId, sens]);
    }

    // Cheers (3.17)
    const cheer = { kind: "wave" as const, buddy: "Maryam", localDate: TODAY };
    const chPlan = planNotifications(input({ habit: stakeHabit, cheer, now: RIYADH.at(TODAY, 720), showZayt: true }));
    const carried = chPlan.slots.filter((s) => s.cheer);
    expect([chPlan.cheerPlaced, carried.map((s) => [s.type, s.cheer?.clause]), carried[0].sensitive, carried[0].largeIcon]).toEqual([true, [["streak_at_risk", "clause.streak"]], true, "zayt_n_shimmer"]);
    expect(renderNotification(carried[0], "en", () => null).body).toBe("⁨Maryam⁩ sent a wave. Do 1 page tonight to keep the streak going.");
    expect(renderNotification(carried[0], "ar", () => null).body).toBe("تلويحة من ⁨Maryam⁩. يكفي صفحة واحدة الليلة لتمضي السلسلة.");
    expect(planNotifications(input({ habit: graceHeld(), cheer, now: RIYADH.at(TODAY, 720) })).slots.find((s) => s.cheer)?.cheer?.clause).toBe("clause.grace");
    expect(planNotifications(input({ cheer })).slots.find((s) => s.cheer)?.type).toBe("streak_at_risk");
    const amCh = planNotifications(input({ cheer, prefs: prefsWith({ anchor: { kind: "clock", minutes: 480 } }) })).slots.find((s) => s.cheer)!;
    expect([amCh.type, amCh.cheer?.clause]).toEqual(["wird_reminder", "clause.step"]);

    const friCh = planNotifications(input({ prefs: prefsWith({ types: { friday_kahf: true }, anchor: { kind: "clock", minutes: 480 } }), habit: { days: days(streak(6, 0)), pause: null }, now: RIYADH.at(friday, 420), cheer: { ...cheer, localDate: friday } }));
    expect([friCh.slots.find((s) => s.type === "friday_kahf")?.templateId, friCh.cheerPlaced, friCh.slots.filter((s) => s.cheer).map((s) => s.type)]).toEqual(["notifTKahfMerged", true, ["streak_at_risk"]]);

    const awayNow = RIYADH.at(TODAY, 1290);
    const wave3d = { kind: "wave" as const, buddy: "Maryam", localDate: TODAY, until: new Date(awayNow.getTime() + 3 * 86_400_000) };
    const awayPrefs = prefsWith({ anchor: { kind: "clock", minutes: 480 } });
    const w3 = planNotifications(input({ habit: { days: days(streak(20, -8)), pause: null }, now: awayNow, prefs: awayPrefs, cheer: wave3d }));
    const w3c = w3.slots.filter((s) => s.cheer);
    expect([w3.cheerPlaced, w3c.length, w3c[0].localDate > TODAY, w3c[0].at.getTime() < wave3d.until.getTime(), w3c[0].type]).toEqual([true, 1, true, true, "comeback"]);
    expect(w3c[0].at).toEqual(w3.slots.find((s) => s.at.getTime() > awayNow.getTime() && WIRD_TYPES.has(s.type) && !s.existingOnly)!.at);
    expect(planNotifications(input({ habit: { days: days(streak(20, -8)), pause: null }, now: awayNow, prefs: awayPrefs, cheer: { ...wave3d, kind: "cheer", until: null } })).cheerPlaced).toBe(false);
    expect(planNotifications(input({ habit: { days: days(streak(20, -8)), pause: null }, now: awayNow, prefs: awayPrefs, cheer: { ...wave3d, until: new Date(awayNow.getTime() + 3_600_000) } })).cheerPlaced).toBe(false);

    const lateNow = RIYADH.at(TODAY, 1290);
    const noCh = planNotifications(input({ now: lateNow }));
    const lateCh = planNotifications(input({ cheer, now: lateNow }));
    expect([lateCh.slots.length, lateCh.cheerPlaced, lateCh.slots.some((s) => s.cheer)]).toEqual([noCh.slots.length, false, false]);
    expect(planNotifications(input({ cheer, habit: { days: days({ ...streak(5), [TODAY]: "done" }), pause: null } })).cheerPlaced).toBe(false);

    // Buddy evening (D-51)
    const buddy = { name: "Maryam", togetherDays: null };
    const settled = { habit: { days: days(streak(20)), pause: null }, setupDate: addDays(TODAY, -60) };
    const noBuddy = planNotifications(input({ ...settled, showZayt: true }));
    const withBuddy = planNotifications(input({ ...settled, buddy, showZayt: true }));
    const bEve = todayOf(withBuddy, "streak_at_risk")!;
    expect([withBuddy.slots.length, withBuddy.evenings.find((i) => i.localDate === TODAY)?.kind, familyOf(bEve), bEve.sensitive, bEve.largeIcon]).toEqual([noBuddy.slots.length, "buddy", "buddyEvening", true, "zayt_n_shimmer"]);
    expect(renderNotification(bEve, "en", () => null).title).toBe("With \u2068Maryam\u2069");
    expect(renderNotification(bEve, "en", () => null).body).toContain("\u2068Maryam\u2069");
    expect(renderNotification(bEve, "ar", () => null).title).toBe("مع \u2068Maryam\u2069");
    expect(withBuddy.evenings.filter((i) => i.kind === "buddy").map((i) => i.localDate)).toEqual([TODAY]);

    const otherCheer = todayOf(planNotifications(input({ ...settled, buddy: { name: "Sara", togetherDays: null }, cheer: { kind: "wave", buddy: "Maryam", localDate: TODAY }, now: RIYADH.at(TODAY, 720), showZayt: true })), "streak_at_risk")!;
    expect([familyOf(otherCheer), otherCheer.cheer?.buddy]).toEqual(["buddyEvening", "Maryam"]);
    const ocEn = renderNotification(otherCheer, "en", () => null), ocAr = renderNotification(otherCheer, "ar", () => null);
    expect([ocEn.title, ocEn.body.startsWith("⁨Maryam⁩ sent a wave."), ocAr.title, ocAr.body.startsWith("تلويحة من ⁨Maryam⁩.")]).toEqual(["With ⁨Maryam⁩", true, "مع ⁨Maryam⁩", true]);
    expect(`${ocEn.title} ${ocEn.body} ${ocAr.title} ${ocAr.body}`).not.toContain("Sara");

    const withTog = new Set(Array.from({ length: 40 }, (_, i) => todayOf(planNotifications(input({ ...settled, buddy: { name: "Maryam", togetherDays: 12 }, showZayt: true, random: () => i / 40 })), "streak_at_risk")!.templateId));
    const noTog = new Set(Array.from({ length: 40 }, (_, i) => todayOf(planNotifications(input({ ...settled, buddy, showZayt: true, random: () => i / 40 })), "streak_at_risk")!.templateId));
    expect([withTog.has("notifTBuddyZ4"), noTog.has("notifTBuddyZ4")]).toEqual([true, false]);
    expect(todayOf(planNotifications(input({ ...settled, buddy, multiDevice: true, showZayt: false })), "streak_at_risk")!.templateId).toBe("notifTBuddyP2");
    expect(planNotifications(input({ ...settled, buddy, profile: "child" })).evenings.find((i) => i.localDate === TODAY)?.kind).not.toBe("buddy");
    expect(planNotifications(input({ ...settled, buddy, habit: { days: days({ ...streak(20), [TODAY]: "done" }), pause: null } })).slots.some((s) => s.localDate === TODAY && s.type === "streak_at_risk")).toBe(false);

    // Fallback slot F after fade (D-49)
    const fadeUsualStart = (d: LocalDate) => RIYADH.at(d, 1200);
    expect(summary(planNotifications(input({ fadeUsualStart })))).toContain(`${TODAY} 21:00 streak_at_risk`);
    const started = planNotifications(input({ fadeUsualStart, sessionStartedToday: true }));
    expect([started.slots.some((s) => s.localDate === TODAY && s.type === "streak_at_risk"), started.slots.some((s) => s.localDate === friday && s.type === "streak_at_risk")]).toEqual([false, true]);
    const bedPrefs = prefsWith({ types: { late_reminder: true } });
    expect(onDate(planNotifications(input({ prefs: bedPrefs, habit: stakeHabit, fadeUsualStart: (d) => RIYADH.at(d, 1290) })))).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 22:30 streak_at_risk`]);
    expect(onDate(planNotifications(input({ prefs: bedPrefs, habit: stakeHabit })))).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`, `${TODAY} 22:30 late_reminder`]);
  });
});

describe("CP3 section 5 notification states (WP-09)", () => {
  const cp3 = loadFixtures().filter((f) => f.file.includes("cp3-states"));
  const caseFor = (id: string) => {
    const f = cp3.find((e) => e.id === id);
    if (!f) throw new Error(`no fixture ${id}`);
    return buildCase(f, { habit: wp03HabitInputs(f) });
  };
  const ahead = (c: Case) => c.todaySlots.filter(({ slot }) => slot.at.getTime() > c.now.getTime());
  const eveOf = (c: Case) => ahead(c).find(({ slot }) => slot.type === "streak_at_risk");
  const famAt = (c: Case) => templateById(eveOf(c)?.slot.templateId ?? "")?.family;
  const STAKE = new Set(["graceStake", "streakEvening"]);

  const rows: readonly [string, (c: Case) => void][] = [
    ["cp3-day3-starting-grace", (c) => { expect(famAt(c)).toBe("firstWeekEvening"); expect(eveOf(c)!.text.en).toMatch(/^Day 3 of 7: /); }],
    ["cp3-portion-5-min-1-stake", (c) => { expect(famAt(c)).toBe("streakEvening"); expect(eveOf(c)!.slot.vars.makeUpStep).toBe("pages:2"); }],
    ["cp3-hafiz-juz", (c) => expect(eveOf(c)!.slot.vars.makeUpStep).toBe("pages:2")],
    ["cp3-grace-cap-refill", (c) => expect(famAt(c)).toBe("gain")],
    ["cp3-grace-cap-2-in-7", (c) => expect(famAt(c)).toBe("gain")],
    ["cp3-show-streak-off-grace", (c) => {
      expect(famAt(c)).toBe("gain");
      expect(eveOf(c)!.text.en).toMatch(/^Tonight's wird: /);
      for (const { slot, text } of c.slots) {
        const t = templateById(slot.templateId)!;
        expect([slot.templateId, STAKE.has(t.family), t.needs.includes("streakShown")]).toEqual([slot.templateId, false, false]);
        expect(text.en).not.toMatch(/\d+-day streak|Streak: \d/);
      }
    }],
    ["cp3-london-winter-stake", (c) => expect(ahead(c)).toEqual([])],
    ["cp3-london-winter-nonstake", (c) => expect(ahead(c)).toEqual([])],
    ["cp3-child-gap-10", (c) => { for (const { slot } of c.slots) { expect([slot.templateId, templateById(slot.templateId)!.needs.includes("adult")]).toEqual([slot.templateId, false]); expect(slot.type).not.toBe("late_reminder"); } }],
    ["cp3-month-impossible-day-12", (c) => expect(famAt(c)).not.toBe("monthEvening")],
    ["cp3-buddy-pause-60", (c) => { expect(c.plan.cheerPlaced).toBe(false); expect(c.slots.some(({ slot }) => slot.cheer)).toBe(false); }],
    ["cp3-buddy-together-30-break", (c) => expect(famAt(c)).toBe("gain")],
    ["cp3-offapp-2345-stake", (c) => expect(ahead(c)).toEqual([])],
    ["cp3-day7-session-end", (c) => expect(eveOf(c)!.text.en).toMatch(/^Day 7 of 7: /)],
    ["cp3-feel-bad-answer", (c) => expect(famAt(c)).toBe("graceStake")],
    ["cp3-five-home-opens", (c) => expect(famAt(c)).toBe("graceStake")],
    ["cp3-month-2-no-pack", (c) => { for (const { slot } of c.slots) expect(templateById(slot.templateId)?.family).toBe("start"); }],
    ["v4-rest-weekday-after-missed-week", (c) => expect(c.slots.filter(({ slot }) => c.clock.weekdayOf(slot.localDate) === 5 && WIRD_TYPES.has(slot.type))).toEqual([])],
    ["v4-two-replans", (c) => expect(planNotifications(c.planner).slots).toEqual(c.plan.slots)],
  ];

  it("covers every CP3 fixture with a notification state", () => {
    const covered = new Set(rows.map(([id]) => id));
    expect(cp3.map((f) => f.id).filter((id) => !covered.has(id) && !["v4-unmemorized-similar-pair", "v4-mixed-version-grace", "wp06-milestone-evening-late-bed"].includes(id))).toEqual([]);
  });
  it.each(rows)("%s", (id, check) => check(caseFor(id)));
});

describe("second sitting for review (REMIND-07)", () => {
  const MAGHRIB: ReminderAnchor = { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 };
  const clockAt = (minutes: number): ReminderAnchor => ({ kind: "clock", minutes });
  const withRev = (reviewAnchor: ReminderAnchor = MAGHRIB, extra: Omit<Partial<ReminderPrefs>, "types"> & { types?: Partial<ReminderPrefs["types"]> } = {}) => prefsWith({ reviewAnchor, ...extra });
  const left = () => true;
  const habitOf = (statuses: Record<LocalDate, DayStatus>, pause: { start: LocalDate; end: LocalDate } | null = null) => ({ days: days(statuses), pause });
  const doneToday = habitOf({ ...streak(5), [TODAY]: "done" });
  const oneDay = habitOf(oneDayAfterFirstWeek());
  const reviews = (r: ReturnType<typeof planNotifications>) => r.slots.filter((s) => s.type === "review_reminder");

  it("handles due/done/earn-back/excused/paused/inactive states, caps, merges, Ramadan, quiet hours & al-Kahf", () => {
    const due = planNotifications(input({ prefs: withRev(), habit: doneToday, reviewLeft: left, now: RIYADH.at(TODAY, 540) }));
    expect(onDate(due)).toEqual([`${TODAY} 18:20 review_reminder`]);
    expect(reviews(due).find((i) => i.localDate === TODAY)).toMatchObject({ route: "wird", vars: { reviewLeft: 1 } });

    const ebDone = habitOf({ ...streak(10, -3, "excused"), [TODAY]: "done" });
    expect(projectHabit(input({ habit: ebDone }), TODAY, RIYADH.at(TODAY, 540)).snapshot.headline.kind).toBe("earn_back");
    expect(onDate(planNotifications(input({ prefs: withRev(), habit: ebDone, reviewLeft: left, now: RIYADH.at(TODAY, 540) })))).toEqual([`${TODAY} 18:20 review_reminder`]);
    expect(reviews(planNotifications(input({ prefs: withRev(), habit: habitOf(streak(10, -3, "excused")), reviewLeft: left })))).toEqual([]);

    const doneRev = planNotifications(input({ prefs: withRev(MAGHRIB, { types: { streak_at_risk: false } }), habit: doneToday, reviewLeft: (d) => d !== TODAY, now: RIYADH.at(TODAY, 540) }));
    expect(reviews(doneRev).some((s) => s.localDate === TODAY)).toBe(false);
    const later = reviews(doneRev).filter((s) => s.localDate > TODAY);
    expect(later.length).toBeGreaterThan(0);
    for (const s of later) { expect(s.vars.reviewLeft).toBeUndefined(); expect(templateById(s.templateId)?.needs).not.toContain("reviewLeft"); }

    expect(reviews(planNotifications(input({ prefs: withRev(), habit: oneDay })))).toEqual([]);
    expect(reviews(planNotifications(input({ prefs: prefsWith({}), habit: oneDay, reviewLeft: left })))).toEqual([]);
    for (const st of ["excused", "paused"] as const) expect(onDate(planNotifications(input({ prefs: withRev(), habit: habitOf({ ...streak(5), [TODAY]: st }), reviewLeft: left }))).filter((l) => l.endsWith("review_reminder"))).toEqual([]);
    expect(reviews(planNotifications(input({ prefs: withRev(), habit: habitOf(streak(5), { start: TODAY, end: addDays(TODAY, 2) }), reviewLeft: left }))).filter((s) => s.localDate <= addDays(TODAY, 2))).toEqual([]);
    for (const st of [streak(3, -60), streak(3, -10), {}]) expect(reviews(planNotifications(input({ prefs: withRev(), habit: habitOf(st), reviewLeft: left })))).toEqual([]);

    expect(onDate(planNotifications(input({ prefs: withRev(), reviewLeft: left })))).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 18:20 review_reminder`, `${TODAY} 21:00 streak_at_risk`]);
    const cap4 = planNotifications(input({ prefs: withRev(MAGHRIB, { types: { late_reminder: true } }), habit: habitOf(atStake()), reviewLeft: left }));
    expect(onDate(cap4)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`, `${TODAY} 22:30 late_reminder`]);
    expect(cap4.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "cap" }));

    const mergeEve = planNotifications(input({ prefs: withRev(clockAt(1245)), reviewLeft: left }));
    expect(onDate(mergeEve)).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 21:00 streak_at_risk`]);
    expect(mergeEve.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "merged" }));
    expect(onDate(planNotifications(input({ prefs: withRev(clockAt(1245)), habit: oneDay, reviewLeft: left })))).toEqual([`${TODAY} 05:20 wird_reminder`, `${TODAY} 20:45 review_reminder`]);

    expect(reviews(planNotifications(input({ prefs: withRev(MAGHRIB, { anchor: MAGHRIB }), habit: doneToday, reviewLeft: left })))).toEqual([]);
    expect(reviews(planNotifications(input({ prefs: withRev(MAGHRIB, { anchor: clockAt(1200) }), habit: doneToday, reviewLeft: left })))).toEqual([]);

    const nearMain = withRev({ kind: "prayer", prayer: "dhuhr", offsetMinutes: 20 }, { anchor: clockAt(750) });
    const nmOpen = planNotifications(input({ prefs: nearMain, habit: oneDay, reviewLeft: left }));
    expect(onDate(nmOpen)).toEqual([`${TODAY} 12:30 wird_reminder`]);
    expect(nmOpen.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "merged" }));
    expect(onDate(planNotifications(input({ prefs: nearMain, habit: habitOf({ ...streak(1), [TODAY]: "done" }), reviewLeft: left, now: RIYADH.at(TODAY, 540) })))).toEqual([`${TODAY} 12:50 review_reminder`]);

    const ramPrefs = withRev(clockAt(1320), { ramadanAnchor: "after_taraweeh" });
    expect(onDate(planNotifications(input({ prefs: ramPrefs, habit: oneDay, isRamadan: () => true, reviewLeft: left })))).toEqual([`${TODAY} 21:30 wird_reminder`]);
    expect(onDate(planNotifications(input({ prefs: ramPrefs, habit: habitOf({ ...streak(1), [TODAY]: "done" }), now: RIYADH.at(TODAY, 540), isRamadan: () => true, reviewLeft: left })))).toEqual([`${TODAY} 22:00 review_reminder`]);
    expect(onDate(planNotifications(input({ prefs: withRev(clockAt(1390)), habit: doneToday, reviewLeft: left, now: RIYADH.at(TODAY, 540) })))).toEqual([`${TODAY} 23:10 review_reminder`]);

    const friday = addDays(TODAY, 1);
    const friCap = planNotifications(input({ prefs: withRev(MAGHRIB, { types: { friday_kahf: true } }), habit: habitOf(oneDayAfterFirstWeek(0)), reviewLeft: left, delivered: [{ type: "wird_reminder", templateId: "wird_reminder.9", localDate: friday, at: RIYADH.at(friday, 320) }], now: RIYADH.at(friday, 360) }));
    expect(onDate(friCap, friday)).toEqual([`${friday} 09:00 friday_kahf`]);
    expect(friCap.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: friday, reason: "cap" }));
    expect(onDate(planNotifications(input({ prefs: withRev(clockAt(555), { types: { friday_kahf: true } }), habit: habitOf({ ...streak(5, 0), [friday]: "done" }), reviewLeft: left, now: RIYADH.at(friday, 360) })), friday)).toEqual([`${friday} 09:00 friday_kahf`]);

    const postFired = planNotifications(input({ prefs: withRev(clockAt(480), { anchor: clockAt(460) }), habit: doneToday, reviewLeft: left, delivered: [{ type: "wird_reminder", templateId: "wird_reminder.9", localDate: TODAY, at: RIYADH.at(TODAY, 460) }], now: RIYADH.at(TODAY, 475) }));
    expect(reviews(postFired).filter((s) => s.localDate === TODAY)).toEqual([]);
    expect(postFired.skipped).toContainEqual(expect.objectContaining({ type: "review_reminder", localDate: TODAY, reason: "merged" }));
  });
});

describe("planNotifications properties & 14-day horizon / standby (3.13)", () => {
  const scenarioArb = fc.record({
    history: fc.array(fc.constantFrom<DayStatus | null>(null, null, "done", "done", "done", "excused", "grace", "made_up"), { minLength: 0, maxLength: 40 }),
    types: fc.record({ late_reminder: fc.boolean(), friday_kahf: fc.boolean(), makeup_window: fc.boolean(), streak_at_risk: fc.boolean() }),
    anchor: fc.oneof(
      fc.record({ kind: fc.constant("prayer" as const), prayer: fc.constantFrom("fajr" as const, "dhuhr" as const, "asr" as const, "maghrib" as const, "isha" as const), offsetMinutes: fc.integer({ min: 0, max: 120 }) }),
      fc.record({ kind: fc.constant("clock" as const), minutes: fc.integer({ min: 0, max: 1439 }) }),
    ),
    nowMinutes: fc.integer({ min: 0, max: 1439 }),
    withPrayers: fc.boolean(),
    backoff: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
    clock: fc.constantFrom(RIYADH, LONDON, NEW_YORK),
    deliveredToday: fc.array(fc.constantFrom<NotificationType>("wird_reminder", "remind_later", "friday_kahf", "streak_at_risk"), { maxLength: 3 }),
    followUp: fc.boolean(),
  });
  type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

  function build(sc: Scenario): PlannerInput {
    const rec: Record<LocalDate, DayStatus> = {};
    sc.history.forEach((st, i) => { if (st) rec[addDays(TODAY, -sc.history.length + i)] = st; });
    const now = sc.clock.at(TODAY, sc.nowMinutes);
    const base = input({
      clock: sc.clock, now, prefs: prefsWith({ anchor: sc.anchor, types: sc.types }),
      prayers: sc.withPrayers ? prayerTimes(sc.clock, WINTER) : () => null, habit: { days: days(rec), pause: null },
      backoff: sc.backoff, random: () => 0.5,
      delivered: sc.deliveredToday.map((type, i) => ({ type, templateId: `${type}.${i + 2}`, localDate: TODAY, at: new Date(now.getTime() - (i + 1) * 60_000) })),
    });
    const followUpAt = new Date(now.getTime() + 3_600_000);
    if (!sc.followUp || sc.clock.dateOf(followUpAt) !== TODAY) return base;
    return { ...base, remindLater: { at: followUpAt.toISOString(), local_date: TODAY, fingerprint: streakFingerprint(projectHabit(base, TODAY, now).snapshot) } };
  }

  it("enforces caps, spacing, quiet night, prayer-time bounds, covered days & determinism", () => {
    const bucket = (type: string, tpl: string) => (type === "late_reminder" ? "bedtime" : type === "review_reminder" || (type === "friday_kahf" && tpl !== "notifTKahfMerged") ? "extra" : "wird");
    const caps = { wird: 2, bedtime: 1, extra: 1 } as const;
    const morning = ["wird_reminder", "makeup_window", "grace_used", "comeback", "quiet_notice"];

    fc.assert(fc.property(scenarioArb, fc.constantFrom(1320, 1380, 30, 90), (sc, sleepMinutes) => {
      const pi = { ...build(sc), sleepMinutes };
      const res = planNotifications(pi);
      expect(planNotifications({ ...build(sc), sleepMinutes }).slots).toEqual(res.slots);
      for (const date of new Set(res.slots.map((s) => s.localDate))) {
        const fired = pi.delivered.filter((i) => i.localDate === date);
        const planned = res.slots.filter((s) => s.localDate === date);
        expect(planned.length).toBeLessThanOrEqual(Math.max(0, 3 - fired.length));
        for (const n of ["wird", "bedtime", "extra"] as const) {
          expect(planned.filter((s) => bucket(s.type, s.templateId) === n).length).toBeLessThanOrEqual(Math.max(0, caps[n] - fired.filter((i) => bucket(i.type, i.templateId) === n).length));
        }
      }
      for (const slot of res.slots) {
        const times = engagementTimes(engagementClockOf(pi), slot.localDate);
        if (slot.at.getTime() !== times.anchorAt.getTime()) {
          expect({ type: slot.type, quiet: inQuietNight(times, slot.at) }).toEqual({ type: slot.type, quiet: false });
          if (slot.type === "late_reminder" || slot.type === "remind_later") expect(slot.at.getTime()).toBeLessThanOrEqual(times.sleepDayAt.getTime() - 30 * 60_000);
        }
        for (const other of res.slots) {
          if (other === slot || other.localDate !== slot.localDate) continue;
          const gap = Math.abs(other.at.getTime() - slot.at.getTime());
          const pair = new Set([slot.type, other.type]);
          if (pair.has("streak_at_risk") && pair.has("late_reminder")) { expect(gap).toBeGreaterThanOrEqual(90 * 60_000); continue; }
          expect(gap).toBeGreaterThan(30 * 60_000);
          if (pair.has("streak_at_risk") && morning.some((t) => pair.has(t as NotificationType))) expect(gap).toBeGreaterThanOrEqual(3 * 3_600_000);
        }
      }
    }), { numRuns: 80 });

    fc.assert(fc.property(fc.integer({ min: 1020, max: 1340 }), fc.integer({ min: 180, max: 390 }), fc.constantFrom(RIYADH, LONDON, NEW_YORK), (isha, fajr, clock) => {
      const prayers = prayerTimes(clock, { ...WINTER, fajr, isha });
      const times = buildDayTimes({ clock, prayers, anchor: DEFAULT_REMINDER_PREFS.anchor, ramadanAnchor: null, isRamadan: () => false }, TODAY);
      const ishaAt = prayers(TODAY).isha.getTime();
      expect(times.atRiskAt.getTime()).toBeGreaterThan(ishaAt);
      expect(times.atRiskAt.getTime()).toBeLessThan(times.quietStartsAt.getTime());
      expect(times.quietStartsAt.getTime()).toBe(ishaAt + 3_600_000);
      expect(times.quietEndsAt.getTime()).toBe(prayers(TODAY).fajr.getTime() - 30 * 60_000);
      expect(isQuietAt(times, times.atRiskAt)).toBe(false);
    }));

    fc.assert(fc.property(scenarioArb, fc.constantFrom<DayStatus>("done", "excused"), (sc, todayStatus) => {
      const pi = build(sc);
      const habit = { days: [...pi.habit.days, { localDate: TODAY, status: todayStatus, fullMet: false }], pause: null };
      for (const s of planNotifications({ ...pi, habit }).slots) {
        expect(s.at.getTime()).toBeGreaterThan(pi.now.getTime());
        expect(pi.clock.dateOf(s.at)).toBe(s.localDate);
        if (s.localDate !== TODAY || !WIRD_TYPES.has(s.type)) continue;
        expect({ type: s.type, todayStatus, headline: projectHabit({ ...pi, habit }, TODAY, s.at).snapshot.headline.kind }).toEqual({ type: "makeup_window", todayStatus: "done", headline: "make_up_open" });
      }
    }), { numRuns: 80 });
  });

  it("plans 14 days under iOS 64 limit, and trims to first daily cue in Restricted standby", () => {
    const everything = prefsWith({ reviewAnchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 }, types: { late_reminder: true, friday_kahf: true } });
    expect(PLAN_HORIZON_DAYS).toBe(14);
    const full14 = planNotifications(input({ prefs: everything, prayers: prayerTimes(RIYADH, WINTER), habit: { days: days(atStake()), pause: null }, reviewLeft: () => true }));
    const dates = new Set(full14.slots.map((s) => s.localDate));
    expect(new Set(full14.slots.filter((s) => s.type === "friday_kahf" || s.templateId === "notifTKahfMerged").map((s) => s.localDate)).size).toBe(2);
    expect([...dates].sort().at(-1)! <= addDays(TODAY, 13)).toBe(true);
    expect([...dates].some((d) => d >= addDays(TODAY, 7))).toBe(true);
    expect(full14.slots.length).toBeLessThanOrEqual(3 * 14 + 1);
    expect(3 * PLAN_HORIZON_DAYS + 1).toBeLessThan(IOS_PENDING_LIMIT);
    for (const d of dates) expect(full14.slots.filter((s) => s.localDate === d).length).toBeLessThanOrEqual(3);

    const base = { prefs: everything, prayers: prayerTimes(RIYADH, WINTER), habit: { days: days(streak(12)), pause: null } };
    const full = planNotifications(input(base));
    expect(summary(planNotifications(input({ ...base, standby: "rare" })))).toEqual(summary(full));
    const restricted = planNotifications(input({ ...base, standby: "restricted" }));
    const byDate = new Map<string, string[]>();
    for (const s of restricted.slots) byDate.set(s.localDate, [...(byDate.get(s.localDate) ?? []), s.type]);
    const cueDates = new Set(full.slots.filter((s) => WIRD_TYPES.has(s.type)).map((s) => s.localDate));
    expect(new Set(byDate.keys())).toEqual(cueDates);
    expect([...cueDates].some((d) => d >= addDays(TODAY, 7))).toBe(true);
    for (const [d, types] of byDate) expect(types).toEqual([full.slots.find((s) => s.localDate === d && WIRD_TYPES.has(s.type))?.type]);
    expect(restricted.skipped.some((s) => s.reason === "standby" && s.type === "streak_at_risk")).toBe(true);
    expect(full.slots.some((s) => s.templateId === "notifTKahf1" || s.templateId === "notifTKahf2")).toBe(true);
    expect(restricted.slots.some((s) => s.templateId === "notifTKahf1" || s.templateId === "notifTKahf2")).toBe(false);
  });
});

describe("optional flexible main sitting", () => {
  const fixture = (changes: Partial<PlannerInput> = {}) =>
    input({
      random: undefined,
      flexible: true,
      horizonDays: 1,
      habit: { days: days(streak(18)), pause: null },
      prefs: prefsWith({ anchor: { kind: "clock", minutes: 840 } }),
      routineFor: (date) => ({
        center: RIYADH.at(date, 900),
        from: RIYADH.at(date, 870),
        until: RIYADH.at(date, 945),
        strong: true,
      }),
      ...changes,
    });
  const minute = (overrides: Partial<PlannerInput> = {}) =>
    todayOf(planNotifications(fixture(overrides)), "wird_reminder")?.at;
  it("moves an eligible slot and keeps it after the old time only if pending", () => {
    expect(minute()).toEqual(RIYADH.at(TODAY, 890));
    expect(minute({ flexible: false })).toEqual(RIYADH.at(TODAY, 840));
    expect(minute({ now: RIYADH.at(TODAY, 870) })).toBeUndefined();
    expect(minute({ now: RIYADH.at(TODAY, 870), pendingMain: new Map([[TODAY, +RIYADH.at(TODAY, 890)]]) })).toEqual(
      RIYADH.at(TODAY, 890),
    );
    expect(planNotifications(fixture()).slots).toHaveLength(
      planNotifications(fixture({ flexible: false })).slots.length,
    );
  });
  it("keeps the original for children, choices, ambiguity, review order and a distant routine", () => {
    expect(minute({ profile: "child" })).toEqual(RIYADH.at(TODAY, 840));
    expect(minute({ plannedCues: new Map([[TODAY, "work"]]) })).toEqual(RIYADH.at(TODAY, 840));
    expect(minute({ routineFor: () => null })).toEqual(RIYADH.at(TODAY, 840));
    expect(
      minute({
        prefs: prefsWith({ anchor: { kind: "clock", minutes: 840 }, reviewAnchor: { kind: "clock", minutes: 880 } }),
      }),
    ).toEqual(RIYADH.at(TODAY, 840));
    expect(minute({ prefs: prefsWith({ anchor: { kind: "clock", minutes: 480 } }) })).toEqual(RIYADH.at(TODAY, 480));
  });
});
