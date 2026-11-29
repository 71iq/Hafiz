import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { DEVICE_KEY_ID_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";

/**
 * Engagement 2.2, 2.9.3, D-59: one synced heartbeat per install, `habit_device_<keyId>`, holding the
 * last local date the app was open on that install, its app version and platform. `keyId` is a
 * random ID made on the install (device_install_key_id), not the install salt, with no link to the
 * hardware. Older clients write none and ignore these keys (10.2).
 */
export const DEVICE_HEARTBEAT_PREFIX = "habit_device_";
/** 2.9.3: another install active within the last 7 days makes this a multi-device account. */
export const MULTI_DEVICE_DAYS = 7;
/** 2.9.3: heartbeats older than 30 days are deleted by the device that finds them. */
export const HEARTBEAT_PRUNE_DAYS = 30;
/** D-59: the reminder device setting's value for the browser (web push, release D). */
export const BROWSER_REMINDER_DEVICE = "browser";

export type DevicePlatform = "android" | "ios" | "web";

export type Heartbeat = Readonly<{
  keyId: string;
  date: LocalDate;
  version: string | null;
  platform: DevicePlatform;
}>;

const KEY_ID = /^[0-9a-z-]{8,40}$/;
const PLATFORMS: readonly string[] = ["android", "ios", "web"] satisfies readonly DevicePlatform[];

export function heartbeatKey(keyId: string): string {
  return `${DEVICE_HEARTBEAT_PREFIX}${keyId}`;
}

/** One stored heartbeat, or null for a key or value this client does not understand. */
export function parseHeartbeat(key: string, value: string): Heartbeat | null {
  if (!key.startsWith(DEVICE_HEARTBEAT_PREFIX)) return null;
  const keyId = key.slice(DEVICE_HEARTBEAT_PREFIX.length);
  if (!KEY_ID.test(keyId)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const fields = parsed as Record<string, unknown>;
  if (!isLocalDate(fields.date) || typeof fields.platform !== "string" || !PLATFORMS.includes(fields.platform)) return null;
  const version = typeof fields.version === "string" && fields.version.length <= 32 ? fields.version : null;
  return { keyId, date: fields.date, version, platform: fields.platform as DevicePlatform };
}

export function heartbeatValue(beat: Omit<Heartbeat, "keyId">): string {
  return JSON.stringify({ date: beat.date, version: beat.version, platform: beat.platform });
}

/** Every readable heartbeat on the account, as this device last synced them. */
export async function readHeartbeats(db: DatabaseExecutor): Promise<Heartbeat[]> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM user_settings WHERE key LIKE ? AND deleted_at IS NULL",
    [`${DEVICE_HEARTBEAT_PREFIX}%`],
  );
  return rows.flatMap((row) => {
    const beat = parseHeartbeat(row.key, row.value);
    return beat ? [beat] : [];
  });
}

/** Within the last `days` local dates, today included. */
function within(date: LocalDate, today: LocalDate, days: number): boolean {
  return date > addDays(today, -days) && date <= addDays(today, 1);
}

/** 2.9.3 multiDevice: another install's heartbeat is dated within the last 7 days. */
export function isMultiDevice(beats: readonly Heartbeat[], ownKeyId: string | null, today: LocalDate): boolean {
  return beats.some((beat) => beat.keyId !== ownKeyId && within(beat.date, today, MULTI_DEVICE_DAYS));
}

const isNative = (beat: Heartbeat) => beat.platform === "android" || beat.platform === "ios";

/**
 * D-59: the most recently active phone or tablet install, the default reminder device. A tie on the
 * date goes to the larger key ID, so every device picks the same one and no two plan together.
 */
export function defaultReminderDevice(beats: readonly Heartbeat[]): string | null {
  let best: Heartbeat | null = null;
  for (const beat of beats) {
    if (!isNative(beat)) continue;
    if (best === null || beat.date > best.date || (beat.date === best.date && beat.keyId > best.keyId)) best = beat;
  }
  return best?.keyId ?? null;
}

export type ReminderDeviceInput = Readonly<{
  /** habit_reminder_device, or null when unset. */
  setting: string | null;
  beats: readonly Heartbeat[];
  ownKeyId: string | null;
  today: LocalDate;
}>;

/**
 * 2.4 reminderDevice: this install plans the wird reminders when habit_reminder_device names it, or
 * when nothing usable is named and it is the most recently active phone or tablet. A named install
 * with no heartbeat in 30 days is gone (reinstalled, pruned), so the default applies again and the
 * account never goes without reminders. With no heartbeat at all, every install plans, as before.
 */
export function isReminderDeviceOf({ setting, beats, ownKeyId, today }: ReminderDeviceInput): boolean {
  if (setting === BROWSER_REMINDER_DEVICE) return false;
  if (setting !== null && beats.some((beat) => beat.keyId === setting && within(beat.date, today, HEARTBEAT_PRUNE_DAYS))) {
    return ownKeyId !== null && setting === ownKeyId;
  }
  const fallback = defaultReminderDevice(beats.filter((beat) => within(beat.date, today, HEARTBEAT_PRUNE_DAYS)));
  if (fallback === null) return true;
  return ownKeyId !== null && fallback === ownKeyId;
}

/** The other installs that could take the reminders, most recent first, for the Settings switch. */
export function otherReminderDevices(beats: readonly Heartbeat[], ownKeyId: string | null, today: LocalDate): Heartbeat[] {
  return beats
    .filter((beat) => beat.keyId !== ownKeyId && isNative(beat) && within(beat.date, today, HEARTBEAT_PRUNE_DAYS))
    .sort((a, b) => (a.date === b.date ? (a.keyId < b.keyId ? 1 : -1) : a.date < b.date ? 1 : -1));
}

function newKeyId(): string {
  const maybeCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (maybeCrypto && typeof maybeCrypto.randomUUID === "function") return maybeCrypto.randomUUID().toLowerCase();
  const random = () => Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${random()}${random()}`;
}

/** This install's key ID, or null before the first heartbeat made it. Reads only. */
export async function readDeviceKeyId(db: DatabaseExecutor): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [DEVICE_KEY_ID_KEY],
  );
  return row?.value && KEY_ID.test(row.value) ? row.value : null;
}

/** This install's key ID, made once. Device-only: `device_` keys never sync. */
export async function ensureDeviceKeyId(db: DatabaseExecutor): Promise<string> {
  const existing = await readDeviceKeyId(db);
  if (existing) return existing;
  const keyId = newKeyId();
  await putUserSetting(db, DEVICE_KEY_ID_KEY, keyId);
  return keyId;
}

export type HeartbeatNote = Readonly<{ today: LocalDate; version: string | null; platform: DevicePlatform }>;

/**
 * Called when the app is open (start and each return to the foreground), never from background
 * work, so the date means the person used this install. Writes the heartbeat only when the date or
 * version changed, so it syncs at most about once a day, and deletes heartbeats older than 30 days.
 * Returns this install's key ID.
 */
export async function noteDeviceActive(db: DatabaseExecutor, note: HeartbeatNote): Promise<string> {
  const keyId = await ensureDeviceKeyId(db);
  const beats = await readHeartbeats(db);
  const own = beats.find((beat) => beat.keyId === keyId);
  if (!own || own.date !== note.today || own.version !== note.version || own.platform !== note.platform) {
    await putUserSetting(db, heartbeatKey(keyId), heartbeatValue({ date: note.today, version: note.version, platform: note.platform }));
  }
  for (const beat of beats) {
    if (beat.keyId !== keyId && beat.date <= addDays(note.today, -HEARTBEAT_PRUNE_DAYS)) {
      await removeUserSetting(db, heartbeatKey(beat.keyId));
    }
  }
  return keyId;
}

/**
 * Settings > Reminders "Remind me on this device" (D-59). On names this install. Off hands the
 * reminders to the most recently active other phone or tablet; with none, there is nothing to hand
 * them to and the switch stays on (the row is shown only with another device).
 */
export async function setRemindOnThisDevice(db: DatabaseExecutor, on: boolean, today: LocalDate): Promise<void> {
  const keyId = await ensureDeviceKeyId(db);
  if (on) {
    await putUserSetting(db, HABIT_SETTING_KEYS.reminderDevice, keyId);
    return;
  }
  const other = otherReminderDevices(await readHeartbeats(db), keyId, today)[0];
  if (other) await putUserSetting(db, HABIT_SETTING_KEYS.reminderDevice, other.keyId);
}
