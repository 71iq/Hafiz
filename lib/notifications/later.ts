import type { EngagementTimes } from "@/lib/engagement/clock";
import { laterFitsAt } from "@/lib/notifications/planner";
import type { ReminderAnchor } from "@/lib/notifications/types";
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

/**
 * 2.8.1: the next natural point for Later at `now`: the next prayer after now plus the anchor's
 * offset, else two hours from now (rounded up to 5 minutes), never in the quiet night and never
 * after R_day − 30 min. Null when no point remains, so Later is not offered. The backup sitting
 * (D-14) has no setting yet, so it is not a candidate. Home, the notification action and the native
 * receiver (through the offer built from the same points) all use this rule.
 */
export function laterPointAt(
  input: Readonly<{ now: Date; times: EngagementTimes; prayers: DayPrayerTimes | null; anchor: ReminderAnchor }>,
): LaterPoint | null {
  const { now, times, prayers, anchor } = input;
  const offset = anchor.kind === "prayer" ? anchor.offsetMinutes * 60_000 : 0;
  if (prayers) {
    for (const prayer of PRAYERS) {
      const at = new Date(prayers[prayer].getTime() + offset);
      if (at.getTime() <= now.getTime()) continue;
      if (!laterFitsAt(times, at)) {
        if (at.getTime() > times.sleepDayAt.getTime()) break;
        continue;
      }
      return { at, prayer };
    }
  }
  const at = new Date(ceilToStep(now.getTime() + LATER_FALLBACK_MS));
  return laterFitsAt(times, at) ? { at, prayer: null } : null;
}

/** The prayer points still ahead of `now` today that Later may use, in time order. */
export function laterPrayerPoints(
  input: Readonly<{ now: Date; times: EngagementTimes; prayers: DayPrayerTimes | null; anchor: ReminderAnchor }>,
): LaterPoint[] {
  const { now, times, prayers, anchor } = input;
  if (!prayers) return [];
  const offset = anchor.kind === "prayer" ? anchor.offsetMinutes * 60_000 : 0;
  const points: LaterPoint[] = [];
  for (const prayer of PRAYERS) {
    const at = new Date(prayers[prayer].getTime() + offset);
    if (at.getTime() > now.getTime() && laterFitsAt(times, at)) points.push({ at, prayer });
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
