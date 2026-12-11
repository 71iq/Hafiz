import { addDays, civilFromDays, datesBetween, parseDateDays, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack } from "@/lib/habit/earn-back";
import { GraceWalk } from "@/lib/habit/grace";
import { isRestDay, type RestWeekdays } from "@/lib/habit/rest-days";
import { DEFAULT_HABIT_RULES, rulesOfRun, type HabitRules } from "@/lib/habit/rules-date";
import { toDayMap } from "@/lib/habit/streak";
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
  /** D-28: the weekly rest days in force on each date. */
  rest?: RestWeekdays | null;
  /** 6.2: the earn-back window the user declined, which is ended. */
  earnBackDeclined?: LocalDate | null;
}>;

/** Whether yesterday can still be made up right now (STR-07). */
export function isMakeUpOpen(input: Pick<SettlementInput, "today" | "now" | "makeUpCutoffFor">): boolean {
  return input.now.getTime() < input.makeUpCutoffFor(addDays(input.today, -1)).getTime();
}

/**
 * Walks days before `before` from the walk's position, recording a grace day for each missed day
 * whose make-up window has closed by `now` while the replay holds grace (STR-14, STR-15). Only a
 * day right after a covered day can take grace. `days` gains the grace days.
 *
 * With `rest`, a rest weekday (D-28) that follows a covered day is recorded as a paused day first,
 * and `before` itself too, so a rest day keeps a run going. A rest day after a missed day has no
 * run to keep and gets no row, so a lapse stays a lapse for every client.
 */
export function settleGrace(
  days: Map<LocalDate, HabitDay>,
  before: LocalDate,
  walk: GraceWalk,
  options: Readonly<{
    now: Date;
    makeUpCutoffFor: (missedDay: LocalDate) => Date;
    onGrace?: (date: LocalDate) => void;
    rest?: RestWeekdays | null;
    onRest?: (date: LocalDate) => void;
  }>,
): GraceWalk {
  const rest = options.rest ?? null;
  const restRow = (date: LocalDate): boolean => {
    if (!rest || days.has(date) || !walk.alive || !isRestDay(rest, date)) return false;
    days.set(date, { localDate: date, status: "paused", fullMet: false });
    options.onRest?.(date);
    return true;
  };
  let first: LocalDate | null = walk.last === null ? null : addDays(walk.last, 1);
  if (first === null) {
    for (const date of days.keys()) if (date < before && (first === null || date < first)) first = date;
  }
  if (first === null) return walk;
  for (let z = parseDateDays(first), end = parseDateDays(before); z < end; z += 1) {
    const date = civilFromDays(z);
    restRow(date);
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
  // Today's rest day, when yesterday kept the run. It is not fed to the walk, which stops before today.
  if (walk.last === addDays(before, -1)) restRow(before);
  return walk;
}

/**
 * The idempotent "settle days" pass, run on app open, on Home focus and after sync, never as a
 * background job. It records what the rules already decided:
 * 1. Rest days (D-28): paused rows with no reason for each rest weekday in force on its date, through
 *    today, while the day before is kept. A weekday added today applies from tomorrow, so it never
 *    covers last week's miss.
 * 2. Paused days inside the user's pause, through today (STR-13).
 * 3. Grace days for missed days whose make-up window has closed, while grace is held (STR-14, STR-15),
 *    replayed over the whole history with the per-run rule (D-05), so an earlier unsettled gap is not
 *    skipped. A rest day is settled before grace on the same walk, so grace never covers a rest day.
 * 4. Earned-back days once an earn-back succeeded (STR-17), unless the user declined its window.
 * Days already covered are never touched, so running it twice writes nothing the second time.
 */
export function planSettlement(input: SettlementInput): SettlementWrite[] {
  const { today, pause } = input;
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
  const walkWrites = settleWalk(days, input, rules);

  const earnBack = findEarnBack(days, today, {
    makeUpOpen: isMakeUpOpen(input),
    rules,
    declined: input.earnBackDeclined,
  });
  if (earnBack?.succeeded && comebackIsNewRun(days, earnBack.lastDay, today, rules)) {
    // D-05: the restored days join the broken run to the comeback days, which this walk took for a
    // new-rule run with its own first-day grant. Undo this walk's additions and walk again with
    // restored days in place, so no grace day rests on a grant the joined run does not have.
    for (const w of walkWrites) days.delete(w.localDate);
    for (const date of earnBack.restoreDays) {
      days.set(date, { localDate: date, status: "earned_back", fullMet: false });
    }
    writes.push(...settleWalk(days, input, rules));
    for (const date of earnBack.restoreDays) writes.push({ localDate: date, status: "earned_back" });
    return writes;
  }
  writes.push(...walkWrites);
  if (earnBack?.succeeded) {
    for (const date of earnBack.restoreDays) record(date, "earned_back");
  }

  return writes;
}

/** Rest and grace days from one walk over the whole history (steps 1 and 3); `days` gains them. */
function settleWalk(days: Map<LocalDate, HabitDay>, input: SettlementInput, rules: HabitRules): SettlementWrite[] {
  const writes: SettlementWrite[] = [];
  settleGrace(days, input.today, new GraceWalk(rules), {
    now: input.now,
    makeUpCutoffFor: input.makeUpCutoffFor,
    onGrace: (date) => writes.push({ localDate: date, status: "grace" }),
    rest: input.rest,
    onRest: (date) => writes.push({ localDate: date, status: "paused" }),
  });
  return writes;
}

/** Whether the first covered day after a broken run's last day started a new-rule run (D-02). */
export function comebackIsNewRun(
  days: ReadonlyMap<LocalDate, HabitDay>,
  lastDay: LocalDate,
  today: LocalDate,
  rules: HabitRules,
): boolean {
  for (let date = addDays(lastDay, 2); date <= today; date = addDays(date, 1)) {
    if (days.has(date)) return rulesOfRun(date, rules) === "new";
  }
  return false;
}
