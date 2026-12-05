/**
 * GR2-02: a moment that was earned but never shown comes back once. A session end that closed before
 * its card filled recorded nothing, and the synced habit_celebrated_* keys are written only once a
 * card has rendered, so an unrecorded milestone, khatm, first grace day or full week from the last 7
 * days is still owed. The next session end shows it, or Home does, whichever comes first, and then
 * records its key. This is the off-app late path of 6.5 and 5.5 (an off-app entry's milestone waits
 * for the next session end), widened to every wird day.
 *
 * Pure over the days, the recorded keys and the khatm read, so the session end and Home agree.
 */
import type { CopyValues } from "@/lib/engagement/copy";
import { graceEarnedOn, isFullWeek, isLifetimeMilestone, isWirdDay, lifetimeThrough } from "@/lib/engagement/facts";
import { addDays, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { isStreakMilestone } from "@/lib/habit/milestones";
import type { HabitRules } from "@/lib/habit/rules-date";
import { celebratedKey } from "@/lib/habit/settings";
import { runLengthEndingOn, runStartOn, type DayMap } from "@/lib/habit/streak";
import type { HabitDay } from "@/lib/habit/types";

/** 5.5: a moment is owed for this many days, today included. */
export const MISSED_MOMENT_DAYS = 7;
/** 6.5 khatm: the synced key that marks the whole Quran memorized as celebrated (or already held). */
export const KHATM_KEY = celebratedKey("khatm", "memorized");
/** GR1-06: the first grace day earned gets its own moment once per account, then the line alone. */
export const GRACE_MOMENT_KEY = celebratedKey("grace", "first");
/** A full week no surface could show is owed by its own synced key (2.4 fullWeeks). */
export function fullWeekKey(weekFirst: LocalDate): string {
  return celebratedKey(`week${weekFirst}`, "full");
}
/** A full week inside the first 7 wird days belongs to the first week's own lines (7.2). */
const FIRST_WEEK_DAYS = 7;

export type MissedMoment =
  | Readonly<{ kind: "khatm"; key: string }>
  | Readonly<{ kind: "streak"; key: string; date: LocalDate; days: number; offApp: boolean }>
  | Readonly<{ kind: "lifetime"; key: string; date: LocalDate; value: number; offApp: boolean }>
  | Readonly<{ kind: "grace"; key: string; date: LocalDate }>
  | Readonly<{ kind: "week"; key: string; date: LocalDate }>;

export type MissedMomentInput = Readonly<{
  days: readonly HabitDay[];
  today: LocalDate;
  rules: HabitRules;
  /** D-17: with the streak hidden no streak milestone or grace day is named. */
  showStreak: boolean;
  celebrated: ReadonlySet<string>;
  /** The run today continues (overview.streak.startDay); a milestone of an ended run is not owed. */
  runStart: LocalDate | null;
  /** The user's effective week start (STR-28). */
  weekStart: number;
  /** isFullHafiz first held within the window on an undeclared plan, and KHATM_KEY is absent. */
  khatm: boolean;
  /** Off-app days count only at a session end (2.9 DAY-DONE offApp): Home passes false. */
  offApp: boolean;
  /** Keys the caller celebrates itself, so they are not owed twice. */
  skip?: ReadonlySet<string>;
}>;

/**
 * The owed moments, at most one of each kind, rarest first: the khatm, the largest streak milestone
 * of today's run, the largest lifetime milestone, the latest first grace day and the latest full week.
 */
export function missedMoments(input: MissedMomentInput): readonly MissedMoment[] {
  const { today, rules, celebrated } = input;
  const skip = input.skip ?? new Set<string>();
  const fresh = (key: string) => !celebrated.has(key) && !skip.has(key);
  const map: DayMap = new Map(input.days.map((day) => [day.localDate, day]));
  const oldest = addDays(today, -MISSED_MOMENT_DAYS);
  const inWindow = (date: LocalDate) => date > oldest && date <= today;
  const counted = (day: HabitDay) => isWirdDay(day) && (input.offApp || !day.offApp);

  const moments: MissedMoment[] = [];
  if (input.khatm && fresh(KHATM_KEY)) moments.push({ kind: "khatm", key: KHATM_KEY });

  let streak: Extract<MissedMoment, { kind: "streak" }> | null = null;
  let lifetime: Extract<MissedMoment, { kind: "lifetime" }> | null = null;
  let grace: Extract<MissedMoment, { kind: "grace" }> | null = null;
  let week: Extract<MissedMoment, { kind: "week" }> | null = null;
  for (const day of input.days) {
    if (!inWindow(day.localDate) || !counted(day)) continue;
    const date = day.localDate;
    const offApp = day.offApp === true;
    const start = runStartOn(map, date);
    if (input.showStreak && start !== null && start === input.runStart) {
      const length = runLengthEndingOn(map, date, rules);
      const key = celebratedKey(start, length);
      if (isStreakMilestone(length) && fresh(key) && (streak === null || length > streak.days)) {
        streak = { kind: "streak", key, date, days: length, offApp };
      }
      // A run's first day earns no grace (its start is a fresh run, said by Home's once-note).
      if (date !== start && fresh(GRACE_MOMENT_KEY) && graceEarnedOn(input.days, date, rules)) {
        if (grace === null || date > grace.date) grace = { kind: "grace", key: GRACE_MOMENT_KEY, date };
      }
    }
    const through = lifetimeThrough(map, date);
    const lifeKey = celebratedKey("life", through);
    if (isLifetimeMilestone(through) && fresh(lifeKey) && (lifetime === null || through > lifetime.value)) {
      lifetime = { kind: "lifetime", key: lifeKey, date, value: through, offApp };
    }
    // A full week closes on its seventh day, from the user's week start, after the first week.
    const weekFirst = startOfWeek(date, input.weekStart);
    if (addDays(weekFirst, 6) === date && lifetimeThrough(map, addDays(weekFirst, -1)) >= FIRST_WEEK_DAYS) {
      const key = fullWeekKey(weekFirst);
      if (fresh(key) && isFullWeek(map, weekFirst) && (week === null || date > week.date)) {
        week = { kind: "week", key, date };
      }
    }
  }
  for (const moment of [streak, lifetime, grace, week]) if (moment) moments.push(moment);
  return moments;
}

export type MomentLine = Readonly<{ key: string; text: string }>;

/** What Home shows for the owed moments (GR2-02), and the keys it records once shown. */
export type HomeMoment = Readonly<{
  /** A milestone, first grace day or full week: a card with its title and lines. Null for a khatm alone. */
  card: Readonly<{ title: MomentLine; lines: readonly MomentLine[] }> | null;
  /** 6.5 khatm: its own screen, with the du'a apart (D-23). */
  khatm: Readonly<{ title: MomentLine; dua: MomentLine | null }> | null;
  keys: readonly string[];
  /**
   * GR3: the streak milestone the card celebrates, or null. Home's old achievement notice for the same
   * run (streak_3 to streak_N) gives way to it, so the milestone is celebrated once.
   */
  streakDays: number | null;
}>;

/**
 * GR2-02: Home's words for the owed moments. A milestone of an earlier day names that day
 * ("On Tuesday, your streak reached 30 days!"); one of today says "A new milestone!", since the streak
 * card already names today's count. Each count is said once; a first grace day and a full week are
 * lines under it, or the title when no milestone is owed.
 */
export function homeMomentOf(
  moments: readonly MissedMoment[],
  input: Readonly<{
    today: LocalDate;
    graceHeld: number;
    render: (key: string, values?: CopyValues) => string | null;
    weekdayOf: (date: LocalDate) => string;
  }>,
): HomeMoment | null {
  if (moments.length === 0) return null;
  const line = (key: string, values: CopyValues = {}): MomentLine | null => {
    const text = input.render(key, values);
    return text === null ? null : { key, text };
  };
  const said = new Set<number>();
  const milestoneLine = (moment: MissedMoment): MomentLine | null => {
    if (moment.kind !== "streak" && moment.kind !== "lifetime") return null;
    const count = moment.kind === "streak" ? moment.days : moment.value;
    if (said.has(count)) return null;
    said.add(count);
    if (moment.date === input.today) return line("se.milestone.plain");
    const weekday = input.weekdayOf(moment.date);
    return moment.kind === "streak"
      ? line("se.late.streak", { days: moment.days, weekday })
      : line("se.late.lifetime", { lifetime: moment.value, weekday });
  };
  const lines: MomentLine[] = [];
  let khatm: HomeMoment["khatm"] = null;
  for (const moment of moments) {
    if (moment.kind === "khatm") {
      const title = line("se.khatm.memorized");
      if (title) khatm = { title, dua: line("se.khatm.dua") };
      continue;
    }
    const entry =
      moment.kind === "grace"
        ? line("se.graceEarned", { g: input.graceHeld })
        : moment.kind === "week"
          ? line("se.week")
          : milestoneLine(moment);
    // Two milestones of today both read "A new milestone!": one is enough.
    if (entry && !lines.some((shown) => shown.text === entry.text)) lines.push(entry);
  }
  const [title, ...rest] = lines;
  const streak = moments.find((moment) => moment.kind === "streak");
  return {
    card: title ? { title, lines: rest } : null,
    khatm,
    keys: moments.map((moment) => moment.key),
    streakDays: title && streak?.kind === "streak" ? streak.days : null,
  };
}
