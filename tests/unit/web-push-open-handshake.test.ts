/**
 * GR2-03: the page's side of the web push open handshake (lib/notifications/web-push-platform.web.ts).
 * Once its listener is mounted it tells the worker it is ready, acknowledges each request it opens,
 * and opens a request that comes twice (live and as the answer to ready) once.
 */
import { WEB_PUSH_ACK_MESSAGE, WEB_PUSH_OPEN_MESSAGE, WEB_PUSH_READY_MESSAGE } from "@/lib/notifications/web-push";
import { webPushPlatform } from "@/lib/notifications/web-push-platform.web";

type Listener = (event: { data: unknown; source: unknown }) => void;

function installBrowser() {
  const listeners = new Set<Listener>();
  const worker = { postMessage: jest.fn() };
  const container = {
    addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    getRegistration: jest.fn(async () => ({ active: worker })),
  };
  Object.defineProperty(globalThis.navigator, "serviceWorker", { value: container, configurable: true });
  Object.assign(globalThis as Record<string, unknown>, {
    PushManager: function PushManager() {},
    Notification: { permission: "granted" },
  });
  const post = (data: unknown) => {
    for (const listener of [...listeners]) listener({ data, source: worker });
  };
  return { worker, post, listeners, container };
}

describe("the page's open handshake with the web push worker (GR2-03)", () => {
  afterEach(() => {
    delete (globalThis.navigator as unknown as Record<string, unknown>).serviceWorker;
    delete (globalThis as Record<string, unknown>).PushManager;
    delete (globalThis as Record<string, unknown>).Notification;
  });

  it("says ready once mounted, hands a kept request to the app once, and acknowledges it when done", async () => {
    const browser = installBrowser();
    const open = jest.fn();
    const stop = webPushPlatform.onOpenRequest(open);
    await Promise.resolve();
    await Promise.resolve();
    expect(browser.container.getRegistration).toHaveBeenCalledWith("/web-push-sw.js");
    expect(browser.worker.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_READY_MESSAGE });
    browser.worker.postMessage.mockClear();

    // The worker answers ready with the request it kept, and the live copy arrives too.
    const request = { type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: "1-kept" };
    browser.post(request);
    browser.post(request);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("/reminder", expect.any(Function));
    // Not acknowledged until the app has acted on it, so a remount or reload can still get it.
    expect(browser.worker.postMessage).not.toHaveBeenCalled();
    const done = open.mock.calls[0][1] as () => void;
    done();
    expect(browser.worker.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_ACK_MESSAGE, id: "1-kept" });

    // A message from an older worker, with no id, still opens and is never acknowledged.
    browser.worker.postMessage.mockClear();
    browser.post({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" });
    expect(open).toHaveBeenLastCalledWith("/open?surah=18&ayah=1");
    expect(browser.worker.postMessage).not.toHaveBeenCalled();
    // A foreign path never opens.
    browser.post({ type: WEB_PUSH_OPEN_MESSAGE, url: "//evil.example/x", id: "2-x" });
    expect(open).toHaveBeenCalledTimes(2);

    stop();
    expect(browser.listeners.size).toBe(0);
  });

  it("does not say ready after it was unmounted", async () => {
    const browser = installBrowser();
    const stop = webPushPlatform.onOpenRequest(jest.fn());
    stop();
    await Promise.resolve();
    await Promise.resolve();
    expect(browser.worker.postMessage).not.toHaveBeenCalled();
  });
});
