/**
 * Engagement spec v4, 2.4 monthGoal, D-36 and D-54: the month ring. A share of the month's planned
 * days (not rest, excused or paused) as wird days. When it can no longer fill, the target goes and
 * the ring shows the count, and from the next day Home offers "finish strong" once: k of the last m
 * planned days, k = ceil(0.8 × m). Never shown as failed; a month that ends unmet just ends.
 *
 * Pure: the caller passes the settled days, the set-aside predicate (rest weekdays and the pause) and
 * the adjusted Hijri date (lib/notifications/ramadan.ts hijriDateOf with habit_hijri_offset).
 */
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { isRestDay } from "@/lib/habit/rest-days";
import { effectiveMonthCalendar, type HabitSettings, type MonthCalendar } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import { isWirdDay, planStartOf, type MonthGoalFact } from "@/lib/engagement/facts";
import { hijriDateOf, type HijriDate } from "@/lib/notifications/ramadan";

/** D-54: finish strong asks for 80 percent of the planned days left. */
const FINISH_SHARE = 0.8;
/** 8.3: {{m}} is at least 3, so finish strong is not offered with fewer planned days left. */
const FINISH_MIN_DAYS = 3;
/** 8.3 home.month.close: the need is shown from 5 days. */
export const MONTH_CLOSE_NEED = 5;

export type MonthGoal = Readonly<{
  /** A stable id per month: `g:2026-12` or `h:1448-06`. */
  id: string;
  calendar: MonthCalendar;
  /** 1 to 12 in the month's own calendar. */
  month: number;
  year: number;
  first: LocalDate;
  last: LocalDate;
  percent: number;
  planned: number;
  target: number;
  /** Wird days in the month through today. */
  count: number;
  /** Wird days still needed, 0 once met. */
  need: number;
  met: boolean;
  stillPossible: boolean;
  /** Planned days left from today (today included while it is open), for finish strong. */
  left: number;
  /** D-54 sized now: k of the last m planned days, while the goal cannot fill. */
  finishStrong: Readonly<{ k: number; m: number }> | null;
  /** Today is the month's first day (home.month.new). */
  firstDay: boolean;
}>;

export type MonthGoalInput = Readonly<{
  days: readonly HabitDay[];
  today: LocalDate;
  /** habit_month_goal: a percent, or null when the ring is off. */
  percent: number | null;
  calendar: MonthCalendar;
  /** The adjusted Hijri date of a local date, or null where the device has no Hijri calendar. */
  hijri: (date: LocalDate) => HijriDate | null;
  /** A rest weekday or a paused date (an active pause, including dates ahead). */
  setAside: (date: LocalDate) => boolean;
  /**
   * The plan start (the setup date, else the first habit day). Days before it were never planned,
   * so a user who starts mid-month is not counted as missing the days before.
   */
  start?: LocalDate | null;
  /** Yesterday while its make-up is open: not a wird day yet, but it can still become one. */
  makeUpDate?: LocalDate | null;
}>;

type Span = Readonly<{ id: string; month: number; year: number; first: LocalDate; last: LocalDate }>;

function gregorianSpan(today: LocalDate): Span {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const first = `${today.slice(0, 7)}-01`;
  const daysIn = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    id: `g:${today.slice(0, 7)}`,
    month,
    year,
    first,
    last: addDays(first, daysIn - 1),
  };
}

function hijriSpan(today: LocalDate, hijri: (date: LocalDate) => HijriDate | null): Span | null {
  const now = hijri(today);
  if (!now) return null;
  const same = (date: LocalDate) => {
    const other = hijri(date);
    return other !== null && other.year === now.year && other.month === now.month;
  };
  // Jump straight to the estimated 1st of the Hijri month using now.day, then verify boundary.
  let first = now.day >= 1 && now.day <= 30 ? addDays(today, -(now.day - 1)) : today;
  if (!same(first)) first = today;
  for (let step = 0; step < 31 && same(addDays(first, -1)); step += 1) first = addDays(first, -1);
  // Hijri months are 29 or 30 days; jump to day 29 and step at most 1-2 days.
  let last = addDays(first, 28);
  if (!same(last)) last = today;
  for (let step = 0; step < 31 && same(addDays(last, 1)); step += 1) last = addDays(last, 1);
  return { id: `h:${now.year}-${String(now.month).padStart(2, "0")}`, month: now.month, year: now.year, first, last };
}

/** The month ring for today, or null while the goal is off. Gregorian when the device has no Hijri calendar. */
export function monthGoalOf(input: MonthGoalInput): MonthGoal | null {
  if (input.percent === null) return null;
  const span = (input.calendar === "hijri" ? hijriSpan(input.today, input.hijri) : null) ?? gregorianSpan(input.today);
  const calendar: MonthCalendar = span.id.startsWith("h:") ? "hijri" : "gregorian";
  // Only days inside [span.first, span.last] are read below; avoid allocating a full-history Map.
  const byDate = new Map<LocalDate, HabitDay>();
  for (let i = 0; i < input.days.length; i += 1) {
    const day = input.days[i];
    if (day.localDate >= span.first && day.localDate <= span.last) {
      byDate.set(day.localDate, day);
    }
  }
  let planned = 0;
  let count = 0;
  let left = 0;
  let makeUp = 0;
  const length = diffDays(span.first, span.last) + 1;
  for (let offset = 0; offset < length; offset += 1) {
    const date = addDays(span.first, offset);
    if (input.start && date < input.start) continue;
    const day = byDate.get(date);
    const wird = isWirdDay(day);
    // A wird done on a rest day is a normal wird day (6.2), so it is planned and counted.
    const setAside = !wird && (day?.status === "excused" || day?.status === "paused" || input.setAside(date));
    if (setAside) continue;
    planned += 1;
    if (wird && date <= input.today) count += 1;
    else if (date >= input.today) left += 1;
    else if (date === input.makeUpDate) makeUp += 1;
  }
  const target = Math.ceil((input.percent / 100) * planned);
  const met = count >= target;
  const stillPossible = met || count + left + makeUp >= target;
  return {
    ...span,
    calendar,
    percent: input.percent,
    planned,
    target,
    count,
    need: Math.max(0, target - count),
    met,
    stillPossible,
    left,
    finishStrong: stillPossible || left < FINISH_MIN_DAYS ? null : { k: Math.ceil(FINISH_SHARE * left), m: left },
    firstDay: input.today === span.first,
  };
}

/** The settings the month ring reads. */
export type MonthGoalSettings = Pick<
  HabitSettings,
  "monthGoal" | "monthCalendar" | "hijriOffset" | "restWeekdays" | "pause" | "setupDate"
>;

/**
 * The month ring for a date from the synced settings (D-36), with the D-32 Hijri adjustment and
 * the days the month sets aside. Home, session end, the widget and the reminder planner share it,
 * so each surface words the same month evening (2.5.1, 2.9.1).
 */
export function monthGoalForSettings(
  input: Readonly<{
    days: readonly HabitDay[];
    date: LocalDate;
    settings: MonthGoalSettings;
    language: "en" | "ar";
    hijri?: (date: LocalDate) => HijriDate | null;
    /**
     * Overrides the stored setup date. Either way the plan starts on planStartOf, the same
     * date the first-week facts use, so every surface counts the same month.
     */
    setupDate?: LocalDate | null;
    /** Yesterday while its make-up is open. */
    makeUpDate?: LocalDate | null;
  }>,
): MonthGoal | null {
  const { settings } = input;
  const start = planStartOf(input.setupDate !== undefined ? input.setupDate : settings.setupDate, input.days);
  const hijriOf = input.hijri ?? hijriDateOf;
  const hijri = (date: LocalDate) => hijriOf(addDays(date, settings.hijriOffset));
  const pause = settings.pause;
  return monthGoalOf({
    days: input.days,
    today: input.date,
    percent: settings.monthGoal,
    calendar: effectiveMonthCalendar(settings, input.language, hijri(input.date) !== null),
    hijri,
    setAside: (date) =>
      isRestDay(settings.restWeekdays, date) || (pause !== null && date >= pause.start && date <= pause.end),
    start: start ?? input.date,
    makeUpDate: input.makeUpDate ?? null,
  });
}

/**
 * The month fact for one date's facts, from the days settled through that instant. The planner and
 * the widget timeline take it as an input so their forecasts word the same month evening.
 */
export type MonthGoalLookup = (
  days: readonly HabitDay[],
  date: LocalDate,
  makeUpDate: LocalDate | null,
) => MonthGoal | null;

/** What the evening kind reads (2.5.1 month). */
export function monthGoalFact(goal: MonthGoal | null): MonthGoalFact | null {
  return goal
    ? { on: true, stillPossible: goal.stillPossible && !goal.met, need: goal.need, filledNow: goal.met && goal.count === goal.target }
    : null;
}

/** D-54: the accepted finish-strong sub-goal for a month, kept on this device. */
export type FinishStrongChoice = Readonly<{ month: string; from: LocalDate; k: number; m: number; accepted: boolean }>;

/** Wird days on or after the finish-strong start, through today. */
export function finishStrongCount(days: readonly HabitDay[], choice: FinishStrongChoice, today: LocalDate): number {
  return days.filter((day) => day.localDate >= choice.from && day.localDate <= today && isWirdDay(day)).length;
}

/**
 * D-54 "from the next day Home offers once": the goal could not fill yesterday either, within the
 * same month, and no choice is stored for this month yet. The card shows the question on one date
 * only (the `month.finish:` once-note, lib/engagement/home-card.ts).
 */
export function finishStrongOffered(
  today: MonthGoal | null,
  yesterday: MonthGoal | null,
  choice: FinishStrongChoice | null,
): boolean {
  if (!today || today.stillPossible || today.finishStrong === null) return false;
  if (choice && choice.month === today.id) return false;
  return yesterday !== null && yesterday.id === today.id && !yesterday.stillPossible;
}
