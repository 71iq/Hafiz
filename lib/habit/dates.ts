/**
 * Calendar days for the wird habit. A local date is a day in the zone the device was in when the
 * event happened, written YYYY-MM-DD. Arithmetic runs on the calendar itself, through UTC midnights,
 * so daylight saving and time-zone travel never add or drop a day.
 */
export type LocalDate = string;

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Proleptic Gregorian days since 1970-01-01 (Howard Hinnant's civil-from-days / days-from-civil). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

const CIVIL_FROM_DAYS_CACHE = new Map<number, LocalDate>();
const MAX_CIVIL_CACHE = 4096;

export function civilFromDays(z: number): LocalDate {
  const cached = CIVIL_FROM_DAYS_CACHE.get(z);
  if (cached !== undefined) return cached;
  const shifted = z + 719468;
  const era = Math.floor(shifted / 146097);
  const doe = shifted - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const year = y + (m <= 2 ? 1 : 0);
  const ys = year < 1000 ? String(year).padStart(4, "0") : String(year);
  const ms = m < 10 ? `0${m}` : String(m);
  const ds = d < 10 ? `0${d}` : String(d);
  const result = `${ys}-${ms}-${ds}`;
  if (CIVIL_FROM_DAYS_CACHE.size >= MAX_CIVIL_CACHE) CIVIL_FROM_DAYS_CACHE.clear();
  CIVIL_FROM_DAYS_CACHE.set(z, result);
  return result;
}

export function parseDateDays(date: LocalDate): number {
  const year =
    (date.charCodeAt(0) - 48) * 1000 +
    (date.charCodeAt(1) - 48) * 100 +
    (date.charCodeAt(2) - 48) * 10 +
    (date.charCodeAt(3) - 48);
  const month = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
  const day = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
  return daysFromCivil(year, month, day);
}

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== "string") return false;
  const match = LOCAL_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  return civilFromDays(daysFromCivil(year, month, day)) === value;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return civilFromDays(parseDateDays(date) + days);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function diffDays(from: LocalDate, to: LocalDate): number {
  return parseDateDays(to) - parseDateDays(from);
}

/** 0 is Sunday, as in Date.getDay. */
export function weekdayOf(date: LocalDate): number {
  return (((parseDateDays(date) + 4) % 7) + 7) % 7;
}

/** The first day of the week containing `date`, for a week starting on `weekStart` (0 is Sunday). */
export function startOfWeek(date: LocalDate, weekStart: number): LocalDate {
  const z = parseDateDays(date);
  const weekday = (((z + 4) % 7) + 7) % 7;
  return civilFromDays(z - ((weekday - weekStart + 7) % 7));
}

/** The device's local date for an instant. */
export function localDateOf(at: Date): LocalDate {
  const year = at.getFullYear();
  const month = at.getMonth() + 1;
  const day = at.getDate();
  return `${year}-${month < 10 ? `0${month}` : month}-${day < 10 ? `0${day}` : day}`;
}

/** The instant of a wall-clock time on a local date in the device's zone. */
export function atLocalTime(date: LocalDate, minutesOfDay: number): Date {
  const year =
    (date.charCodeAt(0) - 48) * 1000 +
    (date.charCodeAt(1) - 48) * 100 +
    (date.charCodeAt(2) - 48) * 10 +
    (date.charCodeAt(3) - 48);
  const month = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
  const day = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
  return new Date(year, month - 1, day, Math.floor(minutesOfDay / 60), minutesOfDay % 60, 0, 0);
}

/**
 * The device's IANA zone, stored beside each event so its date stays fixed after travel. Falls back
 * to a fixed offset when the runtime cannot name the zone.
 */
export function deviceTimeZone(at = new Date()): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone === "string" && zone.length > 0) return zone;
  } catch {
    // Fall through to the offset form.
  }
  const offset = -at.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return `UTC${sign}${hours}:${minutes}`;
}

/**
 * The device's zone and current offset, which change together when the user travels or the device
 * changes zone. Screens and reminders compare it to notice a change while the app stays open.
 */
export function deviceZoneKey(at = new Date()): string {
  return `${deviceTimeZone(at)}|${at.getTimezoneOffset()}`;
}

/** Every date from `from` to `to`, inclusive. Empty when `to` is before `from`. */
export function datesBetween(from: LocalDate, to: LocalDate): LocalDate[] {
  const start = parseDateDays(from);
  const days = parseDateDays(to) - start;
  const dates: LocalDate[] = [];
  for (let i = 0; i <= days; i += 1) dates.push(civilFromDays(start + i));
  return dates;
}
