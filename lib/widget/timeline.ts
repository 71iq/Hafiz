import { awakeRoutine, type RoutineFor } from "@/lib/engagement/routine";
import {
  engagementTimes,
  type EngagementClockInput,
  type EngagementProfile,
  type EngagementTimes,
} from "@/lib/engagement/clock";
import { eagerStartOf, expressionBoundaries, realDeadline } from "@/lib/engagement/deadline";
import { eveningKind, kindHolds, type EveningHistory, type EveningKind } from "@/lib/engagement/evening";
import { deriveFacts, isWirdDay, summarizeFactsHistory, type EngagementFacts } from "@/lib/engagement/facts";
import { monthGoalFact, type MonthGoalLookup } from "@/lib/engagement/month";
import { datedHistory, dayInstant, type DatedUse, type LineUse } from "@/lib/engagement/select";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { minimumOn, type LighterStart } from "@/lib/habit/minimum";
import { isRestDay } from "@/lib/habit/rest-days";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import type { DayMap } from "@/lib/habit/streak";
import { createHabitProjector, type HabitProjectionInput } from "@/lib/notifications/habit-projection";
import type { PrayerName } from "@/lib/prayer/times";
import {
  describeWidgetEntry,
  GROVE_MINUTES,
  widgetPickId,
  WIDGET_NIGHT_MINUTES,
  type WidgetCopyInput,
  type WidgetStepSource,
  type WidgetLater,
  type WidgetMoment,
  type WidgetPlanFacts,
} from "@/lib/widget/copy";
import type { PageWidgetFacts } from "@/lib/widget/page";
import type { WidgetAppearance } from "@/lib/widget/palette";
import { utf8Length } from "@/lib/widget/schema";
import {
  WIDGET_HORIZON_DAYS,
  WIDGET_FORECAST_ENTRIES,
  WIDGET_MAX_BYTES,
  WIDGET_MAX_DAY_ENTRIES,
  WIDGET_MAX_ENTRIES,
  WIDGET_TIMELINE_VERSION,
  type WidgetDaylight,
  type WidgetEntry,
  type WidgetEntryContent,
  type WidgetTimeline,
} from "@/lib/widget/types";

const MINUTE = 60_000;
/** Without prayer times, the Friday al-Kahf line ends at 18:00, as copy.ts reads it. */
const KAHF_FALLBACK_END = 18 * 60;
const HOUR = 60 * MINUTE;
/** 4.3: a change point this close to a planned notification moves onto it. */
export const WIDGET_NOTIFICATION_CLEARANCE_MS = 10 * MINUTE;

export type WidgetBuildInput = Readonly<{
  routineFor?: RoutineFor;
  now: Date;
  /** The 2.3 clock: the habit zone, prayer times, the reminder anchors and R. */
  clockInput: EngagementClockInput;
  timeZone: string;
  habit: HabitProjectionInput["habit"];
  plan: WidgetPlanFacts;
  language: "en" | "ar";
  appearance: WidgetAppearance;
  showZayt: boolean;
  zaytTalks?: boolean;
  showNumbers: boolean;
  /** The saved minimum wird, for the step lines (8.7). */
  minimum?: Readonly<{ pages: number; minutes: number }>;
  /** LR-6: a lighter week; each entry date weighs its own minimum (minimumOn). */
  lighter?: LighterStart | null;
  /** GR3: Home's step for today and the plan later dates forecast from, as the reminders read them. */
  stepSource?: WidgetStepSource | null;
  showStreak?: boolean;
  /** D-53 calm evenings: no stake lines. */
  calmEvenings?: boolean;
  /** WP-23: calm evenings by date when a study arm calms some dates (9.4). Overrides `calmEvenings`. */
  calmEveningsOn?: (date: LocalDate) => boolean;
  /** 4.8 Show today's deadline on the widget. On when left out. */
  showDeadline?: boolean;
  /** LS-E (2.6): the wird is kept elsewhere. Off when left out. */
  elsewhere?: boolean;
  /** 2.1 profile: a child's evenings never pass steady. Self when left out. */
  profile?: EngagementProfile;
  /** When the plan was saved, for the first week; the first habit day stands in when null. */
  setupDate?: LocalDate | null;
  /** Today's evening kind as the latest reminder plan stored it (engagement_log), or null. */
  storedEvening?: EveningKind | null;
  /** The evening kinds stored for earlier dates, for the caps and the repeat rule (2.5.1). */
  pastEvenings?: ReadonlyMap<LocalDate, EveningKind>;
  /** Friday al-Kahf is opted in. */
  kahf?: boolean;
  /** The pending Later reminder, or null. */
  later?: WidgetLater | null;
  /** 2.8.1: the widget may offer the Later chip (reminders and the Later type on, Android). */
  laterChip?: boolean;
  /** Epoch ms of the reminders scheduled after now, for the 10-minute clearance. */
  notificationTimes?: readonly number[];
  /** D-10 stored picks, `${date}|${slot}` to key. */
  picks?: ReadonlyMap<string, string>;
  /** 3.9: the lines published for dates before today, for the 10-day rule and month-2 variety. */
  shown?: readonly DatedUse[];
  /** 2.4 monthGoal for a date's facts, as the reminder planner reads it (2.5.1 month). Off when left out. */
  monthGoal?: MonthGoalLookup;
  /** 4.10: today's first due page and a beginner's first lines, for the content widget. */
  page?: PageWidgetFacts | null;
}>;

export type WidgetPick = Readonly<{ date: LocalDate; slot: string; key: string }>;

/**
 * The prayer a date's sitting follows, for "Next: tomorrow after Fajr", or null for a clock anchor,
 * Ramadan's own anchor or no prayer times: no widget line names a clock time (P-06).
 */
export function widgetSittingPrayer(clockInput: EngagementClockInput, date: LocalDate): PrayerName | null {
  return clockInput.anchor.kind === "prayer" &&
    clockInput.prayers(date) !== null &&
    !(clockInput.ramadanAnchor && clockInput.isRamadan(date))
    ? clockInput.anchor.prayer
    : null;
}

function sameContent(a: WidgetEntryContent, b: WidgetEntryContent): boolean {
  return (
    a.state === b.state &&
    a.level === b.level &&
    a.scene === b.scene &&
    a.pose === b.pose &&
    a.flame === b.flame &&
    a.tier === b.tier &&
    a.count === b.count &&
    a.line === b.line &&
    a.lineKey === b.lineKey &&
    a.note === b.note &&
    a.later === b.later &&
    a.laterChip === b.laterChip &&
    a.week.every((day, index) => day.mark === b.week[index].mark && day.label === b.week[index].label) &&
    a.month?.label === b.month?.label &&
    a.month?.short === b.month?.short &&
    a.month?.percent === b.month?.percent &&
    a.contentDescription === b.contentDescription &&
    a.tap === b.tap &&
    a.lineTap === b.lineTap &&
    a.lineDescription === b.lineDescription
  );
}

/** Two entries that differ only in the sky, Zayt's still or the spoken note. */
function onlyCosmetic(a: WidgetEntryContent, b: WidgetEntryContent): boolean {
  return (
    a.state === b.state &&
    a.level === b.level &&
    a.flame === b.flame &&
    a.tier === b.tier &&
    a.count === b.count &&
    a.line === b.line &&
    a.lineKey === b.lineKey &&
    a.later === b.later &&
    a.laterChip === b.laterChip &&
    a.month?.percent === b.month?.percent &&
    a.tap === b.tap &&
    a.lineTap === b.lineTap
  );
}

function minus(at: Date, ms: number): number {
  return at.getTime() - ms;
}

/**
 * Engagement 4.3: the instants a date's entry can change. Hard points (midnight, the make-up cutoff
 * C, deadline faces and bedtime) keep their time. Soft reminder points change the
 * level, the sky or a note, so each may move onto a notification within 10 minutes. No point counts
 * hours (D-60).
 */
function changePoints(
  times: EngagementTimes,
  noon: Date,
  friday: boolean,
  maghrib: Date,
): { hard: number[]; soft: number[] } {
  const rday = times.sleepDayAt;
  const soft = [
    times.wokeAt.getTime(),
    times.anchorAt.getTime(),
    noon.getTime(),
    minus(times.cutoffToday, 3 * HOUR),
    minus(rday, 5 * HOUR),
    eagerStartOf(times, "streakStake").getTime(),
  ];
  if (times.eveningAt) soft.push(times.eveningAt.getTime());
  if (friday) soft.push(maghrib.getTime());
  return { hard: [times.cutoffToday.getTime(), ...expressionBoundaries(times), times.sleepDayAt.getTime()], soft };
}

/** An entry boundary: when it starts, and the instant whose state it shows. */
type Point = Readonly<{ startsAt: number; evalAt: number }>;

/**
 * 4.3: a soft point within 10 minutes of a planned notification moves onto it, unless a hard point
 * lies between them. Moved earlier, it shows the state due at its own time from the notification
 * on, so the change it stands for is not lost.
 */
function clearNotifications(at: number, notifications: readonly number[], hard: readonly number[]): Point {
  let best: number | null = null;
  for (const instant of notifications) {
    const gap = Math.abs(instant - at);
    if (gap > WIDGET_NOTIFICATION_CLEARANCE_MS || (best !== null && gap >= Math.abs(best - at))) continue;
    const [from, to] = instant < at ? [instant, at] : [at, instant];
    if (hard.some((point) => point > from && point <= to)) continue;
    best = instant;
  }
  return best === null ? { startsAt: at, evalAt: at } : { startsAt: best, evalAt: Math.max(best, at) };
}

/**
 * Engagement 4: the next 7 local days for a person who does nothing more, as entries that start at
 * each instant the widget can change (changePoints, plus the plan's next due review and the Later
 * reminder). lib/habit's projection applies every streak rule, lib/engagement the facts, the evening
 * kind and the real deadline; this only words the result. Up to 16 entries per date, 64 in all and
 * 65,536 bytes: a timeline that would exceed them ends at the start of the first day that does, and
 * the next publish extends it. Pure. Returns the timeline and the line picks it used (D-10).
 */
export function buildWidgetTimelineWithPicks(input: WidgetBuildInput): {
  timeline: WidgetTimeline;
  picks: WidgetPick[];
} {
  const { now, clockInput } = input;
  const { clock } = clockInput;
  const today = clock.dateOf(now);
  const horizonEnd = clock.at(addDays(today, WIDGET_HORIZON_DAYS), 0).getTime();
  const nowMs = now.getTime();
  const notifications = (input.notificationTimes ?? []).filter((at) => at > nowMs && at < horizonEnd);

  const timesCache = new Map<LocalDate, EngagementTimes>();
  const timesFor = (date: LocalDate) => {
    let times = timesCache.get(date);
    if (!times) {
      times = engagementTimes(clockInput, date);
      timesCache.set(date, times);
    }
    return times;
  };
  const maghribOf = (date: LocalDate): Date | null => clockInput.prayers(date)?.maghrib ?? null;

  const routines = new Map<LocalDate, ReturnType<typeof awakeRoutine>>();
  const daylight: WidgetDaylight[] = [];
  const appearancePoints = new Set<number>();
  const hardPoints: number[] = [nowMs];
  const softPoints: number[] = [];
  for (let offset = 0; offset < WIDGET_HORIZON_DAYS; offset += 1) {
    const date = addDays(today, offset);
    const times = timesFor(date);
    const friday = input.kahf === true && clock.weekdayOf(date) === 5;
    const prayers = clockInput.prayers(date);
    const maghrib = prayers?.maghrib ?? clock.at(date, KAHF_FALLBACK_END);
    const { hard, soft } = changePoints(times, clock.at(date, 12 * 60), friday, maghrib);
    hardPoints.push(clock.at(date, 0).getTime(), ...hard);
    if (input.showZayt) {
      // Use only the existing offline timetable. Fall back to the illustrated
      // 07:00 sunrise and 18:00 sunset when the two transition windows overlap.
      const rise = prayers ? Math.round(clock.minutesOf(prayers.sunrise) / 60) : 7;
      const set = prayers ? Math.round(clock.minutesOf(prayers.maghrib) / 60) : 18;
      const usable = rise >= 1 && set <= 23 && set - rise >= 4 && set - rise <= 20;
      daylight.push({
        startsAt: clock.at(date, 0).getTime(),
        sunriseHour: usable ? rise : 7,
        sunsetHour: usable ? set : 18,
      });
      const routine = awakeRoutine(input.routineFor?.(date), times);
      routines.set(date, routine);
      for (const minute of GROVE_MINUTES) appearancePoints.add(+clock.at(date, minute));
      if (routine) hardPoints.push(+routine.from, +routine.until);
    }
    softPoints.push(...soft, clock.at(date, WIDGET_NIGHT_MINUTES).getTime());
  }
  // Review due later today and a waiting Later reminder change the entry at their own time.
  if (input.plan.moreDueAt) hardPoints.push(input.plan.moreDueAt.getTime());
  if (input.later) hardPoints.push(input.later.at.getTime());
  const byStart = new Map<number, number>();
  const addPoint = ({ startsAt, evalAt }: Point) => {
    if (startsAt < nowMs || startsAt >= horizonEnd) return;
    byStart.set(startsAt, Math.max(byStart.get(startsAt) ?? startsAt, evalAt));
  };
  for (const at of appearancePoints) addPoint({ startsAt: at, evalAt: at });
  for (const at of hardPoints) addPoint({ startsAt: at, evalAt: at });
  for (const at of softPoints) addPoint(clearNotifications(at, notifications, hardPoints));
  // Boundaries in order of their start; a point moved earlier keeps the ones after it from showing
  // an older state.
  const points: Point[] = [];
  for (const startsAt of [...byStart.keys()].sort((a, b) => a - b)) {
    const evalAt = Math.max(byStart.get(startsAt)!, points.at(-1)?.evalAt ?? startsAt);
    points.push({ startsAt, evalAt });
  }

  const rules = input.habit.rules ?? DEFAULT_HABIT_RULES;
  const projector = createHabitProjector({ habit: input.habit, clock, prayers: clockInput.prayers }, today);
  const earlierHistory = summarizeFactsHistory(
    projector.earlierSettledDays,
    projector.windowCut,
    rules,
    projector.earlierSettledMap,
  );
  const showStreak = input.showStreak !== false;
  const profile = input.profile ?? "self";
  const minimum = input.minimum ?? { pages: 1, minutes: 5 };
  const minimumAt = (date: LocalDate) => minimumOn(minimum, input.lighter, date);
  const restOn = (date: LocalDate) => isRestDay(input.habit.rest ?? null, date);
  const factsCache = new Map<string, { projection: ReturnType<typeof projector>; facts: EngagementFacts; month: ReturnType<NonNullable<MonthGoalLookup>> | null }>();
  const factsAt = (date: LocalDate, at: Date) => {
    const key = `${date}|${at.getTime() < timesFor(date).cutoffToday.getTime() ? 0 : 1}`;
    const cached = factsCache.get(key);
    if (cached) return cached;
    const projection = projector(date, at);
    const windowDays = projector.windowDays(date, at);
    const settled = windowDays !== null ? [] : projector.settledDays(date, at);
    const month =
      input.monthGoal?.(
        windowDays !== null ? projection.days : settled,
        date,
        projection.snapshot.streak.makeUpPending ? addDays(date, -1) : null,
      ) ?? null;
    const facts: EngagementFacts = deriveFacts({
      days: settled,
      earlierHistory: windowDays !== null ? earlierHistory : undefined,
      windowDays: windowDays ?? undefined,
      monthGoal: monthGoalFact(month),
      snapshot: projection.snapshot,
      grace: projection.grace,
      rules,
      setupDate: input.setupDate ?? null,
      profile,
      showStreak,
      minimum: minimumAt(date),
      restDay: restOn(date),
      restDays: restOn,
    });
    const entry = { projection, facts, month };
    factsCache.set(key, entry);
    return entry;
  };

  // 2.5.1: one evening kind per open evening, read at V (or R_day − 2 h without V), as the planner
  // reads it. Today keeps the kind the latest reminder plan stored while its condition holds (P-17).
  const kinds = new Map<LocalDate, EveningKind | null>();
  const history = new Map<LocalDate, EveningKind>(input.pastEvenings ?? []);
  const kindOf = (date: LocalDate): EveningKind | null => {
    if (kinds.has(date)) return kinds.get(date)!;
    for (let offset = 0; addDays(today, offset) < date; offset += 1) kindOf(addDays(today, offset));
    const times = timesFor(date);
    const at = times.eveningAt ?? new Date(times.sleepDayAt.getTime() - 2 * HOUR);
    const { facts } = factsAt(date, at);
    const eveningFacts = { ...facts, calmEvenings: input.calmEveningsOn?.(date) ?? input.calmEvenings ?? false };
    const past: EveningHistory = Array.from({ length: 7 }, (_, index) => history.get(addDays(date, index - 7)) ?? null);
    const stored = date === today ? (input.storedEvening ?? null) : null;
    const kind = stored && facts.dayOpen && kindHolds(stored, eveningFacts) ? stored : eveningKind(eveningFacts, past);
    kinds.set(date, kind);
    if (kind) history.set(date, kind);
    return kind;
  };

  const momentAt = (at: Date): WidgetMoment => {
    const date = clock.dateOf(at);
    const times = timesFor(date);
    const { projection, facts, month } = factsAt(date, at);
    const evening = facts.dayOpen ? kindOf(date) : null;
    const deadline = realDeadline({ facts, times, yesterday: timesFor(addDays(date, -1)), evening, now: at });
    return { projection, facts, times, evening, deadline, month };
  };

  // Lifetime reads the stored days: reuse the projector's storedDays map and binary-search sorted wird dates.
  const storedDays: DayMap = projector.storedDays;
  const sortedWirdDates: LocalDate[] = [];
  for (const [d, day] of storedDays) {
    if (isWirdDay(day)) sortedWirdDates.push(d);
  }
  sortedWirdDates.sort();
  const lifetimeCache = new Map<LocalDate, number>();
  const lifetimeThrough = (date: LocalDate): number => {
    let count = lifetimeCache.get(date);
    if (count === undefined) {
      let lo = 0;
      let hi = sortedWirdDates.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedWirdDates[mid] <= date) lo = mid + 1;
        else hi = mid;
      }
      count = lo;
      lifetimeCache.set(date, count);
    }
    return count;
  };
  const lineHistory: LineUse[] = datedHistory(today, input.shown);
  // D-10: the stored picks, joined by each date's first pick per slot as the build goes, so an
  // afternoon entry knows the morning's `am` line even before it is stored.
  const buildPicks = new Map<string, string>(input.picks ?? []);
  const copyInput: WidgetCopyInput = {
    clock,
    plan: input.plan,
    language: input.language,
    showZayt: input.showZayt,
    zaytTalks: input.zaytTalks,
    showNumbers: input.showNumbers,
    minimum: input.minimum,
    lighter: input.lighter,
    stepSource: input.stepSource ?? null,
    showStreak: input.showStreak,
    calmEvenings: input.calmEvenings,
    calmEveningsOn: input.calmEveningsOn,
    showDeadline: input.showDeadline,
    elsewhere: input.elsewhere,
    kahf: input.kahf,
    maghribAt: maghribOf,
    later: input.later ?? null,
    laterChip: input.laterChip ?? false,
    sittingPrayer: (date) => widgetSittingPrayer(clockInput, date),
    picks: buildPicks,
    history: lineHistory,
    lifetimeThrough,
  };

  type Built = { startsAt: number; date: LocalDate; content: WidgetEntryContent; pick: WidgetPick | null };
  const built: Built[] = [];
  // 3.9: every line a date shows, the morning's and the afternoon's, joins the history the later
  // dates of this build read.
  const historyIds = new Set<string>();
  for (const { startsAt, evalAt } of points) {
    const at = new Date(evalAt);
    const date = clock.dateOf(new Date(startsAt));
    const { content, pick } = describeWidgetEntry(momentAt(at), at, { ...copyInput, routine: routines.get(date) });
    if (pick) {
      const id = widgetPickId(date, pick.slot);
      if (!buildPicks.has(id)) buildPicks.set(id, pick.key);
      if (!historyIds.has(`${date}|${pick.key}`)) {
        historyIds.add(`${date}|${pick.key}`);
        lineHistory.push({ key: pick.key, at: dayInstant(date) });
      }
    }
    if (built.length > 0 && sameContent(built[built.length - 1].content, content)) continue;
    built.push({ startsAt, date, content, pick: pick ? { date, ...pick } : null });
  }

  // A day over budget first drops the changes nobody sees at a glance (the sky,
  // Zayt's still, the spoken note), each held until the day's next kept change.
  const compact: Built[] = [];
  const byDay = new Map<LocalDate, Built[]>();
  for (let i = 0; i < built.length; i += 1) {
    const item = built[i];
    let group = byDay.get(item.date);
    if (!group) {
      group = [];
      byDay.set(item.date, group);
    }
    group.push(item);
  }
  // Give every date enough room for its actions, claims, deadline changes and
  // both edges of an invitation. Spend spare capacity on the nearest dates first.
  const fixed = new Set(hardPoints);
  const optional = (day: Built[], i: number) =>
    i > 0 && !fixed.has(day[i].startsAt) && onlyCosmetic(day[i - 1].content, day[i].content);
  const reserved = new Map<LocalDate, number>();
  let spare = WIDGET_MAX_ENTRIES;
  for (const [date, day] of byDay) {
    const needed = day.filter((_, i) => !optional(day, i)).length;
    const count = Math.min(day.length, Math.max(WIDGET_FORECAST_ENTRIES, needed));
    reserved.set(date, count);
    spare -= count;
  }
  for (const [date, day] of byDay) {
    const count = reserved.get(date)!;
    const budget = Math.min(WIDGET_MAX_DAY_ENTRIES, day.length, count + Math.max(0, spare));
    spare -= budget - count;
    for (const keepFaces of [true, false]) {
      for (let i = day.length - 1; i > 0 && day.length > budget; i--) {
        if (!optional(day, i) || (keepFaces && day[i - 1].content.pose !== day[i].content.pose)) continue;
        day.splice(i, 1);
      }
    }
    for (let i = 0; i < day.length; i += 1) {
      const item = day[i];
      if (compact.length > 0 && sameContent(compact[compact.length - 1].content, item.content)) continue;
      compact.push(item);
    }
  }

  const entries: WidgetEntry[] = [];
  const picks = new Map<string, WidgetPick>();
  const dayCounts = new Map<LocalDate, number>();
  let end = horizonEnd;
  for (const { startsAt, date, content, pick } of compact) {
    const dayCount = dayCounts.get(date) ?? 0;
    if (entries.length === WIDGET_MAX_ENTRIES || dayCount === WIDGET_MAX_DAY_ENTRIES) {
      // Today keeps what fits; a later day that overflows ends the timeline at its midnight.
      end = date === today ? startsAt : clock.at(date, 0).getTime();
      break;
    }
    entries.push({ startsAt, ...content });
    dayCounts.set(date, dayCount + 1);
    // The first pick of a date and slot is the one to keep. An `am` line's afternoon substitute has
    // its own slot (widgetAfternoonSlot), so storing it never replaces the morning line.
    const id = pick ? widgetPickId(date, pick.slot) : null;
    if (pick && id && !picks.has(id)) picks.set(id, pick);
  }
  // An overflowing later day ends the timeline at its midnight, so its entries go.
  while (entries.length > 1 && entries[entries.length - 1].startsAt >= end) entries.pop();

  let timeline: WidgetTimeline = {
    version: WIDGET_TIMELINE_VERSION,
    generatedAt: nowMs,
    expiresAt: end,
    timeZone: input.timeZone,
    language: input.language,
    direction: input.language === "ar" ? "rtl" : "ltr",
    colorMode: input.appearance.colorMode,
    colors: input.appearance.colorMode === "fixed" ? input.appearance.colors : null,
    daylight,
    entries,
  };
  // Over 65,536 bytes: end a day earlier until it fits.
  while (utf8Length(JSON.stringify(timeline)) > WIDGET_MAX_BYTES && timeline.entries.length > 1) {
    const last = timeline.entries[timeline.entries.length - 1];
    const lastDay = clock.dateOf(new Date(last.startsAt));
    const cut = lastDay === today ? last.startsAt : clock.at(lastDay, 0).getTime();
    timeline = {
      ...timeline,
      expiresAt: cut,
      entries: timeline.entries.filter((entry) => entry.startsAt < cut),
    };
  }
  const kept = new Set(timeline.entries.map((entry) => clock.dateOf(new Date(entry.startsAt))));
  return { timeline, picks: [...picks.values()].filter((pick) => kept.has(pick.date)) };
}

/** buildWidgetTimelineWithPicks without the picks. */
export function buildWidgetTimeline(input: WidgetBuildInput): WidgetTimeline {
  return buildWidgetTimelineWithPicks(input).timeline;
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
