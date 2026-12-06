import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import type { LifecycleState } from "@/lib/engagement/lifecycle";
import type { EngagementMetrics } from "@/lib/engagement/metrics";
import { isWirdDay } from "@/lib/engagement/facts";
import { EVENING_KINDS } from "@/lib/engagement/evening";
import type { SummarySignals } from "@/lib/engagement/summary-signals";
import {
  STUDY_EXPERIMENTS,
  studyArmsOn,
  studyDayOf,
  type OwnChoices,
  type StudyArms,
  type StudyState,
} from "@/lib/engagement/experiments";

/**
 * Engagement spec v4, 9.4 and 9.5: what leaves the device when someone sends the opt-in summary or
 * takes part in the study. Pure, so tests can show that a payload holds only these fields. Neither
 * payload carries an account ID, device ID, install salt, time zone, location, reason, listener or
 * any text the person typed: the metric figures are numbers, booleans and nulls under fixed keys,
 * and every other field is one of a few fixed values. The Edge Functions refuse anything else.
 */

export type ReportProfile = "self" | "child" | "hafiz";

/** Figures only: nested objects of numbers, booleans and nulls under short keys. */
export type FigureTree = { [key: string]: number | boolean | null | FigureTree };

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const VERSION_PATTERN = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const MAX_DEPTH = 5;

/**
 * 9.5 "rounded counts": a whole number up to 20 as it is, a larger one to the nearest 5, and a
 * fraction to two places. The study keeps whole numbers exact and fractions to three places, since
 * its day-level models need them.
 */
export function roundFigure(value: number, mode: "summary" | "study"): number {
  if (!Number.isFinite(value)) return 0;
  if (Number.isInteger(value)) return mode === "summary" && Math.abs(value) > 20 ? Math.round(value / 5) * 5 : value;
  const places = mode === "summary" ? 100 : 1000;
  return Math.round(value * places) / places;
}

/** The metric tree with rounded numbers. Text, arrays and keys outside the pattern are left out. */
export function figuresOf(value: unknown, mode: "summary" | "study", depth = 1): FigureTree {
  const out: FigureTree = {};
  if (typeof value !== "object" || value === null || Array.isArray(value) || depth > MAX_DEPTH) return out;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!KEY_PATTERN.test(key)) continue;
    if (item === null || typeof item === "boolean") out[key] = item;
    else if (typeof item === "number") out[key] = roundFigure(item, mode);
    else if (typeof item === "object" && !Array.isArray(item)) out[key] = figuresOf(item, mode, depth + 1);
  }
  return out;
}

/** The app version in the form the functions accept, or 0.0.0 when it is unknown. */
export function reportVersion(version: string | null): string {
  return version && VERSION_PATTERN.test(version) ? version : "0.0.0";
}

export type SummaryArm = Readonly<{ experiment: string; arm: string; days: number; kept: number }>;

/**
 * The summary's schema version. 2 adds `signals` (GR2-04): per-template picks and opens by week,
 * Home-card showings and taps, and link outcomes. The summary function and summary_submit still
 * accept version 1, which apps from 1.0.22 send.
 */
export const SUMMARY_VERSION = 2;

export type SummaryPayload = Readonly<{
  v: typeof SUMMARY_VERSION;
  app: string;
  locale: "en" | "ar";
  profile: ReportProfile;
  lifecycle: LifecycleState;
  metrics: FigureTree;
  arms: readonly SummaryArm[];
  signals: FigureTree;
}>;

/** 9.5: the summary, exactly as it is shown and sent. */
export function summaryPayload(
  input: Readonly<{
    version: string | null;
    locale: "en" | "ar";
    profile: ReportProfile;
    lifecycle: LifecycleState;
    metrics: EngagementMetrics;
    arms: readonly SummaryArm[];
    signals: SummarySignals;
  }>,
): SummaryPayload {
  return {
    v: SUMMARY_VERSION,
    app: reportVersion(input.version),
    locale: input.locale,
    profile: input.profile,
    lifecycle: input.lifecycle,
    metrics: figuresOf(input.metrics, "summary"),
    arms: input.arms.map(({ experiment, arm, days, kept }) => ({ experiment, arm, days, kept })),
    // The band is a fixed bound (0, 1, 7, 30, 100), so it is not rounded like a count.
    signals: {
      templates: figuresOf(input.signals.templates, "summary"),
      homeCards: figuresOf(input.signals.homeCards, "summary"),
      links: {
        ...figuresOf({ ...input.signals.links, together: null }, "summary"),
        together: input.signals.links.together,
      },
    },
  };
}

/**
 * 9.5 "experiment arms with per-arm day counts and outcomes": for a participant, the study days
 * before today in each arm and how many of them were wird days. Empty outside the study.
 */
export function summaryArms(state: StudyState | null, days: readonly HabitDay[], today: LocalDate): SummaryArm[] {
  if (!state || state.leaving) return [];
  const byDate = new Map(days.map((day) => [day.localDate, day]));
  const counts = new Map<string, { experiment: string; arm: string; days: number; kept: number }>();
  const add = (experiment: string, arm: string | null, kept: boolean) => {
    if (arm === null) return;
    const key = `${experiment}:${arm}`;
    const entry = counts.get(key) ?? { experiment, arm, days: 0, kept: 0 };
    entry.days += 1;
    if (kept) entry.kept += 1;
    counts.set(key, entry);
  };
  for (let date = state.enrolledOn; date < today; date = addDays(date, 1)) {
    const arms = studyArmsOn(state, date);
    if (!arms) continue;
    const kept = isWirdDay(byDate.get(date));
    add("phase", arms.phase, kept);
    add("voice", arms.voice, kept);
    add("expressive", arms.expressive, kept);
    add("sounds", arms.sounds, kept);
    add("fade", arms.fade, kept);
  }
  const order = ["phase", ...STUDY_EXPERIMENTS.map((entry) => entry.id)];
  return [...counts.values()].sort(
    (a, b) => order.indexOf(a.experiment) - order.indexOf(b.experiment) || a.arm.localeCompare(b.arm),
  );
}

export type DayOutcome =
  | "same_day"
  | "made_up"
  | "earned_back"
  | "grace"
  | "excused"
  | "paused"
  | "rest"
  | "missed"
  | "open";

/** How a date counted, in the study's fixed words. A covered rest weekday reads as rest. */
export function dayOutcome(day: HabitDay | undefined, date: LocalDate, today: LocalDate, restDay: boolean): DayOutcome {
  switch (day?.status) {
    case "done":
      return "same_day";
    case "made_up":
      return "made_up";
    case "earned_back":
      return "earned_back";
    case "grace":
      return "grace";
    case "excused":
      return "excused";
    case "paused":
      return restDay ? "rest" : "paused";
    default:
      return date < today ? "missed" : "open";
  }
}

/** The participant's own choices and Show my streak on one date. */
export type DayChoices = Readonly<OwnChoices & { showStreak: boolean }>;
/** DayChoices by local date, as last seen on each date the app ran. */
export type ChoiceLog = Readonly<Record<LocalDate, DayChoices>>;

/**
 * The choices in force on `date`: the last ones seen on or before it. A date the app never ran on
 * kept the values of the last date it did, since nothing could change them in between on this
 * device. Before the first entry, the first entry, and with no entry, the values now.
 */
export function choicesOnDate(log: ChoiceLog, date: LocalDate, now: DayChoices): DayChoices {
  const keys = Object.keys(log).sort();
  const best = keys.filter((key) => key <= date).pop() ?? keys[0];
  return best === undefined ? now : log[best]!;
}

/**
 * The log with today's values, keeping every entry after `keepAfter` (the last date sent) and the
 * latest one on or before it, which later dates still read.
 */
export function noteChoices(log: ChoiceLog, today: LocalDate, now: DayChoices, keepAfter: LocalDate | null): ChoiceLog {
  const next: Record<LocalDate, DayChoices> = { ...log, [today]: now };
  if (keepAfter === null) return next;
  let floor: LocalDate | null = null;
  for (const key of Object.keys(next)) if (key <= keepAfter && (floor === null || key > floor)) floor = key;
  for (const key of Object.keys(next)) if (floor !== null && key < floor) delete next[key];
  return next;
}

/**
 * The daily record's schema version. 2 adds `arms.fade` (GR2-04); the study-daily function still
 * accepts version 1 records, which have no fade key.
 */
export const STUDY_RECORD_VERSION = 2;

export type StudyRecord = Readonly<{
  v: typeof STUDY_RECORD_VERSION;
  app: string;
  locale: "en" | "ar";
  profile: ReportProfile;
  lifecycle: LifecycleState;
  study_day: number;
  arms: Readonly<{
    phase: StudyArms["phase"];
    switch_week: StudyArms["switchWeek"];
    voice: StudyArms["voice"];
    expressive: StudyArms["expressive"];
    sounds: StudyArms["sounds"];
    fade: StudyArms["fade"];
  }>;
  own: Readonly<{ calm_evenings: boolean; zayt_talks: boolean; zayt_sounds: boolean; show_streak: boolean }>;
  status: DayOutcome;
  evening: string | null;
  day: FigureTree;
  metrics: FigureTree;
}>;

/** The evening kinds the planner logs (2.5.1). Anything else, or a date without one, is null. */
const EVENING_KEYS: ReadonlySet<string> = new Set(EVENING_KINDS);

/** 9.4: one day's record, or null when the date is outside the study or the person has left. */
export function studyRecord(
  input: Readonly<{
    state: StudyState;
    date: LocalDate;
    version: string | null;
    locale: "en" | "ar";
    profile: ReportProfile;
    lifecycle: LifecycleState;
    own: OwnChoices;
    showStreak: boolean;
    status: DayOutcome;
    evening: string | null;
    /** The day's own figures (reminders, late-night opens, settings turned off on that date). */
    day: unknown;
    /** The metrics as they stood at the end of the date. */
    metrics: EngagementMetrics;
  }>,
): StudyRecord | null {
  const arms = studyArmsOn(input.state, input.date);
  const studyDay = studyDayOf(input.state, input.date);
  if (!arms || studyDay === null) return null;
  return {
    v: STUDY_RECORD_VERSION,
    app: reportVersion(input.version),
    locale: input.locale,
    profile: input.profile,
    lifecycle: input.lifecycle,
    study_day: studyDay,
    arms: {
      phase: arms.phase,
      switch_week: arms.switchWeek,
      voice: arms.voice,
      expressive: arms.expressive,
      sounds: arms.sounds,
      fade: arms.fade,
    },
    own: {
      calm_evenings: input.own.calmEvenings,
      zayt_talks: input.own.zaytTalks,
      zayt_sounds: input.own.zaytSounds,
      show_streak: input.showStreak,
    },
    status: input.status,
    evening: input.evening && EVENING_KEYS.has(input.evening) ? input.evening : null,
    day: figuresOf(input.day, "study"),
    metrics: figuresOf(input.metrics, "study"),
  };
}

/**
 * How many days after a date its status can still change, so its record waits until then. The
 * server keeps the first record it accepts for a date, since the device never sends it again.
 * - A missed day can be made up, or entered off-app, until Dhuhr the next day (STR-07, D-16), and
 *   settle covers it with grace only after that cutoff (STR-14).
 * - An excuse can be marked up to 3 days back (STR-11, EXCUSE_DAYS_BACK).
 * - An earn-back that succeeds on the last day of its window restores missed days from 3 days
 *   earlier (STR-17).
 * So a date is final on the fourth day after it. A day kept on another device that syncs later
 * than that still reaches the server as it stood.
 */
export const STUDY_SETTLED_AFTER_DAYS = 4;

/**
 * The dates still to send: from the day after the last accepted one (or the enrollment date)
 * through the last settled date, at most 14 at a time, and none past the study's last day.
 */
export function datesToUpload(state: StudyState, today: LocalDate, limit = 14): LocalDate[] {
  if (state.leaving) return [];
  const out: LocalDate[] = [];
  const lastSettled = addDays(today, -STUDY_SETTLED_AFTER_DAYS);
  let date = state.uploadedThrough ? addDays(state.uploadedThrough, 1) : state.enrolledOn;
  while (date <= lastSettled && studyDayOf(state, date) !== null && out.length < limit) {
    out.push(date);
    date = addDays(date, 1);
  }
  return out;
}

/** 9.5: once per 30 days. The next date a summary may be sent, or null when one may be sent now. */
export const SUMMARY_SPACING_DAYS = 30;

export function summaryNextDate(lastSent: LocalDate | null, today: LocalDate): LocalDate | null {
  if (!lastSent) return null;
  const next = addDays(lastSent, SUMMARY_SPACING_DAYS);
  return next > today ? next : null;
}
