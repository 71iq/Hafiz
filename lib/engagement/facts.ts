/**
 * Engagement spec v4, 2.4: facts derived from local data. Pure functions over the settled habit
 * days and the HabitSnapshot built from them (lib/habit/snapshot.ts, or the projection in
 * lib/notifications/habit-projection.ts for a later instant). Nothing here reads a database, a
 * clock or the network.
 *
 * Facts that need inputs no client has yet are taken as inputs instead: the month goal (WP-19),
 * a buddy's day (WP-21), heartbeats (WP-14), rest weekdays (WP-03) and the season (WP-12).
 */
import { addDays, diffDays, parseDateDays, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { graceState, walkGrace, type GraceDayOverride } from "@/lib/habit/grace";
import { nextStreakMilestone } from "@/lib/habit/milestones";
import type { WirdMinimum } from "@/lib/habit/minimum";
import type { HabitRules } from "@/lib/habit/rules-date";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import { sortedDatesThrough, toDayMap, type DayMap } from "@/lib/habit/streak";
import { countsTowardLength } from "@/lib/habit/types";
import { rulesOfRun } from "@/lib/habit/rules-date";
import { RECITED_STATUSES, type DayStatus, type HabitDay } from "@/lib/habit/types";
import type { EngagementProfile } from "@/lib/engagement/clock";

/** wirdDay: done or made up, off-app days included. */
export function isWirdDay(day: Pick<HabitDay, "status"> | undefined | null): boolean {
  return day !== undefined && day !== null && RECITED_STATUSES.has(day.status);
}

/** fullDay: a wird day with the full wird. */
export function isFullDay(day: HabitDay | undefined | null): boolean {
  return isWirdDay(day) && day!.fullMet;
}

const KEPT: ReadonlySet<DayStatus> = new Set<DayStatus>([
  "done",
  "made_up",
  "grace",
  "excused",
  "paused",
  "earned_back",
]);

/** kept: a wird day, or grace, excused, paused (rest days included) or earned back. */
export function isKept(day: Pick<HabitDay, "status"> | undefined | null): boolean {
  return day !== undefined && day !== null && KEPT.has(day.status);
}

/** Days that do not open or widen a gap: excused and paused (rest days are paused rows, D-28). */
const SET_ASIDE: ReadonlySet<DayStatus> = new Set<DayStatus>(["excused", "paused"]);

/** lifetime: wird days through `through`. Statuses only rise, so it never decreases. */
export function lifetimeThrough(days: DayMap, through: LocalDate): number {
  let count = 0;
  for (const day of days.values()) if (day.localDate <= through && isWirdDay(day)) count += 1;
  return count;
}

const LIFETIME_TIERS = [10, 40, 100, 200, 365, 500, 700, 1000] as const;
const LIFETIME_TIER_STEP = 500;

/** lifetimeTier (D-35): 0 to 8 at 10, 40, 100, 200, 365, 500, 700 and 1000, then one more every 500. */
export function lifetimeTier(lifetime: number): number {
  let fixed = 0;
  for (let i = 0; i < LIFETIME_TIERS.length; i += 1) {
    if (lifetime >= LIFETIME_TIERS[i]) fixed += 1;
    else break;
  }
  const last = LIFETIME_TIERS[LIFETIME_TIERS.length - 1];
  return lifetime < last + LIFETIME_TIER_STEP ? fixed : fixed + Math.floor((lifetime - last) / LIFETIME_TIER_STEP);
}

/** 2.4 graceEarned: the wird recited on `date` brought a new grace day. */
export function graceEarnedOn(days: readonly HabitDay[], date: LocalDate, rules: HabitRules): boolean {
  const map: DayMap = toDayMap(days);
  return graceState(map, addDays(date, 1), rules).held > graceState(map, date, rules).held;
}

/** The wird days a lifetime tier starts at: 10 for tier 1, 1,000 for tier 8, then every 500 more. */
export function lifetimeTierStart(tier: number): number {
  if (tier <= 0) return 0;
  if (tier <= LIFETIME_TIERS.length) return LIFETIME_TIERS[tier - 1];
  return LIFETIME_TIERS[LIFETIME_TIERS.length - 1] + (tier - LIFETIME_TIERS.length) * LIFETIME_TIER_STEP;
}

const LIFETIME_MILESTONES = [10, 40, 100, 200, 300, 365, 500, 700, 1000] as const;

/** lifetimeMilestone: 10, 40, 100, 200, 300, 365, 500, 700, 1000, then every 500. */
export function isLifetimeMilestone(lifetime: number): boolean {
  if ((LIFETIME_MILESTONES as readonly number[]).includes(lifetime)) return true;
  return lifetime > 1000 && lifetime % 500 === 0;
}

export function nextLifetimeMilestone(lifetime: number): number {
  const fixed = LIFETIME_MILESTONES.find((milestone) => milestone > lifetime);
  return fixed ?? (Math.floor(lifetime / 500) + 1) * 500;
}

const FULL_DAY_MILESTONES = [10, 30, 100, 200, 365] as const;

/** fullDaysMilestone (hafiz): 10, 30, 100, 200, 365, then every 365. */
export function isFullDaysMilestone(fullDays: number): boolean {
  if ((FULL_DAY_MILESTONES as readonly number[]).includes(fullDays)) return true;
  return fullDays > 365 && fullDays % 365 === 0;
}

/**
 * fullWeeks: local weeks, from the week start, that have ended (or end today), in which every day
 * was kept and every day that was not excused or paused was a wird day, with at least one wird day.
 */
export function countFullWeeks(days: DayMap, today: LocalDate, weekStart: number): number {
  let earliest: LocalDate | null = null;
  for (const date of days.keys()) if (earliest === null || date < earliest) earliest = date;
  if (earliest === null) return 0;
  let count = 0;
  for (let first = startOfWeek(earliest, weekStart); first <= today; first = addDays(first, 7)) {
    if (addDays(first, 6) > today) break;
    if (isFullWeek(days, first)) count += 1;
  }
  return count;
}

/** The week starting on `first` is a full week (see countFullWeeks). */
export function isFullWeek(days: DayMap, first: LocalDate): boolean {
  let wird = 0;
  for (let offset = 0; offset < 7; offset += 1) {
    const day = days.get(addDays(first, offset));
    if (!day) return false;
    if (isWirdDay(day)) wird += 1;
    else if (!SET_ASIDE.has(day.status)) return false;
  }
  return wird > 0;
}

/** The latest wird day on or before `through`, or null. */
export function lastWirdDay(days: DayMap, through: LocalDate): LocalDate | null {
  let latest: LocalDate | null = null;
  for (const day of days.values()) {
    if (day.localDate <= through && isWirdDay(day) && (latest === null || day.localDate > latest))
      latest = day.localDate;
  }
  return latest;
}

/**
 * gap: days after the last wird day before `day`, through `day`, not counting excused or paused
 * days (rest days included). 1 on an ordinary open day after yesterday's wird; null with no wird day.
 */
export function gapBeforeKnownLast(
  days: DayMap,
  lastWird: LocalDate | null,
  day: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): number | null {
  if (lastWird === null) return null;
  let gap = 0;
  for (let date = addDays(lastWird, 1); date <= day; date = addDays(date, 1)) {
    const status = days.get(date)?.status;
    if ((status && SET_ASIDE.has(status)) || restDays(date)) continue;
    gap += 1;
  }
  return gap;
}

export function gapBefore(
  days: DayMap,
  day: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): number | null {
  return gapBeforeKnownLast(days, lastWirdDay(days, addDays(day, -1)), day, restDays);
}

/** gap as of today: 0 when today is a wird day. */
export function gapOn(days: DayMap, today: LocalDate, restDays?: (date: LocalDate) => boolean): number | null {
  if (isWirdDay(days.get(today))) return 0;
  return gapBefore(days, today, restDays);
}

/** 2.4 returnDay and returnWeekDay: a return is the first wird day after a gap of 7 or more. */
const RETURN_GAP = 7;
const RETURN_WEEK = 7;

/**
 * The latest return day on or before `today`, while no gap of 7+ has reopened since. One pass over
 * the dates from the first wird day: the gap before each wird day counts the days since the one
 * before it, skipping excused, paused and rest days, as gapBefore does.
 */
export function latestReturn(
  days: DayMap,
  today: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): LocalDate | null {
  return latestReturnIn(days, sortedDatesThrough(days, today), today, restDays);
}

/** latestReturn over `sorted`, the stored dates through `today` in order. */
function latestReturnIn(
  days: DayMap,
  sorted: readonly LocalDate[],
  today: LocalDate,
  restDays: (date: LocalDate) => boolean,
): LocalDate | null {
  let firstIdx = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    if (isWirdDay(days.get(sorted[i]))) {
      firstIdx = i;
      break;
    }
  }
  if (firstIdx < 0) return null;
  // Walk the covered dates in order; the uncovered dates between two of them are each a gap day
  // unless they fall on a rest weekday. Rest weekdays are checked only for those dates.
  let back: LocalDate | null = null;
  let gap = 0;
  let cursor = sorted[firstIdx];
  const countUncovered = (from: LocalDate, to: LocalDate) => {
    // Dates strictly between `from` and `to`, none of them stored.
    const between = parseDateDays(to) - parseDateDays(from) - 1;
    if (between <= 0) return 0;
    let count = 0;
    let date = addDays(from, 1);
    for (let index = 0; index < between; index += 1, date = addDays(date, 1)) if (!restDays(date)) count += 1;
    return count;
  };
  for (let i = firstIdx + 1; i < sorted.length; i += 1) {
    const date = sorted[i];
    if (date <= cursor) continue;
    gap += countUncovered(cursor, date);
    const day = days.get(date)!;
    if (isWirdDay(day)) {
      // gapBefore counts the wird day itself unless it falls on a rest weekday.
      if (gap + (restDays(date) ? 0 : 1) >= RETURN_GAP) back = date;
      gap = 0;
    } else if (!(SET_ASIDE.has(day.status) || restDays(date))) {
      gap += 1;
    }
    cursor = date;
  }
  gap += countUncovered(cursor, addDays(today, 1));
  // `gap` is now the open gap after the last wird day, through today.
  return back !== null && gap < RETURN_GAP ? back : null;
}

/** returnWeekDay: 1 on the return day, up to 7 for the days after it. */
export function returnWeekDay(days: DayMap, today: LocalDate, restDays?: (date: LocalDate) => boolean): number | null {
  return returnWeekDayOf(latestReturn(days, today, restDays), today);
}

function returnWeekDayOf(back: LocalDate | null, today: LocalDate): number | null {
  if (back === null) return null;
  const day = diffDays(back, today) + 1;
  return day >= 1 && day <= RETURN_WEEK ? day : null;
}

type SortedDateView = Readonly<{
  length: number;
  at: (index: number) => LocalDate;
}>;

function arrayDateView(arr: readonly LocalDate[]): SortedDateView {
  return { length: arr.length, at: (i) => arr[i] };
}

function concatDateView(head: readonly LocalDate[], tail: readonly LocalDate[]): SortedDateView {
  const headLen = head.length;
  return {
    length: headLen + tail.length,
    at: (i) => (i < headLen ? head[i] : tail[i - headLen]),
  };
}

/**
 * Fast backward check for `returnWeekDay`: only a return day `back` within `[today - 6, today]`
 * produces a non-null returnWeekDay (1..7), and only when no 7+ gap has reopened since.
 * Mathematically identical to `returnWeekDayOf(latestReturnIn(days, sorted, today, restDays), today)`.
 */
function returnWeekDayIn(
  days: DayMap,
  sorted: SortedDateView,
  today: LocalDate,
  restDays: (date: LocalDate) => boolean,
): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  const windowStart = addDays(today, -(RETURN_WEEK - 1));
  const countUncovered = (from: LocalDate, to: LocalDate): number => {
    const between = parseDateDays(to) - parseDateDays(from) - 1;
    if (between <= 0) return 0;
    let count = 0;
    let date = addDays(from, 1);
    for (let index = 0; index < between; index += 1, date = addDays(date, 1)) if (!restDays(date)) count += 1;
    return count;
  };
  // Find the last wird day on or before today; if none or outside window, check open gap / bail early.
  let idx = n - 1;
  while (idx >= 0 && !isWirdDay(days.get(sorted.at(idx)))) idx -= 1;
  if (idx < 0) return null;
  const lastWird = sorted.at(idx);
  if (lastWird < windowStart) return null;

  // Check if an open gap of >= RETURN_GAP has already reopened after `lastWird` through `today`.
  let openGap = 0;
  let prev = lastWird;
  for (let j = idx + 1; j < n; j += 1) {
    const d = sorted.at(j);
    openGap += countUncovered(prev, d);
    const st = days.get(d)!.status;
    if (!(SET_ASIDE.has(st) || restDays(d))) openGap += 1;
    prev = d;
  }
  openGap += countUncovered(prev, addDays(today, 1));
  if (openGap >= RETURN_GAP) return null;

  // Walk backward across wird days in [windowStart, today], measuring the gap before each one.
  while (idx >= 0 && sorted.at(idx) >= windowStart) {
    const candidate = sorted.at(idx);
    // Find the immediately preceding wird day before `candidate`.
    let prevWirdIdx = idx - 1;
    while (prevWirdIdx >= 0 && !isWirdDay(days.get(sorted.at(prevWirdIdx)))) prevWirdIdx -= 1;
    if (prevWirdIdx < 0) return null; // `candidate` is the very first wird day ever — cannot be a return.
    let gap = 0;
    let cursor = sorted.at(prevWirdIdx);
    for (let j = prevWirdIdx + 1; j < idx; j += 1) {
      const d = sorted.at(j);
      gap += countUncovered(cursor, d);
      const st = days.get(d)!.status;
      if (!(SET_ASIDE.has(st) || restDays(d))) gap += 1;
      cursor = d;
    }
    gap += countUncovered(cursor, candidate);
    if (gap + (restDays(candidate) ? 0 : 1) >= RETURN_GAP) {
      return diffDays(candidate, today) + 1;
    }
    idx = prevWirdIdx;
  }
  return null;
}

/** Fast gapOn using already-sorted dates through today. */
function gapOnSorted(
  days: DayMap,
  sorted: SortedDateView,
  today: LocalDate,
  restDays: (date: LocalDate) => boolean = () => false,
): number | null {
  if (isWirdDay(days.get(today))) return 0;
  const yesterday = addDays(today, -1);
  let last: LocalDate | null = null;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const d = sorted.at(i);
    if (d <= yesterday && isWirdDay(days.get(d))) {
      last = d;
      break;
    }
  }
  if (last === null) return null;
  let gap = 0;
  for (let date = addDays(last, 1); date <= today; date = addDays(date, 1)) {
    const status = days.get(date)?.status;
    if ((status && SET_ASIDE.has(status)) || restDays(date)) continue;
    gap += 1;
  }
  return gap;
}

/** nightSitter: 4 of the last 7 wird starts between 00:00 and 04:00 local, as minutes of the day. */
export function isNightSitter(startMinutes: readonly number[]): boolean {
  let count = 0;
  const start = Math.max(0, startMinutes.length - 7);
  for (let i = start; i < startMinutes.length; i += 1) {
    const minutes = startMinutes[i];
    if (minutes >= 0 && minutes < 4 * 60 && ++count >= 4) return true;
  }
  return false;
}

/** 2.4 firstWeekDay window: today is within 21 days of setup. */
const FIRST_WEEK_SETUP_DAYS = 21;
const FIRST_WEEK_DAYS = 7;

/**
 * 2.4's setup date: the stored onboarding date, or the first habit day when practice predates it (a
 * restored flag) or none is stored. The setup anniversary landmark reads it.
 */
export function setupDateOf(stored: LocalDate | null, days: readonly HabitDay[]): LocalDate | null {
  let firstDay: LocalDate | null = null;
  for (const day of days) if (firstDay === null || day.localDate < firstDay) firstDay = day.localDate;
  return stored === null || (firstDay !== null && firstDay < stored) ? firstDay : stored;
}

/**
 * Where the first-week window and the month ring start, the same on every surface. The setup date
 * only bounds a first week that began inside its 21 days: a first wird day after that window closed
 * starts it there (2.6: LS-1 and LS-10 go to LS-2 on the first wird day).
 */
export function planStartOf(stored: LocalDate | null, days: readonly HabitDay[]): LocalDate | null {
  const setup = setupDateOf(stored, days);
  let firstWird: LocalDate | null = null;
  for (const day of days) if (isWirdDay(day) && (firstWird === null || day.localDate < firstWird)) firstWird = day.localDate;
  return setup !== null && firstWird !== null && diffDays(setup, firstWird) > FIRST_WEEK_SETUP_DAYS ? firstWird : setup;
}

/**
 * Grace held, and wird days to the run's next grace grant (2.4 graceHeld, nextGraceIn), from the
 * same per-run replay the snapshot uses (D-05).
 */
export function graceFacts(
  days: DayMap,
  today: LocalDate,
  rules: HabitRules,
  override?: GraceDayOverride,
): { held: number; nextGraceIn: number } {
  const walk = graceState(days, addDays(today, 1), rules, override);
  return { held: walk.held, nextGraceIn: walk.nextGraceIn };
}

/** graceStakeReal (D-33): one held, or two or more held with the next grant at least 4 wird days away. */
export function graceStakeReal(graceHeld: number, nextGraceIn: number): boolean {
  return graceHeld === 1 || (graceHeld >= 2 && nextGraceIn >= 4);
}

/**
 * The month goal (lib/engagement/month.ts): what the evening kind reads, and `filledNow` when the
 * latest wird day filled the ring (count reached the target), for the widget's w.monthMet.
 */
/**
 * The facts lifecycleOf reads, for a date in the past without a snapshot (the study's daily record,
 * WP-23): lifetime, the gap, the return week and the first week, as deriveFacts states them.
 */
export function lifecycleFactsOn(
  days: readonly HabitDay[],
  date: LocalDate,
  setupDate: LocalDate | null,
  restDays?: (date: LocalDate) => boolean,
): Pick<EngagementFacts, "today" | "lifetime" | "firstWeekDay" | "gap" | "returnWeekDay"> {
  const through = days.filter((day) => day.localDate <= date);
  const map: DayMap = toDayMap(through);
  const lifetime = lifetimeThrough(map, date);
  const setup = planStartOf(setupDate, through) ?? date;
  const withinSetup = diffDays(setup, date) <= FIRST_WEEK_SETUP_DAYS;
  return {
    today: date,
    lifetime,
    firstWeekDay: withinSetup && lifetime >= 1 && lifetime <= FIRST_WEEK_DAYS ? lifetime : null,
    gap: gapOn(map, date, restDays),
    returnWeekDay: returnWeekDay(map, date, restDays),
  };
}

export type MonthGoalFact = Readonly<{ on: boolean; stillPossible: boolean; need: number; filledNow?: boolean }>;

export type FactsInput = Readonly<{
  /**
   * Every settled day through the instant: loadHabitOverview's days now, or replayHabit's for a
   * later instant. The summarized projection keeps only recent days, which undercounts lifetime.
   */
  days: readonly HabitDay[];
  snapshot: HabitSnapshot;
  rules: HabitRules;
  /** When the plan was saved; the first habit day stands in when unknown. */
  setupDate: LocalDate | null;
  profile: EngagementProfile;
  /** habit_show_streak (D-17, WP-03). On by default. */
  showStreak: boolean;
  minimum: WirdMinimum;
  /** Today is a rest weekday (D-28, WP-03). */
  restDay: boolean;
  /** A rest weekday on an earlier date, for the gap (WP-03). */
  restDays?: (date: LocalDate) => boolean;
  /** buddyKeptToday (WP-21). */
  buddyKeptToday?: boolean;
  /** multiDevice: another heartbeat in the last 7 days (WP-14). */
  multiDevice?: boolean;
  monthGoal?: MonthGoalFact | null;
  /**
   * graceHeld and nextGraceIn when the caller already walked grace for this instant (the planner's
   * projection, D-05). Left out, the facts walk the days.
   */
  grace?: Readonly<{ held: number; nextGraceIn: number }>;
  /**
   * Pre-summarized settled history before a cut date, plus only the window days from that cut onward.
   * Lets callers (like the 14-day planner) avoid re-scanning hundreds of historical days per slot.
   */
  earlierHistory?: EarlierFactsHistory;
  windowDays?: readonly HabitDay[];
}>;

export type Target = "today" | "yesterday";
type MilestoneKind = "streak" | "lifetime";
export type Stake = "streak" | "grace" | "none";

/** afterDeadline: what happens if the target is not met. */
export type AfterDeadline = "grace" | "hold" | "restart" | "none";

export type EngagementFacts = Readonly<{
  today: LocalDate;
  lifetime: number;
  /** Today's number if it is or becomes a wird day: lifetime through yesterday + 1. */
  wirdDayNumber: number;
  lifetimeTier: number;
  /** LS-2: lifetime 1 to 7 within 21 days of setup; else null. */
  firstWeekDay: number | null;
  /** 2.5.1 firstWeek: today would be lifetime day 2 to 7, within 21 days of setup. */
  firstWeekEvening: boolean;
  returnWeekDay: number | null;
  returnDay: boolean;
  gap: number | null;
  /** The current streak's run of kept days, counted by D-02. */
  streak: number;
  longest: number;
  graceHeld: number;
  nextGraceIn: number;
  graceStakeReal: boolean;
  makeUp: boolean;
  /** DAY-OPEN today: the run is at risk, so tonight is an open evening (2.5.1). */
  dayOpen: boolean;
  target: Target | null;
  targetOpen: boolean;
  streakAtStake: boolean;
  graceAtStake: boolean;
  stake: Stake;
  afterDeadline: AfterDeadline | null;
  firstRun: boolean;
  /** Each calendar day in the current run was actually practised that day. */
  consecutivePractice: boolean;
  bestNotJustEnded: boolean;
  yesterdayWird: boolean;
  /** Yesterday is kept, so a miss today can still be made up tomorrow. */
  yesterdayKept: boolean;
  minIsOnePage: boolean;
  /** The next streak milestone, and whether the next wird day reaches it (eve). */
  nextMilestone: number;
  eve: boolean;
  nextLifetimeMilestone: number;
  /** Wird days to the next streak milestone, or null with the streak hidden. */
  streakMilestoneIn: number | null;
  /** Wird days to the next lifetime milestone. */
  lifetimeMilestoneIn: number;
  /** Wird days to the nearer of the two; the streak's on a tie. */
  milestoneIn: number;
  /** Which milestone milestoneIn counts toward, so a line names the matching one ({{kDays}}). */
  milestoneKind: MilestoneKind;
  child: boolean;
  showStreak: boolean;
  buddyKeptToday: boolean;
  multiDevice: boolean;
  monthGoal: MonthGoalFact | null;
  /**
   * D-16: today's wird was entered as done away from Hafiz. Its milestones wait for the next session
   * end in the app (6.5), so no surface celebrates the tap.
   */
  offAppToday: boolean;
}>;

/** Earn-back opens for a broken run of at least this length (lib/habit/earn-back.ts). */
const HOLD_FROM = 7;

/** afterDeadline (2.4): grace covers, earn-back holds a run of 7+, a shorter run restarts, a run under 2 has none. */
export function afterDeadlineOf(streak: number, graceHeld: number): AfterDeadline {
  if (graceHeld >= 1) return "grace";
  if (streak < 2) return "none";
  return streak >= HOLD_FROM ? "hold" : "restart";
}

type Run = Readonly<{ start: LocalDate; last: LocalDate; length: number; allPractised: boolean }>;

/** Pre-summarized settled history strictly before `cut`, reused across multi-day projections. */
export type EarlierFactsHistory = Readonly<{
  cut: LocalDate;
  dayMap: DayMap;
  dates: readonly LocalDate[];
  firstDate: LocalDate | null;
  completedRuns: readonly Run[];
  openRun: Readonly<{
    start: LocalDate;
    last: LocalDate;
    lastNumber: number;
    length: number;
    allPractised: boolean;
    rules: ReturnType<typeof rulesOfRun>;
  }> | null;
  longestCompleted: number;
  lifetime: number;
}>;

/** Overlay DayMap that reads `windowMap` first and falls back to `baseMap` without copying `baseMap`. */
export function overlayDayMap(baseMap: DayMap, windowDays: readonly HabitDay[]): DayMap {
  const windowMap = toDayMap(windowDays);
  return {
    get: (date: LocalDate) => windowMap.get(date) ?? baseMap.get(date),
    has: (date: LocalDate) => windowMap.has(date) || baseMap.has(date),
    get size() {
      let extra = 0;
      for (const k of windowMap.keys()) if (!baseMap.has(k)) extra += 1;
      return baseMap.size + extra;
    },
    forEach(cb: (value: HabitDay, key: LocalDate, map: ReadonlyMap<LocalDate, HabitDay>) => void, thisArg?: unknown) {
      for (const [k, v] of this.entries()) cb.call(thisArg, v, k, this);
    },
    *entries(): MapIterator<[LocalDate, HabitDay]> {
      for (const [k, v] of baseMap) {
        if (!windowMap.has(k)) yield [k, v];
      }
      for (const entry of windowMap) yield entry;
    },
    *keys(): MapIterator<LocalDate> {
      for (const k of baseMap.keys()) {
        if (!windowMap.has(k)) yield k;
      }
      for (const k of windowMap.keys()) yield k;
    },
    *values(): MapIterator<HabitDay> {
      for (const [k, v] of baseMap) {
        if (!windowMap.has(k)) yield v;
      }
      for (const v of windowMap.values()) yield v;
    },
    [Symbol.iterator](): MapIterator<[LocalDate, HabitDay]> {
      return this.entries();
    },
  };
}

/**
 * Summarize settled days strictly before `cut` once so multi-instant callers (such as the 14-day
 * notification planner) only walk the small projection window per slot.
 */
export function summarizeFactsHistory(
  earlierSettledDays: readonly HabitDay[],
  cut: LocalDate,
  rules: HabitRules,
  precomputedDayMap?: DayMap,
): EarlierFactsHistory {
  const dayMap = precomputedDayMap ?? toDayMap(earlierSettledDays);
  const dates: LocalDate[] = [];
  for (let i = 0; i < earlierSettledDays.length; i++) {
    const d = earlierSettledDays[i].localDate;
    if (d < cut) dates.push(d);
  }
  // Input from HabitProjector.earlierSettledDays is already sorted and unique, check in O(N).
  let sorted = true;
  for (let i = 1; i < dates.length; i++) {
    if (dates[i] <= dates[i - 1]) {
      sorted = false;
      break;
    }
  }
  const uniqueDates = sorted ? dates : [...new Set(dates)].sort();

  const completedRuns: Run[] = [];
  let longestCompleted = 0;
  let lifetime = 0;
  let start: LocalDate | null = null;
  let last: LocalDate | null = null;
  let length = 0;
  let allPractised = true;
  let previous = Number.NaN;
  let runRules = rulesOfRun(cut, rules);
  for (let i = 0; i < uniqueDates.length; i++) {
    const date = uniqueDates[i];
    const number = parseDateDays(date);
    const day = dayMap.get(date)!;
    if (number - previous !== 1) {
      if (start !== null && last !== null) {
        completedRuns.push({ start, last, length, allPractised });
        if (length > longestCompleted) longestCompleted = length;
      }
      start = date;
      length = 0;
      allPractised = true;
      runRules = rulesOfRun(date, rules);
    }
    if (day.status !== "done") allPractised = false;
    if (countsTowardLength(day.status, runRules)) length += 1;
    if (isWirdDay(day)) lifetime += 1;
    last = date;
    previous = number;
  }
  const openRun =
    start !== null && last !== null
      ? { start, last, lastNumber: previous, length, allPractised, rules: runRules }
      : null;
  return {
    cut,
    dayMap,
    dates: uniqueDates,
    firstDate: uniqueDates.length > 0 ? uniqueDates[0] : null,
    completedRuns,
    openRun,
    longestCompleted,
    lifetime,
  };
}

function historyFromEarlier(
  earlier: EarlierFactsHistory,
  windowDays: readonly HabitDay[],
  today: LocalDate,
  rules: HabitRules,
): {
  dates: SortedDateView;
  earlierRuns: readonly Run[];
  tailRuns: Run[];
  longest: number;
  lifetime: number;
  lifetimeBefore: number;
} {
  const yesterday = addDays(today, -1);
  // Window days are small (~8-22) and sorted; extract those <= today.
  const winDays: HabitDay[] = [];
  for (let i = 0; i < windowDays.length; i++) {
    const day = windowDays[i];
    if (day.localDate >= earlier.cut && day.localDate <= today) winDays.push(day);
  }
  let winSorted = true;
  for (let i = 1; i < winDays.length; i++) {
    if (winDays[i].localDate < winDays[i - 1].localDate) {
      winSorted = false;
      break;
    }
  }
  if (!winSorted) winDays.sort((a, b) => (a.localDate < b.localDate ? -1 : a.localDate > b.localDate ? 1 : 0));

  const tailRuns: Run[] = [];
  let longest = earlier.longestCompleted;
  let lifetime = earlier.lifetime;
  let lifetimeBefore = earlier.lifetime;
  if (yesterday < earlier.cut) {
    lifetimeBefore = 0;
    for (let i = 0; i < earlier.dates.length; i++) {
      const d = earlier.dates[i];
      if (d > yesterday) break;
      if (isWirdDay(earlier.dayMap.get(d))) lifetimeBefore += 1;
    }
  }

  let start: LocalDate | null = earlier.openRun?.start ?? null;
  let last: LocalDate | null = earlier.openRun?.last ?? null;
  let length = earlier.openRun?.length ?? 0;
  let allPractised = earlier.openRun?.allPractised ?? true;
  let previous = earlier.openRun?.lastNumber ?? Number.NaN;
  let runRules = earlier.openRun?.rules ?? rulesOfRun(today, rules);

  const winDates = new Array<LocalDate>(winDays.length);
  for (let i = 0; i < winDays.length; i++) {
    const day = winDays[i];
    const date = day.localDate;
    winDates[i] = date;
    const number = parseDateDays(date);
    if (number - previous !== 1) {
      if (start !== null && last !== null) {
        tailRuns.push({ start, last, length, allPractised });
        if (length > longest) longest = length;
      }
      start = date;
      length = 0;
      allPractised = true;
      runRules = rulesOfRun(date, rules);
    }
    if (day.status !== "done") allPractised = false;
    if (countsTowardLength(day.status, runRules)) length += 1;
    if (isWirdDay(day)) {
      lifetime += 1;
      if (date <= yesterday) lifetimeBefore += 1;
    }
    last = date;
    previous = number;
  }
  if (start !== null && last !== null) {
    tailRuns.push({ start, last, length, allPractised });
    if (length > longest) longest = length;
  }
  return {
    dates: concatDateView(earlier.dates, winDates),
    earlierRuns: earlier.completedRuns,
    tailRuns,
    longest,
    lifetime,
    lifetimeBefore,
  };
}

/**
 * One pass over the days through `today`: every run of consecutive covered days with its length
 * counted by D-02 (as runLengthEndingOn counts it), the longest of them (longestStreak) and the
 * lifetime through today and yesterday. Day numbers stand in for date strings, since the planner
 * calls this for several instants over years of history.
 */
function historyOf(
  days: DayMap,
  today: LocalDate,
  rules: HabitRules,
): {
  dates: SortedDateView;
  earlierRuns: readonly Run[];
  tailRuns: Run[];
  longest: number;
  lifetime: number;
  lifetimeBefore: number;
} {
  const dates = sortedDatesThrough(days, today);
  const yesterday = addDays(today, -1);
  const runs: Run[] = [];
  let longest = 0;
  let lifetime = 0;
  let lifetimeBefore = 0;
  let start: LocalDate | null = null;
  let last: LocalDate | null = null;
  let length = 0;
  let allPractised = true;
  let previous = Number.NaN;
  let runRules = rulesOfRun(today, rules);
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i];
    const number = parseDateDays(date);
    const day = days.get(date)!;
    if (number - previous !== 1) {
      if (start !== null && last !== null) {
        runs.push({ start, last, length, allPractised });
        if (length > longest) longest = length;
      }
      start = date;
      length = 0;
      allPractised = true;
      runRules = rulesOfRun(date, rules);
    }
    if (day.status !== "done") allPractised = false;
    if (countsTowardLength(day.status, runRules)) length += 1;
    if (isWirdDay(day)) {
      lifetime += 1;
      if (date <= yesterday) lifetimeBefore += 1;
    }
    last = date;
    previous = number;
  }
  if (start !== null && last !== null) {
    runs.push({ start, last, length, allPractised });
    if (length > longest) longest = length;
  }
  return { dates: arrayDateView(dates), earlierRuns: EMPTY_RUNS, tailRuns: runs, longest, lifetime, lifetimeBefore };
}

const EMPTY_RUNS: readonly Run[] = [];

/**
 * bestNotJustEnded: the longest streak is not the run that ended most recently. True when some
 * other run, the current one included, has the longest length.
 */
function bestNotJustEndedOf(
  earlierRuns: readonly Run[],
  tailRuns: readonly Run[],
  longest: number,
  snapshot: HabitSnapshot,
): boolean {
  if (longest === 0) return false;
  const current = snapshot.streak.lastCoveredDay;
  let justEnded: Run | null = null;
  for (let i = tailRuns.length - 1; i >= 0; i -= 1) {
    if (tailRuns[i].last !== current) {
      justEnded = tailRuns[i];
      break;
    }
  }
  if (justEnded === null) {
    for (let i = earlierRuns.length - 1; i >= 0; i -= 1) {
      if (earlierRuns[i].last !== current) {
        justEnded = earlierRuns[i];
        break;
      }
    }
  }
  for (let i = 0; i < tailRuns.length; i += 1) {
    if (tailRuns[i] !== justEnded && tailRuns[i].length === longest) return true;
  }
  for (let i = 0; i < earlierRuns.length; i += 1) {
    if (earlierRuns[i] !== justEnded && earlierRuns[i].length === longest) return true;
  }
  return false;
}

function hasConsecutivePractice(
  earlierRuns: readonly Run[],
  tailRuns: readonly Run[],
  startDay: LocalDate | null,
): boolean {
  if (startDay === null) return false;
  for (let i = tailRuns.length - 1; i >= 0; i -= 1) {
    if (tailRuns[i].start === startDay) return tailRuns[i].allPractised;
  }
  for (let i = earlierRuns.length - 1; i >= 0; i -= 1) {
    if (earlierRuns[i].start === startDay) return earlierRuns[i].allPractised;
  }
  return false;
}

export function deriveFacts(input: FactsInput): EngagementFacts {
  const { snapshot, rules, profile } = input;
  const today = snapshot.today;
  const yesterday = addDays(today, -1);
  const child = profile === "child";

  const useEarlier = input.earlierHistory !== undefined && input.windowDays !== undefined && today >= input.earlierHistory.cut;
  const days: DayMap = useEarlier
    ? overlayDayMap(input.earlierHistory!.dayMap, input.windowDays!)
    : toDayMap(input.days);
  const history = useEarlier
    ? historyFromEarlier(input.earlierHistory!, input.windowDays!, today, rules)
    : historyOf(days, today, rules);
  const { lifetime, lifetimeBefore } = history;
  const setup = useEarlier
    ? (input.setupDate ??
        input.earlierHistory!.firstDate ??
        (input.windowDays!.length > 0 ? input.windowDays![0].localDate : null) ??
        today)
    : (planStartOf(input.setupDate, input.days) ?? today);
  const withinSetup = diffDays(setup, today) <= FIRST_WEEK_SETUP_DAYS;
  const firstWeekDay = withinSetup && lifetime >= 1 && lifetime <= FIRST_WEEK_DAYS ? lifetime : null;
  const firstWeekEvening = withinSetup && lifetimeBefore >= 1 && lifetimeBefore <= FIRST_WEEK_DAYS - 1;

  const streak = snapshot.streak.length;
  const kind = snapshot.headline.kind;
  // The target follows the headline: make-up while yesterday is open, today while it is at risk or
  // has no run yet. An excuse, pause, rest day, a done day or an earn-back leave nothing at stake.
  const makeUp = kind === "make_up_open";
  const yesterdayDay = days.get(yesterday);
  const needsRestored = makeUp && yesterdayDay?.status === "grace";
  let graceHeld: number;
  let nextGraceIn: number;
  let restored: { held: number; nextGraceIn: number } | null = null;
  if (input.grace) {
    graceHeld = input.grace.held;
    nextGraceIn = input.grace.nextGraceIn;
    if (needsRestored) {
      restored = graceFacts(days, today, rules, { date: yesterday, status: "made_up" });
    }
  } else if (needsRestored) {
    // Walk once up to yesterday, then branch in O(1) for the actual vs made-up yesterday.
    const prefix = graceState(days, yesterday, rules);
    const alt = prefix.clone();
    const afterToday = addDays(today, 1);
    walkGrace(days, afterToday, prefix);
    walkGrace(days, afterToday, alt, { date: yesterday, status: "made_up" });
    graceHeld = prefix.held;
    nextGraceIn = prefix.nextGraceIn;
    restored = { held: alt.held, nextGraceIn: alt.nextGraceIn };
  } else {
    const g = graceFacts(days, today, rules);
    graceHeld = g.held;
    nextGraceIn = g.nextGraceIn;
  }
  const todayOpen =
    !input.restDay &&
    snapshot.streak.todayStatus === null &&
    (kind === "at_risk" || kind === "fresh_start" || kind === "start" || kind === "empty" || kind === "earn_back");
  const target: Target | null = makeUp ? "yesterday" : todayOpen ? "today" : null;
  const stakeEligible =
    (kind === "at_risk" || kind === "make_up_open") &&
    target !== null &&
    streak >= 2 &&
    !child &&
    input.showStreak &&
    firstWeekDay === null;
  // A make-up of a day a grace row already covers only gives that grace day back: skipping it
  // leaves the run as it is (canStillMakeUp keeps a grace yesterday open, and made_up outranks
  // grace). So the stake is the grace day, counted by the balance the make-up would restore.
  const stakeGrace = restored ? Math.max(1, restored.held) : graceHeld;
  const stakeGraceReal = graceStakeReal(stakeGrace, restored ? restored.nextGraceIn : nextGraceIn);
  const streakAtStake = stakeEligible && stakeGrace === 0;
  const graceAtStake = stakeEligible && stakeGrace >= 1;

  const nextMilestone = nextStreakMilestone(streak);
  const nextLifetime = nextLifetimeMilestone(lifetime);
  const streakMilestoneIn = input.showStreak ? nextMilestone - streak : null;
  const lifetimeMilestoneIn = nextLifetime - lifetime;
  const streakNearer = streakMilestoneIn !== null && streakMilestoneIn <= lifetimeMilestoneIn;
  const milestoneKind: MilestoneKind = streakNearer ? "streak" : "lifetime";
  const milestoneIn = streakNearer ? streakMilestoneIn : lifetimeMilestoneIn;

  const back = returnWeekDayIn(days, history.dates, today, input.restDays ?? (() => false));
  return {
    today,
    lifetime,
    wirdDayNumber: lifetimeBefore + 1,
    lifetimeTier: lifetimeTier(lifetime),
    firstWeekDay,
    firstWeekEvening,
    returnWeekDay: back,
    returnDay: back === 1 && isWirdDay(days.get(today)),
    gap: gapOnSorted(days, history.dates, today, input.restDays),
    streak,
    longest: snapshot.longest,
    graceHeld,
    nextGraceIn,
    graceStakeReal: stakeGraceReal,
    makeUp,
    dayOpen: target === "today" && kind === "at_risk",
    target,
    targetOpen: target !== null,
    streakAtStake,
    graceAtStake,
    stake: streakAtStake ? "streak" : graceAtStake ? "grace" : "none",
    afterDeadline: target === null ? null : afterDeadlineOf(streak, stakeGrace),
    consecutivePractice: hasConsecutivePractice(history.earlierRuns, history.tailRuns, snapshot.streak.startDay),
    firstRun: snapshot.streak.startDay !== null && history.earlierRuns.length + history.tailRuns.length === 1,
    bestNotJustEnded: bestNotJustEndedOf(history.earlierRuns, history.tailRuns, history.longest, snapshot),
    yesterdayWird: isWirdDay(days.get(yesterday)),
    yesterdayKept: isKept(days.get(yesterday)),
    minIsOnePage: input.minimum.pages === 1,
    nextMilestone,
    eve: nextMilestone === streak + 1,
    nextLifetimeMilestone: nextLifetime,
    streakMilestoneIn,
    lifetimeMilestoneIn,
    milestoneIn,
    milestoneKind,
    child,
    showStreak: input.showStreak,
    buddyKeptToday: !child && (input.buddyKeptToday ?? false),
    multiDevice: input.multiDevice ?? false,
    monthGoal: input.monthGoal ?? null,
    offAppToday: days.get(today)?.offApp === true,
  };
}
