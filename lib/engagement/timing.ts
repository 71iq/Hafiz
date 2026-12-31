import { isNightSitter } from "@/lib/engagement/facts";
import type { EngagementClockInput } from "@/lib/engagement/clock";
import type { EngagementEvent } from "@/lib/engagement/log";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { DayClock } from "@/lib/notifications/clock";
import {
  resolveAnchorAt,
  sleepDayAt,
  wakeAfter,
  type DayTimesInput,
  type NightInput,
} from "@/lib/notifications/day-times";
import { MAX_PRAYER_OFFSET_MINUTES, type ReminderAnchor } from "@/lib/notifications/types";
import { PRAYERS, type DayPrayerTimes, type PrayerName } from "@/lib/prayer/times";

/**
 * Engagement spec v4, 3.8 adaptive timing, D-11, D-31, D-49 and D-63. Pure functions over the start
 * times of the sessions that counted (met the minimum, made up a day or counted for earn-back), read
 * by lib/engagement/timing-load.ts. Nothing here reads the database or the network.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** 3.8 step 1: the last 7 counted starts within the last 21 days. */
const LEARN_WINDOW_DAYS = 21;
const LEARN_STARTS = 7;
/** "4 of 7" in steps 2 to 5, and "fewer than 4 qualifying starts: offset 0" (step 9). */
const LEARN_AGREE = 4;
/** Step 2: starts between A + 15 and A + 120 move the anchor to their median − 10, at most + 90. */
const MORNING_FROM = 15;
const MORNING_TO = 120;
const MORNING_LEAD = 10;
const MORNING_CAP = 90;
/** Step 3: evening sessions start after 17:00 and agree within a 2-hour window. */
const EVENING_FROM_MINUTES = 17 * 60;
const EVENING_WINDOW = 120;
/** 2.3: learned timing never moves a reminder later than R_day − 30 min. */
const BEFORE_SLEEP = 30;
/** D-31: night sittings start between 00:00 and 04:00. */
const NIGHT_UNTIL_MINUTES = 4 * 60;
/** D-49: 21 days in which 5 of the last 7 evening sessions started before V + 60 min. */
const FADE_DAYS = 21;
const FADE_AGREE = 5;
const FADE_AFTER_V = 60;
/** The usual evening start reads up to 60 days back, so a fade or its F survives a short break. */
const EVENING_LOOKBACK_DAYS = 60;
/** D-63: the last 14 morning cues and the last 14 counted starts, 10 of them after 17:00. */
const EVENING_ONLY_CUES = 14;
const EVENING_ONLY_STARTS = 14;
const EVENING_ONLY_AFTER = 10;
/** How often an offer can come back after it was shown or answered (3.8 steps 4 to 7). */
/** The taper offer (3.10) shows once; its 180 days match engagement_log's prune, and the state keeps the answer. */
export const OFFER_COOLDOWN_DAYS = { suggest: 30, night: 30, fade: 90, eveningOnly: 60, taper: 180 } as const;
/** engagement_log offer keys. "fade" is the key M-23 reads (lib/engagement/metrics.ts). */
export const TIMING_OFFER_KEYS = {
  moved: "timing.moved",
  suggest: "timing.suggest",
  night: "night",
  fade: "fade",
  eveningOnly: "eveningOnly",
  taper: "taper",
} as const;

/** A counted session start, with its local date and minute of the day. */
export type TimingStart = Readonly<{ at: Date; date: LocalDate; minutes: number }>;

/** Starts as TimingStart, oldest first. Instants that do not parse are dropped. */
export function timingStarts(instants: readonly (Date | string)[], clock: DayClock): TimingStart[] {
  return instants
    .map((value) => (value instanceof Date ? value : new Date(value)))
    .filter((at) => Number.isFinite(at.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())
    .map((at) => ({ at, date: clock.dateOf(at), minutes: clock.minutesOf(at) }));
}

/** The device_engagement_timing record: the user's answers. The anchor record is separate (timing-load.ts). */
export type TimingState = Readonly<{
  /** set.learned.off: "Use the exact time I chose". */
  exact: boolean;
  flexible?: boolean;
  routineSince?: string;
  /** home.timing.moved: the anchor it was shown for, and the date it was first shown. */
  moved: Readonly<{ anchor: string; date: LocalDate }> | null;
  /** D-49 accepted: the usual evening start (minutes) when it was accepted. */
  fade: Readonly<{ usual: number }> | null;
  /** D-31 accepted: the median night start (minutes after midnight) when it was accepted. */
  night: Readonly<{ start: number }> | null;
  /** D-63 accepted on this device: with the morning reminder off, the evening cue comes from a run of 1. */
  eveningOnly: boolean;
  /** 3.10: the one taper offer was answered on this device. */
  taper: boolean;
}>;

export const DEFAULT_TIMING_STATE: TimingState = {
  exact: false,
  moved: null,
  fade: null,
  night: null,
  eveningOnly: false,
  taper: false,
};

/** The anchor the learning counts from (3.8 step 9: the offset resets when the anchor changes). */
export function anchorFingerprint(anchor: ReminderAnchor): string {
  return anchor.kind === "prayer" ? `prayer:${anchor.prayer}:${anchor.offsetMinutes}` : `clock:${anchor.minutes}`;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/** The counted starts up to now within `days`, oldest first. */
function recent(starts: readonly TimingStart[], now: Date, days: number, since: Date | null = null): TimingStart[] {
  const from = now.getTime() - days * DAY;
  return starts.filter(
    (start) =>
      start.at.getTime() <= now.getTime() &&
      start.at.getTime() >= from &&
      (since === null || start.at.getTime() >= since.getTime()),
  );
}

/** The largest group of minutes within `width` of its earliest, earliest first on a tie. */
function densestWindow(minutes: readonly number[], width: number): number[] {
  const sorted = [...minutes].sort((a, b) => a - b);
  let best: number[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const group = sorted.filter((value) => value >= sorted[index] && value <= sorted[index] + width);
    if (group.length > best.length) best = group;
  }
  return best;
}

export type MorningInput = Readonly<{
  starts: readonly TimingStart[];
  now: Date;
  /** The anchor the user chose on a date, or null on a date it did not apply (a Ramadan anchor). */
  anchorAt: (date: LocalDate) => Date | null;
  /** Starts before the anchor last changed are not compared with it. */
  since: Date | null;
}>;

/**
 * 3.8 step 2: minutes the morning anchor moves. 4 of the last 7 counted starts within 21 days must
 * fall between A + 15 and A + 120; the offset is their median − 10, rounded to 5 minutes and at most
 * 90. Otherwise 0.
 */
export function learnedMorningOffset({ starts, now, anchorAt, since }: MorningInput): number {
  const last = recent(starts, now, LEARN_WINDOW_DAYS, since).slice(-LEARN_STARTS);
  if (last.length < LEARN_AGREE) return 0;
  const after = last.flatMap((start) => {
    const anchor = anchorAt(start.date);
    if (!anchor) return [];
    const minutes = (start.at.getTime() - anchor.getTime()) / MINUTE;
    return minutes >= MORNING_FROM && minutes <= MORNING_TO ? [minutes] : [];
  });
  if (after.length < LEARN_AGREE) return 0;
  return Math.max(0, Math.min(MORNING_CAP, roundTo(median(after) - MORNING_LEAD, 5)));
}

/**
 * 3.8 step 3: the learned evening start, as a minute of the day, when 4 of the last 7 counted starts
 * after 17:00 within 21 days fall within 2 hours; their median. V is then this − 20 min, clamped by
 * eveningSlotAt (2.3).
 */
export function learnedEveningStart(
  starts: readonly TimingStart[],
  now: Date,
  since: Date | null = null,
): number | null {
  const evening = recent(starts, now, LEARN_WINDOW_DAYS, since)
    .filter((start) => start.minutes >= EVENING_FROM_MINUTES)
    .slice(-LEARN_STARTS);
  const window = densestWindow(
    evening.map((start) => start.minutes),
    EVENING_WINDOW,
  );
  return window.length >= LEARN_AGREE ? Math.round(median(window)) : null;
}

/**
 * D-31 nightSitter (2.4): 4 of the last 7 counted starts within 21 days fall between 00:00 and 04:00.
 * The median of those night starts, in minutes after midnight, or null.
 */
export function nightSittingStart(starts: readonly TimingStart[], now: Date): number | null {
  const last = recent(starts, now, LEARN_WINDOW_DAYS).slice(-LEARN_STARTS);
  const minutes = last.map((start) => start.minutes);
  if (!isNightSitter(minutes)) return null;
  return Math.round(median(minutes.filter((value) => value < NIGHT_UNTIL_MINUTES)));
}

/**
 * D-49: the usual evening start, as a minute of the day: the median of the last 7 counted starts
 * after 17:00 within 60 days, when there are at least 4. F is this + 60 min.
 */
export function usualEveningStart(starts: readonly TimingStart[], now: Date): number | null {
  const evening = recent(starts, now, EVENING_LOOKBACK_DAYS)
    .filter((start) => start.minutes >= EVENING_FROM_MINUTES)
    .slice(-LEARN_STARTS);
  return evening.length >= LEARN_AGREE ? Math.round(median(evening.map((start) => start.minutes))) : null;
}

export type FadeInput = Readonly<{
  starts: readonly TimingStart[];
  now: Date;
  clock: DayClock;
  /** V on a date, under today's learned evening start (2.3). */
  eveningAt: (date: LocalDate) => Date | null;
}>;

/**
 * D-49: on each of the last 21 days, 5 of the last 7 counted evening starts up to that day (within 60
 * days) began before that session's V + 60 min, and each week of the 21 days has one such start, so
 * old starts alone never carry the 21 days across a break.
 */
export function fadeConditionHolds({ starts, now, clock, eveningAt }: FadeInput): boolean {
  const today = clock.dateOf(now);
  const early = (start: TimingStart) => {
    const slot = eveningAt(start.date);
    return (
      start.minutes >= EVENING_FROM_MINUTES &&
      slot !== null &&
      start.at.getTime() < slot.getTime() + FADE_AFTER_V * MINUTE
    );
  };
  for (let week = 0; week < FADE_DAYS / 7; week += 1) {
    const to = addDays(today, -7 * week);
    const from = addDays(to, -6);
    const inWeek = starts.some(
      (start) => start.date >= from && start.date <= to && start.at.getTime() <= now.getTime() && early(start),
    );
    if (!inWeek) return false;
  }
  for (let back = 0; back < FADE_DAYS; back += 1) {
    const date = addDays(today, -back);
    const end = Math.min(now.getTime(), clock.at(addDays(date, 1), 0).getTime());
    const evening = recent(starts, new Date(end), EVENING_LOOKBACK_DAYS)
      .filter((start) => start.at.getTime() < end && start.minutes >= EVENING_FROM_MINUTES)
      .slice(-LEARN_STARTS);
    if (evening.filter(early).length < FADE_AGREE) return false;
  }
  return true;
}

/** A morning cue that went out, and whether a session started within its 2-hour window. */
export type MorningCue = Readonly<{ at: Date; converted: boolean }>;

/**
 * D-63: none of the last 14 settled morning cues was followed by a session within 2 hours, and 10 of
 * the last 14 counted starts began after 17:00. Both need 14.
 */
export function eveningOnlyHolds(cues: readonly MorningCue[], starts: readonly TimingStart[]): boolean {
  const lastCues = [...cues].sort((a, b) => a.at.getTime() - b.at.getTime()).slice(-EVENING_ONLY_CUES);
  const lastStarts = starts.slice(-EVENING_ONLY_STARTS);
  return (
    lastCues.length === EVENING_ONLY_CUES &&
    lastCues.every((cue) => !cue.converted) &&
    lastStarts.length === EVENING_ONLY_STARTS &&
    lastStarts.filter((start) => start.minutes >= EVENING_FROM_MINUTES).length >= EVENING_ONLY_AFTER
  );
}

export type TimingSuggestion =
  | Readonly<{ kind: "prayer"; prayer: PrayerName; anchor: ReminderAnchor }>
  | Readonly<{ kind: "clock"; minutes: number; anchor: ReminderAnchor }>;

export type SuggestionInput = Readonly<{
  starts: readonly TimingStart[];
  now: Date;
  clock: DayClock;
  anchor: ReminderAnchor;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  anchorAt: (date: LocalDate) => Date | null;
  since: Date | null;
}>;

/**
 * 3.8 step 4: 4 of the last 7 counted starts fall outside the anchor's own 2 hours, in another
 * prayer's 2 hours (prayer times set and a prayer anchor), else in one 2-hour window of the clock.
 * The suggestion is that prayer with an offset of the starts' median − 10, or that clock time
 * rounded down to 15 minutes. Night starts are left to the night offer (step 5).
 */
export function timingSuggestion({
  starts,
  now,
  clock,
  anchor,
  prayers,
  anchorAt,
  since,
}: SuggestionInput): TimingSuggestion | null {
  const last = recent(starts, now, LEARN_WINDOW_DAYS, since).slice(-LEARN_STARTS);
  if (last.length < LEARN_AGREE) return null;
  const elsewhere = last.filter((start) => {
    if (start.minutes < NIGHT_UNTIL_MINUTES) return false;
    const own = anchorAt(start.date);
    if (!own) return false;
    const after = (start.at.getTime() - own.getTime()) / MINUTE;
    return after < 0 || after > MORNING_TO;
  });
  if (elsewhere.length < LEARN_AGREE) return null;
  if (anchor.kind === "prayer" && elsewhere.every((start) => prayers(start.date) !== null)) {
    let best: { prayer: PrayerName; after: number[] } | null = null;
    for (const prayer of PRAYERS) {
      if (prayer === anchor.prayer) continue;
      const after = elsewhere.flatMap((start) => {
        const time = prayers(start.date)![prayer];
        const minutes = (start.at.getTime() - time.getTime()) / MINUTE;
        return minutes >= 0 && minutes <= MORNING_TO ? [minutes] : [];
      });
      if (after.length >= LEARN_AGREE && (best === null || after.length > best.after.length)) best = { prayer, after };
    }
    if (best) {
      const offsetMinutes = Math.max(
        0,
        Math.min(MAX_PRAYER_OFFSET_MINUTES, roundTo(median(best.after) - MORNING_LEAD, 5)),
      );
      return { kind: "prayer", prayer: best.prayer, anchor: { kind: "prayer", prayer: best.prayer, offsetMinutes } };
    }
  }
  const window = densestWindow(
    elsewhere.map((start) => start.minutes),
    MORNING_TO,
  );
  if (window.length < LEARN_AGREE) return null;
  const minutes = (Math.floor((median(window) - MORNING_LEAD) / 15) * 15 + 1440) % 1440;
  if (anchor.kind === "clock" && anchor.minutes === minutes) return null;
  return { kind: "clock", minutes, anchor: { kind: "clock", minutes } };
}

/** What the plan and every surface apply today (2.9.1: the same for the planner, Home and the widget). */
export type LearnedTiming = Readonly<{
  /** The offset learned from the starts, before "Use the exact time I chose". */
  learnedOffset: number;
  /** The offset applied: 0 with the exact time chosen, for a child, or with none learned. */
  offset: number;
  /** The learned evening start (minutes of the day), or null. */
  eveningStart: number | null;
  /** The night plan's sitting start (minutes after midnight) when accepted, else null. */
  nightStart: number | null;
  /** The usual evening start behind F when the fade was accepted, else null. */
  fadeUsual: number | null;
  /** The evening-only plan was accepted on this device (D-63). */
  eveningOnly: boolean;
}>;

export const NO_LEARNED_TIMING: LearnedTiming = {
  learnedOffset: 0,
  offset: 0,
  eveningStart: null,
  nightStart: null,
  fadeUsual: null,
  eveningOnly: false,
};

export type LearnInput = Readonly<{
  starts: readonly TimingStart[];
  now: Date;
  state: TimingState;
  anchorAt: (date: LocalDate) => Date | null;
  /** Morning starts count from the anchor's record, evening starts from when learning began. */
  since: Readonly<{ morning: Date | null; evening: Date | null }>;
  /** 2.1: a parent sets a child's reminder window and sleep time, so nothing is learned. */
  child: boolean;
}>;

export function learnTiming({ starts, now, state, anchorAt, since, child }: LearnInput): LearnedTiming {
  if (child) return NO_LEARNED_TIMING;
  const learnedOffset = learnedMorningOffset({ starts, now, anchorAt, since: since.morning });
  return {
    learnedOffset,
    offset: state.exact ? 0 : learnedOffset,
    eveningStart: learnedEveningStart(starts, now, since.evening),
    // The plan follows the current night sittings while they hold, else the start when accepted.
    nightStart: state.night ? (nightSittingStart(starts, now) ?? state.night.start) : null,
    fadeUsual: state.fade ? (usualEveningStart(starts, now) ?? state.fade.usual) : null,
    eveningOnly: state.eveningOnly,
  };
}

/**
 * 3.6, 3.8: the anchor on `date` moved later by `offset`, but never later than R_day − 30 min, never
 * into last night's quiet night, and never earlier than the time the user chose.
 */
export function anchorShift(input: NightInput, offset: number): (date: LocalDate, at: Date) => Date {
  return (date, at) => {
    const latest = sleepDayAt(input, date).getTime() - BEFORE_SLEEP * MINUTE;
    const target = Math.min(at.getTime() + offset * MINUTE, latest);
    if (target <= at.getTime()) return at;
    if (target < wakeAfter(input, addDays(date, -1)).getTime()) return at;
    return new Date(target);
  };
}

/** A clock input with today's learned timing: the shifted anchor, V, F and the night plan's R. */
export function withLearnedTiming<T extends EngagementClockInput>(base: T, learned: LearnedTiming): T {
  const { clock } = base;
  const night: T = { ...base, nightSitterStartMinutes: learned.nightStart };
  const evening = learned.eveningStart;
  const usual = learned.fadeUsual;
  return {
    ...night,
    ...(evening !== null ? { learnedEveningStart: (date: LocalDate) => clock.at(date, evening) } : {}),
    ...(usual !== null ? { fadeUsualStart: (date: LocalDate) => clock.at(date, usual) } : {}),
    ...(learned.offset > 0 ? { shiftAnchor: anchorShift(night, learned.offset) } : {}),
  };
}

/** The planner's fields for today's learned timing (PlannerInput in lib/notifications/planner.ts). */
export function learnedTimingInput(
  learned: LearnedTiming,
  clock: DayClock,
): Readonly<{
  learnedOffsetMinutes: number;
  nightSitterStartMinutes: number | null;
  eveningOnlyPlan: boolean;
  learnedEveningStart?: (date: LocalDate) => Date;
  fadeUsualStart?: (date: LocalDate) => Date;
}> {
  const evening = learned.eveningStart;
  const usual = learned.fadeUsual;
  return {
    learnedOffsetMinutes: learned.offset,
    nightSitterStartMinutes: learned.nightStart,
    eveningOnlyPlan: learned.eveningOnly,
    ...(evening !== null ? { learnedEveningStart: (date: LocalDate) => clock.at(date, evening) } : {}),
    ...(usual !== null ? { fadeUsualStart: (date: LocalDate) => clock.at(date, usual) } : {}),
  };
}

/** The anchor the user chose on a date, without the learned shift; null on a Ramadan-anchor date. */
export function chosenAnchorAt(
  input: Pick<DayTimesInput, "clock" | "prayers" | "anchor" | "ramadanAnchor" | "isRamadan">,
) {
  return (date: LocalDate): Date | null =>
    input.ramadanAnchor && input.isRamadan(date) ? null : resolveAnchorAt(input, date, input.anchor);
}

// ---------------------------------------------------------------------------------------------
// Home's timing card (3.8 steps 2, 4 to 7): one note or offer at a time.

export type TimingOffer =
  | Readonly<{ kind: "moved"; at: Date }>
  | Readonly<{ kind: "night"; start: number }>
  | Readonly<{ kind: "eveningOnly" }>
  | Readonly<{ kind: "suggest"; suggestion: TimingSuggestion }>
  | Readonly<{ kind: "fade"; at: Date; usual: number; because: FadeReason }>
  | Readonly<{ kind: "taper" }>;

/**
 * Why the fade is due: "starts" when the user's own evening starts meet D-49, so Home may say they
 * start on their own; "answer" when only the 90-day check asked for it (D-53), which says nothing
 * about when they start.
 */
export type FadeReason = "starts" | "answer";

export type OfferInput = Readonly<{
  today: LocalDate;
  child: boolean;
  /**
   * Today's minimum is met, so an offer never stands before the wird. The moved note and the night
   * offer show any day.
   */
  doneToday: boolean;
  /** Wird days so far; the fade and the evening-only plan need L3+ (8 wird days, the LS-3 entry). */
  lifetime: number;
  prefs: Readonly<{ enabled: boolean; wird: boolean; evening: boolean }>;
  anchorKey: string;
  state: TimingState;
  learned: LearnedTiming;
  /** Today's anchor with the learned offset, for the moved note. */
  movedAt: Date | null;
  nightStart: number | null;
  eveningOnly: boolean;
  suggestion: TimingSuggestion | null;
  /** D-49 ("starts"), or a 90-day automaticity of 6 or 7 or "The app reminds me" (D-53, "answer"). */
  fadeDue: FadeReason | null;
  /** F today for the usual start, when one is known. */
  fade: Readonly<{ at: Date; usual: number }> | null;
  /** engagement_log offer events with the timing keys. */
  events: readonly EngagementEvent[];
  /** 3.10: 60 days in LS-4 with 90 percent kept (lib/engagement/lifecycle.ts taperHolds). Left out, false. */
  taperDue?: boolean;
}>;

const L3_LIFETIME = 8;

function choiceOf(event: EngagementEvent): string | null {
  const choice = event.data.choice;
  return typeof choice === "string" ? choice : null;
}

/**
 * An offer may show when it was neither shown nor answered within its cooldown, or when it was shown
 * today and not answered yet, so a reload the same day keeps it on screen.
 */
export function offerDue(
  events: readonly EngagementEvent[],
  key: string,
  cooldownDays: number,
  today: LocalDate,
): boolean {
  const from = addDays(today, -(cooldownDays - 1));
  const within = events.filter((event) => event.kind === "offer" && event.key === key && event.localDate >= from);
  if (within.length === 0) return true;
  return within.every((event) => event.localDate === today && choiceOf(event) === null);
}

/** The one timing note or offer Home shows now, or null. Order: moved, night, evening only, suggest, fade, taper. */
export function timingOffer(input: OfferInput): TimingOffer | null {
  const { today, state, learned, events, prefs } = input;
  if (input.child || !prefs.enabled) return null;
  const movedShown = state.moved?.anchor === input.anchorKey;
  const movedAnswered = events.some(
    (event) =>
      event.kind === "offer" &&
      event.key === TIMING_OFFER_KEYS.moved &&
      choiceOf(event) !== null &&
      event.localDate >= (state.moved?.date ?? today),
  );
  if (
    prefs.wird &&
    !state.exact &&
    learned.offset > 0 &&
    input.movedAt &&
    (!movedShown || (state.moved?.date === today && !movedAnswered))
  ) {
    return { kind: "moved", at: input.movedAt };
  }
  // A night sitter's sitting after midnight can count for the day before, so today may still be open.
  if (
    input.nightStart !== null &&
    !state.night &&
    offerDue(events, TIMING_OFFER_KEYS.night, OFFER_COOLDOWN_DAYS.night, today)
  ) {
    return { kind: "night", start: input.nightStart };
  }
  if (!input.doneToday) return null;
  const building = input.lifetime >= L3_LIFETIME;
  if (
    building &&
    prefs.wird &&
    prefs.evening &&
    input.eveningOnly &&
    offerDue(events, TIMING_OFFER_KEYS.eveningOnly, OFFER_COOLDOWN_DAYS.eveningOnly, today)
  ) {
    return { kind: "eveningOnly" };
  }
  if (
    prefs.wird &&
    input.suggestion &&
    offerDue(events, TIMING_OFFER_KEYS.suggest, OFFER_COOLDOWN_DAYS.suggest, today)
  ) {
    return { kind: "suggest", suggestion: input.suggestion };
  }
  if (
    building &&
    prefs.evening &&
    input.fadeDue !== null &&
    input.fade &&
    !state.fade &&
    offerDue(events, TIMING_OFFER_KEYS.fade, OFFER_COOLDOWN_DAYS.fade, today)
  ) {
    return { kind: "fade", at: input.fade.at, usual: input.fade.usual, because: input.fadeDue };
  }
  // 3.10: with both reminders on, a steady user is asked once whether one is enough.
  if (
    input.taperDue === true &&
    prefs.wird &&
    prefs.evening &&
    !state.taper &&
    offerDue(events, TIMING_OFFER_KEYS.taper, OFFER_COOLDOWN_DAYS.taper, today)
  ) {
    return { kind: "taper" };
  }
  return null;
}
