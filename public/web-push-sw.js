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

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Hafiz";
  const lang = data.lang === "ar" ? "ar" : "en";
  const options = {
    body: typeof data.body === "string" ? data.body : "",
    icon: "/icon.png",
    badge: "/favicon.png",
    lang,
    dir: lang === "ar" ? "rtl" : "ltr",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    data: { url: sameOriginPath(data.url) },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = sameOriginPath(event.notification.data && event.notification.data.url);
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      // An open Hafiz tab is brought forward and never reloaded. A wird reminder leaves it where it
      // is, so a session under way stays; any other link (al-Kahf) is posted to the tab, which opens
      // it with the app's own navigation (lib/notifications/use-web-push.ts).
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin || !("focus" in client)) continue;
        if (path !== "/home") client.postMessage({ type: "hafiz-web-push-open", url: path });
        return client.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
