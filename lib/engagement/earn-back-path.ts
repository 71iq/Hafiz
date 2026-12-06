/**
 * Engagement spec v4, 8.2.9: the one way back an earn-back line names. The window is 3 days; the
 * streak comes back with the wird on all 3, or the full wird on 2 (STR-17, lib/habit/earn-back.ts).
 * earnBackPath words only a path the user can still meet from now on, and returns null when none is
 * left, so no surface promises a comeback that the window no longer allows.
 */
import { addDays, datesBetween, type LocalDate } from "@/lib/habit/dates";
import type { EarnBack } from "@/lib/habit/earn-back";

export type EarnBackPathKey =
  | "path.either3"
  | "path.todayTomorrow"
  | "path.tomorrowNext"
  | "path.today1"
  | "path.tomorrow1"
  | "path.full2"
  | "path.fullToday"
  | "path.fullTomorrow";

export type EarnBackPath = Readonly<{
  key: EarnBackPathKey;
  /** The short form for the widget (`{{path.short}}`). */
  shortKey: `${EarnBackPathKey}.short`;
  /** For path.tomorrowNext: the day after tomorrow, named by weekday. */
  weekdayDate: LocalDate | null;
}>;

const DAYS_NEEDED = 3;
const FULL_DAYS_NEEDED = 2;

export type EarnBackPathInput = Readonly<{
  /** Wird days still needed in the window. */
  needed: number;
  /** Full-wird days still needed in the window. */
  fullNeeded: number;
  /** Days of the window from today, today included, through its last day. */
  daysLeft: number;
  /** Today already counts in the window as a wird day. */
  todayCounted: boolean;
  /** Today already has the full wird. Without it, a counted today can still become a full day. */
  todayFull: boolean;
}>;

function path(key: EarnBackPathKey, weekdayDate: LocalDate | null = null): EarnBackPath {
  return { key, shortKey: `${key}.short`, weekdayDate };
}

/**
 * The 8.2.9 path for a window state, or null when no path can still be met. Days still open for the
 * wird path are the window's days from today, without today once it counts; for the full-wird path,
 * without today once it is full. The wird path comes first while it fits; otherwise the full-wird
 * path, which needs fewer days.
 */
export function earnBackPathFor(input: EarnBackPathInput, today: LocalDate): EarnBackPath | null {
  const { needed, fullNeeded, daysLeft, todayCounted, todayFull } = input;
  if (needed <= 0 || fullNeeded <= 0 || daysLeft <= 0) return null;
  const open = daysLeft - (todayCounted ? 1 : 0);
  const todayOpen = !todayCounted;
  if (needed <= open) {
    if (needed === 3 && open === 3) return path("path.either3");
    if (needed === 2 && open === 2)
      return todayOpen ? path("path.todayTomorrow") : path("path.tomorrowNext", addDays(today, 2));
    if (needed === 1) return todayOpen ? path("path.today1") : path("path.tomorrow1");
  }
  const fullOpen = daysLeft - (todayFull ? 1 : 0);
  if (fullNeeded <= fullOpen) {
    if (fullNeeded === 2 && fullOpen === 2 && !todayFull) return path("path.full2");
    if (fullNeeded === 1) return todayFull ? path("path.fullTomorrow") : path("path.fullToday");
  }
  return null;
}

/** The path for an open earn-back on `today`: `doneToday` from the streak, `todayFull` from today's row. */
export function earnBackPath(
  earnBack: EarnBack,
  today: LocalDate,
  doneToday: boolean,
  todayFull = false,
): EarnBackPath | null {
  if (earnBack.succeeded || today > earnBack.windowEnd) return null;
  const from = today < earnBack.windowStart ? earnBack.windowStart : today;
  const daysLeft = datesBetween(from, earnBack.windowEnd).length;
  return earnBackPathFor(
    {
      needed: DAYS_NEEDED - earnBack.daysDone,
      fullNeeded: FULL_DAYS_NEEDED - earnBack.fullDone,
      daysLeft,
      todayCounted: doneToday,
      todayFull: doneToday && todayFull,
    },
    today,
  );
}
