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

function sameOriginPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/home";
  return value;
}

/* GR1-05: with Show Zayt on, the link names Zayt's still for the reminder ("icon=warm"), the same
 * still the phone shows as its large icon. The worker shows it and takes it off the link, so the
 * app opens the plain path. Anything else keeps the app icon. */
var ZAYT_ICONS = ["wave", "warm", "eager", "ready", "shimmer"];

function splitIcon(path) {
  var url = new URL(path, self.location.origin);
  var icon = url.searchParams.get("icon");
  url.searchParams.delete("icon");
  var query = url.searchParams.toString();
  return {
    path: url.pathname + (query ? "?" + query : ""),
    icon: ZAYT_ICONS.indexOf(icon) >= 0 ? "/notification/zayt-" + icon + ".png" : "/icon.png",
  };
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Hafiz";
  const lang = data.lang === "ar" ? "ar" : "en";
  const link = splitIcon(sameOriginPath(data.url));
  const options = {
    body: typeof data.body === "string" ? data.body : "",
    icon: link.icon,
    badge: "/favicon.png",
    lang,
    dir: lang === "ar" ? "rtl" : "ltr",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    data: { url: link.path },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = splitIcon(sameOriginPath(event.notification.data && event.notification.data.url)).path;
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      // An open Hafiz tab is brought forward and never reloaded. A link other than Home (al-Kahf, or
      // a wird reminder's /reminder) is posted to the tab, which opens it with the app's own
      // navigation and leaves a session under way where it is (lib/notifications/use-web-push.ts).
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin || !("focus" in client)) continue;
        if (path !== "/home") client.postMessage({ type: "hafiz-web-push-open", url: path });
        return client.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
