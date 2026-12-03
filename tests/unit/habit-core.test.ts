import fc from "fast-check";
import { addDays, atLocalTime, datesBetween, diffDays, isLocalDate, startOfWeek, weekdayOf } from "@/lib/habit/dates";
import { countFullWeeks } from "@/lib/engagement/facts";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { chooseExtras, completeExtra, emptyExtrasState, EXTRAS_PER_DAY, hideExtra, parseExtrasState, type ExtraKind } from "@/lib/habit/extras";
import { findEarnBack } from "@/lib/habit/earn-back";
import { graceBalance, graceState } from "@/lib/habit/grace";
import { HABIT_RULES_FROM, oldRulesThroughOf, parseRunMarker, planOldRulesThrough, rulesOfRun, type HabitRules } from "@/lib/habit/rules-date";
import { mergeHabitDays } from "@/lib/habit/merge";
import { isEveOfStreakTier, isStreakMilestone, nextStreakMilestone, streakTier } from "@/lib/habit/milestones";
import { meetsMinimum, minimumProgress, PAGE_UNITS, STUDY_RULES_FROM, tallyReviews } from "@/lib/habit/minimum";
import { isMakeUpOpen, planSettlement } from "@/lib/habit/settle";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import { computeStreak, longestStreak, runLengthEndingOn, runStartsThrough, toDayMap } from "@/lib/habit/streak";
import {
  COUNTS_TOWARD_LENGTH,
  countsTowardLength,
  EARNED_STATUSES,
  effectiveStatus,
  STATUS_PRECEDENCE,
  type DayStatus,
  type HabitDay,
  type HabitDayRow,
  type HabitPause,
  toHabitDay,
} from "@/lib/habit/types";
import { createOffAppQueue, isOffAppSessionId, OFF_APP_UNDO_MS, offAppSessionId, offAppTargets } from "@/lib/habit/off-app";
import { userState } from "@/lib/habit/user-state";
import { changeRestWeekdays, isRestDay, restDaysBetween, restWeekdaysOn, type RestWeekdays, type Weekday } from "@/lib/habit/rest-days";
import {
  accountHonorsEngagementSettings,
  celebratedKey,
  compareAppVersions,
  effectiveMonthCalendar,
  ENGAGEMENT_ADDRESS_KEY,
  HABIT_SETTING_KEYS,
  parseHabitSettings,
} from "@/lib/habit/settings";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { parseAddressForm } from "@/lib/engagement/address";
import { parseHifzPlan } from "@/lib/hifz/plan";
import { createHabitProjector, replayHabit } from "@/lib/notifications/habit-projection";
import { isSetAsideToday } from "@/lib/notifications/planner";
import { deviceClock } from "@/lib/notifications/clock";

const TODAY = "2026-11-13";

function day(localDate: string, status: DayStatus = "done", fullMet = false): HabitDay {
  return { localDate, status, fullMet };
}

/** Consecutive days ending on `last`, all with the given status. */
function run(last: string, length: number, status: DayStatus = "done"): HabitDay[] {
  return Array.from({ length }, (_, i) => day(addDays(last, -(length - 1 - i)), status));
}

const cutoff = (missed: string) => makeUpCutoffFor(missed);
const morning = atLocalTime(TODAY, 9 * 60);
const afternoon = atLocalTime(TODAY, 15 * 60);

describe("calendar dates", () => {
  it("adds and diffs whole days across daylight saving and month ends", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 3)).toBe("2026-10-27");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(diffDays("2026-01-01", "2026-12-31")).toBe(364);
    expect(weekdayOf("2026-11-13")).toBe(5);
    expect(startOfWeek("2026-11-13", 6)).toBe("2026-11-07");
    expect(startOfWeek("2026-11-13", 1)).toBe("2026-11-09");
    expect(isLocalDate("2026-02-30")).toBe(false);
    expect(isLocalDate("2026-02-28")).toBe(true);
    expect(datesBetween("2026-11-12", "2026-11-11")).toEqual([]);
  });

  it("round-trips addDays and diffDays for any offset", () => {
    fc.assert(
      fc.property(fc.integer({ min: -4000, max: 4000 }), (offset) => {
        const moved = addDays(TODAY, offset);
        return isLocalDate(moved) && diffDays(TODAY, moved) === offset && addDays(moved, -offset) === TODAY;
      }),
    );
  });
});

describe("streak (STR-03)", () => {
  it("shows the alive streak during the at-risk day instead of 0", () => {
    const view = computeStreak(toDayMap(run(addDays(TODAY, -1), 4)), TODAY, { makeUpOpen: false });
    expect(view).toMatchObject({ length: 4, atRisk: true, doneToday: false, todayStatus: null });
  });

  it("counts today once done", () => {
    const view = computeStreak(toDayMap(run(TODAY, 5)), TODAY, { makeUpOpen: false });
    expect(view).toMatchObject({ length: 5, atRisk: false, doneToday: true, startDay: addDays(TODAY, -4) });
  });

  it("is broken after a missed day once the make-up window closes", () => {
    const days = toDayMap(run(addDays(TODAY, -2), 6));
    expect(computeStreak(days, TODAY, { makeUpOpen: false }).length).toBe(0);
    expect(computeStreak(days, TODAY, { makeUpOpen: true })).toMatchObject({ length: 6, makeUpPending: true, atRisk: true });
  });

  it("keeps a grace day another device settled open for make-up until this device's cutoff (STR-07)", () => {
    const graced = [...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), "grace")];
    expect(computeStreak(toDayMap(graced), TODAY, { makeUpOpen: true })).toMatchObject({ length: 4, makeUpPending: true, atRisk: true });
    expect(computeStreak(toDayMap(graced), TODAY, { makeUpOpen: false })).toMatchObject({ length: 4, makeUpPending: false });
    // Today's own wird does not count the run twice.
    const doneToday = toDayMap([...graced, day(TODAY)]);
    expect(computeStreak(doneToday, TODAY, { makeUpOpen: true })).toMatchObject({ length: 5, makeUpPending: true, doneToday: true });
    // An excuse or a pause already covers the day, so there is nothing to make up.
    for (const status of ["excused", "paused"] as const) {
      const covered = toDayMap([...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), status)]);
      expect(computeStreak(covered, TODAY, { makeUpOpen: true }).makeUpPending).toBe(false);
    }
  });

  it("never counts a day twice, whatever the statuses and make-up window", () => {
    const statuses: DayStatus[] = ["done", "made_up", "earned_back", "excused", "paused", "grace"];
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.record({ offset: fc.integer({ min: -2, max: 20 }), status: fc.constantFrom(...statuses) }), {
          selector: (entry) => entry.offset,
          maxLength: 20,
        }),
        fc.boolean(),
        (entries, makeUpOpen) => {
          const days = toDayMap(entries.map(({ offset, status }) => day(addDays(TODAY, -offset), status)));
          const counted = entries.filter(({ offset, status }) => offset >= 0 && COUNTS_TOWARD_LENGTH[status]).length;
          return computeStreak(days, TODAY, { makeUpOpen }).length <= counted;
        },
      ),
    );
  });

  it("counts excused and grace days but not paused ones", () => {
    const days = toDayMap([
      day(addDays(TODAY, -4)),
      day(addDays(TODAY, -3), "excused"),
      day(addDays(TODAY, -2), "paused"),
      day(addDays(TODAY, -1), "grace"),
      day(TODAY, "made_up"),
    ]);
    expect(computeStreak(days, TODAY, { makeUpOpen: false }).length).toBe(4);
    expect(longestStreak(days, TODAY)).toBe(4);
  });

  it("ignores excused days marked in advance", () => {
    const days = toDayMap([...run(addDays(TODAY, -1), 2), day(addDays(TODAY, 3), "excused")]);
    expect(computeStreak(days, TODAY, { makeUpOpen: false }).length).toBe(2);
    expect(longestStreak(days, TODAY)).toBe(2);
  });

  it("never reports a streak longer than the covered history", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 60 }), { maxLength: 40 }), (offsets) => {
        const days = toDayMap(offsets.map((offset) => day(addDays(TODAY, -offset))));
        const view = computeStreak(days, TODAY, { makeUpOpen: false });
        return view.length <= days.size && view.length <= longestStreak(days, TODAY);
      }),
    );
  });
});

describe("review fixes for streak edges", () => {
  it("keeps yesterday's make-up pending when today is already excused", () => {
    const history = toDayMap([...run(addDays(TODAY, -2), 8), day(TODAY, "excused")]);
    expect(computeStreak(history, TODAY, { makeUpOpen: true })).toMatchObject({ length: 9, makeUpPending: true, todayStatus: "excused" });
    expect(computeStreak(history, TODAY, { makeUpOpen: false })).toMatchObject({ length: 1, makeUpPending: false });
  });

  it("finds the original break when full wirds fall on non-consecutive window days", () => {
    const lastDay = addDays(TODAY, -4);
    const history = toDayMap([
      ...run(lastDay, 8),
      day(addDays(lastDay, 2), "done", true),
      day(addDays(lastDay, 4), "done", true),
    ]);
    const earnBack = findEarnBack(history, TODAY, { makeUpOpen: false });
    expect(earnBack).toMatchObject({ lastDay, succeeded: true, fullDone: 2 });
    expect(earnBack!.restoreDays).toEqual([addDays(lastDay, 1), addDays(lastDay, 3)]);
  });
});

describe("headline order", () => {
  it("shows yesterday's open make-up before today's excuse", () => {
    const days = [...run(addDays(TODAY, -2), 5), day(TODAY, "excused")];
    const snapshot = buildHabitSnapshot({ days, today: TODAY, now: morning, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null });
    expect(snapshot.headline.kind).toBe("make_up_open");
    const later = buildHabitSnapshot({ days, today: TODAY, now: afternoon, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null });
    expect(later.headline.kind).toBe("excused_today");
  });
});

describe("grace days (STR-14)", () => {
  it("awards one after the 3rd wird day, then one every 7, holding at most 2", () => {
    const days = (count: number) => toDayMap(run(addDays(TODAY, -1), count));
    expect(graceBalance(days(2), TODAY)).toBe(0);
    expect(graceBalance(days(3), TODAY)).toBe(1);
    expect(graceBalance(days(9), TODAY)).toBe(1);
    expect(graceBalance(days(10), TODAY)).toBe(2);
    expect(graceBalance(days(40), TODAY)).toBe(2);
  });

  it("spends a held grace day and never goes below zero", () => {
    const history = [...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), "grace")];
    expect(graceBalance(toDayMap(history), TODAY)).toBe(0);
    expect(graceBalance(toDayMap([day(addDays(TODAY, -1), "grace")]), TODAY)).toBe(0);
  });

  it("does not award for excused or paused days", () => {
    const history = [...run(addDays(TODAY, -1), 5, "excused")];
    expect(graceBalance(toDayMap(history), TODAY)).toBe(0);
  });
});

describe("settle pass (8.4)", () => {
  const base = run(addDays(TODAY, -2), 5);

  it("waits while yesterday can still be made up, then records a grace day at the cutoff", () => {
    expect(planSettlement({ days: base, today: TODAY, now: morning, makeUpCutoffFor: cutoff, pause: null })).toEqual([]);
    expect(isMakeUpOpen({ today: TODAY, now: morning, makeUpCutoffFor: cutoff })).toBe(true);
    expect(planSettlement({ days: base, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([
      { localDate: addDays(TODAY, -1), status: "grace" },
    ]);
  });

  it("uses each held grace day once, oldest missed day first, then stops", () => {
    const history = run(addDays(TODAY, -5), 10);
    expect(planSettlement({ days: history, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([
      { localDate: addDays(TODAY, -4), status: "grace" },
      { localDate: addDays(TODAY, -3), status: "grace" },
    ]);
  });

  it("settles an earlier gap that a later wird day closed off", () => {
    const history = [...run(addDays(TODAY, -4), 4), day(addDays(TODAY, -2))];
    expect(planSettlement({ days: history, today: TODAY, now: morning, makeUpCutoffFor: cutoff, pause: null })).toEqual([
      { localDate: addDays(TODAY, -3), status: "grace" },
    ]);
  });

  it("only spends grace that was held on the day it covers", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 30 }),
        fc.integer({ min: 0, max: 23 * 60 }),
        (offsets, minutes) => {
          const now = atLocalTime(TODAY, minutes);
          const days = offsets.map((offset) => day(addDays(TODAY, -offset)));
          const writes = planSettlement({ days, today: TODAY, now, makeUpCutoffFor: cutoff, pause: null });
          const settled = toDayMap([...days, ...writes.map((write) => day(write.localDate, write.status))]);
          return writes
            .filter((write) => write.status === "grace")
            .every((write) => settled.has(addDays(write.localDate, -1)) && graceBalance(settled, write.localDate) > 0);
        },
      ),
    );
  });

  it("writes nothing without a streak to protect or without grace", () => {
    expect(planSettlement({ days: [], today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([]);
    const short = run(addDays(TODAY, -2), 2);
    expect(planSettlement({ days: short, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([]);
  });

  it("records paused days through today and lets a recited day win later", () => {
    const pause = { start: addDays(TODAY, -2), end: addDays(TODAY, 5) };
    const writes = planSettlement({ days: base.slice(0, 3), today: TODAY, now: morning, makeUpCutoffFor: cutoff, pause });
    expect(writes.filter((write) => write.status === "paused").map((write) => write.localDate)).toEqual([
      addDays(TODAY, -2),
      addDays(TODAY, -1),
      TODAY,
    ]);
  });

  it("is idempotent: settling the settled history writes nothing", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 30 }),
        fc.integer({ min: 0, max: 23 * 60 }),
        (offsets, minutes) => {
          const now = atLocalTime(TODAY, minutes);
          const days = offsets.map((offset) => day(addDays(TODAY, -offset)));
          const writes = planSettlement({ days, today: TODAY, now, makeUpCutoffFor: cutoff, pause: null });
          const settled = [...days, ...writes.map((write) => day(write.localDate, write.status))];
          return planSettlement({ days: settled, today: TODAY, now, makeUpCutoffFor: cutoff, pause: null }).length === 0;
        },
      ),
    );
  });
});

describe("earn-back (STR-17)", () => {
  // A 10-day streak ended 3 days ago; the day after it was missed.
  const lastDay = addDays(TODAY, -3);
  const broken = run(lastDay, 10);

  it("opens the day after the make-up cutoff and needs 3 recited days", () => {
    const offer = findEarnBack(toDayMap([...broken, day(addDays(lastDay, 2))]), addDays(lastDay, 2), { makeUpOpen: false });
    expect(offer).toMatchObject({ brokenLength: 10, daysDone: 1, succeeded: false, windowStart: addDays(lastDay, 2) });
  });

  it("restores the missed day on success so the runs join", () => {
    const history = toDayMap([...broken, ...run(addDays(lastDay, 4), 3)]);
    const offer = findEarnBack(history, addDays(lastDay, 4), { makeUpOpen: false });
    expect(offer).toMatchObject({ succeeded: true, restoreDays: [addDays(lastDay, 1)] });
    history.set(addDays(lastDay, 1), day(addDays(lastDay, 1), "earned_back"));
    expect(computeStreak(history, addDays(lastDay, 4), { makeUpOpen: false }).length).toBe(14);
  });

  it("also succeeds with the full wird on 2 days, restoring every missed day", () => {
    const history = toDayMap([...broken, day(addDays(lastDay, 3), "done", true), day(addDays(lastDay, 4), "done", true)]);
    const offer = findEarnBack(history, addDays(lastDay, 4), { makeUpOpen: false });
    expect(offer).toMatchObject({ succeeded: true, restoreDays: [addDays(lastDay, 1), addDays(lastDay, 2)] });
  });

  it("is not offered for short streaks, closed windows or windows that can no longer succeed", () => {
    expect(findEarnBack(toDayMap(run(lastDay, 6)), addDays(lastDay, 2), { makeUpOpen: false })).toBeNull();
    expect(findEarnBack(toDayMap(broken), addDays(lastDay, 5), { makeUpOpen: false })).toBeNull();
    // One window day missed: the full wird on the last 2 days can still restore it.
    expect(findEarnBack(toDayMap(broken), addDays(lastDay, 3), { makeUpOpen: false })).toMatchObject({ succeeded: false });
    // Two window days missed and none full: neither path can finish.
    expect(findEarnBack(toDayMap(broken), addDays(lastDay, 4), { makeUpOpen: false })).toBeNull();
  });

  it("is a make-up, not an earn-back, while yesterday's window is open", () => {
    expect(findEarnBack(toDayMap(broken), addDays(lastDay, 2), { makeUpOpen: true })).toBeNull();
  });
});

function row(overrides: Partial<HabitDayRow> = {}): HabitDayRow {
  const base: HabitDayRow = {
    local_date: TODAY,
    status: "done",
    earned_status: "done",
    reason: null,
    excuse_updated_at: null,
    minimum_met: 0,
    full_met: 0,
    manzil_cycle_completed: 0,
    source_session_id: null,
    credited_through: null,
    tz: "Asia/Amman",
    created_at: "2026-11-13T08:00:00.000Z",
    updated_at: "2026-11-13T08:00:00.000Z",
    ...overrides,
  };
  return { ...base, status: effectiveStatus(base.earned_status, base.reason) };
}

const excuse = (reason: HabitDayRow["reason"], at: string) =>
  row({ earned_status: null, reason, excuse_updated_at: at, created_at: at, updated_at: at });

describe("habit day merge (DB-02)", () => {
  it("keeps the higher-precedence status and ORs the flags", () => {
    const merged = mergeHabitDays(row({ earned_status: "grace" }), row({ earned_status: "done", minimum_met: 1 }));
    expect(merged).toMatchObject({ status: "done", minimum_met: 1 });
    const flags = mergeHabitDays(
      row({ full_met: 1 }),
      row({ minimum_met: 1, updated_at: "2026-11-13T09:00:00.000Z" }),
    );
    expect(flags).toMatchObject({ full_met: 1, minimum_met: 1, updated_at: "2026-11-13T09:00:00.000Z" });
  });

  it("lets a later withdrawal remove only the excuse", () => {
    const excused = excuse("travel", "2026-11-13T08:00:00.000Z");
    const withdrawn = excuse(null, "2026-11-13T10:00:00.000Z");
    expect(mergeHabitDays(excused, withdrawn)).toMatchObject({ status: null, reason: null });
    expect(mergeHabitDays(row({ earned_status: "done" }), withdrawn)).toMatchObject({ status: "done" });
    expect(mergeHabitDays(mergeHabitDays(row({ earned_status: "paused" }), excused), withdrawn)).toMatchObject({
      status: "paused",
    });
    const olderWithdrawal = excuse(null, "2026-11-13T07:00:00.000Z");
    expect(mergeHabitDays(excused, olderWithdrawal)).toMatchObject({ status: "excused", reason: "travel" });
    // The same instant spelled two ways resolves by reason, as the server merge does.
    const sameInstantWithdrawal = excuse(null, "2026-11-13T12:00:00Z");
    const sameInstantIllness = excuse("illness", "2026-11-13T12:00:00.000Z");
    expect(mergeHabitDays(sameInstantWithdrawal, sameInstantIllness)).toMatchObject({ reason: "illness" });
    expect(mergeHabitDays(sameInstantIllness, sameInstantWithdrawal)).toMatchObject({ reason: "illness" });
  });

  it("shows a recited day over an excuse, and the excuse over a pause or grace day", () => {
    expect(mergeHabitDays(row({ earned_status: "made_up" }), excuse("illness", "2026-11-13T08:00:00.000Z")).status).toBe("made_up");
    expect(mergeHabitDays(row({ earned_status: "grace" }), excuse("illness", "2026-11-13T08:00:00.000Z")).status).toBe("excused");
  });

  it("keeps the later make-up credit so no review counts for two days", () => {
    const a = row({ earned_status: "made_up", credited_through: "2026-11-13T07:00:00.000Z" });
    const b = row({ earned_status: "made_up", credited_through: "2026-11-13T08:00:00.000Z" });
    expect(mergeHabitDays(a, b).credited_through).toBe("2026-11-13T08:00:00.000Z");
  });

  const time = fc.constantFrom("2026-11-13T06:00:00.000Z", "2026-11-13T09:00:00.000Z", "2026-11-13T09:00:00Z");
  const arbitraryRow = fc
    .record({
      earned_status: fc.constantFrom(null, ...EARNED_STATUSES),
      reason: fc.constantFrom(null, "illness", "travel"),
      excuse_updated_at: fc.option(time),
      minimum_met: fc.constantFrom(0, 1),
      full_met: fc.constantFrom(0, 1),
      manzil_cycle_completed: fc.constantFrom(0, 1),
      source_session_id: fc.constantFrom(null, "s1", "s2"),
      credited_through: fc.constantFrom(null, "2026-11-13T07:00:00.000Z", "2026-11-13T08:00:00Z"),
      tz: fc.constantFrom(null, "Asia/Amman", "Europe/Berlin"),
      created_at: time,
      updated_at: time,
    })
    .map((fields) => row({ ...fields, reason: fields.excuse_updated_at === null ? null : fields.reason } as Partial<HabitDayRow>));

  it("is commutative, associative and idempotent, so devices converge in any order", () => {
    fc.assert(
      fc.property(arbitraryRow, arbitraryRow, arbitraryRow, (a, b, c) => {
        expect(mergeHabitDays(a, b)).toEqual(mergeHabitDays(b, a));
        expect(mergeHabitDays(a, a)).toEqual(a);
        expect(mergeHabitDays(mergeHabitDays(a, b), c)).toEqual(mergeHabitDays(a, mergeHabitDays(b, c)));
      }),
    );
  });
});

describe("minimum wird (STR-01)", () => {
  const minimum = { pages: 1, minutes: 5 };
  // An ayah plan, where Retention's ayah cards count (SPEC 3.4).
  const ayahPlan = { studyCounts: false, retentionCounts: true };
  const pagePlan = { studyCounts: false, retentionCounts: false };

  it("counts ten ayah reviews as one page exactly", () => {
    const reviews = Array.from({ length: 10 }, (_, i) => ({ cardId: `2:${i + 1}`, durationMs: null }));
    const tally = tallyReviews(reviews, ayahPlan);
    expect(tally.pageUnits).toBe(PAGE_UNITS);
    expect(meetsMinimum(tally, minimum)).toBe(true);
    expect(meetsMinimum(tallyReviews(reviews.slice(1), ayahPlan), minimum)).toBe(false);
  });

  it("meets the minimum by time, capping each review at 10 minutes", () => {
    const idle = tallyReviews([{ cardId: "2:1", durationMs: 4 * 60 * 60_000 }], ayahPlan);
    expect(idle.countedMs).toBe(10 * 60_000);
    expect(meetsMinimum(tallyReviews([{ cardId: "2:1", durationMs: 299_000 }], ayahPlan), minimum)).toBe(false);
    expect(meetsMinimum(tallyReviews([{ cardId: "2:1", durationMs: 300_000 }], ayahPlan), minimum)).toBe(true);
  });

  it("counts word meanings, qira'at and reasons of revelation like an ayah card, units and time", () => {
    const study = ["word:2:255:1", "qiraat:2:255", "asbab:2:189"].flatMap((cardId) =>
      Array.from({ length: 4 }, () => ({ cardId, durationMs: 10_000 })),
    );
    expect(tallyReviews(study, pagePlan)).toEqual({ pageUnits: 12 * (PAGE_UNITS / 10), countedMs: 120_000, memorizeStep: false });
  });

  it("counts Retention's ayah cards only while the plan reviews by ayah, neither units nor time otherwise", () => {
    const retention = [
      { cardId: "2:255", durationMs: 60_000 },
      // The legacy id that restored logs can still carry.
      { cardId: "mutashabihat:2:255", durationMs: 60_000 },
    ];
    expect(tallyReviews(retention, pagePlan)).toEqual({ pageUnits: 0, countedMs: 0, memorizeStep: false });
    expect(tallyReviews(retention, ayahPlan)).toEqual({ pageUnits: 2 * (PAGE_UNITS / 10), countedMs: 120_000, memorizeStep: false });
    // A current similar-verse card has a group id, not an ayah, and always counts.
    expect(tallyReviews([{ cardId: "mutashabihat:nq-sim-8b30dec1a07d6e:0", durationMs: 0 }], pagePlan).pageUnits).toBe(PAGE_UNITS / 10);
  });

  it("weighs reviews before STUDY_RULES_FROM by the earlier rules, so a past day never changes", () => {
    const before = addDays(STUDY_RULES_FROM, -1);
    const words = Array.from({ length: 40 }, (_, i) => ({ cardId: `word:2:255:${i + 1}`, durationMs: 10_000, localDate: before }));
    expect(tallyReviews(words, { studyCounts: false, retentionCounts: false })).toEqual({ pageUnits: 0, countedMs: 0, memorizeStep: false });
    expect(tallyReviews(words, { studyCounts: true, retentionCounts: false })).toEqual({ pageUnits: 0, countedMs: 400_000, memorizeStep: false });
    const ayat = Array.from({ length: 10 }, (_, i) => ({ cardId: `2:${i + 1}`, durationMs: null, localDate: before }));
    expect(tallyReviews(ayat, pagePlan).pageUnits).toBe(PAGE_UNITS);
    // The same reviews on the first day of the rules follow them.
    const onTheDay = ayat.map((review) => ({ ...review, localDate: STUDY_RULES_FROM }));
    expect(tallyReviews(onTheDay, pagePlan).pageUnits).toBe(0);
  });

  it("counts a page card or a finished chunk on its own", () => {
    expect(meetsMinimum(tallyReviews([{ cardId: "page:madani15:582", durationMs: 0 }], pagePlan), minimum)).toBe(true);
    // A chunk counts by its share of the page's 15 lines (STR-01): a short second look on 4 lines
    // is not a page, while a chunk that covers the whole page is.
    expect(tallyReviews([{ cardId: "chunk:madani15:582:1-4", durationMs: 0 }], pagePlan).pageUnits).toBe(PAGE_UNITS * 4 / 15);
    expect(tallyReviews([{ cardId: "chunk:madani15:582:1-15", durationMs: 0 }], pagePlan).pageUnits).toBe(PAGE_UNITS);
    // Chunks that together cover a page are exactly one page, whatever their sizes.
    const coverPage = ["1-4", "5-8", "9-12", "13-15"].map((lines) => ({ cardId: `chunk:madani15:582:${lines}`, durationMs: 30_000 }));
    expect(tallyReviews(coverPage, pagePlan).pageUnits).toBe(PAGE_UNITS);
    expect(meetsMinimum(tallyReviews(coverPage, pagePlan), minimum)).toBe(true);
    // Halves, seam quarters and ayah tenths stay whole too.
    expect(tallyReviews([{ cardId: "seam:madani15:582", durationMs: 0 }], pagePlan).pageUnits * 4).toBe(PAGE_UNITS);
    expect(tallyReviews([{ cardId: "2:255", durationMs: 0 }], ayahPlan).pageUnits * 10).toBe(PAGE_UNITS);
    expect(meetsMinimum(tallyReviews([{ cardId: "chunk:madani15:582:1-4", durationMs: 120_000 }], pagePlan), minimum)).toBe(false);
    expect(minimumProgress(tallyReviews([{ cardId: "half:madani15:582:a", durationMs: 0 }], pagePlan), minimum)).toBe(0.5);
  });
});

describe("habit snapshot headlines", () => {
  const input = (days: HabitDay[], now = afternoon) => ({
    days,
    today: TODAY,
    now,
    makeUpCutoff: makeUpCutoffFor(addDays(TODAY, -1)),
    pause: null,
    goal: null,
  });

  it("names one state per day", () => {
    expect(buildHabitSnapshot(input([])).headline).toEqual({ kind: "empty" });
    expect(buildHabitSnapshot(input(run(TODAY, 3))).headline).toEqual({ kind: "done_today", length: 3 });
    expect(buildHabitSnapshot(input(run(addDays(TODAY, -1), 3))).headline).toEqual({ kind: "at_risk", length: 3 });
    expect(buildHabitSnapshot(input(run(addDays(TODAY, -2), 3), morning)).headline).toMatchObject({ kind: "make_up_open", length: 3 });
    expect(buildHabitSnapshot(input(run(addDays(TODAY, -2), 3))).headline).toEqual({ kind: "fresh_start", longest: 3 });
    expect(buildHabitSnapshot(input(run(addDays(TODAY, -3), 9))).headline).toMatchObject({ kind: "earn_back" });
    expect(buildHabitSnapshot(input([...run(addDays(TODAY, -1), 2), day(TODAY, "excused")])).headline).toEqual({
      kind: "excused_today",
      length: 3,
    });
  });

  it("shows yesterday's makeable grace day ahead of today's finished wird while its window is open (STR-07)", () => {
    // Another device with an earlier cutoff settled yesterday as grace and recorded today's wird.
    const days = [...run(addDays(TODAY, -2), 3), day(addDays(TODAY, -1), "grace"), day(TODAY)];
    expect(buildHabitSnapshot(input(days, morning)).headline).toMatchObject({ kind: "make_up_open", length: 5 });
    expect(buildHabitSnapshot(input(days)).headline).toEqual({ kind: "done_today", length: 5 });
  });

  it("reports goal progress within the current run and the grace days held", () => {
    const snapshot = buildHabitSnapshot({ ...input(run(TODAY, 12)), goal: { target: 7, start: addDays(TODAY, -4) } });
    expect(snapshot.goal).toEqual({ target: 7, done: 5, reached: false });
    expect(snapshot.graceHeld).toBe(2);
    expect(snapshot.recentGraceDay).toBeNull();
  });
});

describe("milestones (STR-23, STR-24)", () => {
  it("marks the fixed milestones and every hundred after a year", () => {
    expect([3, 7, 14, 30, 40, 50, 100, 200, 250, 300, 365, 400, 500].every(isStreakMilestone)).toBe(true);
    expect([1, 2, 8, 41, 260, 366].some(isStreakMilestone)).toBe(false);
    expect(nextStreakMilestone(200)).toBe(250);
    expect(nextStreakMilestone(40)).toBe(50);
    expect(nextStreakMilestone(365)).toBe(400);
    expect(streakTier(6)).toBe(0);
    expect(streakTier(30)).toBe(3);
    expect(isEveOfStreakTier(13)).toBe(true);
  });
});

describe("user state (6.1)", () => {
  const active = (offsets: number[]) => new Set(offsets.map((offset) => addDays(TODAY, -offset)));
  it("follows Duolingo's state definitions", () => {
    expect(userState(new Set(), null, TODAY)).toBe("new");
    expect(userState(active([0]), TODAY, TODAY)).toBe("new");
    expect(userState(active([0, 3]), "2026-01-01", TODAY)).toBe("current");
    expect(userState(active([0, 10]), "2026-01-01", TODAY)).toBe("reactivated");
    expect(userState(active([0, 40]), "2026-01-01", TODAY)).toBe("resurrected");
    expect(userState(active([2]), "2026-01-01", TODAY)).toBe("at_risk_weekly");
    expect(userState(active([12]), "2026-01-01", TODAY)).toBe("at_risk_monthly");
    expect(userState(active([45]), "2026-01-01", TODAY)).toBe("dormant");
  });
});

describe("full weeks (engagement 2.4, replacing STR-27 steady weeks)", () => {
  it("counts ended weeks of wird days with excused days set aside, never grace, and needs one wird day", () => {
    // 2026-11-07 is a Saturday.
    const full = run("2026-11-13", 7);
    expect(countFullWeeks(toDayMap(full), "2026-11-13", 6)).toBe(1);
    expect(countFullWeeks(toDayMap(full), "2026-11-12", 6)).toBe(0);
    const withExcuse = [...run("2026-11-12", 6), day("2026-11-13", "excused")];
    expect(countFullWeeks(toDayMap(withExcuse), "2026-11-14", 6)).toBe(1);
    const withGrace = [...run("2026-11-12", 6), day("2026-11-13", "grace")];
    expect(countFullWeeks(toDayMap(withGrace), "2026-11-14", 6)).toBe(0);
    const allExcused = Array.from({ length: 7 }, (_, index) => day(addDays("2026-11-07", index), "excused"));
    expect(countFullWeeks(toDayMap(allExcused), "2026-11-14", 6)).toBe(0);
  });
});

describe("wird extras (5.4)", () => {
  const context = (overrides: Partial<Parameters<typeof chooseExtras>[1]> = {}) => ({
    today: TODAY,
    inboxCount: 2,
    hasMemorizedPages: true,
    memorizeToday: true,
    doneToday: new Set<ExtraKind>(),
    ...overrides,
  });

  it("offers at most 2 eligible extras and skips ones that do not apply", () => {
    const state = emptyExtrasState(TODAY);
    expect(chooseExtras(state, context())).toHaveLength(EXTRAS_PER_DAY);
    expect(chooseExtras(state, context({ inboxCount: 0, hasMemorizedPages: false, memorizeToday: false }))).toEqual([]);
    expect(chooseExtras(state, context({ inboxCount: 0, hasMemorizedPages: false }))).toEqual(["deepen"]);
  });

  it("hides an extra for the day and snoozes it for 2 weeks after 3 skips in a row (QST-03)", () => {
    let state = emptyExtrasState(TODAY);
    state = hideExtra(state, "salah");
    expect(chooseExtras(state, context())).not.toContain("salah");
    let next = parseExtrasState(JSON.stringify(state), addDays(TODAY, 1));
    expect(next.hidden).toEqual([]);
    next = hideExtra(hideExtra(next, "salah"), "salah");
    expect(next.snoozedUntil.salah).toBe(addDays(TODAY, 15));
    const later = parseExtrasState(JSON.stringify(next), addDays(TODAY, 10));
    expect(chooseExtras(later, context({ today: addDays(TODAY, 10) }))).not.toContain("salah");
    expect(completeExtra(next, "salah").skips.salah).toBe(0);
  });

  it("starts fresh from a malformed saved state", () => {
    expect(parseExtrasState("{bad", TODAY)).toEqual(emptyExtrasState(TODAY));
  });

  it("reads a state an older version saved with the connect extra, without it (8.12)", () => {
    const stored = JSON.stringify({
      date: TODAY,
      hidden: ["connect", "salah"],
      done: ["connect"],
      skips: { connect: 2, salah: 1 },
      snoozedUntil: { connect: addDays(TODAY, 3) },
    });
    expect(parseExtrasState(stored, TODAY)).toEqual({ date: TODAY, hidden: ["salah"], done: [], skips: { salah: 1 }, snoozedUntil: {} });
  });
});

describe("rules date and per-run grace (D-02, D-05)", () => {
  // Runs that start on or after this date use the new rules; TODAY is 12 days later.
  const FROM = addDays(TODAY, -12);
  const rules = (marks: Partial<HabitRules> = {}): HabitRules => ({ from: FROM, oldRulesThrough: null, ...marks });
  /** Settles each day from the first entry through `today` at 15:00, after every earlier cutoff. */
  const settled = (days: HabitDay[], today: string, given: HabitRules) => {
    const map = toDayMap(days);
    const first = [...map.keys()].sort()[0] ?? today;
    for (let date = addDays(first, 1); date <= today; date = addDays(date, 1)) {
      const writes = planSettlement({ days: [...map.values()], today: date, now: atLocalTime(date, 15 * 60), makeUpCutoffFor: cutoff, pause: null, rules: given });
      for (const write of writes) map.set(write.localDate, day(write.localDate, write.status));
    }
    return map;
  };

  it("counts wird days only on a run that starts on or after the date", () => {
    const statuses: DayStatus[] = ["done", "excused", "grace", "paused", "done", "done", "done", "made_up", "earned_back", "done"];
    const history = toDayMap(statuses.map((status, index) => day(addDays(TODAY, index - 9), status)));
    expect(computeStreak(history, TODAY, { makeUpOpen: false, rules: rules() }).length).toBe(6);
    expect(longestStreak(history, TODAY, rules())).toBe(6);
    // The deployed weights count every day but the paused one.
    expect(computeStreak(history, TODAY, { makeUpOpen: false }).length).toBe(9);
    expect(countsTowardLength("grace", "new")).toBe(false);
    expect(countsTowardLength("grace", "old")).toBe(true);
  });

  it("keeps the deployed weights for a run that straddles the date until it ends", () => {
    const history = [...run(addDays(TODAY, -1), 20), day(addDays(TODAY, -15), "excused"), day(addDays(TODAY, -5), "grace")];
    expect(computeStreak(toDayMap(history), TODAY, { makeUpOpen: false, rules: rules() }).length).toBe(20);
    // Once it ends, the next run counts the new way.
    const after = toDayMap([...history, ...run(addDays(TODAY, 5), 4), day(addDays(TODAY, 3), "grace")]);
    expect(computeStreak(after, addDays(TODAY, 5), { makeUpOpen: false, rules: rules() }).length).toBe(3);
    expect(longestStreak(after, addDays(TODAY, 5), rules())).toBe(20);
  });

  it("lets a grace day keep a new-rule streak without growing it (D6)", () => {
    const given = rules({ from: addDays(TODAY, -20) });
    const history = settled(run(addDays(TODAY, -2), 10), TODAY, given);
    expect(history.get(addDays(TODAY, -1))?.status).toBe("grace");
    expect(computeStreak(history, TODAY, { makeUpOpen: false, rules: given }).length).toBe(10);
  });

  it("grants a new-rule run its starting grace day on the first wird day, then one per 7", () => {
    const held = (count: number) => graceBalance(toDayMap(run(addDays(TODAY, -1), count)), TODAY, rules());
    expect(held(1)).toBe(1);
    expect(held(7)).toBe(1);
    expect(held(8)).toBe(2);
    expect(held(12)).toBe(2);
    expect(graceState(toDayMap(run(addDays(TODAY, -1), 3)), TODAY, rules()).nextGraceIn).toBe(5);
    // A miss on day 2 is covered by the starting grace day; a second miss with none ends the run.
    const history = settled([day(addDays(TODAY, -4)), day(addDays(TODAY, -2))], TODAY, rules());
    expect([...history.values()].filter((entry) => entry.status === "grace").map((entry) => entry.localDate)).toEqual([
      addDays(TODAY, -3),
    ]);
    expect(graceBalance(history, TODAY, rules())).toBe(0);
  });

  it("holds 3 grace days once the run reaches 100 wird days", () => {
    const long = rules({ from: addDays(TODAY, -200) });
    const held = (count: number) => graceBalance(toDayMap(run(addDays(TODAY, -1), count)), TODAY, long);
    expect(held(99)).toBe(2);
    expect(held(105)).toBe(2);
    expect(held(106)).toBe(3);
    expect(held(150)).toBe(3);
  });

  it("starts each run from its own grant after the last one ended", () => {
    const given = rules({ from: addDays(TODAY, -60) });
    // 30 wird days hold 2; a three-day gap spends both, the third day ends the run, and the earn-back
    // window that follows is missed.
    const history = settled([...run(addDays(TODAY, -10), 30), ...run(addDays(TODAY, -1), 2)], TODAY, given);
    expect([...history.values()].filter((entry) => entry.status === "grace")).toHaveLength(2);
    expect(computeStreak(history, TODAY, { makeUpOpen: false, rules: given })).toMatchObject({ startDay: addDays(TODAY, -2), length: 2 });
    expect(graceBalance(history, TODAY, given)).toBe(1);
  });

  it("stops grace farming: grace keeps a run but never adds to it, one grant per run start", () => {
    const first = addDays(TODAY, -40);
    const given = rules({ from: first });
    // Reciting every other day: 21 wird days.
    const history = settled(
      Array.from({ length: 21 }, (_, index) => day(addDays(first, index * 2))),
      TODAY,
      given,
    );
    const runs = runStartsThrough(history, TODAY).length;
    const graces = [...history.values()].filter((entry) => entry.status === "grace").length;
    // Each run start grants one; the deployed rule's one per 7 wird days is the only other source.
    expect(graces).toBeLessThanOrEqual(runs + Math.floor(21 / 7));
    expect(longestStreak(history, TODAY, given)).toBeLessThanOrEqual(3);
    // The deployed weights would count every grace day too.
    expect(longestStreak(history, TODAY, { from: "9999-12-31", oldRulesThrough: null })).toBeGreaterThan(longestStreak(history, TODAY, given));
  });

  it("counts a run an older client counted, marked in habit_old_rules_run_<date>, the deployed way", () => {
    const start = addDays(TODAY, -9);
    const history = toDayMap([...run(addDays(TODAY, -1), 9), day(addDays(TODAY, -5), "grace")]);
    expect(computeStreak(history, TODAY, { makeUpOpen: false, rules: rules() }).length).toBe(8);
    expect(computeStreak(history, TODAY, { makeUpOpen: false, rules: rules({ oldRulesThrough: start }) }).length).toBe(9);
    expect(runLengthEndingOn(history, addDays(TODAY, -1), rules({ oldRulesThrough: start }))).toBe(9);
    // A marker inside the run marks it too, so a day synced later that moves its start earlier keeps it old.
    const earlier = toDayMap([...history.values(), day(addDays(TODAY, -10))]);
    expect(computeStreak(earlier, TODAY, { makeUpOpen: false, rules: rules({ oldRulesThrough: start }) }).length).toBe(10);
    expect(rulesOfRun(addDays(start, 1), rules({ oldRulesThrough: start }))).toBe("new");
  });

  it("holds the larger of the run's own and the deployed balance, and every grace row counts as spent", () => {
    // Its own rule holds 1 after the first wird day; the deployed rule holds none until the 3rd.
    expect(graceBalance(toDayMap(run(addDays(TODAY, -1), 1)), TODAY, rules())).toBe(1);
    // An old earned-back day adds to the deployed balance, which an older client could spend.
    const restored = toDayMap([...run(addDays(TODAY, -2), 2, "earned_back"), day(addDays(TODAY, -1))]);
    expect(graceBalance(restored, TODAY, { from: "9999-12-31", oldRulesThrough: null })).toBe(1);
    expect(graceBalance(restored, TODAY, rules())).toBe(1);
    // A grace row the replay did not grant still spends, and the balance stays at 0.
    const spent = toDayMap([day(addDays(TODAY, -3)), day(addDays(TODAY, -2), "grace"), day(addDays(TODAY, -1), "grace")]);
    expect(graceBalance(spent, TODAY, rules())).toBe(0);
  });

  it("marks every run through the latest covered day as old-rule on a device that ran an older client", () => {
    const history = [...run(addDays(TODAY, -8), 3), ...run(addDays(TODAY, -1), 4), day(addDays(TODAY, -3), "grace")];
    const dates = history.map((entry) => entry.localDate);
    const through = planOldRulesThrough({ dates, today: TODAY, rules: rules() });
    expect(through).toBe(addDays(TODAY, -1));
    expect(rulesOfRun(addDays(TODAY, -10), rules({ oldRulesThrough: through }))).toBe("old");
    expect(rulesOfRun(addDays(TODAY, -4), rules({ oldRulesThrough: through }))).toBe("old");
    // Nothing changes when a marker already reaches it, or every day is before the date.
    expect(planOldRulesThrough({ dates, today: TODAY, rules: rules({ oldRulesThrough: TODAY }) })).toBeNull();
    expect(planOldRulesThrough({ dates: [addDays(TODAY, -20)], today: TODAY, rules: rules() })).toBeNull();
  });

  it("reads markers as bare or JSON dates and takes the latest across keys", () => {
    expect(parseRunMarker('["2026-11-30","2026-11-29","bad",3]')).toEqual(["2026-11-29", "2026-11-30"]);
    expect(parseRunMarker("2026-12-01")).toEqual(["2026-12-01"]);
    expect(parseRunMarker('"2026-12-01"')).toEqual(["2026-12-01"]);
    expect(parseRunMarker("{oops")).toEqual([]);
    expect(oldRulesThroughOf(["2026-12-10", '["2026-12-01","2026-12-20"]', "{oops"])).toBe("2026-12-20");
    expect(oldRulesThroughOf([])).toBeNull();
    expect(rulesOfRun("2026-11-27")).toBe("old");
    expect(rulesOfRun(HABIT_RULES_FROM)).toBe("new");
  });
});

describe("rest days (D-28)", () => {
  // TODAY is Friday 2026-11-13. Friday is the rest weekday, set on 1 November.
  const NEW_RULES: HabitRules = { from: "2020-01-01", oldRulesThrough: null };
  const FRIDAYS: RestWeekdays = { weekdays: [5], from: "2026-11-01", previous: null };
  const settle = (days: HabitDay[], options: { now?: Date; today?: string; rest?: RestWeekdays | null; pause?: HabitPause | null } = {}) =>
    planSettlement({
      days,
      today: options.today ?? TODAY,
      now: options.now ?? afternoon,
      makeUpCutoffFor: cutoff,
      pause: options.pause ?? null,
      rules: NEW_RULES,
      rest: options.rest === undefined ? FRIDAYS : options.rest,
    });
  const settled = (days: HabitDay[], writes: { localDate: string; status: DayStatus }[]) =>
    [...days, ...writes.map((write) => day(write.localDate, write.status))].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));

  it("writes today's rest day as a paused row when yesterday kept the run, and the run goes on", () => {
    const history = run(addDays(TODAY, -1), 4);
    const writes = settle(history, { now: morning });
    expect(writes).toEqual([{ localDate: TODAY, status: "paused" }]);
    const snapshot = buildHabitSnapshot({
      days: settled(history, writes),
      today: TODAY,
      now: afternoon,
      makeUpCutoff: cutoff(addDays(TODAY, -1)),
      pause: null,
      goal: null,
      rules: NEW_RULES,
      rest: FRIDAYS,
    });
    expect(snapshot.headline).toEqual({ kind: "rest_day", length: 4 });
    // Saturday's wird joins the run across the rest day and adds one; the rest day adds nothing.
    const saturday = addDays(TODAY, 1);
    const withSaturday = [...settled(history, writes), day(saturday)];
    expect(computeStreak(toDayMap(withSaturday), saturday, { makeUpOpen: false, rules: NEW_RULES }).length).toBe(5);
  });

  it("writes rest days through the history since `from`, using the weekdays in force on each date", () => {
    // Two weeks of wird with nothing on Fridays: last Friday (-7) becomes a rest day, and the Friday
    // before `from` does not.
    const history = run(addDays(TODAY, -1), 20).filter((entry) => weekdayOf(entry.localDate) !== 5);
    const writes = settle(history, { now: afternoon });
    expect(writes.filter((write) => write.status === "paused").map((write) => write.localDate)).toEqual([addDays(TODAY, -7), TODAY]);
    // The Friday before `from` is a plain miss, which grace covers.
    expect(writes).toContainEqual({ localDate: addDays(TODAY, -14), status: "grace" });
  });

  it("never covers a miss with a weekday added later, so last week's missed Friday stays missed", () => {
    // Set on Thursday 12 November: rest Fridays from today. The missed Friday a week ago stays open.
    const added: RestWeekdays = { weekdays: [5], from: TODAY, previous: null };
    const history = [...run(addDays(TODAY, -20), 12)];
    const writes = settle(history, { rest: added });
    expect(writes.filter((write) => write.status === "paused")).toEqual([]);
    expect(changeRestWeekdays(null, [5], addDays(TODAY, -1))).toEqual(added);
  });

  it("gives a rest day after a missed day no row, so a lapse stays a lapse", () => {
    // Tuesday's wird earned the run's grace day, which covers Wednesday. Thursday is missed with no
    // grace, so the run ended, and Friday has no run to keep.
    const history = [day(addDays(TODAY, -3))];
    expect(settle(history)).toEqual([{ localDate: addDays(TODAY, -2), status: "grace" }]);
    const snapshot = buildHabitSnapshot({
      days: history,
      today: TODAY,
      now: afternoon,
      makeUpCutoff: cutoff(addDays(TODAY, -1)),
      pause: null,
      goal: null,
      rules: NEW_RULES,
      rest: FRIDAYS,
    });
    // Still a rest day with nothing at stake, and no streak to call safe.
    expect(snapshot.headline).toEqual({ kind: "rest_day", length: 0 });
    // A month away with rest Fridays writes no rest row in the gap, only the one grace day.
    expect(settle([day(addDays(TODAY, -40))], { now: afternoon })).toEqual([{ localDate: addDays(TODAY, -39), status: "grace" }]);
  });

  it("settles a missed day before it with grace first, then writes the rest day once the cutoff passes", () => {
    const history = run(addDays(TODAY, -2), 8);
    // Before Dhuhr, Thursday can still be made up: no grace and no rest row yet, make-up first.
    expect(settle(history, { now: morning })).toEqual([]);
    const morningSnapshot = buildHabitSnapshot({
      days: history,
      today: TODAY,
      now: morning,
      makeUpCutoff: cutoff(addDays(TODAY, -1)),
      pause: null,
      goal: null,
      rules: NEW_RULES,
      rest: FRIDAYS,
    });
    expect(morningSnapshot.headline.kind).toBe("make_up_open");
    // After the cutoff grace covers Thursday and the rest day keeps the run.
    expect(settle(history, { now: afternoon })).toEqual([
      { localDate: addDays(TODAY, -1), status: "grace" },
      { localDate: TODAY, status: "paused" },
    ]);
  });

  it("never spends grace on a rest day, and a wird on a rest day is a normal wird day", () => {
    const history = run(addDays(TODAY, -1), 5);
    const nextWeek = settle(history, { today: addDays(TODAY, 1), now: atLocalTime(addDays(TODAY, 1), 15 * 60) });
    expect(nextWeek).toEqual([{ localDate: TODAY, status: "paused" }]);
    const recited = [...history, day(TODAY)];
    expect(settle(recited)).toEqual([]);
    const snapshot = buildHabitSnapshot({
      days: recited,
      today: TODAY,
      now: afternoon,
      makeUpCutoff: cutoff(addDays(TODAY, -1)),
      pause: null,
      goal: null,
      rules: NEW_RULES,
      rest: FRIDAYS,
    });
    expect(snapshot.headline).toEqual({ kind: "done_today", length: 6 });
    // The merge keeps a wird over the rest day's paused row (DB-02).
    expect(STATUS_PRECEDENCE.done).toBeGreaterThan(STATUS_PRECEDENCE.paused);
  });

  it("is idempotent with rest days, pauses and grace together", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 30 }),
        fc.integer({ min: 0, max: 23 * 60 }),
        fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { maxLength: 2 }),
        (offsets, minutes, weekdays) => {
          const now = atLocalTime(TODAY, minutes);
          const rest: RestWeekdays = { weekdays: weekdays as Weekday[], from: addDays(TODAY, -30), previous: null };
          const days = offsets.map((offset) => day(addDays(TODAY, -offset)));
          const writes = settle(days, { now, rest });
          const after = settled(days, writes);
          // Every rest row follows a kept day, and grace never lands on a rest weekday after a kept day.
          const map = toDayMap(after);
          const restRowsFollowKept = writes
            .filter((write) => write.status === "paused")
            .every((write) => isRestDay(rest, write.localDate) && map.has(addDays(write.localDate, -1)));
          return restRowsFollowKept && settle(after, { now, rest }).length === 0;
        },
      ),
    );
  });

  it("keeps today's state through a same-day change: a change applies from tomorrow", () => {
    // Fridays were rest days; on Friday the user removes them. Today stays a rest day.
    const removed = changeRestWeekdays(FRIDAYS, [], TODAY);
    expect(removed).toEqual({ weekdays: [], from: addDays(TODAY, 1), previous: { weekdays: [5], from: "2026-11-01" } });
    expect(isRestDay(removed, TODAY)).toBe(true);
    expect(isRestDay(removed, addDays(TODAY, 7))).toBe(false);
    expect(settle(run(addDays(TODAY, -1), 3), { rest: removed })).toEqual([{ localDate: TODAY, status: "paused" }]);
    // Adding Friday on a Friday does not make today a rest day.
    const added = changeRestWeekdays(null, [5], TODAY);
    expect(isRestDay(added, TODAY)).toBe(false);
    expect(isRestDay(added, addDays(TODAY, 7))).toBe(true);
    // A second change the same day replaces the first, which never applied, and keeps today's weekdays.
    const twice = changeRestWeekdays(changeRestWeekdays(FRIDAYS, [4], TODAY), [0, 6], TODAY);
    expect(twice).toEqual({ weekdays: [0, 6], from: addDays(TODAY, 1), previous: { weekdays: [5], from: "2026-11-01" } });
    expect(() => changeRestWeekdays(null, [1, 2, 3], TODAY)).toThrow(RangeError);
  });

  it("reads the stored record strictly and dates the weekdays in force", () => {
    const parse = (value: unknown) => parseHabitSettings(new Map([["habit_rest_weekdays", JSON.stringify(value)]])).restWeekdays;
    const dated = { weekdays: [6, 5], from: "2026-11-20", previous: { weekdays: [4], from: "2026-11-01" } };
    expect(parse(dated)).toEqual({ weekdays: [5, 6], from: "2026-11-20", previous: { weekdays: [4], from: "2026-11-01" } });
    expect(restWeekdaysOn(parse(dated), "2026-10-31")).toEqual([]);
    expect(restWeekdaysOn(parse(dated), "2026-11-12")).toEqual([4]);
    expect(restWeekdaysOn(parse(dated), "2026-11-20")).toEqual([5, 6]);
    expect(restDaysBetween(parse(dated), "2026-11-01", "2026-11-22")).toEqual(["2026-11-05", "2026-11-12", "2026-11-19", "2026-11-20", "2026-11-21"]);
    expect(parse({ weekdays: [1, 2, 3], from: "2026-11-20", previous: null })).toBeNull();
    expect(parse({ weekdays: [1, 1], from: "2026-11-20", previous: null })).toBeNull();
    expect(parse({ weekdays: [7], from: "2026-11-20", previous: null })).toBeNull();
    expect(parse({ weekdays: [1], from: "2026-11-20", previous: { weekdays: [2], from: "2026-11-20" } })).toBeNull();
    expect(parse({ weekdays: [1], from: "2026-02-30", previous: null })).toBeNull();
    expect(parseHabitSettings(new Map()).restWeekdays).toBeNull();
  });

  it("projects future rest days, so reminders treat them as set aside and the projector matches the replay", () => {
    const history = run(addDays(TODAY, -1), 10);
    const input = {
      habit: { days: history, pause: null, rules: NEW_RULES, rest: FRIDAYS },
      clock: deviceClock,
      prayers: () => null,
    };
    const nextFriday = addDays(TODAY, 7);
    const at = atLocalTime(nextFriday, 9 * 60);
    const replay = replayHabit(input, nextFriday, at).snapshot;
    expect(replay.headline.kind).toBe("rest_day");
    expect(isSetAsideToday(replay, null, nextFriday)).toBe(true);
    const projector = createHabitProjector(input, TODAY);
    for (let offset = 0; offset < 14; offset += 1) {
      const date = addDays(TODAY, offset);
      for (const minutes of [9 * 60, 15 * 60, 21 * 60]) {
        const when = atLocalTime(date, minutes);
        const summary = projector(date, when).snapshot;
        const full = replayHabit(input, date, when).snapshot;
        expect([date, minutes, summary.headline, summary.streak.length, summary.graceHeld]).toEqual([
          date,
          minutes,
          full.headline,
          full.streak.length,
          full.graceHeld,
        ]);
      }
    }
    // Saturday after the rest day is an ordinary open day.
    expect(isSetAsideToday(replayHabit(input, addDays(TODAY, 8), atLocalTime(addDays(TODAY, 8), 9 * 60)).snapshot, null, addDays(TODAY, 8))).toBe(false);
  });
});

describe("headline precedence (2.7)", () => {
  const FRIDAYS: RestWeekdays = { weekdays: [5], from: "2026-11-01", previous: null };
  const snapshotOf = (days: HabitDay[], extra: Partial<Parameters<typeof buildHabitSnapshot>[0]> = {}, now = afternoon) =>
    buildHabitSnapshot({ days, today: TODAY, now, makeUpCutoff: cutoff(addDays(TODAY, -1)), pause: null, goal: null, ...extra });

  it("orders rest_day after the excuse and the active pause, and before kept_today", () => {
    const kept = run(addDays(TODAY, -1), 3);
    // Excused today beats a rest weekday.
    expect(snapshotOf([...kept, day(TODAY, "excused")], { rest: FRIDAYS }).headline.kind).toBe("excused_today");
    // An active pause beats it.
    const pause = { start: addDays(TODAY, -1), end: addDays(TODAY, 3) };
    expect(snapshotOf([...kept, day(TODAY, "paused")], { rest: FRIDAYS, pause }).headline.kind).toBe("paused");
    // A rest day's paused row reads rest_day, not kept_today; the same row on another weekday stays kept_today.
    expect(snapshotOf([...kept, day(TODAY, "paused")], { rest: FRIDAYS }).headline).toEqual({ kind: "rest_day", length: 3 });
    expect(snapshotOf([...kept, day(TODAY, "paused")]).headline).toEqual({ kind: "kept_today", length: 3 });
    // A rest weekday wins over at_risk, fresh_start, start and empty.
    expect(snapshotOf(kept, { rest: FRIDAYS }).headline.kind).toBe("rest_day");
    expect(snapshotOf(run(addDays(TODAY, -3), 3), { rest: FRIDAYS }).headline).toEqual({ kind: "rest_day", length: 0 });
    expect(snapshotOf([], { rest: FRIDAYS, hasPlan: true }).headline.kind).toBe("rest_day");
    // Done today and yesterday's open make-up come first.
    expect(snapshotOf([...kept, day(TODAY)], { rest: FRIDAYS }).headline.kind).toBe("done_today");
    expect(snapshotOf(run(addDays(TODAY, -2), 3), { rest: FRIDAYS }, morning).headline.kind).toBe("make_up_open");
  });

  it("splits start, a saved plan with nothing counted yet, from empty", () => {
    expect(snapshotOf([], { hasPlan: true }).headline).toEqual({ kind: "start" });
    expect(snapshotOf([]).headline).toEqual({ kind: "empty" });
    expect(snapshotOf(run(addDays(TODAY, -3), 2), { hasPlan: true }).headline.kind).toBe("fresh_start");
  });

  it("ends a declined earn-back window on every surface and in the settle pass (6.2)", () => {
    // A 10-day streak of excused days (no grace earned) ended 4 days ago; the day after it was
    // missed, and the window's first two days are recited.
    const history = [...run(addDays(TODAY, -4), 10, "excused"), day(addDays(TODAY, -2)), day(addDays(TODAY, -1))];
    const open = snapshotOf(history);
    expect(open.headline.kind).toBe("earn_back");
    const windowStart = open.headline.kind === "earn_back" ? open.headline.earnBack.windowStart : "";
    const declined = snapshotOf(history, { earnBackDeclined: windowStart });
    expect(declined.headline).toEqual({ kind: "at_risk", length: 2 });
    // Reciting the third day earns nothing back once declined.
    const third = [...history, day(TODAY)];
    expect(planSettlement({ days: third, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null })).toEqual([
      { localDate: addDays(TODAY, -3), status: "earned_back" },
    ]);
    expect(
      planSettlement({ days: third, today: TODAY, now: afternoon, makeUpCutoffFor: cutoff, pause: null, earnBackDeclined: windowStart }),
    ).toEqual([]);
    expect(findEarnBack(toDayMap(third), TODAY, { makeUpOpen: false, declined: windowStart })).toBeNull();
  });
});

describe("engagement settings (WP-03)", () => {
  const parse = (entries: [string, string][]) => parseHabitSettings(new Map(entries));

  it("defaults every new key to the deployed behavior", () => {
    expect(parse([])).toMatchObject({
      hasPlan: false,
      restWeekdays: null,
      profile: "self",
      hijriOffset: 0,
      showStreak: true,
      monthGoal: 80,
      monthCalendar: null,
      elsewhere: null,
      earnBackDeclined: null,
      lighter: null,
      clientMin: null,
      reminderDevice: null,
    });
  });

  it("reads each key and rejects values outside its range", () => {
    expect(parse([["device_learner_profile", "child"]]).profile).toBe("child");
    expect(parse([["device_learner_profile", "hafiz"]]).profile).toBe("self");
    // D-27: a synced habit_profile from an earlier build is not read; keepProfileOnDevice moves it.
    expect(parse([["habit_profile", "child"]]).profile).toBe("self");
    expect(parse([["habit_hijri_offset", "-2"]]).hijriOffset).toBe(-2);
    expect(parse([["habit_hijri_offset", "3"]]).hijriOffset).toBe(0);
    expect(parse([["habit_hijri_offset", "1.5"]]).hijriOffset).toBe(0);
    expect(parse([["habit_show_streak", "false"]]).showStreak).toBe(false);
    expect(parse([["habit_show_streak", "true"]]).showStreak).toBe(true);
    expect(parse([["habit_month_goal", "off"]]).monthGoal).toBeNull();
    expect(parse([["habit_month_goal", "90"]]).monthGoal).toBe(90);
    expect(parse([["habit_month_goal", "85"]]).monthGoal).toBe(80);
    expect(parse([["habit_month_calendar", "gregorian"]]).monthCalendar).toBe("gregorian");
    expect(parse([["habit_month_calendar", "julian"]]).monthCalendar).toBeNull();
    expect(parse([["habit_elsewhere", "2026-11-20"]]).elsewhere).toBe("2026-11-20");
    expect(parse([["habit_elsewhere", "true"]]).elsewhere).toBeNull();
    expect(parse([["habit_earnback_declined", "2026-11-11"]]).earnBackDeclined).toBe("2026-11-11");
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: "2026-11-20", previous: { pages: 1, minutes: 5 } };
    expect(parse([["habit_lighter", JSON.stringify(lighter)]]).lighter).toEqual(lighter);
    expect(parse([["habit_lighter", JSON.stringify({ ...lighter, until: "soon" })]]).lighter).toBeNull();
    expect(parse([["habit_client_min", "1.0.22"]]).clientMin).toBe("1.0.22");
    expect(parse([["habit_client_min", "new"]]).clientMin).toBeNull();
    expect(parse([["habit_reminder_device", "k-1f2e"]]).reminderDevice).toBe("k-1f2e");
    expect(parse([["hifz_plan", JSON.stringify({})]]).hasPlan).toBe(parseHifzPlan(JSON.stringify({})) !== null);
  });

  it("picks the month calendar by language unless chosen, and Gregorian without a Hijri calendar", () => {
    expect(effectiveMonthCalendar({ monthCalendar: null }, "ar", true)).toBe("hijri");
    expect(effectiveMonthCalendar({ monthCalendar: null }, "en", true)).toBe("gregorian");
    expect(effectiveMonthCalendar({ monthCalendar: "hijri" }, "en", true)).toBe("hijri");
    expect(effectiveMonthCalendar({ monthCalendar: "hijri" }, "ar", false)).toBe("gregorian");
  });

  it("shows web the settings older APKs ignore only once a 1.0.22 or later Android app ran (P-13)", () => {
    expect(accountHonorsEngagementSettings({ clientMin: null })).toBe(false);
    expect(accountHonorsEngagementSettings({ clientMin: "1.0.21" })).toBe(false);
    expect(accountHonorsEngagementSettings({ clientMin: "1.0.22" })).toBe(true);
    expect(accountHonorsEngagementSettings({ clientMin: "1.1.0" })).toBe(true);
    expect(compareAppVersions("1.0.9", "1.0.10")).toBe(-1);
    expect(compareAppVersions("1.0.22", "1.0.22")).toBe(0);
    expect(compareAppVersions("1.0", "1.0.22")).toBeNull();
  });

  it("names one key per celebration", () => {
    expect(celebratedKey("2026-11-01", 30)).toBe("habit_celebrated_2026-11-01_30");
    expect(celebratedKey("life", 100)).toBe("habit_celebrated_life_100");
    expect(isSyncableUserSetting(celebratedKey("life", 100))).toBe(true);
  });

  it("keeps the address form on this device only", () => {
    expect(isSyncableUserSetting(ENGAGEMENT_ADDRESS_KEY)).toBe(false);
    expect(parseAddressForm("f")).toBe("f");
    expect(parseAddressForm("x")).toBe("m");
    expect(parseAddressForm(undefined)).toBe("m");
    // Every new synced key carries the habit_ prefix, so it syncs with the account.
    for (const key of Object.values(HABIT_SETTING_KEYS)) {
      if (key.startsWith("habit_")) expect(isSyncableUserSetting(key)).toBe(true);
    }
  });
});

describe("off-app entry (D-16)", () => {
  function fakeTimers() {
    const timers = new Map<number, () => void>();
    let next = 0;
    let background: (() => void) | null = null;
    return {
      deps: {
        setTimer: (run: () => void) => {
          next += 1;
          timers.set(next, run);
          return next;
        },
        clearTimer: (timer: unknown) => {
          timers.delete(timer as number);
        },
        onBackground: (run: () => void) => {
          background = run;
          return () => {
            background = null;
          };
        },
      },
      fireAll: () => [...timers.values()].forEach((run) => run()),
      background: () => background?.(),
      pendingTimers: () => timers.size,
    };
  }
  const entry = (id: string, commit: () => Promise<void>) => ({ id, date: TODAY, target: "today" as const, commit });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("waits 8 seconds before it commits", () => {
    const timers: number[] = [];
    const queue = createOffAppQueue({ setTimer: (_run, ms) => timers.push(ms), clearTimer: () => undefined });
    queue.stage(entry("a", async () => undefined));
    expect(timers).toEqual([OFF_APP_UNDO_MS]);
    expect(OFF_APP_UNDO_MS).toBe(8_000);
  });

  it("undo before commit writes nothing; the timer and the background hook are released", async () => {
    const t = fakeTimers();
    const commit = jest.fn(async () => undefined);
    const queue = createOffAppQueue(t.deps);
    queue.stage(entry("a", commit));
    expect(queue.pending()?.id).toBe("a");
    expect(queue.undo("a")).toBe(true);
    expect(t.pendingTimers()).toBe(0);
    t.background();
    t.fireAll();
    await queue.flush();
    expect(commit).not.toHaveBeenCalled();
    expect(queue.pending()).toBeNull();
    expect(queue.undo("a")).toBe(false);
  });

  it("commits once on expiry, or at once when the app leaves the foreground", async () => {
    const t = fakeTimers();
    const commit = jest.fn(async () => undefined);
    const queue = createOffAppQueue(t.deps);
    queue.stage(entry("a", commit));
    t.fireAll();
    await tick();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(queue.undo("a")).toBe(false);

    const other = jest.fn(async () => undefined);
    queue.stage(entry("b", other));
    t.background();
    await tick();
    t.fireAll();
    await tick();
    expect(other).toHaveBeenCalledTimes(1);
  });

  it("staging a second entry commits the waiting one first", async () => {
    const t = fakeTimers();
    const first = jest.fn(async () => undefined);
    const queue = createOffAppQueue(t.deps);
    queue.stage(entry("a", first));
    queue.stage(entry("b", async () => undefined));
    await tick();
    expect(first).toHaveBeenCalledTimes(1);
    expect(queue.pending()?.id).toBe("b");
  });

  it("offers today while it is open and yesterday while it can be made up, never a staged date or without a plan", () => {
    const snapshot = (todayStatus: DayStatus | null, makeUpPending: boolean) => ({
      today: TODAY,
      streak: { todayStatus, makeUpPending } as Parameters<typeof offAppTargets>[0]["streak"],
    });
    expect(offAppTargets(snapshot(null, true), { hasPlan: true })).toEqual({ today: TODAY, yesterday: addDays(TODAY, -1) });
    expect(offAppTargets(snapshot("done", false), { hasPlan: true })).toEqual({ today: null, yesterday: null });
    expect(offAppTargets(snapshot("excused", false), { hasPlan: true }).today).toBe(TODAY);
    expect(offAppTargets(snapshot(null, false), { hasPlan: true, staged: TODAY }).today).toBeNull();
    expect(offAppTargets(snapshot(null, true), { hasPlan: false })).toEqual({ today: null, yesterday: null });
  });

  it("marks done and made-up rows with the prefix as off-app, and nothing else", () => {
    const base: HabitDayRow = {
      local_date: TODAY,
      status: "done",
      earned_status: "done",
      reason: null,
      excuse_updated_at: null,
      minimum_met: 1,
      full_met: 0,
      manzil_cycle_completed: 0,
      source_session_id: offAppSessionId("6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10"),
      credited_through: null,
      tz: "UTC",
      created_at: "2026-11-13T20:00:00.000Z",
      updated_at: "2026-11-13T20:00:00.000Z",
    };
    expect(toHabitDay(base)).toEqual({ localDate: TODAY, status: "done", fullMet: false, offApp: true });
    expect(toHabitDay({ ...base, status: "made_up", earned_status: "made_up" })?.offApp).toBe(true);
    expect(toHabitDay({ ...base, source_session_id: null })?.offApp).toBeUndefined();
    expect(toHabitDay({ ...base, source_session_id: "3b7e9c10-2d4f-4a8b-9c61-5e0f1a2b3c4d" })?.offApp).toBeUndefined();
    expect(toHabitDay({ ...base, status: "excused", reason: "other", excuse_updated_at: base.created_at })?.offApp).toBeUndefined();
    expect(isOffAppSessionId(base.source_session_id)).toBe(true);
    expect(isOffAppSessionId(null)).toBe(false);
  });

  it("a real session from another device wins the tie in either order; a session-less reconcile row loses it", () => {
    const at = "2026-11-13T20:00:00.000Z";
    const day = (source_session_id: string | null): HabitDayRow => ({
      local_date: TODAY,
      status: "done",
      earned_status: "done",
      reason: null,
      excuse_updated_at: null,
      minimum_met: 1,
      full_met: 0,
      manzil_cycle_completed: 0,
      source_session_id,
      credited_through: null,
      tz: "UTC",
      created_at: at,
      updated_at: at,
    });
    const offApp = day(offAppSessionId("ffffffff-ffff-4fff-8fff-ffffffffffff"));
    fc.assert(
      fc.property(fc.uuid(), (uuid) => {
        const real = day(uuid);
        expect(mergeHabitDays(offApp, real).source_session_id).toBe(uuid);
        expect(mergeHabitDays(real, offApp).source_session_id).toBe(uuid);
      }),
    );
    // The fallback id of a runtime without crypto.randomUUID also wins.
    expect(mergeHabitDays(offApp, day("session_m3x_ab12cd34")).source_session_id).toBe("session_m3x_ab12cd34");
    // Reconcile writes no session id: the off-app mark stays, so Progress checks the review log (6.2).
    expect(mergeHabitDays(day(null), offApp).source_session_id).toBe(offApp.source_session_id);
  });
});
