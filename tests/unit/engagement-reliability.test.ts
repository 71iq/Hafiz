/**
 * 3.13 / 2.9.3 reliability signals, standby buckets, device heartbeats, periodic background work,
 * and cross-process/Web Lock engagement replan locking.
 */
import { putUserSetting } from "@/lib/database/user-settings";
import {
  backgroundIntervalMinutes, DAILY_INTERVAL_MINUTES, ENGAGEMENT_TASK,
  LINKED_INTERVAL_MINUTES, runEngagementBackgroundWork, type BackgroundSteps,
} from "@/lib/engagement/background";
import {
  defaultReminderDevice, ensureDeviceKeyId, heartbeatKey, heartbeatValue, isMultiDevice,
  isReminderDeviceOf, noteDeviceActive, otherReminderDevices, parseHeartbeat, readHeartbeats,
  setRemindOnThisDevice, subscribeDeviceChanged, type Heartbeat,
} from "@/lib/engagement/devices";
import {
  acquireEngagementLock, ENGAGEMENT_LOCK_TTL_MS, lockOwner, releaseEngagementLock,
  WEB_ENGAGEMENT_LOCK, withEngagementLockWaiting, type WebLockManager,
} from "@/lib/engagement/lock";
import { logEngagement } from "@/lib/engagement/log";
import { bucketOf, canAskExact, keepsStopping, lateDeliveries, reliabilityIssue, type ReliabilityCardInput, type ReliabilitySignals } from "@/lib/engagement/reliability";
import { loadReliabilityIssue } from "@/lib/engagement/reliability-load";
import { BACKGROUND_STANDBY_KEY, noteBackgroundStandby, readBackgroundStandby } from "@/lib/engagement/standby-store";
import { DEVICE_KEY_ID_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";
import { markPosted, readPostedReminders } from "@/lib/notifications/log";
import { writeReminderPref } from "@/lib/notifications/settings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { readSource } from "@/tests/jest/source-contract";

const mockLive: { signals: ReliabilitySignals | null } = { signals: null };
jest.mock("@/lib/notifications/reliability-platform", () => ({ readReliability: async () => mockLive.signals, openExactAlarmSettings: async () => false }));
jest.mock("@/lib/notifications/permission", () => ({ getNotificationPermission: async () => ({ status: "granted", canAskAgain: true }), openNotificationSystemSettings: async () => undefined }));
jest.mock("@/lib/notifications/platform", () => ({ reminderPlatform: { supportsScheduling: true } }));

const TODAY = "2026-11-29";
const NOW = new Date("2026-11-29T10:00:00.000Z");
const SIGNALS: ReliabilitySignals = { notificationsEnabled: true, exactAlarms: true, backgroundRestricted: false, standbyBucket: "active", sdk: 34 };
const card = (patch: Partial<ReliabilityCardInput> = {}): ReliabilityCardInput => ({ remindersOn: true, permission: "granted", signals: SIGNALS, posted: [], dismissedOn: null, today: TODAY, ...patch });
const posted = (day: number, lateMin: number) => {
  const scheduled = Date.UTC(2026, 10, day, 15, 30);
  return { scheduledFor: new Date(scheduled).toISOString(), postedAt: new Date(scheduled + lateMin * 60_000).toISOString() };
};
const beat = (keyId: string, date: string, platform: Heartbeat["platform"] = "android", at: string | null = null): Heartbeat => ({ keyId, date, at, version: "1.0.24", platform });

function steppingClock(start: Date) {
  let at = start.getTime();
  return { now: () => new Date(at), sleep: async (ms: number) => { at += ms; } };
}

describe("reliability signals, standby buckets & device heartbeats (3.13, 2.9.3, D-59)", () => {
  it("classifies standby buckets, Home reliability card priorities, lateness, force-stop & dismissals", () => {
    expect([5, 10, 20, 30, 40, 45, 50, null, "40"].map(bucketOf)).toEqual(["active", "active", "working_set", "frequent", "rare", "restricted", "restricted", null, null]);
    expect([
      reliabilityIssue(card()), reliabilityIssue(card({ permission: "denied" })),
      reliabilityIssue(card({ signals: { ...SIGNALS, notificationsEnabled: false } })),
      reliabilityIssue(card({ permission: "undetermined", signals: { ...SIGNALS, notificationsEnabled: false } })),
      reliabilityIssue(card({ signals: { ...SIGNALS, backgroundRestricted: true } })),
      reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "rare" } })),
      reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "restricted" } })),
      reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "frequent" } })),
      reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "working_set" } })),
    ]).toEqual([null, "blocked", "blocked", null, "battery", "battery", "battery", null, null]);

    const onTime = [20, 21, 22, 23, 24].map((d) => posted(d, 1));
    const late2 = [posted(25, 60), posted(26, 60)];
    expect([
      lateDeliveries([...onTime, posted(25, 16)]),
      reliabilityIssue(card({ posted: [...onTime, posted(25, 16)] })),
      reliabilityIssue(card({ posted: [...onTime, posted(25, 16), posted(26, 60)] })),
      reliabilityIssue(card({ posted: [...onTime, posted(25, 15), posted(26, 15)] })),
      reliabilityIssue(card({ posted: [posted(10, 60), posted(11, 60), ...[19, 20, 21, 22, 23, 24, 25].map((d) => posted(d, 0))] })),
      reliabilityIssue(card({ posted: late2, signals: { ...SIGNALS, exactAlarms: false } })),
      reliabilityIssue(card({ posted: late2, signals: { ...SIGNALS, exactAlarms: true } })),
      canAskExact({ ...SIGNALS, exactAlarms: false, sdk: 30 }), canAskExact(null),
      reliabilityIssue(card({ permission: "denied", posted: late2, signals: { ...SIGNALS, standbyBucket: "rare" } })),
      reliabilityIssue(card({ posted: late2, signals: { ...SIGNALS, standbyBucket: "rare" } })),
    ]).toEqual([1, null, "late", null, null, "exact", "late", false, false, "blocked", "battery"]);

    const restoredOn = ["2026-11-20", "2026-11-27"];
    expect([
      keepsStopping(["2026-11-29"], TODAY), keepsStopping(["2026-11-29", "2026-11-29"], TODAY),
      keepsStopping(["2026-11-16", "2026-11-29"], TODAY), keepsStopping(["2026-11-15", "2026-11-29"], TODAY),
      reliabilityIssue(card({ restoredOn: ["2026-11-20"] })), reliabilityIssue(card({ restoredOn })),
      reliabilityIssue(card({ restoredOn, permission: "denied" })),
      reliabilityIssue(card({ restoredOn, signals: { ...SIGNALS, backgroundRestricted: true } })),
      reliabilityIssue(card({ restoredOn, posted: late2 })),
      reliabilityIssue(card({ permission: "denied", dismissedOn: "2026-10-31" })),
      reliabilityIssue(card({ permission: "denied", dismissedOn: "2026-10-30" })),
      reliabilityIssue(card({ permission: "denied", remindersOn: false })),
    ]).toEqual([false, false, true, false, null, "stopped", "blocked", "battery", "stopped", null, "blocked", null]);
  });

  it("parses heartbeats, detects multi-device, chooses default/named reminder device & handles browser/replaced installs", () => {
    const val = heartbeatValue({ date: TODAY, at: "2026-11-29T21:00:00.000Z", version: "1.0.24", platform: "android" });
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), val)).toEqual(beat("abcdef12-3456", TODAY, "android", "2026-11-29T21:00:00.000Z"));
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }))).toEqual(beat("abcdef12-3456", TODAY));
    expect([
      parseHeartbeat("habit_device_x", val), parseHeartbeat(heartbeatKey("abcdef12-3456"), "{"),
      parseHeartbeat(heartbeatKey("abcdef12-3456"), JSON.stringify({ date: "today", platform: "android" })),
      parseHeartbeat(heartbeatKey("abcdef12-3456"), JSON.stringify({ date: TODAY, platform: "watch" })),
    ]).toEqual([null, null, null, null]);

    expect([
      isMultiDevice([beat("phone-0001", TODAY)], "phone-0001", TODAY),
      isMultiDevice([beat("phone-0001", TODAY), beat("tablet-001", "2026-11-23")], "phone-0001", TODAY),
      isMultiDevice([beat("phone-0001", TODAY), beat("tablet-001", "2026-11-22")], "phone-0001", TODAY),
      isMultiDevice([beat("phone-0001", TODAY), beat("browser-01", TODAY, "web")], "phone-0001", TODAY),
    ]).toEqual([false, true, false, true]);

    const recent = [beat("phone-0001", "2026-11-28"), beat("tablet-001", TODAY), beat("browser-01", TODAY, "web")];
    const tie = [beat("phone-0001", TODAY), beat("tablet-001", TODAY)];
    const timed = [beat("phone-0001", TODAY, "android", "2026-11-29T21:00:00.000Z"), beat("tablet-001", TODAY, "android", "2026-11-29T10:00:00.000Z")];
    expect([
      defaultReminderDevice(recent),
      isReminderDeviceOf({ setting: null, beats: recent, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: null, beats: recent, ownKeyId: "phone-0001", today: TODAY }),
      isReminderDeviceOf({ setting: null, beats: tie, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: null, beats: tie, ownKeyId: "phone-0001", today: TODAY }),
      defaultReminderDevice(timed),
      isReminderDeviceOf({ setting: null, beats: timed, ownKeyId: "phone-0001", today: TODAY }),
      isReminderDeviceOf({ setting: null, beats: timed, ownKeyId: "tablet-001", today: TODAY }),
      otherReminderDevices(timed, "browser-01", TODAY).map((i) => i.keyId),
      defaultReminderDevice([beat("phone-0001", TODAY, "android", "2026-11-29T08:00:00.000Z"), beat("tablet-001", TODAY)]),
    ]).toEqual(["tablet-001", true, false, true, false, "phone-0001", true, false, ["phone-0001", "tablet-001"], "phone-0001"]);

    const replaced = [beat("old-phone-1", "2026-11-21"), beat("new-phone-1", TODAY), beat("tablet-001", "2026-11-28")];
    const alone = [beat("old-phone-1", "2026-11-21"), beat("browser-01", TODAY, "web")];
    const pair = [beat("phone-0001", "2026-11-24"), beat("tablet-001", TODAY)];
    const withBrowser = [...pair, beat("browser-01", "2026-11-16", "web")];
    expect([
      isReminderDeviceOf({ setting: "old-phone-1", beats: replaced, ownKeyId: "new-phone-1", today: TODAY }),
      isReminderDeviceOf({ setting: "old-phone-1", beats: replaced, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: "old-phone-1", beats: replaced, ownKeyId: "new-phone-1", today: "2026-11-27" }),
      isReminderDeviceOf({ setting: "old-phone-1", beats: alone, ownKeyId: "old-phone-1", today: TODAY }),
      isReminderDeviceOf({ setting: "phone-0001", beats: pair, ownKeyId: "phone-0001", today: TODAY }),
      isReminderDeviceOf({ setting: "phone-0001", beats: pair, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: "gone-00001", beats: pair, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: "browser", beats: withBrowser, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: "browser", beats: withBrowser, ownKeyId: "tablet-001", today: "2026-11-30" }),
      isReminderDeviceOf({ setting: "browser", beats: pair, ownKeyId: "tablet-001", today: TODAY }),
      isReminderDeviceOf({ setting: null, beats: [], ownKeyId: null, today: TODAY }),
    ]).toEqual([true, false, false, true, true, false, true, false, true, true, true]);
  });

  it("on-device reliability log, standby bucket, restores, and device heartbeats/handoff", async () => {
    const withDb = async (fn: (s: OutboxDatabase) => Promise<void>) => {
      const s = await openOutboxDatabase();
      try { await fn(s); } finally { mockLive.signals = null; await s.close(); }
    };

    await withDb(async (s) => {
      for (let d = 1; d <= 9; d += 1) {
        const at = new Date(Date.UTC(2026, 10, 20 + d, 15, 30)).toISOString();
        s.sql.prepare("INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, converted, surface) VALUES (?, 'wird_reminder', 't', ?, ?, 0, 'notification')").run(`n${d}`, at.slice(0, 10), at);
      }
      await markPosted(s.db, [{ id: "n9", at: new Date("2026-11-29T16:30:00.000Z") }]);
      await markPosted(s.db, [{ id: "n9", at: new Date("2026-11-29T17:00:00.000Z") }]);
      for (let d = 3; d <= 8; d += 1) await markPosted(s.db, [{ id: `n${d}`, at: new Date(Date.UTC(2026, 10, 20 + d, 15, 31)) }]);
      const rows = await readPostedReminders(s.db, new Date("2026-11-30T00:00:00.000Z"));
      expect([rows.length, rows[0], lateDeliveries(rows)]).toEqual([7, { scheduledFor: "2026-11-29T15:30:00.000Z", postedAt: "2026-11-29T16:30:00.000Z" }, 1]);
    });

    await withDb(async (s) => {
      mockLive.signals = SIGNALS;
      await writeReminderPref(s.db, { kind: "enabled", value: true });
      expect(await loadReliabilityIssue(s.db, TODAY)).toBeNull();
      await noteBackgroundStandby(s.db, { bucket: "restricted", date: "2026-11-28" });
      expect(await loadReliabilityIssue(s.db, TODAY)).toBe("battery");
      await noteBackgroundStandby(s.db, { bucket: "rare", date: TODAY });
      expect(await loadReliabilityIssue(s.db, TODAY)).toBe("battery");
      await noteBackgroundStandby(s.db, { bucket: "working_set", date: TODAY });
      expect(await loadReliabilityIssue(s.db, TODAY)).toBeNull();

      await noteBackgroundStandby(s.db, { bucket: "restricted", date: "2026-11-27" });
      expect(await readBackgroundStandby(s.db, TODAY)).toBe("restricted");
      await noteBackgroundStandby(s.db, { bucket: "restricted", date: "2026-11-26" });
      expect([await readBackgroundStandby(s.db, TODAY), await loadReliabilityIssue(s.db, TODAY), s.sql.prepare("SELECT row_id FROM sync_queue WHERE row_id = ?").all(BACKGROUND_STANDBY_KEY)]).toEqual([null, null, []]);

      await logEngagement(s.db, { kind: "reminders_restored", data: { count: 3 }, now: new Date("2026-11-20T10:00:00") });
      expect(await loadReliabilityIssue(s.db, TODAY)).toBeNull();
      await logEngagement(s.db, { kind: "reminders_restored", data: { count: 2 }, now: new Date("2026-11-28T10:00:00") });
      expect([await loadReliabilityIssue(s.db, TODAY), await loadReliabilityIssue(s.db, "2026-12-04")]).toEqual(["stopped", null]);
    });

    await withDb(async (s) => {
      const queued = () => (s.sql.prepare("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' ORDER BY id").all() as { row_id: string }[]).map((r) => r.row_id);
      const heard = jest.fn();
      const stop = subscribeDeviceChanged(heard);
      const keyId = await ensureDeviceKeyId(s.db);
      expect([Boolean(keyId), await ensureDeviceKeyId(s.db), heard.mock.calls.length, queued().includes(DEVICE_KEY_ID_KEY)]).toEqual([true, keyId, 1, false]);
      const morning = new Date("2026-11-29T08:00:00.000Z");
      await noteDeviceActive(s.db, { today: TODAY, version: "1.0.24", platform: "android", now: morning });
      await noteDeviceActive(s.db, { today: TODAY, version: "1.0.24", platform: "android", now: new Date("2026-11-29T11:59:00.000Z") });
      expect([heard.mock.calls.length, queued(), await readHeartbeats(s.db)]).toEqual([2, [heartbeatKey(keyId)], [{ keyId, date: TODAY, at: morning.toISOString(), version: "1.0.24", platform: "android" }]]);
      await noteDeviceActive(s.db, { today: TODAY, version: "1.0.24", platform: "android", now: new Date("2026-11-29T12:00:00.000Z") });
      expect([queued().length, (await readHeartbeats(s.db))[0].at]).toEqual([2, "2026-11-29T12:00:00.000Z"]);
      stop();
      await noteDeviceActive(s.db, { today: "2026-11-30", version: "1.0.24", platform: "android", now: new Date("2026-11-30T12:30:00.000Z") });
      expect([heard.mock.calls.length, queued().length]).toEqual([3, 3]);
    });

    await withDb(async (s) => {
      await putUserSetting(s.db, heartbeatKey("old-phone-1"), heartbeatValue({ date: "2026-10-30", at: null, version: "1.0.22", platform: "android" }));
      await putUserSetting(s.db, heartbeatKey("tablet-0001"), heartbeatValue({ date: "2026-10-31", at: null, version: "1.0.22", platform: "android" }));
      await noteDeviceActive(s.db, { today: TODAY, version: "1.0.24", platform: "android" });
      const own = await ensureDeviceKeyId(s.db);
      expect((await readHeartbeats(s.db)).map((i) => i.keyId).sort()).toEqual([own, "tablet-0001"].sort());
      expect((s.sql.prepare("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' AND operation = 'DELETE'").all() as { row_id: string }[]).map((r) => r.row_id)).toEqual([heartbeatKey("old-phone-1")]);

      await putUserSetting(s.db, heartbeatKey("tablet-0001"), heartbeatValue({ date: "2026-11-28", at: null, version: "1.0.24", platform: "android" }));
      await putUserSetting(s.db, heartbeatKey("browser-001"), heartbeatValue({ date: TODAY, at: null, version: null, platform: "web" }));
      expect(otherReminderDevices(await readHeartbeats(s.db), own, TODAY).map((i) => i.keyId)).toEqual(["tablet-0001"]);
      const readDev = () => (s.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(HABIT_SETTING_KEYS.reminderDevice) as { value: string } | undefined)?.value;
      await setRemindOnThisDevice(s.db, false, TODAY);
      expect(readDev()).toBe("tablet-0001");
      await setRemindOnThisDevice(s.db, true, TODAY);
      expect(readDev()).toBe(own);
    });
  });
});

describe("periodic background work & replan locking (3.13, D-19, GR1-02)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => { store = await openOutboxDatabase(); });
  afterEach(async () => { await store.close(); });

  it("intervals, native/entry registration, owner names, and periodic run order/errors/busy", async () => {
    expect([backgroundIntervalMinutes(0), DAILY_INTERVAL_MINUTES, backgroundIntervalMinutes(1), LINKED_INTERVAL_MINUTES]).toEqual([1440, 1440, 120, 120]);
    const kotlin = readSource("android/app/src/main/java/com/anonymous/hafiz/EngagementWork.kt");
    expect(kotlin).toContain(`const val TASK_NAME = "${ENGAGEMENT_TASK}"`);
    expect(kotlin).toContain("DAILY_INTERVAL_MINUTES = 24 * 60");
    expect(readSource("android/app/src/main/java/com/anonymous/hafiz/MainApplication.kt")).toMatch(/onApplicationCreate\(this\)\s*\n\s*\/\/[^\n]*\n\s*EngagementWork\.ensureRegistered\(this\)/);
    expect((JSON.parse(readSource("package.json")) as { main: string }).main).toBe("index.ts");
    const entry = readSource("index.ts");
    const taskIdx = entry.indexOf('import "./lib/engagement/background-task"');
    expect(taskIdx).toBeGreaterThanOrEqual(0);
    expect(entry.indexOf('import "expo-router/entry"')).toBeGreaterThan(taskIdx);

    expect(lockOwner("foreground")).toMatch(/^foreground:/);
    expect(lockOwner("background")).toMatch(/^background:/);
    expect(lockOwner("foreground").slice("foreground:".length)).toBe(lockOwner("background").slice("background:".length));

    const recSteps = (order: string[], failing: keyof BackgroundSteps | null = null): BackgroundSteps => {
      const step = (name: keyof BackgroundSteps) => async () => {
        expect(await acquireEngagementLock(store.db, "foreground:here", NOW)).toBe(false);
        order.push(name);
        if (name === failing) throw new Error(`${name} failed`);
      };
      return { pull: step("pull"), settle: step("settle"), links: step("links"), study: step("study"), copyPacks: step("copyPacks"), replan: step("replan"), publishWidget: step("publishWidget"), prune: step("prune") };
    };
    const allSteps = ["pull", "settle", "links", "study", "copyPacks", "replan", "publishWidget", "prune"];
    const order1: string[] = [];
    expect(await runEngagementBackgroundWork(store.db, recSteps(order1), { owner: "background:here", clock: () => NOW })).toEqual({ outcome: "done", failed: [] });
    expect(order1).toEqual(allSteps);
    expect(await acquireEngagementLock(store.db, "foreground:here", NOW)).toBe(true);
    await releaseEngagementLock(store.db, "foreground:here");

    const order2: string[] = [];
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await runEngagementBackgroundWork(store.db, recSteps(order2, "pull"), { owner: "background:here", clock: () => NOW })).toEqual({ outcome: "done", failed: ["pull"] });
    warn.mockRestore();
    expect(order2).toEqual(allSteps);

    expect(await acquireEngagementLock(store.db, "foreground:here", NOW)).toBe(true);
    const order3: string[] = [];
    expect(await runEngagementBackgroundWork(store.db, recSteps(order3), { owner: "background:here", clock: () => NOW })).toEqual({ outcome: "busy" });
    expect(order3).toEqual([]);
  });

  it("replan lock: waits for release, takes over after TTL, re-entrant same owner, and Web Locks on web", async () => {
    expect(await acquireEngagementLock(store.db, "background:other", NOW)).toBe(true);
    const clk1 = steppingClock(NOW);
    let polls = 0;
    const order: string[] = [];
    const waited = await withEngagementLockWaiting(store.db, "foreground:here", async () => { order.push("foreground"); return "planned"; }, {
      clock: clk1.now,
      sleep: async (ms) => { polls += 1; await clk1.sleep(ms); if (polls === 3) { order.push("background done"); await releaseEngagementLock(store.db, "background:other"); } },
    });
    expect([waited, order, await acquireEngagementLock(store.db, "background:other", clk1.now())]).toEqual(["planned", ["background done", "foreground"], true]);
    await releaseEngagementLock(store.db, "background:other");

    expect(await acquireEngagementLock(store.db, "background:killed", NOW)).toBe(true);
    const clk2 = steppingClock(NOW);
    const owner = await withEngagementLockWaiting(store.db, "foreground:here", async () => (store.sql.prepare("SELECT owner FROM engagement_lock").get() as { owner: string }).owner, { clock: clk2.now, sleep: clk2.sleep });
    expect(owner).toBe("foreground:here");
    expect(clk2.now().getTime() - NOW.getTime()).toBeGreaterThan(ENGAGEMENT_LOCK_TTL_MS);
    expect(clk2.now().getTime() - NOW.getTime()).toBeLessThan(ENGAGEMENT_LOCK_TTL_MS + 1_000);

    let r1!: () => void;
    let r2!: () => void;
    const f1 = withEngagementLockWaiting(store.db, "foreground:here", () => new Promise<void>((res) => (r1 = res)));
    await new Promise((res) => setTimeout(res, 0));
    await new Promise((res) => setTimeout(res, 0));
    const f2 = withEngagementLockWaiting(store.db, "foreground:here", () => new Promise<void>((res) => (r2 = res)));
    await new Promise((res) => setTimeout(res, 0));
    r1();
    await f1;
    expect(await acquireEngagementLock(store.db, "background:other", NOW)).toBe(false);
    r2();
    await f2;
    expect(await acquireEngagementLock(store.db, "background:other", NOW)).toBe(true);
    await releaseEngagementLock(store.db, "background:other");

    const locks = (globalThis as unknown as { navigator: { locks: WebLockManager } }).navigator.locks;
    expect(await acquireEngagementLock(store.db, "foreground:reloaded", NOW)).toBe(true);
    const clk3 = steppingClock(NOW);
    const sleep = jest.fn(clk3.sleep);
    for (let i = 0; i < 4; i += 1) {
      const work = jest.fn(async () => "uploaded");
      expect(await withEngagementLockWaiting(store.db, `foreground:page${i}`, work, { clock: clk3.now, sleep, webLocks: locks })).toBe("uploaded");
      expect(work).toHaveBeenCalledTimes(1);
    }
    expect([sleep.mock.calls.length, clk3.now().getTime()]).toEqual([0, NOW.getTime()]);

    const tabOrder: string[] = [];
    let finishFirst!: () => void;
    const t1 = withEngagementLockWaiting(store.db, "foreground:tab1", async () => { tabOrder.push("tab1 start"); await new Promise<void>((res) => (finishFirst = res)); tabOrder.push("tab1 end"); }, { webLocks: locks });
    await new Promise((res) => setTimeout(res, 0));
    const t2 = withEngagementLockWaiting(store.db, "foreground:tab2", async () => void tabOrder.push("tab2"), { webLocks: locks });
    await new Promise((res) => setTimeout(res, 10));
    expect(tabOrder).toEqual(["tab1 start"]);
    finishFirst();
    await Promise.all([t1, t2]);
    expect(tabOrder).toEqual(["tab1 start", "tab1 end", "tab2"]);

    let finishHung!: () => void;
    const hung = locks.request(WEB_ENGAGEMENT_LOCK, {}, () => new Promise<void>((res) => (finishHung = res)));
    await new Promise((res) => setTimeout(res, 0));
    expect(await withEngagementLockWaiting(store.db, "foreground:here", async () => "planned", { webLocks: locks, timeoutMs: 20 })).toBe("planned");
    finishHung();
    await hung;
  });

  it("holds the Web Lock across overlapping same-owner calls until the last one finishes", async () => {
    const locks = (globalThis as unknown as { navigator: { locks: WebLockManager } }).navigator.locks;
    const order: string[] = [];
    let finishFirst!: () => void;
    let finishSecond!: () => void;

    const first = withEngagementLockWaiting(
      store.db,
      "foreground:tab1",
      async () => {
        order.push("tab1-a start");
        await new Promise<void>((res) => (finishFirst = res));
        order.push("tab1-a end");
      },
      { webLocks: locks },
    );
    await new Promise((res) => setTimeout(res, 0));

    const second = withEngagementLockWaiting(
      store.db,
      "foreground:tab1",
      async () => {
        order.push("tab1-b start");
        await new Promise<void>((res) => (finishSecond = res));
        order.push("tab1-b end");
      },
      { webLocks: locks },
    );
    await new Promise((res) => setTimeout(res, 0));

    const otherTab = withEngagementLockWaiting(
      store.db,
      "foreground:tab2",
      async () => {
        order.push("tab2");
      },
      { webLocks: locks },
    );

    finishFirst();
    await first;
    await new Promise((res) => setTimeout(res, 10));
    // tab1-b still holds the shared Web Lock, so tab2 must still wait.
    expect(order).toEqual(["tab1-a start", "tab1-b start", "tab1-a end"]);

    finishSecond();
    await Promise.all([second, otherTab]);
    expect(order).toEqual(["tab1-a start", "tab1-b start", "tab1-a end", "tab1-b end", "tab2"]);
  });
});
