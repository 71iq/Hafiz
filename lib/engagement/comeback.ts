/**
 * Engagement spec v4, 3.10 and 3.11: the comeback ladder and the fresh-start landmarks. Pure: the
 * planner passes the gap for a date (days since the last wird day, not counting excused, paused or
 * rest days, lib/engagement/facts.ts gapBefore), the adjusted Hijri date (D-32) and the setup date.
 *
 * - Gap 2 to 6: the short comeback every morning, under back-off.
 * - Gap 7 and 10: comeback-7. Gap 14 and 21: comeback-14. Gap 30: comeback-30.
 * - Gap 31 to 118: only on a landmark, at most one a week, never two on one day.
 * - Gap 119: the stop note (notifTQuietStopP). After it, only the season invitations (LS-10).
 *
 * Landmarks follow the fresh-start effect (Dai, Milkman and Riis 2014): the 1st of a Hijri month
 * other than Ramadan (its own season invitation), Shawwal (Eid morning) and Muharram (its own
 * new-year line); 4 Shawwal and 14 Dhul-Hijjah, the days after the Eid days; 1 Muharram; the setup
 * anniversary; and the week-start day in a week with no other landmark. Friday is not one.
 */
import { addDays, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { hijriLandmarkOf, type HijriDate } from "@/lib/notifications/ramadan";

export type ComebackNoteFamily = "comebackShort" | "comeback7" | "comeback14" | "comeback30";

/** 3.11: the sparse notes after the first week away, by the gap they fall on. */
const LADDER_NOTES: Readonly<Record<number, ComebackNoteFamily>> = {
  7: "comeback7",
  10: "comeback7",
  14: "comeback14",
  21: "comeback14",
  30: "comeback30",
};
export const LADDER_NOTE_GAPS: readonly number[] = Object.keys(LADDER_NOTES).map(Number);
/** Daily short notes run from gap 2 to 6. */
const SHORT_FROM = 2;
const SHORT_TO = 6;
/** Landmarks run from gap 31 to the day before the stop note. */
export const LANDMARK_FROM_GAP = 31;
/** 3.10: LS-8 day 119 gets the stop note; wird reminders stop after it. */
export const STOP_GAP = 119;

/** 8.2.12: the line a landmark day carries. */
export type LandmarkKind = "month" | "year" | "eid" | "anniversary" | "week";
export type Landmark = Readonly<{ kind: LandmarkKind; month?: number }>;

export type ComebackStep =
  | Readonly<{ kind: "note"; family: ComebackNoteFamily; backoff: boolean }>
  | Readonly<{ kind: "landmark"; landmark: Landmark }>
  | Readonly<{ kind: "stop" }>;

export type LandmarkContext = Readonly<{
  /** The gap a date would have with no wird day before it (gapBefore), or null with no wird day ever. */
  gapOn: (date: LocalDate) => number | null;
  /** The adjusted Hijri date (D-32), or null where the device has no Hijri calendar. */
  hijri: (date: LocalDate) => HijriDate | null;
  /** The setup date, or the first habit day when none is stored. Null skips the anniversary. */
  setupDate: LocalDate | null;
  /** 0 is Sunday. */
  weekStart: number;
  /**
   * A date that already carries a season invitation (1 Ramadan for LS-8, 3.11), which counts as the
   * week's re-entry invitation. Left out, none.
   */
  seasonOn?: (date: LocalDate) => boolean;
}>;

/**
 * The first setup anniversary: the same month and day one year later. Only the first, because both
 * 8.2.12 lines say one year. 29 February falls on 28 February, since the next year is never a leap year.
 */
export function isSetupAnniversary(date: LocalDate, setupDate: LocalDate | null): boolean {
  if (setupDate === null) return false;
  const [year, month, day] = date.split("-").map(Number);
  const [setupYear, setupMonth, setupDay] = setupDate.split("-").map(Number);
  if (year !== setupYear + 1) return false;
  if (setupMonth === 2 && setupDay === 29) return month === 2 && day === 28;
  return month === setupMonth && day === setupDay;
}

/**
 * The dated landmark a date is, before the weekly rule: 1 Muharram, the setup anniversary, the day
 * after the Eid days, then a Hijri month start. A date with two keeps the first, so it never gets two.
 * 1 Ramadan and 1 Dhul-Hijjah are not landmarks: their season invitations cover them.
 */
export function datedLandmarkOn(
  date: LocalDate,
  context: Pick<LandmarkContext, "hijri" | "setupDate">,
): Landmark | null {
  const hijri = hijriLandmarkOf(context.hijri(date));
  if (hijri?.kind === "muharram") return { kind: "year" };
  if (isSetupAnniversary(date, context.setupDate)) return { kind: "anniversary" };
  if (hijri?.kind === "afterEid") return { kind: "eid" };
  if (hijri?.kind === "month") return { kind: "month", month: hijri.month };
  return null;
}

function inLandmarkRange(gap: number | null): boolean {
  return gap !== null && gap >= LANDMARK_FROM_GAP && gap < STOP_GAP;
}

/**
 * The re-entry invitation a date of a week carries for someone away 30 to 119 days: the 30-day note,
 * a season invitation or a dated landmark. The first of these in the week is the week's one.
 */
function weekOccupant(date: LocalDate, context: LandmarkContext): "note" | "season" | Landmark | null {
  const gap = context.gapOn(date);
  if (gap === null) return null;
  if (gap === 30) return "note";
  if (gap >= 30 && gap <= STOP_GAP && context.seasonOn?.(date)) return "season";
  if (!inLandmarkRange(gap)) return null;
  return datedLandmarkOn(date, context);
}

/**
 * 3.11: the landmark a date carries under "at most 1 a week, never two on one day". Weeks run from
 * the week-start day. The first re-entry invitation of the week wins (the 30-day note and a season
 * invitation count); a week with none gets the week-start line on its first day.
 */
export function landmarkOn(date: LocalDate, context: LandmarkContext): Landmark | null {
  if (!inLandmarkRange(context.gapOn(date))) return null;
  const start = startOfWeek(date, context.weekStart);
  for (let offset = 0; offset < 7; offset += 1) {
    const day = addDays(start, offset);
    const occupant = weekOccupant(day, context);
    if (occupant === null) continue;
    return day === date && typeof occupant === "object" ? occupant : null;
  }
  return date === start ? { kind: "week" } : null;
}

/** 3.10, 3.11: what the comeback slot carries on a date with this gap, or null for nothing. */
export function comebackStep(date: LocalDate, context: LandmarkContext): ComebackStep | null {
  const gap = context.gapOn(date);
  if (gap === null) return null;
  if (gap >= SHORT_FROM && gap <= SHORT_TO) return { kind: "note", family: "comebackShort", backoff: true };
  const note = LADDER_NOTES[gap];
  if (note) return { kind: "note", family: note, backoff: false };
  if (gap === STOP_GAP) return { kind: "stop" };
  const landmark = landmarkOn(date, context);
  return landmark ? { kind: "landmark", landmark } : null;
}

/** Weekly back-off keeps a note on the week-start day only from this gap on (LS-6). */
const WEEKLY_FALLBACK_FROM_GAP = 7;

/**
 * 3.10: under weekly back-off only the week-start day carries a comeback note. When that day has no
 * step of its own and a later day of its week has a ladder note or the week's landmark, which
 * weekly back-off drops, the week-start day carries it instead: the same note, or the week-start
 * line for a landmark. Null when the week has nothing to move, the stop note is due that week, or
 * the gap is under 7, where the daily short notes already thin to the week-start day.
 */
export function weeklyFallbackOn(date: LocalDate, context: LandmarkContext): ComebackStep | null {
  const gap = context.gapOn(date);
  if (gap === null || gap < WEEKLY_FALLBACK_FROM_GAP || gap >= STOP_GAP) return null;
  if (date !== startOfWeek(date, context.weekStart) || comebackStep(date, context) !== null) return null;
  for (let offset = 1; offset < 7; offset += 1) {
    const step = comebackStep(addDays(date, offset), context);
    if (step === null) continue;
    if (step.kind === "stop") return null;
    if (step.kind === "landmark") return { kind: "landmark", landmark: { kind: "week" } };
    if (!step.backoff) return step;
  }
  return null;
}
