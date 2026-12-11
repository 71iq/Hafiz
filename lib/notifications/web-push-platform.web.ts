import {
  base64UrlToBytes,
  WEB_PUSH_ACK_MESSAGE,
  WEB_PUSH_READY_MESSAGE,
  webPushOpenRequest,
  type WebPushPermission,
  type WebPushPlatform,
  type WebPushSubscription,
} from "@/lib/notifications/web-push";

/**
 * WP-29: the browser's Push API. public/web-push-sw.js is the service worker that shows a pushed
 * reminder and opens Hafiz on a tap; it does nothing else (no caching, no fetch handler). Browsers
 * without service workers, PushManager or Notification (iOS Safari outside a Home Screen app, some
 * private windows) report unsupported, and Settings shows no switch.
 */
const WORKER_URL = "/web-push-sw.js";
/** Worker open requests this page already handed to the app, by id (GR2-03). */
const MAX_DELIVERED_REQUESTS = 256;
const deliveredRequests = new Set<string>();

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
      const existingKey = existing?.options.applicationServerKey
        ? new Uint8Array(existing.options.applicationServerKey)
        : null;
      const sameKey =
        existingKey !== null &&
        existingKey.length === key.length &&
        existingKey.every((byte, index) => byte === key[index]);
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
    let live = true;
    const handle = (event: MessageEvent) => {
      const request = webPushOpenRequest(event.data);
      if (!request) return;
      const id = request.id;
      if (id === null) {
        // An older worker keeps nothing and expects no answer.
        open(request.path);
        return;
      }
      // GR2-03: the same request can come again (live, then as the answer to each "ready" until it
      // is acknowledged); it is handed to the app once, and acknowledged once the app acted on it.
      if (deliveredRequests.has(id)) return;
      if (deliveredRequests.size >= MAX_DELIVERED_REQUESTS) {
        const oldest = deliveredRequests.values().next().value;
        if (oldest !== undefined) deliveredRequests.delete(oldest);
      }
      deliveredRequests.add(id);
      const source = event.source as ServiceWorker | null;
      open(request.path, () => source?.postMessage?.({ type: WEB_PUSH_ACK_MESSAGE, id }));
    };
    container.addEventListener("message", handle);
    // Messages posted before this listener existed were dropped; ask the worker for the one it keeps.
    registration()
      .then((found) => {
        if (live) found?.active?.postMessage({ type: WEB_PUSH_READY_MESSAGE });
      })
      .catch(() => undefined);
    return () => {
      live = false;
      container.removeEventListener("message", handle);
    };
  },
};
