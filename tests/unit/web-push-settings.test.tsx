/**
 * @jest-environment jsdom
 */
import React, { act, type ReactNode } from "react";

jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));

const mockSettings = {
  uiLanguage: "en" as const, isRTL: false, isDark: false, themeColors: { surfaceHigh: "#ddd" },
  theme: "white", systemTheme: "white", themeSurface: "#fff", fontSizeIndex: 2,
  quranFontStyle: "v4", quranRenderFontStyle: "v4", quranMarkerStyle: "auto", tafseerSource: "muyassar", markSimilarVerses: true,
  setTheme: jest.fn(), setFontSizeIndex: jest.fn(), setQuranFontStyle: jest.fn(), setQuranMarkerStyle: jest.fn(), setMarkSimilarVerses: jest.fn(), setTafseerSource: jest.fn(),
};
jest.mock("@/lib/settings/context", () => ({ FONT_SIZE_STEPS: [14, 16, 18, 20, 22], useSettings: () => mockSettings }));
const mockDb = {};
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/notifications/settings", () => ({
  readLocalSetting: jest.fn(async () => null),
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
          ...(mockHabit.reminderDevice ? ([["habit_reminder_device", mockHabit.reminderDevice]] as [string, string][]) : []),
          ...(mockHabit.hijriOffset ? ([["habit_hijri_offset", mockHabit.hijriOffset]] as [string, string][]) : []),
        ]),
      ),
    ),
  };
});
const mockWeb = {
  available: true, state: null as null | { userId: string; endpoint: string; sent: string | null },
  beats: [] as unknown[], user: "user-1" as string | null, permission: "default" as string,
  enableResult: "on" as string, keyId: "browser-key-01" as string | null, deviceListeners: new Set<() => void>(),
};
jest.mock("@/lib/notifications/web-push-load", () => ({
  webPushAvailable: () => mockWeb.available,
  readWebPushState: jest.fn(async () => mockWeb.state),
  enableWebPush: jest.fn(async () => mockWeb.enableResult),
  disableWebPush: jest.fn(async () => {}),
  subscribeWebPushChanged: () => () => {},
}));
jest.mock("@/lib/notifications/web-push-platform", () => ({ webPushPlatform: { permission: () => mockWeb.permission } }));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (select: (state: { user: { id: string } | null }) => unknown) => select({ user: mockWeb.user ? { id: mockWeb.user } : null }),
}));
jest.mock("@/lib/engagement/devices", () => ({
  ...jest.requireActual("@/lib/engagement/devices"),
  readDeviceKeyId: jest.fn(async () => mockWeb.keyId),
  readHeartbeats: jest.fn(async () => mockWeb.beats),
  subscribeDeviceChanged: (l: () => void) => { mockWeb.deviceListeners.add(l); return () => mockWeb.deviceListeners.delete(l); },
}));
jest.mock("@/lib/prayer/settings", () => ({ readPrayerLocation: jest.fn(async () => null) }));
jest.mock("@/components/notifications/PrayerTimesSetup", () => ({ PrayerTimesSetup: () => null, CALCULATION_METHOD_LABEL_KEYS: {} }));
jest.mock("@/components/ui/ResponsiveOverlay", () => ({
  ResponsiveOverlay: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
  ResponsiveSheet: () => null,
  OverlayHeader: () => null,
  OverlayBody: ({ children }: { children: ReactNode }) => children,
}));

type Root = { render: (node: ReactNode) => void; unmount: () => void };
const { createRoot } = jest.requireActual<{ createRoot: (c: Element) => Root }>("react-dom/client");
const { ReminderSettingsSection, NEXT_REMINDER_RECHECK_MS } =
  require("@/components/notifications/ReminderSettingsSection") as typeof import("@/components/notifications/ReminderSettingsSection");
const { strings } = jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings");
const en = strings.en;
const ar = strings.ar;
const load = jest.requireMock<{ enableWebPush: jest.Mock; disableWebPush: jest.Mock }>("@/lib/notifications/web-push-load");
const { previewReminders, rescheduleReminders } = jest.requireMock<{ previewReminders: jest.Mock; rescheduleReminders: jest.Mock }>("@/lib/notifications/schedule");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const today = () => new Intl.DateTimeFormat("en-CA").format(new Date());
const phone = () => ({ keyId: "phone-0001", date: today(), at: null, version: "1.0.25", platform: "android" });
const show = () => act(async () => { root.render(<ReminderSettingsSection />); });
const remount = () => { act(() => { root.unmount(); }); root = createRoot(host); };
const switches = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('[role="switch"]')].filter((n) => n.getAttribute("aria-label") === name);

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockWeb, { available: true, state: null, beats: [], user: "user-1", permission: "default", enableResult: "on", keyId: "browser-key-01" });
  mockWeb.deviceListeners.clear();
  mockHabit.reminderDevice = null;
  mockHabit.hijriOffset = null;
  mockSettings.uiLanguage = "en";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => { root.unmount(); });
  host.remove();
});

describe("web push in Settings > Reminders (WP-29, GR1-01, GR1-02)", () => {
  it("toggles web push on/off, updates copy while pending, and appears once first-visit key ID arrives", async () => {
    await show();
    const [row] = switches(en["set.webPush"]);
    expect(row!.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain(en.notifMasterHint);
    expect(host.textContent).toContain(en.notifWebNote);
    expect(host.textContent).toContain(en["set.webPushHint"]);
    expect(switches(en["set.reminderDevice"])).toEqual([]);
    await act(async () => { row!.click(); });
    expect(load.enableWebPush).toHaveBeenCalledWith(mockDb, "user-1");
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);

    remount();
    mockWeb.keyId = null;
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    mockWeb.keyId = "browser-key-01";
    await act(async () => { for (const l of mockWeb.deviceListeners) l(); });
    expect(switches(en["set.webPush"])[0]!.getAttribute("aria-checked")).toBe("false");
    remount();
    expect(mockWeb.deviceListeners.size).toBe(0);

    rescheduleReminders.mockClear();
    mockWeb.state = { userId: "user-1", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: null };
    await show();
    const [pending] = switches(en["set.webPush"]);
    expect(pending!.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain(en["set.webPush.pending"]);
    expect(host.textContent).not.toContain(en.notifMasterHint);
    expect(host.textContent).not.toContain(en.notifWebNote);
    await act(async () => { pending!.click(); });
    expect(load.disableWebPush).toHaveBeenCalledWith(mockDb, "user-1");
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);
  });

  it("adapts label to multi-device phone, Arabic blocked state, and hides when signed out / unavailable / foreign account", async () => {
    mockWeb.beats = [phone()];
    mockWeb.state = { userId: "user-1", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: "none" };
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    expect(switches(en["set.reminderDevice"])[0]!.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain(en["set.multiDevice"]);
    remount();
    mockHabit.reminderDevice = "browser";
    mockWeb.state = { userId: "user-1", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: "a".repeat(64) };
    await show();
    expect(switches(en["set.reminderDevice"])[0]!.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).not.toContain(en["set.webPush.pending"]);

    remount();
    mockWeb.beats = [];
    mockHabit.reminderDevice = null;
    mockWeb.state = null;
    mockWeb.permission = "denied";
    mockSettings.uiLanguage = "ar" as "en";
    await show();
    expect(switches(ar["set.webPush"])).toHaveLength(1);
    expect(host.textContent).toContain(ar["set.webPush.blocked"]);

    remount();
    mockSettings.uiLanguage = "en";
    mockWeb.permission = "default";
    mockWeb.user = null;
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    remount();
    mockWeb.user = "user-1";
    mockWeb.available = false;
    await show();
    expect(switches(en["set.webPush"])).toEqual([]);
    remount();
    mockWeb.available = true;
    mockWeb.state = { userId: "user-2", endpoint: "https://fcm.googleapis.com/fcm/send/x", sent: "a".repeat(64) };
    await show();
    expect(switches(en["set.webPush"])[0]!.getAttribute("aria-checked")).toBe("false");
  });
});

describe("Ramadan row (D-32) & next-reminder recheck (B4R H5-a)", () => {
  afterEach(() => {
    previewReminders.mockImplementation(async () => ({ next: null }));
    jest.useRealTimers();
  });

  it("shows the Ramadan row according to adjusted Hijri offset", async () => {
    jest.useFakeTimers({ now: new Date(2027, 1, 7, 12), doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "queueMicrotask", "nextTick"] });
    await show();
    expect(host.textContent).not.toContain(en.notifRamadanTitle);
    remount();
    mockHabit.hijriOffset = "1";
    await show();
    expect(host.textContent).toContain(en.notifRamadanTitle);
  });

  it("re-reads preview once due and every recheck interval until Android posts it", async () => {
    jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] });
    const start = new Date();
    start.setHours(10, 29, 0, 0);
    jest.setSystemTime(start);
    const date = new Intl.DateTimeFormat("en-CA").format(start);
    const slot = (h: number, m: number) => {
      const at = new Date(start);
      at.setHours(h, m, 0, 0);
      return { next: { at, localDate: date } };
    };
    let posted = false;
    previewReminders.mockImplementation(async () => (posted ? slot(10, 45) : slot(10, 30)));
    await show();
    const reads = previewReminders.mock.calls.length;
    expect(reads).toBeGreaterThan(0);

    await act(async () => { jest.advanceTimersByTime(59_000); });
    expect(previewReminders.mock.calls.length).toBe(reads);
    await act(async () => { jest.advanceTimersByTime(1_000 + NEXT_REMINDER_RECHECK_MS); });
    expect(previewReminders.mock.calls.length).toBe(reads + 1);
    posted = true;
    await act(async () => { jest.advanceTimersByTime(NEXT_REMINDER_RECHECK_MS); });
    expect(previewReminders.mock.calls.length).toBe(reads + 2);
    const before = previewReminders.mock.calls.length;
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(previewReminders.mock.calls.length).toBe(before);
  });
});
