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
import type { PaceReview } from "@/lib/engagement/pace";
import type { PermissionPrompt } from "@/lib/notifications/permission";
import { INTENTION_EVENTS } from "@/lib/engagement/intention";
import type { AddressForm } from "@/lib/engagement/address";
import { renderCopy, type CopyLanguage, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { copyMetaOf, copyPackKeys } from "@/lib/engagement/copy-pack-registry";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import {
  isFullDay,
  isFullDaysMilestone,
  isFullWeek,
  deriveFacts,
  graceEarnedOn,
  isLifetimeMilestone,
  lifetimeTier,
  type EngagementFacts,
} from "@/lib/engagement/facts";
import { doneAmount, weekdayName } from "@/lib/engagement/home-card";
import type { MonthGoal } from "@/lib/engagement/month";
import { datedHistory, selectDatedLine, type DatedUse } from "@/lib/engagement/select";
import { minimumLeft, type PlanUnit } from "@/lib/engagement/step";
import { addDays, diffDays, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { isRestDay } from "@/lib/habit/rest-days";
import { isStreakMilestone, STREAK_GOAL_OPTIONS } from "@/lib/habit/milestones";
import {
  fullWeekKey,
  GRACE_MOMENT_KEY,
  KHATM_KEY,
  missedMoments,
  type MissedMoment,
} from "@/lib/engagement/missed-moments";
import type { WirdTally } from "@/lib/habit/minimum";
import type { HabitOverview, WirdProgressEvent } from "@/lib/habit/queries";
import { celebratedKey, effectiveWeekStart, minimumFor } from "@/lib/habit/settings";
import { deviceClock, formatClockMinutesForDisplay, type DayClock } from "@/lib/notifications/clock";
import { prayerLabel } from "@/lib/notifications/templates";
import { FALLBACK_PRAYER_MINUTES } from "@/lib/prayer/times";
import { formatNumber } from "@/lib/i18n/count";
import { strings as STRINGS } from "@/lib/i18n/strings";
import type { ReminderAnchor } from "@/lib/notifications/types";
import type { ZaytSmallAnimation } from "@/lib/zayt/animations";

/** engagement_log surface for the session end's Zayt lines and offers (D-10, D-55). */
export const SESSION_SURFACE = "session";
/** 3.9: the days of session-end picks the loader reads for the 10-day rule, month-2 variety and recency. */
export const SESSION_SPEECH_MEMORY_DAYS = 60;
/** ETH-05: suggest rest after this much review in one session. */
const REST_SUGGESTION_MS = 45 * 60_000;
/** 6.5: "Not now" on the goal offer holds for 14 days. */
export const GOAL_LATER_DAYS = 14;
/** 8.6 se.prompt.listener: weekly at most. */
const LISTENER_EVERY_DAYS = 7;
/** 8.6 se.prompt.calendar: from lifetime day 8, once. */
const CALENDAR_FROM_LIFETIME = 8;
/** 6.6 se.expect: once, between lifetime 30 and 40. */
const EXPECT_FROM = 30;
const EXPECT_TO = 40;
/** Earn-back asks for 3 wird days (lib/habit/earn-back.ts). */
const EARN_BACK_NEED = 3;
/** 5.9: a tier above 8 has the `more` story line. */
const NAMED_TIERS = 8;
export { GRACE_MOMENT_KEY, KHATM_KEY } from "@/lib/engagement/missed-moments";

type SessionWirdEvent = Exclude<WirdProgressEvent, { kind: "none" }>;

/** What a session screen passes to the session end: its strongest wird event and the overview after it. */
export type SessionResult = Readonly<{
  /** The strongest wird event this session produced, or null. */
  event: SessionWirdEvent | null;
  overview: HabitOverview | null;
  againCount: number;
  total: number;
  durationMs: number;
}>;

/** The session's own review_sessions row (8.6 se.result.totals, se.result.new). */
export type SessionTotals = Readonly<{ pages: number; minutes: number; newLines: number }>;

/** What the D-55 offers need from the device; each is null or false when not due. */
export type SessionOfferState = Readonly<{
  /** An offer already showed at a session end today (one a day). */
  shownToday: boolean;
  pace: PaceReview | null;
  /** The reminder anchor when the permission ask is due (ONB-02, ONB-03), else null. */
  permission: (PermissionPrompt & { anchor: ReminderAnchor }) | null;
  /** The reminder anchor the tomorrow intention names (STR-20). */
  anchor: ReminderAnchor | null;
  /** The anchor's instant today, for an intention for today; null derives it from the fallback times. */
  anchorTodayAt: Date | null;
  /** The widget offer's ladder has a rung due and the launcher can pin one (4.9). */
  widget: boolean;
  /** The calendar offer was already shown on this device. */
  calendarShown: boolean;
  /** "Not now" on the goal offer holds until this date. */
  goalLaterUntil: LocalDate | null;
  /** "Someone I recite to" (6.9), or null. */
  listener: string | null;
  /** The last date the listener prompt showed. */
  listenerShownOn: LocalDate | null;
  /** 7.1: the user already wrote or chose a reason, or skipped it. */
  reasonDone: boolean;
}>;

export type SessionEndContext = Readonly<{
  now: Date;
  language: CopyLanguage;
  address?: AddressForm;
  /** The device clock for the hour; tests pass their own. */
  clock?: Pick<DayClock, "minutesOf">;
  totals: SessionTotals | null;
  /**
   * GR1-05 (LR-3 fallback): the surah this session's page grades lifted from weak to steady, named
   * as the reminders name it, or null (lib/engagement/surah-result.ts).
   */
  surahNowSteady?: string | null;
  /** Today's plan work left plus the daily cards left at the base budget (GOAL-04), or null while unknown. */
  remaining: number | null;
  /** A page plan's pages today, for se.kept. */
  pages: Readonly<{ done: number; total: number }> | null;
  planUnit: PlanUnit;
  /** The target day's tally when the session ended below the minimum. */
  tally: WirdTally | null;
  month: MonthGoal | null;
  /** 6.5: every habit_celebrated_* key on the account. */
  celebrated: ReadonlySet<string>;
  /**
   * GR2-02: `celebrated` was read, so a moment of the past week missing from it is owed. False or
   * absent when the read failed: nothing late is claimed from an empty set.
   */
  celebratedRead?: boolean;
  /**
   * D-10, 3.9: today's stored Zayt lines by slot, and what the session end showed before today:
   * `shown` with dates (the loader reads 60 days), or only the keys of the last 10 days as `recent`.
   */
  speech: Readonly<{
    today: Readonly<Record<string, string>>;
    recent: readonly string[];
    shown?: readonly DatedUse[];
  }>;
  /**
   * 5.4 row 9: the A06 pool clip this device stored for today, and the last one it stored before
   * today, from the engagement log. Absent or null without a record.
   */
  poolClip?: Readonly<{ today: string | null; before: string | null }>;
  /** Once-lines this device showed, by id, with the date. */
  notesSeen: Readonly<Record<string, LocalDate>>;
  offers: SessionOfferState;
  /** The day of Ramadan today (1 to 30), or null outside it. */
  ramadanDay: number | null;
  setupDate?: LocalDate | null;
  /**
   * 6.5 khatm (GR1-06): isFullHafiz (lib/hifz/memorized-ayahs.ts, on any plan) holds and KHATM_KEY is not recorded. "first" when this session
   * made it hold (it added a memorized page or unlocked quran_complete on an undeclared plan), "held"
   * when it already held, which records the key without a moment. Absent or null otherwise.
   */
  khatm?: "first" | "held" | null;
}>;

export const NO_OFFERS: SessionOfferState = {
  shownToday: false,
  pace: null,
  permission: null,
  anchor: null,
  anchorTodayAt: null,
  widget: false,
  calendarShown: true,
  goalLaterUntil: null,
  listener: null,
  listenerShownOn: null,
  reasonDone: true,
};

/** A context with nothing read from the device: no totals, no month, no offers but the ones passed. */
export function emptySessionContext(
  input: Readonly<{ now: Date; language: CopyLanguage }> & Partial<SessionEndContext>,
): SessionEndContext {
  return {
    totals: null,
    remaining: null,
    pages: null,
    planUnit: null,
    tally: null,
    month: null,
    celebrated: new Set(),
    speech: { today: {}, recent: [] },
    notesSeen: {},
    offers: NO_OFFERS,
    ramadanDay: null,
    ...input,
  };
}

type SessionLine = Readonly<{ key: string; text: string }>;

/** 5.4: the moment that picks the clip, first match wins. */
type SessionMoment =
  | "rest"
  | "return"
  | "milestone"
  | "earnBack"
  | "first"
  | "tier"
  | "week"
  | "madeUp"
  | "earnDay"
  | "full"
  | "grace"
  | "done"
  | "partial";

/** 5.4 and 5.6 clip names. */
type SessionClip = "A11" | "A21" | "A07" | "A08s" | "A20" | "A08" | "A06c" | "A06" | "A06b" | "A10";
/** 5.5: the reward sound after practice: the drop, or the glint for the rarer rungs. */
type SessionSound = "drop" | "glint";
export type SessionPoolClip = "A06" | "A06b";

/** The engagement-log slot on the session surface that remembers the A06 pool clip (5.4 row 9). */
export const SESSION_POOL_SLOT = "clip.a06";

/**
 * 5.4 row 9: the A06 pool plays the clip not shown last on this device. Today's stored clip stays, so
 * a reload of the same day does not swap it; without any record the parity of lifetime wird days picks.
 */
function sessionPoolClip(memory: SessionEndContext["poolClip"], lifetime: number): SessionPoolClip {
  if (memory?.today === "A06" || memory?.today === "A06b") return memory.today;
  if (memory?.before === "A06") return "A06b";
  if (memory?.before === "A06b") return "A06";
  return lifetime % 2 === 0 ? "A06b" : "A06";
}

/** D-55 queue order. The fade offer (D-49) is Home's (3.8 step 6, TimingOfferCard), not a session-end offer. */
const SESSION_OFFERS = [
  "permission",
  "pace",
  "intention",
  "reason",
  "widget",
  "calendar",
  "goal",
  "listener",
] as const;
/**
 * 7.2 day 2: the reason card, else the tomorrow intention. The reason card is offered only on this
 * day, so it goes ahead of a permission ask, which can wait for the next day with an offer (a first
 * in-app "Not now" makes ask 2 due the next day). The pace check after a large raise (6.11) stays first.
 */
const DAY_TWO_OFFERS: readonly SessionOfferKind[] = [
  "pace",
  "reason",
  "permission",
  "intention",
  "widget",
  "calendar",
  "goal",
  "listener",
];
export type SessionOfferKind = (typeof SESSION_OFFERS)[number];

type SessionIntentionOption = Readonly<{ id: string; line: SessionLine }>;

export type SessionIntention = Readonly<{
  /** se.intent.title, or null when the intention is for today (se.intent.today). */
  title: SessionLine | null;
  options: readonly SessionIntentionOption[];
  /** What the card says after the anchor option, by option id. */
  confirm: Readonly<Record<string, SessionLine>>;
  /** The date the intention is for. */
  forDate: LocalDate;
}>;

export type SessionEndModel = Readonly<{
  /** The result card: shown after a wird event, a session below the minimum, or extra review on a done day. */
  card: Readonly<{
    /** "Day {{n}}" of the streak on an ordinary day. */
    eyebrow: SessionLine | null;
    title: SessionLine;
    /** A celebration (rung 7): the title gets the sparkle mark. */
    celebration: boolean;
    /** Today's wird earned a grace day (2.4 graceEarned): its own marked line under the title. */
    grace: SessionLine | null;
    lines: readonly SessionLine[];
    month: Readonly<{ line: SessionLine; progress: number }> | null;
  }> | null;
  moment: SessionMoment | null;
  zayt: Readonly<{
    clip: SessionClip;
    animation: ZaytSmallAnimation;
    /** A20's first-week level, 1 to 6, or null for any other clip. */
    firstWeekDay: number | null;
    /** The lifetime tier (5.9), whose trick every A07 plays from then on. */
    lifetimeTier: number;
    /** The card Zayt sits in: the result card, or the rest suggestion. */
    card: "result" | "rest";
    /** 5.5: the sound the result card plays with Zayt sounds on; null for the rest card. */
    sound: SessionSound | null;
    speech: SessionLine | null;
    /** D-10 slot for the stored line. */
    slot: string;
  }> | null;
  rest: boolean;
  /** A hard session: the deployed encouragement with its Muslim 798 note, never with Zayt (D-23, D-30). */
  struggle: boolean;
  /**
   * 6.5 khatm (GR2-02): the full-screen moment over the session end, with its title and se.khatm.dua
   * in a card of its own, never beside Zayt (D-23). The result card under it says the day only.
   */
  khatm: Readonly<{ title: SessionLine; dua: SessionLine | null }> | null;
  offer: SessionOfferKind | null;
  intention: SessionIntention | null;
  goal: Readonly<{
    title: SessionLine;
    options: readonly (SessionLine & { days: number })[];
    later: SessionLine;
  }> | null;
  listener: SessionLine | null;
  permission: SessionLine | null;
  calendar: SessionLine | null;
  /** 7.1: the reason card, with its starters (the user's own words, not app theming). */
  reason: Readonly<{
    title: SessionLine;
    hint: SessionLine;
    starters: readonly SessionLine[];
    skip: SessionLine;
  }> | null;
  /**
   * D-10 and 3.9: the Zayt line this session end shows and its slot, for the caller to store: the
   * result card's line, or the partial line that is the title (5.4 row 10 has no clip).
   */
  speech: Readonly<{ slot: string; line: SessionLine }> | null;
  /** 5.4 row 9: the A06 pool clip this session end shows, for the caller to store under SESSION_POOL_SLOT. */
  poolClip: SessionPoolClip | null;
  /** 6.5: celebration keys to record once this session end shows. */
  celebrations: readonly string[];
  /** Once-lines shown here for the first time, for the caller to remember. */
  firstShown: readonly string[];
  /** Every key the model renders, for the copy checks. */
  keys: readonly string[];
}>;

const EMPTY_MODEL: SessionEndModel = {
  card: null,
  moment: null,
  zayt: null,
  rest: false,
  struggle: false,
  khatm: null,
  offer: null,
  intention: null,
  goal: null,
  listener: null,
  permission: null,
  calendar: null,
  reason: null,
  speech: null,
  poolClip: null,
  celebrations: [],
  firstShown: [],
  keys: [],
};

/** 6.10, D-17: the streak is shown unless the user hid it; while the setting loads it counts as shown. */
function streakShownIn(result: Pick<SessionResult, "overview">): boolean {
  return result.overview?.settings?.showStreak !== false;
}

/** ETH-05 and the struggle card: how the session went, by time and by Again grades. */
function sessionEffort(result: Pick<SessionResult, "durationMs" | "againCount" | "total">): {
  rest: boolean;
  struggle: boolean;
} {
  const rest = result.durationMs >= REST_SUGGESTION_MS;
  const struggle = !rest && result.againCount >= 3 && result.total > 0 && result.againCount / result.total >= 0.3;
  return { rest, struggle };
}

/** Zayt's session-end lines by family, in bank order (8.6). */
const SPEECH: ReadonlyMap<string, readonly string[]> = (() => {
  const families = new Map<string, string[]>();
  for (const [key, meta] of Object.entries(COPY_META) as [string, CopyMeta][]) {
    if (!key.startsWith("se.z.")) continue;
    const list = families.get(meta.family) ?? [];
    list.push(key);
    families.set(meta.family, list);
  }
  return families;
})();

/**
 * 6.5 khatm (GR1-06): whether this session end celebrates the whole Quran memorized. isFullHafiz
 * (`hafiz`) first holds in the session that completed it (`completedHere`, read by
 * session-end-load's completedQuranDuring) on a plan that never declared the whole Quran: "first".
 * A declaration, or a Quran already complete before this session, is "held": recorded once so it
 * never celebrates later. Null once recorded.
 */
export function khatmStateOf(
  input: Readonly<{ hafiz: boolean; celebrated: ReadonlySet<string>; declaredWhole: boolean; completedHere: boolean }>,
): "first" | "held" | null {
  if (!input.hafiz || input.celebrated.has(KHATM_KEY)) return null;
  return !input.declaredWhole && input.completedHere ? "first" : "held";
}

/** se.z.milestone4 ("Big number.") points at the count, which the title already says (GR1-01, GR2-02). */
const NUMBER_SPEECH = "se.z.milestone4";

/** Zayt's milestone lines; when the title names the count, the one that points at it is left out. */
function milestoneSpeech(titleCount: boolean): readonly string[] {
  const family = SPEECH.get("milestone") ?? [];
  return titleCount ? family.filter((key) => key !== NUMBER_SPEECH) : family;
}

type Milestones = Readonly<{
  /** A streak milestone this session reached, with its celebration key. */
  streak: Readonly<{ days: number; key: string }> | null;
  /**
   * GR2-02: one reached in the past week that no surface showed: an off-app entry's (6.5) or one
   * whose session end closed before its card filled (lib/engagement/missed-moments.ts).
   */
  late: Readonly<{ days: number; key: string; date: LocalDate; offApp: boolean }> | null;
  /** `date` is set when the milestone was reached on an earlier day and is shown late. */
  lifetime: Readonly<{ value: number; key: string; date: LocalDate | null }> | null;
  month: Readonly<{ key: string }> | null;
  /** A new lifetime tier (5.9): its number. */
  tier: number | null;
  goal: Readonly<{ days: number; key: string }> | null;
}>;

/** Wird days this session added: two when it made up yesterday and met today's minimum too. */
function daysAdded(event: SessionWirdEvent, overview: HabitOverview): number {
  return event.kind === "made_up" && overview.streak.doneToday ? 2 : 1;
}

/**
 * 6.5: the milestones this session end celebrates, each once per account by its synced key. One
 * reached in the past week that no surface showed (an off-app entry's, D-16, or one whose session end
 * closed before its card filled, GR2-02) comes with the next session end with a wird event.
 */
function milestonesOf(
  result: SessionResult & { overview: HabitOverview; event: SessionWirdEvent },
  facts: EngagementFacts,
  context: SessionEndContext,
  owedOf: (skip: ReadonlySet<string>) => readonly MissedMoment[],
): Milestones {
  const { overview, event } = result;
  const { celebrated } = context;
  const fresh = (key: string) => !celebrated.has(key);
  const showStreak = streakShownIn(result);
  const added = daysAdded(event, overview);

  // Every streak length this session reached: a make-up measured its event before today counted, so
  // when today's minimum is met too the run grew once more (overview.streak.length). The largest
  // milestone among them is celebrated, keyed on the length it names.
  const runStart = overview.streak.startDay;
  const reached = added === 2 ? overview.streak.length : event.length;
  let streak: Milestones["streak"] = null;
  if (showStreak && runStart) {
    for (let length = reached; length > reached - added && length > 0; length -= 1) {
      const key = celebratedKey(runStart, length);
      if (isStreakMilestone(length) && fresh(key)) {
        streak = { days: length, key };
        break;
      }
    }
  }

  const lifetime = facts.lifetime;
  let lifetimeHit: Milestones["lifetime"] = null;
  for (let value = lifetime; value > lifetime - added && value > 0; value -= 1) {
    const key = celebratedKey("life", value);
    if (isLifetimeMilestone(value) && fresh(key)) {
      lifetimeHit = { value, key, date: null };
      break;
    }
  }

  const month = context.month;
  const monthKey = month ? celebratedKey(month.id, "met") : null;
  const monthHit =
    month && monthKey && month.met && month.count - added < month.target && fresh(monthKey) ? { key: monthKey } : null;

  const goal = overview.goal;
  const goalSetting = overview.settings.goal;
  const goalKey = goal && goalSetting ? celebratedKey(`goal${goalSetting.start}`, goal.target) : null;
  const goalHit =
    showStreak && goal && goalKey && goal.reached && goal.done === goal.target && fresh(goalKey)
      ? { days: goal.target, key: goalKey }
      : null;

  // Owed milestones of the past week (5.4 row 4, 5.5): the largest streak milestone of the run this
  // session continues, and a lifetime milestone, that no surface recorded yet.
  const skip = new Set([streak?.key, lifetimeHit?.key].filter((key): key is string => !!key));
  let late: Milestones["late"] = null;
  for (const owed of owedOf(skip)) {
    if (owed.kind === "streak") late = { days: owed.days, key: owed.key, date: owed.date, offApp: owed.offApp };
    if (owed.kind === "lifetime" && lifetimeHit === null) {
      lifetimeHit = { value: owed.value, key: owed.key, date: owed.date };
    }
  }
  // 5.9: every tier threshold is a lifetime milestone, so a tier is new exactly when its milestone is
  // celebrated here, once per account.
  const hit = lifetimeHit;
  const tier = hit && lifetimeTier(hit.value) > lifetimeTier(hit.value - 1) ? lifetimeTier(hit.value) : null;
  return { streak, late, lifetime: hit, month: monthHit, tier, goal: goalHit };
}

function hourOf(context: SessionEndContext): number {
  return Math.floor((context.clock ?? deviceClock).minutesOf(context.now) / 60);
}

/** Whether a session-end Zayt line may show now (8.0 predicates). */
function speechEligible(key: string, facts: EngagementFacts, context: SessionEndContext): boolean {
  const meta = copyMetaOf(key);
  if (!meta) return false;
  if (meta.adult && facts.child) return false;
  const hour = hourOf(context);
  for (const pred of meta.preds ?? []) {
    if (pred === "am" && hour >= 12) return false;
    if (pred === "pm" && (hour < 12 || hour >= 17)) return false;
    if (pred === "streak" && !(facts.showStreak && facts.streak >= 2)) return false;
    if (pred === "!ramadan" && context.ramadanDay !== null) return false;
    // GR1-06: a seasonal copy-pack line shows only in Ramadan.
    if (pred === "ramadan" && context.ramadanDay === null) return false;
  }
  // 8.6 se.z.done14: "after 17:00".
  if (key === "se.z.done14") return hour >= 17;
  return true;
}

/**
 * D-10 and 3.9: the stored key for this slot while it is still eligible; otherwise the 3.9 selection
 * for the date and slot over the eligible lines.
 */
function pickSpeech(
  keys: readonly string[],
  slot: string,
  values: CopyValues,
  facts: EngagementFacts,
  context: SessionEndContext,
  today: LocalDate,
): SessionLine | null {
  const options = { language: context.language, address: context.address };
  const lines = keys.flatMap((key) => {
    if (!speechEligible(key, facts, context)) return [];
    const text = renderCopy(key, values, options);
    return text === null ? [] : [{ key, text }];
  });
  if (lines.length === 0) return null;
  const stored = context.speech.today[slot];
  const kept = lines.find((line) => line.key === stored);
  if (kept) return kept;
  // 3.9: the shared selection, seeded by the date and slot.
  return selectDatedLine({
    candidates: lines,
    keyOf: (line) => line.key,
    date: today,
    seed: `${today}|${SESSION_SURFACE}|${slot}`,
    history: datedHistory(today, context.speech.shown, context.speech.recent),
  });
}

function anchorLine(
  anchor: ReminderAnchor | null,
  prayerKey: string,
  clockKey: string,
  language: CopyLanguage,
  options: Readonly<{ language: CopyLanguage; address?: AddressForm }>,
): SessionLine | null {
  if (!anchor) return null;
  const key = anchor.kind === "prayer" ? prayerKey : clockKey;
  const values =
    anchor.kind === "prayer"
      ? { prayer: prayerLabel(anchor.prayer, language) }
      : { time: formatClockMinutesForDisplay(anchor.minutes, language) };
  const text = renderCopy(key, values, options);
  return text === null ? null : { key, text };
}

/**
 * Whether today's anchor time is still ahead, so an intention for today can name it. The loader passes
 * the instant from saved prayer times; without it a prayer anchor uses the fallback clock times.
 */
function anchorAheadToday(anchor: ReminderAnchor | null, context: SessionEndContext): boolean {
  if (!anchor) return false;
  const at = context.offers.anchorTodayAt;
  if (at) return at.getTime() > context.now.getTime();
  const minutes =
    anchor.kind === "clock" ? anchor.minutes : FALLBACK_PRAYER_MINUTES[anchor.prayer] + anchor.offsetMinutes;
  return minutes > (context.clock ?? deviceClock).minutesOf(context.now);
}

/**
 * STR-20 next version (7.2): the tomorrow intention. The reminder's anchor ("Tomorrow after Fajr,
 * in sha' Allah") or its clock twin, an event the user already does ("After breakfast"), Another
 * time and Not sure yet. After a make-up with today still open it is for today (se.intent.today),
 * so it never says tomorrow while today's wird is open, and it is offered only while today's anchor
 * time is still ahead.
 */
function intentionOf(
  anchor: ReminderAnchor | null,
  forToday: boolean,
  today: LocalDate,
  context: SessionEndContext,
): SessionIntention {
  const { language } = context;
  const options = { language, address: context.address };
  const line = (key: string, values: CopyValues = {}): SessionLine | null => {
    const text = renderCopy(key, values, options);
    return text === null ? null : { key, text };
  };
  const choices: SessionIntentionOption[] = [];
  const confirm: Record<string, SessionLine> = {};
  const yes = forToday
    ? anchorLine(anchor, "se.intent.today", "se.intent.todayAt", language, options)
    : anchorLine(anchor, "se.intent.yes", "se.intent.yesAt", language, options);
  if (yes) {
    choices.push({ id: "anchor", line: yes });
    const done = anchorLine(anchor, "se.intent.confirm", "se.intent.confirmAt", language, options);
    if (done) confirm.anchor = done;
  }
  // An event cue is for a day ahead; today's intention keeps to the anchor.
  if (!forToday) {
    const strings = (language === "ar" ? AR_EVENTS : EN_EVENTS) as Readonly<Record<string, string>>;
    for (const [id, stringKey] of INTENTION_EVENTS) {
      if (anchor?.kind === "prayer" && id === anchor.prayer) continue;
      const event = id === "bed" ? line("se.intent.bed") : line("se.intent.event", { anchorEvent: strings[stringKey] });
      if (event) {
        choices.push({ id: `event:${id}`, line: event });
        confirm[`event:${id}`] = event;
      }
    }
  }
  const other = line("se.intent.other");
  const unsure = line("se.intent.unsure");
  if (other) choices.push({ id: "other", line: other });
  if (unsure) choices.push({ id: "unsure", line: unsure });
  return {
    title: forToday ? null : line("se.intent.title"),
    options: choices,
    confirm,
    forDate: forToday ? today : addDays(today, 1),
  };
}

// The event names come from the string tables, so they follow the bank's review.
const EN_EVENTS = STRINGS.en;
const AR_EVENTS = STRINGS.ar;

/** A deployed line outside the bank, with its counts as plain numbers ("Day {{n}}"). */
function deployedLine(
  key: string,
  values: Readonly<Record<string, number>>,
  language: CopyLanguage,
): SessionLine | null {
  const template = (STRINGS[language] as Readonly<Record<string, string>>)[key];
  if (template === undefined) return null;
  return {
    key,
    text: template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) =>
      name in values ? formatNumber(values[name], language) : whole,
    ),
  };
}

/** 7.2, 7.4 and LS-9: the days the tomorrow intention is due. */
function intentionDue(facts: EngagementFacts, context: SessionEndContext): boolean {
  const first = facts.firstWeekDay;
  if (first === 1 || first === 2 || first === 3 || first === 5) return true;
  if (facts.returnWeekDay !== null && facts.returnWeekDay <= 3) return true;
  return context.ramadanDay !== null && context.ramadanDay <= 7;
}

/**
 * The session end for `result`. With no overview (a failed read) only the rest suggestion and the
 * struggle card can show, as before.
 */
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
    const earnBack = overview.headline.kind === "earn_back" ? overview.headline.earnBack : null;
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
      if (yesterdayGrace && first >= 2) title = line("se.firstGrace", { dayOrd: first });
      else if (first === 2) title = line(facts.firstRun && facts.consecutivePractice ? "se.first2" : "se.first2.any");
      else title = line(`se.first${first}`);
      if (first === 1) push(line("se.first1.rules"));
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
    else if (event.kind === "earned_back") moment = "earnBack";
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
        firstWeekDay: clip === "A20" ? (moment === "week" ? 6 : facts.firstWeekDay) : null,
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
