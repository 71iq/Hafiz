import { addDays, diffDays, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { DEFAULT_HABIT_RULES, rulesOfRun, type HabitRules } from "@/lib/habit/rules-date";
import { countsTowardLength, RECITED_STATUSES, type DayStatus, type HabitDay } from "@/lib/habit/types";

export type DayMap = ReadonlyMap<LocalDate, HabitDay>;

export function toDayMap(days: readonly HabitDay[]): Map<LocalDate, HabitDay> {
  return new Map(days.map((day) => [day.localDate, day]));
}

export type StreakView = Readonly<{
  /** Days that count toward the streak, through today or the open day before it. */
  length: number;
  /** First day of the current run, or null when there is no streak. */
  startDay: LocalDate | null;
  /** Latest covered day of the current run. */
  lastCoveredDay: LocalDate | null;
  todayStatus: DayStatus | null;
  /** Today is a wird day earned by recitation (STR-04). */
  doneToday: boolean;
  /** The streak is alive but today has no wird yet (STR-03). */
  atRisk: boolean;
  /** Yesterday is missed but can still be made up before Dhuhr today (STR-07). */
  makeUpPending: boolean;
}>;

/**
 * STR-07: a missed day can be made up while it has no status, or only a grace day: another device
 * whose cutoff came earlier (12:30 without prayer times, or an earlier Dhuhr) may settle grace while
 * this device's window is still open. Making it up raises grace to made up and gives the grace day
 * back. An excuse, a pause or recitation already cover the day.
 */
export function canStillMakeUp(status: DayStatus | string | null): boolean {
  return status === null || status === "grace";
}

/**
 * STR-03: a streak stays alive while the last covered day is today or yesterday, and shows its full
 * length during the at-risk day. When yesterday was missed but its make-up window is still open,
 * the streak is pending instead of broken.
 *
 * D-02: the run's first day decides how it counts. A run that started before the rules date, or on
 * or before a day an older client counted (`rules.oldRulesThrough`), keeps the deployed weights;
 * any other run counts wird days only.
 */
export function computeStreak(
  days: DayMap,
  today: LocalDate,
  options: { makeUpOpen: boolean; rules?: HabitRules },
): StreakView {
  const todayStatus = days.get(today)?.status ?? null;
  const yesterday = addDays(today, -1);
  const yesterdayStatus = days.get(yesterday)?.status ?? null;
  // Yesterday's gap stays open until its cutoff, whatever today holds: an excused or paused today
  // must not hide it (STR-07).
  const makeUpPending = canStillMakeUp(yesterdayStatus) && options.makeUpOpen && days.has(addDays(today, -2));
  const statuses: DayStatus[] = [];
  let startDay: LocalDate | null = null;
  let lastCoveredDay: LocalDate | null = null;
  const collectRunFrom = (from: LocalDate) => {
    let cursor = from;
    while (days.has(cursor)) {
      statuses.push(days.get(cursor)!.status);
      lastCoveredDay ??= cursor;
      startDay = cursor;
      cursor = addDays(cursor, -1);
    }
  };
  if (todayStatus) collectRunFrom(today);
  if (makeUpPending && yesterdayStatus === null) collectRunFrom(addDays(today, -2));
  else if (!todayStatus) collectRunFrom(yesterday);
  if (startDay === null) {
    return { length: 0, startDay: null, lastCoveredDay: null, todayStatus, doneToday: false, atRisk: false, makeUpPending: false };
  }
  const runRules = rulesOfRun(startDay, options.rules);
  return {
    length: statuses.filter((status) => countsTowardLength(status, runRules)).length,
    startDay,
    lastCoveredDay,
    todayStatus,
    doneToday: todayStatus === "done",
    atRisk: todayStatus === null,
    makeUpPending,
  };
}

/** First day of the run of consecutive covered days that ends on `lastDay`, or null when it is not covered. */
export function runStartOn(days: DayMap, lastDay: LocalDate): LocalDate | null {
  let start: LocalDate | null = null;
  for (let cursor = lastDay; days.has(cursor); cursor = addDays(cursor, -1)) start = cursor;
  return start;
}

/** Length of the run that ends on `lastDay`, counted the way the streak counts. */
export function runLengthEndingOn(days: DayMap, lastDay: LocalDate, rules: HabitRules = DEFAULT_HABIT_RULES): number {
  const start = runStartOn(days, lastDay);
  if (start === null) return 0;
  const runRules = rulesOfRun(start, rules);
  let length = 0;
  for (let cursor = lastDay; cursor >= start; cursor = addDays(cursor, -1)) {
    if (countsTowardLength(days.get(cursor)!.status, runRules)) length += 1;
  }
  return length;
}

/** The longest run in the history, through `today`. Future excused days are ignored. */
export function longestStreak(days: DayMap, today: LocalDate, rules: HabitRules = DEFAULT_HABIT_RULES): number {
  const dates = [...days.keys()].filter((date) => date <= today).sort();
  let longest = 0;
  let run = 0;
  let previous: LocalDate | null = null;
  let runRules = rulesOfRun(dates[0] ?? today, rules);
  for (const date of dates) {
    if (previous === null || diffDays(previous, date) !== 1) {
      run = 0;
      runRules = rulesOfRun(date, rules);
    }
    if (countsTowardLength(days.get(date)!.status, runRules)) run += 1;
    longest = Math.max(longest, run);
    previous = date;
  }
  return longest;
}

/** First days of every run of consecutive covered days through `through`, in date order. */
export function runStartsThrough(days: DayMap, through: LocalDate): LocalDate[] {
  const dates = [...days.keys()].filter((date) => date <= through).sort();
  return dates.filter((date, index) => index === 0 || diffDays(dates[index - 1]!, date) !== 1);
}

/** 2.4 lifetime: wird days (done or made up) through `through`. Statuses only rise, so it never falls. */
export function lifetimeWirdDays(days: DayMap, through: LocalDate): number {
  let count = 0;
  for (const day of days.values()) if (day.localDate <= through && RECITED_STATUSES.has(day.status)) count += 1;
  return count;
}

/** The latest covered day strictly before `before`, or null. */
export function lastCoveredBefore(days: DayMap, before: LocalDate): LocalDate | null {
  let latest: LocalDate | null = null;
  for (const date of days.keys()) {
    if (date < before && (latest === null || date > latest)) latest = date;
  }
  return latest;
}

/** Recited days (done or made up), used by grace awards and earn-back progress. */
export function isRecited(day: HabitDay | undefined): boolean {
  return day !== undefined && RECITED_STATUSES.has(day.status);
}

const STEADY_STATUSES: ReadonlySet<DayStatus> = new Set<DayStatus>(["done", "made_up", "excused"]);

/**
 * STR-27: a steady week has all 7 days earned by recitation or excused. Grace and paused days do not
 * count. Only weeks that have ended, or end today with today recited, are counted.
 */
export function countSteadyWeeks(days: DayMap, today: LocalDate, weekStart: number): number {
  let earliest: LocalDate | null = null;
  for (const date of days.keys()) if (earliest === null || date < earliest) earliest = date;
  if (earliest === null) return 0;
  let count = 0;
  for (let weekFirst = startOfWeek(earliest, weekStart); weekFirst <= today; weekFirst = addDays(weekFirst, 7)) {
    const weekLast = addDays(weekFirst, 6);
    if (weekLast > today) break;
    let steady = true;
    for (let offset = 0; offset < 7 && steady; offset += 1) {
      const status = days.get(addDays(weekFirst, offset))?.status;
      steady = status !== undefined && STEADY_STATUSES.has(status);
    }
    if (steady) count += 1;
  }
  return count;
}
