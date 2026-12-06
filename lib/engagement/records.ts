/**
 * Engagement spec v4, 6.6 Records and D-04: the counts on Progress that only rise. Wird days and the
 * longest streak already come from the habit overview; this adds full weeks (2.4), months with the
 * goal met (D-36) and the wird days of the current Hijri year (6.1 "this year").
 *
 * Months met are the synced celebration keys session end writes when a ring fills
 * (`habit_celebrated_<monthId>_met`, 6.5), so a later change of the goal's share never takes back a
 * celebrated month, plus every ended month since the plan start whose synced habit days met the goal
 * (GR1-01): months before the month goal existed, or met on a device that never showed the session
 * end, were never celebrated. The current month counts once it is met. Months are counted in one
 * calendar, the one the ring uses now: a celebrated month from the other calendar (the UI language
 * or habit_month_calendar changed since) counts as the month its first day falls in, so a Hijri
 * month and the Gregorian months it overlaps are not counted twice.
 *
 * M-20 (9.1) needs one device-only `month` row per ended month with whether its ring filled;
 * recordEndedMonth writes it the first time Home loads in a new month.
 */
import type { DatabaseExecutor } from "@/lib/database/types";
import { countFullWeeks, isWirdDay, planStartOf } from "@/lib/engagement/facts";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import { monthGoalForSettings, type MonthGoal, type MonthGoalSettings } from "@/lib/engagement/month";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { CELEBRATED_PREFIX, type MonthCalendar } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import type { HijriDate } from "@/lib/notifications/ramadan";

/** A month goal celebration key: `habit_celebrated_g:2026-12_met` or `habit_celebrated_h:1448-06_met`. */
const MONTH_MET_KEY = new RegExp(`^${CELEBRATED_PREFIX}([gh]:\\d{4}-\\d{2})_met$`);

/** The month ids whose ring filled, from the celebration keys. */
export function monthsMetFrom(celebrated: Iterable<string>): ReadonlySet<string> {
  const months = new Set<string>();
  for (const key of celebrated) {
    const match = MONTH_MET_KEY.exec(key);
    if (match) months.add(match[1]);
  }
  return months;
}

export type MonthsMet = Readonly<{
  /** The months met: celebrated ones, ended ones that met the goal and the current one once met. */
  ids: ReadonlySet<string>;
  /** Months since the plan start that ended with at least one planned day. */
  ended: number;
  /** The share the ended months are judged by, or null while the goal is off. */
  percent: number | null;
}>;

/** A guard: no plan reaches back further than this many months. */
const MONTHS_BACK_MAX = 600;

/**
 * The celebrated month ids in the calendar the ring uses today (GR1-01). A celebrated id from the other
 * calendar becomes the id of the month its first day falls in. One the device cannot place (no Hijri
 * calendar here) is kept as it is.
 */
function celebratedInOneCalendar(
  input: Readonly<{
    today: LocalDate;
    celebrated: Iterable<string>;
    settings: MonthGoalSettings;
    language: "en" | "ar";
    hijri?: (date: LocalDate) => HijriDate | null;
  }>,
): Set<string> {
  // Only the span matters here, so the share is forced on and no days are read.
  const spanOf = (date: LocalDate, monthCalendar: MonthCalendar | null) =>
    monthGoalForSettings({
      days: [],
      date,
      settings: { ...input.settings, monthGoal: input.settings.monthGoal ?? 100, monthCalendar },
      language: input.language,
      hijri: input.hijri,
    })!;
  const calendar = spanOf(input.today, input.settings.monthCalendar).calendar;
  const prefix = calendar === "hijri" ? "h:" : "g:";
  const other: MonthCalendar = calendar === "hijri" ? "gregorian" : "hijri";
  const ids = new Set<string>();
  const others = new Set<string>();
  for (const id of monthsMetFrom(input.celebrated)) (id.startsWith(prefix) ? ids : others).add(id);
  let cursor = input.today;
  for (let step = 0; step < MONTHS_BACK_MAX && others.size > 0; step += 1) {
    const span = spanOf(cursor, other);
    if (span.calendar !== other) break;
    if (others.delete(span.id)) ids.add(spanOf(span.first, calendar).id);
    // Walking back, a month earlier than every id left means none of them is a real past month.
    if ([...others].every((id) => id > span.id)) break;
    cursor = addDays(span.first, -1);
  }
  for (const id of others) ids.add(id);
  return ids;
}

/**
 * Months with the goal met (D-36, 9.2 rh.months). While the goal is off only celebrated months count,
 * since there is no share to judge an ended month by.
 */
export function monthsMetOf(
  input: Readonly<{
    days: readonly HabitDay[];
    today: LocalDate;
    celebrated: Iterable<string>;
    settings: MonthGoalSettings;
    language: "en" | "ar";
    /** The raw Hijri date, as monthGoalForSettings takes it (it applies the offset). */
    hijri?: (date: LocalDate) => HijriDate | null;
  }>,
): MonthsMet {
  const ids = new Set(celebratedInOneCalendar(input));
  const percent = input.settings.monthGoal;
  const goal = (date: LocalDate) =>
    monthGoalForSettings({ days: input.days, date, settings: input.settings, language: input.language, hijri: input.hijri });
  const current = goal(input.today);
  const start = planStartOf(input.settings.setupDate, input.days);
  if (!current || percent === null || start === null) return { ids, ended: 0, percent };
  if (current.met) ids.add(current.id);
  let ended = 0;
  let cursor = addDays(current.first, -1);
  for (let step = 0; step < MONTHS_BACK_MAX && cursor >= start; step += 1) {
    const month = goal(cursor);
    if (!month) break;
    if (month.planned > 0) {
      ended += 1;
      if (month.met) ids.add(month.id);
    }
    cursor = addDays(month.first, -1);
  }
  return { ids, ended, percent };
}

export type HijriYearRecord = Readonly<{ year: number; count: number }>;

/**
 * Wird days in today's Hijri year, through today, on the adjusted date the caller passes (D-32). Null
 * without a Hijri calendar.
 */
export function hijriYearRecord(
  days: readonly HabitDay[],
  today: LocalDate,
  hijri: (date: LocalDate) => HijriDate | null,
): HijriYearRecord | null {
  const now = hijri(today);
  if (!now) return null;
  // A Hijri year is at most 355 days, so its first day is within the 356 days before today.
  let first = today;
  for (let back = 1; back <= 356; back += 1) {
    const date = addDays(today, -back);
    if (hijri(date)?.year !== now.year) break;
    first = date;
  }
  const count = days.filter((day) => day.localDate >= first && day.localDate <= today && isWirdDay(day)).length;
  return { year: now.year, count };
}

export type ProgressRecords = Readonly<{
  fullWeeks: number;
  monthsMet: number;
  /** Ended months since the plan start, so a 0 shows only once a month could have been met. */
  monthsEnded: number;
  hijriYear: HijriYearRecord | null;
}>;

export function progressRecordsOf(
  input: Readonly<{
    days: readonly HabitDay[];
    today: LocalDate;
    weekStart: number;
    celebrated: Iterable<string>;
    settings: MonthGoalSettings;
    language: "en" | "ar";
    /** The adjusted Hijri date of a local date (D-32), or null without a Hijri calendar. */
    hijri: (date: LocalDate) => HijriDate | null;
    /** The raw Hijri date for the month ring (it applies the offset itself); the device's by default. */
    rawHijri?: (date: LocalDate) => HijriDate | null;
  }>,
): ProgressRecords {
  const months = monthsMetOf({ ...input, hijri: input.rawHijri });
  return {
    fullWeeks: countFullWeeks(new Map(input.days.map((day) => [day.localDate, day])), input.today, input.weekStart),
    monthsMet: months.ids.size,
    monthsEnded: months.ended,
    hijriYear: hijriYearRecord(input.days, input.today, input.hijri),
  };
}

/** The month that ended before today's month, as its last day saw it, or null with no planned day in it. */
export function endedMonthOf(
  input: Readonly<{
    days: readonly HabitDay[];
    today: LocalDate;
    settings: MonthGoalSettings;
    language: "en" | "ar";
    hijri?: (date: LocalDate) => HijriDate | null;
  }>,
): MonthGoal | null {
  const current = monthGoalForSettings({ ...input, date: input.today });
  if (!current) return null;
  const lastDay = addDays(current.first, -1);
  // Before the plan start nothing was planned, so there is no month to record.
  const ended = monthGoalForSettings({ ...input, date: lastDay });
  return ended && ended.planned > 0 && ended.id !== current.id ? ended : null;
}

/** M-20: one `month` row per ended month, the first time this device loads Home in the next one. */
export async function recordEndedMonth(
  db: DatabaseExecutor,
  ended: MonthGoal | null,
  today: LocalDate,
  now: Date = new Date(),
): Promise<boolean> {
  if (!ended) return false;
  const rows = await readEngagementLog(db, { kinds: ["month"], since: addDays(today, -70) });
  if (rows.some((row) => row.key === ended.id)) return false;
  await logEngagement(db, {
    kind: "month",
    key: ended.id,
    data: { month: ended.id, met: ended.met, count: ended.count, target: ended.target },
    now,
  });
  return true;
}
