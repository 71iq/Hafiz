/**
 * Engagement spec v4, 2.6: one lifecycle state per local day. It changes what the planner sends,
 * how often and which lines are eligible, never the streak rules. Pure: the caller passes the
 * facts of the day (lib/engagement/facts.ts) and the settled days behind them.
 *
 * The overlays LS-E (the wird kept elsewhere) and LS-P (inside a pause) are reported beside the
 * state, because they stop reminders without changing where the user is in the lifecycle.
 */
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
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
export const STEADY_LIFETIME = 60;
export const STEADY_WINDOW = 28;
export const STEADY_WIRD_DAYS = 20;
/** LS-3 entry: 8 wird days ever. L3+ lines (3.3) need this much history. */
export const BUILDING_LIFETIME = 8;
/** LS-1 ends in LS-10 after 28 days without a first wird day. */
export const START_QUIET_DAY = 28;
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
export function socialHoldOn(days: DayMap, today: LocalDate, restDays: (date: LocalDate) => boolean = () => false): boolean {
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
export const TAPER_DAYS = 60;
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
  let kept = 0;
  for (let back = 1; back <= TAPER_DAYS; back += 1) {
    const day = addDays(today, -back);
    if ((gapOn(days, day, restDays) ?? 0) >= 2) return false;
    if (returnWeekDay(days, day, restDays) !== null) return false;
    if (lifetimeThrough(days, day) < STEADY_LIFETIME || recentWirdDays(days, day, restDays) < STEADY_WIRD_DAYS)
      return false;
    if (isKept(days.get(day)) || restDays(day)) kept += 1;
  }
  return kept >= Math.ceil(TAPER_DAYS * TAPER_KEPT_SHARE);
}

/** 3.3 `L3+`: enough history for lines about the record, 8 wird days or more (the LS-3 entry). */
export function hasBuildingHistory(lifetime: number): boolean {
  return lifetime >= BUILDING_LIFETIME;
}
