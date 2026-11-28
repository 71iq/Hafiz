import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import { fullMinimum, makeUpStep } from "@/lib/engagement/step";
import { addDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { isStreakMilestone, streakTier } from "@/lib/habit/milestones";
import { formatDays, formatNumber } from "@/lib/i18n/count";
import { strings } from "@/lib/i18n/strings";
import { formatClockMinutesForDisplay, type DayClock } from "@/lib/notifications/clock";
import { RECITED_STATUSES, type HabitDay } from "@/lib/habit/types";
import type { HabitProjection } from "@/lib/notifications/habit-projection";
import type {
  WidgetDayMark,
  WidgetEntryContent,
  WidgetFlame,
  WidgetPose,
  WidgetScene,
  WidgetState,
  WidgetTap,
  WidgetUrgencyLevel,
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
}>;

export type WidgetCopyInput = Readonly<{
  clock: DayClock;
  eveningStartsAt: (date: LocalDate) => Date;
  plan: WidgetPlanFacts;
  language: "en" | "ar";
  showZayt: boolean;
  showNumbers: boolean;
  /** When today's wird was finished, or null when it is not done or the time is unknown. */
  todayFinishedAt: Date | null;
  /** The minimum wird, for {{step}} and {{makeUpStep}}; 1 page or 5 minutes when left out. */
  minimum?: Readonly<{ pages: number; minutes: number }>;
  /** Show streak (6.10); stake lines and lines that print the streak need it. Shown when left out. */
  showStreak?: boolean;
  /** D-53 calm evenings: no stake line, as with the streak hidden. Off when left out. */
  calmEvenings?: boolean;
  /**
   * Recited days through a date, for w.note.lifetime, counted from the stored days. The projection
   * summarizes history older than about 30 days, so its days would undercount.
   */
  lifetimeThrough: (date: LocalDate) => number;
}>;

type Language = "en" | "ar";

/**
 * How close the streak is to being lost, from the time left before its deadline: local midnight
 * while today is open, the make-up cutoff while yesterday can still be made up. "none" is a state
 * with nothing at stake today.
 */
export type WidgetUrgency = WidgetUrgencyLevel;

const HOUR = 3_600_000;

/** Hours left at which urgency steps up; for a midnight deadline, 12:00, 16:00, 20:00, 22:00, 23:00. */
export const WIDGET_URGENCY_HOURS: readonly number[] = [12, 8, 4, 2, 1];

/** Spec 4.6: the urgency level `deadline - at` falls in. */
export function widgetUrgencyAt(at: Date, deadline: Date): Exclude<WidgetUrgency, "none"> {
  const left = deadline.getTime() - at.getTime();
  if (left > 12 * HOUR) return "calm";
  if (left > 8 * HOUR) return "steady";
  if (left > 4 * HOUR) return "nudge";
  if (left > 2 * HOUR) return "urgent";
  if (left > HOUR) return "critical";
  return "last";
}

/** The deadline a state counts down to, or null when nothing is at stake today. */
export function widgetDeadline(state: WidgetState, at: Date, clock: DayClock, makeUpCutoff: Date | null): Date | null {
  switch (state) {
    case "open_day":
    case "open_evening":
    case "earn_back_open":
      return clock.at(addDays(clock.dateOf(at), 1), 0);
    case "make_up":
      return makeUpCutoff;
    default:
      return null;
  }
}

type Level = Exclude<WidgetUrgency, "none">;

const LEVELS: readonly Level[] = ["calm", "steady", "nudge", "urgent", "critical", "last"];

/** A finish with this little of the day left earns the relieved face instead of the shimmer. */
const LATE_LEVELS: ReadonlySet<Level> = new Set<Level>(["urgent", "critical", "last"]);

/** The sky for an open day at each level, darkening towards the deadline. */
const OPEN_SCENES: Record<Level, WidgetScene> = {
  calm: "morning",
  steady: "day",
  nudge: "golden",
  urgent: "dusk",
  critical: "night",
  last: "midnight",
};

/**
 * Zayt's still at each level: happy, then eager, impatient, worried, anxious and panicked as the
 * deadline nears (owner decision, 2026-11-21). Night skies take the poses with their own light.
 * Each level offers variants; one is picked per level and day.
 */
const OPEN_POSES: Record<Level, readonly WidgetPose[]> = {
  calm: ["rest", "wave"],
  steady: ["eager", "wave"],
  nudge: ["impatient", "warm"],
  urgent: ["worried", "fretful"],
  critical: ["anxious_halo", "nervous_halo"],
  last: ["panicked_halo", "frantic_halo"],
};

/** The make-up window's dawn turns rose, then red, as the cutoff nears. */
const MAKE_UP_SCENES: Record<Level, WidgetScene> = {
  calm: "dawn",
  steady: "dawn",
  nudge: "dawn",
  urgent: "dawn_rose",
  critical: "dawn_red",
  last: "dawn_red",
};

/** Zayt's faces in the make-up window: the same ladder, without the night halo. */
const MAKE_UP_POSES: Record<Level, readonly WidgetPose[]> = {
  calm: ["wave", "rest"],
  steady: ["eager", "wave"],
  nudge: ["impatient", "warm"],
  urgent: ["worried", "fretful"],
  critical: ["anxious", "nervous"],
  last: ["panicked", "frantic"],
};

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

/** Zayt's pose at `level`: one per level and day, never the pose the level before showed that day. */
function ladderPose(
  pools: Readonly<Record<Level, readonly WidgetPose[]>>,
  level: Level,
  date: LocalDate,
  key: string,
): WidgetPose {
  let previous: WidgetPose | null = null;
  for (const step of LEVELS) {
    const fresh = pools[step].filter((pose) => pose !== previous);
    const options = fresh.length > 0 ? fresh : pools[step];
    const pose = options[widgetVariant(date, `${key}:${step}`, options.length)];
    if (step === level) return pose;
    previous = pose;
  }
  throw new Error(`Unknown urgency level ${level}`);
}

/** Evening for the done and begin scenes: from the evening start or 20:00, whichever comes first. */
function isEvening(at: Date, clock: DayClock, eveningStartsAt: (date: LocalDate) => Date): boolean {
  return clock.minutesOf(at) >= 20 * 60 || at.getTime() >= eveningStartsAt(clock.dateOf(at)).getTime();
}

/**
 * Spec 4.6: the scene and Zayt's still for a state at this level and time. `finishedLate` is a done
 * day finished with under four hours left, which earns the relieved face.
 */
export function widgetArt(
  state: WidgetState,
  urgency: WidgetUrgency,
  evening: boolean,
  date: LocalDate,
  finishedLate = false,
): readonly [WidgetScene, WidgetPose] {
  const level: Level = urgency === "none" ? "calm" : urgency;
  switch (state) {
    case "begin":
      return evening ? ["night", "glow_halo"] : ["dawn", "wave"];
    case "fresh_start":
      return ["dawn", "lonely"];
    case "make_up":
      return [MAKE_UP_SCENES[level], ladderPose(MAKE_UP_POSES, level, date, "make_up")];
    case "open_day":
    case "open_evening":
    case "earn_back_open":
      return [OPEN_SCENES[level], ladderPose(OPEN_POSES, level, date, "open")];
    case "earn_back_done":
      return evening ? ["radiant_night", "open_halo"] : ["sunrise", "open"];
    case "done":
      if (finishedLate) return ["radiant_night", "relieved_halo"];
      return evening ? ["radiant_night", "shimmer_halo"] : ["radiant", "shimmer"];
    case "safe":
      return evening ? ["radiant_night", "warm_halo"] : ["radiant", "warm"];
    case "milestone":
      return ["milestone", "milestone"];
    case "kept":
    case "paused":
      return ["calm", "sit"];
    default: {
      const unknown: never = state;
      throw new Error(`Unknown widget state ${String(unknown)}`);
    }
  }
}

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
  const statuses = new Map(days.map((day) => [day.localDate, day.status]));
  // Sunday first. Fixed letters rather than Intl, whose narrow weekdays vary by engine.
  const letters = strings[language].widgetWeekdayLetters.split(" ");
  return Array.from({ length: 7 }, (_, index) => {
    const date = addDays(today, index - 6);
    const status = statuses.get(date);
    // A recorded status wins, so a day recited on another device shows lit even while the headline
    // asks to make up yesterday. Days earned back were restored, not recited (RECITED_STATUSES).
    const mark: WidgetDayMark =
      status !== undefined
        ? RECITED_STATUSES.has(status)
          ? "lit"
          : "kept"
        : date !== today
          ? "empty"
          : todayLit
            ? "lit"
            : "open";
    return { mark, label: letters[weekdayOf(date)] };
  });
}

/** Today already counts towards the streak in these states, so the flame is lit. */
const LIT: ReadonlySet<WidgetState> = new Set<WidgetState>(["earn_back_done", "done", "safe", "milestone", "kept"]);

/**
 * "Feb 3" in English, "٣ فبراير" in Arabic with Arabic-Indic digits. The local date is formatted at
 * UTC midnight in UTC, so the device zone never moves it to another day.
 */
export function formatWidgetDate(date: LocalDate, language: Language): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(language === "ar" ? "ar-u-nu-arab" : "en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/**
 * "A. B? C!" from parts: each trimmed, a trailing period dropped and added back unless the part
 * already ends in a question or exclamation mark, Arabic included. Empty parts are skipped.
 */
export function joinSentences(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => (part ?? "").trim().replace(/\.+$/, "").trim())
    .filter((part) => part.length > 0)
    .map((part) => (/[?!؟]$/.test(part) ? part : `${part}.`))
    .join(" ");
}

/**
 * Today's plan facts apply at `at` while it is still their date and no more review has come due.
 * From moreDueAt until midnight review is left for certain, so the plan line is hidden.
 */
function planAt(plan: WidgetPlanFacts, clock: DayClock, at: Date): { valid: boolean; reviewLeft: boolean } {
  if (clock.dateOf(at) !== plan.date) return { valid: false, reviewLeft: false };
  if (plan.moreDueAt && at.getTime() >= plan.moreDueAt.getTime()) return { valid: false, reviewLeft: true };
  return { valid: true, reviewLeft: plan.reviewLeft };
}

/** Spec 4.1: the first match wins, keeping lib/habit's own headline precedence. */
function stateOf(projection: HabitProjection, at: Date, input: WidgetCopyInput, reviewLeft: boolean): WidgetState {
  const { headline, streak } = projection.snapshot;
  switch (headline.kind) {
    case "earn_back":
      return streak.doneToday ? "earn_back_done" : "earn_back_open";
    case "make_up_open":
      return "make_up";
    case "done_today":
      if (isStreakMilestone(headline.length)) return "milestone";
      return reviewLeft ? "safe" : "done";
    case "excused_today":
    case "kept_today":
      return "kept";
    case "rest_day":
      // A rest day keeps a run going into it; with none, the day reads as the fresh start it is.
      if (headline.length > 0) return "kept";
      return projection.snapshot.longest > 0 ? "fresh_start" : "begin";
    case "paused":
      return "paused";
    case "at_risk":
      return at.getTime() >= input.eveningStartsAt(input.clock.dateOf(at)).getTime() ? "open_evening" : "open_day";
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
type LineFamily = Readonly<{ id: string; zayt: readonly string[]; plain: readonly string[]; fallback: string }>;

const zaytLines = (family: string, count: number) => Array.from({ length: count }, (_, index) => `w.${family}.z${index + 1}`);

const FAMILIES = {
  noplan: { id: "noplan", zayt: [], plain: ["w.noplan"], fallback: "w.noplan" },
  begin: { id: "begin", zayt: zaytLines("begin", 4), plain: ["w.begin"], fallback: "w.begin" },
  fresh: { id: "fresh", zayt: zaytLines("fresh", 6), plain: ["w.fresh"], fallback: "w.fresh" },
  calm: { id: "calm", zayt: zaytLines("calm", 13), plain: ["w.calm", "w.calm2"], fallback: "w.calm" },
  steady: { id: "steady", zayt: zaytLines("steady", 12), plain: ["w.steady", "w.steady2"], fallback: "w.shortSitting" },
  graceStake: {
    id: "graceStake",
    zayt: zaytLines("graceStake", 12),
    plain: ["w.graceStake", "w.graceStake2"],
    fallback: "w.graceStake.short",
  },
  eager: { id: "eager", zayt: zaytLines("eager", 12), plain: ["w.eager", "w.eager2"], fallback: "w.eager" },
  antsy: { id: "antsy", zayt: zaytLines("antsy", 6), plain: ["w.antsy", "w.antsy2"], fallback: "w.eager" },
  makeup: { id: "makeup", zayt: [], plain: ["w.makeup"], fallback: "w.makeup.plain" },
  makeupEager: { id: "makeupEager", zayt: zaytLines("makeup", 6), plain: ["w.makeup"], fallback: "w.makeup.plain" },
  makeupLast: { id: "makeupLast", zayt: [], plain: ["w.makeup.last"], fallback: "w.makeup.plain" },
  earnback: { id: "earnback", zayt: [], plain: ["w.earnback"], fallback: "w.fallback" },
  earnbackDone: { id: "earnbackDone", zayt: zaytLines("earnbackDone", 2), plain: ["w.earnbackDone"], fallback: "w.earnbackDone" },
  done: { id: "done", zayt: zaytLines("done", 12), plain: ["w.done"], fallback: "w.done" },
  eve: { id: "eve", zayt: [], plain: ["w.eve"], fallback: "w.done" },
  safe: { id: "safe", zayt: [], plain: ["w.safe"], fallback: "w.safe" },
  milestone: { id: "milestone", zayt: zaytLines("milestone", 4), plain: ["w.milestone"], fallback: "w.milestone.plain" },
  milestonePlain: { id: "milestonePlain", zayt: [], plain: ["w.milestone.plain"], fallback: "w.milestone.plain" },
  dayoff: { id: "dayoff", zayt: [], plain: ["w.dayoff"], fallback: "w.dayoff" },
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

/**
 * One line of a family, chosen per date and family so every refresh agrees (3.9's stored picks come
 * with WP-04). With Show Zayt on the Zayt lines are the pool, else the plain ones. A line whose
 * values are missing or that runs over 30 at real values drops out, and the family's no-variable
 * line takes its place when none is left.
 */
function familyLine(
  family: LineFamily,
  values: CopyValues,
  options: Readonly<{ language: Language; showZayt: boolean; date: LocalDate; morning: boolean }>,
): string {
  const render = (key: string) => {
    const text = renderCopy(key, values, { language: options.language });
    return text !== null && text.length <= WIDGET_LINE_MAX ? text : null;
  };
  const pick = (keys: readonly string[]) => {
    const fits = keys
      .filter((key) => options.morning || !AM_ONLY.has(key))
      .map(render)
      .filter((text): text is string => text !== null);
    return fits.length > 0 ? fits[widgetVariant(options.date, `line:${family.id}`, fits.length)] : null;
  };
  return (options.showZayt ? pick(family.zayt) : null) ?? pick(family.plain) ?? render(family.fallback) ?? "";
}

/** Spec 4.3, until the evening kinds of WP-04: which family an open day's level and stake use. */
function openFamily(level: Level, stake: boolean, graceHeld: boolean): LineFamily {
  if (level === "calm") return FAMILIES.calm;
  if (stake && (level === "critical" || level === "last")) {
    if (graceHeld) return FAMILIES.graceStake;
    return level === "last" ? FAMILIES.antsy : FAMILIES.eager;
  }
  return FAMILIES.steady;
}

function makeUpFamily(level: Level): LineFamily {
  if (level === "last") return FAMILIES.makeupLast;
  if (level === "urgent" || level === "critical") return FAMILIES.makeupEager;
  return FAMILIES.makeup;
}

type Note = "graceUsed" | "plan" | "planLeft" | "lifetime" | "makeupGrace";

function notesFor(state: WidgetState, reviewLeft: boolean): readonly Note[] {
  switch (state) {
    case "open_day":
    case "open_evening":
      return ["graceUsed", "plan", "lifetime"];
    case "make_up":
      return ["makeupGrace", "plan"];
    case "earn_back_open":
      return ["plan"];
    case "done":
      return ["graceUsed", "lifetime"];
    case "safe":
      return ["planLeft", "graceUsed"];
    case "milestone":
      return reviewLeft ? ["planLeft", "graceUsed", "lifetime"] : ["graceUsed", "lifetime"];
    case "fresh_start":
    case "kept":
    case "paused":
      return ["lifetime"];
    default:
      return [];
  }
}

/**
 * Spec 4.2, 4.3 and 8.7: everything one entry shows, worded in the app language. With Show numbers
 * off the entry carries no streak length, day counts, step, time or plan figures, in text or label;
 * lines fall back to their plain forms. Nothing names a loss: an open evening says what keeps today
 * (the step, or the grace day while one is held), never that the streak ends.
 */
export function describeWidgetEntry(projection: HabitProjection, at: Date, input: WidgetCopyInput): WidgetEntryContent {
  const { language, showNumbers, clock } = input;
  const showStreak = input.showStreak !== false;
  const s = strings[language];
  const { snapshot } = projection;
  const { headline: h } = snapshot;
  const plan = planAt(input.plan, clock, at);
  const state = stateOf(projection, at, input, plan.reviewLeft);

  // The streak as it stands, including 0 before the first wird and after a break (spec 4.2).
  const length = snapshot.streak.length;
  const count = showNumbers ? formatNumber(length, language) : null;
  // Lit once today counts: by the state, or by today's own recitation while yesterday awaits a make-up.
  const todayLit = length > 0 && (LIT.has(state) || snapshot.streak.doneToday);
  const flame: WidgetFlame = length === 0 ? "out" : todayLit ? "lit" : "unlit";
  const date = clock.dateOf(at);
  const deadline = widgetDeadline(state, at, clock, h.kind === "make_up_open" ? h.cutoff : null);
  const urgency: WidgetUrgency = deadline ? widgetUrgencyAt(at, deadline) : "none";
  const level: Level = urgency === "none" ? "calm" : urgency;
  const [scene, pose] = widgetArt(
    state,
    urgency,
    isEvening(at, clock, input.eveningStartsAt),
    date,
    isFinishedLate(input.todayFinishedAt, date, clock),
  );

  const unit = input.plan.plan === "ayah" ? "ayah" : "page";
  const minimum = input.minimum ?? DEFAULT_MINIMUM;
  const todayFull = projection.days.some((day) => day.localDate === date && day.fullMet);
  const earnBack = h.kind === "earn_back" ? earnBackPath(h.earnBack, date, snapshot.streak.doneToday, todayFull) : null;
  const pathShort = earnBack ? renderCopy(earnBack.shortKey, { weekday: weekdayLabel(earnBack.weekdayDate, s) }, { language }) : null;
  // Numbers stay off the home screen with Show numbers off: the step, time and counts are left out,
  // so their lines fall back to the plain forms.
  const values: CopyValues = {
    step: showNumbers ? fullMinimum(minimum, unit) : null,
    makeUpStep: showNumbers ? makeUpStep(minimum, unit) : null,
    time: showNumbers && h.kind === "make_up_open" ? keepTogether(formatClockMinutesForDisplay(clock.minutesOf(h.cutoff), language)) : null,
    days: showNumbers && showStreak && length > 0 ? keepTogether(formatDays(length, language)) : null,
    milestoneDays: showNumbers && showStreak ? keepTogether(formatDays(snapshot.nextMilestone, language, "acc")) : null,
    "path.short": pathShort,
  };
  const stake = showStreak && input.calmEvenings !== true && length >= 2;
  const morning = clock.minutesOf(at) < 12 * 60;
  const lineOptions = { language, showZayt: input.showZayt, date, morning } as const;
  const eve = snapshot.nextMilestone === length + 1;

  const family: LineFamily = (() => {
    switch (state) {
      case "begin":
        return input.plan.plan === "none" ? FAMILIES.noplan : FAMILIES.begin;
      case "fresh_start":
        return FAMILIES.fresh;
      case "open_day":
      case "open_evening":
        return openFamily(level, stake, snapshot.graceHeld > 0);
      case "make_up":
        return makeUpFamily(level);
      case "earn_back_open":
        return FAMILIES.earnback;
      case "earn_back_done":
        return FAMILIES.earnbackDone;
      case "done":
        return eve && values.milestoneDays ? FAMILIES.eve : FAMILIES.done;
      case "safe":
        return FAMILIES.safe;
      case "milestone":
        return showNumbers && showStreak ? FAMILIES.milestone : FAMILIES.milestonePlain;
      case "kept":
      case "paused":
        return FAMILIES.dayoff;
      default: {
        const unknown: never = state;
        throw new Error(`Unknown widget state ${String(unknown)}`);
      }
    }
  })();
  const line = familyLine(family, values, lineOptions);

  const yesterday = addDays(date, -1);
  const lifetime = input.lifetimeThrough(date);
  const noteText = (note: Note): string | null => {
    const render = (key: string, noteValues: CopyValues) => {
      const text = renderCopy(key, noteValues, { language });
      return text !== null && text.length <= WIDGET_NOTE_MAX ? text : null;
    };
    switch (note) {
      case "graceUsed":
        // 8.7 w.note.graceUsed says "yesterday".
        return snapshot.recentGraceDay === yesterday ? render("w.note.graceUsed", {}) : null;
      case "makeupGrace":
        return snapshot.graceHeld > 0 ? render("w.note.makeupGrace", {}) : null;
      case "plan":
        // `P`: a whole-page plan total, with the minimum beside it.
        return plan.valid && input.plan.plan === "pages" && input.plan.pagesLeft > 0 && showNumbers
          ? render("w.note.plan", { pages: input.plan.pagesLeft, step: fullMinimum(minimum, unit) })
          : null;
      case "planLeft":
        return plan.valid && input.plan.plan === "pages" && input.plan.pagesLeft > 0 && showNumbers
          ? render("w.note.planLeft", { left: input.plan.pagesLeft })
          : null;
      case "lifetime":
        return lifetime > 0 && showNumbers ? render("w.note.lifetime", { lifetime }) : null;
    }
  };
  let note: string | null = null;
  for (const candidate of notesFor(state, plan.reviewLeft)) {
    note = noteText(candidate);
    if (note !== null) break;
  }

  // SPEC 3.9: every state that can have study left opens the study resolver, which opens Home itself
  // when nothing is left. Only a kept or paused day, with nothing asked of it, opens Home directly.
  const tap: WidgetTap = state === "kept" || state === "paused" ? "home" : "wird";

  return {
    state,
    urgency,
    scene,
    pose: input.showZayt ? pose : null,
    flame,
    tier: streakTier(length),
    count,
    line,
    note,
    week: widgetWeek(projection.days, clock.dateOf(at), todayLit, language),
    // 8.7 w.a11y: the line, the note, the streak and what a double tap does.
    contentDescription: joinSentences([
      line,
      note,
      count === null ? null : renderCopy("w.a11y.streak", { days: formatDays(length, language) }, { language }),
      // While yesterday is open the tap goes to its make-up, so the label does not say "today's wird".
      tap === "wird" && state !== "make_up" ? s["w.a11y.open"] : s["w.a11y.home"],
    ]),
    tap,
  };
}

const DEFAULT_MINIMUM = { pages: 1, minutes: 5 } as const;

const WEEKDAY_KEYS = [
  "habitWeekdaySunday",
  "habitWeekdayMonday",
  "habitWeekdayTuesday",
  "habitWeekdayWednesday",
  "habitWeekdayThursday",
  "habitWeekdayFriday",
  "habitWeekdaySaturday",
] as const;

function weekdayLabel(date: LocalDate | null, s: (typeof strings)[Language]): string | undefined {
  return date ? s[WEEKDAY_KEYS[weekdayOf(date)]] : undefined;
}

/** Joins a number and its unit with no-break spaces, so a wrapped line never leaves "days" alone. */
function keepTogether(text: string): string {
  return text.replace(/ /g, " ");
}

/** Today's wird was finished with under four hours left before midnight. */
function isFinishedLate(finishedAt: Date | null, date: LocalDate, clock: DayClock): boolean {
  if (finishedAt === null || clock.dateOf(finishedAt) !== date) return false;
  return LATE_LEVELS.has(widgetUrgencyAt(finishedAt, clock.at(addDays(date, 1), 0)));
}
