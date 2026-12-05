import { observePace } from "@/lib/engagement/pace";
import { renderCopy } from "@/lib/engagement/copy";
import { readSurahNowSteady } from "@/lib/engagement/surah-result";
import { setupAskedPermission } from "@/lib/engagement/onboarding";
/**
 * Engagement spec v4, 8.6 and D-55: what the session end reads beyond the session's own result, and
 * what it records once it shows. The totals come from the session's own review_sessions row, found
 * through the habit day its wird event wrote, else the latest row that ended today (B5), so no
 * session screen passes anything new. Device records use `device_engagement_*` keys, which never
 * sync and leave with "Clear my engagement data"; celebrations are the synced habit_celebrated_* keys.
 */
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { readAddressForm } from "@/lib/engagement/address";
import { lifetimeThrough } from "@/lib/engagement/facts";
import { homeMonthGoal } from "@/lib/engagement/home-load";
import { isInviteOffer } from "@/lib/engagement/invite";
import { logEngagement, readEngagementLog, readLastPickBefore, readPicks, storePick } from "@/lib/engagement/log";
import { wholeMinutes } from "@/lib/engagement/step";
import {
  GOAL_LATER_DAYS,
  KHATM_KEY,
  khatmStateOf,
  SESSION_POOL_SLOT,
  SESSION_SPEECH_MEMORY_DAYS,
  SESSION_SURFACE,
  type SessionEndContext,
  type SessionPoolClip,
  type SessionOfferKind,
  type SessionResult,
  type SessionTotals,
} from "@/lib/engagement/session-end";
import { addDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { readWirdTally } from "@/lib/habit/queries";
import { ENGAGEMENT_LISTENER_KEY, markCelebrated, readCelebrated } from "@/lib/habit/settings";
import { OFF_APP_PREFIX } from "@/lib/habit/off-app";
import { DECLARED_WHOLE_QURAN_KEY, isFullHafiz } from "@/lib/hifz/memorized-ayahs";
import { HIFZ_PAGES_DECK_ID, pageCardId } from "@/lib/hifz/units";
import { loadTodayWird } from "@/lib/hifz/pages";
import { rescheduleReminders } from "@/lib/notifications/schedule";
import { readOptInPrompts, readPermissionPrompt } from "@/lib/notifications/permission";
import { reminderPlatform } from "@/lib/notifications/platform";
import { hijriDateOf } from "@/lib/notifications/ramadan";
import { deviceClock } from "@/lib/notifications/clock";
import { resolveAnchorAt } from "@/lib/notifications/day-times";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import { loadStudyState } from "@/lib/study/resolve";
import { widgetPinAvailable } from "@/lib/widget/offer";
import { readWidgetOffer, widgetOfferRung, type WidgetOfferRung } from "@/lib/widget/settings";
import { z } from "zod";
import { loadCopyPacks } from "@/lib/engagement/copy-packs-load";

/** Once-lines the session end showed (se.expect), by id, with the date. */
export const SESSION_NOTES_KEY = "device_engagement_session_notes";
/** 6.5: "Not now" on the goal offer, the date it holds until. */
export const GOAL_LATER_KEY = "device_engagement_goal_later";
/** 8.6 se.prompt.calendar: the date it showed, once per device. */
export const CALENDAR_OFFER_KEY = "device_engagement_calendar_offer";
/** 8.6 se.prompt.listener: the last date it showed, weekly at most. */
export const LISTENER_PROMPT_KEY = "device_engagement_listener_prompt";
/** 7.1, P-02: the user's reason, in their own words; "" once skipped. Never synced. */
export const REASON_KEY = "device_engagement_reason";

const RAMADAN_MONTH = 9;
const notesSchema = z.record(z.string(), z.string());

async function readSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

type SessionRow = Readonly<{
  id: string;
  started_at: string;
  local_date: LocalDate;
  duration_ms: number;
  pages_reviewed: number;
  new_lines: number;
}>;

const ROW_COLUMNS = "id, started_at, local_date, duration_ms, pages_reviewed, new_lines";

/**
 * B5: the session's own review_sessions row: the one the wird event's habit day names, else the
 * latest that ended today. Null when neither exists, as for a session that graded nothing.
 */
export async function readSessionRow(
  db: DatabaseExecutor,
  result: SessionResult,
  today: LocalDate,
): Promise<SessionRow | null> {
  const event = result.event;
  if (event) {
    const date = event.kind === "made_up" ? event.madeUpDay : today;
    const day = await db.getFirstAsync<{ source_session_id: string | null }>(
      "SELECT source_session_id FROM habit_days WHERE local_date = ?",
      [date],
    );
    const id = day?.source_session_id ?? null;
    if (id && !id.startsWith(OFF_APP_PREFIX)) {
      const row = await db.getFirstAsync<SessionRow>(
        `SELECT ${ROW_COLUMNS} FROM review_sessions WHERE id = ? AND deleted_at IS NULL`,
        [id],
      );
      if (row) return row;
    }
  }
  return db.getFirstAsync<SessionRow>(
    `SELECT ${ROW_COLUMNS} FROM review_sessions
     WHERE local_date = ? AND ended_at IS NOT NULL AND deleted_at IS NULL ORDER BY ended_at DESC LIMIT 1`,
    [today],
  );
}

/**
 * 6.5 khatm (GR1-06): whether the session that started at `startedAt` completed the whole Quran. The
 * memorize grade adds a hifz-pages page card when a page's last lines are memorized (lib/hifz/memorize.ts
 * addPageIfComplete), so a live page card created since the session started is the page that made
 * isFullHafiz hold, unless quran_complete was already unlocked before. quran_complete unlocked since
 * the start counts too. review_sessions.new_lines is not read: no grade writes it (LR-3).
 */
const PAGE_CARD_PATTERN = `${pageCardId(1).slice(0, -1)}%`;

export async function completedQuranDuring(db: DatabaseExecutor, startedAt: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ page_added: number; awarded_now: number; awarded_before: number }>(
    `SELECT
       EXISTS(SELECT 1 FROM study_cards
               WHERE deck_id = ? AND id LIKE ? AND deleted_at IS NULL
                 AND (suspended_at IS NULL OR suspended_at = '' OR julianday(suspended_at) = julianday('1970-01-01T00:00:00.000Z'))
                 AND julianday(created_at) >= julianday(?)) AS page_added,
       EXISTS(SELECT 1 FROM achievement_unlocks
               WHERE achievement_id = 'quran_complete' AND julianday(unlocked_at) >= julianday(?)) AS awarded_now,
       EXISTS(SELECT 1 FROM achievement_unlocks
               WHERE achievement_id = 'quran_complete' AND julianday(unlocked_at) < julianday(?)) AS awarded_before`,
    [HIFZ_PAGES_DECK_ID, PAGE_CARD_PATTERN, startedAt, startedAt, startedAt],
  );
  if (!row) return false;
  return row.awarded_now === 1 || (row.page_added === 1 && row.awarded_before !== 1);
}

/** 8.6 se.result.totals: pages and minutes from the row; minutes from the screen's clock without one. */
export function totalsOf(row: SessionRow | null, durationMs: number): SessionTotals | null {
  if (!row) return null;
  const ms = row.duration_ms > 0 ? row.duration_ms : durationMs;
  return { pages: row.pages_reviewed, minutes: wholeMinutes(ms), newLines: row.new_lines };
}

/** GR1-05 (LR-3 fallback): the surah the session lifted from weak to steady, named as the reminders name it. */
async function readSteadySurahName(db: DatabaseExecutor, sessionId: string, language: "en" | "ar"): Promise<string | null> {
  const surah = await readSurahNowSteady(db, sessionId);
  if (surah === null) return null;
  const row = await db.getFirstAsync<{ name_arabic: string; name_english: string }>(
    "SELECT name_arabic, name_english FROM surahs WHERE number = ?",
    [surah],
  );
  if (!row) return null;
  const name = language === "ar" ? row.name_arabic.replace(/^سورة\s+/, "") : row.name_english;
  return renderCopy("notifSurahName", { name }, { language });
}

/** The notifications were declined: a prompt was answered and the permission is not granted (4.9 rung 3). */
async function notificationsDeclined(db: DatabaseExecutor): Promise<boolean> {
  if (!reminderPlatform.supportsScheduling) return false;
  const prompts = await readOptInPrompts(db);
  if (prompts.count === 0) return false;
  return (await reminderPlatform.getPermission()).status !== "granted";
}

function quiet<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return promise.catch((error: unknown) => {
    console.warn("[Habit] The session end could not read a part of its context:", error);
    return fallback;
  });
}

export type SessionEndLoad = Readonly<{
  context: SessionEndContext;
  /** The widget rung due, for WidgetOfferCard to record. */
  widgetRung: WidgetOfferRung | null;
}>;

/** Everything the session end reads, once per result. A part that fails reads as not there. */
export async function loadSessionEndContext(
  db: AppDatabase,
  result: SessionResult,
  { language, now = new Date() }: { language: "en" | "ar"; now?: Date },
): Promise<SessionEndLoad> {
  const overview = result.overview;
  const today = overview?.today ?? localDateOf(now);
  // D-38: the cached copy packs join the pools before a line is picked.
  await loadCopyPacks(db);
  const [
    row,
    study,
    wird,
    celebrated,
    allPicks,
    poolBefore,
    offersToday,
    notes,
    address,
    prefs,
    permission,
    goalLater,
    calendar,
    listener,
    listenerShown,
    widgetRecord,
    pinAvailable,
    declined,
    reason,
    location,
    declaredWhole,
    fullQuran,
  ] = await Promise.all([
    quiet(readSessionRow(db, result, today), null),
    quiet(loadStudyState(db, now), null),
    quiet(loadTodayWird(db, now), null),
    quiet(readCelebrated(db), new Set<string>()),
    quiet(readPicks(db, SESSION_SURFACE, addDays(today, -SESSION_SPEECH_MEMORY_DAYS)), []),
    quiet(readLastPickBefore(db, { surface: SESSION_SURFACE, slot: SESSION_POOL_SLOT, before: today }), null),
    quiet(readEngagementLog(db, { kinds: ["offer"], since: today }), []),
    quiet(readSetting(db, SESSION_NOTES_KEY), null),
    quiet(readAddressForm(db), { form: "m" as const, chosen: false }),
    quiet(readReminderPrefs(db), null),
    quiet(readPermissionPrompt(db, { now }), null),
    quiet(readSetting(db, GOAL_LATER_KEY), null),
    quiet(readSetting(db, CALENDAR_OFFER_KEY), "unknown"),
    quiet(readSetting(db, ENGAGEMENT_LISTENER_KEY), null),
    quiet(readSetting(db, LISTENER_PROMPT_KEY), null),
    quiet(readWidgetOffer(db), { shown: [], ended: true }),
    quiet(widgetPinAvailable(), false),
    quiet(notificationsDeclined(db), false),
    quiet(readSetting(db, REASON_KEY), "unknown"),
    quiet(readPrayerLocation(db), null),
    quiet(readSetting(db, DECLARED_WHOLE_QURAN_KEY), null),
    // 6.5 khatm: read on every plan, since settings.hafiz is set only for a review-only plan.
    quiet(isFullHafiz(db), false),
  ]);
  const settings = overview?.settings ?? null;
  const surahNowSteady = row ? await quiet(readSteadySurahName(db, row.id, language), null) : null;
  const completedHere =
    row && fullQuran && !celebrated.has(KHATM_KEY) ? await quiet(completedQuranDuring(db, row.started_at), false) : false;
  const pace = wird && settings && !settings.settingsLocked ? await quiet(observePace(db, wird.plan, settings.hafiz), null) : null;
  const tally =
    overview && settings && !result.event
      ? await quiet(
          readWirdTally(db, {
            day: overview.streak.makeUpPending ? addDays(today, -1) : today,
            makeUp: overview.streak.makeUpPending,
            settings,
          }),
          null,
        )
      : null;
  const days = overview?.days ?? [];
  const month =
    overview && settings
      ? homeMonthGoal({
          days,
          date: today,
          settings,
          language,
          makeUpDate: overview.streak.makeUpPending ? addDays(today, -1) : null,
        })
      : null;
  const lifetime = lifetimeThrough(new Map(days.map((day) => [day.localDate, day])), today);
  const widgetRung = pinAvailable
    ? widgetOfferRung({ record: widgetRecord, lifetime, today, notificationsDeclined: declined })
    : null;
  const hijri = settings ? hijriDateOf(addDays(today, settings.hijriOffset)) : null;
  const remaining =
    study && !(study.step.kind === "home" && study.step.reason === "failed")
      ? study.planLeft + (study.queue?.leftAtBase ?? 0)
      : null;
  const pages = wird && wird.plan.unit !== "ayah" ? { done: wird.done.length, total: wird.total } : null;
  let notesSeen: Record<string, LocalDate> = {};
  try {
    notesSeen = notes ? notesSchema.parse(JSON.parse(notes)) : {};
  } catch {
    notesSeen = {};
  }
  // The A06 pool clip shares the session surface's picks but is not a Zayt line.
  const picks = allPicks.filter((pick) => pick.slot !== SESSION_POOL_SLOT);
  const poolToday = allPicks.find((pick) => pick.slot === SESSION_POOL_SLOT && pick.localDate === today)?.key ?? null;
  const todaySpeech: Record<string, string> = {};
  for (const pick of picks) if (pick.localDate === today && pick.slot && pick.key) todaySpeech[pick.slot] = pick.key;
  const listenerName = settings?.profile === "child" ? null : listener?.trim() ? listener.trim() : null;
  // 6.5 khatm (GR1-06): see khatmStateOf.
  const khatm = khatmStateOf({
    hafiz: fullQuran,
    celebrated,
    declaredWhole: declaredWhole === "true",
    completedHere,
  });
  return {
    widgetRung,
    context: {
      now,
      language,
      address: address.form,
      totals: totalsOf(row, result.durationMs),
      surahNowSteady,
      remaining,
      pages,
      planUnit: wird?.plan.unit ?? null,
      tally,
      month,
      celebrated,
      speech: {
        today: todaySpeech,
        recent: [],
        shown: picks.flatMap((pick) =>
          pick.localDate < today && pick.key !== null ? [{ key: pick.key, date: pick.localDate }] : [],
        ),
      },
      poolClip: { today: poolToday, before: poolBefore },
      notesSeen,
      offers: {
        pace,
        // D-55: Home's first-week invite (GR1-03) is that day's one offer too.
        shownToday: offersToday.some((entry) => entry.surface === SESSION_SURFACE || isInviteOffer(entry)),
        // GR1-05: the setup step asked today, so the first session end does not ask again.
        permission:
          permission && prefs?.enabled && !setupAskedPermission(offersToday) ? { ...permission, anchor: prefs.anchor } : null,
        anchor: prefs?.anchor ?? null,
        // Today's time for the anchor, from saved prayer times or the fallback clock times.
        anchorTodayAt: prefs
          ? resolveAnchorAt({ clock: deviceClock, prayers: createPrayerTimesLookup(location) }, today, prefs.anchor)
          : null,
        widget: widgetRung !== null,
        calendarShown: calendar !== null,
        goalLaterUntil: goalLater,
        listener: listenerName,
        listenerShownOn: listenerShown,
        reasonDone: reason !== null,
      },
      ramadanDay: hijri?.month === RAMADAN_MONTH ? hijri.day : null,
      khatm,
    },
  };
}

/** D-10: keep the Zayt line shown for this date and slot. */
export async function rememberSessionSpeech(
  db: DatabaseExecutor,
  input: Readonly<{ date: LocalDate; slot: string; key: string }>,
): Promise<void> {
  await storePick(db, { surface: SESSION_SURFACE, date: input.date, slot: input.slot, key: input.key });
}

/** 5.4 row 9: remember the A06 pool clip shown for this date, so the next session plays the other. */
export async function rememberSessionPoolClip(
  db: DatabaseExecutor,
  input: Readonly<{ date: LocalDate; clip: SessionPoolClip }>,
): Promise<void> {
  await storePick(db, { surface: SESSION_SURFACE, date: input.date, slot: SESSION_POOL_SLOT, key: input.clip });
}

/** 6.5: record each celebration once on the account. */
export async function recordCelebrations(db: DatabaseExecutor, keys: readonly string[]): Promise<void> {
  for (const key of keys) await markCelebrated(db, key);
}

/** Once-lines that showed for the first time today. */
export async function rememberSessionNotes(
  db: DatabaseExecutor,
  ids: readonly string[],
  today: LocalDate,
): Promise<void> {
  let seen: Record<string, string> = {};
  try {
    const value = await readSetting(db, SESSION_NOTES_KEY);
    seen = value ? notesSchema.parse(JSON.parse(value)) : {};
  } catch {
    seen = {};
  }
  for (const id of ids) seen[id] ??= today;
  await putUserSetting(db, SESSION_NOTES_KEY, JSON.stringify(seen));
}

/**
 * D-55 and M-24: an offer showed, or was answered. The first `shown` row of a date makes it the day's
 * one offer; the calendar and listener prompts also keep their own dates.
 */
export async function recordSessionOffer(
  db: DatabaseExecutor,
  kind: SessionOfferKind,
  choice: string,
  today: LocalDate,
): Promise<void> {
  await logEngagement(db, { kind: "offer", surface: SESSION_SURFACE, key: kind, data: { choice } });
  if (choice !== "shown") return;
  if (kind === "calendar") await putUserSetting(db, CALENDAR_OFFER_KEY, today);
  if (kind === "listener") await putUserSetting(db, LISTENER_PROMPT_KEY, today);
}

/** 7.1: keep the reason on this device; Not now stores "" so it is not asked again. */
export async function saveReason(db: DatabaseExecutor, text: string): Promise<void> {
  await putUserSetting(db, REASON_KEY, text.trim());
}

/** 6.5: "Not now" on the goal offer holds for 14 days. */
export async function postponeGoalOffer(db: DatabaseExecutor, today: LocalDate): Promise<void> {
  await putUserSetting(db, GOAL_LATER_KEY, addDays(today, GOAL_LATER_DAYS));
}

/** STR-20: the tomorrow intention, kept on this device only (P-02). */
export async function recordIntention(
  db: AppDatabase,
  input: Readonly<{ choice: string; forDate: LocalDate }>,
): Promise<void> {
  await logEngagement(db, {
    kind: "intent",
    surface: SESSION_SURFACE,
    key: input.choice,
    data: { for: input.forDate },
  });
  if (reminderPlatform.supportsScheduling) await rescheduleReminders(db);
}
