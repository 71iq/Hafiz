/* Hafiz web push (engagement spec v4, 3.15, WP-29).
 *
 * The only job of this service worker is to show a reminder the server pushed and to open Hafiz when
 * it is tapped. It caches nothing and handles no fetch, so the site behaves exactly as without it.
 * The server sends a JSON object { title, body, url, tag, lang } encrypted for this subscription.
 */
"use strict";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const UNSAFE_PATH_CHARS = /[\u0000-\u001F\u007F\\]/;

function sameOriginPath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return "/home";
  if (!value.startsWith("/") || value.startsWith("//") || UNSAFE_PATH_CHARS.test(value)) return "/home";
  try {
    const parsed = new URL(value, self.location.origin);
    if (parsed.origin !== self.location.origin) return "/home";
    return parsed.pathname + parsed.search;
  } catch (_error) {
    return "/home";
  }
}

/* GR1-05: with Show Zayt on, the link names Zayt's still for the reminder ("icon=warm"), the same
 * still the phone shows as its large icon. The worker shows it and takes it off the link, so the
 * app opens the plain path. Anything else keeps the app icon. */
const ZAYT_ICONS = ["wave", "warm", "eager", "ready", "shimmer"];

function splitIcon(path) {
  let url;
  try {
    url = new URL(sameOriginPath(path), self.location.origin);
  } catch (_error) {
    return { path: "/home", icon: "/icon.png" };
  }
  const icon = url.searchParams.get("icon");
  url.searchParams.delete("icon");
  const query = url.searchParams.toString();
  return {
    path: url.pathname + (query ? "?" + query : ""),
    icon: ZAYT_ICONS.indexOf(icon) >= 0 ? "/notification/zayt-" + icon + ".png" : "/icon.png",
  };
}

self.addEventListener("push", (event) => {
  let raw = null;
  try {
    raw = event.data ? event.data.json() : null;
  } catch (_error) {
    raw = null;
  }
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 120) : "Hafiz";
  const lang = data.lang === "ar" ? "ar" : "en";
  const link = splitIcon(sameOriginPath(data.url));
  const options = {
    body: typeof data.body === "string" ? data.body.slice(0, 400) : "",
    icon: link.icon,
    badge: "/favicon.png",
    lang,
    dir: lang === "ar" ? "rtl" : "ltr",
    tag: typeof data.tag === "string" && data.tag ? data.tag.slice(0, 64) : undefined,
    data: { url: link.path },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

/* GR2-03: a tap while the open tab is still starting (before the app mounts its listener) used to
 * post the open request to nobody, and the tab stayed on Home. The worker now keeps the last open
 * request for 2 minutes. The app posts "hafiz-web-push-ready" when its listener mounts and gets the
 * pending request back; it acknowledges each request it opens by id, and the worker drops it. The
 * click event is kept open until then (at most 2 minutes), so the worker is not stopped with it. */
const OPEN_MESSAGE = "hafiz-web-push-open";
const READY_MESSAGE = "hafiz-web-push-ready";
const ACK_MESSAGE = "hafiz-web-push-ack";
const PENDING_MS = 2 * 60 * 1000;
let pending = null;

function openRequest() {
  return { type: OPEN_MESSAGE, url: pending.url, id: pending.id };
}

function settlePending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  const done = pending.done;
  pending = null;
  done();
}

function keepPending(url) {
  settlePending();
  const entry = { url: url, id: String(Date.now()) + "-" + Math.random().toString(36).slice(2, 10) };
  const held = new Promise(function (resolve) {
    entry.done = resolve;
  });
  entry.timer = setTimeout(function () {
    if (pending === entry) settlePending();
  }, PENDING_MS);
  pending = entry;
  return held;
}

self.addEventListener("message", (event) => {
  if (event.origin && event.origin !== self.location.origin) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === READY_MESSAGE) {
    if (pending && event.source && typeof event.source.postMessage === "function") {
      event.source.postMessage(openRequest());
    }
  } else if (data.type === ACK_MESSAGE) {
    if (pending && data.id === pending.id) settlePending();
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = splitIcon(sameOriginPath(event.notification.data && event.notification.data.url)).path;
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      // The latest tap wins: a Home link or a new tab drops a request kept for an earlier tap, so a
      // tab that finishes starting does not open the older link.
      settlePending();
      // An open Hafiz tab is brought forward and never reloaded. A link other than Home (al-Kahf, or
      // a wird reminder's /reminder) is posted to the tab, which opens it with the app's own
      // navigation and leaves a session under way where it is (lib/notifications/use-web-push.ts).
      for (const client of windows) {
        let clientOrigin = "";
        try {
          clientOrigin = new URL(client.url).origin;
        } catch (_error) {
          continue;
        }
        if (clientOrigin !== self.location.origin || !("focus" in client)) continue;
        if (path !== "/home") {
          // Kept until the tab acknowledges it, for a tab whose app has not mounted yet.
          event.waitUntil(keepPending(path));
          client.postMessage(openRequest());
        }
        return client.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
