import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { isLocalDate, localDateOf } from "@/lib/habit/dates";
import { parseWirdMinimum, type TallyOptions, type WirdMinimum } from "@/lib/habit/minimum";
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
import { putUserSetting } from "@/lib/database/user-settings";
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
} as const;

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

export type HabitSettings = Readonly<{
  minimum: WirdMinimum;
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
  showWeakSpots: boolean;
  /** D-02: the rules date and the latest day an older client counted (synced markers). */
  rules: HabitRules;
  /** Engagement 2.3: the stored sleep time as a minute of the day (01:30 is 90), or null when unset. */
  sleepTime: number | null;
}>;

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

export function parseHabitSettings(values: ReadonlyMap<string, string>): HabitSettings {
  const weekStart = Number(values.get(HABIT_SETTING_KEYS.weekStart));
  return {
    minimum: parseWirdMinimum(values.get(HABIT_SETTING_KEYS.minimum)),
    studyCountsTowardMinimum: values.get(HABIT_SETTING_KEYS.studyCountsTowardMinimum) === "true",
    retentionCounts: parseHifzPlan(values.get(PLAN_KEY))?.unit === "ayah",
    goal: parseJson(values.get(HABIT_SETTING_KEYS.goal), goalSchema),
    pause: parseJson(values.get(HABIT_SETTING_KEYS.pause), pauseSchema),
    weekStart: Number.isInteger(weekStart) && weekStart >= 0 && weekStart <= 6 && values.has(HABIT_SETTING_KEYS.weekStart)
      ? weekStart
      : null,
    showZayt: values.get(HABIT_SETTING_KEYS.hideZayt) !== "true",
    showWeakSpots: values.get(HABIT_SETTING_KEYS.hideWeakSpots) !== "true",
    sleepTime: parseSleepTime(values.get(HABIT_SETTING_KEYS.sleepTime)),
    rules: {
      from: HABIT_RULES_FROM,
      oldRulesThrough: oldRulesThroughOf([...values].filter(([key]) => isOldRulesMarkerKey(key)).map(([, value]) => value)),
    },
  };
}

export async function readHabitSettings(db: DatabaseExecutor): Promise<HabitSettings> {
  const keys = [...Object.values(HABIT_SETTING_KEYS), PLAN_KEY];
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings
     WHERE (key IN (${keys.map(() => "?").join(", ")}) OR key LIKE ? ESCAPE '\\') AND deleted_at IS NULL`,
    [...keys, `${OLD_RULES_MARKER_PREFIX.replace(/_/g, "\\_")}%`],
  );
  return parseHabitSettings(new Map(rows.map((row) => [row.key, row.value])));
}

/** The tally's flags from the habit settings, so every caller weighs reviews the same way. */
export function tallyOptionsOf(settings: Pick<HabitSettings, "studyCountsTowardMinimum" | "retentionCounts">): TallyOptions {
  return { studyCounts: settings.studyCountsTowardMinimum, retentionCounts: settings.retentionCounts };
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
