import { awakeRoutine, inRoutine } from "@/lib/engagement/routine";
import { engagementTimes, eveningCueAt, type EngagementProfile, type EngagementTimes } from "@/lib/engagement/clock";
import { realDeadline, stakeLine, type RealDeadline } from "@/lib/engagement/deadline";
import { comebackStep, weeklyFallbackOn } from "@/lib/engagement/comeback";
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
import { monthGoalFact, type MonthGoal } from "@/lib/engagement/month";
import { lineSeed, seededRandom, type LineUse } from "@/lib/engagement/select";
import {
  stepAmountOn,
  makeUpStep,
} from "@/lib/engagement/step";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { isRestDay } from "@/lib/habit/rest-days";
import { minimumOn } from "@/lib/habit/minimum";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import type { HabitDay } from "@/lib/habit/types";
import { toDayMap } from "@/lib/habit/streak";
import {
  buildDayTimes,
  isQuietAt,
  resolveAnchorAt,
  makeUpCutoff,
  reviewFitsDay,
  type DayTimesInput,
  type ReminderDayTimes,
} from "@/lib/notifications/day-times";
import { createHabitProjector, type HabitProjector } from "@/lib/notifications/habit-projection";
import {
  chooseTemplate,
  encodeStep,
  hasTemplate,
  isWirdNotification,
  statsByTemplateKey,
  templateById,
  type TemplateUse,
  type TemplateVars,
} from "@/lib/notifications/templates";
import type { NotificationType, PlannedSlot } from "@/lib/notifications/types";
import {
  backoffLevel,
  dueVars,
  engagementClockOf,
  iconOf,
  inQuietNight,
  IOS_PENDING_LIMIT,
  isCoveredToday,
  isSetAsideToday,
  KIND_FAMILY,
  kindOfFamily,
  landmarkVars,
  later,
  laterFitsAt,
  laterHasRoom,
  MINUTE,
  morningLineOf,
  partOfDay,
  placeCheerOnSlots,
  PLAN_HORIZON_DAYS,
  plusMinutes,
  PRIORITY,
  remindLaterCandidate,
  remindLaterFits,
  reviewSittingGate,
  runLength,
  saidGraceCovers,
  SENSITIVE_FAMILIES,
  settleCandidatesByDate,
  shownMorning,
  skipOf,
  startDayKept,
  streakFingerprint,
  WIRD_SPACING_MINUTES,
  type BackoffLevel,
  type Candidate,
  type DeliveredReminder,
  type PlannedEvening,
  type PlannerInput,
  type PlanResult,
  type Season,
  type SkippedSlot,
} from "@/lib/notifications/planner-rules";

export {
  backoffLevel,
  engagementClockOf,
  inQuietNight,
  IOS_PENDING_LIMIT,
  isCoveredToday,
  isSetAsideToday,
  laterFitsAt,
  laterHasRoom,
  PLAN_HORIZON_DAYS,
  remindLaterFits,
  startDayKept,
  streakFingerprint,
  type BackoffLevel,
  type DeliveredReminder,
  type PlannerInput,
  type PlanResult,
  type Season,
  type SkippedSlot,
};

const EMPTY_TEMPLATE_USE: readonly TemplateUse[] = [];
/** 3.5: the bedtime reminder fires at most twice in any 7 days. */
const BEDTIME_PER_WEEK = 2;
const MAKE_UP_LEAD_MINUTES = 90;
/** 3.2: the earn-back note on window day 1 comes 30 minutes after the make-up cutoff, or at the anchor. */
const EARN_BACK_AFTER_CUTOFF_MINUTES = 30;
/** A replan this close to L schedules no new bedtime reminder, but keeps one already set. */
const BEDTIME_KEEP_ONLY_MINUTES = 15;
const START_STOP_DAY = 28;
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

/**
 * Spec 3. Plans every reminder for the next 14 local days from habit state, preferences and what
 * already fired. Pure: the platform adapter schedules the result.
 */
// Try moving only the ordinary main sitting. A second pure pass lets the real planner
// veto collisions, caps, protected copy, prayer exceptions and changes to other slots.
export function planNotifications(input: PlannerInput): PlanResult {
  if (
    !input.flexible ||
    !input.routineFor ||
    input.profile === "child" ||
    input.random ||
    input.standby === "restricted"
  )
    return buildPlan(input);
  const proposals = new Map<LocalDate, Date>();
  const baseline = buildPlan(input, undefined, proposals);
  if (!proposals.size) return baseline;
  const trial = buildPlan(input, proposals);
  const signature = (plan: PlanResult) =>
    plan.slots.map((slot) => {
      if (
        slot.type !== "wird_reminder" ||
        !proposals.has(slot.localDate) ||
        slot.cheer ||
        slot.intention ||
        templateById(slot.templateId)?.family !== "wird"
      )
        return slot;
      return [slot.type, slot.localDate, slot.route, slot.largeIcon, slot.sensitive];
    });
  if (JSON.stringify(signature(baseline)) !== JSON.stringify(signature(trial))) return baseline;
  return trial;
}

function buildPlan(
  input: PlannerInput,
  moves?: ReadonlyMap<LocalDate, Date>,
  proposals?: Map<LocalDate, Date>,
): PlanResult {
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
        Partial<Pick<Candidate, "route" | "priority" | "at">>,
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
      graceMakeUpPlanned = streakShown && facts.afterDeadline === "grace";
      add({
        type: "makeup_window",
        at: makeUpAt,
        vars: {
          ...base,
          days: streakDays(makeUp.streak.length),
          cutoff: times.prayerTimesSet ? "dhuhr" : "12:30",
          // 8.2.6: a held grace day covers yesterday if it is not made up, so the grace lines apply.
          graceCovers: graceMakeUpPlanned ? 1 : undefined,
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
      if (streakShown && headline.kind === "earn_back") {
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
      } else if (headline.kind === "at_risk" || headline.kind === "make_up_open" || headline.kind === "earn_back") {
        if (prefs.types.wird_reminder) {
          const morningLine = morningLineOf(lifecycle, morningFacts);
          const vars: TemplateVars = { ...wirdVars, ...morningLine.vars };
          const usable = hasTemplate("wird_reminder", morningLine.family, slotVars(vars, times.anchorAt, true));
          const ordinary =
            headline.kind === "at_risk" &&
            morningLine.family === "wird" &&
            !input.plannedCues?.has(date) &&
            !times.ramadanAnchor &&
            input.remindLater?.local_date !== date &&
            !input.cheer &&
            !input.buddy &&
            !(input.calmEveningsOn?.(date) ?? input.calmEvenings) &&
            input.nightSitterStartMinutes == null &&
            !input.eveningOnlyPlan &&
            !input.fadeUsualStart;
          const routine = ordinary ? awakeRoutine(input.routineFor?.(date), day) : null;
          let at = times.anchorAt;
          if (routine?.strong && input.flexible && !input.random && input.standby !== "restricted") {
            const chosen = resolveAnchorAt(clockInput, date, prefs.anchor);
            const next = clock.at(date, 5 * Math.round((clock.minutesOf(routine.center) - 10) / 5));
            if (
              +next >= +chosen &&
              +next <= +chosen + 90 * MINUTE &&
              Math.abs(+next - +at) >= 10 * MINUTE &&
              +next <= +day.sleepDayAt - 30 * MINUTE &&
              !isQuietAt(times, next) &&
              inRoutine(routine, next) &&
              (!times.reviewAt || next < times.reviewAt) &&
              next > now &&
              project(date, next).snapshot.headline.kind === "at_risk"
            ) {
              // A replan after the original time may retain the OS slot but cannot create a late alert.
              if (at <= now && input.pendingMain?.get(date) === +next) at = next;
              else if (at > now) {
                proposals?.set(date, next);
                at = moves?.get(date) ?? at;
              }
            }
          }
          morningCandidate({
            type: "wird_reminder",
            at,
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
    if (planWird && streakShown && prefs.types.grace_used && !graceShown) {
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
      streakShown &&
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

  const accepted = settleCandidatesByDate({
    candidates,
    input,
    deliveredTypeDates,
    shownByDate,
    engagementFor,
    skipped,
  });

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
    const familiar =
      candidate.family === "wird" &&
      !input.plannedCues?.has(candidate.localDate) &&
      !child &&
      !input.remindLater &&
      !input.calmEvenings &&
      inRoutine(
        awakeRoutine(input.routineFor?.(candidate.localDate), engagementFor(candidate.localDate)),
        candidate.at,
      );
    const template = chooseTemplate({
      familiar,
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

  const cheerPlaced = placeCheerOnSlots(slots, input, today, engagementFor);

  const plannedEvenings = new Set(slots.filter((slot) => slot.type === "streak_at_risk").map((slot) => slot.localDate));
  return {
    slots,
    skipped,
    evenings: evenings.filter((item) => plannedEvenings.has(item.localDate)),
    cheerPlaced,
    lifecycle: todayLifecycle,
  };
}
