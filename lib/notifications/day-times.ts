import { DEFAULT_MAKE_UP_CUTOFF_MINUTES } from "@/lib/habit/cutoff";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { FALLBACK_PRAYER_MINUTES, type DayPrayerTimes, type PrayerName } from "@/lib/prayer/times";
import type { DayClock } from "@/lib/notifications/clock";
import type { RamadanAnchor, ReminderAnchor } from "@/lib/notifications/types";

const MINUTE = 60_000;

/** Every reminder time for one local date, as instants. */
export type ReminderDayTimes = Readonly<{
  date: LocalDate;
  /** The wird reminder time (ANC-01). */
  anchorAt: Date;
  /** The anchor is a Ramadan time the user chose (NOT-10), which may fall in quiet hours. */
  ramadanAnchor: boolean;
  /**
   * The second sitting's time (REMIND-07), or null when it is off. It never follows the Ramadan time.
   * It may resolve at or before the anchor, or past midnight; the planner skips it then (reviewFitsDay).
   */
  reviewAt: Date | null;
  /**
   * 5.8.2: 3 hours before midnight, or after Isha when prayer times are set. After Isha it lands 20
   * minutes in, before quiet hours start, and it stays 30 minutes ahead of the late reminder.
   */
  atRiskAt: Date;
  /** 5.8.2: 23:15 local. */
  lateAt: Date;
  /** Friday al-Kahf: 09:00, or 10:00 when the wird reminder is near 09:00. */
  kahfAt: Date;
  /** NOT-08: quiet hours end this morning and start again this evening. */
  quietEndsAt: Date;
  quietStartsAt: Date;
  /** Local midnight that ends the date (NOT-06). */
  endsAt: Date;
  prayerTimesSet: boolean;
}>;

export type DayTimesInput = Readonly<{
  clock: DayClock;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  anchor: ReminderAnchor;
  /** REMIND-07: the second sitting, null or left out when it is off. */
  reviewAnchor?: ReminderAnchor | null;
  ramadanAnchor: RamadanAnchor | null;
  isRamadan: (date: LocalDate) => boolean;
  /**
   * 3.8: moves the anchor's instant on a date by the learned offset (lib/engagement/timing.ts
   * anchorShift), which already keeps it out of the quiet night and before R_day − 30 min. Left out,
   * the anchor is the time the user chose. Ramadan anchors never move (NOT-10).
   */
  shiftAnchor?: (date: LocalDate, at: Date) => Date;
}>;

/** 3 hours before local midnight, used without prayer times. */
const AT_RISK_MINUTES = 21 * 60;
const AT_RISK_AFTER_ISHA_MINUTES = 20;
const AT_RISK_LATEST_MINUTES = 22 * 60 + 45;
export const LATE_REMINDER_MINUTES = 23 * 60 + 15;
/** NOT-08 with prayer times: quiet from Isha + 1 hour until 30 minutes before Fajr. */
const QUIET_AFTER_ISHA_MINUTES = 60;
const QUIET_BEFORE_FAJR_MINUTES = 30;
/** NOT-08 without prayer times. */
const QUIET_START_MINUTES = 23 * 60;
const QUIET_END_MINUTES = 5 * 60;
const KAHF_MINUTES = 9 * 60;
const TARAWEEH_AFTER_ISHA_MINUTES = 90;
const SUHOOR_BEFORE_FAJR_MINUTES = 60;

function plus(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE);
}

function earlier(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b;
}

function prayerAt(input: Pick<DayTimesInput, "clock" | "prayers">, date: LocalDate, prayer: PrayerName): Date {
  return input.prayers(date)?.[prayer] ?? input.clock.at(date, FALLBACK_PRAYER_MINUTES[prayer]);
}

/**
 * An anchor's instant on `date` without the Ramadan time: a clock minute, or minutes after the day's
 * prayer, from saved prayer times or the fallback clock times. A late prayer plus its offset can pass
 * midnight, so the result may fall on the next date.
 */
export function resolveAnchorAt(input: Pick<DayTimesInput, "clock" | "prayers">, date: LocalDate, anchor: ReminderAnchor): Date {
  if (anchor.kind === "clock") return input.clock.at(date, anchor.minutes);
  return plus(prayerAt(input, date, anchor.prayer), anchor.offsetMinutes);
}

function anchorTime(input: DayTimesInput, date: LocalDate): { at: Date; chosen: Date; ramadan: boolean } {
  if (input.ramadanAnchor && input.isRamadan(date)) {
    const at =
      input.ramadanAnchor === "after_taraweeh"
        ? plus(prayerAt(input, date, "isha"), TARAWEEH_AFTER_ISHA_MINUTES)
        : plus(prayerAt(input, date, "fajr"), -SUHOOR_BEFORE_FAJR_MINUTES);
    return { at, chosen: at, ramadan: true };
  }
  const chosen = resolveAnchorAt(input, date, input.anchor);
  return { at: input.shiftAnchor ? input.shiftAnchor(date, chosen) : chosen, chosen, ramadan: false };
}

/**
 * REMIND-07: the second sitting belongs to a day only when it comes strictly after the main sitting and
 * both fall on that local date. Seasonal prayer times, a Ramadan time or a later edit of the main time
 * can break this on some days; the saved choice stays, and only those days go without the reminder.
 */
export function reviewFitsDay(clock: DayClock, date: LocalDate, mainAt: Date, reviewAt: Date): boolean {
  return reviewAt.getTime() > mainAt.getTime() && clock.dateOf(mainAt) === date && clock.dateOf(reviewAt) === date;
}

/**
 * NOT-08: no reminder between Isha + 1 hour and 30 minutes before Fajr. The clock times in the rule,
 * 23:00 and 05:00, apply only when prayer times are not set. With prayer times the at-risk reminder
 * (5.8.2) follows Isha so it is sent before quiet hours start, even in winter when Isha is early.
 */
export function buildDayTimes(input: DayTimesInput, date: LocalDate): ReminderDayTimes {
  const { clock } = input;
  const prayers = input.prayers(date);
  const reviewAt = input.reviewAnchor ? resolveAnchorAt(input, date, input.reviewAnchor) : null;
  const timed = anchorTime(input, date);
  // 3.8: a learned shift never carries the main sitting onto or past the second sitting.
  const anchor =
    reviewAt && timed.at.getTime() !== timed.chosen.getTime() && timed.at.getTime() >= reviewAt.getTime()
      ? { ...timed, at: timed.chosen }
      : timed;
  const isha = prayers?.isha ?? null;
  const fajr = prayers?.fajr ?? null;

  const lateAt = clock.at(date, LATE_REMINDER_MINUTES);
  const atRiskAt = earlier(
    isha ? plus(isha, AT_RISK_AFTER_ISHA_MINUTES) : clock.at(date, AT_RISK_MINUTES),
    clock.at(date, AT_RISK_LATEST_MINUTES),
  );

  const quietStartsAt = isha ? plus(isha, QUIET_AFTER_ISHA_MINUTES) : clock.at(date, QUIET_START_MINUTES);
  const quietEndsAt = fajr ? plus(fajr, -QUIET_BEFORE_FAJR_MINUTES) : clock.at(date, QUIET_END_MINUTES);

  const nineAm = clock.at(date, KAHF_MINUTES);
  const nearNine = Math.abs(anchor.at.getTime() - nineAm.getTime()) < 30 * MINUTE;
  const kahfAt = nearNine ? clock.at(date, KAHF_MINUTES + 60) : nineAm;

  return {
    date,
    anchorAt: anchor.at,
    ramadanAnchor: anchor.ramadan,
    reviewAt,
    atRiskAt,
    lateAt,
    kahfAt,
    quietEndsAt,
    quietStartsAt,
    endsAt: clock.at(addDays(date, 1), 0),
    prayerTimesSet: prayers !== null,
  };
}

export function isQuietAt(times: ReminderDayTimes, at: Date): boolean {
  return at.getTime() < times.quietEndsAt.getTime() || at.getTime() >= times.quietStartsAt.getTime();
}

/** STR-07 with the planner's clock: Dhuhr the next day, or 12:30. */
export function makeUpCutoff(input: Pick<DayTimesInput, "clock" | "prayers">, missedDay: LocalDate): Date {
  const nextDay = addDays(missedDay, 1);
  return input.prayers(nextDay)?.dhuhr ?? input.clock.at(nextDay, DEFAULT_MAKE_UP_CUTOFF_MINUTES);
}

// ---------------------------------------------------------------------------------------------
// Engagement spec v4, 2.3: sleep time R, R_day, the quiet night, W, the evening slot V, the fallback
// slot F and the bedtime reminder L. They are keyed by the evening's local date. The planner reads
// them through lib/engagement/clock.ts (WP-09); buildDayTimes' atRiskAt, lateAt and quiet hours are
// left for the widget's evening band until WP-04 moves it.

export type NightInput = Pick<DayTimesInput, "clock" | "prayers" | "ramadanAnchor" | "isRamadan"> &
  Readonly<{
    /**
     * R as a minute of the day: 22:30 is 1350. A minute before 12:00 is after midnight, on the next
     * date (01:30 is 90). lib/engagement/clock.ts picks it from habit_sleep_time and the profile.
     */
    sleepMinutes: number;
    /**
     * Under the night-sitter plan (WP-11), the median start of the night sittings, as minutes after
     * midnight (0 to 240). R is then that start + 60 min, at most 04:00, in place of sleepMinutes.
     */
    nightSitterStartMinutes?: number | null;
  }>;

const NOON_MINUTES = 12 * 60;
const DAY_MINUTES = 24 * 60;
/** 2.3: W is never earlier than 5 hours after R. */
const MIN_NIGHT_MINUTES = 5 * 60;
const WAKE_BEFORE_FAJR_MINUTES = 30;
const WAKE_WITHOUT_PRAYERS_MINUTES = 6 * 60;
const TARAWEEH_SLEEP_AFTER_MINUTES = 60;
const NIGHT_SITTER_SLEEP_AFTER_MINUTES = 60;
const NIGHT_SITTER_LATEST_MINUTES = 4 * 60;
const EVENING_BEFORE_SLEEP_MINUTES = 120;
const EVENING_AFTER_ISHA_MINUTES = 20;
const EVENING_EARLIEST_MINUTES = 17 * 60 + 30;
const EVENING_WITHOUT_PRAYERS_MINUTES = 21 * 60;
const LEARNED_EVENING_LEAD_MINUTES = 20;
/** 2.3: V is dropped when it falls within 3 hours after the morning cue. */
const EVENING_AFTER_MORNING_MINUTES = 3 * 60;
const FALLBACK_AFTER_USUAL_MINUTES = 60;
const FALLBACK_BEFORE_SLEEP_MINUTES = 30;
const BEDTIME_BEFORE_SLEEP_MINUTES = 30;

function later(a: Date, b: Date): Date {
  return a.getTime() >= b.getTime() ? a : b;
}

/** A sleep minute as minutes after the evening date's midnight: 01:30 is 25:30. */
export function eveningMinutes(minutes: number): number {
  const normalized = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return normalized < NOON_MINUTES ? normalized + DAY_MINUTES : normalized;
}

/**
 * R for the evening of `date`. In Ramadan with the after-Taraweeh anchor, R is at least the Taraweeh
 * anchor + 60 min. Under the night-sitter plan, R is the median sitting start + 60 min, at most 04:00.
 */
export function sleepAt(input: NightInput, date: LocalDate): Date {
  const { clock } = input;
  if (input.nightSitterStartMinutes !== null && input.nightSitterStartMinutes !== undefined) {
    const start = Math.max(0, input.nightSitterStartMinutes);
    return clock.at(date, DAY_MINUTES + Math.min(start + NIGHT_SITTER_SLEEP_AFTER_MINUTES, NIGHT_SITTER_LATEST_MINUTES));
  }
  const chosen = clock.at(date, eveningMinutes(input.sleepMinutes));
  if (input.ramadanAnchor === "after_taraweeh" && input.isRamadan(date)) {
    const taraweeh = plus(prayerAt(input, date, "isha"), TARAWEEH_AFTER_ISHA_MINUTES);
    return later(chosen, plus(taraweeh, TARAWEEH_SLEEP_AFTER_MINUTES));
  }
  return chosen;
}

/** Local midnight that ends `date` (E). */
export function dayEndAt(clock: DayClock, date: LocalDate): Date {
  return clock.at(addDays(date, 1), 0);
}

/** R_day = min(R, E): every phase, level and L for `date` uses it (D-42). */
export function sleepDayAt(input: NightInput, date: LocalDate): Date {
  return earlier(sleepAt(input, date), dayEndAt(input.clock, date));
}

/** W after the night of `date`: Fajr − 30 min the next morning, or 06:00, never before R + 5 h. */
export function wakeAfter(input: NightInput, date: LocalDate): Date {
  const next = addDays(date, 1);
  const fajr = input.prayers(next)?.fajr ?? null;
  const base = fajr ? plus(fajr, -WAKE_BEFORE_FAJR_MINUTES) : input.clock.at(next, WAKE_WITHOUT_PRAYERS_MINUTES);
  return later(base, plus(sleepAt(input, date), MIN_NIGHT_MINUTES));
}

export type QuietNight = Readonly<{ startsAt: Date; endsAt: Date }>;

/** 3.6: the quiet night keyed by the evening's date, from R to the next W. */
export function quietNight(input: NightInput, date: LocalDate): QuietNight {
  return { startsAt: sleepAt(input, date), endsAt: wakeAfter(input, date) };
}

export function isInQuietNight(night: QuietNight, at: Date): boolean {
  return at.getTime() >= night.startsAt.getTime() && at.getTime() < night.endsAt.getTime();
}

export type EveningSlotOptions = Readonly<{
  /** The learned evening start (3.8, D-11), when 4 of the last 7 evening sessions agree. */
  learnedStart?: Date | null;
  /** The morning cue A, so V is dropped when it falls within 3 hours after it. */
  morningCueAt?: Date | null;
}>;

/**
 * V for `date`: the learned evening start − 20 min when learned, else min(Isha + 20 min,
 * R_day − 120 min), not before 17:30; without prayer times min(21:00, R_day − 120 min). The learned
 * value is clamped the same way. Null when V falls within 3 hours after the morning cue.
 */
export function eveningSlotAt(input: NightInput, date: LocalDate, options: EveningSlotOptions = {}): Date | null {
  const { clock } = input;
  const latest = plus(sleepDayAt(input, date), -EVENING_BEFORE_SLEEP_MINUTES);
  const isha = input.prayers(date)?.isha ?? null;
  const floor = clock.at(date, EVENING_EARLIEST_MINUTES);
  let slot: Date;
  if (options.learnedStart) slot = later(earlier(plus(options.learnedStart, -LEARNED_EVENING_LEAD_MINUTES), latest), floor);
  else if (isha) slot = later(earlier(plus(isha, EVENING_AFTER_ISHA_MINUTES), latest), floor);
  else slot = earlier(clock.at(date, EVENING_WITHOUT_PRAYERS_MINUTES), latest);
  const morning = options.morningCueAt ?? null;
  if (morning) {
    const after = slot.getTime() - morning.getTime();
    if (after >= 0 && after < EVENING_AFTER_MORNING_MINUTES * MINUTE) return null;
  }
  return slot;
}

/** F (D-49): the usual evening start + 60 min, clamped to R_day − 30 min. */
export function fallbackSlotAt(input: NightInput, date: LocalDate, usualStart: Date): Date {
  return earlier(plus(usualStart, FALLBACK_AFTER_USUAL_MINUTES), plus(sleepDayAt(input, date), -FALLBACK_BEFORE_SLEEP_MINUTES));
}

/** L: the opt-in bedtime reminder at R_day − 30 min. */
export function bedtimeAt(input: NightInput, date: LocalDate): Date {
  return plus(sleepDayAt(input, date), -BEDTIME_BEFORE_SLEEP_MINUTES);
}
