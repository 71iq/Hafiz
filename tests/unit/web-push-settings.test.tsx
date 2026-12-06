/**
 * @jest-environment jsdom
 */
/**
 * WP-29 (engagement spec v4, 3.15, D-41, D-59): the web push switch in Settings > Reminders on web.
 * Signed in, with the server's key in the build and a browser that can receive push, it reads "Get
 * reminders in this browser" while no phone or tablet opened Hafiz in the last 7 days, and "Remind me
 * on this device" while one did. Mocks follow switch-web-accessibility.test.tsx.
 */
import React, { act, type ReactNode } from "react";

// Renders through React Native Web into a DOM, as the web export does, because React Native Web
// 0.21 ignores accessibilityState and gives every Pressable its own tab stop.
jest.mock("react-native", () => jest.requireActual("react-native-web"));
// jsdom resolves the icon package's browser build, which is ESM; none of these rows draw icons.
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));

const mockSettings = {
  uiLanguage: "en" as const,
  isRTL: false,
  isDark: false,
  themeColors: { surfaceHigh: "#ddd" },
  theme: "white",
  systemTheme: "white",
  themeSurface: "#fff",
  fontSizeIndex: 2,
  quranFontStyle: "v4",
  quranRenderFontStyle: "v4",
  quranMarkerStyle: "auto",
  tafseerSource: "muyassar",
  markSimilarVerses: true,
  setTheme: jest.fn(),
  setFontSizeIndex: jest.fn(),
  setQuranFontStyle: jest.fn(),
  setQuranMarkerStyle: jest.fn(),
  setMarkSimilarVerses: jest.fn(),
  setTafseerSource: jest.fn(),
};
jest.mock("@/lib/settings/context", () => ({
  FONT_SIZE_STEPS: [14, 16, 18, 20, 22],
  useSettings: () => mockSettings,
}));
const mockDb = {};
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/notifications/settings", () => ({
  readReminderPrefs: jest.fn(async () => jest.requireActual("@/lib/notifications/types").DEFAULT_REMINDER_PREFS),
  writeReminderPref: jest.fn(async () => {}),
}));
jest.mock("@/lib/notifications/permission", () => ({
  getNotificationPermission: jest.fn(async () => ({ status: "granted", canAskAgain: true })),
  requestNotificationPermission: jest.fn(),
  openNotificationSystemSettings: jest.fn(),
}));
jest.mock("@/lib/notifications/schedule", () => ({
  previewReminders: jest.fn(async () => ({ next: null })),
  rescheduleReminders: jest.fn(async () => {}),
}));
jest.mock("@/lib/notifications/calendar", () => ({ exportWirdCalendar: jest.fn() }));
jest.mock("@/lib/engagement/timing-load", () => ({
  readTimingState: jest.fn(async () => ({ exact: false, moved: null, fade: null, night: null })),
  setExactReminderTime: jest.fn(async () => {}),
  turnFadeOff: jest.fn(async () => {}),
  writeSleepTime: jest.fn(async () => {}),
}));
const mockHabit = { reminderDevice: null as string | null, hijriOffset: null as string | null };
jest.mock("@/lib/habit/settings", () => {
  const actual = jest.requireActual("@/lib/habit/settings");
  return {
    ...actual,
    readHabitSettings: jest.fn(async () =>
      actual.parseHabitSettings(
        new Map<string, string>([
          ["habit_client_min", "1.0.22"],
          ...(mockHabit.reminderDevice
            ? ([["habit_reminder_device", mockHabit.reminderDevice]] as [string, string][])
            : []),
          ...(mockHabit.hijriOffset ? ([["habit_hijri_offset", mockHabit.hijriOffset]] as [string, string][]) : []),
        ]),
      ),
    ),
  };
});
// WP-29: the web push pieces this screen reads.
const mockWeb = {
  available: true,
  state: null as null | { userId: string; endpoint: string; sent: string | null },
  beats: [] as unknown[],
  user: "user-1" as string | null,
  permission: "default" as string,
  enableResult: "on" as string,
  keyId: "browser-key-01" as string | null,
  deviceListeners: new Set<() => void>(),
};
jest.mock("@/lib/notifications/web-push-load", () => ({
  webPushAvailable: () => mockWeb.available,
  readWebPushState: jest.fn(async () => mockWeb.state),
  enableWebPush: jest.fn(async () => mockWeb.enableResult),
  disableWebPush: jest.fn(async () => {}),
  subscribeWebPushChanged: () => () => {},
}));
jest.mock("@/lib/notifications/web-push-platform", () => ({
  webPushPlatform: { permission: () => mockWeb.permission },
}));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (select: (state: { user: { id: string } | null }) => unknown) =>
    select({ user: mockWeb.user ? { id: mockWeb.user } : null }),
}));
jest.mock("@/lib/engagement/devices", () => ({
  ...jest.requireActual("@/lib/engagement/devices"),
  readDeviceKeyId: jest.fn(async () => mockWeb.keyId),
  readHeartbeats: jest.fn(async () => mockWeb.beats),
  subscribeDeviceChanged: (listener: () => void) => {
    mockWeb.deviceListeners.add(listener);
    return () => mockWeb.deviceListeners.delete(listener);
  },
}));
jest.mock("@/lib/prayer/settings", () => ({ readPrayerLocation: jest.fn(async () => null) }));
jest.mock("@/components/notifications/PrayerTimesSetup", () => ({
  PrayerTimesSetup: () => null,
  CALCULATION_METHOD_LABEL_KEYS: {},
}));
jest.mock("@/components/ui/ResponsiveOverlay", () => ({
  ResponsiveOverlay: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
  ResponsiveSheet: () => null,
  OverlayHeader: () => null,
  OverlayBody: ({ children }: { children: ReactNode }) => children,
}));

type Root = { render: (node: ReactNode) => void; unmount: () => void };
const { createRoot } = jest.requireActual<{ createRoot: (container: Element) => Root }>("react-dom/client");
const { ReminderSettingsSection } =
  require("@/components/notifications/ReminderSettingsSection") as typeof import("@/components/notifications/ReminderSettingsSection");
const { strings } = jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings");
const en = strings.en;
const ar = strings.ar;
const load = jest.requireMock<{ enableWebPush: jest.Mock; disableWebPush: jest.Mock }>(
  "@/lib/notifications/web-push-load",
);
const { rescheduleReminders } = jest.requireMock<{ rescheduleReminders: jest.Mock }>("@/lib/notifications/schedule");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const today = () => new Intl.DateTimeFormat("en-CA").format(new Date());
const phone = () => ({ keyId: "phone-0001", date: today(), at: null, version: "1.0.25", platform: "android" });

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockWeb, {
    available: true,
    state: null,
    beats: [],
    user: "user-1",
    permission: "default",
    enableResult: "on",
    keyId: "browser-key-01",
  });
  mockWeb.deviceListeners.clear();
  mockHabit.reminderDevice = null;
  mockHabit.hijriOffset = null;
  mockSettings.uiLanguage = "en";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function show() {
  await act(async () => root.render(<ReminderSettingsSection />));
}
const switches = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('[role="switch"]')].filter((node) => node.getAttribute("aria-label") === name);

describe("web push in Settings > Reminders", () => {
  it("offers Get reminders in this browser with no phone in use, and turns it on", async () => {
    await show();
    const [row] = switches(en["set.webPush"]);
    expect(row).toBeDefined();
    expect(row!.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain(en.notifMasterHint);
    expect(host.textContent).toContain(en.notifWebNote);
    expect(host.textContent).toContain(en["set.webPushHint"]);
    expect(switches(en["set.reminderDevice"])).toEqual([]);
    await act(async () => row!.click());
    expect(load.enableWebPush).toHaveBeenCalledWith(mockDb, "user-1");
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);
  });

  it("shows the switch on a browser's first visit, once its first start writes the key ID (GR1-02)", async () => {
    // Settings is the first page: it reads before the heartbeat on start has made the key ID.
    mockWeb.keyId = null;
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    mockWeb.keyId = "browser-key-01";
    await act(async () => {
      for (const listener of mockWeb.deviceListeners) listener();
    });
    const [row] = switches(en["set.webPush"]);
    expect(row).toBeDefined();
    expect(row!.getAttribute("aria-checked")).toBe("false");
    // Unmounting stops listening.
    act(() => root.unmount());
    expect(mockWeb.deviceListeners.size).toBe(0);
    root = createRoot(host);
  });

  it("says Not synced yet until the server accepts a plan, and turns off", async () => {
    mockWeb.state = { userId: "user-1", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: null };
    await show();
    const [row] = switches(en["set.webPush"]);
    expect(row!.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain(en["set.webPush.pending"]);
    // The master switch no longer says nothing comes from a server, and the banner-only note goes
    // with it, since reminders now arrive by push (GR1-01).
    expect(host.textContent).not.toContain(en.notifMasterHint);
    expect(host.textContent).not.toContain(en.notifWebNote);
    await act(async () => row!.click());
    expect(load.disableWebPush).toHaveBeenCalledWith(mockDb, "user-1");
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);
  });

  it("reads Remind me on this device while a phone is in use, off until the browser is named", async () => {
    mockWeb.beats = [phone()];
    mockWeb.state = { userId: "user-1", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: "none" };
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    const [row] = switches(en["set.reminderDevice"]);
    expect(row!.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain(en["set.multiDevice"]);
    act(() => root.unmount());
    root = createRoot(host);
    mockHabit.reminderDevice = "browser";
    mockWeb.state = { userId: "user-1", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: "a".repeat(64) };
    await show();
    expect(switches(en["set.reminderDevice"])[0]!.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).not.toContain(en["set.webPush.pending"]);
  });

  it("says when the browser blocks notifications, in Arabic too", async () => {
    mockWeb.permission = "denied";
    mockSettings.uiLanguage = "ar" as "en";
    await show();
    expect(switches(ar["set.webPush"])).toHaveLength(1);
    expect(host.textContent).toContain(ar["set.webPush.blocked"]);
  });

  it("shows nothing signed out, without the server key, or for another account's state", async () => {
    mockWeb.user = null;
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    mockWeb.user = "user-1";
    mockWeb.available = false;
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    mockWeb.available = true;
    mockWeb.state = { userId: "user-2", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: "a".repeat(64) };
    await show();
    expect(switches(en["set.webPush"])[0]!.getAttribute("aria-checked")).toBe("false");
  });
});

describe("the Ramadan time row (GR1-01)", () => {
  afterEach(() => jest.useRealTimers());

  it("follows the adjusted Hijri date, as the Ramadan anchor and plan do (D-32)", async () => {
    // 7 Feb 2027 is 30 Sha'ban 1448 by Umm al-Qura; with the month begun a day earlier, 1 Ramadan.
    jest.useFakeTimers({ now: new Date(2027, 1, 7, 12), doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "queueMicrotask", "nextTick"] });
    await show();
    expect(host.textContent).not.toContain(en.notifRamadanTitle);
    act(() => root.unmount());
    root = createRoot(host);
    mockHabit.hijriOffset = "1";
    await show();
    expect(host.textContent).toContain(en.notifRamadanTitle);
  });
});

describe("the next reminder line while Settings stays open (B4R H5-a)", () => {
  const { previewReminders } = jest.requireMock<{ previewReminders: jest.Mock }>("@/lib/notifications/schedule");
  const { NEXT_REMINDER_RECHECK_MS } =
    require("@/components/notifications/ReminderSettingsSection") as typeof import("@/components/notifications/ReminderSettingsSection");

  afterEach(() => {
    previewReminders.mockImplementation(async () => ({ next: null }));
    jest.useRealTimers();
  });

  it("reads again once the named reminder is due, and keeps reading while Android still holds it", async () => {
    jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] });
    const start = new Date();
    start.setHours(10, 29, 0, 0);
    jest.setSystemTime(start);
    const date = new Intl.DateTimeFormat("en-CA").format(start);
    const slot = (hour: number, minute: number) => {
      const at = new Date(start);
      at.setHours(hour, minute, 0, 0);
      return { next: { at, localDate: date } };
    };
    // 10:30 is named until it posts; the read after it posts names 10:45.
    let posted = false;
    previewReminders.mockImplementation(async () => (posted ? slot(10, 45) : slot(10, 30)));
    await show();
    const reads = previewReminders.mock.calls.length;
    expect(reads).toBeGreaterThan(0);

    // Nothing is read again before the reminder is due.
    await act(async () => jest.advanceTimersByTime(59_000));
    expect(previewReminders.mock.calls.length).toBe(reads);

    // Due and still held by Android: read again, 30 s after its time.
    await act(async () => jest.advanceTimersByTime(1_000 + NEXT_REMINDER_RECHECK_MS));
    expect(previewReminders.mock.calls.length).toBe(reads + 1);

    // It posts: the next read, 30 s later, names the following reminder.
    posted = true;
    await act(async () => jest.advanceTimersByTime(NEXT_REMINDER_RECHECK_MS));
    expect(previewReminders.mock.calls.length).toBe(reads + 2);
    const before = previewReminders.mock.calls.length;
    // 10:45 is 15 minutes away: no read until then.
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(previewReminders.mock.calls.length).toBe(before);
  });
});
