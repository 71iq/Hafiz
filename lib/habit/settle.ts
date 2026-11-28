import { addDays, datesBetween, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack } from "@/lib/habit/earn-back";
import { GraceWalk } from "@/lib/habit/grace";
import { DEFAULT_HABIT_RULES, keptRunMarks, rulesOfRun, type HabitRules } from "@/lib/habit/rules-date";
import { runStartsThrough, toDayMap } from "@/lib/habit/streak";
import type { DayStatus, HabitDay, HabitPause } from "@/lib/habit/types";

export type SettlementWrite = Readonly<{ localDate: LocalDate; status: Extract<DayStatus, "grace" | "paused" | "earned_back"> }>;

export type SettlementInput = Readonly<{
  days: readonly HabitDay[];
  today: LocalDate;
  now: Date;
  /** End of the make-up window for a missed day: Dhuhr of the following day, or 12:30. */
  makeUpCutoffFor: (missedDay: LocalDate) => Date;
  pause: HabitPause | null;
  rules?: HabitRules;
}>;

/** Whether yesterday can still be made up right now (STR-07). */
export function isMakeUpOpen(input: Pick<SettlementInput, "today" | "now" | "makeUpCutoffFor">): boolean {
  return input.now.getTime() < input.makeUpCutoffFor(addDays(input.today, -1)).getTime();
}

/**
 * Walks days before `before` from the walk's position, recording a grace day for each missed day
 * whose make-up window has closed by `now` while the replay holds grace (STR-14, STR-15). Only a
 * day right after a covered day can take grace. `days` gains the grace days.
 */
export function settleGrace(
  days: Map<LocalDate, HabitDay>,
  before: LocalDate,
  walk: GraceWalk,
  options: Readonly<{ now: Date; makeUpCutoffFor: (missedDay: LocalDate) => Date; onGrace?: (date: LocalDate) => void }>,
): GraceWalk {
  let first: LocalDate | null = walk.last === null ? null : addDays(walk.last, 1);
  if (first === null) {
    for (const date of days.keys()) if (date < before && (first === null || date < first)) first = date;
  }
  if (first === null) return walk;
  for (let date = first; date < before; date = addDays(date, 1)) {
    const day = days.get(date);
    if (day) {
      walk.covered(date, day.status);
      continue;
    }
    if (walk.canCoverNext && options.now.getTime() >= options.makeUpCutoffFor(date).getTime()) {
      days.set(date, { localDate: date, status: "grace", fullMet: false });
      options.onGrace?.(date);
      walk.covered(date, "grace");
    } else {
      walk.uncovered(date);
    }
  }
  return walk;
}

/**
 * The idempotent "settle days" pass, run on app open, on Home focus and after sync, never as a
 * background job. It records what the rules already decided:
 * 1. Paused days inside the user's pause, through today (STR-13).
 * 2. Grace days for missed days whose make-up window has closed, while grace is held (STR-14, STR-15),
 *    replayed over the whole history with the per-run rule (D-05), so an earlier unsettled gap is not
 *    skipped.
 * 3. Earned-back days once an earn-back succeeded (STR-17).
 * Days already covered are never touched, so running it twice writes nothing the second time.
 */
export function planSettlement(input: SettlementInput): SettlementWrite[] {
  const { today, now, makeUpCutoffFor, pause } = input;
  const rules = input.rules ?? DEFAULT_HABIT_RULES;
  const days = toDayMap(input.days);
  const writes: SettlementWrite[] = [];
  const record = (localDate: LocalDate, status: SettlementWrite["status"]) => {
    writes.push({ localDate, status });
    days.set(localDate, { localDate, status, fullMet: false });
  };

  if (pause && pause.start <= today && pause.start <= pause.end) {
    const through = pause.end < today ? pause.end : today;
    for (const date of datesBetween(pause.start, through)) {
      if (!days.has(date)) record(date, "paused");
    }
  }

  // The gap that was never settled (the app stayed closed, or the next day's wird came from another
  // device) still gets the grace the rules gave it.
  settleGrace(days, today, new GraceWalk(rules), {
    now,
    makeUpCutoffFor,
    onGrace: (date) => writes.push({ localDate: date, status: "grace" }),
  });

  const earnBack = findEarnBack(days, today, { makeUpOpen: isMakeUpOpen(input), rules });
  if (earnBack?.succeeded) {
    for (const date of earnBack.restoreDays) record(date, "earned_back");
  }

  return writes;
}

/**
 * D-02, P-13: the old-rule run marker after this client's first settle on a device that ran an
 * older client before, or null when nothing changes. That client counted every run since the rules
 * date by the deployed weights, so each is marked and keeps that count until it ends.
 *
 * 1.0.21 and older write no heartbeat, so a run another device's older client counts cannot be
 * seen here; that device marks it when it updates, and the marker reaches this one by sync.
 */
export function planOldRulesRuns(
  input: Readonly<{ days: readonly HabitDay[]; today: LocalDate; rules: HabitRules; upgraded: boolean }>,
): LocalDate[] | null {
  const { today, rules } = input;
  if (!input.upgraded) return null;
  const marked = new Set(rules.oldRulesRuns);
  for (const start of runStartsThrough(toDayMap(input.days), today)) {
    if (rulesOfRun(start, rules) === "new") marked.add(start);
  }
  const kept = keptRunMarks(marked);
  return kept.join() === keptRunMarks(rules.oldRulesRuns).join() ? null : kept;
}
