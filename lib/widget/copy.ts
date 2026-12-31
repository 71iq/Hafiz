import { inRoutine, routinePose, type RoutineWindow } from "@/lib/engagement/routine";
import { completionPose, firstHello, morningTrick } from "@/lib/zayt/expressions";
import { setFifo } from "@/lib/bounded-cache";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { copyMetaOf, copyPackKeys } from "@/lib/engagement/copy-pack-registry";
import type { EngagementTimes } from "@/lib/engagement/clock";
import { deadlineExpression, type RealDeadline } from "@/lib/engagement/deadline";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import type { EveningKind } from "@/lib/engagement/evening";
import type { MonthGoal } from "@/lib/engagement/month";
import { isLifetimeMilestone, type EngagementFacts } from "@/lib/engagement/facts";
import { dayInstant, selectDatedLine, type LineUse } from "@/lib/engagement/select";
import { welcomeBackTier } from "@/lib/engagement/welcome-back";
import {
  type ForecastPlan,
  fullMinimum,
  minimumLeft,
  stepAmountOn,
  stepIsOtherPath,
  type StepText,
} from "@/lib/engagement/step";
import { minimumOn, type LighterStart, type WirdTally } from "@/lib/habit/minimum";
import { addDays, parseDateDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { isStreakMilestone } from "@/lib/habit/milestones";
import { formatDays, formatNumber } from "@/lib/i18n/count";
import { strings } from "@/lib/i18n/strings";
import { formatClockMinutesForDisplay, type DayClock } from "@/lib/notifications/clock";
import { RECITED_STATUSES, type HabitDay } from "@/lib/habit/types";
import type { HabitProjection } from "@/lib/notifications/habit-projection";
import { prayerLabel, WEEKDAY_KEYS } from "@/lib/notifications/templates";
import type { PrayerName } from "@/lib/prayer/times";
import {
  WIDGET_MAX_TIER,
  type WidgetDayMark,
  type WidgetEntryContent,
  type WidgetEntryTap,
  type WidgetFlame,
  type WidgetLevel,
  type WidgetPose,
  type WidgetScene,
  type WidgetState,
} from "@/lib/widget/types";

/** Spec 4.4: today's plan facts, read once per build. */
export type WidgetPlanFacts = Readonly<{
  /** The local date these facts describe: today at build time. */
  date: LocalDate;
  /** "pages" for page and half-page plans, "ayah" for the ayah unit, "none" without a hifz plan. */
  plan: "pages" | "ayah" | "none";
  /** Review still due today, as Home's reviewLeftToday. Always false for "none" (Home parity). */
  reviewLeft: boolean;
  /** wird.todo.length for "pages", otherwise 0. */
  pagesLeft: number;
  /** max(1, round(wird.remainingMinutes)) when pagesLeft > 0, otherwise 0. */
  minutesLeft: number;
  /** When more review comes due later today, or null. */
  moreDueAt: Date | null;
  /**
   * Today's own tally toward the minimum (without reviews made up for yesterday), or null when not
   * read. With progress the step is what is left of the minimum, and the line says so (w.left).
   */
  tally?: WirdTally | null;
}>;

/**
 * Everything the engagement model says about one instant: the projected snapshot, the 2.4 facts,
 * the 2.3 times of its date, that date's evening kind (2.5.1) and the real deadline (2.5). The
 * timeline computes it once per change point; the reminder planner reads the same functions.
 */
export type WidgetMoment = Readonly<{
  projection: HabitProjection;
  facts: EngagementFacts;
  times: EngagementTimes;
  /** The date's evening kind, or null when the evening is not open. */
  evening: EveningKind | null;
  deadline: RealDeadline;
  /** 6.6: the month goal on this date, for the 4 by 2 month ring; null or absent while it is off. */
  month?: MonthGoal | null;
}>;

/** GR3: what stepAmountOn reads besides the date and its minimum (readTodayStep and the hifz plan). */
export type WidgetStepSource = Readonly<{
  todayStep: StepText | null;
  plan: ForecastPlan | null;
  hasMemorized: boolean;
}>;

/** A Later reminder waiting on this device (notif_remind_later). */
export type WidgetLater = Readonly<{ at: Date; localDate: LocalDate }>;

export type WidgetCopyInput = Readonly<{
  routine?: RoutineWindow | null;
  clock: DayClock;
  plan: WidgetPlanFacts;
  language: "en" | "ar";
  showZayt: boolean;
  zaytTalks?: boolean;
  showNumbers: boolean;
  /** The saved minimum wird, for {{step}}; 1 page or 5 minutes when left out. */
  minimum?: Readonly<{ pages: number; minutes: number }>;
  /** LR-6: a lighter week; each entry date weighs its own minimum (minimumOn). */
  lighter?: LighterStart | null;
  /**
   * GR3: today's step as Home words it and the plan later dates forecast from, so the widget names
   * the step Home and the reminders name (stepAmountOn). Left out, the step is the minimum.
   */
  stepSource?: WidgetStepSource | null;
  /** Show streak (6.10): the count becomes wird days and no stake line shows. Shown when left out. */
  showStreak?: boolean;
  /** D-53 calm evenings: no stake line and no escalation past steady. Off when left out. */
  calmEvenings?: boolean;
  /** WP-23: calm evenings by the entry's date when a study arm calms some dates. Overrides `calmEvenings`. */
  calmEveningsOn?: (date: LocalDate) => boolean;
  /** 4.8 "Show today's deadline on the widget": off keeps the widget at calm and steady. On when left out. */
  showDeadline?: boolean;
  /** Friday al-Kahf is opted in (4.6): w.kahf until Maghrib. */
  kahf?: boolean;
  /** LS-E (2.6): the wird is kept elsewhere, so Home shows no welcome back. Off when left out. */
  elsewhere?: boolean;
  /** Maghrib on a date, or null without prayer times. */
  maghribAt?: (date: LocalDate) => Date | null;
  /** The pending Later reminder, or null. */
  later?: WidgetLater | null;
  /**
   * 2.8.1, 4.5: Later may be asked from the widget (reminders and the Later type on, Android). The
   * chip itself shows only while the native Later offer has a point (HafizLaterReceiver). Off when left out.
   */
  laterChip?: boolean;
  /**
   * The prayer a date's sitting follows, for w.note.next ("Next: tomorrow after Fajr"), or null for a
   * clock anchor, Ramadan's anchor or no prayer times: the note names no clock time (P-06).
   */
  sittingPrayer?: (date: LocalDate) => PrayerName | null;
  /** D-10 stored picks: `${date}|${slot}` to the key published before. */
  picks?: ReadonlyMap<string, string>;
  /**
   * 3.9: the lines the widget showed on earlier dates, at dayInstant of their date: published picks
   * and the earlier dates of the timeline being built. Lines of the entry's own date are ignored, so
   * a line holds all day.
   */
  history?: readonly LineUse[];
  /**
   * Recited days through a date, for w.note.lifetime and the Show streak off count, counted from
   * the stored days. The projection summarizes history older than about 30 days.
   */
  lifetimeThrough: (date: LocalDate) => number;
}>;

type Language = "en" | "ar";

const HOUR = 3_600_000;
const NOON = 12 * 60;
/** Begin and completed days switch skies by 20:00 even when the evening cue comes later. */
export const WIDGET_NIGHT_MINUTES = 20 * 60;

/**
 * A stable pick among `count` options for this date and key, so every refresh agrees. FNV-1a with a
 * final mix, so neighbouring dates and keys spread over the options independently; a running
 * character sum would reduce to its parity with two options and flip every level together.
 */
export function widgetVariant(date: LocalDate, key: string, count: number): number {
  let hash = 0x811c9dc5;
  for (const character of `${date}:${key}`) hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % count;
}

/**
 * Engagement 4.4: Zayt's sets, with the v5 widget poses (bounce_up, lean_in, antsy, ready, sit_halo).
 * No set holds a retired face (P-03).
 */
export const WIDGET_POSE_SETS = {
  calm: ["rest", "wave", "warm"],
  warm: ["warm", "open", "glow"],
  eager: ["eager", "bounce_up", "lean_in"],
  ready: ["antsy", "ready"],
  rest: ["sit", "sit_halo"],
  done: ["shimmer"],
  welcome: ["wave"],
  milestone: ["milestone"],
  dayOff: ["sit"],
} as const satisfies Record<string, readonly WidgetPose[]>;
export type WidgetPoseSet = keyof typeof WIDGET_POSE_SETS;

/** The order an open day climbs, so a set never repeats the pose the set before showed that day. */
const LADDER: readonly WidgetPoseSet[] = ["calm", "warm", "eager", "ready", "rest"];

/** Night skies take the stills that carry their own light. */
const HALO: Partial<Record<WidgetPose, WidgetPose>> = {
  warm: "warm_halo",
  open: "open_halo",
  glow: "glow_halo",
  shimmer: "shimmer_halo",
  sit: "sit_halo",
};
const NIGHT_SCENES: ReadonlySet<WidgetScene> = new Set<WidgetScene>(["night", "midnight", "radiant_night"]);

/**
 * Zayt's still from a set for a date and sky: one per set and day, never the pose the set before it
 * on the ladder showed that day, and its halo form on a night sky. On a night sky a set prefers its
 * poses that have a halo.
 */
export function widgetPose(set: WidgetPoseSet, date: LocalDate, scene: WidgetScene): WidgetPose {
  const night = NIGHT_SCENES.has(scene);
  const choose = (name: WidgetPoseSet, previous: WidgetPose | null): WidgetPose => {
    const all: readonly WidgetPose[] = WIDGET_POSE_SETS[name];
    // A night sky must not reroll the preceding daytime pick and displace a still-eligible pose.
    const lit = night && name === set ? all.filter((pose) => HALO[pose] !== undefined) : all;
    const pool = lit.length > 0 ? lit : all;
    const fresh = pool.filter((pose) => pose !== previous);
    const options = fresh.length > 0 ? fresh : pool;
    return options[widgetVariant(date, `pose:${name}`, options.length)];
  };
  let pose: WidgetPose;
  const index = LADDER.indexOf(set);
  if (index < 0) {
    pose = choose(set, null);
  } else {
    let previous: WidgetPose | null = null;
    pose = choose(LADDER[0], null);
    for (let step = 0; step <= index; step += 1) {
      pose = choose(LADDER[step], previous);
      previous = pose;
    }
  }
  return night ? (HALO[pose] ?? pose) : pose;
}

/**
 * Engagement 4.3: the level for a state at this instant, from the real deadline. While today is
 * open: rest from R_day, last while the deadline allows the ready still (streak at stake in the last
 * hour) or a stake evening's eager mood reaches its last hour, eager from the eager start on a stake
 * evening, steady from R_day − 5 h, calm before. A make-up climbs only with the streak at stake.
 * `capSteady` (Show today's deadline off, calm evenings, the streak hidden) stops at steady.
 */
export function widgetLevel(state: WidgetState, deadline: RealDeadline, capSteady: boolean): WidgetLevel {
  const escalation = capSteady ? "steady" : deadline.escalation;
  const { phase } = deadline;
  switch (state) {
    case "open_day":
    case "open_evening":
    case "rest":
      if (phase === "rest") return "rest";
      if (escalation === "ready") return "last";
      if (escalation === "eager") return phase === "last" ? "last" : "eager";
      return phase === "evening" || phase === "eager" || phase === "last" ? "steady" : "calm";
    case "make_up":
      if (escalation === "ready") return "last";
      if (escalation === "eager") return "eager";
      return "calm";
    case "begin":
    case "fresh_start":
    case "earn_back_open":
      return phase === "evening" || phase === "eager" || phase === "last" || phase === "rest" ? "steady" : "calm";
    default:
      return "none";
  }
}

/** Dark from V (or R_day − 2 h when V is dropped): the done and night skies start here. */
function darkAt(times: EngagementTimes): number {
  return (times.eveningAt ?? new Date(times.sleepDayAt.getTime() - 2 * HOUR)).getTime();
}

// The grove follows local daylight independently of when the learner wants a reminder.
// The existing morning and afternoon bookends stay recognizable on return.
export const GROVE_MINUTES = [300, 420, 480, 600, 720, 840, 960, 1080, 1200, 1320] as const;
function calmSky(at: Date, clock: DayClock): WidgetScene {
  const minute = clock.minutesOf(at);
  if (minute < 300 || minute >= 1320) return "midnight";
  if (minute < 420) return "dawn";
  if (minute < 480) return "sunrise";
  if (minute < 600) return "morning";
  if (minute < 960) return "day";
  if (minute < 1080) return "golden";
  if (minute < 1200) return "dusk";
  return "night";
}

// Rotate a small cast every two hours. Use local date and slot, never the refresh time.
function ordinaryPose(date: LocalDate, minute: number): WidgetPose {
  if (minute < 300 || minute >= 1320) return "sleepy";
  if (minute < 420) return "bashful";
  if (minute < 480) return morningTrick(date);
  if (minute < 600) return "warm";
  if (minute < 720) return "rest";
  if (minute < 840) return "wave";
  const pool = ["open", "glow", "warm"] as const;
  return pool[(parseDateDays(date) + Math.floor((minute - 840) / 120)) % pool.length];
}

/**
 * Engagement 4.3 and 4.4: the sky and Zayt's set for a state and level. Every set comes from 4.4;
 * a real streak deadline can override the face without changing the line or lamp.
 */
function widgetArt(
  state: WidgetState,
  level: WidgetLevel,
  at: Date,
  clock: DayClock,
  times: EngagementTimes,
  stakeKind: "streakStake" | "graceStake" | null,
): readonly [WidgetScene, WidgetPoseSet] {
  const dark = at.getTime() >= darkAt(times);
  const night = dark || clock.minutesOf(at) >= WIDGET_NIGHT_MINUTES;
  switch (state) {
    case "begin":
    case "earn_back_open":
      return [state === "begin" && night ? "night" : calmSky(at, clock), level === "steady" ? "warm" : "calm"];
    case "fresh_start":
      return [calmSky(at, clock), "welcome"];
    case "make_up":
      if (level === "last") return ["dawn_rose", "ready"];
      if (level === "eager") return ["dawn_rose", "eager"];
      return ["dawn", "calm"];
    case "open_day":
    case "open_evening":
      switch (level) {
        case "last":
          // A grace-stake evening stays eager in its last hour, still (4.3).
          return [clock.minutesOf(at) >= 1320 ? "midnight" : "night", stakeKind === "graceStake" ? "eager" : "ready"];
        case "eager":
          return [night ? "night" : "dusk", "eager"];
        case "steady":
          return [calmSky(at, clock), "warm"];
        default:
          return [calmSky(at, clock), "calm"];
      }
    case "rest":
      return ["midnight", "rest"];
    case "earn_back_done":
    case "done":
    case "safe":
      if (night) return ["radiant_night", "done"];
      if (clock.minutesOf(at) >= 16 * 60) return ["radiant_late", "done"];
      return [clock.minutesOf(at) >= NOON ? "radiant_high" : "radiant", "done"];
    case "welcome":
      return ["sunrise", "welcome"];
    case "milestone":
      return ["milestone", "milestone"];
    case "day_off":
      return ["calm", "dayOff"];
    default: {
      const unknown: never = state;
      throw new Error(`Unknown widget state ${String(unknown)}`);
    }
  }
}

const WEEKDAY_LETTERS: Readonly<Record<Language, readonly string[]>> = {
  en: strings.en.widgetWeekdayLetters.split(" "),
  ar: strings.ar.widgetWeekdayLetters.split(" "),
};

/**
 * Spec 4.7: the week row of the 4 by 2 widget, oldest first and today last. A recited day is a flame,
 * a day kept by grace, an excuse, a pause or earn-back is a dot, and a day with nothing is an empty
 * ring, never a cross: the row shows what was kept, not what was missed.
 */
export function widgetWeek(
  days: readonly HabitDay[],
  today: LocalDate,
  todayLit: boolean,
  language: Language,
): readonly { mark: WidgetDayMark; label: string }[] {
  const zToday = parseDateDays(today);
  const zStart = zToday - 6;
  const weekStart = addDays(today, -6);
  const statuses: (HabitDay["status"] | undefined)[] = [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ];
  for (let i = 0; i < days.length; i += 1) {
    const day = days[i];
    if (day.localDate >= weekStart && day.localDate <= today) {
      const idx = parseDateDays(day.localDate) - zStart;
      if (idx >= 0 && idx < 7) statuses[idx] = day.status;
    }
  }
  // Sunday first. Fixed letters rather than Intl, whose narrow weekdays vary by engine.
  const letters = WEEKDAY_LETTERS[language];
  const out: { mark: WidgetDayMark; label: string }[] = new Array(7);
  for (let index = 0; index < 7; index += 1) {
    const status = statuses[index];
    const mark: WidgetDayMark =
      status !== undefined
        ? RECITED_STATUSES.has(status)
          ? "lit"
          : "kept"
        : index !== 6
          ? "empty"
          : todayLit
            ? "lit"
            : "open";
    const wd = (((zStart + index + 4) % 7) + 7) % 7;
    out[index] = { mark, label: letters[wd] };
  }
  return out;
}

/** Today already counts towards the streak in these states, so the lamp is lit. */
const LIT: ReadonlySet<WidgetState> = new Set<WidgetState>(["earn_back_done", "done", "welcome", "safe", "milestone"]);

const widgetDateFormatters = new Map<Language, Intl.DateTimeFormat>();
const MAX_WIDGET_DATE_CACHE = 64;
const widgetDateCache = new Map<string, string>();

/**
 * "Feb 3" in English, "٣ فبراير" in Arabic with Arabic-Indic digits. The local date is formatted at
 * UTC midnight in UTC, so the device zone never moves it to another day.
 */
export function formatWidgetDate(date: LocalDate, language: Language): string {
  const cacheKey = `${language}:${date}`;
  const cached = widgetDateCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const [year, month, day] = date.split("-").map(Number);
  let formatter = widgetDateFormatters.get(language);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(language === "ar" ? "ar-u-nu-arab" : "en", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    widgetDateFormatters.set(language, formatter);
  }
  const formatted = formatter.format(new Date(Date.UTC(year, month - 1, day)));
  setFifo(widgetDateCache, cacheKey, formatted, MAX_WIDGET_DATE_CACHE);
  return formatted;
}

const TRAILING_ELLIPSIS_RE = /(\.\.\.|…)$/;
const TRAILING_DOTS_RE = /\.+$/;
const TERMINAL_PUNCT_RE = /[?!؟]$/;

/**
 * "A. B? C!" from parts: each trimmed, a trailing period dropped and added back unless the part
 * already ends in a question or exclamation mark, Arabic included, or an ellipsis, which is kept.
 * Empty parts are skipped.
 */
export function joinSentences(parts: readonly (string | null | undefined)[]): string {
  let out = "";
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    if (!raw) continue;
    let part = raw.trim();
    if (!part) continue;
    const ellipsis = TRAILING_ELLIPSIS_RE.test(part);
    if (!ellipsis) {
      part = part.replace(TRAILING_DOTS_RE, "").trim();
      if (!part) continue;
    }
    const piece = ellipsis || TERMINAL_PUNCT_RE.test(part) ? part : `${part}.`;
    out = out ? `${out} ${piece}` : piece;
  }
  return out;
}

/**
 * Today's plan facts apply at `at` while it is still their date and no more review has come due.
 * From moreDueAt until midnight review is left for certain, so the plan line is hidden.
 */
export function planAt(plan: WidgetPlanFacts, clock: DayClock, at: Date): { valid: boolean; reviewLeft: boolean } {
  if (clock.dateOf(at) !== plan.date) return { valid: false, reviewLeft: false };
  if (plan.moreDueAt && at.getTime() >= plan.moreDueAt.getTime()) return { valid: false, reviewLeft: true };
  return { valid: true, reviewLeft: plan.reviewLeft };
}

/**
 * Engagement 4.2 and 2.9: the state for a moment. lib/habit's headline precedence holds; a done day
 * is a milestone, a return day or kept with review left; an open day becomes open_evening from the
 * eager start on a stake evening or in the last hour with the streak at stake, and rest from R_day.
 */
function stateOf(moment: WidgetMoment, reviewLeft: boolean, level: (state: WidgetState) => WidgetLevel): WidgetState {
  const { snapshot } = moment.projection;
  const { headline } = snapshot;
  switch (headline.kind) {
    case "earn_back":
      return snapshot.streak.doneToday ? "earn_back_done" : "earn_back_open";
    case "make_up_open":
      return "make_up";
    case "done_today": {
      const milestone = moment.facts.showStreak
        ? isStreakMilestone(headline.length)
        : isLifetimeMilestone(moment.facts.lifetime);
      // 2.9 DAY-DONE offApp: the widget shows done; the milestone waits for a session end (6.5).
      if (milestone && !moment.facts.offAppToday) return "milestone";
      if (moment.facts.returnDay) return "welcome";
      return reviewLeft ? "safe" : "done";
    }
    case "excused_today":
    case "kept_today":
    case "paused":
      return "day_off";
    case "rest_day":
      // A rest day keeps a run going into it; with none, the day reads as the fresh start it is.
      if (headline.length > 0) return "day_off";
      return snapshot.longest > 0 ? "fresh_start" : "begin";
    case "at_risk": {
      const open = level("open_day");
      if (open === "rest") return "rest";
      return open === "eager" || open === "last" ? "open_evening" : "open_day";
    }
    case "fresh_start":
      return "fresh_start";
    case "start":
    case "empty":
      return "begin";
    default: {
      const unknown: never = headline;
      return unknown;
    }
  }
}

/** Spec 8.7: a line family, its Zayt and plain lines, and the no-variable line that always fits (D-61). */
type LineFamily = Readonly<{
  id: string;
  zayt: readonly string[];
  plain: readonly string[];
  fallback: string | null;
}>;

const zaytLines = (family: string, count: number) =>
  Array.from({ length: count }, (_, index) => `w.${family}.z${index + 1}`);

const lineFamily = (
  id: string,
  plain: readonly string[],
  fallback: string | null = plain[0] ?? null,
  zayt: readonly string[] = [],
): LineFamily => ({ id, zayt, plain, fallback });

const FAMILIES = {
  noplan: lineFamily("noplan", ["w.noplan"]),
  // An open day's line carries information: the step, what is left of it, or the honest deadline.
  // Zayt's lines without one stay for the states where the lamp and pose already say it (done).
  beginStep: lineFamily("beginStep", ["w.begin.step"], null),
  freshStep: lineFamily("freshStep", ["w.fresh.step"], null),
  left: lineFamily("left", ["w.left"], null),
  begin: lineFamily("begin", ["w.begin"], "w.begin", zaytLines("begin", 4)),
  fresh: lineFamily("fresh", ["w.fresh"], "w.fresh", zaytLines("fresh", 6)),
  calm: lineFamily("calm", ["w.calm", "w.calm2"], "w.calm", zaytLines("calm", 13)),
  steady: lineFamily("steady", ["w.steady", "w.steady2"], "w.shortSitting", zaytLines("steady", 12)),
  near: lineFamily("near", ["w.near"], null),
  // 2.9 month evening: how many wird days fill the ring, from V (8.7 w.month.close).
  monthClose: lineFamily("monthClose", ["w.month.close"], null),
  // Stake evenings name the step or the deadline in both voices; the pose carries Zayt's mood.
  graceStake: lineFamily("graceStake", ["w.graceStake", "w.graceStake2"], "w.graceStake.short"),
  eager: lineFamily("eager", ["w.eager2"], "w.eager"),
  antsy: lineFamily("antsy", ["w.antsy", "w.antsy2"], "w.antsy.short"),
  // w.rest needs tomorrow's cutoff; without it the step for today follows (steady).
  rest: lineFamily("rest", ["w.rest"], null, ["w.rest.z1"]),
  makeup: lineFamily("makeup", ["w.makeup"], "w.makeup.plain"),
  makeupEager: lineFamily("makeupEager", ["w.makeup"], "w.makeup.plain", ["w.makeup.z5"]),
  makeupLast: lineFamily("makeupLast", ["w.makeup.last"], "w.makeup.plain"),
  earnback: lineFamily("earnback", ["w.earnback"], "w.fallback"),
  earnbackDone: lineFamily("earnbackDone", ["w.earnbackDone"], "w.earnbackDone", zaytLines("earnbackDone", 2)),
  done: lineFamily("done", ["w.done"], "w.done", zaytLines("done", 12)),
  doneFull: lineFamily("doneFull", ["w.done.full"], "w.done"),
  eve: lineFamily("eve", ["w.eve"], "w.done"),
  // 2.9 DAY-DONE monthMet: the day the ring filled.
  monthMet: lineFamily("monthMet", ["w.monthMet"], "w.done"),
  welcome: lineFamily("welcome", ["w.welcome"], "w.welcome", zaytLines("welcome", 4)),
  safe: lineFamily("safe", ["w.safe"]),
  milestone: lineFamily("milestone", ["w.milestone"], "w.milestone.plain", zaytLines("milestone", 4)),
  milestonePlain: lineFamily("milestonePlain", ["w.milestone.plain"]),
  dayoff: lineFamily("dayoff", ["w.dayoff"]),
  dayoffPlain: lineFamily("dayoff", ["w.dayoff.plain"]),
  kahf: lineFamily("kahf", ["w.kahf"]),
} as const satisfies Record<string, LineFamily>;

/** Spec 4.5 and D-61: a widget line is at most 30 code units at real values, a note at most 40. */
export const WIDGET_LINE_MAX = 30;
export const WIDGET_NOTE_MAX = 40;

/** Zayt lines marked `am` show only before noon. */
const AM_ONLY: ReadonlySet<string> = new Set(
  Object.entries(COPY_META)
    .filter(([key, meta]) => key.startsWith("w.") && ((meta as CopyMeta).preds ?? []).includes("am"))
    .map(([key]) => key),
);

/** A bundled or copy-pack line (D-38) that shows only before noon. */
function amOnly(key: string): boolean {
  return AM_ONLY.has(key) || (copyMetaOf(key)?.preds ?? []).includes("am");
}

/** engagement_log surface for the widget's stored line picks (D-10). */
export const WIDGET_PICK_SURFACE = "widget";

/** The key a family published for a date (D-10), for the stored picks. */
export function widgetPickId(date: LocalDate, slot: string): string {
  return `${date}|${slot}`;
}

/**
 * The slot of a family's afternoon line on a date whose morning line is an `am` one. It is stored
 * beside the morning pick, so both count as shown (3.9) and neither replaces the other.
 */
function widgetAfternoonSlot(family: string): string {
  return `${family}:pm`;
}

/** A family's line; `slot` is set for an afternoon line stored apart from the morning one. */
type Picked = Readonly<{ key: string; text: string; slot?: string }>;

/**
 * One line of a family. With Show Zayt on the Zayt lines are the pool, else the plain ones. A line
 * whose values are missing or that runs over 30 at real values drops out. The line stored for this
 * date and family (D-10) is kept while it is still in the pool, so a replan keeps the words;
 * otherwise the 3.9 selection picks one for the date and family, seeded by both so every refresh
 * agrees, and never one the widget showed in the 10 days before while another fits. When nothing
 * fits, the family's no-variable line takes its place, or null when it has none.
 */
function familyLine(
  family: LineFamily,
  values: CopyValues,
  options: Readonly<{
    language: Language;
    showZayt: boolean;
    showStreak: boolean;
    child: boolean;
    date: LocalDate;
    morning: boolean;
    picks: ReadonlyMap<string, string> | undefined;
    history: readonly LineUse[] | undefined;
  }>,
): Picked | null {
  const render = (key: string): Picked | null => {
    const meta = copyMetaOf(key);
    if (options.child && meta?.adult) return null;
    if (!options.showStreak && meta?.preds?.includes("streak")) return null;
    const rendered = renderCopy(key, values, { language: options.language });
    const text = rendered === null ? null : keepNumbersTogether(rendered);
    return text !== null && text.length <= WIDGET_LINE_MAX ? { key, text } : null;
  };
  // One pick per date and family over the whole pool, so the line holds all day; an `am` line
  // gives way after noon to the next one that may show.
  const pick = (keys: readonly string[]): Picked | null => {
    if (keys.length === 0) return null;
    const stored = options.picks?.get(widgetPickId(options.date, family.id));
    // Fast path: if today's stored pick is in this pool and still renders, skip rendering the other 11-12 lines.
    if (stored !== undefined && keys.includes(stored)) {
      if (options.morning || !amOnly(stored)) {
        const renderedStored = render(stored);
        if (renderedStored) return renderedStored;
      } else {
        const slot = widgetAfternoonSlot(family.id);
        const storedAfternoon = options.picks?.get(widgetPickId(options.date, slot));
        if (storedAfternoon !== undefined && !amOnly(storedAfternoon) && keys.includes(storedAfternoon)) {
          if (render(stored) !== null) {
            const renderedAfternoon = render(storedAfternoon);
            if (renderedAfternoon) return { ...renderedAfternoon, slot };
          }
        }
      }
    }
    const fits: Picked[] = [];
    const shown: Picked[] = [];
    let storedFits = false;
    for (let i = 0; i < keys.length; i += 1) {
      const rendered = render(keys[i]);
      if (rendered === null) continue;
      fits.push(rendered);
      if (rendered.key === stored) storedFits = true;
      if (options.morning || !amOnly(rendered.key)) shown.push(rendered);
    }
    if (shown.length === 0) return null;
    if (stored !== undefined) {
      for (let i = 0; i < shown.length; i += 1) {
        if (shown[i].key === stored) return shown[i];
      }
    }
    // The morning's `am` line still fits but not after noon: the afternoon line has its own slot.
    const afternoon = !options.morning && stored !== undefined && amOnly(stored) && storedFits;
    const slot = afternoon ? widgetAfternoonSlot(family.id) : undefined;
    if (slot) {
      const storedAfternoon = options.picks?.get(widgetPickId(options.date, slot));
      if (storedAfternoon !== undefined) {
        for (let i = 0; i < shown.length; i += 1) {
          if (shown[i].key === storedAfternoon) return { ...shown[i], slot };
        }
      }
    }
    const dayStart = dayInstant(options.date);
    const history = options.history;
    const priorHistory: LineUse[] = [];
    if (history) {
      for (let i = 0; i < history.length; i += 1) {
        if (history[i].at < dayStart) priorHistory.push(history[i]);
      }
    }
    const chosen = selectDatedLine({
      candidates: shown,
      keyOf: (line) => line.key,
      date: options.date,
      seed: `${options.date}:line:${family.id}`,
      history: priorHistory,
    });
    return chosen && slot ? { ...chosen, slot } : chosen;
  };
  const zaytPool = options.showZayt
    ? (() => {
        const packKeys = copyPackKeys("widget", family.id);
        return packKeys.length > 0 ? [...family.zayt, ...packKeys] : family.zayt;
      })()
    : null;
  return (
    // D-38: downloaded copy-pack lines join the family's Zayt pool.
    (zaytPool ? pick(zaytPool) : null) ??
    pick(family.plain) ??
    (family.fallback === null ? null : render(family.fallback))
  );
}

type Note = "graceUsed" | "madeUp" | "plan" | "planLeft" | "lifetime" | "makeupGrace" | "next";

const NOTES_BY_STATE: Partial<Record<WidgetState, readonly Note[]>> = {
  open_day: ["madeUp", "graceUsed", "plan", "lifetime"],
  open_evening: ["madeUp", "graceUsed", "plan", "lifetime"],
  // The line already gives tomorrow's make-up time (w.rest); w.note.recover would repeat it.
  rest: ["lifetime"],
  make_up: ["makeupGrace", "plan"],
  earn_back_open: ["plan"],
  earn_back_done: ["graceUsed", "next", "lifetime"],
  done: ["graceUsed", "next", "lifetime"],
  welcome: ["graceUsed", "next", "lifetime"],
  safe: ["planLeft", "graceUsed"],
  fresh_start: ["lifetime"],
  day_off: ["lifetime"],
};

function notesFor(state: WidgetState, reviewLeft: boolean): readonly Note[] {
  if (state === "milestone") return reviewLeft ? ["planLeft", "next", "lifetime"] : ["next", "lifetime"];
  return NOTES_BY_STATE[state] ?? [];
}

/** States where the Friday al-Kahf line can replace the line (4.6): nothing urgent or celebrated. */
const KAHF_STATES: ReadonlySet<WidgetState> = new Set<WidgetState>([
  "begin",
  "fresh_start",
  "open_day",
  "done",
  "safe",
  "day_off",
]);

/** States where a waiting Later reminder shows its time on the wide sizes. */
const LATER_STATES: ReadonlySet<WidgetState> = new Set<WidgetState>([
  "begin",
  "fresh_start",
  "open_day",
  "open_evening",
  "make_up",
  "earn_back_open",
]);

/** The content of one entry, with the line it chose for the stored picks. */
export type WidgetDescription = Readonly<{
  content: WidgetEntryContent;
  /** The family and key of the line, or null for a line that is not a family's pick. */
  pick: Readonly<{ slot: string; key: string }> | null;
}>;

/**
 * Engagement 4.2 to 4.6 and 8.7: everything one entry shows, worded in the app language. With Show
 * numbers off the entry carries no count, step, time or plan figure, in text or label; lines fall
 * back to their plain forms. Nothing names a loss or counts down: an open evening says what keeps
 * today, the grace day only on a grace-stake evening, and clock times only.
 */
export function describeWidgetEntry(moment: WidgetMoment, at: Date, input: WidgetCopyInput): WidgetDescription {
  const { language, showNumbers, clock } = input;
  const showStreak = input.showStreak !== false;
  const calm = input.calmEveningsOn?.(moment.facts.today) ?? input.calmEvenings === true;
  const quiet = input.showDeadline === false || calm || !showStreak;
  const capSteady = moment.facts.child || quiet;
  const s = strings[language];
  const { projection, facts, times, deadline } = moment;
  const { snapshot } = projection;
  const expression = input.showZayt && !quiet ? deadlineExpression(facts, snapshot, times, at) : null;
  const { headline: h } = snapshot;
  const plan = planAt(input.plan, clock, at);
  const level = (state: WidgetState) => widgetLevel(state, deadline, capSteady);
  const state = stateOf(moment, plan.reviewLeft, level);
  const entryLevel = level(state);
  const date = clock.dateOf(at);
  const stakeKind = moment.evening === "streakStake" || moment.evening === "graceStake" ? moment.evening : null;
  const [scene, poseSet] = widgetArt(state, entryLevel, at, clock, times, stakeKind);
  // 5.3 (GR1-06): the day the month ring fills, the done widget holds the milestone still, as Home does.
  const monthMetToday =
    state === "done" && facts.monthGoal?.filledNow === true && snapshot.streak.doneToday && !facts.offAppToday;

  // The count: the streak, or wird days with Show streak off; begin and fresh starts never show 0.
  // While earning back it is the streak Home shows at that minute (P-05, 2.9.1), not the held run.
  const length = snapshot.streak.length;
  const lifetime = input.lifetimeThrough(date);
  const shown = showStreak ? length : lifetime;
  const count =
    showNumbers && shown > 0 && state !== "begin" && state !== "fresh_start" ? formatNumber(shown, language) : null;
  // Lit once today counts: by the state, or by today's own recitation while yesterday awaits a make-up.
  const todayLit = LIT.has(state) || snapshot.streak.doneToday;
  const flame: WidgetFlame =
    state === "day_off" ? "outline" : todayLit ? "lit" : state === "open_evening" ? "glow" : "unlit";

  const unit = input.plan.plan === "ayah" ? "ayah" : "page";
  // LR-6: each date's own minimum, so an entry past a lighter week names the saved one.
  const saved = input.minimum ?? DEFAULT_MINIMUM;
  const minimum = minimumOn(saved, input.lighter, date);
  const todayFull = projection.days.some((day) => day.localDate === date && day.fullMet);
  const earnBack = h.kind === "earn_back" ? earnBackPath(h.earnBack, date, snapshot.streak.doneToday, todayFull) : null;
  const pathShort = earnBack
    ? renderCopy(earnBack.shortKey, { weekday: weekdayLabel(earnBack.weekdayDate, s) }, { language })
    : null;
  const clockText = (instant: Date) => keepTogether(formatClockMinutesForDisplay(clock.minutesOf(instant), language));
  const streakNumbers = showNumbers && showStreak;
  // Numbers stay off the home screen with Show numbers off: the step, time and counts are left out,
  // so their lines fall back to the plain forms.
  // Today the step is what is left of the minimum after today's own progress; later dates need all of it.
  const tally = date === input.plan.date ? (input.plan.tally ?? null) : null;
  const progress = tally !== null && !tally.memorizeStep && (tally.pageUnits > 0 || tally.countedMs > 0);
  // GR3: the step Home and the reminders name for this date (new lines on a memorize day). A step on
  // another path than the minimum keeps its words through partial review, as Home's does.
  const source = input.stepSource ?? null;
  const shared = stepAmountOn({
    date,
    today: input.plan.date,
    todayStep: source?.todayStep ?? null,
    plan: source?.plan ?? null,
    minimum,
    unit,
    facts: {},
    hasMemorized: source?.hasMemorized ?? true,
  });
  const stepLeft = progress && !stepIsOtherPath(shared) ? minimumLeft(minimum, tally, unit) : null;
  const values: CopyValues = {
    step: showNumbers ? (stepLeft ?? shared) : null,
    time: !showNumbers
      ? null
      : h.kind === "make_up_open"
        ? clockText(h.cutoff)
        : state === "rest" && deadline.recoverableUntil
          ? clockText(deadline.recoverableUntil)
          : null,
    // Day counts stay numbers, so each line words them in the case it asks for.
    days: streakNumbers && length > 0 ? length : null,
    milestoneDays: streakNumbers ? snapshot.nextMilestone : null,
    kDays: streakNumbers && facts.milestoneKind === "streak" ? facts.milestoneIn : null,
    needDays: showNumbers && facts.monthGoal?.stillPossible ? facts.monthGoal.need : null,
    "path.short": pathShort,
  };
  const morning = clock.minutesOf(at) < NOON;
  const drawing = (): WidgetPose => {
    if (expression) return expression;
    if (monthMetToday) return "milestone";
    if (state === "begin" && lifetime === 0) return firstHello(deadline.phase, Math.floor(clock.minutesOf(at) / 60));
    if (state === "open_day" && facts.firstWeekDay === 1) return "balance";
    if (state === "open_day" && (poseSet === "calm" || poseSet === "warm")) {
      if (
        input.routine &&
        !(input.plan.date === date && (input.plan.tally?.pageUnits || input.plan.tally?.countedMs || input.plan.tally?.memorizeStep)) &&
        !quiet &&
        !facts.child &&
        input.later?.localDate !== date &&
        !input.elsewhere &&
        inRoutine(input.routine, at)
      ) {
        const pose = routinePose(input.routine, clock);
        // Android's rest/wave posters are the hopeful/curious drawings.
        const base =
          poseSet === "calm"
            ? ordinaryPose(date, clock.minutesOf(input.routine.center))
            : widgetPose(poseSet, date, scene);
        if (pose === "warm" && base.replace("_halo", "") === "warm") return "open";
        if ((pose === "hopeful" && base === "rest") || (pose === "curious" && base === "wave")) return "warm";
        return pose;
      }
      if (poseSet === "calm") return ordinaryPose(date, clock.minutesOf(at));
    }
    if (state === "done" && !facts.offAppToday) {
      const smile = completionPose(lifetime);
      if (smile !== "content") return smile;
    }
    return widgetPose(poseSet, date, scene);
  };
  const lineOptions = {
    language,
    showStreak,
    showZayt: input.showZayt && input.zaytTalks !== false,
    child: facts.child,
    date,
    morning,
    picks: input.picks,
    history: input.history,
  } as const;
  const eve = snapshot.nextMilestone === length + 1;
  const maghrib = input.maghribAt?.(date) ?? clock.at(date, 18 * 60);
  const kahf =
    input.kahf === true &&
    clock.weekdayOf(date) === 5 &&
    at.getTime() >= times.wokeAt.getTime() &&
    at.getTime() < maghrib.getTime() &&
    KAHF_STATES.has(state) &&
    (state !== "open_day" || entryLevel === "calm" || entryLevel === "steady");

  const families: readonly LineFamily[] = (() => {
    if (kahf) return [FAMILIES.kahf];
    switch (state) {
      case "begin":
        return input.plan.plan === "none" ? [FAMILIES.noplan] : [FAMILIES.beginStep, FAMILIES.begin];
      case "fresh_start":
        return [FAMILIES.freshStep, showStreak ? FAMILIES.fresh : FAMILIES.steady];
      case "open_day":
        // A milestone evening names how near it is from V (2.9).
        if (entryLevel === "steady" && moment.evening === "milestone" && at.getTime() >= darkAt(times)) {
          return [FAMILIES.near, FAMILIES.steady];
        }
        // A month evening names the wird days the ring still needs, from V (2.9, 8.7).
        if (entryLevel === "steady" && moment.evening === "month" && at.getTime() >= darkAt(times)) {
          return [FAMILIES.monthClose, FAMILIES.steady];
        }
        // Partial progress says what is left, so it never looks like a fresh day. Otherwise calm and
        // steady share the step lines, so the words hold through the day (D-10).
        return stepLeft && showNumbers ? [FAMILIES.left, FAMILIES.steady] : [FAMILIES.steady];
      case "open_evening":
        if (stakeKind === "graceStake" && deadline.graceStakeWords) return [FAMILIES.graceStake];
        return [entryLevel === "last" && deadline.stake === "streak" ? FAMILIES.antsy : FAMILIES.eager];
      case "rest":
        return [FAMILIES.rest, FAMILIES.steady];
      case "make_up":
        return [
          entryLevel === "last" ? FAMILIES.makeupLast : entryLevel === "eager" ? FAMILIES.makeupEager : FAMILIES.makeup,
        ];
      case "earn_back_open":
        return [showStreak ? FAMILIES.earnback : FAMILIES.steady];
      case "earn_back_done":
        return [FAMILIES.earnbackDone];
      case "done":
        if (eve && values.milestoneDays) return [FAMILIES.eve];
        // The day the month ring filled says so (2.9 DAY-DONE monthMet); off with Show numbers off,
        // which hides the ring's count.
        if (showNumbers && facts.monthGoal?.filledNow && snapshot.streak.doneToday) return [FAMILIES.monthMet];
        return [todayFull ? FAMILIES.doneFull : FAMILIES.done];
      case "welcome":
        return [FAMILIES.welcome];
      case "safe":
        return [FAMILIES.safe];
      case "milestone":
        return [streakNumbers ? FAMILIES.milestone : FAMILIES.milestonePlain];
      case "day_off":
        return [showStreak && length > 0 ? FAMILIES.dayoff : FAMILIES.dayoffPlain];
      default: {
        const unknown: never = state;
        throw new Error(`Unknown widget state ${String(unknown)}`);
      }
    }
  })();
  let chosen: Picked | null = null;
  let chosenFamily: LineFamily | null = null;
  for (const family of families) {
    chosen = familyLine(family, values, lineOptions);
    if (chosen) {
      chosenFamily = family;
      break;
    }
  }
  const line = chosen?.text ?? s["w.fallback"];
  const lineKey =
    kahf ||
    state === "make_up" ||
    state === "earn_back_open" ||
    state === "earn_back_done" ||
    chosenFamily?.id === "graceStake" ||
    chosenFamily?.id === "antsy" ||
    chosenFamily?.id === "left" ||
    chosenFamily?.id === "eve" ||
    chosenFamily?.id === "near" ||
    chosenFamily?.id === "monthClose" ||
    chosenFamily?.id === "monthMet";

  const yesterday = addDays(date, -1);
  const noteText = (note: Note): string | null => {
    const render = (key: string, noteValues: CopyValues) => {
      const text = renderCopy(key, noteValues, { language });
      return text !== null && text.length <= WIDGET_NOTE_MAX ? text : null;
    };
    switch (note) {
      case "graceUsed":
        // 8.7 w.note.graceUsed says "yesterday", and shows until noon (2.9).
        return showStreak && snapshot.recentGraceDay === yesterday && morning ? render("w.note.graceUsed", {}) : null;
      case "madeUp":
        return projection.days.some((day) => day.localDate === yesterday && day.status === "made_up")
          ? render("w.note.madeUp", {})
          : null;
      case "makeupGrace":
        return showStreak && snapshot.graceHeld > 0 ? render("w.note.makeupGrace", {}) : null;
      case "plan":
        // `P`: a whole-page plan total, with the minimum beside it.
        return plan.valid && input.plan.plan === "pages" && input.plan.pagesLeft > 0 && showNumbers
          ? render("w.note.plan", { pages: input.plan.pagesLeft, step: fullMinimum(minimum, unit) })
          : null;
      case "planLeft":
        return plan.valid && input.plan.plan === "pages" && input.plan.pagesLeft > 0 && showNumbers
          ? render("w.note.planLeft", { left: input.plan.pagesLeft })
          : null;
      case "next": {
        const prayer = input.sittingPrayer?.(addDays(date, 1)) ?? null;
        if (prayer === null) return null;
        const tomorrow = renderCopy("w.nextSitting.after", { prayer: prayerLabel(prayer, language) }, { language });
        return tomorrow ? render("w.note.next", { nextSitting: tomorrow }) : null;
      }
      case "lifetime":
        // With Show streak off the count already is the wird days.
        return lifetime > 0 && showNumbers && showStreak ? render("w.note.lifetime", { lifetime }) : null;
    }
  };
  let note: string | null = null;
  for (const candidate of notesFor(state, plan.reviewLeft)) {
    note = noteText(candidate);
    if (note !== null) break;
  }

  // The Later text is a clock time, so Show numbers off leaves it out, as it does every other time.
  const pending = showNumbers ? input.later : null;
  const later =
    pending && LATER_STATES.has(state) && pending.localDate === date && at.getTime() < pending.at.getTime()
      ? renderCopy("w.note.laterSet", { nextSitting: clockText(pending.at) }, { language })
      : null;
  // 2.8.1, 4.5: the Later chip in the steady and eager levels of an open day, while no Later waits for it.
  const laterChip =
    input.laterChip === true &&
    // The chip's visible result is the Later time, a clock time Show numbers off leaves out (WIDGET-07).
    showNumbers &&
    LATER_STATES.has(state) &&
    (entryLevel === "steady" || entryLevel === "eager") &&
    input.later?.localDate !== date
      ? s["w.later"]
      : null;

  // SPEC 3.9: every state that can have study left opens the study resolver, which opens Home itself
  // when nothing is left. A day off opens Home, and so does a fresh start after 7 or more days away,
  // whose welcome back on Home opens the step (engagement 7.4). The al-Kahf line opens the Mushaf at
  // 18:1, but only on a size that shows it (4.6), so it is a line tap with its own label beside the
  // entry's tap.
  // Under LS-E Home is normal Home (2.6), with no welcome back, so the tap opens the step.
  const welcomesBack = state === "fresh_start" && welcomeBackTier(facts.gap) !== null && input.elsewhere !== true;
  const tap: WidgetEntryTap = state === "day_off" || welcomesBack ? "home" : "wird";
  const countLabel =
    count === null
      ? null
      : showStreak
        ? renderCopy("w.a11y.streak", { days: formatDays(length, language) }, { language })
        : renderCopy("w.note.lifetime", { lifetime }, { language });

  // 4.5, 6.6 (GR1-06): the month ring while the goal can still fill or has filled, as Home and the
  // session end show it. Show numbers off hides its count, so it hides the ring too (WIDGET-07).
  const goal = moment.month ?? null;
  const monthValues = goal ? { count: goal.count, target: goal.target } : null;
  const monthLabel = monthValues ? renderCopy("w.note.month", monthValues, { language }) : null;
  const monthShort = monthValues ? renderCopy("w.month.short", monthValues, { language }) : null;
  const month =
    showNumbers &&
    goal &&
    goal.planned > 0 &&
    goal.target > 0 &&
    (goal.met || goal.stillPossible) &&
    monthLabel &&
    monthShort
      ? {
          label: monthLabel,
          short: monthShort,
          percent: goal.met ? 100 : Math.max(0, Math.min(99, Math.floor((goal.count / goal.target) * 100))),
        }
      : null;

  // 8.7 w.a11y: the line, the Later time, the note, the month, the count and what a double tap does.
  const label = (action: string) => joinSentences([line, later, note, month?.label ?? null, countLabel, action]);

  return {
    content: {
      state,
      level: entryLevel,
      scene,
      pose: input.showZayt ? drawing() : null,
      flame,
      tier: Math.min(WIDGET_MAX_TIER, facts.lifetimeTier),
      count,
      line,
      lineKey,
      note,
      later,
      laterChip,
      week: widgetWeek(projection.days, date, todayLit, language),
      month,
      // While yesterday is open the tap goes to its make-up, so the label does not say "today's wird".
      contentDescription: label(tap === "wird" && state !== "make_up" ? s["w.a11y.open"] : s["w.a11y.home"]),
      tap,
      lineTap: kahf ? "kahf" : null,
      lineDescription: kahf ? label(s["w.a11y.kahf"]) : null,
    },
    pick: chosen && chosenFamily ? { slot: chosen.slot ?? chosenFamily.id, key: chosen.key } : null,
  };
}

const DEFAULT_MINIMUM = { pages: 1, minutes: 5 } as const;

function weekdayLabel(date: LocalDate | null, s: (typeof strings)[Language]): string | undefined {
  return date ? s[WEEKDAY_KEYS[weekdayOf(date)]] : undefined;
}

/** Joins a number and its unit with no-break spaces, so a wrapped line never leaves "days" alone. */
function keepTogether(text: string): string {
  return text.replace(/ /g, "\u00a0");
}

/** The same for every number inside a rendered line, in either language's digits. */
export function keepNumbersTogether(text: string): string {
  return text.replace(/([0-9\u0660-\u0669][0-9\u0660-\u0669,\u066c]*) /g, "$1\u00a0");
}
