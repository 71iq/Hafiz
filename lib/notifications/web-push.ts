import { z } from "zod";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { sha256Hex } from "@/lib/sha256";
import type { PlannerInput } from "@/lib/notifications/planner";
import { templateById, type TemplateFamily } from "@/lib/notifications/templates";
import type { NotificationIcon, NotificationType, PlannedSlot, ReminderRoute } from "@/lib/notifications/types";

/**
 * Engagement spec v4, 3.15 and D-41 (WP-29): web push for signed-in web users. The browser uploads
 * the next 14 days of planned reminders, already worded, to `web_push_plan`; a server timer sends the
 * due ones and skips a date the synced habit days show as kept, excused or paused. This module is the
 * pure part: what the plan may hold and how it is written. The network side is web-push-load.ts.
 *
 * The server cannot recheck the streak or the grace day, so the plan holds only plain-pool lines and
 * no stake line (3.15), and only reminder types whose truth the server can still check by the date:
 * the morning wird reminder, the evening reminder, bedtime, al-Kahf, comeback notes and season
 * invitations. The make-up, grace, earn-back and review reminders depend on another day's state or on
 * today's review, and Later is hidden on web.
 */
const WEB_PUSH_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "wird_reminder",
  "streak_at_risk",
  "late_reminder",
  "friday_kahf",
  "comeback",
  "season",
]);

/** Families that put the streak or the grace day at stake. Show streak off already removes them. */
const STAKE_FAMILIES: ReadonlySet<TemplateFamily> = new Set<TemplateFamily>(["graceStake", "streakEvening"]);

/** The most items the server accepts in one plan: 14 days at the per-account cap of 3, with room. */
export const WEB_PUSH_MAX_ITEMS = 64;
const WEB_PUSH_HORIZON_DAYS = 14;
const WEB_PUSH_TITLE_MAX = 120;
const WEB_PUSH_BODY_MAX = 400;

export type WebPushItem = Readonly<{
  /** The ISO instant the reminder is due. */
  at: string;
  local_date: LocalDate;
  title: string;
  body: string;
  /**
   * The text to send instead when a day before this one was kept or set aside after the plan went up
   * (on another device, before this browser replanned). The plan's own line was written for days
   * missed since, so it may no longer hold; this one does: today's minimum. Al-Kahf keeps its own
   * text. Empty means skip, for a line that only holds after real days away (a season invitation)
   * or a slot with no step to name.
   */
  alt_title: string;
  alt_body: string;
  /** Where a tap opens, on this site. */
  url: string;
  /** One notification per type and date: a second one with the same tag replaces it. */
  tag: string;
  lang: "en" | "ar";
}>;

export type WebPushSubscription = Readonly<{
  endpoint: string;
  keys: Readonly<{ p256dh: string; auth: string }>;
}>;

export type WebPushPermission = "granted" | "denied" | "default" | "unsupported";

export type WebPushPlatform = Readonly<{
  supported: () => boolean;
  permission: () => WebPushPermission;
  /** Asks for permission when needed, then subscribes with the server's public key. */
  subscribe: (
    vapidPublicKey: string,
  ) => Promise<{ ok: true; subscription: WebPushSubscription } | { ok: false; reason: "denied" | "failed" }>;
  /** The browser's current subscription, or null when there is none. */
  current: () => Promise<WebPushSubscription | null>;
  unsubscribe: () => Promise<void>;
  /**
   * Calls `open` with the path a tapped push asks an open tab to show, and `done` to call once it is
   * acted on, which tells the service worker to drop it (GR2-03). Returns the unsubscribe.
   */
  onOpenRequest: (open: (path: string, done?: () => void) => void) => () => void;
}>;

/**
 * Where a tap opens. A wird reminder opens /reminder, which asks the study resolver on the device for
 * today's step at the moment of the tap (GR1-05, the shared reminder-route helper), the same answer
 * a phone's tap gets; Home opens Home; al-Kahf opens 18:1. With Show Zayt on, `icon` names Zayt's
 * still for the slot (the Android large icon, 3.1 and D-48), which public/web-push-sw.js shows and
 * takes off the link. A plan uploaded by an older build keeps "/home", which still works.
 */
function webPushUrl(route: ReminderRoute, icon?: NotificationIcon | null): string {
  const path = route === "kahf" ? "/open?surah=18&ayah=1" : route === "wird" ? WEB_PUSH_REMINDER_PATH : "/home";
  if (!icon) return path;
  return `${path}${path.includes("?") ? "&" : "?"}icon=${icon.replace(/^zayt_n_/, "")}`;
}

/** The client route a tapped wird reminder opens (app/reminder.tsx). */
export const WEB_PUSH_REMINDER_PATH = "/reminder";

/** The message public/web-push-sw.js posts to an open tab when a push with another link is tapped. */
export const WEB_PUSH_OPEN_MESSAGE = "hafiz-web-push-open";
const OPEN_PATH = /^\/[A-Za-z0-9/?=&._-]{0,99}$/;

/**
 * GR2-03: the tab posts this to the worker once its listener is mounted; the worker answers with the
 * open request it still keeps (a tap made while the tab was starting), and the tab acknowledges each
 * request it opens by id, so the worker drops it.
 */
export const WEB_PUSH_READY_MESSAGE = "hafiz-web-push-ready";
export const WEB_PUSH_ACK_MESSAGE = "hafiz-web-push-ack";
const REQUEST_ID = /^[A-Za-z0-9-]{1,40}$/;

/** The path such a message asks the tab to open: a path on this site in the plan's own shape, or null. */
export function webPushOpenPath(data: unknown): string | null {
  return webPushOpenRequest(data)?.path ?? null;
}

/** The open request in a worker message: its path and, from a worker that keeps it, its id. */
export function webPushOpenRequest(data: unknown): Readonly<{ path: string; id: string | null }> | null {
  if (!data || typeof data !== "object") return null;
  const { type, url, id } = data as { type?: unknown; url?: unknown; id?: unknown };
  if (type !== WEB_PUSH_OPEN_MESSAGE || typeof url !== "string") return null;
  if (!OPEN_PATH.test(url) || url.startsWith("//")) return null;
  return { path: url, id: typeof id === "string" && REQUEST_ID.test(id) ? id : null };
}

/** A `stake.streak` line or a stake family: never in a web push plan. */
export function isStakeLine(templateId: string): boolean {
  const template = templateById(templateId);
  if (!template) return false;
  return template.stakeStreak || STAKE_FAMILIES.has(template.family);
}

/**
 * The planner input for the web plan: the plain pool (Zayt talks off), no stake (Show streak off,
 * D-17), no Later, no cheer and no buddy line (a linked person's name or day would sit on the server
 * for 14 days and go stale), and this browser as the reminder device, which the caller has checked.
 */
export function webPushPlannerInput(input: PlannerInput): PlannerInput {
  return {
    ...input,
    routineFor: undefined,
    flexible: false,
    zaytTalks: false,
    showStreak: false,
    remindLater: null,
    cheer: null,
    buddy: null,
    reminderDevice: true,
    standby: null,
  };
}

/** Whether a planned slot may go into the web plan. */
export function webPushSlotAllowed(slot: PlannedSlot): boolean {
  return WEB_PUSH_TYPES.has(slot.type) && !slot.cheer && !slot.existingOnly && !isStakeLine(slot.templateId);
}

/** The line that holds whatever happened since the plan: today's minimum, in the plain voice. */
const STEADY_TEMPLATE = "notifTWirdP1";

/** The slot whose text replaces a stale one, or null to skip a stale one (see WebPushItem.alt_title). */
function webPushSteadySlot(slot: PlannedSlot): PlannedSlot | "same" | null {
  if (slot.type === "friday_kahf") return "same";
  if (slot.type === "season" || slot.vars.step === undefined) return null;
  return {
    ...slot,
    type: "wird_reminder",
    templateId: STEADY_TEMPLATE,
    vars: { step: slot.vars.step },
    cheer: undefined,
    intention: undefined,
  };
}

/** The slots a plan holds: allowed, due after `now` and before the 14-day horizon, earliest first, capped. */
export function webPushSlots(slots: readonly PlannedSlot[], options: { now: Date; today: LocalDate }): PlannedSlot[] {
  const last = addDays(options.today, WEB_PUSH_HORIZON_DAYS);
  return slots
    .filter((slot) => webPushSlotAllowed(slot) && slot.at.getTime() > options.now.getTime() && slot.localDate < last)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, WEB_PUSH_MAX_ITEMS);
}

export function webPushItems(
  slots: readonly PlannedSlot[],
  render: (slot: PlannedSlot) => { title: string; body: string },
  options: { now: Date; today: LocalDate; language: "en" | "ar" },
): WebPushItem[] {
  // The plan's items from those slots and their rendered text, in the same order.
  return webPushSlots(slots, options).map((slot) => {
    const { title, body } = render(slot);
    const steady = webPushSteadySlot(slot);
    const alt = steady === "same" ? { title, body } : steady ? render(steady) : { title: "", body: "" };
    return {
      at: slot.at.toISOString(),
      local_date: slot.localDate,
      title: title.slice(0, WEB_PUSH_TITLE_MAX),
      body: body.slice(0, WEB_PUSH_BODY_MAX),
      alt_title: alt.title.slice(0, WEB_PUSH_TITLE_MAX),
      alt_body: alt.title ? alt.body.slice(0, WEB_PUSH_BODY_MAX) : "",
      url: webPushUrl(slot.route, slot.largeIcon),
      tag: `hafiz-${slot.type}-${slot.localDate}`,
      lang: options.language,
    };
  });
}

/**
 * This browser's web push state, kept on this device only (`notif_` keys never sync). `userId` ties
 * it to the account that turned it on, so another account signing in here never inherits it.
 * `sent` is the hash of the last plan the server accepted, so an unchanged replan sends nothing;
 * "none" means the server holds no plan for it (deleted while a phone has the reminders).
 */
export const webPushStateSchema = z.object({
  userId: z.string().min(1).max(64),
  endpoint: z.string().url().max(1024),
  sent: z.string().max(80).nullable().optional(),
});
export type WebPushState = z.infer<typeof webPushStateSchema>;

/** The hash an upload is compared by: the subscription and every item, in order. */
export function webPushPlanHash(subscription: WebPushSubscription, items: readonly WebPushItem[]): string {
  return sha256Hex(JSON.stringify({ subscription, items }));
}

/** base64url without padding, as the Push API and the VAPID key use. */
export function base64UrlToBytes(value: string): Uint8Array {
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = globalThis.atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** A VAPID public key: 65 bytes, an uncompressed P-256 point, base64url. */
export function isVapidPublicKey(value: string | undefined | null): value is string {
  if (!value || !/^[A-Za-z0-9_-]{86,88}={0,2}$/.test(value)) return false;
  try {
    const bytes = base64UrlToBytes(value.replace(/=+$/, ""));
    return bytes.length === 65 && bytes[0] === 4;
  } catch {
    return false;
  }
}
