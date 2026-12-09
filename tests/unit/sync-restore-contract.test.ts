import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { createSchema } from "@/lib/database/schema";
import {
  acceptRestoreConsent,
  cancelRestoreConsent,
  clearRestoreConsentRequests,
  fullSync,
  readRestorePause,
  refreshRestoreConsent,
  restorePauseKey,
  RESTORE_CONSENT_TTL_MS,
  type SyncResult,
} from "@/lib/database/sync";
import type { AppDatabase, TransactionDatabase } from "@/lib/database/types";
import { makeSession } from "@/tests/jest/auth";
import { insertRow, putSetting, SYNTHETIC_NEW_ISO as T1, SYNTHETIC_OLD_ISO as T0 } from "@/tests/jest/fsrs";
import { expectSource, readSource } from "@/tests/jest/source-contract";

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}`);
  const exportStart = source.indexOf(`export async function ${name}`);
  const fnStart = start >= 0 ? start : exportStart;
  expect(fnStart).toBeGreaterThanOrEqual(0);
  const braceStart = source.indexOf("{\n", fnStart);
  expect(braceStart).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") depth -= 1;
    if (depth === 0) return source.slice(braceStart, i + 1);
  }
  throw new Error(`Could not parse function body for ${name}`);
}

describe("account sync restore contract", () => {
  it("restores or asks for consent before pushing, fetches before clearing, and shares one replaced scope", () => {
    const syncSource = readSource("lib/database/sync.ts");
    const fullBody = functionBody(syncSource, "fullSync");
    expect(fullBody.indexOf("readRestorePause")).toBeGreaterThanOrEqual(0);
    expect(fullBody.indexOf("readRestorePause")).toBeLessThan(fullBody.indexOf("restoreAccountDataIfNeeded"));
    expect(fullBody.indexOf("restoreAccountDataIfNeeded")).toBeLessThan(fullBody.indexOf("needs_restore_consent"));
    expect(fullBody.indexOf("needs_restore_consent")).toBeLessThan(fullBody.indexOf("runOrdinarySync"));
    expect(functionBody(syncSource, "runOrdinarySync")).toContain("pushSyncQueue");

    const restoreBody = functionBody(syncSource, "restoreAccountDataIfNeeded");
    expect(restoreBody.indexOf("fetchRemoteAccountRows")).toBeGreaterThanOrEqual(0);
    expect(restoreBody.indexOf("fetchRemoteAccountRows")).toBeLessThan(restoreBody.indexOf("replaceLocalAccountData"));
    expect(restoreBody.indexOf("fetchRemoteAccountRows")).toBeLessThan(restoreBody.indexOf("prepareRestoreConsent"));
    expect(functionBody(syncSource, "replaceLocalAccountData")).toContain("clearLocalSyncableData");

    const scope = syncSource.slice(
      syncSource.indexOf("const REPLACED_LOCAL_TABLES"),
      syncSource.indexOf("];", syncSource.indexOf("const REPLACED_LOCAL_TABLES")),
    );
    for (const table of [
      "study_cards", "study_log", "bookmarks", "highlights", "private_notes",
      "reflection_journey_entries", "achievement_unlocks", "user_word_meanings",
      "habit_days", "review_sessions", "recitation_errors", "sync_queue", "qf_sync_queue",
    ]) {
      expect(scope).toContain(`table: "${table}"`);
    }
    for (const name of ["clearLocalSyncableData", "readReplacedLocalState"]) {
      expectSource(functionBody(syncSource, name), { contain: ["REPLACED_LOCAL_TABLES", "isReplacedUserSetting"] });
    }
  });

  it("guards server surah progress restore order, monotonicity and owner profile display (W12)", () => {
    const updateProfileStats = functionBody(readSource("lib/fsrs/leaderboard-sync.ts"), "updateProfileStats");
    expect(updateProfileStats.indexOf("canWriteAccountDerivedStats")).toBeLessThan(
      updateProfileStats.indexOf("getLocalSurahProgress"),
    );
    expectSource(updateProfileStats, {
      contain: [
        "Math.max(row.totalCards, existing?.total_cards ?? 0)",
        "Math.max(row.memorized, existing?.memorized_cards ?? 0)",
      ],
    });
    expectSource(readSource("components/profile/ProfileModalContent.tsx"), {
      contain: ["const surahProgress = showsLocalFigures ? localSurahProgress : [];"],
      notContain: ["chooseRicherSurahProgress", "fetchPublicSurahProgress"],
    });
  });
});

// ─── W07 restore consent behavior against real SQLite ──────────────────────

const USER_A = "00000000-0000-4000-8000-000000000001";
const USER_B = "00000000-0000-4000-8000-000000000002";
let mockSession: Session | null = null;
let mockRemote: Record<string, Record<string, unknown>[]> = {};
let mockPageErrors = new Map<string, Error>();
const mockRequests: { table: string; incremental: boolean; offset: number }[] = [];
const mockUploads: { table: string; row: Record<string, unknown> }[] = [];

class MockRestoreQuery {
  private incremental = false;
  constructor(private readonly table: string) {}
  select() { return this; }
  eq() { return this; }
  gt() { this.incremental = true; return this; }
  order() { return this; }
  limit() { return this; }
  delete() { return this; }
  lte() { return this; }
  async range(start: number, end: number) {
    mockRequests.push({ table: this.table, incremental: this.incremental, offset: start });
    const error = mockPageErrors.get(`${this.table}:${start}`);
    if (error) return { data: null, error };
    const rows = this.incremental ? [] : (mockRemote[this.table] ?? []);
    return { data: rows.slice(start, end + 1).map((r) => ({ ...r })), error: null };
  }
  async upsert(row: Record<string, unknown>) {
    mockUploads.push({ table: this.table, row });
    return { error: null };
  }
  then<T>(onfulfilled?: ((value: { data: unknown[]; error: null }) => T) | null) {
    return Promise.resolve({ data: [] as unknown[], error: null }).then(onfulfilled ?? undefined);
  }
}

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) },
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabase: { from: (table: string) => new MockRestoreQuery(table) },
}));
jest.mock("@/lib/achievements/queries", () => ({
  backfillAchievements: jest.fn(async () => 0),
  insertRemoteAchievementUnlock: jest.fn(),
}));

let revision = 0;
function signIn(index: 1 | 2, email = "synthetic@example.test") {
  const s = makeSession(index, ++revision);
  mockSession = { ...s, user: { ...s.user, email } };
  observeAuthSession(mockSession);
}

const remoteSetting = (userId: string) => ({
  user_id: userId, key: "daily_review_limit", value: "30",
  created_at: T0, updated_at: T1, synced_at: T1, deleted_at: null,
});

let sql: DatabaseSync;
let restoreDb: AppDatabase;
let beforeTransaction: (() => void) | null = null;
let transactionCount = 0;

const setting = (key: string) =>
  (sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
const bookmark = (surah: number, ayah: number, updatedAt = T0) =>
  sql.prepare("INSERT OR REPLACE INTO bookmarks (surah,ayah,created_at,updated_at) VALUES (?,?,?,?)").run(surah, ayah, T0, updatedAt);
const queueRow = (table: string, rowId: string, data: Record<string, unknown>, status = "pending") =>
  insertRow(sql, "sync_queue", {
    table_name: table, operation: "UPDATE", row_id: rowId, data: JSON.stringify(data), status, created_at: T0,
  });
const qfRow = (localId = "x") =>
  insertRow(sql, "qf_sync_queue", {
    entity_type: "bookmark", operation: "UPSERT", local_id: localId, data: "{}", status: "pending", created_at: T0, updated_at: T0,
  });
const onboardingSkip = () => {
  putSetting(sql, "onboarding_completed", "true");
  queueRow("user_settings", "onboarding_completed", { key: "onboarding_completed", value: "true", updated_at: T0, deleted_at: null });
};
const localState = () => ({
  bookmarks: sql.prepare("SELECT * FROM bookmarks ORDER BY surah, ayah").all(),
  queue: sql.prepare("SELECT * FROM sync_queue ORDER BY id").all(),
  qfQueue: sql.prepare("SELECT * FROM qf_sync_queue ORDER BY id").all(),
  settings: sql.prepare("SELECT * FROM user_settings WHERE key NOT LIKE 'device_sync_restore_pause_%' ORDER BY key").all(),
});
async function prepare(): Promise<Extract<SyncResult, { status: "needs_restore_consent" }>> {
  const result = await fullSync(restoreDb);
  if (result.status !== "needs_restore_consent") throw new Error(`Expected consent, got ${result.status}`);
  return result;
}

describe("W07 restore consent", () => {
  beforeEach(async () => {
    jest.restoreAllMocks();
    clearRestoreConsentRequests();
    mockRemote = { user_settings: [remoteSetting(USER_A)] };
    mockPageErrors = new Map();
    mockRequests.length = 0;
    mockUploads.length = 0;
    beforeTransaction = null;
    transactionCount = 0;
    observeAuthSession(null);
    signIn(1);
    sql = new DatabaseSync(":memory:");
    const adapter = {
      execAsync: async (source: string) => sql.exec(source),
      getFirstAsync: async (source: string, params: SQLInputValue[] = []) => sql.prepare(source).get(...params) ?? null,
      getAllAsync: async (source: string, params: SQLInputValue[] = []) => sql.prepare(source).all(...params),
      runAsync: async (source: string, params: SQLInputValue[] = []) => sql.prepare(source).run(...params),
      withTransactionAsync: async (work: (tx: TransactionDatabase) => Promise<void>) => {
        transactionCount += 1;
        const hook = beforeTransaction;
        beforeTransaction = null;
        hook?.();
        sql.exec("BEGIN");
        try {
          await work(restoreDb as unknown as TransactionDatabase);
          sql.exec("COMMIT");
        } catch (error) {
          sql.exec("ROLLBACK");
          throw error;
        }
      },
    };
    restoreDb = adapter as unknown as AppDatabase;
    await createSchema(restoreDb);
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    sql.close();
    mockSession = null;
    observeAuthSession(null);
    clearRestoreConsentRequests();
  });

  it.each([
    ["a queued change alone", () => queueRow("private_notes", "n1", { id: "n1" })],
    ["onboarding Skip plus a bookmark", () => (onboardingSkip(), bookmark(1, 1))],
    ["onboarding Skip plus a plan key", () => (onboardingSkip(), putSetting(sql, "hifz_plan", "{}"))],
    ["last_mushaf_position alone", () => putSetting(sql, "last_mushaf_position", '{"page":3}')],
  ])("asks before replacing %s, and returns before replacement, push or pull", async (_label, seed) => {
    seed();
    const before = localState();
    const result = await prepare();
    expect(localState()).toEqual(before);
    expect(mockUploads).toEqual([]);
    expect(mockRequests.every((r) => !r.incremental)).toBe(true);
    expect(await readRestorePause(restoreDb, USER_A)).toBe("pending_consent");
    expect(setting(`sync_account_restore_${USER_A}_20260614_account_restore_v1`)).toBeUndefined();
    expect(result.request).toMatchObject({ userId: USER_A, accountEmail: "synthetic@example.test" });
    expect(result.request.expiresAt - result.request.preparedAt).toBe(RESTORE_CONSENT_TTL_MS);
  });

  it("shows counts without onboarding, derived settings or qf_sync_queue", async () => {
    onboardingSkip();
    bookmark(1, 1);
    bookmark(1, 2);
    putSetting(sql, "device_hifz_today_plan", "{}");
    qfRow("x");
    queueRow("bookmarks", "1:2", { surah: 1, ayah: 2 });
    const { request } = await prepare();
    expect(request.summary).toEqual({ categories: [{ key: "bookmarks", count: 2 }], pendingChanges: 1 });
  });

  it("restores without a prompt for onboarding Skip alone, or derived/internal/qf_sync_queue state alone", async () => {
    onboardingSkip();
    expect(await fullSync(restoreDb)).toMatchObject({ status: "synced", accountRestored: true, localDataReplaced: false });
    expect(setting("onboarding_completed")).toBe("true");
    expect(setting("daily_review_limit")).toBe("30");
    expect(await readRestorePause(restoreDb, USER_A)).toBeNull();

    // Fresh DB check for derived + internal + qf_sync_queue alone.
    sql.exec("DELETE FROM user_settings; DELETE FROM sync_queue; DELETE FROM qf_sync_queue");
    putSetting(sql, "device_hifz_today_plan", "{}");
    putSetting(sql, "last_pull_at", T0);
    qfRow("x");
    expect(await fullSync(restoreDb)).toMatchObject({ status: "synced", accountRestored: true });
    expect(setting("device_hifz_today_plan")).toBeUndefined();
    expect(sql.prepare("SELECT COUNT(*) AS count FROM qf_sync_queue").get()).toEqual({ count: 0 });
  });

  it("rechecks the same trigger inside the no-prompt transaction and asks instead of clearing", async () => {
    beforeTransaction = () => bookmark(2, 255);
    expect((await fullSync(restoreDb)).status).toBe("needs_restore_consent");
    expect(sql.prepare("SELECT surah, ayah FROM bookmarks").all()).toEqual([{ surah: 2, ayah: 255 }]);
    expect(setting("daily_review_limit")).toBeUndefined();
    expect(mockUploads).toEqual([]);
  });

  it("keeps remote-empty behavior and never clears or pauses on a partial snapshot", async () => {
    mockRemote = {};
    bookmark(1, 1);
    expect(await fullSync(restoreDb)).toMatchObject({ status: "synced", accountRestored: false, restoreCompleted: true });
    expect(sql.prepare("SELECT surah, ayah FROM bookmarks").all()).toEqual([{ surah: 1, ayah: 1 }]);
    expect(mockUploads.map((u) => u.table)).toContain("bookmarks");

    sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
    mockRemote = { user_settings: Array.from({ length: 500 }, () => remoteSetting(USER_A)) };
    mockPageErrors.set("user_settings:500", new Error("synthetic partial snapshot"));
    const before = localState();
    await expect(fullSync(restoreDb)).rejects.toThrow("synthetic partial snapshot");
    expect(localState()).toEqual(before);
    expect(await readRestorePause(restoreDb, USER_A)).toBeNull();
  });

  it("replaces atomically on valid acceptance, clears the pause, runs ordinary sync, and is one-use", async () => {
    bookmark(1, 1);
    queueRow("bookmarks", "1:1", { surah: 1, ayah: 1 });
    transactionCount = 0;
    const { request } = await prepare();
    expect(transactionCount).toBe(1);

    expect(await acceptRestoreConsent(restoreDb, request.token)).toMatchObject({
      status: "synced", accountRestored: true, localDataReplaced: true, restoreCompleted: true,
    });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM bookmarks").get()).toEqual({ count: 0 });
    expect(setting("daily_review_limit")).toBe("30");
    expect(setting(restorePauseKey(USER_A))).toBeUndefined();
    expect(setting(`sync_account_restore_${USER_A}_20260614_account_restore_v1`)).toBe("true");
    expect(mockUploads.some((u) => u.table === "bookmarks")).toBe(false);
    expect(mockRequests.some((r) => r.incremental)).toBe(true);
    await expect(acceptRestoreConsent(restoreDb, request.token)).resolves.toMatchObject({ status: "restore_consent_invalid" });
  });

  it.each([
    ["a same-count edit", () => bookmark(1, 1, T1)],
    ["a queued delete", () => {
      sql.prepare("DELETE FROM bookmarks WHERE surah = 1 AND ayah = 2").run();
      queueRow("bookmarks", "1:2", { surah: 1, ayah: 2, deleted_at: T1 });
    }],
    ["a dormant qf_sync_queue change", () => qfRow("y")],
  ])("rejects stale consent after %s without clearing or uploading", async (_label, mutate) => {
    bookmark(1, 1);
    bookmark(1, 2);
    const { request } = await prepare();
    mutate();
    const before = localState();

    expect((await acceptRestoreConsent(restoreDb, request.token)).status).toBe("restore_consent_stale");
    expect(localState()).toEqual(before);
    expect(mockUploads).toEqual([]);
    expect(await readRestorePause(restoreDb, USER_A)).toBe("pending_consent");
    await expect(acceptRestoreConsent(restoreDb, request.token)).resolves.toMatchObject({ status: "restore_consent_invalid" });
  });

  it.each(["another account", "a new session of the same account", "expiry"] as const)(
    "rejects a token after %s and preserves local state",
    async (reason) => {
      bookmark(1, 1);
      const { request } = await prepare();
      if (reason === "another account") signIn(2);
      else if (reason === "a new session of the same account") signIn(1);
      else jest.spyOn(Date, "now").mockReturnValue(request.preparedAt + RESTORE_CONSENT_TTL_MS);
      const before = localState();

      await expect(acceptRestoreConsent(restoreDb, request.token)).resolves.toMatchObject({ status: "restore_consent_invalid" });
      expect(localState()).toEqual(before);
      if (reason === "expiry") expect(await readRestorePause(restoreDb, USER_A)).toBe("pending_consent");
    },
  );

  it("refreshes counts without applying account data even when only derived local rows remain", async () => {
    bookmark(1, 1);
    const { request } = await prepare();
    sql.exec("DELETE FROM bookmarks");
    putSetting(sql, "device_hifz_today_plan", "{}");
    const before = localState();
    await expect(acceptRestoreConsent(restoreDb, request.token)).resolves.toMatchObject({ status: "restore_consent_stale" });
    const fresh = await refreshRestoreConsent(restoreDb);
    expect(fresh.request?.summary).toEqual({ categories: [], pendingChanges: 0 });
    expect(fresh.request?.token).not.toBe(request.token);
    expect(localState()).toEqual(before);
    expect(mockUploads).toEqual([]);
    await cancelRestoreConsent(restoreDb);
    expect(localState()).toEqual(before);
    await expect(refreshRestoreConsent(restoreDb)).resolves.toEqual({ pause: "cancelled", request: null });
    expect(localState()).toEqual(before);
  });

  it("rolls back everything when the owner changes after the comparison", async () => {
    bookmark(1, 1);
    const { request } = await prepare();
    const before = localState();
    const original = sql.prepare.bind(sql);
    let switched = false;
    jest.spyOn(sql, "prepare").mockImplementation((source: string) => {
      if (!switched && source.startsWith("DELETE FROM study_cards")) {
        switched = true;
        signIn(2);
      }
      return original(source);
    });
    await expect(acceptRestoreConsent(restoreDb, request.token)).rejects.toThrow("Sync account changed");
    expect(switched).toBe(true);
    expect(localState()).toEqual(before);
    expect(await readRestorePause(restoreDb, USER_A)).toBe("pending_consent");
  });

  it("keeps a cancelled pause through restart, for that account only, until Resume sync", async () => {
    bookmark(1, 1);
    queueRow("bookmarks", "1:1", { surah: 1, ayah: 1 });
    const { request } = await prepare();
    const before = localState();

    await expect(cancelRestoreConsent(restoreDb)).resolves.toBe(true);
    await expect(acceptRestoreConsent(restoreDb, request.token)).resolves.toMatchObject({ status: "restore_consent_invalid" });
    clearRestoreConsentRequests();
    mockRequests.length = 0;
    await expect(fullSync(restoreDb)).resolves.toMatchObject({ status: "sync_paused", pause: "cancelled" });
    expect(mockRequests).toEqual([]);
    expect(localState()).toEqual(before);

    signIn(2);
    expect(await readRestorePause(restoreDb, USER_B)).toBeNull();

    signIn(1);
    expect((await fullSync(restoreDb, { resume: true })).status).toBe("needs_restore_consent");
    expect(mockRequests.length).toBeGreaterThan(0);
    expect(localState()).toEqual(before);
  });
});
