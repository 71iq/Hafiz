import { z } from "zod";
import { addDays, datesBetween, isLocalDate, weekdayOf, type LocalDate } from "@/lib/habit/dates";

/** D-28: at most 2 weekly rest days. */
export const MAX_REST_WEEKDAYS = 2;

/** Weekdays as in weekdayOf: 0 is Sunday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** The weekdays in force from `from` on. */
export type RestPeriod = Readonly<{ weekdays: readonly Weekday[]; from: LocalDate }>;

/**
 * Synced `habit_rest_weekdays` (D-28): the weekdays in force from `from`, and the ones in force
 * before it. Dates before `previous.from`, or before `from` with no previous, have no rest days, so
 * a weekday added today never covers last week's miss.
 */
export type RestWeekdays = RestPeriod & Readonly<{ previous: RestPeriod | null }>;

const localDate = z.string().refine(isLocalDate);
const weekdays = z
  .array(z.number().int().min(0).max(6))
  .max(MAX_REST_WEEKDAYS)
  .refine((list) => new Set(list).size === list.length)
  .transform((list) => [...list].sort((a, b) => a - b) as Weekday[]);
const period = z.object({ weekdays, from: localDate });
export const restWeekdaysSchema = period
  .extend({ previous: period.nullable() })
  .refine((rest) => rest.previous === null || rest.previous.from < rest.from);

/** The rest weekdays in force on `date`. */
export function restWeekdaysOn(rest: RestWeekdays | null, date: LocalDate): readonly Weekday[] {
  if (!rest) return [];
  if (date >= rest.from) return rest.weekdays;
  if (rest.previous && date >= rest.previous.from) return rest.previous.weekdays;
  return [];
}

/** `date` is a rest day by the weekdays in force on it. */
export function isRestDay(rest: RestWeekdays | null, date: LocalDate): boolean {
  return restWeekdaysOn(rest, date).includes(weekdayOf(date) as Weekday);
}

/** Rest days from `from` through `to`, inclusive. */
export function restDaysBetween(rest: RestWeekdays | null, from: LocalDate, to: LocalDate): LocalDate[] {
  if (!rest) return [];
  const earliest = rest.previous?.from ?? rest.from;
  const start = from < earliest ? earliest : from;
  return datesBetween(start, to).filter((date) => isRestDay(rest, date));
}

/**
 * The record after the user picks `next` today. The change applies from tomorrow, and today keeps
 * the weekdays it had. A second change on the same day replaces the first, which never applied, and
 * keeps the period that is in force today.
 */
export function changeRestWeekdays(
  current: RestWeekdays | null,
  next: readonly Weekday[],
  today: LocalDate,
): RestWeekdays {
  if (next.length > MAX_REST_WEEKDAYS) throw new RangeError(`At most ${MAX_REST_WEEKDAYS} rest weekdays`);
  const sorted = [...new Set(next)].sort((a, b) => a - b) as Weekday[];
  const from = addDays(today, 1);
  let previous: RestPeriod | null;
  if (!current) previous = null;
  else if (current.from <= today) previous = { weekdays: current.weekdays, from: current.from };
  else previous = current.previous;
  // A period with no weekdays covers nothing, so it need not be kept.
  if (previous && previous.weekdays.length === 0) previous = null;
  return { weekdays: sorted, from, previous };
}
