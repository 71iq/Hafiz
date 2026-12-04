import crypto from "node:crypto";
import { Platform } from "react-native";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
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
import { DEVICE_KEY_ID_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";
import { planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { loadReminderContext } from "@/lib/notifications/schedule";
import { renderNotification, templateById, poolOf } from "@/lib/notifications/templates";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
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
import { zonedClock } from "@/tests/jest/zoned-clock";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * WP-29 (engagement spec v4, 3.15, D-41, D-59): web push on the browser's side. The plan holds plain
 * lines only, never a stake line; it goes up after a web replan, unchanged plans are not resent, and
 * no plan stays on the server while a phone or tablet holds the reminders. Turning web push off, the
 * browser withdrawing permission and the account leaving the browser all delete it.
 */
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/fixture-endpoint";
const mockPlatform = {
  permission: "granted" as "granted" | "denied" | "default",
  subscription: null as { endpoint: string; keys: { p256dh: string; auth: string } } | null,
  unsubscribed: 0,
};
jest.mock("@/lib/notifications/web-push-platform", () => ({
  webPushPlatform: {
    supported: () => true,
    permission: () => mockPlatform.permission,
    subscribe: async () => {
      if (mockPlatform.permission === "denied") return { ok: false, reason: "denied" };
      mockPlatform.permission = "granted";
      mockPlatform.subscription = { endpoint: ENDPOINT, keys: { p256dh: `B${"A".repeat(86)}`, auth: "Q".repeat(22) } };
      return { ok: true, subscription: mockPlatform.subscription };
    },
    current: async () => mockPlatform.subscription,
    unsubscribe: async () => {
      mockPlatform.unsubscribed += 1;
      mockPlatform.subscription = null;
    },
  },
}));
const mockAccount = { userId: "user-1" as string | null };
jest.mock("@/lib/social/owner", () => ({
  captureSocialOwner: (userId: string) =>
    userId === mockAccount.userId
      ? {
          userId,
          isCurrent: () => mockAccount.userId === userId,
          requireCurrent: () => {
            if (mockAccount.userId !== userId) throw new Error("account_changed");
          },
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

type Call = { url: string; token: string; body: Record<string, unknown> };
let calls: Call[];
let fetchMode: "ok" | "offline" | "refused";
/** The server's one plan row for the account, as web_push_put and web_push_delete leave it. */
let serverEndpoint: string | null;
const originalOS = Platform.OS;

beforeEach(() => {
  calls = [];
  fetchMode = "ok";
  serverEndpoint = null;
  mockPlatform.permission = "granted";
  mockPlatform.subscription = null;
  mockPlatform.unsubscribed = 0;
  mockAccount.userId = "user-1";
  process.env.EXPO_PUBLIC_WEB_PUSH_VAPID_KEY = VAPID;
  Platform.OS = "web";
  global.fetch = jest.fn(async (url: string, init: { headers: Record<string, string>; body?: string }) => {
    if (fetchMode === "offline") throw new TypeError("Failed to fetch");
    if (url.startsWith("https://api.example.invalid/rest/v1/web_push_plan?")) {
      // The owner SELECT of the account's plan.
      const rows = serverEndpoint ? [{ endpoint: serverEndpoint }] : [];
      return { ok: fetchMode === "ok", json: async () => rows } as Response;
    }
    const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
    calls.push({ url, token: init.headers.Authorization, body });
    if (fetchMode === "ok" && body.action === "put")
      serverEndpoint = (body.subscription as { endpoint: string }).endpoint;
    if (fetchMode === "ok" && body.action === "delete") serverEndpoint = null;
    return { ok: fetchMode === "ok", json: async () => ({ ok: fetchMode === "ok" }) } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  Platform.OS = originalOS;
  delete process.env.EXPO_PUBLIC_WEB_PUSH_VAPID_KEY;
});

// ─── The plan's contents ─────────────────────────────────────────────────────

function days(statuses: Record<LocalDate, DayStatus>): HabitDay[] {
  return Object.entries(statuses)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([localDate, status]) => ({ localDate, status, fullMet: false }));
}
function streak(count: number, endOffset = -1): Record<LocalDate, DayStatus> {
  const result: Record<LocalDate, DayStatus> = {};
  for (let i = 0; i < count; i += 1) result[addDays(TODAY, endOffset - i)] = "done";
  return result;
}
/** A run of 10 with no grace day left: tonight the streak itself is at stake (D-33). */
function atStake(): Record<LocalDate, DayStatus> {
  return { ...streak(5, -6), [addDays(TODAY, -5)]: "grace", [addDays(TODAY, -4)]: "grace", ...streak(3) };
}
function input(overrides: Partial<PlannerInput> = {}): PlannerInput {
  return {
    now: RIYADH.at(TODAY, 3 * 60),
    clock: RIYADH,
    prefs: {
      ...DEFAULT_REMINDER_PREFS,
      types: { ...DEFAULT_REMINDER_PREFS.types, late_reminder: true, friday_kahf: true },
    },
    prayers: () => null,
    isRamadan: () => false,
    isRamadanStart: () => false,
    habit: { days: days(atStake()), pause: null },
    minimum: { pages: 1, minutes: 5 },
    weekStart: 1,
    backoff: 0,
    delivered: [],
    remindLater: null,
    facts: () => ({}),
    random: () => 0,
    showZayt: true,
    zaytTalks: true,
    ...overrides,
  };
}

describe("the web push plan", () => {
  it("holds plain lines only and no stake line, even on a stake evening with Zayt talking", () => {
    const base = input();
    const native = planNotifications(base);
    // The same state on a phone plans a streak stake and Zayt's lines, so the test can tell.
    const stake = native.slots.find((slot) => isStakeLine(slot.templateId));
    expect(stake).toBeDefined();
    expect(
      native.slots.some((slot) => templateById(slot.templateId) && poolOf(templateById(slot.templateId)!) === "zayt"),
    ).toBe(true);
    expect(webPushSlotAllowed(stake!)).toBe(false);

    const web = planNotifications(webPushPlannerInput(base));
    const allowed = web.slots.filter(webPushSlotAllowed);
    expect(allowed.length).toBeGreaterThan(0);
    for (const slot of allowed) {
      const template = templateById(slot.templateId);
      expect(template && poolOf(template)).toBe("plain");
      expect(isStakeLine(slot.templateId)).toBe(false);
      expect(["wird_reminder", "streak_at_risk", "late_reminder", "friday_kahf", "comeback", "season"]).toContain(
        slot.type,
      );
    }
    for (const language of ["en", "ar"] as const) {
      const items = webPushItems(web.slots, (slot) => renderNotification(slot, language, () => null), {
        now: base.now,
        today: TODAY,
        language,
      });
      expect(items.length).toBe(allowed.length);
      for (const item of items) {
        // No stake: no streak count in the title, no "starts over" or "goes on hold" (8.2.5, 8.2.6).
        expect(`${item.title} ${item.body}`).not.toMatch(
          /\d+-day streak|starts over|goes on hold|تبدأ من جديد|تُعلَّق/i,
        );
        // The steady text names today's minimum, or keeps al-Kahf's own; a season line has none.
        if (item.tag.startsWith("hafiz-friday_kahf"))
          expect([item.alt_title, item.alt_body]).toEqual([item.title, item.body]);
        else if (item.alt_title)
          expect(item.alt_body).toMatch(language === "en" ? /^Today's minimum: / : /^الحد الأدنى اليوم: /);
        expect(item.lang).toBe(language);
        // GR1-05: a wird reminder opens /reminder, which resolves the step on the device, with Zayt's
        // still for the slot named on the link; al-Kahf opens 18:1 with no Zayt.
        expect(item.url).toMatch(
          /^(\/home|\/reminder|\/open\?surah=18&ayah=1)(?:[?&]icon=(wave|warm|eager|ready|shimmer))?$/,
        );
        expect(item.url).toMatch(/^\/open\?surah=18&ayah=1$|icon=/);
        expect(item.tag).toMatch(/^hafiz-[a-z_]+-\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  it("covers the next 14 days from now, earliest first, within the server's limit", () => {
    const base = input({ habit: { days: days(streak(30)), pause: null } });
    const web = planNotifications(webPushPlannerInput(base));
    const items = webPushItems(web.slots, (slot) => renderNotification(slot, "en", () => null), {
      now: base.now,
      today: TODAY,
      language: "en",
    });
    expect(items.length).toBeLessThanOrEqual(WEB_PUSH_MAX_ITEMS);
    // The forecast runs past the first week: later dates hold the comeback notes a missed run brings.
    expect(items[items.length - 1]!.local_date > addDays(TODAY, 7)).toBe(true);
    expect(items.every((item) => Date.parse(item.at) > base.now.getTime())).toBe(true);
    expect(items.every((item) => item.local_date < addDays(TODAY, 14))).toBe(true);
    expect([...items].sort((a, b) => a.at.localeCompare(b.at))).toEqual(items);
  });

  it("plans nothing more for a day already done", () => {
    const base = input({
      habit: { days: days({ ...streak(5), [TODAY]: "done" }), pause: null },
      now: RIYADH.at(TODAY, 10 * 60),
    });
    const items = webPushItems(
      planNotifications(webPushPlannerInput(base)).slots,
      (slot) => renderNotification(slot, "en", () => null),
      {
        now: base.now,
        today: TODAY,
        language: "en",
      },
    );
    expect(items.filter((item) => item.local_date === TODAY)).toEqual([]);
  });

  it("checks the server's public key shape", () => {
    expect(isVapidPublicKey(VAPID)).toBe(true);
    expect(isVapidPublicKey(Buffer.concat([Buffer.from([2]), crypto.randomBytes(64)]).toString("base64url"))).toBe(
      false,
    );
    expect(isVapidPublicKey("short")).toBe(false);
    expect(isVapidPublicKey(undefined)).toBe(false);
  });
});

// ─── Which device reminds ────────────────────────────────────────────────────

describe("the browser as the reminder device (D-59)", () => {
  const beat = (keyId: string, date: LocalDate, platform: Heartbeat["platform"]): Heartbeat => ({
    keyId,
    date,
    at: null,
    version: "1.0.25",
    platform,
  });

  it("may remind only while no phone or tablet would plan the reminders, or when named", () => {
    expect(browserMayRemind({ setting: null, beats: [], today: TODAY })).toBe(true);
    // A phone last seen 30 days ago is pruned; the browser may remind.
    expect(
      browserMayRemind({ setting: null, beats: [beat("phone-0001", addDays(TODAY, -30), "android")], today: TODAY }),
    ).toBe(true);
    const phone = [beat("phone-0001", addDays(TODAY, -2), "android"), beat("browser-01", TODAY, "web")];
    expect(browserMayRemind({ setting: null, beats: phone, today: TODAY })).toBe(false);
    expect(browserMayRemind({ setting: "phone-0001", beats: phone, today: TODAY })).toBe(false);
    expect(browserMayRemind({ setting: BROWSER_REMINDER_DEVICE, beats: phone, today: TODAY })).toBe(true);
    // While the browser holds them, the phone plans no wird reminder; when the browser is gone, it does.
    expect(
      isReminderDeviceOf({ setting: BROWSER_REMINDER_DEVICE, beats: phone, ownKeyId: "phone-0001", today: TODAY }),
    ).toBe(false);
    expect(
      isReminderDeviceOf({
        setting: BROWSER_REMINDER_DEVICE,
        beats: [phone[0]!],
        ownKeyId: "phone-0001",
        today: TODAY,
      }),
    ).toBe(true);
    // The browser itself plans them then, for its banner and its plan.
    expect(
      isReminderDeviceOf({
        setting: BROWSER_REMINDER_DEVICE,
        beats: phone,
        ownKeyId: "browser-01",
        today: TODAY,
        browser: true,
      }),
    ).toBe(true);
  });

  it("agrees with the phone for a phone not opened for 8 days, which still plans from background work", () => {
    const idle = [beat("phone-0001", addDays(TODAY, -8), "android"), beat("browser-01", TODAY, "web")];
    for (const setting of ["phone-0001", null]) {
      // The phone is still the reminder device, so the browser must not upload a plan.
      expect(isReminderDeviceOf({ setting, beats: idle, ownKeyId: "phone-0001", today: TODAY })).toBe(true);
      expect(browserMayRemind({ setting, beats: idle, today: TODAY })).toBe(false);
    }
    // The label still follows D-41's 7 days: no phone opened this week.
    expect(phoneOrTabletActive(idle, TODAY)).toBe(false);
    expect(phoneOrTabletActive([beat("phone-0001", addDays(TODAY, -6), "android")], TODAY)).toBe(true);
  });
});

// ─── Upload and deletion ─────────────────────────────────────────────────────

describe("the browser's upload", () => {
  let store: OutboxDatabase;
  const now = new Date();

  beforeEach(async () => {
    store = await openOutboxDatabase();
    await putUserSetting(store.db, DEVICE_KEY_ID_KEY, "browser-key-01");
  });
  afterEach(async () => {
    await store.close();
  });

  const setting = (key: string) =>
    (
      store.sql.prepare("SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL").get(key) as
        | { value: string }
        | undefined
    )?.value ?? null;
  const sync = async () => queueWebPushPlan(store.db, await loadReminderContext(store.db, { now }), now);
  const subscribeCalls = () =>
    calls.filter((call) => call.url === "https://api.example.invalid/functions/v1/web-push-subscribe");

  it("turns on for this account, names the browser and uploads the plan once", async () => {
    expect(await enableWebPush(store.db, "user-1")).toBe("on");
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBe(BROWSER_REMINDER_DEVICE);
    expect(await readWebPushState(store.db)).toEqual({ userId: "user-1", endpoint: ENDPOINT, sent: null });

    expect(await sync()).toBe("uploaded");
    const [put] = subscribeCalls();
    expect(put!.token).toBe("Bearer token-of-user-1");
    expect(put!.body.action).toBe("put");
    expect(put!.body.subscription).toEqual(mockPlatform.subscription);
    expect((put!.body.instants as unknown[]).length).toBeGreaterThan(0);
    expect((await readWebPushState(store.db))?.sent).toMatch(/^[0-9a-f]{64}$/);
    // The same plan is not sent again.
    expect(await sync()).toBe("unchanged");
    expect(subscribeCalls()).toHaveLength(1);
  });

  it("stores the uploaded lines as notification picks on their instants, so the 10-day rule sees them (GR1-05)", async () => {
    await enableWebPush(store.db, "user-1");
    const before = store.sql.prepare("SELECT COUNT(*) AS n FROM engagement_log WHERE kind = 'pick'").get() as {
      n: number;
    };
    expect(before.n).toBe(0);
    expect(await sync()).toBe("uploaded");
    const [put] = subscribeCalls();
    const items = put!.body.instants as { at: string; local_date: string }[];
    const picks = store.sql
      .prepare(
        "SELECT local_date, slot, key, data FROM engagement_log WHERE kind = 'pick' AND surface = 'notification' ORDER BY local_date",
      )
      .all() as { local_date: string; slot: string; key: string; data: string }[];
    expect(picks.length).toBeGreaterThan(0);
    // One pick per date and type, each at an uploaded item's instant, with a known template.
    const instants = new Set(items.map((item) => item.at));
    for (const pick of picks) {
      expect(instants.has(JSON.parse(pick.data).shownAt)).toBe(true);
      expect(templateById(pick.key)).toBeDefined();
    }
    // Picks are stored only with an upload the server accepted: an unchanged plan sends and stores nothing.
    store.sql.prepare("DELETE FROM engagement_log WHERE kind = 'pick'").run();
    expect(await sync()).toBe("unchanged");
    expect(
      (store.sql.prepare("SELECT COUNT(*) AS n FROM engagement_log WHERE kind = 'pick'").get() as { n: number }).n,
    ).toBe(0);
  });

  it("keeps no web plan while an Android phone is the reminder device", async () => {
    await enableWebPush(store.db, "user-1");
    await sync();
    const today = new Intl.DateTimeFormat("en-CA").format(now) as LocalDate;
    await putUserSetting(
      store.db,
      heartbeatKey("phone-0001"),
      heartbeatValue({ date: today, at: now.toISOString(), version: "1.0.25", platform: "android" }),
    );
    // "Remind me on this device" on the phone named it.
    await putUserSetting(store.db, HABIT_SETTING_KEYS.reminderDevice, "phone-0001");
    calls = [];
    expect(await sync()).toBe("deleted");
    expect(subscribeCalls().map((call) => call.body)).toEqual([{ action: "delete" }]);
    expect(await sync()).toBe("unchanged");
    expect(subscribeCalls()).toHaveLength(1);
  });

  it("uploads again when another browser of the account replaced or deleted the plan", async () => {
    await enableWebPush(store.db, "user-1");
    expect(await sync()).toBe("uploaded");
    const accepted = (await readWebPushState(store.db))?.sent;
    // A second browser turned web push on: its put replaced the account's one plan.
    serverEndpoint = "https://updates.push.services.mozilla.com/wpush/v2/other-browser";
    // While the server cannot answer, nothing changes.
    fetchMode = "refused";
    expect(await sync()).toBe("unchanged");
    expect((await readWebPushState(store.db))?.sent).toBe(accepted);
    // Offline the put fails, and Settings shows "Not synced yet" instead of on and synced.
    fetchMode = "ok";
    const realFetch = global.fetch;
    global.fetch = jest.fn(async (url: string, init: { headers: Record<string, string>; body?: string }) =>
      url.includes("/functions/v1/")
        ? Promise.reject(new TypeError("Failed to fetch"))
        : realFetch(url, init as RequestInit),
    ) as unknown as typeof fetch;
    expect(await sync()).toBe("failed");
    expect((await readWebPushState(store.db))?.sent).toBeNull();
    global.fetch = realFetch;
    calls = [];
    expect(await sync()).toBe("uploaded");
    expect(subscribeCalls().map((call) => call.body.action)).toEqual(["put"]);
    expect(serverEndpoint).toBe(ENDPOINT);
    // The second browser turned it off: the row is gone, and this browser, still on, uploads again.
    serverEndpoint = null;
    calls = [];
    expect(await sync()).toBe("uploaded");
    expect(serverEndpoint).toBe(ENDPOINT);
    // Held again: nothing more goes up.
    calls = [];
    expect(await sync()).toBe("unchanged");
    expect(subscribeCalls()).toHaveLength(0);
  });

  it("deletes the plan when the browser stops allowing notifications", async () => {
    await enableWebPush(store.db, "user-1");
    await sync();
    mockPlatform.permission = "default";
    calls = [];
    expect(await sync()).toBe("revoked");
    expect(subscribeCalls().map((call) => call.body)).toEqual([{ action: "delete" }]);
    expect(await readWebPushState(store.db)).toBeNull();
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBeNull();
  });

  it("turns off: deletes the plan, ends the subscription and gives the reminders back", async () => {
    await enableWebPush(store.db, "user-1");
    await sync();
    calls = [];
    await disableWebPush(store.db, "user-1");
    expect(subscribeCalls().map((call) => [call.token, call.body])).toEqual([
      ["Bearer token-of-user-1", { action: "delete" }],
    ]);
    expect(mockPlatform.unsubscribed).toBe(1);
    expect(await readWebPushState(store.db)).toBeNull();
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBeNull();
  });

  it("deletes the plan on sign-out with the token the account held, and ignores another account", async () => {
    await enableWebPush(store.db, "user-1");
    await sync();
    calls = [];
    mockAccount.userId = null;
    await releaseWebPushFor(store.db, "user-2", "token-of-user-2");
    expect(calls).toEqual([]);
    await releaseWebPushFor(store.db, "user-1", "old-session-token");
    expect(subscribeCalls().map((call) => [call.token, call.body])).toEqual([
      ["Bearer old-session-token", { action: "delete" }],
    ]);
    expect(mockPlatform.unsubscribed).toBe(1);
    expect(await readWebPushState(store.db)).toBeNull();
    // Nothing goes up for an account no longer here.
    expect(await sync()).toBe("off");
  });

  it("releases at start a state left by an account that is no longer signed in here", async () => {
    await enableWebPush(store.db, "user-1");
    await releaseStaleWebPush(store.db, "user-1");
    expect(await readWebPushState(store.db)).not.toBeNull();
    await releaseStaleWebPush(store.db, "user-3");
    expect(await readWebPushState(store.db)).toBeNull();
    expect(mockPlatform.unsubscribed).toBe(1);
  });

  it("stays not synced offline and uploads on the next replan", async () => {
    await enableWebPush(store.db, "user-1");
    fetchMode = "offline";
    expect(await sync()).toBe("failed");
    expect((await readWebPushState(store.db))?.sent).toBeNull();
    fetchMode = "ok";
    expect(await sync()).toBe("uploaded");
  });

  it("refuses to start when the browser blocks notifications, and does nothing off the web", async () => {
    mockPlatform.permission = "denied";
    expect(await enableWebPush(store.db, "user-1")).toBe("denied");
    expect(setting(HABIT_SETTING_KEYS.reminderDevice)).toBeNull();
    Platform.OS = "android";
    expect(await sync()).toBe("off");
    expect(calls).toEqual([]);
  });
});
