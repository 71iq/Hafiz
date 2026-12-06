import { addDays, localDateOf } from "@/lib/habit/dates";
import {
  ENGAGEMENT_LOG_RETENTION_DAYS,
  logEngagement,
  pruneEngagementLog,
  readEngagementLog,
  readLastPickBefore,
  readPick,
  readPicks,
  storePick,
} from "@/lib/engagement/log";
import { acquireEngagementLock, ENGAGEMENT_LOCK_TTL_MS, releaseEngagementLock, withEngagementLock } from "@/lib/engagement/lock";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const NOW = new Date("2026-11-20T10:00:00.000Z");

describe("engagement_log (2.2, D-10)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("stores one pick per surface, date and slot, and a replan reads it back", async () => {
    const date = localDateOf(NOW);
    await storePick(store.db, { surface: "notification", date, slot: "evening", key: "notifTGainZ3", now: NOW });
    await storePick(store.db, { surface: "widget", date, slot: "2026-11-20T18:00", key: "w.calm.z2", now: NOW });
    expect(await readPick(store.db, { surface: "notification", date, slot: "evening" })).toBe("notifTGainZ3");
    // The state behind the slot changed: the new pick replaces the old one.
    await storePick(store.db, { surface: "notification", date, slot: "evening", key: "notifTGainZ5", now: NOW });
    expect(await readPick(store.db, { surface: "notification", date, slot: "evening" })).toBe("notifTGainZ5");
    expect((await readPicks(store.db, "notification", date)).map((pick) => pick.key)).toEqual(["notifTGainZ5"]);
    expect(await readPick(store.db, { surface: "home", date, slot: "evening" })).toBeNull();
  });

  it("reads the latest pick of a slot before a date, with no window and no other slot", async () => {
    const today = localDateOf(NOW);
    const pick = (date: string, slot: string, key: string) =>
      storePick(store.db, { surface: "session", date, slot, key, now: NOW });
    await pick(addDays(today, -40), "clip.a06", "A06b");
    await pick(addDays(today, -30), "clip.a06", "A06");
    await pick(addDays(today, -1), "done", "se.z.done3");
    await pick(today, "clip.a06", "A06b");
    const before = { surface: "session", slot: "clip.a06", before: today };
    expect(await readLastPickBefore(store.db, before)).toBe("A06");
    expect(await readLastPickBefore(store.db, { ...before, surface: "home" })).toBeNull();
  });

  it("keeps 180 days and prunes older rows", async () => {
    const today = localDateOf(NOW);
    const kept = new Date(NOW.getTime() - ENGAGEMENT_LOG_RETENTION_DAYS * 86_400_000);
    const old = new Date(NOW.getTime() - (ENGAGEMENT_LOG_RETENTION_DAYS + 1) * 86_400_000);
    await logEngagement(store.db, { kind: "motivation", data: { answer: "a1" }, now: old });
    await logEngagement(store.db, { kind: "motivation_skip", now: kept });
    await storePick(store.db, { surface: "home", date: addDays(today, -200), slot: "open", key: "home.open", now: old });
    await pruneEngagementLog(store.db, NOW);
    const rows = await readEngagementLog(store.db);
    expect(rows.map((row) => row.kind)).toEqual(["motivation_skip"]);
  });

  it("reads events by kind and date with their data", async () => {
    await logEngagement(store.db, { kind: "offer", key: "calm", data: { choice: null, source: "motivation" }, now: NOW });
    await logEngagement(store.db, { kind: "open", data: { open: true }, now: NOW });
    const offers = await readEngagementLog(store.db, { kinds: ["offer"], since: localDateOf(NOW) });
    expect(offers).toEqual([
      expect.objectContaining({ kind: "offer", key: "calm", data: { choice: null, source: "motivation" }, localDate: localDateOf(NOW) }),
    ]);
  });
});

describe("engagement_lock (3.13)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("lets one owner hold it, refuses another, and frees it on release", async () => {
    expect(await acquireEngagementLock(store.db, "foreground", NOW)).toBe(true);
    expect(await acquireEngagementLock(store.db, "background", NOW)).toBe(false);
    // The holder may take it again, which renews it.
    expect(await acquireEngagementLock(store.db, "foreground", new Date(NOW.getTime() + 60_000))).toBe(true);
    await releaseEngagementLock(store.db, "foreground");
    expect(await acquireEngagementLock(store.db, "background", NOW)).toBe(true);
  });

  it("expires a holder that never released it after 2 minutes", async () => {
    expect(await acquireEngagementLock(store.db, "killed", NOW)).toBe(true);
    expect(await acquireEngagementLock(store.db, "foreground", new Date(NOW.getTime() + ENGAGEMENT_LOCK_TTL_MS - 1))).toBe(false);
    expect(await acquireEngagementLock(store.db, "foreground", new Date(NOW.getTime() + ENGAGEMENT_LOCK_TTL_MS + 1))).toBe(true);
  });

  it("runs work under the lock once, skips contended work and releases after a failure", async () => {
    const work = jest.fn(async () => {
      // A second runner while the first holds the lock does nothing.
      expect(await withEngagementLock(store.db, "background", async () => "ran", NOW)).toBeNull();
      return "done";
    });
    expect(await withEngagementLock(store.db, "foreground", work, NOW)).toBe("done");
    expect(work).toHaveBeenCalledTimes(1);
    await expect(
      withEngagementLock(store.db, "foreground", async () => {
        throw new Error("plan failed");
      }, NOW),
    ).rejects.toThrow("plan failed");
    expect(await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM engagement_lock")).toEqual({ n: 0 });
  });
});

describe("local schema for existing installs", () => {
  it("adds the engagement tables to a database an older version left, without touching its rows", async () => {
    const legacy = await openOutboxDatabase((sql) => {
      sql.exec(`
        CREATE TABLE notification_log (
          id TEXT PRIMARY KEY, type TEXT NOT NULL, template_id TEXT NOT NULL, local_date TEXT NOT NULL,
          scheduled_for TEXT NOT NULL, os_id TEXT, delivered_at TEXT, opened_at TEXT,
          converted INTEGER NOT NULL DEFAULT 0, cancelled_at TEXT
        );
        INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for) VALUES
          ('n1', 'wird_reminder', '3', '2026-11-19', '2026-11-19T05:00:00.000Z');
      `);
    });
    try {
      const tables = await legacy.db.getAllAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('engagement_log', 'engagement_lock', 'excuse_detail') ORDER BY name",
      );
      expect(tables.map((row) => row.name)).toEqual(["engagement_lock", "engagement_log", "excuse_detail"]);
      expect(await legacy.db.getFirstAsync("SELECT id FROM notification_log")).toEqual({ id: "n1" });
      const indexes = await legacy.db.getAllAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'engagement_log' AND name LIKE 'idx_%' ORDER BY name",
      );
      expect(indexes.map((row) => row.name)).toEqual(["idx_engagement_log_kind_date", "idx_engagement_log_pick"]);
    } finally {
      await legacy.close();
    }
  });
});
