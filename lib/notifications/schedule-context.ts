import { readTodayStep } from "@/lib/engagement/today-step";
import type { ReminderFactValues } from "@/lib/engagement/step";
import { Platform } from "react-native";
import { readTodayPlanPageNumbers } from "@/lib/hifz/pages";
import { countAyahReviewsDue } from "@/lib/study/daily-queue";
import { loadSurahNameMap } from "@/lib/database/quran-metadata";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { readUserSetting } from "@/lib/database/setting-reads";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { sleepMinutesFor } from "@/lib/engagement/clock";
import { learnedTimingInput, type LearnedTiming } from "@/lib/engagement/timing";
import { readPracticeTiming } from "@/lib/engagement/timing-load";
import { pickShownAt, readLineSalt, readPicks, storePick } from "@/lib/engagement/log";
import { SUCCESS_WINDOW_DAYS } from "@/lib/engagement/select";
import { readHabitDays } from "@/lib/habit/queries";
import { calmEveningsOn, DEVICE_KEY_ID_KEY, effectiveWeekStart, habitDayRulesOf, readHabitSettings } from "@/lib/habit/settings";
import { isMultiDevice, isReminderDeviceOf, readHeartbeats } from "@/lib/engagement/devices";
import type { StandbyBucket } from "@/lib/engagement/reliability";
import { monthGoalForSettings } from "@/lib/engagement/month";
import { notificationsStrings } from "@/lib/i18n/features/notifications";
import { interpolate } from "@/lib/i18n/interpolate";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import {
  advanceIgnoredTally,
  isFired,
  NOTIFICATION_SURFACE,
  readBackoffRows,
  readLatestSessionAt,
  readLogSince,
  readOwnDaySessionStartsSince,
  readSessionStartsSince,
  readShownReminders,
  readTemplateStats,
  type IgnoredTally,
} from "@/lib/notifications/log";
import {
  backoffLevel,
  type BackoffLevel,
  PLAN_HORIZON_DAYS,
  type DeliveredReminder,
  type PlannerInput,
} from "@/lib/notifications/planner";
import { readPlannedCues } from "@/lib/engagement/intention";
import { readDuePages, type DuePage } from "@/lib/engagement/due-page";
import { z } from "zod";
import { adjustedHijriDateOf, hijriDateOf, ramadanOn, RAMADAN_MONTH } from "@/lib/notifications/ramadan";
import { seasonOnDate } from "@/lib/engagement/long-term";
import { readRamadanPlan } from "@/lib/engagement/long-term-load";
import {
  backoffSchema,
  LOCAL_KEYS,
  readLocalSetting,
  readReminderPrefs,
  readUiLanguage,
  remindLaterSchema,
  startSinceSchema,
  type StartSince,
} from "@/lib/notifications/settings";
import type { Language, SurahNames, TemplateStats, TemplateUse } from "@/lib/notifications/templates";
import { loadReviewLeft, type ReviewLeft } from "@/lib/hifz/review-left";
import { HIFZ_PAGES_DECK_ID, HIFZ_NEW_LINES_DECK_ID } from "@/lib/hifz/units";
import { readHifzPlan } from "@/lib/hifz/plan";
import { parseSimilarCardId } from "@/lib/fsrs/similar-card-id";
import { getSmartDeckCandidateCardIds, SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { readDailyDeckIds } from "@/lib/study/daily-decks";
import type { NotificationLogRow, PlannedSlot, ReminderPrefs } from "@/lib/notifications/types";
import { readLinkSurfaces, NO_LINKS } from "@/lib/engagement/links-read";
import { linkReadFacts } from "@/lib/engagement/lifecycle";
import { isRestDay } from "@/lib/habit/rest-days";

const DAY_MS = 86_400_000;
/** Days of the log a run reads for caps, late reminders and Later; the line history reads 90. */
const LOG_WINDOW_DAYS = 16;

export type ReminderContext = Readonly<{
  prefs: ReminderPrefs;
  input: PlannerInput;
  log: NotificationLogRow[];
  sessionStarts: string[];
  /** NOT-09: reminders ignored since the latest session, with the last log row already counted. */
  ignored: IgnoredTally;
  /** 3.10: the back-off level a quiet notice announced since that session. */
  quietAnnounced: BackoffLevel;
  /** Log ids the OS still holds, when this run listed them. */
  stillScheduled: ReadonlySet<string> | undefined;
  language: Language;
  surahNames: SurahNames;
  /** REMIND-07: today's review left, read only while the second sitting is on. */
  reviewLeft: ReviewLeft;
  /**
   * LS-1: the start date to store, when none is stored yet, or only one from before the plan was
   * saved, and nothing has been recited (2.6).
   */
  startSinceToStore: StartSince | null;
  /** 3.8: what the plan applies of the learned timing. */
  learned: LearnedTiming;
  /** 3.18 set.lockText: every reminder stays off a secure lock screen (VISIBILITY_SECRET). */
  lockText: boolean;
  /** M-17: a link exists in the stored pull. */
  linked?: boolean;
  /** 3.17: the cheerKey of input.cheer, recorded once a reminder carries it. */
  cheerKey?: string | null;
}>;

const NO_REVIEW_LEFT: ReviewLeft = { hasPlan: false, left: false };

/** A card id that names its surah: an ayah, a word, a qira'at or a reasons-of-revelation card. */
const SURAH_IN_ID = /^(?:(?:mutashabihat|word|qiraat|asbab):)?(\d{1,3}):\d{1,3}(?::\d+)?$/;

/**
 * The most overdue card's surah for each date, so copy can name it (NOT-14). Only the decks the user
 * studies count (SPEC 3.5): Retention for a plan that reviews by ayah, otherwise the daily decks, so
 * a hidden Retention card is never named. Hifz decks hold no ayah cards, and their old page and chunk
 * due dates would crowd the cards out of the window.
 */
async function readDueSurahs(db: DatabaseExecutor, through: Date): Promise<{ surah: number; due: string }[]> {
  const plan = await readHifzPlan(db).catch(() => null);
  const deckIds = plan?.unit === "ayah" ? [SMART_DECK_IDS.retention] : await readDailyDeckIds(db);
  if (deckIds.length === 0) return [];
  const includesSimilar = deckIds.includes(SMART_DECK_IDS.mutashabihat);
  const eligible = includesSimilar ? await getSmartDeckCandidateCardIds(db, SMART_DECK_IDS.mutashabihat) : [];
  const rows = await db.getAllAsync<{ id: string; due: string }>(
    `SELECT id, due FROM study_cards
     WHERE deleted_at IS NULL AND suspended_at IS NULL AND due <= ? AND deck_id NOT IN (?, ?)
       AND deck_id IN (${deckIds.map(() => "?").join(", ")})
       ${includesSimilar ? "AND (deck_id <> ? OR id IN (SELECT value FROM json_each(?)))" : ""}
     ORDER BY due LIMIT 300`,
    [
      through.toISOString(),
      HIFZ_PAGES_DECK_ID,
      HIFZ_NEW_LINES_DECK_ID,
      ...deckIds,
      ...(includesSimilar ? [SMART_DECK_IDS.mutashabihat, JSON.stringify(eligible)] : []),
    ],
  );
  // A similar-verse card names its group and place, so its surah comes from the bundled refs.
  const groups = [...new Set(rows.flatMap((row) => parseSimilarCardId(row.id)?.groupId ?? []))];
  const refSurah = new Map<string, number>();
  if (groups.length > 0) {
    const refs = await db.getAllAsync<{ group_id: string; sort_order: number; surah: number }>(
      `SELECT group_id, sort_order, surah FROM mutashabihat_refs WHERE group_id IN (${groups.map(() => "?").join(", ")})`,
      groups,
    );
    for (const ref of refs) refSurah.set(`${ref.group_id}:${ref.sort_order}`, ref.surah);
  }
  return rows.flatMap((row) => {
    const direct = SURAH_IN_ID.exec(row.id);
    if (direct) return [{ surah: Number(direct[1]), due: row.due }];
    const similar = parseSimilarCardId(row.id);
    const surah = similar ? refSurah.get(`${similar.groupId}:${similar.sortOrder}`) : undefined;
    return surah ? [{ surah, due: row.due }] : [];
  });
}

async function readSurahNames(db: DatabaseExecutor, numbers: readonly number[]): Promise<SurahNames> {
  if (numbers.length === 0) return () => null;
  const byNumber = await loadSurahNameMap(db);
  return (surah, language) => {
    const row = byNumber.get(surah);
    if (!row) return null;
    const name = language === "ar" ? row.name_arabic.replace(/^سورة\s+/, "") : row.name_english;
    return interpolate(notificationsStrings[language].notifSurahName, { name });
  };
}

function isRamadanStart(date: LocalDate): boolean {
  const hijri = hijriDateOf(date);
  return hijri !== null && hijri.month === RAMADAN_MONTH && hijri.day === 1;
}

/** 8.2.16: the back-off level each announcement states. */
const ANNOUNCED_BY_TEMPLATE: Readonly<Record<string, BackoffLevel>> = { notifTQuietEaseP: 1, notifTQuietWeeklyP: 2 };

/** 3.10: the higher of the stored announcement and any fired after the latest session (`since`). */
function announcedLevel(
  stored: BackoffLevel,
  fired: readonly Pick<NotificationLogRow, "template_id" | "scheduled_for">[],
  since: string | null,
): BackoffLevel {
  const from = since === null ? -Infinity : Date.parse(since);
  let level = stored;
  for (const row of fired) {
    const announced = ANNOUNCED_BY_TEMPLATE[row.template_id];
    if (announced !== undefined && Date.parse(row.scheduled_for) > from && announced > level) level = announced;
  }
  return level;
}

/** D-59: this install's key ID, made by WP-14 with the heartbeat; null until then. */
async function readDeviceKeyId(db: DatabaseExecutor): Promise<string | null> {
  return (await readUserSetting(db, DEVICE_KEY_ID_KEY).catch(() => null)) || null;
}

type LineMemory = Readonly<{
  history: TemplateUse[];
  preferred: (readonly [string, string])[];
  stats: TemplateStats;
}>;

const NO_LINE_MEMORY: LineMemory = { history: [], preferred: [], stats: new Map() };

/**
 * 3.9 line memory for the notification surface: the reminders shown in the last 90 days, the stored
 * picks whose instant passed without a shown reminder (a widget-style "counts as shown"), the stored
 * picks for today and later, and the success counts in this language. A failed read plans with no
 * memory, as a new install would.
 */
async function readLineMemory(db: DatabaseExecutor, now: Date, today: LocalDate, language: Language): Promise<LineMemory> {
  try {
    const [shown, picks, stats] = await Promise.all([
      readShownReminders(db, now),
      readPicks(db, NOTIFICATION_SURFACE, addDays(today, -SUCCESS_WINDOW_DAYS)),
      readTemplateStats(db, { now, language }),
    ]);
    const shownSlots = new Set(shown.map((row) => `${row.type}|${row.local_date}`));
    const history: TemplateUse[] = shown.map((row) => ({ templateId: row.template_id, at: new Date(row.scheduled_for) }));
    const preferred: (readonly [string, string])[] = [];
    for (const pick of picks) {
      if (pick.slot === null || pick.key === null) continue;
      const slot = `${pick.slot}|${pick.localDate}`;
      if (pick.localDate >= today) preferred.push([slot, pick.key] as const);
      const at = pickShownAt(pick);
      if (at.getTime() <= now.getTime() && !shownSlots.has(slot)) history.push({ templateId: pick.key, at });
    }
    return { history, preferred, stats };
  } catch (error) {
    console.warn("[Reminders] Could not read the line memory:", error);
    return NO_LINE_MEMORY;
  }
}

/**
 * D-10, 3.9: every planned reminder's template is stored as the notification surface's pick for its
 * date and type, at the instant it shows, so the next replan keeps it and the 10-day rule counts it.
 * A failed write is logged and never stops the schedule.
 */
export async function storeNotificationPicks(db: AppDatabase, slots: readonly PlannedSlot[], now: Date): Promise<void> {
  const planned = slots.filter((slot) => !slot.existingOnly);
  if (planned.length === 0) return;
  await db
    .withTransactionAsync(async (tx) => {
      for (const slot of planned) {
        await storePick(tx, {
          surface: NOTIFICATION_SURFACE,
          date: slot.localDate,
          slot: slot.type,
          key: slot.templateId,
          shownAt: slot.at,
          now,
        });
      }
    })
    .catch((error: unknown) => {
      console.warn("[Reminders] Could not store the reminder lines:", error);
    });
}

/** The local date of the first wird reminder this device showed, from the 90-day log. */
async function readFirstWirdReminderDate(db: DatabaseExecutor, now: Date): Promise<LocalDate | null> {
  const row = await db.getFirstAsync<{ first: LocalDate | null }>(
    `SELECT MIN(local_date) AS first FROM notification_log
     WHERE type = 'wird_reminder' AND scheduled_for <= ? AND (cancelled_at IS NULL OR delivered_at IS NOT NULL)`,
    [now.toISOString()],
  );
  return row?.first ?? null;
}

/**
 * Everything the planner needs, read from the local database. A run passes the log ids the OS still
 * has scheduled: a reminder past its time that the OS still holds is late, not delivered (NOT-07,
 * NOT-09). Previews leave it out and treat every past reminder as fired.
 */
export async function loadReminderContext(
  db: AppDatabase,
  {
    now,
    language,
    clock = deviceClock,
    stillScheduled,
    standby = null,
  }: {
    now: Date;
    language?: Language;
    clock?: DayClock;
    stillScheduled?: ReadonlySet<string>;
    /** 3.13: the standby bucket a run read; previews leave it out. */
    standby?: StandbyBucket | null;
  },
): Promise<ReminderContext> {
  const since = new Date(now.getTime() - LOG_WINDOW_DAYS * DAY_MS);
  const today = clock.dateOf(now);
  const horizonEnd = clock.at(addDays(today, PLAN_HORIZON_DAYS), 0);
  const horizonDates = Array.from({ length: PLAN_HORIZON_DAYS + 1 }, (_, index) => addDays(today, index));
  const [
    prefs,
    location,
    days,
    habitSettings,
    log,
    sessionStarts,
    remindLater,
    lang,
    due,
    latestSession,
    storedBackoff,
    plan,
    keyId,
    salt,
    beats,
    plannedCues,
    duePages,
  ] = await Promise.all([
    readReminderPrefs(db),
    readPrayerLocation(db),
    readHabitDays(db),
    readHabitSettings(db),
    readLogSince(db, since),
    readSessionStartsSince(db, since),
    readLocalSetting(db, LOCAL_KEYS.remindLater, remindLaterSchema),
    language ? Promise.resolve(language) : readUiLanguage(db),
    readDueSurahs(db, horizonEnd),
    readLatestSessionAt(db),
    readLocalSetting(db, LOCAL_KEYS.backoff, backoffSchema),
    readHifzPlan(db).catch(() => null),
    readDeviceKeyId(db),
    readLineSalt(db).catch(() => ""),
    readHeartbeats(db).catch(() => []),
    readPlannedCues(db, today),
    // GR1-05: each date's first due page and page count, so a line naming the surah names the page.
    readDuePages(db, horizonDates, { now, today }).catch((error: unknown) => {
      console.warn("[Reminders] Could not read the due pages:", error);
      return new Map<LocalDate, DuePage>();
    }),
  ]);
  // LS-1 (2.6) begins when the plan is saved. Its days count from the stored date, or for an install
  // that has none yet from the first wird reminder in the log, else today. A date stored before any
  // plan existed starts over on the first run that finds a plan, so weeks of reading the Mushaf
  // before setup do not use up the start reminders.
  const recited = days.some((day) => day.status === "done" || day.status === "made_up" || day.status === "earned_back");
  const hasPlan = habitSettings.hasPlan;
  const stored = recited ? null : await readLocalSetting(db, LOCAL_KEYS.startSince, startSinceSchema);
  const planSaved = hasPlan && stored !== null && stored.plan !== true;
  const storedStart = planSaved ? null : stored;
  const firstLogged = recited || stored ? null : await readFirstWirdReminderDate(db, now);
  const startSince = recited ? null : (storedStart?.since ?? (firstLogged && firstLogged < today ? firstLogged : today));
  const startSinceToStore: StartSince | null =
    startSince !== null && !storedStart ? { since: startSince, ...(hasPlan ? { plan: true } : {}) } : null;
  // NOT-09 counts from the latest session, not from the rows this run reads for templates and caps.
  const previous: IgnoredTally | null =
    storedBackoff && storedBackoff.since !== undefined
      ? { count: storedBackoff.consecutive_ignored, since: storedBackoff.since, cursor: storedBackoff.cursor ?? null }
      : null;
  const tallyFrom = previous?.since === latestSession && previous.cursor ? previous.cursor.at : latestSession;
  const prayers = createPrayerTimesLookup(location);
  // 6.9, 3.17: the stored link pull. A day already kept drops the buddy cue and the cheer.
  const keptToday = days.some((day) => day.localDate === today && day.status !== "paused");
  const [surahNames, backoffRows, lines, { learned, routineFor, flexible }, ownDayStarts, ramadanPlan, links] =
    await Promise.all([
      readSurahNames(db, [...due.map((item) => item.surah), ...[...duePages.values()].map((item) => item.surah)]),
      readBackoffRows(db, tallyFrom),
      readLineMemory(db, now, today, lang),
      // 3.8: the learned anchor shift, V, F and the night plan's R, as Home and the widget read them.
      readPracticeTiming(db, {
        now,
        clock,
        prefs,
        prayers,
        plannedCues,
        profile: habitSettings.profile,
        hijriOffset: habitSettings.hijriOffset,
      }),
      // 2.3 F: only a session for today's wird stops today's fallback cue, not a make-up for yesterday.
      readOwnDaySessionStartsSince(db, clock.at(today, 0)),
      // 6.8: the Shawwal step-down goes to users with a Ramadan plan.
      readRamadanPlan(db).catch(() => null),
      readLinkSurfaces(db, {
        child: habitSettings.profile === "child",
        keptToday,
        now,
        dateOf: (at) => clock.dateOf(at),
        // GR1-03: a lapse or the return week holds the buddy evening and the contingent cheer back.
        ...linkReadFacts(days, today, (date) => isRestDay(habitSettings.restWeekdays, date)),
      }).catch(() => NO_LINKS),
    ]);
  const facts = (date: LocalDate): ReminderFactValues => {
    // A page plan names the page its review starts on, with that page's surah and the day's count.
    const page = duePages.get(date);
    if (page && surahNames(page.surah, "en") !== null) return { surah: page.surah, page: page.page, pages: page.pages };
    const endOfDate = clock.at(addDays(date, 1), 0).toISOString();
    const first = due.find((item) => item.due <= endOfDate && surahNames(item.surah, "en") !== null);
    return first ? { surah: first.surah } : {};
  };
  const ignored = advanceIgnoredTally(previous, backoffRows, latestSession, now, stillScheduled);
  // 3.10: the back-off level a quiet notice already announced since the latest session: the stored
  // one for the same session, or one the log shows fired after it. A new session starts over.
  const quietAnnounced = announcedLevel(
    storedBackoff && storedBackoff.since === ignored.since ? (storedBackoff.announced ?? 0) : 0,
    log.filter((row) => row.type === "quiet_notice" && isFired(row, now, stillScheduled)),
    ignored.since,
  );
  // The review list is read only for the second sitting. A failed read sends no review reminder.
  const reviewLeft = prefs.reviewAnchor
    ? await loadReviewLeft(db, now).catch((error: unknown) => {
        console.warn("[Reminders] Could not read today's review:", error);
        return NO_REVIEW_LEFT;
      })
    : NO_REVIEW_LEFT;
  const asDelivered = (row: NotificationLogRow): DeliveredReminder => ({
    type: row.type,
    templateId: row.template_id,
    localDate: row.local_date,
    at: new Date(row.scheduled_for),
  });
  const delivered = log.filter((row) => isFired(row, now, stillScheduled)).map(asDelivered);
  const late = log
    .filter(
      (row) =>
        stillScheduled?.has(row.id) &&
        row.cancelled_at === null &&
        !row.delivered_at &&
        Date.parse(row.scheduled_for) <= now.getTime(),
    )
    .map(asDelivered);
  // D-10: the stored picks for today and later, then the upcoming reminders the OS holds, keep their
  // template, so an unchanged reminder keeps its words and its OS notification.
  const preferredTemplates = new Map([
    ...lines.preferred,
    ...log
      .filter((row) => row.cancelled_at === null && Date.parse(row.scheduled_for) > now.getTime())
      .map((row) => [`${row.type}|${row.local_date}`, row.template_id] as const),
  ]);
  // Future portions are not known. Read today's cached page plan (or the actual due ayahs).
  let revisionToday: PlannerInput["revisionToday"] = null;
  if (habitSettings.hafiz && plan) {
    if (plan.unit === "ayah") {
      const ayahs = await countAyahReviewsDue(db).catch(() => 0);
      if (ayahs > 0) revisionToday = { unit: "ayahs", ayahs };
    } else {
      const pages = new Set(await readTodayPlanPageNumbers(db, today).catch(() => [])).size;
      if (pages > 0) revisionToday = { unit: "pages", pages };
    }
  }
  // GR2-01: today's step as Home words it, and the plan later dates forecast from (D-43).
  const todayStep = prefs.enabled ? await readTodayStep(db, now) : null;
  const input: PlannerInput = {
    now,
    clock,
    prefs,
    prayers,
    // D-32: the Ramadan anchor, banner and `!ramadan` lines follow the adjusted Hijri date.
    isRamadan: ramadanOn(habitSettings.hijriOffset),
    isRamadanStart,
    habit: { days, ...habitDayRulesOf(habitSettings) },
    // LR-6: the saved minimum and the lighter week, so each date names the minimum that keeps it.
    minimum: habitSettings.storedMinimum,
    lighter: habitSettings.lighter,
    planUnit: plan?.unit ?? null,
    showZayt: habitSettings.showZayt,
    zaytTalks: habitSettings.zaytTalks,
    revisionToday,
    todayStep: todayStep?.step ?? null,
    forecastPlan: plan ? { method: plan.method, unit: plan.unit, newPerDay: plan.newPerDay, studyDays: plan.studyDays } : null,
    hasMemorized: todayStep?.hasMemorized ?? true,
    plannedCues,
    setupDate: habitSettings.setupDate,
    showStreak: habitSettings.showStreak,
    sleepMinutes: sleepMinutesFor(habitSettings.profile, habitSettings.sleepTime),
    profile: habitSettings.profile,
    calmEvenings: habitSettings.calmEvenings,
    calmEveningsOn: calmEveningsOn(habitSettings),
    elsewhere: habitSettings.elsewhere,
    startSince,
    // D-59, 2.9.3: one install plans the wird reminders; another active one makes the lines conditional.
    // WP-29: a browser named as the reminder device plans them too, for its banner and its web push plan.
    reminderDevice: isReminderDeviceOf({
      setting: habitSettings.reminderDevice,
      beats,
      ownKeyId: keyId,
      today,
      browser: Platform.OS === "web",
    }),
    multiDevice: isMultiDevice(beats, keyId, today),
    standby,
    ...learnedTimingInput(learned, clock),
    routineFor: habitSettings.elsewhere !== null ? undefined : routineFor,
    flexible: Platform.OS !== "web" && flexible,
    pendingMain: new Map(
      log
        .filter((row) => row.type === "wird_reminder" && row.cancelled_at === null && !row.delivered_at && row.os_id)
        .map((row) => [row.local_date, Date.parse(row.scheduled_for)]),
    ),
    // 2.3 F: today's fallback evening cue is sent only while no session has started today.
    sessionStartedToday: ownDayStarts.some((start) => clock.dateOf(new Date(start)) === today),
    // 2.5.1 month evening: the ring the Home card shows, from the same settings.
    monthGoal: (settled, date, makeUpDate) =>
      monthGoalForSettings({ days: settled, date, settings: habitSettings, language: lang, makeUpDate }),
    seasonOn: (date) => seasonOnDate(date, habitSettings.hijriOffset, ramadanPlan),
    // 3.11, D-32: the landmarks read the adjusted Hijri date; none where the device has no calendar.
    hijri: (date) => adjustedHijriDateOf(date, habitSettings.hijriOffset),
    weekStart: effectiveWeekStart(habitSettings, lang),
    backoff: backoffLevel(ignored.count),
    ignoredCount: ignored.count,
    quietAnnounced,
    delivered,
    late,
    remindLater,
    facts,
    // 3.17: a cheer rides the next wird-type reminder today; D-51: a buddy who kept today.
    cheer: links.plannerCheer
      ? {
          kind: links.plannerCheer.kind,
          buddy: links.plannerCheer.from,
          localDate: today,
          until: links.plannerCheer.until ? new Date(links.plannerCheer.until) : null,
        }
      : null,
    buddy: links.buddy,
    // Later dates have an unknown workload, so only a plan is needed; their copy stays conditional.
    reviewLeft: (date) => (date === today ? reviewLeft.left : reviewLeft.hasPlan),
    preferredTemplates,
    lineHistory: lines.history,
    templateStats: lines.stats,
    salt,
  };
  const lockText = (await readLocalSetting(db, LOCAL_KEYS.lockText, z.boolean()).catch(() => null)) === true;
  return {
    lockText,
    prefs,
    input,
    linked: links.links.length > 0,
    cheerKey: links.plannerCheer?.key ?? null,
    log,
    sessionStarts,
    ignored,
    quietAnnounced,
    stillScheduled,
    language: lang,
    surahNames,
    reviewLeft,
    startSinceToStore,
    learned,
  };
}
