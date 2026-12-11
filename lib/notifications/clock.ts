import { localDateOf, weekdayOf, type LocalDate } from "@/lib/habit/dates";

/**
 * Wall-clock conversions for reminder planning. The app uses the device zone; tests pass a clock
 * for a named zone so plans can be checked in any zone and across daylight-saving changes.
 */
export type DayClock = Readonly<{
  /** The instant of a wall-clock minute on a local date. Minutes may run past midnight or below 0. */
  at: (date: LocalDate, minutes: number) => Date;
  dateOf: (at: Date) => LocalDate;
  /** Minutes since local midnight of the instant's own date. */
  minutesOf: (at: Date) => number;
  /** 0 is Sunday. */
  weekdayOf: (date: LocalDate) => number;
}>;

export const deviceClock: DayClock = {
  at: (date, minutes) => {
    const year =
      (date.charCodeAt(0) - 48) * 1000 +
      (date.charCodeAt(1) - 48) * 100 +
      (date.charCodeAt(2) - 48) * 10 +
      (date.charCodeAt(3) - 48);
    const month = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
    const day = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
    return new Date(year, month - 1, day, 0, minutes, 0, 0);
  },
  dateOf: localDateOf,
  minutesOf: (at) => at.getHours() * 60 + at.getMinutes(),
  weekdayOf,
};

/** "05:20" style 24-hour time for a minute of the day. For stored values and logs; screens use formatClockMinutesForDisplay. */
export function formatClockMinutes(minutes: number): string {
  const normalized = ((minutes % 1440) + 1440) % 1440;
  const hours = Math.floor(normalized / 60);
  const mins = normalized % 60;
  return `${hours < 10 ? `0${hours}` : hours}:${mins < 10 ? `0${mins}` : mins}`;
}

const displayFormatters = new Map<"en" | "ar", Intl.DateTimeFormat>();
const MAX_DISPLAY_MINUTES_CACHE = 128;
const displayMinutesCache = new Map<string, string>();

/**
 * A minute of the day as the interface language writes a time: "11:15 PM" in English, and the Arabic
 * form with Arabic-Indic digits in Arabic, matching the other dates and times on screen.
 */
export function formatClockMinutesForDisplay(minutes: number, language: "en" | "ar"): string {
  const normalized = ((minutes % 1440) + 1440) % 1440;
  const cacheKey = `${language}:${normalized}`;
  const cached = displayMinutesCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let formatter = displayFormatters.get(language);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(language === "ar" ? "ar-u-nu-arab" : "en", { hour: "numeric", minute: "2-digit" });
    displayFormatters.set(language, formatter);
  }
  const formatted = formatter.format(new Date(2000, 0, 1, Math.floor(normalized / 60), normalized % 60));
  if (displayMinutesCache.size >= MAX_DISPLAY_MINUTES_CACHE) {
    const oldest = displayMinutesCache.keys().next().value;
    if (oldest !== undefined) displayMinutesCache.delete(oldest);
  }
  displayMinutesCache.set(cacheKey, formatted);
  return formatted;
}
