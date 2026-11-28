import { earnBackPath } from "@/lib/engagement/earn-back-path";
import { gapBefore } from "@/lib/engagement/facts";
import { fullMinimum, makeUpStep, type PlanUnit } from "@/lib/engagement/step";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { isRestDay } from "@/lib/habit/rest-days";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay, HabitPause } from "@/lib/habit/types";
import { lifetimeWirdDays, toDayMap } from "@/lib/habit/streak";
import { userState } from "@/lib/habit/user-state";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import type { DayClock } from "@/lib/notifications/clock";
import {
  buildDayTimes,
  isQuietAt,
  makeUpCutoff,
  dayEndAt,
  reviewFitsDay,
  sleepAt,
  wakeAfter,
  type DayTimesInput,
  type ReminderDayTimes,
} from "@/lib/notifications/day-times";
import { createHabitProjector, type HabitProjectionInput, type HabitProjector } from "@/lib/notifications/habit-projection";
import type { RemindLaterPending } from "@/lib/notifications/settings";
import {
  chooseTemplate,
  encodeStep,
  hasTemplate,
  type TemplateFamily,
  type TemplateUse,
  type TemplateVars,
} from "@/lib/notifications/templates";
import { COUNTED_FOR_BACKOFF, type NotificationType, type PlannedSlot, type ReminderPrefs, type ReminderRoute } from "@/lib/notifications/types";

/** 2.3: R when the planner is given none, 23:00. */
const DEFAULT_SLEEP_MINUTES = 23 * 60;
/** NOT-04: individual dated notifications for the next 7 days. */
export const PLAN_HORIZON_DAYS = 7;
/** NOT-07: 2 a day, or 3 on an at-risk day with the late reminder enabled. */
const DAILY_CAP = 2;
const LATE_DAY_CAP = 3;
/** 6.3: dormant users get one message a week for 4 weeks, then monthly until 6 months. */
const DORMANT_WEEKLY_DAYS: readonly number[] = [30, 37, 44, 51];
const DORMANT_MONTHLY_UNTIL_DAYS = 183;
const MAKE_UP_LEAD_MINUTES = 90;
const MINUTE = 60_000;
/** REMIND-07: a review reminder this close to another reminder of its day is not sent on its own. */
const REVIEW_MERGE_MINUTES = 30;
/** A Monday. Every-other-day back-off counts from here, so the days stay put across replans. */
const BACKOFF_EPOCH: LocalDate = "2026-01-05";

/** NOT-09, spec 8.11. */
export type BackoffLevel = 0 | 1 | 2;

export function backoffLevel(consecutiveIgnored: number): BackoffLevel {
  return consecutiveIgnored >= 14 ? 2 : consecutiveIgnored >= 7 ? 1 : 0;
}

export type HabitInput = HabitProjectionInput["habit"];

/** Values the copy can mention for a date. The hifz plan can fill pages, minutes, range and long-term later. */
export type ReminderFactValues = Readonly<{
  surah?: number;
  pages?: number;
  minutes?: number;
  range?: string;
  longTerm?: number;
}>;

/** A notification that already fired on this device. Cancelled ones are never included. */
export type DeliveredReminder = Readonly<{ type: string; templateId: string; localDate: LocalDate; at: Date }>;

export type PlannerInput = Readonly<{
  now: Date;
  clock: DayClock;
  prefs: ReminderPrefs;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  isRamadan: (date: LocalDate) => boolean;
  /** The first day of Ramadan, for the one dormant-user invitation (6.3). */
  isRamadanStart: (date: LocalDate) => boolean;
  habit: HabitInput;
  /** The user's minimum wird: {{step}} is the minimum in the plan's unit, {{makeUpStep}} two of them (2.4). */
  minimum: Readonly<{ pages: number; minutes: number }>;
  /** The hifz plan's unit, so an ayah plan's step is in minutes. Left out, steps are in pages. */
  planUnit?: PlanUnit;
  /** Show Zayt: Zayt lines join the plain pool (8.0). Left out, only plain lines are used. */
  showZayt?: boolean;
  /** Show streak (6.10): lines that print the streak need it. Left out, the streak is shown. */
  showStreak?: boolean;
  /** R as a minute of the day (2.3), for W: before it no line says "today". Left out, 23:00. */
  sleepMinutes?: number;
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
  /** Templates already chosen for a `type|localDate`, kept when still eligible so replans are stable. */
  preferredTemplates?: ReadonlyMap<string, string>;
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
  | "merged";
export type SkippedSlot = Readonly<{ type: NotificationType; localDate: LocalDate; at: Date; reason: SkipReason }>;
export type PlanResult = Readonly<{ slots: PlannedSlot[]; skipped: SkippedSlot[] }>;

type Candidate = {
  type: NotificationType;
  localDate: LocalDate;
  at: Date;
  vars: TemplateVars;
  /** The pool the template comes from; the type's default when left out. */
  family?: TemplateFamily;
  route: ReminderRoute;
  /** Lower keeps its place first when the daily cap is reached. */
  priority: number;
  exemptQuiet: boolean;
  backoff: boolean;
  late: boolean;
  times: ReminderDayTimes;
  /** See PlannedSlot.existingOnly. */
  existingOnly?: boolean;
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

function minutesBefore(at: Date, minutes: number): Date {
  return new Date(at.getTime() - minutes * MINUTE);
}

/**
 * Spec 8.9. Plans every reminder for the next 7 local days from habit state, preferences and what
 * already fired. Pure: the platform adapter schedules the result.
 *
 * Rules: nothing on a day already done, excused or paused (NOT-05); quiet hours except the opt-in
 * late reminder and a Ramadan anchor the user chose (NOT-08, NOT-10); every slot inside its own
 * date (NOT-06); back-off (NOT-09); the daily cap with follow-ups counted (NOT-07); follow-up skip
 * rules (NOT-05b); random template choice without repeats (NOT-12). The optional review reminder
 * (REMIND-07) follows its own rules: see its slot below.
 */
export function planNotifications(input: PlannerInput): PlanResult {
  const { now, clock, prefs } = input;
  if (!prefs.enabled) return { slots: [], skipped: [] };
  const today = clock.dateOf(now);
  const horizon = input.horizonDays ?? PLAN_HORIZON_DAYS;
  const dayTimesInput: DayTimesInput = {
    clock,
    prayers: input.prayers,
    anchor: prefs.anchor,
    reviewAnchor: prefs.reviewAnchor,
    ramadanAnchor: prefs.ramadanAnchor,
    isRamadan: input.isRamadan,
  };
  const timesCache = new Map<LocalDate, ReminderDayTimes>();
  const timesFor = (date: LocalDate) => {
    if (!timesCache.has(date)) timesCache.set(date, buildDayTimes(dayTimesInput, date));
    return timesCache.get(date)!;
  };
  // The history is settled once; every slot below projects from that summary.
  const project = createHabitProjector(input, today);
  const unit = input.planUnit ?? "page";
  const streakShown = input.showStreak !== false;
  const stepVars: TemplateVars = {
    step: encodeStep(fullMinimum(input.minimum, unit)),
    makeUpStep: encodeStep(makeUpStep(input.minimum, unit)),
    zayt: input.showZayt ? 1 : undefined,
    streakShown: streakShown ? 1 : undefined,
    hasPlan: input.habit.hasPlan ? 1 : undefined,
  };
  const sharedVars = (date: LocalDate): TemplateVars => ({ ...stepVars, surah: input.facts(date).surah });
  // Lifetime and gaps read the stored days: the projection summarizes older history and adds no wird days.
  const storedDays = toDayMap(input.habit.days);
  const restOn = (date: LocalDate) => isRestDay(input.habit.rest ?? null, date);
  const lifetimeBefore = (date: LocalDate) => {
    const count = lifetimeWirdDays(storedDays, addDays(date, -1));
    return count >= 3 ? count : undefined;
  };
  const streakDays = (length: number) => (streakShown && length >= 1 ? length : undefined);
  const nightInput = {
    clock,
    prayers: input.prayers,
    ramadanAnchor: prefs.ramadanAnchor,
    isRamadan: input.isRamadan,
    sleepMinutes: input.sleepMinutes ?? DEFAULT_SLEEP_MINUTES,
  };
  // 2.3: when R is after midnight, the night until W belongs to yesterday, so no line says "today"
  // before W. With R before midnight the day changes at midnight as usual.
  const wakeCache = new Map<LocalDate, number>();
  const awakeAt = (date: LocalDate, at: Date): TemplateVars => {
    if (!wakeCache.has(date)) {
      const night = addDays(date, -1);
      const afterMidnight = sleepAt(nightInput, night).getTime() > dayEndAt(clock, night).getTime();
      wakeCache.set(date, afterMidnight ? wakeAfter(nightInput, night).getTime() : -Infinity);
    }
    return { awake: at.getTime() >= wakeCache.get(date)! ? 1 : undefined };
  };

  const candidates: Candidate[] = [];
  const skipped: SkippedSlot[] = [];
  const once = (type: NotificationType, from: LocalDate, to: LocalDate) =>
    input.delivered.some((item) => item.type === type && item.localDate >= from && item.localDate <= to) ||
    candidates.some((item) => item.type === type && item.localDate >= from && item.localDate <= to);

  for (let offset = 0; offset < horizon; offset += 1) {
    const date = addDays(today, offset);
    const times = timesFor(date);
    const weekday = clock.weekdayOf(date);
    const base = sharedVars(date);
    // A slot at a time the user chose (the anchor, the second sitting, the bedtime reminder) finds
    // them awake, so its lines may say "today" even before W.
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

    // Morning slot: one of make-up, earn-back, grace note, wird reminder or comeback.
    const morning = project(date, times.anchorAt);
    const headline = morning.snapshot.headline;
    const length = morning.snapshot.streak.length;
    const prayerVar = prefs.anchor.kind === "prayer" && !times.ramadanAnchor ? prefs.anchor.prayer : undefined;
    const wirdVars: TemplateVars = {
      ...base,
      days: streakDays(length),
      nextDays: streakShown && length >= 1 ? length + 1 : undefined,
      lifetime: lifetimeBefore(date),
      prayer: prayerVar,
    };
    const graceVars = (): TemplateVars => ({
      ...base,
      days: streakDays(length),
      g: morning.snapshot.graceHeld,
      graceYesterday: morning.snapshot.recentGraceDay === addDays(date, -1) ? 1 : undefined,
    });
    // LS-1: nothing has counted yet, so the morning reminder is the first wird (8.2.2).
    const wirdFamily: TemplateFamily = headline.kind === "start" || headline.kind === "empty" ? "start" : "wird";
    // Slots at the anchor come at the time the user chose for reminders (3.3), so quiet hours, which
    // keep unasked-for messages out of the night, do not apply to them. Otherwise an anchor such as
    // 90 minutes after Isha could never fire.
    const wirdCandidate = () =>
      add({
        type: "wird_reminder",
        at: times.anchorAt,
        vars: wirdVars,
        family: wirdFamily,
        route: "wird",
        priority: 1,
        exemptQuiet: true,
        backoff: true,
        late: false,
      });

    // 8.9: the make-up reminder comes at the anchor, or 90 minutes before the cutoff when that is earlier.
    const cutoffAt = makeUpCutoff(input, addDays(date, -1));
    const leadAt = minutesBefore(cutoffAt, MAKE_UP_LEAD_MINUTES);
    const makeUpAt = leadAt.getTime() < times.anchorAt.getTime() ? leadAt : times.anchorAt;
    const makeUp = project(date, makeUpAt).snapshot;

    // Home shows yesterday's open make-up even on an excused or paused day, but a reminder to recite
    // today would press on a day the user set aside, so it is not sent then. A day already done is
    // not set aside: another device may have recorded it while yesterday is still makeable here.
    // Once the cutoff has passed nothing can be made up, so a make-up alarm the OS delivers late is
    // not kept as a slot whose time merely passed (reconcileReminders); the projection at the slot's
    // own time still shows the window open.
    if (
      makeUp.headline.kind === "make_up_open" &&
      input.now.getTime() < cutoffAt.getTime() &&
      !isSetAsideToday(makeUp, input.habit.pause, date) &&
      prefs.types.makeup_window
    ) {
      add({
        type: "makeup_window",
        at: makeUpAt,
        vars: {
          ...base,
          days: streakDays(makeUp.streak.length),
          cutoff: times.prayerTimesSet ? "dhuhr" : "12:30",
          // 8.2.6: a held grace day covers yesterday if it is not made up, so the grace lines apply.
          graceCovers: makeUp.graceHeld > 0 ? 1 : undefined,
        },
        route: "wird",
        priority: 1,
        exemptQuiet: false,
        backoff: true,
        late: false,
      });
    } else if (!isCoveredToday(morning.snapshot)) {
      const todayFull = morning.days.some((day) => day.localDate === date && day.fullMet);
      const path =
        headline.kind === "earn_back"
          ? earnBackPath(headline.earnBack, date, morning.snapshot.streak.doneToday, todayFull)
          : null;
      if (
        headline.kind === "earn_back" &&
        path !== null &&
        prefs.types.earnback_open &&
        !once("earnback_open", headline.earnBack.windowStart, headline.earnBack.windowEnd)
      ) {
        add({
          type: "earnback_open",
          at: times.anchorAt,
          vars: {
            ...base,
            days: streakDays(headline.earnBack.brokenLength),
            path: path.key,
            pathWeekday: path.weekdayDate ?? undefined,
          },
          route: "home",
          priority: 1,
          exemptQuiet: true,
          backoff: false,
          late: false,
        });
      } else if (
        headline.kind === "at_risk" &&
        morning.snapshot.recentGraceDay !== null &&
        prefs.types.grace_used &&
        !once("grace_used", addDays(morning.snapshot.recentGraceDay, 1), addDays(morning.snapshot.recentGraceDay, 2)) &&
        // Two days after the grace day with the streak hidden, no grace line is true; the morning
        // then gets the ordinary morning family, as with the grace note turned off (3.1).
        hasTemplate("grace_used", "graceUsed", slotVars(graceVars(), times.anchorAt, true))
      ) {
        add({
          type: "grace_used",
          at: times.anchorAt,
          vars: graceVars(),
          route: "home",
          priority: 1,
          exemptQuiet: true,
          backoff: false,
          late: false,
        });
      } else if (
        headline.kind === "at_risk" ||
        headline.kind === "empty" ||
        headline.kind === "start" ||
        headline.kind === "make_up_open"
      ) {
        if (prefs.types.wird_reminder) wirdCandidate();
      } else if (prefs.types.comeback) {
        const comeback = comebackCadence(morning.days, date, weekday, input.isRamadanStart(date));
        if (comeback) {
          add({
            type: "comeback",
            at: times.anchorAt,
            vars: { ...base, lifetime: lifetimeBefore(date), ramadan: comeback.ramadan ? 1 : undefined },
            family: comeback.ramadan ? "season" : comebackTier(gapBefore(storedDays, date, restOn)),
            route: "wird",
            priority: 1,
            exemptQuiet: true,
            backoff: comeback.backoff,
            late: false,
          });
        }
      }
    }

    // Evening: streak at risk (5.8.2), only with a streak of 2 or more and no wird yet.
    if (prefs.types.streak_at_risk) {
      const evening = project(date, times.atRiskAt).snapshot;
      if (evening.headline.kind === "at_risk" && evening.streak.length >= 2) {
        add({
          type: "streak_at_risk",
          at: times.atRiskAt,
          vars: {
            ...base,
            days: streakDays(evening.streak.length),
            nextDays: streakShown ? evening.streak.length + 1 : undefined,
            lifetime: lifetimeBefore(date),
          },
          route: "wird",
          priority: 2,
          exemptQuiet: false,
          backoff: true,
          late: false,
        });
      }
    }

    // REMIND-07: the second sitting for review, only while review is left. It is not a wird reminder, so
    // it stays due after today's minimum. It must come after the main sitting on the same date, and it
    // comes at the time the user chose, so quiet hours do not apply. Ignoring it never raises back-off.
    const reviewAt = times.reviewAt;
    if (prefs.reviewAnchor && reviewAt && reviewFitsDay(clock, date, times.anchorAt, reviewAt) && input.reviewLeft?.(date)) {
      const review = project(date, reviewAt);
      if (reviewSittingGate(review.snapshot, review.days, input.habit.pause, date)) {
        add({
          type: "review_reminder",
          at: reviewAt,
          // Only today's review is known; a later date's copy says "if you have review left".
          vars: { ...base, reviewLeft: date === today ? 1 : undefined },
          route: "wird",
          priority: 4,
          exemptQuiet: true,
          backoff: true,
          late: false,
        });
      }
    }

    // Late reminder: opt-in and exempt from quiet hours. Planning at 23:00 or later schedules no new
    // one for today, but keeps one already set, so a replan late in the evening does not cancel it.
    if (prefs.types.late_reminder) {
      const lateDay = project(date, times.lateAt).snapshot;
      if (lateDay.headline.kind === "at_risk" && lateDay.streak.length >= 2) {
        const lateHour = date === today && clock.minutesOf(now) >= 23 * 60;
        add({
          existingOnly: lateHour || undefined,
          type: "late_reminder",
          at: times.lateAt,
          vars: {
            ...base,
            days: streakDays(lateDay.streak.length),
            cutoff: input.prayers(addDays(date, 1)) ? "dhuhr" : "12:30",
          },
          route: "wird",
          priority: 5,
          exemptQuiet: true,
          backoff: true,
          late: true,
        });
      }
    }

    // Friday al-Kahf: opt-in, independent of the wird, stopped only by a pause (STR-13).
    if (prefs.types.friday_kahf && weekday === 5 && project(date, times.kahfAt).snapshot.headline.kind !== "paused") {
      add({
        type: "friday_kahf",
        at: times.kahfAt,
        vars: {},
        route: "kahf",
        priority: 3,
        exemptQuiet: false,
        backoff: false,
        late: false,
      });
    }
  }

  const remindLater = remindLaterCandidate(input, today, timesFor, project, sharedVars, skipped);
  if (remindLater) remindLater.vars = { ...remindLater.vars, ...awakeAt(remindLater.localDate, remindLater.at) };
  if (remindLater) candidates.push(remindLater);

  // Timing filters. A reminder that already fired is not sent again that day, even at a new time;
  // each "Remind me in 1 hour" request is its own follow-up.
  const sent = (candidate: Candidate) =>
    candidate.type !== "remind_later" &&
    input.delivered.some((item) => item.type === candidate.type && item.localDate === candidate.localDate);
  // REMIND-07: one message when the review reminder falls within 30 minutes of another reminder of its
  // day, planned or already shown (or held late by the OS), even when an earlier run sent it. The
  // other one keeps its wording: the main sitting, the streak at risk or al-Kahf.
  const shown = [...input.delivered, ...(input.late ?? [])];
  const nearOther = (candidate: Candidate, others: readonly { type: string; localDate: LocalDate; at: Date }[]) =>
    others.some(
      (item) =>
        item.type !== "review_reminder" &&
        item.localDate === candidate.localDate &&
        Math.abs(item.at.getTime() - candidate.at.getTime()) <= REVIEW_MERGE_MINUTES * MINUTE,
    );
  // NOT-07 caps per date, counting everything that already fired that day, follow-ups included. A
  // follow-up ranks first, so it takes the place of the lowest-ranked later reminder of its day only
  // when the cap would otherwise be exceeded.
  const capDate = (date: LocalDate, list: readonly Candidate[]) => {
    const kept: Candidate[] = [];
    const dropped: Candidate[] = [];
    let used =
      input.delivered.filter((item) => item.localDate === date && item.at.getTime() <= now.getTime()).length +
      (input.late ?? []).filter((item) => item.localDate === date).length;
    const ordered = [...list].sort((a, b) => a.priority - b.priority || a.at.getTime() - b.at.getTime());
    for (const candidate of ordered.filter((item) => !item.late)) {
      if (used < DAILY_CAP) {
        kept.push(candidate);
        used += 1;
      } else dropped.push(candidate);
    }
    for (const candidate of ordered.filter((item) => item.late)) {
      if (used < LATE_DAY_CAP) {
        kept.push(candidate);
        used += 1;
      } else dropped.push(candidate);
    }
    return { kept, dropped };
  };

  // Day by day in date order: the timing filters, then the cap. A reminder sent and left unanswered
  // until a session, which replans, counts as ignored for the reminders after it (NOT-09), but only
  // one the cap keeps is sent. So within a day the timing runs again counting only the reminders the
  // first pass kept, and the next day starts from the kept ones.
  const accepted: Candidate[] = [];
  let projectedIgnored = input.ignoredCount ?? null;
  const byDate = new Map<LocalDate, Candidate[]>();
  for (const candidate of [...candidates].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    byDate.set(candidate.localDate, [...(byDate.get(candidate.localDate) ?? []), candidate]);
  }
  for (const date of [...byDate.keys()].sort()) {
    const list = byDate.get(date)!;
    const dayStart = projectedIgnored;
    const timeDate = (counts: (candidate: Candidate) => boolean) => {
      const timed: Candidate[] = [];
      const late: SkippedSlot[] = [];
      let projected = dayStart;
      for (const candidate of list) {
        const level = projected === null ? input.backoff : backoffLevel(projected);
        const reason = timingProblem(candidate, now, level, input.weekStart, clock) ?? (sent(candidate) ? "sent" : null);
        if (reason) late.push({ type: candidate.type, localDate: candidate.localDate, at: candidate.at, reason });
        else {
          timed.push(candidate);
          if (projected !== null && COUNTED_FOR_BACKOFF.has(candidate.type) && counts(candidate)) projected += 1;
        }
      }
      const merged = timed.filter(
        (candidate) => candidate.type === "review_reminder" && (nearOther(candidate, timed) || nearOther(candidate, shown)),
      );
      for (const candidate of merged) late.push({ type: candidate.type, localDate: candidate.localDate, at: candidate.at, reason: "merged" });
      const kept = timed.filter((candidate) => !merged.includes(candidate));
      return { timed: kept, skippedHere: late, ...capDate(date, kept) };
    };
    const first = timeDate(() => true);
    const firstKept = new Set(first.kept);
    const final = first.dropped.length === 0 ? first : timeDate((candidate) => firstKept.has(candidate));
    skipped.push(...final.skippedHere);
    for (const candidate of final.dropped) skipped.push({ type: candidate.type, localDate: date, at: candidate.at, reason: "cap" });
    accepted.push(...final.kept);
    if (dayStart !== null) projectedIgnored = dayStart + final.kept.filter((candidate) => COUNTED_FOR_BACKOFF.has(candidate.type)).length;
  }

  // Templates, in time order so earlier slots count toward later no-repeat checks.
  const random = input.random ?? Math.random;
  const history: TemplateUse[] = input.delivered.map((item) => ({ templateId: item.templateId, at: item.at }));
  const slots: PlannedSlot[] = [];
  for (const candidate of accepted.sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const template = chooseTemplate({
      type: candidate.type,
      family: candidate.family,
      at: candidate.at,
      vars: candidate.vars,
      history,
      random,
      preferredId: input.preferredTemplates?.get(`${candidate.type}|${candidate.localDate}`) ?? null,
    });
    if (!template) {
      skipped.push({ type: candidate.type, localDate: candidate.localDate, at: candidate.at, reason: "no_template" });
      continue;
    }
    history.push({ templateId: template.id, at: candidate.at });
    const vars: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(candidate.vars)) if (value !== undefined) vars[key] = value;
    slots.push({
      type: candidate.type,
      localDate: candidate.localDate,
      at: candidate.at,
      templateId: template.id,
      vars,
      route: candidate.route,
      ...(candidate.existingOnly ? { existingOnly: true } : {}),
    });
  }
  return { slots, skipped };
}

/** 8.0 `am` (before 12:00) and `pm` (12:00 to 17:00) for the slot's local time. */
function partOfDay(clock: DayClock, at: Date): TemplateVars {
  const minutes = clock.minutesOf(at);
  return { am: minutes < 12 * 60 ? 1 : undefined, pm: minutes >= 12 * 60 && minutes < 17 * 60 ? 1 : undefined };
}

/** 8.2.11: the comeback tier for a gap of missed days (excused, paused and rest days do not count). */
export function comebackTier(gap: number | null): TemplateFamily {
  if (gap === null || gap < 7) return "comebackShort";
  if (gap < 14) return "comeback7";
  if (gap < 30) return "comeback14";
  return "comeback30";
}

function timingProblem(
  candidate: Candidate,
  now: Date,
  level: BackoffLevel,
  weekStart: number,
  clock: DayClock,
): SkipReason | null {
  const at = candidate.at.getTime();
  if (at <= now.getTime()) return "past";
  if (at >= candidate.times.endsAt.getTime() || clock.dateOf(candidate.at) !== candidate.localDate) return "expired";
  if (!candidate.exemptQuiet && isQuietAt(candidate.times, candidate.at)) return "quiet";
  if (candidate.backoff && !keptByBackoff(level, candidate.localDate, clock.weekdayOf(candidate.localDate), weekStart)) {
    return "backoff";
  }
  return null;
}

/**
 * 6.3 cadence for a user without a live streak. At-risk weekly: daily. At-risk monthly: Fridays,
 * Mondays and the 1st of the month (fresh starts). Dormant: weekly for 4 weeks, then the 1st of
 * each month until 6 months, then stop, except one invitation on the first day of Ramadan.
 */
export function comebackCadence(
  days: readonly HabitDay[],
  date: LocalDate,
  weekday: number,
  ramadanStart: boolean,
): { backoff: boolean; ramadan: boolean } | null {
  const past = days.filter((day) => day.localDate < date).map((day) => day.localDate);
  if (past.length === 0) return null;
  const active = new Set(days.filter((day) => day.localDate <= date).map((day) => day.localDate));
  const firstDate = past.reduce((min, value) => (value < min ? value : min));
  const lastActive = past.reduce((max, value) => (value > max ? value : max));
  const state = userState(active, firstDate, date);
  const firstOfMonth = date.endsWith("-01");
  if (state === "at_risk_weekly") return { backoff: true, ramadan: false };
  if (state === "at_risk_monthly") {
    return weekday === 5 || weekday === 1 || firstOfMonth ? { backoff: true, ramadan: false } : null;
  }
  if (state === "dormant") {
    if (ramadanStart) return { backoff: false, ramadan: true };
    const since = diffDays(lastActive, date);
    if (DORMANT_WEEKLY_DAYS.includes(since)) return { backoff: false, ramadan: false };
    if (since <= DORMANT_MONTHLY_UNTIL_DAYS && firstOfMonth && since > DORMANT_WEEKLY_DAYS[DORMANT_WEEKLY_DAYS.length - 1]) {
      return { backoff: false, ramadan: false };
    }
  }
  return null;
}

function remindLaterCandidate(
  input: PlannerInput,
  today: LocalDate,
  timesFor: (date: LocalDate) => ReminderDayTimes,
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
  const length = state.streak.length;
  return {
    type: "remind_later",
    localDate: date,
    at,
    vars: { ...sharedVars(date), ...partOfDay(input.clock, at), days: length >= 1 && input.showStreak !== false ? length : undefined },
    route: "wird",
    priority: 0,
    exemptQuiet: false,
    backoff: false,
    late: false,
    times: timesFor(date),
  };
}
