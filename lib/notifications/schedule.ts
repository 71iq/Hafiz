import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { engagementTimes } from "@/lib/engagement/clock";
import { noteTimingAnchor } from "@/lib/engagement/timing-load";
import {
  ensureLineSalt,
  logEngagement,
  recordForceStops,
  recordDayDone,
  recordEveningKind,
} from "@/lib/engagement/log";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import { noteBackgroundStandby } from "@/lib/engagement/standby-store";
import { lockOwner, withEngagementLockWaiting } from "@/lib/engagement/lock";
import type { ReliabilitySignals } from "@/lib/engagement/reliability";
import { readReliability } from "@/lib/notifications/reliability-platform";
import { notificationsStrings } from "@/lib/i18n/features/notifications";
import { createId } from "@/lib/id";
import type { PrayerName } from "@/lib/prayer/times";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { buildDayTimes } from "@/lib/notifications/day-times";
import { createHabitProjector, projectHabit } from "@/lib/notifications/habit-projection";
import {
  deleteLogRows,
  findConversions,
  insertLogRow,
  markCancelled,
  markConverted,
  markDelivered,
  markInferredDelivered,
  markOpened,
  markPosted,
  NOTIFICATION_SURFACE,
  pruneLog,
} from "@/lib/notifications/log";
import {
  backoffLevel,
  engagementClockOf,
  isCoveredToday,
  isSetAsideToday,
  laterHasRoom,
  planNotifications,
  remindLaterFits,
  streakFingerprint,
  type PlanResult,
  type SkippedSlot,
} from "@/lib/notifications/planner";
import { notifyRemindersRescheduled } from "@/lib/notifications/events";
import { queueWebPushPlan } from "@/lib/notifications/web-push-load";
import { backupAt, laterPointAt } from "@/lib/notifications/later";
import { buildLaterOffer, laterUsedOn, parseLaterLog, type LaterLogEntry } from "@/lib/notifications/later-offer";
import { laterPlatform } from "@/lib/notifications/later-platform";
import { readWidgetShowNumbers } from "@/lib/widget/settings";
import { reminderPlatform } from "@/lib/notifications/platform";
import type {
  PresentedReminder,
  ReminderChannel,
  ReminderData,
  ReminderResponse,
  ScheduledReminder,
} from "@/lib/notifications/platform-types";
import { seasonOnDate } from "@/lib/engagement/long-term";
import {
  backoffSchema,
  type BackoffState,
  LOCAL_KEYS,
  readLocalSetting,
  readReminderPrefs,
  remindLaterSchema,
  writeLocalSetting,
} from "@/lib/notifications/settings";
import {
  isWirdNotification,
  poolOf,
  renderNotification,
  templateById,
  type Language,
} from "@/lib/notifications/templates";
import type { PlannedSlot } from "@/lib/notifications/types";
import { loadCopyPacks } from "@/lib/engagement/copy-packs-load";
import { recordCheerSlot } from "@/lib/engagement/links-read";
import {
  loadReminderContext,
  storeNotificationPicks,
  type ReminderContext,
} from "@/lib/notifications/schedule-context";

export { loadReminderContext, seasonOnDate };

/**
 * A reminder due this soon may fire while the run is in progress. It is left as it is while the plan
 * still has it, because replacing it could show it twice.
 */
const NEAR_FIRE_MS = 2 * 60_000;

/** A short stable hash, so an unchanged reminder keeps its OS notification. */
function contentKeyOf(parts: readonly (string | number | boolean)[]): string {
  let hash = 5381;
  for (const char of parts.join("␟")) hash = ((hash * 33) ^ char.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

/** The notification log's `pool` for a template id, or null for one no longer in the bank. */
function poolOfTemplate(templateId: string): string | null {
  const template = templateById(templateId);
  return template ? poolOf(template) : null;
}

export type DesiredReminder = Readonly<{
  slot: PlannedSlot;
  channel: ReminderChannel;
  title: string;
  body: string;
  /** 3.18: the lock screen's public title for a sensitive slot. */
  publicTitle?: string | null;
  zaytLanguage?: Language;
  /** 3.18 set.lockText: kept off a secure lock screen whatever Android's sensitive-content setting. */
  lockHidden?: boolean;
  remindLaterAction: boolean;
  /** 3.12: an iOS wird reminder sets the app-icon badge at delivery while the badge setting is on. */
  badge: boolean;
  contentKey: string;
}>;

/** Match what is scheduled against what should be: unchanged reminders stay, the rest is replaced. */
export function diffReminders<D extends Pick<DesiredReminder, "contentKey">>(
  scheduled: readonly ScheduledReminder[],
  desired: readonly D[],
): { keep: ScheduledReminder[]; cancel: ScheduledReminder[]; create: D[] } {
  const available = new Map<string, ScheduledReminder[]>();
  for (const item of scheduled) available.set(item.data.contentKey, [...(available.get(item.data.contentKey) ?? []), item]);
  const keep: ScheduledReminder[] = [];
  const create: D[] = [];
  for (const item of desired) {
    const match = available.get(item.contentKey)?.shift();
    if (match) keep.push(match);
    else create.push(item);
  }
  const cancel = [...available.values()].flat();
  return { keep, cancel, create };
}

/**
 * The run's reconcile step. A reminder due within NEAR_FIRE_MS, or past its time while the OS still
 * holds it (a late alarm), may be showing right now, so it is never replaced. It stays while the plan
 * still has its type on its date, and that planned slot is dropped. A late one also stays when the
 * plan skipped that slot only because its time has passed. The planner reports "past" only for a
 * slot that is otherwise still due, so a late alarm for a day since covered is cancelled, as is any
 * other. Everything later is matched by content.
 */
export function reconcileReminders<D extends Pick<DesiredReminder, "slot" | "contentKey">>(
  scheduled: readonly ScheduledReminder[],
  desired: readonly D[],
  now: Date,
  skipped: readonly SkippedSlot[] = [],
): { keep: ScheduledReminder[]; cancel: ScheduledReminder[]; create: D[] } {
  const nearFireBy = now.getTime() + NEAR_FIRE_MS;
  const keep: ScheduledReminder[] = [];
  const cancel: ScheduledReminder[] = [];
  const later: ScheduledReminder[] = [];
  const sameSlot = (item: ScheduledReminder) => (slot: Pick<PlannedSlot, "type" | "localDate">) =>
    slot.type === item.data.type && slot.localDate === item.data.localDate;
  // A slot the plan keeps only if it is already set (PlannedSlot.existingOnly) keeps the reminder of
  // its type and date as it is, whatever its wording, and is never created.
  const existingOnly = desired.filter((wanted) => wanted.slot.existingOnly);
  const remaining = desired.filter((wanted) => !wanted.slot.existingOnly);
  const pending: ScheduledReminder[] = [];
  for (const item of scheduled) {
    const index = existingOnly.findIndex((wanted) => sameSlot(item)(wanted.slot));
    if (index >= 0) {
      keep.push(item);
      existingOnly.splice(index, 1);
    } else {
      pending.push(item);
    }
  }
  for (const item of pending) {
    if (item.data.at > nearFireBy) {
      later.push(item);
      continue;
    }
    const index = remaining.findIndex((wanted) => sameSlot(item)(wanted.slot));
    if (index >= 0) {
      keep.push(item);
      remaining.splice(index, 1);
    } else if (item.data.at <= now.getTime() && skipped.some((slot) => slot.reason === "past" && sameSlot(item)(slot))) {
      keep.push(item);
    } else {
      cancel.push(item);
    }
  }
  const rest = diffReminders(later, remaining);
  return { keep: [...keep, ...rest.keep], cancel: [...cancel, ...rest.cancel], create: rest.create };
}

/**
 * B3-FIX H5: the reminder that will fire next, for Settings. It is the earliest of what the run's
 * reconcile step would leave set: the reminders it keeps (one due within NEAR_FIRE_MS, or a late one
 * the OS still holds, in place of its planned slot) and the slots it creates. Deriving it from
 * reconcileReminders keeps the two from drifting. Text is not rendered here, so a later reminder is
 * never matched by content; that only changes which of two equal times is named.
 */
function nextReminder(
  slots: readonly PlannedSlot[],
  scheduled: readonly ScheduledReminder[],
  now: Date,
  skipped: readonly SkippedSlot[] = [],
): PlannedSlot | null {
  const { keep, create } = reconcileReminders(
    scheduled,
    slots.map((slot) => ({ slot, contentKey: "" })),
    now,
    skipped,
  );
  const kept = keep.map((item): PlannedSlot => {
    const planned = slots.find((slot) => slot.type === item.data.type && slot.localDate === item.data.localDate);
    return planned
      ? { ...planned, at: new Date(item.data.at) }
      : { type: item.data.type, localDate: item.data.localDate, at: new Date(item.data.at), templateId: "", vars: {}, route: item.data.route };
  });
  let next: PlannedSlot | null = null;
  for (const slot of [...kept, ...create.map((item) => item.slot)]) {
    if (!next || slot.at.getTime() < next.at.getTime()) next = slot;
  }
  return next;
}

/**
 * Log rows for cancelled reminders. A row for a reminder that was never close to firing goes, as it
 * carries no signal. One cancelled within NEAR_FIRE_MS of its time, or after its time while the OS
 * still held it, is kept as cancelled, so it never counts as delivered. A row the OS had already shown
 * keeps its delivery.
 */
async function recordCancelled(db: DatabaseExecutor, cancelled: readonly ScheduledReminder[], now: Date): Promise<void> {
  const nearFireBy = now.getTime() + NEAR_FIRE_MS;
  await deleteLogRows(
    db,
    cancelled.filter((item) => item.data.at > nearFireBy).map((item) => item.data.logId),
  );
  await markCancelled(
    db,
    cancelled.filter((item) => item.data.at <= nearFireBy).map((item) => item.data.logId),
    now,
  );
}

/**
 * `coveredDate` is today when today's minimum is met. The badge means today's wird is open (3.12), so
 * yesterday's make-up reminder, which the planner keeps on a done day (STR-07), sets none on that day;
 * updateBadge leaves the badge at 0 then too.
 */
function renderDesired(
  context: ReminderContext,
  slots: readonly PlannedSlot[],
  coveredDate: LocalDate | null,
  exact: boolean,
): DesiredReminder[] {
  const { prefs, input, language, surahNames } = context;
  const today = input.clock.dateOf(input.now);
  const project = createHabitProjector(input, today);
  return slots.map((slot) => {
    const { title, body } = renderNotification(slot, language, surahNames);
    // 2.8.1: the Later action appears only on a wird reminder from which Later can still land: a
    // natural point after it that day, outside the quiet night and no later than R_day − 30 min,
    // before the make-up cutoff while yesterday's make-up is open at the slot (STR-07), room in the
    // day's caps (laterHasRoom), and no Later asked that day yet.
    const point =
      prefs.types.remind_later && isWirdNotification(slot.type, slot.templateId) && slot.type !== "remind_later"
        ? laterPointAt({
            now: slot.at,
            times: engagementTimes(engagementClockOf(input), slot.localDate),
            prayers: input.prayers(slot.localDate),
            anchor: prefs.anchor,
            backupAt: backupAt(prefs, slot.localDate, input.clock),
            makeUpOpen: project(slot.localDate, slot.at).snapshot.headline.kind === "make_up_open",
          })
        : null;
    const remindLaterAction =
      point !== null &&
      input.clock.dateOf(point.at) === slot.localDate &&
      laterHasRoom(input, slots, slot) &&
      !laterUsedOn(slot.localDate, input.remindLater, context.log);
    const badge =
      reminderPlatform.badgeOnDelivery &&
      prefs.badge &&
      isWirdNotification(slot.type, slot.templateId) &&
      !(slot.type === "makeup_window" && slot.localDate === coveredDate);
    // 3.18: sensitive families are private with a public title, which Android shows in place of the
    // text only when its own "sensitive content" setting is off. "Hide reminder text on the lock
    // screen" keeps every reminder off a secure lock screen (VISIBILITY_SECRET), since Android shows
    // private text there by default.
    const publicTitle = slot.sensitive ? notificationsStrings[language].notifPublic : null;
    // A buddy's cheer can carry the shimmer icon too. The buddy remains the sender.
    const zaytLanguage = reminderPlatform.supportsZaytSender && slot.largeIcon && !slot.cheer ? language : undefined;
    const lockHidden = context.lockText;
    const channel: ReminderChannel = isWirdNotification(slot.type, slot.templateId) ? "wird" : "extras";
    // The badge and the patch's fields join the key only when set, so a reminder without them keeps its key.
    // The channel and the exact grant always join it (3.1, 3.13): a reminder set inexact, or on the
    // wrong channel, is replaced once exact times are allowed or after the update that added Extras.
    const keyParts: (string | number | boolean)[] = [
      slot.type,
      slot.localDate,
      slot.at.getTime(),
      title,
      body,
      remindLaterAction,
      `${channel}:${exact ? "exact" : "inexact"}`,
    ];
    if (badge) keyParts.push("badge");
    if (slot.gate || slot.largeIcon || publicTitle) keyParts.push(slot.gate ?? "", slot.largeIcon ?? "", publicTitle ?? "");
    if (zaytLanguage) keyParts.push("zayt", zaytLanguage);
    if (lockHidden) keyParts.push("lockHidden");
    return {
      slot,
      channel,
      title,
      body,
      publicTitle,
      zaytLanguage,
      lockHidden,
      remindLaterAction,
      badge,
      contentKey: contentKeyOf(keyParts),
    };
  });
}

export type RescheduleResult = Readonly<{
  status: "scheduled" | "unsupported" | "disabled" | "no_permission";
  plan: PlanResult | null;
  kept: number;
  created: number;
  cancelled: number;
  failed: number;
}>;

async function recordOutcomes(db: DatabaseExecutor, context: ReminderContext, now: Date): Promise<void> {
  await markConverted(db, findConversions(context.log, context.sessionStarts, now, context.stillScheduled));
  const { count, since, cursor } = context.ignored;
  const level = backoffLevel(count);
  const announced = context.quietAnnounced;
  const stored = await readLocalSetting(db, LOCAL_KEYS.backoff, backoffSchema);
  const unchanged =
    stored !== null &&
    stored.consecutive_ignored === count &&
    stored.level === level &&
    stored.since === since &&
    stored.cursor?.at === cursor?.at &&
    stored.cursor?.id === cursor?.id &&
    (stored.announced ?? 0) === announced;
  if (!unchanged) {
    const state: BackoffState = { consecutive_ignored: count, level, since, cursor, ...(announced > 0 ? { announced } : {}) };
    await writeLocalSetting(db, LOCAL_KEYS.backoff, state);
  }
  await pruneLog(db, now);
}

/**
 * Drops the follow-up this run read once the plan no longer holds it. Only that one: a newer request
 * written since the run read its context is left for the next run (requestRemindLater also writes
 * through the same queue, so this is a second guard).
 */
async function clearSpentRemindLater(db: DatabaseExecutor, context: ReminderContext, plan: PlanResult): Promise<void> {
  const spent = context.input.remindLater;
  if (spent && !plan.slots.some((slot) => slot.type === "remind_later")) {
    const stored = await readLocalSetting(db, LOCAL_KEYS.remindLater, remindLaterSchema);
    if (!stored || stored.at !== spent.at || stored.local_date !== spent.local_date || stored.fingerprint !== spent.fingerprint) return;
    await writeLocalSetting(db, LOCAL_KEYS.remindLater, null);
  }
}

/** Channel, category and the foreground handler. Safe to call repeatedly. */
export function configureReminderPlatform(
  labels: Readonly<{ channelName: string; extrasChannelName: string; remindLaterAction: string }>,
): Promise<void> {
  return reminderPlatform.configure(labels);
}

/**
 * Remove reminders for past dates (NOT-06) and today's wird reminders once the day is covered (NOT-05,
 * 2.9.2). Yesterday's make-up reminder stays while the make-up is still open: a day already done does
 * not close it (STR-07). Today's review reminder (REMIND-07) stays after the minimum, and goes once
 * today's review is finished, the day is set aside, or the second sitting or reminders are off.
 *
 * Today's wird reminders are also found through notification_log by their OS id once their time has
 * passed, so one the OS still shows goes even when the tray listing misses it or cannot read its data
 * (3.12). Dismissing an id that is not shown does nothing.
 */
async function dismissStale(
  presented: readonly PresentedReminder[],
  context: ReminderContext,
  now: Date,
  covered: boolean,
  makeUpOpen: boolean,
  reviewStillDue: boolean,
): Promise<void> {
  const today = context.input.clock.dateOf(now);
  // The tray data names no template, so the merged al-Kahf notification is found by its log row.
  const templateOf = new Map(context.log.map((row) => [row.id, row.template_id] as const));
  const coveredWird = (type: string, localDate: LocalDate, templateId: string | undefined) =>
    covered &&
    localDate === today &&
    isWirdNotification(type, templateId) &&
    !(makeUpOpen && type === "makeup_window");
  const stale = new Set(
    presented
      .filter(
        (item) =>
          item.data.localDate < today ||
          (item.data.localDate === today && item.data.type === "review_reminder" && !reviewStillDue) ||
          coveredWird(item.data.type, item.data.localDate, templateOf.get(item.data.logId)),
      )
      .map((item) => item.osId),
  );
  for (const row of context.log) {
    if (row.os_id && Date.parse(row.scheduled_for) <= now.getTime() && coveredWird(row.type, row.local_date, row.template_id)) {
      stale.add(row.os_id);
    }
  }
  if (stale.size > 0) await reminderPlatform.dismiss([...stale]);
}

/**
 * 2.9.2: the first run that finds today's minimum met records the time in engagement_log. The same
 * run clears the tray (dismissStale), cancels the rest of the date (the plan has none for a covered
 * day) and clears the badge; the widget and Home republish on the same habit and review events.
 * The same run raises the gate `wird:<date>` to midnight on Android (runReschedule), so the
 * expo-notifications patch keeps a reminder already handed to Android from showing. A day done on
 * another device is gated once this device syncs and replans (2.9.3); until then its reminder can
 * still show, and its lines are `cond` ones.
 */
async function recordDoneToday(
  db: DatabaseExecutor,
  snapshot: HabitSnapshot,
  today: LocalDate,
  now: Date,
): Promise<void> {
  if (snapshot.streak.todayStatus !== "done") return;
  // A failed record must not keep the tray, the plan or the badge from following the done day.
  await recordDayDone(db, today, now).catch((error: unknown) => {
    console.warn("[Reminders] Could not record the done day:", error);
  });
}

/**
 * LS-1 (2.6): the first run that finds nothing recited stores the start date, on every platform and
 * with or without permission, so the in-app banner tapers like the notifications. The first run that
 * finds a saved plan stores it again from that day. A failed write is logged and never stops the
 * schedule.
 */
/** 3.17: the reminder that carries today's cheer, so a replan after it fires does not repeat the cheer. */
async function recordPlannedCheer(db: DatabaseExecutor, context: ReminderContext, plan: PlanResult, now: Date): Promise<void> {
  const slot = plan.cheerPlaced ? plan.slots.find((item) => item.cheer) : undefined;
  if (!slot || !context.cheerKey) return;
  await recordCheerSlot(db, context.cheerKey, slot.at, now).catch((error: unknown) =>
    console.warn("[Reminders] Could not record the cheer's reminder:", error),
  );
}

async function storeStartSince(db: DatabaseExecutor, context: ReminderContext): Promise<void> {
  if (!context.startSinceToStore) return;
  await writeLocalSetting(db, LOCAL_KEYS.startSince, context.startSinceToStore).catch((error: unknown) => {
    console.warn("[Reminders] Could not store the start date:", error);
  });
}

/** Today's evening kind and its stake class from the plan, for the metrics (M-18, P-17). */
async function recordPlanFacts(
  db: DatabaseExecutor,
  plan: PlanResult,
  today: LocalDate,
  now: Date,
  linked: boolean,
): Promise<void> {
  const evening = plan.evenings.find((item) => item.localDate === today);
  if (!evening) return;
  // M-17: whether a link existed on this evening.
  await recordEveningKind(db, today, { kind: evening.kind, stakeClass: evening.stake, linked }, now).catch((error: unknown) => {
    console.warn("[Reminders] Could not record the evening kind:", error);
  });
}

async function updateBadge(context: ReminderContext, permitted: boolean, covered: boolean): Promise<void> {
  await reminderPlatform.setBadge(permitted && context.prefs.enabled && context.prefs.badge && !covered ? 1 : 0);
}

async function cancelEverything(db: DatabaseExecutor, scheduled: readonly ScheduledReminder[], now: Date): Promise<number> {
  await reminderPlatform.cancel(scheduled.map((item) => item.osId));
  await recordCancelled(db, scheduled, now);
  return scheduled.length;
}

/** 3.13: the reliability signals, or null where the platform has none or the read fails. */
async function readSignals(): Promise<ReliabilitySignals | null> {
  return readReliability().catch((error: unknown) => {
    console.warn("[Reminders] Could not read the reliability signals:", error);
    return null;
  });
}

async function noteFirstLater(db: DatabaseExecutor, now: Date): Promise<void> {
  const result = await db.runAsync(
    "INSERT OR IGNORE INTO user_settings(key, value, updated_at) VALUES ('device_engagement_used_later', 'true', ?)",
    [now.toISOString()],
  );
  if (result.changes) notifyRemindersRescheduled();
}

/**
 * 2.8.1, D-40: the Later reminders the native receiver scheduled while JavaScript did not run. Each
 * becomes the notification_log row of the notification it scheduled, with its template. A widget
 * Later is logged for M-08 (7.2), and the post time of the reminder it was asked from for the
 * reliability card (3.13). An entry already in the log is not logged twice. Returns the time the log
 * was read, for the next offer, and today's entry, which holdNativeLater makes the waiting Later.
 */
async function reconcileLaterLog(
  db: DatabaseExecutor,
  now: Date,
  clock: DayClock,
): Promise<{ readAt: number; pending: LaterLogEntry | null }> {
  const readAt = Date.now();
  if (!laterPlatform.supported) return { readAt, pending: null };
  const { entries, posted, ids } = parseLaterLog(await laterPlatform.readLog());
  // A reminder the receiver reposted without its Later button keeps its first post time (3.13).
  if (posted.length) {
    await markPosted(db, posted.map((note) => ({ id: note.fromLogId, at: new Date(note.postedAt) }))).catch(() => undefined);
  }
  const today = clock.dateOf(now);
  let pending: LaterLogEntry | null = null;
  for (const entry of entries) {
    const known = await db.getFirstAsync<{ id: string }>("SELECT id FROM notification_log WHERE id = ?", [entry.logId]);
    if (!known) {
      await insertLogRow(db, {
        id: entry.logId,
        type: "remind_later",
        template_id: entry.templateId,
        local_date: entry.date,
        scheduled_for: new Date(entry.at).toISOString(),
        os_id: entry.osId,
        delivered_at: null,
        opened_at: null,
        converted: 0,
        cancelled_at: null,
        language: entry.language === "ar" ? "ar" : "en",
        pool: poolOfTemplate(entry.templateId),
        surface: NOTIFICATION_SURFACE,
      });
      if (entry.source === "widget") {
        await logEngagement(db, { kind: "widget", key: "later", data: { at: entry.at }, now: new Date(entry.tappedAt) }).catch(
          (error: unknown) => console.warn("[Reminders] Could not log the widget Later:", error),
        );
      }
      if (entry.fromLogId && entry.postedAt !== undefined) {
        await markPosted(db, [{ id: entry.fromLogId, at: new Date(entry.postedAt) }]).catch(() => undefined);
      }
    }
    // GR1-02: run on every hand-over, as it is idempotent, so a lost acknowledgement still records them.
    if (entry.drops?.length) await recordNativeDrops(db, entry.drops, new Date(entry.tappedAt));
    if (entry.date === today) pending = entry;
  }
  if (entries.length) await noteFirstLater(db, now);
  if (ids.length > 0) await laterPlatform.ackLog(ids);
  return { readAt, pending };
}

/**
 * GR1-02: the reminders the receiver removed for its Later (the caps drop them, 3.5) were cancelled by
 * Hafiz, at the tap. recordCancelled's rule applies, so the replan neither counts them as lost
 * (reminders_restored) nor infers their delivery once their time passes. A row already shown keeps its
 * delivery.
 */
async function recordNativeDrops(db: DatabaseExecutor, osIds: readonly string[], tappedAt: Date): Promise<void> {
  const rows = await db.getAllAsync<{ id: string; scheduled_for: string }>(
    `SELECT id, scheduled_for FROM notification_log WHERE delivered_at IS NULL AND os_id IN (${osIds.map(() => "?").join(", ")})`,
    [...osIds],
  );
  const nearFireBy = tappedAt.getTime() + NEAR_FIRE_MS;
  await deleteLogRows(
    db,
    rows.filter((row) => Date.parse(row.scheduled_for) > nearFireBy).map((row) => row.id),
  );
  await markCancelled(
    db,
    rows.filter((row) => Date.parse(row.scheduled_for) <= nearFireBy).map((row) => row.id),
    tappedAt,
  );
}

/**
 * Today's native Later becomes the waiting Later record, so this run's plan holds it and its content
 * key keeps the receiver's notification. Its streak state is projected at the tap, as the JavaScript
 * Later records it at the tap: the offer's own state dates from the last replan, and the headline can
 * change with time alone (the make-up cutoff), which would skip the receiver's Later as state_changed.
 */
async function holdNativeLater(db: DatabaseExecutor, context: ReminderContext, entry: LaterLogEntry | null): Promise<ReminderContext> {
  if (!entry) return context;
  const record = {
    at: new Date(entry.at).toISOString(),
    local_date: entry.date,
    fingerprint: streakFingerprint(projectHabit(context.input, entry.date, new Date(entry.tappedAt)).snapshot),
    ...(entry.prayer ? { prayer: entry.prayer } : {}),
  };
  await writeLocalSetting(db, LOCAL_KEYS.remindLater, record);
  return { ...context, input: { ...context.input, remindLater: record } };
}

/** 2.8.1: today's Later offer for the native receiver and the widget chip, or none when reminders are off. */
async function writeLaterOffer(
  db: DatabaseExecutor,
  context: ReminderContext | null,
  readAt: number,
  render: ((slot: PlannedSlot) => DesiredReminder) | null,
  plan: PlanResult | null,
): Promise<void> {
  if (!laterPlatform.supported) return;
  if (!context || !render) {
    await laterPlatform.setOffer(null, readAt);
    return;
  }
  const [scheduled, showNumbers] = await Promise.all([
    reminderPlatform.listScheduled(),
    readWidgetShowNumbers(db).catch(() => true),
  ]);
  const today = context.input.clock.dateOf(context.input.now);
  const offer = buildLaterOffer({
    planner: context.input,
    log: context.log,
    scheduled,
    language: context.language,
    showNumbers,
    lockHidden: context.lockText,
    planned: plan?.slots.find((slot) => slot.type === "remind_later" && slot.localDate === today)?.at ?? null,
    render,
  });
  await laterPlatform.setOffer(JSON.stringify(offer), readAt);
}

async function runReschedule(db: AppDatabase, now: Date, language?: Language, background = false): Promise<RescheduleResult> {
  const empty = { plan: null, kept: 0, created: 0, cancelled: 0, failed: 0 };
  // D-38: the cached copy packs join the template pools before any slot picks a line.
  await loadCopyPacks(db);
  // 3.9: the run is the one writer of the install salt the seeded picks read.
  await ensureLineSalt(db, now).catch((error: unknown) => {
    console.warn("[Reminders] Could not make the line salt:", error);
  });
  // 3.8 step 9: the run is the one writer of the anchor the learned timing counts from.
  await readReminderPrefs(db)
    .then((prefs) => noteTimingAnchor(db, prefs.anchor, now))
    .catch((error: unknown) => {
      console.warn("[Reminders] Could not record the reminder time for learning:", error);
    });
  if (!reminderPlatform.supportsScheduling) {
    const context = await loadReminderContext(db, { now, language });
    // 3.15 (WP-29): a browser with web push on uploads its plan in the background; off, this does nothing.
    void queueWebPushPlan(db, context, now);
    await recordOutcomes(db, context, now);
    await storeStartSince(db, context);
    const today = context.input.clock.dateOf(now);
    await recordDoneToday(db, projectHabit(context.input, today, now).snapshot, today, now);
    return { status: "unsupported", ...empty };
  }

  // 2.8.1: a Later the native receiver set while JavaScript did not run joins the log first.
  const { readAt: laterReadAt, pending: nativeLater } = await reconcileLaterLog(db, now, deviceClock).catch((error: unknown) => {
    console.warn("[Reminders] Could not reconcile the native Later:", error);
    return { readAt: Date.now(), pending: null };
  });
  const scheduled = await reminderPlatform.listScheduled();
  const presented = await reminderPlatform.listPresented();

  // A reminder was delivered when the OS showed it, or when its time passed and the OS no longer
  // holds it. One past its time that the OS still holds is late and still pending. Either delivery is
  // recorded by the first run that learns of it, and its response window ends 2 hours after that (8.11).
  const stillScheduled = new Set(scheduled.map((item) => item.data.logId));
  await markDelivered(
    db,
    presented.map((item) => item.data.logId),
    now,
  );
  await markInferredDelivered(db, stillScheduled, now);
  // 3.13: when Android posted each one, which measures lateness for the Home reliability card.
  await markPosted(
    db,
    presented.flatMap((item) => (item.postedAt === undefined ? [] : [{ id: item.data.logId, at: new Date(item.postedAt) }])),
  ).catch((error: unknown) => console.warn("[Reminders] Could not record when reminders were posted:", error));
  const signals = await readSignals();
  // GR1-02: a force-stop Android reported cleared the alarms; the listing above set them again.
  if (signals?.stoppedAt?.length) {
    await recordForceStops(db, signals.stoppedAt).catch((error: unknown) =>
      console.warn("[Reminders] Could not log the force-stops:", error),
    );
  }
  const context = await holdNativeLater(
    db,
    await loadReminderContext(db, { now, language, stillScheduled, standby: signals?.standbyBucket ?? null }),
    nativeLater,
  );
  // 3.13: only a run in the background sees Rare or Restricted, so it keeps the reading for Home.
  if (background && signals?.standbyBucket) {
    await noteBackgroundStandby(db, { bucket: signals.standbyBucket, date: context.input.clock.dateOf(now) }).catch(
      (error: unknown) => console.warn("[Reminders] Could not keep the background standby bucket:", error),
    );
  }
  await recordOutcomes(db, context, now);
  await storeStartSince(db, context);

  const permission = await reminderPlatform.getPermission();
  const permitted = permission.status === "granted";
  const today = context.input.clock.dateOf(now);
  // The same rule as the planner: an open earn-back or make-up leads the headline even on a day
  // that is already done, so the headline alone does not say whether today is covered.
  const snapshot = projectHabit(context.input, today, now).snapshot;
  const covered = isCoveredToday(snapshot);
  const setAside = isSetAsideToday(snapshot, context.input.habit.pause, today);
  const makeUpOpen = snapshot.headline.kind === "make_up_open" && !setAside;
  const reviewStillDue =
    context.prefs.enabled &&
    context.prefs.reviewAnchor !== null &&
    context.reviewLeft.left &&
    !setAside;
  await recordDoneToday(db, snapshot, today, now);
  // A pause can end or an off-app entry can be undone today. Replace coverage independently
  // of the cooldown from a Later tap. Yesterday's open make-up can still arrive on a done day.
  const coveredUntil = covered ? context.input.clock.at(addDays(today, 1), 0).getTime() : 0;
  await laterPlatform.setDayCoverage(today, coveredUntil, makeUpOpen).catch((error: unknown) => {
    console.warn("[Reminders] Could not update today's presentation gate:", error);
  });
  await updateBadge(context, permitted, covered);
  // Expired and covered reminders leave the tray whatever the settings (NOT-06): turning reminders
  // off or losing permission must not leave yesterday's notification behind.
  await dismissStale(presented, context, now, covered, makeUpOpen, reviewStillDue);
  if (!permitted || !context.prefs.enabled) {
    const cancelled = await cancelEverything(db, scheduled, now);
    await writeLaterOffer(db, null, laterReadAt, null, null).catch((error: unknown) =>
      console.warn("[Reminders] Could not clear the Later offer:", error),
    );
    return { status: permitted ? "disabled" : "no_permission", ...empty, cancelled };
  }

  const plan = planNotifications(context.input);
  await recordPlanFacts(db, plan, today, now, context.linked ?? false);
  await storeNotificationPicks(db, plan.slots, now);
  await recordPlannedCheer(db, context, plan, now);
  await clearSpentRemindLater(db, context, plan);
  // No signal (iOS, or an older native build) keeps the key as Android 11 and older would: exact.
  const exact = signals?.exactAlarms ?? true;
  const desired = renderDesired(context, plan.slots, covered ? today : null, exact);
  const { keep, cancel, create } = reconcileReminders(scheduled, desired, now, plan.skipped);

  await reminderPlatform.cancel(cancel.map((item) => item.osId));
  await recordCancelled(db, cancel, now);
  const scheduledIds = new Set(scheduled.map((item) => item.data.logId));
  const lost = context.log.filter(
    (row) => Date.parse(row.scheduled_for) > now.getTime() + NEAR_FIRE_MS && !scheduledIds.has(row.id),
  );
  await deleteLogRows(
    db,
    lost.map((row) => row.id),
  );
  // 3.13 (GR1-02): reminders still planned that the OS no longer holds are scheduled again below. A
  // reminder Hafiz cancelled has no log row left (recordCancelled, and recordNativeDrops for the native
  // Later's drops), so only these count.
  if (lost.length > 0) {
    await logEngagement(db, { kind: "reminders_restored", data: { count: lost.length }, now }).catch((error: unknown) =>
      console.warn("[Reminders] Could not log the restored reminders:", error),
    );
  }

  let created = 0;
  let failed = 0;
  for (const item of create) {
    const logId = createId("notif");
    const data: ReminderData = {
      source: "hafiz-reminder",
      logId,
      type: item.slot.type,
      localDate: item.slot.localDate,
      route: item.slot.route,
      at: item.slot.at.getTime(),
      contentKey: item.contentKey,
      ...(item.slot.gate ? { gate: item.slot.gate } : {}),
      ...(item.slot.largeIcon ? { largeIcon: item.slot.largeIcon } : {}),
      ...(item.zaytLanguage ? { zaytLanguage: item.zaytLanguage } : {}),
      ...(item.publicTitle ? { sensitive: true, publicTitle: item.publicTitle } : {}),
      ...(item.lockHidden ? { lockHidden: true } : {}),
    };
    try {
      const osId = await reminderPlatform.schedule({
        title: item.title,
        body: item.body,
        data,
        remindLaterAction: item.remindLaterAction,
        badge: item.badge,
        channel: item.channel,
      });
      await insertLogRow(db, {
        id: logId,
        type: item.slot.type,
        template_id: item.slot.templateId,
        local_date: item.slot.localDate,
        scheduled_for: item.slot.at.toISOString(),
        os_id: osId,
        delivered_at: null,
        opened_at: null,
        converted: 0,
        cancelled_at: null,
        language: context.language,
        pool: poolOfTemplate(item.slot.templateId),
        surface: NOTIFICATION_SURFACE,
      });
      created += 1;
    } catch (error) {
      failed += 1;
      console.warn("[Reminders] Could not schedule a reminder:", error);
    }
  }
  // 2.8.1: the offer reads the reminders now held, so it names the ones a Later drops by their OS id.
  await writeLaterOffer(
    db,
    context,
    laterReadAt,
    (slot) => renderDesired(context, [slot], covered ? today : null, exact)[0],
    plan,
  ).catch((error: unknown) => console.warn("[Reminders] Could not write the Later offer:", error));
  if (created > 0 || cancel.length > 0) notifyRemindersRescheduled();
  return { status: "scheduled", plan, kept: keep.length, created, cancelled: cancel.length, failed };
}

let queued: Promise<RescheduleResult> | null = null;
let queuedOptions: { now?: Date; language?: Language } = {};
let chain: Promise<unknown> = Promise.resolve();

/** Runs `work` after every run and change already queued, never alongside one. */
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work);
  chain = run.catch(() => undefined);
  return run;
}

/**
 * Replan and reschedule the next 14 days (NOT-04, 3.13). Idempotent: unchanged reminders stay
 * scheduled, changed ones are replaced and stale ones cancelled. Calls made while one run waits share
 * it, and runs never overlap. Each run first takes the engagement lock the periodic work shares
 * (3.13), waiting while that work holds it, so a foreground replan and the background task never
 * plan at once, even from two JavaScript runtimes. On web it only records reminder outcomes; the
 * banner reads state directly.
 */
export function rescheduleReminders(
  db: AppDatabase,
  options: { now?: Date; language?: Language } = {},
): Promise<RescheduleResult> {
  queuedOptions = options;
  if (queued) return queued;
  const run: Promise<RescheduleResult> = withEngagementLockWaiting(db, lockOwner("foreground"), () =>
    serialized(() => {
      const currentOptions = queuedOptions;
      if (queued === run) queued = null;
      return runReschedule(db, currentOptions.now ?? new Date(), currentOptions.language);
    }),
  ).finally(() => {
    if (queued === run) queued = null;
  });
  queued = run;
  return run;
}

/**
 * 3.13: the periodic work's replan. Its caller already holds the engagement lock, so this joins the
 * in-process queue without taking it again. It runs with Hafiz in the background, so the standby
 * bucket it reads is the one Android applies there.
 */
export function rescheduleRemindersHoldingLock(
  db: AppDatabase,
  options: { now?: Date; language?: Language } = {},
): Promise<RescheduleResult> {
  return serialized(() => runReschedule(db, options.now ?? new Date(), options.language, true));
}

export type ReminderPreview = Readonly<{
  next: PlannedSlot | null;
  /** The chosen time falls in quiet hours, so the daily reminder is not sent (NOT-08). */
  prayerTimesSet: boolean;
  /** L, the bedtime reminder's minute of the day: 30 minutes before the sleep time (2.3). */
  bedtimeMinutes: number;
  /** R today as a minute of the day: the sleep time, or the night plan's (2.3, D-31), or Ramadan's. */
  sleepMinutes: number;
  /** The stored sleep time for the profile (habit_sleep_time), before the night plan or Ramadan. */
  chosenSleepMinutes: number;
  /** The night plan (D-31) sets R today. */
  nightPlan: boolean;
  /** 3.8: the offset learned from when the user begins, before "Use the exact time I chose". */
  learnedOffset: number;
  /** Today's reminder time with the learned offset, when it moves the anchor today; else null. */
  learnedAnchorAt: Date | null;
  /** F today when the fade is on (D-49), else null. */
  fadeAt: Date | null;
}>;

/** For the settings screen: the next reminder and whether the chosen time can be used. */
export async function previewReminders(
  db: AppDatabase,
  { now = new Date(), language }: { now?: Date; language?: Language } = {},
): Promise<ReminderPreview> {
  const context = await loadReminderContext(db, { now, language });
  const { input, prefs } = context;
  const times = buildDayTimes(
    { clock: input.clock, prayers: input.prayers, anchor: prefs.anchor, ramadanAnchor: prefs.ramadanAnchor, isRamadan: input.isRamadan },
    input.clock.dateOf(now),
  );
  const plan = planNotifications(input);
  const today = input.clock.dateOf(now);
  const clockInput = engagementClockOf(input);
  const learnedTimes = engagementTimes(clockInput, today);
  // A failed listing falls back to the plan, as before.
  const scheduled = reminderPlatform.supportsScheduling ? await reminderPlatform.listScheduled().catch(() => []) : [];
  return {
    next: nextReminder(plan.slots, scheduled, now, plan.skipped),
    prayerTimesSet: times.prayerTimesSet,
    bedtimeMinutes: input.clock.minutesOf(learnedTimes.bedtimeAt),
    sleepMinutes: input.clock.minutesOf(learnedTimes.sleepAt),
    chosenSleepMinutes: clockInput.sleepMinutes,
    nightPlan: clockInput.nightSitterStartMinutes !== null && clockInput.nightSitterStartMinutes !== undefined,
    learnedOffset: context.learned.learnedOffset,
    learnedAnchorAt:
      learnedTimes.anchorAt.getTime() !== times.anchorAt.getTime() && !times.ramadanAnchor ? learnedTimes.anchorAt : null,
    fadeAt: learnedTimes.fallbackAt,
  };
}

/**
 * 3.13: when Android posted a reminder the user acted on. A tap removes it from the tray and "Remind
 * me in 1 hour" dismisses it, so the next run's tray read never sees it; the response carries the
 * post time instead, and a late reminder the user taps still counts toward the reliability card.
 */
async function notePostedFromResponse(db: DatabaseExecutor, response: Pick<ReminderResponse, "data" | "postedAt">): Promise<void> {
  if (response.postedAt === undefined) return;
  await markPosted(db, [{ id: response.data.logId, at: new Date(response.postedAt) }]).catch((error: unknown) =>
    console.warn("[Reminders] Could not record when a reminder was posted:", error),
  );
}

/** A tap opened Hafiz from a reminder: record it (7.2 opened_at) and when it was posted (3.13). */
export async function recordReminderOpened(
  db: DatabaseExecutor,
  response: Pick<ReminderResponse, "data" | "postedAt">,
  now = new Date(),
): Promise<void> {
  await notePostedFromResponse(db, response);
  await markOpened(db, response.data.logId, now);
}

/**
 * 2.8.1 Home's Later, in JS: the same follow-up record as the notification action, at the next
 * natural point the Home card chose. One Later a day: false when one is already waiting for today,
 * reminders or Later are off, or the time no longer fits before R_day − 30 min. On success the plan
 * is rebuilt, which drops the wird reminders the follow-up replaces within the daily cap.
 */
export async function requestHomeLater(
  db: AppDatabase,
  at: Date,
  { now = new Date(), clock = deviceClock, prayer }: { now?: Date; clock?: DayClock; prayer?: PrayerName | null } = {},
): Promise<boolean> {
  const recorded = await serialized(async () => {
    const context = await loadReminderContext(db, { now, clock });
    if (!context.prefs.enabled || !context.prefs.types.remind_later) return false;
    const date = clock.dateOf(now);
    if (at.getTime() <= now.getTime() || clock.dateOf(at) !== date) return false;
    if (laterUsedOn(date, context.input.remindLater, context.log)) return false;
    if (!remindLaterFits(context.input, date, at)) return false;
    const fingerprint = streakFingerprint(projectHabit(context.input, date, now).snapshot);
    await writeLocalSetting(db, LOCAL_KEYS.remindLater, {
      at: at.toISOString(),
      local_date: date,
      fingerprint,
      ...(prayer ? { prayer } : {}),
    });
    return true;
  });
  if (!recorded) return false;
  const result = await rescheduleReminders(db, { now });
  // As with the notification action: what counts is a follow-up the system now holds for today.
  if (!(result.plan?.slots.some((slot) => slot.type === "remind_later") ?? false)) return false;
  const date = clock.dateOf(now);
  const scheduled = await reminderPlatform
    .listScheduled()
    .then((items) => items.some((item) => item.data.type === "remind_later" && item.data.localDate === date))
    .catch(() => false);
  if (scheduled) await noteFirstLater(db, now).catch((error: unknown) => console.warn("[Reminders] Could not offer a backup time:", error));
  return scheduled;
}

/**
 * The notification's Later action handled in JavaScript (5.8.2, NOT-05b): on iOS, and on an Android
 * build without the native receiver. The follow-up moves to the next natural point (2.8.1,
 * lib/notifications/later.ts), the same as Home and the native receiver: the next prayer after now
 * plus the anchor's offset, else two hours from now, on the same local date only, never in the quiet
 * night or after R_day − 30 min, one a day. It is dropped at replan time when the day is done or the
 * streak state changed, and counts toward the daily cap (NOT-07). Returns false when no follow-up
 * was scheduled.
 */
export async function requestRemindLater(
  db: AppDatabase,
  response: ReminderResponse,
  { now = new Date(), clock = deviceClock }: { now?: Date; clock?: DayClock } = {},
): Promise<boolean> {
  await notePostedFromResponse(db, response);
  // Written in the reschedule queue, never alongside a run: a run that read the previous follow-up
  // and is about to drop it as spent would otherwise erase this one.
  const recorded = await serialized(async () => {
    const context = await loadReminderContext(db, { now, clock });
    if (!context.prefs.enabled || !context.prefs.types.remind_later) return false;
    const date = clock.dateOf(now);
    if (response.data.localDate !== date) return false;
    if (laterUsedOn(date, context.input.remindLater, context.log)) return false;
    const snapshot = projectHabit(context.input, date, now).snapshot;
    const point = laterPointAt({
      now,
      times: engagementTimes(engagementClockOf(context.input), date),
      prayers: context.input.prayers(date),
      anchor: context.prefs.anchor,
      backupAt: backupAt(context.prefs, date, clock),
      makeUpOpen: snapshot.headline.kind === "make_up_open",
    });
    if (!point || clock.dateOf(point.at) !== date) return false;
    const fingerprint = streakFingerprint(snapshot);
    await writeLocalSetting(db, LOCAL_KEYS.remindLater, {
      at: point.at.toISOString(),
      local_date: date,
      fingerprint,
      ...(point.prayer ? { prayer: point.prayer } : {}),
    });
    return true;
  });
  if (!recorded) return false;
  // Any run queued before the write has started by now, so this is a new run that reads it.
  const result = await rescheduleReminders(db, { now });
  const planned = result.plan?.slots.some((slot) => slot.type === "remind_later") ?? false;
  // The plan can hold the follow-up while the system refused to schedule it, so what counts is a
  // follow-up the system now holds for that day. A failed read counts as none.
  const date = response.data.localDate;
  const scheduled =
    planned &&
    (await reminderPlatform
      .listScheduled()
      .then((items) => items.some((item) => item.data.type === "remind_later" && item.data.localDate === date))
      .catch(() => false));
  // NOT-05b: the follow-up replaces the reminder it was asked from. Android keeps a notification in the
  // tray when one of its action buttons is pressed (iOS removes it), and a later swipe there is never
  // reported to the app, so the original is taken out here: the follow-up never outlives an original
  // the person cleared. Without a follow-up (over the daily cap, or not scheduled) it stays.
  if (scheduled) await noteFirstLater(db, now).catch((error: unknown) => console.warn("[Reminders] Could not offer a backup time:", error));
  if (scheduled && response.osId) await reminderPlatform.dismiss([response.osId]).catch(() => undefined);
  return scheduled;
}
