import * as fc from "fast-check";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { createSchema } from "@/lib/database/schema";
import { fullSync } from "@/lib/database/sync";
import { enqueueSync, getPendingSyncCount, getPendingSyncEntries } from "@/lib/database/sync-queue";
import type { AppDatabase, TransactionDatabase } from "@/lib/database/types";
import { deleteUserWordMeaning, upsertUserWordMeaning } from "@/lib/word/queries";
import { makeSession } from "@/tests/jest/auth";
import {
  insertRow,
  makeStudyCardRow,
  putSetting,
  SYNTHETIC_NEW_ISO as NEW,
  SYNTHETIC_OLD_ISO as OLD,
} from "@/tests/jest/fsrs";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_USER_ID = "00000000-0000-4000-8000-000000000002";
const QUEUED = "2026-01-20T00:00:00.000Z";

type RemoteFilter = [column: string, value: unknown];
type RemoteWrite = {
  table: string;
  kind: "upsert" | "insert" | "delete";
  row?: Record<string, unknown>;
  filters: RemoteFilter[];
  onConflict?: string;
};
type RawQueueEntry = { tableName: string; operation: string; rowId: string; data: string };

let mockSession: Session | null = null;
let mockConfigured = true;
let mockRemoteNotes: Record<string, unknown>[] = [];
let mockQueryErrors = new Map<string, Error>();
let mockUpsertFailureAt: number | null = null;
let mockUpsertAttempts = 0;
let mockProbeData: unknown = [];
let mockExistingLog: unknown = null;
let queueInsertFailureAt: number | null = null;
let queueInsertAttempts = 0;
let rangeHook: ((table: string, offset: number) => void | Promise<void>) | null = null;
const requests: { table: string; since: string | null; offset: number }[] = [];
const remoteWrites: RemoteWrite[] = [];
const reads: string[] = [];

class MockQuery {
  private readonly filters: RemoteFilter[] = [];
  private since: string | null = null;
  private writeKind: "delete" | null = null;
  constructor(private readonly table: string) {}
  select() { return this; }
  eq(column: string, value: unknown) { this.filters.push([column, value]); return this; }
  gt(_column: string, value: string) { this.since = value; return this; }
  lte(column: string, value: unknown) { this.filters.push([`${column}<=`, value]); return this; }
  or(expression: string) { this.filters.push(["or", expression]); return this; }
  order() { return this; }
  limit() { return this; }
  async maybeSingle() { return { data: mockExistingLog, error: null }; }
  async range(start: number, end: number) {
    requests.push({ table: this.table, since: this.since, offset: start });
    const error = mockQueryErrors.get(`${this.table}:${start}`);
    if (error) return { data: null, error };
    const rows = this.table === "private_notes" ? mockRemoteNotes : [];
    const eligible = this.since
      ? rows.filter((row) => typeof row.synced_at === "string" && row.synced_at > this.since!)
      : rows;
    await rangeHook?.(this.table, start);
    return { data: eligible.slice(start, end + 1).map((row) => ({ ...row })), error: null };
  }
  async upsert(row: Record<string, unknown>, options?: { onConflict?: string }) {
    mockUpsertAttempts += 1;
    if (mockUpsertAttempts === mockUpsertFailureAt) {
      return { error: new Error(`Synthetic remote upsert failure ${mockUpsertAttempts}`) };
    }
    remoteWrites.push({
      table: this.table,
      kind: "upsert",
      row: { ...row },
      filters: [...this.filters],
      onConflict: options?.onConflict,
    });
    return { error: null };
  }
  async insert(row: Record<string, unknown>) {
    remoteWrites.push({ table: this.table, kind: "insert", row: { ...row }, filters: [...this.filters] });
    return { error: null };
  }
  delete() { this.writeKind = "delete"; return this; }
  then<TResult1 = { data: unknown; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    if (this.writeKind === "delete") {
      remoteWrites.push({ table: this.table, kind: "delete", filters: [...this.filters] });
    }
    const response = { data: this.writeKind === "delete" ? null : mockProbeData, error: null };
    return Promise.resolve(response).then(onfulfilled ?? undefined, onrejected ?? undefined);
  }
}

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) },
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockConfigured,
  supabase: { from: (table: string) => new MockQuery(table) },
}));
jest.mock("@/lib/achievements/queries", () => ({
  backfillAchievements: jest.fn(async () => 0),
  insertRemoteAchievementUnlock: jest.fn(),
}));

let sql: DatabaseSync;
let db: AppDatabase;

const note = (id = "queued-note") => ({
  id, surah: 2, ayah_start: 255, ayah_end: 255, content: `synthetic note ${id}`,
  created_at: OLD, updated_at: NEW, deleted_at: null,
});
const remoteNote = (id: string, syncedAt = NEW) => ({ ...note(id), user_id: USER_ID, content: `synthetic ${id}`, synced_at: syncedAt });
const card = (id = "qiraat:2:255") => makeStudyCardRow(id, { deck_id: "synthetic-deck", due: NEW });
const bookmark = () => ({ surah: 2, ayah: 255, created_at: OLD, updated_at: NEW, deleted_at: null });
const wordMeaning = () => ({
  surah: 2, ayah: 255, word_pos: 1, word: "synthetic", meaning: "synthetic meaning", created_at: OLD, updated_at: NEW,
});
const studyLog = (cardId = "qiraat:2:255", reviewedAt = NEW) => ({
  card_id: cardId, rating: 3, state: 2, due: NEW, stability: 5, difficulty: 4, elapsed_days: 1, scheduled_days: 1,
  reviewed_at: reviewedAt,
});

const seedQueueNote = (id: string) => enqueueSync(db, "private_notes", "UPDATE", id, { ...note(id), content: `queued ${id}` });
const seedRawQueueEntry = (entry: RawQueueEntry) =>
  Number(
    sql
      .prepare("INSERT INTO sync_queue (table_name,operation,row_id,data,status,created_at) VALUES (?,?,?,?,'pending',?)")
      .run(entry.tableName, entry.operation, entry.rowId, entry.data, OLD).lastInsertRowid,
  );
const lastQueueId = async () => (await db.getFirstAsync<{ id: number }>("SELECT id FROM sync_queue ORDER BY id DESC LIMIT 1"))!.id;
const seedValidNeighbor = async (preferCard: boolean) => {
  if (preferCard) await enqueueSync(db, "study_cards", "UPDATE", "qiraat:2:255", card());
  else await enqueueSync(db, "private_notes", "UPDATE", "queued-note", note());
  return lastQueueId();
};
const queueState = (id: number) => sql.prepare("SELECT status FROM sync_queue WHERE id = ?").get(id);
const pendingRows = () => getPendingSyncEntries(db, 100);
const upserts = () => remoteWrites.filter((w) => w.kind === "upsert").map((w) => w.row!);

beforeEach(async () => {
  jest.clearAllMocks();
  mockConfigured = true;
  mockSession = makeSession(1);
  observeAuthSession(mockSession);
  mockRemoteNotes = [];
  mockQueryErrors = new Map();
  mockUpsertFailureAt = null;
  mockUpsertAttempts = 0;
  mockProbeData = [];
  mockExistingLog = null;
  queueInsertFailureAt = null;
  queueInsertAttempts = 0;
  rangeHook = null;
  requests.length = 0;
  remoteWrites.length = 0;
  reads.length = 0;

  sql = new DatabaseSync(":memory:");
  const adapter = {
    execAsync: async (source: string) => sql.exec(source),
    getFirstAsync: async (source: string, params: SQLInputValue[] = []) => {
      reads.push(source);
      return sql.prepare(source).get(...params) ?? null;
    },
    getAllAsync: async (source: string, params: SQLInputValue[] = []) => {
      reads.push(source);
      return sql.prepare(source).all(...params);
    },
    runAsync: async (source: string, params: SQLInputValue[] = []) => {
      if (source.includes("INSERT INTO sync_queue")) {
        queueInsertAttempts += 1;
        if (queueInsertAttempts === queueInsertFailureAt) throw new Error("Synthetic queue write failure");
      }
      return sql.prepare(source).run(...params);
    },
    withTransactionAsync: async (work: (tx: TransactionDatabase) => Promise<void>) => {
      sql.exec("BEGIN");
      try {
        await work(db as unknown as TransactionDatabase);
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  db = adapter as unknown as AppDatabase;
  await createSchema(db);
  putSetting(sql, `sync_initial_backfill_${USER_ID}_20260525_sync_v1`, "true");
  putSetting(sql, `sync_user_settings_backfill_${USER_ID}_20260528_user_settings_v1`, "true");
  putSetting(sql, `sync_habit_backfill_${USER_ID}_20261113_habit_v1`, "true");
  putSetting(sql, `sync_account_restore_${USER_ID}_20260614_account_restore_v1`, "true");
  putSetting(sql, "last_pull_at", OLD);
  reads.length = 0;
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  sql.close();
  mockSession = null;
  observeAuthSession(null);
  jest.restoreAllMocks();
});

describe("RF-029 sync progress reporting", () => {
  beforeEach(() => {
    insertRow(sql, "private_notes", {
      id: "local-note", surah: 2, ayah_start: 255, ayah_end: 255,
      content: "synthetic local note", created_at: OLD, updated_at: OLD,
    });
    reads.length = 0;
  });

  it("keeps 500 committed notes and the old cursor after a later page fails, then retries page 501", async () => {
    mockRemoteNotes = Array.from({ length: 501 }, (_, i) => remoteNote(`remote-note-${i}`));
    mockQueryErrors.set("private_notes:500", new Error("Synthetic second-page failure"));

    expect(await fullSync(db)).toMatchObject({ pulled: 500, status: "partial" });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM private_notes WHERE id LIKE 'remote-note-%'").get()).toEqual({ count: 500 });
    expect(requests.find((r) => r.table === "private_notes")?.since).toBe(OLD);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).toEqual({ value: OLD });

    mockQueryErrors.clear();
    expect(await fullSync(db)).toMatchObject({ pulled: 501, status: "synced" });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM private_notes WHERE id LIKE 'remote-note-%'").get()).toEqual({ count: 501 });
    expect(requests.filter((r) => r.table === "private_notes").map((r) => r.since)).toEqual([OLD, OLD, OLD, OLD]);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value).not.toBe(OLD);
  });

  it("reports a first-page pull failure with no progress and preserves the cursor", async () => {
    mockRemoteNotes = [remoteNote("remote-note-0")];
    mockQueryErrors.set("private_notes:0", new Error("Synthetic first-page failure"));

    expect(await fullSync(db)).toMatchObject({ pulled: 0, status: "failed" });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM private_notes WHERE id LIKE 'remote-note-%'").get()).toEqual({ count: 0 });
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).toEqual({ value: OLD });
  });

  it("retains both same-table queue entries after one remote success and pull failure while reporting partial progress", async () => {
    await seedQueueNote("queued-note-1");
    await seedQueueNote("queued-note-2");
    mockUpsertFailureAt = 2;
    mockQueryErrors.set("private_notes:0", new Error("Synthetic pull failure"));

    expect(await fullSync(db)).toMatchObject({ pushed: 0, pulled: 0, status: "partial" });
    expect(upserts()).toHaveLength(1);
    expect(await pendingRows()).toMatchObject([
      { id: 1, status: "failed", row_id: "queued-note-1" },
      { id: 2, status: "failed", row_id: "queued-note-2" },
    ]);
    expect(await getPendingSyncCount(db)).toBe(2);

    mockUpsertFailureAt = null;
    mockQueryErrors.clear();
    expect(await fullSync(db)).toMatchObject({ pushed: 2, status: "synced" });
    expect(await pendingRows()).toEqual([]);
    expect(await getPendingSyncCount(db)).toBe(0);
  });

  it("reports a failed upload with no pull progress and leaves the production queue entry failed", async () => {
    await seedQueueNote("queued-note-failure");
    mockUpsertFailureAt = 1;

    expect(await fullSync(db)).toMatchObject({ pushed: 0, pulled: 0, status: "failed" });
    expect(await pendingRows()).toMatchObject([{ id: 1, status: "failed", row_id: "queued-note-failure" }]);
    expect(await getPendingSyncCount(db)).toBe(1);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value).not.toBe(OLD);
  });

  it("reports work enqueued during a healthy pull as partial without treating it as a failure", async () => {
    let added = false;
    rangeHook = async (table) => {
      if (table === "user_settings" && !added) {
        added = true;
        await seedQueueNote("queued-during-pull");
      }
    };

    expect(await fullSync(db)).toMatchObject({ pushed: 0, pulled: 0, status: "partial" });
    expect(await pendingRows()).toMatchObject([{ id: 1, status: "pending", row_id: "queued-during-pull" }]);
    expect(await getPendingSyncCount(db)).toBe(1);
    expect(upserts()).toEqual([]);
  });

  it("honors the 10000-entry production queue cap and completes its remaining entry on retry", async () => {
    for (let i = 0; i < 10001; i += 1) await seedQueueNote("queued-cap-" + i);

    expect(await fullSync(db)).toMatchObject({ status: "partial", pushed: 10000, pulled: 0 });
    expect(upserts()).toHaveLength(10000);
    expect(await getPendingSyncCount(db)).toBe(1);
    expect(await pendingRows()).toMatchObject([{ id: 10001, row_id: "queued-cap-10000", status: "pending" }]);
    expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE status='synced'").get()).toEqual({ count: 10000 });

    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 1, pulled: 0 });
    expect(upserts()).toHaveLength(10001);
    expect(upserts().at(-1)?.id).toBe("queued-cap-10000");
    expect(await getPendingSyncCount(db)).toBe(0);
    expect(await pendingRows()).toEqual([]);
    expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE status='synced'").get()).toEqual({ count: 10001 });
  }, 30000);

  it("reports an empty successful sync as synced and advances its cursor", async () => {
    expect(await fullSync(db)).toMatchObject({ pushed: 0, pulled: 0, status: "synced" });
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value).not.toBe(OLD);
    expect(await getPendingSyncCount(db)).toBe(0);
  });

  it.each(["unconfigured", "no matching owner"] as const)(
    "returns not_connected for %s without database reads or remote requests",
    async (caseName) => {
      if (caseName === "unconfigured") mockConfigured = false;
      else {
        mockSession = null;
        observeAuthSession(null);
      }
      expect(await fullSync(db)).toMatchObject({ pushed: 0, pulled: 0, status: "not_connected" });
      expect(reads).toEqual([]);
      expect(requests).toEqual([]);
      expect(upserts()).toEqual([]);
    },
  );
});

describe("RF-167 backfill queue write failures", () => {
  const INITIAL_MARKER = `sync_initial_backfill_${USER_ID}_20260525_sync_v1`;
  const SETTINGS_MARKER = `sync_user_settings_backfill_${USER_ID}_20260528_user_settings_v1`;
  const marker = (key: string) => sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key)?.value;
  const uploadedIds = () => upserts().map((r) => String(r.key ?? r.id ?? `${r.surah}:${r.ayah}`)).sort();
  const queuedIds = () =>
    sql.prepare("SELECT row_id FROM sync_queue WHERE status IN ('pending','failed') ORDER BY id").all().map((r) => r.row_id);

  beforeEach(() => {
    insertRow(sql, "private_notes", {
      id: "local-note", surah: 2, ayah_start: 255, ayah_end: 255,
      content: "synthetic local note", created_at: OLD, updated_at: OLD,
    });
  });

  it("leaves the initial backfill incomplete after a queue write fails, then uploads every local row once", async () => {
    sql.prepare("DELETE FROM user_settings WHERE key IN (?, ?)").run(INITIAL_MARKER, SETTINGS_MARKER);
    putSetting(sql, "daily_review_limit", "25");
    insertRow(sql, "bookmarks", { surah: 1, ayah: 1, created_at: OLD, updated_at: OLD });
    await seedQueueNote("queued-before-backfill");
    queueInsertAttempts = 0;
    queueInsertFailureAt = 2;

    await expect(fullSync(db)).rejects.toThrow("Synthetic queue write failure");
    expect([marker(INITIAL_MARKER), marker(SETTINGS_MARKER)]).toEqual([undefined, undefined]);
    expect(queuedIds()).toEqual(["queued-before-backfill"]);
    expect(upserts()).toEqual([]);
    expect(sql.prepare("SELECT COUNT(*) AS count FROM bookmarks").get()).toEqual({ count: 1 });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM private_notes").get()).toEqual({ count: 1 });

    queueInsertFailureAt = null;
    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 4 });
    expect(uploadedIds()).toEqual(["1:1", "daily_review_limit", "local-note", "queued-before-backfill"]);
    expect([marker(INITIAL_MARKER), marker(SETTINGS_MARKER)]).toEqual(["true", "true"]);
    expect(await getPendingSyncCount(db)).toBe(0);
  });

  it("leaves the settings-only backfill incomplete after a queue write fails, then uploads each setting once", async () => {
    sql.prepare("DELETE FROM user_settings WHERE key = ?").run(SETTINGS_MARKER);
    putSetting(sql, "daily_review_limit", "25");
    putSetting(sql, "deck_synthetic", "{}");
    queueInsertFailureAt = 2;

    await expect(fullSync(db)).rejects.toThrow("Synthetic queue write failure");
    expect(marker(INITIAL_MARKER)).toBe("true");
    expect(marker(SETTINGS_MARKER)).toBeUndefined();
    expect(queuedIds()).toEqual([]);
    expect(upserts()).toEqual([]);

    queueInsertFailureAt = null;
    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 2 });
    expect(uploadedIds()).toEqual(["daily_review_limit", "deck_synthetic"]);
    expect(marker(SETTINGS_MARKER)).toBe("true");
    expect(await getPendingSyncCount(db)).toBe(0);
  });

  it.each([
    ["initial", [INITIAL_MARKER, SETTINGS_MARKER]],
    ["settings-only", [SETTINGS_MARKER]],
  ] as const)("skips a %s backfill completed by another sync while waiting for the transaction", async (_label, keys) => {
    for (const k of keys) sql.prepare("DELETE FROM user_settings WHERE key = ?").run(k);
    putSetting(sql, "daily_review_limit", "25");
    const transaction = db.withTransactionAsync;
    db.withTransactionAsync = async (work) => {
      for (const k of keys) putSetting(sql, k, "true");
      return transaction(work);
    };

    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 0 });
    expect(queueInsertAttempts).toBe(0);
    expect(upserts()).toEqual([]);
  });

  it("does not queue backfill rows again once both markers are complete", async () => {
    putSetting(sql, "daily_review_limit", "25");
    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 0 });
    expect(queueInsertAttempts).toBe(0);
    expect(upserts()).toEqual([]);
  });
});

describe("outbound sync queue payloads and dispatch", () => {
  const malformedEntries: { label: string; entry: RawQueueEntry; validNeighborIsCard?: boolean }[] = [
    { label: "out-of-range database integer ID", entry: { tableName: "highlights", operation: "DELETE", rowId: "9223372036854775808", data: "{}" } },
    { label: "unknown table", entry: { tableName: "unknown_table", operation: "UPDATE", rowId: "bad", data: JSON.stringify(note("bad")) } },
    { label: "prototype table name", entry: { tableName: "__proto__", operation: "UPDATE", rowId: "bad", data: JSON.stringify(note("bad")) } },
    { label: "unknown operation", entry: { tableName: "private_notes", operation: "BOGUS", rowId: "bad", data: JSON.stringify(note("bad")) }, validNeighborIsCard: true },
    ...(["null", "[]", "not-json"] as const).map((data) => ({
      label: data === "not-json" ? "invalid JSON" : `nonobject ${data}`,
      entry: { tableName: "private_notes", operation: "UPDATE", rowId: "bad", data },
      validNeighborIsCard: true,
    })),
    {
      label: "foreign declared owner",
      entry: { tableName: "private_notes", operation: "UPDATE", rowId: "bad", data: JSON.stringify({ ...note("bad"), user_id: OTHER_USER_ID }) },
      validNeighborIsCard: true,
    },
  ];

  const mismatchedIdentityEntries: { label: string; entry: RawQueueEntry }[] = [
    { label: "private note ID", entry: { tableName: "private_notes", operation: "UPDATE", rowId: "row-note", data: JSON.stringify(note("payload-note")) } },
    { label: "colon-containing study card ID", entry: { tableName: "study_cards", operation: "UPDATE", rowId: "old-card-id", data: JSON.stringify(card("qiraat:2:255")) } },
    { label: "bookmark coordinates", entry: { tableName: "bookmarks", operation: "UPDATE", rowId: "2:254", data: JSON.stringify(bookmark()) } },
    { label: "word meaning coordinates", entry: { tableName: "user_word_meanings", operation: "UPDATE", rowId: "2:255:2", data: JSON.stringify(wordMeaning()) } },
    { label: "study log composite identity", entry: { tableName: "study_log", operation: "INSERT", rowId: `qiraat:2:255:${OLD}`, data: JSON.stringify(studyLog("qiraat:2:255", NEW)) } },
  ];

  it.each(malformedEntries)(
    "keeps $label failed without remote write while a valid neighbor succeeds",
    async ({ entry, validNeighborIsCard = false }) => {
      const badId = seedRawQueueEntry(entry);
      const goodId = await seedValidNeighbor(validNeighborIsCard);
      expect(await fullSync(db)).toMatchObject({ status: "partial", pushed: 1 });
      expect(remoteWrites.map((w) => w.table)).toEqual([validNeighborIsCard ? "study_cards" : "private_notes"]);
      expect(remoteWrites[0]?.kind).toBe("upsert");
      expect(queueState(badId)).toEqual({ status: "failed" });
      expect(queueState(goodId)).toEqual({ status: "synced" });
      expect(await pendingRows()).toMatchObject([{ id: badId, status: "failed" }]);
    },
  );

  it.each(mismatchedIdentityEntries)(
    "rejects queue payloads whose $label does not match row_id without blocking another table",
    async ({ entry }) => {
      const badId = seedRawQueueEntry(entry);
      const goodId = await seedValidNeighbor(entry.tableName === "private_notes");
      expect(await fullSync(db)).toMatchObject({ status: "partial", pushed: 1 });
      expect(remoteWrites.map((w) => w.table)).toEqual([entry.tableName === "private_notes" ? "study_cards" : "private_notes"]);
      expect(queueState(badId)).toEqual({ status: "failed" });
      expect(queueState(goodId)).toEqual({ status: "synced" });
      expect(await pendingRows()).toMatchObject([{ id: badId, status: "failed" }]);
    },
  );

  it("accepts a colon-containing legacy card ID and matching append-only study-log composite ID", async () => {
    const cardId = "qiraat:2:255";
    await enqueueSync(db, "study_cards", "UPDATE", cardId, card(cardId));
    const cardQueueId = await lastQueueId();
    await enqueueSync(db, "study_log", "INSERT", `${cardId}:${NEW}`, studyLog(cardId, NEW));
    const logQueueId = await lastQueueId();

    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 2 });
    expect(remoteWrites.map((w) => `${w.table}:${w.kind}`)).toEqual(["study_cards:upsert", "study_log:insert"]);
    expect(queueState(cardQueueId)).toEqual({ status: "synced" });
    expect(queueState(logQueueId)).toEqual({ status: "synced" });
    expect(remoteWrites[0]?.row?.id).toBe(cardId);
    expect(remoteWrites[1]?.row?.card_id).toBe(cardId);
  });

  it("preserves sparse card, numeric/canonical highlight, bookmark and word-meaning physical DELETE routes", async () => {
    const cardId = "qiraat:2:255";
    const canonicalHighlightId = "highlight:2:255:ayah:ayah:yellow";
    await enqueueSync(db, "study_cards", "DELETE", cardId, { id: cardId, updated_at: NEW, deleted_at: NEW });
    await enqueueSync(db, "highlights", "DELETE", "42", {});
    await enqueueSync(db, "highlights", "DELETE", canonicalHighlightId, {});
    await enqueueSync(db, "bookmarks", "DELETE", "2:255", {});
    await enqueueSync(db, "user_word_meanings", "DELETE", "2:255:1", {});

    expect(await fullSync(db)).toMatchObject({ status: "synced", pushed: 5 });
    expect([...remoteWrites].sort((a, b) => a.table.localeCompare(b.table))).toEqual([
      { table: "bookmarks", kind: "delete", filters: [["user_id", USER_ID], ["surah", 2], ["ayah", 255]] },
      { table: "highlights", kind: "delete", filters: [["user_id", USER_ID], ["id", "42"]] },
      { table: "highlights", kind: "delete", filters: [["user_id", USER_ID], ["sync_id", canonicalHighlightId]] },
      { table: "study_cards", kind: "delete", filters: [["user_id", USER_ID], ["id", cardId], ["updated_at<=", NEW]] },
      { table: "user_word_meanings", kind: "delete", filters: [["user_id", USER_ID], ["surah", 2], ["ayah", 255], ["word_pos", 1]] },
    ]);
    expect(await pendingRows()).toEqual([]);
  });

  it("retains unsupported outbound fields until repaired, then retries the same queue row", async () => {
    const data = { ...note(), future_field: { version: 2 } };
    const id = seedRawQueueEntry({ tableName: "private_notes", operation: "UPDATE", rowId: "queued-note", data: JSON.stringify(data) });
    await expect(fullSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
    expect(remoteWrites).toEqual([]);
    expect(queueState(id)).toEqual({ status: "failed" });
    expect(sql.prepare("SELECT data FROM sync_queue WHERE id=?").get(id)?.data).toBe(JSON.stringify(data));

    sql.prepare("UPDATE sync_queue SET data=? WHERE id=?").run(JSON.stringify(note()), id);
    await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(remoteWrites).toHaveLength(1);
    expect(queueState(id)).toEqual({ status: "synced" });
  });

  it.each([
    { label: "non-array projection", data: {} },
    { label: "malformed newer timestamp", data: [{ updated_at: "9999-invalid" }] },
    { label: "missing timestamp", data: [{}] },
    { label: "foreign declared probe owner", data: [{ updated_at: NEW, user_id: OTHER_USER_ID }] },
  ])("does not acknowledge an upload on $label", async ({ data }) => {
    const id = await seedValidNeighbor(false);
    mockProbeData = data;
    await expect(fullSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
    expect(remoteWrites).toEqual([]);
    expect(queueState(id)).toEqual({ status: "failed" });
    expect(await pendingRows()).toMatchObject([{ id, status: "failed" }]);
    mockProbeData = [];
    await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(queueState(id)).toEqual({ status: "synced" });
    expect(remoteWrites).toHaveLength(1);
  });

  it.each([
    { label: "older remote instant with later-sorting text", local: "2026-06-01T00:00:00-04:00", remote: "2026-06-01T03:00:00Z", remoteIsNewer: false },
    { label: "newer remote instant with earlier-sorting text", local: "2026-06-01T04:00:00+03:00", remote: "2026-06-01T02:00:00Z", remoteIsNewer: true },
    { label: "newer sub-millisecond remote instant", local: "2026-06-01T00:00:00.1Z", remote: "2026-06-01T00:00:00.1001+00:00", remoteIsNewer: true },
    { label: "equal instant with offset and trailing zeros", local: "2026-06-01T00:00:00.100-02:00", remote: "2026-06-01T02:00:00.1000Z", remoteIsNewer: false },
    { label: "valid newer-remote timestamp precedence", local: NEW, remote: "2026-03-01T00:00:00.000Z", remoteIsNewer: true },
  ])("compares queued upload freshness by instant: $label", async ({ local, remote, remoteIsNewer }) => {
    await enqueueSync(db, "private_notes", "UPDATE", "queued-note", { ...note(), updated_at: local });
    const id = await lastQueueId();
    mockProbeData = [{ updated_at: remote }];
    await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(remoteWrites).toHaveLength(remoteIsNewer ? 0 : 1);
    if (!remoteIsNewer) expect(remoteWrites[0]?.row?.updated_at).toBe(local);
    expect(queueState(id)).toEqual({ status: "synced" });
  });

  describe("card upload under a remote row written later", () => {
    const LATER = "2026-03-01T00:00:00.000Z";
    const queueReviewedCard = async () => {
      await enqueueSync(db, "study_cards", "UPDATE", "qiraat:2:255", { ...card(), last_review: NEW });
      return lastQueueId();
    };

    it.each([
      { label: "earlier review", lastReview: OLD, uploads: true },
      { label: "no review", lastReview: null, uploads: true },
      { label: "same review", lastReview: NEW, uploads: false },
      { label: "later review", lastReview: "2026-02-15T00:00:00.000Z", uploads: false },
    ])("handles $label against newer remote row", async ({ lastReview, uploads }) => {
      const id = await queueReviewedCard();
      mockProbeData = [{ updated_at: LATER, last_review: lastReview }];
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      if (uploads) expect(remoteWrites).toMatchObject([{ table: "study_cards", kind: "upsert", row: { last_review: NEW } }]);
      else expect(remoteWrites).toEqual([]);
      expect(queueState(id)).toEqual({ status: "synced" });
    });

    it("does not acknowledge an upload on a malformed remote review time", async () => {
      const id = await queueReviewedCard();
      mockProbeData = [{ updated_at: LATER, last_review: "9999-invalid" }];
      await expect(fullSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
      expect(remoteWrites).toEqual([]);
      expect(queueState(id)).toEqual({ status: "failed" });
    });
  });

  it.each([{}, [], { id: null }, { id: "nonsense" }, { id: 1, user_id: OTHER_USER_ID }])(
    "does not acknowledge a queued review from malformed existence data %p",
    async (data) => {
      await enqueueSync(db, "study_log", "INSERT", `qiraat:2:255:${NEW}`, studyLog());
      const id = await lastQueueId();
      mockExistingLog = data;
      await expect(fullSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
      expect(remoteWrites).toEqual([]);
      expect(queueState(id)).toEqual({ status: "failed" });
      mockExistingLog = null;
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites.map((w) => w.kind)).toEqual(["insert"]);
      expect(queueState(id)).toEqual({ status: "synced" });
    },
  );

  it("acknowledges a validated existing review without inserting it again", async () => {
    await enqueueSync(db, "study_log", "INSERT", `qiraat:2:255:${NEW}`, studyLog());
    mockExistingLog = { id: "42" };
    await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(remoteWrites).toEqual([]);
    expect(await pendingRows()).toEqual([]);
  });

  it("preserves every generated database integer ID from the real queue through remote dispatch", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.bigInt({ min: 1n, max: 9223372036854775807n }), { minLength: 1, maxLength: 8 }),
        async (ids) => {
          sql.exec("DELETE FROM sync_queue");
          remoteWrites.length = 0;
          const decimalIds = ids.map((id) => id.toString());
          for (const id of decimalIds) await enqueueSync(db, "highlights", "DELETE", id, {});
          await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: ids.length });
          expect(remoteWrites.map((w) => `${w.table}:${w.kind}`)).toEqual(ids.map(() => "highlights:delete"));
          expect(remoteWrites.map((w) => String(w.filters.find(([k]) => k === "id")?.[1]))).toEqual(decimalIds);
          expect(await pendingRows()).toEqual([]);
        },
      ),
      { seed: 310231, numRuns: 60, examples: [[[9007199254740993n, 9223372036854775807n]]] },
    );
  });

  describe("RF-168 legacy empty highlight updated_at", () => {
    const SYNC_ID = "highlight:2:255:ayah:ayah:yellow";
    const DELETED = "2026-01-15T00:00:00.000Z";
    const legacyHighlight = (overrides: Record<string, unknown> = {}) => ({
      sync_id: SYNC_ID, surah: 2, ayah: 255, word_start: null, word_end: null, color: "yellow",
      created_at: OLD, updated_at: "", deleted_at: null, ...overrides,
    });
    const queueHighlight = async (op: "UPDATE" | "DELETE", data: Record<string, unknown>) => {
      await enqueueSync(db, "highlights", op, SYNC_ID, data);
      return lastQueueId();
    };

    it.each([
      { label: "live upload falls back to created_at", op: "UPDATE" as const, data: {}, expected: OLD },
      { label: "soft-deleted upload falls back to deleted_at", op: "UPDATE" as const, data: { deleted_at: DELETED }, expected: DELETED },
      { label: "tombstone delete falls back to deleted_at", op: "DELETE" as const, data: { deleted_at: DELETED }, expected: DELETED },
      { label: "valid updated_at stays unchanged", op: "UPDATE" as const, data: { updated_at: NEW }, expected: NEW },
    ])("never uploads an empty TIMESTAMPTZ: $label", async ({ op, data, expected }) => {
      const id = await queueHighlight(op, legacyHighlight(data));
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites).toMatchObject([{ table: "highlights", kind: "upsert", row: { updated_at: expected, created_at: OLD } }]);
      expect(queueState(id)).toEqual({ status: "synced" });
    });

    it("keeps a newer remote highlight instead of overwriting it with a legacy empty timestamp", async () => {
      const id = await queueHighlight("UPDATE", legacyHighlight());
      mockProbeData = [{ updated_at: NEW }];
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites).toEqual([]);
      expect(queueState(id)).toEqual({ status: "synced" });
    });
  });

  describe("RF-169 tombstone time", () => {
    it.each([
      { table: "user_settings", rowId: "daily_review_limit", data: { key: "daily_review_limit" } },
      { table: "study_cards", rowId: "qiraat:2:255", data: { ...card(), deleted_at: null } },
    ])("stamps a legacy $table tombstone with its queue time, not the push time", async ({ table, rowId, data }) => {
      await enqueueSync(db, table, "DELETE", rowId, data);
      sql.prepare("UPDATE sync_queue SET created_at = ?").run(QUEUED);
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites).toMatchObject([{ table, kind: "upsert", row: { deleted_at: QUEUED } }]);
    });

    it("conditions explicitly timed hard deletes on row time and keeps legacy untimed hard deletes unrestricted", async () => {
      const offsetTime = "2026-01-20T00:00:00+00:00";
      await enqueueSync(db, "bookmarks", "DELETE", "2:255", { deleted_at: QUEUED });
      await enqueueSync(db, "highlights", "DELETE", "42", { deleted_at: offsetTime });
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 2 });
      expect(remoteWrites.map((w) => w.filters.at(-1))).toEqual([
        ["updated_at<=", QUEUED],
        ["or", `updated_at.is.null,updated_at.lte."${offsetTime}"`],
      ]);

      remoteWrites.length = 0;
      await enqueueSync(db, "bookmarks", "UPDATE", "2:255", { surah: 2, ayah: 255, created_at: OLD });
      await enqueueSync(db, "bookmarks", "DELETE", "2:255", {});
      sql.prepare("UPDATE sync_queue SET created_at = ?").run(QUEUED);
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 2 });
      expect(remoteWrites.at(-1)).toEqual({
        table: "bookmarks", kind: "delete", filters: [["user_id", USER_ID], ["surah", 2], ["ayah", 255]],
      });
    });

    it("keeps a remote edit made after a legacy delete was queued", async () => {
      await enqueueSync(db, "user_settings", "DELETE", "daily_review_limit", { key: "daily_review_limit" });
      sql.prepare("UPDATE sync_queue SET created_at = ?").run(QUEUED);
      mockProbeData = [{ updated_at: NEW }];
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites).toEqual([]);
    });
  });

  describe("W07 custom meaning edit and deletion", () => {
    const KEY = { surah: 2, ayah: 255, wordPos: 1 } as const;
    const seedStoredMeaning = () =>
      insertRow(sql, "user_word_meanings", {
        surah: 2, ayah: 255, word_pos: 1, word: "synthetic", meaning: "synthetic meaning", created_at: OLD, updated_at: OLD,
      });
    const storedMeaning = () =>
      sql.prepare("SELECT * FROM user_word_meanings WHERE surah = 2 AND ayah = 255 AND word_pos = 1").get();
    const queued = () =>
      sql.prepare("SELECT operation, row_id, data, created_at FROM sync_queue ORDER BY id").all() as {
        operation: string; row_id: string; data: string; created_at: string;
      }[];

    it("keeps created_at when editing and queues the edited row with it", async () => {
      seedStoredMeaning();
      await upsertUserWordMeaning(db, { ...KEY, word: null, meaning: "edited meaning" });
      expect(storedMeaning()).toMatchObject({ meaning: "edited meaning", word: "synthetic", created_at: OLD });
      const [entry] = queued();
      expect(entry.operation).toBe("UPDATE");
      expect(JSON.parse(entry.data)).toMatchObject({ meaning: "edited meaning", created_at: OLD });
    });

    it("removes the key and queues a fresh tombstone that uploads over an older remote row", async () => {
      seedStoredMeaning();
      await expect(deleteUserWordMeaning(db, { ...KEY, meaning: "synthetic meaning", createdAt: OLD })).resolves.toBe("deleted");
      expect(storedMeaning()).toBeUndefined();
      const [entry] = queued();
      const data = JSON.parse(entry.data);
      expect(entry).toMatchObject({ operation: "DELETE", row_id: "2:255:1" });
      expect(data).toEqual({
        surah: 2, ayah: 255, word_pos: 1, word: "synthetic", meaning: "synthetic meaning",
        created_at: OLD, updated_at: data.deleted_at, deleted_at: entry.created_at,
      });
      expect(data.updated_at > OLD).toBe(true);

      mockProbeData = [{ updated_at: OLD }];
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites).toMatchObject([{
        table: "user_word_meanings", kind: "upsert", onConflict: "user_id,surah,ayah,word_pos",
        row: { surah: 2, ayah: 255, word_pos: 1, meaning: "synthetic meaning", updated_at: data.deleted_at, deleted_at: data.deleted_at },
      }]);
    });

    it("lets a genuinely newer remote edit win over the tombstone and refuses deletion when row changed", async () => {
      seedStoredMeaning();
      await expect(deleteUserWordMeaning(db, { ...KEY, meaning: "an older meaning", createdAt: OLD })).resolves.toBe("changed");
      expect(storedMeaning()).toMatchObject({ meaning: "synthetic meaning" });
      expect(queued()).toEqual([]);

      await deleteUserWordMeaning(db, { ...KEY, meaning: "synthetic meaning", createdAt: OLD });
      mockProbeData = [{ updated_at: "2099-01-01T00:00:00.000Z" }];
      await expect(fullSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
      expect(remoteWrites).toEqual([]);
    });
  });
});
