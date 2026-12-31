import { awakeRoutine, type RoutineWindow } from "@/lib/engagement/routine";
/**
 * Engagement spec v4, 8.3: what the Home streak card reads beyond the habit overview. The 2.3 clock
 * (reminder anchor, prayer times, sleep time), the evening kind the reminder plan stored for today
 * (2.5.1, P-17), the Home speech picks of the last 10 days (D-10, 3.9), the once-notes and the
 * finish-strong choice this device remembers, the target day's tally and a waiting Later. Device
 * records use `device_engagement_*` keys, which never sync and leave with "Clear my engagement data".
 */
import { Platform } from "react-native";
import { z } from "zod";
import { parseAddressForm, type AddressForm } from "@/lib/engagement/address";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { parseSettingJson, readUserSetting, readUserSettings } from "@/lib/database/setting-reads";
import {
  engagementTimes,
  sleepMinutesFor,
  type EngagementClockInput,
  type EngagementTimes,
} from "@/lib/engagement/clock";
import { EVENING_KINDS, eveningKind, kindHolds, type EveningKind } from "@/lib/engagement/evening";
import type { EngagementFacts } from "@/lib/engagement/facts";
import { readEngagementLog, readPicks, storePick } from "@/lib/engagement/log";
import type { DatedUse } from "@/lib/engagement/select";
import { describe, engagementPrefsOf, type DescribeInput, type EngagementView } from "@/lib/engagement/describe";
import { describeStep, type PlanUnit, type StepAmount } from "@/lib/engagement/step";
import { withLearnedTiming } from "@/lib/engagement/timing";
import { readPracticeTiming } from "@/lib/engagement/timing-load";
import { expressionBoundaries } from "@/lib/engagement/deadline";
import { WIDGET_DEVICE_KEYS } from "@/lib/widget/settings";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { StudyStep } from "@/lib/study/resolve";
import {
  finishStrongCount,
  finishStrongOffered,
  monthGoalFact,
  monthGoalForSettings,
  type FinishStrongChoice,
} from "@/lib/engagement/month";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { lifecycleOf, linkReadFacts, type LifecycleState } from "@/lib/engagement/lifecycle";
import { seasonLinesOf, type RamadanPlan } from "@/lib/engagement/long-term";
import { parseRamadanPlan, RAMADAN_PLAN_KEY } from "@/lib/engagement/long-term-load";
import { isRestDay } from "@/lib/habit/rest-days";
import { toDayMap } from "@/lib/habit/streak";
import { lighterOn, minimumProgress, type WirdTally } from "@/lib/habit/minimum";
import { readWirdTally, type HabitOverview } from "@/lib/habit/queries";
import {
  effectiveWeekStart,
  ENGAGEMENT_ADDRESS_KEY,
  ENGAGEMENT_LISTENER_KEY,
  type HabitSettings,
  minimumFor,
} from "@/lib/habit/settings";
import { renderCopy } from "@/lib/engagement/copy";
import { homeMomentOf, missedMoments } from "@/lib/engagement/missed-moments";
import { readOwedMoments, type OwedMomentRead } from "@/lib/engagement/missed-moments-load";
import { offAppTargets } from "@/lib/habit/off-app";
import type { HabitDay } from "@/lib/habit/types";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { hijriDateOf, ramadanOn, type HijriDate } from "@/lib/notifications/ramadan";
import { LOCAL_KEYS, readReminderPrefs, remindLaterSchema } from "@/lib/notifications/settings";
import { prayerLabel } from "@/lib/notifications/templates";
import type { ReminderAnchor, ReminderPrefs } from "@/lib/notifications/types";
import { parsePrayerLocation, PRAYER_LOCATION_KEY } from "@/lib/prayer/settings";
import { createPrayerTimesLookup, type DayPrayerTimes } from "@/lib/prayer/times";
import { backupAt, laterPointAt } from "@/lib/notifications/later";
import {
  HOME_PICK_SURFACE,
  HOME_SPEECH_MEMORY_DAYS,
  formatClockTime,
  homeCardModel,
  weekdayName,
  type HomeCardModel,
  type HomeLater,
} from "@/lib/engagement/home-card";
import { loadCopyPacks } from "@/lib/engagement/copy-packs-load";
import { NO_LINKS, readLinkSurfaces, type LinkSurfaceState } from "@/lib/engagement/links-read";

/** Once-notes (home.grace.start, home.longStreak, home.month.intro, home.grow.*) and the date each first showed. */
const HOME_NOTES_SEEN_KEY = "device_engagement_home_notes";
/** D-54: the finish-strong answer for a month. */
const FINISH_STRONG_KEY = "device_engagement_finish_strong";
/** 2.8.1: the date Home's Later was last used, so it is offered once a day. */
const HOME_LATER_USED_KEY = "device_engagement_home_later";

const notesSchema = z.record(z.string(), z.string());
const finishSchema = z.object({
  month: z.string(),
  from: z.string(),
  k: z.number().int().nonnegative(),
  m: z.number().int().positive(),
  accepted: z.boolean(),
});

export type HomeCardContext = Readonly<{
  routine?: RoutineWindow | null;
  clockInput: EngagementClockInput;
  prefs: ReminderPrefs;
  /** A hidden deadline on this device also suppresses the matching Home expression. */
  showDeadline?: boolean;
  /** Today's stored evening kind. */
  storedEvening: EveningKind | null;
  /** The 7 evenings before today, oldest first. */
  pastEvenings: readonly (EveningKind | null)[];
  /** Home speech picks of the last 60 days: the keys shown before today with their dates, and today's by slot. */
  recentSpeech: readonly DatedUse[];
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
  /** 6.8: the synced Ramadan plan, for its Home line. Left out, no plan. */
  ramadanPlan?: RamadanPlan | null;
  /** 6.9, 3.17: the stored link pull: the buddy row and today's cheers. Left out, no links. */
  links?: Pick<LinkSurfaceState, "homeBuddies" | "cheers" | "links"> & Partial<Pick<LinkSurfaceState, "togetherMilestones">>;
  /** GR2-02: the recorded celebrations and the owed khatm. Left out, nothing is owed. */
  owed?: OwedMomentRead;
}>;

const KINDS: ReadonlySet<string> = new Set(EVENING_KINDS);
/**
 * GR1-03: away 7 days or more (LS-6 to LS-8, LS-10, where the welcome back shows) and the return week
 * (LS-9) ask no finish-strong question. A short lapse (LS-5) still may: the month can still be rescued.
 */
const FINISH_STRONG_HELD: ReadonlySet<LifecycleState> = new Set<LifecycleState>(["LS-6", "LS-7", "LS-8", "LS-9", "LS-10"]);

export async function loadHomeCardContext(db: AppDatabase, overview: HabitOverview): Promise<HomeCardContext> {
  const today = overview.today;
  // D-38: the cached copy packs join the pools before a line is picked.
  await loadCopyPacks(db);
  const [prefs, settingsMap, evenings, picks, links, owed] = await Promise.all([
    readReminderPrefs(db),
    readUserSettings(db, [
      PRAYER_LOCATION_KEY,
      WIDGET_DEVICE_KEYS.hideDeadline,
      HOME_NOTES_SEEN_KEY,
      FINISH_STRONG_KEY,
      LOCAL_KEYS.remindLater,
      HOME_LATER_USED_KEY,
      ENGAGEMENT_ADDRESS_KEY,
      ENGAGEMENT_LISTENER_KEY,
      RAMADAN_PLAN_KEY,
    ]).catch(() => new Map<string, string>()),
    readEngagementLog(db, { kinds: ["evening"], since: addDays(today, -7) }).catch(() => []),
    readPicks(db, HOME_PICK_SURFACE, addDays(today, -HOME_SPEECH_MEMORY_DAYS)).catch(() => []),
    readLinkSurfaces(db, {
      child: overview.settings.profile === "child",
      keptToday: overview.streak.doneToday,
      ...linkReadFacts(overview.days, today, (date) => isRestDay(overview.settings.restWeekdays, date)),
    }).catch(() => NO_LINKS),
    readOwedMoments(db),
  ]);
  const location = parsePrayerLocation(settingsMap.get(PRAYER_LOCATION_KEY));
  const notes = settingsMap.get(HOME_NOTES_SEEN_KEY) ?? null;
  const finish = settingsMap.get(FINISH_STRONG_KEY) ?? null;
  const pendingLater = parseSettingJson(settingsMap.get(LOCAL_KEYS.remindLater), remindLaterSchema);
  const laterUsedOn = settingsMap.get(HOME_LATER_USED_KEY) ?? null;
  const address = { form: parseAddressForm(settingsMap.get(ENGAGEMENT_ADDRESS_KEY)) };
  const listener = settingsMap.get(ENGAGEMENT_LISTENER_KEY) ?? null;
  const ramadanPlan = parseRamadanPlan(settingsMap.get(RAMADAN_PLAN_KEY));
  const prayers = createPrayerTimesLookup(location);
  // 3.8: the learned reminder time, V, F and the night plan's R, as the reminder plan reads them.
  const { learned, routineFor } = await readPracticeTiming(db, {
    now: new Date(),
    prefs,
    prayers,
    profile: overview.settings.profile,
    hijriOffset: overview.settings.hijriOffset,
  });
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
    routine: pendingLater?.local_date === today || overview.settings.elsewhere !== null ? null : routineFor?.(today),
    clockInput: withLearnedTiming(
      {
        clock: deviceClock,
        prayers,
        anchor: prefs.anchor,
        reviewAnchor: prefs.reviewAnchor,
        ramadanAnchor: prefs.ramadanAnchor,
        isRamadan: ramadanOn(overview.settings.hijriOffset),
        sleepMinutes: sleepMinutesFor(overview.settings.profile, overview.settings.sleepTime),
      },
      learned,
    ),
    prefs,
    showDeadline: settingsMap.get(WIDGET_DEVICE_KEYS.hideDeadline) !== "true",
    storedEvening: kinds.get(today) ?? null,
    pastEvenings: Array.from({ length: 7 }, (_, index) => kinds.get(addDays(today, index - 7)) ?? null),
    recentSpeech: picks.flatMap((pick) =>
      pick.localDate < today && pick.key !== null ? [{ key: pick.key, date: pick.localDate }] : [],
    ),
    todaySpeech,
    notesSeen: parseSettingJson(notes, notesSchema) ?? {},
    finishChoice: parseSettingJson(finish, finishSchema),
    tally,
    laterUsed: pendingLater?.local_date === today || laterUsedOn === today,
    address: address.form,
    listener: listener?.trim() ? listener.trim() : null,
    ramadanPlan,
    links,
    owed,
  };
}

/** The 2.3 times for today and yesterday under the context's clock. */
function homeTimes(
  clockInput: EngagementClockInput,
  today: LocalDate,
): { times: EngagementTimes; yesterday: EngagementTimes } {
  return { times: engagementTimes(clockInput, today), yesterday: engagementTimes(clockInput, addDays(today, -1)) };
}

/**
 * 2.5.1, P-17: today's evening kind, as the widget settles it. The kind the reminder plan stored
 * holds while its own condition does; otherwise the facts choose with the stored history.
 */
function homeEveningKind(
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

/**
 * 2.8.1: the next natural point for Home's Later, by the rule the notification action and the widget
 * chip share (lib/notifications/later.ts): the next prayer after now plus the anchor's offset, else
 * two hours from now, never in the quiet night or after R_day − 30 min, and while yesterday's make-up
 * is open no later than its cutoff − 30 min. Null when no point remains, so Later is not offered.
 */
export function homeLaterPoint(
  input: Readonly<{
    now: Date;
    times: EngagementTimes;
    prayers: DayPrayerTimes | null;
    anchor: ReminderAnchor;
    backupAt?: Date | null;
    /** Yesterday's make-up is open, so Later lands before its cutoff (STR-07). */
    makeUpOpen?: boolean;
    language: "en" | "ar";
  }>,
): HomeLater | null {
  const point = laterPointAt(input);
  if (!point) return null;
  return {
    at: point.at,
    prayer: point.prayer ? prayerLabel(point.prayer, input.language) : null,
    prayerName: point.prayer,
    time: formatClockTime(point.at, input.language),
  };
}

/**
 * 2.5.1, 2.9.1: Home's view of today, as the widget builds it. describe() runs with the stored
 * evening kind; when that kind no longer holds for the facts, it runs again with the kind the facts
 * choose, so Home words the same evening as the widget and the push.
 */
function describeHome(
  input: Omit<DescribeInput, "evening">,
  context: Pick<HomeCardContext, "storedEvening" | "pastEvenings">,
  calmEvenings: boolean,
): EngagementView {
  const first = describe({ ...input, evening: context.storedEvening });
  const kind = homeEveningKind(context, first.facts, calmEvenings);
  return kind === first.evening ? first : describe({ ...input, evening: kind });
}

/** The month ring for a date (D-36): lib/engagement/month.ts monthGoalForSettings, shared with the planner and widget. */
export const homeMonthGoal = monthGoalForSettings;

/**
 * The next instant Home's card can change without new data: a phase boundary (2.5), the eager start,
 * 07:00 and 08:00 for the bead toss, noon and 17:00 for the `am` and `pm` lines, 04:00 for "Counted for", V (R_day − 2 h
 * without V) for home.near on a milestone evening, the make-up cutoff and its stake windows, and midnight. Null when none is left before midnight.
 */
export function homeNextChange(
  input: Readonly<{
    now: Date;
    times: EngagementTimes;
    eagerStartsAt: Date;
    routine?: RoutineWindow | null;
    clock?: DayClock;
  }>,
): Date | null {
  const { now, times } = input;
  const clock = input.clock ?? deviceClock;
  const at = (minutes: number) => clock.at(times.date, minutes).getTime();
  const hour = 3_600_000;
  const candidates = [
    ...(input.routine ? [+input.routine.from, +input.routine.until] : []),
    at(4 * 60),
    at(7 * 60),
    at(8 * 60),
    at(12 * 60),
    at(17 * 60),
    times.anchorAt.getTime(),
    times.anchorAt.getTime() + 2 * hour,
    times.sleepDayAt.getTime() - 5 * hour,
    input.eagerStartsAt.getTime(),
    (times.eveningAt ?? new Date(times.sleepDayAt.getTime() - 2 * hour)).getTime(),
    ...expressionBoundaries(times),
    times.sleepDayAt.getTime(),
    times.cutoffToday.getTime() - 3 * hour,
    times.cutoffToday.getTime() - 90 * 60_000,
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
    ...(parseSettingJson(await readUserSetting(db, HOME_NOTES_SEEN_KEY), notesSchema) ?? {}),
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
  /**
   * The resolver's step, or null while it loads. GR3: the card is built without it, with lines that
   * name no amount, and fills the step in when it comes.
   */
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
  /** GR2-01: the welcome back shows on Home today, with its own amounts. */
  welcomeBack?: boolean;
  /** Home's Later is offered on this platform (2.8.1: web hides it). */
  laterAvailable?: boolean;
  hijri?: (date: LocalDate) => HijriDate | null;
  /** Overrides settings.setupDate (2.4). Facts and the month ring pass it through planStartOf. */
  setupDate?: LocalDate | null;
  /** D-16: the date of an off-app entry waiting for its undo to expire, which the menu leaves out. */
  offAppStaged?: LocalDate | null;
  /** GR3: Home still shows a moment an earlier build owed today, so the counts stay quiet. */
  momentOnScreen?: boolean;
}>;

export type HomeCard = Readonly<{
  routine?: RoutineWindow | null;
  view: EngagementView;
  model: HomeCardModel;
  times: EngagementTimes;
  /** 2.6: today's lifecycle state, which Home's long-term card reads (6.6). */
  lifecycle: LifecycleState;
}>;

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
  const setupDate = input.setupDate ?? settings.setupDate;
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
          backupAt: backupAt(prefs, today, context.clockInput.clock),
          makeUpOpen: snapshot.headline.kind === "make_up_open",
          language,
        })
      : null;
  const finishChoice = context.finishChoice;
  // D-32: the adjusted Hijri date, as the reminders and the month ring read it.
  const hijriToday = (input.hijri ?? hijriDateOf)(addDays(today, settings.hijriOffset));
  const lifecycle = lifecycleOf({
    facts: view.facts,
    days: toDayMap(days),
    hasPlan: settings.hasPlan,
    restDays: (date) => isRestDay(settings.restWeekdays, date),
  }).state;
  // 6.8 "the evening of the 20th": from V, as Home's evening lines start (R_day − 2 h without V).
  const evening = now.getTime() >= (times.eveningAt ?? new Date(times.sleepDayAt.getTime() - 2 * 3_600_000)).getTime();
  // GR2-02: a moment of the past week that no surface showed. Home leaves off-app days to the next
  // session end (2.9 DAY-DONE offApp), and shows the rest once.
  const owed = context.owed;
  const moment =
    owed && owed.read
      ? homeMomentOf(
          missedMoments({
            days,
            today,
            rules: settings.rules,
            showStreak: view.facts.showStreak,
            celebrated: owed.celebrated,
            runStart: snapshot.streak.startDay,
            weekStart: effectiveWeekStart(settings, language),
            khatm: owed.khatm,
            offApp: false,
          }),
          {
            today,
            graceHeld: view.facts.graceHeld,
            render: (key, values) => renderCopy(key, values ?? {}, { language, address: context.address }),
            weekdayOf: (date) => weekdayName(date, language),
          },
        )
      : null;
  const routine = awakeRoutine(context.routine, times);
  const model = homeCardModel({
    routine,
    view,
    snapshot,
    days,
    rules: settings.rules,
    times,
    now,
    language,
    address: context.address,
    showZayt: input.showZayt,
    showDeadline: context.showDeadline,
    zaytTalks: settings.zaytTalks,
    hafiz: settings.hafiz,
    minimumProgress: context.tally ? minimumProgress(context.tally, settings.minimum) : 1,
    tally: context.tally,
    minimum: settings.minimum,
    tomorrowMinimum: minimumFor(settings, addDays(today, 1)),
    planUnit: input.planUnit,
    planLeft: input.planLeft,
    graceNoteDismissed: input.graceNoteDismissed ?? false,
    welcomeBack: input.welcomeBack ?? false,
    month,
    // GR1-03: no finish-strong push while away 7 days or more, or in the week after a return.
    finishOffer: !FINISH_STRONG_HELD.has(lifecycle) && finishStrongOffered(month, yesterdayMonth, finishChoice),
    finishChoice,
    finishCount: finishChoice ? finishStrongCount(days, finishChoice, today) : 0,
    notesSeen: context.notesSeen,
    speech: { today: context.todaySpeech, recent: [], shown: context.recentSpeech },
    later: laterPoint,
    calmEvenings: settings.calmEvenings,
    clock: context.clockInput.clock,
    offApp: {
      targets: offAppTargets(snapshot, { hasPlan: settings.hasPlan, staged: input.offAppStaged ?? null }),
      // 2.1: a child profile has no listener free text.
      listener: settings.profile === "child" ? null : context.listener,
    },
    hijriToday,
    lifecycle,
    buddies: context.links?.homeBuddies ?? [],
    hasBuddyLink: (context.links?.links ?? []).some((link) => link.kind === "buddy"),
    cheers: (context.links?.cheers ?? []).flatMap((cheer) => (cheer.from ? [{ kind: cheer.kind, from: cheer.from }] : [])),
    togetherMilestones: context.links?.togetherMilestones ?? [],
    seasonLines: seasonLinesOf({ hijri: hijriToday, plan: context.ramadanPlan ?? null, today, evening }),
    lighterUntil: settings.lighter && lighterOn(settings.storedMinimum, settings.lighter, today) ? settings.lighter.until : null,
    stepPending: input.step === null,
    quietCounts: !!moment?.card || input.momentOnScreen === true,
  });
  return { view, model: { ...model, moment }, times, lifecycle, routine };
}

/** 2.8.1: Home's Later runs in JS on the native apps; web hides it. */
export const HOME_LATER_AVAILABLE = Platform.OS !== "web";
