import { z } from "zod";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting, removeUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { isLocalDate } from "@/lib/habit/dates";
import { HIFZ_PLAN_KEY, parseHifzPlan, readHifzPlan, writeHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { PRAYERS } from "@/lib/prayer/times";
import {
  DEFAULT_REMINDER_PREFS,
  MAX_PRAYER_OFFSET_MINUTES,
  RAMADAN_ANCHORS,
  TOGGLEABLE_NOTIFICATION_TYPES,
  type RamadanAnchor,
  type ReminderAnchor,
  type ReminderPrefs,
  type ToggleableNotificationType,
} from "@/lib/notifications/types";

/**
 * Synced preferences live under `notif_pref_` (spec 7.6), which is on the sync allowlist.
 * Everything else here is device-local: permission prompts, back-off and pending follow-ups.
 */
const PREF_PREFIX = "notif_pref_";
export const MAIN_ANCHOR_KEY = "notif_pref_anchor";
const PREF_KEYS = {
  enabled: "notif_pref_enabled",
  anchor: MAIN_ANCHOR_KEY,
  ramadanAnchor: "notif_pref_ramadan_anchor",
  badge: "notif_pref_badge",
  backup: "notif_pref_backup",
} as const;

/**
 * REMIND-07: the second sitting for review, an anchor as JSON or "off". It is its own key rather than
 * part of `hifz_plan`, because released apps drop plan fields they do not know when they save a plan.
 */
export const REVIEW_ANCHOR_KEY = "notif_pref_review_anchor";

/** Only types with their own switch have a key, so `notif_pref_review_reminder` is never read or written. */
export function typePrefKey(type: ToggleableNotificationType): string {
  return `${PREF_PREFIX}${type}`;
}

/** Device-local keys. None starts with `notif_pref_`, so none is uploaded. */
export const LOCAL_KEYS = {
  optInPrompts: "notif_optin_prompts",
  backoff: "notif_backoff",
  remindLater: "notif_remind_later",
  // notif_group_pending held Halaqa encouragement batches. Halaqa is gone from the app and the server, so
  // nothing reads or writes it, and rows already stored are left as they are (lib/database/sync.ts).
  ramadanOffer: "notif_ramadan_offer",
  bannerDismissed: "notif_banner_dismissed",
  // LS-1 (2.6): the first date a start reminder was planned for someone who has not recited yet.
  startSince: "notif_start_since",
  // 3.18: "Hide reminder text on the lock screen", `true` when on. Each phone has its own lock screen.
  lockText: "notif_lock_text",
  // WP-29 (3.15): this browser's web push subscription for one account. Device-only: a browser's
  // subscription means nothing on another device.
  webPush: "notif_web_push",
} as const;

const anchorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("prayer"),
    prayer: z.enum(PRAYERS),
    offsetMinutes: z.number().int().min(0).max(MAX_PRAYER_OFFSET_MINUTES),
  }),
  z.object({ kind: z.literal("clock"), minutes: z.number().int().min(0).max(24 * 60 - 1) }),
]);

type LocalSettingSchema<T> = Readonly<{ safeParse(input: unknown): z.ZodSafeParseResult<T> }>;

function parseJson<T>(value: string | undefined | null, schema: LocalSettingSchema<T>): T | null {
  if (!value) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function onOff(value: string | undefined, fallback: boolean): boolean {
  if (value === "on") return true;
  if (value === "off") return false;
  return fallback;
}

/** A saved anchor, or null for "off", a missing value or one that does not parse. */
export function parseSavedAnchor(value: string | undefined | null): ReminderAnchor | null {
  return value === "off" ? null : parseJson(value, anchorSchema);
}

/** The stored form of the second sitting, for a caller that writes it inside its own transaction. */
export function reviewAnchorValue(anchor: ReminderAnchor | null): string {
  return anchor ? JSON.stringify(anchorSchema.parse(anchor)) : "off";
}

export function parseReminderPrefs(values: ReadonlyMap<string, string>): ReminderPrefs {
  const types = Object.fromEntries(
    TOGGLEABLE_NOTIFICATION_TYPES.map((type) => [type, onOff(values.get(typePrefKey(type)), DEFAULT_REMINDER_PREFS.types[type])]),
  ) as Record<ToggleableNotificationType, boolean>;
  const ramadan = values.get(PREF_KEYS.ramadanAnchor);
  const backup = values.get(PREF_KEYS.backup);
  return {
    enabled: onOff(values.get(PREF_KEYS.enabled), DEFAULT_REMINDER_PREFS.enabled),
    types,
    anchor: parseJson(values.get(PREF_KEYS.anchor), anchorSchema) ?? DEFAULT_REMINDER_PREFS.anchor,
    backup: backup === "off" ? "off" : backup && /^\d{1,4}$/.test(backup) && Number(backup) < 1440 ? Number(backup) : null,
    reviewAnchor: parseSavedAnchor(values.get(REVIEW_ANCHOR_KEY)),
    ramadanAnchor: (RAMADAN_ANCHORS as readonly string[]).includes(ramadan ?? "") ? (ramadan as RamadanAnchor) : null,
    badge: onOff(values.get(PREF_KEYS.badge), DEFAULT_REMINDER_PREFS.badge),
  };
}

async function readSettings(db: DatabaseExecutor, where: string, params: string[]): Promise<Map<string, string>> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings WHERE ${where} AND deleted_at IS NULL`,
    params,
  );
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** The hifz plan's "when" (3.3) is the reminder time, so the two can never disagree. */
export function anchorFromPlan(anchor: HifzPlan["anchor"]): ReminderAnchor {
  return anchor.kind === "prayer"
    ? { kind: "prayer", prayer: anchor.prayer, offsetMinutes: Math.min(anchor.offsetMin, MAX_PRAYER_OFFSET_MINUTES) }
    : { kind: "clock", minutes: anchor.minutes };
}

function anchorToPlan(anchor: ReminderAnchor): HifzPlan["anchor"] {
  return anchor.kind === "prayer"
    ? { kind: "prayer", prayer: anchor.prayer, offsetMin: anchor.offsetMinutes }
    : { kind: "clock", minutes: anchor.minutes };
}

export async function readReminderPrefs(db: DatabaseExecutor): Promise<ReminderPrefs> {
  const values = await readSettings(db, "(key LIKE ? OR key = ?)", [`${PREF_PREFIX}%`, HIFZ_PLAN_KEY]);
  const prefs = parseReminderPrefs(values);
  const plan = parseHifzPlan(values.get(HIFZ_PLAN_KEY));
  // Without a hifz plan (the ayah review without setup), the reminder keeps its own anchor.
  return plan ? { ...prefs, anchor: anchorFromPlan(plan.anchor) } : prefs;
}

/** The saved second sitting alone, for screens that edit it without the other preferences. */
export async function readReviewAnchor(db: DatabaseExecutor): Promise<ReminderAnchor | null> {
  const values = await readSettings(db, "key = ?", [REVIEW_ANCHOR_KEY]);
  return parseSavedAnchor(values.get(REVIEW_ANCHOR_KEY));
}

/** Each change writes one key, so turning one type off never touches the others (NOT-11). */
export type ReminderPrefChange =
  | { kind: "backup"; value: number | "off" }
  | { kind: "enabled"; value: boolean }
  | { kind: "type"; type: ToggleableNotificationType; value: boolean }
  | { kind: "anchor"; value: ReminderAnchor }
  | { kind: "reviewAnchor"; value: ReminderAnchor | null }
  | { kind: "ramadanAnchor"; value: RamadanAnchor | null }
  | { kind: "badge"; value: boolean };

export async function writeReminderPref(db: AppDatabase, change: ReminderPrefChange): Promise<void> {
  switch (change.kind) {
    case "enabled":
      return writeUserSetting(db, PREF_KEYS.enabled, change.value ? "on" : "off");
    case "type":
      return writeUserSetting(db, typePrefKey(change.type), change.value ? "on" : "off");
    case "anchor": {
      const anchor = anchorSchema.parse(change.value);
      const plan = await readHifzPlan(db);
      if (plan) return writeHifzPlan(db, { ...plan, anchor: anchorToPlan(anchor) });
      return writeUserSetting(db, PREF_KEYS.anchor, JSON.stringify(anchor));
    }
    case "backup": {
      const value = change.value === "off" ? "off" : String(z.number().int().min(0).max(1439).parse(change.value));
      return writeUserSetting(db, PREF_KEYS.backup, value);
    }
    case "reviewAnchor":
      return writeUserSetting(db, REVIEW_ANCHOR_KEY, reviewAnchorValue(change.value));
    case "ramadanAnchor":
      return writeUserSetting(db, PREF_KEYS.ramadanAnchor, change.value ?? "off");
    case "badge":
      return writeUserSetting(db, PREF_KEYS.badge, change.value ? "on" : "off");
  }
}

export async function readLocalSetting<T>(
  db: DatabaseExecutor,
  key: string,
  schema: LocalSettingSchema<T>,
): Promise<T | null> {
  const values = await readSettings(db, "key = ?", [key]);
  return parseJson(values.get(key), schema);
}

export async function writeLocalSetting(db: DatabaseExecutor, key: string, value: unknown | null): Promise<void> {
  if (value === null) await removeUserSetting(db, key);
  else await putUserSetting(db, key, JSON.stringify(value));
}

/** The UI language stored by the settings provider. */
export async function readUiLanguage(db: DatabaseExecutor): Promise<"en" | "ar"> {
  const values = await readSettings(db, "key = ?", ["ui_language"]);
  return values.get("ui_language") === "ar" ? "ar" : "en";
}

/** LS-1's day 1 on this device; `plan` is set once the date counts from a saved plan (2.6). */
export const startSinceSchema = z.object({ since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), plan: z.literal(true).optional() });
export type StartSince = z.infer<typeof startSinceSchema>;

export const optInPromptsSchema = z.object({
  count: z.number().int().min(0),
  last_shown_at: z.string().nullable(),
  first_declined_in_app: z.literal(true).optional(),
});
export type OptInPrompts = z.infer<typeof optInPromptsSchema>;

export const backoffSchema = z.object({
  /**
   * Reminders ignored since `since`, kept as a running total: log rows older than 90 days are pruned,
   * but the reminders they record stay ignored until the next session.
   */
  consecutive_ignored: z.number().int().min(0),
  level: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  /** The latest session when the count was taken, null before any session. A new one resets it. */
  since: z.string().nullable().optional(),
  /** The last log row already counted, so a run adds only rows after it (lib/notifications/log.ts). */
  cursor: z.object({ at: z.string(), id: z.string() }).nullable().optional(),
  /** 3.10: the level a quiet notice already announced since `since`, so each is announced once. */
  announced: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
});
export type BackoffState = z.infer<typeof backoffSchema>;

const localDate = z.string().refine(isLocalDate);

/** A "Remind me in 1 hour" follow-up waiting to fire (NOT-05b). */
export const remindLaterSchema = z.object({
  at: z.string(),
  local_date: localDate,
  /** The streak state when it was scheduled. A different state skips the follow-up. */
  fingerprint: z.string(),
  /** 2.8.1: the prayer the Later point follows, so its line can say "After {{prayer}}". */
  prayer: z.enum(PRAYERS).optional(),
});
export type RemindLaterPending = z.infer<typeof remindLaterSchema>;

export const ramadanOfferSchema = z.object({ hijri_year: z.number().int() });

export const bannerDismissedSchema = z.object({ local_date: localDate, kind: z.string() });
