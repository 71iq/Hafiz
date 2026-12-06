import { deleteUserSetting, isSyncableUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { keepProfileOnDevice, LEGACY_PROFILE_KEY, PROFILE_KEY, readHabitSettings } from "@/lib/habit/settings";
import { writeHifzPlan, DEFAULT_HIFZ_PLAN } from "@/lib/hifz/plan";
import { completeOnboarding, ENGAGEMENT_ONBOARDING_KEY, recordFirstVisit, recordFirstVisitEnd } from "@/lib/engagement/onboarding";
import { writeAllDecksFilter } from "@/lib/fsrs/smart-decks";
import { enqueueSync } from "@/lib/database/sync-queue";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const OLD = "2026-01-01T00:00:00.000Z";
let store: OutboxDatabase;

function setting(key: string) {
  return store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key)?.value;
}

function queued() {
  return store.sql
    .prepare("SELECT operation, row_id FROM sync_queue ORDER BY id")
    .all()
    .map((row) => `${row.operation}:${row.row_id}`);
}

function deckFilterKeys() {
  return store.sql
    .prepare("SELECT key FROM user_settings WHERE key LIKE 'smart_deck_filter_%' ORDER BY key")
    .all()
    .map((row) => String(row.key));
}

beforeEach(async () => {
  store = await openOutboxDatabase();
  store.sql
    .prepare("INSERT INTO user_settings (key, value, updated_at) VALUES ('daily_review_limit', '20', ?)")
    .run(OLD);
});

afterEach(async () => {
  await store.close();
});

describe("RF-172 user setting writes and their upload queue", () => {
  it("keeps the first launch and earliest visit end locally across remounts, background and restart", async () => {
    const launch = new Date(OLD);
    const background = new Date(launch.getTime() + 90_000);
    const nextLaunch = new Date(launch.getTime() + 3_600_000);
    await recordFirstVisit(store.db, launch);
    await recordFirstVisit(store.db, launch);
    await recordFirstVisitEnd(store.db, background);
    await recordFirstVisit(store.db, nextLaunch);
    expect(store.sql.prepare("SELECT key, at FROM engagement_log ORDER BY at").all()).toEqual([
      { key: "first_launch", at: launch.toISOString() },
      { key: "first_run_end", at: background.toISOString() },
    ]);
    expect(queued()).toEqual([]);
    store.sql.exec("DELETE FROM engagement_log");
    await recordFirstVisit(store.db, nextLaunch);
    expect(store.sql.prepare("SELECT count(*) AS n FROM engagement_log").get()?.n).toBe(0);
  });

  it("closes an interrupted first visit at the next startup and excludes an existing completion", async () => {
    await writeUserSetting(store.db, "onboarding_completed", "true");
    await recordFirstVisit(store.db, new Date(OLD));
    expect(store.sql.prepare("SELECT count(*) AS n FROM engagement_log").get()?.n).toBe(0);
    store.sql.exec("DELETE FROM user_settings WHERE key = 'onboarding_completed'");
    await recordFirstVisit(store.db, new Date(OLD));
    const restart = new Date("2026-01-02T00:00:00Z");
    await recordFirstVisit(store.db, restart);
    expect(store.sql.prepare("SELECT at FROM engagement_log WHERE key = 'first_run_end'").get()?.at).toBe(restart.toISOString());
  });

  it("derives the revision profile only from a review-only plan and known full coverage", async () => {
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, method: "review_only" });
    expect((await readHabitSettings(store.db)).hafiz).toBe(false);
    await writeUserSetting(store.db, "habit_declared_whole_quran", "true");
    expect((await readHabitSettings(store.db)).hafiz).toBe(true);
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, method: "standard" });
    expect((await readHabitSettings(store.db)).hafiz).toBe(false);
    expect(queued()).not.toContain("UPDATE:hafiz");
  });

  it("commits the child's profile and completion together, keeping the profile and Arabic address on this device", async () => {
    store.failQueueInsert(2);
    await expect(completeOnboarding(store.db, "child", "f")).rejects.toThrow();
    expect(setting(PROFILE_KEY)).toBeUndefined();
    expect(setting("device_engagement_address")).toBeUndefined();
    expect(queued()).toEqual([]);

    await completeOnboarding(store.db, "child", "f");
    expect(setting("device_engagement_address")).toBe("f");
    expect(setting(PROFILE_KEY)).toBe("child");
    expect((await readHabitSettings(store.db)).profile).toBe("child");
    expect(setting("onboarding_completed")).toBe("true");
    // Owner decision 2026-11-30 (D-27): the child choice is never queued for the server.
    expect(isSyncableUserSetting(PROFILE_KEY)).toBe(false);
    expect(queued()).toEqual([`UPDATE:${ENGAGEMENT_ONBOARDING_KEY}`, "UPDATE:onboarding_completed"]);
    await completeOnboarding(store.db, null, null);
    expect(setting("device_engagement_address")).toBe("f");
    expect(setting(PROFILE_KEY)).toBe("child");
    expect(queued().some((entry) => entry.includes("profile"))).toBe(false);
  });

  it("moves an earlier synced profile to this device, drops its upload and deletes the server copy", async () => {
    // An earlier build saved and queued the synced key.
    store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, 'child', ?)").run(LEGACY_PROFILE_KEY, OLD);
    await enqueueSync(store.db, "user_settings", "UPDATE", LEGACY_PROFILE_KEY, {
      key: LEGACY_PROFILE_KEY,
      value: "child",
      updated_at: OLD,
      deleted_at: null,
    });
    expect(queued()).toEqual([`UPDATE:${LEGACY_PROFILE_KEY}`]);

    await keepProfileOnDevice(store.db);
    expect(setting(PROFILE_KEY)).toBe("child");
    expect(setting(LEGACY_PROFILE_KEY)).toBeUndefined();
    expect(queued()).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);
    expect((await readHabitSettings(store.db)).profile).toBe("child");

    // Nothing left to move: the next start queues nothing more.
    await keepProfileOnDevice(store.db);
    expect(queued()).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);

    // A leftover synced row never replaces this device's own choice.
    await writeUserSetting(store.db, PROFILE_KEY, "self");
    store.sql
      .prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, 'child', ?)")
      .run(LEGACY_PROFILE_KEY, OLD);
    await keepProfileOnDevice(store.db);
    expect(setting(PROFILE_KEY)).toBe("self");
    expect(setting(LEGACY_PROFILE_KEY)).toBeUndefined();
    expect(queued()).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);
  });

  it("rolls back a syncable setting when its queue write fails, then saves and queues it on retry", async () => {
    store.failQueueInsert(1);

    await expect(writeUserSetting(store.db, "daily_review_limit", "30")).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );

    expect(setting("daily_review_limit")).toBe("20");
    expect(queued()).toEqual([]);

    await writeUserSetting(store.db, "daily_review_limit", "30");

    expect(setting("daily_review_limit")).toBe("30");
    expect(queued()).toEqual(["UPDATE:daily_review_limit"]);
  });

  it("keeps a syncable setting when its tombstone queue write fails, then deletes and queues it on retry", async () => {
    store.failQueueInsert(1);

    await expect(deleteUserSetting(store.db, "daily_review_limit")).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );

    expect(setting("daily_review_limit")).toBe("20");
    expect(queued()).toEqual([]);

    await deleteUserSetting(store.db, "daily_review_limit");

    expect(setting("daily_review_limit")).toBeUndefined();
    expect(queued()).toEqual(["DELETE:daily_review_limit"]);
  });

  it("saves local-only settings without queueing an upload", async () => {
    await writeUserSetting(store.db, "device_habit_grace_note_seen", "2026-11-12");
    await deleteUserSetting(store.db, "device_habit_grace_note_seen");
    await writeUserSetting(store.db, "notif_prayer_location", "{}");
    await writeUserSetting(store.db, "theme", "dark");

    expect(setting("theme")).toBe("dark");
    expect(queued()).toEqual([]);
  });

  it("queues the plan, habit and onboarding settings (spec 7.6, ONB-05)", async () => {
    await writeUserSetting(store.db, "onboarding_completed", "true");
    await writeUserSetting(store.db, "hifz_minimum_wird", JSON.stringify({ pages: 1, minutes: 5 }));
    await writeUserSetting(store.db, "habit_week_start", "6");

    expect(queued()).toEqual(["UPDATE:onboarding_completed", "UPDATE:hifz_minimum_wird", "UPDATE:habit_week_start"]);
  });

  it("writes every deck filter or none when a later queue write fails", async () => {
    store.failQueueInsert(3);

    await expect(writeAllDecksFilter(store.db, { type: "all" })).rejects.toThrow("Synthetic sync_queue write failure");

    expect(deckFilterKeys()).toEqual([]);
    expect(queued()).toEqual([]);

    await writeAllDecksFilter(store.db, { type: "all" });

    const keys = deckFilterKeys();
    expect(keys.length).toBeGreaterThan(2);
    expect([...queued()].sort()).toEqual(keys.map((key) => `UPDATE:${key}`).sort());
    expect(new Set(keys.map(setting))).toEqual(new Set([JSON.stringify({ type: "all" })]));
  });
});
