/**
 * Engagement spec v4, 2.6: one lifecycle state per local day. It changes what the planner sends,
 * how often and which lines are eligible, never the streak rules. Pure: the caller passes the
 * facts of the day (lib/engagement/facts.ts) and the settled days behind them.
 *
 * The overlays LS-E (the wird kept elsewhere) and LS-P (inside a pause) are reported beside the
 * state, because they stop reminders without changing where the user is in the lifecycle.
 */
import { addDays, civilFromDays, diffDays, parseDateDays, type LocalDate } from "@/lib/habit/dates";
import { toDayMap, type DayMap } from "@/lib/habit/streak";
import type { HabitDay } from "@/lib/habit/types";
import { gapOn, isKept, isWirdDay, lastWirdDay, lifetimeThrough, returnWeekDay, type EngagementFacts } from "@/lib/engagement/facts";

export type LifecycleState =
  | "LS-0"
  | "LS-1"
  | "LS-2"
  | "LS-3"
  | "LS-4"
  | "LS-5"
  | "LS-6"
  | "LS-7"
  | "LS-8"
  | "LS-9"
  | "LS-10";

export type Lifecycle = Readonly<{
  state: LifecycleState;
  /** LS-E: "I keep my wird elsewhere now". */
  elsewhere: boolean;
  /** LS-P: today is inside a pause. */
  paused: boolean;
}>;

/** LS-4 entry: 60 wird days ever and 20 of the last 28 counted days. */
const STEADY_LIFETIME = 60;
const STEADY_WINDOW = 28;
const STEADY_WIRD_DAYS = 20;
/** LS-3 entry: 8 wird days ever. L3+ lines (3.3) need this much history. */
const BUILDING_LIFETIME = 8;
/** LS-1 ends in LS-10 after 28 days without a first wird day. */
const START_QUIET_DAY = 28;
/** The longest look back for 28 counted days, so a long pause cannot make the walk unbounded. */
const STEADY_LOOK_BACK = 120;

export type LifecycleInput = Readonly<{
  facts: Pick<EngagementFacts, "today" | "lifetime" | "firstWeekDay" | "gap" | "returnWeekDay">;
  /** Settled days through the instant. */
  days: DayMap;
  /** A hifz plan is saved (2.6 LS-0 ends when onboarding saves it). */
  hasPlan: boolean;
  /** LS-1's first day (notif_start_since), for the 28-day stop. Left out, LS-1 never turns quiet. */
  startSince?: LocalDate | null;
  /** A rest weekday, which counts as neither a wird day nor a miss (2.6). */
  restDays?: (date: LocalDate) => boolean;
  elsewhere?: boolean;
  paused?: boolean;
}>;

/**
 * Wird days among the last 28 days before `date` that were not excused, paused or a rest day
 * (2.6: "rest and excused days count as neither"). Set-aside days are skipped, so the window
 * reaches back past them, at most STEADY_LOOK_BACK days.
 */
export function recentWirdDays(
  days: DayMap,
  date: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): number {
  let counted = 0;
  let wird = 0;
  for (let back = 1; back <= STEADY_LOOK_BACK && counted < STEADY_WINDOW; back += 1) {
    const day = addDays(date, -back);
    const status = days.get(day)?.status;
    const wirdDay = isWirdDay(days.get(day));
    if (!wirdDay && (status === "excused" || status === "paused" || restDays(day))) continue;
    counted += 1;
    if (wirdDay) wird += 1;
  }
  return wird;
}

/**
 * 2.6: the state for the day of `facts.today`. Gap tiers come first (a gap of 7 or more leaves the
 * first week and the return week), then a short lapse, the return week, the first week, and the
 * steady or building states.
 */
export function lifecycleOf(input: LifecycleInput): Lifecycle {
  const { facts } = input;
  const overlays = { elsewhere: input.elsewhere ?? false, paused: input.paused ?? false };
  return { state: stateOf(input, facts), ...overlays };
}

function stateOf(input: LifecycleInput, facts: LifecycleInput["facts"]): LifecycleState {
  if (facts.lifetime === 0) {
    if (!input.hasPlan) return "LS-0";
    const since = input.startSince ?? null;
    return since !== null && diffDays(since, facts.today) + 1 > START_QUIET_DAY ? "LS-10" : "LS-1";
  }
  const gap = facts.gap ?? 0;
  if (gap >= 120) return "LS-10";
  if (gap >= 30) return "LS-8";
  if (gap >= 14) return "LS-7";
  if (gap >= 7) return "LS-6";
  if (gap >= 2) return "LS-5";
  if (facts.returnWeekDay !== null && facts.returnWeekDay >= 1 && facts.returnWeekDay <= 7) return "LS-9";
  if (facts.firstWeekDay !== null) return "LS-2";
  if (facts.lifetime >= STEADY_LIFETIME && recentWirdDays(input.days, facts.today, input.restDays) >= STEADY_WIRD_DAYS)
    return "LS-4";
  // LS-3 needs 8 wird days. A user past the first week's 21 days with fewer is still building.
  return "LS-3";
}

/**
 * GR1-03: someone with wird days behind them is in a lapse (a gap of 2 or more, LS-5 to LS-8 and
 * LS-10) or the week after a return (LS-9). Home's buddy row, the buddy evening and the contingent
 * cheer, which set their days beside someone else's, wait until this ends; a wave still comes.
 */
function socialHoldOn(days: DayMap, today: LocalDate, restDays: (date: LocalDate) => boolean = () => false): boolean {
  if (lifetimeThrough(days, today) === 0) return false;
  if ((gapOn(days, today, restDays) ?? 0) >= 2) return true;
  return returnWeekDay(days, today, restDays) !== null;
}

/** What a link read needs from the receiver's days: the GR1-03 hold and the latest wird day. */
export function linkReadFacts(
  days: readonly HabitDay[],
  today: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): Readonly<{ hold: boolean; lastKept: LocalDate | null }> {
  const map = toDayMap(days);
  return { hold: socialHoldOn(map, today, restDays), lastKept: lastWirdDay(map, today) };
}

/** 3.10: the taper offer needs 60 days in LS-4 with 90 percent of them kept. */
const TAPER_DAYS = 60;
const TAPER_KEPT_SHARE = 0.9;

/**
 * 3.10: each of the last 60 days before `today` was in LS-4, and 90 percent of them were kept (wird,
 * grace, excused, paused or rest). LS-4 as stateOf decides it: no gap of 2 or more (LS-5 and on), not
 * in a return week (LS-9), 60 wird days ever and 20 of the 28 counted days before it.
 */
export function taperHolds(
  days: DayMap,
  today: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): boolean {
  const zToday = parseDateDays(today);
  const zStart = zToday - TAPER_DAYS;
  const startDate = civilFromDays(zStart);

  // Single O(N) pass: lifetime on startDate (monotonically non-decreasing across the 60 days)
  // and latest wird day strictly before startDate (for the initial open gap).
  let lifetimeAtStart = 0;
  let lastWirdBeforeStart: LocalDate | null = null;
  for (const day of days.values()) {
    if (!isWirdDay(day)) continue;
    if (day.localDate <= startDate) lifetimeAtStart += 1;
    if (day.localDate < startDate && (lastWirdBeforeStart === null || day.localDate > lastWirdBeforeStart)) {
      lastWirdBeforeStart = day.localDate;
    }
  }
  if (lifetimeAtStart < STEADY_LIFETIME) return false;

  // Measure the open gap right before startDate (capped at 7 since >=7 triggers a return day).
  let gap: number | null = null;
  if (lastWirdBeforeStart !== null) {
    gap = 0;
    const zLastWird = parseDateDays(lastWirdBeforeStart);
    for (let z = zLastWird + 1; z < zStart; z += 1) {
      const d = civilFromDays(z);
      const st = days.get(d)?.status;
      if (st === "excused" || st === "paused" || restDays(d)) continue;
      gap += 1;
      if (gap >= 7) break;
    }
  }

  // Walk the 60 days forward: verify gap < 2, no return day inside [startDate, today - 1],
  // and count kept days.
  let kept = 0;
  const minKept = Math.ceil(TAPER_DAYS * TAPER_KEPT_SHARE);
  for (let i = 0; i < TAPER_DAYS; i += 1) {
    const d = civilFromDays(zStart + i);
    const day = days.get(d);
    const rest = restDays(d);
    if (isWirdDay(day)) {
      if (gap !== null && gap + (rest ? 0 : 1) >= 7) return false;
      gap = 0;
    } else if (gap !== null) {
      const st = day?.status;
      if (st !== "excused" && st !== "paused" && !rest) {
        gap += 1;
        if (gap >= 2) return false;
      }
    }
    if (isKept(day) || rest) kept += 1;
  }
  if (kept < minKept) return false;

  // No day in [startDate, today - 1] had gap >= 2 or opened a new return week, so the only
  // remaining way any of the 60 days can be in a return week is if startDate itself is in one
  // (from a return day in [startDate - 6, startDate]). Check that once.
  if (returnWeekDay(days, startDate, restDays) !== null) return false;

  // Sliding window over [zToday - TAPER_DAYS - STEADY_LOOK_BACK, zToday - 2] to verify
  // recentWirdDays(days, d, restDays) >= STEADY_WIRD_DAYS for all 60 days in O(180) total.
  const zBase = zStart - STEADY_LOOK_BACK;
  const span = TAPER_DAYS - 1 + STEADY_LOOK_BACK;
  const counted = new Uint8Array(span);
  const wird = new Uint8Array(span);
  for (let i = 0; i < span; i += 1) {
    const d = civilFromDays(zBase + i);
    const day = days.get(d);
    const isW = isWirdDay(day);
    const st = day?.status;
    if (!isW && (st === "excused" || st === "paused" || restDays(d))) continue;
    counted[i] = 1;
    if (isW) wird[i] = 1;
  }

  // For each day index `end = STEADY_LOOK_BACK + k` (k = 0..59), recentWirdDays inspects
  // indices `[end - 1, end - 2, ..., end - STEADY_LOOK_BACK]` taking the first 28 counted days.
  // As `end` increases by 1, the left boundary `left` is monotonically non-decreasing.
  let left = STEADY_LOOK_BACK;
  let winCounted = 0;
  let winWird = 0;
  for (let k = 0; k < TAPER_DAYS; k += 1) {
    const end = STEADY_LOOK_BACK + k;
    const minLeft = k; // end - STEADY_LOOK_BACK
    if (k > 0) {
      // Include newly entering day `end - 1`
      winCounted += counted[end - 1];
      winWird += wird[end - 1];
    }
    // Expand `left` leftward if we have fewer than 28 counted days (only happens on k = 0)
    while (left > minLeft && winCounted < STEADY_WINDOW) {
      left -= 1;
      winCounted += counted[left];
      winWird += wird[left];
    }
    // Advance `left` rightward while dropping `left` still leaves >= 28 counted days,
    // or while `left` fell behind `minLeft` (beyond STEADY_LOOK_BACK).
    while (left < minLeft) {
      winCounted -= counted[left];
      winWird -= wird[left];
      left += 1;
    }
    while (left < end && (winCounted > STEADY_WINDOW || (winCounted === STEADY_WINDOW && counted[left] === 0))) {
      winCounted -= counted[left];
      winWird -= wird[left];
      left += 1;
    }
    if (winWird < STEADY_WIRD_DAYS) return false;
  }
  return true;
}

/** 3.3 `L3+`: enough history for lines about the record, 8 wird days or more (the LS-3 entry). */
export function hasBuildingHistory(lifetime: number): boolean {
  return lifetime >= BUILDING_LIFETIME;
}
