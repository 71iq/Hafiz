import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { fullSync } from "@/lib/database/sync";
import { writeUserSetting } from "@/lib/database/user-settings";
import { HABIT_SETTING_KEYS, parseHabitSettings, readHabitSettings, settleMonthCalendar } from "@/lib/habit/settings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * GR2-01 review: the month calendar this device settles from its language is a default, so a real
 * choice made on another device wins after the next sync, even when that choice is older than the
 * settle. Supabase is mocked; SQLite, the queue, the push and the pull are real.
 */
const USER_ID = "00000000-0000-4000-8000-000000000002";
const OLD = "2026-01-01T00:00:00.000Z";
/** The explicit choice on device A: before this device's settle, after OLD. */
const CHOSEN_AT = "2026-06-01T10:00:00.000Z";
const SYNCED_AT = "2099-02-01T00:00:00.000Z";
const KEY = HABIT_SETTING_KEYS.monthCalendar;

const mockRows = new Map<string, Record<string, unknown>[]>();
const mockUpserts: { table: string; row: Record<string, unknown> }[] = [];
let mockSession: Session | null = null;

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
      synced_at: SYNCED_AT,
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
const calendarUploads = () => mockUpserts.filter(({ table, row }) => table === "user_settings" && row.key === KEY);

beforeEach(async () => {
  mockRows.clear();
  mockUpserts.length = 0;
  observeAuthSession(null);
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: "10000000-0000-4000-8000-000000000002" }),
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
  dir = mkdtempSync(join(tmpdir(), "hafiz-month-calendar-"));
  store = await openOutboxDatabase(undefined, join(dir, "user.db"));
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
  mockSession = null;
  observeAuthSession(null);
  jest.restoreAllMocks();
});

describe("the settled month calendar never beats a real choice (GR2-01)", () => {
  it("an older explicit Hijri choice from another device wins over this device's later English settle", async () => {
    markRestored();
    // Device B, English, has not pulled: it settles Gregorian after A chose Hijri.
    expect(await settleMonthCalendar(store.db, parseHabitSettings(new Map()), "en")).toBe("gregorian");
    mockRows.set("user_settings:incremental", [{ key: KEY, value: "hijri", updated_at: CHOSEN_AT, deleted_at: null }]);
    await fullSync(store.db);

    // The upload carries a time any real choice beats, so the server's keep-newer trigger keeps A's row.
    const uploads = calendarUploads();
    expect(uploads.length).toBeLessThanOrEqual(1);
    for (const { row } of uploads) expect(String(row.updated_at) < CHOSEN_AT).toBe(true);
    // The pull applies A's choice here.
    expect((await readHabitSettings(store.db)).monthCalendar).toBe("hijri");
  });

  it("a choice made on this device after the settle is a real write and is kept", async () => {
    markRestored();
    await settleMonthCalendar(store.db, parseHabitSettings(new Map()), "en");
    await writeUserSetting(store.db, KEY, "hijri");
    mockRows.set("user_settings:incremental", [
      { key: KEY, value: "gregorian", updated_at: CHOSEN_AT, deleted_at: null },
    ]);
    await fullSync(store.db);
    expect((await readHabitSettings(store.db)).monthCalendar).toBe("hijri");
    expect(calendarUploads().at(-1)?.row).toEqual(expect.objectContaining({ key: KEY, value: "hijri" }));
  });
});
