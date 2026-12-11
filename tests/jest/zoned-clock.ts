import type { DayClock } from "@/lib/notifications/clock";

const BUCKET_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
const clockCache = new Map<string, DayClock>();

/** A clock for a named IANA zone, independent of the machine running the tests. */
export function zonedClock(timeZone: string): DayClock {
  const cached = clockCache.get(timeZone);
  if (cached) return cached;

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const offsetByBucket = new Map<number, number>();
  const offsetAt = (ms: number): number => {
    const bucket = Math.floor(ms / BUCKET_MS);
    let offset = offsetByBucket.get(bucket);
    if (offset === undefined) {
      const sampleMs = bucket * BUCKET_MS;
      let year = 0;
      let month = 0;
      let day = 0;
      let hour = 0;
      let minute = 0;
      let second = 0;
      for (const part of parts.formatToParts(new Date(sampleMs))) {
        if (part.type === "year") year = Number(part.value);
        else if (part.type === "month") month = Number(part.value);
        else if (part.type === "day") day = Number(part.value);
        else if (part.type === "hour") hour = Number(part.value);
        else if (part.type === "minute") minute = Number(part.value);
        else if (part.type === "second") second = Number(part.value);
      }
      offset = Date.UTC(year, month - 1, day, hour, minute, second) - sampleMs;
      offsetByBucket.set(bucket, offset);
    }
    return offset;
  };
  const clock: DayClock = {
    at: (date, minutes) => {
      const year =
        (date.charCodeAt(0) - 48) * 1000 +
        (date.charCodeAt(1) - 48) * 100 +
        (date.charCodeAt(2) - 48) * 10 +
        (date.charCodeAt(3) - 48);
      const month = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
      const day = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
      const guess = Date.UTC(year, month - 1, day, 0, minutes);
      let instant = guess - offsetAt(guess);
      instant = guess - offsetAt(instant);
      return new Date(instant);
    },
    dateOf: (at) => {
      const ms = at.getTime();
      const local = new Date(ms + offsetAt(ms));
      const y = local.getUTCFullYear();
      const m = local.getUTCMonth() + 1;
      const d = local.getUTCDate();
      return `${y}-${m < 10 ? `0${m}` : m}-${d < 10 ? `0${d}` : d}`;
    },
    minutesOf: (at) => {
      const ms = at.getTime();
      const localMs = ms + offsetAt(ms);
      const dayMs = ((localMs % DAY_MS) + DAY_MS) % DAY_MS;
      return Math.floor(dayMs / 60_000);
    },
    weekdayOf: (date) => {
      const year =
        (date.charCodeAt(0) - 48) * 1000 +
        (date.charCodeAt(1) - 48) * 100 +
        (date.charCodeAt(2) - 48) * 10 +
        (date.charCodeAt(3) - 48);
      const month = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
      const day = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
      return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    },
  };
  clockCache.set(timeZone, clock);
  return clock;
}
