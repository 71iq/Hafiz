/**
 * Engagement spec v4, 2.5: the real deadline. The only place that decides urgency: what is at stake,
 * when it ends, how it can still be recovered, the phase of the day and how far a surface may
 * escalate. No countdown: surfaces name clock times only (D-60).
 */
import { parseDateDays } from "@/lib/habit/dates";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { EngagementTimes } from "@/lib/engagement/clock";
import { isStakeKind, type EveningKind } from "@/lib/engagement/evening";
import type { AfterDeadline, EngagementFacts, Stake, Target } from "@/lib/engagement/facts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const expressionWindows = [
  [HOUR, ["flustered", "panicked", "dashing", "frazzled"], 1],
  [2 * HOUR, ["startled", "anxious", "hourglass", "braced", "jolted"], 2],
  [4 * HOUR, ["wistful", "worried", "droopy", "peeking", "uneasy"], 1],
] as const;

/** Both Home and the widget must wake at each expression change, even on a quiet evening. */
export function expressionBoundaries(times: EngagementTimes): number[] {
  return expressionWindows.flatMap(([window]) => [
    times.sleepDayAt.getTime() - window,
    times.cutoffToday.getTime() - window,
  ]);
}

/** A face follows the actual opportunity to avoid a hold or restart. Wording and
 * the lamp still follow the ordinary escalation rules for each profile. */
export function deadlineExpression(
  facts: Pick<EngagementFacts, "afterDeadline" | "child">,
  snapshot: Pick<HabitSnapshot, "headline" | "restToday" | "streak">,
  times: EngagementTimes,
  at: Date,
) {
  if (facts.child) return null;
  if (facts.afterDeadline !== "hold" && facts.afterDeadline !== "restart") return null;
  if (snapshot.restToday || snapshot.streak.todayStatus !== null) return null;
  const { kind } = snapshot.headline;
  if (kind !== "at_risk" && kind !== "make_up_open") return null;
  const cutoff = kind === "make_up_open" ? times.cutoffToday : times.sleepDayAt;
  const left = cutoff.getTime() - at.getTime();
  if (left <= 0) return null;
  // Stable across languages, reloads and launcher sizes. Each stride visits the
  // full cast before repeating. A make-up uses a different face on the same date.
  const band = expressionWindows.find(([window]) => left <= window);
  if (!band) return null;
  const [, faces, stride] = band;
  const index = parseDateDays(times.date) * stride + (kind === "make_up_open" ? 1 : 0);
  return faces[index % faces.length];
}

/** Phases while today is the target, and while yesterday's make-up is. */
export type TodayPhase = "morning" | "sitting" | "day" | "evening" | "eager" | "last" | "rest";
export type MakeUpPhase = "makeup" | "makeupEager" | "makeupLast";
export type Phase = TodayPhase | MakeUpPhase;

/** How far a surface may go: steady, eager (the eager face and level), or ready (the still in `last`). */
export type Escalation = "steady" | "eager" | "ready";

export type RealDeadline = Readonly<{
  target: Target | null;
  /** E for today, C for yesterday. */
  endsAt: Date | null;
  /**
   * Today's wird can still be made up until tomorrow's C, at the cost of makeUpStep, while yesterday
   * is kept. Null for yesterday's make-up, and when there is no run to make up into.
   */
  recoverableUntil: Date | null;
  stake: Stake;
  afterDeadline: AfterDeadline | null;
  phase: Phase | null;
  /** min(V, R_day − 2 h) on stake evenings, else R_day − 2 h (D-48). */
  eagerStartsAt: Date;
  escalation: Escalation;
  /** A line may name the streak ending (P-04): streakAtStake, in `last` or from C − 90 min. */
  lossWords: boolean;
  /** A line may name the grace day a miss would spend (P-04, D-33). */
  graceStakeWords: boolean;
  /** The opt-in bedtime reminder may fire now (3.3): streakAtStake today, never for a child, by L. */
  bedtime: boolean;
  /**
   * The night after E belongs to yesterday when R is after midnight (D-42): this is that date, and a
   * session now is "Counted for {{weekday}}" when it makes yesterday up. Null otherwise.
   */
  nightOf: string | null;
  /** No line names "today" between E and W of a night that belongs to yesterday (2.3). */
  namesToday: boolean;
}>;

export type DeadlineInput = Readonly<{
  facts: Pick<EngagementFacts, "target" | "stake" | "afterDeadline" | "yesterdayKept" | "child">;
  times: EngagementTimes;
  /** Yesterday's times, for the night that belongs to it. */
  yesterday: Pick<EngagementTimes, "date" | "sleepAt" | "endsAt" | "wakeAt">;
  evening: EveningKind | null;
  now: Date;
}>;

function ms(at: Date): number {
  return at.getTime();
}

function plusMinutes(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE);
}

export function eagerStartOf(times: EngagementTimes, evening: EveningKind | null): Date {
  const twoHoursBefore = plusMinutes(times.sleepDayAt, -120);
  const v = times.eveningAt;
  if (isStakeKind(evening) && v && ms(v) < ms(twoHoursBefore)) return v;
  return twoHoursBefore;
}

/** 2.5 phase while today is open. Precedence: rest, last, eager, evening, sitting, day, morning. */
export function todayPhase(times: EngagementTimes, evening: EveningKind | null, now: Date): TodayPhase {
  const at = ms(now);
  const rday = ms(times.sleepDayAt);
  const eager = ms(eagerStartOf(times, evening));
  if (at >= rday) return "rest";
  if (at >= rday - HOUR) return "last";
  if (at >= eager) return "eager";
  if (at >= rday - 5 * HOUR) return "evening";
  const anchor = ms(times.anchorAt);
  if (at >= anchor && at < anchor + 2 * HOUR) return "sitting";
  if (at >= anchor) return "day";
  return "morning";
}

/** 2.5 phase while yesterday's make-up is open, up to C. */
export function makeUpPhase(times: EngagementTimes, now: Date): MakeUpPhase {
  const cutoff = ms(times.cutoffToday);
  if (ms(now) >= cutoff - HOUR) return "makeupLast";
  if (ms(now) >= cutoff - 3 * HOUR) return "makeupEager";
  return "makeup";
}

export function realDeadline(input: DeadlineInput): RealDeadline {
  const { facts, times, yesterday, evening, now } = input;
  const at = ms(now);
  const { target, stake } = facts;
  const lateNight =
    ms(yesterday.sleepAt) > ms(yesterday.endsAt) && at >= ms(yesterday.endsAt) && at < ms(yesterday.sleepAt);
  const inYesterdaysNight =
    ms(yesterday.sleepAt) > ms(yesterday.endsAt) && at >= ms(yesterday.endsAt) && at < ms(yesterday.wakeAt);
  const eagerStartsAt = eagerStartOf(times, evening);
  const base = {
    target,
    stake,
    afterDeadline: facts.afterDeadline,
    eagerStartsAt,
    nightOf: lateNight && target === "yesterday" ? yesterday.date : null,
    namesToday: !inYesterdaysNight,
  };

  if (target === "yesterday") {
    const phase = makeUpPhase(times, now);
    const streak = stake === "streak";
    return {
      ...base,
      endsAt: times.cutoffToday,
      recoverableUntil: null,
      phase,
      escalation: streak && phase === "makeupLast" ? "ready" : streak && phase === "makeupEager" ? "eager" : "steady",
      lossWords: streak && at >= ms(times.cutoffToday) - 90 * MINUTE,
      graceStakeWords: stake === "grace",
      bedtime: false,
    };
  }

  if (target === "today") {
    const phase = todayPhase(times, evening, now);
    const stakeKind = isStakeKind(evening);
    let escalation: Escalation = "steady";
    if (phase !== "rest" && stake !== "none") {
      if (phase === "last" && stake === "streak") escalation = "ready";
      else if (stakeKind && at >= ms(eagerStartsAt)) escalation = "eager";
    }
    return {
      ...base,
      endsAt: times.endsAt,
      recoverableUntil: facts.yesterdayKept ? times.cutoffTomorrow : null,
      phase,
      escalation,
      lossWords: stake === "streak" && phase === "last",
      // From the eager start, which is V, or R_day − 2 h when V is dropped near the morning cue.
      graceStakeWords: stake === "grace" && evening === "graceStake" && at >= ms(eagerStartsAt),
      bedtime: stake === "streak" && !facts.child && at <= ms(times.bedtimeAt),
    };
  }

  return {
    ...base,
    endsAt: null,
    recoverableUntil: null,
    phase: null,
    escalation: "steady",
    lossWords: false,
    graceStakeWords: false,
    bedtime: false,
  };
}

/**
 * The stake today's main line names at `now` (2.9 DAY-OPEN): the grace day a miss would spend, the
 * streak on a stake evening or in `last`, or none. Only while today can still be made up tomorrow
 * (recoverableUntil), since both lines name that cost and its cutoff. Home's streak card and the
 * reminders read this one rule, so a deadline one shows is never hidden by the other (GR2-01).
 */
export function stakeLine(deadline: RealDeadline, evening: EveningKind | null, now: Date): "grace" | "streak" | null {
  if (deadline.target !== "today" || deadline.phase === "rest" || !deadline.recoverableUntil) return null;
  if (deadline.graceStakeWords) return "grace";
  const stakeEvening = evening === "streakStake" && ms(now) >= ms(deadline.eagerStartsAt);
  if (deadline.stake === "streak" && (stakeEvening || deadline.phase === "last")) return "streak";
  return null;
}
