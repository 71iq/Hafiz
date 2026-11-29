import type { LocalDate } from "@/lib/habit/dates";
import type { RunRules } from "@/lib/habit/rules-date";

/** D-16: the session id prefix of a wird entered as done away from Hafiz (lib/habit/off-app.ts). */
export const OFF_APP_PREFIX = "!offapp:";

/**
 * How a local day counts toward the wird streak.
 * done: the minimum wird was recited that day.
 * made_up: the day was missed and made up before Dhuhr the next day (Muslim 747).
 * earned_back: the day was missed and restored by earn-back.
 * excused: illness, travel, menstruation or another excuse marked by the user (Bukhari 2996).
 * paused: inside a pause the user set. Keeps the streak without growing it.
 * grace: an earned grace day covered an unplanned miss.
 */
const DAY_STATUSES = ["done", "made_up", "earned_back", "excused", "paused", "grace"] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];

/** Statuses the app records. They only ever rise in precedence and are never withdrawn. */
export const EARNED_STATUSES = ["done", "made_up", "earned_back", "paused", "grace"] as const;
export type EarnedStatus = (typeof EARNED_STATUSES)[number];

export const EXCUSE_REASONS = ["illness", "travel", "menstruation", "other"] as const;
export type ExcuseReason = (typeof EXCUSE_REASONS)[number];

/** DB-02 precedence: done > made_up > earned_back > excused > paused > grace. */
export const STATUS_PRECEDENCE: Readonly<Record<DayStatus, number>> = {
  done: 6,
  made_up: 5,
  earned_back: 4,
  excused: 3,
  paused: 2,
  grace: 1,
};

/**
 * The deployed weights, which old-rule runs keep (D-02): every covered day but a paused one adds a
 * day to the streak length. Released clients (1.0.21 and older) count every run this way.
 */
export const COUNTS_TOWARD_LENGTH: Readonly<Record<DayStatus, boolean>> = {
  done: true,
  made_up: true,
  earned_back: true,
  excused: true,
  paused: false,
  grace: true,
};

/** D-02: a new-rule run counts wird days only. Grace, excused, paused and earned-back days keep it. */
const NEW_RULES_COUNT: Readonly<Record<DayStatus, boolean>> = {
  done: true,
  made_up: true,
  earned_back: false,
  excused: false,
  paused: false,
  grace: false,
};

/** Whether a day with this status adds to the length of a run counted by `rules`. */
export function countsTowardLength(status: DayStatus, rules: RunRules): boolean {
  return (rules === "old" ? COUNTS_TOWARD_LENGTH : NEW_RULES_COUNT)[status];
}

/** Days earned by recitation: they count for earn-back. */
export const RECITED_STATUSES: ReadonlySet<DayStatus> = new Set<DayStatus>(["done", "made_up"]);

/**
 * One local day of the habit, as stored. Flags are SQLite integers.
 *
 * A day has two independent parts so devices always converge (DB-02):
 * - `earned_status`, what the app recorded, which only rises in precedence;
 * - the excuse, `reason` with `excuse_updated_at`, which the user can set and withdraw (last write wins).
 * `status` is the effective status of the two, null when nothing covers the day.
 */
export type HabitDayRow = {
  local_date: LocalDate;
  status: DayStatus | null;
  earned_status: EarnedStatus | null;
  /** The live excuse, or null when the day was never excused or the excuse was withdrawn. */
  reason: ExcuseReason | null;
  /** When the excuse was last set or withdrawn. */
  excuse_updated_at: string | null;
  minimum_met: number;
  full_met: number;
  /** A long-term cycle completed this day (MST-04). The column keeps its original name, which released apps and the server use. */
  manzil_cycle_completed: number;
  source_session_id: string | null;
  /** For made_up: the latest review credited when yesterday's make-up was recorded. */
  credited_through: string | null;
  tz: string | null;
  created_at: string;
  updated_at: string;
};

export function effectiveStatus(earned: EarnedStatus | null, reason: ExcuseReason | null): DayStatus | null {
  if (reason === null) return earned;
  if (earned === null) return "excused";
  return STATUS_PRECEDENCE[earned] > STATUS_PRECEDENCE.excused ? earned : "excused";
}

/** The parts of a covered day that streak and plan logic read. */
export type HabitDay = Readonly<{
  localDate: LocalDate;
  status: DayStatus;
  fullMet: boolean;
  /**
   * D-16: the day's wird was entered as done away from Hafiz (an `!offapp:` session id on a done or
   * made-up day). Absent means false.
   */
  offApp?: boolean;
}>;

export type HabitPause = Readonly<{ start: LocalDate; end: LocalDate }>;
export type StreakGoal = Readonly<{ target: number; start: LocalDate }>;

/** The day as streak logic sees it, or null when nothing covers it. */
export function toHabitDay(row: HabitDayRow): HabitDay | null {
  if (row.status === null) return null;
  const day = { localDate: row.local_date, status: row.status, fullMet: row.full_met === 1 };
  return RECITED_STATUSES.has(row.status) && row.source_session_id?.startsWith(OFF_APP_PREFIX)
    ? { ...day, offApp: true }
    : day;
}
