import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { WEB_PUSH_OPEN_MESSAGE, webPushOpenPath } from "@/lib/notifications/web-push";

/**
 * WP-29 (REMIND-11): a tap on a pushed reminder. With no Hafiz tab open it opens one at the
 * reminder's link. An open tab is brought forward and never reloaded: a wird reminder leaves it where
 * it is, and al-Kahf asks the tab to open 18:1 with the app's own navigation.
 */
const ORIGIN = "https://hafizquran.app";
const SOURCE = fs.readFileSync(path.join(__dirname, "../../public/web-push-sw.js"), "utf8");

type Tab = { url: string; focus: jest.Mock; postMessage: jest.Mock };

function loadWorker(tabs: Tab[]) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const openWindow = jest.fn(async () => null);
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      handlers[type] = handler;
    },
    skipWaiting: jest.fn(),
    registration: { showNotification: jest.fn(async () => {}) },
    clients: { matchAll: jest.fn(async () => tabs), openWindow, claim: jest.fn(async () => {}) },
  };
  vm.runInNewContext(SOURCE, { self, URL });
  const tap = async (url: string) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.notificationclick!({
      notification: { data: { url }, close: jest.fn() },
      waitUntil: (promise: Promise<unknown>) => {
        done = promise;
      },
    });
    await done;
  };
  const push = async (data: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.push!({
      data: { json: () => data },
      waitUntil: (promise: Promise<unknown>) => {
        done = promise;
      },
    });
    await done;
  };
  return { tap, push, openWindow, showNotification: self.registration.showNotification };
}

const tab = (url: string): Tab => ({ url, focus: jest.fn(async () => null), postMessage: jest.fn() });

describe("a tap on a pushed reminder", () => {
  it("opens al-Kahf in an open Hafiz tab without reloading it", async () => {
    const search = tab(`${ORIGIN}/search`);
    const worker = loadWorker([tab("https://other.example/page"), search]);
    await worker.tap("/open?surah=18&ayah=1");
    expect(search.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" });
    expect(search.focus).toHaveBeenCalledTimes(1);
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it("brings an open tab forward as it is for a wird reminder", async () => {
    const session = tab(`${ORIGIN}/hifz/review`);
    const worker = loadWorker([session]);
    await worker.tap("/home");
    expect(session.postMessage).not.toHaveBeenCalled();
    expect(session.focus).toHaveBeenCalledTimes(1);
  });

  it("opens a new tab at the link when none is open, and Home for a foreign link", async () => {
    const worker = loadWorker([]);
    await worker.tap("/open?surah=18&ayah=1");
    expect(worker.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/open?surah=18&ayah=1`);
    await worker.tap("//evil.example/x");
    expect(worker.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/home`);
  });

  it("opens a wird reminder's /reminder in an open tab, which resolves today's step (GR1-05)", async () => {
    const home = tab(`${ORIGIN}/home`);
    const worker = loadWorker([home]);
    await worker.tap("/reminder?icon=warm");
    expect(home.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder" });
    const cold = loadWorker([]);
    await cold.tap("/reminder");
    expect(cold.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/reminder`);
  });

  it("shows Zayt's still named on the link and takes it off the link (GR1-05)", async () => {
    const worker = loadWorker([]);
    await worker.push({
      title: "Today's wird",
      body: "Today's minimum: 1 page.",
      url: "/reminder?icon=eager",
      tag: "t",
      lang: "en",
    });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "Today's wird",
      expect.objectContaining({ icon: "/notification/zayt-eager.png", data: { url: "/reminder" } }),
    );
    await worker.push({ title: "Al-Kahf", body: "x", url: "/open?surah=18&ayah=1", tag: "k", lang: "ar" });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "Al-Kahf",
      expect.objectContaining({ icon: "/icon.png", dir: "rtl", data: { url: "/open?surah=18&ayah=1" } }),
    );
    // An unknown name keeps the app icon; a plan from an older build has no icon at all.
    await worker.push({ title: "T", body: "", url: "/home?icon=../../x", tag: "h", lang: "en" });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "T",
      expect.objectContaining({ icon: "/icon.png", data: { url: "/home" } }),
    );
  });

  it("is opened by the tab only for a path on this site in the plan's shape", () => {
    expect(webPushOpenPath({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" })).toBe(
      "/open?surah=18&ayah=1",
    );
    expect(webPushOpenPath({ type: WEB_PUSH_OPEN_MESSAGE, url: "//evil.example/x" })).toBeNull();
    expect(webPushOpenPath({ type: WEB_PUSH_OPEN_MESSAGE, url: "https://evil.example/" })).toBeNull();
    expect(webPushOpenPath({ type: WEB_PUSH_OPEN_MESSAGE, url: '/x"><script>' })).toBeNull();
    expect(webPushOpenPath({ type: "other", url: "/home" })).toBeNull();
    expect(webPushOpenPath(null)).toBeNull();
  });
});
