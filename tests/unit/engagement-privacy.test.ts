import { isSyncableUserSetting, putUserSetting } from "@/lib/database/user-settings";
import { decodeSyncQueueEntry } from "@/lib/database/sync-payloads";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { protectExcuseReasons, sharedReason } from "@/lib/habit/excuse-privacy";
import { mergeHabitDays } from "@/lib/habit/merge";
import {
  applyRemoteHabitDay,
  clearExcusedDay,
  habitDaySyncData,
  markExcusedDays,
  readExcusedDays,
  readHabitDayRow,
  readHabitDays,
} from "@/lib/habit/queries";
import { ENGAGEMENT_ADDRESS_KEY, HABIT_SETTING_KEYS } from "@/lib/habit/settings";
import { effectiveStatus, type HabitDayRow } from "@/lib/habit/types";
import { clearEngagementData, logEngagement, readEngagementLog, storePick } from "@/lib/engagement/log";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * P-02 and D-29: engagement data stays on the device, and the excuse syncs without its reason. The
 * server model here is private.habit_days_before_write after migration 20261128140000: the merge,
 * then 'other' for any reason. supabase/tests/excuse_reason_backstop.test.sql checks the server.
 */
const NOW = new Date("2026-11-20T10:00:00.000Z");
const TODAY = localDateOf(NOW);

function serverWrite(stored: HabitDayRow | null, upload: HabitDayRow): HabitDayRow {
  const merged = stored ? mergeHabitDays(stored, upload) : { ...upload, status: effectiveStatus(upload.earned_status, upload.reason) };
  return { ...merged, reason: sharedReason(merged.reason) };
}

/** The upload as the server receives it, decoded the way lib/database/sync.ts pushes it. */
async function queuedUploads(store: OutboxDatabase): Promise<HabitDayRow[]> {
  const rows = await store.db.getAllAsync<{ data: string }>("SELECT data FROM sync_queue WHERE table_name = 'habit_days' ORDER BY id");
  return rows.map((row) => {
    const data = JSON.parse(row.data) as Record<string, unknown>;
    return {
      ...(data as unknown as HabitDayRow),
      minimum_met: data.minimum_met ? 1 : 0,
      full_met: data.full_met ? 1 : 0,
      manzil_cycle_completed: data.manzil_cycle_completed ? 1 : 0,
    };
  });
}

describe("engagement privacy (P-02, D-29)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("never syncs a device_engagement_* key, and syncs calm evenings with the habit settings", () => {
    for (const key of [
      ENGAGEMENT_ADDRESS_KEY,
      "device_engagement_reason",
      "device_engagement_listener",
      "device_engagement_salt",
      "device_engagement_arms",
      "device_engagement_learned",
    ]) {
      expect({ key, syncs: isSyncableUserSetting(key) }).toEqual({ key, syncs: false });
    }
    expect(isSyncableUserSetting(HABIT_SETTING_KEYS.calmEvenings)).toBe(true);
  });

  it("has no sync payload for engagement_log, engagement_lock or excuse_detail", () => {
    for (const table of ["engagement_log", "engagement_lock", "excuse_detail"]) {
      expect(() =>
        decodeSyncQueueEntry(
          { id: 1, table_name: table, operation: "UPDATE", row_id: "x", data: "{}", status: "pending", created_at: NOW.toISOString() },
          "user-1",
        ),
      ).toThrow();
    }
  });

  it("writes 'other' to habit_days and the upload, and keeps the true reason only in excuse_detail", async () => {
    await markExcusedDays(store.db, { from: TODAY, to: addDays(TODAY, 1), reason: "illness", now: NOW });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "excused", reason: "other" });
    expect((await queuedUploads(store)).map((row) => row.reason)).toEqual(["other", "other"]);
    expect(await store.db.getAllAsync("SELECT local_date, reason FROM excuse_detail ORDER BY local_date")).toEqual([
      { local_date: TODAY, reason: "illness" },
      { local_date: addDays(TODAY, 1), reason: "illness" },
    ]);
    expect((await readExcusedDays(store.db, TODAY, addDays(TODAY, 1))).map((day) => day.reason)).toEqual(["illness", "illness"]);
    // habitDaySyncData itself never lets a reason out.
    expect(habitDaySyncData({ ...(await readHabitDayRow(store.db, TODAY))!, reason: "menstruation" }).reason).toBe("other");
  });

  it("keeps the true reason after a pull of the same excuse, and drops it for a later excuse or a withdrawal", async () => {
    // 'illness' sorts before 'other', so a merge of the pulled 'other' at the same instant would win.
    await markExcusedDays(store.db, { from: TODAY, to: addDays(TODAY, 2), reason: "illness", now: NOW });
    const [first, second, third] = await queuedUploads(store);
    // The server stored each upload as 'other' and this device pulls them back unchanged.
    await applyRemoteHabitDay(store.db, serverWrite(null, first!));
    expect((await readExcusedDays(store.db, TODAY, TODAY))[0]?.reason).toBe("illness");

    // Another device excused the next day again later, for a reason this device never saw.
    const later = new Date(NOW.getTime() + 60_000).toISOString();
    await applyRemoteHabitDay(store.db, serverWrite(second!, { ...second!, reason: "other", excuse_updated_at: later, updated_at: later }));
    expect((await readExcusedDays(store.db, addDays(TODAY, 1), addDays(TODAY, 1)))[0]?.reason).toBe("other");

    // A withdrawal elsewhere removes the excuse and its detail.
    await applyRemoteHabitDay(store.db, serverWrite(third!, { ...third!, status: null, reason: null, excuse_updated_at: later, updated_at: later }));
    expect(await readHabitDayRow(store.db, addDays(TODAY, 2))).toMatchObject({ status: null, reason: null });
    expect(await store.db.getAllAsync("SELECT local_date FROM excuse_detail ORDER BY local_date")).toEqual([{ local_date: TODAY }]);
  });

  it("keeps an excused day excused through a server round trip and a fresh restore", async () => {
    await markExcusedDays(store.db, { from: TODAY, to: TODAY, reason: "menstruation", now: NOW });
    const [upload] = await queuedUploads(store);
    // A 1.0.21 device uploaded the legacy reason for the same day earlier; the server merges both.
    const legacy = { ...upload!, reason: "travel" as const, excuse_updated_at: "2026-11-19T08:00:00.000Z", updated_at: "2026-11-19T08:00:00.000Z" };
    const onServer = serverWrite(serverWrite(null, legacy), upload!);
    expect(onServer).toMatchObject({ status: "excused", reason: "other", excuse_updated_at: upload!.excuse_updated_at });

    // The original device pulls the merged row and keeps its own reason.
    await applyRemoteHabitDay(store.db, onServer);
    expect((await readExcusedDays(store.db, TODAY, TODAY))[0]).toMatchObject({ reason: "menstruation", covered: true });

    // A fresh install restores the account: the day is excused, with 'other'.
    const fresh = await openOutboxDatabase();
    try {
      await applyRemoteHabitDay(fresh.db, onServer);
      expect(await readHabitDays(fresh.db)).toEqual([{ localDate: TODAY, status: "excused", fullMet: false }]);
      expect((await readExcusedDays(fresh.db, TODAY, TODAY))[0]).toMatchObject({ reason: "other", covered: true });
    } finally {
      await fresh.close();
    }
  });

  it("copies an upgraded install's reasons before any pull, rewrites queued uploads and stays idempotent", async () => {
    const legacy = await openOutboxDatabase((sql) => {
      // As 1.0.21 left it: habit_days with true reasons and an upload still queued.
      sql.exec(`
        CREATE TABLE habit_days (
          local_date TEXT PRIMARY KEY, status TEXT, earned_status TEXT, reason TEXT, excuse_updated_at TEXT,
          minimum_met INTEGER NOT NULL DEFAULT 0, full_met INTEGER NOT NULL DEFAULT 0,
          manzil_cycle_completed INTEGER NOT NULL DEFAULT 0, source_session_id TEXT, credited_through TEXT, tz TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, created_at, updated_at) VALUES
          ('2026-11-10', 'excused', NULL, 'travel', '2026-11-09T08:00:00.000Z', '2026-11-09T08:00:00.000Z', '2026-11-09T08:00:00.000Z'),
          ('2026-11-11', 'done', 'done', 'illness', '2026-11-09T08:00:00.000Z', '2026-11-09T08:00:00.000Z', '2026-11-11T08:00:00.000Z'),
          ('2026-11-12', 'done', 'done', NULL, NULL, '2026-11-12T08:00:00.000Z', '2026-11-12T08:00:00.000Z');
        CREATE TABLE sync_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, operation TEXT NOT NULL, row_id TEXT NOT NULL,
          data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, synced_at TEXT
        );
        INSERT INTO sync_queue (table_name, operation, row_id, data, created_at) VALUES
          ('habit_days', 'UPDATE', '2026-11-10', '{"local_date":"2026-11-10","reason":"travel","status":"excused"}', '2026-11-09T08:00:00.000Z'),
          ('habit_days', 'UPDATE', '2026-11-12', '{"local_date":"2026-11-12","reason":null,"status":"done"}', '2026-11-12T08:00:00.000Z');
      `);
    });
    try {
      const before = await legacy.db.getAllAsync("SELECT local_date, status, excuse_updated_at, updated_at FROM habit_days ORDER BY local_date");
      for (let run = 0; run < 2; run += 1) {
        await legacy.db.withTransactionAsync((tx) => protectExcuseReasons(tx));
      }
      expect(await legacy.db.getAllAsync("SELECT local_date, reason FROM habit_days ORDER BY local_date")).toEqual([
        { local_date: "2026-11-10", reason: "other" },
        { local_date: "2026-11-11", reason: "other" },
        { local_date: "2026-11-12", reason: null },
      ]);
      // Statuses and every timestamp are unchanged, so the merge and other devices see the same excuse.
      expect(await legacy.db.getAllAsync("SELECT local_date, status, excuse_updated_at, updated_at FROM habit_days ORDER BY local_date")).toEqual(before);
      expect(await legacy.db.getAllAsync("SELECT local_date, reason, updated_at FROM excuse_detail ORDER BY local_date")).toEqual([
        { local_date: "2026-11-10", reason: "travel", updated_at: "2026-11-09T08:00:00.000Z" },
        { local_date: "2026-11-11", reason: "illness", updated_at: "2026-11-09T08:00:00.000Z" },
      ]);
      const queued = await legacy.db.getAllAsync<{ data: string }>("SELECT data FROM sync_queue ORDER BY id");
      expect(queued.map((row) => (JSON.parse(row.data) as { reason: string | null }).reason)).toEqual(["other", null]);
      expect(await legacy.db.getFirstAsync("SELECT COUNT(*) AS n FROM sync_queue")).toEqual({ n: 2 });

      // The first pull after the update: the server row holds the legacy reason at the same instant.
      await applyRemoteHabitDay(legacy.db, {
        local_date: "2026-11-10",
        status: "excused",
        earned_status: null,
        reason: "travel",
        excuse_updated_at: "2026-11-09T08:00:00Z",
        minimum_met: 0,
        full_met: 0,
        manzil_cycle_completed: 0,
        source_session_id: null,
        credited_through: null,
        tz: null,
        created_at: "2026-11-09T08:00:00.000Z",
        updated_at: "2026-11-09T08:00:00.000Z",
      });
      expect((await readExcusedDays(legacy.db, "2026-11-10", "2026-11-11")).map((day) => day.reason)).toEqual(["travel", "illness"]);
      expect(await readHabitDayRow(legacy.db, "2026-11-10")).toMatchObject({ reason: "other" });
    } finally {
      await legacy.close();
    }
  });

  it("never shows a reason from another account's excuse on the same date", async () => {
    await markExcusedDays(store.db, { from: TODAY, to: TODAY, reason: "illness", now: NOW });
    // A restore of another account replaces habit_days; its excuse was written at another time.
    await store.db.runAsync("DELETE FROM habit_days");
    const other = "2026-11-18T07:00:00.000Z";
    await applyRemoteHabitDay(store.db, {
      local_date: TODAY,
      status: "excused",
      earned_status: null,
      reason: "other",
      excuse_updated_at: other,
      minimum_met: 0,
      full_met: 0,
      manzil_cycle_completed: 0,
      source_session_id: null,
      credited_through: null,
      tz: null,
      created_at: other,
      updated_at: other,
    });
    expect((await readExcusedDays(store.db, TODAY, TODAY))[0]?.reason).toBe("other");
    expect(await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM excuse_detail")).toEqual({ n: 0 });
  });

  it("drops the detail when the excuse is withdrawn here", async () => {
    await markExcusedDays(store.db, { from: TODAY, to: TODAY, reason: "travel", now: NOW });
    await clearExcusedDay(store.db, { date: TODAY, now: new Date(NOW.getTime() + 1000) });
    expect(await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM excuse_detail")).toEqual({ n: 0 });
    expect((await queuedUploads(store)).every((row) => row.reason === null || row.reason === "other")).toBe(true);
  });

  it("clears the engagement log, excuse reasons and device engagement keys, and keeps wird days, the plan and the address", async () => {
    await markExcusedDays(store.db, { from: TODAY, to: TODAY, reason: "illness", now: NOW });
    await logEngagement(store.db, { kind: "motivation", data: { answer: "a1", automaticity: 5 }, now: NOW });
    await storePick(store.db, { surface: "home", date: TODAY, slot: "open:calm", key: "home.open", now: NOW });
    await store.db.withTransactionAsync(async (tx) => {
      await putUserSetting(tx, ENGAGEMENT_ADDRESS_KEY, "f");
      await putUserSetting(tx, "device_engagement_listener", "Ustadh Ahmad");
      await putUserSetting(tx, "device_engagement_learned", "{}");
      await putUserSetting(tx, HABIT_SETTING_KEYS.calmEvenings, "true");
      await putUserSetting(tx, "hifz_plan", "{}");
    });
    const queuedBefore = await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM sync_queue");
    await clearEngagementData(store.db);
    expect(await readEngagementLog(store.db)).toEqual([]);
    expect(await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM excuse_detail")).toEqual({ n: 0 });
    const keys = await store.db.getAllAsync<{ key: string }>("SELECT key FROM user_settings ORDER BY key");
    expect(keys.map((row) => row.key)).toEqual([ENGAGEMENT_ADDRESS_KEY, HABIT_SETTING_KEYS.calmEvenings, "hifz_plan"]);
    expect(await readHabitDays(store.db)).toEqual([{ localDate: TODAY, status: "excused", fullMet: false }]);
    expect((await readExcusedDays(store.db, TODAY, TODAY))[0]?.reason).toBe("other");
    // Nothing is uploaded: none of it ever synced.
    expect(await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM sync_queue")).toEqual(queuedBefore);
  });
});
