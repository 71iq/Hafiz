import { isFullHafiz } from "@/lib/hifz/memorized-ayahs";
import { SETTINGS_LOCK_KEY } from "@/lib/engagement/settings-lock";
import { choicesOn, parseStudyState, STUDY_KEY, type OwnChoices, type StudyState } from "@/lib/engagement/experiments";
import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { isLocalDate, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { minimumOn, parseWirdMinimum, wirdMinimumSchema, type LighterStart, type TallyOptions, type WirdMinimum } from "@/lib/habit/minimum";
import { restWeekdaysSchema, type RestWeekdays } from "@/lib/habit/rest-days";
import { parseHifzPlan } from "@/lib/hifz/plan";
import {
  HABIT_RULES_FROM,
  isOldRulesMarkerKey,
  OLD_RULES_MARKER_PREFIX,
  oldRulesMarkerKey,
  oldRulesThroughOf,
  planOldRulesThrough,
  type HabitRules,
} from "@/lib/habit/rules-date";
import { putUserSetting, SETTLED_DEFAULT_AT } from "@/lib/database/user-settings";
import { enqueueSync } from "@/lib/database/sync-queue";
import type { HabitPause, StreakGoal } from "@/lib/habit/types";

/** Synced habit settings (spec 7.6). `habit_` is an allowlist prefix; each `hifz_` key is listed on its own. */
export const HABIT_SETTING_KEYS = {
  minimum: "hifz_minimum_wird",
  studyCountsTowardMinimum: "hifz_meanings_count",
  goal: "habit_streak_goal",
  pause: "habit_pause",
  weekStart: "habit_week_start",
  /** 5.11 ZAY-02: Zayt can be turned off anywhere it appears. */
  hideZayt: "habit_hide_zayt",
  /** ERR-06: weak-spot markers in the reader are on unless turned off. */
  hideWeakSpots: "habit_hide_weak_spots",
  /** Engagement 2.3: R, the sleep time, as "HH:MM". lib/engagement/clock.ts applies the default and range. */
  sleepTime: "habit_sleep_time",
  /** Engagement D-28: `{ weekdays, from, previous }`, the weekly rest days in force on each date. */
  restWeekdays: "habit_rest_weekdays",
  /** Engagement D-32: days added to the device's Hijri date, -2 to 2. */
  hijriOffset: "habit_hijri_offset",
  /** Engagement D-17: "false" hides the streak count everywhere. On when unset. */
  showStreak: "habit_show_streak",
  /** Engagement D-36: the month goal percent (60, 70, 80, 90 or 100) or "off". 80 when unset. */
  monthGoal: "habit_month_goal",
  /** Engagement D-36: `hijri` or `gregorian`. Unset follows the UI language. */
  monthCalendar: "habit_month_calendar",
  /** Engagement LS-E: the local date the user chose "I keep my wird elsewhere now". */
  elsewhere: "habit_elsewhere",
  /** Engagement 6.2: the start of the earn-back window the user declined; that window is ended. */
  earnBackDeclined: "habit_earnback_declined",
  /** Engagement LR-6: `{ minimum, until, previous }`, a lighter minimum the resolver honors until a date. */
  lighter: "habit_lighter",
  /** Engagement P-13: the newest Android app version on the account, written by that app at start. */
  clientMin: "habit_client_min",
  /** Engagement D-59: the key ID of the device that plans wird reminders, or "browser". */
  reminderDevice: "habit_reminder_device",
  /** Engagement D-53: "true" when the user chose calm evenings, with no stake lines. Off when unset. */
  calmEvenings: "habit_calm_evenings",
} as const;

/**
 * Engagement 6.5: one synced key per celebrated value, `habit_celebrated_<scope>_<value>`, so
 * last-write-wins per key acts as a union across devices. The scope is the run's start date for a
 * streak milestone, `life` for a lifetime milestone and the month id for a month goal.
 */
export const CELEBRATED_PREFIX = "habit_celebrated_";

/**
 * Device-only: this install's random key ID (2.2), the name habit_reminder_device and the
 * habit_device_<keyId> heartbeat use (D-59). WP-14 makes it with the heartbeat; until then no
 * install has one, and the reminder device is whichever device plans, as before. Outside the
 * device_engagement_ prefix, so clearing engagement data keeps the device's identity.
 */
export const DEVICE_KEY_ID_KEY = "device_install_key_id";

/**
 * Engagement 2.1 and D-27: `self` (default) or `child`, kept on this device only (owner decision
 * 2026-11-30). hafiz is derived from the plan, never stored. Outside the device_engagement_ prefix,
 * so "Clear my engagement data" keeps a parent's choice.
 */
export const PROFILE_KEY = "device_learner_profile";
/** The synced key earlier builds of this branch wrote. Sync ignores it; keepProfileOnDevice moves a local copy here once. */
export const LEGACY_PROFILE_KEY = "habit_profile";

/** Device-only preference for mascot speech. The Show Zayt setting separately controls artwork. */
export const ZAYT_TALKS_KEY = "device_engagement_zayt_talks";
export const ZAYT_SOUNDS_KEY = "device_zayt_sounds";
/**
 * Device-only: "New Zayt lines" (D-38), on unless "false". Outside the device_engagement_ prefix, so
 * clearing engagement data keeps the choice and never turns downloads back on.
 */
export const COPY_PACKS_KEY = "device_copy_packs";
/** Introduced with the Welcome profile choice. Older installations only have onboarding_completed. */
export const ENGAGEMENT_ONBOARDING_KEY = "habit_engagement_onboarded";

/** Device-only: the Arabic address form, `m` (default) or `f` (engagement 2.1). Never synced. */
export const ENGAGEMENT_ADDRESS_KEY = "device_engagement_address";

/** Device-only: "Someone I recite to" (6.9), the name the listener entry uses. Never synced. */
export const ENGAGEMENT_LISTENER_KEY = "device_engagement_listener";

/** 8.0: a user-typed name is shown cut to 20 characters; this is the most the field keeps. */
export const LISTENER_MAX_LENGTH = 40;

/**
 * Device-only: whether this install ran a client older than the D-02 rules before. Written once at
 * the first database start of this client: `pending` when the device already had wird days, `done`
 * otherwise. The same start writes the old-rule marker (markOldRulesRunsOnce) and turns it to `done`.
 */
export const HABIT_RULES_CLIENT_KEY = "device_habit_rules_client";

/** STR-13: a pause lasts at most 60 days. */
export const MAX_PAUSE_DAYS = 60;

const localDate = z.string().refine(isLocalDate);
const pauseSchema = z.object({ start: localDate, end: localDate }).refine((pause) => pause.start <= pause.end);
const goalSchema = z.object({ target: z.number().int().min(1).max(1000), start: localDate });
const lighterSchema = z.object({ minimum: wirdMinimumSchema, until: localDate, previous: wirdMinimumSchema });

export type HabitProfile = "self" | "child";
export type MonthCalendar = "hijri" | "gregorian";
/** LR-6: a lighter minimum until a date, with the minimum to go back to (lib/habit/minimum.ts). */
export type { LighterStart };

/** D-36: month goal percents the user can choose. */
export const MONTH_GOAL_OPTIONS = [60, 70, 80, 90, 100] as const;
export const DEFAULT_MONTH_GOAL = 80;
/** D-32: the Hijri adjustment's range. */
export const MAX_HIJRI_OFFSET = 2;
/**
 * P-13: the first Android version that honors rest days, sleep time, profile and month goal. Web
 * shows those settings only once an Android app of this version or later has run on the account.
 */
export const ENGAGEMENT_CLIENT_VERSION = "1.0.22";

export type HabitSettings = Readonly<{
  /** The minimum that keeps today: the saved one, or the lighter one in a lighter week (LR-6). */
  minimum: WirdMinimum;
  /** `hifz_minimum_wird` as saved. Settings shows and writes this one, never the lighter week's. */
  storedMinimum: WirdMinimum;
  /**
   * The retired "meanings count toward my wird" switch. It still weighs reviews dated before
   * STUDY_RULES_FROM; from then on study cards always count (SPEC 3.4).
   */
  studyCountsTowardMinimum: boolean;
  /** Retention's ayah cards count toward the minimum: the saved plan reviews by ayah. No plan means false. */
  retentionCounts: boolean;
  goal: StreakGoal | null;
  pause: HabitPause | null;
  /** 0 is Sunday. Null means the locale default (STR-28). */
  weekStart: number | null;
  showZayt: boolean;
  zaytTalks: boolean;
  zaytSounds: boolean;
  /** D-38: whether copy packs may be downloaded and used. */
  copyPacks: boolean;
  settingsLocked: boolean;
  hafiz: boolean;
  setupDate: LocalDate | null;
  showWeakSpots: boolean;
  /** D-02: the rules date and the latest day an older client counted (synced markers). */
  rules: HabitRules;
  /** Engagement 2.3: the stored sleep time as a minute of the day (01:30 is 90), or null when unset. */
  sleepTime: number | null;
  /** A hifz plan is saved (2.7 start against empty). */
  hasPlan: boolean;
  restWeekdays: RestWeekdays | null;
  profile: HabitProfile;
  hijriOffset: number;
  showStreak: boolean;
  /** Percent of the month's planned days, or null when the goal is off. */
  monthGoal: number | null;
  /** Null follows the UI language (effectiveMonthCalendar). */
  monthCalendar: MonthCalendar | null;
  elsewhere: LocalDate | null;
  earnBackDeclined: LocalDate | null;
  lighter: LighterStart | null;
  clientMin: string | null;
  reminderDevice: string | null;
  /** D-53: calm evenings are in force today, so no evening names a stake. */
  calmEvenings: boolean;
  /**
   * WP-23: the person's own calm evenings, Zayt talks and sounds choices. zaytTalks, zaytSounds and
   * calmEvenings above are these narrowed by today's study arms (9.4); Settings shows these.
   * Left out (fixtures), the fields above are the person's own.
   */
  ownChoices?: OwnChoices;
  /** WP-23: the study membership on this device, or null. */
  study?: StudyState | null;
}>;

/** The person's own choices, before any study arm (WP-23). */
export function ownChoicesOf(settings: Pick<HabitSettings, "calmEvenings" | "zaytTalks" | "zaytSounds" | "ownChoices">): OwnChoices {
  return settings.ownChoices ?? { calmEvenings: settings.calmEvenings, zaytTalks: settings.zaytTalks, zaytSounds: settings.zaytSounds };
}

/**
 * The switches today's study arm narrows (9.4, 9.6): on in the person's own choice (off for calm
 * evenings) but not in force today. Settings says so under each one, so a switch never shows a
 * choice that is not in force without a reason (GR1-01).
 */
export function studyNarrowedToday(
  settings: Pick<HabitSettings, "calmEvenings" | "zaytTalks" | "zaytSounds" | "ownChoices">,
): OwnChoices {
  const own = ownChoicesOf(settings);
  return {
    calmEvenings: !own.calmEvenings && settings.calmEvenings,
    zaytTalks: own.zaytTalks && !settings.zaytTalks,
    zaytSounds: own.zaytSounds && !settings.zaytSounds,
  };
}

/** Calm evenings in force on `date`: the person's choice or that date's study arm (9.4). */
export function calmEveningsOn(
  settings: Pick<HabitSettings, "calmEvenings" | "zaytTalks" | "zaytSounds" | "ownChoices" | "study">,
): (date: LocalDate) => boolean {
  const own = ownChoicesOf(settings);
  return (date) => choicesOn(own, settings.study ?? null, date).calmEvenings;
}

function parseJson<T>(value: string | undefined, schema: z.ZodType<T>): T | null {
  if (!value) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const SLEEP_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "HH:MM" as a minute of the day, or null for anything else. */
export function parseSleepTime(value: string | undefined): number | null {
  const match = value ? SLEEP_TIME.exec(value) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** The hifz plan's key, read with the habit settings because the plan's unit decides whether Retention counts. */
const PLAN_KEY = "hifz_plan";

function parseDate(value: string | undefined): LocalDate | null {
  return value !== undefined && isLocalDate(value) ? value : null;
}

/** An integer setting within a range, or the fallback for anything else. */
function parseIntIn(value: string | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !/^-?\d+$/.test(value)) return fallback;
  const number = Number(value);
  return number >= min && number <= max ? number : fallback;
}

function parseMonthGoal(value: string | undefined): number | null {
  if (value === "off") return null;
  const percent = Number(value);
  return value !== undefined && (MONTH_GOAL_OPTIONS as readonly number[]).includes(percent) ? percent : DEFAULT_MONTH_GOAL;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** Orders dotted versions such as "1.0.21" and "1.0.22"; null when either is not one. */
export function compareAppVersions(a: string, b: string): number | null {
  const left = VERSION.exec(a);
  const right = VERSION.exec(b);
  if (!left || !right) return null;
  for (let index = 1; index <= 3; index += 1) {
    const order = Number(left[index]) - Number(right[index]);
    if (order !== 0) return Math.sign(order);
  }
  return 0;
}

export function parseHabitSettings(
  values: ReadonlyMap<string, string>,
  setupDate: LocalDate | null = null,
  now: Date = new Date(),
): HabitSettings {
  const study = parseStudyState(values.get(STUDY_KEY));
  const ownChoices: OwnChoices = {
    calmEvenings: values.get(HABIT_SETTING_KEYS.calmEvenings) === "true",
    zaytTalks: values.get(ZAYT_TALKS_KEY) !== "false",
    zaytSounds: values.get(ZAYT_SOUNDS_KEY) !== "false",
  };
  const today = choicesOn(ownChoices, study, localDateOf(now));
  const weekStart = Number(values.get(HABIT_SETTING_KEYS.weekStart));
  const calendar = values.get(HABIT_SETTING_KEYS.monthCalendar);
  const clientMin = values.get(HABIT_SETTING_KEYS.clientMin);
  const reminderDevice = values.get(HABIT_SETTING_KEYS.reminderDevice);
  const storedMinimum = parseWirdMinimum(values.get(HABIT_SETTING_KEYS.minimum));
  const lighter = parseJson(values.get(HABIT_SETTING_KEYS.lighter), lighterSchema);
  return {
    minimum: minimumOn(storedMinimum, lighter, localDateOf(now)),
    storedMinimum,
    studyCountsTowardMinimum: values.get(HABIT_SETTING_KEYS.studyCountsTowardMinimum) === "true",
    retentionCounts: parseHifzPlan(values.get(PLAN_KEY))?.unit === "ayah",
    goal: parseJson(values.get(HABIT_SETTING_KEYS.goal), goalSchema),
    pause: parseJson(values.get(HABIT_SETTING_KEYS.pause), pauseSchema),
    weekStart: Number.isInteger(weekStart) && weekStart >= 0 && weekStart <= 6 && values.has(HABIT_SETTING_KEYS.weekStart)
      ? weekStart
      : null,
    setupDate,
    settingsLocked: values.get(SETTINGS_LOCK_KEY) === "true",
    hafiz: false,
    zaytSounds: today.zaytSounds,
    zaytTalks: today.zaytTalks,
    copyPacks: values.get(COPY_PACKS_KEY) !== "false",
    showZayt: values.get(HABIT_SETTING_KEYS.hideZayt) !== "true",
    showWeakSpots: values.get(HABIT_SETTING_KEYS.hideWeakSpots) !== "true",
    sleepTime: parseSleepTime(values.get(HABIT_SETTING_KEYS.sleepTime)),
    hasPlan: parseHifzPlan(values.get(PLAN_KEY)) !== null,
    restWeekdays: parseJson(values.get(HABIT_SETTING_KEYS.restWeekdays), restWeekdaysSchema),
    profile: values.get(PROFILE_KEY) === "child" ? "child" : "self",
    hijriOffset: parseIntIn(values.get(HABIT_SETTING_KEYS.hijriOffset), -MAX_HIJRI_OFFSET, MAX_HIJRI_OFFSET, 0),
    showStreak: values.get(HABIT_SETTING_KEYS.showStreak) !== "false",
    monthGoal: parseMonthGoal(values.get(HABIT_SETTING_KEYS.monthGoal)),
    monthCalendar: calendar === "hijri" || calendar === "gregorian" ? calendar : null,
    elsewhere: parseDate(values.get(HABIT_SETTING_KEYS.elsewhere)),
    earnBackDeclined: parseDate(values.get(HABIT_SETTING_KEYS.earnBackDeclined)),
    lighter,
    clientMin: clientMin !== undefined && VERSION.test(clientMin) ? clientMin : null,
    reminderDevice: reminderDevice && reminderDevice.length <= 64 ? reminderDevice : null,
    calmEvenings: today.calmEvenings,
    ownChoices,
    study,
    rules: {
      from: HABIT_RULES_FROM,
      oldRulesThrough: oldRulesThroughOf([...values].filter(([key]) => isOldRulesMarkerKey(key)).map(([, value]) => value)),
    },
  };
}

/** The minimum that keeps `date` (LR-6): the lighter one on a lighter week's dates, else the saved one. */
export function minimumFor(settings: Pick<HabitSettings, "storedMinimum" | "lighter">, date: LocalDate): WirdMinimum {
  return minimumOn(settings.storedMinimum, settings.lighter, date);
}

export async function readHabitSettings(db: DatabaseExecutor): Promise<HabitSettings> {
  const keys = [...Object.values(HABIT_SETTING_KEYS), PROFILE_KEY, ZAYT_TALKS_KEY, ZAYT_SOUNDS_KEY, COPY_PACKS_KEY, SETTINGS_LOCK_KEY, PLAN_KEY, ENGAGEMENT_ONBOARDING_KEY, STUDY_KEY];
  const rows = await db.getAllAsync<{ key: string; value: string; updated_at: string | null }>(
    `SELECT key, value, updated_at FROM user_settings
     WHERE (key IN (${keys.map(() => "?").join(", ")}) OR key LIKE ? ESCAPE '\\') AND deleted_at IS NULL`,
    [...keys, `${OLD_RULES_MARKER_PREFIX.replace(/_/g, "\\_")}%`],
  );
  // 2.4 setup: when this onboarding was completed. onboarding_completed is not read, because an account
  // restore rewrites it with the restore time; older installs fall back to the first habit day.
  const onboarded = rows.find(row => row.key === ENGAGEMENT_ONBOARDING_KEY && row.value === "true" && row.updated_at);
  const onboardedAt = onboarded ? new Date(onboarded.updated_at!) : null;
  const setup = onboardedAt && Number.isFinite(onboardedAt.getTime()) ? localDateOf(onboardedAt) : null;
  const values = new Map(rows.map(row => [row.key, row.value]));
  const settings = parseHabitSettings(values, setup);
  if (parseHifzPlan(values.get(PLAN_KEY))?.method === "review_only") {
    return { ...settings, hafiz: await isFullHafiz(db).catch((error: unknown) => {
      console.warn("[Habit] Could not read memorized coverage:", error);
      return false;
    }) };
  }
  return settings;
}

/**
 * What the snapshot, settle pass and projection read from the settings besides the days: the pause,
 * the run rules, rest days, a declined earn-back window and whether a plan is saved. One place, so
 * Home, the widget and reminders settle the same days the same way.
 */
export function habitDayRulesOf(settings: HabitSettings): Readonly<{
  pause: HabitPause | null;
  rules: HabitRules;
  rest: RestWeekdays | null;
  earnBackDeclined: LocalDate | null;
  hasPlan: boolean;
}> {
  return {
    pause: settings.pause,
    rules: settings.rules,
    rest: settings.restWeekdays,
    earnBackDeclined: settings.earnBackDeclined,
    hasPlan: settings.hasPlan,
  };
}

/** The tally's flags from the habit settings, so every caller weighs reviews the same way. */
export function tallyOptionsOf(settings: Pick<HabitSettings, "studyCountsTowardMinimum" | "retentionCounts">): TallyOptions {
  return { studyCounts: settings.studyCountsTowardMinimum, retentionCounts: settings.retentionCounts };
}

/**
 * D-36: the month ring's calendar. Hijri by default in Arabic and Gregorian in English; Gregorian
 * whenever the device has no Hijri calendar (`hijriAvailable` false).
 */
/**
 * D-59: whether this install plans the wird reminders. With no reminder device set, every install
 * does (the heartbeat default of 2.9.3 arrives with WP-14). With one set, only the install whose key
 * ID it names; "browser" names web push, so no native install plans them then.
 */
export function isReminderDevice(settings: Pick<HabitSettings, "reminderDevice">, ownKeyId: string | null): boolean {
  if (settings.reminderDevice === null) return true;
  return ownKeyId !== null && settings.reminderDevice === ownKeyId;
}

/**
 * GR2-01: the language's calendar becomes the stored one at the first month ring or recap read,
 * so switching the language later never moves the ring or the recap to another calendar. A stored
 * choice is never changed. The settled value carries SETTLED_DEFAULT_AT, so any real choice wins
 * under keep-newer sync, even one made earlier on a device this one has not pulled from yet; two
 * settled defaults tie and either is a default. Releases before this branch do not read the key.
 */
export async function settleMonthCalendar(
  db: DatabaseExecutor,
  settings: Pick<HabitSettings, "monthCalendar">,
  language: "en" | "ar",
): Promise<MonthCalendar> {
  if (settings.monthCalendar !== null) return settings.monthCalendar;
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [HABIT_SETTING_KEYS.monthCalendar],
  );
  if (row?.value === "hijri" || row?.value === "gregorian") return row.value;
  const calendar: MonthCalendar = language === "ar" ? "hijri" : "gregorian";
  await putUserSetting(db, HABIT_SETTING_KEYS.monthCalendar, calendar, SETTLED_DEFAULT_AT);
  return calendar;
}

export function effectiveMonthCalendar(
  settings: Pick<HabitSettings, "monthCalendar">,
  language: "en" | "ar",
  hijriAvailable: boolean,
): MonthCalendar {
  if (!hijriAvailable) return "gregorian";
  return settings.monthCalendar ?? (language === "ar" ? "hijri" : "gregorian");
}

/**
 * P-13: whether an Android app that honors rest days, sleep time, profile and month goal has run on
 * the account. Web hides those settings until it has, because older APKs ignore them.
 */
export function accountHonorsEngagementSettings(settings: Pick<HabitSettings, "clientMin">): boolean {
  if (settings.clientMin === null) return false;
  return (compareAppVersions(settings.clientMin, ENGAGEMENT_CLIENT_VERSION) ?? -1) >= 0;
}

/**
 * P-13: an Android app records its version in habit_client_min at start when it is newer than the
 * stored one, so the key holds the newest Android version on the account. Devices that write
 * concurrently each rewrite on their next start while the stored value is older than their own.
 */
export async function noteAndroidClientVersion(db: DatabaseExecutor, version: string | null): Promise<void> {
  if (version === null || !VERSION.test(version)) return;
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [HABIT_SETTING_KEYS.clientMin],
  );
  if (row && (compareAppVersions(row.value, version) ?? -1) >= 0) return;
  await putUserSetting(db, HABIT_SETTING_KEYS.clientMin, version);
}

/**
 * D-27, owner decision 2026-11-30: the child choice never reaches the server. Earlier builds of this
 * branch saved it as the synced habit_profile, which sync now neither uploads, pulls nor restores
 * (isRetiredSyncedSetting). Before any sync, a local value left by such a build moves to PROFILE_KEY
 * (a choice already made there wins), its queued uploads are dropped, and an empty tombstone removes
 * the server copy. Only a row written before this build can be here, so the move happens once.
 */
export async function keepProfileOnDevice(db: DatabaseExecutor): Promise<void> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [LEGACY_PROFILE_KEY],
  );
  const queued = await db.getFirstAsync<{ n: number }>(
    "SELECT count(*) AS n FROM sync_queue WHERE table_name = 'user_settings' AND row_id = ? AND operation <> 'DELETE'",
    [LEGACY_PROFILE_KEY],
  );
  if (!row && !queued?.n) return;
  const now = new Date().toISOString();
  if (row?.value === "child" || row?.value === "self") {
    await db.runAsync(
      "INSERT OR IGNORE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
      [PROFILE_KEY, row.value, now],
    );
  }
  await db.runAsync("DELETE FROM sync_queue WHERE table_name = 'user_settings' AND row_id = ?", [LEGACY_PROFILE_KEY]);
  await db.runAsync("DELETE FROM user_settings WHERE key = ?", [LEGACY_PROFILE_KEY]);
  await enqueueSync(
    db,
    "user_settings",
    "DELETE",
    LEGACY_PROFILE_KEY,
    { key: LEGACY_PROFILE_KEY, value: "", updated_at: now, deleted_at: now },
    now,
  );
}

/** 6.5: the key that records one celebration. */
export function celebratedKey(scope: LocalDate | "life" | string, value: number | string): string {
  return `${CELEBRATED_PREFIX}${scope}_${value}`;
}

/** 6.5: every celebration recorded on the account. */
export async function readCelebrated(db: DatabaseExecutor): Promise<ReadonlySet<string>> {
  const rows = await db.getAllAsync<{ key: string }>(
    "SELECT key FROM user_settings WHERE key LIKE ? ESCAPE '\\' AND deleted_at IS NULL",
    [`${CELEBRATED_PREFIX.replace(/_/g, "\\_")}%`],
  );
  return new Set(rows.map((row) => row.key));
}

/** 6.5: records a celebration once. Returns false when it was already recorded, here or on another device. */
export async function markCelebrated(db: DatabaseExecutor, key: string, now = new Date()): Promise<boolean> {
  if (!key.startsWith(CELEBRATED_PREFIX)) throw new RangeError("Not a celebration key");
  const seen = await db.getFirstAsync<{ found: number }>(
    "SELECT 1 AS found FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  if (seen) return false;
  await putUserSetting(db, key, now.toISOString());
  return true;
}

/** STR-28: Saturday in Arabic, Monday elsewhere, unless the user chose a day. */
export function effectiveWeekStart(settings: Pick<HabitSettings, "weekStart">, language: "en" | "ar"): number {
  if (settings.weekStart !== null) return settings.weekStart;
  return language === "ar" ? 6 : 1;
}

/**
 * Records once per install whether an older client kept wird days here first (HABIT_RULES_CLIENT_KEY).
 * Runs at database start, before any sync can pull another device's days into a new install.
 */
export async function noteHabitRulesClientOnce(db: DatabaseExecutor, now = new Date()): Promise<void> {
  const seen = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    HABIT_RULES_CLIENT_KEY,
  ]);
  if (seen) return;
  const history = await db.getFirstAsync<{ found: number }>(
    "SELECT 1 AS found FROM habit_days WHERE status IS NOT NULL LIMIT 1",
  );
  await db.runAsync(
    "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
    [HABIT_RULES_CLIENT_KEY, history ? "pending" : "done", now.toISOString()],
  );
}

/**
 * D-02, P-13: on the first start of this client on a device that ran an older client
 * (HABIT_RULES_CLIENT_KEY `pending`), writes this device's old-rule marker from its local days and
 * turns the key to `done`. It runs in the database start transaction, after reconcile and before
 * any screen, widget, reminder or sync reads the streak, so no reader counts the device's earlier
 * runs by the new rule.
 */
export async function markOldRulesRunsOnce(db: DatabaseExecutor, now = new Date()): Promise<void> {
  const seen = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    HABIT_RULES_CLIENT_KEY,
  ]);
  if (seen?.value !== "pending") return;
  const [settings, latest] = await Promise.all([
    readHabitSettings(db),
    db.getFirstAsync<{ latest: string | null }>(
      "SELECT MAX(local_date) AS latest FROM habit_days WHERE status IS NOT NULL AND local_date <= ?",
      [localDateOf(now)],
    ),
  ]);
  const through = planOldRulesThrough({
    dates: latest?.latest ? [latest.latest] : [],
    today: localDateOf(now),
    rules: settings.rules,
  });
  if (through) await putUserSetting(db, oldRulesMarkerKey(through), through);
  await putUserSetting(db, HABIT_RULES_CLIENT_KEY, "done");
}
