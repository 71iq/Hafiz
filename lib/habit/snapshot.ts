import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack, type EarnBack } from "@/lib/habit/earn-back";
import { graceBalance } from "@/lib/habit/grace";
import { nextStreakMilestone, streakTier } from "@/lib/habit/milestones";
import { isRestDay, type RestWeekdays } from "@/lib/habit/rest-days";
import { DEFAULT_HABIT_RULES, rulesOfRun, type HabitRules } from "@/lib/habit/rules-date";
import { computeStreak, longestStreak, toDayMap, type StreakView } from "@/lib/habit/streak";
import { countsTowardLength, type HabitDay, type HabitPause, type StreakGoal } from "@/lib/habit/types";

/**
 * What Home and the session end say about the streak today. One state per day, in the precedence
 * order of engagement spec 2.7: earn_back, make_up_open, done_today, excused_today, paused,
 * rest_day, kept_today, at_risk, fresh_start, start, empty.
 */
export type HabitHeadline =
  | { kind: "empty" }
  /** A plan is saved and nothing has counted yet (2.7 order 11, split from empty). */
  | { kind: "start" }
  | { kind: "done_today"; length: number }
  | { kind: "excused_today"; length: number }
  | { kind: "paused"; length: number; until: LocalDate }
  /** Today is a weekly rest day (D-28). `length` is 0 when no run is going into it. */
  | { kind: "rest_day"; length: number }
  | { kind: "kept_today"; length: number }
  | { kind: "at_risk"; length: number }
  | { kind: "make_up_open"; length: number; cutoff: Date }
  | { kind: "earn_back"; earnBack: EarnBack }
  | { kind: "fresh_start"; longest: number };

type GoalProgress = Readonly<{ target: number; done: number; reached: boolean }>;

export type HabitSnapshot = Readonly<{
  today: LocalDate;
  /**
   * Today is a weekly rest day by the weekdays in force on it (D-28), whatever the headline: an open
   * make-up or earn-back leads the headline on a rest day too.
   */
  restToday: boolean;
  streak: StreakView;
  headline: HabitHeadline;
  longest: number;
  /** Grace days held now, usable for the next missed day. */
  graceHeld: number;
  /** A grace day used yesterday or the day before, for the note without guilt (STR-16). */
  recentGraceDay: LocalDate | null;
  goal: GoalProgress | null;
  nextMilestone: number;
  tier: number;
}>;

export type SnapshotInput = Readonly<{
  days: readonly HabitDay[];
  today: LocalDate;
  now: Date;
  makeUpCutoff: Date;
  pause: HabitPause | null;
  goal: StreakGoal | null;
  /** D-02 rules date and run markers. Defaults to the source date with no markers. */
  rules?: HabitRules;
  /** D-28: the weekly rest days in force on each date. */
  rest?: RestWeekdays | null;
  /** 6.2: the earn-back window the user declined, which is ended. */
  earnBackDeclined?: LocalDate | null;
  /** A plan is saved, so a day with nothing counted yet is `start`, not `empty`. */
  hasPlan?: boolean;
  /** Optional pre-built day map and precomputed fields (used by HabitProjector to avoid duplicate scans). */
  dayMap?: ReadonlyMap<LocalDate, HabitDay>;
  precomputed?: Readonly<{
    longest?: number;
    graceHeld?: number;
    earnBack?: EarnBack | null;
  }>;
}>;

function goalProgress(
  days: ReadonlyMap<LocalDate, HabitDay>,
  streak: StreakView,
  goal: StreakGoal | null,
  rules: HabitRules,
): GoalProgress | null {
  if (!goal || !streak.startDay || !streak.lastCoveredDay) {
    return goal ? { target: goal.target, done: 0, reached: false } : null;
  }
  const runRules = rulesOfRun(streak.startDay, rules);
  const from = streak.startDay > goal.start ? streak.startDay : goal.start;
  let done = 0;
  for (let date = from; date <= streak.lastCoveredDay; date = addDays(date, 1)) {
    const day = days.get(date);
    if (day && countsTowardLength(day.status, runRules)) done += 1;
  }
  return { target: goal.target, done: Math.min(done, goal.target), reached: done >= goal.target };
}

export function buildHabitSnapshot(input: SnapshotInput): HabitSnapshot {
  const { today, now, makeUpCutoff, pause } = input;
  const rules = input.rules ?? DEFAULT_HABIT_RULES;
  const days = input.dayMap ?? toDayMap(input.days);
  const makeUpOpen = now.getTime() < makeUpCutoff.getTime();
  const streak = computeStreak(days, today, { makeUpOpen, rules });
  const longest = input.precomputed?.longest ?? longestStreak(days, today, rules);
  const earnBack =
    input.precomputed && "earnBack" in input.precomputed
      ? (input.precomputed.earnBack ?? null)
      : findEarnBack(days, today, { makeUpOpen, rules, declined: input.earnBackDeclined });
  const restToday = isRestDay(input.rest ?? null, today);

  // An open earn-back leads: it spans several days, and today's wird is one step of it.
  let headline: HabitHeadline;
  const todayStatus = streak.todayStatus;
  if (earnBack && !earnBack.succeeded) headline = { kind: "earn_back", earnBack };
  // Yesterday's open make-up comes before today's state: an excuse or pause covers today only, and
  // today's wird can be done on a device whose cutoff came earlier while this one can still make up
  // yesterday's grace day. Reviews graded now go to yesterday, so Home shows that progress (STR-07).
  else if (streak.makeUpPending) headline = { kind: "make_up_open", length: streak.length, cutoff: makeUpCutoff };
  else if (todayStatus === "done") headline = { kind: "done_today", length: streak.length };
  else if (todayStatus === "excused") headline = { kind: "excused_today", length: streak.length };
  else if (pause && pause.start <= today && today <= pause.end) {
    headline = { kind: "paused", length: streak.length, until: pause.end };
  } else if ((todayStatus === null || todayStatus === "paused") && restToday) {
    // A rest weekday by the weekdays in force today, whether or not the settle pass has written its
    // paused row yet (D-28). It comes before kept_today, which a rest day's paused row would show.
    headline = { kind: "rest_day", length: streak.length };
  } else if (todayStatus === "paused") {
    // Ending a pause keeps days already covered, including today.
    headline = { kind: "kept_today", length: streak.length };
  } else if (streak.length > 0) headline = { kind: "at_risk", length: streak.length };
  else if (longest > 0) headline = { kind: "fresh_start", longest };
  else if (input.hasPlan) headline = { kind: "start" };
  else headline = { kind: "empty" };

  let recentGraceDay: LocalDate | null = null;
  for (const offset of [1, 2]) {
    const date = addDays(today, -offset);
    if (days.get(date)?.status === "grace") {
      recentGraceDay = date;
      break;
    }
  }

  return {
    today,
    restToday,
    streak,
    headline,
    longest,
    graceHeld: input.precomputed?.graceHeld ?? graceBalance(days, addDays(today, 1), rules),
    recentGraceDay: recentGraceDay && diffDays(recentGraceDay, today) <= 2 ? recentGraceDay : null,
    goal: goalProgress(days, streak, input.goal, rules),
    nextMilestone: nextStreakMilestone(streak.length),
    tier: streakTier(streak.length),
  };
}
