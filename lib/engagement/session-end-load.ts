import { engagementTimes, sleepMinutesFor } from "@/lib/engagement/clock";
import { withLearnedTiming } from "@/lib/engagement/timing";
import { readPracticeTiming } from "@/lib/engagement/timing-load";
import { awakeRoutine, inRoutine } from "@/lib/engagement/routine";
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
import { parseSettingJson, readUserSetting, readUserSettings } from "@/lib/database/setting-reads";
import { parseAddressForm } from "@/lib/engagement/address";
import { lifetimeThrough } from "@/lib/engagement/facts";
import { MISSED_MOMENT_DAYS } from "@/lib/engagement/missed-moments";
import { completedQuranDuring } from "@/lib/engagement/missed-moments-load";
import { homeMonthGoal } from "@/lib/engagement/home-load";
import { isInviteOffer } from "@/lib/engagement/invite";
import { logEngagement, readEngagementLog, readLastPickBefore, readPicks, storePick } from "@/lib/engagement/log";
import { wholeMinutes } from "@/lib/engagement/step";
import {
  GOAL_LATER_DAYS,
  KHATM_KEY,
  khatmStateOf,
  NO_OFFERS,
  SESSION_POOL_SLOT,
  SESSION_SPEECH_MEMORY_DAYS,
  SESSION_SURFACE,
  type SessionEndContext,
  type SessionPoolClip,
  type SessionOfferKind,
  type SessionOfferState,
  type SessionResult,
  type SessionTotals,
} from "@/lib/engagement/session-end";
import { addDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { readWirdTally } from "@/lib/habit/queries";
import { ENGAGEMENT_ADDRESS_KEY, ENGAGEMENT_LISTENER_KEY, markCelebrated, readCelebrated } from "@/lib/habit/settings";
import { OFF_APP_PREFIX } from "@/lib/habit/off-app";
import { DECLARED_WHOLE_QURAN_KEY, isFullHafiz } from "@/lib/hifz/memorized-ayahs";
import { loadTodayWird } from "@/lib/hifz/pages";
import type { HifzPlan } from "@/lib/hifz/plan";
import { rescheduleReminders } from "@/lib/notifications/schedule";
import { readOptInPrompts, readPermissionPrompt } from "@/lib/notifications/permission";
import { reminderPlatform } from "@/lib/notifications/platform";
import { hijriDateOf, ramadanOn } from "@/lib/notifications/ramadan";
import { deviceClock } from "@/lib/notifications/clock";
import { resolveAnchorAt } from "@/lib/notifications/day-times";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { parsePrayerLocation, PRAYER_LOCATION_KEY } from "@/lib/prayer/settings";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import { loadStudyState } from "@/lib/study/resolve";
import { widgetPinAvailable } from "@/lib/widget/offer";
import {
  parseWidgetOffer,
  WIDGET_DEVICE_KEYS,
  widgetOfferRung,
  type WidgetOfferRung,
} from "@/lib/widget/settings";
import { REASON_KEY } from "@/lib/engagement/reason-key";
import { z } from "zod";
import { loadCopyPacks } from "@/lib/engagement/copy-packs-load";

/** Once-lines the session end showed (se.expect), by id, with the date. */
const SESSION_NOTES_KEY = "device_engagement_session_notes";
/** 6.5: "Not now" on the goal offer, the date it holds until. */
const GOAL_LATER_KEY = "device_engagement_goal_later";
/** 8.6 se.prompt.calendar: the date it showed, once per device. */
const CALENDAR_OFFER_KEY = "device_engagement_calendar_offer";
/** 8.6 se.prompt.listener: the last date it showed, weekly at most. */
const LISTENER_PROMPT_KEY = "device_engagement_listener_prompt";
/** 7.1, P-02: the user's reason, in their own words; "" once skipped. Never synced. */

const RAMADAN_MONTH = 9;
const DAY_MS = 24 * 60 * 60_000;
const notesSchema = z.record(z.string(), z.string());

type SessionRow = Readonly<{
  credited?: boolean;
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
      if (row) return { ...row, credited: true };
    }
  }
  return db.getFirstAsync<SessionRow>(
    `SELECT ${ROW_COLUMNS} FROM review_sessions
     WHERE local_date = ? AND ended_at IS NOT NULL AND deleted_at IS NULL ORDER BY ended_at DESC LIMIT 1`,
    [today],
  );
}

/** 8.6 se.result.totals: pages and minutes from the row; minutes from the screen's clock without one. */
export function totalsOf(row: SessionRow | null, durationMs: number): SessionTotals | null {
  if (!row) return null;
  const ms = row.duration_ms > 0 ? row.duration_ms : durationMs;
  return { pages: row.pages_reviewed, minutes: wholeMinutes(ms), newLines: row.new_lines };
}

/** GR1-05 (LR-3 fallback): the surah the session lifted from weak to steady, named as the reminders name it. */
async function readSteadySurahName(
  db: DatabaseExecutor,
  sessionId: string,
  language: "en" | "ar",
): Promise<string | null> {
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

/**
 * GR2-03: the first stage, everything the result card reads but what is left in today's plan
 * (`remaining`, null here): the title, Zayt, the milestones, the totals and the month. That count
 * needs the resolver (lib/study/resolve.ts), the slowest read at the session end, which the session's
 * own next-step buttons run at the same moment; it is read next, with the offers. The card shows at
 * this stage when it does not depend on the count (cardSettledWithoutRemaining), so a celebration
 * shows first. Its offers are held back (shownToday) until the second stage has read them; an offer
 * only ever sits below the card, so nothing on the card moves.
 */
export type SessionEndCardLoad = Readonly<{
  context: SessionEndContext;
  /** Today's plan, which the pace check in the second stage compares. */
  plan: HifzPlan | null;
}>;

const HELD_OFFERS: SessionOfferState = { ...NO_OFFERS, shownToday: true };

/** Everything the session end reads, once per result: the card, then the count left and its offers. A part that fails reads as not there. */
export async function loadSessionEndContext(
  db: AppDatabase,
  result: SessionResult,
  {
    onCard,
    ...options
  }: {
    language: "en" | "ar";
    now?: Date;
    /** GR2-03: called with the first stage, so the card can show before the rest is read. */
    onCard?: (load: SessionEndLoad) => void;
  },
): Promise<SessionEndLoad> {
  const card = await loadSessionEndCard(db, result, options);
  onCard?.({ context: card.context, widgetRung: null });
  return loadSessionEndOffers(db, result, card, options);
}

/** What is left in today's plan, as Home's resolver counts it; null when the resolver failed. */
async function readRemaining(db: AppDatabase, now: Date): Promise<number | null> {
  const study = await loadStudyState(db, now);
  if (study.step.kind === "home" && study.step.reason === "failed") return null;
  return study.planLeft + (study.queue?.leftAtBase ?? 0);
}

/** The first stage (GR2-03): the reads behind the result card, in two parallel rounds. */
export async function loadSessionEndCard(
  db: AppDatabase,
  result: SessionResult,
  { language, now = new Date() }: { language: "en" | "ar"; now?: Date },
): Promise<SessionEndCardLoad> {
  const overview = result.overview;
  const today = overview?.today ?? localDateOf(now);
  const settings = overview?.settings ?? null;
  // D-38: the cached copy packs join the pools before a line is picked.
  await loadCopyPacks(db);
  const [row, wird, celebratedRead, allPicks, poolBefore, stage1Settings] = await Promise.all([
    quiet(readSessionRow(db, result, today), null),
    quiet(loadTodayWird(db, now), null),
    readCelebrated(db).then(
      (keys) => ({ keys, read: true }),
      (error: unknown) => {
        console.warn("[Habit] The session end could not read a part of its context:", error);
        return { keys: new Set<string>() as ReadonlySet<string>, read: false };
      },
    ),
    quiet(readPicks(db, SESSION_SURFACE, addDays(today, -SESSION_SPEECH_MEMORY_DAYS)), []),
    quiet(readLastPickBefore(db, { surface: SESSION_SURFACE, slot: SESSION_POOL_SLOT, before: today }), null),
    quiet(
      readUserSettings(db, [SESSION_NOTES_KEY, ENGAGEMENT_ADDRESS_KEY, DECLARED_WHOLE_QURAN_KEY, PRAYER_LOCATION_KEY]),
      new Map<string, string>(),
    ),
  ]);
  const notes = stage1Settings.get(SESSION_NOTES_KEY) ?? null;
  const addressVal = stage1Settings.get(ENGAGEMENT_ADDRESS_KEY) ?? null;
  const address = { form: parseAddressForm(addressVal), chosen: addressVal !== null };
  const declaredWhole = stage1Settings.get(DECLARED_WHOLE_QURAN_KEY) ?? null;
  const celebrated = celebratedRead.keys;
  // GR2-02: a khatm whose session end closed before its card filled is still owed for 7 days, so the
  // window starts a week back (the session's own start is always inside it).
  const khatmSince = new Date(now.getTime() - MISSED_MOMENT_DAYS * DAY_MS).toISOString();
  // 6.5 khatm: once it is recorded, or the keys could not be read, khatmStateOf says nothing, so the
  // whole-Quran reads are skipped (GR2-03). isFullHafiz is read on every plan otherwise, since
  // settings.hafiz is set only for a review-only plan.
  const khatmOpen = celebratedRead.read && !celebrated.has(KHATM_KEY);
  const khatmRead = async (): Promise<{ fullQuran: boolean; completedHere: boolean }> => {
    if (!khatmOpen || !(await quiet(isFullHafiz(db), false))) return { fullQuran: false, completedHere: false };
    const since = row && row.started_at < khatmSince ? row.started_at : khatmSince;
    return { fullQuran: true, completedHere: await quiet(completedQuranDuring(db, since), false) };
  };
  // Match the credited start, never the finish time or a nearby unrelated session.
  const familiarStart = async () => {
    if (
      result.event?.kind !== "minimum_met" ||
      !settings?.showZayt ||
      settings.zaytTalks === false ||
      settings.profile === "child" ||
      !row?.credited ||
      row.local_date !== today
    )
      return false;
    const start = new Date(row.started_at);
    if (!Number.isFinite(+start) || start > now || deviceClock.dateOf(start) !== today) return false;
    const prefs = await readReminderPrefs(db);
    const prayers = createPrayerTimesLookup(parsePrayerLocation(stage1Settings.get(PRAYER_LOCATION_KEY)));
    const timing = await readPracticeTiming(db, {
      now,
      prefs,
      prayers,
      profile: settings.profile,
      hijriOffset: settings.hijriOffset,
    });
    const times = engagementTimes(
      withLearnedTiming(
        {
          clock: deviceClock,
          prayers,
          anchor: prefs.anchor,
          reviewAnchor: prefs.reviewAnchor,
          ramadanAnchor: prefs.ramadanAnchor,
          isRamadan: ramadanOn(settings.hijriOffset),
          sleepMinutes: sleepMinutesFor(settings.profile, settings.sleepTime),
        },
        timing.learned,
      ),
      today,
    );
    const cue = awakeRoutine(timing.routineFor?.(today), times);
    return !!cue?.strong && inRoutine(cue, start);
  };
  const [surahNowSteady, { fullQuran, completedHere }, tally, familiar] = await Promise.all([
    row ? quiet(readSteadySurahName(db, row.id, language), null) : null,
    khatmRead(),
    overview && settings && !result.event
      ? quiet(
          readWirdTally(db, {
            day: overview.streak.makeUpPending ? addDays(today, -1) : today,
            makeUp: overview.streak.makeUpPending,
            settings,
          }),
          null,
        )
      : null,
    quiet(familiarStart(), false),
  ]);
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
  const hijri = settings ? hijriDateOf(addDays(today, settings.hijriOffset)) : null;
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
  // 6.5 khatm (GR1-06): see khatmStateOf.
  const khatm = !celebratedRead.read ? null : khatmStateOf({
    hafiz: fullQuran,
    celebrated,
    declaredWhole: declaredWhole === "true",
    completedHere,
  });
  return {
    plan: wird?.plan ?? null,
    context: {
      now,
      language,
      address: address.form,
      familiar,
      totals: totalsOf(row, result.durationMs),
      surahNowSteady,
      remaining: null,
      pages,
      planUnit: wird?.plan.unit ?? null,
      tally,
      month,
      celebrated,
      celebratedRead: celebratedRead.read,
      speech: {
        today: todaySpeech,
        recent: [],
        shown: picks.flatMap((pick) =>
          pick.localDate < today && pick.key !== null ? [{ key: pick.key, date: pick.localDate }] : [],
        ),
      },
      poolClip: { today: poolToday, before: poolBefore },
      notesSeen,
      offers: HELD_OFFERS,
      ramadanDay: hijri?.month === RAMADAN_MONTH ? hijri.day : null,
      khatm,
    },
  };
}

/** The second stage (GR2-03): what is left today and the reads behind the one offer, merged into the card's context. */
export async function loadSessionEndOffers(
  db: AppDatabase,
  result: SessionResult,
  card: SessionEndCardLoad,
  { now = card.context.now }: { now?: Date } = {},
): Promise<SessionEndLoad> {
  const overview = result.overview;
  const today = overview?.today ?? localDateOf(now);
  const settings = overview?.settings ?? null;
  const [
    offersToday,
    prefs,
    permission,
    stage2Settings,
    pinAvailable,
    declined,
    pace,
    remaining,
  ] = await Promise.all([
    quiet(readEngagementLog(db, { kinds: ["offer"], since: today }), []),
    quiet(readReminderPrefs(db), null),
    quiet(readPermissionPrompt(db, { now }), null),
    readUserSettings(db, [
      GOAL_LATER_KEY,
      CALENDAR_OFFER_KEY,
      ENGAGEMENT_LISTENER_KEY,
      LISTENER_PROMPT_KEY,
      WIDGET_DEVICE_KEYS.offer,
      REASON_KEY,
      PRAYER_LOCATION_KEY,
    ]).then(
      (values) => ({ ok: true as const, values }),
      (error: unknown) => {
        console.warn("[Habit] The session end could not read a part of its context:", error);
        return { ok: false as const, values: new Map<string, string>() };
      },
    ),
    quiet(widgetPinAvailable(), false),
    quiet(notificationsDeclined(db), false),
    card.plan && settings && !settings.settingsLocked
      ? quiet(observePace(db, card.plan, settings.hafiz), null)
      : null,
    quiet(readRemaining(db, now), null),
  ]);
  const goalLater = stage2Settings.values.get(GOAL_LATER_KEY) ?? null;
  const calendar = stage2Settings.ok ? (stage2Settings.values.get(CALENDAR_OFFER_KEY) ?? null) : "unknown";
  const listener = stage2Settings.values.get(ENGAGEMENT_LISTENER_KEY) ?? null;
  const listenerShown = stage2Settings.values.get(LISTENER_PROMPT_KEY) ?? null;
  const widgetRecord = stage2Settings.ok
    ? parseWidgetOffer(stage2Settings.values.get(WIDGET_DEVICE_KEYS.offer))
    : { shown: [], ended: true };
  const reason = stage2Settings.ok ? (stage2Settings.values.get(REASON_KEY) ?? null) : "unknown";
  const location = parsePrayerLocation(stage2Settings.values.get(PRAYER_LOCATION_KEY));
  const days = overview?.days ?? [];
  const lifetime = lifetimeThrough(new Map(days.map((day) => [day.localDate, day])), today);
  const widgetRung = pinAvailable
    ? widgetOfferRung({ record: widgetRecord, lifetime, today, notificationsDeclined: declined })
    : null;
  const listenerName = settings?.profile === "child" ? null : listener?.trim() ? listener.trim() : null;
  return {
    widgetRung,
    context: {
      ...card.context,
      remaining,
      offers: {
        pace,
        // D-55: Home's first-week invite (GR1-03) is that day's one offer too.
        shownToday: offersToday.some((entry) => entry.surface === SESSION_SURFACE || isInviteOffer(entry)),
        // GR1-05: the setup step asked today, so the first session end does not ask again.
        permission:
          permission && prefs?.enabled && !setupAskedPermission(offersToday)
            ? { ...permission, anchor: prefs.anchor }
            : null,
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
  const seen: Record<string, string> = {
    ...(parseSettingJson(await readUserSetting(db, SESSION_NOTES_KEY).catch(() => null), notesSchema) ?? {}),
  };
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
