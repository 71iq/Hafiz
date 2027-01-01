import { inRoutine, routinePose, type RoutineWindow } from "@/lib/engagement/routine";
/**
 * Engagement spec v4, 8.3, 2.9 and 5.3: the Home streak card as a model. One main line for the day
 * state, the notes that go with it, the wird days, the month ring, the earn-back dots, Zayt's still
 * and speech, and Later. Pure over describe()'s view, so Home, the widget and the push tell one story
 * at one minute (2.9.1); the card component only renders it.
 *
 * Zayt's speech is picked once per date, day state and mood (D-10): the key stored for that slot is
 * kept while it is still eligible, otherwise a seeded pick that avoids the keys Home showed in the
 * last 10 days (3.9). The caller stores the pick it shows.
 */
import type { HomeMoment } from "@/lib/engagement/missed-moments";
import type { PrayerName } from "@/lib/prayer/times";
import type { AddressForm } from "@/lib/engagement/address";
import { copyTemplate, renderCopy, type CopyLanguage, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { copyMetaOf, copyPackKeys } from "@/lib/engagement/copy-pack-registry";
import type { EngagementTimes } from "@/lib/engagement/clock";
import type { EngagementView } from "@/lib/engagement/describe";
import { completionPose, firstHello, morningTrick } from "@/lib/zayt/expressions";
import { deadlineExpression, stakeLine } from "@/lib/engagement/deadline";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import { isStakeKind } from "@/lib/engagement/evening";
import { runLengthEndingOn, toDayMap } from "@/lib/habit/streak";
import { graceEarnedOn, isWirdDay, lifetimeTierStart } from "@/lib/engagement/facts";
import { datedHistory, selectDatedLine, type DatedUse } from "@/lib/engagement/select";
import { MONTH_CLOSE_NEED, type FinishStrongChoice, type MonthGoal } from "@/lib/engagement/month";
import {
  fullMinimum,
  makeUpStep,
  minuteSplit,
  stepIsOtherPath,
  type PlanUnit,
  type StepAmount,
} from "@/lib/engagement/step";
import { addDays, diffDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import type { OffAppTargets } from "@/lib/habit/off-app";
import { PAGE_UNITS, type WirdMinimum, type WirdTally } from "@/lib/habit/minimum";
import type { HabitRules } from "@/lib/habit/rules-date";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay } from "@/lib/habit/types";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { MUHARRAM_MONTH, RAMADAN_MONTH, type HijriDate } from "@/lib/notifications/ramadan";
import type { LifecycleState } from "@/lib/engagement/lifecycle";
import type { SeasonLine } from "@/lib/engagement/long-term";
import { ZAYT_GROWTH_TIERS } from "@/lib/zayt/machine";
import {
  homeZaytArt,
  homeZaytHeight,
  homeZaytMood,
  homeZaytPose,
  type HomeZaytArt,
  type HomeZaytPose,
  type ZaytMoodFamily,
} from "@/lib/zayt/presentation";

/** engagement_log surface for Home's stored speech picks (D-10). */
export const HOME_PICK_SURFACE = "home";
/** 3.9: the days of Home's picks the loader reads for the 10-day rule, month-2 variety and recency. */
export const HOME_SPEECH_MEMORY_DAYS = 60;
/** 8.3 home.longStreak: once, from a streak of 365. */
const LONG_STREAK = 365;
/** Earn-back asks for 3 wird days (lib/habit/earn-back.ts). */
const EARN_BACK_NEED = 3;

type HomeLine = Readonly<{ key: string; text: string }>;

/** A note under the main line. `once` notes show on the first date they appear, then never again on this device. */
export type HomeNote = HomeLine & Readonly<{ id: string; once?: true; dismissible?: true }>;

/** `prayer` is the label shown; `prayerName` is the prayer the point follows, for the Later line. */
export type HomeLater = Readonly<{ at: Date; prayer: string | null; prayerName?: PrayerName | null; time: string }>;

export type HomeCardInput = Readonly<{
  routine?: RoutineWindow | null;
  view: EngagementView;
  snapshot: HabitSnapshot;
  /** The settled days the view was built from. */
  days: readonly HabitDay[];
  rules: HabitRules;
  times: EngagementTimes;
  now: Date;
  language: CopyLanguage;
  address?: AddressForm;
  showZayt: boolean;
  showDeadline?: boolean;
  zaytTalks?: boolean;
  /** D-27 hafiz profile: a review-only plan over the whole Quran. */
  hafiz?: boolean;
  /** Progress toward the target day's minimum, 0 to 1. */
  minimumProgress: number;
  /** The target day's tally, or null once the minimum is met. */
  tally: WirdTally | null;
  minimum: WirdMinimum;
  /** LR-6: tomorrow's minimum, for the make-up cost; `minimum` when left out. It differs on a lighter week's last day. */
  tomorrowMinimum?: WirdMinimum;
  planUnit: PlanUnit;
  /** Today's plan work left after the minimum (home.kept), or null when it is not counted in pages. */
  planLeft?: StepAmount | null;
  graceNoteDismissed: boolean;
  /**
   * GR2-01: the welcome back is on Home with its own start and lighter-week amounts, so a fresh
   * start's line names none above them.
   */
  welcomeBack?: boolean;
  month?: MonthGoal | null;
  /** D-54: the finish-strong question shows today. */
  finishOffer?: boolean;
  finishChoice?: FinishStrongChoice | null;
  /** Wird days since the accepted finish-strong start (finishStrongCount). */
  finishCount?: number;
  /** Once-notes by id and the date each first showed on this device. */
  notesSeen?: Readonly<Record<string, LocalDate>>;
  /**
   * D-10, 3.9: today's stored speech by slot, and what Home showed before today: `shown` with dates
   * (the loader reads 60 days), or only the keys of the last 10 days as `recent`.
   */
  speech?: Readonly<{
    today: Readonly<Record<string, string>>;
    recent: readonly string[];
    shown?: readonly DatedUse[];
  }>;
  /** Linked people who share "Kept today" and kept today (6.9). */
  buddies?: readonly string[];
  /** 6.9: a buddy link exists, so the rules sheet explains days kept together. */
  hasBuddyLink?: boolean;
  /** 3.17: cheers that arrived today, oldest first; "heard" is a teacher's "Heard you today". */
  cheers?: readonly Readonly<{ kind: "wave" | "together" | "cheer" | "heard"; from: string }>[];
  /** GR1-06: days kept together that just reached 7, 30 or 100, each with its synced key. */
  togetherMilestones?: readonly Readonly<{ name: string; days: number; key: string }>[];
  later?: HomeLater | null;
  /** D-53: the user chose calm evenings, so Zayt never turns eager (the widget stops at steady). */
  calmEvenings?: boolean;
  /** The local clock for the hour of `now` (`am`, `pm`, "Counted for" before 04:00). The device's when absent. */
  clock?: Pick<DayClock, "minutesOf">;
  /** D-16: the dates an off-app entry can be made for now, and the listener's name (6.9), if set. */
  offApp?: Readonly<{ targets: OffAppTargets; listener: string | null }>;
  /** 6.8: today's adjusted Hijri date (D-32), for the 1 Muharram line; null without a Hijri calendar. */
  hijriToday?: HijriDate | null;
  /** 2.6: today's lifecycle state, for the identity line at the first entry to LS-4 (6.6). */
  lifecycle?: LifecycleState | null;
  /** 6.8: the Ramadan plan, last ten nights and Eid lines due today (lib/engagement/long-term.ts). */
  seasonLines?: readonly SeasonLine[];
  /** LR-6: the last date of a lighter week in force today, whose minimum is `minimum`; null otherwise. */
  lighterUntil?: LocalDate | null;
  /**
   * GR3: the resolver has not answered yet. Lines that would name today's step name no amount until
   * it does ("Today's wird is open."), and the card fills the step in place.
   */
  stepPending?: boolean;
  /**
   * GR3: a moment card shows on Home, and it names the count. The lifetime count and Zayt's tier
   * line wait, so the card names the count once in the moment and once in the streak line.
   */
  quietCounts?: boolean;
}>;

/** D-16 and 6.9: the card menu's off-app entries, with the toast that follows a tap. */
type HomeOffApp = Readonly<{
  today: HomeLine | null;
  yesterday: HomeLine | null;
  /** "I recited to {{listener}}": an off-app entry for today that notes the listener. */
  listener: HomeLine | null;
  /** The 8-second toast and its undo. */
  done: HomeLine;
  undo: HomeLine;
}>;

type HomeMonth = Readonly<{
  /** MonthGoal.id, for the finish-strong answer. */
  id: string;
  line: HomeLine;
  /** A second caption: home.month.close, the finish-strong progress or the intro. */
  caption: HomeLine | null;
  /** The filled share, or null when the ring shows the count only (D-54). */
  progress: number | null;
  finish: Readonly<{ question: HomeLine; yes: HomeLine; no: HomeLine; k: number; m: number }> | null;
}>;

export type HomeZayt = Readonly<{
  pose: HomeZaytPose;
  mood: ZaytMoodFamily;
  art: HomeZaytArt;
  height: number;
  speech: HomeLine | null;
  /** The D-10 slot: the day state and mood the speech was picked for. */
  slot: string;
  /** 5.9: the lifetime tier whose scene prop sits behind the still, 0 to 8; 0 shows none. */
  growth: number;
  practiceDays: number;
}>;

export type HomeCardModel = Readonly<{
  dayState: EngagementView["dayState"];
  title: HomeLine;
  message: HomeLine;
  notes: readonly HomeNote[];
  /** Progress toward the minimum shows while a minimum is still needed today or for yesterday. */
  showMinimum: boolean;
  /**
   * GR3: today's step is another way to keep the day than the minimum (new lines, a few cards), so
   * the minimum line words the minimum as the alternative ("Or any 1 page or 5 minutes").
   */
  minimumOther: boolean;
  /** GR3: a moment names the count on this card, so the footer leaves the counts out today. */
  quietCounts: boolean;
  minimumProgress: number;
  earnBack: Readonly<{
    done: number;
    need: number;
    dots: HomeLine;
    fresh: HomeLine;
    /** The toast after Start a new streak instead. */
    freshDone: HomeLine;
    windowStart: LocalDate;
  }> | null;
  week: { label: HomeLine; kept: readonly boolean[] } | null;
  lifetime: HomeLine | null;
  month: HomeMonth | null;
  buddies: readonly HomeLine[];
  /** 3.17: cheer.home for each cheer that arrived today, and cheer.heard for a teacher's. */
  cheers: readonly HomeLine[];
  /** GR1-06: link.together.milestone on the buddy row, and the synced keys to record once shown. */
  together: readonly HomeLine[];
  togetherKeys: readonly string[];
  /** 6.9: rules.together belongs in the rules sheet. */
  hasBuddyLink: boolean;
  zayt: HomeZayt | null;
  later: Readonly<{ label: HomeLine; done: HomeLine; at: Date; prayerName: PrayerName | null }> | null;
  offApp: HomeOffApp | null;
  info: HomeLine;
  /** Once-notes shown here for the first time, for the caller to remember. */
  firstShown: readonly string[];
  /**
   * GR2-02: a moment of the past week that no surface showed (a milestone, the khatm, the first
   * grace day or a full week), with the keys to record once it has rendered. Set by buildHomeCard.
   */
  moment: HomeMoment | null;
  /** Every key the model renders, for the copy checks. */
  keys: readonly string[];
}>;

type Language = CopyLanguage;

/** Arabic dates and times use Arabic-Indic digits throughout. */
function dateLocale(language: Language): string {
  return language === "ar" ? "ar-u-nu-arab" : "en";
}

const CLOCK_TIME_FORMATTERS: Partial<Record<Language, Intl.DateTimeFormat>> = {};
const SHORT_DATE_FORMATTERS: Partial<Record<Language, Intl.DateTimeFormat>> = {};
const LONG_MONTH_FORMATTERS: Partial<Record<Language, Intl.DateTimeFormat>> = {};

export function formatClockTime(at: Date, language: Language): string {
  let fmt = CLOCK_TIME_FORMATTERS[language];
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(dateLocale(language), { hour: "numeric", minute: "2-digit" });
    CLOCK_TIME_FORMATTERS[language] = fmt;
  }
  return fmt.format(at);
}

export function formatShortDate(localDate: LocalDate, language: Language): string {
  let fmt = SHORT_DATE_FORMATTERS[language];
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(dateLocale(language), { month: "short", day: "numeric" });
    SHORT_DATE_FORMATTERS[language] = fmt;
  }
  const year =
    (localDate.charCodeAt(0) - 48) * 1000 +
    (localDate.charCodeAt(1) - 48) * 100 +
    (localDate.charCodeAt(2) - 48) * 10 +
    (localDate.charCodeAt(3) - 48);
  const month = (localDate.charCodeAt(5) - 48) * 10 + (localDate.charCodeAt(6) - 48);
  const day = (localDate.charCodeAt(8) - 48) * 10 + (localDate.charCodeAt(9) - 48);
  return fmt.format(new Date(year, month - 1, day));
}

const WEEKDAYS: Readonly<Record<Language, readonly string[]>> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  ar: ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"],
};

export function weekdayName(date: LocalDate, language: Language): string {
  return WEEKDAYS[language][weekdayOf(date)];
}

/** {{month}}: a Hijri month by number (formatHijriMonth, with its genitive), a Gregorian one by name. */
function monthValue(goal: MonthGoal, language: Language): number | string {
  if (goal.calendar === "hijri") return goal.month;
  let fmt = LONG_MONTH_FORMATTERS[language];
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(language === "ar" ? "ar" : "en", { month: "long", timeZone: "UTC" });
    LONG_MONTH_FORMATTERS[language] = fmt;
  }
  return fmt.format(new Date(Date.UTC(goal.year, goal.month - 1, 15)));
}

/**
 * home.month.count puts a fixed "wird days" after {{count}} in English; one wird day takes the
 * singular. The Arabic line puts the bare number after a label, so it needs no change.
 */
function monthCountGrammar(line: HomeLine, count: number, language: Language): HomeLine {
  if (line.key !== "home.month.count" || language !== "en" || count !== 1) return line;
  return { ...line, text: line.text.replace(/\bwird days\.$/, "wird day.") };
}

/** Home's Zayt lines by family, in bank order (8.3). */
const SPEECH: ReadonlyMap<string, readonly string[]> = (() => {
  const families = new Map<string, string[]>();
  for (const [key, meta] of Object.entries(COPY_META) as [string, CopyMeta][]) {
    if (!key.startsWith("home.z.")) continue;
    const list = families.get(meta.family) ?? [];
    list.push(key);
    families.set(meta.family, list);
  }
  return families;
})();

/**
 * Done so far, never overstated: whole pages down, or half a page, or less than a page; minutes on
 * the minuteSplit rule, so done and left add up to the minimum.
 */
export function doneAmount(tally: WirdTally, unit: PlanUnit, minimum: WirdMinimum): StepAmount | null {
  if (unit === "ayah") {
    const minutes = minuteSplit(minimum.minutes, tally.countedMs).done;
    return minutes > 0 ? { unit: "minutes", minutes } : null;
  }
  const units = tally.pageUnits;
  if (units <= 0) return null;
  if (units < PAGE_UNITS) return units === PAGE_UNITS / 2 ? { unit: "pages", pages: 0.5 } : { unit: "lessThanPage" };
  return { unit: "pages", pages: Math.floor(units / PAGE_UNITS) };
}

function hourOf(input: Pick<HomeCardInput, "now" | "clock">): number {
  return Math.floor((input.clock ?? deviceClock).minutesOf(input.now) / 60);
}


/** The main lines that name today's {{step}} (or what is left of it, home.open.progress). */
const STEP_LINES: ReadonlySet<string> = new Set([
  "home.open.plain",
  "home.open",
  "home.open.progress",
  "home.open.graceStake",
  "home.open.evening",
  "home.start.review",
  "home.fresh",
]);

export function homeCardModel(input: HomeCardInput): HomeCardModel {
  const { view, snapshot, times, now, language } = input;
  const { facts, flags, deadline, dayState } = view;
  const today = snapshot.today;
  const showStreak = facts.showStreak;
  const keys: string[] = [];
  const firstShown: string[] = [];
  const seen = input.notesSeen ?? {};
  const options = { language, address: input.address };
  const line = (key: string, values: CopyValues = {}): HomeLine | null => {
    const text = renderCopy(key, values, options);
    if (text === null) return null;
    keys.push(key);
    return { key, text };
  };
  const must = (key: string, values: CopyValues, fallback: string, fallbackValues: CopyValues = {}): HomeLine =>
    line(key, values) ?? line(fallback, fallbackValues) ?? { key: fallback, text: "" };
  const time = (at: Date | null) => (at ? formatClockTime(at, language) : null);
  const step = view.step.step ?? fullMinimum(input.minimum, input.planUnit);
  const cost = makeUpStep(input.minimum, input.tomorrowMinimum ?? input.minimum, input.planUnit);
  const tomorrowCutoff = time(deadline.recoverableUntil);
  const doneToday = snapshot.streak.doneToday;
  // 2.9 DAY-DONE offApp: the day is done, plainly; its milestone, month or return waits for the next
  // session end in the app (6.5).
  const offAppDay = flags.offApp;
  // The ring starts after the first week (2.6: LS-2 has its strip, LS-3 adds the ring), with its intro.
  const ringShows =
    facts.lifetime >= 1 && facts.firstWeekDay === null && dayState !== "DAY-NOPLAN" && dayState !== "DAY-START";
  const monthGoal = ringShows ? (input.month ?? null) : null;
  const monthMetToday = !offAppDay && !!monthGoal && monthGoal.met && doneToday && monthGoal.count === monthGoal.target;
  // GR2-01: the resolver found nothing left in the plan while the minimum is not met. Today's wird
  // says no pages are due, so the card asks for no amount either; the Minimum line still names it.
  const nothingDue = view.step.key === "done";
  // GR3: until the resolver answers, a line that would name the step names no amount.
  const pending = input.stepPending === true;
  const pendingLine = () => must("home.open.pending", {}, "home.open.pending");

  const plainStep = () => {
    if (nothingDue) return must("home.open.nothingDue", {}, "home.open.nothingDue");
    if (pending || input.welcomeBack) return pendingLine();
    return must("home.open.plain", { step }, "home.open.pending");
  };

  // The one main line (8.3, 2.9).
  let message: HomeLine;
  switch (dayState) {
    case "DAY-NOPLAN":
      message = must(showStreak ? "home.noplan" : "w.noplan", {}, "w.noplan");
      break;
    case "DAY-START":
      if (nothingDue) {
        message = must("home.open.nothingDue", {}, "home.open.nothingDue");
        break;
      }
      // home.start.memorize names the portion's first range, which Home does not read yet.
      if (input.hafiz && input.planLeft) {
        message = must("home.revision", { fullStep: input.planLeft, minimum: fullMinimum(input.minimum, input.planUnit) }, "home.open.plain", { step });
        break;
      }
      if (pending) {
        message = pendingLine();
        break;
      }
      message = flags.hasMemorized
        ? must("home.start.review", { step }, "home.open.plain", { step })
        : must("home.open.plain", { step }, "home.open.plain");
      break;
    case "DAY-OPEN": {
      const progress = input.tally ? doneAmount(input.tally, input.planUnit, input.minimum) : null;
      // The deadline and its cost come first, nothing due or not: the reminders at this minute name
      // the same stake (stakeLine), with the minimum as the step when the plan has nothing due.
      const stake = tomorrowCutoff ? stakeLine(deadline, view.evening, now) : null;
      if (deadline.phase === "rest") {
        message = must("home.open.rest", { cutoff: tomorrowCutoff }, "home.open.plain", { step });
      } else if (pending && !flags.madeUpToday && !(input.hafiz && input.planLeft)) {
        message = pendingLine();
      } else if (stake === "grace") {
        message = must("home.open.graceStake", { step, makeUpStep: cost, cutoff: tomorrowCutoff }, "home.open", {
          step,
        });
      } else if (stake === "streak") {
        message = must("home.open.evening", { step, makeUpStep: cost, cutoff: tomorrowCutoff }, "home.open", { step });
      } else if (nothingDue) {
        message = must("home.open.nothingDue", {}, "home.open.nothingDue");
      } else if (flags.madeUpToday) {
        message =
          hourOf(input) < 4
            ? must("home.open.countedFor", { weekday: weekdayName(addDays(today, -1), language) }, "home.open.madeUp")
            : must("home.open.madeUp", {}, "home.open.madeUp");
      } else if (input.hafiz && input.planLeft) {
        message = must("home.revision", { fullStep: input.planLeft, minimum: fullMinimum(input.minimum, input.planUnit) }, "home.open.plain", { step });
      } else if (progress && view.step.step) {
        message = must("home.open.progress", { done: progress, left: view.step.step }, "home.open.plain", { step });
      } else if (showStreak && facts.streak >= 2) {
        message = must("home.open", { step }, "home.open.plain", { step });
      } else {
        message = must("home.open.plain", { step }, "home.open.plain");
      }
      break;
    }
    case "DAY-MAKEUP": {
      const cutoff = time(times.cutoffToday);
      if (facts.stake === "grace") {
        message = must("home.makeup.grace", { time: cutoff }, "home.makeup", { time: cutoff });
      } else if (pending) {
        message = must("home.makeup", { time: cutoff }, "home.makeup", { time: cutoff });
      } else if (deadline.lossWords && facts.afterDeadline === "hold") {
        message = must("home.makeup.stakeHold", { step, time: cutoff }, "home.makeup", { time: cutoff });
      } else if (deadline.lossWords && facts.afterDeadline === "restart") {
        message = must("home.makeup.stake", { step, time: cutoff, days: facts.streak }, "home.makeup", {
          time: cutoff,
        });
      } else {
        message = must("home.makeup", { time: cutoff }, "home.makeup", { time: cutoff });
      }
      break;
    }
    case "DAY-EARNBACK": {
      const headline = snapshot.headline;
      if (headline.kind !== "earn_back") {
        message = must("home.open.plain", { step }, "home.open.plain");
        break;
      }
      if (!showStreak) {
        message = plainStep();
        break;
      }
      // 8.2.9: the way back names only a path the window still allows.
      const path = earnBackPath(headline.earnBack, today, doneToday, flags.fullDay);
      const pathText = path
        ? (renderCopy(
            path.key,
            { weekday: path.weekdayDate ? weekdayName(path.weekdayDate, language) : undefined },
            options,
          ) ?? "")
        : "";
      const key = "home.earnback";
      const rendered = line(key, { days: headline.earnBack.brokenLength, path: pathText });
      message = rendered ? { key, text: rendered.text.trim() } : must("home.open.plain", { step }, "home.open.plain");
      break;
    }
    case "DAY-KEPT":
      message = input.planLeft
        ? must("home.kept", { left: input.planLeft }, "habitMinimumMet")
        : must("habitMinimumMet", {}, "habitMinimumMet");
      break;
    case "DAY-DONE":
      if (offAppDay) message = must("home.done", {}, "home.done");
      else if (flags.returnDay) message = must("home.done.return", {}, "home.done");
      // The title already says "Streak: {{days}}", so the card names the streak once (GR1-01).
      else if (flags.milestone && showStreak) message = must("home.milestone.plain", {}, "home.done");
      else if (flags.milestone) message = must(facts.consecutivePractice ? "home.milestone" : "home.milestone.protected", { days: facts.streak }, "home.milestone.plain");
      else if (flags.lifetimeMilestone) message = must("home.milestone.plain", {}, "home.done");
      else if (monthMetToday && monthGoal)
        message = must(
          "home.month.met",
          { count: monthGoal.count, month: monthValue(monthGoal, language) },
          "home.done",
        );
      else if (flags.fullDay) message = must(input.hafiz ? "home.done.fullHz" : "home.done.full", {}, "home.done");
      else message = must("home.done", {}, "home.done");
      break;
    case "DAY-OFF": {
      const { headline } = snapshot;
      const kind = headline.kind;
      // No streak to call safe on a day off without an active run.
      const plain = !showStreak || facts.streak === 0;
      const key = kind === "excused_today" ? "home.excused" : kind === "kept_today" ? "home.keptToday" : "home.restDay";
      const neutral = key === "home.restDay" ? "habitRestDayPlain" : `${key}.plain`;
      message = must(plain ? neutral : key, {}, neutral);
      break;
    }
    case "DAY-PAUSED":
      message = must(
        showStreak && facts.streak > 0 ? "home.paused" : "home.paused.plain",
        { date: flags.until ? formatShortDate(flags.until, language) : null },
        "home.keptToday.plain",
      );
      break;
    case "DAY-FRESH":
      // GR2-01: under the welcome back's own amounts, or with nothing due, the line names none.
      if (!showStreak) {
        message = plainStep();
        break;
      }
      message =
        input.welcomeBack || nothingDue || pending
          ? must("home.fresh.plain", {}, "home.fresh.plain")
          : must("home.fresh", { step }, "home.open.plain", { step });
      break;
  }

  // Notes under the main line.
  const notes: HomeNote[] = [];
  if (input.hafiz && input.planLeft && dayState === "DAY-OPEN" && deadline.phase !== "rest" && message.key !== "home.revision") {
    // Keep the real deadline and amount due even when the revision portion leads the card.
    notes.push({ ...message, id: "revision.context" });
    message = must("home.revision", { fullStep: input.planLeft, minimum: fullMinimum(input.minimum, input.planUnit) }, "home.open.plain", { step });
  }
  // One new once-note per day keeps the card calm; another waits for a later open. A slot held for
  // a note that waits on the step (`reserved`) blocks new ones too, so a pending card cannot record a
  // note that the filled-in card would then push off (GR3 review).
  let reserved = false;
  const once = (id: string, key: string, values: CopyValues = {}) => {
    const shownOn = seen[id];
    if (shownOn !== undefined && shownOn !== today) return;
    if (shownOn === undefined && (firstShown.length > 0 || reserved)) return;
    const rendered = line(key, values);
    if (!rendered) return;
    if (shownOn === undefined) firstShown.push(id);
    notes.push({ ...rendered, id, once: true });
  };
  const note = (id: string, key: string, values: CopyValues = {}, dismissible = false) => {
    const rendered = line(key, values);
    if (rendered) notes.push({ ...rendered, id, ...(dismissible ? { dismissible: true as const } : {}) });
  };
  const done = dayState === "DAY-DONE" || dayState === "DAY-KEPT";
  // 2.9: an open day words its evening kind from V (R_day − 2 h without V).
  const fromV = now.getTime() >= (times.eveningAt ?? new Date(times.sleepDayAt.getTime() - 2 * 3_600_000)).getTime();
  if (!done && !snapshot.restToday && (dayState === "DAY-FRESH" || dayState === "DAY-MAKEUP" || dayState === "DAY-OPEN")) {
    const days = toDayMap(input.days);
    const yesterday = addDays(today, -1);
    const prior = addDays(today, -2);
    const missed = days.get(yesterday)?.status === "grace" || (!days.has(yesterday) && (facts.gap ?? 0) >= 2);
    // The two-week milestone must belong to the run immediately before this miss.
    if (missed && runLengthEndingOn(days, prior, input.rules) >= 14) {
      const id = `firstMiss.${yesterday}`;
      // The note names the step, so it waits for the resolver; until then it holds the day's slot.
      if (!pending) once(id, "home.afterMiss", { step });
      else if (seen[id] === undefined && firstShown.length === 0) reserved = true;
    }
  }
  // LR-6: in a lighter week, say what counts and until when, while today is still open.
  if (input.lighterUntil && !done) {
    note("lighter", "home.lighter", {
      minimum: fullMinimum(input.minimum, input.planUnit),
      date: formatShortDate(input.lighterUntil, language),
    });
  }
  if (showStreak) {
    // home.grace.used says "yesterday", so it shows on the day after the grace day only.
    if (snapshot.recentGraceDay === addDays(today, -1) && !input.graceNoteDismissed && dayState !== "DAY-MAKEUP") {
      // "Grace days left" names a count only when one is left (GR1-03); none left is not announced.
      if (facts.graceHeld >= 1) note("grace.used", "home.grace.used", { g: facts.graceHeld }, true);
      else note("grace.used", "home.grace.usedLast", {}, true);
    }
    if (done && graceEarnedOn(input.days, today, input.rules)) {
      if (snapshot.streak.startDay === today) once("grace.start", "home.grace.start");
      else note("grace.earned", "home.grace.earned");
    }
    if (done && !flags.milestone && facts.eve) note("eve", "home.eve", { milestoneDays: facts.nextMilestone });
    else if (
      (done || (dayState === "DAY-OPEN" && view.evening === "milestone" && fromV && deadline.phase !== "rest")) &&
      facts.streakMilestoneIn !== null &&
      facts.streakMilestoneIn >= 1 &&
      facts.streakMilestoneIn <= 3 &&
      !(done && facts.streakMilestoneIn === 1)
    ) {
      note("near", "home.near", { kDays: facts.streakMilestoneIn, milestone: facts.nextMilestone });
    }
    if (dayState === "DAY-FRESH" && facts.longest >= 7 && facts.bestNotJustEnded) {
      note("best", "home.fresh.best", { longestDays: facts.longest });
    }
    if (facts.streak >= LONG_STREAK) once("longStreak", "home.longStreak");
  }
  // 6.8: 1 Muharram, the new Hijri year, gets one plain line on Home all day.
  if (input.hijriToday?.month === MUHARRAM_MONTH && input.hijriToday.day === 1) {
    note("landmark.muharram", "home.landmark.muharram");
  }
  // 6.8: the Ramadan plan's line (or its Shawwal continuation), the evening of the 20th and Eid days.
  for (const season of input.seasonLines ?? []) {
    if (season.key === "home.season.ramadan") {
      note("season.ramadan", season.key, { dayN: season.dayN, pages: { unit: "pages", pages: season.pages } });
    } else if (season.key === "home.season.keep") {
      note("season.keep", season.key, { pages: { unit: "pages", pages: season.pages }, date: formatShortDate(season.until, language) });
    } else if (season.key === "home.season.lastTen") {
      note("season.lastTen", season.key);
    } else if (season.key === "home.season.dhulHijjah") {
      // GR1-06: plain and with no streak, on any day state.
      note("season.dhulHijjah", season.key);
    } else if (!pending && (dayState === "DAY-OPEN" || dayState === "DAY-FRESH")) {
      // The Eid line leads with the day and offers the step, with no streak (GR1-01), while today is open.
      note("season.eid", season.key, { step });
    }
  }
  // 5.9: Zayt's story line, once per lifetime tier: the tier the real lifetime is in. Its named line
  // ("Ten wird days") shows only while the lifetime is that count; any other day, as for someone who
  // updates with a long history or skips Home for a while, the line says the real count instead.
  const quietCounts = input.quietCounts === true;
  if (input.showZayt && facts.lifetimeTier >= 1 && !quietCounts) {
    const tier = facts.lifetimeTier;
    const fresh = facts.lifetime === lifetimeTierStart(tier);
    const key = tier > 8 ? "home.grow.more" : fresh ? `home.grow.${tier}` : `home.grow.${tier}.since`;
    once(`grow.${tier}`, key, { lifetime: facts.lifetime });
  }
  // 6.6: the identity line, once, at the first entry to LS-4; a tier's line on the same day goes first.
  if (input.lifecycle === "LS-4") once("identity", "home.identity");
  // 2.9.4 and 6.9: one row per link, at most 3, then "and n more".
  const buddies = input.buddies ?? [];
  const buddyLines: HomeLine[] = [];
  for (const buddy of buddies.slice(0, 3)) {
    const rendered = line("home.buddy.row", { buddy });
    if (rendered) buddyLines.push(rendered);
  }
  if (buddies.length > 3) {
    const more = line("home.buddy.more", { n: buddies.length - 3 });
    if (more) buddyLines.push(more);
  }
  // 3.17: one line per sender, the latest of theirs today, so a buddy and a teacher both show.
  const latestBySender = new Map<string, Readonly<{ kind: string; from: string }>>();
  for (const cheer of input.cheers ?? []) latestBySender.set(`${cheer.kind === "heard" ? "heard" : "cheer"}|${cheer.from}`, cheer);
  // GR1-06: a shared milestone of days kept together, one line per link, the day it is first shown.
  const togetherLines: HomeLine[] = [];
  const togetherKeys: string[] = [];
  for (const milestone of input.togetherMilestones ?? []) {
    const rendered = line("link.together.milestone", { buddy: milestone.name, days: milestone.days });
    if (!rendered) continue;
    togetherLines.push(rendered);
    togetherKeys.push(milestone.key);
  }
  const cheerLines: HomeLine[] = [];
  for (const cheer of latestBySender.values()) {
    const rendered = line(cheer.kind === "heard" ? "cheer.heard" : "cheer.home", { buddy: cheer.from });
    if (rendered) cheerLines.push(rendered);
  }

  // Earn-back dots and the way out (6.2).
  const earnBack =
    showStreak && snapshot.headline.kind === "earn_back"
      ? {
          done: Math.min(EARN_BACK_NEED, snapshot.headline.earnBack.daysDone),
          need: EARN_BACK_NEED,
          dots: must(
            "home.earnback.dots",
            { count: snapshot.headline.earnBack.daysDone, need: EARN_BACK_NEED },
            "home.earnback.dots",
          ),
          fresh: must("home.earnback.fresh", {}, "home.earnback.fresh"),
          freshDone: must("home.earnback.freshDone", { lifetimeN: facts.lifetime }, "home.earnback.freshDone"),
          windowStart: snapshot.headline.earnBack.windowStart,
        }
      : null;

  // The month ring (D-36, D-54). A month that cannot fill shows the count, never an empty target.
  let month: HomeMonth | null = null;
  if (monthGoal && monthGoal.planned > 0) {
    const value = monthValue(monthGoal, language);
    const choice = input.finishChoice && input.finishChoice.month === monthGoal.id ? input.finishChoice : null;
    const finishNoteId = `month.finish:${monthGoal.id}`;
    let caption: HomeLine | null = null;
    let finish: HomeMonth["finish"] = null;
    let ringLine: HomeLine;
    let progress: number | null;
    if (monthGoal.met) {
      // On the day it fills, the main line says it; the ring keeps the count beside it.
      ringLine =
        message.key === "home.month.met"
          ? must("home.month", { count: monthGoal.count, target: monthGoal.target }, "home.month.count", {
              count: monthGoal.count,
            })
          : must("home.month.met", { count: monthGoal.count, month: value }, "home.month.count", {
              count: monthGoal.count,
            });
      progress = 1;
    } else if (monthGoal.stillPossible) {
      ringLine =
        monthGoal.firstDay && monthGoal.count === 0
          ? must("home.month.new", { month: value, target: monthGoal.target }, "home.month", {
              count: monthGoal.count,
              target: monthGoal.target,
            })
          : must("home.month", { count: monthGoal.count, target: monthGoal.target }, "home.month.count", {
              count: monthGoal.count,
            });
      progress = monthGoal.target > 0 ? Math.min(1, monthGoal.count / monthGoal.target) : 1;
      if (monthGoal.need >= 1 && monthGoal.need <= MONTH_CLOSE_NEED) {
        caption = line("home.month.close", { needDays: monthGoal.need });
      }
    } else {
      ringLine = must("home.month.count", { count: monthGoal.count }, "home.month.count");
      progress = null;
      if (choice?.accepted) {
        caption = line("home.month.finishProgress", {
          count: Math.min(choice.k, input.finishCount ?? 0),
          k: choice.k,
        });
      } else if (
        !choice &&
        input.finishOffer &&
        monthGoal.finishStrong &&
        (seen[finishNoteId] === undefined || seen[finishNoteId] === today)
      ) {
        const { k, m } = monthGoal.finishStrong;
        const question = line("home.month.finish", { k, m });
        const yes = line("home.month.finishYes");
        const no = line("home.month.finishNo");
        if (question && yes && no) {
          // 8.3: {{m}} takes أيام from 3 to 10 and يومًا from 11 in Arabic.
          const text = language === "ar" && m >= 11 ? question.text.replace(/أيام؟$/, "يومًا؟") : question.text;
          finish = { question: { ...question, text }, yes, no, k, m };
          // D-54 "offers once": the question shows on its first date only, answered or not.
          if (seen[finishNoteId] === undefined) firstShown.push(finishNoteId);
        }
      }
    }
    if (caption === null) {
      const shownOn = seen["month.intro"];
      if (shownOn === undefined || shownOn === today) {
        caption = line("home.month.intro");
        if (caption && shownOn === undefined) firstShown.push("month.intro");
      }
    }
    month = {
      id: monthGoal.id,
      line: monthCountGrammar(ringLine, monthGoal.count, language),
      caption,
      progress,
      finish,
    };
  }

  // Zayt (5.2, 5.3): the still for the state, and one speech line with Show Zayt on.
  let zayt: HomeZayt | null = null;
  if (input.showZayt) {
    const pose = homeZaytPose({
      dayState,
      phase: deadline.phase,
      escalation: deadline.escalation,
      milestone: flags.milestone || flags.lifetimeMilestone,
      monthMet: monthMetToday,
      returnDay: flags.returnDay && !offAppDay,
      longGap: flags.gapTier !== null && flags.gapTier !== "short",
      doneToday,
      calmEvenings: input.calmEvenings,
      cheer: (input.cheers?.length ?? 0) > 0,
    });
    // A deadline changes only the drawing. Keep the day's speech slot, cheers and reminders stable.
    const concerned =
      (pose === "warm" || pose === "eager") &&
      facts.showStreak && !input.calmEvenings && input.showDeadline !== false
        ? deadlineExpression(facts, input.snapshot, times, now)
        : null;
    const inviting =
      !concerned &&
      dayState === "DAY-OPEN" &&
      pose === "warm" &&
      deadline.escalation === "steady" &&
      !facts.child &&
      facts.firstWeekDay !== 1 &&
      !input.calmEvenings &&
      input.showDeadline !== false &&
      facts.showStreak &&
      input.minimumProgress === 0 &&
      !input.quietCounts &&
      inRoutine(input.routine, now);
    const art = () => {
      if (inviting && input.routine) return routinePose(input.routine, input.clock ?? deviceClock);
      if (concerned) return concerned;
      if ((dayState === "DAY-START" || dayState === "DAY-NOPLAN") && facts.lifetime === 0) {
        return firstHello(deadline.phase, hourOf(input));
      }
      if (dayState === "DAY-OPEN" && pose === "warm" && facts.firstWeekDay === 1) return "balance";
      if (dayState === "DAY-OPEN" && pose === "warm" && hourOf(input) === 7 && morningTrick(times.date) === "playful") {
        return "playful";
      }
      if (dayState === "DAY-DONE" && pose === "done" && !offAppDay) {
        const smile = completionPose(facts.lifetime);
        return smile === "beaming" ? "shimmer" : smile;
      }
      return homeZaytArt(pose, dayState, deadline.phase, hourOf(input));
    };
    const mood = homeZaytMood(pose);
    const family = speechFamily(input, pose, monthMetToday);
    // A cheer's wave stands in for the warm still, so the day's stored line keeps its warm slot (D-10).
    const cheerWave = pose === "wave" && (dayState === "DAY-OPEN" || dayState === "DAY-EARNBACK");
    const slot = `${dayState}|${cheerWave ? "warm" : pose}|${family ?? "none"}`;
    const speech =
      input.zaytTalks === false || family === null ? null : pickSpeech(input, family, slot, monthGoal, inviting);
    if (speech) keys.push(speech.key);
    zayt = {
      pose,
      mood,
      art: art(),
      height: homeZaytHeight(pose),
      speech,
      slot,
      growth: Math.min(facts.lifetimeTier, ZAYT_GROWTH_TIERS),
      practiceDays: facts.lifetime,
    };
  }

  const later =
    input.later && dayState === "DAY-OPEN"
      ? {
          label: input.later.prayer
            ? must("home.later.prayer", { prayer: input.later.prayer }, "home.later.clock", { time: input.later.time })
            : must("home.later.clock", { time: input.later.time }, "home.later.clock"),
          done: input.later.prayer
            ? must("home.later.done", { prayer: input.later.prayer }, "home.later.doneClock", {
                time: input.later.time,
              })
            : must("home.later.doneClock", { time: input.later.time }, "home.later.doneClock"),
          at: input.later.at,
          prayerName: input.later.prayerName ?? null,
        }
      : null;

  // D-16: the menu offers the entry for each open date; the listener entry is for today only.
  const targets = input.offApp?.targets ?? null;
  const listenerName = input.offApp?.listener ?? null;
  const offAppToday = targets?.today ? line("home.offapp") : null;
  const offAppYesterday = targets?.yesterday
    ? line("home.offapp.yesterday", { cutoff: time(times.cutoffToday) })
    : null;
  const offApp: HomeOffApp | null =
    offAppToday || offAppYesterday
      ? {
          today: offAppToday,
          // On its own, the yesterday entry needs the main label to read as an off-app entry.
          yesterday:
            offAppYesterday && !offAppToday
              ? {
                  key: offAppYesterday.key,
                  text: `${renderCopy("home.offapp", {}, options) ?? ""}: ${
                    language === "en"
                      ? offAppYesterday.text.charAt(0).toLowerCase() + offAppYesterday.text.slice(1)
                      : offAppYesterday.text
                  }`,
                }
              : offAppYesterday,
          listener: offAppToday && listenerName ? line("home.listener", { listener: listenerName }) : null,
          done: must("home.offapp.done", {}, "home.offapp.done"),
          undo: must("home.offapp.undo", {}, "home.offapp.undo"),
        }
      : null;

  const showMinimum =
    dayState === "DAY-OPEN" ||
    dayState === "DAY-START" ||
    dayState === "DAY-MAKEUP" ||
    dayState === "DAY-FRESH" ||
    (dayState === "DAY-EARNBACK" && !doneToday);

  if (dayState === "DAY-OPEN" && facts.lifetime >= 8 && facts.lifetime <= 30) {
    once("afterFirstWeek", "home.afterFirstWeek", { step: fullMinimum(input.minimum, input.planUnit) });
  }
  const weekDay = facts.returnWeekDay ?? facts.firstWeekDay;
  let week: HomeCardModel["week"] = null;
  if (weekDay !== null) {
    const returning = facts.returnWeekDay !== null;
    const label = line(returning ? "home.return.strip" : "home.firstweek.strip", { dayOrd: weekDay });
    if (label) {
      const keptDates = new Set(input.days.filter(isWirdDay).map(day => day.localDate));
      const kept = Array.from({ length: 7 }, (_, index) => returning
        ? index < weekDay && keptDates.has(addDays(today, index + 1 - weekDay))
        : index < weekDay);
      week = { label, kept };
    }
  }
  return {
    dayState,
    week,
    title: showStreak
      ? must("home.title", { days: facts.streak }, "home.title")
      : must("home.title.plain", { lifetime: facts.lifetime }, "home.title.plain"),
    message,
    notes,
    showMinimum,
    // GR3 review: "Or any 1 page" only beside a line that names the step, never an alternative to nothing.
    minimumOther: !pending && STEP_LINES.has(message.key) && stepIsOtherPath(view.step.step),
    quietCounts,
    minimumProgress: input.minimumProgress,
    earnBack,
    lifetime: showStreak && facts.lifetime >= 1 && !quietCounts ? line("home.lifetime", { lifetime: facts.lifetime }) : null,
    month,
    buddies: buddyLines,
    cheers: cheerLines,
    together: togetherLines,
    togetherKeys,
    moment: null,
    hasBuddyLink: input.hasBuddyLink === true,
    zayt,
    later,
    offApp,
    info: must("home.info", {}, "home.info"),
    firstShown,
    keys,
  };
}

/** The speech family for the day state and pose (8.3 Zayt table). */
function speechFamily(input: HomeCardInput, pose: HomeZaytPose, monthMet: boolean): string | null {
  const { view } = input;
  const { flags, facts } = view;
  switch (view.dayState) {
    case "DAY-NOPLAN":
      return null;
    case "DAY-START":
      return "start";
    case "DAY-OPEN":
      if (pose === "sit") return "rest";
      // 8.3: the eager lines are for stake evenings only, not a last hour on another kind.
      return pose === "eager" && isStakeKind(view.evening) ? "eager" : "open";
    case "DAY-MAKEUP":
      return "makeup";
    case "DAY-EARNBACK":
      return pose === "done" ? "done" : view.facts.showStreak ? "earnback" : "open";
    case "DAY-KEPT":
      return "kept";
    case "DAY-DONE":
      if (flags.offApp) return "done";
      if (flags.returnDay) return "return";
      if (flags.milestone || flags.lifetimeMilestone) return "milestone";
      if (monthMet) return "month";
      if (facts.showStreak && facts.eve) return "eve";
      if (flags.fullDay) return "full";
      return "done";
    case "DAY-OFF":
    case "DAY-PAUSED":
      return "off";
    case "DAY-FRESH":
      return "fresh";
  }
}

function timeBound(key: string): boolean {
  const meta = copyMetaOf(key);
  return (meta?.preds ?? []).some((pred) => pred === "am" || pred === "pm");
}

/** Whether a Home Zayt line may show now (8.0 predicates). */
function speechEligible(key: string, input: HomeCardInput, monthGoal: MonthGoal | null): boolean {
  const meta = copyMetaOf(key);
  if (!meta) return false;
  const { view } = input;
  if (meta.adult && view.facts.child) return false;
  const hour = hourOf(input);
  for (const pred of meta.preds ?? []) {
    if (pred === "am" && hour >= 12) return false;
    if (pred === "pm" && (hour < 12 || hour >= 17)) return false;
    if (pred === "streak" && (!view.facts.showStreak || (meta.family === "off" && view.facts.streak === 0))) return false;
    if (pred === "rest" && view.deadline.phase !== "rest") return false;
    if (pred === "eve" && !view.facts.eve) return false;
    // GR1-06: a seasonal copy-pack line shows only on dates in Ramadan (the adjusted Hijri date).
    if (pred === "ramadan" && input.hijriToday?.month !== RAMADAN_MONTH) return false;
  }
  // "Grace day: safe in the drawer" is the grace-stake evening's own line.
  if (key === "home.z.eager7") return view.evening === "graceStake";
  if (key === "home.z.month2") return monthGoal?.firstDay ?? false;
  if (key === "home.z.month3") return !!monthGoal && !monthGoal.met && monthGoal.count * 2 >= monthGoal.target;
  if (key === "home.z.month1") return monthGoal?.met ?? false;
  return true;
}

function speechValues(input: HomeCardInput, key: string): CopyValues {
  const { view, times } = input;
  const cutoff = key.startsWith("home.z.makeup") ? times.cutoffToday : view.deadline.recoverableUntil;
  return { days: view.facts.streak, cutoff: cutoff ? formatClockTime(cutoff, input.language) : null };
}

/**
 * D-10 and 3.9: the stored key for this slot while it is still eligible; otherwise the 3.9 selection
 * for the date and slot over the eligible lines.
 */
function pickSpeech(
  input: HomeCardInput,
  family: string,
  slot: string,
  monthGoal: MonthGoal | null,
  inviting: boolean,
): HomeLine | null {
  const options = { language: input.language, address: input.address };
  // D-38: downloaded copy-pack lines join their family's pool.
  const bank = [...(SPEECH.get(family) ?? []), ...copyPackKeys("home", family)];
  // The month's own lines join the open and done days they fit (8.3 month2, month3).
  const extras =
    family === "open" || family === "done" ? (SPEECH.get("month") ?? []).filter((key) => key !== "home.z.month1") : [];
  // On a milestone the title already names the streak, so Zayt's line does not say the number again (GR1-01).
  const titleNamesStreak = family === "milestone" && input.view.facts.showStreak;
  const lines = [...bank, ...extras].flatMap((key) => {
    if (!speechEligible(key, input, monthGoal)) return [];
    if (titleNamesStreak && /\{\{days[:}]/.test(copyTemplate(key, options) ?? "")) return [];
    const text = renderCopy(key, speechValues(input, key), options);
    return text === null ? [] : [{ key, text }];
  });
  if (lines.length === 0) return null;
  const stored = input.speech?.today[slot] ?? null;
  const kept = lines.find((entry) => entry.key === stored);
  if (kept) return kept;
  // A morning or afternoon line stored for this slot has lapsed: its replacement holds for the rest
  // of the day, so the slot changes its line at most once.
  const untimed = stored !== null ? lines.filter((entry) => !timeBound(entry.key)) : lines;
  const pool = untimed.length > 0 ? untimed : lines;
  const starts =
    inviting && input.minimumProgress === 0
      ? pool.filter(
          (line) =>
            ["home.z.open3", "home.z.open5", "home.z.open9", "home.z.open10"].includes(line.key) &&
            !input.speech?.recent.includes(line.key) &&
            !input.speech?.shown?.some(
              (item) => item.key === line.key && diffDays(item.date as LocalDate, input.snapshot.today) <= 10,
            ),
        )
      : [];
  // 3.9: the shared selection, seeded by the date and slot: no line Home showed in the last 10 days,
  // month-2 variety, and recency and novelty weights.
  const today = input.snapshot.today;
  return selectDatedLine({
    candidates: starts.length ? starts : pool,
    keyOf: (entry) => entry.key,
    date: today,
    seed: `${today}|${slot}`,
    history: datedHistory(today, input.speech?.shown, input.speech?.recent),
  });
}
