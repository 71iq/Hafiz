import type { PaceReview } from "@/lib/engagement/pace";
import type { PermissionPrompt } from "@/lib/notifications/permission";
import { INTENTION_EVENTS } from "@/lib/engagement/intention";
import type { AddressForm } from "@/lib/engagement/address";
import { renderCopy, type CopyLanguage, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { copyMetaOf } from "@/lib/engagement/copy-pack-registry";
import {
  isLifetimeMilestone,
  lifetimeTier,
  type EngagementFacts,
} from "@/lib/engagement/facts";
import type { MonthGoal } from "@/lib/engagement/month";
import { datedHistory, selectDatedLine, type DatedUse } from "@/lib/engagement/select";
import type { PlanUnit } from "@/lib/engagement/step";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { isStreakMilestone } from "@/lib/habit/milestones";
import { KHATM_KEY, type MissedMoment } from "@/lib/engagement/missed-moments";
import type { WirdTally } from "@/lib/habit/minimum";
import type { HabitOverview, WirdProgressEvent } from "@/lib/habit/queries";
import { celebratedKey } from "@/lib/habit/settings";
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
export const LISTENER_EVERY_DAYS = 7;
/** 8.6 se.prompt.calendar: from lifetime day 8, once. */
export const CALENDAR_FROM_LIFETIME = 8;
/** 6.6 se.expect: once, between lifetime 30 and 40. */
export const EXPECT_FROM = 30;
export const EXPECT_TO = 40;
/** Earn-back asks for 3 wird days (lib/habit/earn-back.ts). */
export const EARN_BACK_NEED = 3;
/** 5.9: a tier above 8 has the `more` story line. */
export const NAMED_TIERS = 8;

export type SessionWirdEvent = Exclude<WirdProgressEvent, { kind: "none" }>;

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
  familiar?: boolean;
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

export type SessionLine = Readonly<{ key: string; text: string }>;

/** 5.4: the moment that picks the clip, first match wins. */
export type SessionMoment =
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
export type SessionClip = "A11" | "A21" | "A07" | "A08s" | "A20" | "A08" | "A06c" | "A06" | "A06b" | "A10";
/** 5.5: the reward sound after practice: the drop, or the glint for the rarer rungs. */
export type SessionSound = "drop" | "glint";
export type SessionPoolClip = "A06" | "A06b";

/** The engagement-log slot on the session surface that remembers the A06 pool clip (5.4 row 9). */
export const SESSION_POOL_SLOT = "clip.a06";

/**
 * 5.4 row 9: the A06 pool plays the clip not shown last on this device. Today's stored clip stays, so
 * a reload of the same day does not swap it; without any record the parity of lifetime wird days picks.
 */
export function sessionPoolClip(memory: SessionEndContext["poolClip"], lifetime: number): SessionPoolClip {
  if (memory?.today === "A06" || memory?.today === "A06b") return memory.today;
  if (memory?.before === "A06") return "A06b";
  if (memory?.before === "A06b") return "A06";
  return lifetime % 2 === 0 ? "A06b" : "A06";
}

/** D-55 queue order. The fade offer (D-49) is Home's (3.8 step 6, TimingOfferCard), not a session-end offer. */
export const SESSION_OFFERS = [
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
export const DAY_TWO_OFFERS: readonly SessionOfferKind[] = [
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
    /** The first-week animation level or 7 for the first-week finale. */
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

export const EMPTY_MODEL: SessionEndModel = {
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
export function streakShownIn(result: Pick<SessionResult, "overview">): boolean {
  return result.overview?.settings?.showStreak !== false;
}

/** ETH-05 and the struggle card: how the session went, by time and by Again grades. */
export function sessionEffort(result: Pick<SessionResult, "durationMs" | "againCount" | "total">): {
  rest: boolean;
  struggle: boolean;
} {
  const rest = result.durationMs >= REST_SUGGESTION_MS;
  const struggle = !rest && result.againCount >= 3 && result.total > 0 && result.againCount / result.total >= 0.3;
  return { rest, struggle };
}

/** Zayt's session-end lines by family, in bank order (8.6). */
export const SPEECH: ReadonlyMap<string, readonly string[]> = (() => {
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
export function milestoneSpeech(titleCount: boolean): readonly string[] {
  const family = SPEECH.get("milestone") ?? [];
  return titleCount ? family.filter((key) => key !== NUMBER_SPEECH) : family;
}

export type Milestones = Readonly<{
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
export function milestonesOf(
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

  const skip = new Set([streak?.key, lifetimeHit?.key].filter((key): key is string => !!key));
  let late: Milestones["late"] = null;
  for (const owed of owedOf(skip)) {
    if (owed.kind === "streak") late = { days: owed.days, key: owed.key, date: owed.date, offApp: owed.offApp };
    if (owed.kind === "lifetime" && lifetimeHit === null) {
      lifetimeHit = { value: owed.value, key: owed.key, date: owed.date };
    }
  }
  const hit = lifetimeHit;
  const tier = hit && lifetimeTier(hit.value) > lifetimeTier(hit.value - 1) ? lifetimeTier(hit.value) : null;
  return { streak, late, lifetime: hit, month: monthHit, tier, goal: goalHit };
}

export function hourOf(context: SessionEndContext): number {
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
    if (pred === "ramadan" && context.ramadanDay === null) return false;
  }
  if (key === "se.z.done14") return hour >= 17;
  return true;
}

/**
 * D-10 and 3.9: the stored key for this slot while it is still eligible; otherwise the 3.9 selection
 * for the date and slot over the eligible lines.
 */
export function pickSpeech(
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
  // Prefer the existing "same time tomorrow" invitation only for an ordinary result.
  const sameTime = slot === "done" && context.familiar && lines.find((line) => line.key === "se.z.done3");
  if (
    sameTime &&
    !context.speech.recent.includes(sameTime.key) &&
    !context.speech.shown?.some((item) => item.key === sameTime.key && diffDays(item.date as LocalDate, today) <= 10)
  )
    return sameTime;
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
export function anchorAheadToday(anchor: ReminderAnchor | null, context: SessionEndContext): boolean {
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
export function intentionOf(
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

const EN_EVENTS = STRINGS.en;
const AR_EVENTS = STRINGS.ar;

/** A deployed line outside the bank, with its counts as plain numbers ("Day {{n}}"). */
export function deployedLine(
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
export function intentionDue(facts: EngagementFacts, context: SessionEndContext): boolean {
  const first = facts.firstWeekDay;
  if (first === 1 || first === 2 || first === 3 || first === 5) return true;
  if (facts.returnWeekDay !== null && facts.returnWeekDay <= 3) return true;
  return context.ramadanDay !== null && context.ramadanDay <= 7;
}
