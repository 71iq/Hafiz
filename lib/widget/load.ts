import { Platform } from "react-native";
import { getCachedSurahNameMap, getCachedV2PageFirstSurahMap } from "@/lib/database/quran-metadata";
import type { AppDatabase } from "@/lib/database/types";
import { getMemorizedAyahCardCount, getNextEligibleReviewDate } from "@/lib/fsrs/queries";
import { SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { REVIEW_LEARN_AHEAD_MS } from "@/lib/fsrs/review-transition";
import { sleepMinutesFor } from "@/lib/engagement/clock";
import { EVENING_KINDS, type EveningKind } from "@/lib/engagement/evening";
import { monthGoalForSettings } from "@/lib/engagement/month";
import { readEngagementLog, readPicks } from "@/lib/engagement/log";
import type { DatedUse } from "@/lib/engagement/select";
import { withLearnedTiming } from "@/lib/engagement/timing";
import { readPracticeTiming } from "@/lib/engagement/timing-load";
import { addDays, deviceTimeZone, type LocalDate } from "@/lib/habit/dates";
import { readHabitDays, readWirdTally } from "@/lib/habit/queries";
import { calmEveningsOn, habitDayRulesOf, readHabitSettings } from "@/lib/habit/settings";
import { newPageOrder } from "@/lib/hifz/memorize";
import { loadTodayWird, reviewLeftToday, type TodayWird } from "@/lib/hifz/pages";
import { renderCopy } from "@/lib/engagement/copy";
import { countDueRemediation, nextRemediationAt } from "@/lib/hifz/remediation";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { ramadanOn } from "@/lib/notifications/ramadan";
import { LOCAL_KEYS, readLocalSetting, readReminderPrefs, remindLaterSchema } from "@/lib/notifications/settings";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import type { ThemeMode, ThemePalette } from "@/lib/settings/context";
import { WIDGET_PICK_SURFACE, widgetPickId, type WidgetLater, type WidgetPlanFacts } from "@/lib/widget/copy";
import type { PageWidgetFacts } from "@/lib/widget/page";
import { widgetAppearance } from "@/lib/widget/palette";
import { readWidgetShowDeadline, readWidgetShowNumbers } from "@/lib/widget/settings";
import { countAyahReviewsDue } from "@/lib/study/daily-queue";
import type { WidgetBuildInput } from "@/lib/widget/timeline";
import { loadCopyPacks } from "@/lib/engagement/copy-packs-load";
import { readDuePages, type DuePage } from "@/lib/engagement/due-page";
import { describeTodayStep, NO_TALLY } from "@/lib/engagement/today-step";
import type { StudyStep } from "@/lib/study/resolve";
import { knownStudyStep } from "@/lib/widget/study-step";

export type { WidgetBuildInput } from "@/lib/widget/timeline";

export type WidgetLoadOptions = Readonly<{
  now: Date;
  language: "en" | "ar";
  themeMode: ThemeMode;
  effectiveTheme: ThemePalette;
  clock?: DayClock;
  /**
   * GR3 review: the resolver's step, worded here with today's own tally and wird; null names the
   * minimum. Left out, it is the step last read today (lib/widget/study-step.ts), so the publish
   * never waits for the resolver.
   */
  studyStep?: StudyStep | null;
}>;

function earliest(dates: readonly (Date | null)[]): Date | null {
  let first: Date | null = null;
  for (const date of dates) if (date && (!first || date.getTime() < first.getTime())) first = date;
  return first;
}

/** Spec 4.4: today's plan facts, matching Home's wirdLeft rule (GOAL-04) and useTodayWird's refresh times. */
async function planFacts(
  db: AppDatabase,
  input: Readonly<{
    now: Date;
    clock: DayClock;
    wird: TodayWird | null;
    remediationDue: number;
    nextRemediation: Date | null;
  }>,
): Promise<WidgetPlanFacts> {
  const { now, clock, wird, remediationDue, nextRemediation } = input;
  const date = clock.dateOf(now);
  const midnight = clock.at(addDays(date, 1), 0).getTime();
  const today = (at: Date | null) => (at && at.getTime() < midnight ? at : null);
  if (!wird) return { date, plan: "none", reviewLeft: false, pagesLeft: 0, minutesLeft: 0, moreDueAt: null };
  if (wird.plan.unit === "ayah") {
    const [ayahReviewsDue, nextEligible] = await Promise.all([
      countAyahReviewsDue(db),
      // The widget follows plan work: for an ayah plan that is Retention's reviews (SPEC 3.5).
      getNextEligibleReviewDate(db, [SMART_DECK_IDS.retention]),
    ]);
    const nextReview = nextEligible ? new Date(nextEligible) : null;
    const later = nextReview && nextReview.getTime() > now.getTime() ? nextReview : null;
    return {
      date,
      plan: "ayah",
      reviewLeft: reviewLeftToday(wird, { remediationDue, ayahReviewsDue }),
      pagesLeft: 0,
      minutesLeft: 0,
      moreDueAt: today(earliest([nextRemediation, later])),
    };
  }
  const pagesLeft = wird.todo.length;
  const nextStep = wird.nextStepAt ? new Date(wird.nextStepAt.getTime() - REVIEW_LEARN_AHEAD_MS) : null;
  return {
    date,
    plan: "pages",
    reviewLeft: reviewLeftToday(wird, { remediationDue, ayahReviewsDue: 0 }),
    pagesLeft,
    minutesLeft: pagesLeft > 0 ? Math.max(1, Math.round(wird.remainingMinutes)) : 0,
    moreDueAt: today(earliest([nextStep, nextRemediation])),
  };
}

const EVENING_KIND_SET: ReadonlySet<string> = new Set(EVENING_KINDS);

/**
 * 2.5.1: the evening kinds the reminder plans stored for the last 7 days and today (engagement_log
 * `evening` rows), so the widget words the same kind. A failed read leaves the widget to choose.
 */
async function readEveningKinds(db: AppDatabase, today: LocalDate): Promise<Map<LocalDate, EveningKind>> {
  try {
    const rows = await readEngagementLog(db, { kinds: ["evening"], since: addDays(today, -7) });
    const kinds = new Map<LocalDate, EveningKind>();
    for (const row of rows) {
      if (row.key !== null && EVENING_KIND_SET.has(row.key) && row.localDate <= today) {
        kinds.set(row.localDate, row.key as EveningKind);
      }
    }
    return kinds;
  } catch (error) {
    console.warn("[Widget] Could not read the evening kinds:", error);
    return new Map();
  }
}

/** 3.9: days of earlier widget lines read for the 10-day rule, month-2 variety and recency. */
const WIDGET_LINE_MEMORY_DAYS = 60;

/**
 * D-10, 3.9: the widget lines published for today and later, by date and family, and those of the
 * 60 days before today, for the 10-day rule and month-2 variety.
 */
async function readWidgetPicks(
  db: AppDatabase,
  today: LocalDate,
): Promise<{ picks: Map<string, string>; shown: DatedUse[] }> {
  try {
    const rows = await readPicks(db, WIDGET_PICK_SURFACE, addDays(today, -WIDGET_LINE_MEMORY_DAYS));
    const picks = new Map<string, string>();
    const shown: DatedUse[] = [];
    for (const row of rows) {
      if (row.slot === null || row.key === null) continue;
      if (row.localDate >= today) picks.set(widgetPickId(row.localDate, row.slot), row.key);
      else shown.push({ key: row.key, date: row.localDate });
    }
    return { picks, shown };
  } catch (error) {
    console.warn("[Widget] Could not read the stored lines:", error);
    return { picks: new Map(), shown: [] };
  }
}

/** Reminders scheduled after now that have not fired or been cancelled, for the 10-minute clearance. */
async function readPlannedNotifications(db: AppDatabase, now: Date): Promise<number[]> {
  try {
    const rows = await db.getAllAsync<{ scheduled_for: string }>(
      `SELECT scheduled_for FROM notification_log
       WHERE cancelled_at IS NULL AND delivered_at IS NULL AND scheduled_for > ?`,
      [now.toISOString()],
    );
    return rows.map((row) => Date.parse(row.scheduled_for)).filter(Number.isFinite);
  } catch (error) {
    console.warn("[Widget] Could not read the planned reminders:", error);
    return [];
  }
}

/**
 * Engagement 4.10: the surah each page of the content widget starts with, named as the reminders
 * name a surah ("Surah al-Mulk"), and today's first due page or a beginner's first lines. A failed
 * read leaves the widget on "Your review is ready", which needs no page.
 */
async function readPageFacts(
  db: AppDatabase,
  wird: TodayWird | null,
  language: "en" | "ar",
  { now, today }: { now: Date; today: LocalDate },
): Promise<PageWidgetFacts | null> {
  if (!wird || wird.plan.unit === "ayah") return null;
  try {
    const pageSurahCache = new Map<number, Promise<string | null>>();
    const formatSurahRow = (row: { name_arabic: string; name_english: string }): string | null => {
      const name = language === "ar" ? row.name_arabic.replace(/^سورة\s+/, "") : row.name_english;
      return renderCopy("notifSurahName", { name }, { language }) ?? null;
    };
    const surahOf = (page: number): Promise<string | null> => {
      const cached = pageSurahCache.get(page);
      if (cached) return cached;
      // O(1) hit when immutable bundled Quran metadata is already cached on this db.
      const pageFirstSurah = getCachedV2PageFirstSurahMap(db);
      const surahNames = getCachedSurahNameMap(db);
      if (pageFirstSurah && surahNames) {
        const surahNum = pageFirstSurah.get(page);
        const row = surahNum !== undefined ? surahNames.get(surahNum) : undefined;
        const resolved = Promise.resolve(row ? formatSurahRow(row) : null);
        pageSurahCache.set(page, resolved);
        return resolved;
      }
      // The page's first ayah: the surah its top line belongs to.
      const pending = db
        .getFirstAsync<{ name_arabic: string; name_english: string }>(
          `SELECT s.name_arabic, s.name_english FROM quran_text AS q JOIN surahs AS s ON s.number = q.surah
           WHERE q.v2_page = ? ORDER BY q.surah, q.ayah LIMIT 1`,
          [page],
        )
        .then((row) => (row ? formatSurahRow(row) : null));
      pageSurahCache.set(page, pending);
      return pending;
    };
    const firstPage = wird.todo[0]?.page;
    // A beginner: new memorization planned and no page memorized or declared yet (DAY-START).
    const startPage =
      wird.plan.method !== "review_only" && wird.plan.newPerDay > 0 && wird.cards.length === 0
        ? newPageOrder(wird.plan)[0]
        : undefined;
    // GR1-05 (the LR-5 fallback): the later dates of the timeline name their own first due page.
    // Reuse wird's already-loaded page cards when present instead of re-reading study_cards & study_log.
    const hasPreloadedCards =
      wird.cards.length > 0 && Boolean(wird.cards[0]?.row) && Boolean(wird.cards[0]?.history);
    const laterDates = Array.from({ length: WIDGET_PAGE_LATER_DAYS }, (_, index) => addDays(today, index + 1));
    const [firstSurah, startSurah, due] = await Promise.all([
      firstPage === undefined ? Promise.resolve(null) : surahOf(firstPage),
      startPage === undefined ? Promise.resolve(null) : surahOf(startPage),
      readDuePages(db, laterDates, {
        now,
        today,
        preloaded: hasPreloadedCards
          ? {
              plan: wird.plan,
              cards: wird.cards,
              minutes: { newPage: wird.minutesPerNewPage, reviewPage: wird.minutesPerReviewPage },
            }
          : undefined,
      }).catch((error: unknown) => {
        console.warn("[Widget] Could not read the later pages:", error);
        return new Map<LocalDate, DuePage>();
      }),
    ]);
    const laterEntries = await Promise.all(
      [...due.entries()].map(async ([date, item]) => [date, item, await surahOf(item.page)] as const),
    );
    const later = new Map<LocalDate, { page: number; surah: string; pages: number }>();
    for (const [date, item, surah] of laterEntries) {
      if (surah) later.set(date, { page: item.page, surah, pages: item.pages });
    }
    return {
      first: firstPage !== undefined && firstSurah ? { page: firstPage, surah: firstSurah } : null,
      start: startSurah ? { surah: startSurah, newLines: wird.newLines } : null,
      later,
    };
  } catch (error) {
    console.warn("[Widget] Could not read today's page:", error);
    return null;
  }
}

/** The timeline spans 7 days and 2 hours, so it can reach 8 dates after today. */
const WIDGET_PAGE_LATER_DAYS = 8;

async function readLater(db: AppDatabase): Promise<WidgetLater | null> {
  try {
    const pending = await readLocalSetting(db, LOCAL_KEYS.remindLater, remindLaterSchema);
    return pending ? { at: new Date(pending.at), localDate: pending.local_date } : null;
  } catch {
    return null;
  }
}

/**
 * Spec 6.3: everything the widget timeline needs, read from the local database. loadTodayWird fixes
 * today's page list the first time it runs each day, the same write Home makes on its first load.
 * Nothing else is written; the projection settles the habit virtually.
 */
export async function loadWidgetInput(db: AppDatabase, options: WidgetLoadOptions): Promise<WidgetBuildInput> {
  const { now, language } = options;
  const clock = options.clock ?? deviceClock;
  const today = clock.dateOf(now);
  // D-38: the cached copy packs join the pools before a line is picked.
  await loadCopyPacks(db);
  const [days, habitSettings, location, prefs, showNumbers, showDeadline, wird, remediationDue, nextRemediation, keptStep] =
    await Promise.all([
      readHabitDays(db),
      readHabitSettings(db),
      readPrayerLocation(db),
      readReminderPrefs(db),
      readWidgetShowNumbers(db),
      readWidgetShowDeadline(db),
      loadTodayWird(db, now),
      countDueRemediation(db, now),
      nextRemediationAt(db, now),
      options.studyStep !== undefined ? options.studyStep : knownStudyStep(db, today),
    ]);
  const [kinds, { picks, shown }, notificationTimes, later] = await Promise.all([
    readEveningKinds(db, today),
    readWidgetPicks(db, today),
    readPlannedNotifications(db, now),
    readLater(db),
  ]);
  const prayers = createPrayerTimesLookup(location);
  const studyStep = keptStep ?? null;
  const [facts, tally, { learned, routineFor }, page, memorizedCards] = await Promise.all([
    planFacts(db, { now, clock, wird, remediationDue, nextRemediation }),
    // Today's own progress toward the minimum, so the line says what is left (8.7 w.left).
    readWirdTally(db, { day: today, makeUp: false, settings: habitSettings }).catch((error: unknown) => {
      console.warn("[Widget] Could not read today's progress:", error);
      return null;
    }),
    // 3.8: the learned reminder time, V, F and the night plan's R, as the reminder plan reads them.
    readPracticeTiming(db, {
      now,
      clock,
      prefs,
      prayers,
      profile: habitSettings.profile,
      hijriOffset: habitSettings.hijriOffset,
    }),
    readPageFacts(db, wird, language, { now, today }),
    // Only with a step to word: whether review exists for later dates (forecastStep).
    studyStep ? getMemorizedAyahCardCount(db).catch(() => 0) : 0,
  ]);
  // GR3: the step Home and the reminders name, so a memorize day says its new lines here too. The
  // widget's {{step}} is always today's, never yesterday's make-up (its make-up lines name no step),
  // so it is worded from today's own tally, not Home's make-up tally (GR3 review).
  const todayStep = studyStep
    ? describeTodayStep({ study: studyStep, minimum: habitSettings.minimum, tally: tally ?? NO_TALLY, wird, memorizedCards })
    : null;
  const plan: WidgetPlanFacts = { ...facts, tally };
  const pastEvenings = new Map([...kinds].filter(([date]) => date < today));
  return {
    now,
    // The same 2.3 clock the reminder plan reads (lib/notifications/schedule.ts).
    clockInput: withLearnedTiming(
      {
        clock,
        prayers,
        anchor: prefs.anchor,
        reviewAnchor: prefs.reviewAnchor,
        ramadanAnchor: prefs.ramadanAnchor,
        isRamadan: ramadanOn(habitSettings.hijriOffset),
        sleepMinutes: sleepMinutesFor(habitSettings.profile, habitSettings.sleepTime),
      },
      learned,
    ),
    routineFor,
    timeZone: deviceTimeZone(now),
    habit: { days, ...habitDayRulesOf(habitSettings) },
    plan,
    language,
    appearance: widgetAppearance(options.themeMode, options.effectiveTheme),
    showZayt: habitSettings.showZayt,
    zaytTalks: habitSettings.zaytTalks,
    setupDate: habitSettings.setupDate,
    showNumbers,
    showDeadline,
    elsewhere: habitSettings.elsewhere !== null,
    minimum: habitSettings.storedMinimum,
    lighter: habitSettings.lighter,
    stepSource: {
      todayStep: todayStep?.step ?? null,
      plan: wird
        ? { method: wird.plan.method, unit: wird.plan.unit, newPerDay: wird.plan.newPerDay, studyDays: wird.plan.studyDays }
        : null,
      hasMemorized: todayStep?.hasMemorized ?? true,
    },
    showStreak: habitSettings.showStreak,
    calmEvenings: habitSettings.calmEvenings,
    calmEveningsOn: calmEveningsOn(habitSettings),
    profile: habitSettings.profile,
    storedEvening: kinds.get(today) ?? null,
    // 2.5.1: the month ring the planner and Home read, so the widget words the same month evening.
    monthGoal: (settled, date, makeUpDate) =>
      monthGoalForSettings({ days: settled, date, settings: habitSettings, language, makeUpDate }),
    pastEvenings,
    kahf: prefs.types.friday_kahf,
    later,
    // 2.8.1: web and iOS have no widget; the chip needs reminders and the Later type on.
    laterChip: Platform.OS === "android" && prefs.enabled && prefs.types.remind_later,
    notificationTimes,
    picks,
    shown,
    page,
  };
}
