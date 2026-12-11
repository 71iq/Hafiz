import {
  engagementTimes,
  eveningCueAt,
  type EngagementClockInput,
  type EngagementProfile,
  type EngagementTimes,
} from "@/lib/engagement/clock";
import { realDeadline, stakeLine, type RealDeadline } from "@/lib/engagement/deadline";
import { comebackStep, weeklyFallbackOn, type Landmark } from "@/lib/engagement/comeback";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import { eveningKind, type EveningHistory, type EveningKind } from "@/lib/engagement/evening";
import {
  deriveFacts,
  gapBeforeKnownLast,
  setupDateOf,
  isWirdDay,
  lifetimeTier,
  overlayDayMap,
  summarizeFactsHistory,
  type EngagementFacts,
} from "@/lib/engagement/facts";
import { hasBuildingHistory, lifecycleOf, type LifecycleState } from "@/lib/engagement/lifecycle";
import { monthGoalFact, type MonthGoal, type MonthGoalLookup } from "@/lib/engagement/month";
import { lineSeed, seededRandom, type LineUse } from "@/lib/engagement/select";
import {
  type ForecastPlan,
  type ReminderFactValues,
  type StepAmount,
  stepAmountOn,
  type StepText,
  makeUpStep,
  type PlanUnit,
} from "@/lib/engagement/step";
import { anchorShift } from "@/lib/engagement/timing";
import type { StandbyBucket } from "@/lib/engagement/reliability";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { isRestDay } from "@/lib/habit/rest-days";
import { minimumOn, type LighterStart } from "@/lib/habit/minimum";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay, HabitPause } from "@/lib/habit/types";
import { toDayMap } from "@/lib/habit/streak";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import type { DayClock } from "@/lib/notifications/clock";
import type { HijriDate } from "@/lib/notifications/ramadan";
import {
  buildDayTimes,
  makeUpCutoff,
  reviewFitsDay,
  type DayTimesInput,
  type ReminderDayTimes,
} from "@/lib/notifications/day-times";
import {
  createHabitProjector,
  type HabitProjectionInput,
  type HabitProjector,
} from "@/lib/notifications/habit-projection";
import type { RemindLaterPending } from "@/lib/notifications/settings";
import {
  chooseTemplate,
  encodeStep,
  hasTemplate,
  isMergedKahf,
  isWirdNotification,
  statsByTemplateKey,
  templateById,
  type TemplateFamily,
  type TemplateStats,
  type TemplateUse,
  type TemplateVars,
} from "@/lib/notifications/templates";
import {
  COUNTED_FOR_BACKOFF,
  type CheerClause,
  type CheerKind,
  type NotificationIcon,
  type NotificationType,
  type PlannedSlot,
  type ReminderPrefs,
  type ReminderRoute,
} from "@/lib/notifications/types";

const EMPTY_TEMPLATE_USE: readonly TemplateUse[] = [];

/** 2.3: R when the planner is given none, 23:00. */
const DEFAULT_SLEEP_MINUTES = 23 * 60;
/**
 * NOT-04, 3.13: individual dated notifications for the next 14 days, so a phone the app does not
 * open for two weeks still has its reminders. At most 3 a day plus a Later stays under iOS's 64
 * pending notifications.
 */
export const PLAN_HORIZON_DAYS = 14;
/** iOS keeps at most 64 pending local notifications per app (4.11). */
export const IOS_PENDING_LIMIT = 64;
/**
 * 3.5 caps, per day: at most 2 wird-type notifications, plus the opt-in bedtime reminder; at most 1
 * extra (al-Kahf, the second sitting); never more than 3 in all.
 */
const WIRD_CAP = 2;
const BEDTIME_CAP = 1;
const EXTRA_CAP = 1;
const TOTAL_CAP = 3;
/** 3.5: the bedtime reminder fires at most twice in any 7 days. */
const BEDTIME_PER_WEEK = 2;
const MAKE_UP_LEAD_MINUTES = 90;
/** 3.2: the earn-back note on window day 1 comes 30 minutes after the make-up cutoff, or at the anchor. */
const EARN_BACK_AFTER_CUTOFF_MINUTES = 30;
const MINUTE = 60_000;
/** 3.4: within 30 minutes of another notification, only the higher-priority one is sent. */
const COLLISION_MINUTES = 30;
/** 3.4: two wird-type notifications on one day are at least 3 hours apart. */
const WIRD_SPACING_MINUTES = 3 * 60;
/** 3.4: al-Kahf and the morning wird reminder within 2 hours become one notification. */
const KAHF_MERGE_MINUTES = 2 * 60;
/** 2.8.1: Later never comes after R_day − 30 min. */
const LATER_BEFORE_SLEEP_MINUTES = 30;
/** A replan this close to L schedules no new bedtime reminder, but keeps one already set. */
const BEDTIME_KEEP_ONLY_MINUTES = 15;
/** A Monday. Every-other-day back-off counts from here, so the days stay put across replans. */
const BACKOFF_EPOCH: LocalDate = "2026-01-05";

/**
 * 2.6 LS-1: someone who has not recited yet gets the morning start reminder daily on days 1 to 7,
 * every other day to 14, weekly to 28, then one stop note on day 28 and nothing after.
 */
const START_DAILY_UNTIL = 7;
const START_EVERY_OTHER_UNTIL = 14;
const START_WEEKLY_DAYS: readonly number[] = [21];
const START_STOP_DAY = 28;

/**
 * 3.4 priority under a collision or a cap; lower keeps its place: Later 0, al-Kahf 1, morning or
 * make-up 2, earn-back 3, evening 4, the grace note 5, bedtime 6, second sitting 7, season 8. The
 * grace note after the cutoff gives way to the evening cue under the wird cap.
 */
const PRIORITY = {
  later: 0,
  kahf: 1,
  morning: 2,
  earnBack: 3,
  evening: 4,
  grace: 5,
  bedtime: 6,
  review: 7,
  season: 8,
} as const;
/** 2.3: the evening cue and the bedtime reminder keep 90 minutes apart; F can come closer to L. */
const EVENING_BEDTIME_MINUTES = 90;
/** 3.11: season invitations reach someone away, but not after a year without a wird day. */
const SEASON_WITHIN_DAYS = 365;
/**
 * 8.2.15: 1 Ramadan reaches LS-8 to LS-10; 1 Muharram only LS-10; the Shawwal step-down (6.8) anyone
 * with this year's Ramadan plan, whatever the state. 1 Dhul-Hijjah (GR1-06) reaches LS-8, the days
 * it was a Hijri-month landmark, so LS-10 keeps its two invitations a year (3.11).
 */
const SEASON_STATES: Readonly<Record<Season, readonly LifecycleState[]>> = {
  ramadan: ["LS-8", "LS-10"],
  muharram: ["LS-10"],
  dhulHijjah: ["LS-8"],
  shawwal: ["LS-2", "LS-3", "LS-4", "LS-5", "LS-6", "LS-7", "LS-8", "LS-9", "LS-10"],
};

/** 3.1 season: the invitations a date can carry (8.2.15). */
export type Season = "ramadan" | "muharram" | "shawwal" | "dhulHijjah";

/**
 * 3.17: a cheer from a linked person, waiting for the receiver's next reminder on its date. A wave
 * (GR1-03) carries `until`, 3 days after it was sent, and rides the next reminder before then on any
 * date, a comeback note included.
 */
type PendingCheer = Readonly<{ kind: CheerKind; buddy: string; localDate: LocalDate; until?: Date | null }>;

/** NOT-09, spec 8.11. */
export type BackoffLevel = 0 | 1 | 2;

export function backoffLevel(consecutiveIgnored: number): BackoffLevel {
  return consecutiveIgnored >= 14 ? 2 : consecutiveIgnored >= 7 ? 1 : 0;
}

type HabitInput = HabitProjectionInput["habit"];

/** A notification that already fired on this device. Cancelled ones are never included. */
export type DeliveredReminder = Readonly<{ type: string; templateId: string; localDate: LocalDate; at: Date }>;

export type PlannerInput = Readonly<{
  now: Date;
  clock: DayClock;
  prefs: ReminderPrefs;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  isRamadan: (date: LocalDate) => boolean;
  /** The first day of Ramadan, for the season invitation when `seasonOn` is left out. */
  isRamadanStart: (date: LocalDate) => boolean;
  /**
   * 3.11, D-32: the adjusted Hijri date, for the landmarks of someone away 31 to 119 days. Left out,
   * or null where the device has no Hijri calendar, the Hijri landmarks are skipped.
   */
  hijri?: (date: LocalDate) => HijriDate | null;
  habit: HabitInput;
  /** The user's minimum wird: {{step}} is the minimum in the plan's unit, {{makeUpStep}} two of them (2.4). */
  minimum: Readonly<{ pages: number; minutes: number }>;
  /**
   * LR-6: a lighter week chosen on the welcome back. On its dates the steps name the lighter minimum
   * (`minimum` is then the saved one). Left out, every date uses `minimum`.
   */
  lighter?: LighterStart | null;
  /** The hifz plan's unit, so an ayah plan's step is in minutes. Left out, steps are in pages. */
  planUnit?: PlanUnit;
  /** Show Zayt: Zayt lines join the plain pool (8.0). Left out, only plain lines are used. */
  showZayt?: boolean;
  zaytTalks?: boolean;
  /** A known portion only for the local date on which it was read. */
  revisionToday?: StepAmount | null;
  /**
   * GR2-01, D-43: describeStep's answer for today, from the resolver's step and today's tally, the
   * same value Home's streak card words. Today's {{step}} is its amount, later dates' forecastStep's.
   * Left out, every date names the full minimum, as before.
   */
  todayStep?: StepText | null;
  /** The plan forecastStep reads for later dates (method, unit, new lines and study days). */
  forecastPlan?: ForecastPlan | null;
  /** Pages or cards are memorized, so a later date has review (forecastStep). Left out, true. */
  hasMemorized?: boolean;
  plannedCues?: ReadonlyMap<LocalDate, import("@/lib/engagement/intention").IntentionEvent>;
  /** Show streak (6.10): lines that print the streak need it. Left out, the streak is shown. */
  showStreak?: boolean;
  /** R as a minute of the day (2.3), for W, V, L and the quiet night. Left out, 23:00. */
  sleepMinutes?: number;
  /** 2.1: a child gets the first-week and calm evenings, no stakes and no bedtime reminder. Left out, self. */
  profile?: EngagementProfile;
  /** D-53: the user chose calm evenings (habit_calm_evenings). */
  calmEvenings?: boolean;
  /**
   * WP-23: calm evenings by date, when a study arm makes some dates calm (9.4). Overrides
   * `calmEvenings` for each planned date.
   */
  calmEveningsOn?: (date: LocalDate) => boolean;
  /** When the plan was saved, for the first week (2.4); the first habit day stands in when unknown. */
  setupDate?: LocalDate | null;
  /** LS-E: the date the user chose "I keep my wird elsewhere now" (habit_elsewhere), or null. */
  elsewhere?: LocalDate | null;
  /**
   * LS-1: the first date this device planned a start reminder for someone who has not recited yet
   * (notif_start_since). Left out, today is day 1.
   */
  startSince?: LocalDate | null;
  /**
   * 2.5.1: evening kinds of earlier dates that the delivered log cannot show, such as a stored
   * history. Each entry wins over the kind read from that date's delivered evening cue.
   */
  pastEvenings?: ReadonlyMap<LocalDate, EveningKind>;
  /**
   * D-59: this device plans the wird reminders. Any other device plans only its own Later and the
   * extras turned on there (al-Kahf, the second sitting), so the daily caps hold per account.
   * Left out, this device is the reminder device.
   */
  reminderDevice?: boolean;
  /** 2.9.3 multiDevice: another device was active in the last 7 days. Left out, false. */
  multiDevice?: boolean;
  /**
   * 3.13: Android's standby bucket. In Restricted Android fires about one alarm a day, so only each
   * day's first wird reminder (its cue) is planned. Left out or null, the full plan.
   */
  standby?: StandbyBucket | null;
  /** 2.4 monthGoal for a date's facts (D-36), so the month evening can be chosen. Left out, off. */
  monthGoal?: MonthGoalLookup;
  /**
   * 3.11, 8.2.15: the season invitation a date carries. Left out, 1 Ramadan from isRamadanStart.
   */
  seasonOn?: (date: LocalDate) => Season | null;
  /** 3.17: a cheer waiting for the receiver's next wird-type notification today, or null. */
  cheer?: PendingCheer | null;
  /**
   * D-51 buddyKeptToday: a linked person who shares "Kept today", with this device's cue on, kept
   * today at the latest pull, and the days kept together when both share them. Today only: later
   * dates are forecasts, and the buddy kind is decided at the last replan before V.
   */
  buddy?: Readonly<{ name: string; togetherDays: number | null }> | null;
  /** 3.8: the learned evening start for a date (WP-11), which moves V. */
  learnedEveningStart?: (date: LocalDate) => Date | null;
  /** 3.8 step 2: minutes the anchor moves later (lib/engagement/timing.ts). Left out, none. */
  learnedOffsetMinutes?: number;
  /** D-31: the night plan's sitting start, minutes after midnight, so R is that + 60 min. Left out, none. */
  nightSitterStartMinutes?: number | null;
  /** D-49: the usual evening start when the fade was accepted (WP-11); the evening cue moves to F. */
  fadeUsualStart?: (date: LocalDate) => Date | null;
  /** 2.3 F: a session for today's wird has started, so today's fallback evening cue is not sent. */
  sessionStartedToday?: boolean;
  /**
   * D-63: the evening-only plan was accepted on this device. With the morning reminder off, the
   * evening cue then comes from a run of 1. Left out, false: run 2 as 3.3 says.
   */
  eveningOnlyPlan?: boolean;
  /** 0 is Sunday. Weekly back-off reminds on this day. */
  weekStart: number;
  backoff: BackoffLevel;
  /**
   * The ignored reminders in a row behind `backoff` (NOT-09). With it, the plan projects the tally
   * through the batch: each planned reminder that counts toward back-off is taken as ignored before
   * the next one, since any session reschedules with the tally reset. Without it, `backoff` holds
   * for every day.
   */
  ignoredCount?: number;
  /**
   * 3.10: the back-off level already announced by a quiet notice since the latest session. A plan
   * announces a higher level once, in place of that day's first plain reminder. Left out, the level
   * in `backoff` counts as announced.
   */
  quietAnnounced?: BackoffLevel;
  delivered: readonly DeliveredReminder[];
  /**
   * Reminders whose time passed that the OS still holds. They are not delivered yet, but will show, so
   * they count toward their day's cap (NOT-07).
   */
  late?: readonly DeliveredReminder[];
  remindLater: RemindLaterPending | null;
  facts: (date: LocalDate) => ReminderFactValues;
  /**
   * REMIND-07: review is left on a date. Today's answer is the latest known state (loadReviewLeft);
   * a later date is unknown, so it is true whenever a hifz plan exists and its copy stays conditional.
   * Left out, no review reminder is planned.
   */
  reviewLeft?: (date: LocalDate) => boolean;
  /**
   * D-10, 3.9: templates already chosen for a `type|localDate` (stored picks and upcoming reminders),
   * kept while still eligible so replans are stable.
   */
  preferredTemplates?: ReadonlyMap<string, string>;
  /**
   * 3.9: lines this surface showed before now beyond `delivered`: older delivered reminders and
   * stored picks whose instant passed, for the 10-day rule, month-2 variety, recency and novelty.
   */
  lineHistory?: readonly TemplateUse[];
  /** 3.9, 3.16: sends and 2-hour session starts per template in this language over 90 days. */
  templateStats?: TemplateStats;
  /** 3.9: this install's salt for the seeded pick. Left out, the empty string. */
  salt?: string;
  /** 3.9: the surface the plan is for, in the seed: "notification" (default) or "banner". */
  surface?: string;
  /** A fixed generator for every pick, for tests; left out, each pick is seeded by salt, date and slot. */
  random?: () => number;
  horizonDays?: number;
}>;

type SkipReason =
  | "past"
  | "expired"
  | "quiet"
  | "backoff"
  | "cap"
  | "no_template"
  | "state_changed"
  | "sent"
  | "merged"
  | "standby";
export type SkippedSlot = Readonly<{ type: NotificationType; localDate: LocalDate; at: Date; reason: SkipReason }>;
/** The evening kind chosen for a date's evening cue (2.5.1), with the stake class behind it (M-18). */
type PlannedEvening = Readonly<{ localDate: LocalDate; kind: EveningKind; stake: EngagementFacts["stake"] }>;
export type PlanResult = Readonly<{
  slots: PlannedSlot[];
  skipped: SkippedSlot[];
  evenings: PlannedEvening[];
  /**
   * 3.17: the pending cheer rides a slot of this plan. False when no wird-type notification is
   * left today before R_day, so Home shows it instead (cheer.home).
   */
  cheerPlaced: boolean;
  /** 2.6: today's lifecycle state, from the facts at the anchor. */
  lifecycle: LifecycleState | null;
}>;

/** 3.5: which daily allowance a notification uses. */
type Bucket = "wird" | "bedtime" | "extra";

type Candidate = {
  type: NotificationType;
  localDate: LocalDate;
  at: Date;
  vars: TemplateVars;
  /** The pool the template comes from; the type's default when left out. */
  family?: TemplateFamily;
  route: ReminderRoute;
  /** Lower keeps its place first under a collision or the daily caps (3.4). */
  priority: number;
  /** A time the user chose: the quiet night does not apply (3.6). */
  exemptQuiet: boolean;
  backoff: boolean;
  /**
   * 3.10: a comeback-ladder note or landmark, which every-other-day back-off leaves alone. "thin":
   * weekly back-off keeps it on the week-start day only. "fallback": the week-start stand-in for a
   * later one that weekly back-off drops, sent only under weekly back-off.
   */
  weekly?: "thin" | "fallback";
  bucket: Bucket;
  /** The morning cue of its date: the evening keeps 3 hours from it, and al-Kahf may carry it (3.4). */
  morning?: boolean;
  times: ReminderDayTimes;
  /** See PlannedSlot.existingOnly. */
  existingOnly?: boolean;
  /**
   * 3.4: the morning wird-type cue a season invitation replaces. It is sent only when the
   * collisions or the caps drop that invitation, so the morning is never left with neither.
   */
  seasonFallback?: boolean;
};

/** NOT-05b: the streak state a remind-later follow-up was scheduled under. */
export function streakFingerprint(snapshot: HabitSnapshot): string {
  return `${snapshot.streak.length}|${snapshot.graceHeld}|${snapshot.headline.kind}`;
}

const COVERED_TODAY = new Set(["done_today", "excused_today", "rest_day", "kept_today", "paused"]);

/**
 * Today already has its wird, an excuse, a pause or a rest day. The headline alone is not enough: an
 * open earn-back or make-up leads the headline even on a day that is already done or a rest day.
 */
export function isCoveredToday(snapshot: HabitSnapshot): boolean {
  return snapshot.streak.todayStatus !== null || snapshot.restToday || COVERED_TODAY.has(snapshot.headline.kind);
}

/**
 * Today is excused, paused or a rest day: the user set the day aside, so nothing presses them to
 * recite, not even yesterday's open make-up. A day already done is not set aside; yesterday's open
 * make-up can still be reminded then (STR-07). A rest day is read from the record, not the headline:
 * after a missed day the make-up headline leads and no rest row is written, but the day is still a
 * rest day (D-28, 3.3). A future rest day is set aside the same way.
 */
export function isSetAsideToday(snapshot: HabitSnapshot, pause: HabitPause | null, date: LocalDate): boolean {
  const status = snapshot.streak.todayStatus;
  return (
    status === "excused" ||
    status === "paused" ||
    (status === null && snapshot.restToday) ||
    (pause !== null && pause.start <= date && date <= pause.end)
  );
}

const RECITED: ReadonlySet<string> = new Set(["done", "made_up", "earned_back"]);

/**
 * REMIND-07's habit gate for the second sitting, after the set-aside and pause exclusions: today's
 * minimum is met, or the habit at the review time is at risk, has a make-up open, or is empty for
 * someone who has recited at least one day. Without today's minimum, an earn-back window or a fresh
 * start does not pass, so lapsed users keep only the comeback cadence (6.3).
 */
function reviewSittingGate(
  snapshot: HabitSnapshot,
  days: readonly HabitDay[],
  pause: HabitPause | null,
  date: LocalDate,
): boolean {
  if (isSetAsideToday(snapshot, pause, date) || snapshot.headline.kind === "paused") return false;
  if (snapshot.streak.todayStatus === "done") return true;
  const kind = snapshot.headline.kind;
  if (kind === "at_risk" || kind === "make_up_open") return true;
  return kind === "empty" && days.some((day) => RECITED.has(day.status));
}

function mod(value: number, by: number): number {
  return ((value % by) + by) % by;
}

function keptByBackoff(level: BackoffLevel, date: LocalDate, weekday: number, weekStart: number): boolean {
  if (level === 0) return true;
  if (level === 1) return mod(diffDays(BACKOFF_EPOCH, date), 2) === 0;
  return weekday === weekStart;
}

function plusMinutes(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE);
}

function later(a: Date, b: Date): Date {
  return a.getTime() >= b.getTime() ? a : b;
}

/**
 * 3.6: the quiet night of a date's morning (last night's R to W) and of its evening (from tonight's
 * R). Nothing the planner places fires inside it; times the user chose are exempt.
 */
export function inQuietNight(times: EngagementTimes, at: Date): boolean {
  const ms = at.getTime();
  return (ms >= times.sleptAt.getTime() && ms < times.wokeAt.getTime()) || ms >= times.sleepAt.getTime();
}

/** 2.8.1: Later may come at `at` on `date`: outside the quiet night and no later than R_day − 30 min. */
export function laterFitsAt(times: EngagementTimes, at: Date): boolean {
  return (
    !inQuietNight(times, at) && at.getTime() <= plusMinutes(times.sleepDayAt, -LATER_BEFORE_SLEEP_MINUTES).getTime()
  );
}

/** The 2.3 clock input for a planner input: the reminder anchors plus the sleep time. */
export function engagementClockOf(input: PlannerInput): EngagementClockInput {
  const base: EngagementClockInput = {
    clock: input.clock,
    prayers: input.prayers,
    anchor: input.prefs.anchor,
    reviewAnchor: input.prefs.reviewAnchor,
    ramadanAnchor: input.prefs.ramadanAnchor,
    isRamadan: input.isRamadan,
    sleepMinutes: input.sleepMinutes ?? DEFAULT_SLEEP_MINUTES,
    nightSitterStartMinutes: input.nightSitterStartMinutes ?? null,
    ...(input.learnedEveningStart ? { learnedEveningStart: input.learnedEveningStart } : {}),
    ...(input.fadeUsualStart ? { fadeUsualStart: input.fadeUsualStart } : {}),
  };
  const offset = input.learnedOffsetMinutes ?? 0;
  return offset > 0 ? { ...base, shiftAnchor: anchorShift(base, offset) } : base;
}

/** 2.8.1, for the "Later" action and request: Later fits at `at` on `date` under this input. */
export function remindLaterFits(input: PlannerInput, date: LocalDate, at: Date): boolean {
  return laterFitsAt(engagementTimes(engagementClockOf(input), date), at);
}

/** 2.5.1: the evening family for a kind. */
const KIND_FAMILY: Readonly<Record<EveningKind, TemplateFamily>> = {
  firstWeek: "firstWeekEvening",
  calm: "calm",
  streakStake: "streakEvening",
  buddy: "buddyEvening",
  milestone: "milestone",
  month: "monthEvening",
  graceStake: "graceStake",
  gain: "gain",
};

/** The kind an evening cue was sent under, read back from its template's family. */
function kindOfFamily(family: TemplateFamily | undefined): EveningKind | null {
  switch (family) {
    case "firstWeekEvening":
      return "firstWeek";
    case "calm":
      return "calm";
    case "streakEvening":
      return "streakStake";
    case "milestone":
      return "milestone";
    case "monthEvening":
      return "month";
    case "buddyEvening":
      return "buddy";
    case "graceStake":
      return "graceStake";
    case "gain":
      return "gain";
    default:
      return null;
  }
}

/** Wird-type candidates that count as the morning cue for the 3-hour spacing (3.4). */
function isEveningSpaced(type: string): boolean {
  return type === "streak_at_risk";
}

/** The surah a date's lines may name, with its first due page and page count when known (GR1-05). */
function dueVars(facts: ReminderFactValues): TemplateVars {
  if (facts.surah === undefined) return {};
  if (facts.page === undefined || facts.pages === undefined) return { surah: facts.surah };
  return { surah: facts.surah, page: facts.page, pageCount: facts.pages };
}

/**
 * Spec 3. Plans every reminder for the next 14 local days from habit state, preferences and what
 * already fired. Pure: the platform adapter schedules the result.
 *
 * Rules: nothing on a day already done, excused, paused or a rest day (3.3); the quiet night from R
 * to W except times the user chose (3.6); every slot inside its own date (NOT-06); the evening cue at
 * V worded by its evening kind (2.5.1); the bedtime reminder at L only when the streak itself is at
 * stake, at most twice in 7 days (3.5); earn-back once on window day 1 after the cutoff, then the
 * earn-back day lines (3.2); spacing and collisions by priority (3.4); the 3.5 caps; back-off
 * (NOT-09); LS-1's tapering start (2.6); follow-up skip rules (NOT-05b); template choice without
 * repeats (NOT-12). The optional review reminder (REMIND-07) follows its own rules: see its slot below.
 */
export function planNotifications(input: PlannerInput): PlanResult {
  const { now, clock, prefs } = input;
  if (!prefs.enabled) return { slots: [], skipped: [], evenings: [], cheerPlaced: false, lifecycle: null };
  const today = clock.dateOf(now);
  const horizon = input.horizonDays ?? PLAN_HORIZON_DAYS;
  // One clock for both: the anchor with its learned shift (3.8) and the 2.3 times.
  const clockInput = engagementClockOf(input);
  const dayTimesInput: DayTimesInput = clockInput;
  const timesCache = new Map<LocalDate, ReminderDayTimes>();
  const timesFor = (date: LocalDate) => {
    if (!timesCache.has(date)) timesCache.set(date, buildDayTimes(dayTimesInput, date));
    return timesCache.get(date)!;
  };
  const engagementCache = new Map<LocalDate, EngagementTimes>();
  const engagementFor = (date: LocalDate) => {
    if (!engagementCache.has(date)) engagementCache.set(date, engagementTimes(clockInput, date));
    return engagementCache.get(date)!;
  };
  // The history is settled once; every slot below projects from that summary.
  const project = createHabitProjector(input, today);
  const rules = input.habit.rules ?? DEFAULT_HABIT_RULES;
  const profile: EngagementProfile = input.profile ?? "self";
  const child = profile === "child";
  const unit = input.planUnit ?? "page";
  const streakShown = input.showStreak !== false;
  // LR-6: the minimum that keeps each date, lighter on a lighter week's dates.
  const minimumAt = (date: LocalDate) => minimumOn(input.minimum, input.lighter, date);
  const stepVars: TemplateVars = {
    zayt: input.showZayt && input.zaytTalks !== false ? 1 : undefined,
    streakShown: streakShown ? 1 : undefined,
    hasPlan: input.habit.hasPlan ? 1 : undefined,
    adult: child ? undefined : 1,
    multiDevice: input.multiDevice ? 1 : undefined,
  };
  // Lifetime and gaps read the stored days: reuse the projector's storedDays map instead of rebuilding.
  const storedDays = project.storedDays;
  // Pre-index sorted wird dates once so lifetimeWirdDays/lastWirdDay queries are O(log D) instead of O(D) per slot.
  const sortedWirdDates: LocalDate[] = [];
  for (const [d, day] of storedDays) {
    if (isWirdDay(day)) sortedWirdDates.push(d);
  }
  sortedWirdDates.sort();
  const countWirdThrough = (through: LocalDate): number => {
    let lo = 0;
    let hi = sortedWirdDates.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedWirdDates[mid] <= through) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const lastWirdThrough = (through: LocalDate): LocalDate | null => {
    const count = countWirdThrough(through);
    return count > 0 ? sortedWirdDates[count - 1] : null;
  };
  // 3.9: the premise arcs read the lifetime tier before the date (D-57); `!ramadan` lines read Ramadan.
  // GR2-01: one step per date on every surface. Today's is describeStep's (Home's), later dates'
  // forecastStep's; a step with no amount (nothing due, a failed read) falls back to the minimum,
  // as Home's card does.
  const todayStep = input.todayStep ?? null;
  const sharedVars = (date: LocalDate): TemplateVars => {
    const prior = addDays(date, -1);
    const factsForDate = input.facts(date);
    return {
      ...stepVars,
      step: encodeStep(
        stepAmountOn({
          date,
          today,
          todayStep,
          plan: input.forecastPlan ?? null,
          minimum: minimumAt(date),
          unit,
          facts: factsForDate,
          hasMemorized: input.hasMemorized ?? true,
        }),
      ),
      makeUpStep: encodeStep(makeUpStep(minimumAt(date), minimumAt(addDays(date, 1)), unit)),
      ...(date === today && input.revisionToday ? { hz: 1, fullStep: encodeStep(input.revisionToday) } : {}),
      ...dueVars(factsForDate),
      lifetimeTier: lifetimeTier(countWirdThrough(prior)),
      ramadan: input.isRamadan(date) ? 1 : undefined,
    };
  };
  const restOn = (date: LocalDate) => isRestDay(input.habit.rest ?? null, date);
  // 3.3 `L3+`: lines about the record need 8 wird days before the date (the LS-3 entry).
  const historyVars = (date: LocalDate): TemplateVars => {
    const count = countWirdThrough(addDays(date, -1));
    return {
      lifetime: count >= 3 ? count : undefined,
      l3: hasBuildingHistory(count) ? 1 : undefined,
    };
  };
  const streakDays = (length: number) => (streakShown && length >= 1 ? length : undefined);
  const tomorrowCutoff = (date: LocalDate) => (input.prayers(addDays(date, 1)) ? "dhuhr" : "12:30");
  // Facts read every settled day (WP-02); pre-summarize settled history before the projector's cut
  // once so every slot only walks the projector's small window.
  const earlierHistory = summarizeFactsHistory(
    project.earlierSettledDays,
    project.windowCut,
    rules,
    project.earlierSettledMap,
  );
  const stateMemo = new Map<
    string,
    { facts: EngagementFacts; month: MonthGoal | null; settledMap: ReadonlyMap<LocalDate, HabitDay> }
  >();
  const projectionMemo = new WeakMap<
    ReturnType<HabitProjector>,
    { facts: EngagementFacts; month: MonthGoal | null; settledMap: ReadonlyMap<LocalDate, HabitDay> }
  >();
  const stateAt = (date: LocalDate, at: Date) => {
    // From V to L nothing settles (yesterday's make-up closed at C, before V), so the bedtime
    // reminder reads the evening's facts.
    const V = engagementFor(date).eveningAt;
    const instant =
      V && at.getTime() >= V.getTime() && at.getTime() <= engagementFor(date).sleepDayAt.getTime() ? V : at;
    const key = `${date}|${instant.getTime()}`;
    const known = stateMemo.get(key);
    if (known) return known;
    const projection = project(date, instant);
    const byProj = projectionMemo.get(projection);
    if (byProj) {
      stateMemo.set(key, byProj);
      return byProj;
    }
    const windowDays = project.windowDays(date, instant);
    const settled = windowDays !== null ? [] : project.settledDays(date, instant);
    const settledMap = windowDays !== null ? overlayDayMap(earlierHistory.dayMap, windowDays) : toDayMap(settled);
    // 2.4 monthGoal: projection.days holds the earliest day, first wird day, and every day in the
    // last 32 days + window, which covers any Gregorian/Hijri month containing `date` without
    // allocating a full-history array per slot.
    const month =
      input.monthGoal?.(
        windowDays !== null ? projection.days : settled,
        date,
        projection.snapshot.streak.makeUpPending ? addDays(date, -1) : null,
      ) ?? null;
    const facts = deriveFacts({
      days: settled,
      earlierHistory: windowDays !== null ? earlierHistory : undefined,
      windowDays: windowDays ?? undefined,
      snapshot: projection.snapshot,
      grace: projection.grace,
      rules,
      setupDate: input.setupDate ?? null,
      profile,
      showStreak: streakShown,
      minimum: minimumAt(date),
      restDay: restOn(date),
      restDays: restOn,
      multiDevice: input.multiDevice ?? false,
      monthGoal: monthGoalFact(month),
      buddyKeptToday: date === today && Boolean(input.buddy),
    });
    const state = { facts, month, settledMap };
    projectionMemo.set(projection, state);
    stateMemo.set(key, state);
    return state;
  };
  const factsAt = (date: LocalDate, at: Date): EngagementFacts => stateAt(date, at).facts;
  const deadlineAt = (date: LocalDate, facts: EngagementFacts, evening: EveningKind | null, at: Date): RealDeadline =>
    realDeadline({ facts, times: engagementFor(date), yesterday: engagementFor(addDays(date, -1)), evening, now: at });
  // 2.3: when R is after midnight, the night until W belongs to yesterday, so no line says "today"
  // before W. With R before midnight the day changes at midnight as usual.
  const awakeAt = (date: LocalDate, at: Date): TemplateVars => {
    const times = engagementFor(date);
    const afterMidnight = times.sleptAt.getTime() > clock.at(date, 0).getTime();
    return { awake: !afterMidnight || at.getTime() >= times.wokeAt.getTime() ? 1 : undefined };
  };

  // 2.5.1: the kinds of earlier evenings, from the evening cues that went out, then the kinds this
  // plan chose for its earlier dates. They feed the 4-in-7 and 2-in-7 caps and the repeat rule.
  const eveningKinds = new Map<LocalDate, EveningKind>();
  for (const item of input.delivered) {
    if (item.type !== "streak_at_risk") continue;
    const kind = kindOfFamily(templateById(item.templateId)?.family);
    if (kind) eveningKinds.set(item.localDate, kind);
  }
  for (const [date, kind] of input.pastEvenings ?? []) if (date < today) eveningKinds.set(date, kind);
  const historyFor = (date: LocalDate): EveningHistory =>
    Array.from({ length: 7 }, (_, index) => eveningKinds.get(addDays(date, index - 7)) ?? null);
  const evenings: PlannedEvening[] = [];
  // 3.5: bedtime reminders delivered or planned, by date.
  const bedtimeDates = new Set(
    input.delivered.filter((item) => item.type === "late_reminder").map((item) => item.localDate),
  );
  const elsewhere = input.elsewhere !== null && input.elsewhere !== undefined;
  // D-59: only the reminder device plans the wird reminders.
  const planWird = input.reminderDevice !== false;
  const seasonOf = (date: LocalDate): Season | null =>
    input.seasonOn ? input.seasonOn(date) : input.isRamadanStart(date) ? "ramadan" : null;
  let todayLifecycle: LifecycleState | null = null;
  // 3.11: the landmarks read the gap a date would have with no wird day before it, the adjusted
  // Hijri date and the setup anniversary (the first wird day when no setup date is stored). A
  // 1 Ramadan invitation counts as that week's re-entry invitation.
  const shown = input.late?.length ? [...input.delivered, ...input.late] : input.delivered;
  const shownByDate = new Map<LocalDate, DeliveredReminder[]>();
  for (let i = 0; i < shown.length; i++) {
    const item = shown[i];
    let list = shownByDate.get(item.localDate);
    if (!list) {
      list = [];
      shownByDate.set(item.localDate, list);
    }
    list.push(item);
  }
  const deliveredTypeDates = new Set<string>();
  for (let i = 0; i < input.delivered.length; i++) {
    const item = input.delivered[i];
    deliveredTypeDates.add(`${item.type}|${item.localDate}`);
  }
  const firstWirdDay = sortedWirdDates.length > 0 ? sortedWirdDates[0] : null;
  const gapCache = new Map<LocalDate, number | null>();
  const landmarkContext = {
    gapOn: (date: LocalDate) => {
      if (gapCache.has(date)) return gapCache.get(date) ?? null;
      const value = gapBeforeKnownLast(storedDays, lastWirdThrough(addDays(date, -1)), date, restOn);
      gapCache.set(date, value);
      return value;
    },
    hijri: input.hijri ?? (() => null),
    setupDate: input.setupDate ? setupDateOf(input.setupDate, input.habit.days) : firstWirdDay,
    weekStart: input.weekStart,
    seasonOn: (date: LocalDate) => {
      const season = planWird && prefs.types.comeback ? seasonOf(date) : null;
      return season === "ramadan" || season === "dhulHijjah";
    },
  };

  const candidates: Candidate[] = [];
  const skipped: SkippedSlot[] = [];
  const once = (type: NotificationType, from: LocalDate, to: LocalDate) =>
    input.delivered.some((item) => item.type === type && item.localDate >= from && item.localDate <= to) ||
    candidates.some((item) => item.type === type && item.localDate >= from && item.localDate <= to);

  for (let offset = 0; offset < horizon; offset += 1) {
    const date = addDays(today, offset);
    const times = timesFor(date);
    const day = engagementFor(date);
    const weekday = clock.weekdayOf(date);
    const base = sharedVars(date);
    // A slot at a time the user chose (the anchor, the second sitting) finds them awake, so its lines
    // may say "today" even before W.
    const slotVars = (vars: TemplateVars, at: Date, chosen: boolean): TemplateVars => ({
      ...vars,
      ...partOfDay(clock, at),
      ...(chosen ? { awake: 1 } : awakeAt(date, at)),
    });
    const add = (candidate: Omit<Candidate, "localDate" | "times">) =>
      candidates.push({
        ...candidate,
        vars: slotVars(candidate.vars, candidate.at, candidate.exemptQuiet),
        localDate: date,
        times,
      });

    // Friday al-Kahf: opt-in, independent of the wird, stopped only by a pause (STR-13). LS-E keeps it,
    // since it is not about the wird.
    if (prefs.types.friday_kahf && weekday === 5 && project(date, times.kahfAt).snapshot.headline.kind !== "paused") {
      add({
        type: "friday_kahf",
        at: times.kahfAt,
        vars: {},
        route: "kahf",
        priority: PRIORITY.kahf,
        exemptQuiet: false,
        backoff: false,
        bucket: "extra",
      });
    }
    // LS-E (2.6): someone who keeps the wird elsewhere gets nothing about it but their own Later.
    if (elsewhere) continue;

    // Morning slot: one of make-up, earn-back, grace note, wird reminder, comeback or season.
    const morning = project(date, times.anchorAt);
    const headline = morning.snapshot.headline;
    const length = morning.snapshot.streak.length;
    const prayerVar = prefs.anchor.kind === "prayer" && !times.ramadanAnchor ? prefs.anchor.prayer : undefined;
    const wirdVars: TemplateVars = {
      ...base,
      days: streakDays(length),
      nextDays: streakShown && length >= 1 ? length + 1 : undefined,
      ...historyVars(date),
      prayer: prayerVar,
    };
    // 2.6: the day's lifecycle state, from the facts at the anchor.
    const morningState = stateAt(date, times.anchorAt);
    const morningFacts = morningState.facts;
    const lifecycle = lifecycleOf({
      facts: morningFacts,
      days: morningState.settledMap,
      hasPlan: input.habit.hasPlan ?? false,
      startSince: input.startSince ?? null,
      restDays: restOn,
    }).state;
    if (date === today) todayLifecycle = lifecycle;

    // 3.11, 8.2.15: 1 Ramadan (LS-8 to LS-10) and 1 Muharram (LS-10) bring one season invitation
    // within a year of the last wird day, in place of that morning's wird-type cue (3.4). It follows
    // the comeback switch, which it replaced for the Ramadan invitation. The Ramadan line offers a
    // "way back", so someone who never had a wird day gets only Muharram's line, worded as a start.
    const season = seasonOf(date);
    const lastWird = lastWirdThrough(addDays(date, -1));
    const awaySince = lastWird ?? input.startSince ?? null;
    const seasonDue =
      planWird &&
      prefs.types.comeback &&
      season !== null &&
      SEASON_STATES[season].includes(lifecycle) &&
      !((season === "ramadan" || season === "dhulHijjah") && lastWird === null) &&
      awaySince !== null &&
      diffDays(awaySince, date) <= SEASON_WITHIN_DAYS &&
      !isCoveredToday(morning.snapshot) &&
      !isSetAsideToday(morning.snapshot, input.habit.pause, date) &&
      morning.snapshot.headline.kind !== "paused";
    if (seasonDue) {
      add({
        type: "season",
        family: "season",
        at: times.anchorAt,
        vars: { ...base, season },
        // 7.4: the tap opens Home, whose welcome back opens the step.
        route: "home",
        priority: PRIORITY.season,
        exemptQuiet: true,
        backoff: false,
        bucket: "extra",
        morning: true,
      });
    }
    // Slots at the anchor come at the time the user chose for reminders (3.6), so the quiet night,
    // which keeps unasked-for messages out of the night, does not apply to them. Otherwise an anchor
    // such as 90 minutes after Isha could never fire.
    const morningCandidate = (
      candidate: Omit<
        Candidate,
        "localDate" | "times" | "at" | "route" | "priority" | "exemptQuiet" | "bucket" | "morning"
      > &
        Partial<Pick<Candidate, "route" | "priority">>,
    ) =>
      add({
        at: times.anchorAt,
        route: "wird",
        priority: PRIORITY.morning,
        exemptQuiet: true,
        bucket: "wird",
        morning: true,
        ...candidate,
      });

    // 3.2: the make-up reminder comes at the anchor, or 90 minutes before the cutoff when that is earlier.
    const cutoffAt = makeUpCutoff(input, addDays(date, -1));
    const leadAt = plusMinutes(cutoffAt, -MAKE_UP_LEAD_MINUTES);
    const makeUpAt = leadAt.getTime() < times.anchorAt.getTime() ? leadAt : times.anchorAt;
    const makeUp = project(date, makeUpAt).snapshot;
    // 3.2: earn-back on window day 1 comes at max(C + 30 min, A).
    const earnBackAt = later(plusMinutes(cutoffAt, EARN_BACK_AFTER_CUTOFF_MINUTES), times.anchorAt);
    const earnBackOpenCandidate = () => {
      const state = project(date, earnBackAt);
      const open = state.snapshot.headline;
      if (open.kind !== "earn_back" || open.earnBack.windowStart !== date || isCoveredToday(state.snapshot)) return;
      if (!prefs.types.earnback_open || once("earnback_open", open.earnBack.windowStart, open.earnBack.windowEnd))
        return;
      const todayFull = state.days.some((item) => item.localDate === date && item.fullMet);
      const path = earnBackPath(open.earnBack, date, state.snapshot.streak.doneToday, todayFull);
      if (!path) return;
      const atAnchor = earnBackAt.getTime() === times.anchorAt.getTime();
      add({
        type: "earnback_open",
        at: earnBackAt,
        vars: {
          ...base,
          days: streakDays(open.earnBack.brokenLength),
          path: path.key,
          pathWeekday: path.weekdayDate ?? undefined,
        },
        route: "home",
        priority: PRIORITY.earnBack,
        exemptQuiet: atAnchor,
        backoff: false,
        bucket: "wird",
        morning: atAnchor,
      });
    };

    // Home shows yesterday's open make-up even on an excused or paused day, but a reminder to recite
    // today would press on a day the user set aside, so it is not sent then. A day already done is
    // not set aside: another device may have recorded it while yesterday is still makeable here.
    // Once the cutoff has passed nothing can be made up, so a make-up alarm the OS delivers late is
    // not kept as a slot whose time merely passed (reconcileReminders); the projection at the slot's
    // own time still shows the window open.
    // A planned make-up reminder with the grace lines, which the grace note folds into (8.2.7).
    let graceMakeUpPlanned = false;
    // With a season invitation due, the morning cue below is planned as its fallback (3.4).
    const beforeMorning = candidates.length;
    if (
      planWird &&
      makeUp.headline.kind === "make_up_open" &&
      input.now.getTime() < cutoffAt.getTime() &&
      !isSetAsideToday(makeUp, input.habit.pause, date) &&
      prefs.types.makeup_window
    ) {
      const facts = factsAt(date, makeUpAt);
      const deadline = deadlineAt(date, facts, null, makeUpAt);
      const atAnchor = makeUpAt.getTime() === times.anchorAt.getTime();
      graceMakeUpPlanned = facts.afterDeadline === "grace";
      add({
        type: "makeup_window",
        at: makeUpAt,
        vars: {
          ...base,
          days: streakDays(makeUp.streak.length),
          cutoff: times.prayerTimesSet ? "dhuhr" : "12:30",
          // 8.2.6: a held grace day covers yesterday if it is not made up, so the grace lines apply.
          graceCovers: facts.afterDeadline === "grace" ? 1 : undefined,
          // P-04: the streak ending is named only from C − 90 min, and the grace stake only in make-up.
          lossWords: deadline.lossWords ? 1 : undefined,
          graceStakeWords: deadline.graceStakeWords ? 1 : undefined,
          restart: facts.afterDeadline === "restart" ? 1 : undefined,
          hold: facts.afterDeadline === "hold" ? 1 : undefined,
        },
        route: "wird",
        priority: PRIORITY.morning,
        exemptQuiet: atAnchor,
        backoff: true,
        bucket: "wird",
        morning: true,
      });
    } else if (planWird && !isCoveredToday(morning.snapshot)) {
      if (headline.kind === "earn_back") {
        // Window day 1 gets its one note below; days 2 and 3 the earn-back day lines.
        if (headline.earnBack.windowStart !== date && prefs.types.wird_reminder) {
          // 3.2: window days 2 and 3 get the earn-back day lines in the morning slot.
          const todayFull = morning.days.some((item) => item.localDate === date && item.fullMet);
          const path = earnBackPath(headline.earnBack, date, morning.snapshot.streak.doneToday, todayFull);
          if (path) {
            morningCandidate({
              type: "wird_reminder",
              family: "earnBackDay",
              vars: {
                ...base,
                path: path.key,
                pathWeekday: path.weekdayDate ?? undefined,
                dayOrd: diffDays(headline.earnBack.windowStart, date) + 1,
              },
              backoff: false,
            });
          }
        }
      } else if (headline.kind === "start" || headline.kind === "empty") {
        // LS-1 (2.6): nothing has counted yet, so the morning reminder is the first wird (8.2.2),
        // tapering to a stop note on day 28.
        const dayNumber = diffDays(input.startSince ?? today, date) + 1;
        if (dayNumber === START_STOP_DAY) {
          // The stop note's tap opens the first step, as the start reminders did; with nothing to
          // start, the resolver opens Home.
          morningCandidate({
            type: "quiet_notice",
            family: "quiet",
            vars: { ...base, occasion: "stopStart" },
            route: "wird",
            backoff: false,
          });
        } else if (prefs.types.wird_reminder && startDayKept(dayNumber)) {
          morningCandidate({ type: "wird_reminder", family: "start", vars: wirdVars, backoff: true });
        }
      } else if (headline.kind === "at_risk" || headline.kind === "make_up_open") {
        if (prefs.types.wird_reminder) {
          const morningLine = morningLineOf(lifecycle, morningFacts);
          const vars: TemplateVars = { ...wirdVars, ...morningLine.vars };
          const usable = hasTemplate("wird_reminder", morningLine.family, slotVars(vars, times.anchorAt, true));
          morningCandidate({
            type: "wird_reminder",
            family: usable ? morningLine.family : "wird",
            vars: usable ? vars : wirdVars,
            backoff: true,
          });
        }
      } else if (prefs.types.comeback && lifecycle !== "LS-10") {
        // 3.11: the comeback ladder by the gap, then the landmarks to day 119 and the stop note.
        // LS-10 (2.6, 3.3) gets the season invitations only, sent above when one is due.
        // 3.10: weekly back-off keeps a ladder note or landmark on the week-start day only; when
        // the week's one falls later, the week-start day carries a stand-in sent only then.
        const own = comebackStep(date, landmarkContext);
        const step = own ?? weeklyFallbackOn(date, landmarkContext);
        const weekly: Candidate["weekly"] = own === null ? "fallback" : step?.kind === "stop" ? undefined : "thin";
        if (step?.kind === "note") {
          morningCandidate({
            type: "comeback",
            vars: {
              ...base,
              ...historyVars(date),
              // 8.2.11 `best` and `longest ≥ 7`: the best streak, unless it is the run that just ended.
              best: morningFacts.bestNotJustEnded ? 1 : undefined,
              longestDays: streakShown && morningFacts.longest >= 7 ? morningFacts.longest : undefined,
            },
            family: step.family,
            backoff: step.backoff,
            weekly: step.backoff ? undefined : weekly,
            // 7.4: after 7 or more days away the tap opens Home, whose welcome back opens the step.
            route: step.family === "comebackShort" ? "wird" : "home",
          });
        } else if (step?.kind === "landmark") {
          morningCandidate({
            type: "comeback",
            family: "landmark",
            vars: { ...base, ...landmarkVars(step.landmark) },
            backoff: false,
            weekly,
            route: "home",
          });
        } else if (step?.kind === "stop") {
          // 3.10: LS-8 day 119, the stop note in the plain voice; only season invitations follow.
          morningCandidate({
            type: "quiet_notice",
            family: "quiet",
            vars: { ...base, occasion: "stop" },
            backoff: false,
            route: "home",
          });
        }
      }
    }
    if (seasonDue) {
      for (let index = beforeMorning; index < candidates.length; index += 1) {
        candidates[index] = { ...candidates[index], seasonFallback: true };
      }
    }

    // 8.2.7 (D12): the grace note comes the day the grace day settles, at max(C + 30 min, A), so its
    // "yesterday" is the grace day and today's step is still ahead; it no longer waits for the next
    // morning. A make-up morning whose grace lines said a grace day would cover yesterday already
    // carried the news, so no second note follows it: one already shown is checked here, whatever
    // the time of this plan, and one still planned folds the note away in the day pass below, which
    // keeps the note when the make-up reminder itself is dropped. The tap opens today's step.
    const graceAt = later(plusMinutes(cutoffAt, EARN_BACK_AFTER_CUTOFF_MINUTES), times.anchorAt);
    const shownOnDate = shownByDate.get(date);
    const graceShown = shownOnDate
      ? shownOnDate.some((item) => item.type === "makeup_window" && saidGraceCovers(item))
      : false;
    if (planWird && prefs.types.grace_used && !graceShown) {
      const graced = project(date, graceAt).snapshot;
      const graceDay = addDays(date, -1);
      const atAnchor = graceAt.getTime() === times.anchorAt.getTime();
      const vars: TemplateVars = {
        ...base,
        days: streakDays(graced.streak.length),
        // "Grace days left: {{g}}" only while one is left (GR1-03); the other grace lines remain.
        g: graced.graceHeld >= 1 ? graced.graceHeld : undefined,
        graceYesterday: 1,
      };
      if (
        graced.headline.kind === "at_risk" &&
        graced.recentGraceDay === graceDay &&
        !isCoveredToday(graced) &&
        !isSetAsideToday(graced, input.habit.pause, date) &&
        !once("grace_used", date, date) &&
        hasTemplate("grace_used", "graceUsed", slotVars(vars, graceAt, atAnchor))
      ) {
        add({
          type: "grace_used",
          at: graceAt,
          vars,
          route: "wird",
          priority: PRIORITY.grace,
          exemptQuiet: atAnchor,
          backoff: false,
          bucket: "wird",
          morning: atAnchor,
        });
      }
    }

    // The earn-back window opens when yesterday's make-up closes unmade with no grace day to cover
    // it: one note on window day 1. Other mornings cannot open one, so they are not projected again.
    if (
      planWird &&
      (headline.kind === "earn_back" || (makeUp.headline.kind === "make_up_open" && makeUp.graceHeld === 0))
    ) {
      earnBackOpenCandidate();
    }

    // Evening at V (2.3, 2.5.1): an open evening with a run of 2 or more, or a first-week evening,
    // worded by its evening kind. V is dropped within 3 hours of this date's morning cue on either
    // side (3.4): one planned above or one already shown. A date with no morning cue near V, such as
    // the wird reminder turned off or a make-up morning at C − 90, keeps its evening. A dropped
    // evening records no kind, so the evening history holds only evenings that can be sent.
    // After the fade (D-49) the cue comes at F instead, and today only while no session has started.
    const V = eveningCueAt(day);
    const fadeSkip = day.fallbackAt !== null && date === today && input.sessionStartedToday === true;
    if (V && fadeSkip) skipped.push({ type: "streak_at_risk", localDate: date, at: V, reason: "state_changed" });
    if (planWird && prefs.types.streak_at_risk && V && !fadeSkip) {
      const projected = project(date, V).snapshot;
      if (projected.headline.kind === "at_risk") {
        const facts = factsAt(date, V);
        const month = stateAt(date, V).month;
        const nearMorning = (at: Date) => Math.abs(at.getTime() - V.getTime()) < WIRD_SPACING_MINUTES * MINUTE;
        // A grace note that folds into the make-up reminder is not this date's morning cue.
        const folded = (item: Candidate) => graceMakeUpPlanned && item.type === "grace_used";
        const morningNear =
          candidates.some((item) => item.localDate === date && item.morning && !folded(item) && nearMorning(item.at)) ||
          (shownOnDate ? shownOnDate.some((item) => shownMorning(item) && nearMorning(item.at)) : false);
        // D-63: under the accepted evening-only plan the evening is the day's one cue, so it comes from
        // a run of 1 and the day after a fresh start is not left without one. A morning reminder turned
        // off any other way keeps 3.3's run of 2.
        const eveningRun = input.eveningOnlyPlan === true && !prefs.types.wird_reminder ? 1 : 2;
        const eveningDue = facts.dayOpen && (runLength(projected) >= eveningRun || facts.firstWeekEvening);
        if (eveningDue && morningNear) {
          skipped.push({ type: "streak_at_risk", localDate: date, at: V, reason: "merged" });
        } else if (eveningDue) {
          const kind = eveningKind(
            { ...facts, calmEvenings: input.calmEveningsOn?.(date) ?? input.calmEvenings ?? false },
            historyFor(date),
          );
          if (kind) {
            eveningKinds.set(date, kind);
            evenings.push({ localDate: date, kind, stake: facts.stake });
            const deadline = deadlineAt(date, facts, kind, V);
            const vars: TemplateVars = {
              ...base,
              days: streakDays(facts.streak),
              nextDays: streakShown && facts.streak >= 1 ? facts.streak + 1 : undefined,
              ...historyVars(date),
              g: facts.graceHeld >= 1 ? facts.graceHeld : undefined,
              cutoff: tomorrowCutoff(date),
              dayOrd: kind === "firstWeek" ? facts.wirdDayNumber : undefined,
              first: facts.firstRun && facts.consecutivePractice ? 1 : undefined,
              one: unit === "page" && minimumAt(date).pages === 1 ? 1 : undefined,
              kDays: kind === "milestone" ? facts.milestoneIn : undefined,
              milestoneDays: kind === "milestone" && facts.milestoneKind === "streak" ? facts.nextMilestone : undefined,
              lifetimeMilestone:
                kind === "milestone" && facts.milestoneKind === "lifetime" ? facts.nextLifetimeMilestone : undefined,
              graceStakeWords: deadline.graceStakeWords ? 1 : undefined,
              // 8.2.4 month evening: the ring's need, count and target.
              needDays: kind === "month" && month ? month.need : undefined,
              count: kind === "month" && month ? month.count : undefined,
              target: kind === "month" && month ? month.target : undefined,
              // D-51 buddy evening: the linked person's name, and the days kept together when shown.
              buddy: kind === "buddy" ? input.buddy?.name : undefined,
              togetherDays: kind === "buddy" ? (input.buddy?.togetherDays ?? undefined) : undefined,
            };
            // A kind whose lines all need a value this date lacks falls back to the gain lines.
            const family = KIND_FAMILY[kind];
            const usable = hasTemplate("streak_at_risk", family, slotVars(vars, V, false)) ? family : "gain";
            add({
              type: "streak_at_risk",
              at: V,
              vars,
              family: usable,
              route: "wird",
              priority: PRIORITY.evening,
              exemptQuiet: false,
              backoff: true,
              bucket: "wird",
            });
          }
        }
      }
    }

    // REMIND-07: the second sitting for review, only while review is left. It is not a wird reminder, so
    // it stays due after today's minimum. It must come after the main sitting on the same date, and it
    // comes at the time the user chose, so the quiet night does not apply. Ignoring it never raises back-off.
    const reviewAt = times.reviewAt;
    if (
      prefs.reviewAnchor &&
      reviewAt &&
      reviewFitsDay(clock, date, times.anchorAt, reviewAt) &&
      input.reviewLeft?.(date)
    ) {
      const review = project(date, reviewAt);
      if (reviewSittingGate(review.snapshot, review.days, input.habit.pause, date)) {
        add({
          type: "review_reminder",
          at: reviewAt,
          // Only today's review is known; a later date's copy says "if you have review left".
          vars: { ...base, reviewLeft: date === today ? 1 : undefined },
          route: "wird",
          priority: PRIORITY.review,
          exemptQuiet: true,
          backoff: true,
          bucket: "extra",
        });
      }
    }

    // Bedtime at L (2.3, 3.3, 3.5): opt-in, only when the streak itself is at stake (no grace day
    // covers tonight), never for a child, at most twice in any 7 days. Planning within 15 minutes
    // of L schedules no new one for today, but keeps one already set.
    const L = day.bedtimeAt;
    if (planWird && prefs.types.late_reminder && !child) {
      const lateDay = project(date, L).snapshot;
      if (lateDay.headline.kind === "at_risk" && lateDay.streak.length >= 2) {
        const facts = factsAt(date, L);
        const deadline = deadlineAt(date, facts, eveningKinds.get(date) ?? null, L);
        const recent = Array.from({ length: 6 }, (_, index) => addDays(date, index - 6)).filter((item) =>
          bedtimeDates.has(item),
        );
        if (facts.stake === "streak" && deadline.bedtime && recent.length < BEDTIME_PER_WEEK) {
          bedtimeDates.add(date);
          const keepOnly = date === today && now.getTime() >= plusMinutes(L, -BEDTIME_KEEP_ONLY_MINUTES).getTime();
          add({
            existingOnly: keepOnly || undefined,
            type: "late_reminder",
            at: L,
            vars: {
              ...base,
              days: streakDays(facts.streak),
              cutoff: tomorrowCutoff(date),
              lossWords: deadline.lossWords ? 1 : undefined,
              restart: facts.afterDeadline === "restart" ? 1 : undefined,
              hold: facts.afterDeadline === "hold" ? 1 : undefined,
            },
            route: "wird",
            priority: PRIORITY.bedtime,
            exemptQuiet: false,
            backoff: true,
            bucket: "bedtime",
          });
        }
      }
    }
  }

  const remindLater = remindLaterCandidate(input, today, timesFor, engagementFor, project, sharedVars, skipped);
  if (remindLater) remindLater.vars = { ...remindLater.vars, ...awakeAt(remindLater.localDate, remindLater.at) };
  if (remindLater) candidates.push(remindLater);

  // Timing filters. A reminder that already fired is not sent again that day, even at a new time;
  // each "Remind me in 1 hour" request is its own follow-up.
  const sent = (candidate: Candidate) =>
    candidate.type !== "remind_later" && deliveredTypeDates.has(`${candidate.type}|${candidate.localDate}`);

  // Day by day in date order: the timing filters, the Kahf merge, collisions, then the caps. A
  // reminder sent and left unanswered until a session, which replans, counts as ignored for the
  // reminders after it (NOT-09), but only one the caps keep is sent. So within a day the timing runs
  // again counting only the reminders the first pass kept, and the next day starts from the kept ones.
  const accepted: Candidate[] = [];
  let projectedIgnored = input.ignoredCount ?? null;
  // 3.10: the back-off level a quiet notice already announced; a higher one is announced once.
  let announced: BackoffLevel = input.quietAnnounced ?? input.backoff;
  const byDate = new Map<LocalDate, Candidate[]>();
  for (const candidate of [...candidates].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    let dayList = byDate.get(candidate.localDate);
    if (!dayList) {
      dayList = [];
      byDate.set(candidate.localDate, dayList);
    }
    dayList.push(candidate);
  }
  for (const date of [...byDate.keys()].sort()) {
    const dayStart = projectedIgnored;
    const dayLevel = dayStart === null ? input.backoff : backoffLevel(dayStart);
    // 3.4, 3.10: on the first day of a new back-off level the quiet notice takes the place of the
    // day's first plain reminder (a morning, comeback or no-stake evening cue still to come), so
    // the stated cadence comes before the thinning. A day with a season invitation waits.
    let notice: Candidate | null = null;
    let list = byDate.get(date)!;
    if (dayLevel > announced && !list.some((candidate) => candidate.type === "season")) {
      const index = list.findIndex(
        (candidate) =>
          candidate.at.getTime() > now.getTime() &&
          !sent(candidate) &&
          !candidate.existingOnly &&
          announceable(candidate) &&
          (candidate.weekly !== "fallback" || dayLevel === 2),
      );
      if (index >= 0) {
        const replaced = list[index];
        notice = {
          ...replaced,
          type: "quiet_notice",
          family: "quiet",
          vars: { ...replaced.vars, occasion: dayLevel === 1 ? "ease" : "weekly", weekday: input.weekStart },
          route: "home",
          backoff: false,
          weekly: undefined,
          bucket: "wird",
          seasonFallback: undefined,
        };
        list = list.map((candidate, at) => (at === index ? notice! : candidate));
      }
    }
    const shownToday = shownByDate.get(date) ?? [];
    const timeDate = (counts: (candidate: Candidate) => boolean) => {
      const timed: Candidate[] = [];
      const late: SkippedSlot[] = [];
      let projected = dayStart;
      for (const candidate of list) {
        const level = projected === null ? input.backoff : backoffLevel(projected);
        const reason =
          timingProblem(candidate, now, level, input.weekStart, clock, engagementFor(candidate.localDate)) ??
          (sent(candidate) ? "sent" : null);
        if (reason) late.push(skipOf(candidate, reason));
        else {
          timed.push(candidate);
          if (projected !== null && countedForBackoff(candidate) && counts(candidate)) projected += 1;
        }
      }
      const settle = (pool: readonly Candidate[]) => {
        const { kept: spaced, dropped: collided } = resolveCollisions(mergeKahf(pool), shownToday);
        return { collided, ...capDate(spaced, shownToday, now, clock.weekdayOf(date) === 5) };
      };
      // 8.2.7: a make-up reminder with the grace lines carries the grace news, so the grace note
      // folds into it, unless the collisions or the caps drop that make-up reminder.
      const settleFolding = (pool: readonly Candidate[]) => {
        const graceMakeUp = pool.find((candidate) => candidate.type === "makeup_window" && candidate.vars.graceCovers);
        const graceNotes = graceMakeUp ? pool.filter((candidate) => candidate.type === "grace_used") : [];
        let settled = settle(pool.filter((candidate) => !graceNotes.includes(candidate)));
        const folded: Candidate[] = [];
        if (graceMakeUp && graceNotes.length > 0 && !settled.kept.includes(graceMakeUp)) settled = settle(pool);
        else folded.push(...graceNotes);
        return { ...settled, folded };
      };
      // 3.4: a season invitation replaces the morning cue, which is kept as its fallback and sent
      // only when the collisions or the caps drop the invitation (al-Kahf takes the one extra).
      const fallbacks = timed.filter((candidate) => candidate.seasonFallback);
      const invitation = timed.find((candidate) => candidate.type === "season");
      let settled = settleFolding(timed.filter((candidate) => !candidate.seasonFallback));
      let unused = fallbacks;
      if (invitation && fallbacks.length > 0 && !settled.kept.includes(invitation)) {
        const collided = settled.collided.includes(invitation);
        settled = settleFolding(timed.filter((candidate) => candidate !== invitation));
        if (collided) late.push(skipOf(invitation, "merged"));
        else settled = { ...settled, dropped: [...settled.dropped, invitation] };
        unused = [];
      }
      for (const candidate of [...settled.folded, ...unused]) late.push(skipOf(candidate, "merged"));
      for (const candidate of settled.collided) late.push(skipOf(candidate, "merged"));
      return { skippedHere: late, kept: settled.kept, dropped: settled.dropped };
    };
    const first = timeDate(() => true);
    const firstKept = new Set(first.kept);
    const final = first.dropped.length === 0 ? first : timeDate((candidate) => firstKept.has(candidate));
    skipped.push(...final.skippedHere);
    for (const candidate of final.dropped) skipped.push(skipOf(candidate, "cap"));
    accepted.push(...final.kept);
    if (notice && final.kept.includes(notice)) announced = dayLevel;
    if (dayStart !== null) projectedIgnored = dayStart + final.kept.filter(countedForBackoff).length;
  }

  // 3.1, D-48: the escalation every surface shows at a slot's instant, for its large icon.
  const moodAt = (candidate: Candidate): RealDeadline["escalation"] => {
    const facts = factsAt(candidate.localDate, candidate.at);
    const evening = facts.dayOpen ? (eveningKinds.get(candidate.localDate) ?? null) : null;
    return deadlineAt(candidate.localDate, facts, evening, candidate.at).escalation;
  };
  // GR2-01: with nothing due in the plan (describeStep's done), Home's card names no amount unless
  // a stake line shows at that minute, and then the minimum. Today's lines follow it: no {{step}}
  // without the stake, so only lines that name no amount stay eligible (or the slot has none).
  const nothingDueToday = todayStep?.key === "done" && todayStep.step === null;
  const stepVarsAt = (candidate: Candidate): TemplateVars => {
    if (!nothingDueToday || candidate.localDate !== today || candidate.vars.step === undefined) return candidate.vars;
    const facts = factsAt(candidate.localDate, candidate.at);
    if (facts.target !== "today") return candidate.vars;
    const evening = facts.dayOpen ? (eveningKinds.get(candidate.localDate) ?? null) : null;
    if (stakeLine(deadlineAt(candidate.localDate, facts, evening, candidate.at), evening, candidate.at)) return candidate.vars;
    return { ...candidate.vars, step: undefined };
  };

  // Templates, in time order so earlier slots count toward later no-repeat checks (3.9). Each pick is
  // seeded by the install salt, the date and the slot, so a replan draws the same line.
  // Pre-resolve line history and stats once across all slots instead of re-mapping per slot.
  const lineHistory: LineUse[] = [];
  for (let i = 0; i < input.delivered.length; i += 1) {
    const item = input.delivered[i];
    lineHistory.push({ key: templateById(item.templateId)?.key ?? item.templateId, at: item.at.getTime() });
  }
  if (input.lineHistory) {
    for (let i = 0; i < input.lineHistory.length; i += 1) {
      const item = input.lineHistory[i];
      lineHistory.push({ key: templateById(item.templateId)?.key ?? item.templateId, at: item.at.getTime() });
    }
  }
  const precomputedStats = statsByTemplateKey(input.templateStats);
  const surface = input.surface ?? "notification";
  const slots: PlannedSlot[] = [];
  for (const candidate of accepted.sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const vars = stepVarsAt(candidate);
    const template = chooseTemplate({
      type: candidate.type,
      family: candidate.family,
      at: candidate.at,
      vars,
      history: EMPTY_TEMPLATE_USE,
      precomputedHistory: lineHistory,
      precomputedStats,
      random:
        input.random ??
        seededRandom(lineSeed({ salt: input.salt ?? "", surface, date: candidate.localDate, slot: candidate.type })),
      preferredId: input.preferredTemplates?.get(`${candidate.type}|${candidate.localDate}`) ?? null,
      stats: input.templateStats,
    });
    if (!template) {
      skipped.push(skipOf(candidate, "no_template"));
      continue;
    }
    lineHistory.push({ key: template.key, at: candidate.at.getTime() });
    const setVars: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(vars)) if (value !== undefined) setVars[key] = value;
    const wird = isWirdNotification(candidate.type, template.id);
    const icon = input.showZayt ? iconOf(candidate, template.family, moodAt(candidate)) : null;
    const intention = candidate.type === "wird_reminder" ? input.plannedCues?.get(candidate.localDate) : undefined;
    slots.push({
      ...(intention ? { intention } : {}),
      type: candidate.type,
      localDate: candidate.localDate,
      at: candidate.at,
      templateId: template.id,
      vars: setVars,
      route: candidate.route,
      ...(candidate.existingOnly ? { existingOnly: true } : {}),
      // 3.2 step 4: the gate on every wird-type notification but the user's own Later (2.8.1).
      ...(wird && candidate.type !== "remind_later" ? { gate: `wird:${candidate.localDate}` } : {}),
      ...(icon ? { largeIcon: icon } : {}),
      ...(intention || SENSITIVE_FAMILIES.has(template.family) ? { sensitive: true } : {}),
    });
  }

  // 3.13: in the Restricted bucket only each day's first wird-type notification is planned, since
  // Android allows about one alarm a day; the Home reliability card says why.
  if (input.standby === "restricted") {
    const cueDates = new Set<LocalDate>();
    for (let index = 0; index < slots.length; index += 1) {
      const slot = slots[index];
      if (isWirdNotification(slot.type, slot.templateId) && !cueDates.has(slot.localDate)) {
        cueDates.add(slot.localDate);
        continue;
      }
      skipped.push({ type: slot.type, localDate: slot.localDate, at: slot.at, reason: "standby" });
      slots.splice(index, 1);
      index -= 1;
    }
  }

  // 3.17: a pending cheer rides the next wird-type notification still planned today before R_day,
  // outside the quiet night and other than the merged al-Kahf, as a prefix and that slot's clause. A
  // wave with `until` may ride the next such notification on a later date, before `until` (GR1-03).
  let cheerPlaced = false;
  const cheer = input.cheer ?? null;
  const waveUntil = cheer?.until ?? null;
  if (cheer && (cheer.localDate === today || waveUntil !== null)) {
    const index = slots.findIndex((slot) => {
      if (waveUntil ? slot.at.getTime() >= waveUntil.getTime() : slot.localDate !== today) return false;
      const night = engagementFor(slot.localDate);
      return (
        !slot.existingOnly &&
        isWirdNotification(slot.type, slot.templateId) &&
        // The merged al-Kahf line names al-Kahf and opens it, so a cheer and the step clause in its
        // place would no longer match the tap (2.9.1); the cheer rides the next one.
        !isMergedKahf(slot.type, slot.templateId) &&
        slot.at.getTime() > now.getTime() &&
        slot.at.getTime() < night.sleepDayAt.getTime() &&
        !inQuietNight(night, slot.at)
      );
    });
    if (index >= 0) {
      const slot = slots[index];
      slots[index] = {
        ...slot,
        cheer: { kind: cheer.kind, buddy: cheer.buddy, clause: clauseOf(slot) },
        sensitive: true,
        ...(input.showZayt ? { largeIcon: "zayt_n_shimmer" as const } : {}),
      };
      cheerPlaced = true;
    }
  }

  const plannedEvenings = new Set(slots.filter((slot) => slot.type === "streak_at_risk").map((slot) => slot.localDate));
  return {
    slots,
    skipped,
    evenings: evenings.filter((item) => plannedEvenings.has(item.localDate)),
    cheerPlaced,
    lifecycle: todayLifecycle,
  };
}

/**
 * 3.18: families whose text stays private on a secure lock screen: make-up, grace used, earn-back,
 * comeback, returning and the buddy evening, which names a person. A cheer makes its slot sensitive too.
 */
const SENSITIVE_FAMILIES: ReadonlySet<TemplateFamily> = new Set<TemplateFamily>([
  "makeUp",
  "graceUsed",
  "earnBack",
  "earnBackDay",
  "comebackShort",
  "comeback7",
  "comeback14",
  "comeback30",
  "landmark",
  "returning",
  "buddyEvening",
]);

/**
 * 3.1: the large icon for a slot. It follows the mood every surface shows at that instant (D-48):
 * the ready still where the deadline allows it, eager while the deadline escalates, else the
 * family's own still (a wave for starting and coming back, a shimmer for earn-back, warm for the
 * rest). al-Kahf, merged with the morning or not, the second sitting and the quiet notices are
 * plain voice, with no Zayt.
 */
function iconOf(
  candidate: Pick<Candidate, "type">,
  family: TemplateFamily,
  escalation: RealDeadline["escalation"],
): NotificationIcon | null {
  if (candidate.type === "review_reminder" || candidate.type === "quiet_notice") return null;
  if (family === "kahf" || family === "kahfMerged") return null;
  if (escalation === "ready") return "zayt_n_ready";
  if (escalation === "eager") return "zayt_n_eager";
  switch (family) {
    case "start":
    case "returning":
    case "season":
    case "comebackShort":
    case "comeback7":
    case "comeback14":
    case "comeback30":
    case "landmark":
      return "zayt_n_wave";
    case "earnBack":
    case "earnBackDay":
    case "buddyEvening":
      return "zayt_n_shimmer";
    default:
      return "zayt_n_warm";
  }
}

/** 3.17: the clause after a cheer, so a stake slot keeps its stake and a make-up its cutoff. */
function clauseOf(slot: PlannedSlot): CheerClause {
  const template = templateById(slot.templateId);
  switch (template?.family) {
    case "graceStake":
      return "clause.grace";
    case "streakEvening":
      return "clause.streak";
    case "bedtime":
      return template.stakeStreak ? "clause.streak" : "clause.step";
    case "makeUp":
      return "clause.makeup";
    default:
      return "clause.step";
  }
}

/**
 * 2.6, 8.2.3, 8.2.13: the morning wird reminder's family by lifecycle state: the returning lines on
 * days 2 to 7 after a return (LS-9), the first-week lines while today would be wird day 2 to 7
 * (LS-2), else the regular morning lines.
 */
function morningLineOf(
  lifecycle: LifecycleState,
  facts: EngagementFacts,
): { family: TemplateFamily; vars: TemplateVars } {
  if (lifecycle === "LS-9" && facts.returnWeekDay !== null && facts.returnWeekDay >= 2) {
    return { family: "returning", vars: { dayOrd: facts.returnWeekDay } };
  }
  if (lifecycle === "LS-2" && facts.firstWeekEvening) {
    return {
      family: "firstWeekMorning",
      vars: {
        dayOrd: facts.wirdDayNumber,
        first: facts.firstRun && facts.consecutivePractice ? 1 : undefined,
        yW: facts.yesterdayWird ? 1 : undefined,
      },
    };
  }
  return { family: "wird", vars: {} };
}

/**
 * 2.4 run: the consecutive kept days behind the streak. Under the new rules a grace day keeps the run
 * without adding to the streak, so a run of 2 can carry a streak of 1 (3.2's "run ≥ 2").
 */
function runLength(snapshot: HabitSnapshot): number {
  const { startDay, lastCoveredDay } = snapshot.streak;
  return startDay && lastCoveredDay ? diffDays(startDay, lastCoveredDay) + 1 : 0;
}

function skipOf(candidate: Candidate, reason: SkipReason): SkippedSlot {
  return { type: candidate.type, localDate: candidate.localDate, at: candidate.at, reason };
}

/** LS-1 (2.6): daily on days 1 to 7, every other day to 14, then day 21; day 28 is the stop note. */
export function startDayKept(dayNumber: number): boolean {
  if (dayNumber < 1) return true;
  if (dayNumber <= START_DAILY_UNTIL) return true;
  if (dayNumber <= START_EVERY_OTHER_UNTIL) return dayNumber % 2 === 0;
  return START_WEEKLY_DAYS.includes(dayNumber);
}

/**
 * 3.4: al-Kahf and the morning wird reminder within 2 hours become one notification at the chosen
 * time, worded notifTKahfMerged, opening the Mushaf at 18:1. It counts as the morning cue.
 */
function mergeKahf(list: readonly Candidate[]): Candidate[] {
  const kahf = list.find((candidate) => candidate.type === "friday_kahf");
  const wird = list.find((candidate) => candidate.type === "wird_reminder" && isPlainMorning(candidate.family));
  if (!kahf || !wird || Math.abs(kahf.at.getTime() - wird.at.getTime()) > KAHF_MERGE_MINUTES * MINUTE) return [...list];
  const merged: Candidate = {
    ...kahf,
    at: wird.at,
    vars: wird.vars,
    family: "kahfMerged",
    exemptQuiet: wird.exemptQuiet,
    bucket: "wird",
    morning: true,
  };
  return list
    .filter((candidate) => candidate !== kahf && candidate !== wird)
    .concat(merged)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The morning wird reminder in any of its lifecycle families (2.6), which al-Kahf may merge with or
 * carry (3.4); a make-up, earn-back or grace morning carries news al-Kahf's line cannot.
 */
function isPlainMorning(family: TemplateFamily | undefined): boolean {
  return family === "wird" || family === "start" || family === "firstWeekMorning" || family === "returning";
}

/** The gap one notification keeps from another of its day (3.4), in minutes. */
function spacingBetween(a: { type: string; morning?: boolean }, b: { type: string; morning?: boolean }): number {
  // 2.3 keeps the evening and the bedtime reminder at least 90 minutes apart. V is that far from L
  // by construction; F after the fade can come closer, and then the bedtime reminder gives way.
  if (
    (a.type === "streak_at_risk" && b.type === "late_reminder") ||
    (a.type === "late_reminder" && b.type === "streak_at_risk")
  ) {
    return EVENING_BEDTIME_MINUTES;
  }
  if ((isEveningSpaced(a.type) && b.morning) || (isEveningSpaced(b.type) && a.morning)) return WIRD_SPACING_MINUTES;
  return COLLISION_MINUTES;
}

/**
 * 3.10: a reminder a quiet notice may replace: a plain morning, a comeback note or an evening cue
 * with no stake, so a make-up, earn-back, grace or stake reminder keeps its news.
 */
function announceable(candidate: Candidate): boolean {
  if (!countedForBackoff(candidate) || candidate.type === "remind_later") return false;
  if (candidate.type === "wird_reminder") return isPlainMorning(candidate.family);
  if (candidate.type === "comeback") return true;
  if (candidate.type === "streak_at_risk") return candidate.family !== "graceStake" && candidate.family !== "streakEvening";
  return false;
}

/** 8.2.12: a landmark's line and the Hijri month it names. */
function landmarkVars(landmark: Landmark): TemplateVars {
  return { occasion: landmark.kind, month: landmark.month };
}

/** NOT-09: the merged al-Kahf notification stands in for the morning wird reminder, so it counts. */
function countedForBackoff(candidate: Candidate): boolean {
  return (
    COUNTED_FOR_BACKOFF.has(candidate.type) || (candidate.type === "friday_kahf" && candidate.family === "kahfMerged")
  );
}

/** 8.2.6: a make-up reminder already shown said a grace day would cover yesterday. */
function saidGraceCovers(item: DeliveredReminder): boolean {
  return templateById(item.templateId)?.needs.includes("graceCovers") ?? false;
}

const SHOWN_MORNING_TYPES: ReadonlySet<string> = new Set([
  "wird_reminder",
  "makeup_window",
  "grace_used",
  "comeback",
  "quiet_notice",
]);

/** Notifications already shown count as the morning cue when they were one. */
function shownMorning(item: DeliveredReminder): boolean {
  if (item.type === "friday_kahf") return isMergedKahf(item.type, item.templateId);
  return SHOWN_MORNING_TYPES.has(item.type);
}

function isNearCollision(
  candidate: { type: string; at: Date; morning?: boolean },
  other: { type: string; at: Date; morning?: boolean },
): boolean {
  const gap = spacingBetween(candidate, other) * MINUTE;
  const distance = Math.abs(other.at.getTime() - candidate.at.getTime());
  // Within 30 minutes counts its end; the 3-hour and 90-minute spacings do not.
  return gap === COLLISION_MINUTES * MINUTE ? distance <= gap : distance < gap;
}

/**
 * 3.4: within 30 minutes of another notification of its day, planned or already shown, only the
 * higher-priority one is sent; an evening cue also keeps 3 hours from the morning cue. Later, which
 * the user asked for, is never dropped for one already shown.
 */
function resolveCollisions(
  list: readonly Candidate[],
  shown: readonly DeliveredReminder[],
): { kept: Candidate[]; dropped: Candidate[] } {
  const kept: Candidate[] = [];
  const dropped: Candidate[] = [];
  const blockers =
    shown.length > 0 ? shown.map((item) => ({ type: item.type, at: item.at, morning: shownMorning(item) })) : null;
  const ordered = [...list].sort((a, b) => a.priority - b.priority || a.at.getTime() - b.at.getTime());
  for (let i = 0; i < ordered.length; i += 1) {
    const candidate = ordered[i];
    let blocked = false;
    if (blockers !== null && candidate.type !== "remind_later") {
      for (let j = 0; j < blockers.length; j += 1) {
        if (isNearCollision(candidate, blockers[j])) {
          blocked = true;
          break;
        }
      }
    }
    if (!blocked) {
      for (let j = 0; j < kept.length; j += 1) {
        if (isNearCollision(candidate, kept[j])) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked) dropped.push(candidate);
    else kept.push(candidate);
  }
  return { kept: kept.sort((a, b) => a.at.getTime() - b.at.getTime()), dropped };
}

/**
 * 2.8.1, 3.5: a Later asked from `slot` still has room in its date's caps. Later ranks first, so it
 * takes the place of a lower-ranked reminder planned after it, but never of one already shown: the
 * wird-type reminders and all reminders shown or planned up to the slot, the slot included, must
 * leave a place for it. The second wird reminder of a day therefore offers no Later.
 */
export function laterHasRoom(input: Pick<PlannerInput, "delivered" | "late">, slots: readonly PlannedSlot[], slot: PlannedSlot): boolean {
  const seen = new Set<string>();
  let wird = 0;
  let total = 0;
  const count = (item: DeliveredReminder) => {
    const key = `${item.type}|${item.at.getTime()}`;
    if (item.localDate !== slot.localDate || item.at.getTime() > slot.at.getTime() || seen.has(key)) return;
    seen.add(key);
    total += 1;
    if (bucketOfShown(item) === "wird") wird += 1;
  };
  for (const item of [...input.delivered, ...(input.late ?? [])]) count(item);
  for (const item of slots) count({ type: item.type, templateId: item.templateId, localDate: item.localDate, at: item.at });
  return wird < WIRD_CAP && total < TOTAL_CAP;
}

function bucketOfShown(item: DeliveredReminder): Bucket {
  if (item.type === "late_reminder") return "bedtime";
  if (item.type === "review_reminder" || item.type === "season") return "extra";
  if (item.type === "friday_kahf") return isMergedKahf(item.type, item.templateId) ? "wird" : "extra";
  return "wird";
}

/**
 * 3.5 caps for one date, counting what already fired that day, follow-ups included: 2 wird-type, 1
 * bedtime, 1 extra, 3 in all. A follow-up ranks first, so it takes the place of the lowest-ranked later
 * reminder of its day only when a cap would otherwise be exceeded. On a Friday that would reach 4,
 * the morning wird reminder gives way and al-Kahf carries its step.
 */
function capDate(
  list: readonly Candidate[],
  shown: readonly DeliveredReminder[],
  now: Date,
  friday: boolean,
): { kept: Candidate[]; dropped: Candidate[] } {
  const used: Record<Bucket, number> = { wird: 0, bedtime: 0, extra: 0 };
  let total = 0;
  for (const item of shown) {
    if (item.at.getTime() > now.getTime()) continue;
    used[bucketOfShown(item)] += 1;
    total += 1;
  }
  const limit: Record<Bucket, number> = { wird: WIRD_CAP, bedtime: BEDTIME_CAP, extra: EXTRA_CAP };
  const fits = (pool: readonly Candidate[]) => {
    const count = { ...used };
    let sum = total;
    const kept: Candidate[] = [];
    const dropped: Candidate[] = [];
    for (const candidate of [...pool].sort((a, b) => a.priority - b.priority || a.at.getTime() - b.at.getTime())) {
      if (count[candidate.bucket] < limit[candidate.bucket] && sum < TOTAL_CAP) {
        kept.push(candidate);
        count[candidate.bucket] += 1;
        sum += 1;
      } else dropped.push(candidate);
    }
    return { kept, dropped };
  };
  if (friday) {
    // How many would fire under the per-bucket caps alone, before the total of 3.
    const count = { ...used };
    let wouldFire = total;
    for (const candidate of [...list].sort((a, b) => a.priority - b.priority)) {
      if (count[candidate.bucket] < limit[candidate.bucket]) {
        count[candidate.bucket] += 1;
        wouldFire += 1;
      }
    }
    const kahf = list.find((candidate) => candidate.type === "friday_kahf" && candidate.family !== "kahfMerged");
    const wird = list.find((candidate) => candidate.type === "wird_reminder" && isPlainMorning(candidate.family));
    if (wouldFire > TOTAL_CAP && kahf && wird) {
      const carried: Candidate = {
        ...kahf,
        vars: { ...kahf.vars, ...wird.vars },
        family: "kahfMerged",
        bucket: "wird",
        morning: true,
      };
      const result = fits(list.filter((candidate) => candidate !== kahf && candidate !== wird).concat(carried));
      return { kept: result.kept.sort((a, b) => a.at.getTime() - b.at.getTime()), dropped: [...result.dropped, wird] };
    }
  }
  const result = fits(list);
  return { kept: result.kept.sort((a, b) => a.at.getTime() - b.at.getTime()), dropped: result.dropped };
}

/** 8.0 `am` (before 12:00) and `pm` (12:00 to 17:00) for the slot's local time. */
function partOfDay(clock: DayClock, at: Date): TemplateVars {
  const minutes = clock.minutesOf(at);
  return { am: minutes < 12 * 60 ? 1 : undefined, pm: minutes >= 12 * 60 && minutes < 17 * 60 ? 1 : undefined };
}

function timingProblem(
  candidate: Candidate,
  now: Date,
  level: BackoffLevel,
  weekStart: number,
  clock: DayClock,
  night: EngagementTimes,
): SkipReason | null {
  const at = candidate.at.getTime();
  if (at <= now.getTime()) return "past";
  if (at >= candidate.times.endsAt.getTime() || clock.dateOf(candidate.at) !== candidate.localDate) return "expired";
  if (!candidate.exemptQuiet && inQuietNight(night, candidate.at)) return "quiet";
  if (
    candidate.backoff &&
    !keptByBackoff(level, candidate.localDate, clock.weekdayOf(candidate.localDate), weekStart)
  ) {
    return "backoff";
  }
  if (candidate.weekly === "thin" && level === 2 && clock.weekdayOf(candidate.localDate) !== weekStart)
    return "backoff";
  if (candidate.weekly === "fallback" && level !== 2) return "backoff";
  return null;
}

function remindLaterCandidate(
  input: PlannerInput,
  today: LocalDate,
  timesFor: (date: LocalDate) => ReminderDayTimes,
  engagementFor: (date: LocalDate) => EngagementTimes,
  project: HabitProjector,
  sharedVars: (date: LocalDate) => TemplateVars,
  skipped: SkippedSlot[],
): Candidate | null {
  const pending = input.remindLater;
  if (!pending || !input.prefs.types.remind_later) return null;
  const at = new Date(pending.at);
  const date = pending.local_date;
  if (!Number.isFinite(at.getTime())) return null;
  const skip = (reason: SkipReason) => {
    skipped.push({ type: "remind_later", localDate: date, at, reason });
    return null;
  };
  if (date < today || input.clock.dateOf(at) !== date) return skip("expired");
  // Coverage and the streak state come before "past": a follow-up past its time that the OS still
  // holds is kept only while it is still due (reconcileReminders), so a day completed, excused or
  // paused since then cancels it.
  const state = project(date, at).snapshot;
  if (isCoveredToday(state)) return skip("state_changed");
  if (streakFingerprint(project(today, input.now).snapshot) !== pending.fingerprint) return skip("state_changed");
  if (at.getTime() <= input.now.getTime()) return skip("past");
  // 2.8.1: never after R_day − 30 min, and never in the quiet night.
  if (!laterFitsAt(engagementFor(date), at)) return skip("quiet");
  const length = state.streak.length;
  return {
    type: "remind_later",
    localDate: date,
    at,
    vars: {
      ...sharedVars(date),
      ...partOfDay(input.clock, at),
      days: length >= 1 && input.showStreak !== false ? length : undefined,
      // 8.2.10: "After {{prayer}}, as you asked" only when the Later point follows that prayer.
      prayer: pending.prayer,
    },
    route: "wird",
    priority: PRIORITY.later,
    exemptQuiet: false,
    backoff: false,
    bucket: "wird",
    times: timesFor(date),
  };
}
