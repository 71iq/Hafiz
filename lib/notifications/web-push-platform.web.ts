import { base64UrlToBytes, webPushOpenPath, type WebPushSubscription } from "@/lib/notifications/web-push";
import type { WebPushPermission, WebPushPlatform } from "@/lib/notifications/web-push-platform";

export type { WebPushPermission, WebPushPlatform } from "@/lib/notifications/web-push-platform";

/**
 * WP-29: the browser's Push API. public/web-push-sw.js is the service worker that shows a pushed
 * reminder and opens Hafiz on a tap; it does nothing else (no caching, no fetch handler). Browsers
 * without service workers, PushManager or Notification (iOS Safari outside a Home Screen app, some
 * private windows) report unsupported, and Settings shows no switch.
 */
const WORKER_URL = "/web-push-sw.js";

function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window &&
    window.isSecureContext !== false
  );
}

function readSubscription(subscription: PushSubscription | null): WebPushSubscription | null {
  if (!subscription) return null;
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration(WORKER_URL)) ?? null;
}

export const webPushPlatform: WebPushPlatform = {
  supported: pushSupported,
  permission: (): WebPushPermission => (pushSupported() ? Notification.permission : "unsupported"),
  subscribe: async (vapidPublicKey) => {
    if (!pushSupported()) return { ok: false, reason: "failed" };
    try {
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") return { ok: false, reason: "denied" };
      await navigator.serviceWorker.register(WORKER_URL, { scope: "/" });
      const ready = await navigator.serviceWorker.ready;
      const key = base64UrlToBytes(vapidPublicKey.replace(/=+$/, ""));
      const existing = await ready.pushManager.getSubscription();
      // A subscription made with another server key cannot be used; replace it.
      const sameKey =
        existing?.options.applicationServerKey &&
        new Uint8Array(existing.options.applicationServerKey).every((byte, index) => byte === key[index]);
      if (existing && !sameKey) await existing.unsubscribe();
      const subscription =
        existing && sameKey
          ? existing
          : await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
      const read = readSubscription(subscription);
      return read ? { ok: true, subscription: read } : { ok: false, reason: "failed" };
    } catch {
      return { ok: false, reason: Notification.permission === "denied" ? "denied" : "failed" };
    }
  },
  current: async () => {
    const found = await registration();
    if (!found) return null;
    return readSubscription(await found.pushManager.getSubscription());
  },
  unsubscribe: async () => {
    const found = await registration();
    const subscription = await found?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  },
  onOpenRequest: (open) => {
    if (!pushSupported()) return () => {};
    const container = navigator.serviceWorker;
    const handle = (event: MessageEvent) => {
      const path = webPushOpenPath(event.data);
      if (path) open(path);
    };
    container.addEventListener("message", handle);
    return () => container.removeEventListener("message", handle);
  },
};
