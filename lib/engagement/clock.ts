import { addDays, type LocalDate } from "@/lib/habit/dates";
import {
  bedtimeAt,
  buildDayTimes,
  dayEndAt,
  eveningMinutes,
  eveningSlotAt,
  fallbackSlotAt,
  makeUpCutoff,
  sleepAt,
  sleepDayAt,
  wakeAfter,
  type DayTimesInput,
  type NightInput,
} from "@/lib/notifications/day-times";

/** 2.1: who the app is set up for. hafiz is derived from the plan, not chosen (D-27). */
export type EngagementProfile = "self" | "child";

/** 2.3 defaults and allowed ranges for R, as minutes of the day. */
const DEFAULT_SLEEP = { self: 23 * 60, child: 20 * 60 + 30 } as const;
/** As minutes after the evening date's midnight, so 01:30 is 1530. */
export const SLEEP_RANGE = {
  self: { from: 21 * 60 + 30, to: 24 * 60 + 90 },
  child: { from: 19 * 60, to: 22 * 60 },
} as const;

/**
 * R for a profile from the stored habit_sleep_time (minutes of the day, or null when unset): the
 * default when unset, clamped to the profile's range otherwise. 23:00 and 21:30 to 01:30 for self
 * and hafiz; 20:30 and 19:00 to 22:00 for a child. The result is a minute of the day (01:30 is 90).
 */
export function sleepMinutesFor(profile: EngagementProfile, stored: number | null): number {
  if (stored === null || !Number.isFinite(stored)) return DEFAULT_SLEEP[profile];
  const range = SLEEP_RANGE[profile];
  const clamped = Math.min(range.to, Math.max(range.from, eveningMinutes(stored)));
  return clamped % (24 * 60);
}

export type EngagementClockInput = DayTimesInput &
  Pick<NightInput, "sleepMinutes" | "nightSitterStartMinutes"> &
  Readonly<{
    /** The learned evening start for a date (3.8), or null (lib/engagement/timing.ts). */
    learnedEveningStart?: (date: LocalDate) => Date | null;
    /** The user accepted the fade offer (D-49): the usual evening start for a date (lib/engagement/timing.ts). */
    fadeUsualStart?: (date: LocalDate) => Date | null;
  }>;

/**
 * Every 2.3 time for one local date, in the habit's zone. "Last night" is the night keyed by the
 * day before, which ends at `wokeAt`; "tonight" starts at R and ends at `wakeAt`.
 */
export type EngagementTimes = Readonly<{
  date: LocalDate;
  /** A, the reminder anchor. */
  anchorAt: Date;
  /** C for yesterday's make-up: Dhuhr today, or 12:30. */
  cutoffToday: Date;
  /** C for today's make-up: Dhuhr tomorrow, or 12:30. */
  cutoffTomorrow: Date;
  /** R tonight; after E when the sleep time is after midnight. */
  sleepAt: Date;
  /** R_day = min(R, E). */
  sleepDayAt: Date;
  /** E, local midnight ending the date. */
  endsAt: Date;
  /** W ending tonight's quiet night. */
  wakeAt: Date;
  /** R last night, which is after this date's midnight when the sleep time is after midnight. */
  sleptAt: Date;
  /** W ending last night's quiet night. */
  wokeAt: Date;
  /**
   * V. The planner drops it within 3 hours of the morning cue it actually keeps that date (3.4), so
   * an anchor with nothing planned at it, such as the wird reminder turned off, leaves V in place.
   */
  eveningAt: Date | null;
  /** F when the fade is on, else null. The evening cue then fires at F and V is not used. */
  fallbackAt: Date | null;
  /** L, the opt-in bedtime reminder. */
  bedtimeAt: Date;
}>;

export function engagementTimes(input: EngagementClockInput, date: LocalDate): EngagementTimes {
  const yesterday = addDays(date, -1);
  const day = buildDayTimes(input, date);
  const usual = input.fadeUsualStart?.(date) ?? null;
  return {
    date,
    anchorAt: day.anchorAt,
    cutoffToday: makeUpCutoff(input, yesterday),
    cutoffTomorrow: makeUpCutoff(input, date),
    sleepAt: sleepAt(input, date),
    sleepDayAt: sleepDayAt(input, date),
    endsAt: dayEndAt(input.clock, date),
    wakeAt: wakeAfter(input, date),
    sleptAt: sleepAt(input, yesterday),
    wokeAt: wakeAfter(input, yesterday),
    eveningAt: eveningSlotAt(input, date, { learnedStart: input.learnedEveningStart?.(date) ?? null }),
    fallbackAt: usual ? fallbackSlotAt(input, date, usual) : null,
    bedtimeAt: bedtimeAt(input, date),
  };
}

/** The evening cue's instant: F after the fade, else V. */
export function eveningCueAt(times: EngagementTimes): Date | null {
  return times.fallbackAt ?? times.eveningAt;
}
