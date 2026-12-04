import {
  bucketOf,
  canAskExact,
  keepsStopping,
  lateDeliveries,
  reliabilityIssue,
  type ReliabilityCardInput,
  type ReliabilitySignals,
} from "@/lib/engagement/reliability";
import {
  defaultReminderDevice,
  ensureDeviceKeyId,
  heartbeatKey,
  heartbeatValue,
  isMultiDevice,
  isReminderDeviceOf,
  noteDeviceActive,
  otherReminderDevices,
  parseHeartbeat,
  readHeartbeats,
  setRemindOnThisDevice,
  subscribeDeviceChanged,
  type Heartbeat,
} from "@/lib/engagement/devices";
import { putUserSetting } from "@/lib/database/user-settings";
import { DEVICE_KEY_ID_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";
import { markPosted, readPostedReminders } from "@/lib/notifications/log";
import { logEngagement } from "@/lib/engagement/log";
import { loadReliabilityIssue } from "@/lib/engagement/reliability-load";
import { BACKGROUND_STANDBY_KEY, noteBackgroundStandby, readBackgroundStandby } from "@/lib/engagement/standby-store";
import { writeReminderPref } from "@/lib/notifications/settings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

// The Home read in the foreground: Android reports Active there whatever the background bucket is.
const mockLive: { signals: ReliabilitySignals | null } = { signals: null };
jest.mock("@/lib/notifications/reliability-platform", () => ({
  readReliability: async () => mockLive.signals,
  openExactAlarmSettings: async () => false,
}));
jest.mock("@/lib/notifications/permission", () => ({
  getNotificationPermission: async () => ({ status: "granted", canAskAgain: true }),
  openNotificationSystemSettings: async () => undefined,
}));
jest.mock("@/lib/notifications/platform", () => ({ reminderPlatform: { supportsScheduling: true } }));

const TODAY = "2026-11-29";

const SIGNALS: ReliabilitySignals = {
  notificationsEnabled: true,
  exactAlarms: true,
  backgroundRestricted: false,
  standbyBucket: "active",
  sdk: 34,
};

function card(patch: Partial<ReliabilityCardInput> = {}): ReliabilityCardInput {
  return { remindersOn: true, permission: "granted", signals: SIGNALS, posted: [], dismissedOn: null, today: TODAY, ...patch };
}

/** A reminder due at 15:30 local and posted `lateMinutes` after it. */
function posted(day: number, lateMinutes: number) {
  const scheduled = Date.UTC(2026, 10, day, 15, 30);
  return { scheduledFor: new Date(scheduled).toISOString(), postedAt: new Date(scheduled + lateMinutes * 60_000).toISOString() };
}

describe("standby buckets (3.13)", () => {
  it("names UsageStatsManager's values", () => {
    expect(bucketOf(5)).toBe("active");
    expect(bucketOf(10)).toBe("active");
    expect(bucketOf(20)).toBe("working_set");
    expect(bucketOf(30)).toBe("frequent");
    expect(bucketOf(40)).toBe("rare");
    expect(bucketOf(45)).toBe("restricted");
    expect(bucketOf(50)).toBe("restricted");
    expect(bucketOf(null)).toBeNull();
    expect(bucketOf("40")).toBeNull();
  });
});

describe("the Home reliability card (3.13)", () => {
  it("shows nothing while every signal is fine", () => {
    expect(reliabilityIssue(card())).toBeNull();
  });

  it("says notifications are off when the permission is denied, or Hafiz's notifications are turned off", () => {
    expect(reliabilityIssue(card({ permission: "denied" }))).toBe("blocked");
    expect(reliabilityIssue(card({ signals: { ...SIGNALS, notificationsEnabled: false } }))).toBe("blocked");
    // Not asked yet is not blocked: the permission asks (3.14) cover it.
    expect(reliabilityIssue(card({ permission: "undetermined", signals: { ...SIGNALS, notificationsEnabled: false } }))).toBeNull();
  });

  it("says Android limits Hafiz when it is background-restricted or in the Rare or Restricted bucket", () => {
    expect(reliabilityIssue(card({ signals: { ...SIGNALS, backgroundRestricted: true } }))).toBe("battery");
    expect(reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "rare" } }))).toBe("battery");
    expect(reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "restricted" } }))).toBe("battery");
    expect(reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "frequent" } }))).toBeNull();
    expect(reliabilityIssue(card({ signals: { ...SIGNALS, standbyBucket: "working_set" } }))).toBeNull();
  });

  it("says recent reminders came late when 2 of the last 7 were more than 15 minutes late", () => {
    const onTime = [20, 21, 22, 23, 24].map((day) => posted(day, 1));
    expect(lateDeliveries([...onTime, posted(25, 16)])).toBe(1);
    expect(reliabilityIssue(card({ posted: [...onTime, posted(25, 16)] }))).toBeNull();
    expect(reliabilityIssue(card({ posted: [...onTime, posted(25, 16), posted(26, 60)] }))).toBe("late");
    // Exactly 15 minutes is on time.
    expect(reliabilityIssue(card({ posted: [...onTime, posted(25, 15), posted(26, 15)] }))).toBeNull();
    // Two late ones older than the last 7 no longer count.
    const older = [posted(10, 60), posted(11, 60)];
    expect(reliabilityIssue(card({ posted: [...older, ...[19, 20, 21, 22, 23, 24, 25].map((day) => posted(day, 0))] }))).toBeNull();
  });

  it("offers exact times as the fix for lateness on Android 12+ without the grant", () => {
    const late = [posted(25, 60), posted(26, 60)];
    expect(reliabilityIssue(card({ posted: late, signals: { ...SIGNALS, exactAlarms: false } }))).toBe("exact");
    expect(reliabilityIssue(card({ posted: late, signals: { ...SIGNALS, exactAlarms: true } }))).toBe("late");
    // Android 11 has no such page.
    expect(canAskExact({ ...SIGNALS, exactAlarms: false, sdk: 30 })).toBe(false);
    expect(canAskExact(null)).toBe(false);
  });

  it("puts notifications off first, then background limits, then lateness", () => {
    const late = [posted(25, 60), posted(26, 60)];
    expect(reliabilityIssue(card({ permission: "denied", posted: late, signals: { ...SIGNALS, standbyBucket: "rare" } }))).toBe("blocked");
    expect(reliabilityIssue(card({ posted: late, signals: { ...SIGNALS, standbyBucket: "rare" } }))).toBe("battery");
  });

  // GR1-02: a force-stop clears Hafiz's alarms, and the next replan schedules them again.
  it("says something keeps stopping Hafiz once reminders were restored on 2 dates in 14 days", () => {
    expect(keepsStopping(["2026-11-29"], TODAY)).toBe(false);
    expect(keepsStopping(["2026-11-29", "2026-11-29"], TODAY)).toBe(false);
    expect(keepsStopping(["2026-11-16", "2026-11-29"], TODAY)).toBe(true);
    expect(keepsStopping(["2026-11-15", "2026-11-29"], TODAY)).toBe(false);
    expect(reliabilityIssue(card({ restoredOn: ["2026-11-20"] }))).toBeNull();
    expect(reliabilityIssue(card({ restoredOn: ["2026-11-20", "2026-11-27"] }))).toBe("stopped");
    // Notifications off and background limits say more, and come first; lateness comes after.
    const restoredOn = ["2026-11-20", "2026-11-27"];
    expect(reliabilityIssue(card({ restoredOn, permission: "denied" }))).toBe("blocked");
    expect(reliabilityIssue(card({ restoredOn, signals: { ...SIGNALS, backgroundRestricted: true } }))).toBe("battery");
    expect(reliabilityIssue(card({ restoredOn, posted: [posted(25, 60), posted(26, 60)] }))).toBe("stopped");
  });

  it("stays away for 30 days after a dismissal, and shows nothing with reminders off", () => {
    expect(reliabilityIssue(card({ permission: "denied", dismissedOn: "2026-10-31" }))).toBeNull();
    expect(reliabilityIssue(card({ permission: "denied", dismissedOn: "2026-10-30" }))).toBe("blocked");
    expect(reliabilityIssue(card({ permission: "denied", remindersOn: false }))).toBeNull();
  });
});

describe("posted times in the log (3.13)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("keeps the first posted time of each reminder and reads the last 7", async () => {
    for (let day = 1; day <= 9; day += 1) {
      const at = new Date(Date.UTC(2026, 10, 20 + day, 15, 30)).toISOString();
      store.sql
        .prepare(
          "INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, converted, surface) VALUES (?, 'wird_reminder', 't', ?, ?, 0, 'notification')",
        )
        .run(`n${day}`, at.slice(0, 10), at);
    }
    await markPosted(store.db, [{ id: "n9", at: new Date("2026-11-29T16:30:00.000Z") }]);
    await markPosted(store.db, [{ id: "n9", at: new Date("2026-11-29T17:00:00.000Z") }]);
    for (let day = 3; day <= 8; day += 1) {
      await markPosted(store.db, [{ id: `n${day}`, at: new Date(Date.UTC(2026, 10, 20 + day, 15, 31)) }]);
    }
    const rows = await readPostedReminders(store.db, new Date("2026-11-30T00:00:00.000Z"));
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({ scheduledFor: "2026-11-29T15:30:00.000Z", postedAt: "2026-11-29T16:30:00.000Z" });
    expect(lateDeliveries(rows)).toBe(1);
  });
});

describe("the background standby bucket on Home (3.13)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockLive.signals = SIGNALS;
    await writeReminderPref(store.db, { kind: "enabled", value: true });
  });

  afterEach(async () => {
    mockLive.signals = null;
    await store.close();
  });

  it("shows the battery reason from the bucket the periodic work saw, though Home reads Active", async () => {
    expect(await loadReliabilityIssue(store.db, TODAY)).toBeNull();
    await noteBackgroundStandby(store.db, { bucket: "restricted", date: "2026-11-28" });
    expect(await loadReliabilityIssue(store.db, TODAY)).toBe("battery");
    await noteBackgroundStandby(store.db, { bucket: "rare", date: TODAY });
    expect(await loadReliabilityIssue(store.db, TODAY)).toBe("battery");
    // Back in Working set in the background: Home's Active read does not keep the card.
    await noteBackgroundStandby(store.db, { bucket: "working_set", date: TODAY });
    expect(await loadReliabilityIssue(store.db, TODAY)).toBeNull();
  });

  it("shows the stopped reason from the restores the replans logged (GR1-02)", async () => {
    await logEngagement(store.db, {
      kind: "reminders_restored",
      data: { count: 3 },
      now: new Date("2026-11-20T10:00:00"),
    });
    expect(await loadReliabilityIssue(store.db, TODAY)).toBeNull();
    await logEngagement(store.db, {
      kind: "reminders_restored",
      data: { count: 2 },
      now: new Date("2026-11-28T10:00:00"),
    });
    expect(await loadReliabilityIssue(store.db, TODAY)).toBe("stopped");
    expect(await loadReliabilityIssue(store.db, "2026-12-04")).toBeNull();
  });

  it("drops a reading 3 or more days old, and keeps it on the device", async () => {
    await noteBackgroundStandby(store.db, { bucket: "restricted", date: "2026-11-27" });
    expect(await readBackgroundStandby(store.db, TODAY)).toBe("restricted");
    await noteBackgroundStandby(store.db, { bucket: "restricted", date: "2026-11-26" });
    expect(await readBackgroundStandby(store.db, TODAY)).toBeNull();
    expect(await loadReliabilityIssue(store.db, TODAY)).toBeNull();
    const queued = store.sql.prepare("SELECT row_id FROM sync_queue WHERE row_id = ?").all(BACKGROUND_STANDBY_KEY);
    expect(queued).toEqual([]);
  });
});

describe("device heartbeats and the reminder device (2.9.3, D-59)", () => {
  const beat = (keyId: string, date: string, platform: Heartbeat["platform"] = "android", at: string | null = null): Heartbeat => ({
    keyId,
    date,
    at,
    version: "1.0.24",
    platform,
  });

  it("reads only well-formed heartbeats", () => {
    const value = heartbeatValue({ date: TODAY, at: "2026-11-29T21:00:00.000Z", version: "1.0.24", platform: "android" });
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), value)).toEqual(beat("abcdef12-3456", TODAY, "android", "2026-11-29T21:00:00.000Z"));
    // Written before the moment existed: the date alone.
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }))).toEqual(
      beat("abcdef12-3456", TODAY),
    );
    expect(parseHeartbeat("habit_device_x", value)).toBeNull();
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), "{")).toBeNull();
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), JSON.stringify({ date: "today", platform: "android" }))).toBeNull();
    expect(parseHeartbeat(heartbeatKey("abcdef12-3456"), JSON.stringify({ date: TODAY, platform: "watch" }))).toBeNull();
  });

  it("is multi-device while another install was open in the last 7 days", () => {
    expect(isMultiDevice([beat("phone-0001", TODAY)], "phone-0001", TODAY)).toBe(false);
    expect(isMultiDevice([beat("phone-0001", TODAY), beat("tablet-001", "2026-11-23")], "phone-0001", TODAY)).toBe(true);
    expect(isMultiDevice([beat("phone-0001", TODAY), beat("tablet-001", "2026-11-22")], "phone-0001", TODAY)).toBe(false);
    // A browser where the wird can be done counts too.
    expect(isMultiDevice([beat("phone-0001", TODAY), beat("browser-01", TODAY, "web")], "phone-0001", TODAY)).toBe(true);
  });

  it("defaults to the most recently active phone or tablet, the same choice on every device", () => {
    const beats = [beat("phone-0001", "2026-11-28"), beat("tablet-001", TODAY), beat("browser-01", TODAY, "web")];
    expect(defaultReminderDevice(beats)).toBe("tablet-001");
    expect(isReminderDeviceOf({ setting: null, beats, ownKeyId: "tablet-001", today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: null, beats, ownKeyId: "phone-0001", today: TODAY })).toBe(false);
    // A tie goes to the larger key ID on both devices.
    const tie = [beat("phone-0001", TODAY), beat("tablet-001", TODAY)];
    expect(isReminderDeviceOf({ setting: null, beats: tie, ownKeyId: "tablet-001", today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: null, beats: tie, ownKeyId: "phone-0001", today: TODAY })).toBe(false);
  });

  it("breaks a same-day tie by the install used later that day, not by the key ID", () => {
    // The tablet was opened once at 10:00 and its key ID is larger; the phone is opened at 21:00.
    const beats = [beat("phone-0001", TODAY, "android", "2026-11-29T21:00:00.000Z"), beat("tablet-001", TODAY, "android", "2026-11-29T10:00:00.000Z")];
    expect(defaultReminderDevice(beats)).toBe("phone-0001");
    expect(isReminderDeviceOf({ setting: null, beats, ownKeyId: "phone-0001", today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: null, beats, ownKeyId: "tablet-001", today: TODAY })).toBe(false);
    expect(otherReminderDevices(beats, "browser-01", TODAY).map((item) => item.keyId)).toEqual(["phone-0001", "tablet-001"]);
    // A moment beats none (a heartbeat from before the field).
    expect(defaultReminderDevice([beat("phone-0001", TODAY, "android", "2026-11-29T08:00:00.000Z"), beat("tablet-001", TODAY)])).toBe(
      "phone-0001",
    );
  });

  it("does not let a restored setting naming a replaced install keep every device from planning", () => {
    // The old phone was last opened 8 days ago and then replaced; the restore brought its name back.
    // The new install and the tablet have been opened since.
    const beats = [beat("old-phone-1", "2026-11-21"), beat("new-phone-1", TODAY), beat("tablet-001", "2026-11-28")];
    expect(isReminderDeviceOf({ setting: "old-phone-1", beats, ownKeyId: "new-phone-1", today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: "old-phone-1", beats, ownKeyId: "tablet-001", today: TODAY })).toBe(false);
    // Within 7 days the name still holds, and with no newer phone or tablet it holds until pruning.
    expect(isReminderDeviceOf({ setting: "old-phone-1", beats, ownKeyId: "new-phone-1", today: "2026-11-27" })).toBe(false);
    const alone = [beat("old-phone-1", "2026-11-21"), beat("browser-01", TODAY, "web")];
    expect(isReminderDeviceOf({ setting: "old-phone-1", beats: alone, ownKeyId: "old-phone-1", today: TODAY })).toBe(true);
  });

  it("follows Remind me on this device, and falls back once the named install is gone", () => {
    const beats = [beat("phone-0001", "2026-11-24"), beat("tablet-001", TODAY)];
    expect(isReminderDeviceOf({ setting: "phone-0001", beats, ownKeyId: "phone-0001", today: TODAY })).toBe(true);
    expect(isReminderDeviceOf({ setting: "phone-0001", beats, ownKeyId: "tablet-001", today: TODAY })).toBe(false);
    // A named install with no heartbeat in 30 days (reinstalled) leaves the default in charge.
    expect(isReminderDeviceOf({ setting: "gone-00001", beats, ownKeyId: "tablet-001", today: TODAY })).toBe(true);
    // WP-29: the browser keeps them while a browser opened Hafiz in the last 14 days, the plan it
    // uploaded; after that its plan has run out and the default phone or tablet takes them back.
    const withBrowser = [...beats, beat("browser-01", "2026-11-16", "web")];
    expect(isReminderDeviceOf({ setting: "browser", beats: withBrowser, ownKeyId: "tablet-001", today: TODAY })).toBe(false);
    expect(isReminderDeviceOf({ setting: "browser", beats: withBrowser, ownKeyId: "tablet-001", today: "2026-11-30" })).toBe(true);
    expect(isReminderDeviceOf({ setting: "browser", beats, ownKeyId: "tablet-001", today: TODAY })).toBe(true);
    // With no heartbeat at all, every install plans, as before (1.0.21 accounts).
    expect(isReminderDeviceOf({ setting: null, beats: [], ownKeyId: null, today: TODAY })).toBe(true);
  });

  describe("on the device", () => {
    let store: OutboxDatabase;

    beforeEach(async () => {
      store = await openOutboxDatabase();
    });

    afterEach(async () => {
      await store.close();
    });

    const queued = () =>
      (store.sql.prepare("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' ORDER BY id").all() as { row_id: string }[]).map(
        (row) => row.row_id,
      );

    it("tells Settings when the key ID or this install's heartbeat is written, and only then (GR1-02)", async () => {
      const heard = jest.fn();
      const stop = subscribeDeviceChanged(heard);
      const keyId = await ensureDeviceKeyId(store.db);
      expect(heard).toHaveBeenCalledTimes(1);
      await ensureDeviceKeyId(store.db);
      expect(heard).toHaveBeenCalledTimes(1);
      const morning = new Date("2026-11-29T08:00:00.000Z");
      await noteDeviceActive(store.db, { today: TODAY, version: "1.0.24", platform: "web", now: morning });
      expect(heard).toHaveBeenCalledTimes(2);
      // An unchanged heartbeat writes nothing and says nothing.
      await noteDeviceActive(store.db, { today: TODAY, version: "1.0.24", platform: "web", now: morning });
      expect(heard).toHaveBeenCalledTimes(2);
      stop();
      await noteDeviceActive(store.db, { today: "2026-11-30", version: "1.0.24", platform: "web" });
      expect(heard).toHaveBeenCalledTimes(2);
      expect(keyId).toBeTruthy();
    });

    it("makes one key ID that never syncs and writes a synced heartbeat once a day", async () => {
      const keyId = await ensureDeviceKeyId(store.db);
      expect(await ensureDeviceKeyId(store.db)).toBe(keyId);
      expect(queued()).not.toContain(DEVICE_KEY_ID_KEY);
      const morning = new Date("2026-11-29T08:00:00.000Z");
      await noteDeviceActive(store.db, { today: TODAY, version: "1.0.24", platform: "android", now: morning });
      await noteDeviceActive(store.db, { today: TODAY, version: "1.0.24", platform: "android", now: new Date("2026-11-29T11:59:00.000Z") });
      expect(queued()).toEqual([heartbeatKey(keyId)]);
      expect(await readHeartbeats(store.db)).toEqual([{ keyId, date: TODAY, at: morning.toISOString(), version: "1.0.24", platform: "android" }]);
      // 4 hours on, the moment is refreshed for the same-day tie.
      await noteDeviceActive(store.db, { today: TODAY, version: "1.0.24", platform: "android", now: new Date("2026-11-29T12:00:00.000Z") });
      expect(queued()).toEqual([heartbeatKey(keyId), heartbeatKey(keyId)]);
      expect((await readHeartbeats(store.db))[0].at).toBe("2026-11-29T12:00:00.000Z");
      await noteDeviceActive(store.db, { today: "2026-11-30", version: "1.0.24", platform: "android", now: new Date("2026-11-30T12:30:00.000Z") });
      expect(queued()).toEqual([heartbeatKey(keyId), heartbeatKey(keyId), heartbeatKey(keyId)]);
    });

    it("deletes other installs' heartbeats older than 30 days, with a synced tombstone", async () => {
      await putUserSetting(store.db, heartbeatKey("old-phone-1"), heartbeatValue({ date: "2026-10-30", at: null, version: "1.0.22", platform: "android" }));
      await putUserSetting(store.db, heartbeatKey("tablet-0001"), heartbeatValue({ date: "2026-10-31", at: null, version: "1.0.22", platform: "android" }));
      await noteDeviceActive(store.db, { today: TODAY, version: "1.0.24", platform: "android" });
      expect((await readHeartbeats(store.db)).map((item) => item.keyId).sort()).toEqual(
        [await ensureDeviceKeyId(store.db), "tablet-0001"].sort(),
      );
      const deletes = store.sql
        .prepare("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' AND operation = 'DELETE'")
        .all() as { row_id: string }[];
      expect(deletes.map((row) => row.row_id)).toEqual([heartbeatKey("old-phone-1")]);
    });

    it("hands the reminders to another device and takes them back", async () => {
      const own = await ensureDeviceKeyId(store.db);
      await putUserSetting(store.db, heartbeatKey("tablet-0001"), heartbeatValue({ date: "2026-11-28", at: null, version: "1.0.24", platform: "android" }));
      await putUserSetting(store.db, heartbeatKey("browser-001"), heartbeatValue({ date: TODAY, at: null, version: null, platform: "web" }));
      expect(otherReminderDevices(await readHeartbeats(store.db), own, TODAY).map((item) => item.keyId)).toEqual(["tablet-0001"]);
      const setting = () =>
        (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(HABIT_SETTING_KEYS.reminderDevice) as { value: string } | undefined)
          ?.value;
      await setRemindOnThisDevice(store.db, false, TODAY);
      expect(setting()).toBe("tablet-0001");
      await setRemindOnThisDevice(store.db, true, TODAY);
      expect(setting()).toBe(own);
    });
  });
});
