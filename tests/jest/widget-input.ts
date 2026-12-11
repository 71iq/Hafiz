/**
 * Shared inputs for the widget timeline and copy tests: a fixed UTC+3 clock (Asia/Riyadh has no
 * daylight saving), synthetic habit days and a WidgetBuildInput with the engagement defaults.
 */
import { civilFromDays, parseDateDays, type LocalDate } from "@/lib/habit/dates";
import type { DayStatus, HabitDay, HabitPause } from "@/lib/habit/types";
import type { DayClock } from "@/lib/notifications/clock";
import type { ReminderAnchor } from "@/lib/notifications/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import type { WidgetPlanFacts } from "@/lib/widget/copy";
import { WIDGET_PALETTES } from "@/lib/widget/palette";
import { selectWidgetEntry, type WidgetBuildInput } from "@/lib/widget/timeline";
import type { WidgetEntry, WidgetTimeline } from "@/lib/widget/types";

const OFFSET_MS = 3 * 60 * 60_000;
export const CLOCK: DayClock = {
  at: (date, minutes) => new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60_000 - OFFSET_MS),
  dateOf: (at) => new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10),
  minutesOf: (at) => {
    const local = new Date(at.getTime() + OFFSET_MS);
    return local.getUTCHours() * 60 + local.getUTCMinutes();
  },
  weekdayOf: (date) => new Date(`${date}T00:00:00Z`).getUTCDay(),
};

/** Monday 2026-11-23. */
export const D: LocalDate = "2026-11-23";
/** Friday 2026-11-27. */
export const FRIDAY: LocalDate = "2026-11-27";

/** Dhuhr moves a little each day, so cutoffs differ from 12:30. */
export function prayerTimes(date: LocalDate): DayPrayerTimes {
  const drift = Number(date.slice(8, 10)) % 7;
  const at = (minutes: number) => CLOCK.at(date, minutes + drift);
  return { fajr: at(290), sunrise: at(370), dhuhr: at(705), asr: at(890), maghrib: at(1020), isha: at(1110) };
}

export function days(status: DayStatus, from: LocalDate, to: LocalDate, fullMet = false): HabitDay[] {
  const list: HabitDay[] = [];
  for (let z = parseDateDays(from), end = parseDateDays(to); z <= end; z += 1) {
    list.push({ localDate: civilFromDays(z), status, fullMet });
  }
  return list;
}

function noPlan(date: LocalDate = D): WidgetPlanFacts {
  return { date, plan: "none", reviewLeft: false, pagesLeft: 0, minutesLeft: 0, moreDueAt: null };
}

export function pagePlan(date: LocalDate = D, pagesLeft = 3): WidgetPlanFacts {
  return { date, plan: "pages", reviewLeft: true, pagesLeft, minutesLeft: pagesLeft * 5, moreDueAt: null };
}

export type WidgetOptions = Partial<Omit<WidgetBuildInput, "habit" | "clockInput">> & {
  days?: readonly HabitDay[];
  pause?: HabitPause | null;
  clock?: DayClock;
  prayers?: (date: LocalDate) => DayPrayerTimes | null;
  anchor?: ReminderAnchor;
  sleepMinutes?: number;
};

/** 06:00 clock anchor, 23:00 sleep time and no prayer times unless the options say otherwise. */
export function widgetInput(options: WidgetOptions = {}): WidgetBuildInput {
  const clock = options.clock ?? CLOCK;
  const now = options.now ?? clock.at(D, 9 * 60);
  const { days: list, pause, prayers, anchor, sleepMinutes, clock: _clock, ...rest } = options;
  return {
    now,
    clockInput: {
      clock,
      prayers: prayers ?? (() => null),
      anchor: anchor ?? { kind: "clock", minutes: 6 * 60 },
      reviewAnchor: null,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: sleepMinutes ?? 23 * 60,
    },
    timeZone: "Asia/Riyadh",
    habit: { days: list ?? [], pause: pause ?? null },
    plan: noPlan(clock.dateOf(now)),
    language: "en",
    appearance: { colorMode: "fixed", colors: WIDGET_PALETTES.white },
    showZayt: true,
    showNumbers: true,
    ...rest,
  };
}

export function entryAt(timeline: WidgetTimeline, instant: Date): WidgetEntry {
  const selection = selectWidgetEntry(timeline, instant.getTime(), true);
  if (selection.kind !== "entry") throw new Error(`No entry at ${instant.toISOString()}: ${selection.reason}`);
  return selection.entry;
}

/** Text an entry puts on screen or reads aloud. */
export function entryTexts(entry: WidgetEntry): string[] {
  return [entry.count, entry.line, entry.later, entry.note, entry.contentDescription].filter(
    (value): value is string => value !== null,
  );
}

export const at = (date: LocalDate, hours: number, minutes = 0) => CLOCK.at(date, hours * 60 + minutes);
