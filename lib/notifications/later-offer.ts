import { z } from "zod";
import { renderCopy } from "@/lib/engagement/copy";
import { engagementTimes } from "@/lib/engagement/clock";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { formatClockMinutesForDisplay, type DayClock } from "@/lib/notifications/clock";
import { projectHabit } from "@/lib/notifications/habit-projection";
import {
  LATER_GATE_MS,
  LATER_MIN_LEAD_MS,
  backupAt,
  laterFallbackMarks,
  laterMakeUpLimit,
  laterPreferredPoints,
  type LaterPoint,
} from "@/lib/notifications/later";
import {
  engagementClockOf,
  planNotifications,
  streakFingerprint,
  type PlannerInput,
} from "@/lib/notifications/planner";
import type { ScheduledReminder } from "@/lib/notifications/platform-types";
import type { NotificationLogRow, PlannedSlot } from "@/lib/notifications/types";
import { PRAYERS, type PrayerName } from "@/lib/prayer/times";

/**
 * Engagement 2.8.1, D-40: today's Later offer for the native receiver (HafizLaterReceiver, LaterStore.kt).
 * The receiver runs with Hafiz closed, so each replan leaves it everything a tap needs: the prayer
 * points still ahead and the fallback's 5-minute marks, each with the Later reminder the planner would
 * plan there (its words, template, content key, large icon and lock-screen title) and the reminders
 * today's caps then drop. A tap takes the next prayer point after now, else the first mark at least two
 * hours away, the same rule as Home (lib/notifications/later.ts). While yesterday's make-up is open
 * (`makeUp`), a tap before its cutoff takes only a point up to `latest`, else the last mark up to it
 * at least 30 minutes away. The next JavaScript run reconciles
 * what the receiver scheduled (reconcileLaterLog) and replans; the content key matches, so the
 * receiver's notification stays.
 */
const LATER_OFFER_VERSION = 1 as const;

type LaterOfferPoint = Readonly<{
  at: number;
  prayer: PrayerName | null;
  title: string;
  body: string;
  templateId: string;
  key: string;
  label: string;
  largeIcon: string | null;
  zaytLanguage?: "en" | "ar";
  publicTitle: string | null;
  drops: readonly string[];
}>;

export type LaterOffer = Readonly<{
  version: typeof LATER_OFFER_VERSION;
  date: LocalDate;
  /** Today's local midnights; the receiver uses the offer only between them. */
  from: number;
  until: number;
  fingerprint: string;
  language: "en" | "ar";
  gateMs: number;
  /** STR-07: until the make-up cutoff, Later lands no later than `latest` (the cutoff − 30 min). */
  makeUp: Readonly<{ until: number; latest: number }> | null;
  /** 3.18 set.lockText: the receiver's Later stays off the lock screen like every other reminder. */
  lockHidden: boolean;
  points: readonly LaterOfferPoint[];
  fallback: Readonly<{
    title: string;
    body: string;
    templateId: string;
    largeIcon: string | null;
    zaytLanguage?: "en" | "ar";
    publicTitle: string | null;
    drops: readonly string[];
    marks: readonly Readonly<{ at: number; key: string; label: string }>[];
  }> | null;
  /**
   * The Later the plan keeps today as the widget's note (w.note.laterSet), or null. The receiver also
   * lowers or clears today's gate to it (LaterStore.saveOffer).
   */
  waiting: Readonly<{ from: number; until: number; at: number; label: string }> | null;
}>;

/** What the reminder run renders for a slot: title, body, lock-screen title and content key. */
export type RenderedSlot = Readonly<{
  title: string;
  body: string;
  zaytLanguage?: "en" | "ar";
  publicTitle?: string | null;
  contentKey: string;
}>;

/** 8.7 w.note.laterSet with the time; empty with Show numbers off, which shows no clock time (WIDGET-07). */
export function laterLabel(at: Date, clock: DayClock, language: "en" | "ar", showNumbers: boolean): string {
  if (!showNumbers) return "";
  const time = formatClockMinutesForDisplay(clock.minutesOf(at), language).replace(/ /g, " ");
  return renderCopy("w.note.laterSet", { nextSitting: time }, { language }) ?? "";
}

/** A Later already asked for today: one waits, or the log has one for today. */
export function laterUsedOn(
  date: LocalDate,
  pending: PlannerInput["remindLater"],
  log: readonly Pick<NotificationLogRow, "type" | "local_date">[],
): boolean {
  return pending?.local_date === date || log.some((row) => row.type === "remind_later" && row.local_date === date);
}

/**
 * The Later slot the planner plans at `point`, and the OS ids of today's reminders its caps drop. The
 * hypothetical plan covers today only. Null when the planner would not plan Later there.
 */
function laterAt(
  input: PlannerInput,
  today: LocalDate,
  fingerprint: string,
  point: LaterPoint,
  scheduled: readonly ScheduledReminder[],
): { slot: PlannedSlot; drops: string[] } | null {
  const plan = planNotifications({
    ...input,
    horizonDays: 1,
    remindLater: {
      at: point.at.toISOString(),
      local_date: today,
      fingerprint,
      ...(point.prayer ? { prayer: point.prayer } : {}),
    },
  });
  const slot = plan.slots.find((item) => item.type === "remind_later" && item.localDate === today);
  if (!slot) return null;
  const drops = plan.skipped
    .filter((item) => item.reason === "cap" && item.localDate === today && item.type !== "remind_later")
    .flatMap((item) =>
      scheduled
        .filter(
          (held) => held.data.type === item.type && held.data.localDate === today && held.data.at === item.at.getTime(),
        )
        .map((held) => held.osId),
    );
  return { slot, drops };
}

export function buildLaterOffer(
  input: Readonly<{
    planner: PlannerInput;
    log: readonly Pick<NotificationLogRow, "type" | "local_date">[];
    scheduled: readonly ScheduledReminder[];
    language: "en" | "ar";
    showNumbers: boolean;
    lockHidden?: boolean;
    /**
     * The Later this run's plan keeps for today, or none. The widget's note and the native gate follow
     * it rather than the stored request, which a run that cancels the Later still read.
     */
    planned?: Date | null;
    render: (slot: PlannedSlot) => RenderedSlot;
  }>,
): LaterOffer {
  const { planner, language, showNumbers, render } = input;
  const { clock, now } = planner;
  const today = clock.dateOf(now);
  const from = clock.at(today, 0).getTime();
  const until = clock.at(addDays(today, 1), 0).getTime();
  const snapshot = projectHabit(planner, today, now).snapshot;
  const fingerprint = streakFingerprint(snapshot);
  const pending = planner.remindLater;
  const waitingAt = input.planned ?? null;
  const waiting =
    waitingAt && Number.isFinite(waitingAt.getTime()) && waitingAt.getTime() > now.getTime()
      ? { from, until, at: waitingAt.getTime(), label: laterLabel(waitingAt, clock, language, showNumbers) }
      : null;
  const base = {
    version: LATER_OFFER_VERSION,
    date: today,
    from,
    until,
    fingerprint,
    language,
    gateMs: LATER_GATE_MS,
    lockHidden: input.lockHidden === true,
    waiting,
  };
  const offered = planner.prefs.enabled && planner.prefs.types.remind_later && !laterUsedOn(today, pending, input.log);
  if (!offered) return { ...base, makeUp: null, points: [], fallback: null };

  const times = engagementTimes(engagementClockOf(planner), today);
  // Every point stays in the offer: the receiver applies the make-up limit only to a tap before the cutoff.
  const where = { now, times, prayers: planner.prayers(today), anchor: planner.prefs.anchor, backupAt: backupAt(planner.prefs, today, clock) };
  const latest = laterMakeUpLimit({ now, times, makeUpOpen: snapshot.headline.kind === "make_up_open" });
  const makeUp = latest === null ? null : { until: times.cutoffToday.getTime(), latest };
  const points: LaterOfferPoint[] = [];
  for (const point of laterPreferredPoints(where)) {
    const planned = laterAt(planner, today, fingerprint, point, input.scheduled);
    if (!planned) continue;
    const rendered = render(planned.slot);
    points.push({
      at: point.at.getTime(),
      prayer: point.prayer,
      title: rendered.title,
      body: rendered.body,
      templateId: planned.slot.templateId,
      key: rendered.contentKey,
      label: laterLabel(point.at, clock, language, showNumbers),
      largeIcon: planned.slot.largeIcon ?? null,
      zaytLanguage: rendered.zaytLanguage,
      publicTitle: rendered.publicTitle ?? null,
      drops: planned.drops,
    });
  }
  // The fallback's words do not name its time, so one plan at the first mark words every mark.
  // In the make-up window the marks start 30 minutes on, so the receiver finds the last one before the limit.
  const marks = laterFallbackMarks(times, now, makeUp ? LATER_MIN_LEAD_MS : undefined);
  const first = marks[0];
  const planned = first ? laterAt(planner, today, fingerprint, { at: first, prayer: null }, input.scheduled) : null;
  const fallback = planned
    ? (() => {
        const rendered = render(planned.slot);
        return {
          title: rendered.title,
          body: rendered.body,
          templateId: planned.slot.templateId,
          largeIcon: planned.slot.largeIcon ?? null,
          zaytLanguage: rendered.zaytLanguage,
          publicTitle: rendered.publicTitle ?? null,
          drops: planned.drops,
          marks: marks.map((at) => ({
            at: at.getTime(),
            key: render({ ...planned.slot, at }).contentKey,
            label: laterLabel(at, clock, language, showNumbers),
          })),
        };
      })()
    : null;
  return { ...base, makeUp, points, fallback };
}

/** What the native receiver logs for each Later it scheduled (LaterStore.take). */
const laterLogEntrySchema = z.object({
  logId: z.string().min(1),
  osId: z.string().min(1),
  at: z.number().finite(),
  date: z.string().refine(isLocalDate),
  templateId: z.string().min(1),
  fingerprint: z.string(),
  prayer: z.enum(PRAYERS).optional(),
  language: z.string().optional(),
  source: z.enum(["notification", "widget"]),
  tappedAt: z.number().finite(),
  fromLogId: z.string().optional(),
  postedAt: z.number().finite().optional(),
  /** OS ids of the reminders the receiver removed for this Later (the choice's drops). Builds before GR1-02 leave it out. */
  drops: z.array(z.string()).optional(),
});
export type LaterLogEntry = z.infer<typeof laterLogEntrySchema>;

/**
 * A reminder's first post time, which the receiver logs before it reposts the reminder without its
 * Later button once no point remains (HafizLaterReceiver.dropLaterAction).
 */
const laterPostedEntrySchema = z.object({
  logId: z.string().min(1),
  kind: z.literal("posted"),
  fromLogId: z.string().min(1),
  postedAt: z.number().finite(),
});
export type LaterPostedEntry = z.infer<typeof laterPostedEntrySchema>;

/** The receiver's log; an entry that does not parse is dropped with the rest acknowledged. */
export function parseLaterLog(raw: string): { entries: LaterLogEntry[]; posted: LaterPostedEntry[]; ids: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { entries: [], posted: [], ids: [] };
  }
  if (!Array.isArray(parsed)) return { entries: [], posted: [], ids: [] };
  const entries: LaterLogEntry[] = [];
  const posted: LaterPostedEntry[] = [];
  const ids: string[] = [];
  for (const item of parsed) {
    const id = item && typeof item === "object" ? (item as { logId?: unknown }).logId : undefined;
    if (typeof id === "string") ids.push(id);
    const note = laterPostedEntrySchema.safeParse(item);
    if (note.success) {
      posted.push(note.data);
      continue;
    }
    const entry = laterLogEntrySchema.safeParse(item);
    if (entry.success) entries.push(entry.data);
  }
  return { entries, posted, ids };
}
