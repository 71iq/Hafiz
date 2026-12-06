import fc from "fast-check";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, datesBetween, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack } from "@/lib/habit/earn-back";
import { GraceCounter, GraceWalk, graceBalance } from "@/lib/habit/grace";
import { planOldRulesThrough, type HabitRules } from "@/lib/habit/rules-date";
import { planSettlement, settleGrace } from "@/lib/habit/settle";
import { computeStreak, lifetimeWirdDays, longestStreak, toDayMap } from "@/lib/habit/streak";
import { STATUS_PRECEDENCE, type DayStatus, type HabitDay } from "@/lib/habit/types";

/**
 * D-02, D-05, P-13: the rules date, the per-run grace replay and mixed client versions. The old
 * client is lib/habit with every run before the rules date; the first property pins that to the
 * deployed 1.0.21 code, kept below as the reference.
 */
const START: LocalDate = "2026-10-01";
const OLD: HabitRules = { from: "9999-12-31", oldRulesThrough: null };
const cutoff = (missed: LocalDate) => makeUpCutoffFor(missed);
const afternoon = (date: LocalDate) => atLocalTime(date, 15 * 60);
const evening = (date: LocalDate) => atLocalTime(date, 20 * 60);

function day(localDate: LocalDate, status: DayStatus, fullMet = false): HabitDay {
  return { localDate, status, fullMet };
}

/** The deployed 1.0.21 grace replay over stored days (lib/habit/grace.ts before D-05). */
function deployedBalance(days: readonly HabitDay[], before: LocalDate): number {
  const counter = new GraceCounter();
  for (const entry of [...days].sort((a, b) => (a.localDate < b.localDate ? -1 : 1))) {
    if (entry.localDate < before) counter.add(entry.status);
  }
  return counter.balance;
}

/** The deployed 1.0.21 settle pass (lib/habit/settle.ts before D-05), without a pause. */
function deployedSettle(
  input: readonly HabitDay[],
  today: LocalDate,
  now: Date,
): Array<{ localDate: LocalDate; status: DayStatus }> {
  const days = toDayMap(input);
  const writes: Array<{ localDate: LocalDate; status: DayStatus }> = [];
  const dates = [...days.keys()].sort();
  if (dates.length > 0) {
    const counter = new GraceCounter();
    for (let date = dates[0]!; date < today; date = addDays(date, 1)) {
      const entry = days.get(date);
      if (entry) {
        counter.add(entry.status);
        continue;
      }
      if (days.has(addDays(date, -1)) && now.getTime() >= cutoff(date).getTime() && counter.balance > 0) {
        writes.push({ localDate: date, status: "grace" });
        days.set(date, day(date, "grace"));
        counter.add("grace");
      }
    }
  }
  const earnBack = findEarnBack(days, today, {
    makeUpOpen: now.getTime() < cutoff(addDays(today, -1)).getTime(),
    rules: OLD,
  });
  if (earnBack?.succeeded)
    for (const date of earnBack.restoreDays) writes.push({ localDate: date, status: "earned_back" });
  return writes;
}

/** A history from START, as runs of statuses separated by gaps. */
const statusArb = fc.constantFrom<DayStatus>(
  "done",
  "done",
  "done",
  "made_up",
  "excused",
  "grace",
  "paused",
  "earned_back",
);
const historyArb = fc
  .array(
    fc.record({ gap: fc.integer({ min: 0, max: 3 }), statuses: fc.array(statusArb, { minLength: 1, maxLength: 20 }) }),
    {
      maxLength: 6,
    },
  )
  .map((segments) => {
    const days: HabitDay[] = [];
    let cursor = START;
    for (const { gap, statuses } of segments) {
      cursor = addDays(cursor, gap);
      for (const status of statuses) {
        days.push(day(cursor, status));
        cursor = addDays(cursor, 1);
      }
    }
    return days;
  });
const spanOf = (days: readonly HabitDay[]) =>
  days.length === 0 ? 0 : datesBetween(START, days.at(-1)!.localDate).length;

/** A rules date anywhere around the history, with an old-rule marker on any day or none. */
const rulesArb = (days: readonly HabitDay[]) =>
  fc
    .record({
      fromOffset: fc.integer({ min: -5, max: spanOf(days) + 5 }),
      markedOffset: fc.option(fc.integer({ min: -5, max: spanOf(days) + 5 }), { nil: null }),
    })
    .map(({ fromOffset, markedOffset }): HabitRules => ({
      from: addDays(START, fromOffset),
      oldRulesThrough: markedOffset === null ? null : addDays(START, markedOffset),
    }));

/** Applies settle writes; a write only covers a day nothing covered. */
function apply(days: Map<LocalDate, HabitDay>, writes: ReadonlyArray<{ localDate: LocalDate; status: DayStatus }>) {
  for (const write of writes)
    if (!days.has(write.localDate)) days.set(write.localDate, day(write.localDate, write.status));
}

function settleAt(days: Map<LocalDate, HabitDay>, date: LocalDate, now: Date, rules: HabitRules) {
  apply(
    days,
    planSettlement({ days: [...days.values()], today: date, now, makeUpCutoffFor: cutoff, pause: null, rules }),
  );
}

/** A day recorded on a device: the higher status wins, as merge.ts keeps it. */
function record(days: Map<LocalDate, HabitDay>, date: LocalDate, status: DayStatus) {
  const existing = days.get(date);
  if (!existing || STATUS_PRECEDENCE[status] > STATUS_PRECEDENCE[existing.status]) days.set(date, day(date, status));
}

/** One day of the simulated user: recite, mark an excuse, or do nothing. */
type Event = "recite" | "miss" | "excuse";
const eventArb = fc.constantFrom<Event>("recite", "recite", "recite", "recite", "miss", "miss", "excuse");

function live(days: Map<LocalDate, HabitDay>, date: LocalDate, event: Event) {
  if (event === "recite") record(days, date, "done");
  if (event === "excuse") record(days, date, "excused");
}

describe("old-rule runs replay the deployed code exactly", () => {
  it("matches 1.0.21's grace balance and settle writes for runs before the rules date", () => {
    fc.assert(
      fc.property(
        historyArb,
        fc.integer({ min: 0, max: 130 }),
        fc.integer({ min: 0, max: 23 * 60 }),
        (days, todayOffset, minutes) => {
          const today = addDays(START, todayOffset);
          const now = atLocalTime(today, minutes);
          const past = days.filter((entry) => entry.localDate < today);
          expect(graceBalance(toDayMap(past), today, OLD)).toBe(deployedBalance(past, today));
          expect(planSettlement({ days: past, today, now, makeUpCutoffFor: cutoff, pause: null, rules: OLD })).toEqual(
            deployedSettle(past, today, now),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("grace.ts and settle.ts share one replay", () => {
  it("agrees on the balance after settling, spends only held grace, and settles once", () => {
    fc.assert(
      fc.property(
        historyArb.chain((days) =>
          fc.tuple(fc.constant(days), rulesArb(days), fc.integer({ min: 0, max: spanOf(days) + 4 })),
        ),
        ([stored, rules, todayOffset]) => {
          const today = addDays(START, todayOffset);
          const days = toDayMap(stored.filter((entry) => entry.localDate < today));
          const now = afternoon(today);
          const writes = planSettlement({
            days: [...days.values()],
            today,
            now,
            makeUpCutoffFor: cutoff,
            pause: null,
            rules,
          });
          const settled = new Map(days);
          apply(settled, writes);
          for (const write of writes.filter((entry) => entry.status === "grace")) {
            expect(settled.has(addDays(write.localDate, -1))).toBe(true);
            expect(graceBalance(settled, write.localDate, rules)).toBeGreaterThan(0);
          }
          // settle.ts's walk over the settled days holds what grace.ts's replay holds, and writes nothing.
          // (An earn-back that joins a new-rule comeback is walked with its restored days, so the
          // settled days, not the stored ones, are what both read.)
          const walkedDays = new Map(settled);
          const walked = settleGrace(walkedDays, today, new GraceWalk(rules), { now, makeUpCutoffFor: cutoff });
          expect(walkedDays.size).toBe(settled.size);
          expect(graceBalance(settled, today, rules)).toBe(walked.held);
          expect(
            planSettlement({ days: [...settled.values()], today, now, makeUpCutoffFor: cutoff, pause: null, rules }),
          ).toEqual([]);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("updating never lowers a streak (P-13)", () => {
  it("counts the run in progress at the update at least as the old client did, then and while it lasts", () => {
    fc.assert(
      fc.property(
        fc.array(eventArb, { minLength: 5, maxLength: 70 }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 60 }),
        (events, fromOffset, updateOffset) => {
          const from = addDays(START, fromOffset);
          const updateIndex = Math.min(updateOffset, events.length - 1);
          const update = addDays(START, updateIndex);
          // The old client runs every day until the update.
          const shared = new Map<LocalDate, HabitDay>();
          for (let index = 0; index < updateIndex; index += 1) {
            const date = addDays(START, index);
            settleAt(shared, date, afternoon(date), OLD);
            live(shared, date, events[index]!);
          }
          const oldDays = new Map(shared);
          settleAt(oldDays, update, afternoon(update), OLD);
          const oldView = computeStreak(oldDays, update, { makeUpOpen: false, rules: OLD });

          // The new client's first start on that device marks what the old client counted.
          const base: HabitRules = { from, oldRulesThrough: null };
          const marked = planOldRulesThrough({ dates: shared.keys(), today: update, rules: base });
          const rules = marked ? { ...base, oldRulesThrough: marked } : base;
          const newDays = new Map(shared);
          settleAt(newDays, update, afternoon(update), rules);
          expect(computeStreak(newDays, update, { makeUpOpen: false, rules }).length).toBeGreaterThanOrEqual(
            oldView.length,
          );
          expect(longestStreak(newDays, update, rules)).toBeGreaterThanOrEqual(longestStreak(oldDays, update, OLD));

          // The same days afterwards, on each client: the run in progress never counts less.
          for (let index = updateIndex; index < events.length; index += 1) {
            const date = addDays(START, index);
            live(oldDays, date, events[index]!);
            live(newDays, date, events[index]!);
            const next = addDays(date, 1);
            settleAt(oldDays, next, afternoon(next), OLD);
            settleAt(newDays, next, afternoon(next), rules);
            const before = computeStreak(oldDays, next, { makeUpOpen: false, rules: OLD });
            const after = computeStreak(newDays, next, { makeUpOpen: false, rules });
            if (before.startDay !== null && before.startDay === oldView.startDay) {
              expect(after.startDay).toBe(before.startDay);
              expect(after.length).toBeGreaterThanOrEqual(before.length);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("mixed versions on one history (D-05)", () => {
  const stepArb = fc.record({
    event: eventArb,
    /** The settles after the make-up cutoff, in order: false the 1.0.21 client, true the v4 client. */
    settles: fc.array(fc.boolean(), { maxLength: 3 }),
  });

  type Step = { event: Event; settles: boolean[] };
  const mixedProperty = () =>
    fc.property(fc.array(stepArb, { minLength: 5, maxLength: 60 }), fc.integer({ min: 0, max: 30 }), checkMixed);

  function checkMixed(steps: readonly Step[], fromOffset: number) {
    const from = addDays(START, fromOffset);
    const shared = new Map<LocalDate, HabitDay>();
    // The v4 device never ran an older client, so it marks nothing; 1.0.21 runs on another device.
    const v4Rules = (): HabitRules => ({ from, oldRulesThrough: null });
    const graceClaims: LocalDate[] = [];
    const noGraceClaims: LocalDate[] = [];
    let lifetime = 0;
    steps.forEach((step, index) => {
      const date = addDays(START, index);
      for (const v4 of step.settles) settleAt(shared, date, afternoon(date), v4 ? v4Rules() : OLD);
      live(shared, date, step.event);

      // In the evening the v4 client opens: its settle pass writes its rows, as the app does on
      // open, and it shows what they leave. (A view that never wrote let an earn-back window
      // pass unrecorded, which no real open does.)
      const rules = v4Rules();
      settleAt(shared, date, evening(date), rules);
      const v4View = shared;
      const v4Held = graceBalance(v4View, addDays(date, 1), rules);
      const run = computeStreak(v4View, date, { makeUpOpen: false, rules });
      // The deployed balance on the same days, as 1.0.21 reads them after a sync.
      if (run.startDay !== null && run.startDay >= from) {
        expect(v4Held).toBeGreaterThanOrEqual(graceBalance(v4View, addDays(date, 1), OLD));
      }
      // Today is open and the run is alive: v4 says a grace day covers it, or that none does.
      if (!v4View.has(date) && run.startDay !== null) (v4Held > 0 ? graceClaims : noGraceClaims).push(date);

      const count = lifetimeWirdDays(shared, date);
      expect(count).toBeGreaterThanOrEqual(lifetime);
      lifetime = count;
    });
    // The v4 client opens once more after the last cutoff.
    const end = addDays(START, steps.length + 1);
    settleAt(shared, end, afternoon(end), v4Rules());
    for (const claim of graceClaims) expect(shared.has(claim)).toBe(true);
    // A day v4 said no grace day would cover is never covered by one an older client spent.
    for (const claim of noGraceClaims) expect(shared.get(claim)?.status).not.toBe("grace");
  }

  it("backs every grace claim with a grace row, never says no grace where 1.0.21 spends one, and never lowers lifetime", () => {
    fc.assert(mixedProperty(), { numRuns: 300 });
  });

  // WP-11 found this seed: a 1.0.21 settle wrote an earn-back by its own length rule, which joined the
  // comeback days (a new-rule run with its first-day grant) to a run with no grace left, after v4 had
  // said a grace day covered the next miss. Kept pinned so it runs every time, not one run in many.
  it("keeps the grace v4 named when 1.0.21 later earns the run back (seed -1185223863)", () => {
    fc.assert(mixedProperty(), { numRuns: 300, seed: -1185223863 });
    const recite = (count: number): Step[] => Array.from({ length: count }, () => ({ event: "recite", settles: [] }));
    const one = (event: Event, settles: boolean[] = []): Step[] => [{ event, settles }];
    checkMixed(
      [
        ...recite(4),
        ...one("excuse"),
        ...one("miss"),
        ...one("excuse"),
        ...one("miss"),
        ...recite(3),
        ...one("miss"),
        ...one("recite", [false]),
      ],
      0,
    );
  });
});
