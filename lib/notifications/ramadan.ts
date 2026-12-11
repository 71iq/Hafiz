import { addDays, type LocalDate } from "@/lib/habit/dates";
import { MAX_HIJRI_OFFSET } from "@/lib/habit/settings";

export type HijriDate = Readonly<{ year: number; month: number; day: number }>;

let formatter: Intl.DateTimeFormat | null | undefined;
const MAX_HIJRI_CACHE = 512;
const hijriCache = new Map<LocalDate, HijriDate | null>();

function umalquraFormatter(): Intl.DateTimeFormat | null {
  if (formatter !== undefined) return formatter;
  try {
    const candidate = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
      timeZone: "UTC",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
    formatter = candidate.resolvedOptions().calendar === "islamic-umalqura" ? candidate : null;
  } catch {
    formatter = null;
  }
  return formatter;
}

/** Tests replace Intl.DateTimeFormat; this drops the cached formatter so the next read builds a new one. */
export function resetHijriCalendarForTests(): void {
  formatter = undefined;
  hijriCache.clear();
}

/**
 * The Umm al-Qura date for a civil date, or null when the runtime's Intl has no such calendar.
 * Callers skip Ramadan behavior in that case (NOT-10) instead of guessing.
 */
export function hijriDateOf(date: LocalDate): HijriDate | null {
  if (hijriCache.has(date)) {
    const hit = hijriCache.get(date) ?? null;
    // Refresh LRU order.
    hijriCache.delete(date);
    hijriCache.set(date, hit);
    return hit;
  }
  const format = umalquraFormatter();
  if (!format) return null;
  try {
    const parts = format.formatToParts(new Date(`${date}T12:00:00Z`));
    const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
    const result = { year: read("year"), month: read("month"), day: read("day") };
    const value =
      Number.isInteger(result.year) && Number.isInteger(result.month) && Number.isInteger(result.day) ? result : null;
    if (hijriCache.size >= MAX_HIJRI_CACHE) {
      const oldest = hijriCache.keys().next().value;
      if (oldest !== undefined) hijriCache.delete(oldest);
    }
    hijriCache.set(date, value);
    return value;
  } catch {
    return null;
  }
}

export const MUHARRAM_MONTH = 1;
const SHABAN_MONTH = 8;
export const RAMADAN_MONTH = 9;
export const SHAWWAL_MONTH = 10;
export const DHUL_HIJJAH_MONTH = 12;

export type RamadanOfferKey = "notifRamadanOffer" | "notifRamadanOfferRest";

/** GR2-01: "Ramadan has begun" holds for its first week (1 to 7 Ramadan); from the 8th the offer is for the rest of it. */
export function ramadanOfferKey(hijriDay: number): RamadanOfferKey {
  return hijriDay <= 7 ? "notifRamadanOffer" : "notifRamadanOfferRest";
}

/**
 * D-32: the Hijri date the user sees, the Umm al-Qura date moved by habit_hijri_offset. An offset of
 * +1 means the month began a day earlier where the user lives, so today reads as tomorrow's date.
 */
export function adjustedHijriDateOf(date: LocalDate, offset: number): HijriDate | null {
  return hijriDateOf(offset === 0 ? date : addDays(date, offset));
}

export function isRamadan(date: LocalDate): boolean {
  return hijriDateOf(date)?.month === RAMADAN_MONTH;
}

/**
 * D-32, 6.8: Ramadan on the adjusted Hijri date, for the Ramadan anchor, the banner and the
 * `!ramadan` lines, so they start and end on the same day as the Ramadan plan and the seasons.
 */
export function ramadanOn(hijriOffset: number): (date: LocalDate) => boolean {
  return hijriOffset === 0 ? isRamadan : (date) => adjustedHijriDateOf(date, hijriOffset)?.month === RAMADAN_MONTH;
}

/**
 * 3.11 and 6.8: the fresh-start day a Hijri date is, for someone away 31 to 119 days.
 * - `ramadan`: 1 Ramadan, which brings the season invitation instead of a landmark line.
 * - `dhulHijjah`: 1 Dhul-Hijjah, the first of its first ten days, likewise a season invitation (GR1-06).
 * - `muharram`: 1 Muharram, the new Hijri year, with its own line.
 * - `month`: the 1st of any other month except Shawwal, whose first day is Eid.
 * - `afterEid`: 4 Shawwal and 14 Dhul-Hijjah, the days after the Eid days.
 */
export type HijriLandmark =
  | Readonly<{ kind: "ramadan" }>
  | Readonly<{ kind: "dhulHijjah" }>
  | Readonly<{ kind: "muharram" }>
  | Readonly<{ kind: "month"; month: number }>
  | Readonly<{ kind: "afterEid" }>;

export function hijriLandmarkOf(hijri: HijriDate | null): HijriLandmark | null {
  if (hijri === null) return null;
  if (hijri.day === 1) {
    if (hijri.month === RAMADAN_MONTH) return { kind: "ramadan" };
    if (hijri.month === DHUL_HIJJAH_MONTH) return { kind: "dhulHijjah" };
    if (hijri.month === MUHARRAM_MONTH) return { kind: "muharram" };
    // 1 Shawwal is Eid morning: a "new streak" invitation would compete with the holiday (3.11).
    if (hijri.month === SHAWWAL_MONTH) return null;
    return { kind: "month", month: hijri.month };
  }
  if ((hijri.month === SHAWWAL_MONTH && hijri.day === 4) || (hijri.month === DHUL_HIJJAH_MONTH && hijri.day === 14)) {
    return { kind: "afterEid" };
  }
  return null;
}

/**
 * 6.8, D-32: the month a Moonsighting Committee user is asked about on the evening of 29 Sha'ban or
 * 29 Ramadan (adjusted), with its Hijri year: Ramadan or Shawwal. Null on every other date.
 */
export type HijriCheckMonth = Readonly<{ month: number; year: number }>;

export function hijriCheckMonthOn(date: LocalDate, offset: number): HijriCheckMonth | null {
  const hijri = adjustedHijriDateOf(date, offset);
  if (hijri === null || hijri.day !== 29) return null;
  if (hijri.month !== SHABAN_MONTH && hijri.month !== RAMADAN_MONTH) return null;
  return { month: hijri.month + 1, year: hijri.year };
}

/**
 * 6.8, D-32: the offset after an answer to "Has {{month}} begun where you are?", asked on the evening
 * of `date`. Yes: the month's first day is tomorrow. Not yet: the day after. The offset is the one
 * within 2 days either way that puts day 1 of the month there, nearest the current offset; null when
 * none does, so the offset stays as it is.
 */
export function hijriOffsetForAnswer(
  date: LocalDate,
  offset: number,
  answer: "yes" | "no",
  month: HijriCheckMonth,
): number | null {
  const firstDay = addDays(date, answer === "yes" ? 1 : 2);
  const fits: number[] = [];
  for (let candidate = -MAX_HIJRI_OFFSET; candidate <= MAX_HIJRI_OFFSET; candidate += 1) {
    const hijri = adjustedHijriDateOf(firstDay, candidate);
    if (hijri && hijri.month === month.month && hijri.day === 1 && hijri.year === month.year) fits.push(candidate);
  }
  if (fits.length === 0) return null;
  return fits.reduce((best, candidate) => (Math.abs(candidate - offset) < Math.abs(best - offset) ? candidate : best));
}
