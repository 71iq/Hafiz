/**
 * Engagement spec v4, section 2: one view of the day for every surface. describe() runs over the
 * snapshot for an instant (lib/habit/snapshot.ts now, or the projection for a planned instant) with
 * the step for that date (describeStep today, forecastStep later), the 2.3 times, the preferences
 * and the evening kind, and returns the day state, its flags and the real deadline. Every surface
 * renders from it, so one minute tells one story (2.9.1).
 */
import { addDays, diffDays, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { isStreakMilestone } from "@/lib/habit/milestones";
import { isRestDay, type RestWeekdays } from "@/lib/habit/rest-days";
import type { HabitRules } from "@/lib/habit/rules-date";
import { effectiveWeekStart, type HabitSettings } from "@/lib/habit/settings";
import type { HabitHeadline, HabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay } from "@/lib/habit/types";
import type { WirdMinimum } from "@/lib/habit/minimum";
import type { EngagementProfile, EngagementTimes } from "@/lib/engagement/clock";
import { realDeadline, type RealDeadline } from "@/lib/engagement/deadline";
import type { EveningKind } from "@/lib/engagement/evening";
import {
  deriveFacts,
  isFullDay,
  isFullWeek,
  isLifetimeMilestone,
  type EngagementFacts,
  type MonthGoalFact,
} from "@/lib/engagement/facts";
import type { StepText } from "@/lib/engagement/step";

/** 2.7 day states. */
export const DAY_STATES = [
  "DAY-EARNBACK",
  "DAY-MAKEUP",
  "DAY-DONE",
  "DAY-KEPT",
  "DAY-OFF",
  "DAY-PAUSED",
  "DAY-OPEN",
  "DAY-FRESH",
  "DAY-START",
  "DAY-NOPLAN",
] as const;
export type DayState = (typeof DAY_STATES)[number];

/** The headline kinds dayState reads: lib/habit's HabitHeadline, rest_day and start included (2.7). */
export type DayHeadline = HabitHeadline;
export type DayHeadlineKind = DayHeadline["kind"];

export type DayStateFlags = Readonly<{
  /** Plan work left today (StudyState.planLeft). */
  planLeft: number;
  /**
   * A plan is saved. The snapshot splits `start` from `empty` when it is given the plan; a snapshot
   * built without it (a projection, a test) still reads as DAY-START when a plan exists.
   */
  hasPlan: boolean;
}>;

/** dayState (2.7): a total function of the headline and its flags. */
export function dayState(headline: Pick<DayHeadline, "kind">, flags: DayStateFlags): DayState {
  const kind: DayHeadlineKind = headline.kind;
  switch (kind) {
    case "earn_back":
      return "DAY-EARNBACK";
    case "make_up_open":
      return "DAY-MAKEUP";
    case "done_today":
      return flags.planLeft > 0 ? "DAY-KEPT" : "DAY-DONE";
    case "excused_today":
    case "rest_day":
    case "kept_today":
      return "DAY-OFF";
    case "paused":
      return "DAY-PAUSED";
    case "at_risk":
      return "DAY-OPEN";
    case "fresh_start":
      return "DAY-FRESH";
    case "start":
      return "DAY-START";
    case "empty":
      return flags.hasPlan ? "DAY-START" : "DAY-NOPLAN";
  }
}

/** Headlines that 2.7 orders after rest_day (7), which a rest weekday therefore replaces. */
const AFTER_REST_DAY: ReadonlySet<DayHeadlineKind> = new Set<DayHeadlineKind>([
  "kept_today",
  "at_risk",
  "fresh_start",
  "start",
  "empty",
]);

/**
 * The headline with 2.7's rest_day applied: a rest weekday wins over every kind ordered after it.
 * The snapshot already does this when it is given the rest weekdays; this covers one built without.
 */
export function withRestDay(headline: Pick<DayHeadline, "kind">, restDay: boolean): Pick<DayHeadline, "kind"> {
  return restDay && AFTER_REST_DAY.has(headline.kind) ? { kind: "rest_day" } : headline;
}

/** DAY-FRESH's gap tier (2.7). */
export type GapTier = "short" | "7" | "14" | "30" | "quiet";

export function gapTier(gap: number | null): GapTier | null {
  if (gap === null || gap < 1) return null;
  if (gap >= 120) return "quiet";
  if (gap >= 30) return "30";
  if (gap >= 14) return "14";
  if (gap >= 7) return "7";
  return "short";
}

/** The preferences describe reads, from lib/habit/settings (engagementPrefsOf). */
export type EngagementPrefs = Readonly<{
  profile: EngagementProfile;
  /** habit_show_streak, on by default. */
  showStreak: boolean;
  /** The user chose calm evenings (D-53). */
  calmEvenings: boolean;
  /** The week start the user sees (habit_week_start or the locale default). */
  weekStart: number;
}>;

/**
 * The preferences from the synced habit settings. Calm evenings (habit_calm_evenings) are offered at
 * the 90-day check (D-53) and can be changed in Settings > Wird.
 */
export function engagementPrefsOf(
  settings: Pick<HabitSettings, "profile" | "showStreak" | "weekStart"> & Partial<Pick<HabitSettings, "calmEvenings">>,
  language: "en" | "ar",
): EngagementPrefs {
  return {
    profile: settings.profile,
    showStreak: settings.showStreak,
    calmEvenings: settings.calmEvenings ?? false,
    weekStart: effectiveWeekStart(settings, language),
  };
}

export type DescribeInput = Readonly<{
  snapshot: HabitSnapshot;
  /** The settled days the snapshot was built from. */
  days: readonly HabitDay[];
  rules: HabitRules;
  minimum: WirdMinimum;
  setupDate: LocalDate | null;
  step: StepText;
  times: EngagementTimes;
  /** Yesterday's times, for the part of the night that belongs to it. */
  yesterdayTimes: Pick<EngagementTimes, "date" | "sleepAt" | "endsAt" | "wakeAt">;
  prefs: EngagementPrefs;
  /** The evening kind stored for today (settleEveningKind), or null. */
  evening: EveningKind | null;
  now: Date;
  /** StudyState.planLeft and whether a plan is saved. */
  planLeft: number;
  hasPlan: boolean;
  /**
   * D-28: the rest weekdays in force on each date. Today is a rest day when the snapshot says so
   * or the record does; earlier rest weekdays leave the gap alone.
   */
  rest?: RestWeekdays | null;
  /** Overrides today's rest day; otherwise it follows `rest` and the snapshot. */
  restDay?: boolean;
  /** DAY-START's flag: something is memorized already (2.7). */
  hasMemorized?: boolean;
  /** Inputs later packages provide. */
  buddyKeptToday?: boolean;
  multiDevice?: boolean;
  monthGoal?: MonthGoalFact | null;
}>;

/** Flags from 2.7 that the current inputs can state. */
type EngagementFlags = Readonly<{
  /** Yesterday was made up; a made-up row for yesterday can only be written today, before C. */
  madeUpToday: boolean;
  graceUsedYesterday: boolean;
  eve: boolean;
  firstWeekDay: number | null;
  returnWeekDay: number | null;
  returnDay: boolean;
  /** Today's wird reached a streak milestone. */
  milestone: boolean;
  /** Today's wird reached a lifetime milestone. */
  lifetimeMilestone: boolean;
  fullDay: boolean;
  /** Today ends a full week (2.4 fullWeeks). */
  fullWeek: boolean;
  goalReached: boolean;
  restDay: boolean;
  hasMemorized: boolean;
  until: LocalDate | null;
  longest: number;
  gapTier: GapTier | null;
  /** DAY-DONE offApp (2.7): today was entered as done away from Hafiz. */
  offApp: boolean;
}>;

export type EngagementView = Readonly<{
  dayState: DayState;
  facts: EngagementFacts;
  flags: EngagementFlags;
  deadline: RealDeadline;
  step: StepText;
  evening: EveningKind | null;
}>;

export function describe(input: DescribeInput): EngagementView {
  const { snapshot, prefs, now } = input;
  const today = snapshot.today;
  const rest = input.rest ?? null;
  const restDay = input.restDay ?? (snapshot.headline.kind === "rest_day" || isRestDay(rest, today));
  const facts = deriveFacts({
    days: input.days,
    snapshot,
    rules: input.rules,
    setupDate: input.setupDate,
    profile: prefs.profile,
    showStreak: prefs.showStreak,
    minimum: input.minimum,
    restDay,
    restDays: rest ? (date) => isRestDay(rest, date) : undefined,
    buddyKeptToday: input.buddyKeptToday,
    multiDevice: input.multiDevice,
    monthGoal: input.monthGoal,
  });
  const headline = withRestDay(snapshot.headline, restDay);
  const dayMap = new Map(input.days.map((day) => [day.localDate, day]));
  const todayDay = dayMap.get(today);
  const yesterdayStatus = dayMap.get(addDays(today, -1))?.status;
  const doneToday = snapshot.streak.todayStatus === "done";
  const weekFirst = startOfWeek(today, prefs.weekStart);
  const evening = facts.dayOpen ? input.evening : null;
  return {
    // Recovery still runs while hidden. Once today counts, show any work left as on any other day.
    dayState: dayState(
      !prefs.showStreak && headline.kind === "earn_back" && doneToday ? { kind: "done_today" } : headline,
      { planLeft: input.planLeft, hasPlan: input.hasPlan },
    ),
    facts,
    flags: {
      madeUpToday: yesterdayStatus === "made_up",
      graceUsedYesterday: yesterdayStatus === "grace",
      eve: facts.eve,
      firstWeekDay: facts.firstWeekDay,
      returnWeekDay: facts.returnWeekDay,
      returnDay: facts.returnDay,
      // 6.5: a milestone an off-app entry reaches waits for a session end in the app, not Home or the
      // widget. A same-day session that takes the day over carries it; a later one is WP-08's.
      milestone: doneToday && !facts.offAppToday && prefs.showStreak && isStreakMilestone(snapshot.streak.length),
      lifetimeMilestone: doneToday && !facts.offAppToday && isLifetimeMilestone(facts.lifetime),
      fullDay: isFullDay(todayDay),
      fullWeek: diffDays(weekFirst, today) === 6 && isFullWeek(dayMap, weekFirst),
      goalReached: snapshot.goal?.reached ?? false,
      restDay,
      hasMemorized: input.hasMemorized ?? false,
      until: snapshot.headline.kind === "paused" ? snapshot.headline.until : null,
      longest: snapshot.longest,
      gapTier: headline.kind === "fresh_start" ? gapTier(facts.gap) : null,
      offApp: facts.offAppToday,
    },
    deadline: realDeadline({ facts, times: input.times, yesterday: input.yesterdayTimes, evening, now }),
    step: input.step,
    evening,
  };
}
