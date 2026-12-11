import { Platform } from "react-native";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { BROWSER_REMINDER_DEVICE, browserMayRemind, readHeartbeats } from "@/lib/engagement/devices";
import { HABIT_SETTING_KEYS, readHabitSettings } from "@/lib/habit/settings";
import { planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { LOCAL_KEYS, readLocalSetting, writeLocalSetting } from "@/lib/notifications/settings";
import { renderNotification, type Language, type SurahNames } from "@/lib/notifications/templates";
import { NOTIFICATION_SURFACE } from "@/lib/notifications/log";
import type { PlannedSlot, ReminderPrefs } from "@/lib/notifications/types";
import { storePick } from "@/lib/engagement/log";
import {
  isVapidPublicKey,
  webPushItems,
  webPushSlots,
  webPushPlanHash,
  webPushPlannerInput,
  webPushStateSchema,
  type WebPushItem,
  type WebPushState,
  type WebPushSubscription,
} from "@/lib/notifications/web-push";
import { webPushPlatform } from "@/lib/notifications/web-push-platform";
import { captureSocialOwner, type SocialOwner } from "@/lib/social/owner";
import { isSupabaseConfigured, supabaseAnonKey, supabaseUrl } from "@/lib/supabase";

/**
 * Engagement spec v4, 3.15 and D-41 (WP-29): the network side of web push. Everything here is
 * optional and web only. Without the server's public key in the build, an account service, a signed-in
 * user or a browser with the Push API, nothing shows and nothing waits on it (P-01). The plan goes up
 * after each web replan and is replaced whole; it is deleted when the switch is turned off, when the
 * browser stops allowing notifications, while a phone or tablet holds the reminders, and on sign-out.
 */

/** The server's VAPID public key, set by the administrator in the web build (docs/hetzner-migration.md). */
function vapidPublicKey(): string | null {
  const key = process.env.EXPO_PUBLIC_WEB_PUSH_VAPID_KEY;
  return isVapidPublicKey(key) ? key : null;
}

/** Whether this build and browser can offer web push at all. */
export function webPushAvailable(): boolean {
  return Platform.OS === "web" && vapidPublicKey() !== null && isSupabaseConfigured() && webPushPlatform.supported();
}

export async function readWebPushState(db: DatabaseExecutor): Promise<WebPushState | null> {
  return readLocalSetting(db, LOCAL_KEYS.webPush, webPushStateSchema).catch(() => null);
}

async function writeState(db: DatabaseExecutor, state: WebPushState | null): Promise<void> {
  await writeLocalSetting(db, LOCAL_KEYS.webPush, state);
  emit();
}

// ─── Change events for Settings ────────────────────────────────

const listeners = new Set<() => void>();
function emit(): void {
  for (const listener of listeners) listener();
}
/** Called after the stored state changes, such as an upload the server accepted. */
export function subscribeWebPushChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ─── Server calls ──────────────────────────────────────────────

const SUBSCRIBE_TIMEOUT_MS = 10_000;

/**
 * One call to the web-push-subscribe Edge Function with a user's own access token, so the server
 * decides whose plan it is. True when the server accepted it. Offline it throws.
 */
async function callSubscribe(token: string, body: Record<string, unknown>): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUBSCRIBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${supabaseUrl()}/functions/v1/web-push-subscribe`, {
      method: "POST",
      headers: { apikey: supabaseAnonKey(), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      signal: controller.signal,
    });
    if (!response.ok) return false;
    return ((await response.json()) as { ok?: unknown } | null)?.ok === true;
  } finally {
    clearTimeout(timer);
  }
}

async function putPlan(
  owner: SocialOwner,
  subscription: WebPushSubscription,
  items: readonly WebPushItem[],
): Promise<boolean> {
  const accepted = await callSubscribe(await owner.accessToken(), { action: "put", subscription, instants: items });
  owner.requireCurrent();
  return accepted;
}

/**
 * Whether the server's plan for this account still holds this browser's endpoint, read through the
 * owner SELECT policy. The account keeps one plan, so another browser's upload replaces it and its
 * "off" deletes it. Null when the answer is unknown (offline, a server error), which changes nothing.
 */
async function planHeldBy(owner: SocialOwner, endpoint: string): Promise<boolean | null> {
  const token = await owner.accessToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUBSCRIBE_TIMEOUT_MS);
  try {
    const query = `select=endpoint:subscription->>endpoint&user_id=eq.${encodeURIComponent(owner.userId)}`;
    const response = await fetch(`${supabaseUrl()}/rest/v1/web_push_plan?${query}`, {
      method: "GET",
      headers: { apikey: supabaseAnonKey(), Authorization: `Bearer ${token}`, Accept: "application/json" },
      credentials: "omit",
      signal: controller.signal,
    });
    owner.requireCurrent();
    if (!response.ok) return null;
    const rows = (await response.json()) as unknown;
    if (!Array.isArray(rows)) return null;
    return rows.some((row) => (row as { endpoint?: unknown } | null)?.endpoint === endpoint);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function deletePlan(owner: SocialOwner): Promise<boolean> {
  return callSubscribe(await owner.accessToken(), { action: "delete" });
}

/**
 * The delete for an account that has just left this browser, with the access token it held. Its
 * session is already gone from the shared client, and a token stays valid until it expires, so the
 * plan can still be removed. A failure leaves it to the server: the browser's subscription is ended
 * too, so the next send gets "gone" and the server deletes the plan itself.
 */
async function deletePlanWithToken(token: string): Promise<void> {
  await callSubscribe(token, { action: "delete" });
}

// ─── Settings actions ──────────────────────────────────────────

export type WebPushEnableResult = "on" | "denied" | "failed";

/**
 * "Get reminders in this browser", or "Remind me on this device" on web: asks the browser, subscribes,
 * keeps the subscription for this account and names the browser as the account's reminder device
 * (D-59), so phones and tablets stop planning wird reminders at their next sync. The caller replans,
 * which uploads the plan.
 */
export async function enableWebPush(db: DatabaseExecutor, userId: string): Promise<WebPushEnableResult> {
  const key = vapidPublicKey();
  if (!key || !captureSocialOwner(userId)) return "failed";
  const result = await webPushPlatform.subscribe(key);
  if (!result.ok) return result.reason;
  await putUserSetting(db, HABIT_SETTING_KEYS.reminderDevice, BROWSER_REMINDER_DEVICE);
  await writeState(db, { userId, endpoint: result.subscription.endpoint, sent: null });
  return "on";
}

/**
 * Off: deletes the server's plan, ends the browser's subscription and forgets it, and gives the
 * reminders back to the phones by clearing a "browser" reminder device. The server's delete clears it
 * on the account too, so it holds even if this device's change has not synced.
 */
export async function disableWebPush(db: DatabaseExecutor, userId: string): Promise<void> {
  const owner = captureSocialOwner(userId);
  if (owner)
    await deletePlan(owner).catch((error: unknown) => console.warn("[Web push] Could not delete the plan:", error));
  await webPushPlatform.unsubscribe().catch(() => {});
  const settings = await readHabitSettings(db).catch(() => null);
  if (settings?.reminderDevice === BROWSER_REMINDER_DEVICE)
    await removeUserSetting(db, HABIT_SETTING_KEYS.reminderDevice);
  await writeState(db, null);
}

/**
 * An account left this browser (sign-out, an ended session, or another account signing in). Its plan
 * is deleted with the token it held, the browser's subscription ends and the state is forgotten, so
 * nothing reaches this browser for an account no longer here. Nothing synced is written: this device
 * no longer acts for that account, and the server's delete releases the reminder device instead.
 */
export async function releaseWebPushFor(db: DatabaseExecutor, userId: string, token: string | null): Promise<void> {
  const state = await readWebPushState(db);
  if (!state || state.userId !== userId) return;
  if (token) await deletePlanWithToken(token).catch(() => {});
  await webPushPlatform.unsubscribe().catch(() => {});
  await writeState(db, null);
}

/** At start: a state left for an account that is no longer signed in here is released the same way. */
export async function releaseStaleWebPush(db: DatabaseExecutor, currentUserId: string | null): Promise<void> {
  const state = await readWebPushState(db);
  if (!state || state.userId === currentUserId) return;
  await releaseWebPushFor(db, state.userId, null);
}

// ─── The plan ──────────────────────────────────────────────────

type WebPushPlanContext = Readonly<{
  prefs: Pick<ReminderPrefs, "enabled">;
  input: PlannerInput;
  language: Language;
  surahNames: SurahNames;
}>;

/** The plan's slots and items from a replan's context: plain lines only, no stake, 14 days (3.15). */
function webPushPlan(context: WebPushPlanContext, now: Date): { slots: PlannedSlot[]; items: WebPushItem[] } {
  if (!context.prefs.enabled) return { slots: [], items: [] };
  const input = webPushPlannerInput(context.input);
  const plan = planNotifications(input);
  const today = input.clock.dateOf(now);
  return {
    slots: webPushSlots(plan.slots, { now, today }),
    items: webPushItems(plan.slots, (slot) => renderNotification(slot, context.language, context.surahNames), {
      now,
      today,
      language: context.language,
    }),
  };
}

/**
 * GR1-05, 3.9: the lines a plan the server accepted will show are this browser's notification picks
 * on their instants, as a phone stores its scheduled lines, so the next replan keeps them and the
 * 10-day rule counts them once they pass. A failed write is logged and changes nothing else.
 */
async function storeWebPushPicks(db: AppDatabase, slots: readonly PlannedSlot[], now: Date): Promise<void> {
  if (slots.length === 0) return;
  await db
    .withTransactionAsync(async (tx) => {
      for (const slot of slots) {
        await storePick(tx, {
          surface: NOTIFICATION_SURFACE,
          date: slot.localDate,
          slot: slot.type,
          key: slot.templateId,
          shownAt: slot.at,
          now,
        });
      }
    })
    .catch((error: unknown) => console.warn("[Web push] Could not store the plan's lines:", error));
}

/** What one upload run did, for tests and logs. */
export type WebPushSyncResult = "off" | "uploaded" | "unchanged" | "deleted" | "revoked" | "failed";

async function syncPlan(db: AppDatabase, context: WebPushPlanContext, now: Date): Promise<WebPushSyncResult> {
  if (!webPushAvailable()) return "off";
  const state = await readWebPushState(db);
  if (!state) return "off";
  const owner = captureSocialOwner(state.userId);
  // Another account, or none: the account watcher releases it (use-web-push.ts).
  if (!owner) return "off";
  const subscription = webPushPlatform.permission() === "granted" ? await webPushPlatform.current() : null;
  if (!subscription) {
    // The browser no longer allows notifications from Hafiz, or its subscription was removed.
    await deletePlan(owner).catch(() => false);
    const settings = await readHabitSettings(db).catch(() => null);
    if (settings?.reminderDevice === BROWSER_REMINDER_DEVICE)
      await removeUserSetting(db, HABIT_SETTING_KEYS.reminderDevice);
    await writeState(db, null);
    return "revoked";
  }
  const current: WebPushState =
    subscription.endpoint === state.endpoint
      ? state
      : { userId: state.userId, endpoint: subscription.endpoint, sent: null };
  const [settings, beats] = await Promise.all([readHabitSettings(db), readHeartbeats(db).catch(() => [])]);
  const today = context.input.clock.dateOf(now);
  if (!browserMayRemind({ setting: settings.reminderDevice, beats, today })) {
    // D-59: a phone or tablet holds the reminders, so the server keeps no plan for this browser.
    if (current.sent === "none") return "unchanged";
    if (!(await deletePlan(owner))) return "failed";
    await writeState(db, { ...current, sent: "none" });
    return "deleted";
  }
  const { slots, items } = webPushPlan(context, now);
  const hash = webPushPlanHash(subscription, items);
  if (current.sent === hash) {
    // Another browser of this account may have replaced or deleted the plan since. Then this one
    // shows "Not synced yet" and uploads again, so the last browser used holds the reminders.
    if ((await planHeldBy(owner, subscription.endpoint)) !== false) return "unchanged";
    await writeState(db, { ...current, sent: null });
  }
  if (!(await putPlan(owner, subscription, items))) return "failed";
  await writeState(db, { ...current, sent: hash });
  await storeWebPushPicks(db, slots, now);
  return "uploaded";
}

let activeSync: Promise<WebPushSyncResult> | null = null;
let pendingSync: {
  db: AppDatabase;
  context: WebPushPlanContext;
  now: Date;
  promise: Promise<WebPushSyncResult>;
  resolve: (result: WebPushSyncResult) => void;
} | null = null;

function runPlanSync(db: AppDatabase, context: WebPushPlanContext, now: Date): Promise<WebPushSyncResult> {
  return syncPlan(db, context, now).catch((error: unknown) => {
    console.warn("[Web push] Could not update the plan:", error);
    return "failed" as const;
  });
}

function drainWebPushQueue(): void {
  if (activeSync || !pendingSync) return;
  const next = pendingSync;
  pendingSync = null;
  activeSync = runPlanSync(next.db, next.context, next.now).then((result) => {
    next.resolve(result);
    activeSync = null;
    drainWebPushQueue();
    return result;
  });
}

/**
 * After a web replan: uploads the plan in the background, one run at a time, so the replan never
 * waits on the network. Rapid replans that arrive while one upload is in flight coalesce into one
 * follow-up run with the latest context. Offline or on a server error the stored hash stays, and
 * the next replan tries again; Settings says "Not synced yet" until one is accepted.
 */
export function queueWebPushPlan(db: AppDatabase, context: WebPushPlanContext, now: Date): Promise<WebPushSyncResult> {
  if (Platform.OS !== "web") return Promise.resolve("off");
  if (!activeSync) {
    activeSync = runPlanSync(db, context, now).finally(() => {
      activeSync = null;
      drainWebPushQueue();
    });
    return activeSync;
  }
  if (pendingSync) {
    pendingSync.db = db;
    pendingSync.context = context;
    pendingSync.now = now;
    return pendingSync.promise;
  }
  let resolve!: (result: WebPushSyncResult) => void;
  const promise = new Promise<WebPushSyncResult>((res) => {
    resolve = res;
  });
  pendingSync = { db, context, now, promise, resolve };
  return promise;
}
