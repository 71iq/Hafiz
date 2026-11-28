import { addDays, type LocalDate } from "@/lib/habit/dates";
import { lifetimeWirdDays, toDayMap } from "@/lib/habit/streak";
import type { HabitPause, HabitDay } from "@/lib/habit/types";
import type { DayClock } from "@/lib/notifications/clock";
import { makeUpCutoff } from "@/lib/notifications/day-times";
import { createHabitProjector, type HabitProjectionInput } from "@/lib/notifications/habit-projection";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { describeWidgetEntry, WIDGET_URGENCY_HOURS, type WidgetPlanFacts } from "@/lib/widget/copy";
import type { WidgetAppearance } from "@/lib/widget/palette";
import {
  WIDGET_HORIZON_DAYS,
  WIDGET_MAX_ENTRIES,
  WIDGET_TIMELINE_VERSION,
  type WidgetEntry,
  type WidgetEntryContent,
  type WidgetTimeline,
} from "@/lib/widget/types";

export type WidgetBuildInput = Readonly<{
  now: Date;
  clock: DayClock;
  timeZone: string;
  habit: HabitProjectionInput["habit"];
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  /** The streak-at-risk time from buildDayTimes, where the calm evening band starts (spec 4.5). */
  eveningStartsAt: (date: LocalDate) => Date;
  plan: WidgetPlanFacts;
  language: "en" | "ar";
  appearance: WidgetAppearance;
  showZayt: boolean;
  showNumbers: boolean;
  /** When today's wird was finished, for the relieved face after a late finish; null when unknown. */
  todayFinishedAt: Date | null;
  /** The minimum wird, for the step lines (8.7). */
  minimum?: Readonly<{ pages: number; minutes: number }>;
  showStreak?: boolean;
  /** D-53 calm evenings: no stake lines. */
  calmEvenings?: boolean;
}>;

function sameContent(a: WidgetEntryContent, b: WidgetEntryContent): boolean {
  return (
    a.state === b.state &&
    a.urgency === b.urgency &&
    a.scene === b.scene &&
    a.pose === b.pose &&
    a.flame === b.flame &&
    a.tier === b.tier &&
    a.count === b.count &&
    a.line === b.line &&
    a.note === b.note &&
    a.week.every((day, index) => day.mark === b.week[index].mark && day.label === b.week[index].label) &&
    a.contentDescription === b.contentDescription &&
    a.tap === b.tap
  );
}

/**
 * Spec 7.2: the next 7 local days for a person who does nothing more, as entries that start at each
 * instant the widget can change: now, each local midnight, each make-up cutoff (where yesterday's
 * window closes and grace settles), each evening start, 20:00, each urgency step before midnight
 * and before each cutoff (12, 8, 4, 2 and 1 hours left), and when more review comes due today.
 * lib/habit's projection applies every streak rule; this only words the result. Pure.
 */
export function buildWidgetTimeline(input: WidgetBuildInput): WidgetTimeline {
  const { now, clock, prayers } = input;
  const today = clock.dateOf(now);
  const expiresAt = clock.at(addDays(today, WIDGET_HORIZON_DAYS), 0).getTime();
  const nowMs = now.getTime();

  const candidates = [nowMs];
  for (let offset = 0; offset < WIDGET_HORIZON_DAYS; offset += 1) {
    const date = addDays(today, offset);
    const midnight = clock.at(addDays(date, 1), 0).getTime();
    const cutoff = makeUpCutoff({ clock, prayers }, addDays(date, -1)).getTime();
    candidates.push(
      clock.at(date, 0).getTime(),
      cutoff,
      input.eveningStartsAt(date).getTime(),
      clock.at(date, 20 * 60).getTime(),
      ...WIDGET_URGENCY_HOURS.flatMap((hours) => [midnight - hours * 3_600_000, cutoff - hours * 3_600_000]),
    );
  }
  if (input.plan.moreDueAt) candidates.push(input.plan.moreDueAt.getTime());
  const instants = [...new Set(candidates.filter((at) => at >= nowMs && at < expiresAt))].sort((a, b) => a - b);

  const projector = createHabitProjector({ habit: input.habit, clock, prayers }, today);
  // Lifetime reads the stored days: the projection summarizes older history and adds no wird days.
  const storedDays = toDayMap(input.habit.days);
  const copyInput = { ...input, lifetimeThrough: (date: LocalDate) => lifetimeWirdDays(storedDays, date) };
  const entries: WidgetEntry[] = [];
  let previous: WidgetEntryContent | null = null;
  // A full entry list ends the timeline early, at the change it has no room for.
  let end = expiresAt;
  for (const startsAt of instants) {
    const at = new Date(startsAt);
    const content = describeWidgetEntry(projector(clock.dateOf(at), at), at, copyInput);
    if (previous && sameContent(previous, content)) continue;
    if (entries.length === WIDGET_MAX_ENTRIES) {
      end = startsAt;
      break;
    }
    entries.push({ startsAt, ...content });
    previous = content;
  }

  return {
    version: WIDGET_TIMELINE_VERSION,
    generatedAt: nowMs,
    expiresAt: end,
    timeZone: input.timeZone,
    language: input.language,
    direction: input.language === "ar" ? "rtl" : "ltr",
    colorMode: input.appearance.colorMode,
    colors: input.appearance.colorMode === "fixed" ? input.appearance.colors : null,
    entries,
  };
}

export type WidgetSelection =
  | Readonly<{ kind: "entry"; entry: WidgetEntry; nextBoundary: number }>
  | Readonly<{ kind: "neutral"; reason: "zone" | "early" | "expired" }>;

/**
 * Spec 7.5, the reference for WidgetSelector in Kotlin: the entry active at `nowMs`, or the neutral
 * state after a time zone change, before the first entry or once the timeline has run out.
 */
export function selectWidgetEntry(timeline: WidgetTimeline, nowMs: number, zoneMatches: boolean): WidgetSelection {
  if (!zoneMatches) return { kind: "neutral", reason: "zone" };
  const { entries } = timeline;
  if (nowMs < entries[0].startsAt) return { kind: "neutral", reason: "early" };
  if (nowMs >= timeline.expiresAt) return { kind: "neutral", reason: "expired" };
  let index = 0;
  while (index + 1 < entries.length && entries[index + 1].startsAt <= nowMs) index += 1;
  const next = entries[index + 1];
  return { kind: "entry", entry: entries[index], nextBoundary: next ? next.startsAt : timeline.expiresAt };
}
