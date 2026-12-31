import { readReminderPrefs } from "@/lib/notifications/settings";
import { readPracticeTiming } from "@/lib/engagement/timing-load";
import type { DatabaseExecutor } from "@/lib/database/types";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { readCelebrated, readHabitSettings } from "@/lib/habit/settings";
import { monthsMetOf } from "@/lib/engagement/records";
import { sleepMinutesFor } from "@/lib/engagement/clock";
import { isWirdDay } from "@/lib/engagement/facts";
import { computeMetrics, loadMetricInputs, returnsThrough, type MetricInputs } from "@/lib/engagement/metrics";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup, PRAYERS, type DayPrayerTimes, type PrayerName } from "@/lib/prayer/times";

/**
 * 9.2 Your rhythm: wird days in the last 30, when the user usually begins, reminders followed by a
 * session and returns after a break. The user's own figures only: no comparison, no score.
 */
export type UsualStart = Readonly<{ kind: "prayer"; prayer: PrayerName } | { kind: "clock"; minutes: number }>;

export type Rhythm = Readonly<{
  practiceMinute?: number;
  /** rh.kept: wird days in the 30 days through today. */
  kept: number;
  /** rh.time, or null with fewer than 3 wird days that began in the last 28. */
  usualStart: UsualStart | null;
  /** rh.reminders over the last 30 days; total 0 hides the line. */
  reminders: Readonly<{ followed: number; total: number }>;
  /** rh.returns: wird days that ended a gap of 7 or more. */
  returns: number;
  /**
   * rh.months (9.2, M-20): months with the goal met; null until a month has ended under the goal or
   * one was met, so the line never reads 0 before a month could be met.
   */
  monthsMet?: number | null;
  /** rh.months.rule: the share an ended month is judged by, or null while the goal is off. */
  monthsPercent?: number | null;
}>;

const RHYTHM_DAYS = 30;
const START_DAYS = 28;
const MIN_STARTS = 3;

/** The prayer a start came after on its date: the latest prayer at or before it, from Fajr on. */
function prayerBefore(times: DayPrayerTimes, at: Date): PrayerName | null {
  let latest: PrayerName | null = null;
  for (const prayer of PRAYERS) if (times[prayer].getTime() <= at.getTime()) latest = prayer;
  return latest;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

/**
 * The usual start: the first session of each wird day in the last 28. With prayer times, the prayer
 * that most of those starts came after (more than half); otherwise the median clock time.
 */
export function usualStartOf(
  inputs: Pick<MetricInputs, "days" | "sessions" | "now" | "clock">,
  prayerTimes: (date: LocalDate) => DayPrayerTimes | null,
): UsualStart | null {
  const today = inputs.clock.dateOf(inputs.now);
  const wird = new Set(
    inputs.days
      .filter((day) => day.localDate > addDays(today, -START_DAYS) && day.localDate <= today && isWirdDay(day))
      .map((day) => day.localDate),
  );
  const firstByDate = new Map<LocalDate, Date>();
  for (const session of inputs.sessions) {
    if (!wird.has(session.localDate)) continue;
    const at = new Date(session.startedAt);
    const known = firstByDate.get(session.localDate);
    if (!known || at < known) firstByDate.set(session.localDate, at);
  }
  if (firstByDate.size < MIN_STARTS) return null;
  const counts = new Map<PrayerName, number>();
  for (const [date, at] of firstByDate) {
    const times = prayerTimes(date);
    const prayer = times ? prayerBefore(times, at) : null;
    if (prayer) counts.set(prayer, (counts.get(prayer) ?? 0) + 1);
  }
  for (const [prayer, count] of counts) {
    if (count * 2 > firstByDate.size) return { kind: "prayer", prayer };
  }
  return { kind: "clock", minutes: median([...firstByDate.values()].map((at) => inputs.clock.minutesOf(at))) };
}

export function rhythmOf(inputs: MetricInputs, prayerTimes: (date: LocalDate) => DayPrayerTimes | null): Rhythm {
  const today = inputs.clock.dateOf(inputs.now);
  const kept = inputs.days.filter(
    (day) => day.localDate > addDays(today, -RHYTHM_DAYS) && day.localDate <= today && isWirdDay(day),
  ).length;
  const recent = computeMetrics({
    ...inputs,
    notifications: inputs.notifications.filter((row) => row.local_date > addDays(today, -RHYTHM_DAYS)),
  });
  return {
    kept,
    usualStart: usualStartOf(inputs, prayerTimes),
    reminders: { followed: recent.m05.started, total: recent.m05.delivered },
    returns: returnsThrough(inputs.days, today),
  };
}

export async function loadRhythm(
  db: DatabaseExecutor,
  {
    now = new Date(),
    clock = deviceClock,
    language = "en",
  }: { now?: Date; clock?: DayClock; language?: "en" | "ar" } = {},
): Promise<Rhythm> {
  const [settings, location] = await Promise.all([readHabitSettings(db), readPrayerLocation(db)]);
  const inputs = await loadMetricInputs(db, {
    now,
    clock,
    sleepMinutes: sleepMinutesFor(settings.profile, settings.sleepTime),
  });
  const celebrated = await readCelebrated(db);
  const today = clock.dateOf(now);
  const prayers = createPrayerTimesLookup(location);
  const suggestion =
    settings.profile === "child"
      ? null
      : await readReminderPrefs(db)
          .then((prefs) =>
            readPracticeTiming(db, {
              clock,
              now,
              prefs,
              prayers,
              profile: settings.profile,
              hijriOffset: settings.hijriOffset,
            }),
          )
          .then((timing) => timing.routineFor?.(today))
          .catch(() => null);
  const months = monthsMetOf({ days: inputs.days, today, celebrated, settings, language });
  const shown = months.ids.size > 0 || (months.percent !== null && months.ended > 0);
  return {
    ...rhythmOf(inputs, prayers),
    ...(suggestion?.strong ? { practiceMinute: clock.minutesOf(suggestion.center) } : {}),
    monthsMet: shown ? months.ids.size : null,
    monthsPercent: shown ? months.percent : null,
  };
}
