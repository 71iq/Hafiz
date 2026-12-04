import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { enqueueSync } from "@/lib/database/sync-queue";
import { compareSyncTimestamps } from "@/lib/database/sync-timestamps";
import { makeUpCutoffFor, type DhuhrResolver } from "@/lib/habit/cutoff";
import { readDhuhrResolver } from "@/lib/prayer/settings";
import { addDays, datesBetween, deviceTimeZone, diffDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { findEarnBack } from "@/lib/habit/earn-back";
import { mergeHabitDays } from "@/lib/habit/merge";
import { isOffAppSessionId, offAppSessionId, type OffAppTarget } from "@/lib/habit/off-app";
import { logEngagement } from "@/lib/engagement/log";
import { dayTallySql, makeUpTallySql, meetsMinimum, minimumProgress, type WirdTally } from "@/lib/habit/minimum";
import type { HabitRules } from "@/lib/habit/rules-date";
import { changeRestWeekdays, type Weekday } from "@/lib/habit/rest-days";
import { readExcuseDetails, recordExcuseDetail, sharedReason, shownReason, storedHabitRow } from "@/lib/habit/excuse-privacy";
import {
  habitDayRulesOf,
  minimumFor,
  readHabitSettings,
  MAX_PAUSE_DAYS,
  HABIT_SETTING_KEYS,
  tallyOptionsOf,
  type HabitSettings,
} from "@/lib/habit/settings";
import { planSettlement, type SettlementWrite } from "@/lib/habit/settle";
import { buildHabitSnapshot, type HabitSnapshot } from "@/lib/habit/snapshot";
import { canStillMakeUp, computeStreak, toDayMap } from "@/lib/habit/streak";
import { OFF_APP_PREFIX, toHabitDay, type EarnedStatus, type ExcuseReason, type HabitDay, type HabitDayRow } from "@/lib/habit/types";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";

const HABIT_DAY_COLUMNS =
  "local_date, status, earned_status, reason, excuse_updated_at, minimum_met, full_met, manzil_cycle_completed, source_session_id, credited_through, tz, created_at, updated_at";

/**
 * The upload payload. Flags go up as booleans, which is what the server columns hold. An excuse goes
 * up as 'other' whatever its reason (D-29): the true reason stays in excuse_detail on this device.
 */
export function habitDaySyncData(row: HabitDayRow): Record<string, unknown> {
  return {
    local_date: row.local_date,
    status: row.status,
    earned_status: row.earned_status,
    reason: sharedReason(row.reason),
    excuse_updated_at: row.excuse_updated_at,
    minimum_met: row.minimum_met === 1,
    full_met: row.full_met === 1,
    manzil_cycle_completed: row.manzil_cycle_completed === 1,
    source_session_id: row.source_session_id,
    credited_through: row.credited_through,
    tz: row.tz,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function readHabitDayRow(db: DatabaseExecutor, localDate: LocalDate): Promise<HabitDayRow | null> {
  return db.getFirstAsync<HabitDayRow>(`SELECT ${HABIT_DAY_COLUMNS} FROM habit_days WHERE local_date = ?`, [localDate]);
}

/** Covered days, in date order. */
export async function readHabitDays(db: DatabaseExecutor): Promise<HabitDay[]> {
  const rows = await db.getAllAsync<HabitDayRow>(
    `SELECT ${HABIT_DAY_COLUMNS} FROM habit_days WHERE status IS NOT NULL ORDER BY local_date`,
  );
  return rows.flatMap((row) => toHabitDay(row) ?? []);
}

/** Write a merged row. habit_days keeps 'other' for an excuse; its true reason goes to excuse_detail (D-29). */
async function writeHabitDayRow(db: DatabaseExecutor, merged: HabitDayRow): Promise<void> {
  await recordExcuseDetail(db, merged);
  const row = storedHabitRow(merged);
  await db.runAsync(
    `INSERT OR REPLACE INTO habit_days (${HABIT_DAY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.local_date,
      row.status,
      row.earned_status,
      row.reason,
      row.excuse_updated_at,
      row.minimum_met,
      row.full_met,
      row.manzil_cycle_completed,
      row.source_session_id,
      row.credited_through,
      row.tz,
      row.created_at,
      row.updated_at,
    ],
  );
}

function sameRow(a: HabitDayRow, b: HabitDayRow): boolean {
  return (Object.keys(a) as (keyof HabitDayRow)[]).every((key) => a[key] === b[key]);
}

/**
 * Merge a local change into the stored day (DB-02) and queue the merged row for upload, with the
 * caller's executor. Pass a transaction when the write belongs to a larger change.
 */
export async function putHabitDay(db: DatabaseExecutor, incoming: HabitDayRow): Promise<HabitDayRow> {
  const existing = await readHabitDayRow(db, incoming.local_date);
  const merged = existing ? mergeHabitDays(existing, incoming) : incoming;
  const stored = storedHabitRow(merged);
  if (existing && sameRow(existing, stored)) return stored;
  await writeHabitDayRow(db, merged);
  await enqueueSync(db, "habit_days", "UPDATE", merged.local_date, habitDaySyncData(merged));
  return stored;
}

/** Apply a pulled or restored row. It merges like a local change but is not uploaded again. */
export async function applyRemoteHabitDay(db: DatabaseExecutor, remote: HabitDayRow): Promise<void> {
  const existing = await readHabitDayRow(db, remote.local_date);
  const merged = existing ? mergeHabitDays(existing, remote) : remote;
  // A pulled 'travel' that ties this device's stored 'other' for the same excuse changes nothing here,
  // so a reason cleared from this device is not copied back from an older server row.
  if (existing && sameRow(existing, storedHabitRow(merged))) return;
  await writeHabitDayRow(db, merged);
}

/** A recorded day: the app's own status, with no excuse change. */
function earnedDay(
  localDate: LocalDate,
  earned: EarnedStatus,
  at: string,
  extra: Partial<Pick<HabitDayRow, "minimum_met" | "full_met" | "source_session_id" | "credited_through">> = {},
): HabitDayRow {
  return {
    local_date: localDate,
    status: earned,
    earned_status: earned,
    reason: null,
    excuse_updated_at: null,
    minimum_met: extra.minimum_met ?? 0,
    full_met: extra.full_met ?? 0,
    manzil_cycle_completed: 0,
    source_session_id: extra.source_session_id ?? null,
    credited_through: extra.credited_through ?? null,
    tz: deviceTimeZone(),
    created_at: at,
    updated_at: at,
  };
}

/** An excuse set (reason) or withdrawn (null) at `at`. The earned part is left to the merge. */
function excuseChange(localDate: LocalDate, reason: ExcuseReason | null, at: string): HabitDayRow {
  return {
    local_date: localDate,
    status: reason === null ? null : "excused",
    earned_status: null,
    reason,
    excuse_updated_at: at,
    minimum_met: 0,
    full_met: 0,
    manzil_cycle_completed: 0,
    source_session_id: null,
    credited_through: null,
    tz: null,
    created_at: at,
    updated_at: at,
  };
}

export type WirdProgressEvent =
  | { kind: "none" }
  | { kind: "made_up"; madeUpDay: LocalDate; length: number }
  | { kind: "minimum_met"; length: number }
  | { kind: "earned_back"; length: number; restoredDays: number };

export type WirdProgressContext = Readonly<{
  now: Date;
  sessionId: string | null;
  dhuhr?: DhuhrResolver;
  /** The missed day this review was graded toward (makeUpTarget), or null. */
  makeupFor: LocalDate | null;
}>;

/** A day's own reviews, or the reviews graded toward making it up, tallied in SQLite. */
export async function readWirdTally(
  db: DatabaseExecutor,
  { day, makeUp, settings }: { day: LocalDate; makeUp: boolean; settings: HabitSettings },
): Promise<WirdTally> {
  const options = tallyOptionsOf(settings);
  const row = await db.getFirstAsync<{ page_units: number; counted_ms: number; memorize_step: number }>(
    makeUp ? makeUpTallySql(options) : dayTallySql(options),
    [day],
  );
  return { pageUnits: Number(row?.page_units ?? 0), countedMs: Number(row?.counted_ms ?? 0), memorizeStep: Number(row?.memorize_step ?? 0) > 0 };
}

/**
 * STR-07, STR-08: the missed day a review graded now counts toward, decided before the review is
 * logged and stored on it. While yesterday is missed, the day before is covered and the make-up
 * window is open, every review goes to yesterday until yesterday is made up; then reviews of a later
 * session count for today again, while the rest of the session that made it up stays with yesterday
 * (STR-08). Because the choice is stored on the review, every device credits it to the same day,
 * whatever order sync brings rows in, and no review counts for two days. A make-up that is not
 * finished before the cutoff keeps its reviews; they do not move to today.
 */
export async function makeUpTarget(
  db: DatabaseExecutor,
  { now, dhuhr: given, sessionId = null }: { now: Date; dhuhr?: DhuhrResolver; sessionId?: string | null },
): Promise<LocalDate | null> {
  const today = localDateOf(now);
  const yesterday = addDays(today, -1);
  const dayBefore = addDays(today, -2);
  // STR-08: a single session never counts for both days. Once this session graded reviews toward
  // yesterday and yesterday can no longer be made up (made up here, or a done, excused or made-up row
  // that sync brought), the rest of the session stays with yesterday, even past the cutoff; the next
  // session counts for today. The session's part is read from its own reviews, which are immutable and
  // sync as they are. While yesterday can still be made up, the window and its cutoff decide below.
  if (sessionId) {
    const contributed = await db.getFirstAsync<{ found: number }>(
      "SELECT 1 AS found FROM study_log WHERE makeup_for = ? AND session_id = ? LIMIT 1",
      [yesterday, sessionId],
    );
    if (contributed) {
      const row = await db.getFirstAsync<{ status: string | null }>("SELECT status FROM habit_days WHERE local_date = ?", [yesterday]);
      if (!canStillMakeUp(row?.status ?? null)) return yesterday;
    }
  }
  const dhuhr = given ?? (await readDhuhrResolver(db));
  if (now.getTime() >= makeUpCutoffFor(yesterday, dhuhr).getTime()) return null;
  // The settle pass may not have run since yesterday (a review opened from a reminder, or a session
  // left open overnight), so the days are read as settle would leave them now. A rest day after a
  // kept day is then its paused row, with nothing to make up, and an unsettled grace day before
  // yesterday keeps the run, the same as the overview the session screens show (D-28, STR-14).
  const settings = await readHabitSettings(db);
  const days = toDayMap(settledInMemory(await readHabitDays(db), { now, dhuhr, settings }));
  return canStillMakeUp(days.get(yesterday)?.status ?? null) && days.has(dayBefore) ? yesterday : null;
}

/**
 * The days as the settle pass would leave them at `now`, without writing anything. Screens that load
 * the overview without settling first (the session screens, a review opened from a reminder) then see
 * the rest, pause, grace and earn-back days Home would show, and a rest day never reads as a make-up.
 */
function settledInMemory(
  days: readonly HabitDay[],
  { now, dhuhr, settings }: { now: Date; dhuhr: DhuhrResolver; settings: HabitSettings },
): HabitDay[] {
  const { pause, rules, rest, earnBackDeclined } = habitDayRulesOf(settings);
  const writes = planSettlement({
    days,
    today: localDateOf(now),
    now,
    makeUpCutoffFor: (missed) => makeUpCutoffFor(missed, dhuhr),
    pause,
    rules,
    rest,
    earnBackDeclined,
  });
  if (writes.length === 0) return [...days];
  const map = toDayMap(days);
  for (const write of writes) map.set(write.localDate, { localDate: write.localDate, status: write.status, fullMet: false });
  return [...map.values()].sort((a, b) => (a.localDate < b.localDate ? -1 : a.localDate > b.localDate ? 1 : 0));
}

/** Write earned_back for the missed days of a successful earn-back. Returns how many were restored. */
async function restoreEarnBack(
  db: DatabaseExecutor,
  today: LocalDate,
  at: string,
  settings: Pick<HabitSettings, "rules" | "earnBackDeclined">,
): Promise<{ restored: number; length: number } | null> {
  const { rules } = settings;
  const dayMap = toDayMap(await readHabitDays(db));
  const earnBack = findEarnBack(dayMap, today, { makeUpOpen: false, rules, declined: settings.earnBackDeclined });
  if (!earnBack?.succeeded || earnBack.restoreDays.length === 0) return null;
  for (const date of earnBack.restoreDays) {
    await putHabitDay(db, earnedDay(date, "earned_back", at));
    dayMap.set(date, { localDate: date, status: "earned_back", fullMet: false });
  }
  return { restored: earnBack.restoreDays.length, length: computeStreak(dayMap, today, { makeUpOpen: false, rules }).length };
}

/** The streak length after a grade, counting rest days settle has not written yet (D-28). */
async function streakLength(
  db: DatabaseExecutor,
  { now, dhuhr, settings }: { now: Date; dhuhr: DhuhrResolver | undefined; settings: HabitSettings },
): Promise<number> {
  const days = settledInMemory(await readHabitDays(db), { now, dhuhr: dhuhr ?? (await readDhuhrResolver(db)), settings });
  return computeStreak(toDayMap(days), localDateOf(now), { makeUpOpen: false, rules: settings.rules }).length;
}

/**
 * Record wird progress after a graded review, inside the grade transaction (DB-01).
 *
 * STR-07, STR-08: a review graded toward a make-up (context.makeupFor) counts only for that missed
 * day; the review that brings those reviews to the minimum marks the day made up. Every other review
 * counts for its own day: the first minimum marks today done, and a successful earn-back restores
 * the missed days.
 *
 * A grade reads one aggregate row until the minimum is met; the full history is read once, on the
 * review that meets it.
 */
export async function recordWirdProgress(db: DatabaseExecutor, context: WirdProgressContext): Promise<WirdProgressEvent> {
  const { now, sessionId, makeupFor } = context;
  const today = localDateOf(now);
  const at = now.toISOString();
  const settings = await readHabitSettings(db);

  if (makeupFor) {
    const madeUp = await readHabitDayRow(db, makeupFor);
    if (!canStillMakeUp(madeUp?.status ?? null)) return { kind: "none" };
    if (!meetsMinimum(await readWirdTally(db, { day: makeupFor, makeUp: true, settings }), minimumFor(settings, makeupFor))) {
      return { kind: "none" };
    }
    await putHabitDay(
      db,
      earnedDay(makeupFor, "made_up", at, {
        minimum_met: 1,
        source_session_id: sessionId,
        credited_through: await latestMakeUpReview(db, makeupFor),
      }),
    );
    return { kind: "made_up", madeUpDay: makeupFor, length: await streakLength(db, { now, dhuhr: context.dhuhr, settings }) };
  }

  const todayRow = await readHabitDayRow(db, today);
  // D-16: a day entered as done away from Hafiz becomes this session's once a session here meets the
  // minimum, so the Board counts it and its milestone is celebrated now. A real session id wins the
  // tie in the merge; with none there is nothing to change.
  const offAppToday = todayRow?.status === "done" && isOffAppSessionId(todayRow.source_session_id);
  if (todayRow?.status === "done" && (!offAppToday || !sessionId)) return { kind: "none" };
  if (!meetsMinimum(await readWirdTally(db, { day: today, makeUp: false, settings }), minimumFor(settings, today))) {
    return { kind: "none" };
  }
  await putHabitDay(db, earnedDay(today, "done", at, { minimum_met: 1, source_session_id: sessionId }));
  if (offAppToday) return { kind: "minimum_met", length: await streakLength(db, { now, dhuhr: context.dhuhr, settings }) };
  const restored = await restoreEarnBack(db, today, at, settings);
  if (restored) return { kind: "earned_back", length: restored.length, restoredDays: restored.restored };
  return { kind: "minimum_met", length: await streakLength(db, { now, dhuhr: context.dhuhr, settings }) };
}

/** The latest review graded toward a make-up, compared as instants (spellings can differ after sync). */
async function latestMakeUpReview(db: DatabaseExecutor, day: LocalDate): Promise<string | null> {
  const rows = await db.getAllAsync<{ reviewed_at: string }>("SELECT reviewed_at FROM study_log WHERE makeup_for = ?", [day]);
  return rows.reduce<string | null>(
    (max, row) => (max === null || compareSyncTimestamps(row.reviewed_at, max) > 0 ? row.reviewed_at : max),
    null,
  );
}

/**
 * GOAL-04: once the minimum is met and nothing is left in today's plan, mark the full wird. A second
 * full wird inside an earn-back window can complete it, so the restore runs in the same transaction.
 * Returns true when this call marked it.
 */
export async function markFullWirdIfComplete(
  database: AppDatabase,
  { now, remaining }: { now: Date; remaining: number },
): Promise<boolean> {
  if (remaining > 0) return false;
  const today = localDateOf(now);
  const at = now.toISOString();
  let marked = false;
  await database.withTransactionAsync(async (db) => {
    const row = await readHabitDayRow(db, today);
    if (!row || row.status !== "done" || row.full_met === 1) return;
    await putHabitDay(db, { ...row, full_met: 1, updated_at: at });
    await restoreEarnBack(db, today, at, await readHabitSettings(db));
    marked = true;
  });
  return marked;
}

/** What M-22 reads about an off-app entry: whether a loss was at stake, and the deadline phase. */
export type OffAppContext = Readonly<{
  stakeDay: boolean;
  phase: string | null;
  surface: "home" | "break";
  /** The entry came from "I recited to {{listener}}" (6.9). The name stays out of the log. */
  listener?: boolean;
}>;

/**
 * D-16: write a staged off-app entry. Today becomes `done` and yesterday `made_up`, each with
 * minimum_met and an `!offapp:` session id. The tap decides: `enteredAt` is when the user tapped, so
 * an entry for yesterday tapped before the make-up cutoff counts though it commits 8 seconds later.
 * The merge only raises a day, so a date done in the meantime is left as it is, and a real session
 * wins the tie. A done today can complete an earn-back, as any wird day does. Returns whether the
 * day changed.
 */
export async function recordOffAppDay(
  database: AppDatabase,
  {
    id,
    date,
    target,
    enteredAt,
    now = new Date(),
    dhuhr: given,
    context,
  }: {
    id: string;
    date: LocalDate;
    target: OffAppTarget;
    enteredAt: Date;
    now?: Date;
    dhuhr?: DhuhrResolver;
    context: OffAppContext;
  },
): Promise<boolean> {
  const at = now.toISOString();
  let changed = false;
  await database.withTransactionAsync(async (db) => {
    const entered = localDateOf(enteredAt);
    if (target === "today" && date !== entered) return;
    if (target === "yesterday") {
      const dhuhr = given ?? (await readDhuhrResolver(db));
      if (date !== addDays(entered, -1) || enteredAt.getTime() >= makeUpCutoffFor(date, dhuhr).getTime()) return;
    }
    const before = await readHabitDayRow(db, date);
    if (target === "today" && before?.status === "done") return;
    if (target === "yesterday" && !canStillMakeUp(before?.status ?? null)) return;
    const status: EarnedStatus = target === "today" ? "done" : "made_up";
    const stored = await putHabitDay(
      db,
      earnedDay(date, status, at, { minimum_met: 1, source_session_id: offAppSessionId(id) }),
    );
    changed = stored.status !== (before?.status ?? null);
    if (!changed) return;
    if (target === "today") await restoreEarnBack(db, date, at, await readHabitSettings(db));
    await logEngagement(db, {
      kind: "offapp",
      surface: context.surface,
      now: enteredAt,
      data: { target, date, stakeDay: context.stakeDay, phase: context.phase, listener: context.listener === true },
    });
  });
  return changed;
}

/**
 * 6.2 and 8.8 pr.selfReported: the wird days entered away from Hafiz that no review in Hafiz backs.
 * A date with any review_sessions or study_log row (its own, or graded toward making it up) is not
 * listed, so a day the review log proves, such as one reconcile recorded, never shows as off-app.
 */
export async function readSelfReportedDates(db: DatabaseExecutor): Promise<Set<LocalDate>> {
  const rows = await db.getAllAsync<{ local_date: LocalDate }>(
    `SELECT h.local_date FROM habit_days AS h
     WHERE h.status IN ('done', 'made_up')
       AND substr(h.source_session_id, 1, ${OFF_APP_PREFIX.length}) = ?
       AND NOT EXISTS (SELECT 1 FROM study_log AS l WHERE l.local_date = h.local_date OR l.makeup_for = h.local_date)
       AND NOT EXISTS (SELECT 1 FROM review_sessions AS r WHERE r.local_date = h.local_date AND r.deleted_at IS NULL)`,
    [OFF_APP_PREFIX],
  );
  return new Set(rows.map((row) => row.local_date));
}

/** Run the idempotent settle pass (8.4) and return what it recorded. */
export async function settleHabitDays(
  database: AppDatabase,
  { now = new Date(), dhuhr: given }: { now?: Date; dhuhr?: DhuhrResolver } = {},
): Promise<SettlementWrite[]> {
  let writes: SettlementWrite[] = [];
  await database.withTransactionAsync(async (db) => {
    const dhuhr = given ?? (await readDhuhrResolver(db));
    const [settings, days] = await Promise.all([readHabitSettings(db), readHabitDays(db)]);
    const today = localDateOf(now);
    const makeUpCutoffForDay = (missed: LocalDate) => makeUpCutoffFor(missed, dhuhr);
    const { pause, rules, rest, earnBackDeclined } = habitDayRulesOf(settings);
    writes = planSettlement({ days, today, now, makeUpCutoffFor: makeUpCutoffForDay, pause, rules, rest, earnBackDeclined });
    const at = now.toISOString();
    for (const write of writes) await putHabitDay(db, earnedDay(write.localDate, write.status, at));
  });
  return writes;
}

export type HabitOverview = HabitSnapshot & {
  settings: HabitSettings;
  /** Every covered day, in date order, for the calendar. */
  days: readonly HabitDay[];
  /**
   * Progress toward the minimum that matters now, 0 to 1: yesterday's make-up while it is pending
   * (from the reviews graded toward it), otherwise today's own minimum.
   */
  minimumProgressToday: number;
};

export async function loadHabitOverview(
  db: DatabaseExecutor,
  { now = new Date(), dhuhr: given }: { now?: Date; dhuhr?: DhuhrResolver } = {},
): Promise<HabitOverview> {
  const today = localDateOf(now);
  const yesterday = addDays(today, -1);
  const [dhuhr, settings, stored] = await Promise.all([given ?? readDhuhrResolver(db), readHabitSettings(db), readHabitDays(db)]);
  const days = settledInMemory(stored, { now, dhuhr, settings });
  const snapshot = buildHabitSnapshot({
    days,
    today,
    now,
    makeUpCutoff: makeUpCutoffFor(yesterday, dhuhr),
    goal: settings.goal,
    ...habitDayRulesOf(settings),
  });
  const pendingMakeUp = snapshot.streak.makeUpPending;
  const progressTally =
    !pendingMakeUp && snapshot.streak.doneToday
      ? null
      : await readWirdTally(db, { day: pendingMakeUp ? yesterday : today, makeUp: pendingMakeUp, settings });
  return {
    ...snapshot,
    settings,
    days,
    minimumProgressToday: progressTally ? minimumProgress(progressTally, settings.minimum) : 1,
  };
}

/** STR-11: excused days can be marked up to 3 days back and 30 days ahead. */
export const EXCUSE_DAYS_BACK = 3;
export const EXCUSE_DAYS_AHEAD = 30;

function canExcuse(date: LocalDate, today: LocalDate): boolean {
  const offset = diffDays(today, date);
  return offset >= -EXCUSE_DAYS_BACK && offset <= EXCUSE_DAYS_AHEAD;
}

export async function markExcusedDays(
  database: AppDatabase,
  { from, to, reason, now = new Date() }: { from: LocalDate; to: LocalDate; reason: ExcuseReason; now?: Date },
): Promise<void> {
  const today = localDateOf(now);
  const dates = datesBetween(from, to);
  if (dates.length === 0 || !dates.every((date) => canExcuse(date, today))) {
    throw new RangeError("Excused days must be within 3 days back and 30 days ahead");
  }
  const at = now.toISOString();
  await database.withTransactionAsync(async (db) => {
    for (const date of dates) await putHabitDay(db, excuseChange(date, reason, at));
  });
}

/** Withdraw an excuse. Only the excuse goes; a day recited or earned another way stays covered. */
export async function clearExcusedDay(
  database: AppDatabase,
  { date, now = new Date() }: { date: LocalDate; now?: Date },
): Promise<void> {
  const at = now.toISOString();
  await database.withTransactionAsync(async (db) => {
    const row = await readHabitDayRow(db, date);
    if (!row || row.reason === null) return;
    await putHabitDay(db, excuseChange(date, null, at));
  });
}

export async function setHabitPause(
  database: AppDatabase,
  { start, end, now = new Date() }: { start: LocalDate; end: LocalDate; now?: Date },
): Promise<void> {
  const today = localDateOf(now);
  if (start < today || end < start || diffDays(start, end) + 1 > MAX_PAUSE_DAYS) {
    throw new RangeError("A pause starts today or later and lasts at most 60 days");
  }
  await database.withTransactionAsync(async (db) => {
    await putUserSetting(db, HABIT_SETTING_KEYS.pause, JSON.stringify({ start, end }));
  });
  await settleHabitDays(database, { now });
}

/**
 * D-28: set the weekly rest days (at most 2). Today is settled by the weekdays in force first, so its
 * rest row and every earlier one stay written, then the change is stored to apply from tomorrow.
 */
export async function setRestWeekdays(
  database: AppDatabase,
  { weekdays, now = new Date() }: { weekdays: readonly Weekday[]; now?: Date },
): Promise<void> {
  await settleHabitDays(database, { now });
  await database.withTransactionAsync(async (db) => {
    const settings = await readHabitSettings(db);
    const next = changeRestWeekdays(settings.restWeekdays, weekdays, localDateOf(now));
    await putUserSetting(db, HABIT_SETTING_KEYS.restWeekdays, JSON.stringify(next));
  });
}

/**
 * 6.2: "Start a new streak instead". The open earn-back window ends on every device and in every
 * surface, and today starts a new streak.
 */
export async function declineEarnBack(database: AppDatabase, { windowStart }: { windowStart: LocalDate }): Promise<void> {
  await database.withTransactionAsync((db) => putUserSetting(db, HABIT_SETTING_KEYS.earnBackDeclined, windowStart));
}

/** End a pause now. Days already paused stay in the history. */
export async function endHabitPause(database: AppDatabase): Promise<void> {
  await database.withTransactionAsync((db) => removeUserSetting(db, HABIT_SETTING_KEYS.pause));
}

export async function setStreakGoal(
  database: AppDatabase,
  { target, now = new Date() }: { target: number | null; now?: Date },
): Promise<void> {
  await database.withTransactionAsync(async (db) => {
    if (target === null) await removeUserSetting(db, HABIT_SETTING_KEYS.goal);
    else await putUserSetting(db, HABIT_SETTING_KEYS.goal, JSON.stringify({ target, start: localDateOf(now) }));
  });
}

export type ExcusedDay = Readonly<{ localDate: LocalDate; reason: ExcuseReason; covered: boolean }>;

/**
 * Excused days in a range, for the break sheet. `covered` is false when another status shows instead.
 * The reason is this device's true reason for that excuse (excuse_detail, D-29), else the stored one,
 * which is 'other' for an excuse written on another device or by another account.
 */
export async function readExcusedDays(db: DatabaseExecutor, from: LocalDate, to: LocalDate): Promise<ExcusedDay[]> {
  const [rows, details] = await Promise.all([
    db.getAllAsync<{ local_date: LocalDate; reason: ExcuseReason; excuse_updated_at: string | null; updated_at: string; status: string | null }>(
      "SELECT local_date, reason, excuse_updated_at, updated_at, status FROM habit_days WHERE reason IS NOT NULL AND local_date >= ? AND local_date <= ? ORDER BY local_date",
      [from, to],
    ),
    readExcuseDetails(db, from, to),
  ]);
  return rows.map((row) => ({
    localDate: row.local_date,
    reason: shownReason(row, details.get(row.local_date) ?? null) ?? row.reason,
    covered: row.status === "excused",
  }));
}
