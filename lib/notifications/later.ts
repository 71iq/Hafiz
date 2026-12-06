import type { EngagementTimes } from "@/lib/engagement/clock";
import { laterFitsAt } from "@/lib/notifications/planner";
import type { DayClock } from "@/lib/notifications/clock";
import type { LocalDate } from "@/lib/habit/dates";
import type { ReminderAnchor, ReminderPrefs } from "@/lib/notifications/types";
import { PRAYERS, type DayPrayerTimes, type PrayerName } from "@/lib/prayer/times";

/** 2.8.1: without a prayer point left, Later comes two hours from now. */
export const LATER_FALLBACK_MS = 2 * 3_600_000;
/** The fallback is rounded up to a 5-minute mark, so "Later: 6:35 PM" reads like a chosen time. */
export const LATER_STEP_MS = 5 * 60_000;
/** 2.8.1: the gate keeps planned wird reminders from showing until 30 minutes after the Later slot. */
export const LATER_GATE_MS = 30 * 60_000;
/**
 * STR-07: while yesterday's make-up is open, Later lands at least 30 minutes before its cutoff, so the
 * reminder the user asked for still leaves time to make the day up.
 */
export const LATER_MAKE_UP_MARGIN_MS = 30 * 60_000;
/** A fallback moved up to the make-up limit still comes at least 30 minutes after the tap. */
export const LATER_MIN_LEAD_MS = 30 * 60_000;

export type LaterPoint = Readonly<{ at: Date; prayer: PrayerName | null }>;

/** The first 5-minute mark at or after `ms`. */
export function ceilToStep(ms: number): number {
  return Math.ceil(ms / LATER_STEP_MS) * LATER_STEP_MS;
}

/** The last 5-minute mark at or before `ms`. */
export function floorToStep(ms: number): number {
  return Math.floor(ms / LATER_STEP_MS) * LATER_STEP_MS;
}

export function backupAt(prefs: ReminderPrefs, date: LocalDate, clock: DayClock): Date | null {
  return typeof prefs.backup === "number" ? clock.at(date, prefs.backup) : null;
}

type LaterTimes = Readonly<{
  now: Date;
  times: EngagementTimes;
  prayers: DayPrayerTimes | null;
  anchor: ReminderAnchor;
  backupAt?: Date | null;
  /** Yesterday's make-up is open at `now` (headline make_up_open), so Later must land before its cutoff. */
  makeUpOpen?: boolean;
}>;

/**
 * STR-07: the latest instant a Later may land while yesterday's make-up is open at `now`: the cutoff
 * (times.cutoffToday) − 30 min. Null when the make-up is closed. A Later after the cutoff would come
 * once nothing can be made up, and the planner would drop it as the streak state changed.
 */
export function laterMakeUpLimit({ now, times, makeUpOpen }: Pick<LaterTimes, "now" | "times" | "makeUpOpen">): number | null {
  if (!makeUpOpen || now.getTime() >= times.cutoffToday.getTime()) return null;
  return times.cutoffToday.getTime() - LATER_MAKE_UP_MARGIN_MS;
}

/**
 * The user's backup time takes priority while it still fits. Otherwise use the next prayer or a
 * two-hour fallback. While the make-up is open the fallback moves up to the make-up limit when two
 * hours would pass it, and none remains when that leaves less than 30 minutes.
 */
export function laterPointAt(input: LaterTimes): LaterPoint | null {
  const preferred = laterPreferredPoints(input)[0];
  if (preferred) return preferred;
  const limit = laterMakeUpLimit(input);
  let ms = ceilToStep(input.now.getTime() + LATER_FALLBACK_MS);
  if (limit !== null && ms > limit) {
    ms = floorToStep(limit);
    if (ms < input.now.getTime() + LATER_MIN_LEAD_MS) return null;
  }
  const at = new Date(ms);
  return laterFitsAt(input.times, at) ? { at, prayer: null } : null;
}

/** Priority order matches the Android receiver, which takes the first point still ahead at tap time. */
export function laterPreferredPoints(input: LaterTimes): LaterPoint[] {
  const { now, times, prayers, anchor, backupAt } = input;
  const limit = laterMakeUpLimit(input) ?? Infinity;
  const fits = (at: Date) => at > now && at.getTime() <= limit && laterFitsAt(times, at);
  const points: LaterPoint[] = [];
  if (backupAt && fits(backupAt)) points.push({ at: backupAt, prayer: null });
  if (!prayers) return points;
  const offset = anchor.kind === "prayer" ? anchor.offsetMinutes * 60_000 : 0;
  for (const prayer of PRAYERS) {
    const at = new Date(prayers[prayer].getTime() + offset);
    if (at.getTime() !== backupAt?.getTime() && fits(at)) points.push({ at, prayer });
  }
  return points;
}

/**
 * The 5-minute marks a fallback Later can land on from now until R_day − 30 min, for the native
 * receiver, which picks the first one at least two hours after the tap. With `fromMs` the marks start
 * earlier, so a tap in the make-up window finds the last mark before the make-up limit.
 */
export function laterFallbackMarks(times: EngagementTimes, now: Date, fromMs = LATER_FALLBACK_MS): Date[] {
  const marks: Date[] = [];
  for (let ms = ceilToStep(now.getTime() + fromMs); ; ms += LATER_STEP_MS) {
    const at = new Date(ms);
    if (ms > times.sleepDayAt.getTime()) break;
    if (laterFitsAt(times, at)) marks.push(at);
  }
  return marks;
}
