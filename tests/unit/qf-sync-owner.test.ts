import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createClient, type Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { createSchema } from "@/lib/database/schema";
import type { AppDatabase, TransactionDatabase } from "@/lib/database/types";
import { captureQfRequestOwner } from "@/lib/quran-foundation/request-owner";
import { invokeQfUser } from "@/lib/quran-foundation/user";
import {
  enqueueQfSync,
  fullQfUserSync,
  getPendingQfSyncCount,
  runInitialQfUserSync,
  type QfSyncResult,
} from "@/lib/quran-foundation/user-sync";
import type { QfUserAction } from "@/lib/quran-foundation/user-types";
import { deferred } from "../jest/async";
import { openOutboxDatabase } from "../jest/outbox-sqlite";

const USER_A = "00000000-0000-4000-8000-000000000001";
const USER_B = "00000000-0000-4000-8000-000000000002";
const SESSION_A = "10000000-0000-4000-8000-000000000001";
const SESSION_A2 = "10000000-0000-4000-8000-000000000002";
const SESSION_B = "10000000-0000-4000-8000-000000000003";
const OLD = "2000-01-01T00:00:00.000Z";

type Entity = "bookmarks" | "notes";
type Mode = "full" | "initial";

let mockCurrentSession: Session | null = null;
let sdkToken = "";
let accessTokenCall = 0;
let delayedAccessCall: number | null = null;
let delayedAccess: ReturnType<typeof deferred<string>> | null = null;
let delayedAccessEntered: ReturnType<typeof deferred<void>> | null = null;
let mockConfigured = true;
let remoteCreated = false;
let mockAfterCountOwnerRead: (() => void) | null = null;
let retireAfterCountRead: (() => void) | null = null;
let mockPageHandler: ((entity: Entity, page: number) => unknown) | null = null;
const pageCounts = { bookmarks: 0, notes: 0 };
const authSession = jest.fn<Promise<{ data: { session: Session | null }; error: unknown }>, []>();
const requests: { action: string; body: QfUserAction; authorization: string | null }[] = [];
const responses: Record<string, unknown> = {};
const requestSignals = new Map<string, ReturnType<typeof deferred<void>>>();

const REMOTE_NOTE = {
  id: "remote-note",
  body: "synthetic local note",
  ranges: ["2:255-2:255"],
  createdAt: OLD,
  updatedAt: OLD,
};
const validNoteAck = { ok: true, note: { id: "remote-keeper", body: "x", ranges: [], createdAt: OLD, updatedAt: OLD } };
const validBookmarkAck = {
  ok: true,
  bookmark: {
    id: "remote-bookmark",
    surah: 2,
    ayah: 256,
    type: "ayah",
    createdAt: OLD,
    isInDefaultCollection: false,
    collectionsCount: 0,
  },
};

function defaultResponse(action: string): unknown {
  if (action === "status") return { ok: true, status: "connected" };
  if (action === "list-bookmarks") return { ok: true, bookmarks: [] };
  if (action === "list-notes") return { ok: true, notes: remoteCreated ? [REMOTE_NOTE] : [] };
  if (action === "create-note" || action === "update-note") return { ok: true, note: REMOTE_NOTE };
  throw new Error("Unexpected synthetic action: " + action);
}

const fetchImpl = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}")) as QfUserAction;
  if (!body || typeof body !== "object" || typeof body.action !== "string")
    throw new Error("Invalid synthetic request");
  const action = body.action;
  requests.push({ action, body, authorization: new Headers(init?.headers).get("authorization") });
  requestSignals.get(action)?.resolve();
  let raw: unknown;
  if (mockPageHandler && (action === "list-bookmarks" || action === "list-notes")) {
    const entity: Entity = action === "list-bookmarks" ? "bookmarks" : "notes";
    pageCounts[entity] += 1;
    raw = mockPageHandler(entity, pageCounts[entity]);
  } else {
    raw = responses[action] ?? defaultResponse(action);
  }
  const data = await raw;
  if (data instanceof Response) return data;
  if (action === "create-note" && data && typeof data === "object" && "ok" in data && data.ok === true)
    remoteCreated = true;
  return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
});

const mockClient = createClient("https://synthetic.invalid", "synthetic-anon-key", {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  accessToken: async () => {
    accessTokenCall += 1;
    if (delayedAccess && accessTokenCall === delayedAccessCall) {
      delayedAccessEntered?.resolve();
      return delayedAccess.promise;
    }
    return sdkToken;
  },
  global: { fetch: fetchImpl as typeof fetch },
});

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: {
    getState: () => {
      const state = { user: mockCurrentSession?.user ?? null, session: mockCurrentSession };
      const afterRead = mockAfterCountOwnerRead;
      mockAfterCountOwnerRead = null;
      afterRead?.();
      return state;
    },
  },
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockConfigured,
  get supabase() {
    return mockClient;
  },
}));

function token(userId: string, sessionId: string, revision = 0): string {
  return "e30." + Buffer.from(JSON.stringify({ sub: userId, session_id: sessionId, iat: revision })).toString("base64url") + ".c2ln";
}
function session(userId = USER_A, sessionId = SESSION_A, revision = 0): Session {
  return {
    access_token: token(userId, sessionId, revision),
    refresh_token: "synthetic-refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 4_000_000_000,
    user: { id: userId, aud: "authenticated", created_at: OLD, app_metadata: {}, user_metadata: {} },
  };
}
function switchSession(next: Session | null) {
  mockCurrentSession = next;
  observeAuthSession(next);
  if (next) sdkToken = next.access_token;
}

type Outcome = { kind: "resolved"; value: QfSyncResult } | { kind: "rejected"; error: unknown };
const start = (mode: Mode = "full"): Promise<Outcome> =>
  (mode === "full" ? fullQfUserSync(db) : runInitialQfUserSync(db)).then(
    (value) => ({ kind: "resolved", value }),
    (error: unknown) => ({ kind: "rejected", error }),
  );
const reached = (signal: Promise<void>, run: Promise<Outcome>) =>
  Promise.race([
    signal,
    run.then(() => {
      throw new Error("Sync completed before its expected fixture boundary");
    }),
  ]);
function failure(outcome: Outcome): unknown {
  if (outcome.kind !== "rejected") throw new Error("Obsolete sync unexpectedly completed");
  return outcome.error;
}
function watch(action: string) {
  const signal = deferred<void>();
  requestSignals.set(action, signal);
  return signal.promise;
}
const hold = () => ({ entered: deferred<void>(), release: deferred<void>() });

let sql: DatabaseSync;
let db: AppDatabase;
let transactionWait: ReturnType<typeof hold> | null = null;
let transactionOpenedWait: ReturnType<typeof hold> | null = null;
let readWait: { gate: ReturnType<typeof hold>; query: string } | null = null;
let enqueueWait: ReturnType<typeof hold> | null = null;
let transactionCount = 0;

async function afterRead(source: string) {
  if (retireAfterCountRead && source.includes("SELECT COUNT(*) as count FROM qf_sync_queue")) {
    const retire = retireAfterCountRead;
    retireAfterCountRead = null;
    mockAfterCountOwnerRead = () => queueMicrotask(retire);
  }
  if (readWait && source.includes(readWait.query)) {
    readWait.gate.entered.resolve();
    await readWait.gate.release.promise;
  }
}

const queueState = () => sql.prepare("SELECT status,attempt_count,last_error FROM qf_sync_queue ORDER BY id").all();
const snapshot = () => ({
  notes: sql.prepare("SELECT * FROM private_notes ORDER BY id").all(),
  bookmarks: sql.prepare("SELECT * FROM bookmarks ORDER BY surah,ayah").all(),
  settings: sql.prepare("SELECT * FROM user_settings ORDER BY key").all(),
  queue: sql.prepare("SELECT * FROM qf_sync_queue ORDER BY id").all(),
  supabaseQueue: sql.prepare("SELECT * FROM sync_queue ORDER BY id").all(),
});
const noPush = () => sql.exec("DELETE FROM qf_sync_queue");
const linkOldNote = () => {
  noPush();
  sql.exec("UPDATE private_notes SET qf_note_id='remote-keeper'");
};
const emptyRemoteLists = () => {
  responses["list-bookmarks"] = { ok: true, bookmarks: [] };
  responses["list-notes"] = { ok: true, notes: [] };
};
function seedActiveBookmark(surah = 2, ayah = 256, qfBookmarkId: string | null = null) {
  noPush();
  sql
    .prepare(
      "INSERT INTO bookmarks (surah,ayah,created_at,updated_at,deleted_at,qf_bookmark_id,qf_synced_at,qf_sync_error,qf_is_in_default_collection,qf_collections_count) VALUES (?,?,?,?,NULL,?,?,NULL,0,0)",
    )
    .run(surah, ayah, OLD, OLD, qfBookmarkId, qfBookmarkId ? OLD : null);
}
async function seedDeleteNote() {
  noPush();
  sql.prepare("UPDATE private_notes SET deleted_at=?,qf_note_id='remote-keeper' WHERE id='local-note'").run(OLD);
  await enqueueQfSync(db, "private_note", "DELETE", "local-note", { qfNoteId: "remote-keeper" });
}
async function seedDeleteBookmark() {
  noPush();
  seedActiveBookmark(2, 256, "remote-bookmark");
  sql.prepare("UPDATE bookmarks SET deleted_at=? WHERE surah=2 AND ayah=256").run(OLD);
  await enqueueQfSync(db, "bookmark", "DELETE", "2:256", { qfBookmarkId: "remote-bookmark" });
}

beforeEach(async () => {
  jest.clearAllMocks();
  requests.length = 0;
  requestSignals.clear();
  Object.keys(responses).forEach((k) => delete responses[k]);
  mockPageHandler = null;
  pageCounts.bookmarks = 0;
  pageCounts.notes = 0;
  mockConfigured = true;
  remoteCreated = false;
  mockAfterCountOwnerRead = null;
  retireAfterCountRead = null;
  observeAuthSession(null);
  switchSession(session());
  accessTokenCall = 0;
  delayedAccessCall = null;
  delayedAccess = null;
  delayedAccessEntered = null;
  readWait = null;
  transactionWait = null;
  transactionOpenedWait = null;
  enqueueWait = null;
  transactionCount = 0;
  authSession.mockReset().mockImplementation(async () => ({ data: { session: mockCurrentSession }, error: null }));
  Object.defineProperty(mockClient, "auth", { configurable: true, value: { getSession: authSession } });
  sql = new DatabaseSync(":memory:");
  const adapter = {
    execAsync: async (source: string) => void sql.exec(source),
    getFirstAsync: async (source: string, params: SQLInputValue[] = []) => {
      const value = sql.prepare(source).get(...params) ?? null;
      await afterRead(source);
      return value;
    },
    getAllAsync: async (source: string, params: SQLInputValue[] = []) => {
      const value = sql.prepare(source).all(...params);
      await afterRead(source);
      return value;
    },
    runAsync: async (source: string, params: SQLInputValue[] = []) => {
      const value = sql.prepare(source).run(...params);
      if (enqueueWait && source.includes("INSERT INTO sync_queue")) {
        enqueueWait.entered.resolve();
        await enqueueWait.release.promise;
      }
      return value;
    },
    withTransactionAsync: async (work: (tx: TransactionDatabase) => Promise<void>) => {
      transactionCount += 1;
      if (transactionWait) {
        transactionWait.entered.resolve();
        await transactionWait.release.promise;
      }
      sql.exec("BEGIN");
      try {
        if (transactionOpenedWait) {
          transactionOpenedWait.entered.resolve();
          await transactionOpenedWait.release.promise;
        }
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
  sql.prepare("INSERT INTO user_settings (key,value) VALUES ('qf_initial_local_enqueue_done','true')").run();
  sql
    .prepare(
      "INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('local-note',2,255,255,'synthetic local note',?,?)",
    )
    .run(OLD, OLD);
  await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
});
afterEach(() => {
  jest.useRealTimers();
  sql.close();
  switchSession(null);
  jest.restoreAllMocks();
});

describe("QF sync ownership, acknowledgements, queue accounting, and crash recovery", () => {
  it("pins delayed create-note transport to A and stops attaching/listing after A-to-B", async () => {
    delayedAccess = deferred<string>();
    delayedAccessEntered = deferred<void>();
    delayedAccessCall = 2;
    const before = snapshot(),
      run = start();
    try {
      await reached(delayedAccessEntered.promise, run);
      switchSession(session(USER_B, SESSION_B));
      delayedAccess.resolve(token(USER_B, SESSION_B));
      expect(failure(await run)).toBeInstanceOf(Error);
      expect(requests.find((r) => r.action === "create-note")?.authorization).toBe("Bearer " + token(USER_A, SESSION_A));
      expect(snapshot()).toEqual(before);
      expect(requests.some((r) => r.action.startsWith("list-"))).toBe(false);
    } finally {
      delayedAccess.resolve(sdkToken);
      await run;
    }
  });

  it.each(["account switch", "sign out", "same user new session", "closed ABA"] as const)(
    "abandons an outstanding status response after %s",
    async (transition) => {
      const entered = watch("status"),
        gate = deferred<unknown>(),
        original = mockCurrentSession,
        before = snapshot();
      responses.status = gate.promise;
      const run = start();
      try {
        await reached(entered, run);
        if (transition === "sign out") switchSession(null);
        else if (transition === "same user new session") switchSession(session(USER_A, SESSION_A2));
        else {
          switchSession(session(USER_B, SESSION_B));
          if (transition === "closed ABA") switchSession(original);
        }
        gate.resolve({ ok: true, status: "connected" });
        expect(failure(await run)).toBeInstanceOf(Error);
        expect(requests.map((r) => r.action)).toEqual(["status"]);
        expect(snapshot()).toEqual(before);
      } finally {
        gate.resolve({ ok: true, status: "connected" });
        await run;
      }
    },
  );

  async function expectInvalidAck(action: string, response: unknown, prepare: () => Promise<void>, rowQuery: string) {
    emptyRemoteLists();
    await prepare();
    const before = sql.prepare(rowQuery).get();
    responses[action] = response;
    expect(await fullQfUserSync(db)).toMatchObject({ status: "failed", pushed: 0 });
    expect(queueState()).toEqual([
      { status: "failed", attempt_count: 1, last_error: expect.stringContaining("Incomplete Quran Foundation") },
    ]);
    await expect(getPendingQfSyncCount(db)).resolves.toBe(1);
    expect(sql.prepare(rowQuery).get()).toEqual(before);
    expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue").get()).toEqual({ count: 0 });
  }

  it.each([
    ["create-note missing note", "create-note", { ok: true }],
    ["create-note unrelated ok:true", "create-note", { ok: true, status: "connected" }],
    ["create-note blank id", "create-note", { ok: true, note: { ...validNoteAck.note, id: " " } }],
    ["create-note blank body", "create-note", { ok: true, note: { ...validNoteAck.note, body: "\n " } }],
    ["create-note malformed ranges", "create-note", { ok: true, note: { ...validNoteAck.note, ranges: "2:255" } }],
    ["create-note malformed timestamp", "create-note", { ok: true, note: { ...validNoteAck.note, updatedAt: 12 } }],
    ["update-note wrong id", "update-note", { ...validNoteAck, note: { ...validNoteAck.note, id: "some-other-note" } }],
  ] as const)("keeps %s retryable", async (_label, action, response) => {
    await expectInvalidAck(
      action,
      response,
      async () => {
        if (action === "update-note") {
          linkOldNote();
          await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
        }
      },
      "SELECT * FROM private_notes WHERE id='local-note'",
    );
  });

  it.each([
    ["wrong variant", { ok: true, status: "connected" }],
    ["blank id", { ...validBookmarkAck, bookmark: { ...validBookmarkAck.bookmark, id: " " } }],
    ["wrong coords", { ...validBookmarkAck, bookmark: { ...validBookmarkAck.bookmark, ayah: 257 } }],
    ["wrong type", { ...validBookmarkAck, bookmark: { ...validBookmarkAck.bookmark, type: "page" } }],
    ["nonboolean flag", { ...validBookmarkAck, bookmark: { ...validBookmarkAck.bookmark, isInDefaultCollection: 0 } }],
    ["invalid count", { ...validBookmarkAck, bookmark: { ...validBookmarkAck.bookmark, collectionsCount: 1.5 } }],
    ["blank createdAt", { ...validBookmarkAck, bookmark: { ...validBookmarkAck.bookmark, createdAt: " " } }],
  ])("keeps bookmark upsert retryable for %s", async (_label, response) => {
    await expectInvalidAck(
      "upsert-bookmark",
      response,
      async () => {
        seedActiveBookmark();
        await enqueueQfSync(db, "bookmark", "UPSERT", "2:256", { surah: 2, ayah: 256 });
      },
      "SELECT * FROM bookmarks WHERE surah=2 AND ayah=256",
    );
  });

  it.each([
    ["delete-note", seedDeleteNote, "SELECT * FROM private_notes WHERE id='local-note'"],
    ["delete-bookmark", seedDeleteBookmark, "SELECT * FROM bookmarks WHERE surah=2 AND ayah=256"],
  ] as const)("keeps %s retryable unless confirmed", async (action, setupFn, query) => {
    await expectInvalidAck(action, { ok: true, status: "connected" }, setupFn, query);
  });

  it("accepts valid note/bookmark/delete acknowledgements, protects default-collection bookmarks, and completes full & initial syncs", async () => {
    emptyRemoteLists();
    linkOldNote();
    await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
    responses["update-note"] = validNoteAck;
    responses["list-notes"] = { ok: true, notes: [{ ...validNoteAck.note, ranges: ["2:255-2:255"] }] };
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ pushed: 1 });
    expect(queueState()).toEqual([{ status: "synced", attempt_count: 0, last_error: null }]);
    expect(sql.prepare("SELECT qf_note_id,qf_ranges_json,qf_synced_at FROM private_notes WHERE id='local-note'").get()).toEqual({
      qf_note_id: "remote-keeper",
      qf_ranges_json: '["2:255-2:255"]',
      qf_synced_at: expect.any(String),
    });

    seedActiveBookmark();
    await enqueueQfSync(db, "bookmark", "UPSERT", "2:256", { surah: 2, ayah: 256 });
    responses["upsert-bookmark"] = validBookmarkAck;
    responses["list-bookmarks"] = { ok: true, bookmarks: [validBookmarkAck.bookmark] };
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ pushed: 1 });
    expect(sql.prepare("SELECT qf_bookmark_id,qf_synced_at FROM bookmarks WHERE surah=2 AND ayah=256").get()).toEqual({
      qf_bookmark_id: "remote-bookmark",
      qf_synced_at: expect.any(String),
    });

    emptyRemoteLists();
    await seedDeleteNote();
    responses["delete-note"] = { ok: true, deleted: true };
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ pushed: 1 });
    expect(sql.prepare("SELECT qf_note_id,qf_synced_at FROM private_notes WHERE id='local-note'").get()).toEqual({
      qf_note_id: "remote-keeper",
      qf_synced_at: expect.any(String),
    });

    sql.exec("DELETE FROM bookmarks");
    await seedDeleteBookmark();
    responses["delete-bookmark"] = { ok: true, deleted: true };
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ pushed: 1 });
    expect(sql.prepare("SELECT qf_bookmark_id FROM bookmarks WHERE surah=2 AND ayah=256").get()).toEqual({ qf_bookmark_id: null });

    sql.exec("DELETE FROM bookmarks");
    requests.length = 0;
    seedActiveBookmark(2, 256, "remote-bookmark");
    sql.prepare("UPDATE bookmarks SET deleted_at=?,qf_is_in_default_collection=1 WHERE surah=2 AND ayah=256").run(OLD);
    await enqueueQfSync(db, "bookmark", "DELETE", "2:256", { qfBookmarkId: "remote-bookmark" });
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ pushed: 1 });
    expect(requests.some(({ action }) => action === "delete-bookmark")).toBe(false);
    expect(sql.prepare("SELECT qf_bookmark_id,deleted_at FROM bookmarks WHERE surah=2 AND ayah=256").get()).toEqual({
      qf_bookmark_id: "remote-bookmark",
      deleted_at: OLD,
    });
  });

  it("preserves full sync, initial pull-enqueue-push-pull, connection/list errors, and legacy/offline behavior", async () => {
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(requests.map((r) => r.action)).toEqual(["status", "create-note", "list-bookmarks", "list-notes"]);
    expect(requests.every((r) => r.authorization === "Bearer " + token(USER_A, SESSION_A))).toBe(true);
    expect(sql.prepare("SELECT qf_note_id,deleted_at FROM private_notes WHERE id='local-note'").get()).toEqual({
      qf_note_id: "remote-note",
      deleted_at: null,
    });

    requests.length = 0;
    noPush();
    remoteCreated = false;
    sql.exec("DELETE FROM user_settings; UPDATE private_notes SET qf_note_id=NULL");
    await expect(runInitialQfUserSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(requests.map((r) => r.action)).toEqual(["status", "list-bookmarks", "list-notes", "create-note", "list-bookmarks", "list-notes"]);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_initial_local_enqueue_done'").get()).toEqual({ value: "true" });

    for (const { response, status } of [
      { response: { ok: false, code: "upstream", message: "Outage" }, status: "failed" },
      { response: { ok: false, code: "needs_reauth", message: "Reauth" }, status: "needs_reauth" },
      { response: { ok: true, status: "disconnected" }, status: "not_connected" },
      { response: { ok: true, status: "needs_reauth" }, status: "needs_reauth" },
    ] as const) {
      requests.length = 0;
      const before = snapshot();
      responses.status = response;
      await expect(fullQfUserSync(db)).resolves.toEqual({ status, pushed: 0, pulled: 0 });
      expect(snapshot()).toEqual(before);
      expect(requests.map((r) => r.action)).toEqual(["status"]);
    }
    delete responses.status;

    for (const action of ["list-bookmarks", "list-notes"] as const) {
      noPush();
      const before = snapshot();
      responses[action] = { ok: false, code: "upstream", message: "Synthetic " + action + " failure" };
      await expect(fullQfUserSync(db)).rejects.toThrow("Synthetic " + action + " failure");
      expect(snapshot()).toEqual(before);
      delete responses[action];
    }

    requests.length = 0;
    authSession.mockClear();
    await expect(invokeQfUser({ action: "status" })).resolves.toMatchObject({ ok: true, status: "connected" });
    expect(authSession).not.toHaveBeenCalled();
    expect(requests).toEqual([expect.objectContaining({ action: "status", authorization: "Bearer " + token(USER_A, SESSION_A) })]);

    for (const state of ["unconfigured", "signed out", "unidentified"] as const) {
      requests.length = 0;
      authSession.mockClear();
      mockConfigured = state !== "unconfigured";
      switchSession(state === "signed out" ? null : state === "unidentified" ? { ...session(), access_token: "unidentified" } : session());
      const before = snapshot();
      await expect(fullQfUserSync(db)).resolves.toEqual({ status: "not_connected", pushed: 0, pulled: 0 });
      expect(requests).toHaveLength(0);
      expect(authSession).not.toHaveBeenCalled();
      expect(snapshot()).toEqual(before);
    }

    mockConfigured = false;
    switchSession(null);
    await enqueueQfSync(db, "bookmark", "UPSERT", "2:256", { surah: 2, ayah: 256 });
    expect(await getPendingQfSyncCount(db)).toBe(1);
    expect(requests).toHaveLength(0);
  });

  it.each(["FROM qf_sync_queue", "FROM private_notes WHERE id"])(
    "rechecks after deferred local read %s before dispatching",
    async (query) => {
      readWait = { query, gate: hold() };
      const gate = readWait.gate,
        before = snapshot(),
        run = start();
      try {
        await reached(gate.entered.promise, run);
        switchSession(session(USER_B, SESSION_B));
        gate.release.resolve();
        expect(failure(await run)).toBeInstanceOf(Error);
        expect(requests.map((r) => r.action)).toEqual(["status"]);
        expect(snapshot()).toEqual(before);
      } finally {
        gate.release.resolve();
        await run;
      }
    },
  );

  it.each(["list-bookmarks", "list-notes", "initial-list-notes"] as const)(
    "rejects obsolete %s response before reconciliation",
    async (variant) => {
      linkOldNote();
      if (variant === "initial-list-notes") sql.exec("DELETE FROM user_settings");
      const action = variant === "list-bookmarks" ? "list-bookmarks" : "list-notes";
      const before = snapshot(),
        entered = watch(action),
        gate = deferred<unknown>();
      responses[action] = gate.promise;
      const run = start(variant === "initial-list-notes" ? "initial" : "full");
      try {
        await reached(entered, run);
        switchSession(session(USER_B, SESSION_B));
        gate.resolve(defaultResponse(action));
        expect(failure(await run)).toBeInstanceOf(Error);
        expect(transactionCount).toBe(0);
        expect(snapshot()).toEqual(before);
      } finally {
        gate.resolve(defaultResponse(action));
        await run;
      }
    },
  );

  it.each(["before-begin", "after-begin", "bookmark read", "note read", "queue write"] as const)(
    "guards transaction admission and settles admitted merges at %s",
    async (boundary) => {
      if (boundary === "before-begin" || boundary === "after-begin") {
        linkOldNote();
        const before = snapshot(),
          gate = hold();
        if (boundary === "before-begin") transactionWait = gate;
        else transactionOpenedWait = gate;
        const run = start();
        try {
          await reached(gate.entered.promise, run);
          switchSession(session(USER_B, SESSION_B));
          if (boundary === "after-begin")
            await db.runAsync(
              "INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('new-owner-note',2,256,256,'synthetic new owner edit',?,?)",
              [OLD, OLD],
            );
          gate.release.resolve();
          expect(failure(await run)).toBeInstanceOf(Error);
          expect(transactionCount).toBe(1);
          if (boundary === "before-begin") expect(snapshot()).toEqual(before);
          else {
            expect(sql.prepare("SELECT content FROM private_notes WHERE id='new-owner-note'").get()).toEqual({
              content: "synthetic new owner edit",
            });
            expect(sql.prepare("SELECT deleted_at FROM private_notes WHERE id='local-note'").get()).toEqual({ deleted_at: null });
            expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toBeUndefined();
          }
        } finally {
          gate.release.resolve();
          await run;
        }
        return;
      }
      noPush();
      responses["list-bookmarks"] = { ok: true, bookmarks: [{ ...validBookmarkAck.bookmark, isInDefaultCollection: true }] };
      responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
      const gate = hold();
      if (boundary === "queue write") enqueueWait = gate;
      else readWait = { gate, query: boundary === "bookmark read" ? "FROM bookmarks WHERE surah" : "FROM private_notes WHERE qf_note_id" };
      const run = start();
      try {
        await reached(gate.entered.promise, run);
        switchSession(session(USER_B, SESSION_B));
        await db.runAsync(
          "INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('new-owner-note',2,257,257,'synthetic new owner edit',?,?)",
          [OLD, OLD],
        );
        gate.release.resolve();
        expect(failure(await run)).toBeInstanceOf(Error);
        expect(sql.prepare("SELECT content FROM private_notes WHERE id='new-owner-note'").get()).toEqual({ content: "synthetic new owner edit" });
        expect(sql.prepare("SELECT qf_bookmark_id FROM bookmarks WHERE surah=2 AND ayah=256").get()).toEqual({ qf_bookmark_id: "remote-bookmark" });
        expect(sql.prepare("SELECT qf_note_id FROM private_notes WHERE id='local-note'").get()).toEqual({ qf_note_id: REMOTE_NOTE.id });
        expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue").get()).toEqual({ count: 2 });
        expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toBeUndefined();
        expect(requests.map((r) => r.action)).toEqual(["status", "list-bookmarks", "list-notes"]);
      } finally {
        gate.release.resolve();
        await run;
      }
    },
  );

  it("rolls back ordinary merge SQL errors and handles SDK renewal, rejection, and delayed SDK session results", async () => {
    noPush();
    responses["list-bookmarks"] = { ok: true, bookmarks: [{ ...validBookmarkAck.bookmark, isInDefaultCollection: true }] };
    responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
    const before = snapshot(),
      originalRead = db.getFirstAsync.bind(db),
      sqlErr = new Error("Synthetic merge SQL failure");
    const spy = jest.spyOn(db, "getFirstAsync").mockImplementation(async (s, ...p) => {
      if (s.includes("WHERE qf_note_id")) throw sqlErr;
      return originalRead(s, ...p);
    });
    await expect(fullQfUserSync(db)).rejects.toBe(sqlErr);
    expect(snapshot()).toEqual(before);
    expect(transactionCount).toBe(1);
    spy.mockRestore();
    delete responses["list-bookmarks"];
    delete responses["list-notes"];
    requests.length = 0;

    switchSession({ ...session(), expires_at: 1 });
    const fresh = session(USER_A, SESSION_A, 42);
    authSession.mockResolvedValue({ data: { session: fresh }, error: null });
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced" });
    expect(requests.every((r) => r.authorization === "Bearer " + fresh.access_token)).toBe(true);

    requests.length = 0;
    switchSession(session());
    authSession.mockImplementation(async () => ({ data: { session: mockCurrentSession }, error: null }));
    const entered = watch("status"),
      gate = deferred<unknown>();
    responses.status = gate.promise;
    const run = start();
    await reached(entered, run);
    switchSession(fresh);
    gate.resolve({ ok: true, status: "connected" });
    expect(await run).toMatchObject({ kind: "resolved", value: { status: "synced" } });
    expect(requests[0].authorization).toBe("Bearer " + token(USER_A, SESSION_A));
    expect(requests.slice(1).every((r) => r.authorization === "Bearer " + fresh.access_token)).toBe(true);
    delete responses.status;

    for (const { fresh: fSess, error } of [
      { fresh: null, error: null },
      { fresh: session(USER_B, SESSION_B), error: null },
      { fresh: session(USER_A, SESSION_A2), error: null },
      { fresh: null, error: new Error("Synthetic auth error") },
    ]) {
      requests.length = 0;
      switchSession(session());
      const snap = snapshot();
      authSession.mockResolvedValue({ data: { session: fSess }, error });
      if (error) await expect(fullQfUserSync(db)).rejects.toBe(error);
      else await expect(fullQfUserSync(db)).rejects.toThrow("sync session changed");
      expect(requests).toHaveLength(0);
      expect(snapshot()).toEqual(snap);
    }

    requests.length = 0;
    switchSession(session());
    const sdkGate = deferred<Awaited<ReturnType<typeof authSession>>>(),
      sdkEnt = deferred<void>(),
      orig = mockCurrentSession;
    authSession.mockImplementationOnce(async () => (sdkEnt.resolve(), sdkGate.promise));
    const snap2 = snapshot(),
      run2 = start();
    await reached(sdkEnt.promise, run2);
    switchSession(session(USER_B, SESSION_B));
    sdkGate.resolve({ data: { session: orig }, error: null });
    expect(failure(await run2)).toBeInstanceOf(Error);
    expect(requests).toHaveLength(0);
    expect(snapshot()).toEqual(snap2);
  });

  it("retires obsolete push replies, HTTP error parsing, and push enqueue races", async () => {
    for (const reply of ["success", "error", "http-500"] as const) {
      requests.length = 0;
      switchSession(session());
      const gate = deferred<unknown>(),
        entered = reply === "http-500" ? deferred<void>() : null,
        before = snapshot();
      if (reply === "http-500") {
        const res = new Response("", { status: 500, headers: { "Content-Type": "application/json" } });
        res.json = async () => (entered!.resolve(), gate.promise);
        responses["create-note"] = res;
      } else {
        responses["create-note"] = gate.promise;
      }
      const sig = reply === "http-500" ? entered!.promise : watch("create-note");
      const run = start();
      await reached(sig, run);
      switchSession(session(USER_B, SESSION_B));
      gate.resolve(
        reply === "success" ? { ok: true, note: REMOTE_NOTE } : { ok: false, code: "upstream", message: "Obsolete push error" },
      );
      expect(failure(await run)).toBeInstanceOf(Error);
      expect(snapshot()).toEqual(before);
      expect(requests.some((r) => r.action.startsWith("list-"))).toBe(false);
    }
    delete responses["create-note"];

    requests.length = 0;
    switchSession(session());
    enqueueWait = hold();
    const gate = enqueueWait,
      beforeQ = queueState(),
      run = start();
    try {
      await reached(gate.entered.promise, run);
      switchSession(session(USER_B, SESSION_B));
      gate.release.resolve();
      expect(failure(await run)).toBeInstanceOf(Error);
      expect(queueState()).toEqual(beforeQ);
      expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue").get()).toEqual({ count: 1 });
      expect(requests.map((r) => r.action)).toEqual(["status", "create-note"]);
    } finally {
      gate.release.resolve();
      await run;
    }
  });

  it("handles queue failures, exhausted entries, 100-entry cap, pending pull enqueue, final count/fence retirement, and explicit initial owner", async () => {
    for (const mode of ["full-ready", "full-initial", "explicit-initial"] as const) {
      sql.exec("DELETE FROM qf_sync_queue; DELETE FROM user_settings");
      if (mode !== "full-initial") sql.prepare("INSERT INTO user_settings (key,value) VALUES ('qf_initial_local_enqueue_done','true')").run();
      sql.prepare("INSERT INTO user_settings (key,value) VALUES ('qf_last_sync_at',?)").run(OLD);
      await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
      responses["create-note"] = { ok: false, code: "upstream", message: "Synthetic push failure" };
      const res = mode === "explicit-initial" ? await runInitialQfUserSync(db) : await fullQfUserSync(db);
      expect(res).toMatchObject({ status: "failed", pushed: 0, pulled: 0 });
      const expectedCount = mode === "full-ready" ? 1 : 2;
      expect(await getPendingQfSyncCount(db)).toBe(expectedCount);
      expect(queueState()).toEqual(
        Array.from({ length: expectedCount }, () => ({ status: "failed", attempt_count: 1, last_error: "Synthetic push failure" })),
      );
      expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toEqual({ value: OLD });
    }
    delete responses["create-note"];

    sql.exec("DELETE FROM qf_sync_queue; DELETE FROM user_settings");
    sql.prepare("INSERT INTO user_settings (key,value) VALUES ('qf_initial_local_enqueue_done','true')").run();
    sql.prepare("INSERT INTO user_settings (key,value) VALUES ('qf_last_sync_at',?)").run(OLD);
    await enqueueQfSync(db, "private_note", "UPSERT", "local-note", {});
    sql.exec("UPDATE qf_sync_queue SET status='failed',attempt_count=5,last_error='prior failure'");
    requests.length = 0;
    const exhaustedBefore = queueState();
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
    expect(queueState()).toEqual(exhaustedBefore);
    expect(requests.some(({ action }) => action === "create-note")).toBe(false);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toEqual({ value: OLD });

    noPush();
    for (let i = 0; i < 101; i += 1) await enqueueQfSync(db, "private_note", "UPSERT", "missing-note-" + i, {});
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "failed", pushed: 100 });
    expect(await getPendingQfSyncCount(db)).toBe(1);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toEqual({ value: OLD });
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced", pushed: 1 });
    expect(await getPendingQfSyncCount(db)).toBe(0);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()?.value).not.toBe(OLD);

    noPush();
    sql.prepare("INSERT OR REPLACE INTO user_settings (key,value) VALUES ('qf_last_sync_at',?)").run(OLD);
    const entPull = watch("list-notes"),
      gatePull = deferred<unknown>();
    responses["list-notes"] = gatePull.promise;
    const runPull = start();
    await reached(entPull, runPull);
    await enqueueQfSync(db, "private_note", "UPSERT", "new-work", {});
    gatePull.resolve({ ok: true, notes: [] });
    expect(await runPull).toMatchObject({ kind: "resolved", value: { status: "failed", pushed: 0 } });
    expect(await getPendingQfSyncCount(db)).toBe(1);
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toEqual({ value: OLD });
    delete responses["list-notes"];

    noPush();
    requests.length = 0;
    readWait = { query: "SELECT COUNT(*) as count FROM qf_sync_queue", gate: hold() };
    const countGate = readWait.gate,
      runCount = start();
    await reached(countGate.entered.promise, runCount);
    switchSession(session(USER_B, SESSION_B));
    countGate.release.resolve();
    expect(failure(await runCount)).toEqual(expect.any(Error));
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toEqual({ value: OLD });
    expect(requests.every(({ authorization }) => authorization === "Bearer " + token(USER_A, SESSION_A))).toBe(true);
    readWait = null;

    for (const mode of ["full-ready", "full-initial"] as const) {
      requests.length = 0;
      switchSession(session());
      noPush();
      sql.exec("DELETE FROM private_notes");
      if (mode === "full-initial") sql.exec("DELETE FROM user_settings WHERE key='qf_initial_local_enqueue_done'");
      else sql.exec("INSERT OR REPLACE INTO user_settings (key,value) VALUES ('qf_initial_local_enqueue_done','true')");
      sql.prepare("INSERT OR REPLACE INTO user_settings (key,value) VALUES ('qf_last_sync_at',?)").run(OLD);
      let retired = false;
      retireAfterCountRead = () => {
        retired = true;
        switchSession(session(USER_B, SESSION_B));
      };
      await expect(fullQfUserSync(db)).rejects.toThrow("Quran Foundation sync account changed");
      expect(retired).toBe(true);
      expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_last_sync_at'").get()).toEqual({ value: OLD });
    }

    const makeOwner = () =>
      captureQfRequestOwner({
        getState: () => ({ user: mockCurrentSession?.user ?? null, session: mockCurrentSession }),
        readSession: async () => {
          const { data, error } = await authSession();
          if (error) throw error;
          return (data.session ? { data: { session: data.session }, error: null } : { data: { session: null }, error: null });
        },
      })!;
    for (const kind of ["external", "ABA", "signed out"] as const) {
      requests.length = 0;
      authSession.mockClear();
      switchSession(session());
      const orig = mockCurrentSession,
        owner = makeOwner(),
        snap = snapshot();
      switchSession(kind === "signed out" ? null : session(USER_B, SESSION_B));
      if (kind === "ABA") switchSession(orig);
      await expect(runInitialQfUserSync(db, owner)).rejects.toThrow("account changed");
      expect(requests).toEqual([]);
      expect(snapshot()).toEqual(snap);
      expect(authSession).not.toHaveBeenCalled();
    }
    switchSession(session());
    requests.length = 0;
    await expect(runInitialQfUserSync(db, null)).resolves.toMatchObject({ status: "not_connected" });
    expect(requests).toEqual([]);

    const curOwner = makeOwner(),
      readSpy = jest.spyOn(curOwner, "getAccessToken");
    await expect(runInitialQfUserSync(db, curOwner)).resolves.toMatchObject({ status: "synced" });
    expect(readSpy).toHaveBeenCalled();
    expect(requests.every((r) => r.authorization === "Bearer " + mockCurrentSession?.access_token)).toBe(true);
  });

  it("recovers from post-push sync_queue/qf_sync_queue aborts, concurrent edits/deletes, pull prefix rollback, and runs on real connection owner", async () => {
    for (const { label, content, deleted, updateRemote } of [
      { label: "unchanged", content: "synthetic local note", deleted: null, updateRemote: true },
      { label: "valid edit", content: "edited after enqueue failure", deleted: null, updateRemote: true },
      { label: "unsyncable edit", content: "x", deleted: null, updateRemote: false },
      { label: "deletion", content: "synthetic local note", deleted: "2026-02-02T00:00:00.000Z", updateRemote: false },
    ]) {
      requests.length = 0;
      sql.exec("DELETE FROM qf_sync_queue; DELETE FROM sync_queue; DELETE FROM private_notes");
      sql
        .prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('local-note',2,255,255,'synthetic local note',?,?)")
        .run(OLD, OLD);
      await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
      sql.exec(
        "CREATE TEMP TRIGGER fail_note_q BEFORE INSERT ON sync_queue WHEN NEW.table_name='private_notes' AND NEW.row_id='local-note' BEGIN SELECT RAISE(ABORT,'RF160 note queue aborted'); END;",
      );
      responses["list-bookmarks"] = { ok: true, bookmarks: [] };
      responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
      await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
      expect(queueState()).toEqual([{ status: "failed", attempt_count: 1, last_error: expect.stringContaining("RF160 note queue aborted") }]);
      expect(sql.prepare("SELECT qf_note_id FROM private_notes WHERE id='local-note'").get()).toEqual({ qf_note_id: "remote-note" });
      expect(sql.prepare("SELECT * FROM sync_queue").all()).toEqual([]);
      const createdAt = label === "unchanged" ? OLD : "2001-02-03T04:05:06.123456Z";
      const updatedAt = label === "unchanged" ? OLD : "2026-02-02T01:00:00.000+01:00";
      if (label !== "unchanged")
        sql.prepare("UPDATE private_notes SET content=?,created_at=?,updated_at=?,deleted_at=? WHERE id='local-note'").run(content, createdAt, updatedAt, deleted);
      sql.exec("DROP TRIGGER fail_note_q");
      responses["update-note"] = { ok: true, note: REMOTE_NOTE };
      await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced" });
      const queued = sql.prepare("SELECT data FROM sync_queue WHERE table_name='private_notes' AND row_id='local-note' ORDER BY id ASC LIMIT 1").get() as { data: string };
      expect(JSON.parse(queued.data)).toMatchObject({ content, created_at: createdAt, updated_at: updatedAt, deleted_at: deleted, qf_note_id: "remote-note" });
      expect(requests.filter((r) => r.action === "create-note")).toHaveLength(1);
      expect(requests.filter((r) => r.action === "update-note")).toHaveLength(updateRemote ? 1 : 0);
    }

    requests.length = 0;
    sql.exec("DELETE FROM sync_queue; DELETE FROM bookmarks");
    seedActiveBookmark();
    await enqueueQfSync(db, "bookmark", "UPSERT", "2:256", { surah: 2, ayah: 256 });
    responses["upsert-bookmark"] = validBookmarkAck;
    responses["list-bookmarks"] = { ok: true, bookmarks: [validBookmarkAck.bookmark] };
    responses["list-notes"] = { ok: true, notes: [] };
    sql.exec("CREATE TEMP TRIGGER fail_bm_q BEFORE INSERT ON sync_queue WHEN NEW.table_name='bookmarks' AND NEW.row_id='2:256' BEGIN SELECT RAISE(ABORT,'RF160 bm aborted'); END;");
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
    expect(sql.prepare("SELECT * FROM sync_queue").all()).toEqual([]);
    sql.exec("DROP TRIGGER fail_bm_q");
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced" });
    expect(requests.filter((r) => r.action === "upsert-bookmark")).toHaveLength(1);
    expect(JSON.parse((sql.prepare("SELECT data FROM sync_queue WHERE table_name='bookmarks' AND row_id='2:256'").get() as { data: string }).data)).toMatchObject({
      surah: 2,
      ayah: 256,
      qf_bookmark_id: "remote-bookmark",
    });

    requests.length = 0;
    sql.exec("DELETE FROM qf_sync_queue; DELETE FROM sync_queue; UPDATE private_notes SET qf_note_id=NULL,content='synthetic local note',deleted_at=NULL");
    sql.prepare("UPDATE private_notes SET created_at=?,updated_at=?").run(OLD, OLD);
    await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
    sql.exec("CREATE TEMP TRIGGER fail_qf_synced BEFORE UPDATE ON qf_sync_queue WHEN NEW.status='synced' BEGIN SELECT RAISE(ABORT,'RF160 mark synced aborted'); END;");
    responses["list-bookmarks"] = { ok: true, bookmarks: [] };
    responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "failed", pushed: 0 });
    sql.exec("DROP TRIGGER fail_qf_synced");
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced" });
    expect(requests.filter((r) => r.action === "create-note")).toHaveLength(1);
    const atLeastOnce = sql.prepare("SELECT operation,data FROM sync_queue WHERE table_name='private_notes' AND row_id='local-note' ORDER BY id").all() as { operation: string; data: string }[];
    expect(atLeastOnce).toHaveLength(2);
    for (const row of atLeastOnce) {
      expect(row.operation).toBe("UPDATE");
      expect(JSON.parse(row.data)).toMatchObject({ id: "local-note", qf_note_id: "remote-note" });
    }

    for (const { content, deleted } of [
      { content: "edited local note", deleted: null },
      { content: "x", deleted: null },
      { content: "synthetic local note", deleted: "2026-02-02T00:00:00.000Z" },
    ]) {
      sql.exec("DELETE FROM qf_sync_queue; DELETE FROM sync_queue; DELETE FROM private_notes");
      sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('local-note',2,255,255,'synthetic local note',?,?)").run(OLD, OLD);
      await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
      const gate = deferred<unknown>(),
        ent = watch("create-note");
      responses["create-note"] = gate.promise;
      responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
      const run = start();
      await reached(ent, run);
      const updatedAt = "2026-02-02T00:00:00.000Z";
      sql.prepare("UPDATE private_notes SET content=?,updated_at=?,deleted_at=? WHERE id='local-note'").run(content, updatedAt, deleted);
      gate.resolve({ ok: true, note: REMOTE_NOTE });
      await expect(run).resolves.toMatchObject({ kind: "resolved", value: { status: "synced" } });
      expect(JSON.parse((sql.prepare("SELECT data FROM sync_queue WHERE table_name='private_notes' AND row_id='local-note' ORDER BY id DESC LIMIT 1").get() as { data: string }).data)).toMatchObject({
        content,
        updated_at: updatedAt,
        deleted_at: deleted,
        qf_note_id: "remote-note",
      });
    }
    delete responses["create-note"];

    for (const change of ["edit", "delete"] as const) {
      sql.exec("DELETE FROM bookmarks; DELETE FROM sync_queue");
      seedActiveBookmark();
      await enqueueQfSync(db, "bookmark", "UPSERT", "2:256", { surah: 2, ayah: 256 });
      const gate = deferred<unknown>(),
        ent = watch("upsert-bookmark");
      responses["upsert-bookmark"] = gate.promise;
      responses["list-bookmarks"] = { ok: true, bookmarks: [validBookmarkAck.bookmark] };
      responses["list-notes"] = { ok: true, notes: [] };
      const run = start();
      await reached(ent, run);
      const editedAt = "2026-02-02T00:00:00.000Z";
      sql.prepare("UPDATE bookmarks SET updated_at=?,deleted_at=? WHERE surah=2 AND ayah=256").run(editedAt, change === "delete" ? editedAt : null);
      gate.resolve(validBookmarkAck);
      await expect(run).resolves.toMatchObject({ kind: "resolved", value: { status: "synced" } });
      expect(JSON.parse((sql.prepare("SELECT data FROM sync_queue WHERE table_name='bookmarks' AND row_id='2:256' ORDER BY id DESC LIMIT 1").get() as { data: string }).data)).toMatchObject({
        created_at: OLD,
        updated_at: editedAt,
        deleted_at: change === "delete" ? editedAt : null,
        qf_bookmark_id: "remote-bookmark",
      });
    }
    delete responses["upsert-bookmark"];

    requests.length = 0;
    sql.exec("DELETE FROM bookmarks; DELETE FROM private_notes; DELETE FROM qf_sync_queue; DELETE FROM sync_queue");
    sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('local-note',2,255,255,'synthetic local note',?,?)").run(OLD, OLD);
    await enqueueQfSync(db, "private_note", "UPSERT", "local-note", { content: "synthetic local note" });
    sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at) VALUES (2,257,?,?)").run(OLD, OLD);
    responses["list-bookmarks"] = {
      ok: true,
      bookmarks: [
        { ...validBookmarkAck.bookmark, id: "remote-bookmark-prefix", ayah: 256 },
        { ...validBookmarkAck.bookmark, id: "remote-bookmark-later", ayah: 257 },
      ],
    };
    responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
    sql.exec("CREATE TEMP TRIGGER fail_later_pull_q BEFORE INSERT ON sync_queue WHEN NEW.table_name='bookmarks' AND NEW.row_id='2:257' BEGIN SELECT RAISE(ABORT,'RF158 later pull aborted'); END;");
    const firstOut = await start();
    expect(firstOut).toEqual({ kind: "rejected", error: expect.objectContaining({ message: expect.stringContaining("RF158 later pull aborted") }) });
    expect(sql.prepare("SELECT qf_note_id FROM private_notes WHERE id='local-note'").get()).toEqual({ qf_note_id: "remote-note" });
    expect(sql.prepare("SELECT table_name,row_id FROM sync_queue ORDER BY id").all()).toEqual([{ table_name: "private_notes", row_id: "local-note" }]);
    sql.exec("DROP TRIGGER fail_later_pull_q");
    await expect(fullQfUserSync(db)).resolves.toMatchObject({ status: "synced" });
    expect(requests.filter((r) => r.action === "create-note")).toHaveLength(1);
    expect(sql.prepare("SELECT table_name,row_id FROM sync_queue ORDER BY id").all()).toEqual([
      { table_name: "private_notes", row_id: "local-note" },
      { table_name: "bookmarks", row_id: "2:256" },
      { table_name: "bookmarks", row_id: "2:257" },
    ]);

    const outbox = await openOutboxDatabase();
    try {
      await outbox.db.runAsync("INSERT INTO user_settings (key,value) VALUES ('qf_initial_local_enqueue_done','true')");
      responses["list-bookmarks"] = { ok: true, bookmarks: [validBookmarkAck.bookmark] };
      responses["list-notes"] = { ok: true, notes: [REMOTE_NOTE] };
      await expect(fullQfUserSync(outbox.db)).resolves.toMatchObject({ status: "synced", pulled: 2 });
      expect(await outbox.db.getFirstAsync("SELECT content FROM private_notes WHERE qf_note_id = ?", [REMOTE_NOTE.id])).toEqual({
        content: REMOTE_NOTE.body,
      });
      expect(await outbox.db.getAllAsync("SELECT table_name,operation,status FROM sync_queue ORDER BY id")).toEqual([
        { table_name: "bookmarks", operation: "INSERT", status: "pending" },
        { table_name: "private_notes", operation: "INSERT", status: "pending" },
      ]);
    } finally {
      await outbox.close();
    }
  });
});

describe("QF sync pagination, transaction rollback, and instant timestamp ordering", () => {
  const P_OLD = "2026-01-01T00:00:00.000Z";
  const FROZEN = "2026-11-07T12:00:00.000Z";
  const remoteBookmark = {
    id: "remote-bookmark-prefix",
    surah: 2,
    ayah: 256,
    type: "ayah",
    createdAt: P_OLD,
    isInDefaultCollection: false,
    collectionsCount: 0,
  };
  const remoteNote = {
    id: "remote-note-prefix",
    body: "Synthetic remote note",
    ranges: ["2:256-2:256"],
    createdAt: P_OLD,
    updatedAt: P_OLD,
  };
  const page = (entity: Entity, nextCursor?: unknown, includePrefix = true) => ({
    ok: true,
    [entity]: includePrefix ? [entity === "bookmarks" ? remoteBookmark : remoteNote] : [],
    nextCursor,
  });
  const prepare = (mode: Mode) => {
    if (mode === "full") sql.prepare("INSERT INTO user_settings (key,value) VALUES ('qf_initial_local_enqueue_done','true')").run();
  };
  const runSync = (mode: Mode) => (mode === "full" ? fullQfUserSync(db) : runInitialQfUserSync(db));
  const freeze = () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(FROZEN));
  };
  const stubRemote = (bookmarks: (typeof remoteBookmark)[], notes: (typeof remoteNote)[]) => {
    mockPageHandler = (entity) =>
      entity === "bookmarks" ? { ok: true, bookmarks, nextCursor: null } : { ok: true, notes, nextCursor: null };
  };
  const linkedTarget = (entity: Entity, id: unknown) =>
    entity === "bookmarks"
      ? { ...remoteBookmark, id, surah: 2, ayah: 255 }
      : { ...remoteNote, id, body: "Synthetic local note", ranges: ["2:255-2:255"] };
  const linkNumericTargets = () => {
    sql.prepare("UPDATE bookmarks SET qf_bookmark_id='42' WHERE ayah=255").run();
    sql.prepare("UPDATE private_notes SET qf_note_id='42' WHERE id='local-note-tail'").run();
  };
  const expectLinkedTarget = (entity: Entity) =>
    expect(
      entity === "bookmarks"
        ? sql.prepare("SELECT deleted_at,qf_bookmark_id AS remote_id FROM bookmarks WHERE ayah=255").get()
        : sql.prepare("SELECT deleted_at,qf_note_id AS remote_id FROM private_notes WHERE id='local-note-tail'").get(),
    ).toEqual({ deleted_at: null, remote_id: "42" });

  beforeEach(() => {
    sql.exec("DELETE FROM user_settings; DELETE FROM private_notes; DELETE FROM bookmarks; DELETE FROM qf_sync_queue; DELETE FROM sync_queue;");
    sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
    sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
    mockPageHandler = (entity) => page(entity);
  });

  const modes: Mode[] = ["full", "initial"];
  const entities: Entity[] = ["bookmarks", "notes"];

  it("preserves local data when bookmarks or notes still have a cursor after page 20 during full or initial sync", async () => {
    for (const mode of modes) {
      for (const entity of entities) {
        pageCounts.bookmarks = 0;
        pageCounts.notes = 0;
        requests.length = 0;
        transactionCount = 0;
        sql.exec("DELETE FROM user_settings; DELETE FROM private_notes; DELETE FROM bookmarks; DELETE FROM qf_sync_queue; DELETE FROM sync_queue;");
        sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
        sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
        prepare(mode);
        const before = snapshot();
        mockPageHandler = (kind, index) => page(kind, kind === entity ? "next-" + index : undefined, index === 1);
        await expect(runSync(mode)).rejects.toThrow("Incomplete Quran Foundation");
        expect(pageCounts[entity]).toBe(20);
        expect(pageCounts[entity === "bookmarks" ? "notes" : "bookmarks"]).toBe(1);
        expect(transactionCount).toBe(0);
        expect(snapshot()).toEqual(before);
        const continuation = requests.filter((r) => r.action === "list-" + entity).map((r) => r.body);
        expect(continuation).toHaveLength(20);
        expect(continuation[19]).toMatchObject(entity === "bookmarks" ? { after: "next-19" } : { cursor: "next-19" });
      }
    }
  });

  it.each(entities)("rejects wrong variant and numeric-ID rows across pages 1-2 and full/initial sync for %s", async (entity) => {
    for (const mode of modes) {
      for (const invalidPage of [1, 2]) {
        pageCounts.bookmarks = 0;
        pageCounts.notes = 0;
        requests.length = 0;
        transactionCount = 0;
        sql.exec("DELETE FROM user_settings; DELETE FROM private_notes; DELETE FROM bookmarks; DELETE FROM qf_sync_queue; DELETE FROM sync_queue;");
        sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
        sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
        prepare(mode);
        const before1 = snapshot();
        mockPageHandler = (kind, index) =>
          kind !== entity ? page(kind) : index === invalidPage ? { ok: true, status: "connected" } : page(kind, "next");
        await expect(runSync(mode)).rejects.toThrow("Incomplete Quran Foundation");
        expect(transactionCount).toBe(0);
        expect(snapshot()).toEqual(before1);

        pageCounts.bookmarks = 0;
        pageCounts.notes = 0;
        linkNumericTargets();
        const before2 = snapshot();
        mockPageHandler = (kind, index) =>
          kind !== entity
            ? page(kind)
            : index < invalidPage
              ? page(kind, "next")
              : { ok: true, [kind]: [kind === "bookmarks" ? remoteBookmark : remoteNote, linkedTarget(kind, 42)] };
        await expect(runSync(mode)).rejects.toThrow("Incomplete Quran Foundation");
        expectLinkedTarget(entity);
        expect(transactionCount).toBe(0);
        expect(snapshot()).toEqual(before2);
        expect(pageCounts[entity]).toBe(invalidPage);
      }
    }
  });

  it.each(entities)("rejects malformed %s collections, cursors, rows, and remote errors before reconciliation", async (entity) => {
    prepare("full");
    const before = snapshot();
    for (const bad of [null, {}, "not-an-array"]) {
      mockPageHandler = (k) => (k === entity ? { ok: true, [k]: bad } : page(k));
      await expect(runSync("full")).rejects.toThrow("Incomplete Quran Foundation");
    }
    for (const cursor of [false, 0, true, {}]) {
      mockPageHandler = (k) => page(k, k === entity ? cursor : undefined);
      await expect(runSync("full")).rejects.toThrow("Incomplete Quran Foundation");
    }
    for (const rows of [[null], [{}], new Array(1)]) {
      mockPageHandler = (k) => (k === entity ? { ok: true, [k]: rows } : page(k));
      await expect(runSync("full")).rejects.toThrow("Incomplete Quran Foundation");
    }
    mockPageHandler = (k, i) => (k !== entity ? page(k) : i === 1 ? page(k, "next") : { ok: false, code: "upstream", message: "Synthetic remote outage" });
    await expect(runSync("full")).rejects.toThrow("Synthetic remote outage");
    expect(transactionCount).toBe(0);
    expect(snapshot()).toEqual(before);
  });

  it("accepts complete snapshot with undefined, null, or empty terminal cursor", async () => {
    for (const cursor of [undefined, null, ""]) {
      transactionCount = 0;
      sql.exec("DELETE FROM user_settings; DELETE FROM private_notes; DELETE FROM bookmarks; DELETE FROM qf_sync_queue; DELETE FROM sync_queue;");
      sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
      sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
      prepare("full");
      mockPageHandler = (k) => page(k, cursor);
      await expect(runSync("full")).resolves.toMatchObject({ status: "synced", pulled: 2 });
      expect(transactionCount).toBe(1);
      expect(sql.prepare("SELECT qf_bookmark_id FROM bookmarks WHERE ayah=256").get()).toEqual({ qf_bookmark_id: remoteBookmark.id });
      expect(sql.prepare("SELECT qf_note_id FROM private_notes WHERE id='qf:remote-note-prefix'").get()).toEqual({ qf_note_id: remoteNote.id });
      expect(sql.prepare("SELECT deleted_at FROM bookmarks WHERE ayah=255").get()).toMatchObject({ deleted_at: expect.any(String) });
      expect(sql.prepare("SELECT deleted_at FROM private_notes WHERE id='local-note-tail'").get()).toMatchObject({ deleted_at: expect.any(String) });
    }
  });

  it("handles exact page20 completion, empty snapshot deletions, protected pending entries, initial empty marker, and valid string IDs/ranges", async () => {
    for (const entity of entities) {
      pageCounts.bookmarks = 0;
      pageCounts.notes = 0;
      transactionCount = 0;
      sql.exec("DELETE FROM user_settings; DELETE FROM bookmarks; DELETE FROM private_notes; DELETE FROM sync_queue");
      sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
      sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
      prepare("full");
      mockPageHandler = (k, i) => page(k, k === entity && i < 20 ? "next-" + i : null, i === 1);
      await expect(runSync("full")).resolves.toMatchObject({ status: "synced", pulled: 2 });
      expect(pageCounts[entity]).toBe(20);
      expect(transactionCount).toBe(1);
      expect(sql.prepare("SELECT deleted_at FROM bookmarks WHERE ayah=256").get()).toEqual({ deleted_at: null });
      expect(sql.prepare("SELECT deleted_at FROM private_notes WHERE id='qf:remote-note-prefix'").get()).toEqual({ deleted_at: null });
    }

    transactionCount = 0;
    sql.exec("DELETE FROM bookmarks; DELETE FROM private_notes; DELETE FROM sync_queue");
    sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
    sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
    mockPageHandler = (k) => page(k, null, false);
    await expect(runSync("full")).resolves.toMatchObject({ status: "synced", pulled: 0 });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue").get()).toEqual({ count: 2 });

    for (const entity of entities) {
      sql.exec("DELETE FROM bookmarks; DELETE FROM private_notes; DELETE FROM qf_sync_queue; DELETE FROM sync_queue");
      sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'remote-bookmark-tail')").run(P_OLD, P_OLD);
      sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'remote-note-tail')").run(P_OLD, P_OLD);
      sql.prepare("INSERT INTO qf_sync_queue (entity_type,operation,local_id,data,status,attempt_count,created_at,updated_at) VALUES (?,?,?,'{}','failed',5,?,?)").run(
        entity === "bookmarks" ? "bookmark" : "private_note",
        "UPSERT",
        entity === "bookmarks" ? "2:255" : "local-note-tail",
        P_OLD,
        P_OLD,
      );
      const before = snapshot();
      await expect(runSync("full")).resolves.toMatchObject({ status: "failed", pulled: 0 });
      const after = snapshot();
      expect(entity === "bookmarks" ? after.bookmarks : after.notes).toEqual(entity === "bookmarks" ? before.bookmarks : before.notes);
      expect(after.supabaseQueue).toHaveLength(1);
    }

    sql.exec("DELETE FROM user_settings; DELETE FROM qf_sync_queue; DELETE FROM sync_queue");
    transactionCount = 0;
    pageCounts.bookmarks = 0;
    pageCounts.notes = 0;
    await expect(runSync("initial")).resolves.toMatchObject({ status: "synced", pushed: 0, pulled: 0 });
    expect(transactionCount).toBe(2);
    expect(pageCounts).toEqual({ bookmarks: 2, notes: 2 });
    expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_initial_local_enqueue_done'").get()).toEqual({ value: "true" });

    for (const { ranges, expectedContent } of [
      { ranges: [] as string[], expectedContent: "Synthetic local note" },
      { ranges: ["unsupported range"], expectedContent: "Synthetic local note" },
      { ranges: ["2:255-2:255"], expectedContent: "x" },
    ]) {
      sql.exec("DELETE FROM bookmarks; DELETE FROM private_notes");
      sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at,qf_bookmark_id) VALUES (2,255,?,?,'42')").run(P_OLD, P_OLD);
      sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('local-note-tail',2,255,255,'Synthetic local note',?,?,'42')").run(P_OLD, P_OLD);
      mockPageHandler = (k) =>
        k === "notes"
          ? { ok: true, notes: [{ ...linkedTarget("notes", "42"), body: "x", ranges, updatedAt: "2026-02-01T00:00:00.000Z" }] }
          : { ok: true, bookmarks: [linkedTarget("bookmarks", "42")] };
      await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
      expectLinkedTarget("bookmarks");
      expectLinkedTarget("notes");
      expect(sql.prepare("SELECT content FROM private_notes WHERE id='local-note-tail'").get()).toEqual({ content: expectedContent });
    }
  });

  const prefixBm = { ...remoteBookmark, id: "remote-bookmark-prefix-success", ayah: 254 };
  const secondBm = { ...remoteBookmark, id: "remote-bookmark-abort", ayah: 257 };
  const prefixN = { ...remoteNote, id: "remote-note-prefix-success", ranges: ["2:254-2:254"] };
  const secondN = { ...remoteNote, id: "remote-note-abort", ranges: ["2:257-2:257"] };

  it.each([
    { name: "new bookmark", mode: "full" as const, table: "bookmarks" as const, rowId: "2:257", bms: [prefixBm, secondBm], ns: [] },
    {
      name: "attached bookmark",
      mode: "full" as const,
      table: "bookmarks" as const,
      rowId: "2:257",
      seed: () => sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at) VALUES (2,257,?,?)").run(P_OLD, P_OLD),
      bms: [prefixBm, secondBm],
      ns: [],
    },
    { name: "missing bookmark tombstone", mode: "full" as const, table: "bookmarks" as const, rowId: "2:255", bms: [prefixBm], ns: [] },
    { name: "new note", mode: "full" as const, table: "private_notes" as const, rowId: "qf:remote-note-abort", bms: [], ns: [prefixN, secondN] },
    {
      name: "updated linked note",
      mode: "full" as const,
      table: "private_notes" as const,
      rowId: "linked-note",
      seed: () => sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('linked-note',2,255,255,'Older',?,?,'remote-note-abort')").run(P_OLD, P_OLD),
      bms: [],
      ns: [prefixN, { ...secondN, updatedAt: "2026-02-01T00:00:00.000Z" }],
    },
    {
      name: "attached exact note",
      mode: "full" as const,
      table: "private_notes" as const,
      rowId: "attached-note",
      seed: () => sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('attached-note',2,257,257,?,?,?)").run(secondN.body, P_OLD, P_OLD),
      bms: [],
      ns: [prefixN, secondN],
    },
    {
      name: "duplicate-note tombstone",
      mode: "full" as const,
      table: "private_notes" as const,
      rowId: "linked-note",
      seed: () => {
        sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at,qf_note_id) VALUES ('linked-note',2,255,255,'Older',?,?,'remote-note-abort')").run(P_OLD, P_OLD);
        sql.prepare("INSERT INTO private_notes (id,surah,ayah_start,ayah_end,content,created_at,updated_at) VALUES ('duplicate-note',2,257,257,?,?,?)").run(secondN.body, P_OLD, P_OLD);
      },
      bms: [],
      ns: [prefixN, { ...secondN, updatedAt: "2026-02-01T00:00:00.000Z" }],
    },
    { name: "missing note tombstone", mode: "full" as const, table: "private_notes" as const, rowId: "local-note-tail", bms: [], ns: [prefixN] },
    { name: "initial bookmark propagation", mode: "initial" as const, table: "bookmarks" as const, rowId: "2:257", bms: [prefixBm, secondBm], ns: [] },
  ])("rolls back $name when sync_queue aborts during $mode reconciliation", async ({ mode, table, rowId, seed, bms, ns }) => {
    prepare(mode);
    sql.prepare("INSERT OR REPLACE INTO user_settings (key,value) VALUES ('qf_last_sync_at','prior-success')").run();
    seed?.();
    stubRemote(bms, ns);
    const before = snapshot();
    sql.exec(`CREATE TEMP TRIGGER fail_main_sq BEFORE INSERT ON sync_queue WHEN NEW.table_name='${table}' AND NEW.row_id='${rowId}' BEGIN SELECT RAISE(ABORT,'RF158 sync_queue insert aborted'); END;`);
    await expect(runSync(mode)).rejects.toThrow("RF158 sync_queue insert aborted");
    expect(snapshot()).toEqual(before);
    sql.exec("DROP TRIGGER fail_main_sq");
    await expect(runSync(mode)).resolves.toMatchObject({ status: "synced" });
    const q = sql.prepare("SELECT operation,data,status FROM sync_queue WHERE table_name=? AND row_id=?").get(table, rowId) as { operation: string; data: string; status: string };
    expect(q).toMatchObject({ operation: expect.stringMatching(/^(INSERT|UPDATE)$/), status: "pending" });
    const row =
      table === "bookmarks"
        ? sql.prepare("SELECT surah,ayah,created_at,updated_at,deleted_at,qf_bookmark_id FROM bookmarks WHERE surah=2 AND ayah=?").get(Number(rowId.split(":")[1]))
        : sql.prepare("SELECT id,surah,ayah_start,ayah_end,content,created_at,updated_at,deleted_at,qf_note_id FROM private_notes WHERE id=?").get(rowId);
    expect(JSON.parse(q.data)).toMatchObject(row as Record<string, unknown>);
    if (mode === "initial")
      expect(sql.prepare("SELECT value FROM user_settings WHERE key='qf_initial_local_enqueue_done'").get()).toEqual({ value: "true" });
  });

  it("orders instants across timezones, sub-milliseconds, exact ties, cutoffs, and legacy lexical fallback", async () => {
    freeze();
    for (const mode of modes) {
      for (const [localT, remoteT, deleted] of [
        ["2026-11-07T12:00:00.000Z", "2026-11-07T13:00:00+02:00", true],
        ["2026-11-07T13:00:00+02:00", "2026-11-07T12:00:00.000Z", false],
      ] as const) {
        sql.exec("DELETE FROM user_settings; DELETE FROM sync_queue");
        prepare(mode);
        sql.prepare("UPDATE bookmarks SET updated_at=?,deleted_at=? WHERE ayah=255").run(localT, localT);
        sql.prepare("UPDATE private_notes SET deleted_at=? WHERE id='local-note-tail'").run(P_OLD);
        stubRemote([{ ...remoteBookmark, id: "remote-bookmark-tail", ayah: 255, createdAt: remoteT }], []);
        await expect(runSync(mode)).resolves.toMatchObject({ status: "synced" });
        expect(sql.prepare("SELECT updated_at,deleted_at FROM bookmarks WHERE ayah=255").get()).toEqual({
          updated_at: deleted ? localT : remoteT,
          deleted_at: deleted ? localT : null,
        });
      }
    }

    sql.exec("DELETE FROM user_settings; DELETE FROM sync_queue");
    prepare("full");
    for (const [localT, remoteT, expUpdated] of [
      ["2026-11-07T12:00:00.000Z", "2026-11-07T13:00:00+02:00", "2026-11-07T12:00:00.000Z"],
      ["2026-11-07T13:00:00+02:00", "2026-11-07T12:00:00.000Z", "2026-11-07T12:00:00.000Z"],
    ] as const) {
      sql.prepare("UPDATE bookmarks SET updated_at=?,deleted_at=NULL WHERE ayah=255").run(localT);
      stubRemote([{ ...remoteBookmark, id: "remote-bookmark-tail", ayah: 255, createdAt: remoteT }], []);
      await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
      expect(sql.prepare("SELECT updated_at,deleted_at FROM bookmarks WHERE ayah=255").get()).toEqual({ updated_at: expUpdated, deleted_at: null });
    }

    for (const [localT, remoteT, expContent, expUpdated] of [
      ["2026-11-07T12:00:00.000Z", "2026-11-07T13:00:00+02:00", "Newer local note", "2026-11-07T12:00:00.000Z"],
      ["2026-11-07T13:00:00+02:00", "2026-11-07T12:00:00.000Z", "Newer remote note", "2026-11-07T12:00:00.000Z"],
      ["2026-11-07T12:00:00.1001Z", "2026-11-07T14:00:00.100+02:00", "Newer local note", "2026-11-07T12:00:00.1001Z"],
      ["2026-11-07T12:00:00.100Z", "2026-11-07T14:00:00.1001+02:00", "Newer remote note", "2026-11-07T14:00:00.1001+02:00"],
    ] as const) {
      sql.prepare("UPDATE bookmarks SET deleted_at=? WHERE ayah=255").run(P_OLD);
      sql.prepare("UPDATE private_notes SET content='Newer local note',updated_at=?,deleted_at=NULL WHERE id='local-note-tail'").run(localT);
      stubRemote([], [{ ...remoteNote, id: "remote-note-tail", body: "Newer remote note", ranges: ["2:255-2:255"], updatedAt: remoteT }]);
      await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
      expect(sql.prepare("SELECT content,updated_at FROM private_notes WHERE id='local-note-tail'").get()).toEqual({
        content: expContent,
        updated_at: expUpdated,
      });
    }

    for (const [localT, deleted] of [
      ["2026-11-07T11:30:00-01:00", false],
      ["2026-11-07T12:30:00+01:00", true],
      [FROZEN, false],
    ] as const) {
      sql.exec("DELETE FROM sync_queue");
      sql.prepare("UPDATE bookmarks SET updated_at=?,deleted_at=NULL WHERE ayah=255").run(localT);
      sql.prepare("UPDATE private_notes SET updated_at=?,deleted_at=NULL WHERE id='local-note-tail'").run(localT);
      stubRemote([], []);
      await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
      const expected = deleted ? { updated_at: FROZEN, deleted_at: FROZEN } : { updated_at: localT, deleted_at: null };
      expect(sql.prepare("SELECT updated_at,deleted_at FROM bookmarks WHERE ayah=255").get()).toEqual(expected);
      expect(sql.prepare("SELECT updated_at,deleted_at FROM private_notes WHERE id='local-note-tail'").get()).toEqual(expected);
      expect(sql.prepare("SELECT COUNT(*) AS count FROM sync_queue").get()).toEqual({ count: deleted ? 2 : 0 });
    }

    sql.prepare("UPDATE bookmarks SET updated_at=?,deleted_at=? WHERE ayah=255").run(FROZEN, FROZEN);
    sql.prepare("UPDATE private_notes SET content='Tie local note',updated_at='2026-11-07T12:00:00.1000Z',deleted_at=NULL WHERE id='local-note-tail'").run();
    stubRemote(
      [{ ...remoteBookmark, id: "remote-bookmark-tail", ayah: 255, createdAt: "2026-11-07T14:00:00.000+02:00" }],
      [{ ...remoteNote, id: "remote-note-tail", body: "Tie remote note", ranges: ["2:255-2:255"], updatedAt: "2026-11-07T14:00:00.100+02:00" }],
    );
    await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
    expect(sql.prepare("SELECT updated_at,deleted_at FROM bookmarks WHERE ayah=255").get()).toEqual({ updated_at: FROZEN, deleted_at: null });
    expect(sql.prepare("SELECT content,updated_at FROM private_notes WHERE id='local-note-tail'").get()).toEqual({
      content: "Tie local note",
      updated_at: "2026-11-07T12:00:00.1000Z",
    });

    for (const [kind, local, remote, winner] of [
      ["tombstone", "zz-opaque", "aa-opaque", "local"],
      ["tombstone", "aa-opaque", "zz-opaque", "remote"],
      ["bookmark", "zz-opaque", "aa-opaque", "local"],
      ["bookmark", "aa-opaque", "zz-opaque", "remote"],
      ["note", "zz-opaque", "aa-opaque", "local"],
      ["note", "aa-opaque", "zz-opaque", "remote"],
      ["missing-bookmark", "zz-opaque", undefined, "local"],
      ["missing-bookmark", "0-opaque", undefined, "remote"],
      ["missing-note", "zz-opaque", undefined, "local"],
      ["missing-note", "0-opaque", undefined, "remote"],
      ["tombstone", "2026-11-07T12:00:00Z", "2026-11-07T12:00:00", "local"],
      ["tombstone", "2026-11-07T12:00:00", "2026-11-07T12:00:00Z", "remote"],
      ["bookmark", "2026-11-07T12:00:00Z", "2026-11-07T12:00:00", "local"],
      ["bookmark", "2026-11-07T12:00:00", "2026-11-07T12:00:00Z", "remote"],
      ["note", "2026-11-07T12:00:00Z", "2026-11-07T12:00:00", "local"],
      ["note", "2026-11-07T12:00:00", "2026-11-07T12:00:00Z", "remote"],
      ["missing-bookmark", "2026-11-07T12:00:00z", undefined, "local"],
      ["missing-bookmark", "2026-11-07T12:00:00", undefined, "remote"],
      ["missing-note", "2026-11-07T12:00:00z", undefined, "local"],
      ["missing-note", "2026-11-07T12:00:00", undefined, "remote"],
    ] as const) {
      sql.exec("DELETE FROM sync_queue");
      sql.prepare("UPDATE bookmarks SET deleted_at=? WHERE ayah=255").run(P_OLD);
      sql.prepare("UPDATE private_notes SET deleted_at=? WHERE id='local-note-tail'").run(P_OLD);
      if (kind === "tombstone") {
        sql.prepare("UPDATE bookmarks SET updated_at=?,deleted_at=? WHERE ayah=255").run(local, local);
        stubRemote([{ ...remoteBookmark, id: "remote-bookmark-tail", ayah: 255, createdAt: remote! }], []);
        await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
        expect(sql.prepare("SELECT updated_at,deleted_at FROM bookmarks WHERE ayah=255").get()).toEqual(
          winner === "local" ? { updated_at: local, deleted_at: local } : { updated_at: remote, deleted_at: null },
        );
      } else if (kind === "bookmark") {
        sql.prepare("UPDATE bookmarks SET deleted_at=NULL,updated_at=? WHERE ayah=255").run(local);
        stubRemote([{ ...remoteBookmark, id: "remote-bookmark-tail", ayah: 255, createdAt: remote! }], []);
        await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
        expect(sql.prepare("SELECT updated_at FROM bookmarks WHERE ayah=255").get()).toEqual({
          updated_at: winner === "local" ? local : remote,
        });
      } else if (kind === "note") {
        sql.prepare("UPDATE private_notes SET deleted_at=NULL,content='Local legacy note',updated_at=? WHERE id='local-note-tail'").run(local);
        stubRemote([], [{ ...remoteNote, id: "remote-note-tail", body: "Remote legacy note", ranges: ["2:255-2:255"], updatedAt: remote! }]);
        await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
        expect(sql.prepare("SELECT content,updated_at FROM private_notes WHERE id='local-note-tail'").get()).toEqual(
          winner === "local" ? { content: "Local legacy note", updated_at: local } : { content: "Remote legacy note", updated_at: remote },
        );
      } else {
        if (kind === "missing-bookmark") sql.prepare("UPDATE bookmarks SET deleted_at=NULL,updated_at=? WHERE ayah=255").run(local);
        else sql.prepare("UPDATE private_notes SET deleted_at=NULL,updated_at=? WHERE id='local-note-tail'").run(local);
        stubRemote([], []);
        await expect(runSync("full")).resolves.toMatchObject({ status: "synced" });
        const row =
          kind === "missing-bookmark"
            ? sql.prepare("SELECT updated_at,deleted_at FROM bookmarks WHERE ayah=255").get()
            : sql.prepare("SELECT updated_at,deleted_at FROM private_notes WHERE id='local-note-tail'").get();
        expect(row).toEqual(winner === "local" ? { updated_at: local, deleted_at: null } : { updated_at: FROZEN, deleted_at: FROZEN });
      }
    }
  });

  it("serializes overlapping fullQfUserSync calls per database so queued mutations upload once", async () => {
    prepare("full");
    stubRemote([], []);
    sql.prepare("INSERT INTO bookmarks (surah,ayah,created_at,updated_at) VALUES (2,256,?,?)").run(P_OLD, P_OLD);
    await enqueueQfSync(db, "bookmark", "UPSERT", "2:256", { surah: 2, ayah: 256 });
    const pushGate = deferred<typeof validBookmarkAck>();
    const started = watch("upsert-bookmark");
    responses["upsert-bookmark"] = pushGate.promise;

    const first = fullQfUserSync(db);
    await started;
    const second = fullQfUserSync(db);
    pushGate.resolve(validBookmarkAck);
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toMatchObject({ status: "synced", pushed: 1 });
    expect(r2).toMatchObject({ status: "synced", pushed: 0 });
    expect(requests.filter((req) => req.action === "upsert-bookmark")).toHaveLength(1);
  });
});
