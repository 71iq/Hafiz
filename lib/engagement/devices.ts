import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { DEVICE_KEY_ID_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";

/**
 * Engagement 2.2, 2.9.3, D-59: one synced heartbeat per install, `habit_device_<keyId>`, holding the
 * last local date the app was open on that install, the moment it was last noted, its app version
 * and platform. `keyId` is a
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
/**
 * WP-29: "browser" holds while a web install's heartbeat is this recent. A browser uploads 14 days of
 * reminders (the plan horizon) each time Hafiz is open there, so once no browser has opened Hafiz for
 * that long its plan has run out and the phones take the reminders back.
 */
export const BROWSER_REMINDER_DAYS = 14;

export type DevicePlatform = "android" | "ios" | "web";

/**
 * A heartbeat is rewritten when this many hours have passed since `at`, so a same-day tie goes to
 * the install used later in the day while each install syncs it a few times a day at most.
 */
export const HEARTBEAT_REFRESH_HOURS = 4;

export type Heartbeat = Readonly<{
  keyId: string;
  date: LocalDate;
  /** The ISO instant it was last noted; null in heartbeats written before it existed. */
  at: string | null;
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
  const at = typeof fields.at === "string" && Number.isFinite(Date.parse(fields.at)) ? new Date(fields.at).toISOString() : null;
  return { keyId, date: fields.date, at, version, platform: fields.platform as DevicePlatform };
}

export function heartbeatValue(beat: Omit<Heartbeat, "keyId">): string {
  return JSON.stringify({ date: beat.date, at: beat.at, version: beat.version, platform: beat.platform });
}

/** Later activity first: the date, then the moment (a missing one counts as earlier), then the key ID. */
function moreRecent(a: Heartbeat, b: Heartbeat): boolean {
  if (a.date !== b.date) return a.date > b.date;
  const aAt = a.at === null ? -Infinity : Date.parse(a.at);
  const bAt = b.at === null ? -Infinity : Date.parse(b.at);
  if (aAt !== bAt) return aAt > bAt;
  return a.keyId > b.keyId;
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
 * date goes to the later moment, then to the larger key ID, so every device picks the same one and
 * no two plan together.
 */
export function defaultReminderDevice(beats: readonly Heartbeat[]): string | null {
  let best: Heartbeat | null = null;
  for (const beat of beats) {
    if (!isNative(beat)) continue;
    if (best === null || moreRecent(beat, best)) best = beat;
  }
  return best?.keyId ?? null;
}

export type ReminderDeviceInput = Readonly<{
  /** habit_reminder_device, or null when unset. */
  setting: string | null;
  beats: readonly Heartbeat[];
  ownKeyId: string | null;
  today: LocalDate;
  /** This install is a browser (web). WP-29: with "browser" named, every browser is the reminder device. */
  browser?: boolean;
}>;

/**
 * Whether the install habit_reminder_device names still counts. One with no heartbeat in 30 days is
 * gone (pruned). One unseen for 7 days while another phone or tablet was opened since is taken for
 * gone too: a reinstall or a new phone makes a new key ID, and the restored setting would otherwise
 * keep every install from planning for weeks. A phone the person still uses opens on its reminders
 * well within 7 days, and its next heartbeat does not take the name back; only the switch does.
 */
function namedDeviceLive(named: Heartbeat | undefined, beats: readonly Heartbeat[], today: LocalDate): boolean {
  if (!named || !within(named.date, today, HEARTBEAT_PRUNE_DAYS)) return false;
  if (within(named.date, today, MULTI_DEVICE_DAYS)) return true;
  return !beats.some((beat) => beat.keyId !== named.keyId && isNative(beat) && beat.date > named.date);
}

/**
 * 2.4 reminderDevice: this install plans the wird reminders when habit_reminder_device names it, or
 * when nothing usable is named and it is the most recently active phone or tablet. A named install
 * that is gone (see namedDeviceLive) leaves the default in charge, so the account does not go
 * without reminders for long. With no heartbeat at all, every install plans, as before.
 */
export function isReminderDeviceOf({ setting, beats, ownKeyId, today, browser = false }: ReminderDeviceInput): boolean {
  if (setting === BROWSER_REMINDER_DEVICE && browserLive(beats, today)) return browser;
  if (setting !== null && namedDeviceLive(beats.find((beat) => beat.keyId === setting), beats, today)) {
    return ownKeyId !== null && setting === ownKeyId;
  }
  const fallback = defaultReminderDevice(beats.filter((beat) => within(beat.date, today, HEARTBEAT_PRUNE_DAYS)));
  if (fallback === null) return true;
  return ownKeyId !== null && fallback === ownKeyId;
}

function browserLive(beats: readonly Heartbeat[], today: LocalDate): boolean {
  return beats.some((beat) => beat.platform === "web" && within(beat.date, today, BROWSER_REMINDER_DAYS));
}

/**
 * D-41, D-59 (WP-29): whether this browser may send the wird reminders by web push. It may when the
 * account named the browser, or when no phone or tablet would plan them under isReminderDeviceOf: no
 * named phone or tablet still live and none with a heartbeat in 30 days. A phone keeps planning from
 * background work long after it was last opened, so a 7-day test here would let both remind. While a
 * phone or tablet holds the reminders, the browser uploads no plan, so no cue comes twice.
 */
export function browserMayRemind({ setting, beats, today }: Omit<ReminderDeviceInput, "ownKeyId" | "browser">): boolean {
  if (setting === BROWSER_REMINDER_DEVICE) return true;
  const named = setting === null ? undefined : beats.find((beat) => beat.keyId === setting);
  if (named && isNative(named) && namedDeviceLive(named, beats, today)) return false;
  return defaultReminderDevice(beats.filter((beat) => within(beat.date, today, HEARTBEAT_PRUNE_DAYS))) === null;
}

/** D-41: a phone or tablet opened Hafiz in the last 7 days, for the web switch's label. */
export function phoneOrTabletActive(beats: readonly Heartbeat[], today: LocalDate): boolean {
  return beats.some((beat) => isNative(beat) && within(beat.date, today, MULTI_DEVICE_DAYS));
}

/** The other installs that could take the reminders, most recent first, for the Settings switch. */
export function otherReminderDevices(beats: readonly Heartbeat[], ownKeyId: string | null, today: LocalDate): Heartbeat[] {
  return beats
    .filter((beat) => beat.keyId !== ownKeyId && isNative(beat) && within(beat.date, today, HEARTBEAT_PRUNE_DAYS))
    .sort((a, b) => (moreRecent(a, b) ? -1 : 1));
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

// GR1-02: Settings reads the key ID and heartbeats, which the first start writes only after its
// replan setup, so a browser whose first page is Settings would otherwise never see them.
const deviceListeners = new Set<() => void>();
function emitDeviceChanged(): void {
  for (const listener of deviceListeners) listener();
}
/** Called after this install's key ID or its own heartbeat is written. Returns the unsubscribe. */
export function subscribeDeviceChanged(listener: () => void): () => void {
  deviceListeners.add(listener);
  return () => {
    deviceListeners.delete(listener);
  };
}

/** This install's key ID, made once. Device-only: `device_` keys never sync. */
export async function ensureDeviceKeyId(db: DatabaseExecutor): Promise<string> {
  const existing = await readDeviceKeyId(db);
  if (existing) return existing;
  const keyId = newKeyId();
  await putUserSetting(db, DEVICE_KEY_ID_KEY, keyId);
  emitDeviceChanged();
  return keyId;
}

export type HeartbeatNote = Readonly<{
  today: LocalDate;
  version: string | null;
  platform: DevicePlatform;
  now?: Date;
}>;

/**
 * Called when the app is open (start and each return to the foreground), never from background
 * work, so the date means the person used this install. Writes the heartbeat when the date, version
 * or platform changed, or 4 hours after the moment it holds, so it syncs a few times a day at most,
 * and deletes heartbeats older than 30 days. Returns this install's key ID.
 */
export async function noteDeviceActive(db: DatabaseExecutor, note: HeartbeatNote): Promise<string> {
  const keyId = await ensureDeviceKeyId(db);
  const beats = await readHeartbeats(db);
  const own = beats.find((beat) => beat.keyId === keyId);
  const now = note.now ?? new Date();
  const stale = own?.at == null || now.getTime() - Date.parse(own.at) >= HEARTBEAT_REFRESH_HOURS * 3_600_000;
  if (!own || stale || own.date !== note.today || own.version !== note.version || own.platform !== note.platform) {
    await putUserSetting(
      db,
      heartbeatKey(keyId),
      heartbeatValue({ date: note.today, at: now.toISOString(), version: note.version, platform: note.platform }),
    );
    emitDeviceChanged();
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
