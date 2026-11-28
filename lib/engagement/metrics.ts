import type { DatabaseExecutor } from "@/lib/database/types";
import { addDays, diffDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { isWirdDay } from "@/lib/engagement/facts";
import { readEngagementLog, type EngagementEvent } from "@/lib/engagement/log";
import { copyMetaOf } from "@/lib/engagement/copy-meta";
import { isFired, responseWindowOf } from "@/lib/notifications/log";
import { COUNTED_FOR_BACKOFF, type NotificationLogRow, type NotificationType } from "@/lib/notifications/types";
import type { DayClock } from "@/lib/notifications/clock";
import { readHabitDays } from "@/lib/habit/queries";

/**
 * Section 9.1: the local metrics, computed on the device from habit_days, review_sessions,
 * notification_log and engagement_log. Fixed definitions, so Your rhythm, the opt-in summary and the
 * study read the same numbers. Nothing here leaves the device. A metric whose source has no rows yet
 * (widget events, links, evening kinds, off-app entries, the fade offer, month goals) is null.
 */

export type MetricSession = Readonly<{
  startedAt: string;
  localDate: LocalDate;
  minimumMet: boolean;
}>;

export type MetricNotification = Pick<
  NotificationLogRow,
  "id" | "type" | "template_id" | "local_date" | "scheduled_for" | "delivered_at" | "cancelled_at"
>;

export type MetricInputs = Readonly<{
  now: Date;
  clock: DayClock;
  /** Stored covered days (grace, rest and pause rows included). */
  days: readonly HabitDay[];
  /** The day the plan was set up, or null to use the first recorded day. */
  setupDate: LocalDate | null;
  sessions: readonly MetricSession[];
  notifications: readonly MetricNotification[];
  events: readonly EngagementEvent[];
  /** R, the sleep time, as a minute of the day (01:30 is 90). */
  sleepMinutes: number;
}>;

/** A share with its parts; `share` is null when nothing was eligible. */
export type Share = Readonly<{ count: number; of: number; share: number | null }>;

function share(count: number, of: number): Share {
  return { count, of, share: of > 0 ? count / of : null };
}

export type ConversionCounts = Readonly<{ delivered: number; started: number; minimum: number }>;

export type EngagementMetrics = Readonly<{
  m01: Share;
  m01b: Share;
  m02: Readonly<{ days22to28: boolean | null; days53to60: boolean | null; days173to180: boolean | null }>;
  m03: Share;
  m04: Share;
  m05: ConversionCounts;
  m06: Readonly<{
    byTemplate: Readonly<Record<string, ConversionCounts>>;
    firstSeen: ConversionCounts;
    repeat: ConversionCounts;
  }>;
  m07: Share | null;
  m08: Readonly<{ taps: Share; later: Share }> | null;
  m09: Readonly<Record<string, number>>;
  m10: Readonly<{ opens: number; nights: number }>;
  m11: Share | null;
  m12: number;
  m13: boolean | null;
  m14: number | null;
  m15: Share | null;
  m16: number | null;
  m17: Readonly<{ linked: Share; unlinked: Share }> | null;
  m18: Readonly<Record<string, Readonly<{ evenings: number; conversion: ConversionCounts }>>> | null;
  m18b: Readonly<Record<string, Readonly<{ evenings: number; conversion: ConversionCounts; sameDay: Share }>>> | null;
  m19: Readonly<{ ended: number; userWeeks: number; per100Weeks: number | null; afterEarnBack: Share }>;
  m20: Share | null;
  m21: Readonly<Record<string, Readonly<{ fresh: Share; firstSeen: Share }>>>;
  m22: Readonly<{ stakeDays: Share; otherDays: Share }> | null;
  m23: Readonly<{ offered: number; accepted: number; keptAfter: Share | null }> | null;
  m24: Readonly<Record<string, Share>>;
}>;

const HOUR = 3_600_000;
/** M-01, M-12: the 28 days before today. Today is still open. */
const WINDOW_DAYS = 28;
/** M-05, M-06: the notification log keeps 90 days. */
const CONVERSION_DAYS = 90;
const RETURN_GAP = 7;
const RETURN_WITHIN = 14;
const NOT_COUNTED_AS_GAP = new Set(["excused", "paused"]);

type DayIndex = ReadonlyMap<LocalDate, HabitDay>;

function firstDayOf(inputs: MetricInputs, days: DayIndex): LocalDate | null {
  let first: LocalDate | null = inputs.setupDate;
  for (const date of days.keys()) if (first === null || date < first) first = date;
  for (const session of inputs.sessions) if (first === null || session.localDate < first) first = session.localDate;
  return first;
}

function datesBetween(from: LocalDate, to: LocalDate): LocalDate[] {
  const out: LocalDate[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) out.push(date);
  return out;
}

/** M-01 and M-01b over the 28 days before `today`, from the first recorded day. */
function keptByCutoff(days: DayIndex, today: LocalDate, first: LocalDate | null): { m01: Share; m01b: Share } {
  if (first === null) return { m01: share(0, 0), m01b: share(0, 0) };
  const from = addDays(today, -WINDOW_DAYS) < first ? first : addDays(today, -WINDOW_DAYS);
  let eligible = 0;
  let kept = 0;
  let sameDay = 0;
  for (const date of datesBetween(from, addDays(today, -1))) {
    const status = days.get(date)?.status;
    if (status && NOT_COUNTED_AS_GAP.has(status)) continue;
    eligible += 1;
    if (status === "done" || status === "made_up") kept += 1;
    if (status === "done") sameDay += 1;
  }
  return { m01: share(kept, eligible), m01b: share(sameDay, kept) };
}

function wirdIn(days: DayIndex, from: LocalDate, to: LocalDate): number {
  let count = 0;
  for (const date of datesBetween(from, to)) if (isWirdDay(days.get(date))) count += 1;
  return count;
}

/** M-02: a wird day in each window after setup; null until the window is over or met. */
function retention(days: DayIndex, today: LocalDate, setup: LocalDate | null): EngagementMetrics["m02"] {
  const window = (start: number, end: number): boolean | null => {
    if (setup === null) return null;
    const last = addDays(setup, end) < addDays(today, -1) ? addDays(setup, end) : addDays(today, -1);
    if (last < addDays(setup, start)) return null;
    if (wirdIn(days, addDays(setup, start), last) > 0) return true;
    return addDays(setup, end) < today ? false : null;
  };
  return { days22to28: window(22, 28), days53to60: window(53, 60), days173to180: window(173, 180) };
}

type Lapse = Readonly<{ gap: number; returnDay: LocalDate | null }>;

/**
 * Gaps of 7 or more (2.4: days after a wird day, not counting excused or paused days) and the wird
 * day that ended each one, or null while it is open.
 */
function lapsesOf(days: DayIndex, today: LocalDate): Lapse[] {
  const wird = [...days.values()]
    .filter((day) => isWirdDay(day))
    .map((day) => day.localDate)
    .sort();
  if (wird.length === 0) return [];
  const lapses: Lapse[] = [];
  let gap = 0;
  for (let date = addDays(wird[0]!, 1); date < today; date = addDays(date, 1)) {
    const day = days.get(date);
    if (isWirdDay(day)) {
      if (gap + 1 >= RETURN_GAP) lapses.push({ gap: gap + 1, returnDay: date });
      gap = 0;
    } else if (!(day && NOT_COUNTED_AS_GAP.has(day.status))) {
      gap += 1;
    }
  }
  if (gap >= RETURN_GAP) lapses.push({ gap, returnDay: null });
  return lapses;
}

/** Wird days through `through` that ended a gap of 7 or more (2.4 returns), for rh.returns. */
export function returnsThrough(days: readonly HabitDay[], through: LocalDate): number {
  const index: DayIndex = new Map(days.filter((day) => day.localDate <= through).map((day) => [day.localDate, day]));
  return lapsesOf(index, addDays(through, 1)).filter((lapse) => lapse.returnDay !== null).length;
}

/** M-03: lapses that reached 7 and saw a wird day within the 14 days after; open ones once decided. */
function returnWithin14(lapses: readonly Lapse[]): Share {
  let returned = 0;
  let eligible = 0;
  for (const lapse of lapses) {
    const inTime = lapse.returnDay !== null && lapse.gap <= RETURN_GAP + RETURN_WITHIN;
    if (inTime) {
      returned += 1;
      eligible += 1;
    } else if (lapse.gap > RETURN_GAP + RETURN_WITHIN) {
      eligible += 1;
    }
  }
  return share(returned, eligible);
}

/** M-04: returns followed by 4 or more wird days in the 7 days after, once those 7 days are over. */
function secondWeek(days: DayIndex, lapses: readonly Lapse[], today: LocalDate): Share {
  let good = 0;
  let eligible = 0;
  for (const { returnDay } of lapses) {
    if (returnDay === null || addDays(returnDay, 7) >= today) continue;
    eligible += 1;
    if (wirdIn(days, addDays(returnDay, 1), addDays(returnDay, 7)) >= 4) good += 1;
  }
  return share(good, eligible);
}

function conversionOf(rows: readonly MetricNotification[], sessions: readonly MetricSession[]): ConversionCounts {
  let started = 0;
  let minimum = 0;
  for (const row of rows) {
    const { start, end } = responseWindowOf(row);
    const within = sessions.filter((session) => {
      const at = Date.parse(session.startedAt);
      return at >= start && at <= end;
    });
    if (within.length > 0) started += 1;
    if (within.some((session) => session.minimumMet)) minimum += 1;
  }
  return { delivered: rows.length, started, minimum };
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) continue;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

function stringField(event: EngagementEvent, field: string): string | null {
  const value = event.data[field];
  return typeof value === "string" ? value : null;
}

function booleanField(event: EngagementEvent, field: string): boolean | null {
  const value = event.data[field];
  return typeof value === "boolean" ? value : null;
}

/** M-07: widgets placed 28 or more days ago that were not removed within 28 days. */
function widgetKept(events: readonly EngagementEvent[], today: LocalDate): Share | null {
  const widget = events.filter((event) => event.kind === "widget");
  const placed = widget.filter((event) => event.key === "placed" && addDays(event.localDate, WINDOW_DAYS) <= today);
  if (placed.length === 0) return null;
  const kept = placed.filter(
    (place) =>
      !widget.some(
        (event) =>
          event.key === "removed" && event.at > place.at && event.localDate <= addDays(place.localDate, WINDOW_DAYS),
      ),
  ).length;
  return share(kept, placed.length);
}

function minimumBetween(sessions: readonly MetricSession[], from: number, to: number): boolean {
  return sessions.some((session) => {
    const at = Date.parse(session.startedAt);
    return session.minimumMet && at >= from && at <= to;
  });
}

/** M-08: widget taps followed by the minimum within 30 minutes, and Later taps by the day's R. */
function widgetTaps(
  events: readonly EngagementEvent[],
  sessions: readonly MetricSession[],
  sleepAt: (date: LocalDate) => Date,
): EngagementMetrics["m08"] {
  const taps = events.filter((event) => event.kind === "widget" && event.key === "tap");
  const later = events.filter((event) => event.kind === "widget" && event.key === "later");
  if (taps.length === 0 && later.length === 0) return null;
  const tapped = taps.filter((tap) =>
    minimumBetween(sessions, Date.parse(tap.at), Date.parse(tap.at) + 30 * 60_000),
  ).length;
  const done = later.filter((tap) =>
    minimumBetween(sessions, Date.parse(tap.at), sleepAt(tap.localDate).getTime()),
  ).length;
  return { taps: share(tapped, taps.length), later: share(done, later.length) };
}

/** M-10: opens between R and R + 3 h while that evening's wird was open. */
function lateNightOpens(
  events: readonly EngagementEvent[],
  sleepAt: (date: LocalDate) => Date,
): EngagementMetrics["m10"] {
  const nights = new Set<LocalDate>();
  let opens = 0;
  for (const event of events) {
    if (event.kind !== "open" || booleanField(event, "open") !== true) continue;
    const at = Date.parse(event.at);
    const evening = [event.localDate, addDays(event.localDate, -1)].find((date) => {
      const r = sleepAt(date).getTime();
      return at >= r && at < r + 3 * HOUR;
    });
    if (evening === undefined) continue;
    opens += 1;
    nights.add(evening);
  }
  return { opens, nights: nights.size };
}

/** 9.3 answers. a1 and a5 are autonomous, a2 and a4 controlled, a3 neither (reminder dependence). */
export const MOTIVATION_ANSWERS = ["a1", "a2", "a3", "a4", "a5"] as const;
export type MotivationAnswer = (typeof MOTIVATION_ANSWERS)[number];
const AUTONOMOUS = new Set(["a1", "a5"]);
const CONTROLLED = new Set(["a2", "a4"]);

/** M-11: the share of autonomous answers among autonomous and controlled ones. */
function motivationIndex(events: readonly EngagementEvent[]): Share | null {
  const answers = events.filter((event) => event.kind === "motivation").map((event) => stringField(event, "answer"));
  const autonomous = answers.filter((answer) => answer !== null && AUTONOMOUS.has(answer)).length;
  const controlled = answers.filter((answer) => answer !== null && CONTROLLED.has(answer)).length;
  return autonomous + controlled > 0 ? share(autonomous, autonomous + controlled) : null;
}

/** M-16: the latest automaticity answer, 1 to 7. */
function automaticity(events: readonly EngagementEvent[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    const value = event.kind === "motivation" ? event.data.automaticity : undefined;
    if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 7) return value;
  }
  return null;
}

/** M-13 and M-14 from the first-launch event (WP-16) and the first session after it. */
function onboarding(
  events: readonly EngagementEvent[],
  sessions: readonly MetricSession[],
): { m13: boolean | null; m14: number | null } {
  const launch = events.find((event) => event.kind === "onboarding" && event.key === "first_launch");
  if (!launch) return { m13: null, m14: null };
  const firstRunEnd = events.find((event) => event.kind === "onboarding" && event.key === "first_run_end");
  const launchedAt = Date.parse(launch.at);
  const first = sessions
    .map((session) => Date.parse(session.startedAt))
    .filter((at) => at >= launchedAt)
    .sort((a, b) => a - b)[0];
  const endAt = firstRunEnd ? Date.parse(firstRunEnd.at) : Number.POSITIVE_INFINITY;
  return {
    m13: first !== undefined && first <= endAt,
    m14: first === undefined ? null : Math.round((first - launchedAt) / 60_000),
  };
}

/** M-15: right answers in the rules quick check. */
function comprehension(events: readonly EngagementEvent[]): Share | null {
  const answers = events.filter((event) => event.kind === "quick_check").map((event) => booleanField(event, "right"));
  const answered = answers.filter((right) => right !== null);
  return answered.length > 0 ? share(answered.filter(Boolean).length, answered.length) : null;
}

/** The evening kinds stored per date (P-17), from WP-09's `evening` rows. */
function eveningsOf(events: readonly EngagementEvent[]): Map<LocalDate, EngagementEvent> {
  const out = new Map<LocalDate, EngagementEvent>();
  for (const event of events) if (event.kind === "evening") out.set(event.localDate, event);
  return out;
}

/** M-17: kept share on days with an active link against days without. */
function linkEffect(days: DayIndex, evenings: ReadonlyMap<LocalDate, EngagementEvent>): EngagementMetrics["m17"] {
  let linked = 0;
  let linkedKept = 0;
  let unlinked = 0;
  let unlinkedKept = 0;
  let any = false;
  for (const [date, evening] of evenings) {
    const isLinked = booleanField(evening, "linked");
    if (isLinked === null) continue;
    any = true;
    const kept = isWirdDay(days.get(date));
    if (isLinked) {
      linked += 1;
      if (kept) linkedKept += 1;
    } else {
      unlinked += 1;
      if (kept) unlinkedKept += 1;
    }
  }
  return any ? { linked: share(linkedKept, linked), unlinked: share(unlinkedKept, unlinked) } : null;
}

/** M-18 and M-18b: evenings by stake class and by kind, with the conversion of that day's reminders. */
function eveningClasses(
  days: DayIndex,
  evenings: ReadonlyMap<LocalDate, EngagementEvent>,
  delivered: readonly MetricNotification[],
  sessions: readonly MetricSession[],
): { m18: EngagementMetrics["m18"]; m18b: EngagementMetrics["m18b"] } {
  if (evenings.size === 0) return { m18: null, m18b: null };
  const byField = (field: string) => groupBy([...evenings.values()], (event) => stringField(event, field));
  const conversionFor = (dates: ReadonlySet<LocalDate>) =>
    conversionOf(
      delivered.filter((row) => dates.has(row.local_date)),
      sessions,
    );
  const m18: Record<string, { evenings: number; conversion: ConversionCounts }> = {};
  for (const [stakeClass, rows] of byField("stakeClass")) {
    m18[stakeClass] = { evenings: rows.length, conversion: conversionFor(new Set(rows.map((row) => row.localDate))) };
  }
  const m18b: Record<string, { evenings: number; conversion: ConversionCounts; sameDay: Share }> = {};
  for (const [kind, rows] of byField("kind")) {
    const dates = new Set(rows.map((row) => row.localDate));
    const sameDay = [...dates].filter((date) => days.get(date)?.status === "done").length;
    m18b[kind] = { evenings: rows.length, conversion: conversionFor(dates), sameDay: share(sameDay, dates.size) };
  }
  return { m18, m18b };
}

/**
 * M-19: runs of covered days that ended, per 100 user-weeks, and the share that ended within 3 days
 * after an earned-back day. A run has ended once the day after its last covered day can no longer be
 * made up: that day is before yesterday.
 */
function runsEnded(days: DayIndex, today: LocalDate, first: LocalDate | null): EngagementMetrics["m19"] {
  const dates = [...days.keys()].filter((date) => date < today).sort();
  let ended = 0;
  let afterEarnBack = 0;
  let lastEarnedBack: LocalDate | null = null;
  for (let index = 0; index < dates.length; index += 1) {
    const date = dates[index]!;
    if (days.get(date)!.status === "earned_back") lastEarnedBack = date;
    const next = dates[index + 1];
    const runEnds = next === undefined ? addDays(date, 1) < addDays(today, -1) : diffDays(date, next) !== 1;
    if (!runEnds) continue;
    ended += 1;
    if (lastEarnedBack !== null && diffDays(lastEarnedBack, addDays(date, 1)) <= 3) afterEarnBack += 1;
    lastEarnedBack = null;
  }
  const userWeeks = first === null ? 0 : Math.max(0, diffDays(first, today)) / 7;
  return {
    ended,
    userWeeks,
    per100Weeks: userWeeks > 0 ? (ended / userWeeks) * 100 : null,
    afterEarnBack: share(afterEarnBack, ended),
  };
}

/** M-20: months that ended with the ring filled, from WP-19's `month` rows ({ met }). */
function monthsMet(events: readonly EngagementEvent[]): Share | null {
  const months = events.filter((event) => event.kind === "month" && booleanField(event, "met") !== null);
  return months.length > 0 ? share(months.filter((event) => booleanField(event, "met")).length, months.length) : null;
}

type Impression = Readonly<{ surface: string; key: string; at: number }>;

/**
 * M-21 per surface, over the last 30 days: (a) the share of Zayt impressions whose line was shown 3
 * or fewer times in the 30 days up to it, (b) the share that were a line first seen in those 30 days.
 * Impressions are delivered notifications and stored picks.
 */
function voiceFreshness(impressions: readonly Impression[], now: Date): EngagementMetrics["m21"] {
  const month = 30 * 24 * HOUR;
  const zayt = impressions.filter((item) => copyMetaOf(item.key)?.voice === "zayt").sort((a, b) => a.at - b.at);
  const out: Record<string, { fresh: Share; firstSeen: Share }> = {};
  for (const [surface, items] of groupBy(zayt, (item) => item.surface)) {
    const recent = items.filter((item) => item.at > now.getTime() - month && item.at <= now.getTime());
    if (recent.length === 0) continue;
    const firstAt = new Map<string, number>();
    for (const item of items) if (!firstAt.has(item.key)) firstAt.set(item.key, item.at);
    const fresh = recent.filter(
      (item) =>
        items.filter((other) => other.key === item.key && other.at <= item.at && other.at > item.at - month).length <=
        3,
    ).length;
    const firstSeen = recent.filter((item) => firstAt.get(item.key)! > now.getTime() - month).length;
    out[surface] = { fresh: share(fresh, recent.length), firstSeen: share(firstSeen, recent.length) };
  }
  return out;
}

const LATE_PHASES = new Set(["last", "rest", "makeupLast"]);

/** M-22: off-app entries made late (last, rest or makeupLast) on stake days against other days. */
function offAppUnderStakes(events: readonly EngagementEvent[]): EngagementMetrics["m22"] {
  const entries = events.filter((event) => event.kind === "offapp");
  if (entries.length === 0) return null;
  const late = (event: EngagementEvent) => LATE_PHASES.has(stringField(event, "phase") ?? "");
  const stake = entries.filter((event) => booleanField(event, "stakeDay") === true);
  const other = entries.filter((event) => booleanField(event, "stakeDay") !== true);
  return {
    stakeDays: share(stake.filter(late).length, stake.length),
    otherDays: share(other.filter(late).length, other.length),
  };
}

function offersByKey(events: readonly EngagementEvent[]): Map<string, EngagementEvent[]> {
  return groupBy(
    events.filter((event) => event.kind === "offer"),
    (event) => event.key,
  );
}

/** M-24: per offer, the share of offers shown that were accepted. */
function offerAcceptance(events: readonly EngagementEvent[]): EngagementMetrics["m24"] {
  const out: Record<string, Share> = {};
  for (const [key, rows] of offersByKey(events)) {
    const shown = rows.filter((row) => stringField(row, "choice") === null).length;
    const accepted = rows.filter((row) => stringField(row, "choice") === "accept").length;
    out[key] = share(accepted, shown);
  }
  return out;
}

/** M-23: the fallback-slot offer (WP-11): offered, accepted, and M-01 in the 28 days after accepting. */
function fadeAdoption(events: readonly EngagementEvent[], days: DayIndex, today: LocalDate): EngagementMetrics["m23"] {
  const rows = offersByKey(events).get("fade");
  if (!rows) return null;
  const accept = rows.find((row) => stringField(row, "choice") === "accept");
  let keptAfter: Share | null = null;
  if (accept) {
    const end =
      addDays(accept.localDate, WINDOW_DAYS) < today ? addDays(accept.localDate, WINDOW_DAYS) : addDays(today, -1);
    keptAfter = keptByCutoff(days, addDays(end, 1), accept.localDate).m01;
  }
  return {
    offered: rows.filter((row) => stringField(row, "choice") === null).length,
    accepted: rows.filter((row) => stringField(row, "choice") === "accept").length,
    keptAfter,
  };
}

export function sleepAtFor(clock: DayClock, sleepMinutes: number): (date: LocalDate) => Date {
  // A sleep time before noon is after midnight, on the next calendar day.
  return (date) => clock.at(date, sleepMinutes < 12 * 60 ? sleepMinutes + 24 * 60 : sleepMinutes);
}

export function computeMetrics(inputs: MetricInputs): EngagementMetrics {
  const today = inputs.clock.dateOf(inputs.now);
  const days: DayIndex = new Map(
    inputs.days.filter((day) => day.localDate <= today).map((day) => [day.localDate, day]),
  );
  const first = firstDayOf(inputs, days);
  const setup = inputs.setupDate ?? first;
  const sleepAt = sleepAtFor(inputs.clock, inputs.sleepMinutes);
  const since = inputs.now.getTime() - CONVERSION_DAYS * 24 * HOUR;
  const delivered = inputs.notifications.filter(
    (row) =>
      COUNTED_FOR_BACKOFF.has(row.type as NotificationType) &&
      Date.parse(row.scheduled_for) >= since &&
      isFired(row, inputs.now),
  );
  const lapses = lapsesOf(days, today);
  const { m01, m01b } = keptByCutoff(days, today, first);
  const byTemplate: Record<string, ConversionCounts> = {};
  for (const [template, rows] of groupBy(delivered, (row) => row.template_id)) {
    byTemplate[template] = conversionOf(rows, inputs.sessions);
  }
  const seen = new Set<string>();
  const firstSeen: MetricNotification[] = [];
  const repeat: MetricNotification[] = [];
  for (const row of [...delivered].sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))) {
    (seen.has(row.template_id) ? repeat : firstSeen).push(row);
    seen.add(row.template_id);
  }
  const optOuts: Record<string, number> = {};
  for (const event of inputs.events) {
    if (event.kind === "opt_out" && event.key) optOuts[event.key] = (optOuts[event.key] ?? 0) + 1;
  }
  const evenings = eveningsOf(inputs.events);
  const impressions: Impression[] = [
    ...delivered.map((row) => ({ surface: "notification", key: row.template_id, at: Date.parse(row.scheduled_for) })),
    ...inputs.events
      .filter((event) => event.kind === "pick" && event.surface && event.key)
      .map((event) => ({ surface: event.surface!, key: event.key!, at: Date.parse(event.at) })),
  ];
  return {
    m01,
    m01b,
    m02: retention(days, today, setup),
    m03: returnWithin14(lapses),
    m04: secondWeek(days, lapses, today),
    m05: conversionOf(delivered, inputs.sessions),
    m06: {
      byTemplate,
      firstSeen: conversionOf(firstSeen, inputs.sessions),
      repeat: conversionOf(repeat, inputs.sessions),
    },
    m07: widgetKept(inputs.events, today),
    m08: widgetTaps(inputs.events, inputs.sessions, sleepAt),
    m09: optOuts,
    m10: lateNightOpens(inputs.events, sleepAt),
    m11: motivationIndex(inputs.events),
    m12: first === null ? 0 : wirdIn(days, addDays(today, -WINDOW_DAYS), addDays(today, -1)),
    ...onboarding(inputs.events, inputs.sessions),
    m15: comprehension(inputs.events),
    m16: automaticity(inputs.events),
    m17: linkEffect(days, evenings),
    ...eveningClasses(days, evenings, delivered, inputs.sessions),
    m19: runsEnded(days, today, first),
    m20: monthsMet(inputs.events),
    m21: voiceFreshness(impressions, inputs.now),
    m22: offAppUnderStakes(inputs.events),
    m23: fadeAdoption(inputs.events, days, today),
    m24: offerAcceptance(inputs.events),
  };
}

/** The inputs from this device's tables. */
export async function loadMetricInputs(
  db: DatabaseExecutor,
  {
    now = new Date(),
    clock,
    sleepMinutes,
    setupDate = null,
  }: { now?: Date; clock: DayClock; sleepMinutes: number; setupDate?: LocalDate | null },
): Promise<MetricInputs> {
  const since = addDays(localDateOf(now), -200);
  const [days, sessions, notifications, events] = await Promise.all([
    readHabitDays(db),
    db.getAllAsync<{ started_at: string; local_date: LocalDate; minimum_met: number }>(
      "SELECT started_at, local_date, minimum_met FROM review_sessions WHERE deleted_at IS NULL AND local_date >= ? ORDER BY started_at",
      [since],
    ),
    db.getAllAsync<MetricNotification>(
      "SELECT id, type, template_id, local_date, scheduled_for, delivered_at, cancelled_at FROM notification_log ORDER BY scheduled_for",
    ),
    readEngagementLog(db),
  ]);
  return {
    now,
    clock,
    days,
    setupDate,
    sessions: sessions.map((row) => ({
      startedAt: row.started_at,
      localDate: row.local_date,
      minimumMet: row.minimum_met === 1,
    })),
    notifications,
    events,
    sleepMinutes,
  };
}
