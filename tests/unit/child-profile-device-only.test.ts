import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { fullSync } from "@/lib/database/sync";
import { decodeSyncQueueEntry } from "@/lib/database/sync-payloads";
import { enqueueSync } from "@/lib/database/sync-queue";
import { isSyncableUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { keepProfileOnDevice, LEGACY_PROFILE_KEY, PROFILE_KEY, readHabitSettings } from "@/lib/habit/settings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * D-27, owner decision 2026-11-30: "Setting up for my child" stays on this device. It is never
 * uploaded, a value from the account never changes it, and it survives a restart and an account
 * restore. Earlier builds of this branch synced it as habit_profile. Supabase is mocked; SQLite, the
 * queue, the push decoder and the pull are real.
 */
const USER_ID = "00000000-0000-4000-8000-000000000001";
const OLD = "2026-01-01T00:00:00.000Z";
const NEW = "2099-02-01T00:00:00.000Z";

let mockSession: Session | null = null;
const mockRows = new Map<string, Record<string, unknown>[]>();
const mockUpserts: { table: string; row: Record<string, unknown> }[] = [];

class MockQuery {
  private since: string | null = null;
  constructor(private readonly table: string) {}
  select() {
    return this;
  }
  eq() {
    return this;
  }
  limit() {
    return this;
  }
  gt(_column: string, value: string) {
    this.since = value;
    return this;
  }
  order() {
    return this;
  }
  async range(start: number, end: number) {
    const mode = this.since === null ? "restore" : "incremental";
    const rows = (mockRows.get(`${this.table}:${mode}`) ?? []).map((row) => ({
      user_id: USER_ID,
      synced_at: NEW,
      ...row,
    }));
    return { data: rows.slice(start, end + 1), error: null };
  }
  async upsert(row: Record<string, unknown>) {
    mockUpserts.push({ table: this.table, row });
    return { error: null };
  }
  then<T>(onfulfilled?: (value: { data: unknown[]; error: null }) => T) {
    return Promise.resolve({ data: [] as unknown[], error: null }).then(onfulfilled);
  }
}

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) },
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabase: { from: (table: string) => new MockQuery(table) },
}));
jest.mock("@/lib/achievements/queries", () => ({
  ...jest.requireActual<typeof import("@/lib/achievements/queries")>("@/lib/achievements/queries"),
  backfillAchievements: async () => 0,
}));

let store: OutboxDatabase;
let dir: string;
let path: string;

const setting = (key: string) =>
  (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
const profile = async () => (await readHabitSettings(store.db)).profile;
/** Every upload of either profile key, as the server would receive it. */
const profileUploads = () =>
  mockUpserts.filter(({ table, row }) => table === "user_settings" && String(row.key).includes("profile"));
const queuedProfileRows = () =>
  store.sql
    .prepare("SELECT operation, row_id, data FROM sync_queue WHERE row_id LIKE '%profile%' ORDER BY id")
    .all() as { operation: string; row_id: string; data: string }[];
const putRaw = (key: string, value: string) =>
  store.sql
    .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)")
    .run(key, value, OLD);
/** This account was restored here before, so a sync pushes, then pulls changes since OLD. */
const markRestored = () => {
  putRaw(`sync_account_restore_${USER_ID}_20260614_account_restore_v1`, "true");
  putRaw(`sync_initial_backfill_${USER_ID}_20260525_sync_v1`, "true");
  putRaw(`sync_user_settings_backfill_${USER_ID}_20260528_user_settings_v1`, "true");
  putRaw(`sync_habit_backfill_${USER_ID}_20261113_habit_v1`, "true");
  putRaw("last_pull_at", OLD);
};
/** The app closes and starts again: the same file, the schema step and the start's profile step. */
const restart = async () => {
  await store.close();
  store = await openOutboxDatabase(undefined, path);
  await store.db.withTransactionAsync((tx) => keepProfileOnDevice(tx));
};
const remoteSetting = (key: string, value: string, extra: Record<string, unknown> = {}) => ({
  key,
  value,
  updated_at: NEW,
  deleted_at: null,
  ...extra,
});

beforeEach(async () => {
  mockRows.clear();
  mockUpserts.length = 0;
  observeAuthSession(null);
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: "10000000-0000-4000-8000-000000000001" }),
  ).toString("base64url");
  mockSession = {
    user: { id: USER_ID, aud: "authenticated", created_at: OLD, app_metadata: {}, user_metadata: {} },
    access_token: `e30.${payload}.c2ln`,
    refresh_token: "synthetic",
    token_type: "bearer",
    expires_in: 3600,
  };
  observeAuthSession(mockSession);
  jest.spyOn(console, "warn").mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), "hafiz-child-profile-"));
  path = join(dir, "user.db");
  store = await openOutboxDatabase(undefined, path);
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
  mockSession = null;
  observeAuthSession(null);
  jest.restoreAllMocks();
});

describe("the child setup choice stays on this device (D-27)", () => {
  it("never puts the choice in a sync upload", async () => {
    await completeOnboarding(store.db, "child", null);
    await writeUserSetting(store.db, PROFILE_KEY, "self");
    await writeUserSetting(store.db, PROFILE_KEY, "child");
    markRestored();
    await fullSync(store.db);

    expect(mockUpserts.some(({ row }) => row.key === "onboarding_completed")).toBe(true);
    expect(profileUploads()).toEqual([]);
    expect(await profile()).toBe("child");
    // Neither the device key nor the earlier synced key can enter an upload.
    expect(isSyncableUserSetting(PROFILE_KEY)).toBe(false);
    expect(isSyncableUserSetting(LEGACY_PROFILE_KEY)).toBe(false);
  });

  it("drops an earlier build's queued upload of the choice and sends only an empty tombstone", async () => {
    // An earlier build saved the choice as the synced key and queued it; it was never sent.
    putRaw(LEGACY_PROFILE_KEY, "child");
    await enqueueSync(
      store.db,
      "user_settings",
      "UPDATE",
      LEGACY_PROFILE_KEY,
      remoteSetting(LEGACY_PROFILE_KEY, "child"),
    );
    const stale = store.sql.prepare("SELECT * FROM sync_queue WHERE row_id = ?").get(LEGACY_PROFILE_KEY);
    // Even if that row reached the uploader, it would be refused rather than sent.
    expect(() => decodeSyncQueueEntry(stale, USER_ID)).toThrow("Invalid synced user_settings payload");

    await restart();
    expect(queuedProfileRows().map((row) => `${row.operation}:${row.row_id}`)).toEqual([
      `DELETE:${LEGACY_PROFILE_KEY}`,
    ]);
    markRestored();
    await fullSync(store.db);

    expect(profileUploads()).toEqual([
      {
        table: "user_settings",
        row: expect.objectContaining({ key: LEGACY_PROFILE_KEY, value: "", deleted_at: expect.any(String) }),
      },
    ]);
    // This device keeps the choice it had.
    expect(await profile()).toBe("child");
  });

  it("ignores a value from another device on a pull, now and after a restart", async () => {
    markRestored();
    // Another device on an earlier build synced "child"; a malformed upload carries the device key.
    mockRows.set("user_settings:incremental", [
      remoteSetting(LEGACY_PROFILE_KEY, "child"),
      remoteSetting(PROFILE_KEY, "child"),
      remoteSetting("habit_month_goal", "20"),
    ]);
    await fullSync(store.db);

    expect(setting("habit_month_goal")).toBe("20");
    expect(setting(LEGACY_PROFILE_KEY)).toBeUndefined();
    expect(setting(PROFILE_KEY)).toBeUndefined();
    expect(await profile()).toBe("self");

    await restart();
    expect(await profile()).toBe("self");
    expect(queuedProfileRows()).toEqual([]);
  });

  it("keeps a parent's choice when the account says otherwise", async () => {
    await completeOnboarding(store.db, "child", null);
    markRestored();
    mockRows.set("user_settings:incremental", [
      remoteSetting(LEGACY_PROFILE_KEY, "self"),
      remoteSetting(PROFILE_KEY, "", { deleted_at: NEW }),
    ]);
    await fullSync(store.db);
    expect(await profile()).toBe("child");

    await restart();
    expect(await profile()).toBe("child");
  });

  it("ignores the account's value on an account restore and keeps this device's choice", async () => {
    // A fresh install: the restore replaces the synced settings without asking.
    mockRows.set("user_settings:restore", [
      remoteSetting(LEGACY_PROFILE_KEY, "child"),
      remoteSetting("habit_month_goal", "20"),
    ]);
    const result = await fullSync(store.db);
    expect(result.accountRestored).toBe(true);
    expect(setting("habit_month_goal")).toBe("20");
    expect(setting(LEGACY_PROFILE_KEY)).toBeUndefined();
    await restart();
    expect(await profile()).toBe("self");
  });

  it("survives app restarts and a later account restore", async () => {
    // The Wird settings switch, signed out.
    await writeUserSetting(store.db, PROFILE_KEY, "child");
    await restart();
    expect(await profile()).toBe("child");

    await writeUserSetting(store.db, PROFILE_KEY, "self");
    await restart();
    expect(await profile()).toBe("self");
    await writeUserSetting(store.db, PROFILE_KEY, "child");

    // Signing in on this device restores the account; the device-only choice is outside its scope.
    mockRows.set("user_settings:restore", [remoteSetting("habit_month_goal", "20")]);
    const result = await fullSync(store.db);
    expect(result.accountRestored).toBe(true);
    expect(setting("habit_month_goal")).toBe("20");
    await restart();
    expect(await profile()).toBe("child");
    expect(queuedProfileRows()).toEqual([]);
    expect(profileUploads()).toEqual([]);
  });
});
