import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { addDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { createId } from "@/lib/id";
import { ENGAGEMENT_ADDRESS_KEY } from "@/lib/habit/settings";
import {
  STUDY_CHOICES_KEY,
  STUDY_FORMS_KEY,
  STUDY_KEY,
  STUDY_PENDING_KEY,
  SUMMARY_SENT_KEY,
} from "@/lib/engagement/experiments";

/**
 * The device-only engagement log (2.2, P-02). Rows never sync, restore or leave the device. The
 * metrics (lib/engagement/metrics.ts) read it with habit_days, review_sessions and notification_log.
 *
 * Kinds written today:
 * - `pick`: a stored line for a planned surface, one per (surface, date, slot) (D-10).
 * - `motivation`: a 90-day check answer and the optional automaticity item (9.3).
 * - `motivation_skip`: the 90-day check was skipped.
 * - `offer`: an offer shown and the choice made (D-53, M-24).
 * - `opt_out`: a switch turned off, with the state at the time (M-09).
 * - `open`: Home opened, with whether today's wird was still open (M-10).
 * - `day_done`: the first time this device found today's minimum met and cleared that date's
 *   reminders (2.9.2), one row per date.
 * - `evening`: the evening kind the latest plan chose for a date's evening cue, with its stake
 *   class (2.5.1, P-17), one row per date, replaced by each replan that plans the cue.
 * - `intent`: the tomorrow intention chosen at a session end (STR-20, 7.2), with the date it is for.
 * - `copy_pack_drop`: a downloaded copy pack, or lines of one, that failed the checks (P-16), keyed
 *   by the pack id, with the reason or each dropped line and its rules.
 * - `reminders_restored`: reminders the OS had dropped were set again (3.13, GR1-02): a force-stop
 *   Android reported, keyed `stop:<ms>` and dated by the stop, after which the next listing set every
 *   stored alarm again; or a replan that found planned reminders missing, with how many.
 * - `home_card`: a Home card showed on a date (one row per card and date) or a control in it was
 *   tapped, keyed by the card, for the opt-in summary (9.5, GR2-04).
 * - `link`: a preset cheer sent (one a link and date) or received (one per cheer), with its kind.
 * Later packages add their own kinds (widget events, return answers, evening kinds, off-app entries);
 * the metrics read them by name and report nothing while none exist.
 */
export type EngagementLogKind =
  | "pick"
  | "motivation"
  | "motivation_skip"
  | "offer"
  | "opt_out"
  | "open"
  | "day_done"
  | "widget"
  | "evening"
  | "offapp"
  | "quick_check"
  | "onboarding"
  | "month"
  | "return_answer"
  | "intent"
  | "copy_pack_drop"
  | "reminders_restored"
  | "home_card"
  | "link";

type EngagementLogRow = Readonly<{
  id: string;
  kind: EngagementLogKind;
  local_date: LocalDate;
  at: string;
  surface: string | null;
  slot: string | null;
  key: string | null;
  data: string;
}>;

export type EngagementEvent = Readonly<{
  id: string;
  kind: EngagementLogKind;
  localDate: LocalDate;
  at: string;
  surface: string | null;
  slot: string | null;
  key: string | null;
  data: Readonly<Record<string, unknown>>;
}>;

/** 2.2: the log keeps 180 days. */
export const ENGAGEMENT_LOG_RETENTION_DAYS = 180;

function parseData(value: string): Readonly<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toEngagementEvent(row: EngagementLogRow): EngagementEvent {
  return {
    id: row.id,
    kind: row.kind,
    localDate: row.local_date,
    at: row.at,
    surface: row.surface,
    slot: row.slot,
    key: row.key,
    data: parseData(row.data),
  };
}

export async function logEngagement(
  db: DatabaseExecutor,
  event: Readonly<{
    kind: Exclude<EngagementLogKind, "pick">;
    key?: string | null;
    surface?: string | null;
    slot?: string | null;
    data?: Readonly<Record<string, unknown>>;
    now?: Date;
  }>,
): Promise<void> {
  const now = event.now ?? new Date();
  await db.runAsync(
    "INSERT INTO engagement_log (id, kind, local_date, at, surface, slot, key, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [
      createId("eng"),
      event.kind,
      localDateOf(now),
      now.toISOString(),
      event.surface ?? null,
      event.slot ?? null,
      event.key ?? null,
      JSON.stringify(event.data ?? {}),
    ],
  );
}

export async function readEngagementLog(
  db: DatabaseExecutor,
  { kinds, since }: { kinds?: readonly EngagementLogKind[]; since?: LocalDate } = {},
): Promise<EngagementEvent[]> {
  const where: string[] = [];
  const args: string[] = [];
  if (kinds && kinds.length > 0) {
    where.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
    args.push(...kinds);
  }
  if (since) {
    where.push("local_date >= ?");
    args.push(since);
  }
  const rows = await db.getAllAsync<EngagementLogRow>(
    `SELECT id, kind, local_date, at, surface, slot, key, data FROM engagement_log
     ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at, id`,
    args,
  );
  return rows.map(toEngagementEvent);
}

/**
 * GR1-02: one `reminders_restored` row per force-stop Android reported, dated by the stop. The first
 * listing in the next process set the cleared alarms again, so each stop is a restore. Returns how
 * many were new.
 */
export async function recordForceStops(db: DatabaseExecutor, stoppedAt: readonly number[]): Promise<number> {
  let added = 0;
  for (const at of stoppedAt) {
    const key = `stop:${at}`;
    const seen = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM engagement_log WHERE kind = 'reminders_restored' AND key = ?",
      [key],
    );
    if (seen) continue;
    await logEngagement(db, { kind: "reminders_restored", key, data: { stop: true }, now: new Date(at) });
    added += 1;
  }
  return added;
}

function dayDoneId(date: LocalDate): string {
  return `day_done:${date}`;
}

/**
 * 2.9.2: the time this device first found today's minimum met and cleared that date's reminders, one
 * row per date. The first record stays, so a later run never moves the time. Returns true only for
 * the run that wrote it.
 */
export async function recordDayDone(db: DatabaseExecutor, date: LocalDate, now: Date = new Date()): Promise<boolean> {
  const result = await db.runAsync(
    `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
     VALUES (?, 'day_done', ?, ?, NULL, NULL, NULL, '{}')`,
    [dayDoneId(date), date, now.toISOString()],
  );
  return (result.changes ?? 0) > 0;
}

/**
 * 2.5.1: the evening kind today's plan chose for its evening cue, and its stake class, for M-18 and
 * M-18b. One row per date: a later replan that still plans the cue replaces it.
 */
export async function recordEveningKind(
  db: DatabaseExecutor,
  date: LocalDate,
  evening: Readonly<{ kind: string; stakeClass: string; linked?: boolean }>,
  now: Date = new Date(),
): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
     VALUES (?, 'evening', ?, ?, 'notification', 'evening', ?, ?)`,
    [`evening:${date}`, date, now.toISOString(), evening.kind, JSON.stringify(evening)],
  );
}

function pickId(surface: string, date: LocalDate, slot: string): string {
  return `pick:${surface}:${date}:${slot}`;
}

/**
 * D-10 line memory: the key published for a planned surface (a notification slot, a widget entry, a
 * Home line for a date, day state and mood). A replan reads it back and keeps it while it is still
 * eligible; storing again for the same surface, date and slot replaces it.
 */
export async function storePick(
  db: DatabaseExecutor,
  {
    surface,
    date,
    slot,
    key,
    shownAt,
    now = new Date(),
  }: {
    surface: string;
    date: LocalDate;
    slot: string;
    key: string;
    /** 3.9: the instant the line shows, when it is not the publish time (a planned notification). */
    shownAt?: Date;
    now?: Date;
  },
): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
     VALUES (?, 'pick', ?, ?, ?, ?, ?, ?)`,
    [
      pickId(surface, date, slot),
      date,
      now.toISOString(),
      surface,
      slot,
      key,
      shownAt ? JSON.stringify({ shownAt: shownAt.toISOString() }) : "{}",
    ],
  );
}

/** 3.9: the instant a stored pick shows: its `shownAt`, else the time it was stored. */
export function pickShownAt(event: EngagementEvent): Date {
  const shown = typeof event.data.shownAt === "string" ? Date.parse(event.data.shownAt) : Number.NaN;
  return new Date(Number.isFinite(shown) ? shown : Date.parse(event.at));
}

export async function readPick(
  db: DatabaseExecutor,
  { surface, date, slot }: { surface: string; date: LocalDate; slot: string },
): Promise<string | null> {
  const row = await db.getFirstAsync<{ key: string | null }>("SELECT key FROM engagement_log WHERE id = ?", [
    pickId(surface, date, slot),
  ]);
  return row?.key ?? null;
}

/** The latest key stored for a surface and slot on a date before `before`, with no window. */
export async function readLastPickBefore(
  db: DatabaseExecutor,
  { surface, slot, before }: { surface: string; slot: string; before: LocalDate },
): Promise<string | null> {
  const row = await db.getFirstAsync<{ key: string | null }>(
    `SELECT key FROM engagement_log
     WHERE kind = 'pick' AND surface = ? AND slot = ? AND local_date < ?
     ORDER BY local_date DESC, at DESC, id DESC LIMIT 1`,
    [surface, slot, before],
  );
  return row?.key ?? null;
}

/** Picks on a surface since a date, for the 10-day rule and voice freshness (M-21). */
export async function readPicks(db: DatabaseExecutor, surface: string, since: LocalDate): Promise<EngagementEvent[]> {
  const rows = await db.getAllAsync<EngagementLogRow>(
    `SELECT id, kind, local_date, at, surface, slot, key, data FROM engagement_log
     WHERE kind = 'pick' AND surface = ? AND local_date >= ? ORDER BY at, id`,
    [surface, since],
  );
  return rows.map(toEngagementEvent);
}

/**
 * Device-only: this install's random salt for seeded line picks (3.9), so two installs on one
 * account do not draw the same lines in step. Outside the device_engagement_ prefix: clearing
 * engagement data keeps it, as it says nothing about the user.
 */
export const LINE_SALT_KEY = "device_line_salt";

/** 3.9: the install salt, or "" before the first reminder run makes it (ensureLineSalt). Read-only. */
export async function readLineSalt(db: DatabaseExecutor): Promise<string> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [LINE_SALT_KEY],
  );
  return row?.value ?? "";
}

/**
 * 3.9: makes the install salt once. Only the reminder run calls it, so screens that read the plan
 * (Settings, Home's banner) never write.
 */
export async function ensureLineSalt(db: DatabaseExecutor, now: Date = new Date()): Promise<void> {
  if (await readLineSalt(db)) return;
  await db.runAsync(
    `INSERT INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, deleted_at = NULL
     WHERE user_settings.deleted_at IS NOT NULL OR user_settings.value = ''`,
    [LINE_SALT_KEY, createId("salt"), now.toISOString()],
  );
}

/** Rows older than 180 days go. Runs at database start. */
export async function pruneEngagementLog(db: DatabaseExecutor, now: Date = new Date()): Promise<void> {
  await db.runAsync("DELETE FROM engagement_log WHERE local_date < ?", [
    addDays(localDateOf(now), -ENGAGEMENT_LOG_RETENTION_DAYS),
  ]);
}

/**
 * Device-only engagement keys that "Clear my engagement data" keeps: the address form is how the app
 * speaks, not something the app learned about the user, and set.clearHint does not list it.
 */
// WP-23: the study membership stays until the person leaves the study, which also deletes the
// server's rows; clearing it here would orphan them. The summary date keeps the 30-day spacing.
// A privacy choice is not history. Clearing observations must not enable learning.
export const ROUTINE_OFF_KEY = "device_engagement_routine_off";
const KEPT_DEVICE_ENGAGEMENT_KEYS: ReadonlySet<string> = new Set([
  ENGAGEMENT_ADDRESS_KEY,
  STUDY_KEY,
  STUDY_CHOICES_KEY,
  STUDY_PENDING_KEY,
  STUDY_FORMS_KEY,
  SUMMARY_SENT_KEY,
  ROUTINE_OFF_KEY,
]);
export const DEVICE_ENGAGEMENT_PREFIX = "device_engagement_";

/**
 * D-29 "Clear my engagement data": the engagement log, the true excuse reasons and every
 * device_engagement_* key but the address form leave this device. Habit days, the plan and synced
 * settings stay, and nothing is uploaded, because none of it ever synced.
 */
export async function clearEngagementData(database: AppDatabase): Promise<void> {
  await database.withTransactionAsync(async (db) => {
    await db.runAsync("DELETE FROM engagement_log");
    await db.runAsync("DELETE FROM excuse_detail");
    const keys = await db.getAllAsync<{ key: string }>("SELECT key FROM user_settings WHERE key LIKE ? ESCAPE '\\'", [
      `${DEVICE_ENGAGEMENT_PREFIX.replace(/_/g, "\\_")}%`,
    ]);
    const toDelete = keys.map((r) => r.key).filter((key) => !KEPT_DEVICE_ENGAGEMENT_KEYS.has(key));
    for (let i = 0; i < toDelete.length; i += 500) {
      const batch = toDelete.slice(i, i + 500);
      await db.runAsync(`DELETE FROM user_settings WHERE key IN (${batch.map(() => "?").join(", ")})`, batch);
    }
  });
}
