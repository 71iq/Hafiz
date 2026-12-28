/**
 * Engagement spec v4, 8.6, 5.4, 5.5, 6.5, 7.2 and D-55: the session end as a model. The result line
 * for what the session did, the celebration it earned (a streak, wird-days or month milestone, one
 * of the past week that no surface showed, a first-week day, a return, an earn-back), the lines
 * that go with it (totals, wird days, the month ring), Zayt's clip and line, the khatm's own
 * screen, and at most one offer from the D-55 queue.
 *
 * Pure over the session's result (the strongest wird event and the habit overview read after it)
 * and the device context lib/engagement/session-end-load.ts reads, so the lifecycle suite builds the
 * session end the app shows. SessionHabitCards only renders it.
 *
 * Clips name the 5.6 export, which the Rive surface plays: A20 at the first-week level, and every A07
 * with the trick of the lifetime tier reached so far (5.9).
 */
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { copyPackKeys } from "@/lib/engagement/copy-pack-registry";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import {
  isFullDay,
  isFullDaysMilestone,
  isFullWeek,
  deriveFacts,
  graceEarnedOn,
  lifetimeTier,
} from "@/lib/engagement/facts";
import { doneAmount, weekdayName } from "@/lib/engagement/home-card";
import { minimumLeft } from "@/lib/engagement/step";
import { addDays, diffDays, startOfWeek } from "@/lib/habit/dates";
import { isRestDay } from "@/lib/habit/rest-days";
import { STREAK_GOAL_OPTIONS } from "@/lib/habit/milestones";
import {
  fullWeekKey,
  GRACE_MOMENT_KEY,
  KHATM_KEY,
  missedMoments,
  type MissedMoment,
} from "@/lib/engagement/missed-moments";
import { effectiveWeekStart, minimumFor } from "@/lib/habit/settings";
import { prayerLabel } from "@/lib/notifications/templates";
import {
  anchorAheadToday,
  CALENDAR_FROM_LIFETIME,
  DAY_TWO_OFFERS,
  deployedLine,
  EARN_BACK_NEED,
  EMPTY_MODEL,
  emptySessionContext,
  EXPECT_FROM,
  EXPECT_TO,
  GOAL_LATER_DAYS,
  hourOf,
  intentionDue,
  intentionOf,
  khatmStateOf,
  LISTENER_EVERY_DAYS,
  milestonesOf,
  milestoneSpeech,
  NAMED_TIERS,
  NO_OFFERS,
  pickSpeech,
  SESSION_OFFERS,
  SESSION_POOL_SLOT,
  SESSION_SPEECH_MEMORY_DAYS,
  SESSION_SURFACE,
  sessionEffort,
  sessionPoolClip,
  SPEECH,
  streakShownIn,
  type Milestones,
  type SessionClip,
  type SessionEndContext,
  type SessionEndModel,
  type SessionIntention,
  type SessionLine,
  type SessionMoment,
  type SessionOfferKind,
  type SessionOfferState,
  type SessionPoolClip,
  type SessionResult,
  type SessionSound,
  type SessionTotals,
} from "@/lib/engagement/session-end-rules";

export { GRACE_MOMENT_KEY, KHATM_KEY } from "@/lib/engagement/missed-moments";
export {
  SESSION_SURFACE,
  SESSION_SPEECH_MEMORY_DAYS,
  GOAL_LATER_DAYS,
  NO_OFFERS,
  emptySessionContext,
  SESSION_POOL_SLOT,
  khatmStateOf,
  type SessionResult,
  type SessionTotals,
  type SessionOfferState,
  type SessionEndContext,
  type SessionPoolClip,
  type SessionOfferKind,
  type SessionIntention,
  type SessionEndModel,
};

/**
 * GR2-03: whether the result card, Zayt and the khatm are the same whatever is left in today's plan
 * (`remaining`, which needs the resolver: the slowest read at the session end). When they are, the
 * card shows before that read returns; when the title or Zayt depend on it (a full day, a kept day),
 * the card waits for it. Offers are left out: they come with the second stage.
 */
export function cardSettledWithoutRemaining(result: SessionResult, context: SessionEndContext): boolean {
  const view = (remaining: number | null) => {
    const model = sessionEndModel(result, { ...context, remaining });
    return JSON.stringify([
      model.card,
      model.moment,
      model.zayt,
      model.khatm,
      model.rest,
      model.struggle,
      model.speech,
      model.poolClip,
      model.celebrations,
      model.firstShown,
    ]);
  };
  const none = view(null);
  return none === view(0) && none === view(1);
}

export function sessionEndModel(result: SessionResult, context: SessionEndContext): SessionEndModel {
  const effort = sessionEffort(result);
  const overview = result.overview;
  if (!overview) return { ...EMPTY_MODEL, rest: effort.rest, struggle: effort.struggle };
  const { language } = context;
  const options = { language, address: context.address };
  const keys: string[] = [];
  const line = (key: string, values: CopyValues = {}): SessionLine | null => {
    const text = renderCopy(key, values, options);
    if (text === null) return null;
    keys.push(key);
    return { key, text };
  };
  const today = overview.today;
  const settings = overview.settings;
  const showStreak = streakShownIn(result);
  const rest = settings.restWeekdays;
  const facts = deriveFacts({
    days: overview.days,
    snapshot: overview,
    rules: settings.rules,
    setupDate: context.setupDate ?? settings.setupDate,
    profile: settings.profile,
    showStreak,
    minimum: settings.minimum,
    restDay: overview.restToday,
    restDays: rest ? (date) => isRestDay(rest, date) : undefined,
  });
  const streakTitle = facts.consecutivePractice ? "se.milestone" : "se.milestone.protected";
  const event = result.event;
  const showZayt = settings.showZayt === true;
  const firstShown: string[] = [];
  const lines: SessionLine[] = [];
  const push = (entry: SessionLine | null) => {
    if (entry) lines.push(entry);
  };
  const doneToday = overview.streak.doneToday;
  const todayDay = overview.days.find((day) => day.localDate === today);

  // GOAL-04: the full portion is done once the minimum is met and nothing is left today.
  const full = doneToday && (todayDay?.fullMet === true || context.remaining === 0);
  const planLeft = context.remaining === null ? null : context.remaining > 0;

  let moment: SessionMoment | null = null;
  let title: SessionLine | null = null;
  let celebration = false;
  let eyebrow: SessionLine | null = null;
  let milestones: Milestones | null = null;
  let speechFamily: readonly string[] = [];
  let speechSlot = "";
  let speechValues: CopyValues = {};
  let partialSpeech: SessionLine | null = null;
  let grace: SessionLine | null = null;
  // 6.5 khatm (GR2-02): the session that made the whole Quran memorized opens its own full-screen
  // moment over the session end; the result card under it says the day as it would anyway.
  const khatmFirst = context.khatm === "first";
  let graceMoment = false;
  // The first grace line on the account records GRACE_MOMENT_KEY, whatever clip played with it.
  let celebrateGrace = false;
  // GR2-02: the moments of the past week that no surface showed (lib/engagement/missed-moments.ts).
  const owedOf = (skip: ReadonlySet<string>): readonly MissedMoment[] =>
    context.celebratedRead !== true
      ? []
      : missedMoments({
          days: overview.days,
          today,
          rules: settings.rules,
          showStreak,
          celebrated: context.celebrated,
          runStart: overview.streak.startDay,
          weekStart: effectiveWeekStart(settings, language),
          khatm: false,
          offApp: true,
          skip,
        });
  /** Keys of owed moments shown here without a wird event, and the full weeks said. */
  const lateKeys: string[] = [];
  // GR1-01, GR2-02: the card says each count once. The title names it; no other line repeats it.
  const named = new Set<number>();
  let titleCount = false;
  const streakLine = (days: number) => {
    named.add(days);
    return line(streakTitle, { days });
  };
  const lateLine = (late: NonNullable<Milestones["late"]>) => {
    named.add(late.days);
    if (late.offApp) return line("se.offappMilestone", { days: late.days });
    if (late.date === today) return line(streakTitle, { days: late.days });
    return line("se.late.streak", { days: late.days, weekday: weekdayName(late.date, language) });
  };
  const lifetimeLine = (hit: NonNullable<Milestones["lifetime"]>) => {
    named.add(hit.value);
    if (hit.date !== null && hit.date !== today) {
      return line("se.late.lifetime", { lifetime: hit.value, weekday: weekdayName(hit.date, language) });
    }
    return line("se.lifetimeMilestone", { lifetime: hit.value });
  };
  // 5.9: the new tier's trick, without the count the milestone line already says.
  const tierLine = (tier: number) => (tier <= NAMED_TIERS ? line(`se.grow.${tier}`) : line("se.grow.more"));

  if (event) {
    const result2 = { ...result, overview, event };
    milestones = milestonesOf(result2, facts, context, owedOf);
    // A first grace day or a full week from an earlier day is owed too; today's are this session's own.
    const earlier = owedOf(new Set());
    const owedGrace = earlier.some((owed) => owed.kind === "grace" && owed.date < today);
    const owedWeek = earlier.find((owed) => owed.kind === "week" && owed.date < today) ?? null;
    const first = facts.firstWeekDay;
    const anyMilestone =
      milestones.streak !== null ||
      milestones.late !== null ||
      milestones.lifetime !== null ||
      milestones.month !== null;
    const earnBack = showStreak && overview.headline.kind === "earn_back" ? overview.headline.earnBack : null;
    const madeUp = event.kind === "made_up";

    // The title: the rarest moment first (5.4's khatm, then a return over a milestone), first-week
    // lines over the milestone they carry (7.2 day 3 and 7).
    let titleFrom: "streak" | "late" | "lifetime" | "month" | null = null;
    if (facts.returnDay) {
      title = line("se.return", { lifetime: facts.lifetime });
      named.add(facts.lifetime);
      if (showStreak && facts.graceHeld >= 1) push(line("se.return.grace"));
    } else if (first !== null && !madeUp) {
      const yesterdayGrace = overview.days.find((day) => day.localDate === addDays(today, -1))?.status === "grace";
      if (!showStreak && first === 1) title = line("se.first1.plain");
      else if (showStreak && yesterdayGrace && first >= 2) title = line("se.firstGrace", { dayOrd: first });
      else if (first === 2) title = line(facts.firstRun && facts.consecutivePractice ? "se.first2" : "se.first2.any");
      else title = line(`se.first${first}`);
      if (showStreak && first === 1) push(line("se.first1.rules"));
    } else if (milestones.streak) {
      title = streakLine(milestones.streak.days);
      titleFrom = "streak";
      celebration = true;
    } else if (milestones.late) {
      title = lateLine(milestones.late);
      titleFrom = "late";
      celebration = true;
    } else if (milestones.lifetime) {
      title = lifetimeLine(milestones.lifetime);
      titleFrom = "lifetime";
      celebration = true;
    } else if (milestones.month) {
      title = line("se.month.met");
      titleFrom = "month";
      celebration = true;
    } else if (event.kind === "earned_back") {
      title = showStreak ? line("se.earn.back", { days: event.length }) : line("se.earn.back.plain");
    } else if (madeUp) {
      // 6.2: a make-up finished before 04:00 names the day it counted for.
      if (hourOf(context) < 4) title = line("se.countedFor", { weekday: weekdayName(event.madeUpDay, language) });
      else title = line(doneToday ? "se.madeUp.both" : "se.madeUp");
    } else if (earnBack && !earnBack.succeeded) {
      const path = earnBackPath(earnBack, today, doneToday, todayDay?.fullMet === true);
      const pathText = path
        ? (renderCopy(
            path.key,
            { weekday: path.weekdayDate ? weekdayName(path.weekdayDate, language) : undefined },
            options,
          ) ?? "")
        : "";
      const progress = line("se.earn.progress", {
        count: Math.min(EARN_BACK_NEED, earnBack.daysDone),
        need: EARN_BACK_NEED,
        path: pathText,
      });
      title = progress ? { ...progress, text: progress.text.trim() } : null;
    } else if (full) {
      title = line(settings.hafiz ? "se.fullHz" : "se.full");
    } else if (planLeft === true && context.pages && context.pages.total > 0) {
      title = line("se.kept", { doneN: context.pages.done, total: context.pages.total });
    } else if (planLeft === true) {
      // DAY-KEPT without page counts (an ayah plan, cards or only today's lesson left): today counts and
      // some of the plan is left. It names no kind of work, since the lesson alone may be what is left.
      title = line("se.kept.plain");
    }
    title ??= line("se.done");

    titleCount = titleFrom === "streak" || titleFrom === "late" || titleFrom === "lifetime";

    // A milestone the title does not carry is said in text (5.5: the higher rung plays), each count
    // once: a lifetime milestone of the same number as the streak's is already said (GR2-02). The
    // next stop is not named on a milestone card; Home's near and eve notes name it closer to it.
    if (milestones.streak && titleFrom !== "streak") push(streakLine(milestones.streak.days));
    if (milestones.late && titleFrom !== "late") push(lateLine(milestones.late));
    if (milestones.lifetime && titleFrom !== "lifetime" && !named.has(milestones.lifetime.value)) {
      push(lifetimeLine(milestones.lifetime));
    }
    if (milestones.month && titleFrom !== "month") push(line("se.month.met"));
    if (milestones.goal) push(line("se.goal.reached", { days: milestones.goal.days }));
    if (milestones.tier !== null && milestones.lifetime) push(tierLine(milestones.tier));
    celebration ||= anyMilestone;

    // GR1-06: today's wird closed a full week (2.4 fullWeeks), counted from the user's week start.
    // GR2-02: a full week no session end showed is said at the next one, and each is recorded once.
    const weekFirst = startOfWeek(today, effectiveWeekStart(settings, language));
    const weekKey = fullWeekKey(weekFirst);
    const fullWeek =
      doneToday &&
      first === null &&
      !context.celebrated.has(weekKey) &&
      diffDays(weekFirst, today) === 6 &&
      isFullWeek(new Map(overview.days.map((day) => [day.localDate, day])), weekFirst);
    if (fullWeek) lateKeys.push(weekKey);
    if (owedWeek) lateKeys.push(owedWeek.key);
    const weekSaid = fullWeek || owedWeek !== null;
    if (weekSaid) push(line("se.week"));

    // 5.4: the moment that picks Zayt's clip.
    const firstMilestone = first === 3 || first === 7;
    if (facts.returnDay) moment = "return";
    else if (anyMilestone || firstMilestone) moment = "milestone";
    else if (showStreak && event.kind === "earned_back") moment = "earnBack";
    else if (first !== null && first <= 6) moment = "first";
    else if (milestones.tier !== null) moment = "tier";
    else if (weekSaid) moment = "week";
    else if (madeUp || (earnBack && !earnBack.succeeded)) moment = madeUp ? "madeUp" : "earnDay";
    else if (full) moment = "full";
    else moment = "done";

    // Zayt's line for the moment (8.6), one per screen.
    switch (moment) {
      case "return":
        speechFamily = SPEECH.get("return") ?? [];
        break;
      case "milestone":
        if (milestones.tier !== null && milestones.lifetime) speechFamily = ["se.z.tier"];
        else if (first === 3) speechFamily = ["se.z.first3"];
        else if (milestones.month && !milestones.streak && !milestones.lifetime && !milestones.late) {
          speechFamily = SPEECH.get("month") ?? [];
        } else speechFamily = milestoneSpeech(titleCount);
        break;
      case "earnBack":
        speechFamily = SPEECH.get("earnBack") ?? [];
        break;
      case "first":
        speechFamily = [`se.z.first${first}`];
        break;
      case "tier":
        speechFamily = ["se.z.tier"];
        break;
      case "madeUp":
        speechFamily = SPEECH.get("madeUp") ?? [];
        break;
      case "full":
        speechFamily = SPEECH.get("full") ?? [];
        break;
      case "week":
        speechFamily = SPEECH.get(full ? "full" : "done") ?? [];
        break;
      default:
        // D-38: downloaded copy-pack lines join the done pool.
        speechFamily = [...(SPEECH.get("done") ?? []), ...copyPackKeys("session", "done")];
    }
    speechSlot = moment;

    // 2.4 graceEarned: the wird that brought a grace day gets its own moment, a marked line and, on an
    // ordinary day, Zayt's grace line. A new run's first grace day is said by se.return.grace or Home's
    // once-note, and the streak hidden names no grace day (D-17).
    if (
      showStreak &&
      doneToday &&
      !facts.returnDay &&
      ((overview.streak.startDay !== today && graceEarnedOn(overview.days, today, settings.rules)) || owedGrace)
    ) {
      grace = line("se.graceEarned", { g: facts.graceHeld });
      if (grace && !context.celebrated.has(GRACE_MOMENT_KEY)) celebrateGrace = true;
      if (grace && (moment === "done" || moment === "full")) {
        speechFamily = SPEECH.get("graceEarned") ?? speechFamily;
        speechSlot = "graceEarned";
        // GR1-06: the first grace day earned on the account plays A08s with the glint, once.
        if (!context.celebrated.has(GRACE_MOMENT_KEY)) {
          moment = "grace";
          graceMoment = true;
        }
      }
    }

    // The streak's count on an ordinary day, the count that rose (D-22).
    if (
      showStreak &&
      overview.streak.length >= 2 &&
      (moment === "done" ||
        moment === "full" ||
        moment === "grace" ||
        moment === "week" ||
        moment === "madeUp" ||
        moment === "earnDay") &&
      title?.key !== "se.return"
    ) {
      eyebrow = deployedLine("habitStreakDay", { n: overview.streak.length }, language);
    }
  } else {
    const makeUp = overview.streak.makeUpPending;
    const tally = context.tally;
    // The tally is yesterday's while a make-up is open, so it is weighed by yesterday's own minimum (LR-6).
    const targetMinimum = makeUp ? minimumFor(settings, addDays(today, -1)) : settings.minimum;
    const left = tally ? minimumLeft(targetMinimum, tally, context.planUnit) : null;
    const done = tally ? doneAmount(tally, context.planUnit, targetMinimum) : null;
    if (doneToday && !makeUp) {
      // P-08: after a done day nothing asks for more; the extra review is counted. GR2-02: a moment
      // of the past week that no surface showed (an earlier session end today closed before its card
      // filled) takes the title here, once.
      const owed = owedOf(new Set());
      const lateStreak = owed.find((item) => item.kind === "streak");
      const lateLife = owed.find((item) => item.kind === "lifetime");
      const owedGrace = owed.find((item) => item.kind === "grace");
      const owedWeek = owed.find((item) => item.kind === "week");
      if (lateStreak) {
        title = lateLine({
          days: lateStreak.days,
          key: lateStreak.key,
          date: lateStreak.date,
          offApp: lateStreak.offApp,
        });
        lateKeys.push(lateStreak.key);
      }
      if (lateLife) {
        const hit = { value: lateLife.value, key: lateLife.key, date: lateLife.date };
        if (!title) title = lifetimeLine(hit);
        else if (!named.has(lateLife.value)) push(lifetimeLine(hit));
        lateKeys.push(lateLife.key);
        const tier = lifetimeTier(lateLife.value);
        if (tier > lifetimeTier(lateLife.value - 1)) push(tierLine(tier));
      }
      if (title) {
        celebration = true;
        titleCount = true;
        moment = "milestone";
        speechFamily = milestoneSpeech(true);
        speechSlot = "milestone";
      } else title = line("se.extraDone");
      if (owedGrace && showStreak) {
        grace = line("se.graceEarned", { g: facts.graceHeld });
        if (grace) {
          celebrateGrace = true;
          if (moment === null) {
            moment = "grace";
            graceMoment = true;
            speechFamily = SPEECH.get("graceEarned") ?? [];
            speechSlot = "graceEarned";
          }
        }
      }
      if (owedWeek) {
        push(line("se.week"));
        lateKeys.push(owedWeek.key);
        if (moment === null) {
          moment = "week";
          speechFamily = SPEECH.get("done") ?? [];
          speechSlot = "week";
        }
      }
    } else if (tally && left && done) {
      moment = "partial";
      // 5.4 row 10: no clip; Zayt's partial line carries it with Show Zayt on.
      const zaytLine =
        showZayt && settings.zaytTalks !== false
          ? pickSpeech(SPEECH.get("partial") ?? [], "partial", { left }, facts, context, today)
          : null;
      if (zaytLine) keys.push(zaytLine.key);
      partialSpeech = zaytLine;
      title = zaytLine ?? line("se.partial", { done, left });
    }
  }

  // 6.5 khatm: its own screen, with the du'a apart (D-23). A Quran that already held is recorded
  // without a moment, so it never celebrates later.
  const khatmTitle = khatmFirst ? line("se.khatm.memorized") : null;
  const khatm = khatmTitle ? { title: khatmTitle, dua: line("se.khatm.dua") } : null;
  const khatmKeys = context.khatm === "first" || context.khatm === "held" ? [KHATM_KEY] : [];

  if (!title) {
    // No result to show: the rest suggestion still holds Zayt (WIRD-08); the struggle card never does.
    const restZayt =
      showZayt && effort.rest
        ? ({
            clip: "A11",
            animation: "A11",
            firstWeekDay: null,
            lifetimeTier: 0,
            card: "rest",
            sound: null,
            speech: null,
            slot: "rest",
          } as const)
        : null;
    return {
      ...EMPTY_MODEL,
      moment: effort.rest ? "rest" : null,
      zayt: restZayt,
      rest: effort.rest,
      struggle: effort.struggle,
      khatm,
      celebrations: khatmKeys,
      keys,
    };
  }

  // Days record no plan, so the count includes full days under earlier plans and is named full wird
  // days rather than revision days (WP-25 review).
  if (settings.hafiz && event && full && todayDay?.fullMet) {
    const count = overview.days.filter((day) => day.localDate <= today && isFullDay(day)).length;
    const marker = `fullRevision.${count}`;
    if (isFullDaysMilestone(count) && context.notesSeen[marker] === undefined) {
      push(line("se.fullMilestone", { n: count }));
      firstShown.push(marker);
    }
  }
  // Totals from the session's own row (8.6 se.result.totals until LR-3), and new lines.
  const totals = context.totals;
  if (totals && totals.pages > 0)
    push(line("se.result.totals", { pages: totals.pages, minutes: Math.max(1, totals.minutes) }));
  if (totals && totals.newLines > 0) push(line("se.result.new", { lines: totals.newLines }));
  if (context.surahNowSteady) push(line("se.result.surah", { surah: context.surahNowSteady }));

  if (event) {
    // Wird days (6.6), unless the title already names them.
    if (facts.lifetime >= 2 && !named.has(facts.lifetime) && !titleCount) {
      push(line("se.lifetime", { lifetime: facts.lifetime }));
    }
    // Near target (6.5): tomorrow's milestone, or one 2 to 3 days away, while the streak shows.
    if (showStreak && doneToday && !milestones?.streak && facts.streakMilestoneIn !== null) {
      if (facts.eve) push(line("se.eve", { milestone: facts.nextMilestone }));
      else if (facts.streakMilestoneIn >= 2 && facts.streakMilestoneIn <= 3) {
        push(line("se.near", { kDays: facts.streakMilestoneIn, milestone: facts.nextMilestone }));
      }
    }
    // The goal's progress (STR-19), while it runs, unless it is a count the card already names: a
    // goal set before the run counts from the run's first day, so its day is the streak's.
    const goal = overview.goal;
    if (showStreak && goal && !goal.reached && !named.has(goal.done))
      push(deployedLine("habitGoalProgress", { done: goal.done, target: goal.target }, language));
    // 6.6: the expectation line, once, between lifetime 30 and 40.
    const seenExpect = context.notesSeen.expect;
    if (
      facts.lifetime >= EXPECT_FROM &&
      facts.lifetime <= EXPECT_TO &&
      (seenExpect === undefined || seenExpect === today)
    ) {
      const expect = line("se.expect");
      if (expect) {
        lines.push(expect);
        if (seenExpect === undefined) firstShown.push("expect");
      }
    }
  }

  // The month ring (D-36): the count toward the goal while it can fill, full once met.
  let month: { line: SessionLine; progress: number } | null = null;
  const goal = context.month;
  if (event && goal && goal.planned > 0 && (goal.met || goal.stillPossible)) {
    const ring = goal.met
      ? milestones?.month
        ? line("se.month", { count: goal.count, target: goal.target })
        : line("se.month.met")
      : line("se.month", { count: goal.count, target: goal.target });
    if (ring) month = { line: ring, progress: goal.target > 0 ? Math.min(1, goal.count / goal.target) : 1 };
  }

  // Zayt (5.4): the rest suggestion holds it first; the struggle card never does (D-30).
  let zayt: SessionEndModel["zayt"] = null;
  if (showZayt) {
    if (effort.rest) {
      zayt = {
        clip: "A11",
        animation: "A11",
        firstWeekDay: null,
        lifetimeTier: 0,
        card: "rest",
        sound: null,
        speech: null,
        slot: "rest",
      };
    } else if (moment && moment !== "partial") {
      // GR1-06, 5.3: a hard session's ordinary moment gets A10's calm warm smile instead of a hop;
      // every celebration keeps its own clip. The struggle card itself never holds Zayt (D-23).
      const ordinary = moment === "done" || moment === "full" || moment === "madeUp" || moment === "earnDay";
      const clip: SessionClip =
        effort.struggle && ordinary
          ? "A10"
          : moment === "return"
            ? "A21"
            : moment === "milestone" || moment === "tier"
              ? "A07"
              : moment === "earnBack" || moment === "grace"
                ? "A08s"
                : moment === "first" || moment === "week"
                  ? "A20"
                  : moment === "madeUp" || moment === "earnDay"
                    ? "A08"
                    : moment === "full"
                      ? "A06c"
                      : sessionPoolClip(context.poolClip, facts.lifetime);
      // 5.5: the glint for rung 7 and above and for the first grace day; the drop otherwise.
      const sound: SessionSound = clip === "A07" || graceMoment ? "glint" : "drop";
      speechValues = { days: facts.streak };
      const speech =
        settings.zaytTalks === false ? null : pickSpeech(speechFamily, speechSlot, speechValues, facts, context, today);
      if (speech) keys.push(speech.key);
      zayt = {
        clip,
        animation: clip,
        // A full week plays A20 at its last level, the one with the sparkle (5.3).
        firstWeekDay: clip === "A20" ? (moment === "week" ? 6 : facts.firstWeekDay)
          : clip === "A07" && facts.firstWeekDay === 7 ? 7 : null,
        lifetimeTier: lifetimeTier(facts.lifetime),
        card: "result",
        sound,
        speech,
        slot: speechSlot,
      };
    }
  }

  // D-55: at most one offer, from the fixed queue, one a day. Rest and the struggle card answer how
  // the session went and take the offer's place.
  let offer: SessionOfferKind | null = null;
  const offers = context.offers;
  const madeUpTodayOpen = event?.kind === "made_up" && !doneToday;
  if (!effort.rest && !effort.struggle && !offers.shownToday) {
    const first = facts.firstWeekDay;
    const milestoneDay = moment === "milestone" || moment === "tier" || khatmFirst;
    const due = (kind: SessionOfferKind): boolean => {
      switch (kind) {
        case "pace":
          return !!event && !settings.settingsLocked && offers.pace !== null;
        case "permission":
          return (
            event !== null &&
            doneToday &&
            offers.permission !== null &&
            (offers.permission.number <= 2 || (offers.permission.number === 4 && facts.returnDay))
          );
        case "intention":
          // After a make-up with today open it is for today, so it needs today's anchor still ahead.
          return (
            event !== null &&
            intentionDue(facts, context) &&
            (!madeUpTodayOpen || anchorAheadToday(offers.anchor, context))
          );
        case "reason":
          // 7.1: on the second wird day; child profiles never see it.
          return event !== null && first === 2 && !facts.child && !offers.reasonDone;
        case "widget":
          return event !== null && offers.widget;
        case "calendar":
          return event !== null && facts.lifetime >= CALENDAR_FROM_LIFETIME && !offers.calendarShown;
        case "goal":
          return (
            !settings.settingsLocked &&
            event !== null &&
            showStreak &&
            !overview.goal &&
            overview.streak.length >= 1 &&
            (first === null || first === 7) &&
            !(offers.goalLaterUntil !== null && today < offers.goalLaterUntil)
          );
        case "listener":
          return (
            event !== null &&
            !facts.child &&
            offers.listener !== null &&
            doneToday &&
            planLeft === false &&
            (offers.listenerShownOn === null || addDays(offers.listenerShownOn, LISTENER_EVERY_DAYS) <= today)
          );
      }
    };
    // 7.2: day 6 has no offer; a milestone day has none (A07), except the first week's own offer.
    const allowed = (kind: SessionOfferKind): boolean => {
      if (first === 6) return false;
      if (!milestoneDay) return true;
      if (first === 7) return kind === "goal";
      if (first === 3) return kind === "intention";
      return false;
    };
    offer = (first === 2 ? DAY_TWO_OFFERS : SESSION_OFFERS).find((kind) => allowed(kind) && due(kind)) ?? null;
  }

  const intention = offer === "intention" ? intentionOf(offers.anchor, madeUpTodayOpen, today, context) : null;
  if (intention) {
    if (intention.title) keys.push(intention.title.key);
    for (const option of intention.options) keys.push(option.line.key);
  }
  const goalOffer =
    offer === "goal"
      ? (() => {
          const goalTitle = line("se.goal.title");
          const later = line("se.goal.later");
          const goalOptions = STREAK_GOAL_OPTIONS.flatMap((days) => {
            const option = line("se.goal.option", { days });
            return option ? [{ ...option, days }] : [];
          });
          return goalTitle && later ? { title: goalTitle, options: goalOptions, later } : null;
        })()
      : null;
  const listener =
    offer === "listener" && offers.listener
      ? line(facts.minIsOnePage ? "se.prompt.listener" : "se.prompt.listener.any", { listener: offers.listener })
      : null;
  const permission =
    offer === "permission" && offers.permission?.anchor.kind === "prayer"
      ? line(facts.returnDay ? "se.prompt.permission.return" : "se.prompt.permission", {
          prayer: prayerLabel(offers.permission.anchor.prayer, language),
        })
      : null;
  const calendar = offer === "calendar" ? line("se.prompt.calendar") : null;
  const reason =
    offer === "reason"
      ? (() => {
          const reasonTitle = line("se.reason.title");
          const hint = line("se.reason.hint");
          const skip = line("se.reason.skip");
          const starters = ["s1", "s2", "s3", "s4"].flatMap((id) => {
            const starter = line(`se.reason.${id}`);
            return starter ? [starter] : [];
          });
          return reasonTitle && hint && skip ? { title: reasonTitle, hint, starters, skip } : null;
        })()
      : null;

  const celebrations = milestones
    ? [milestones.streak, milestones.late, milestones.lifetime, milestones.month, milestones.goal].flatMap((hit) =>
        hit ? [hit.key] : [],
      )
    : [];
  celebrations.push(...lateKeys, ...khatmKeys);
  if (celebrateGrace || graceMoment) celebrations.push(GRACE_MOMENT_KEY);

  return {
    card: { eyebrow, title, celebration, grace, lines, month },
    moment: effort.rest ? "rest" : moment,
    zayt,
    rest: effort.rest,
    struggle: effort.struggle,
    khatm,
    offer: offer === "goal" && !goalOffer ? null : offer,
    intention,
    goal: goalOffer,
    listener,
    permission,
    calendar,
    reason,
    speech: zayt?.speech
      ? { slot: zayt.slot, line: zayt.speech }
      : partialSpeech
        ? { slot: "partial", line: partialSpeech }
        : null,
    poolClip: zayt?.clip === "A06" || zayt?.clip === "A06b" ? zayt.clip : null,
    celebrations,
    firstShown,
    keys,
  };
}

/**
 * STR-20's next version is the tomorrow intention, one of the session end's offers (7.2, D-55), so
 * Done keeps its own text. A label on Done said "back tomorrow" after a make-up that left today open.
 */
export function showsCommitment(_input: SessionResult): boolean {
  return false;
}
