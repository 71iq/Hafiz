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

export type LaterPoint = Readonly<{ at: Date; prayer: PrayerName | null }>;

/** The first 5-minute mark at or after `ms`. */
export function ceilToStep(ms: number): number {
  return Math.ceil(ms / LATER_STEP_MS) * LATER_STEP_MS;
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
}>;

/** The user's backup time takes priority while it still fits. Otherwise use the next prayer or a two-hour fallback. */
export function laterPointAt(input: LaterTimes): LaterPoint | null {
  const preferred = laterPreferredPoints(input)[0];
  if (preferred) return preferred;
  const at = new Date(ceilToStep(input.now.getTime() + LATER_FALLBACK_MS));
  return laterFitsAt(input.times, at) ? { at, prayer: null } : null;
}

/** Priority order matches the Android receiver, which takes the first point still ahead at tap time. */
export function laterPreferredPoints({ now, times, prayers, anchor, backupAt }: LaterTimes): LaterPoint[] {
  const points: LaterPoint[] = [];
  if (backupAt && backupAt > now && laterFitsAt(times, backupAt)) points.push({ at: backupAt, prayer: null });
  if (!prayers) return points;
  const offset = anchor.kind === "prayer" ? anchor.offsetMinutes * 60_000 : 0;
  for (const prayer of PRAYERS) {
    const at = new Date(prayers[prayer].getTime() + offset);
    if (at > now && at.getTime() !== backupAt?.getTime() && laterFitsAt(times, at)) points.push({ at, prayer });
  }
  return points;
}

/**
 * The 5-minute marks a fallback Later can land on from now until R_day − 30 min, for the native
 * receiver, which picks the first one at least two hours after the tap.
 */
export function laterFallbackMarks(times: EngagementTimes, now: Date): Date[] {
  const marks: Date[] = [];
  for (let ms = ceilToStep(now.getTime() + LATER_FALLBACK_MS); ; ms += LATER_STEP_MS) {
    const at = new Date(ms);
    if (ms > times.sleepDayAt.getTime()) break;
    if (laterFitsAt(times, at)) marks.push(at);
  }
  return marks;
}
