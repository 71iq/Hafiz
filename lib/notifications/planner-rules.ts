import {
  engagementTimes,
  type EngagementClockInput,
  type EngagementProfile,
  type EngagementTimes,
} from "@/lib/engagement/clock";
import type { RealDeadline } from "@/lib/engagement/deadline";
import type { Landmark } from "@/lib/engagement/comeback";
import type { EveningKind } from "@/lib/engagement/evening";
import type { EngagementFacts } from "@/lib/engagement/facts";
import type { LifecycleState } from "@/lib/engagement/lifecycle";
import type { MonthGoalLookup } from "@/lib/engagement/month";
import type { ForecastPlan, PlanUnit, ReminderFactValues, StepAmount, StepText } from "@/lib/engagement/step";
import { anchorShift } from "@/lib/engagement/timing";
import type { StandbyBucket } from "@/lib/engagement/reliability";
import { diffDays, type LocalDate } from "@/lib/habit/dates";
import type { LighterStart } from "@/lib/habit/minimum";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay, HabitPause } from "@/lib/habit/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import type { DayClock } from "@/lib/notifications/clock";
import type { HijriDate } from "@/lib/notifications/ramadan";
import type { ReminderDayTimes } from "@/lib/notifications/day-times";
import type { HabitProjectionInput, HabitProjector } from "@/lib/notifications/habit-projection";
import type { RemindLaterPending } from "@/lib/notifications/settings";
import {
  isMergedKahf,
  isWirdNotification,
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
export const MINUTE = 60_000;
/** 3.4: within 30 minutes of another notification, only the higher-priority one is sent. */
const COLLISION_MINUTES = 30;
/** 3.4: two wird-type notifications on one day are at least 3 hours apart. */
export const WIRD_SPACING_MINUTES = 3 * 60;
/** 3.4: al-Kahf and the morning wird reminder within 2 hours become one notification. */
const KAHF_MERGE_MINUTES = 2 * 60;
/** 2.8.1: Later never comes after R_day − 30 min. */
const LATER_BEFORE_SLEEP_MINUTES = 30;
/** A Monday. Every-other-day back-off counts from here, so the days stay put across replans. */
const BACKOFF_EPOCH: LocalDate = "2026-01-05";
/** 2.6 LS-1: someone who has not recited yet gets the morning start reminder tapering over 28 days. */
const START_DAILY_UNTIL = 7;
const START_EVERY_OTHER_UNTIL = 14;
const START_WEEKLY_DAYS: readonly number[] = [21];
/** 2.3: the evening cue and the bedtime reminder keep 90 minutes apart; F can come closer to L. */
const EVENING_BEDTIME_MINUTES = 90;

/**
 * 3.4 priority under a collision or a cap; lower keeps its place: Later 0, al-Kahf 1, morning or
 * make-up 2, earn-back 3, evening 4, the grace note 5, bedtime 6, second sitting 7, season 8. The
 * grace note after the cutoff gives way to the evening cue under the wird cap.
 */
export const PRIORITY = {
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
  routineFor?: import("@/lib/engagement/routine").RoutineFor;
  flexible?: boolean;
  pendingMain?: ReadonlyMap<LocalDate, number>;
  now: Date;
  clock: DayClock;
  prefs: ReminderPrefs;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  isRamadan: (date: LocalDate) => boolean;
  isRamadanStart: (date: LocalDate) => boolean;
  hijri?: (date: LocalDate) => HijriDate | null;
  habit: HabitInput;
  minimum: Readonly<{ pages: number; minutes: number }>;
  lighter?: LighterStart | null;
  planUnit?: PlanUnit;
  showZayt?: boolean;
  zaytTalks?: boolean;
  revisionToday?: StepAmount | null;
  todayStep?: StepText | null;
  forecastPlan?: ForecastPlan | null;
  hasMemorized?: boolean;
  plannedCues?: ReadonlyMap<LocalDate, import("@/lib/engagement/intention").IntentionEvent>;
  showStreak?: boolean;
  sleepMinutes?: number;
  profile?: EngagementProfile;
  calmEvenings?: boolean;
  calmEveningsOn?: (date: LocalDate) => boolean;
  setupDate?: LocalDate | null;
  elsewhere?: LocalDate | null;
  startSince?: LocalDate | null;
  pastEvenings?: ReadonlyMap<LocalDate, EveningKind>;
  reminderDevice?: boolean;
  multiDevice?: boolean;
  standby?: StandbyBucket | null;
  monthGoal?: MonthGoalLookup;
  seasonOn?: (date: LocalDate) => Season | null;
  cheer?: PendingCheer | null;
  buddy?: Readonly<{ name: string; togetherDays: number | null }> | null;
  learnedEveningStart?: (date: LocalDate) => Date | null;
  learnedOffsetMinutes?: number;
  nightSitterStartMinutes?: number | null;
  fadeUsualStart?: (date: LocalDate) => Date | null;
  sessionStartedToday?: boolean;
  eveningOnlyPlan?: boolean;
  weekStart: number;
  backoff: BackoffLevel;
  ignoredCount?: number;
  quietAnnounced?: BackoffLevel;
  delivered: readonly DeliveredReminder[];
  late?: readonly DeliveredReminder[];
  remindLater: RemindLaterPending | null;
  facts: (date: LocalDate) => ReminderFactValues;
  reviewLeft?: (date: LocalDate) => boolean;
  preferredTemplates?: ReadonlyMap<string, string>;
  lineHistory?: readonly TemplateUse[];
  templateStats?: TemplateStats;
  salt?: string;
  surface?: string;
  random?: () => number;
  horizonDays?: number;
}>;

export type SkipReason =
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
export type PlannedEvening = Readonly<{ localDate: LocalDate; kind: EveningKind; stake: EngagementFacts["stake"] }>;
export type PlanResult = Readonly<{
  slots: PlannedSlot[];
  skipped: SkippedSlot[];
  evenings: PlannedEvening[];
  cheerPlaced: boolean;
  lifecycle: LifecycleState | null;
}>;

/** 3.5: which daily allowance a notification uses. */
type Bucket = "wird" | "bedtime" | "extra";

export type Candidate = {
  type: NotificationType;
  localDate: LocalDate;
  at: Date;
  vars: TemplateVars;
  family?: TemplateFamily;
  route: ReminderRoute;
  priority: number;
  exemptQuiet: boolean;
  backoff: boolean;
  weekly?: "thin" | "fallback";
  bucket: Bucket;
  morning?: boolean;
  times: ReminderDayTimes;
  existingOnly?: boolean;
  seasonFallback?: boolean;
};

/** NOT-05b: the streak state a remind-later follow-up was scheduled under. */
export function streakFingerprint(snapshot: HabitSnapshot): string {
  return `${snapshot.streak.length}|${snapshot.graceHeld}|${snapshot.headline.kind}`;
}

const COVERED_TODAY = new Set(["done_today", "excused_today", "rest_day", "kept_today", "paused"]);

/** Today already has its wird, an excuse, a pause or a rest day. */
export function isCoveredToday(snapshot: HabitSnapshot): boolean {
  return snapshot.streak.todayStatus !== null || snapshot.restToday || COVERED_TODAY.has(snapshot.headline.kind);
}

/** Today is excused, paused or a rest day: nothing presses the user to recite. */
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

export function reviewSittingGate(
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

export function plusMinutes(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE);
}

export function later(a: Date, b: Date): Date {
  return a.getTime() >= b.getTime() ? a : b;
}

/** 3.6: the quiet night of a date's morning (last night's R to W) and of its evening (from tonight's R). */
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
export const KIND_FAMILY: Readonly<Record<EveningKind, TemplateFamily>> = {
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
export function kindOfFamily(family: TemplateFamily | undefined): EveningKind | null {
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

function isEveningSpaced(type: string): boolean {
  return type === "streak_at_risk";
}

/** The surah a date's lines may name, with its first due page and page count when known (GR1-05). */
export function dueVars(facts: ReminderFactValues): TemplateVars {
  if (facts.surah === undefined) return {};
  if (facts.page === undefined || facts.pages === undefined) return { surah: facts.surah };
  return { surah: facts.surah, page: facts.page, pageCount: facts.pages };
}

/** 3.18: families whose text stays private on a secure lock screen. */
export const SENSITIVE_FAMILIES: ReadonlySet<TemplateFamily> = new Set<TemplateFamily>([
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

export function iconOf(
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

export function morningLineOf(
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

export function runLength(snapshot: HabitSnapshot): number {
  const { startDay, lastCoveredDay } = snapshot.streak;
  return startDay && lastCoveredDay ? diffDays(startDay, lastCoveredDay) + 1 : 0;
}

export function skipOf(candidate: Candidate, reason: SkipReason): SkippedSlot {
  return { type: candidate.type, localDate: candidate.localDate, at: candidate.at, reason };
}

/** LS-1 (2.6): daily on days 1 to 7, every other day to 14, then day 21; day 28 is the stop note. */
export function startDayKept(dayNumber: number): boolean {
  if (dayNumber < 1) return true;
  if (dayNumber <= START_DAILY_UNTIL) return true;
  if (dayNumber <= START_EVERY_OTHER_UNTIL) return dayNumber % 2 === 0;
  return START_WEEKLY_DAYS.includes(dayNumber);
}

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

function isPlainMorning(family: TemplateFamily | undefined): boolean {
  return family === "wird" || family === "start" || family === "firstWeekMorning" || family === "returning";
}

function spacingBetween(a: { type: string; morning?: boolean }, b: { type: string; morning?: boolean }): number {
  if (
    (a.type === "streak_at_risk" && b.type === "late_reminder") ||
    (a.type === "late_reminder" && b.type === "streak_at_risk")
  ) {
    return EVENING_BEDTIME_MINUTES;
  }
  if ((isEveningSpaced(a.type) && b.morning) || (isEveningSpaced(b.type) && a.morning)) return WIRD_SPACING_MINUTES;
  return COLLISION_MINUTES;
}

function announceable(candidate: Candidate): boolean {
  if (!countedForBackoff(candidate) || candidate.type === "remind_later") return false;
  if (candidate.type === "wird_reminder") return isPlainMorning(candidate.family);
  if (candidate.type === "comeback") return true;
  if (candidate.type === "streak_at_risk") return candidate.family !== "graceStake" && candidate.family !== "streakEvening";
  return false;
}

export function landmarkVars(landmark: Landmark): TemplateVars {
  return { occasion: landmark.kind, month: landmark.month };
}

function countedForBackoff(candidate: Candidate): boolean {
  return (
    COUNTED_FOR_BACKOFF.has(candidate.type) || (candidate.type === "friday_kahf" && candidate.family === "kahfMerged")
  );
}

export function saidGraceCovers(item: DeliveredReminder): boolean {
  return templateById(item.templateId)?.needs.includes("graceCovers") ?? false;
}

const SHOWN_MORNING_TYPES: ReadonlySet<string> = new Set([
  "wird_reminder",
  "makeup_window",
  "grace_used",
  "comeback",
  "quiet_notice",
]);

export function shownMorning(item: DeliveredReminder): boolean {
  if (item.type === "friday_kahf") return isMergedKahf(item.type, item.templateId);
  return SHOWN_MORNING_TYPES.has(item.type);
}

function isNearCollision(
  candidate: { type: string; at: Date; morning?: boolean },
  other: { type: string; at: Date; morning?: boolean },
): boolean {
  const gap = spacingBetween(candidate, other) * MINUTE;
  const distance = Math.abs(other.at.getTime() - candidate.at.getTime());
  return gap === COLLISION_MINUTES * MINUTE ? distance <= gap : distance < gap;
}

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

/** 2.8.1, 3.5: a Later asked from `slot` still has room in its date's caps. */
export function laterHasRoom(
  input: Pick<PlannerInput, "delivered" | "late">,
  slots: readonly PlannedSlot[],
  slot: PlannedSlot,
): boolean {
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
export function partOfDay(clock: DayClock, at: Date): TemplateVars {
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

export function remindLaterCandidate(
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
  const state = project(date, at).snapshot;
  if (isCoveredToday(state)) return skip("state_changed");
  if (streakFingerprint(project(today, input.now).snapshot) !== pending.fingerprint) return skip("state_changed");
  if (at.getTime() <= input.now.getTime()) return skip("past");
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

/**
 * Day-by-day settlement of candidates: quiet-notice substitution, timing/back-off filtering,
 * al-Kahf merging, grace/season folding, collision resolution, and daily caps (3.4, 3.5, 3.10).
 */
export function settleCandidatesByDate(params: {
  candidates: readonly Candidate[];
  input: PlannerInput;
  deliveredTypeDates: ReadonlySet<string>;
  shownByDate: ReadonlyMap<LocalDate, DeliveredReminder[]>;
  engagementFor: (date: LocalDate) => EngagementTimes;
  skipped: SkippedSlot[];
}): Candidate[] {
  const { candidates, input, deliveredTypeDates, shownByDate, engagementFor, skipped } = params;
  const { now, clock } = input;
  const sent = (candidate: Candidate) =>
    candidate.type !== "remind_later" && deliveredTypeDates.has(`${candidate.type}|${candidate.localDate}`);

  const accepted: Candidate[] = [];
  let projectedIgnored = input.ignoredCount ?? null;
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
      const settleFolding = (pool: readonly Candidate[]) => {
        const graceMakeUp = pool.find((candidate) => candidate.type === "makeup_window" && candidate.vars.graceCovers);
        const graceNotes = graceMakeUp ? pool.filter((candidate) => candidate.type === "grace_used") : [];
        let settled = settle(pool.filter((candidate) => !graceNotes.includes(candidate)));
        const folded: Candidate[] = [];
        if (graceMakeUp && graceNotes.length > 0 && !settled.kept.includes(graceMakeUp)) settled = settle(pool);
        else folded.push(...graceNotes);
        return { ...settled, folded };
      };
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
  return accepted;
}

/**
 * 3.17: places a pending cheer on the next eligible wird-type notification before R_day (or before
 * `waveUntil` for a wave), mutating `slots` in place and returning whether it was placed.
 */
export function placeCheerOnSlots(
  slots: PlannedSlot[],
  input: PlannerInput,
  today: LocalDate,
  engagementFor: (date: LocalDate) => EngagementTimes,
): boolean {
  const cheer = input.cheer ?? null;
  const waveUntil = cheer?.until ?? null;
  if (!cheer || (cheer.localDate !== today && waveUntil === null)) return false;
  const index = slots.findIndex((slot) => {
    if (waveUntil ? slot.at.getTime() >= waveUntil.getTime() : slot.localDate !== today) return false;
    const night = engagementFor(slot.localDate);
    return (
      !slot.existingOnly &&
      isWirdNotification(slot.type, slot.templateId) &&
      !isMergedKahf(slot.type, slot.templateId) &&
      slot.at.getTime() > input.now.getTime() &&
      slot.at.getTime() < night.sleepDayAt.getTime() &&
      !inQuietNight(night, slot.at)
    );
  });
  if (index < 0) return false;
  const slot = slots[index];
  slots[index] = {
    ...slot,
    cheer: { kind: cheer.kind, buddy: cheer.buddy, clause: clauseOf(slot) },
    sensitive: true,
    ...(input.showZayt ? { largeIcon: "zayt_n_shimmer" as const } : {}),
  };
  return true;
}
