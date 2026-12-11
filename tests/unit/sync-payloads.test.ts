import * as fc from "fast-check";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { createSchema } from "@/lib/database/schema";
import { acceptRestoreConsent, fullSync, type SyncResult } from "@/lib/database/sync";
import {
  decodeSyncFreshness,
  decodeSyncPage,
  decodeSyncQueueEntry,
  decodeSyncedStudyLogExists,
  type SyncTable,
} from "@/lib/database/sync-payloads";
import type { SyncQueueEntry } from "@/lib/database/sync-queue";
import { compareSyncTimestamps, syncTimestampKey } from "@/lib/database/sync-timestamps";
import type { AppDatabase, TransactionDatabase } from "@/lib/database/types";
import { getReviewStats } from "@/lib/fsrs/queries";
import { State } from "@/lib/fsrs/scheduler";
import { localDateOf } from "@/lib/habit/dates";
import { deferred } from "@/tests/jest/async";
import { makeSession, sameSessionRefresh } from "@/tests/jest/auth";
import {
  insertRow,
  makeStudyCardRow,
  putSetting,
  SYNTHETIC_NEW_ISO as NEW,
  SYNTHETIC_OLD_ISO as OLD,
} from "@/tests/jest/fsrs";

const USER_A = "00000000-0000-4000-8000-000000000001";
const USER_B = "00000000-0000-4000-8000-000000000002";

type Packet = { data: unknown; error: Error | null };
type SyncOp = { table: string; userId: unknown; incremental: boolean; offset: number; since: string | null };

let mockConfigured = true;
let mockSession: Session | null = null;
let mockCustomRange: ((op: SyncOp) => Promise<Packet>) | null = null;
const mockTableRows = new Map<string, unknown[]>();
const mockRawResponses = new Map<string, unknown>();
const mockQueryErrors = new Map<string, Error>();
const requests: SyncOp[] = [];
let rangeHook: ((table: string, incremental: boolean) => void) | null = null;
const mockPending = jest.fn(async () => []);
const mockEnqueue = jest.fn(async (..._args: unknown[]) => {});
const mockMarkSynced = jest.fn(async (..._args: unknown[]) => {});
const mockMarkFailed = jest.fn(async (..._args: unknown[]) => {});
const mockClean = jest.fn(async (..._args: unknown[]) => {});
const mockBackfill = jest.fn(async (..._args: unknown[]) => 0);

class MockQuery {
  private userId: unknown = null;
  private incremental = false;
  private since: string | null = null;
  constructor(private readonly table: string) {}
  select() { return this; }
  eq(key: string, value: unknown) { if (key === "user_id") this.userId = value; return this; }
  gt(_col: string, value: string) { this.incremental = true; this.since = value; return this; }
  order() { return this; }
  async range(start: number, end: number): Promise<Packet> {
    const op: SyncOp = { table: this.table, userId: this.userId, incremental: this.incremental, offset: start, since: this.since };
    requests.push(op);
    if (mockCustomRange) return mockCustomRange(op);
    const mode = this.incremental ? "incremental" : "restore";
    const key = `${this.table}:${mode}:${start}`;
    const error = mockQueryErrors.get(key);
    if (error) return { data: null, error };
    if (mockRawResponses.has(key)) return { data: mockRawResponses.get(key), error: null };
    const rows = mockTableRows.get(`${this.table}:${mode}`) ?? [];
    const wireRows = rows.map((row) =>
      row !== null && typeof row === "object" && !Array.isArray(row) && Object.getPrototypeOf(row) === Object.prototype
        ? { synced_at: NEW, ...row }
        : row,
    );
    const eligible = this.incremental
      ? wireRows.filter(
          (r) =>
            r !== null &&
            typeof r === "object" &&
            "synced_at" in r &&
            typeof r.synced_at === "string" &&
            this.since !== null &&
            r.synced_at > this.since,
        )
      : wireRows;
    rangeHook?.(this.table, this.incremental);
    return { data: eligible.slice(start, end + 1), error: null };
  }
}

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) },
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockConfigured,
  supabase: { from: (table: string) => new MockQuery(table) },
}));
jest.mock("@/lib/database/sync-queue", () => ({
  getPendingSyncEntries: () => mockPending(),
  getPendingSyncCount:
    jest.requireActual<typeof import("@/lib/database/sync-queue")>("@/lib/database/sync-queue").getPendingSyncCount,
  enqueueSync: (...args: unknown[]) => mockEnqueue(...args),
  markSynced: (...args: unknown[]) => mockMarkSynced(...args),
  markFailed: (...args: unknown[]) => mockMarkFailed(...args),
  cleanSyncedEntries: (...args: unknown[]) => mockClean(...args),
}));
jest.mock("@/lib/achievements/queries", () => ({
  backfillAchievements: (...args: unknown[]) => mockBackfill(...args),
  insertRemoteAchievementUnlock:
    jest.requireActual<typeof import("@/lib/achievements/queries")>("@/lib/achievements/queries").insertRemoteAchievementUnlock,
}));

// ─── 1. Timestamp instants ──────────────────────────────────────────────────

describe("account sync timestamp instants", () => {
  const fractionalScale = 10n ** 30n;
  const lowestEpochSecond = -62167219200 + 86400;
  const highestEpochSecond = 253402300799 - 86400;
  const pad2 = (v: number) => String(v).padStart(2, "0");
  const timestampAt = (epochSecond: number, offsetMinutes: number, fraction: string) => {
    const local = new Date((epochSecond + offsetMinutes * 60) * 1000).toISOString().slice(0, 19);
    const abs = Math.abs(offsetMinutes);
    const offset = offsetMinutes === 0 ? "Z" : `${offsetMinutes < 0 ? "-" : "+"}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
    return local + (fraction ? `.${fraction}` : "") + offset;
  };
  const oracleTicks = (value: string): bigint => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
    if (!m) throw new Error("Bad test timestamp");
    const localWhole = Math.trunc(Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}Z`) / 1000);
    const offset = m[6] !== "Z" ? (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) : 0;
    return BigInt(localWhole - offset * 60) * fractionalScale + BigInt((m[5] ?? "").padEnd(30, "0") || "0");
  };

  it("orders equivalent and boundary timestamps across offsets, leap days, rollovers, and arbitrary precision", () => {
    for (const [, left, right, expected] of [
      ["minute-only UTC clock", "2026-06-01T12:34Z", "2026-06-01T12:34:00+00:00", 0],
      ["offset across UTC day boundary", "2026-06-01T00:15:00+01:00", "2026-05-31T23:15:00Z", 0],
      ["year zero offset rollover", "0000-01-01T00:00:00+23:59", "0000-01-01T00:00:00Z", -1],
      ["year 9999 offset rollover", "9999-12-31T23:59:59-23:59", "9999-12-31T23:59:59Z", 1],
      ["leap day", "2000-02-29T23:59:59Z", "2000-03-01T00:00:00Z", -1],
      ["pre-epoch fractions", "1969-12-31T23:59:59.0001Z", "1969-12-31T23:59:59.00009Z", 1],
      ["pre-epoch offset rollover", "1969-12-31T23:59:00-00:01", "1970-01-01T00:00:00Z", 0],
      ["arbitrary precision > 18 digits", "2026-06-01T00:00:00.123456789012345678901Z", "2026-06-01T00:00:00.123456789012345678900Z", 1],
      ["maximum positive offset", "2026-06-01T00:00:00+23:59", "2026-05-31T00:01:00Z", 0],
      ["maximum negative offset", "2026-06-01T00:00:00-23:59", "2026-06-02T00:00:00Z", -1],
      ["fractional trailing zeros", "2026-06-01T00:00:00.1000Z", "2026-06-01T00:00:00.1Z", 0],
    ] as const) {
      expect(compareSyncTimestamps(left, right)).toBe(expected);
    }
  });

  it("rejects invalid inputs and keys equivalent instants without losing precision", () => {
    for (const bad of ["", "not-a-date", "2026-02-30T00:00:00Z", "2026-01-01T00:00:00+24:00", null, 123]) {
      expect(() => compareSyncTimestamps(bad, "2026-01-01T00:00:00Z")).toThrow("Invalid sync timestamp");
    }
    expect(syncTimestampKey("2026-06-01T04:00:00.1000+02:00")).toBe(syncTimestampKey("2026-06-01T02:00:00.1Z"));
    expect(syncTimestampKey("1969-12-31T23:59:00-00:01")).toBe(syncTimestampKey("1970-01-01T00:00Z"));
    expect(syncTimestampKey("2026-06-01T00:00:00.1001Z")).not.toBe(syncTimestampKey("2026-06-01T00:00:00.100Z"));
  });

  it("matches BigInt tick oracle for equality and ordering across offsets and arbitrary fractions", () => {
    const tsArb = fc
      .record({
        epochSecond: fc.integer({ min: lowestEpochSecond, max: highestEpochSecond }),
        offsetMinutes: fc.integer({ min: -1439, max: 1439 }),
        fractionDigits: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 0, maxLength: 30 }),
      })
      .map(({ epochSecond, offsetMinutes, fractionDigits }) => timestampAt(epochSecond, offsetMinutes, fractionDigits.join("")));
    const exactPairArb = fc
      .record({
        epochSecond: fc.integer({ min: lowestEpochSecond, max: highestEpochSecond }),
        leftOffset: fc.integer({ min: -1439, max: 1439 }),
        rightOffset: fc.integer({ min: -1439, max: 1439 }),
        leftFraction: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 0, maxLength: 10 }),
        rightFraction: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 0, maxLength: 10 }),
        equivalent: fc.boolean(),
        trailingZeros: fc.integer({ min: 0, max: 20 }),
      })
      .map(({ epochSecond, leftOffset, rightOffset, leftFraction, rightFraction, equivalent, trailingZeros }) => ({
        left: timestampAt(epochSecond, leftOffset, leftFraction.join("")),
        right: timestampAt(epochSecond, rightOffset, (equivalent ? leftFraction : rightFraction).join("") + "0".repeat(trailingZeros)),
      }));

    fc.assert(fc.property(exactPairArb, ({ left, right }) => {
      expect(syncTimestampKey(left) === syncTimestampKey(right)).toBe(oracleTicks(left) === oracleTicks(right));
    }), { numRuns: 200 });
    fc.assert(fc.property(tsArb, tsArb, (left, right) => {
      const diff = oracleTicks(left) - oracleTicks(right);
      expect(compareSyncTimestamps(left, right)).toBe(diff < 0n ? -1 : diff > 0n ? 1 : 0);
    }), { numRuns: 200 });
  });
});

// ─── 2. Payload validation schemas ──────────────────────────────────────────

describe("sync payload validation", () => {
  const dates = { created_at: NEW, updated_at: NEW, deleted_at: null };
  const fixtures: Record<SyncTable, { rowId: string; row: Record<string, unknown>; bad: Record<string, unknown> }> = {
    user_settings: { rowId: "daily_review_limit", row: { key: "daily_review_limit", value: "20", ...dates }, bad: { value: 20 } },
    user_word_meanings: { rowId: "2:255:1", row: { surah: 2, ayah: 255, word_pos: 1, word: null, meaning: "", ...dates }, bad: { word_pos: Infinity } },
    study_cards: { rowId: "opaque:legacy:card", row: { ...makeStudyCardRow("opaque:legacy:card", { deck_id: "deck", due: NEW, stability: 1, difficulty: 2, elapsed_days: 0, reps: 0, state: 0, last_review: null }), ...dates }, bad: { stability: NaN } },
    study_log: { rowId: `opaque:legacy:card:${NEW}`, row: { card_id: "opaque:legacy:card", rating: 3, state: 2, due: NEW, stability: 1, difficulty: 2, elapsed_days: 1, scheduled_days: 1, reviewed_at: NEW }, bad: { rating: "3" } },
    bookmarks: { rowId: "2:255", row: { surah: 2, ayah: 255, ...dates, qf_is_in_default_collection: false, qf_collections_count: 0 }, bad: { ayah: 1.5 } },
    highlights: { rowId: "opaque highlight ID", row: { sync_id: "opaque highlight ID", surah: 2, ayah: 255, word_start: null, word_end: null, color: "yellow", ...dates }, bad: { color: null } },
    private_notes: { rowId: "opaque note ID", row: { id: "opaque note ID", surah: 2, ayah_start: 255, ayah_end: 255, content: "", ...dates, qf_note_id: null, qf_ranges_json: [{ verse: "2:255" }] }, bad: { content: 42 } },
    reflection_journey_entries: { rowId: "level:legacy", row: { level_id: "level:legacy", status: "draft", response_text: "", created_at: NEW, updated_at: NEW, completed_at: null }, bad: { status: "unknown" } },
    achievement_unlocks: { rowId: "first_review", row: { achievement_id: "first_review", unlocked_at: NEW, public_payload: { reviews: 1 } }, bad: { achievement_id: "" } },
    habit_days: { rowId: "2026-02-01", row: { local_date: "2026-02-01", status: "made_up", earned_status: "made_up", reason: null, excuse_updated_at: null, minimum_met: true, full_met: false, manzil_cycle_completed: false, source_session_id: "session-1", credited_through: NEW, tz: "Asia/Amman", created_at: NEW, updated_at: NEW }, bad: { status: "forgot" } },
    review_sessions: { rowId: "session-1", row: { id: "session-1", kind: "cards", deck_id: null, started_at: NEW, ended_at: null, duration_ms: 60000, local_date: "2026-02-01", tz: "Asia/Amman", cards_reviewed: 3, pages_reviewed: 0, new_lines: 0, clean_pages: 0, errors: 1, minimum_met: true, full_met: false, source: "app", ...dates }, bad: { duration_ms: -1 } },
    recitation_errors: { rowId: "error-1", row: { id: "error-1", card_id: "2:255", session_id: "session-1", surah: 2, ayah: 255, word: 4, type: "skip_word", severity: "jali", corrected: "none", sibling_ref: null, local_date: "2026-02-01", clean_count: 0, last_clean_date: null, resolved_at: null, ...dates }, bad: { corrected: "forgot" } },
  };
  const tables = Object.keys(fixtures) as SyncTable[];
  const entry = (table: SyncTable, row: Record<string, unknown> = fixtures[table].row): SyncQueueEntry => ({
    id: 1, table_name: table, operation: "UPDATE",
    row_id: table === "study_log" ? `${row.card_id}:${row.reviewed_at}` : fixtures[table].rowId,
    data: JSON.stringify(row), status: "pending", created_at: NEW, synced_at: null,
  });

  it("validates decode, malformed rejection, ownership, future fields, and non-array input across all sync tables", () => {
    for (const table of tables) {
      const base = fixtures[table].row;
      const owned = { ...base, user_id: USER_A, synced_at: NEW };
      expect(decodeSyncPage(table, [owned], USER_A)[0]).toMatchObject(owned);
      expect(decodeSyncQueueEntry(entry(table, owned), USER_A).data).toEqual(owned);
      expect(owned).toEqual({ ...base, user_id: USER_A, synced_at: NEW });

      expect(() => decodeSyncPage(table, [base, { ...base, ...fixtures[table].bad }], USER_A)).toThrow();
      expect(() => decodeSyncQueueEntry(entry(table, { ...base, ...fixtures[table].bad }), USER_A)).toThrow();

      const foreign = { ...base, user_id: USER_B };
      expect(() => decodeSyncPage(table, [foreign], USER_A)).toThrow();
      expect(() => decodeSyncQueueEntry(entry(table, foreign), USER_A)).toThrow();
      expect(decodeSyncPage(table, [{ ...base, future_field: { untouched: true } }], USER_A)).toHaveLength(1);
      expect(() => decodeSyncQueueEntry(entry(table, { ...base, future_field: true }), USER_A)).toThrow();

      for (const nonArray of [null, {}, "", 0, { length: 0 }]) expect(() => decodeSyncPage(table, nonArray, USER_A)).toThrow();
    }
  });

  it("preserves valid timestamps and rejects malformed ones without leaking payload values", () => {
    for (const table of tables) {
      const field = table === "study_log" ? "reviewed_at" : table === "achievement_unlocks" ? "unlocked_at" : "updated_at";
      for (const valid of ["2026-02-01T12:30:40Z", "2026-02-01T12:30:40.123456Z", "2026-02-01T12:30:40.123456+02:00"]) {
        const row = { ...fixtures[table].row, [field]: valid };
        expect(decodeSyncPage(table, [row], USER_A)[0]).toMatchObject({ [field]: valid });
        expect(decodeSyncQueueEntry(entry(table, row), USER_A).data).toMatchObject({ [field]: valid });
      }
      for (const bad of ["999", "2026-02-30T00:00:00Z", "2026-02-01", "not-a-date", 12]) {
        const row = { ...fixtures[table].row, [field]: bad, sensitive: "PRIVATE-SENTINEL" };
        let caught: unknown;
        try { decodeSyncPage(table, [row], USER_A); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(Error);
        expect(String(caught)).not.toContain("PRIVATE-SENTINEL");
        expect(() => decodeSyncQueueEntry(entry(table, row), USER_A)).toThrow();
      }
    }
    const unordered = { ...fixtures.private_notes.row, created_at: "2026-03-01T12:00:00+03:00", updated_at: NEW };
    expect(decodeSyncQueueEntry(entry("private_notes", unordered), USER_A).data).toEqual(unordered);
  });

  it("handles ignored settings, sparse tombstones, QF metadata, envelopes, and highlight dispatch IDs", () => {
    expect(decodeSyncPage("user_settings", [{ key: "device_only", value: { private: true }, updated_at: "invalid" }], USER_A)).toEqual([{ kind: "ignored", key: "device_only" }]);
    expect(() => decodeSyncQueueEntry({ ...entry("user_settings"), row_id: "device_only", data: JSON.stringify({ key: "device_only", value: "value" }) }, USER_A)).toThrow();
    expect(decodeSyncPage("user_settings", [{ ...fixtures.user_settings.row, kind: "ignored" }], USER_A)[0]).toMatchObject({ kind: "setting", value: "20" });

    expect(decodeSyncPage("study_cards", [{ id: "opaque:card", deleted_at: NEW, synced_at: NEW }], USER_A)[0]).toEqual({ id: "opaque:card", deleted_at: NEW, synced_at: NEW });
    expect(() => decodeSyncPage("study_cards", [{ id: "opaque:card", deleted_at: NEW }], USER_A)).toThrow();
    expect(decodeSyncPage("study_cards", [{ id: "opaque:card", deleted_at: NEW, synced_at: NEW, deck_id: null, due: null, state: null, stability: null, created_at: null }], USER_A)[0]).toMatchObject({ state: null, due: null });

    const hl = { ...fixtures.highlights.row, updated_at: "", deleted_at: NEW };
    expect(decodeSyncPage("highlights", [hl], USER_A)[0]).toMatchObject({ updated_at: "" });
    expect(decodeSyncPage("highlights", [{ ...hl, created_at: null, updated_at: null, synced_at: NEW }], USER_A)[0]).toMatchObject({ created_at: null, updated_at: null });
    for (const t of ["user_settings", "user_word_meanings", "study_cards", "bookmarks", "highlights", "private_notes"] as const) {
      expect(() => decodeSyncPage(t, [{ ...fixtures[t].row, deleted_at: "invalid" }], USER_A)).toThrow();
    }

    for (const qf_ranges_json of [null, '[{"verse":"2:255"}]', { ranges: [] }]) {
      const row = { ...fixtures.private_notes.row, qf_ranges_json, qf_synced_at: null, qf_sync_error: null };
      expect(decodeSyncQueueEntry(entry("private_notes", row), USER_A).data).toEqual(row);
    }
    for (const qf_is_in_default_collection of [false, true, 0, 1]) {
      expect(decodeSyncQueueEntry(entry("bookmarks", { ...fixtures.bookmarks.row, qf_is_in_default_collection }), USER_A).data).toMatchObject({ qf_is_in_default_collection });
    }
    expect(() => decodeSyncQueueEntry(entry("private_notes", { ...fixtures.private_notes.row, qf_ranges_json: "{bad" }), USER_A)).toThrow();

    for (const operation of ["BOGUS", "delete", "UPSERT"]) expect(() => decodeSyncQueueEntry({ ...entry("private_notes"), operation }, USER_A)).toThrow();
    for (const table_name of ["unknown", "__proto__", "constructor"]) expect(() => decodeSyncQueueEntry({ ...entry("private_notes"), table_name }, USER_A)).toThrow();
    expect(() => decodeSyncQueueEntry({ ...entry("private_notes"), version: 2 }, USER_A)).toThrow();
    for (const data of ["null", "[]", "true", "{broken"]) expect(() => decodeSyncQueueEntry({ ...entry("private_notes"), data }, USER_A)).toThrow();

    const hl42 = { ...fixtures.highlights.row, id: 42 };
    expect(decodeSyncQueueEntry({ ...entry("highlights", hl42), row_id: "42" }, USER_A).data).toEqual(hl42);
    expect(decodeSyncQueueEntry({ ...entry("highlights", hl42), operation: "DELETE" }, USER_A).data).toEqual(hl42);
    expect(() => decodeSyncQueueEntry({ ...entry("highlights", hl42), operation: "DELETE", row_id: "highlight:2:255:ayah:ayah:yellow" }, USER_A)).toThrow();
    for (const row_id of ["42junk", "0", "-1", "1e3", "2:255", "opaque unmatched", "9223372036854775808"]) {
      expect(() => decodeSyncQueueEntry({ ...entry("highlights", {}), operation: "DELETE", row_id }, USER_A)).toThrow();
    }
  });

  it("validates freshness projections and study-log existence projections", () => {
    for (const table of tables.filter((t) => t !== "study_log")) {
      expect(decodeSyncFreshness(table, [], USER_A)).toBeNull();
      const row = table === "achievement_unlocks" ? { unlocked_at: NEW } : { created_at: NEW };
      expect(decodeSyncFreshness(table, [row], USER_A)).toBe(NEW);
      expect(decodeSyncFreshness(table, [{ ...row, synced_at: "2026-02-01T12:30:40.123456+02:00" }], USER_A)).toBe(NEW);
      for (const bad of [null, {}, [null], [{}], [{ ...row, updated_at: "invalid" }], [{ ...row, user_id: "foreign" }], [row, row]]) {
        expect(() => decodeSyncFreshness(table, bad, USER_A)).toThrow();
      }
    }
    expect(decodeSyncFreshness("highlights", [{ updated_at: "", created_at: NEW }], USER_A)).toBe("");

    expect(decodeSyncedStudyLogExists(null, USER_A)).toBe(false);
    expect(decodeSyncedStudyLogExists({ id: 42 }, USER_A)).toBe(true);
    expect(decodeSyncedStudyLogExists({ id: "42", user_id: USER_A }, USER_A)).toBe(true);
    for (const bad of [undefined, [], {}, { id: "42junk" }, { id: 0 }, { id: "9223372036854775808" }, { id: 1, user_id: "foreign" }]) {
      expect(() => decodeSyncedStudyLogExists(bad, USER_A)).toThrow();
    }
  });
});

// ─── 3. Sync owner transitions ──────────────────────────────────────────────

describe("sync owner transitions", () => {
  const statements: { source: string; params: unknown[]; userId: string | null }[] = [];
  let mockRestoreRows: Record<string, unknown>[] = [];
  let mockRestored = false;
  let rev = 0;
  const mockFirst = jest.fn<Promise<unknown>, [string, ...unknown[]]>();
  const mockAll = jest.fn<Promise<unknown[]>, [string, ...unknown[]]>();
  const mockRun = jest.fn<Promise<{ changes: number; lastInsertRowId: number }>, [string, ...unknown[]]>();
  const mockTx = jest.fn<Promise<void>, [(tx: TransactionDatabase) => Promise<void>]>();

  const mockDb = {
    getFirstAsync: (...args: [string, ...unknown[]]) => mockFirst(...args),
    getAllAsync: (...args: [string, ...unknown[]]) => mockAll(...args),
    runAsync: (...args: [string, ...unknown[]]) => mockRun(...args),
    withTransactionAsync: (work: (tx: TransactionDatabase) => Promise<void>) => mockTx(() => work(mockDb as unknown as TransactionDatabase)),
  } as unknown as AppDatabase;

  const activate = (s: Session | null) => { mockSession = s; observeAuthSession(s); };
  const settingRow = () => ({ user_id: USER_A, key: "daily_review_limit", value: "20", created_at: OLD, updated_at: NEW, synced_at: NEW, deleted_at: null });
  const defaultPacket = (op: SyncOp): Promise<Packet> =>
    Promise.resolve({ data: !op.incremental && op.table === "user_settings" ? mockRestoreRows : [], error: null });
  const expectNoReplacement = () => {
    expect(statements).toEqual([]);
    expect(mockTx).not.toHaveBeenCalled();
    expect(mockPending).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    jest.resetAllMocks();
    activate(null);
    requests.length = 0;
    statements.length = 0;
    mockConfigured = true;
    mockRestored = false;
    mockRestoreRows = [];
    mockCustomRange = defaultPacket;
    mockFirst.mockImplementation(async (source, ...params) => {
      if (source.includes("COUNT(*)")) return { count: 0 };
      const key = Array.isArray(params[0]) ? params[0][0] : params[0];
      if (typeof key === "string" && key.startsWith("sync_account_restore_")) return mockRestored ? { value: "true" } : null;
      if (typeof key === "string" && (key.startsWith("sync_initial_backfill_") || key.startsWith("sync_user_settings_backfill_") || key.startsWith("sync_habit_backfill_"))) {
        return { value: "true" };
      }
      return null;
    });
    mockAll.mockResolvedValue([]);
    mockRun.mockImplementation(async (source, ...params) => {
      statements.push({ source, params, userId: mockSession?.user.id ?? null });
      return { changes: 1, lastInsertRowId: 1 };
    });
    mockTx.mockImplementation(async (work) => work(mockDb as unknown as TransactionDatabase));
    mockPending.mockResolvedValue([]);
    mockEnqueue.mockResolvedValue();
    mockBackfill.mockResolvedValue(0);
    mockClean.mockResolvedValue();
    mockMarkFailed.mockResolvedValue();
    mockMarkSynced.mockResolvedValue();
  });

  afterEach(() => {
    mockCustomRange = null;
    activate(null);
    jest.restoreAllMocks();
  });

  const obsoleteCases = ["switch", "signout", "same-ID login", "closed A-B-A"].flatMap((transition) =>
    [false, true].map((nonempty) => ({ transition, nonempty })),
  );

  it("rejects all obsolete owner transitions after deferred restore (empty and nonempty)", async () => {
    for (const { transition, nonempty } of obsoleteCases) {
      requests.length = 0;
      statements.length = 0;
      mockTx.mockClear();
      mockPending.mockClear();
      const original = makeSession(1, ++rev);
      activate(original);
      mockRestoreRows = nonempty ? [settingRow()] : [];
      const reached = deferred<void>();
      const response = deferred<Packet>();
      mockCustomRange = () => { reached.resolve(); return response.promise; };
      const continuation = jest.fn();
      const rejected = expect(fullSync(mockDb).then(continuation)).rejects.toThrow("Sync account changed");
      await reached.promise;
      if (transition === "switch") activate(makeSession(2, ++rev));
      else if (transition === "signout") activate(null);
      else if (transition === "same-ID login") activate(makeSession(1, ++rev));
      else { activate(makeSession(2, ++rev)); activate(original); }
      response.resolve({ data: mockRestoreRows, error: null });
      await rejected;
      expectNoReplacement();
      expect(continuation).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      expect(requests[0].userId).toBe(USER_A);
    }
  });

  it("rejects ownership loss during local inspection, delayed transaction, post-restore, or queue read", async () => {
    // 1. Local-data inspection
    activate(makeSession(1, ++rev));
    mockRestoreRows = [settingRow()];
    const reached1 = deferred<void>(), res1 = deferred<unknown[]>();
    mockAll.mockImplementation((s) => (s === "SELECT key FROM user_settings" ? (reached1.resolve(), res1.promise) : Promise.resolve([])));
    const rej1 = expect(fullSync(mockDb)).rejects.toThrow("Sync account changed");
    await reached1.promise;
    activate(makeSession(2, ++rev));
    res1.resolve([]);
    await rej1;
    expectNoReplacement();

    // 2. Delayed transaction admission
    mockAll.mockResolvedValue([]);
    activate(makeSession(1, ++rev));
    const reached2 = deferred<void>(), admit = deferred<void>();
    mockTx.mockImplementationOnce(async (work) => { reached2.resolve(); await admit.promise; await work(mockDb as unknown as TransactionDatabase); });
    const rej2 = expect(fullSync(mockDb)).rejects.toThrow("Sync account changed");
    await reached2.promise;
    activate(makeSession(2, ++rev));
    admit.resolve();
    await rej2;
    expect(statements).toEqual([]);
    expect(mockPending).not.toHaveBeenCalled();

    // 3. Post-restore switch before upload phase
    requests.length = 0;
    activate(makeSession(1, ++rev));
    mockTx.mockImplementationOnce(async (work) => { await work(mockDb as unknown as TransactionDatabase); activate(makeSession(2, ++rev)); });
    await expect(fullSync(mockDb)).rejects.toThrow("Sync account changed");
    expect(mockPending).not.toHaveBeenCalled();
    expect(statements.every((s) => s.userId === USER_A)).toBe(true);
    expect(requests.every((r) => r.userId === USER_A)).toBe(true);

    // 4. Obsolete queue read before pull
    requests.length = 0;
    statements.length = 0;
    activate(makeSession(1, ++rev));
    mockRestored = true;
    mockPending.mockImplementationOnce(async () => { activate(makeSession(2, ++rev)); return []; });
    await expect(fullSync(mockDb)).rejects.toThrow("Sync account changed");
    expect(requests).toEqual([]);
    expect(statements).toEqual([]);
    expect(mockClean).not.toHaveBeenCalled();
  });

  it.each([false, true])("preserves a current-owner restore and subsequent phases, nonempty=%s", async (nonempty) => {
    activate(makeSession(1, ++rev));
    mockRestoreRows = nonempty ? [settingRow()] : [];
    await expect(fullSync(mockDb)).resolves.toEqual({
      status: "synced", pushed: 0, pulled: nonempty ? 1 : 0,
      accountRestored: nonempty, localDataReplaced: false, restoreCompleted: true,
    });
    expect(mockPending).toHaveBeenCalledTimes(1);
    expect(requests.filter((r) => r.incremental)).toHaveLength(12);
    expect(requests.every((r) => r.userId === USER_A)).toBe(true);
    expect(statements.every((s) => s.userId === USER_A)).toBe(true);
    expect(statements.some((s) => s.source.startsWith("DELETE FROM"))).toBe(nonempty);
  });

  it("keeps same-session token refresh current, preserves transport error, and skips disconnected states", async () => {
    const original = makeSession(1, ++rev);
    activate(original);
    mockRestoreRows = [settingRow()];
    const reached = deferred<void>(), res = deferred<Packet>();
    mockCustomRange = (op) => (requests.length === 1 ? (reached.resolve(), res.promise) : defaultPacket(op));
    const work = fullSync(mockDb);
    await reached.promise;
    const refreshed = sameSessionRefresh(original);
    activate({ ...refreshed, user: { ...refreshed.user, user_metadata: { refreshed: true } } });
    res.resolve({ data: mockRestoreRows, error: null });
    await expect(work).resolves.toMatchObject({ pulled: 1, accountRestored: true });
    expect(mockPending).toHaveBeenCalledTimes(1);

    // Transport error preserved
    mockPending.mockClear();
    mockTx.mockClear();
    statements.length = 0;
    activate(makeSession(1, ++rev));
    const err = new Error("synthetic remote failure");
    mockCustomRange = async () => ({ data: null, error: err });
    await expect(fullSync(mockDb)).rejects.toBe(err);
    expectNoReplacement();

    // Disconnected states do no work
    for (const state of ["unconfigured", "signed out", "unidentified"] as const) {
      requests.length = 0;
      mockConfigured = true;
      activate(makeSession(1, ++rev));
      if (state === "unconfigured") mockConfigured = false;
      else if (state === "signed out") activate(null);
      else activate({ ...mockSession!, access_token: "unidentified" });
      await expect(fullSync(mockDb)).resolves.toEqual({
        status: "not_connected", pushed: 0, pulled: 0, accountRestored: false, localDataReplaced: false,
      });
      expectNoReplacement();
      expect(requests).toEqual([]);
    }
  });
});

// ─── 4. Pull, merge, conflict, and restore payloads against SQLite ──────────

describe("sync pull, merge and restore payloads", () => {
  let sql: DatabaseSync;
  let db: AppDatabase;
  let transactions = 0;
  let studyLogCandidateQueries = 0;
  let studyLogCandidateRows = 0;
  let beforeHighlightDelete: (() => void) | null = null;
  const writes: string[] = [];

  const HIGHLIGHT_DEL = "2026-01-15T00:00:00.000Z";
  const HIGHLIGHT_ID = "highlight:2:255:ayah:ayah:yellow";

  const studyLogRow = (overrides: Record<string, SQLInputValue> = {}): Record<string, SQLInputValue> => ({
    card_id: "2:255", rating: 3, state: State.Review, due: OLD, stability: 5, difficulty: 4,
    elapsed_days: 1, scheduled_days: 1, reviewed_at: NEW, ...overrides,
  });
  const meaning = (overrides: Record<string, SQLInputValue> = {}): Record<string, SQLInputValue> => ({
    surah: 2, ayah: 256, word_pos: 1, word: "synthetic", meaning: "synthetic meaning", created_at: OLD, updated_at: NEW, ...overrides,
  });
  const highlightRow = (syncId: string, updatedAt: string | null, ayah = 255): Record<string, SQLInputValue> => ({
    sync_id: syncId, surah: 2, ayah, word_start: null, word_end: null, color: "yellow",
    created_at: OLD, updated_at: updatedAt, deleted_at: null,
  });
  const remoteHighlightDeletion = (overrides: Record<string, SQLInputValue> = {}) => ({
    ...highlightRow(HIGHLIGHT_ID, HIGHLIGHT_DEL), deleted_at: HIGHLIGHT_DEL, synced_at: NEW, ...overrides,
  });
  const weakSpotError = (session: number, overrides: Record<string, unknown> = {}) => ({
    id: `error-${session}`, card_id: "2:255", session_id: `session-${session}`, surah: 2, ayah: 255, word: 4,
    type: "wrong_word", severity: "jali", corrected: "none", sibling_ref: null, local_date: "2026-02-01",
    clean_count: 0, last_clean_date: null, resolved_at: null, created_at: OLD, updated_at: OLD, deleted_at: null, ...overrides,
  });
  const clozeCard = (overrides: Record<string, unknown> = {}) => ({
    ...makeStudyCardRow("cloze:2:255:4", { deck_id: "hifz-pages", reps: 7 }), ...overrides,
  });
  const liveClozeCards = () => sql.prepare("SELECT id FROM study_cards WHERE id LIKE 'cloze:%' AND deleted_at IS NULL ORDER BY id").all();
  const highlightRows = () => sql.prepare("SELECT * FROM highlights ORDER BY id").all();
  const restoreComplete = () => putSetting(sql, `sync_account_restore_${USER_A}_20260614_account_restore_v1`, "true");
  const setRemote = (table: string, mode: "restore" | "incremental", rows: unknown[]) => mockTableRows.set(`${table}:${mode}`, rows);
  const failPage = (table: string, mode: "restore" | "incremental", offset: number, err: Error) => mockQueryErrors.set(`${table}:${mode}:${offset}`, err);
  const putQueueRow = () =>
    insertRow(sql, "sync_queue", {
      table_name: "private_notes", operation: "UPDATE", row_id: "synthetic-note",
      data: JSON.stringify({ id: "synthetic-note", surah: 2, ayah_start: 255, ayah_end: 255, content: "synthetic queued personal note", created_at: OLD, updated_at: OLD, deleted_at: null }),
      status: "pending", created_at: OLD,
    });
  const snapshot = () => ({
    cards: sql.prepare("SELECT * FROM study_cards ORDER BY id").all(),
    highlights: sql.prepare("SELECT * FROM highlights ORDER BY id").all(),
    notes: sql.prepare("SELECT * FROM private_notes ORDER BY id").all(),
    meanings: sql.prepare("SELECT * FROM user_word_meanings ORDER BY surah,ayah,word_pos").all(),
    settings: sql.prepare("SELECT * FROM user_settings ORDER BY key").all(),
    logs: sql.prepare("SELECT * FROM study_log ORDER BY id").all(),
    bookmarks: sql.prepare("SELECT * FROM bookmarks ORDER BY surah,ayah").all(),
    journey: sql.prepare("SELECT * FROM reflection_journey_entries ORDER BY level_id").all(),
    achievements: sql.prepare("SELECT * FROM achievement_unlocks ORDER BY achievement_id").all(),
    qfQueue: sql.prepare("SELECT * FROM qf_sync_queue ORDER BY id").all(),
    queue: sql.prepare("SELECT * FROM sync_queue ORDER BY id").all(),
  });
  async function syncAccepting(database: AppDatabase): Promise<SyncResult> {
    const counted = transactions;
    let result = await fullSync(database);
    if (result.status === "sync_paused") result = await fullSync(database, { resume: true });
    if (result.status !== "needs_restore_consent") return result;
    transactions = counted;
    return acceptRestoreConsent(database, result.request.token);
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    mockConfigured = true;
    mockCustomRange = null;
    observeAuthSession(null);
    mockSession = makeSession(1);
    observeAuthSession(mockSession);
    mockPending.mockResolvedValue([]);
    mockBackfill.mockResolvedValue(0);
    mockTableRows.clear();
    mockRawResponses.clear();
    mockQueryErrors.clear();
    rangeHook = null;
    requests.length = 0;
    writes.length = 0;
    beforeHighlightDelete = null;
    transactions = 0;
    studyLogCandidateQueries = 0;
    studyLogCandidateRows = 0;
    sql = new DatabaseSync(":memory:");
    const adapter = {
      execAsync: async (source: string) => sql.exec(source),
      getFirstAsync: async (source: string, params: SQLInputValue[] = []) => sql.prepare(source).get(...params) ?? null,
      getAllAsync: async (source: string, params: SQLInputValue[] = []) => {
        const rows = sql.prepare(source).all(...params);
        if (source.replace(/\s+/g, " ").trim().toLowerCase().startsWith("select reviewed_at from study_log where card_id")) {
          studyLogCandidateQueries += 1;
          studyLogCandidateRows += rows.length;
        }
        return rows;
      },
      runAsync: async (source: string, params: SQLInputValue[] = []) => {
        writes.push(source);
        if (source.trimStart().toUpperCase().startsWith("DELETE FROM HIGHLIGHTS") && beforeHighlightDelete) {
          const hook = beforeHighlightDelete;
          beforeHighlightDelete = null;
          hook();
        }
        return sql.prepare(source).run(...params);
      },
      withTransactionAsync: async (work: (tx: TransactionDatabase) => Promise<void>) => {
        transactions += 1;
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
    putSetting(sql, `sync_initial_backfill_${USER_A}_20260525_sync_v1`, "true");
    putSetting(sql, `sync_user_settings_backfill_${USER_A}_20260528_user_settings_v1`, "true");
    putSetting(sql, `sync_habit_backfill_${USER_A}_20261113_habit_v1`, "true");
    putSetting(sql, "last_pull_at", OLD);
    insertRow(sql, "study_cards", makeStudyCardRow("2:255", { updated_at: OLD }));
    insertRow(sql, "private_notes", {
      id: "synthetic-note", surah: 2, ayah_start: 255, ayah_end: 255, content: "synthetic note", created_at: OLD, updated_at: OLD,
    });
    writes.length = 0;
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    sql.close();
    mockSession = null;
    observeAuthSession(null);
    jest.restoreAllMocks();
  });

  // ── Timestamp conflict order across 7 tables + fractional card conflicts ──

  const offsetDirs = [
    { label: "older remote text sorts later", local: "2026-06-01T00:00:00-04:00", remote: "2026-06-01T03:00:00Z", winner: "local" },
    { label: "newer remote text sorts earlier", local: "2026-06-01T04:00:00+03:00", remote: "2026-06-01T02:00:00Z", winner: "remote" },
  ] as const;

  const conflictTargets = [
    {
      label: "user_settings", table: "user_settings",
      seed: (t: string) => putSetting(sql, "daily_review_limit", "local", t),
      remote: (t: string) => ({ key: "daily_review_limit", value: "remote", updated_at: t, deleted_at: null }),
      read: () => sql.prepare("SELECT value FROM user_settings WHERE key='daily_review_limit'").get()?.value,
      localVal: () => "local", remoteVal: () => "remote",
    },
    {
      label: "user_word_meanings", table: "user_word_meanings",
      seed: (t: string) => insertRow(sql, "user_word_meanings", meaning({ meaning: "local", updated_at: t })),
      remote: (t: string) => meaning({ meaning: "remote", updated_at: t }),
      read: () => sql.prepare("SELECT meaning FROM user_word_meanings WHERE surah=2 AND ayah=256 AND word_pos=1").get()?.meaning,
      localVal: () => "local", remoteVal: () => "remote",
    },
    {
      label: "study_cards", table: "study_cards",
      seed: (t: string) => sql.prepare("UPDATE study_cards SET updated_at=? WHERE id='2:255'").run(t),
      remote: (t: string) => ({ ...makeStudyCardRow(), state: State.New, updated_at: t }),
      read: () => sql.prepare("SELECT state FROM study_cards WHERE id='2:255'").get()?.state,
      localVal: () => State.Review, remoteVal: () => State.New,
    },
    {
      label: "bookmarks", table: "bookmarks",
      seed: (t: string) => insertRow(sql, "bookmarks", { surah: 2, ayah: 255, created_at: OLD, updated_at: t }),
      remote: (t: string) => ({ surah: 2, ayah: 255, created_at: OLD, updated_at: t, deleted_at: null }),
      read: () => sql.prepare("SELECT updated_at FROM bookmarks WHERE surah=2 AND ayah=255").get()?.updated_at,
      localVal: (t: string) => t, remoteVal: (t: string) => t,
    },
    {
      label: "highlights", table: "highlights",
      seed: (t: string) => insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, t)),
      remote: (t: string) => highlightRow(HIGHLIGHT_ID, t),
      read: () => sql.prepare("SELECT updated_at FROM highlights WHERE sync_id=?").get(HIGHLIGHT_ID)?.updated_at,
      localVal: (t: string) => t, remoteVal: (t: string) => t,
    },
    {
      label: "private_notes", table: "private_notes",
      seed: (t: string) => sql.prepare("UPDATE private_notes SET content='local',updated_at=? WHERE id='synthetic-note'").run(t),
      remote: (t: string) => ({ id: "synthetic-note", surah: 2, ayah_start: 255, ayah_end: 255, content: "remote", created_at: OLD, updated_at: t, deleted_at: null }),
      read: () => sql.prepare("SELECT content FROM private_notes WHERE id='synthetic-note'").get()?.content,
      localVal: () => "local", remoteVal: () => "remote",
    },
    {
      label: "reflection_journey_entries", table: "reflection_journey_entries",
      seed: (t: string) => insertRow(sql, "reflection_journey_entries", { level_id: "synthetic-level", status: "draft", response_text: "local", created_at: OLD, updated_at: t }),
      remote: (t: string) => ({ level_id: "synthetic-level", status: "completed", response_text: "remote", created_at: OLD, updated_at: t }),
      read: () => sql.prepare("SELECT response_text FROM reflection_journey_entries WHERE level_id='synthetic-level'").get()?.response_text,
      localVal: () => "local", remoteVal: () => "remote",
    },
  ];

  it.each(conflictTargets)("uses instant order for $label across both offset directions", async (target) => {
    restoreComplete();
    for (const dir of offsetDirs) {
      mockTableRows.clear();
      putSetting(sql, "last_pull_at", OLD);
      sql.exec("DELETE FROM bookmarks; DELETE FROM highlights; DELETE FROM user_word_meanings; DELETE FROM reflection_journey_entries;");
      target.seed(dir.local);
      setRemote(target.table, "incremental", [target.remote(dir.remote)]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(target.read()).toBe(dir.winner === "local" ? target.localVal(dir.local) : target.remoteVal(dir.remote));
    }
  });

  it("compares card conflicts by exact sub-ms, trailing-zero, tied, and newer instants", async () => {
    restoreComplete();
    for (const { local, remote, winner } of [
      { label: "newer sub-ms", local: "2026-06-01T00:00:00.100Z", remote: "2026-06-01T00:00:00.1001+00:00", winner: "remote" },
      { label: "older sub-ms", local: "2026-06-01T00:00:00.1001+00:00", remote: "2026-06-01T00:00:00.100Z", winner: "local" },
      { label: "equal trailing zeros", local: "2026-06-01T02:00:00.1000+00:00", remote: "2026-06-01T02:00:00.1Z", winner: "local" },
      { label: "tied OLD", local: OLD, remote: OLD, winner: "local" },
      { label: "newer local NEW", local: NEW, remote: OLD, winner: "local" },
    ]) {
      putSetting(sql, "last_pull_at", OLD);
      sql.prepare("UPDATE study_cards SET state=?, updated_at=? WHERE id='2:255'").run(State.Review, local);
      setRemote("study_cards", "incremental", [{ ...makeStudyCardRow(), state: State.New, updated_at: remote }]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(sql.prepare("SELECT state,updated_at FROM study_cards WHERE id='2:255'").get()).toEqual(
        winner === "local" ? { state: State.Review, updated_at: local } : { state: State.New, updated_at: remote },
      );
    }
  });

  it("retains row and cursor on malformed local card time, then retries after repair", async () => {
    restoreComplete();
    sql.prepare("UPDATE study_cards SET updated_at='not-an-iso-timestamp' WHERE id='2:255'").run();
    setRemote("study_cards", "incremental", [{ ...makeStudyCardRow(), state: State.New, updated_at: "2026-06-01T00:00:00.1001Z" }]);
    const before = snapshot();
    expect(await syncAccepting(db)).toMatchObject({ status: "failed", pulled: 0 });
    expect(snapshot()).toEqual(before);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).toEqual({ value: OLD });

    sql.prepare("UPDATE study_cards SET updated_at='2026-06-01T00:00:00.100Z' WHERE id='2:255'").run();
    expect(await syncAccepting(db)).toMatchObject({ status: "synced", pulled: 1 });
    expect(sql.prepare("SELECT state,updated_at FROM study_cards WHERE id='2:255'").get()).toEqual({
      state: State.New, updated_at: "2026-06-01T00:00:00.1001Z",
    });
  });

  // ── study_log dedup, paging, malformed timestamps, trigger rollbacks ──

  it("deduplicates equivalent incremental and restore reviews, preserves historical duplicates, and keeps distinct instants", async () => {
    restoreComplete();
    insertRow(sql, "study_log", { id: 71, ...studyLogRow({ card_id: "review-eq", reviewed_at: "2026-06-01T04:00:00+02:00", rating: 3 }), sync_status: "pending" });
    const orig = sql.prepare("SELECT * FROM study_log WHERE id=71").get();
    setRemote("study_log", "incremental", [studyLogRow({ card_id: "review-eq", reviewed_at: "2026-06-01T02:00:00Z", rating: 1 })]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
    expect(sql.prepare("SELECT * FROM study_log WHERE card_id='review-eq'").all()).toEqual([orig]);
    expect((await getReviewStats(db)).totalReviews).toBe(1);
    putSetting(sql, "last_pull_at", OLD);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
    expect(sql.prepare("SELECT * FROM study_log WHERE card_id='review-eq'").all()).toEqual([orig]);

    // Historical duplicates preserved
    const h1 = { id: 81, ...studyLogRow({ card_id: "hist-dup", reviewed_at: "2026-06-01T04:00:00+02:00" }), sync_status: "pending" };
    const h2 = { id: 82, ...studyLogRow({ card_id: "hist-dup", reviewed_at: "2026-06-01T04:00:00+02:00", rating: 1 }), sync_status: "synced" };
    insertRow(sql, "study_log", h1);
    insertRow(sql, "study_log", h2);
    putSetting(sql, "last_pull_at", OLD);
    setRemote("study_log", "incremental", [studyLogRow({ card_id: "hist-dup", reviewed_at: "2026-06-01T02:00:00.000Z", rating: 2 })]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
    expect(sql.prepare("SELECT id,rating FROM study_log WHERE card_id='hist-dup' ORDER BY id").all()).toEqual([{ id: 81, rating: 3 }, { id: 82, rating: 1 }]);

    // Distinct cards and sub-ms instants
    sql.exec("DELETE FROM study_log");
    insertRow(sql, "study_log", { id: 91, ...studyLogRow({ card_id: "frac", reviewed_at: "2026-06-01T02:00:00.100Z", rating: 3 }), sync_status: "pending" });
    putSetting(sql, "last_pull_at", OLD);
    setRemote("study_log", "incremental", [
      studyLogRow({ card_id: "frac", reviewed_at: "2026-06-01T02:00:00.1001Z", rating: 1 }),
      studyLogRow({ card_id: "frac", reviewed_at: "2026-06-01T04:00:00.10010+02:00", rating: 2 }),
      studyLogRow({ card_id: "frac", reviewed_at: "2026-06-01T02:00:00.1002Z", rating: 4 }),
      studyLogRow({ card_id: "other-card", reviewed_at: "2026-06-01T02:00:00.1001Z", rating: 2 }),
    ]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 4 });
    expect(sql.prepare("SELECT id,card_id,rating,reviewed_at,sync_status FROM study_log ORDER BY id").all()).toEqual([
      { id: 91, card_id: "frac", rating: 3, reviewed_at: "2026-06-01T02:00:00.100Z", sync_status: "pending" },
      { id: 92, card_id: "frac", rating: 1, reviewed_at: "2026-06-01T02:00:00.1001Z", sync_status: "synced" },
      { id: 93, card_id: "frac", rating: 4, reviewed_at: "2026-06-01T02:00:00.1002Z", sync_status: "synced" },
      { id: 94, card_id: "other-card", rating: 2, reviewed_at: "2026-06-01T02:00:00.1001Z", sync_status: "synced" },
    ]);
  });

  it("deduplicates restore review across 500-row boundary with zero candidate queries", async () => {
    const first = studyLogRow({ id: "9000000000000000001", card_id: "restore-eq", reviewed_at: "2026-06-01T04:00:00+02:00", rating: 3 });
    const others = Array.from({ length: 499 }, (_, i) => studyLogRow({ card_id: `restore-${i}`, reviewed_at: "2026-06-01T12:00:00.123456789Z" }));
    const eq = studyLogRow({ id: "9000000000000000002", card_id: "restore-eq", reviewed_at: "2026-06-01T02:00:00.000Z", rating: 1 });
    setRemote("study_log", "restore", [first, ...others, eq]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 501, accountRestored: true });
    expect(requests.filter((r) => r.table === "study_log" && !r.incremental).map((r) => r.offset)).toEqual([0, 500]);
    expect({
      rows: sql.prepare("SELECT card_id,rating,reviewed_at,sync_status FROM study_log WHERE card_id='restore-eq'").all(),
      totalReviews: (await getReviewStats(db)).totalReviews,
      queries: studyLogCandidateQueries,
      loaded: studyLogCandidateRows,
    }).toEqual({
      rows: [{ card_id: "restore-eq", rating: 3, reviewed_at: first.reviewed_at, sync_status: "synced" }],
      totalReviews: 500,
      queries: 0,
      loaded: 0,
    });
  });

  it("fails closed on malformed same-card review timestamp, keeps literal lookup ahead of unrelated malformed history, and rolls back trigger failures", async () => {
    restoreComplete();
    // 1. Literal lookup short-circuits before scanning malformed row
    insertRow(sql, "study_log", { id: 111, ...studyLogRow({ card_id: "lit", reviewed_at: "malformed-local" }), sync_status: "pending" });
    insertRow(sql, "study_log", { id: 112, ...studyLogRow({ card_id: "lit", reviewed_at: "2026-06-01T02:00:00Z" }), sync_status: "synced" });
    setRemote("study_log", "incremental", [studyLogRow({ card_id: "lit", reviewed_at: "2026-06-01T02:00:00Z" })]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
    expect(studyLogCandidateRows).toBe(0);

    // 2. Malformed candidate fails closed and retries after repair
    putSetting(sql, "last_pull_at", OLD);
    setRemote("study_log", "incremental", [studyLogRow({ card_id: "lit", reviewed_at: "2026-06-01T03:00:00Z" })]);
    const beforeMalformed = snapshot();
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "failed", pulled: 0 });
    expect(snapshot()).toEqual(beforeMalformed);
    expect(studyLogCandidateRows).toBe(2);
    sql.prepare("UPDATE study_log SET reviewed_at='2026-06-01T01:00:00Z' WHERE id=111").run();
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });

    // 3. Incremental trigger rollback + retry
    putSetting(sql, "last_pull_at", OLD);
    setRemote("study_log", "incremental", [
      studyLogRow({ card_id: "inc-ok", reviewed_at: "2026-06-01T11:00:00Z" }),
      studyLogRow({ card_id: "inc-fail", reviewed_at: "2026-06-01T12:00:00Z" }),
    ]);
    sql.exec("CREATE TEMP TRIGGER fail_inc_rev BEFORE INSERT ON study_log WHEN NEW.card_id='inc-fail' BEGIN SELECT RAISE(ABORT,'RF157 inc fail'); END");
    const beforeTrigger = snapshot();
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "failed", pulled: 0 });
    expect(snapshot()).toEqual(beforeTrigger);
    sql.exec("DROP TRIGGER fail_inc_rev");
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 2 });
    expect(sql.prepare("SELECT card_id FROM study_log WHERE card_id LIKE 'inc-%' ORDER BY id").all()).toEqual([
      { card_id: "inc-ok" }, { card_id: "inc-fail" },
    ]);
  });

  it("preserves local history on empty restore and discards restore duplicate keys on rollback then retries", async () => {
    insertRow(sql, "study_log", { id: 121, ...studyLogRow({ card_id: "empty-restore" }), sync_status: "pending" });
    putQueueRow();
    const beforeLogs = sql.prepare("SELECT * FROM study_log ORDER BY id").all();
    const beforeQueue = snapshot().queue;
    await syncAccepting(db);
    expect(sql.prepare("SELECT * FROM study_log ORDER BY id").all()).toEqual(beforeLogs);
    expect(snapshot().queue).toEqual(beforeQueue);
    expect(transactions).toBe(0);

    // Restore trigger rollback
    sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
    setRemote("study_log", "restore", [
      studyLogRow({ card_id: "r-ok", reviewed_at: "2026-06-01T04:00:00+02:00", rating: 3 }),
      studyLogRow({ card_id: "r-fail", reviewed_at: "2026-06-01T12:00:00Z", rating: 2 }),
    ]);
    sql.exec("CREATE TEMP TRIGGER fail_r_rev BEFORE INSERT ON study_log WHEN NEW.card_id='r-fail' BEGIN SELECT RAISE(ABORT,'RF157 r fail'); END");
    const prepared = await fullSync(db);
    if (prepared.status !== "needs_restore_consent") throw new Error("Expected consent");
    const before = snapshot();
    transactions = 0;
    await expect(acceptRestoreConsent(db, prepared.request.token)).rejects.toThrow("RF157 r fail");
    expect(snapshot()).toEqual(before);
    expect(transactions).toBe(1);

    sql.exec("DROP TRIGGER fail_r_rev");
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 2, accountRestored: true });
    expect(sql.prepare("SELECT card_id,rating,reviewed_at,sync_status FROM study_log ORDER BY id").all()).toEqual([
      { card_id: "r-ok", rating: 3, reviewed_at: "2026-06-01T04:00:00+02:00", sync_status: "synced" },
      { card_id: "r-fail", rating: 2, reviewed_at: "2026-06-01T12:00:00Z", sync_status: "synced" },
    ]);
    await expect(getReviewStats(db)).resolves.toMatchObject({ totalReviews: 2 });
  });

  // ── Study card state validation, tombstones & schedule merge ──

  it.each(["restore", "incremental"] as const)(
    "rejects every invalid card state during %s before local writes",
    async (mode) => {
      if (mode === "incremental") restoreComplete();
      const before = snapshot();
      for (const state of [999, -1, 4, 1.5, "2", null, undefined, NaN, Infinity]) {
        mockTableRows.clear();
        writes.length = 0;
        transactions = 0;
        mockBackfill.mockClear();
        setRemote("study_cards", mode, [{ ...makeStudyCardRow(), state }]);
        if (mode === "restore") await expect(syncAccepting(db)).rejects.toThrow("Invalid synced study card state");
        else await syncAccepting(db);
        expect(snapshot()).toEqual(before);
        expect(transactions).toBe(0);
        expect(writes).toEqual([]);
        expect(mockBackfill).not.toHaveBeenCalled();
      }
    },
  );

  it("validates later restore card pages and incremental page prefixes before writing, and supports all 4 states and tombstones", async () => {
    setRemote("study_cards", "restore", [...Array.from({ length: 500 }, (_, i) => makeStudyCardRow(`s-${i}`)), { ...makeStudyCardRow(), state: 999 }]);
    const before = snapshot();
    await expect(syncAccepting(db)).rejects.toThrow("Invalid synced study card state");
    expect(requests.filter((r) => r.table === "study_cards").map((r) => r.offset)).toEqual([0, 500]);
    expect(snapshot()).toEqual(before);
    expect(transactions).toBe(0);

    restoreComplete();
    setRemote("study_cards", "incremental", [makeStudyCardRow("s-valid"), { ...makeStudyCardRow(), state: 999 }]);
    await syncAccepting(db);
    expect(transactions).toBe(0);
    expect(writes).toEqual([]);

    for (const state of [State.New, State.Learning, State.Review, State.Relearning]) {
      for (const mode of ["restore", "incremental"] as const) {
        sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
        if (mode === "incremental") restoreComplete();
        sql.prepare("UPDATE study_cards SET updated_at=? WHERE id='2:255'").run(OLD);
        putSetting(sql, "last_pull_at", OLD);
        mockTableRows.clear();
        setRemote("study_cards", mode, [{ ...makeStudyCardRow(), state }]);
        transactions = 0;
        await expect(syncAccepting(db)).resolves.toMatchObject({ pulled: 1, accountRestored: mode === "restore" });
        expect(sql.prepare("SELECT state, updated_at FROM study_cards WHERE id = '2:255'").get()).toEqual({ state, updated_at: NEW });
        expect(transactions).toBe(1);
      }
    }

    for (const mode of ["restore", "incremental"] as const) {
      sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
      if (mode === "incremental") restoreComplete();
      sql.prepare("DELETE FROM study_cards").run();
      insertRow(sql, "study_cards", makeStudyCardRow("2:255", { updated_at: OLD }));
      putSetting(sql, "last_pull_at", OLD);
      mockTableRows.clear();
      setRemote("study_cards", mode, [{ id: "2:255", updated_at: NEW, deleted_at: NEW }]);
      await syncAccepting(db);
      expect(sql.prepare("SELECT state, deck_id, deleted_at FROM study_cards WHERE id = '2:255'").get()).toEqual(
        mode === "restore" ? { state: State.New, deck_id: "deleted", deleted_at: NEW } : { state: State.Review, deck_id: "synthetic", deleted_at: NEW },
      );
    }
  });

  describe("card merge: schedule by review time, rest by row time", () => {
    const at = (time: string) => `2026-11-13T${time}:00.000Z`;
    const seen = makeStudyCardRow("2:255", { due: "2026-11-20T08:00:00.000Z", stability: 10, difficulty: 5, elapsed_days: 3, scheduled_days: 7, reps: 3, last_review: at("08:00"), updated_at: at("09:00") });
    const bAgain = { ...seen, due: at("09:13"), stability: 2, difficulty: 7, elapsed_days: 0, scheduled_days: 0, reps: 4, lapses: 1, state: State.Relearning, last_review: at("09:03"), updated_at: at("09:03") };
    const aSuspended = { ...seen, suspended_at: at("09:05"), updated_at: at("09:05") };
    const merged = { ...bAgain, suspended_at: at("09:05"), updated_at: at("09:05") };
    const stored = () => sql.prepare("SELECT id,deck_id,due,stability,difficulty,elapsed_days,scheduled_days,learning_steps,reps,lapses,state,last_review,suspended_at,buried_until,marked_at,created_at,updated_at,deleted_at FROM study_cards WHERE id='2:255'").get();
    const holdLocally = (row: Record<string, SQLInputValue>) => { sql.prepare("DELETE FROM study_cards WHERE id='2:255'").run(); insertRow(sql, "study_cards", row); };

    it.each([
      { local: aSuspended, remote: bAgain, label: "A takes B's later review" },
      { local: aSuspended, remote: merged, label: "A takes merged row" },
      { local: bAgain, remote: aSuspended, label: "B keeps review under A's suspension" },
      { local: bAgain, remote: merged, label: "B takes merged row" },
    ])("$label", async ({ local, remote }) => {
      restoreComplete();
      holdLocally(local);
      setRemote("study_cards", "incremental", [remote]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
      expect(stored()).toEqual(merged);
      expect(transactions).toBe(1);
      expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue").get()).toEqual({ count: 0 });
    });

    it("keeps LWW for equal review times, keeps stale deletion deleted with later review, and merges duplicate restore snapshot rows", async () => {
      restoreComplete();
      holdLocally(seen);
      setRemote("study_cards", "incremental", [{ ...seen, due: "2026-11-25T08:00:00.000Z", updated_at: at("09:05") }]);
      await syncAccepting(db);
      expect(stored()).toEqual({ ...seen, due: "2026-11-25T08:00:00.000Z", updated_at: at("09:05") });

      holdLocally({ ...seen, updated_at: at("09:05"), deleted_at: at("09:05") });
      putSetting(sql, "last_pull_at", OLD);
      setRemote("study_cards", "incremental", [bAgain]);
      await syncAccepting(db);
      expect(stored()).toEqual({ ...bAgain, updated_at: at("09:05"), deleted_at: at("09:05") });

      for (const snap of [[bAgain, aSuspended], [aSuspended, bAgain]]) {
        sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
        mockTableRows.clear();
        setRemote("study_cards", "restore", snap);
        transactions = 0;
        await expect(syncAccepting(db)).resolves.toMatchObject({ accountRestored: true });
        expect(stored()).toEqual(merged);
        expect(transactions).toBe(1);
      }
    });
  });

  // ── Word meaning recovery, W07 tombstones & cursor snapshot windows ──

  describe("word meaning recovery, tombstones and cursor windows", () => {
    it.each([0, 500])("rejects restore failure at offset %i before replacing local state", async (offset) => {
      const error = new Error("Synthetic meaning restore failure " + offset);
      setRemote("study_cards", "restore", [makeStudyCardRow("remote-card")]);
      if (offset === 500) {
        setRemote("user_word_meanings", "restore", Array.from({ length: 500 }, (_, i) => meaning({ surah: 2 + Math.floor(i / 100), ayah: 1 + (i % 100) })));
      }
      failPage("user_word_meanings", "restore", offset, error);
      insertRow(sql, "user_word_meanings", meaning({ meaning: "keep local", updated_at: OLD }));
      putQueueRow();
      const before = snapshot();
      writes.length = 0;
      await expect(syncAccepting(db)).rejects.toBe(error);
      expect(snapshot()).toEqual(before);
      expect(requests.filter((r) => r.table === "user_word_meanings").map((r) => r.offset)).toEqual(offset === 500 ? [0, 500] : [0]);
      expect(mockPending).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(transactions).toBe(0);
    });

    it("rejects missing meaning table (42P01) and retries recoverable snapshot failure", async () => {
      const missing = Object.assign(new Error("Missing table"), { code: "42P01" });
      failPage("user_word_meanings", "restore", 0, missing);
      await expect(syncAccepting(db)).rejects.toBe(missing);
      expect(sql.prepare("SELECT value FROM user_settings WHERE key LIKE 'sync_account_restore_%'").get()).toBeUndefined();

      insertRow(sql, "user_word_meanings", meaning({ meaning: "keep until complete", updated_at: OLD }));
      setRemote("study_cards", "restore", [makeStudyCardRow("remote-card")]);
      mockQueryErrors.clear();
      setRemote("user_word_meanings", "restore", [meaning({ meaning: "restored" })]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ pulled: 2, accountRestored: true, localDataReplaced: true });
      expect(sql.prepare("SELECT meaning FROM user_word_meanings").get()).toEqual({ meaning: "restored" });
    });

    it.each([0, 500])("keeps card work and retries incremental meaning failure at offset %i from old watermark", async (offset) => {
      restoreComplete();
      if (offset === 500) {
        setRemote("user_word_meanings", "incremental", Array.from({ length: 500 }, (_, i) => meaning({ surah: 2 + Math.floor(i / 100), ayah: 1 + (i % 100) })));
      }
      failPage("user_word_meanings", "incremental", offset, new Error("Synthetic inc meaning fail"));
      setRemote("study_cards", "incremental", [{ ...makeStudyCardRow(), updated_at: NEW, due: NEW }]);
      insertRow(sql, "user_word_meanings", meaning({ meaning: "keep local", updated_at: OLD }));
      const qBefore = snapshot().queue;

      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "partial", pulled: offset + 1, accountRestored: false });
      expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).toEqual({ value: OLD });
      expect(snapshot().queue).toEqual(qBefore);

      mockQueryErrors.clear();
      mockTableRows.clear();
      setRemote("user_word_meanings", "incremental", [meaning({ meaning: "after retry", ayah: 257 })]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
      expect(requests.filter((r) => r.table === "user_word_meanings" && r.incremental).map((r) => r.since)).toEqual(
        offset === 500 ? [OLD, OLD, OLD] : [OLD, OLD],
      );
      expect(sql.prepare("SELECT meaning FROM user_word_meanings WHERE ayah=257").get()).toEqual({ meaning: "after retry" });
      expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value).not.toBe(OLD);
    });

    it("advances watermark on empty meaning table and applies W07 meaning tombstones by timestamp", async () => {
      restoreComplete();
      await syncAccepting(db);
      expect(requests.some((r) => r.table === "user_word_meanings" && r.incremental && r.since === OLD)).toBe(true);
      expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value).not.toBe(OLD);

      const DELETED = "2026-02-15T00:00:00.000Z";
      const tombstone = meaning({ updated_at: DELETED, deleted_at: DELETED, synced_at: DELETED });
      putSetting(sql, "last_pull_at", OLD);
      insertRow(sql, "user_word_meanings", meaning({ updated_at: OLD }));
      setRemote("user_word_meanings", "incremental", [tombstone]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
      expect(sql.prepare("SELECT COUNT(*) AS count FROM user_word_meanings").get()).toEqual({ count: 0 });

      putSetting(sql, "last_pull_at", OLD);
      insertRow(sql, "user_word_meanings", meaning({ meaning: "edited later here", updated_at: "2026-03-01T00:00:00.000Z" }));
      await syncAccepting(db);
      expect(sql.prepare("SELECT meaning FROM user_word_meanings").all()).toEqual([{ meaning: "edited later here" }]);
    });

    it("recovers late writes across cursor snapshot windows for incremental and empty/nonempty restore", async () => {
      const T_PREV = "2026-03-01T00:00:00.000Z", T0 = "2026-03-02T00:00:00.000Z", T1 = "2026-03-02T00:00:01.000Z", T2 = "2026-03-02T00:00:02.000Z";
      jest.useFakeTimers();
      try {
        // Incremental window
        restoreComplete();
        putSetting(sql, "last_pull_at", T_PREV);
        jest.setSystemTime(new Date(T0));
        const incRows: unknown[] = [];
        setRemote("user_word_meanings", "incremental", incRows);
        let inserted = false;
        rangeHook = (table, inc) => {
          if (table === "study_cards" && inc && !inserted) {
            inserted = true;
            jest.setSystemTime(new Date(T1));
            incRows.push(meaning({ ayah: 258, meaning: "arrived during later table read", updated_at: T1, synced_at: T1 }));
          }
          if (table === "achievement_unlocks" && inc) jest.setSystemTime(new Date(T2));
        };
        await syncAccepting(db);
        const firstCursor = sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value;
        requests.length = 0;
        await syncAccepting(db);
        expect(sql.prepare("SELECT meaning FROM user_word_meanings WHERE ayah=258").get()).toEqual({ meaning: "arrived during later table read" });
        expect(firstCursor).toBe(T0);
        expect(requests.find((r) => r.table === "user_word_meanings" && r.incremental)?.since).toBe(T0);

        // Restore windows (empty & nonempty)
        for (const kind of ["empty", "nonempty"] as const) {
          sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
          sql.exec("DELETE FROM user_word_meanings");
          mockTableRows.clear();
          requests.length = 0;
          jest.setSystemTime(new Date(T0));
          const remoteMeaning = meaning({ ayah: 259, meaning: "snapshot", updated_at: T_PREV, synced_at: T_PREV });
          const inc: unknown[] = [];
          if (kind === "nonempty") {
            setRemote("study_cards", "restore", [makeStudyCardRow("remote-card")]);
            setRemote("user_word_meanings", "restore", [remoteMeaning]);
            inc.push(remoteMeaning);
          }
          setRemote("user_word_meanings", "incremental", inc);
          let changed = false;
          rangeHook = (table, isInc) => {
            if (table === "study_cards" && !isInc && !changed) {
              changed = true;
              jest.setSystemTime(new Date(T1));
              if (kind === "empty") inc.push(meaning({ ayah: 260, meaning: "late restore", updated_at: T1, synced_at: T1 }));
              else Object.assign(remoteMeaning, { meaning: "late updated", updated_at: T1, synced_at: T1 });
            }
            if (table === "achievement_unlocks" && !isInc) jest.setSystemTime(new Date(T2));
          };
          await syncAccepting(db);
          expect(sql.prepare("SELECT meaning FROM user_word_meanings WHERE ayah=?").get(kind === "empty" ? 260 : 259)).toEqual({
            meaning: kind === "empty" ? "late restore" : "late updated",
          });
          expect(requests.find((r) => r.table === "user_word_meanings" && r.incremental)?.since).toBe(T0);
          expect(sql.prepare("SELECT updated_at FROM user_settings WHERE key LIKE 'sync_account_restore_%'").get()).toEqual({ updated_at: T2 });
        }
      } finally {
        jest.useRealTimers();
      }
    });
  });

  // ── Highlight tombstones & RF-169 empty updated_at ──

  describe("highlight tombstones and RF-169 empty updated_at", () => {
    it("applies highlight tombstones per target for canonical/opaque/missing IDs and both orderings", async () => {
      restoreComplete();
      for (const identity of ["canonical", "opaque", "missing"] as const) {
        for (const newerFirst of [false, true]) {
          sql.exec("DELETE FROM highlights");
          putSetting(sql, "last_pull_at", OLD);
          const oldId = identity === "opaque" ? "opaque imported highlight" : HIGHLIGHT_ID;
          const newId = oldId + ":101";
          for (const row of newerFirst ? [highlightRow(newId, NEW), highlightRow(oldId, OLD)] : [highlightRow(oldId, OLD), highlightRow(newId, NEW)]) {
            insertRow(sql, "highlights", row);
          }
          const preserved = sql.prepare("SELECT * FROM highlights WHERE sync_id=?").get(newId);
          setRemote("highlights", "incremental", [remoteHighlightDeletion({ sync_id: identity === "missing" ? null : oldId })]);
          await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
          expect(highlightRows()).toEqual([preserved]);
          expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).not.toEqual({ value: OLD });
        }
      }
    });

    it.each([false, true])("deletes only instant-older highlight targets, reverse=%s", async (reverseOrder) => {
      restoreComplete();
      const targets = [
        highlightRow(HIGHLIGHT_ID, "2026-06-01T04:00:00+03:00"),
        highlightRow(HIGHLIGHT_ID + ":tie", "2026-06-01T04:00:00+02:00"),
        highlightRow(HIGHLIGHT_ID + ":newer", "2026-06-01T00:00:00-03:00"),
      ];
      for (const row of reverseOrder ? [...targets].reverse() : targets) insertRow(sql, "highlights", row);
      setRemote("highlights", "incremental", [remoteHighlightDeletion({ updated_at: "2026-06-01T02:00:00Z", deleted_at: "2026-06-01T02:00:00Z" })]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
      expect(highlightRows().map((r) => r.sync_id).sort()).toEqual([HIGHLIGHT_ID + ":newer", HIGHLIGHT_ID + ":tie"]);
    });

    it("protects highlights modified after target selection, equal/newer IDs, fallbacks, and handles empty/malformed timestamps", async () => {
      restoreComplete();
      // Interleaved identity change
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, "2026-06-01T01:00:00Z"));
      beforeHighlightDelete = () => sql.prepare("UPDATE highlights SET sync_id='edited-hl',ayah=256 WHERE sync_id=?").run(HIGHLIGHT_ID);
      setRemote("highlights", "incremental", [remoteHighlightDeletion({ updated_at: "2026-06-01T02:00:00Z", deleted_at: "2026-06-01T02:00:00Z" })]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
      expect(sql.prepare("SELECT sync_id,ayah FROM highlights").all()).toEqual([{ sync_id: "edited-hl", ayah: 256 }]);

      // Interleaved timestamp edit
      sql.exec("DELETE FROM highlights");
      putSetting(sql, "last_pull_at", OLD);
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, "2026-06-01T01:00:00Z"));
      const editedTs = "2026-06-01T00:00:00-03:00";
      beforeHighlightDelete = () => sql.prepare("UPDATE highlights SET updated_at=? WHERE sync_id=?").run(editedTs, HIGHLIGHT_ID);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
      expect(sql.prepare("SELECT sync_id,updated_at FROM highlights").all()).toEqual([{ sync_id: HIGHLIGHT_ID, updated_at: editedTs }]);

      // Equal / null / empty local timestamps
      for (const { updatedAt, retained } of [{ updatedAt: HIGHLIGHT_DEL, retained: true }, { updatedAt: null, retained: false }, { updatedAt: "", retained: false }]) {
        sql.exec("DELETE FROM highlights");
        putSetting(sql, "last_pull_at", OLD);
        insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, OLD));
        insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID + ":101", updatedAt));
        const sibling = highlightRows()[1];
        setRemote("highlights", "incremental", [remoteHighlightDeletion()]);
        await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1 });
        expect(highlightRows()).toEqual(retained ? [sibling] : []);
      }

      // Newer ID match protected over older coordinate match
      sql.exec("DELETE FROM highlights");
      putSetting(sql, "last_pull_at", OLD);
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, OLD));
      insertRow(sql, "highlights", highlightRow("opaque newer", NEW, 256));
      const prot = highlightRows()[1];
      setRemote("highlights", "incremental", [remoteHighlightDeletion({ sync_id: "opaque newer" })]);
      await syncAccepting(db);
      expect(highlightRows()).toEqual([prot]);

      // Fallbacks to created_at & synced_at
      for (const fb of [{ created_at: HIGHLIGHT_DEL, synced_at: NEW }, { created_at: null, synced_at: HIGHLIGHT_DEL }]) {
        sql.exec("DELETE FROM highlights");
        putSetting(sql, "last_pull_at", OLD);
        insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, OLD));
        insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID + ":101", NEW));
        const kept = highlightRows()[1];
        setRemote("highlights", "incremental", [remoteHighlightDeletion({ updated_at: null, ...fb })]);
        await syncAccepting(db);
        expect(highlightRows()).toEqual([kept]);
      }

      // Legacy unrestricted empty updated_at deletion + RF-169 live empty updated_at
      sql.exec("DELETE FROM highlights");
      putSetting(sql, "last_pull_at", OLD);
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, OLD));
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID + ":101", NEW));
      setRemote("highlights", "incremental", [remoteHighlightDeletion({ updated_at: "" })]);
      await syncAccepting(db);
      expect(highlightRows()).toEqual([]);

      putSetting(sql, "last_pull_at", OLD);
      const liveEmpty = { ...highlightRow(HIGHLIGHT_ID, ""), synced_at: NEW };
      setRemote("highlights", "incremental", [liveEmpty]);
      await syncAccepting(db);
      expect(highlightRows()).toMatchObject([{ sync_id: HIGHLIGHT_ID, updated_at: OLD, deleted_at: null }]);

      sql.prepare("UPDATE highlights SET updated_at=? WHERE sync_id=?").run(NEW, HIGHLIGHT_ID);
      putSetting(sql, "last_pull_at", OLD);
      await syncAccepting(db);
      expect(highlightRows()).toMatchObject([{ sync_id: HIGHLIGHT_ID, updated_at: NEW }]);
    });

    it.each(
      [
        { field: "updated_at", overrides: { updated_at: "9999-not-a-date", deleted_at: HIGHLIGHT_DEL } },
        { field: "deleted_at", overrides: { updated_at: HIGHLIGHT_DEL, deleted_at: "not-a-date" } },
      ].flatMap((e) => (["restore", "incremental"] as const).map((mode) => ({ ...e, mode }))),
    )("rejects malformed tombstone $field during $mode before local mutation", async ({ overrides, mode }) => {
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID, OLD));
      insertRow(sql, "highlights", highlightRow(HIGHLIGHT_ID + ":newer", NEW));
      putQueueRow();
      if (mode === "incremental") restoreComplete();
      setRemote("highlights", mode, [remoteHighlightDeletion(overrides)]);
      const before = snapshot();
      writes.length = 0;
      if (mode === "restore") {
        await expect(syncAccepting(db)).rejects.toThrow();
        expect(mockPending).not.toHaveBeenCalled();
        expect(transactions).toBe(0);
        expect(writes).toEqual([]);
      } else {
        await expect(syncAccepting(db)).resolves.toMatchObject({ status: "failed", pulled: 0 });
        expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).toEqual({ value: OLD });
        expect(mockPending).toHaveBeenCalled();
      }
      expect(snapshot()).toEqual(before);
    });
  });

  // ── Boundary validation across all 9 core tables ──

  const boundaryRows: Record<string, Record<string, unknown>> = {
    user_settings: { key: "daily_review_limit", value: "30", updated_at: NEW },
    user_word_meanings: meaning(),
    study_cards: makeStudyCardRow("boundary-card"),
    study_log: { card_id: "boundary-card", rating: 3, state: 2, due: NEW, stability: 1, difficulty: 2, elapsed_days: 1, scheduled_days: 1, reviewed_at: NEW },
    bookmarks: { surah: 2, ayah: 255, created_at: OLD, updated_at: NEW },
    highlights: highlightRow("boundary-highlight", NEW),
    private_notes: { id: "boundary-note", surah: 2, ayah_start: 255, ayah_end: 255, content: "synthetic boundary", created_at: OLD, updated_at: NEW, deleted_at: null },
    reflection_journey_entries: { level_id: "boundary-level", status: "draft", response_text: "", created_at: OLD, updated_at: NEW, completed_at: null },
    achievement_unlocks: { achievement_id: "boundary-badge", unlocked_at: NEW, public_payload: {} },
  };
  const boundaryKeys: Record<string, string[]> = {
    user_settings: ["key"], user_word_meanings: ["surah", "ayah", "word_pos"], study_cards: ["id"],
    study_log: ["card_id", "reviewed_at"], bookmarks: ["surah", "ayah"], highlights: ["sync_id"],
    private_notes: ["id"], reflection_journey_entries: ["level_id"], achievement_unlocks: ["achievement_id"],
  };

  it.each(Object.keys(boundaryRows))("rejects malformed row in %s before writes and applies valid row (restore and incremental)", async (table) => {
    for (const mode of ["restore", "incremental"] as const) {
      sql.prepare("DELETE FROM user_settings WHERE key LIKE 'sync_account_restore_%'").run();
      sql.exec("DELETE FROM sync_queue");
      putSetting(sql, "last_pull_at", OLD);
      mockTableRows.clear();
      transactions = 0;
      if (mode === "incremental") restoreComplete();
      putQueueRow();
      const row = boundaryRows[table];
      setRemote(table, mode, [row, { ...row, user_id: "foreign-owner" }]);
      const before = snapshot();
      writes.length = 0;
      if (mode === "restore") await expect(syncAccepting(db)).rejects.toThrow();
      else await expect(syncAccepting(db)).resolves.toMatchObject({ status: "failed", pulled: 0 });
      expect(snapshot()).toEqual(before);
      expect(transactions).toBe(0);
      expect(writes).toEqual([]);

      // Now apply valid row
      setRemote(table, mode, [row]);
      sql.exec("DELETE FROM sync_queue");
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced", pulled: 1, accountRestored: mode === "restore" });
      const selected = sql
        .prepare(`SELECT * FROM ${table} WHERE ${boundaryKeys[table].map((k) => `${k} = ?`).join(" AND ")}`)
        .get(...boundaryKeys[table].map((k) => row[k] as SQLInputValue));
      expect(selected).toMatchObject(table === "achievement_unlocks" ? { ...row, public_payload: "{}" } : row);
      const reconciled = table === "study_log" && mode === "incremental";
      expect(transactions).toBe(reconciled ? 2 : 1);
      if (reconciled) expect(sql.prepare("SELECT status FROM habit_days").all()).toEqual([{ status: "done" }]);
    }
  });

  it("rejects malformed later restore page across all 9 core tables before replacement", async () => {
    putQueueRow();
    const before = snapshot();
    for (const table of Object.keys(boundaryRows)) {
      mockTableRows.clear();
      requests.length = 0;
      writes.length = 0;
      transactions = 0;
      const row = boundaryRows[table];
      setRemote(table, "restore", [...Array.from({ length: 500 }, () => row), { ...row, synced_at: "not-a-date" }]);
      await expect(syncAccepting(db)).rejects.toThrow();
      expect(requests.filter((r) => r.table === table).map((r) => r.offset)).toEqual([0, 500]);
      expect(snapshot()).toEqual(before);
      expect(writes).toEqual([]);
      expect(transactions).toBe(0);
    }
  });

  it("rejects non-array responses before replacement and recovers malformed later incremental page", async () => {
    for (const data of [null, {}, { length: 0 }]) {
      mockRawResponses.clear();
      mockRawResponses.set("highlights:restore:0", data);
      const before = snapshot();
      transactions = 0;
      writes.length = 0;
      await expect(syncAccepting(db)).rejects.toThrow();
      expect(snapshot()).toEqual(before);
      expect(transactions).toBe(0);
    }

    mockRawResponses.clear();
    restoreComplete();
    putQueueRow();
    const valid = Array.from({ length: 501 }, (_, i) => ({ ...boundaryRows.private_notes, id: `boundary-note-${i}` }));
    setRemote("private_notes", "incremental", [...valid.slice(0, 500), { ...valid[500], updated_at: "invalid" }]);
    const qBefore = snapshot().queue;
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "partial", pulled: 500 });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM private_notes WHERE id LIKE 'boundary-note-%'").get()).toEqual({ count: 500 });
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()).toEqual({ value: OLD });
    expect(snapshot().queue).toEqual(qBefore);

    setRemote("private_notes", "incremental", valid);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "partial", pulled: 501 });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM private_notes WHERE id LIKE 'boundary-note-%'").get()).toEqual({ count: 501 });
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value).not.toBe(OLD);
  });

  // ── Wird tables, tiers, restore cleanup, multi-device wird & make-up credits ──

  it("reports a finished restore when the account has no remote data yet", async () => {
    await expect(syncAccepting(db)).resolves.toMatchObject({ pulled: 0, accountRestored: false, restoreCompleted: true });
    await expect(syncAccepting(db)).resolves.not.toHaveProperty("restoreCompleted");
  });

  it("pulls wird tables in full once then from shared cursor and keeps a pulled page card's cached tier", async () => {
    restoreComplete();
    putSetting(sql, "last_pull_at", OLD);
    const sinceByTable = () => Object.fromEntries(requests.filter((r) => r.incremental).map((r) => [r.table, r.since]));
    setRemote("study_cards", "incremental", [{ ...makeStudyCardRow("page:madani15:5"), tier: "manzil", tier_changed_at: NEW, updated_at: NEW }]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
    const first = sinceByTable();
    for (const t of ["habit_days", "review_sessions", "recitation_errors"]) expect(first[t]).toBe("1970-01-01T00:00:00Z");
    expect(first.study_log).toBe(OLD);
    expect(sql.prepare("SELECT tier, tier_changed_at FROM study_cards WHERE id = 'page:madani15:5'").get()).toEqual({ tier: "manzil", tier_changed_at: NEW });

    const cursor = sql.prepare("SELECT value FROM user_settings WHERE key='last_pull_at'").get()?.value;
    requests.length = 0;
    mockTableRows.clear();
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
    const second = sinceByTable();
    for (const t of ["habit_days", "review_sessions", "recitation_errors"]) expect(second[t]).toBe(cursor);
  });

  it("drops replaced-account device state on restore while keeping hifz_auto_delay_ms and legacy Halaqa rows", async () => {
    const pending = JSON.stringify({ batches: [{ id: "group-1", account_id: USER_B, first_received_at: NEW, count: 2, log_id: null }] });
    const acksKey = `device_halaqa_encouragements_acked:${USER_B}`;
    putSetting(sql, "device_hifz_today_plan", JSON.stringify({ date: "2026-11-13", ids: ["page:madani15:5"], newLines: 0 }));
    putSetting(sql, "device_wird_extras", "{}");
    putSetting(sql, "device_widget_study_step", JSON.stringify({ date: "2026-11-13", kind: "memorize" }));
    putSetting(sql, "hifz_auto_delay_ms", "900");
    putSetting(sql, "notif_group_pending", pending);
    putSetting(sql, acksKey, "{}");
    setRemote("user_settings", "restore", [boundaryRows.user_settings]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ accountRestored: true });
    const keys = sql.prepare("SELECT key FROM user_settings").all().map((r) => r.key);
    expect(keys).not.toContain("device_hifz_today_plan");
    expect(keys).not.toContain("device_wird_extras");
    expect(keys).not.toContain("device_widget_study_step");
    expect(keys).toContain("hifz_auto_delay_ms");
    expect(sql.prepare("SELECT value FROM user_settings WHERE key = 'notif_group_pending'").get()).toEqual({ value: pending });
    expect(sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(acksKey)).toEqual({ value: "{}" });
  });

  it("pulls habit_days before study_log, credits combined two-device minimum, and credits make-up reviews to missed day", async () => {
    restoreComplete();
    const now = new Date();
    const today = localDateOf(now);
    const yesterday = localDateOf(new Date(now.getTime() - 24 * 60 * 60_000));
    const earlier = new Date(now.getTime() - 60 * 60_000).toISOString();
    insertRow(sql, "study_log", {
      ...studyLogRow({ card_id: "half:madani15:5:a", due: earlier, stability: 1, difficulty: 1, elapsed_days: 0, reviewed_at: earlier }),
      local_date: today, grader: "self",
    });
    setRemote("study_log", "incremental", [
      { ...boundaryRows.study_log, card_id: "half:madani15:5:b", reviewed_at: new Date(now.getTime() - 30 * 60_000).toISOString(), local_date: today, grader: "self" },
    ]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
    const tables = requests.filter((r) => r.incremental).map((r) => r.table);
    expect(tables.indexOf("habit_days")).toBeLessThan(tables.indexOf("study_log"));
    expect(sql.prepare("SELECT status FROM habit_days WHERE local_date = ?").get(today)).toEqual({ status: "done" });

    // Make-up review credits yesterday only
    sql.exec("DELETE FROM habit_days; DELETE FROM study_log");
    putSetting(sql, "last_pull_at", OLD);
    setRemote("study_log", "incremental", [
      { ...boundaryRows.study_log, card_id: "page:madani15:5", reviewed_at: earlier, local_date: today, grader: "self", makeup_for: yesterday },
    ]);
    await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
    expect(sql.prepare("SELECT makeup_for FROM study_log WHERE card_id = 'page:madani15:5'").get()).toEqual({ makeup_for: yesterday });
    expect(sql.prepare("SELECT status FROM habit_days WHERE local_date = ?").get(yesterday)).toEqual({ status: "made_up" });
    expect(sql.prepare("SELECT status FROM habit_days WHERE local_date = ?").get(today)).toBeUndefined();
  });

  // ── Weak-spot cloze cards during restore & incremental sync ──

  describe("weak-spot cloze cards", () => {
    const later = (minutes: number) => new Date(Date.parse(NEW) + minutes * 60_000).toISOString();

    it.each([
      { label: "3 sessions creates cloze", cards: [], errors: [weakSpotError(1), weakSpotError(2), weakSpotError(3)], expected: [{ id: "cloze:2:255:4" }] },
      { label: "<3 live sessions creates none", cards: [], errors: [weakSpotError(1), weakSpotError(2), weakSpotError(3, { deleted_at: NEW })], expected: [] },
      { label: "dismissed weak spot removes restored cloze", cards: [clozeCard()], errors: [weakSpotError(1), weakSpotError(2), weakSpotError(3, { deleted_at: NEW })], expected: [] },
      { label: "2 errors without dismissal keeps restored cloze", cards: [clozeCard()], errors: [weakSpotError(1), weakSpotError(2)], expected: [{ id: "cloze:2:255:4" }] },
    ])("restore: $label", async ({ cards, errors, expected }) => {
      if (cards.length) setRemote("study_cards", "restore", cards);
      setRemote("recitation_errors", "restore", errors);
      await expect(syncAccepting(db)).resolves.toMatchObject({ accountRestored: true });
      expect(liveClozeCards()).toEqual(expected);
    });

    it("removes cloze on incremental dismissal below 3 sessions, but keeps trained cloze when never held as weak here", async () => {
      restoreComplete();
      setRemote("recitation_errors", "incremental", [weakSpotError(1), weakSpotError(2), weakSpotError(3)]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(liveClozeCards()).toEqual([{ id: "cloze:2:255:4" }]);

      setRemote("recitation_errors", "incremental", [{ ...weakSpotError(3, { updated_at: NEW, deleted_at: NEW }), synced_at: "2099-01-01T00:00:00.000Z" }]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(liveClozeCards()).toEqual([]);

      // Trained cloze kept with <3 local errors, even after dismissal of error-2
      sql.exec("DELETE FROM recitation_errors; DELETE FROM study_cards WHERE id = 'cloze:2:255:4'");
      putSetting(sql, "last_pull_at", OLD);
      setRemote("study_cards", "incremental", [clozeCard()]);
      setRemote("recitation_errors", "incremental", [weakSpotError(1), weakSpotError(2)]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(liveClozeCards()).toEqual([{ id: "cloze:2:255:4" }]);
      expect(sql.prepare("SELECT reps FROM study_cards WHERE id = 'cloze:2:255:4'").get()).toEqual({ reps: 7 });

      setRemote("study_cards", "incremental", []);
      setRemote("recitation_errors", "incremental", [{ ...weakSpotError(2, { updated_at: later(5), deleted_at: later(5) }), synced_at: "2099-01-01T00:00:00.000Z" }]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(liveClozeCards()).toEqual([{ id: "cloze:2:255:4" }]);
    });

    it("revives a cloze card deleted by another device while still weak here, keeping newer training and stamping after deletion", async () => {
      restoreComplete();
      setRemote("recitation_errors", "incremental", [weakSpotError(1), weakSpotError(2), weakSpotError(3)]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });

      const deletedAt = new Date(Date.now() + 60_000).toISOString();
      setRemote("recitation_errors", "incremental", []);
      setRemote("study_cards", "incremental", [{ ...clozeCard({ updated_at: deletedAt, deleted_at: deletedAt }), synced_at: "2099-01-01T00:00:00.000Z" }]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      const restored = sql.prepare("SELECT reps, state, stability, updated_at FROM study_cards WHERE id = 'cloze:2:255:4'").get() as {
        reps: number; state: number; stability: number; updated_at: string;
      };
      expect(restored).toMatchObject({ reps: 7, state: State.Review, stability: 5 });
      expect(Date.parse(restored.updated_at)).toBeGreaterThan(Date.parse(deletedAt));

      // Keeps this device's newer 9-rep training when a stale-review deletion arrives
      const lastReview = new Date(Date.now() - 60 * 60_000).toISOString();
      sql.prepare("UPDATE study_cards SET reps = 9, last_review = ?, updated_at = ? WHERE id = 'cloze:2:255:4'").run(lastReview, lastReview);
      const laterDelete = new Date(Date.now() + 120_000).toISOString();
      setRemote("study_cards", "incremental", [
        { ...clozeCard({ reps: 7, last_review: OLD, updated_at: laterDelete, deleted_at: laterDelete }), synced_at: "2099-01-02T00:00:00.000Z" },
      ]);
      await expect(syncAccepting(db)).resolves.toMatchObject({ status: "synced" });
      expect(liveClozeCards()).toEqual([{ id: "cloze:2:255:4" }]);
      expect(sql.prepare("SELECT reps, last_review FROM study_cards WHERE id = 'cloze:2:255:4'").get()).toEqual({ reps: 9, last_review: lastReview });
    });
  });
});
