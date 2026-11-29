/**
 * Engagement spec v4, 8.3: what the Home streak card reads beyond the habit overview. The 2.3 clock
 * (reminder anchor, prayer times, sleep time), the evening kind the reminder plan stored for today
 * (2.5.1, P-17), the Home speech picks of the last 10 days (D-10, 3.9), the once-notes and the
 * finish-strong choice this device remembers, the target day's tally and a waiting Later. Device
 * records use `device_engagement_*` keys, which never sync and leave with "Clear my engagement data".
 */
import { Platform } from "react-native";
import { z } from "zod";
import { readAddressForm, type AddressForm } from "@/lib/engagement/address";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import {
  engagementTimes,
  sleepMinutesFor,
  type EngagementClockInput,
  type EngagementTimes,
} from "@/lib/engagement/clock";
import { EVENING_KINDS, eveningKind, kindHolds, type EveningKind } from "@/lib/engagement/evening";
import type { EngagementFacts } from "@/lib/engagement/facts";
import { readEngagementLog, readPicks, storePick } from "@/lib/engagement/log";
import { describe, engagementPrefsOf, type DescribeInput, type EngagementView } from "@/lib/engagement/describe";
import { describeStep, type PlanUnit, type StepAmount } from "@/lib/engagement/step";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { StudyStep } from "@/lib/study/resolve";
import {
  finishStrongCount,
  finishStrongOffered,
  monthGoalFact,
  monthGoalOf,
  type FinishStrongChoice,
  type MonthGoal,
} from "@/lib/engagement/month";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { minimumProgress, type WirdTally } from "@/lib/habit/minimum";
import { readWirdTally, type HabitOverview } from "@/lib/habit/queries";
import { isRestDay } from "@/lib/habit/rest-days";
import { effectiveMonthCalendar, ENGAGEMENT_LISTENER_KEY, type HabitSettings } from "@/lib/habit/settings";
import { offAppTargets } from "@/lib/habit/off-app";
import type { HabitDay } from "@/lib/habit/types";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { hijriDateOf, isRamadan, type HijriDate } from "@/lib/notifications/ramadan";
import { LOCAL_KEYS, readLocalSetting, readReminderPrefs, remindLaterSchema } from "@/lib/notifications/settings";
import { prayerLabel } from "@/lib/notifications/templates";
import type { ReminderAnchor, ReminderPrefs } from "@/lib/notifications/types";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup, PRAYERS, type DayPrayerTimes } from "@/lib/prayer/times";
import {
  HOME_PICK_SURFACE,
  HOME_SPEECH_MEMORY_DAYS,
  formatClockTime,
  homeCardModel,
  type HomeCardModel,
  type HomeLater,
} from "@/lib/engagement/home-card";

/** Once-notes (home.grace.start, home.longStreak, home.month.intro, home.grow.*) and the date each first showed. */
export const HOME_NOTES_SEEN_KEY = "device_engagement_home_notes";
/** D-54: the finish-strong answer for a month. */
export const FINISH_STRONG_KEY = "device_engagement_finish_strong";
/** 2.8.1: the date Home's Later was last used, so it is offered once a day. */
export const HOME_LATER_USED_KEY = "device_engagement_home_later";

const notesSchema = z.record(z.string(), z.string());
const finishSchema = z.object({
  month: z.string(),
  from: z.string(),
  k: z.number().int().nonnegative(),
  m: z.number().int().positive(),
  accepted: z.boolean(),
});

async function readSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

function parseJson<T>(value: string | null, schema: z.ZodType<T>): T | null {
  if (value === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type HomeCardContext = Readonly<{
  clockInput: EngagementClockInput;
  prefs: ReminderPrefs;
  /** Today's stored evening kind. */
  storedEvening: EveningKind | null;
  /** The 7 evenings before today, oldest first. */
  pastEvenings: readonly (EveningKind | null)[];
  /** Home speech picks of the last 10 days: the keys shown before today, and today's by slot. */
  recentSpeech: readonly string[];
  todaySpeech: Readonly<Record<string, string>>;
  notesSeen: Readonly<Record<string, LocalDate>>;
  finishChoice: FinishStrongChoice | null;
  /** The target day's merged tally, or null once the minimum is met. */
  tally: WirdTally | null;
  /** A Later already waits for today, or Home's Later was used today. */
  laterUsed: boolean;
  address: AddressForm;
  /** "Someone I recite to" (6.9), or null. */
  listener: string | null;
}>;

const KINDS: ReadonlySet<string> = new Set(EVENING_KINDS);

export async function loadHomeCardContext(db: AppDatabase, overview: HabitOverview): Promise<HomeCardContext> {
  const today = overview.today;
  const [prefs, location, evenings, picks, notes, finish, pendingLater, laterUsedOn, address, listener] = await Promise.all([
    readReminderPrefs(db),
    readPrayerLocation(db),
    readEngagementLog(db, { kinds: ["evening"], since: addDays(today, -7) }).catch(() => []),
    readPicks(db, HOME_PICK_SURFACE, addDays(today, -HOME_SPEECH_MEMORY_DAYS)).catch(() => []),
    readSetting(db, HOME_NOTES_SEEN_KEY),
    readSetting(db, FINISH_STRONG_KEY),
    readLocalSetting(db, LOCAL_KEYS.remindLater, remindLaterSchema).catch(() => null),
    readSetting(db, HOME_LATER_USED_KEY),
    readAddressForm(db).catch(() => ({ form: "m" as const })),
    readSetting(db, ENGAGEMENT_LISTENER_KEY).catch(() => null),
  ]);
  const makeUp = overview.streak.makeUpPending;
  const tally =
    !makeUp && overview.streak.doneToday
      ? null
      : await readWirdTally(db, {
          day: makeUp ? addDays(today, -1) : today,
          makeUp,
          settings: overview.settings,
        }).catch(() => null);
  const kinds = new Map<LocalDate, EveningKind>();
  for (const row of evenings) {
    if (row.key !== null && KINDS.has(row.key)) kinds.set(row.localDate, row.key as EveningKind);
  }
  const todaySpeech: Record<string, string> = {};
  for (const pick of picks) if (pick.localDate === today && pick.slot && pick.key) todaySpeech[pick.slot] = pick.key;
  return {
    clockInput: {
      clock: deviceClock,
      prayers: createPrayerTimesLookup(location),
      anchor: prefs.anchor,
      reviewAnchor: prefs.reviewAnchor,
      ramadanAnchor: prefs.ramadanAnchor,
      isRamadan,
      sleepMinutes: sleepMinutesFor(overview.settings.profile, overview.settings.sleepTime),
    },
    prefs,
    storedEvening: kinds.get(today) ?? null,
    pastEvenings: Array.from({ length: 7 }, (_, index) => kinds.get(addDays(today, index - 7)) ?? null),
    recentSpeech: picks.filter((pick) => pick.localDate < today && pick.key !== null).map((pick) => pick.key!),
    todaySpeech,
    notesSeen: parseJson(notes, notesSchema) ?? {},
    finishChoice: parseJson(finish, finishSchema),
    tally,
    laterUsed: pendingLater?.local_date === today || laterUsedOn === today,
    address: address.form,
    listener: listener?.trim() ? listener.trim() : null,
  };
}

/** The 2.3 times for today and yesterday under the context's clock. */
export function homeTimes(
  clockInput: EngagementClockInput,
  today: LocalDate,
): { times: EngagementTimes; yesterday: EngagementTimes } {
  return { times: engagementTimes(clockInput, today), yesterday: engagementTimes(clockInput, addDays(today, -1)) };
}

/**
 * 2.5.1, P-17: today's evening kind, as the widget settles it. The kind the reminder plan stored
 * holds while its own condition does; otherwise the facts choose with the stored history.
 */
export function homeEveningKind(
  context: Pick<HomeCardContext, "storedEvening" | "pastEvenings">,
  facts: EngagementFacts,
  calmEvenings: boolean,
): EveningKind | null {
  if (!facts.dayOpen) return null;
  const eveningFacts = { ...facts, calmEvenings };
  const stored = context.storedEvening;
  if (stored && kindHolds(stored, eveningFacts)) return stored;
  return eveningKind(eveningFacts, context.pastEvenings);
}

const TWO_HOURS = 2 * 3_600_000;
const LATER_BEFORE_SLEEP_MS = 30 * 60_000;

/**
 * 2.8.1: the next natural point for Home's Later: the next prayer after now plus the anchor's
 * offset, else two hours from now, never after R_day − 30 min. Null when no point remains, so Later
 * is not offered. The backup sitting (D-14) has no setting yet, so it is not a candidate.
 */
export function homeLaterPoint(
  input: Readonly<{
    now: Date;
    times: EngagementTimes;
    prayers: DayPrayerTimes | null;
    anchor: ReminderAnchor;
    language: "en" | "ar";
  }>,
): HomeLater | null {
  const { now, times, prayers, anchor, language } = input;
  const latest = times.sleepDayAt.getTime() - LATER_BEFORE_SLEEP_MS;
  const offset = anchor.kind === "prayer" ? anchor.offsetMinutes * 60_000 : 0;
  if (prayers) {
    for (const prayer of PRAYERS) {
      const at = prayers[prayer].getTime() + offset;
      if (at <= now.getTime()) continue;
      if (at > latest) break;
      return { at: new Date(at), prayer: prayerLabel(prayer, language), time: formatClockTime(new Date(at), language) };
    }
  }
  const at = now.getTime() + TWO_HOURS;
  if (at > latest) return null;
  return { at: new Date(at), prayer: null, time: formatClockTime(new Date(at), language) };
}

/**
 * 2.5.1, 2.9.1: Home's view of today, as the widget builds it. describe() runs with the stored
 * evening kind; when that kind no longer holds for the facts, it runs again with the kind the facts
 * choose, so Home words the same evening as the widget and the push.
 */
export function describeHome(
  input: Omit<DescribeInput, "evening">,
  context: Pick<HomeCardContext, "storedEvening" | "pastEvenings">,
  calmEvenings: boolean,
): EngagementView {
  const first = describe({ ...input, evening: context.storedEvening });
  const kind = homeEveningKind(context, first.facts, calmEvenings);
  return kind === first.evening ? first : describe({ ...input, evening: kind });
}

/** The month ring for a date (D-36), with the D-32 Hijri adjustment and the days the month sets aside. */
export function homeMonthGoal(
  input: Readonly<{
    days: readonly HabitDay[];
    date: LocalDate;
    settings: Pick<HabitSettings, "monthGoal" | "monthCalendar" | "hijriOffset" | "restWeekdays" | "pause">;
    language: "en" | "ar";
    hijri?: (date: LocalDate) => HijriDate | null;
    /** 2.4's setup date; without one the plan starts on the first habit day, as facts.ts falls back. */
    setupDate?: LocalDate | null;
    /** Yesterday while its make-up is open. */
    makeUpDate?: LocalDate | null;
  }>,
): MonthGoal | null {
  const { settings } = input;
  const firstDay = input.days.reduce<LocalDate | null>(
    (first, day) => (first === null || day.localDate < first ? day.localDate : first),
    null,
  );
  const hijriOf = input.hijri ?? hijriDateOf;
  const hijri = (date: LocalDate) => hijriOf(addDays(date, settings.hijriOffset));
  const pause = settings.pause;
  return monthGoalOf({
    days: input.days,
    today: input.date,
    percent: settings.monthGoal,
    calendar: effectiveMonthCalendar(settings, input.language, hijri(input.date) !== null),
    hijri,
    setAside: (date) =>
      isRestDay(settings.restWeekdays, date) || (pause !== null && date >= pause.start && date <= pause.end),
    start: input.setupDate ?? firstDay ?? input.date,
    makeUpDate: input.makeUpDate ?? null,
  });
}

/**
 * The next instant Home's card can change without new data: a phase boundary (2.5), the eager start,
 * noon and 17:00 for the `am` and `pm` lines, 04:00 for "Counted for", V (R_day − 2 h
 * without V) for home.near on a milestone evening, the make-up cutoff and its stake windows, and midnight. Null when none is left before midnight.
 */
export function homeNextChange(
  input: Readonly<{ now: Date; times: EngagementTimes; eagerStartsAt: Date; clock?: DayClock }>,
): Date | null {
  const { now, times } = input;
  const clock = input.clock ?? deviceClock;
  const at = (minutes: number) => clock.at(times.date, minutes).getTime();
  const hour = 3_600_000;
  const candidates = [
    at(4 * 60),
    at(12 * 60),
    at(17 * 60),
    times.anchorAt.getTime(),
    times.anchorAt.getTime() + 2 * hour,
    times.sleepDayAt.getTime() - 5 * hour,
    input.eagerStartsAt.getTime(),
    (times.eveningAt ?? new Date(times.sleepDayAt.getTime() - 2 * hour)).getTime(),
    times.sleepDayAt.getTime() - hour,
    times.sleepDayAt.getTime(),
    times.cutoffToday.getTime() - 3 * hour,
    times.cutoffToday.getTime() - 90 * 60_000,
    times.cutoffToday.getTime() - hour,
    times.cutoffToday.getTime(),
    times.wokeAt.getTime(),
    times.endsAt.getTime(),
  ];
  let next: number | null = null;
  for (const candidate of candidates) {
    if (candidate > now.getTime() && (next === null || candidate < next)) next = candidate;
  }
  return next === null ? null : new Date(next);
}

/** D-10: keep the speech key shown for this date and slot. */
export async function rememberHomeSpeech(
  db: DatabaseExecutor,
  input: Readonly<{ date: LocalDate; slot: string; key: string }>,
): Promise<void> {
  await storePick(db, { surface: HOME_PICK_SURFACE, date: input.date, slot: input.slot, key: input.key });
}

/** Remember the once-notes that showed for the first time today; returns the merged record. */
export async function rememberHomeNotes(
  db: DatabaseExecutor,
  ids: readonly string[],
  today: LocalDate,
): Promise<Record<string, LocalDate>> {
  const next: Record<string, LocalDate> = {
    ...(parseJson(await readSetting(db, HOME_NOTES_SEEN_KEY), notesSchema) ?? {}),
  };
  for (const id of ids) next[id] ??= today;
  await putUserSetting(db, HOME_NOTES_SEEN_KEY, JSON.stringify(next));
  return next;
}

export async function saveFinishStrong(db: DatabaseExecutor, choice: FinishStrongChoice): Promise<void> {
  await putUserSetting(db, FINISH_STRONG_KEY, JSON.stringify(choice));
}

export async function markHomeLaterUsed(db: DatabaseExecutor, today: LocalDate): Promise<void> {
  await putUserSetting(db, HOME_LATER_USED_KEY, today);
}

const NO_TALLY: WirdTally = { pageUnits: 0, countedMs: 0, memorizeStep: false };

export type HomeCardBuild = Readonly<{
  snapshot: HabitSnapshot;
  days: readonly HabitDay[];
  settings: HabitSettings;
  context: HomeCardContext;
  now: Date;
  language: "en" | "ar";
  /** The resolver's step, or null while it loads. */
  step: StudyStep | null;
  planUnit: PlanUnit;
  /** Today's plan still has work after the minimum (DAY-KEPT), unknown counting as left. */
  wirdLeft: boolean;
  /** That work in pages, for home.kept, or null when it is not counted in pages. */
  planLeft: StepAmount | null;
  newLinesLeft: number;
  hasMemorized: boolean;
  showZayt: boolean;
  /** The user closed today's grace note. */
  graceNoteDismissed?: boolean;
  /** Home's Later is offered on this platform (2.8.1: web hides it). */
  laterAvailable?: boolean;
  hijri?: (date: LocalDate) => HijriDate | null;
  /** 2.4's setup date for firstWeekDay; the app stores none, so facts fall back to the first wird day. */
  setupDate?: LocalDate | null;
  /** D-16: the date of an off-app entry waiting for its undo to expire, which the menu leaves out. */
  offAppStaged?: LocalDate | null;
}>;

export type HomeCard = Readonly<{ view: EngagementView; model: HomeCardModel; times: EngagementTimes }>;

/**
 * Everything the Home streak card shows at `now`, from the overview, the resolver's step and the
 * device context. Pure, so the lifecycle suite renders the card the app renders (2.9.1).
 */
export function buildHomeCard(input: HomeCardBuild): HomeCard {
  const { snapshot, days, settings, context, now, language } = input;
  const today = snapshot.today;
  const { times, yesterday } = homeTimes(context.clockInput, today);
  const tally = context.tally ?? NO_TALLY;
  const step = describeStep({
    study: { step: input.step ?? { kind: "home", reason: "failed" } },
    minimum: settings.minimum,
    tally,
    planUnit: input.planUnit,
    newLines: input.newLinesLeft,
  });
  const setupDate = input.setupDate ?? null;
  const month = homeMonthGoal({
    days,
    date: today,
    settings,
    language,
    hijri: input.hijri,
    setupDate,
    makeUpDate: snapshot.streak.makeUpPending ? addDays(today, -1) : null,
  });
  const view = describeHome(
    {
      snapshot,
      days,
      rules: settings.rules,
      minimum: settings.minimum,
      setupDate,
      step,
      times,
      yesterdayTimes: yesterday,
      prefs: engagementPrefsOf(settings, language),
      now,
      planLeft: input.wirdLeft ? 1 : 0,
      hasPlan: settings.hasPlan,
      rest: settings.restWeekdays,
      hasMemorized: input.hasMemorized,
      monthGoal: monthGoalFact(month),
    },
    context,
    settings.calmEvenings,
  );
  const yesterdayMonth = month
    ? homeMonthGoal({ days, date: addDays(today, -1), settings, language, hijri: input.hijri, setupDate })
    : null;
  const prefs = context.prefs;
  const laterPoint =
    input.laterAvailable !== false &&
    view.dayState === "DAY-OPEN" &&
    prefs.enabled &&
    prefs.types.remind_later &&
    !context.laterUsed
      ? homeLaterPoint({
          now,
          times,
          prayers: context.clockInput.prayers(today),
          anchor: prefs.anchor,
          language,
        })
      : null;
  const finishChoice = context.finishChoice;
  const model = homeCardModel({
    view,
    snapshot,
    days,
    rules: settings.rules,
    times,
    now,
    language,
    address: context.address,
    showZayt: input.showZayt,
    hafiz: false,
    minimumProgress: context.tally ? minimumProgress(context.tally, settings.minimum) : 1,
    tally: context.tally,
    minimum: settings.minimum,
    planUnit: input.planUnit,
    planLeft: input.planLeft,
    graceNoteDismissed: input.graceNoteDismissed ?? false,
    month,
    finishOffer: finishStrongOffered(month, yesterdayMonth, finishChoice),
    finishChoice,
    finishCount: finishChoice ? finishStrongCount(days, finishChoice, today) : 0,
    notesSeen: context.notesSeen,
    speech: { today: context.todaySpeech, recent: context.recentSpeech },
    later: laterPoint,
    calmEvenings: settings.calmEvenings,
    clock: context.clockInput.clock,
    offApp: {
      targets: offAppTargets(snapshot, { hasPlan: settings.hasPlan, staged: input.offAppStaged ?? null }),
      // 2.1: a child profile has no listener free text.
      listener: settings.profile === "child" ? null : context.listener,
    },
  });
  return { view, model, times };
}

/** 2.8.1: Home's Later runs in JS on the native apps; web hides it. */
export const HOME_LATER_AVAILABLE = Platform.OS !== "web";
