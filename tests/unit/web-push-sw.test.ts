import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {
  WEB_PUSH_ACK_MESSAGE,
  WEB_PUSH_OPEN_MESSAGE,
  WEB_PUSH_READY_MESSAGE,
  webPushOpenPath,
  webPushOpenRequest,
} from "@/lib/notifications/web-push";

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
  vm.runInNewContext(SOURCE, { self, URL, setTimeout, clearTimeout, Date, Math, String, Promise });
  /** Every promise each tap's event was kept open with; the first is the tap's own work. */
  const held: Promise<unknown>[][] = [];
  const tap = async (url: string) => {
    const extended: Promise<unknown>[] = [];
    held.push(extended);
    handlers.notificationclick!({
      notification: { data: { url }, close: jest.fn() },
      waitUntil: (promise: Promise<unknown>) => {
        extended.push(promise);
      },
    });
    await extended[0];
  };
  /** A message from a tab (GR2-03): `source` is the tab the worker answers. */
  const message = (data: unknown, source: Tab | null) => handlers.message!({ data, source });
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
  return { tap, push, message, held, openWindow, showNotification: self.registration.showNotification };
}

const tab = (url: string): Tab => ({ url, focus: jest.fn(async () => null), postMessage: jest.fn() });

describe("a tap on a pushed reminder", () => {
  it("opens al-Kahf in an open Hafiz tab without reloading it", async () => {
    const search = tab(`${ORIGIN}/search`);
    const worker = loadWorker([tab("https://other.example/page"), search]);
    await worker.tap("/open?surah=18&ayah=1");
    expect(search.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" }),
    );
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
    expect(home.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder" }),
    );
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

  it("keeps the request for a tab still starting, answers its ready, and drops it on the ack (GR2-03)", async () => {
    jest.useFakeTimers();
    try {
      const starting = tab(`${ORIGIN}/home`);
      const worker = loadWorker([starting]);
      await worker.tap("/reminder?icon=warm");
      // The live message reached a tab with no listener yet.
      const sent = starting.postMessage.mock.calls[0][0] as { id: string };
      expect(webPushOpenRequest(sent)).toEqual({ path: "/reminder", id: sent.id });
      // The app mounts its listener and says it is ready: the worker answers with the same request.
      starting.postMessage.mockClear();
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: sent.id });
      // The tap's event stays open until the ack, so the worker is not stopped with the request.
      let released = false;
      void Promise.all(worker.held[0]).then(() => (released = true));
      await Promise.resolve();
      expect(released).toBe(false);
      // A stale or foreign ack is ignored; the right one drops the request.
      worker.message({ type: WEB_PUSH_ACK_MESSAGE, id: "other" }, starting);
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).toHaveBeenCalledTimes(2);
      worker.message({ type: WEB_PUSH_ACK_MESSAGE, id: sent.id }, starting);
      await Promise.resolve();
      await Promise.resolve();
      expect(released).toBe(true);
      starting.postMessage.mockClear();
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("forgets a request no tab acknowledged after 2 minutes, and keeps only the latest (GR2-03)", async () => {
    jest.useFakeTimers();
    try {
      const open = tab(`${ORIGIN}/home`);
      const worker = loadWorker([open]);
      await worker.tap("/open?surah=18&ayah=1");
      await worker.tap("/reminder");
      open.postMessage.mockClear();
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).toHaveBeenCalledTimes(1);
      expect(open.postMessage).toHaveBeenCalledWith(expect.objectContaining({ url: "/reminder" }));
      // The first tap's hold ended when the second replaced it.
      let firstReleased = false;
      void Promise.all(worker.held[0]).then(() => (firstReleased = true));
      await Promise.resolve();
      await Promise.resolve();
      expect(firstReleased).toBe(true);

      jest.advanceTimersByTime(2 * 60 * 1000 - 1);
      open.postMessage.mockClear();
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      open.postMessage.mockClear();
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).not.toHaveBeenCalled();
      // A Home link is never kept: the tab is only brought forward.
      await worker.tap("/home");
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("drops a kept request when a later tap's link is Home (GR2-03)", async () => {
    jest.useFakeTimers();
    try {
      const starting = tab(`${ORIGIN}/home`);
      const worker = loadWorker([starting]);
      await worker.tap("/reminder");
      await worker.tap("/home");
      // The first tap's hold ended with the Home tap.
      let firstReleased = false;
      void Promise.all(worker.held[0]).then(() => (firstReleased = true));
      await Promise.resolve();
      await Promise.resolve();
      expect(firstReleased).toBe(true);
      starting.postMessage.mockClear();
      worker.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).not.toHaveBeenCalled();
      expect(starting.focus).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("reads an open request's id only in the worker's own shape", () => {
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder" })).toEqual({
      path: "/reminder",
      id: null,
    });
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: "17-abc" })).toEqual({
      path: "/reminder",
      id: "17-abc",
    });
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: "<x>" })?.id).toBeNull();
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "//evil.example" })).toBeNull();
  });
});
