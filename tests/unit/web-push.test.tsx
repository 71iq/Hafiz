import React from "react";
import crypto from "node:crypto";
import { act, render, renderHook, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import { Platform } from "react-native";
import ReminderRoute from "@/app/reminder";
import { putUserSetting } from "@/lib/database/user-settings";
import {
  BROWSER_REMINDER_DEVICE,
  browserMayRemind,
  heartbeatKey,
  heartbeatValue,
  isReminderDeviceOf,
  phoneOrTabletActive,
  type Heartbeat,
} from "@/lib/engagement/devices";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { DEVICE_KEY_ID_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { resetEntryRouteForTests } from "@/lib/navigation/entry-route";
import { planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";
import { loadReminderContext } from "@/lib/notifications/schedule";
import { poolOf, renderNotification, templateById } from "@/lib/notifications/templates";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { resetWebPushOpenForTests, useWebPushOpenRequests } from "@/lib/notifications/use-web-push";
import {
  isStakeLine,
  isVapidPublicKey,
  WEB_PUSH_MAX_ITEMS,
  webPushItems,
  webPushPlannerInput,
  webPushSlotAllowed,
} from "@/lib/notifications/web-push";
import {
  disableWebPush,
  enableWebPush,
  queueWebPushPlan,
  readWebPushState,
  releaseStaleWebPush,
  releaseWebPushFor,
} from "@/lib/notifications/web-push-load";
import { webPushPlatform } from "@/lib/notifications/web-push-platform";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { zonedClock } from "@/tests/jest/zoned-clock";

const mockEndpoint = "https://fcm.googleapis.com/fcm/send/fixture-endpoint";
const mockPlatform = {
  permission: "granted" as "granted" | "denied" | "default",
  subscription: null as { endpoint: string; keys: { p256dh: string; auth: string } } | null,
  unsubscribed: 0,
  onOpenRequest: jest.fn(),
};
const mockAccount = { userId: "user-1" as string | null };
const mockReplace = jest.fn();
let mockPathname = "/home";
let mockRootState: unknown;
const mockDb = {};
let mockReady = true;

jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  router: { push: jest.fn(), navigate: jest.fn(), dismissTo: jest.fn(), replace: jest.fn() },
  usePathname: () => mockPathname,
  useRootNavigationState: () => ({ key: "root-nav" }),
  useNavigationContainerRef: () => ({ getRootState: () => mockRootState }),
}));
jest.mock("@/lib/database/provider", () => ({
  useDatabaseStatus: () => ({ db: mockDb, isReady: mockReady, progress: null, error: null }),
}));
jest.mock("@/components/LoadingScreen", () => ({ LoadingScreen: () => null }));
jest.mock("@/lib/notifications/reminder-route", () => ({ resolveReminderHref: jest.fn() }));
jest.mock("@/lib/notifications/web-push-platform", () => ({
  webPushPlatform: {
    supported: () => true,
    permission: () => mockPlatform.permission,
    subscribe: async () => {
      if (mockPlatform.permission === "denied") return { ok: false, reason: "denied" };
      mockPlatform.permission = "granted";
      mockPlatform.subscription = { endpoint: mockEndpoint, keys: { p256dh: `B${"A".repeat(86)}`, auth: "Q".repeat(22) } };
      return { ok: true, subscription: mockPlatform.subscription };
    },
    current: async () => mockPlatform.subscription,
    unsubscribe: async () => {
      mockPlatform.unsubscribed += 1;
      mockPlatform.subscription = null;
    },
    onOpenRequest: jest.fn(() => () => {}),
  },
}));
jest.mock("@/lib/social/owner", () => ({
  captureSocialOwner: (userId: string) =>
    userId === mockAccount.userId
      ? {
          userId,
          isCurrent: () => mockAccount.userId === userId,
          requireCurrent: () => { if (mockAccount.userId !== userId) throw new Error("account_changed"); },
          accessToken: async () => `token-of-${userId}`,
        }
      : null,
}));
jest.mock("@/lib/supabase", () => ({
  ...jest.requireActual("@/lib/supabase"),
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "anon-key",
}));

const VAPID = Buffer.concat([Buffer.from([4]), crypto.randomBytes(64)]).toString("base64url");
const RIYADH = zonedClock("Asia/Riyadh");
const TODAY: LocalDate = "2026-11-12";
const originalOS = Platform.OS;
const origFetch = global.fetch;

type Call = { url: string; token: string; body: Record<string, unknown> };
let calls: Call[];
let fetchMode: "ok" | "offline" | "refused";
let serverEndpoint: string | null;

beforeEach(() => {
  jest.clearAllMocks();
  calls = [];
  fetchMode = "ok";
  serverEndpoint = null;
  mockPlatform.permission = "granted";
  mockPlatform.subscription = null;
  mockPlatform.unsubscribed = 0;
  mockAccount.userId = "user-1";
  mockReady = true;
  process.env.EXPO_PUBLIC_WEB_PUSH_VAPID_KEY = VAPID;
  Platform.OS = "web";
  global.fetch = jest.fn(async (url: string, init: { headers: Record<string, string>; body?: string }) => {
    if (fetchMode === "offline") throw new TypeError("Failed to fetch");
    if (url.startsWith("https://api.example.invalid/rest/v1/web_push_plan?")) {
      return { ok: fetchMode === "ok", json: async () => (serverEndpoint ? [{ endpoint: serverEndpoint }] : []) } as Response;
    }
    const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
    calls.push({ url, token: init.headers.Authorization, body });
    if (fetchMode === "ok" && body.action === "put") serverEndpoint = (body.subscription as { endpoint: string }).endpoint;
    if (fetchMode === "ok" && body.action === "delete") serverEndpoint = null;
    return { ok: fetchMode === "ok", json: async () => ({ ok: fetchMode === "ok" }) } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  Platform.OS = originalOS;
  global.fetch = origFetch;
  delete process.env.EXPO_PUBLIC_WEB_PUSH_VAPID_KEY;
});

describe("web push plan, VAPID shape & device arbitration (WP-29, D-59)", () => {
  const days = (statuses: Record<LocalDate, DayStatus>): HabitDay[] =>
    Object.entries(statuses).sort(([a], [b]) => (a < b ? -1 : 1)).map(([localDate, status]) => ({ localDate, status, fullMet: false }));
  const streak = (count: number, endOffset = -1): Record<LocalDate, DayStatus> =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [addDays(TODAY, endOffset - i), "done" as const]));
  const atStake = (): Record<LocalDate, DayStatus> => ({
    ...streak(5, -6), [addDays(TODAY, -5)]: "grace", [addDays(TODAY, -4)]: "grace", ...streak(3),
  });
  const makeInput = (o: Partial<PlannerInput> = {}): PlannerInput => ({
    now: RIYADH.at(TODAY, 3 * 60), clock: RIYADH,
    prefs: { ...DEFAULT_REMINDER_PREFS, types: { ...DEFAULT_REMINDER_PREFS.types, late_reminder: true, friday_kahf: true } },
    prayers: () => null, isRamadan: () => false, isRamadanStart: () => false,
    habit: { days: days(atStake()), pause: null }, minimum: { pages: 1, minutes: 5 }, weekStart: 1, backoff: 0,
    delivered: [], remindLater: null, facts: () => ({}), random: () => 0, showZayt: true, zaytTalks: true, ...o,
  });

  it("plans plain non-stake lines across 14 days in en/ar, skips done today, and validates VAPID key shape", () => {
    const base = makeInput();
    const native = planNotifications(base);
    const stake = native.slots.find((s) => isStakeLine(s.templateId));
    expect(stake).toBeDefined();
    expect(native.slots.some((s) => templateById(s.templateId) && poolOf(templateById(s.templateId)!) === "zayt")).toBe(true);
    expect(webPushSlotAllowed(stake!)).toBe(false);

    const web = planNotifications(webPushPlannerInput(base));
    const allowed = web.slots.filter(webPushSlotAllowed);
    expect(allowed.length).toBeGreaterThan(0);
    for (const slot of allowed) {
      const tpl = templateById(slot.templateId);
      expect(tpl && poolOf(tpl)).toBe("plain");
      expect(isStakeLine(slot.templateId)).toBe(false);
      expect(["wird_reminder", "streak_at_risk", "late_reminder", "friday_kahf", "comeback", "season"]).toContain(slot.type);
    }
    for (const language of ["en", "ar"] as const) {
      const items = webPushItems(web.slots, (s) => renderNotification(s, language, () => null), { now: base.now, today: TODAY, language });
      expect(items.length).toBe(allowed.length);
      for (const it of items) {
        expect(`${it.title} ${it.body}`).not.toMatch(/\d+-day streak|starts over|goes on hold|تبدأ من جديد|تُعلَّق/i);
        if (it.tag.startsWith("hafiz-friday_kahf")) expect([it.alt_title, it.alt_body]).toEqual([it.title, it.body]);
        else if (it.alt_title) expect(it.alt_body).toMatch(language === "en" ? /^Today's step: / : /^خطوة اليوم: /);
        expect(it.lang).toBe(language);
        expect(it.url).toMatch(/^(\/home|\/reminder|\/open\?surah=18&ayah=1)(?:[?&]icon=(wave|warm|eager|ready|shimmer))?$/);
        expect(it.url).toMatch(/^\/open\?surah=18&ayah=1$|icon=/);
        expect(it.tag).toMatch(/^hafiz-[a-z_]+-\d{4}-\d{2}-\d{2}$/);
      }
    }

    const thirty = makeInput({ habit: { days: days(streak(30)), pause: null } });
    const items30 = webPushItems(planNotifications(webPushPlannerInput(thirty)).slots, (s) => renderNotification(s, "en", () => null), { now: thirty.now, today: TODAY, language: "en" });
    expect(items30.length).toBeLessThanOrEqual(WEB_PUSH_MAX_ITEMS);
    expect(items30.at(-1)!.local_date > addDays(TODAY, 7)).toBe(true);
    expect(items30.every((i) => Date.parse(i.at) > thirty.now.getTime() && i.local_date < addDays(TODAY, 14))).toBe(true);
    expect([...items30].sort((a, b) => a.at.localeCompare(b.at))).toEqual(items30);

    const done = makeInput({ habit: { days: days({ ...streak(5), [TODAY]: "done" }), pause: null }, now: RIYADH.at(TODAY, 10 * 60) });
    expect(webPushItems(planNotifications(webPushPlannerInput(done)).slots, (s) => renderNotification(s, "en", () => null), { now: done.now, today: TODAY, language: "en" }).filter((i) => i.local_date === TODAY)).toEqual([]);

    expect(isVapidPublicKey(VAPID)).toBe(true);
    expect(isVapidPublicKey(Buffer.concat([Buffer.from([2]), crypto.randomBytes(64)]).toString("base64url"))).toBe(false);
    expect(isVapidPublicKey("short")).toBe(false);
    expect(isVapidPublicKey(undefined)).toBe(false);
  });

  it("arbitrates reminder ownership between browser and active/idle Android phones", () => {
    const beat = (keyId: string, date: LocalDate, platform: Heartbeat["platform"]): Heartbeat => ({ keyId, date, at: null, version: "1.0.25", platform });
    expect(browserMayRemind({ setting: null, beats: [], today: TODAY })).toBe(true);
    expect(browserMayRemind({ setting: null, beats: [beat("phone-0001", addDays(TODAY, -30), "android")], today: TODAY })).toBe(true);

    const phone = [beat("phone-0001", addDays(TODAY, -2), "android"), beat("browser-01", TODAY, "web")];
    expect(browserMayRemind({ setting: null, beats: phone, today: TODAY })).toBe(false);
    expect(browserMayRemind({ setting: "phone-0001", beats: phone, today: TODAY })).toBe(false);
    expect(browserMayRemind({ setting: BROWSER_REMINDER_DEVICE, beats: phone, today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: BROWSER_REMINDER_DEVICE, beats: phone, ownKeyId: "phone-0001", today: TODAY })).toBe(false);
    expect(isReminderDeviceOf({ setting: BROWSER_REMINDER_DEVICE, beats: [phone[0]!], ownKeyId: "phone-0001", today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: BROWSER_REMINDER_DEVICE, beats: phone, ownKeyId: "browser-01", today: TODAY, browser: true })).toBe(true);

    const idle = [beat("phone-0001", addDays(TODAY, -8), "android"), beat("browser-01", TODAY, "web")];
    for (const setting of ["phone-0001", null]) {
      expect(isReminderDeviceOf({ setting, beats: idle, ownKeyId: "phone-0001", today: TODAY })).toBe(true);
      expect(browserMayRemind({ setting, beats: idle, today: TODAY })).toBe(false);
    }
    expect(phoneOrTabletActive(idle, TODAY)).toBe(false);
    expect(phoneOrTabletActive([beat("phone-0001", addDays(TODAY, -6), "android")], TODAY)).toBe(true);
  });
});

describe("web push upload, picks, takeover & release (SQLite)", () => {
  let store: OutboxDatabase;
  const now = new Date();
  beforeEach(async () => {
    store = await openOutboxDatabase();
    await putUserSetting(store.db, DEVICE_KEY_ID_KEY, "browser-key-01");
  });
  afterEach(async () => { await store.close(); });

  const setting = (key: string) =>
    (store.sql.prepare("SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL").get(key) as { value: string } | undefined)?.value ?? null;
  const sync = async () => queueWebPushPlan(store.db, await loadReminderContext(store.db, { now }), now);
  const subCalls = () => calls.filter((c) => c.url === "https://api.example.invalid/functions/v1/web-push-subscribe");

  it("uploads once, logs accepted picks for 10-day rule, and re-uploads after server replacement/deletion", async () => {
    expect(await enableWebPush(store.db, "user-1")).toBe("on");
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBe(BROWSER_REMINDER_DEVICE);
    expect(await readWebPushState(store.db)).toEqual({ userId: "user-1", endpoint: mockEndpoint, sent: null });
    expect((store.sql.prepare("SELECT COUNT(*) AS n FROM engagement_log WHERE kind = 'pick'").get() as { n: number }).n).toBe(0);

    expect(await sync()).toBe("uploaded");
    const [put] = subCalls();
    expect(put!.token).toBe("Bearer token-of-user-1");
    expect(put!.body.action).toBe("put");
    expect(put!.body.subscription).toEqual(mockPlatform.subscription);
    const items = put!.body.instants as { at: string; local_date: string }[];
    expect(items.length).toBeGreaterThan(0);
    const accepted = (await readWebPushState(store.db))?.sent;
    expect(accepted).toMatch(/^[0-9a-f]{64}$/);

    const picks = store.sql.prepare("SELECT local_date, slot, key, data FROM engagement_log WHERE kind = 'pick' AND surface = 'notification' ORDER BY local_date").all() as { key: string; data: string }[];
    expect(picks.length).toBeGreaterThan(0);
    const instants = new Set(items.map((i) => i.at));
    for (const p of picks) {
      expect(instants.has(JSON.parse(p.data).shownAt)).toBe(true);
      expect(templateById(p.key)).toBeDefined();
    }
    store.sql.prepare("DELETE FROM engagement_log WHERE kind = 'pick'").run();
    expect(await sync()).toBe("unchanged");
    expect(subCalls()).toHaveLength(1);
    expect((store.sql.prepare("SELECT COUNT(*) AS n FROM engagement_log WHERE kind = 'pick'").get() as { n: number }).n).toBe(0);

    // Another browser replaced the row.
    serverEndpoint = "https://updates.push.services.mozilla.com/wpush/v2/other-browser";
    fetchMode = "refused";
    expect(await sync()).toBe("unchanged");
    expect((await readWebPushState(store.db))?.sent).toBe(accepted);
    fetchMode = "ok";
    const baseFetch = global.fetch;
    global.fetch = jest.fn(async (url: string, init: { headers: Record<string, string>; body?: string }) =>
      url.includes("/functions/v1/") ? Promise.reject(new TypeError("Failed to fetch")) : baseFetch(url, init as RequestInit),
    ) as unknown as typeof fetch;
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await sync()).toBe("failed");
    } finally {
      warnSpy.mockRestore();
    }
    expect((await readWebPushState(store.db))?.sent).toBeNull();
    global.fetch = baseFetch;
    calls = [];
    expect(await sync()).toBe("uploaded");
    expect(subCalls().map((c) => c.body.action)).toEqual(["put"]);
    expect(serverEndpoint).toBe(mockEndpoint);

    serverEndpoint = null;
    calls = [];
    expect(await sync()).toBe("uploaded");
    expect(serverEndpoint).toBe(mockEndpoint);
    calls = [];
    expect(await sync()).toBe("unchanged");
    expect(subCalls()).toHaveLength(0);
  });

  it("deletes plan when phone takes over, permission is revoked, disabled, or account signs out / changes", async () => {
    await enableWebPush(store.db, "user-1");
    await sync();
    const today = new Intl.DateTimeFormat("en-CA").format(now) as LocalDate;
    await putUserSetting(store.db, heartbeatKey("phone-0001"), heartbeatValue({ date: today, at: now.toISOString(), version: "1.0.25", platform: "android" }));
    await putUserSetting(store.db, HABIT_SETTING_KEYS.reminderDevice, "phone-0001");
    calls = [];
    expect(await sync()).toBe("deleted");
    expect(subCalls().map((c) => c.body)).toEqual([{ action: "delete" }]);
    expect(await sync()).toBe("unchanged");
    expect(subCalls()).toHaveLength(1);

    await enableWebPush(store.db, "user-1");
    await sync();
    mockPlatform.permission = "default";
    calls = [];
    expect(await sync()).toBe("revoked");
    expect(subCalls().map((c) => c.body)).toEqual([{ action: "delete" }]);
    expect(await readWebPushState(store.db)).toBeNull();
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBeNull();

    mockPlatform.permission = "granted";
    await enableWebPush(store.db, "user-1");
    await sync();
    calls = [];
    await disableWebPush(store.db, "user-1");
    expect(subCalls().map((c) => [c.token, c.body])).toEqual([["Bearer token-of-user-1", { action: "delete" }]]);
    expect(mockPlatform.unsubscribed).toBe(1);
    expect(await readWebPushState(store.db)).toBeNull();
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBeNull();

    await enableWebPush(store.db, "user-1");
    await sync();
    calls = [];
    mockAccount.userId = null;
    await releaseWebPushFor(store.db, "user-2", "token-of-user-2");
    expect(calls).toEqual([]);
    await releaseWebPushFor(store.db, "user-1", "old-session-token");
    expect(subCalls().map((c) => [c.token, c.body])).toEqual([["Bearer old-session-token", { action: "delete" }]]);
    expect(mockPlatform.unsubscribed).toBe(2);
    expect(await readWebPushState(store.db)).toBeNull();
    expect(await sync()).toBe("off");
  });

  it("releases stale account state, retries after offline, blocks denied permission, and no-ops off web", async () => {
    await enableWebPush(store.db, "user-1");
    await releaseStaleWebPush(store.db, "user-1");
    expect(await readWebPushState(store.db)).not.toBeNull();
    await releaseStaleWebPush(store.db, "user-3");
    expect(await readWebPushState(store.db)).toBeNull();
    expect(mockPlatform.unsubscribed).toBe(1);

    await enableWebPush(store.db, "user-1");
    fetchMode = "offline";
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await sync()).toBe("failed");
    } finally {
      warnSpy.mockRestore();
    }
    expect((await readWebPushState(store.db))?.sent).toBeNull();
    fetchMode = "ok";
    expect(await sync()).toBe("uploaded");

    await disableWebPush(store.db, "user-1");
    calls = [];
    mockPlatform.permission = "denied";
    expect(await enableWebPush(store.db, "user-1")).toBe("denied");
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBeNull();
    Platform.OS = "android";
    expect(await sync()).toBe("off");
    expect(calls).toEqual([]);
  });
});

describe("/reminder route & open-tab tap routing (GR1-05, REMIND-05, GR2-03)", () => {
  const REVIEW = { pathname: "/hifz/review" } as const;
  const tabs = { key: "tabs-1", name: "(tabs)" };
  const rootWith = (...routes: { key: string; name: string; params?: object }[]) => ({
    index: 0,
    routes: [{ key: "expo-root", name: "__root", state: { key: "root", index: routes.length - 1, routes } }],
  });

  beforeEach(() => {
    resetEntryRouteForTests();
    resetWebPushOpenForTests();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(resolveReminderHref).mockResolvedValue(REVIEW as never);
  });
  afterEach(() => jest.restoreAllMocks());

  async function tap(pathname: string, root: unknown, path = "/reminder") {
    mockPathname = pathname;
    mockRootState = root;
    let open: (p: string) => void = () => {};
    jest.mocked(webPushPlatform.onOpenRequest).mockImplementation((h) => { open = h; return () => {}; });
    const hook = renderHook(() => useWebPushOpenRequests());
    await act(async () => { open(path); });
    return hook;
  }

  it("replaces /reminder with resolved step or falls back to Home on read error", async () => {
    const ok = render(<ReminderRoute />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith(REVIEW));
    expect(resolveReminderHref).toHaveBeenCalledWith(mockDb, "wird");
    ok.unmount();

    mockReplace.mockClear();
    jest.mocked(resolveReminderHref).mockRejectedValueOnce(new Error("synthetic read failure"));
    render(<ReminderRoute />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home"));
  });

  it("routes open-tab taps: pushes from tabs, skips onboarding/setup, dismisses reader, and opens non-reminder links directly", async () => {
    (await tap("/home", rootWith(tabs))).unmount();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REVIEW));
    expect(router.push).not.toHaveBeenCalledWith("/reminder");

    for (const pathname of ["/onboarding", "/hifz/setup"]) {
      jest.clearAllMocks();
      resetEntryRouteForTests();
      resetWebPushOpenForTests();
      jest.mocked(resolveReminderHref).mockResolvedValue(REVIEW as never);
      (await tap(pathname, rootWith(tabs, { key: "flow-1", name: pathname.slice(1) }))).unmount();
      await act(async () => {});
      expect(resolveReminderHref).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
      expect(router.dismissTo).not.toHaveBeenCalled();
    }

    jest.clearAllMocks();
    resetEntryRouteForTests();
    resetWebPushOpenForTests();
    jest.mocked(resolveReminderHref).mockResolvedValue(REVIEW as never);
    (await tap("/surah/67", rootWith(tabs, { key: "reader-1", name: "surah/[id]" }))).unmount();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REVIEW));
    expect(router.dismissTo).toHaveBeenCalledWith("/(tabs)/home");

    jest.clearAllMocks();
    resetEntryRouteForTests();
    resetWebPushOpenForTests();
    (await tap("/hifz/review", rootWith(tabs), "/open?surah=18&ayah=1")).unmount();
    expect(router.push).toHaveBeenCalledWith("/open?surah=18&ayah=1");
    expect(resolveReminderHref).not.toHaveBeenCalled();
  });

  it("retains pre-ready open request across remount, opens once ready, and acknowledges it", async () => {
    mockPathname = "/home";
    mockRootState = rootWith(tabs);
    mockReady = false;
    let open: (p: string, done?: () => void) => void = () => {};
    jest.mocked(webPushPlatform.onOpenRequest).mockImplementation((h) => { open = h; return () => {}; });
    const done = jest.fn();
    const first = renderHook(() => useWebPushOpenRequests());
    await act(async () => { open("/reminder", done); });
    expect(resolveReminderHref).not.toHaveBeenCalled();
    first.unmount();

    const second = renderHook(() => useWebPushOpenRequests());
    expect(done).not.toHaveBeenCalled();
    mockReady = true;
    second.rerender({});
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REVIEW));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    second.rerender({});
    await act(async () => {});
    expect(router.push).toHaveBeenCalledTimes(1);
  });
});
