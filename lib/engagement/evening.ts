/**
 * Engagement spec v4, 2.5.1 and D-47: one evening kind per open evening, read by every surface.
 */
import type { EngagementFacts } from "@/lib/engagement/facts";

/** In priority order. */
export const EVENING_KINDS = [
  "firstWeek",
  "calm",
  "streakStake",
  "buddy",
  "milestone",
  "month",
  "graceStake",
  "gain",
] as const;
export type EveningKind = (typeof EVENING_KINDS)[number];

/** Kinds whose evening is eager from min(V, R_day − 2 h) (D-48). */
export function isStakeKind(kind: EveningKind | null): kind is "streakStake" | "graceStake" {
  return kind === "streakStake" || kind === "graceStake";
}

const STREAK_STAKE_CAP = 4;
const GRACE_STAKE_CAP = 2;
const CAP_WINDOW = 7;
const REPEAT_RUN = 3;
/** Kinds 4 to 8 are skipped after 3 evenings in a row when a later kind is eligible. */
const SKIPPABLE: ReadonlySet<EveningKind> = new Set<EveningKind>(["buddy", "milestone", "month", "graceStake", "gain"]);

export type EveningFacts = Pick<
  EngagementFacts,
  | "dayOpen"
  | "firstWeekEvening"
  | "child"
  | "streakAtStake"
  | "graceAtStake"
  | "graceStakeReal"
  | "buddyKeptToday"
  | "milestoneIn"
  | "monthGoal"
  | "showStreak"
> &
  Readonly<{
    /** The user chose calm evenings (D-53). */
    calmEvenings?: boolean;
  }>;

/**
 * The kinds of the previous evenings, oldest first, newest last. null is a date without an open
 * evening. Only the last 7 are read.
 */
export type EveningHistory = readonly (EveningKind | null)[];

/** Whether a kind's own condition holds, without the caps and the repeat rule. */
export function kindHolds(kind: EveningKind, facts: EveningFacts): boolean {
  switch (kind) {
    case "firstWeek":
      return facts.firstWeekEvening;
    case "calm":
      return facts.child || (facts.calmEvenings ?? false);
    case "streakStake":
      return facts.showStreak && facts.streakAtStake;
    case "buddy":
      return !facts.child && facts.buddyKeptToday;
    case "milestone":
      return facts.milestoneIn >= 1 && facts.milestoneIn <= 3;
    case "month":
      return (
        !!facts.monthGoal?.on && facts.monthGoal.stillPossible && facts.monthGoal.need >= 1 && facts.monthGoal.need <= 5
      );
    case "graceStake":
      return facts.showStreak && facts.graceAtStake && facts.graceStakeReal;
    case "gain":
      return true;
  }
}

function countIn(history: EveningHistory, kind: EveningKind): number {
  return history.slice(-CAP_WINDOW).filter((entry) => entry === kind).length;
}

/** Eligible kinds in priority order, after the 4-in-7 and 2-in-7 caps. */
function eligibleKinds(facts: EveningFacts, history: EveningHistory): EveningKind[] {
  return EVENING_KINDS.filter((kind) => {
    if (!kindHolds(kind, facts)) return false;
    if (kind === "streakStake") return countIn(history, kind) < STREAK_STAKE_CAP;
    if (kind === "graceStake") return countIn(history, kind) < GRACE_STAKE_CAP;
    return true;
  });
}

/**
 * The evening kind for an open evening, or null when no evening is open tonight (today is not
 * DAY-OPEN: done, excused, paused, a rest day, a fresh start or yesterday's make-up). The first eligible kind wins; a kind from 4 to 8 chosen on each of the last 3 evenings
 * gives way to the next eligible kind, so no adult evening repeats one gist four times running.
 */
export function eveningKind(facts: EveningFacts, history: EveningHistory = []): EveningKind | null {
  if (!facts.dayOpen) return null;
  const eligible = eligibleKinds(facts, history);
  const first = eligible[0];
  const recent = history.slice(-REPEAT_RUN);
  const repeated = recent.length === REPEAT_RUN && recent.every((entry) => entry === first);
  if (SKIPPABLE.has(first) && repeated && eligible.length > 1) return eligible[1];
  return first;
}

/** The kind as stored for a date (engagement_log, WP-18), with whether the evening cue went out. */
export type StoredEveningKind = Readonly<{ kind: EveningKind | null; publishedAt: Date | null }>;

/**
 * P-17: every replan for today reads the stored kind. Before the evening cue goes out the kind
 * follows the facts, so the buddy kind can still be chosen at the last replan before V. Once the cue
 * is out, the stored kind holds for the rest of the evening while its own condition still holds,
 * so the push, the widget and Home keep one story; a fact that makes it false (the day done, a grace
 * day synced from another device) ends it, so no surface states a stake that is gone.
 */
export function settleEveningKind(
  stored: StoredEveningKind | null,
  facts: EveningFacts,
  history: EveningHistory,
  now: Date,
): EveningKind | null {
  const fresh = eveningKind(facts, history);
  if (!stored || stored.kind === null || stored.publishedAt === null) return fresh;
  if (now.getTime() < stored.publishedAt.getTime()) return fresh;
  if (!facts.dayOpen || !kindHolds(stored.kind, facts)) return fresh;
  return stored.kind;
}
