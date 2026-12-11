import { addDays, diffDays, parseDateDays, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack, type EarnBack } from "@/lib/habit/earn-back";
import { GraceWalk, walkGrace } from "@/lib/habit/grace";
import { nextStreakMilestone, streakTier } from "@/lib/habit/milestones";
import { isRestDay, type RestWeekdays } from "@/lib/habit/rest-days";
import { DEFAULT_HABIT_RULES, rulesOfRun, type HabitRules, type RunRules } from "@/lib/habit/rules-date";
import { comebackIsNewRun, planSettlement, settleGrace } from "@/lib/habit/settle";
import { buildHabitSnapshot, type HabitHeadline, type HabitSnapshot } from "@/lib/habit/snapshot";
import { toDayMap, type DayMap } from "@/lib/habit/streak";
import { countsTowardLength, RECITED_STATUSES, type DayStatus, type HabitDay, type HabitPause } from "@/lib/habit/types";
import type { DayClock } from "@/lib/notifications/clock";
import { makeUpCutoff } from "@/lib/notifications/day-times";
import type { DayPrayerTimes } from "@/lib/prayer/times";

export type HabitProjectionInput = Readonly<{
  /**
   * `rules` defaults to the source rules date with no run markers (D-02). `rest` projects future rest
   * days (D-28), `earnBackDeclined` ends a declined earn-back window (6.2) and `hasPlan` splits
   * `start` from `empty`.
   */
  habit: Readonly<{
    days: readonly HabitDay[];
    pause: HabitPause | null;
    rules?: HabitRules;
    rest?: RestWeekdays | null;
    earnBackDeclined?: LocalDate | null;
    hasPlan?: boolean;
  }>;
  clock: DayClock;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
}>;

export type HabitProjection = Readonly<{
  snapshot: HabitSnapshot;
  /**
   * Covered days through the projected date after settlement, for lifecycle state (6.1). A full
   * replay returns every day. A projection from a summary returns the first day, the latest day
   * before the last 30 and every day since, which is everything lifecycle state reads.
   */
  days: readonly HabitDay[];
  /**
   * The per-run grace walk at the instant (2.4 graceHeld, nextGraceIn), when the projection has it
   * without another pass over the history. Facts read it instead of walking every day again.
   */
  grace?: Readonly<{ held: number; nextGraceIn: number }>;
}>;

export type HabitProjector = ((date: LocalDate, at: Date) => HabitProjection) &
  Readonly<{
    /**
     * Every settled day through `date` at `at`, as the full replay would have them: the days before
     * the cut settled once, then the projection's window. For facts that read the whole history
     * (lib/engagement/facts.ts), without a replay per instant.
     */
    settledDays: (date: LocalDate, at: Date) => readonly HabitDay[];
    /**
     * Settled days strictly before `windowCut`, computed once per projector, and the window days
     * `>= windowCut` for an instant (or null when the instant fell back to a full replay).
     */
    earlierSettledDays: readonly HabitDay[];
    earlierSettledMap: DayMap;
    storedDays: DayMap;
    windowCut: LocalDate;
    windowDays: (date: LocalDate, at: Date) => readonly HabitDay[] | null;
  }>;

/**
 * Days before `from` minus this many are settled once and summarized. 8 days covers the earn-back
 * look-back (a broken run ends at most 7 days back) and the make-up window (yesterday).
 */
const RECENT_DAYS = 8;
/** Lifecycle state reads the last 30 days (6.1) and monthGoal reads the current month (up to 31 days + hijri offset). */
const LIFECYCLE_DAYS = 32;
/**
 * The earlier part of a run reaching into the recent window is stood in for by at most this many
 * excused days. It must be at least every run length lib/habit decides on (earn-back needs 7), so
 * the capped stand-in decides the same way; the exact lengths are restored afterwards.
 */
const STAND_IN_CAP = 14;

function settledDay(localDate: LocalDate, status: DayStatus): HabitDay {
  return { localDate, status, fullMet: false };
}

/**
 * The habit as it will stand at `at` on `date` if the user does nothing more: the settle pass (grace,
 * pause and earn-back days) runs with lib/habit's rules over the whole history, then the snapshot is
 * built. This replays every day, so it is the reference the summarized projection must match.
 */
export function replayHabit(input: HabitProjectionInput, date: LocalDate, at: Date): HabitProjection {
  const cutoffFor = (missed: LocalDate) => makeUpCutoff(input, missed);
  const { rules, rest, earnBackDeclined, hasPlan } = input.habit;
  const writes = planSettlement({
    days: input.habit.days,
    today: date,
    now: at,
    makeUpCutoffFor: cutoffFor,
    pause: input.habit.pause,
    rules,
    rest,
    earnBackDeclined,
  });
  let days = input.habit.days;
  if (writes.length > 0) {
    const byDate = new Map(days.map((day) => [day.localDate, day]));
    for (const write of writes) byDate.set(write.localDate, settledDay(write.localDate, write.status));
    days = [...byDate.values()].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
  }
  const snapshot = buildHabitSnapshot({
    days,
    today: date,
    now: at,
    makeUpCutoff: cutoffFor(addDays(date, -1)),
    pause: input.habit.pause,
    goal: null,
    rules,
    rest,
    earnBackDeclined,
    hasPlan,
  });
  return { snapshot, days };
}

/** What the projection needs from the settled days before the cut. */
type EarlierSummary = Readonly<{
  /** The grace replay after every settled day before the cut, continued by each projection. */
  walk: GraceWalk;
  /** The day before the cut is covered, so a run can continue across the cut. */
  covered: boolean;
  /** The run ending the day before the cut: its counted length, first day and rules. */
  runLength: number;
  runStart: LocalDate | null;
  runRules: RunRules;
  longest: number;
  /** For lifecycle state: the first settled day, the latest one and those of the last 30 days. */
  lifecycleDays: readonly HabitDay[];
  /** Every settled day before the cut. */
  settledDays: readonly HabitDay[];
  settledMap: DayMap;
}>;

/**
 * Projects the habit for many dates and instants from one summary. The history before the recent
 * window is settled once; each projection settles only the window, runs lib/habit on the window with
 * a short stand-in for the earlier run, and restores the lengths that reach back past the cut.
 *
 * Queries for `from` or later, at instants after every earlier make-up window has closed, use the
 * summary. Anything else falls back to the full replay, so the result is always the replay's.
 */
export function createHabitProjector(input: HabitProjectionInput, from: LocalDate): HabitProjector {
  const cutoffs = new Map<LocalDate, Date>();
  const cutoffFor = (missed: LocalDate): Date => {
    let cutoff = cutoffs.get(missed);
    if (!cutoff) {
      cutoff = makeUpCutoff(input, missed);
      cutoffs.set(missed, cutoff);
    }
    return cutoff;
  };
  const { pause, rest, earnBackDeclined, hasPlan } = input.habit;
  const rules = input.habit.rules ?? DEFAULT_HABIT_RULES;
  const cut = addDays(from, -RECENT_DAYS);
  const beforeCut = addDays(cut, -1);
  // From this instant every make-up window for a day before the cut has closed.
  const settledFrom = Math.max(input.clock.at(addDays(cut, 1), 0).getTime(), cutoffFor(beforeCut).getTime());

  const stored = toDayMap(input.habit.days);
  const recent = new Map<LocalDate, HabitDay>();
  const earlierDays: HabitDay[] = [];
  for (const day of stored.values()) {
    if (day.localDate < cut) earlierDays.push(day);
    else recent.set(day.localDate, day);
  }
  const earlier = summarizeEarlier(earlierDays, {
    pause,
    cut,
    settledFrom: new Date(settledFrom),
    cutoffFor,
    lifecycleFrom: addDays(from, -LIFECYCLE_DAYS),
    rules,
    rest: rest ?? null,
  });
  // Stand-in days are recited days, which count under either rules; the stand-in run's first day
  // takes the real run's rules, so the window's days count the way the whole run does.
  const standInLength = Math.min(earlier.runLength, STAND_IN_CAP);
  const standInStart = !earlier.covered ? null : standInLength === 0 ? beforeCut : addDays(cut, -standInLength);
  const standIn: HabitDay[] = !earlier.covered
    ? []
    : standInLength === 0
      ? [settledDay(beforeCut, "paused")]
      : Array.from({ length: standInLength }, (_, index) => settledDay(addDays(cut, index - standInLength), "done"));
  const missingLength = earlier.runLength - standInLength;
  // An old-rule run's stand-in start is marked old. A new-rule run started after every marked day,
  // and its stand-in start is no earlier than its real start, so it stays new.
  const standInRules: HabitRules =
    standInStart === null || earlier.runRules !== "old" || rulesOfRun(standInStart, rules) === "old"
      ? rules
      : { ...rules, oldRulesThrough: standInStart };

  type PrefixState = {
    /** Next date to settle; `days` holds every settled/stored day in `[cut, nextDate - 1]`. */
    nextDate: LocalDate;
    nextZ: number;
    /** Minimum instant at which every day `< nextDate` has its make-up cutoff closed. */
    settledFromMs: number;
    days: Map<LocalDate, HabitDay>;
    withStandIn: Map<LocalDate, HabitDay>;
    walk: GraceWalk;
    through: LocalDate[];
    longest: number;
    run: number;
    previous: LocalDate | null;
    runRules: RunRules;
  };

  const cutZ = parseDateDays(cut);
  const beforeFromZ = parseDateDays(from) - 1;
  // Build the settled prefix through `from - 2` once, then step 1 day at a time across the horizon.
  const prefixCache = new Map<number, PrefixState>();
  const stepOneDay = (prev: PrefixState, allowGrace: boolean, atMs: number): PrefixState => {
    const d = prev.nextDate;
    let days = prev.days;
    let withStandIn = prev.withStandIn;
    let cloned = false;
    const setDay = (dateKey: LocalDate, entry: HabitDay) => {
      if (!cloned) {
        days = new Map(prev.days);
        withStandIn = new Map(prev.withStandIn);
        cloned = true;
      }
      days.set(dateKey, entry);
      withStandIn.set(dateKey, entry);
    };
    const walk = prev.walk.clone();
    const storedDay = recent.get(d);
    if (storedDay) setDay(d, storedDay);
    if (pause && pause.start <= d && d <= pause.end && !days.has(d)) {
      setDay(d, settledDay(d, "paused"));
    }
    if (rest && !days.has(d) && walk.alive && isRestDay(rest, d)) {
      setDay(d, settledDay(d, "paused"));
    }
    let settledFromMs = prev.settledFromMs;
    const existing = days.get(d);
    if (existing) {
      walk.covered(d, existing.status);
    } else {
      const cutoffMs = cutoffFor(d).getTime();
      if (allowGrace && walk.canCoverNext && atMs >= cutoffMs) {
        setDay(d, settledDay(d, "grace"));
        walk.covered(d, "grace");
        if (cutoffMs > settledFromMs) settledFromMs = cutoffMs;
      } else {
        if (walk.last !== null) walk.uncovered(d);
        if (allowGrace && cutoffMs > settledFromMs) settledFromMs = cutoffMs;
      }
    }
    const finalDay = days.get(d);
    let through = prev.through;
    let longest = prev.longest;
    let run = prev.run;
    let previous = prev.previous;
    let runRules = prev.runRules;
    if (finalDay) {
      through = prev.through.slice();
      through.push(d);
      if (previous === null || parseDateDays(d) - parseDateDays(previous) !== 1) {
        run = 0;
        runRules = rulesOfRun(d, rules);
      }
      if (countsTowardLength(finalDay.status, runRules)) run += 1;
      if (run > longest) longest = run;
      previous = d;
    }
    const nextZ = prev.nextZ + 1;
    return {
      nextDate: addDays(d, 1),
      nextZ,
      settledFromMs,
      days,
      withStandIn,
      walk,
      through,
      longest,
      run,
      previous,
      runRules,
    };
  };

  const getSettledPrefix = (targetZ: number): PrefixState => {
    const hit = prefixCache.get(targetZ);
    if (hit) return hit;
    if (targetZ <= cutZ) {
      const initWithStandIn = new Map<LocalDate, HabitDay>();
      for (let i = 0; i < standIn.length; i += 1) initWithStandIn.set(standIn[i].localDate, standIn[i]);
      const init: PrefixState = {
        nextDate: cut,
        nextZ: cutZ,
        settledFromMs: settledFrom,
        days: new Map(),
        withStandIn: initWithStandIn,
        walk: earlier.walk.clone(),
        through: [],
        longest: earlier.longest,
        run: earlier.covered ? earlier.runLength : 0,
        previous: earlier.covered ? beforeCut : null,
        runRules: earlier.runRules,
      };
      prefixCache.set(cutZ, init);
      return init;
    }
    const prev = getSettledPrefix(targetZ - 1);
    const next = stepOneDay(prev, true, Number.POSITIVE_INFINITY);
    prefixCache.set(targetZ, next);
    return next;
  };

  const rebuildWindowForEarnBack = (
    restoreDays: readonly LocalDate[],
    date: LocalDate,
    at: Date,
  ): { days: Map<LocalDate, HabitDay>; withStandIn: Map<LocalDate, HabitDay> } => {
    const rebuilt = new Map<LocalDate, HabitDay>();
    for (const [k, v] of recent) if (k <= date) rebuilt.set(k, v);
    if (pause && pause.start <= date && pause.start <= pause.end) {
      const through = pause.end < date ? pause.end : date;
      for (let day = pause.start < cut ? cut : pause.start; day <= through; day = addDays(day, 1)) {
        if (!rebuilt.has(day)) rebuilt.set(day, settledDay(day, "paused"));
      }
    }
    for (const day of restoreDays) {
      rebuilt.set(day, settledDay(day, "earned_back"));
    }
    settleGrace(rebuilt, date, earlier.walk.clone(), { now: at, makeUpCutoffFor: cutoffFor, rest });
    const rebuiltWithStandIn = new Map<LocalDate, HabitDay>();
    for (let i = 0; i < standIn.length; i += 1) rebuiltWithStandIn.set(standIn[i].localDate, standIn[i]);
    for (const [k, v] of rebuilt) rebuiltWithStandIn.set(k, v);
    return { days: rebuilt, withStandIn: rebuiltWithStandIn };
  };

  const projectFromPrefix = (date: LocalDate, at: Date): HabitProjection | null => {
    const zDate = parseDateDays(date);
    if (zDate < beforeFromZ) return null;
    const atMs = at.getTime();
    const yesterday = addDays(date, -1);
    const makeUpCutoffToday = cutoffFor(yesterday);
    const afterCutoff = atMs >= makeUpCutoffToday.getTime();

    // Base settled prefix up to `date - 1` (if afterCutoff) or `date - 2` (if beforeCutoff).
    let base: PrefixState;
    if (afterCutoff) {
      const p = getSettledPrefix(zDate);
      if (atMs < p.settledFromMs) return null;
      base = p;
    } else {
      const pPrev = getSettledPrefix(zDate - 1);
      if (atMs < pPrev.settledFromMs) return null;
      base = stepOneDay(pPrev, false, atMs);
    }

    let days = base.days;
    let withStandIn = base.withStandIn;
    let cloned = false;
    const setLocalDay = (dateKey: LocalDate, entry: HabitDay) => {
      if (!cloned) {
        days = new Map(base.days);
        withStandIn = new Map(base.withStandIn);
        cloned = true;
      }
      days.set(dateKey, entry);
      withStandIn.set(dateKey, entry);
    };
    const storedToday = recent.get(date);
    if (storedToday) setLocalDay(date, storedToday);
    if (pause && pause.start <= date && date <= pause.end && !days.has(date)) {
      setLocalDay(date, settledDay(date, "paused"));
    }
    const walk = base.walk.clone();
    // Today's rest day, when yesterday kept the run (matches settleGrace line 80).
    if (rest && !days.has(date) && walk.alive && walk.last === yesterday && isRestDay(rest, date)) {
      setLocalDay(date, settledDay(date, "paused"));
    }

    const settledEarnBack = findEarnBack(withStandIn, date, {
      makeUpOpen: !afterCutoff,
      rules: standInRules,
      declined: earnBackDeclined,
    });
    const earnedBack = Boolean(settledEarnBack?.succeeded);
    if (earnedBack && settledEarnBack) {
      if (comebackIsNewRun(withStandIn, settledEarnBack.lastDay, date, standInRules)) {
        const rebuilt = rebuildWindowForEarnBack(settledEarnBack.restoreDays, date, at);
        days = rebuilt.days;
        withStandIn = rebuilt.withStandIn;
      } else {
        for (const day of settledEarnBack.restoreDays) {
          setLocalDay(day, settledDay(day, "earned_back"));
        }
      }
    }
    const snapshotEarnBack = earnedBack
      ? findEarnBack(withStandIn, date, {
          makeUpOpen: !afterCutoff,
          rules: standInRules,
          declined: earnBackDeclined,
        })
      : settledEarnBack;

    let throughDate: LocalDate[];
    let longest: number;
    if (earnedBack) {
      throughDate = [];
      for (const day of days.keys()) if (day <= date) throughDate.push(day);
      throughDate.sort();
      longest = earlier.longest;
      let run = earlier.covered ? earlier.runLength : 0;
      let previous: LocalDate | null = earlier.covered ? beforeCut : null;
      let runRules = earlier.runRules;
      for (let i = 0; i < throughDate.length; i += 1) {
        const day = throughDate[i];
        if (previous === null || diffDays(previous, day) !== 1) {
          run = 0;
          runRules = rulesOfRun(day, rules);
        }
        if (countsTowardLength(days.get(day)!.status, runRules)) run += 1;
        if (run > longest) longest = run;
        previous = day;
      }
    } else {
      const todayEntry = days.get(date);
      throughDate = todayEntry ? [...base.through, date] : base.through;
      longest = base.longest;
      if (todayEntry) {
        let run = base.run;
        let runRules = base.runRules;
        if (base.previous === null || zDate - parseDateDays(base.previous) !== 1) {
          run = 0;
          runRules = rulesOfRun(date, rules);
        }
        if (countsTowardLength(todayEntry.status, runRules)) run += 1;
        if (run > longest) longest = run;
      }
    }

    let graceWalk: GraceWalk;
    if (earnedBack) {
      graceWalk = walkGrace(days, addDays(date, 1), earlier.walk.clone());
    } else {
      graceWalk = walk;
      const todayEntry = days.get(date);
      if (todayEntry) graceWalk.covered(date, todayEntry.status);
      else if (graceWalk.last !== null) graceWalk.uncovered(date);
    }
    const held = graceWalk.held;

    const baseSnapshot = buildHabitSnapshot({
      days: [],
      dayMap: withStandIn,
      precomputed: {
        longest,
        graceHeld: held,
        earnBack: snapshotEarnBack,
      },
      today: date,
      now: at,
      makeUpCutoff: makeUpCutoffToday,
      pause,
      goal: null,
      rules: standInRules,
      rest,
      earnBackDeclined,
      hasPlan,
    });

    const reachesEarlier = (lastDay: LocalDate) => {
      if (!earlier.covered) return false;
      for (let day = lastDay; day >= cut; day = addDays(day, -1)) if (!days.has(day)) return false;
      return true;
    };
    const streak =
      baseSnapshot.streak.startDay !== null && baseSnapshot.streak.startDay < cut
        ? { ...baseSnapshot.streak, length: baseSnapshot.streak.length + missingLength, startDay: earlier.runStart }
        : baseSnapshot.streak;
    const restoreEarnBack = (earnBack: EarnBack): EarnBack =>
      reachesEarlier(earnBack.lastDay)
        ? { ...earnBack, brokenLength: earnBack.brokenLength + missingLength }
        : earnBack;
    const snapshot: HabitSnapshot = {
      ...baseSnapshot,
      streak,
      headline: restoreHeadline(baseSnapshot.headline, streak.length, longest, restoreEarnBack),
      longest,
      graceHeld: held,
      nextMilestone: nextStreakMilestone(streak.length),
      tier: streakTier(streak.length),
    };
    const projectedDays: HabitDay[] = new Array(earlier.lifecycleDays.length + throughDate.length);
    for (let i = 0; i < earlier.lifecycleDays.length; i += 1) projectedDays[i] = earlier.lifecycleDays[i];
    for (let i = 0; i < throughDate.length; i += 1) {
      projectedDays[earlier.lifecycleDays.length + i] = days.get(throughDate[i])!;
    }
    return {
      snapshot,
      days: projectedDays,
      grace: { held, nextGraceIn: graceWalk.nextGraceIn },
    };
  };

  const project = (date: LocalDate, at: Date): HabitProjection => {
    const fast = projectFromPrefix(date, at);
    if (fast) return fast;
    let days = new Map(recent);
    // STR-13: pause days inside the window.
    if (pause && pause.start <= date && pause.start <= pause.end) {
      const through = pause.end < date ? pause.end : date;
      for (let day = pause.start < cut ? cut : pause.start; day <= through; day = addDays(day, 1)) {
        if (!days.has(day)) days.set(day, settledDay(day, "paused"));
      }
    }
    // D-28, STR-14, STR-15: rest days and the grace walk continue from the earlier replay.
    const settledWalk = settleGrace(days, date, earlier.walk.clone(), { now: at, makeUpCutoffFor: cutoffFor, rest });
    // STR-17: an earn-back that succeeded restores its missed days.
    let withStandIn = new Map<LocalDate, HabitDay>();
    for (let i = 0; i < standIn.length; i += 1) withStandIn.set(standIn[i].localDate, standIn[i]);
    for (const [k, v] of days) withStandIn.set(k, v);
    const makeUpCutoffToday = cutoffFor(addDays(date, -1));
    const makeUpOpen = at.getTime() < makeUpCutoffToday.getTime();
    const settledEarnBack = findEarnBack(withStandIn, date, {
      makeUpOpen,
      rules: standInRules,
      declined: earnBackDeclined,
    });
    const earnedBack = Boolean(settledEarnBack?.succeeded);
    if (earnedBack && settledEarnBack) {
      if (comebackIsNewRun(withStandIn, settledEarnBack.lastDay, date, standInRules)) {
        const rebuilt = rebuildWindowForEarnBack(settledEarnBack.restoreDays, date, at);
        days = rebuilt.days;
        withStandIn = rebuilt.withStandIn;
      } else {
        for (const day of settledEarnBack.restoreDays) {
          const restored = settledDay(day, "earned_back");
          days.set(day, restored);
          withStandIn.set(day, restored);
        }
      }
    }
    const snapshotEarnBack = earnedBack
      ? findEarnBack(withStandIn, date, {
          makeUpOpen,
          rules: standInRules,
          declined: earnBackDeclined,
        })
      : settledEarnBack;

    const throughDate: LocalDate[] = [];
    for (const day of days.keys()) if (day <= date) throughDate.push(day);
    throughDate.sort();
    const reachesEarlier = (lastDay: LocalDate) => {
      if (!earlier.covered) return false;
      for (let day = lastDay; day >= cut; day = addDays(day, -1)) if (!days.has(day)) return false;
      return true;
    };

    let longest = earlier.longest;
    let run = earlier.covered ? earlier.runLength : 0;
    let previous: LocalDate | null = earlier.covered ? beforeCut : null;
    let runRules = earlier.runRules;
    for (let i = 0; i < throughDate.length; i += 1) {
      const day = throughDate[i];
      if (previous === null || diffDays(previous, day) !== 1) {
        run = 0;
        runRules = rulesOfRun(day, rules);
      }
      if (countsTowardLength(days.get(day)!.status, runRules)) run += 1;
      if (run > longest) longest = run;
      previous = day;
    }

    // When no earn-back restored earlier days, `settledWalk` already holds the exact grace walk
    // through `date - 1`, so advance it by `date` alone instead of re-walking the whole window.
    let graceWalk: GraceWalk;
    if (earnedBack) {
      graceWalk = walkGrace(days, addDays(date, 1), earlier.walk.clone());
    } else {
      graceWalk = settledWalk;
      const todayEntry = days.get(date);
      if (todayEntry) graceWalk.covered(date, todayEntry.status);
      else if (graceWalk.last !== null) graceWalk.uncovered(date);
    }
    const held = graceWalk.held;

    const base = buildHabitSnapshot({
      days: [],
      dayMap: withStandIn,
      precomputed: {
        longest,
        graceHeld: held,
        earnBack: snapshotEarnBack,
      },
      today: date,
      now: at,
      makeUpCutoff: makeUpCutoffToday,
      pause,
      goal: null,
      rules: standInRules,
      rest,
      earnBackDeclined,
      hasPlan,
    });

    const streak =
      base.streak.startDay !== null && base.streak.startDay < cut
        ? { ...base.streak, length: base.streak.length + missingLength, startDay: earlier.runStart }
        : base.streak;

    const restoreEarnBack = (earnBack: EarnBack): EarnBack =>
      reachesEarlier(earnBack.lastDay)
        ? { ...earnBack, brokenLength: earnBack.brokenLength + missingLength }
        : earnBack;
    const snapshot: HabitSnapshot = {
      ...base,
      streak,
      headline: restoreHeadline(base.headline, streak.length, longest, restoreEarnBack),
      longest,
      graceHeld: held,
      nextMilestone: nextStreakMilestone(streak.length),
      tier: streakTier(streak.length),
    };
    const projectedDays: HabitDay[] = new Array(earlier.lifecycleDays.length + throughDate.length);
    for (let i = 0; i < earlier.lifecycleDays.length; i += 1) projectedDays[i] = earlier.lifecycleDays[i];
    for (let i = 0; i < throughDate.length; i += 1) {
      projectedDays[earlier.lifecycleDays.length + i] = days.get(throughDate[i])!;
    }
    return {
      snapshot,
      days: projectedDays,
      grace: { held, nextGraceIn: graceWalk.nextGraceIn },
    };
  };

  const memo = new Map<string, HabitProjection>();
  const settledMemo = new Map<string, readonly HabitDay[]>();
  const windowMemo = new Map<string, readonly HabitDay[]>();
  const cacheKey = (date: LocalDate, at: Date): string => {
    const ms = at.getTime();
    if (ms >= cutoffFor(addDays(date, -2)).getTime()) {
      return `${date}|${ms < cutoffFor(addDays(date, -1)).getTime() ? 0 : 1}`;
    }
    return `${date}|${ms}`;
  };
  const projector = (date: LocalDate, at: Date): HabitProjection => {
    if (date < from || at.getTime() < settledFrom) return replayHabit(input, date, at);
    const key = cacheKey(date, at);
    let projection = memo.get(key);
    if (!projection) {
      projection = project(date, at);
      memo.set(key, projection);
    }
    return projection;
  };
  const windowDays = (date: LocalDate, at: Date): readonly HabitDay[] | null => {
    if (date < from || at.getTime() < settledFrom) return null;
    const key = cacheKey(date, at);
    let window = windowMemo.get(key);
    if (!window) {
      const projection = projector(date, at);
      window = projection.days.filter((day) => day.localDate >= cut);
      windowMemo.set(key, window);
    }
    return window;
  };
  const settledDays = (date: LocalDate, at: Date): readonly HabitDay[] => {
    const projection = projector(date, at);
    if (date < from || at.getTime() < settledFrom) return projection.days;
    const key = cacheKey(date, at);
    let settled = settledMemo.get(key);
    if (!settled) {
      const window = windowDays(date, at)!;
      // earlier.settledDays already contains only dates < cut, and date >= from > cut here.
      settled = [...earlier.settledDays, ...window];
      settledMemo.set(key, settled);
    }
    return settled;
  };
  return Object.assign(projector, {
    settledDays,
    earlierSettledDays: earlier.settledDays,
    earlierSettledMap: earlier.settledMap,
    storedDays: stored,
    windowCut: cut,
    windowDays,
  });
}

/** Settles the days before the cut once, the way the full replay settles them for any later date. */
function summarizeEarlier(
  stored: readonly HabitDay[],
  options: Readonly<{
    pause: HabitPause | null;
    cut: LocalDate;
    settledFrom: Date;
    cutoffFor: (missed: LocalDate) => Date;
    lifecycleFrom: LocalDate;
    rules: HabitRules;
    rest: RestWeekdays | null;
  }>,
): EarlierSummary {
  const { pause, cut, rules } = options;
  const beforeCut = addDays(cut, -1);
  // The replay pauses through the projected date; before the cut that is through the day before it.
  const earlierPause =
    pause && pause.start <= beforeCut && pause.start <= pause.end
      ? { start: pause.start, end: pause.end < beforeCut ? pause.end : beforeCut }
      : null;
  const settled = toDayMap(stored);
  if (earlierPause) {
    for (let day = earlierPause.start; day <= earlierPause.end; day = addDays(day, 1)) {
      if (!settled.has(day)) settled.set(day, settledDay(day, "paused"));
    }
  }
  // Settle rest and grace before `cut` without running earn-back at `cut`, matching replayHabit
  // for any projected date >= from (where findEarnBack only looks back to >= cut + 1).
  const walk = settleGrace(settled, cut, new GraceWalk(rules), {
    now: options.settledFrom,
    makeUpCutoffFor: options.cutoffFor,
    rest: options.rest,
  });
  settled.delete(cut);
  const dates = [...settled.keys()].sort();

  // Runs the way lib/habit counts them (longestStreak, computeStreak), in one pass on day numbers
  // rather than date strings, since this walks the whole history.
  let longest = 0;
  let run = 0;
  let runStart: LocalDate | null = null;
  let runRules: RunRules = "new";
  let previous = Number.NaN;
  for (const date of dates) {
    const dayNumber = parseDateDays(date);
    if (dayNumber - previous !== 1) {
      run = 0;
      runStart = date;
      runRules = rulesOfRun(date, rules);
    }
    if (countsTowardLength(settled.get(date)!.status, runRules)) run += 1;
    longest = Math.max(longest, run);
    previous = dayNumber;
  }
  const covered = dates.length > 0 && dates[dates.length - 1] === beforeCut;
  const firstWirdIdx = dates.findIndex((date) => RECITED_STATUSES.has(settled.get(date)!.status));
  const lifecycleDates = dates.filter(
    (date, index) =>
      index === 0 || index === firstWirdIdx || index === dates.length - 1 || date >= options.lifecycleFrom,
  );
  return {
    walk,
    covered,
    runLength: covered ? run : 0,
    runStart: covered ? runStart : null,
    runRules: covered ? runRules : "new",
    longest,
    lifecycleDays: lifecycleDates.map((date) => settled.get(date)!),
    settledDays: dates.map((date) => settled.get(date)!),
    settledMap: settled,
  };
}

/** The headline lib/habit chose, with lengths that reach back past the cut restored. */
function restoreHeadline(
  headline: HabitHeadline,
  length: number,
  longest: number,
  restoreEarnBack: (earnBack: EarnBack) => EarnBack,
): HabitHeadline {
  switch (headline.kind) {
    case "done_today":
    case "excused_today":
    case "kept_today":
    case "paused":
    case "rest_day":
    case "at_risk":
    case "make_up_open":
      return { ...headline, length };
    case "earn_back":
      return { kind: "earn_back", earnBack: restoreEarnBack(headline.earnBack) };
    case "fresh_start":
    case "start":
    case "empty":
      return longest > 0 ? { kind: "fresh_start", longest } : headline;
    default: {
      const unknown: never = headline;
      return unknown;
    }
  }
}

/** One projection. Plans with many projections share a projector instead. */
export function projectHabit(input: HabitProjectionInput, date: LocalDate, at: Date): HabitProjection {
  return createHabitProjector(input, date)(date, at);
}
