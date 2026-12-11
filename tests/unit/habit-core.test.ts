/**
 * Habit core domain logic: dates, streak, grace, settle, earn-back, merge + server parity fixtures,
 * minimum wird, snapshots, milestones, user-state, full weeks, extras, D-02/D-05 rules & mixed-version
 * properties, rest days (D-28), settings (WP-03), and off-app queue (D-16).
 */
import fs from "node:fs";
import path from "node:path";
import * as fc from "fast-check";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { parseAddressForm } from "@/lib/engagement/address";
import { countFullWeeks } from "@/lib/engagement/facts";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, datesBetween, diffDays, isLocalDate, startOfWeek, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack } from "@/lib/habit/earn-back";
import { chooseExtras, completeExtra, emptyExtrasState, EXTRAS_PER_DAY, hideExtra, parseExtrasState, type ExtraKind } from "@/lib/habit/extras";
import { GraceCounter, GraceWalk, graceBalance, graceState } from "@/lib/habit/grace";
import { mergeHabitDays } from "@/lib/habit/merge";
import { isEveOfStreakTier, isStreakMilestone, nextStreakMilestone, streakTier } from "@/lib/habit/milestones";
import { meetsMinimum, minimumProgress, PAGE_UNITS, STUDY_RULES_FROM, tallyReviews } from "@/lib/habit/minimum";
import { createOffAppQueue, isOffAppSessionId, OFF_APP_UNDO_MS, offAppSessionId, offAppTargets } from "@/lib/habit/off-app";
import { changeRestWeekdays, isRestDay, restDaysBetween, restWeekdaysOn, type RestWeekdays, type Weekday } from "@/lib/habit/rest-days";
import { HABIT_RULES_FROM, oldRulesThroughOf, parseRunMarker, planOldRulesThrough, rulesOfRun, type HabitRules } from "@/lib/habit/rules-date";
import { accountHonorsEngagementSettings, celebratedKey, compareAppVersions, effectiveMonthCalendar, ENGAGEMENT_ADDRESS_KEY, HABIT_SETTING_KEYS, parseHabitSettings } from "@/lib/habit/settings";
import { isMakeUpOpen, planSettlement, settleGrace } from "@/lib/habit/settle";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import { computeStreak, lifetimeWirdDays, longestStreak, runLengthEndingOn, runStartsThrough, toDayMap } from "@/lib/habit/streak";
import { COUNTS_TOWARD_LENGTH, countsTowardLength, EARNED_STATUSES, effectiveStatus, STATUS_PRECEDENCE, toHabitDay, type DayStatus, type HabitDay, type HabitDayRow, type HabitPause } from "@/lib/habit/types";
import { userState } from "@/lib/habit/user-state";
import { parseHifzPlan } from "@/lib/hifz/plan";
import { deviceClock } from "@/lib/notifications/clock";
import { createHabitProjector, replayHabit } from "@/lib/notifications/habit-projection";
import { isSetAsideToday } from "@/lib/notifications/planner";

const TODAY = "2026-11-13";
const cutoff = (missed: string) => makeUpCutoffFor(missed);
const morning = atLocalTime(TODAY, 9 * 60);
const afternoon = atLocalTime(TODAY, 15 * 60);
const day = (localDate: string, status: DayStatus = "done", fullMet = false): HabitDay => ({ localDate, status, fullMet });
const run = (last: string, length: number, status: DayStatus = "done"): HabitDay[] =>
  Array.from({ length }, (_, i) => day(addDays(last, -(length - 1 - i)), status));
const T = (hour: number) => `2026-11-13T${String(hour).padStart(2, "0")}:00:00.000Z`;
const row = (overrides: Partial<HabitDayRow> = {}): HabitDayRow => {
  const base: HabitDayRow = {
    local_date: TODAY, status: "done", earned_status: "done", reason: null, excuse_updated_at: null,
    minimum_met: 0, full_met: 0, manzil_cycle_completed: 0, source_session_id: null, credited_through: null,
    tz: "Asia/Amman", created_at: T(8), updated_at: T(8), ...overrides,
  };
  return { ...base, status: effectiveStatus(base.earned_status, base.reason) };
};
const excuse = (reason: HabitDayRow["reason"], at: string) => row({ earned_status: null, reason, excuse_updated_at: at, created_at: at, updated_at: at });

describe("dates, streak, grace, settle & earn-back", () => {
  it("calendar date arithmetic and round-trip property", () => {
    expect([
      addDays("2026-03-28", 2), addDays("2026-10-24", 3), addDays("2024-02-28", 1), addDays("2026-12-31", 1),
      diffDays("2026-01-01", "2026-12-31"), weekdayOf("2026-11-13"), startOfWeek("2026-11-13", 6), startOfWeek("2026-11-13", 1),
      isLocalDate("2026-02-30"), isLocalDate("2026-02-28"), datesBetween("2026-11-12", "2026-11-11"),
    ]).toEqual(["2026-03-30", "2026-10-27", "2024-02-29", "2027-01-01", 364, 5, "2026-11-07", "2026-11-09", false, true, []]);
    fc.assert(fc.property(fc.integer({ min: -4000, max: 4000 }), (o) => {
      const m = addDays(TODAY, o);
      return isLocalDate(m) && diffDays(TODAY, m) === o && addDays(m, -o) === TODAY;
    }));
  });

  it("streak rules, grace make-up, future excuses, excused-today make-up, and no-double-count properties", () => {
    expect(computeStreak(toDayMap(run(addDays(TODAY, -1), 4)), TODAY, { makeUpOpen: false })).toMatchObject({ length: 4, atRisk: true, doneToday: false, todayStatus: null });
    expect(computeStreak(toDayMap(run(TODAY, 5)), TODAY, { makeUpOpen: false })).toMatchObject({ length: 5, atRisk: false, doneToday: true, startDay: addDays(TODAY, -4) });
    const broken = toDayMap(run(addDays(TODAY, -2), 6));
    expect(computeStreak(broken, TODAY, { makeUpOpen: false }).length).toBe(0);
    expect(computeStreak(broken, TODAY, { makeUpOpen: true })).toMatchObject({ length: 6, makeUpPending: true, atRisk: true });

    const graced = [...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), "grace")];
    expect(computeStreak(toDayMap(graced), TODAY, { makeUpOpen: true })).toMatchObject({ length: 4, makeUpPending: true, atRisk: true });
    expect(computeStreak(toDayMap(graced), TODAY, { makeUpOpen: false })).toMatchObject({ length: 4, makeUpPending: false });
    expect(computeStreak(toDayMap([...graced, day(TODAY)]), TODAY, { makeUpOpen: true })).toMatchObject({ length: 5, makeUpPending: true, doneToday: true });
    for (const st of ["excused", "paused"] as const) expect(computeStreak(toDayMap([...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), st)]), TODAY, { makeUpOpen: true }).makeUpPending).toBe(false);

    const mixed = toDayMap([day(addDays(TODAY, -4)), day(addDays(TODAY, -3), "excused"), day(addDays(TODAY, -2), "paused"), day(addDays(TODAY, -1), "grace"), day(TODAY, "made_up")]);
    expect([computeStreak(mixed, TODAY, { makeUpOpen: false }).length, longestStreak(mixed, TODAY)]).toEqual([4, 4]);
    const futureEx = toDayMap([...run(addDays(TODAY, -1), 2), day(addDays(TODAY, 3), "excused")]);
    expect([computeStreak(futureEx, TODAY, { makeUpOpen: false }).length, longestStreak(futureEx, TODAY)]).toEqual([2, 2]);
    const exToday = toDayMap([...run(addDays(TODAY, -2), 8), day(TODAY, "excused")]);
    expect(computeStreak(exToday, TODAY, { makeUpOpen: true })).toMatchObject({ length: 9, makeUpPending: true, todayStatus: "excused" });
    expect(computeStreak(exToday, TODAY, { makeUpOpen: false })).toMatchObject({ length: 1, makeUpPending: false });

    const statuses: DayStatus[] = ["done", "made_up", "earned_back", "excused", "paused", "grace"];
    fc.assert(fc.property(fc.uniqueArray(fc.record({ offset: fc.integer({ min: -2, max: 20 }), status: fc.constantFrom(...statuses) }), { selector: (e) => e.offset, maxLength: 20 }), fc.boolean(), (entries, makeUpOpen) => {
      const days = toDayMap(entries.map(({ offset, status }) => day(addDays(TODAY, -offset), status)));
      return computeStreak(days, TODAY, { makeUpOpen }).length <= entries.filter(({ offset, status }) => offset >= 0 && COUNTS_TOWARD_LENGTH[status]).length;
    }));
    fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 60 }), { maxLength: 40 }), (offsets) => {
      const days = toDayMap(offsets.map((o) => day(addDays(TODAY, -o))));
      const v = computeStreak(days, TODAY, { makeUpOpen: false });
      return v.length <= days.size && v.length <= longestStreak(days, TODAY);
    }));
  });

  it("grace balance, settle pass + properties, and earn-back paths", () => {
    const gDays = (n: number) => toDayMap(run(addDays(TODAY, -1), n));
    expect([2, 3, 9, 10, 40].map((n) => graceBalance(gDays(n), TODAY))).toEqual([0, 1, 1, 2, 2]);
    expect([
      graceBalance(toDayMap([...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), "grace")]), TODAY),
      graceBalance(toDayMap([day(addDays(TODAY, -1), "grace")]), TODAY),
      graceBalance(toDayMap(run(addDays(TODAY, -1), 5, "excused")), TODAY),
    ]).toEqual([0, 0, 0]);

    const base = run(addDays(TODAY, -2), 5);
    expect([planSettlement({ days: base, today: TODAY, now: morning, makeUpCutoffFor: cutoff, pause: null }), isMakeUpOpen({ today: TODAY, now: morning, makeUpCutoffFor: cutoff })]).toEqual([[], true]);
    expect(planSettlement({ days: base, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([{ localDate: addDays(TODAY, -1), status: "grace" }]);
    expect(planSettlement({ days: run(addDays(TODAY, -5), 10), today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([{ localDate: addDays(TODAY, -4), status: "grace" }, { localDate: addDays(TODAY, -3), status: "grace" }]);
    expect(planSettlement({ days: [...run(addDays(TODAY, -4), 4), day(addDays(TODAY, -2))], today: TODAY, now: morning, makeUpCutoffFor: cutoff, pause: null })).toEqual([{ localDate: addDays(TODAY, -3), status: "grace" }]);
    expect(planSettlement({ days: [], today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([]);
    expect(planSettlement({ days: run(addDays(TODAY, -2), 2), today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([]);
    const pause = { start: addDays(TODAY, -2), end: addDays(TODAY, 5) };
    expect(planSettlement({ days: base.slice(0, 3), today: TODAY, now: morning, makeUpCutoffFor: cutoff, pause }).filter((w) => w.status === "paused").map((w) => w.localDate)).toEqual([addDays(TODAY, -2), addDays(TODAY, -1), TODAY]);

    fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 30 }), fc.integer({ min: 0, max: 23 * 60 }), (offsets, minutes) => {
      const now = atLocalTime(TODAY, minutes);
      const days = offsets.map((o) => day(addDays(TODAY, -o)));
      const writes = planSettlement({ days, today: TODAY, now, makeUpCutoffFor: cutoff, pause: null });
      const settled = [...days, ...writes.map((w) => day(w.localDate, w.status))];
      const map = toDayMap(settled);
      return writes.filter((w) => w.status === "grace").every((w) => map.has(addDays(w.localDate, -1)) && graceBalance(map, w.localDate) > 0)
        && planSettlement({ days: settled, today: TODAY, now, makeUpCutoffFor: cutoff, pause: null }).length === 0;
    }));

    const lastDay = addDays(TODAY, -3);
    const broken = run(lastDay, 10);
    expect(findEarnBack(toDayMap([...broken, day(addDays(lastDay, 2))]), addDays(lastDay, 2), { makeUpOpen: false })).toMatchObject({ brokenLength: 10, daysDone: 1, succeeded: false, windowStart: addDays(lastDay, 2) });
    const h3 = toDayMap([...broken, ...run(addDays(lastDay, 4), 3)]);
    expect(findEarnBack(h3, addDays(lastDay, 4), { makeUpOpen: false })).toMatchObject({ succeeded: true, restoreDays: [addDays(lastDay, 1)] });
    h3.set(addDays(lastDay, 1), day(addDays(lastDay, 1), "earned_back"));
    expect(computeStreak(h3, addDays(lastDay, 4), { makeUpOpen: false }).length).toBe(14);
    expect(findEarnBack(toDayMap([...broken, day(addDays(lastDay, 3), "done", true), day(addDays(lastDay, 4), "done", true)]), addDays(lastDay, 4), { makeUpOpen: false })).toMatchObject({ succeeded: true, restoreDays: [addDays(lastDay, 1), addDays(lastDay, 2)] });
    const nonConsec = addDays(TODAY, -4);
    expect(findEarnBack(toDayMap([...run(nonConsec, 8), day(addDays(nonConsec, 2), "done", true), day(addDays(nonConsec, 4), "done", true)]), TODAY, { makeUpOpen: false })).toMatchObject({ lastDay: nonConsec, succeeded: true, fullDone: 2, restoreDays: [addDays(nonConsec, 1), addDays(nonConsec, 3)] });
    expect([
      findEarnBack(toDayMap(run(lastDay, 6)), addDays(lastDay, 2), { makeUpOpen: false }),
      findEarnBack(toDayMap(broken), addDays(lastDay, 5), { makeUpOpen: false }),
      findEarnBack(toDayMap(broken), addDays(lastDay, 4), { makeUpOpen: false }),
      findEarnBack(toDayMap(broken), addDays(lastDay, 2), { makeUpOpen: true }),
    ]).toEqual([null, null, null, null]);
    expect(findEarnBack(toDayMap(broken), addDays(lastDay, 3), { makeUpOpen: false })).toMatchObject({ succeeded: false });
  });
});

describe("minimum wird, snapshots, milestones, user-state, full weeks, extras, settings & off-app", () => {
  it("minimum wird tally, chunks, retention/study rules, and STUDY_RULES_FROM", () => {
    const min = { pages: 1, minutes: 5 };
    const [ayahPlan, pagePlan] = [{ studyCounts: false, retentionCounts: true }, { studyCounts: false, retentionCounts: false }];
    const tenAyat = Array.from({ length: 10 }, (_, i) => ({ cardId: `2:${i + 1}`, durationMs: null }));
    expect([tallyReviews(tenAyat, ayahPlan).pageUnits, meetsMinimum(tallyReviews(tenAyat, ayahPlan), min), meetsMinimum(tallyReviews(tenAyat.slice(1), ayahPlan), min)]).toEqual([PAGE_UNITS, true, false]);
    expect([
      tallyReviews([{ cardId: "2:1", durationMs: 4 * 60 * 60_000 }], ayahPlan).countedMs,
      meetsMinimum(tallyReviews([{ cardId: "2:1", durationMs: 299_000 }], ayahPlan), min),
      meetsMinimum(tallyReviews([{ cardId: "2:1", durationMs: 300_000 }], ayahPlan), min),
    ]).toEqual([10 * 60_000, false, true]);
    const study = ["word:2:255:1", "qiraat:2:255", "asbab:2:189"].flatMap((cardId) => Array.from({ length: 4 }, () => ({ cardId, durationMs: 10_000 })));
    expect(tallyReviews(study, pagePlan)).toEqual({ pageUnits: 12 * (PAGE_UNITS / 10), countedMs: 120_000, memorizeStep: false });
    const ret = [{ cardId: "2:255", durationMs: 60_000 }, { cardId: "mutashabihat:2:255", durationMs: 60_000 }];
    expect(tallyReviews(ret, pagePlan)).toEqual({ pageUnits: 0, countedMs: 0, memorizeStep: false });
    expect(tallyReviews(ret, ayahPlan)).toEqual({ pageUnits: 2 * (PAGE_UNITS / 10), countedMs: 120_000, memorizeStep: false });
    expect(tallyReviews([{ cardId: "mutashabihat:nq-sim-8b30dec1a07d6e:0", durationMs: 0 }], pagePlan).pageUnits).toBe(PAGE_UNITS / 10);

    const before = addDays(STUDY_RULES_FROM, -1);
    const words = Array.from({ length: 40 }, (_, i) => ({ cardId: `word:2:255:${i + 1}`, durationMs: 10_000, localDate: before }));
    expect(tallyReviews(words, pagePlan)).toEqual({ pageUnits: 0, countedMs: 0, memorizeStep: false });
    expect(tallyReviews(words, { studyCounts: true, retentionCounts: false })).toEqual({ pageUnits: 0, countedMs: 400_000, memorizeStep: false });
    const oldAyat = Array.from({ length: 10 }, (_, i) => ({ cardId: `2:${i + 1}`, durationMs: null, localDate: before }));
    expect([tallyReviews(oldAyat, pagePlan).pageUnits, tallyReviews(oldAyat.map((r) => ({ ...r, localDate: STUDY_RULES_FROM })), pagePlan).pageUnits]).toEqual([PAGE_UNITS, 0]);

    const cover = ["1-4", "5-8", "9-12", "13-15"].map((l) => ({ cardId: `chunk:madani15:582:${l}`, durationMs: 30_000 }));
    expect([
      meetsMinimum(tallyReviews([{ cardId: "page:madani15:582", durationMs: 0 }], pagePlan), min),
      tallyReviews([{ cardId: "chunk:madani15:582:1-4", durationMs: 0 }], pagePlan).pageUnits,
      tallyReviews([{ cardId: "chunk:madani15:582:1-15", durationMs: 0 }], pagePlan).pageUnits,
      tallyReviews(cover, pagePlan).pageUnits, meetsMinimum(tallyReviews(cover, pagePlan), min),
      tallyReviews([{ cardId: "seam:madani15:582", durationMs: 0 }], pagePlan).pageUnits * 4,
      tallyReviews([{ cardId: "2:255", durationMs: 0 }], ayahPlan).pageUnits * 10,
      meetsMinimum(tallyReviews([{ cardId: "chunk:madani15:582:1-4", durationMs: 120_000 }], pagePlan), min),
      minimumProgress(tallyReviews([{ cardId: "half:madani15:582:a", durationMs: 0 }], pagePlan), min),
    ]).toEqual([true, (PAGE_UNITS * 4) / 15, PAGE_UNITS, PAGE_UNITS, true, PAGE_UNITS, PAGE_UNITS, false, 0.5]);
  });

  it("snapshots, headline precedence, declined earn-back, milestones, userState, full weeks, extras & settings", () => {
    const snap = (days: HabitDay[], extra: Partial<Parameters<typeof buildHabitSnapshot>[0]> = {}, now = afternoon) =>
      buildHabitSnapshot({ days, today: TODAY, now, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null, ...extra });
    expect(snap([]).headline).toEqual({ kind: "empty" });
    expect(snap([], { hasPlan: true }).headline).toEqual({ kind: "start" });
    expect(snap(run(TODAY, 3)).headline).toEqual({ kind: "done_today", length: 3 });
    expect(snap(run(addDays(TODAY, -1), 3)).headline).toEqual({ kind: "at_risk", length: 3 });
    expect(snap(run(addDays(TODAY, -2), 3), {}, morning).headline).toMatchObject({ kind: "make_up_open", length: 3 });
    expect(snap(run(addDays(TODAY, -2), 3)).headline).toEqual({ kind: "fresh_start", longest: 3 });
    expect(snap(run(addDays(TODAY, -3), 2), { hasPlan: true }).headline.kind).toBe("fresh_start");
    expect(snap(run(addDays(TODAY, -3), 9)).headline).toMatchObject({ kind: "earn_back" });
    expect(snap([...run(addDays(TODAY, -1), 2), day(TODAY, "excused")]).headline).toEqual({ kind: "excused_today", length: 3 });
    expect(snap([...run(addDays(TODAY, -2), 5), day(TODAY, "excused")], {}, morning).headline.kind).toBe("make_up_open");
    expect(snap([...run(addDays(TODAY, -2), 5), day(TODAY, "excused")]).headline.kind).toBe("excused_today");
    const gracedToday = [...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), "grace"), day(TODAY)];
    expect(snap(gracedToday, {}, morning).headline).toMatchObject({ kind: "make_up_open", length: 5 });
    expect(snap(gracedToday).headline).toEqual({ kind: "done_today", length: 5 });
    expect(snap(run(TODAY, 12), { goal: { target: 7, start: addDays(TODAY, -4) } })).toMatchObject({ goal: { target: 7, done: 5, reached: false }, graceHeld: 2, recentGraceDay: null });

    const FRI: RestWeekdays = { weekdays: [5], from: "2026-11-01", previous: null };
    const kept = run(addDays(TODAY, -1), 3);
    expect([
      snap([...kept, day(TODAY, "excused")], { rest: FRI }).headline.kind,
      snap([...kept, day(TODAY, "paused")], { rest: FRI, pause: { start: addDays(TODAY, -1), end: addDays(TODAY, 3) } }).headline.kind,
      snap([...kept, day(TODAY, "paused")], { rest: FRI }).headline,
      snap([...kept, day(TODAY, "paused")]).headline,
      snap(kept, { rest: FRI }).headline.kind,
      snap(run(addDays(TODAY, -3), 3), { rest: FRI }).headline,
      snap([], { rest: FRI, hasPlan: true }).headline.kind,
      snap([...kept, day(TODAY)], { rest: FRI }).headline.kind,
      snap(run(addDays(TODAY, -2), 3), { rest: FRI }, morning).headline.kind,
    ]).toEqual(["excused_today", "paused", { kind: "rest_day", length: 3 }, { kind: "kept_today", length: 3 }, "rest_day", { kind: "rest_day", length: 0 }, "rest_day", "done_today", "make_up_open"]);

    const ebHist = [...run(addDays(TODAY, -4), 10, "excused"), day(addDays(TODAY, -2)), day(addDays(TODAY, -1))];
    const ebOpen = snap(ebHist);
    expect(ebOpen.headline.kind).toBe("earn_back");
    const ws = ebOpen.headline.kind === "earn_back" ? ebOpen.headline.earnBack.windowStart : "";
    expect(snap(ebHist, { earnBackDeclined: ws }).headline).toEqual({ kind: "at_risk", length: 2 });
    const third = [...ebHist, day(TODAY)];
    expect(planSettlement({ days: third, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([{ localDate: addDays(TODAY, -3), status: "earned_back" }]);
    expect(planSettlement({ days: third, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null, earnBackDeclined: ws })).toEqual([]);
    expect(findEarnBack(toDayMap(third), TODAY, { makeUpOpen: false, declined: ws })).toBeNull();

    expect([3, 7, 14, 30, 40, 50, 100, 200, 250, 300, 365, 400, 500].every(isStreakMilestone)).toBe(true);
    expect([1, 2, 8, 41, 260, 366].some(isStreakMilestone)).toBe(false);
    expect([nextStreakMilestone(200), nextStreakMilestone(40), nextStreakMilestone(365), streakTier(6), streakTier(30), isEveOfStreakTier(13)]).toEqual([250, 50, 400, 0, 3, true]);

    const act = (os: number[]) => new Set(os.map((o) => addDays(TODAY, -o)));
    expect([
      userState(new Set(), null, TODAY), userState(act([0]), TODAY, TODAY), userState(act([0, 3]), "2026-01-01", TODAY),
      userState(act([0, 10]), "2026-01-01", TODAY), userState(act([0, 40]), "2026-01-01", TODAY),
      userState(act([2]), "2026-01-01", TODAY), userState(act([12]), "2026-01-01", TODAY), userState(act([45]), "2026-01-01", TODAY),
    ]).toEqual(["new", "new", "current", "reactivated", "resurrected", "at_risk_weekly", "at_risk_monthly", "dormant"]);

    const full7 = run("2026-11-13", 7);
    expect([
      countFullWeeks(toDayMap(full7), "2026-11-13", 6), countFullWeeks(toDayMap(full7), "2026-11-12", 6),
      countFullWeeks(toDayMap([...run("2026-11-12", 6), day("2026-11-13", "excused")]), "2026-11-14", 6),
      countFullWeeks(toDayMap([...run("2026-11-12", 6), day("2026-11-13", "grace")]), "2026-11-14", 6),
      countFullWeeks(toDayMap(Array.from({ length: 7 }, (_, i) => day(addDays("2026-11-07", i), "excused"))), "2026-11-14", 6),
    ]).toEqual([1, 0, 1, 0, 0]);

    const ctx = (o: Partial<Parameters<typeof chooseExtras>[1]> = {}) => ({ today: TODAY, inboxCount: 2, hasMemorizedPages: true, memorizeToday: true, doneToday: new Set<ExtraKind>(), ...o });
    let exSt = emptyExtrasState(TODAY);
    expect(chooseExtras(exSt, ctx())).toHaveLength(EXTRAS_PER_DAY);
    expect(chooseExtras(exSt, ctx({ inboxCount: 0, hasMemorizedPages: false, memorizeToday: false }))).toEqual([]);
    expect(chooseExtras(exSt, ctx({ inboxCount: 0, hasMemorizedPages: false }))).toEqual(["deepen"]);
    exSt = hideExtra(exSt, "salah");
    expect(chooseExtras(exSt, ctx())).not.toContain("salah");
    let nextEx = parseExtrasState(JSON.stringify(exSt), addDays(TODAY, 1));
    expect(nextEx.hidden).toEqual([]);
    nextEx = hideExtra(hideExtra(nextEx, "salah"), "salah");
    expect(nextEx.snoozedUntil.salah).toBe(addDays(TODAY, 15));
    expect(chooseExtras(parseExtrasState(JSON.stringify(nextEx), addDays(TODAY, 10)), ctx({ today: addDays(TODAY, 10) }))).not.toContain("salah");
    expect(completeExtra(nextEx, "salah").skips.salah).toBe(0);
    expect(parseExtrasState("{bad", TODAY)).toEqual(emptyExtrasState(TODAY));
    expect(parseExtrasState(JSON.stringify({ date: TODAY, hidden: ["connect", "salah"], done: ["connect"], skips: { connect: 2, salah: 1 }, snoozedUntil: { connect: addDays(TODAY, 3) } }), TODAY)).toEqual({ date: TODAY, hidden: ["salah"], done: [], skips: { salah: 1 }, snoozedUntil: {} });

    const parse = (e: [string, string][]) => parseHabitSettings(new Map(e));
    expect(parse([])).toMatchObject({ hasPlan: false, restWeekdays: null, profile: "self", hijriOffset: 0, showStreak: true, monthGoal: 80, monthCalendar: null, elsewhere: null, earnBackDeclined: null, lighter: null, clientMin: null, reminderDevice: null });
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: "2026-11-20", previous: { pages: 1, minutes: 5 } };
    expect([
      parse([["device_learner_profile", "child"]]).profile, parse([["device_learner_profile", "hafiz"]]).profile,
      parse([["habit_profile", "child"]]).profile, parse([["habit_hijri_offset", "-2"]]).hijriOffset,
      parse([["habit_hijri_offset", "3"]]).hijriOffset, parse([["habit_hijri_offset", "1.5"]]).hijriOffset,
      parse([["habit_show_streak", "false"]]).showStreak, parse([["habit_show_streak", "true"]]).showStreak,
      parse([["habit_month_goal", "off"]]).monthGoal, parse([["habit_month_goal", "90"]]).monthGoal, parse([["habit_month_goal", "85"]]).monthGoal,
      parse([["habit_month_calendar", "gregorian"]]).monthCalendar, parse([["habit_month_calendar", "julian"]]).monthCalendar,
      parse([["habit_elsewhere", "2026-11-20"]]).elsewhere, parse([["habit_elsewhere", "true"]]).elsewhere,
      parse([["habit_earnback_declined", "2026-11-11"]]).earnBackDeclined,
      parse([["habit_lighter", JSON.stringify(lighter)]]).lighter,
      parse([["habit_lighter", JSON.stringify({ ...lighter, until: "soon" })]]).lighter,
      parse([["habit_client_min", "1.0.22"]]).clientMin, parse([["habit_client_min", "new"]]).clientMin,
      parse([["habit_reminder_device", "k-1f2e"]]).reminderDevice,
      parse([["hifz_plan", JSON.stringify({})]]).hasPlan,
    ]).toEqual(["child", "self", "self", -2, 0, 0, false, true, null, 90, 80, "gregorian", null, "2026-11-20", null, "2026-11-11", lighter, null, "1.0.22", null, "k-1f2e", parseHifzPlan(JSON.stringify({})) !== null]);
    expect([
      effectiveMonthCalendar({ monthCalendar: null }, "ar", true), effectiveMonthCalendar({ monthCalendar: null }, "en", true),
      effectiveMonthCalendar({ monthCalendar: "hijri" }, "en", true), effectiveMonthCalendar({ monthCalendar: "hijri" }, "ar", false),
      accountHonorsEngagementSettings({ clientMin: null }), accountHonorsEngagementSettings({ clientMin: "1.0.21" }),
      accountHonorsEngagementSettings({ clientMin: "1.0.22" }), accountHonorsEngagementSettings({ clientMin: "1.1.0" }),
      compareAppVersions("1.0.9", "1.0.10"), compareAppVersions("1.0.22", "1.0.22"), compareAppVersions("1.0", "1.0.22"),
      celebratedKey("2026-11-01", 30), celebratedKey("life", 100), isSyncableUserSetting(celebratedKey("life", 100)),
      isSyncableUserSetting(ENGAGEMENT_ADDRESS_KEY), parseAddressForm("f"), parseAddressForm("x"), parseAddressForm(undefined),
    ]).toEqual(["hijri", "gregorian", "hijri", "gregorian", false, false, true, true, -1, 0, null, "habit_celebrated_2026-11-01_30", "habit_celebrated_life_100", true, false, "f", "m", "m"]);
    for (const key of Object.values(HABIT_SETTING_KEYS)) if (key.startsWith("habit_")) expect(isSyncableUserSetting(key)).toBe(true);
  });

  it("off-app undo queue, targets, toHabitDay markers, and real-session merge tie-break (D-16)", async () => {
    const timers: number[] = [];
    createOffAppQueue({ setTimer: (_r, ms) => timers.push(ms), clearTimer: () => undefined }).stage({ id: "a", date: TODAY, target: "today", commit: async () => undefined });
    expect([timers, OFF_APP_UNDO_MS]).toEqual([[8_000], 8_000]);

    const fake = () => {
      const m = new Map<number, () => void>();
      let n = 0;
      let bg: (() => void) | null = null;
      return {
        deps: { setTimer: (r: () => void) => { m.set(++n, r); return n; }, clearTimer: (id: unknown) => { m.delete(id as number); }, onBackground: (r: () => void) => { bg = r; return () => { bg = null; }; } },
        fireAll: () => [...m.values()].forEach((r) => r()), bg: () => bg?.(), size: () => m.size,
      };
    };
    const tick = () => new Promise((res) => setTimeout(res, 0));
    const t = fake();
    const c1 = jest.fn(async () => undefined);
    const q = createOffAppQueue(t.deps);
    q.stage({ id: "a", date: TODAY, target: "today", commit: c1 });
    expect([q.pending()?.id, q.undo("a"), t.size()]).toEqual(["a", true, 0]);
    t.bg(); t.fireAll(); await q.flush();
    expect([c1.mock.calls.length, q.pending(), q.undo("a")]).toEqual([0, null, false]);

    q.stage({ id: "a", date: TODAY, target: "today", commit: c1 });
    t.fireAll(); await tick();
    expect([c1.mock.calls.length, q.undo("a")]).toEqual([1, false]);
    const c2 = jest.fn(async () => undefined);
    q.stage({ id: "b", date: TODAY, target: "today", commit: c2 });
    t.bg(); await tick(); t.fireAll(); await tick();
    expect(c2).toHaveBeenCalledTimes(1);
    const c3 = jest.fn(async () => undefined);
    q.stage({ id: "c", date: TODAY, target: "today", commit: c3 });
    q.stage({ id: "d", date: TODAY, target: "today", commit: async () => undefined });
    await tick();
    expect([c3.mock.calls.length, q.pending()?.id]).toEqual([1, "d"]);

    const sn = (todayStatus: DayStatus | null, makeUpPending: boolean) => ({ today: TODAY, streak: { todayStatus, makeUpPending } as Parameters<typeof offAppTargets>[0]["streak"] });
    expect([
      offAppTargets(sn(null, true), { hasPlan: true }), offAppTargets(sn("done", false), { hasPlan: true }),
      offAppTargets(sn("excused", false), { hasPlan: true }).today, offAppTargets(sn(null, false), { hasPlan: true, staged: TODAY }).today,
      offAppTargets(sn(null, true), { hasPlan: false }),
    ]).toEqual([{ today: TODAY, yesterday: addDays(TODAY, -1) }, { today: null, yesterday: null }, TODAY, null, { today: null, yesterday: null }]);

    const offRow = row({ minimum_met: 1, source_session_id: offAppSessionId("6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10"), tz: "UTC" });
    expect(toHabitDay(offRow)).toEqual({ localDate: TODAY, status: "done", fullMet: false, offApp: true });
    expect([
      toHabitDay({ ...offRow, status: "made_up", earned_status: "made_up" })?.offApp,
      toHabitDay({ ...offRow, source_session_id: null })?.offApp,
      toHabitDay({ ...offRow, source_session_id: "3b7e9c10-2d4f-4a8b-9c61-5e0f1a2b3c4d" })?.offApp,
      toHabitDay({ ...offRow, status: "excused", reason: "other", excuse_updated_at: offRow.created_at })?.offApp,
      isOffAppSessionId(offRow.source_session_id), isOffAppSessionId(null),
    ]).toEqual([true, undefined, undefined, undefined, true, false]);

    const offMax = row({ minimum_met: 1, source_session_id: offAppSessionId("ffffffff-ffff-4fff-8fff-ffffffffffff"), tz: "UTC" });
    fc.assert(fc.property(fc.uuid(), (uuid) => {
      const real = row({ minimum_met: 1, source_session_id: uuid, tz: "UTC" });
      expect(mergeHabitDays(offMax, real).source_session_id).toBe(uuid);
      expect(mergeHabitDays(real, offMax).source_session_id).toBe(uuid);
    }));
    expect(mergeHabitDays(offMax, row({ minimum_met: 1, source_session_id: "session_m3x_ab12cd34", tz: "UTC" })).source_session_id).toBe("session_m3x_ab12cd34");
    expect(mergeHabitDays(row({ minimum_met: 1, source_session_id: null, tz: "UTC" }), offMax).source_session_id).toBe(offMax.source_session_id);
  });
});

describe("D-02/D-05 rules date, per-run grace, rest days (D-28), and mixed-version properties", () => {
  it("rules date, per-run grace, 100-day cap, grace farming prevention, markers, and rest days", () => {
    const FROM = addDays(TODAY, -12);
    const rules = (m: Partial<HabitRules> = {}): HabitRules => ({ from: FROM, oldRulesThrough: null, ...m });
    const settledMap = (days: HabitDay[], today: string, given: HabitRules) => {
      const map = toDayMap(days);
      const first = [...map.keys()].sort()[0] ?? today;
      for (let d = addDays(first, 1); d <= today; d = addDays(d, 1)) {
        for (const w of planSettlement({ days: [...map.values()], today: d, now: atLocalTime(d, 15 * 60), makeUpCutoffFor: cutoff, pause: null, rules: given })) map.set(w.localDate, day(w.localDate, w.status));
      }
      return map;
    };

    const statuses: DayStatus[] = ["done", "excused", "grace", "paused", "done", "done", "done", "made_up", "earned_back", "done"];
    const h10 = toDayMap(statuses.map((s, i) => day(addDays(TODAY, i - 9), s)));
    expect([computeStreak(h10, TODAY, { makeUpOpen: false, rules: rules() }).length, longestStreak(h10, TODAY, rules()), computeStreak(h10, TODAY, { makeUpOpen: false }).length, countsTowardLength("grace", "new"), countsTowardLength("grace", "old")]).toEqual([6, 6, 9, false, true]);

    const straddle = [...run(addDays(TODAY, -1), 20), day(addDays(TODAY, -15), "excused"), day(addDays(TODAY, -5), "grace")];
    const afterStraddle = toDayMap([...straddle, ...run(addDays(TODAY, 5), 4), day(addDays(TODAY, 3), "grace")]);
    expect([computeStreak(toDayMap(straddle), TODAY, { makeUpOpen: false, rules: rules() }).length, computeStreak(afterStraddle, addDays(TODAY, 5), { makeUpOpen: false, rules: rules() }).length, longestStreak(afterStraddle, addDays(TODAY, 5), rules())]).toEqual([20, 3, 20]);

    const r20 = rules({ from: addDays(TODAY, -20) });
    const g10 = settledMap(run(addDays(TODAY, -2), 10), TODAY, r20);
    expect([g10.get(addDays(TODAY, -1))?.status, computeStreak(g10, TODAY, { makeUpOpen: false, rules: r20 }).length]).toEqual(["grace", 10]);

    expect([1, 7, 8, 12].map((n) => graceBalance(toDayMap(run(addDays(TODAY, -1), n)), TODAY, rules()))).toEqual([1, 1, 2, 2]);
    expect(graceState(toDayMap(run(addDays(TODAY, -1), 3)), TODAY, rules()).nextGraceIn).toBe(5);
    const miss2 = settledMap([day(addDays(TODAY, -4)), day(addDays(TODAY, -2))], TODAY, rules());
    expect([[...miss2.values()].filter((e) => e.status === "grace").map((e) => e.localDate), graceBalance(miss2, TODAY, rules())]).toEqual([[addDays(TODAY, -3)], 0]);
    const r200 = rules({ from: addDays(TODAY, -200) });
    expect([99, 105, 106, 150].map((n) => graceBalance(toDayMap(run(addDays(TODAY, -1), n)), TODAY, r200))).toEqual([2, 2, 3, 3]);

    const r60 = rules({ from: addDays(TODAY, -60) });
    const newRun = settledMap([...run(addDays(TODAY, -10), 30), ...run(addDays(TODAY, -1), 2)], TODAY, r60);
    expect([...newRun.values()].filter((e) => e.status === "grace")).toHaveLength(2);
    expect(computeStreak(newRun, TODAY, { makeUpOpen: false, rules: r60 })).toMatchObject({ startDay: addDays(TODAY, -2), length: 2 });
    expect(graceBalance(newRun, TODAY, r60)).toBe(1);

    const f40 = addDays(TODAY, -40);
    const farm = settledMap(Array.from({ length: 21 }, (_, i) => day(addDays(f40, i * 2))), TODAY, rules({ from: f40 }));
    expect([...farm.values()].filter((e) => e.status === "grace").length).toBeLessThanOrEqual(runStartsThrough(farm, TODAY).length + Math.floor(21 / 7));
    expect(longestStreak(farm, TODAY, rules({ from: f40 }))).toBeLessThanOrEqual(3);
    expect(longestStreak(farm, TODAY, { from: "9999-12-31", oldRulesThrough: null })).toBeGreaterThan(longestStreak(farm, TODAY, rules({ from: f40 })));

    const start9 = addDays(TODAY, -9);
    const m9 = toDayMap([...run(addDays(TODAY, -1), 9), day(addDays(TODAY, -5), "grace")]);
    expect([
      computeStreak(m9, TODAY, { makeUpOpen: false, rules: rules() }).length,
      computeStreak(m9, TODAY, { makeUpOpen: false, rules: rules({ oldRulesThrough: start9 }) }).length,
      runLengthEndingOn(m9, addDays(TODAY, -1), rules({ oldRulesThrough: start9 })),
      computeStreak(toDayMap([...m9.values(), day(addDays(TODAY, -10))]), TODAY, { makeUpOpen: false, rules: rules({ oldRulesThrough: start9 }) }).length,
      rulesOfRun(addDays(start9, 1), rules({ oldRulesThrough: start9 })),
    ]).toEqual([8, 9, 9, 10, "new"]);

    const restored = toDayMap([...run(addDays(TODAY, -2), 2, "earned_back"), day(addDays(TODAY, -1))]);
    expect([
      graceBalance(toDayMap(run(addDays(TODAY, -1), 1)), TODAY, rules()),
      graceBalance(restored, TODAY, { from: "9999-12-31", oldRulesThrough: null }),
      graceBalance(restored, TODAY, rules()),
      graceBalance(toDayMap([day(addDays(TODAY, -3)), day(addDays(TODAY, -2), "grace"), day(addDays(TODAY, -1), "grace")]), TODAY, rules()),
    ]).toEqual([1, 1, 1, 0]);

    const mkDates = [...run(addDays(TODAY, -8), 3), ...run(addDays(TODAY, -1), 4), day(addDays(TODAY, -3), "grace")].map((e) => e.localDate);
    const through = planOldRulesThrough({ dates: mkDates, today: TODAY, rules: rules() });
    expect([
      through, rulesOfRun(addDays(TODAY, -10), rules({ oldRulesThrough: through })), rulesOfRun(addDays(TODAY, -4), rules({ oldRulesThrough: through })),
      planOldRulesThrough({ dates: mkDates, today: TODAY, rules: rules({ oldRulesThrough: TODAY }) }),
      planOldRulesThrough({ dates: [addDays(TODAY, -20)], today: TODAY, rules: rules() }),
      parseRunMarker('["2026-11-30","2026-11-29","bad",3]'), parseRunMarker("2026-12-01"), parseRunMarker('"2026-12-01"'), parseRunMarker("{oops"),
      oldRulesThroughOf(["2026-12-10", '["2026-12-01","2026-12-20"]', "{oops"]), oldRulesThroughOf([]), rulesOfRun("2026-11-27"), rulesOfRun(HABIT_RULES_FROM),
    ]).toEqual([addDays(TODAY, -1), "old", "old", null, null, ["2026-11-29", "2026-11-30"], ["2026-12-01"], ["2026-12-01"], [], "2026-12-20", null, "old", "new"]);

    // Rest days (D-28)
    const NEW_R: HabitRules = { from: "2020-01-01", oldRulesThrough: null };
    const FRI: RestWeekdays = { weekdays: [5], from: "2026-11-01", previous: null };
    const settleR = (days: HabitDay[], o: { now?: Date; today?: string; rest?: RestWeekdays | null; pause?: HabitPause | null } = {}) =>
      planSettlement({ days, today: o.today ?? TODAY, now: o.now ?? afternoon, makeUpCutoffFor: cutoff, pause: o.pause ?? null, rules: NEW_R, rest: o.rest === undefined ? FRI : o.rest });
    const applyR = (days: HabitDay[], ws: { localDate: string; status: DayStatus }[]) => [...days, ...ws.map((w) => day(w.localDate, w.status))].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));

    const r4 = run(addDays(TODAY, -1), 4);
    const w4 = settleR(r4, { now: morning });
    expect(w4).toEqual([{ localDate: TODAY, status: "paused" }]);
    expect(buildHabitSnapshot({ days: applyR(r4, w4), today: TODAY, now: afternoon, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null, rules: NEW_R, rest: FRI }).headline).toEqual({ kind: "rest_day", length: 4 });
    expect(computeStreak(toDayMap([...applyR(r4, w4), day(addDays(TODAY, 1))]), addDays(TODAY, 1), { makeUpOpen: false, rules: NEW_R }).length).toBe(5);

    const w20 = settleR(run(addDays(TODAY, -1), 20).filter((e) => weekdayOf(e.localDate) !== 5));
    expect(w20.filter((w) => w.status === "paused").map((w) => w.localDate)).toEqual([addDays(TODAY, -7), TODAY]);
    expect(w20).toContainEqual({ localDate: addDays(TODAY, -14), status: "grace" });
    const added: RestWeekdays = { weekdays: [5], from: TODAY, previous: null };
    expect([settleR(run(addDays(TODAY, -20), 12), { rest: added }).filter((w) => w.status === "paused"), changeRestWeekdays(null, [5], addDays(TODAY, -1))]).toEqual([[], added]);
    expect(settleR([day(addDays(TODAY, -3))])).toEqual([{ localDate: addDays(TODAY, -2), status: "grace" }]);
    expect(buildHabitSnapshot({ days: [day(addDays(TODAY, -3))], today: TODAY, now: afternoon, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null, rules: NEW_R, rest: FRI }).headline).toEqual({ kind: "rest_day", length: 0 });
    expect(settleR([day(addDays(TODAY, -40))])).toEqual([{ localDate: addDays(TODAY, -39), status: "grace" }]);

    const h8 = run(addDays(TODAY, -2), 8);
    expect([settleR(h8, { now: morning }), buildHabitSnapshot({ days: h8, today: TODAY, now: morning, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null, rules: NEW_R, rest: FRI }).headline.kind]).toEqual([[], "make_up_open"]);
    expect(settleR(h8)).toEqual([{ localDate: addDays(TODAY, -1), status: "grace" }, { localDate: TODAY, status: "paused" }]);
    expect([settleR(run(addDays(TODAY, -1), 5), { today: addDays(TODAY, 1), now: atLocalTime(addDays(TODAY, 1), 15 * 60) }), settleR([...run(addDays(TODAY, -1), 5), day(TODAY)])]).toEqual([[{ localDate: TODAY, status: "paused" }], []]);
    expect(buildHabitSnapshot({ days: [...run(addDays(TODAY, -1), 5), day(TODAY)], today: TODAY, now: afternoon, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null, rules: NEW_R, rest: FRI }).headline).toEqual({ kind: "done_today", length: 6 });
    expect(STATUS_PRECEDENCE.done).toBeGreaterThan(STATUS_PRECEDENCE.paused);

    const removed = changeRestWeekdays(FRI, [], TODAY);
    expect([removed, isRestDay(removed, TODAY), isRestDay(removed, addDays(TODAY, 7)), settleR(run(addDays(TODAY, -1), 3), { rest: removed })]).toEqual([{ weekdays: [], from: addDays(TODAY, 1), previous: { weekdays: [5], from: "2026-11-01" } }, true, false, [{ localDate: TODAY, status: "paused" }]]);
    const addedToday = changeRestWeekdays(null, [5], TODAY);
    expect([isRestDay(addedToday, TODAY), isRestDay(addedToday, addDays(TODAY, 7)), changeRestWeekdays(changeRestWeekdays(FRI, [4], TODAY), [0, 6], TODAY)]).toEqual([false, true, { weekdays: [0, 6], from: addDays(TODAY, 1), previous: { weekdays: [5], from: "2026-11-01" } }]);
    expect(() => changeRestWeekdays(null, [1, 2, 3], TODAY)).toThrow(RangeError);

    const parseR = (v: unknown) => parseHabitSettings(new Map([["habit_rest_weekdays", JSON.stringify(v)]])).restWeekdays;
    const dated = { weekdays: [6, 5], from: "2026-11-20", previous: { weekdays: [4], from: "2026-11-01" } };
    const parsedR = parseR(dated);
    expect([parsedR, restWeekdaysOn(parsedR, "2026-10-31"), restWeekdaysOn(parsedR, "2026-11-12"), restWeekdaysOn(parsedR, "2026-11-20"), restDaysBetween(parsedR, "2026-11-01", "2026-11-22")]).toEqual([
      { weekdays: [5, 6], from: "2026-11-20", previous: { weekdays: [4], from: "2026-11-01" } }, [], [4], [5, 6], ["2026-11-05", "2026-11-12", "2026-11-19", "2026-11-20", "2026-11-21"],
    ]);
    for (const bad of [{ weekdays: [1, 2, 3], from: "2026-11-20", previous: null }, { weekdays: [1, 1], from: "2026-11-20", previous: null }, { weekdays: [7], from: "2026-11-20", previous: null }, { weekdays: [1], from: "2026-11-20", previous: { weekdays: [2], from: "2026-11-20" } }, { weekdays: [1], from: "2026-02-30", previous: null }]) expect(parseR(bad)).toBeNull();
    expect(parseHabitSettings(new Map()).restWeekdays).toBeNull();

    const projIn = { habit: { days: run(addDays(TODAY, -1), 10), pause: null, rules: NEW_R, rest: FRI }, clock: deviceClock, prayers: () => null };
    const nextFri = addDays(TODAY, 7);
    expect([replayHabit(projIn, nextFri, atLocalTime(nextFri, 9 * 60)).snapshot.headline.kind, isSetAsideToday(replayHabit(projIn, nextFri, atLocalTime(nextFri, 9 * 60)).snapshot, null, nextFri)]).toEqual(["rest_day", true]);
    const proj = createHabitProjector(projIn, TODAY);
    for (let o = 0; o < 14; o += 1) {
      const d = addDays(TODAY, o);
      for (const m of [9 * 60, 15 * 60, 21 * 60]) {
        const [s, f] = [proj(d, atLocalTime(d, m)).snapshot, replayHabit(projIn, d, atLocalTime(d, m)).snapshot];
        expect([d, m, s.headline, s.streak.length, s.graceHeld]).toEqual([d, m, f.headline, f.streak.length, f.graceHeld]);
      }
    }
    expect(isSetAsideToday(replayHabit(projIn, addDays(TODAY, 8), atLocalTime(addDays(TODAY, 8), 9 * 60)).snapshot, null, addDays(TODAY, 8))).toBe(false);

    fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 30 }), fc.integer({ min: 0, max: 23 * 60 }), fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { maxLength: 2 }), (offsets, minutes, weekdays) => {
      const now = atLocalTime(TODAY, minutes);
      const rest: RestWeekdays = { weekdays: weekdays as Weekday[], from: addDays(TODAY, -30), previous: null };
      const days = offsets.map((o) => day(addDays(TODAY, -o)));
      const ws = settleR(days, { now, rest });
      const after = applyR(days, ws);
      const map = toDayMap(after);
      return ws.filter((w) => w.status === "paused").every((w) => isRestDay(rest, w.localDate) && map.has(addDays(w.localDate, -1))) && settleR(after, { now, rest }).length === 0;
    }));
  });

  // Property tests from habit-rules.test.ts (preserving exact arbitraries & pinned seed -1185223863)
  const START: LocalDate = "2026-10-01";
  const OLD: HabitRules = { from: "9999-12-31", oldRulesThrough: null };
  const pm = (d: LocalDate) => atLocalTime(d, 15 * 60);
  const eve = (d: LocalDate) => atLocalTime(d, 20 * 60);
  const statusArb = fc.constantFrom<DayStatus>("done", "done", "done", "made_up", "excused", "grace", "paused", "earned_back");
  const historyArb = fc.array(fc.record({ gap: fc.integer({ min: 0, max: 3 }), statuses: fc.array(statusArb, { minLength: 1, maxLength: 20 }) }), { maxLength: 6 }).map((segs) => {
    const out: HabitDay[] = [];
    let cur = START;
    for (const { gap, statuses } of segs) { cur = addDays(cur, gap); for (const s of statuses) { out.push(day(cur, s)); cur = addDays(cur, 1); } }
    return out;
  });
  const spanOf = (ds: readonly HabitDay[]) => (ds.length === 0 ? 0 : datesBetween(START, ds.at(-1)!.localDate).length);
  const applyW = (m: Map<LocalDate, HabitDay>, ws: ReadonlyArray<{ localDate: LocalDate; status: DayStatus }>) => { for (const w of ws) if (!m.has(w.localDate)) m.set(w.localDate, day(w.localDate, w.status)); };
  const settleAt = (m: Map<LocalDate, HabitDay>, d: LocalDate, now: Date, r: HabitRules) => applyW(m, planSettlement({ days: [...m.values()], today: d, now, makeUpCutoffFor: cutoff, pause: null, rules: r }));
  type Ev = "recite" | "miss" | "excuse";
  const eventArb = fc.constantFrom<Ev>("recite", "recite", "recite", "recite", "miss", "miss", "excuse");
  const live = (m: Map<LocalDate, HabitDay>, d: LocalDate, ev: Ev) => {
    const st: DayStatus | null = ev === "recite" ? "done" : ev === "excuse" ? "excused" : null;
    if (!st) return;
    const ex = m.get(d);
    if (!ex || STATUS_PRECEDENCE[st] > STATUS_PRECEDENCE[ex.status]) m.set(d, day(d, st));
  };

  it("matches 1.0.21 grace/settle, shares GraceWalk replay, and never lowers a streak on upgrade (P-13)", () => {
    const deployedBal = (ds: readonly HabitDay[], before: LocalDate) => {
      const c = new GraceCounter();
      for (const e of [...ds].sort((a, b) => (a.localDate < b.localDate ? -1 : 1))) if (e.localDate < before) c.add(e.status);
      return c.balance;
    };
    const deployedSettle = (inp: readonly HabitDay[], today: LocalDate, now: Date) => {
      const m = toDayMap(inp);
      const ws: { localDate: LocalDate; status: DayStatus }[] = [];
      const dates = [...m.keys()].sort();
      if (dates.length > 0) {
        const c = new GraceCounter();
        for (let d = dates[0]!; d < today; d = addDays(d, 1)) {
          const e = m.get(d);
          if (e) { c.add(e.status); continue; }
          if (m.has(addDays(d, -1)) && now.getTime() >= cutoff(d).getTime() && c.balance > 0) { ws.push({ localDate: d, status: "grace" }); m.set(d, day(d, "grace")); c.add("grace"); }
        }
      }
      const eb = findEarnBack(m, today, { makeUpOpen: now.getTime() < cutoff(addDays(today, -1)).getTime(), rules: OLD });
      if (eb?.succeeded) for (const d of eb.restoreDays) ws.push({ localDate: d, status: "earned_back" });
      return ws;
    };
    fc.assert(fc.property(historyArb, fc.integer({ min: 0, max: 130 }), fc.integer({ min: 0, max: 23 * 60 }), (ds, to, mins) => {
      const today = addDays(START, to);
      const now = atLocalTime(today, mins);
      const past = ds.filter((e) => e.localDate < today);
      expect(graceBalance(toDayMap(past), today, OLD)).toBe(deployedBal(past, today));
      expect(planSettlement({ days: past, today, now, makeUpCutoffFor: cutoff, pause: null, rules: OLD })).toEqual(deployedSettle(past, today, now));
    }), { numRuns: 300 });

    fc.assert(fc.property(
      historyArb.chain((ds) => fc.tuple(
        fc.constant(ds),
        fc.record({ fromOffset: fc.integer({ min: -5, max: spanOf(ds) + 5 }), markedOffset: fc.option(fc.integer({ min: -5, max: spanOf(ds) + 5 }), { nil: null }) })
          .map(({ fromOffset, markedOffset }): HabitRules => ({ from: addDays(START, fromOffset), oldRulesThrough: markedOffset === null ? null : addDays(START, markedOffset) })),
        fc.integer({ min: 0, max: spanOf(ds) + 4 }),
      )),
      ([stored, rules, to]) => {
        const today = addDays(START, to);
        const m = toDayMap(stored.filter((e) => e.localDate < today));
        const now = pm(today);
        const ws = planSettlement({ days: [...m.values()], today, now, makeUpCutoffFor: cutoff, pause: null, rules });
        const settled = new Map(m);
        applyW(settled, ws);
        for (const w of ws.filter((e) => e.status === "grace")) {
          expect(settled.has(addDays(w.localDate, -1))).toBe(true);
          expect(graceBalance(settled, w.localDate, rules)).toBeGreaterThan(0);
        }
        const walkedDays = new Map(settled);
        const walked = settleGrace(walkedDays, today, new GraceWalk(rules), { now, makeUpCutoffFor: cutoff });
        expect([walkedDays.size, graceBalance(settled, today, rules)]).toEqual([settled.size, walked.held]);
        expect(planSettlement({ days: [...settled.values()], today, now, makeUpCutoffFor: cutoff, pause: null, rules })).toEqual([]);
      },
    ), { numRuns: 300 });

    fc.assert(fc.property(fc.array(eventArb, { minLength: 5, maxLength: 70 }), fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 60 }), (events, fo, uo) => {
      const from = addDays(START, fo);
      const uIdx = Math.min(uo, events.length - 1);
      const update = addDays(START, uIdx);
      const shared = new Map<LocalDate, HabitDay>();
      for (let i = 0; i < uIdx; i += 1) { const d = addDays(START, i); settleAt(shared, d, pm(d), OLD); live(shared, d, events[i]!); }
      const oldDays = new Map(shared);
      settleAt(oldDays, update, pm(update), OLD);
      const oldView = computeStreak(oldDays, update, { makeUpOpen: false, rules: OLD });
      const base: HabitRules = { from, oldRulesThrough: null };
      const marked = planOldRulesThrough({ dates: shared.keys(), today: update, rules: base });
      const rules = marked ? { ...base, oldRulesThrough: marked } : base;
      const newDays = new Map(shared);
      settleAt(newDays, update, pm(update), rules);
      expect(computeStreak(newDays, update, { makeUpOpen: false, rules }).length).toBeGreaterThanOrEqual(oldView.length);
      expect(longestStreak(newDays, update, rules)).toBeGreaterThanOrEqual(longestStreak(oldDays, update, OLD));
      for (let i = uIdx; i < events.length; i += 1) {
        const d = addDays(START, i);
        live(oldDays, d, events[i]!); live(newDays, d, events[i]!);
        const next = addDays(d, 1);
        settleAt(oldDays, next, pm(next), OLD); settleAt(newDays, next, pm(next), rules);
        const before = computeStreak(oldDays, next, { makeUpOpen: false, rules: OLD });
        const after = computeStreak(newDays, next, { makeUpOpen: false, rules });
        if (before.startDay !== null && before.startDay === oldView.startDay) {
          expect(after.startDay).toBe(before.startDay);
          expect(after.length).toBeGreaterThanOrEqual(before.length);
        }
      }
    }), { numRuns: 200 });
  });

  it("mixed 1.0.21 + v4 clients back every grace claim and keep pinned seed -1185223863 (D-05)", () => {
    const stepArb = fc.record({ event: eventArb, settles: fc.array(fc.boolean(), { maxLength: 3 }) });
    type Step = { event: Ev; settles: boolean[] };
    const checkMixed = (steps: readonly Step[], fo: number) => {
      const from = addDays(START, fo);
      const shared = new Map<LocalDate, HabitDay>();
      const v4Rules = (): HabitRules => ({ from, oldRulesThrough: null });
      const [graceClaims, noGraceClaims]: LocalDate[][] = [[], []];
      let lifetime = 0;
      steps.forEach((step, i) => {
        const d = addDays(START, i);
        for (const v4 of step.settles) settleAt(shared, d, pm(d), v4 ? v4Rules() : OLD);
        live(shared, d, step.event);
        const rules = v4Rules();
        settleAt(shared, d, eve(d), rules);
        const v4Held = graceBalance(shared, addDays(d, 1), rules);
        const r = computeStreak(shared, d, { makeUpOpen: false, rules });
        if (r.startDay !== null && r.startDay >= from) expect(v4Held).toBeGreaterThanOrEqual(graceBalance(shared, addDays(d, 1), OLD));
        if (!shared.has(d) && r.startDay !== null) (v4Held > 0 ? graceClaims : noGraceClaims).push(d);
        const count = lifetimeWirdDays(shared, d);
        expect(count).toBeGreaterThanOrEqual(lifetime);
        lifetime = count;
      });
      const end = addDays(START, steps.length + 1);
      settleAt(shared, end, pm(end), v4Rules());
      for (const c of graceClaims) expect(shared.has(c)).toBe(true);
      for (const c of noGraceClaims) expect(shared.get(c)?.status).not.toBe("grace");
    };
    const prop = () => fc.property(fc.array(stepArb, { minLength: 5, maxLength: 60 }), fc.integer({ min: 0, max: 30 }), checkMixed);
    fc.assert(prop(), { numRuns: 300 });
    fc.assert(prop(), { numRuns: 300, seed: -1185223863 });
    const recite = (n: number): Step[] => Array.from({ length: n }, () => ({ event: "recite", settles: [] }));
    const one = (event: Ev, settles: boolean[] = []): Step[] => [{ event, settles }];
    checkMixed([...recite(4), ...one("excuse"), ...one("miss"), ...one("excuse"), ...one("miss"), ...recite(3), ...one("miss"), ...one("recite", [false])], 0);
  });
});

describe("habit merge CRDT & server parity fixtures (DB-02, D-29, D-02)", () => {
  const mergeAll = (rows: HabitDayRow[]) => rows.slice(1).reduce((m, n) => mergeHabitDays(m, n), rows[0]);
  const perms = <A>(items: A[]): A[][] => items.length <= 1 ? [items] : items.flatMap((it, i) => perms([...items.slice(0, i), ...items.slice(i + 1)]).map((r) => [it, ...r]));

  it("merge CRDT laws (commutativity, associativity, idempotence) and named merge edges", () => {
    expect(mergeHabitDays(row({ earned_status: "grace" }), row({ earned_status: "done", minimum_met: 1 }))).toMatchObject({ status: "done", minimum_met: 1 });
    expect(mergeHabitDays(row({ full_met: 1 }), row({ minimum_met: 1, updated_at: T(9) }))).toMatchObject({ full_met: 1, minimum_met: 1, updated_at: T(9) });
    const ex = excuse("travel", T(8));
    const wd = excuse(null, T(10));
    expect(mergeHabitDays(ex, wd)).toMatchObject({ status: null, reason: null });
    expect(mergeHabitDays(row({ earned_status: "done" }), wd)).toMatchObject({ status: "done" });
    expect(mergeHabitDays(mergeHabitDays(row({ earned_status: "paused" }), ex), wd)).toMatchObject({ status: "paused" });
    expect(mergeHabitDays(ex, excuse(null, T(7)))).toMatchObject({ status: "excused", reason: "travel" });
    expect(mergeHabitDays(excuse(null, "2026-11-13T12:00:00Z"), excuse("illness", "2026-11-13T12:00:00.000Z"))).toMatchObject({ reason: "illness" });
    expect(mergeHabitDays(excuse("illness", "2026-11-13T12:00:00.000Z"), excuse(null, "2026-11-13T12:00:00Z"))).toMatchObject({ reason: "illness" });
    expect(mergeHabitDays(row({ earned_status: "made_up" }), excuse("illness", T(8))).status).toBe("made_up");
    expect(mergeHabitDays(row({ earned_status: "grace" }), excuse("illness", T(8))).status).toBe("excused");
    expect(mergeHabitDays(row({ earned_status: "made_up", credited_through: T(7) }), row({ earned_status: "made_up", credited_through: T(8) })).credited_through).toBe(T(8));

    const tArb = fc.constantFrom("2026-11-13T06:00:00.000Z", "2026-11-13T09:00:00.000Z", "2026-11-13T09:00:00Z");
    const arb = fc.record({
      earned_status: fc.constantFrom(null, ...EARNED_STATUSES), reason: fc.constantFrom(null, "illness", "travel"),
      excuse_updated_at: fc.option(tArb), minimum_met: fc.constantFrom(0, 1), full_met: fc.constantFrom(0, 1),
      manzil_cycle_completed: fc.constantFrom(0, 1), source_session_id: fc.constantFrom(null, "s1", "s2"),
      credited_through: fc.constantFrom(null, "2026-11-13T07:00:00.000Z", "2026-11-13T08:00:00Z"),
      tz: fc.constantFrom(null, "Asia/Amman", "Europe/Berlin"), created_at: tArb, updated_at: tArb,
    }).map((f) => row({ ...f, reason: f.excuse_updated_at === null ? null : f.reason } as Partial<HabitDayRow>));
    fc.assert(fc.property(arb, arb, arb, (a, b, c) => {
      expect(mergeHabitDays(a, b)).toEqual(mergeHabitDays(b, a));
      expect(mergeHabitDays(a, a)).toEqual(a);
      expect(mergeHabitDays(mergeHabitDays(a, b), c)).toEqual(mergeHabitDays(a, mergeHabitDays(b, c)));
    }));
  });

  // Exact fixture contract matching supabase/tests/habit-merge-cases.json and habit-streak-cases.json
  type MergeCase = { name: string; rows: HabitDayRow[]; expected: HabitDayRow };
  const MERGE_FIXTURE = path.join(process.cwd(), "supabase/tests/habit-merge-cases.json");
  const STREAK_FIXTURE = path.join(process.cwd(), "supabase/tests/habit-streak-cases.json");

  it("matches supabase/tests/habit-merge-cases.json in every order and under the D-29 'other' backstop", () => {
    const time = fc.constantFrom(T(6), T(9), T(11));
    const arbitraryRow = fc.record({
      earned_status: fc.constantFrom(null, ...EARNED_STATUSES), reason: fc.constantFrom(null, "illness", "travel", "menstruation", "other"),
      excuse_updated_at: fc.option(time), minimum_met: fc.constantFrom(0, 1), full_met: fc.constantFrom(0, 1),
      manzil_cycle_completed: fc.constantFrom(0, 1), source_session_id: fc.constantFrom(null, "s1", "s2"),
      credited_through: fc.constantFrom(null, T(7), T(10)), tz: fc.constantFrom(null, "Asia/Amman", "Europe/Berlin"),
      created_at: time, updated_at: time,
    }).map((f) => row({ ...f, reason: f.excuse_updated_at === null ? null : f.reason } as Partial<HabitDayRow>));

    const named: [string, HabitDayRow[]][] = [
      ["higher precedence wins and flags OR", [row({ earned_status: "grace" }), row({ earned_status: "done", minimum_met: 1 })]],
      ["full and minimum flags OR, later update kept", [row({ full_met: 1 }), row({ minimum_met: 1, updated_at: T(9) })]],
      ["manzil cycle flag ORs", [row({ manzil_cycle_completed: 1 }), row({ earned_status: "made_up" })]],
      ["later withdrawal removes the excuse", [excuse("travel", T(8)), excuse(null, T(10))]],
      ["withdrawal keeps a recited day", [row({ earned_status: "done" }), excuse(null, T(10))]],
      ["pause, excuse, then withdrawal", [row({ earned_status: "paused" }), excuse("travel", T(8)), excuse(null, T(10))]],
      ["older withdrawal loses to the excuse", [excuse("travel", T(8)), excuse(null, T(7))]],
      ["recited day shows over an excuse", [row({ earned_status: "made_up" }), excuse("illness", T(8))]],
      ["excuse shows over a grace day", [row({ earned_status: "grace" }), excuse("illness", T(8))]],
      ["excuse shows over a pause", [row({ earned_status: "paused" }), excuse("other", T(9))]],
      ["earned back shows over an excuse", [row({ earned_status: "earned_back" }), excuse("other", T(9))]],
      ["later make-up credit kept", [row({ earned_status: "made_up", credited_through: T(7) }), row({ earned_status: "made_up", credited_through: T(8) })]],
      ["credit kept when only one side has it", [row({ credited_through: T(7) }), row({ credited_through: null })]],
      ["equal status ties on session id", [row({ source_session_id: "s1", tz: "Europe/Berlin" }), row({ source_session_id: "s2", tz: "Asia/Amman" })]],
      ["equal status and session ties on zone", [row({ tz: "Asia/Amman" }), row({ tz: "Europe/Berlin" })]],
      ["null session sorts first", [row({ source_session_id: null, tz: "Europe/Berlin" }), row({ source_session_id: "s1", tz: null })]],
      ["same excuse time ties on reason", [excuse("illness", T(9)), excuse("travel", T(9))]],
      ["v4 'other' ties a legacy reason that sorts before it", [excuse("illness", T(9)), excuse("other", T(9))]],
      ["v4 'other' ties a legacy reason that sorts after it", [excuse("travel", T(9)), excuse("other", T(9))]],
      ["a later v4 'other' replaces a legacy reason", [excuse("menstruation", T(8)), excuse("other", T(10))]],
      ["a legacy withdrawal after a v4 excuse removes it", [excuse("other", T(8)), excuse(null, T(10))]],
      ["same instant spelled differently ties on reason", [excuse("illness", "2026-11-13T12:00:00Z"), excuse("travel", "2026-11-13T12:00:00.000Z")]],
      ["same instant spelled differently, reason before spelling", [excuse("travel", "2026-11-13T12:00:00Z"), excuse("illness", "2026-11-13T12:00:00.000Z")]],
      ["same instant spelled differently, excuse beats withdrawal", [excuse(null, "2026-11-13T12:00:00.000Z"), excuse("other", "2026-11-13T12:00:00Z")]],
      ["nothing recorded stays uncovered", [row({ earned_status: null }), row({ earned_status: null, updated_at: T(9) })]],
      ["earliest creation and latest update", [row({ created_at: T(6), updated_at: T(7) }), row({ created_at: T(9), updated_at: T(11) })]],
      ["identical rows are idempotent", [row({ earned_status: "earned_back", minimum_met: 1 }), row({ earned_status: "earned_back", minimum_met: 1 })]],
      ["a real session beats an off-app entry for the same day", [row({ minimum_met: 1, source_session_id: "!offapp:ffffffff-ffff-4fff-8fff-ffffffffffff", tz: "Europe/Berlin" }), row({ minimum_met: 1, source_session_id: "0a9d7e21-5b3c-4f60-8e14-7c2a9b1d4f33", tz: "Asia/Amman" })]],
      ["an off-app make-up loses to a real done day", [row({ earned_status: "made_up", minimum_met: 1, source_session_id: "!offapp:6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10" }), row({ earned_status: "done", minimum_met: 1, source_session_id: null })]],
      ["an off-app entry keeps its mark over a session-less reconcile row", [row({ minimum_met: 1, source_session_id: null }), row({ minimum_met: 1, source_session_id: "!offapp:6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10" })]],
    ];
    const cases: MergeCase[] = [
      ...named.map(([name, rows]) => ({ name, rows })),
      ...fc.sample(fc.tuple(arbitraryRow, arbitraryRow), { seed: 20261113, numRuns: 40 }).map((rows, i) => ({ name: `generated pair ${i + 1}`, rows })),
      ...fc.sample(fc.tuple(arbitraryRow, arbitraryRow, arbitraryRow), { seed: 1113, numRuns: 12 }).map((rows, i) => ({ name: `generated triple ${i + 1}`, rows })),
    ].map(({ name, rows }) => ({ name, rows, expected: mergeAll(rows) }));
    if (process.env.UPDATE_HABIT_MERGE_FIXTURE === "1") fs.writeFileSync(MERGE_FIXTURE, `${JSON.stringify(cases, null, 2)}\n`);
    const fixture: MergeCase[] = JSON.parse(fs.readFileSync(MERGE_FIXTURE, "utf8"));
    expect(fixture).toEqual(cases);

    const shared = (r: HabitDayRow): HabitDayRow => ({ ...r, reason: r.reason === null ? null : "other" });
    const instants = (r: HabitDayRow) => ({ ...r, excuse_updated_at: r.excuse_updated_at === null ? null : new Date(r.excuse_updated_at).toISOString(), created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString() });
    const serverStore = (rows: HabitDayRow[]) => rows.slice(1).reduce((st, n) => shared(mergeHabitDays(st, n)), shared(rows[0]));
    for (const entry of fixture) {
      expect({ name: entry.name, status: serverStore(entry.rows).status }).toEqual({ name: entry.name, status: entry.expected.status });
      for (const order of perms(entry.rows)) {
        expect(mergeAll(order)).toEqual(entry.expected);
        expect(instants(serverStore(order))).toEqual(instants(shared(entry.expected)));
      }
    }
  });

  it("matches supabase/tests/habit-streak-cases.json and pins all named cases", () => {
    type Marker = { key: string; value: string };
    type StreakCase = { name: string; today: LocalDate; days: { local_date: LocalDate; status: DayStatus }[]; markers: Marker[]; expected: number };
    const mk = (d: LocalDate): Marker => ({ key: `habit_old_rules_run_${d}`, value: d });
    const sc = (name: string, today: LocalDate, days: StreakCase["days"], markers: Marker[] = []): StreakCase => ({
      name, today, days, markers,
      expected: computeStreak(toDayMap(days.map((e) => ({ localDate: e.local_date, status: e.status, fullMet: false }))), today, { makeUpOpen: true, rules: { from: HABIT_RULES_FROM, oldRulesThrough: oldRulesThroughOf(markers.map((e) => e.value)) } }).length,
    });
    const from = HABIT_RULES_FROM;
    const span = (first: LocalDate, ss: DayStatus[]) => ss.map((status, i) => ({ local_date: addDays(first, i), status }));
    const mixed: DayStatus[] = ["done", "excused", "grace", "paused", "earned_back", "made_up", "done"];
    const named: StreakCase[] = [
      sc("run before the date keeps the deployed weights", addDays(from, 3), span(addDays(from, -3), mixed)),
      sc("run starting on the date counts wird days only", addDays(from, 6), span(from, mixed)),
      sc("run starting after the date counts wird days only", addDays(from, 10), span(addDays(from, 4), mixed)),
      sc("marked run keeps the deployed weights", addDays(from, 10), span(addDays(from, 4), mixed), [mk(addDays(from, 4))]),
      sc("marker inside the run keeps the deployed weights", addDays(from, 10), span(addDays(from, 4), mixed), [mk(addDays(from, 7))]),
      sc("a day synced before a marked start keeps the run old", addDays(from, 10), span(addDays(from, 3), ["done", ...mixed]), [mk(addDays(from, 4))]),
      sc("the latest of two device markers applies", addDays(from, 10), span(addDays(from, 4), mixed), [mk(addDays(from, 1)), mk(addDays(from, 6))]),
      sc("bare key with a JSON list", addDays(from, 10), span(addDays(from, 4), mixed), [{ key: "habit_old_rules_run", value: JSON.stringify([addDays(from, 1), addDays(from, 4)]) }]),
      sc("marker before the run does not apply", addDays(from, 10), span(addDays(from, 4), mixed), [mk(addDays(from, 2))]),
      sc("malformed marker counts as absent", addDays(from, 10), span(addDays(from, 4), mixed), [{ key: "habit_old_rules_run_x", value: "{not json" }]),
      sc("make-up day keeps the older run and today, by the older run's start", addDays(from, 2), [...span(addDays(from, -3), ["done", "grace", "excused", "done"]), { local_date: addDays(from, 2), status: "done" }]),
      sc("a run that ended before the date, then a new one", addDays(from, 5), [...span(addDays(from, -6), ["done", "grace", "done"]), ...span(addDays(from, 2), ["done", "excused", "done", "grace"])]),
    ];
    const stArb = fc.constantFrom<DayStatus>("done", "done", "made_up", "excused", "grace", "paused", "earned_back");
    const generated = fc.sample(
      fc.record({ start: fc.integer({ min: -12, max: 8 }), statuses: fc.array(fc.option(stArb, { nil: null, freq: 6 }), { minLength: 1, maxLength: 16 }), todayAfter: fc.integer({ min: -1, max: 3 }), markAt: fc.option(fc.integer({ min: 0, max: 18 }), { nil: null }) }),
      { seed: 20261128, numRuns: 40 },
    ).map(({ start, statuses, todayAfter, markAt }, i) => {
      const first = addDays(from, start);
      return sc(`generated ${i + 1}`, addDays(first, statuses.length + todayAfter), statuses.flatMap((s, o) => (s ? [{ local_date: addDays(first, o), status: s }] : [])), markAt === null ? [] : [mk(addDays(first, markAt))]);
    });
    const cases = [...named, ...generated];
    if (process.env.UPDATE_HABIT_STREAK_FIXTURE === "1") fs.writeFileSync(STREAK_FIXTURE, `${JSON.stringify(cases, null, 2)}\n`);
    const fixture: StreakCase[] = JSON.parse(fs.readFileSync(STREAK_FIXTURE, "utf8"));
    expect(fixture).toEqual(cases);

    const byName = new Map(fixture.map((e) => [e.name, e.expected]));
    for (const [n, want] of [
      ["run before the date keeps the deployed weights", 6], ["run starting on the date counts wird days only", 3],
      ["marked run keeps the deployed weights", 6], ["marker inside the run keeps the deployed weights", 6],
      ["a day synced before a marked start keeps the run old", 7], ["the latest of two device markers applies", 6],
      ["bare key with a JSON list", 6], ["marker before the run does not apply", 3], ["malformed marker counts as absent", 3],
      ["make-up day keeps the older run and today, by the older run's start", 5], ["a run that ended before the date, then a new one", 2],
    ] as const) expect(byName.get(n)).toBe(want);
  });
});
