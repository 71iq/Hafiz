/**
 * The Android home-screen widget's timeline contract (spec section 7, engagement spec v4 section 4).
 * JavaScript builds the next 7 local days as fully worded entries; native validates them with the
 * same rules (WidgetTimelineParser in android/app/src/main/java/com/anonymous/hafiz/widget/WidgetTimeline.kt),
 * stores the JSON and renders the entry active now. A new field needs a version bump on both sides;
 * JS and native ship together in each APK, so a stored timeline of another version only shows the
 * neutral state until the app publishes again.
 */
// V7 carries daylight hours separately so the sky never consumes a wording or pose entry.
export const WIDGET_TIMELINE_VERSION = 7;
export const WIDGET_HORIZON_DAYS = 7;
export const WIDGET_MAX_ENTRIES = 64;
export const WIDGET_MAX_BYTES = 65_536;
/** 7 days plus 2 hours, so a daylight-saving week still fits. */
export const WIDGET_MAX_SPAN_MS = 7 * 86_400_000 + 2 * 3_600_000;
/** 2020-01-01T00:00:00Z */
export const WIDGET_MIN_INSTANT = 1_577_836_800_000;
/** 2100-01-01T00:00:00Z */
export const WIDGET_MAX_INSTANT = 4_102_444_800_000;
/**
 * The lamp's lifetime tier (engagement 2.4 lifetimeTier, D-35), capped here: tiers past 8 look like 8.
 * It never falls, because lifetime never decreases.
 */
export const WIDGET_MAX_TIER = 8;
/** Reserve up to eight per forecast date. Nearer dates can borrow spare capacity. */
export const WIDGET_FORECAST_ENTRIES = 8;
export const WIDGET_MAX_DAY_ENTRIES = WIDGET_MAX_ENTRIES - (WIDGET_HORIZON_DAYS - 1) * WIDGET_FORECAST_ENTRIES;

export const WIDGET_STATES = [
  "begin",
  "fresh_start",
  "open_day",
  "open_evening",
  "make_up",
  "earn_back_open",
  "earn_back_done",
  "done",
  "welcome",
  "safe",
  "milestone",
  // One art and one line for excused days, rest days, pauses and kept_today (engagement 4.2).
  "day_off",
  // DAY-OPEN after R_day: nothing escalates, Zayt sits.
  "rest",
] as const;
/** The background: the sky over the olive grove for this moment of the person's local day. */
export const WIDGET_SCENES = [
  "dawn",
  "morning",
  "day",
  "golden",
  "dusk",
  "night",
  "midnight",
  "sunrise",
  "radiant",
  "radiant_high",
  "radiant_late",
  "radiant_night",
  "milestone",
  "calm",
  // The make-up window's dawn.
  "dawn_rose",
] as const;
/**
 * Zayt's still. The _halo poses carry their own light for the night scenes.
 * The three groups of deadline faces are independent of the reminder's tone and escalation level.
 */
export const WIDGET_POSES = [
  "rest",
  "warm",
  "wave",
  "glow",
  "open",
  "shimmer",
  "milestone",
  "sit",
  "glow_halo",
  "open_halo",
  "warm_halo",
  "shimmer_halo",
  "eager",
  "bounce_up",
  "lean_in",
  "antsy",
  "ready",
  "sit_halo",
  "worried",
  "anxious",
  "panicked",
  "bashful",
  "balance",
  "proud",
  "cherish",
  "beaming",
  "wistful",
  "startled",
  "flustered",
  "playful",
  "droopy",
  "peeking",
  "uneasy",
  "hourglass",
  "braced",
  "jolted",
  "dashing",
  "frazzled",
  "hopeful",
  "curious",
  "sleepy",
] as const;
/**
 * Engagement 4.3 levels, from the real deadline and the evening kind: calm, steady, eager, last and
 * rest while a target day is open, none otherwise. `last` is still: no loop plays (P-09).
 */
export const WIDGET_LEVELS = ["none", "calm", "steady", "eager", "last", "rest"] as const;
/**
 * The lamp: lit once today counts, unlit while today waits, glow on a stake evening (eager and
 * last), outline on a day off.
 */
export const WIDGET_FLAMES = ["lit", "unlit", "glow", "outline"] as const;
/** What a tap on the widget opens: today's wird or Home. */
export const WIDGET_TAPS = ["wird", "home"] as const;
/**
 * A tap that applies only on a size that shows the line: kahf opens the Mushaf at 18:1 while the
 * Friday al-Kahf line shows (engagement 4.6).
 */
export const WIDGET_LINE_TAPS = ["kahf"] as const;
/** One day in the 4 by 2 widget's week row: recited, kept without recitation, today still open, or nothing. */
export const WIDGET_DAY_MARKS = ["lit", "kept", "open", "empty"] as const;
export const WIDGET_WEEK_DAYS = 7;

export type WidgetState = (typeof WIDGET_STATES)[number];
export type WidgetScene = (typeof WIDGET_SCENES)[number];
export type WidgetPose = (typeof WIDGET_POSES)[number];
export type WidgetFlame = (typeof WIDGET_FLAMES)[number];
export type WidgetLevel = (typeof WIDGET_LEVELS)[number];
export type WidgetEntryTap = (typeof WIDGET_TAPS)[number];
type WidgetLineTap = (typeof WIDGET_LINE_TAPS)[number];
/** A widget link's target: an entry tap or a line tap. */
export type WidgetTap = WidgetEntryTap | WidgetLineTap;
export type WidgetDayMark = (typeof WIDGET_DAY_MARKS)[number];

/** A day of the week row: its mark and its one-letter weekday in the interface language. */
type WidgetWeekDay = Readonly<{ mark: WidgetDayMark; label: string }>;

/**
 * Engagement 4.5, 6.6 (GR1-06): the month ring on the 4 by 2 sizes. `label` is w.note.month and
 * `short` w.month.short, for a size where the label does not fit beside the ring; `percent` is the
 * share of the target filled, 0 to 100, and 100 shows the month-ring mark.
 */
type WidgetMonth = Readonly<{ label: string; short: string; percent: number }>;

/** "#RRGGBB", upper case. */
export type WidgetColors = Readonly<{
  surface: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
  accentText: string;
}>;

export type WidgetEntry = Readonly<{
  /** Epoch ms. The entry lasts until the next entry's startsAt, the last one until expiresAt. */
  startsAt: number;
  state: WidgetState;
  level: WidgetLevel;
  scene: WidgetScene;
  /** Null when Show Zayt is off: the widget then uses the app theme's plain card. */
  pose: WidgetPose | null;
  flame: WidgetFlame;
  /** 0 to WIDGET_MAX_TIER, the lamp's lifetime tier. */
  tier: number;
  /**
   * The streak in the interface's digits, or wird days with Show streak off; null with Show numbers
   * off, and on begin and fresh_start, which never show 0.
   */
  count: string | null;
  /** One short line beside the count. */
  line: string | null;
  /**
   * The 2 by 1 sizes show the line beside the count only when the count alone cannot say it:
   * make-up, earn-back, grace stake, an eve, a near milestone and Friday al-Kahf (engagement 4.5).
   */
  lineKey: boolean;
  /** The spoken note, in the label only, or null. */
  note: string | null;
  /** w.note.laterSet, shown as text on the wide sizes while a Later reminder waits, or null. */
  later: string | null;
  /**
   * v4: the Later chip's label (w.later) where the entry offers Later from the wide sizes, or null.
   * Native shows it only while its Later offer has a point now and no Later was set (2.8.1, 4.6).
   */
  laterChip: string | null;
  /** The last 7 local days, oldest first and today last, for the 4 by 2 widget. */
  week: readonly WidgetWeekDay[];
  /** v5: the month ring while the month goal is on and can still fill or has filled, with numbers shown; else null. */
  month: WidgetMonth | null;
  /** The spoken label, ending with what `tap` opens. */
  contentDescription: string;
  tap: WidgetEntryTap;
  /** The tap while the line shows, or null. A size that hides the line keeps `tap`. */
  lineTap: WidgetLineTap | null;
  /** The label while the line shows with `lineTap`, ending with what it opens; null without one. */
  lineDescription: string | null;
}>;

/** An entry before its start time, with the line keys it used for the stored picks (D-10). */
export type WidgetEntryContent = Omit<WidgetEntry, "startsAt">;

/** Local hours rounded for the hourly grove. No coordinates enter the widget. */
export type WidgetDaylight = Readonly<{ startsAt: number; sunriseHour: number; sunsetHour: number }>;

export type WidgetTimeline = Readonly<{
  version: typeof WIDGET_TIMELINE_VERSION;
  /** Build instant, epoch ms. */
  generatedAt: number;
  /** End of the last entry. */
  expiresAt: number;
  /** deviceTimeZone() at build time. */
  timeZone: string;
  language: "en" | "ar";
  direction: "ltr" | "rtl";
  /** "system" lets the widget's resource colors follow the launcher's night mode live. */
  colorMode: "fixed" | "system";
  /** Non-null exactly when colorMode is "fixed". */
  colors: WidgetColors | null;
  daylight: readonly WidgetDaylight[];
  entries: readonly WidgetEntry[];
}>;
