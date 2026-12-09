import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { DecompressionStream, ReadableStream } from "node:stream/web";
import { TextDecoder, TextEncoder } from "node:util";
import vm from "node:vm";
import zlib from "node:zlib";
import ts from "typescript";
import { createDatabaseBridgeClient, createDatabaseBridgeHost } from "@/lib/database/bridge-connection";
import { DB_BRIDGE_VERSION, decodeDbMessage, type DbMessage, type DbResponseMessage } from "@/lib/database/bridge-messages";
import { createConnectionOwner } from "@/lib/database/connection-owner";
import type { DatabasePreparedCommand, TransactionDatabase } from "@/lib/database/types";
import { deferred, flushMicrotasks } from "@/tests/jest/async";

const mockImport = jest.fn<Promise<void>, [string, { assetId: number; forceOverwrite?: boolean }]>();
const mockOpen = jest.fn();

jest.mock("expo-sqlite", () => ({
  importDatabaseFromAssetAsync: (...args: [string, { assetId: number; forceOverwrite?: boolean }]) => mockImport(...args),
  openDatabaseAsync: (...args: unknown[]) => mockOpen(...args),
}));

const { openBundledDatabase } = jest.requireActual<typeof import("@/lib/database/bundled-database")>(
  "../../lib/database/bundled-database.ts",
);

type RawConnection = Parameters<typeof createConnectionOwner>[0];
type Gate = { entered: Promise<void>; release(): void; wait(): Promise<void> };

function gate(): Gate {
  const entered = deferred<void>(), waiting = deferred<void>();
  return { entered: entered.promise, release: waiting.resolve, async wait() { entered.resolve(); await waiting.promise; } };
}

class SQLiteHarness {
  readonly sqlite = new DatabaseSync(":memory:");
  readonly events: string[] = [];
  beforeExec: ((sql: string) => Promise<void>) | null = null;
  beforeRead: ((kind: "first" | "all", sql: string) => Promise<void>) | null = null;
  beforeExecute: ((sql: string) => Promise<void>) | null = null;
  beforeFinalize: ((sql: string) => Promise<void>) | null = null;
  failExec: ((sql: string) => unknown | null) | null = null;
  rejectAfterExec: ((sql: string) => unknown | null) | null = null;
  failFinalize: unknown = null;
  failFinalizeSql: string | null = null;
  closeCount = 0;
  closeError: unknown = null;

  constructor() {
    this.sqlite.exec("CREATE TABLE records (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
  }

  readonly raw: RawConnection = {
    execAsync: async (sql) => {
      this.events.push("exec:" + sql);
      await this.beforeExec?.(sql);
      const failure = this.failExec?.(sql);
      if (failure) throw failure;
      this.sqlite.exec(sql);
      const lostAck = this.rejectAfterExec?.(sql);
      if (lostAck) throw lostAck;
    },
    prepareAsync: async (sql) => {
      this.events.push("prepare:" + sql);
      const statement = this.sqlite.prepare(sql);
      return {
        executeAsync: async (...params: unknown[]) => {
          this.events.push("execute:" + sql);
          await this.beforeExecute?.(sql);
          const bindings =
            params.length === 1 &&
            (Array.isArray(params[0]) || (params[0] !== null && typeof params[0] === "object" && !(params[0] instanceof Uint8Array)))
              ? params[0]
              : params;
          const values = (Array.isArray(bindings) ? bindings : [bindings]) as SQLInputValue[];
          const isRead = statement.columns().length > 0 || /^\s*(SELECT|PRAGMA)\b/i.test(sql);
          const result = isRead ? undefined : statement.run(...values);
          return {
            lastInsertRowId: Number(result?.lastInsertRowid ?? 0),
            changes: Number(result?.changes ?? 0),
            getFirstAsync: async <T>() => {
              this.events.push("first:" + sql);
              await this.beforeRead?.("first", sql);
              return (statement.get(...values) as T | undefined) ?? null;
            },
            getAllAsync: async <T>() => {
              this.events.push("all:" + sql);
              await this.beforeRead?.("all", sql);
              return statement.all(...values) as T[];
            },
          };
        },
        finalizeAsync: async () => {
          this.events.push("finalize:" + sql);
          await this.beforeFinalize?.(sql);
          if (this.failFinalize && (!this.failFinalizeSql || this.failFinalizeSql === sql)) throw this.failFinalize;
        },
      };
    },
    closeAsync: async () => {
      this.closeCount += 1;
      this.events.push("close");
      if (this.closeError) throw this.closeError;
      this.sqlite.close();
    },
  };
}

// ─── 1. Web bundled Quran database ──────────────────────────────────────────

describe("web bundled Quran database", () => {
  const dbWithAyahs = (count: number | Error) => ({
    getFirstAsync: jest.fn(async () => {
      if (count instanceof Error) throw count;
      return { count };
    }),
    closeAsync: jest.fn(async () => undefined),
  });

  beforeEach(() => {
    mockImport.mockReset().mockResolvedValue(undefined);
    mockOpen.mockReset();
  });

  it("opens a complete stored database once and hands back that connection", async () => {
    const database = dbWithAyahs(6236);
    mockOpen.mockResolvedValue(database);
    await expect(openBundledDatabase("hafiz.db", () => true, 7)).resolves.toBe(database);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledWith("hafiz.db", { useNewConnection: true });
    expect(mockImport).not.toHaveBeenCalled();
    expect(database.closeAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["empty file", new Error("no such table: quran_text")],
    ["partial database", 1200],
    ["unreadable file", new Error("file is not a database")],
  ])("replaces %s after closing it and opens the copy", async (_name, stored) => {
    const first = dbWithAyahs(stored), copied = dbWithAyahs(6236);
    const order: string[] = [];
    mockOpen.mockResolvedValueOnce(first).mockResolvedValueOnce(copied);
    first.closeAsync.mockImplementation(async () => void order.push("close"));
    mockImport.mockImplementation(async () => void order.push("import"));
    await expect(openBundledDatabase("hafiz.db", () => true, 7)).resolves.toBe(copied);
    expect(order).toEqual(["close", "import"]);
    expect(mockImport).toHaveBeenCalledWith("hafiz.db", { assetId: 7, forceOverwrite: true });
    expect(mockOpen).toHaveBeenCalledTimes(2);
  });

  it("returns null on abandoned startup and surfaces copy failures without opening", async () => {
    mockOpen.mockResolvedValue(dbWithAyahs(0));
    await expect(openBundledDatabase("hafiz.db", () => false, 7)).resolves.toBeNull();
    expect(mockImport).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledTimes(1);

    mockOpen.mockClear();
    mockImport.mockRejectedValue(new Error("The asset is not a complete SQLite database"));
    await expect(openBundledDatabase("hafiz.db", () => true, 7)).rejects.toThrow("not a complete SQLite database");
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });
});

// ─── 2. Private SQLite connection owner ─────────────────────────────────────

describe("private SQLite connection owner", () => {
  let harness: SQLiteHarness;
  let owner: ReturnType<typeof createConnectionOwner>;
  const insert = (o: ReturnType<typeof createConnectionOwner>, key: string, value: number) =>
    o.database.runAsync("INSERT INTO records VALUES (?, ?)", key, value);
  const rows = (o: ReturnType<typeof createConnectionOwner>) =>
    o.database.getAllAsync<{ key: string; value: number }>("SELECT key, value FROM records ORDER BY key");

  beforeEach(() => {
    harness = new SQLiteHarness();
    owner = createConnectionOwner(harness.raw);
  });
  afterEach(async () => {
    await owner.close().catch(() => undefined);
  });

  test("W07 restore boundary: earlier write is seen by comparison, later write commits after replacement", async () => {
    await insert(owner, "local", 1);
    const earlier = insert(owner, "earlier", 2);
    const compared = deferred<string>(), resume = deferred<void>();
    let laterWrite: Promise<unknown> | null = null;
    const replacement = owner.database.withTransactionAsync(async (tx) => {
      const seen = await tx.getAllAsync<{ key: string }>("SELECT key FROM records ORDER BY key");
      compared.resolve(seen.map((r) => r.key).join(","));
      laterWrite = insert(owner, "later", 3);
      await resume.promise;
      await tx.runAsync("DELETE FROM records");
      await tx.runAsync("INSERT INTO records VALUES (?, ?)", "account", 9);
    });
    await earlier;
    expect(await compared.promise).toBe("earlier,local");
    resume.resolve();
    await replacement;
    await laterWrite;
    const commitIndex = harness.events.indexOf("exec:COMMIT");
    expect(commitIndex).toBeGreaterThan(0);
    expect(harness.events.findIndex((e, i) => i > commitIndex && e === "execute:INSERT INTO records VALUES (?, ?)")).toBeGreaterThan(commitIndex);
    expect(await rows(owner)).toEqual([{ key: "account", value: 9 }, { key: "later", value: 3 }]);
  });

  test("ordinary SQL errors release FIFO, reads hold FIFO through getAll and finalization, and close waits", async () => {
    await expect(owner.database.runAsync("INSERT INTO missing VALUES (1)")).rejects.toThrow();
    await insert(owner, "ok", 7);
    expect(await rows(owner)).toEqual([{ key: "ok", value: 7 }]);

    for (const stage of ["read", "finalize"] as const) {
      const h = new SQLiteHarness();
      const o = createConnectionOwner(h.raw);
      const g = gate();
      if (stage === "read") h.beforeRead = async (kind) => { if (kind === "all") await g.wait(); };
      else h.beforeFinalize = async (sql) => { if (sql.startsWith("SELECT")) await g.wait(); };
      const read = rows(o);
      await g.entered;
      const next = insert(o, "later", 2);
      await Promise.resolve();
      const close = o.close();
      expect(h.events).not.toContain("prepare:INSERT INTO records VALUES (?, ?)");
      expect(h.events).not.toContain("close");
      g.release();
      await Promise.all([read, next, close]);
      const finIdx = h.events.indexOf("finalize:SELECT key, value FROM records ORDER BY key");
      expect(finIdx).toBeLessThan(h.events.indexOf("prepare:INSERT INTO records VALUES (?, ?)"));
      expect(h.events.at(-1)).toBe("close");
    }
  });

  test("whole transaction reserves unrelated writes and rollback preserves outside write", async () => {
    const entered = deferred<void>(), release = deferred<void>();
    const tx = owner.database.withTransactionAsync(async (scope) => {
      await scope.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
      entered.resolve();
      await release.promise;
      throw new Error("rollback A");
    });
    await entered.promise;
    const outside = insert(owner, "B", 2);
    await Promise.resolve();
    expect(harness.events.filter((e) => e === "exec:BEGIN")).toHaveLength(1);
    release.resolve();
    await expect(tx).rejects.toThrow("rollback A");
    await outside;
    expect(await rows(owner)).toEqual([{ key: "B", value: 2 }]);
  });

  test.each(["caught", "unawaited"] as const)("%s scoped SQL error poisons and rolls back transaction", async (mode) => {
    await expect(
      owner.database.withTransactionAsync(async (scope) => {
        await scope.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
        const fail = scope.runAsync("INSERT INTO missing VALUES (1)");
        if (mode === "caught") await fail.catch(() => undefined);
      }),
    ).rejects.toThrow();
    expect(harness.events).toContain("exec:ROLLBACK");
    expect(await rows(owner)).toEqual([]);
  });

  test("prepared handles finalize before commit, retained scopes reject, and execute admitted before finalize completes", async () => {
    let command: DatabasePreparedCommand | undefined;
    let scopeRef: TransactionDatabase | undefined;
    await owner.database.withTransactionAsync(async (scope) => {
      scopeRef = scope;
      command = await scope.prepareAsync("INSERT INTO records VALUES (?, ?)");
      await command.executeAsync("A", 1);
    });
    expect(harness.events.indexOf("finalize:INSERT INTO records VALUES (?, ?)")).toBeLessThan(harness.events.indexOf("exec:COMMIT"));
    await expect(command?.executeAsync("B", 2)).rejects.toThrow();
    await expect(command?.finalizeAsync()).rejects.toThrow();
    await expect(scopeRef?.runAsync("SELECT 1")).rejects.toThrow();

    const execGate = gate();
    harness.beforeExecute = async () => execGate.wait();
    await owner.database.withTransactionAsync(async (scope) => {
      const cmd = await scope.prepareAsync("INSERT INTO records VALUES (?, ?)");
      const execute = cmd.executeAsync("C", 3);
      const finalize = cmd.finalizeAsync();
      await execGate.entered;
      execGate.release();
      await execute;
      await finalize;
    });
    expect(await rows(owner)).toEqual([{ key: "A", value: 1 }, { key: "C", value: 3 }]);
  });

  test("preserves frozen primary error across successful cleanup, finalize/rollback failures, and shared cleanup errors", async () => {
    const sole = Object.freeze(new Error("frozen callback"));
    await expect(owner.database.withTransactionAsync(async (tx) => {
      await tx.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
      throw sole;
    })).rejects.toBe(sole);
    expect(await rows(owner)).toEqual([]);

    const primary = Object.freeze(new Error("primary")), finErr = new Error("fin"), rbErr = new Error("rb");
    harness.failFinalize = finErr;
    harness.failFinalizeSql = "SELECT 1";
    harness.failExec = (s) => (s === "ROLLBACK" ? rbErr : null);
    await expect(owner.database.withTransactionAsync(async (scope) => {
      await scope.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
      await scope.prepareAsync("SELECT 1");
      throw primary;
    })).rejects.toMatchObject({ primaryError: primary, additionalErrors: [finErr, rbErr] });
    expect(primary.message).toBe("primary");

    // Unawaited explicit cleanup + independent callback error
    const h2 = new SQLiteHarness(), o2 = createConnectionOwner(h2.raw);
    const cleanupErr = Object.freeze(new Error("unawaited cleanup")), cbErr = Object.freeze(new Error("cb"));
    h2.failFinalize = cleanupErr;
    await expect(o2.database.withTransactionAsync(async (tx) => {
      const st = await tx.prepareAsync("SELECT 1");
      void st.finalizeAsync();
      throw cbErr;
    })).rejects.toMatchObject({ primaryError: cleanupErr, additionalErrors: [cbErr] });
    expect(h2.events.filter((e) => e === "exec:ROLLBACK")).toHaveLength(1);
    await o2.close().catch(() => {});

    // Shared cleanup error across explicit and automatic cleanup
    const h3 = new SQLiteHarness(), o3 = createConnectionOwner(h3.raw);
    await insert(o3, "existing", 1);
    const shared = Object.freeze(new Error("shared"));
    h3.failFinalize = shared;
    let sqlErr: unknown, observed: unknown;
    try {
      await o3.database.withTransactionAsync(async (tx) => {
        const exp = await tx.prepareAsync("INSERT INTO records VALUES (?, ?)");
        await tx.prepareAsync("SELECT 1");
        await exp.executeAsync("existing", 2).catch((e: unknown) => { sqlErr = e; });
        await exp.finalizeAsync().catch(() => {});
      });
    } catch (e) { observed = e; }
    expect(sqlErr).toMatchObject({ message: expect.stringContaining("UNIQUE constraint failed") });
    expect(observed).toMatchObject({ primaryError: sqlErr, additionalErrors: [shared, shared] });
    await o3.close().catch(() => {});
  });

  test.each(["caught", "unawaited", "propagated"] as const)(
    "%s explicit finalization retains cleanup error after SQL failure",
    async (mode) => {
      await insert(owner, "existing", 1);
      const finErr = Object.freeze(new Error("explicit fin failed"));
      harness.failFinalize = finErr;
      harness.failFinalizeSql = "INSERT INTO records VALUES (?, ?)";
      let sqlErr: unknown, observed: unknown;
      try {
        await owner.database.withTransactionAsync(async (tx) => {
          const st = await tx.prepareAsync("INSERT INTO records VALUES (?, ?)");
          await st.executeAsync("existing", 2).catch((e: unknown) => {
            sqlErr = e;
            if (e && typeof e === "object") Object.freeze(e);
          });
          const fin = st.finalizeAsync();
          if (mode === "caught") await fin.catch(() => {});
          else if (mode === "propagated") await fin;
        });
      } catch (e) { observed = e; }
      expect(sqlErr).toMatchObject({ message: expect.stringContaining("UNIQUE constraint failed") });
      expect(observed).toMatchObject({ primaryError: sqlErr, additionalErrors: [finErr] });
      expect(harness.events.filter((e) => e === "exec:ROLLBACK")).toHaveLength(1);
      await expect(insert(owner, "forbidden", 3)).rejects.toThrow();
      expect(harness.sqlite.prepare("SELECT key, value FROM records").all()).toEqual([{ key: "existing", value: 1 }]);
    },
  );

  test("quarantines on finalize failure, caches close promise, handles COMMIT failure, and retires cleanly", async () => {
    // Quarantine + single nonblocking fatal callback
    const notified: Error[] = [];
    const local = createConnectionOwner(harness.raw, (e) => { notified.push(e); throw new Error("observer failed"); });
    const finErr = new Error("cannot finalize"), finGate = gate();
    harness.beforeFinalize = async () => finGate.wait();
    harness.failFinalize = finErr;
    const first = insert(local, "A", 1);
    await finGate.entered;
    const queued = insert(local, "B", 2);
    finGate.release();
    await expect(first).rejects.toBe(finErr);
    await expect(queued).rejects.toThrow();
    await expect(insert(local, "C", 3)).rejects.toThrow();
    expect(notified).toEqual([finErr]);
    await local.close();

    // Caught explicit finalize failure in tx poisons & quarantines
    const hFin = new SQLiteHarness(), oFin = createConnectionOwner(hFin.raw);
    const expErr = new Error("explicit finalize failed");
    hFin.failFinalize = expErr;
    hFin.failFinalizeSql = "INSERT INTO records VALUES (?, ?)";
    await expect(oFin.database.withTransactionAsync(async (tx) => {
      const st = await tx.prepareAsync("INSERT INTO records VALUES (?, ?)");
      await st.executeAsync("A", 1);
      await st.finalizeAsync().catch(() => {});
    })).rejects.toBe(expErr);
    expect(hFin.events).toContain("exec:ROLLBACK");
    expect(hFin.events).not.toContain("exec:COMMIT");
    await expect(insert(oFin, "B", 2)).rejects.toThrow();
    expect(hFin.sqlite.prepare("SELECT count(*) AS count FROM records").get()).toEqual({ count: 0 });
    await oFin.close().catch(() => {});

    // Cached close promise after rejection
    const hClose = new SQLiteHarness(), oClose = createConnectionOwner(hClose.raw);
    const closeErr = new Error("close failed");
    hClose.closeError = closeErr;
    const c1 = oClose.close(), c2 = oClose.close();
    expect(c1).toBe(c2);
    await expect(c1).rejects.toBe(closeErr);
    await expect(oClose.close()).rejects.toBe(closeErr);
    expect(hClose.closeCount).toBe(1);

    // COMMIT failure rolls back once and keeps owner usable
    const hCommit = new SQLiteHarness(), oCommit = createConnectionOwner(hCommit.raw);
    const commitErr = Object.freeze(new Error("commit rejected"));
    hCommit.failExec = (s) => (s === "COMMIT" ? commitErr : null);
    await expect(
      oCommit.database.withTransactionAsync(async (tx) => {
        await tx.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
      }),
    ).rejects.toBe(commitErr);
    expect(hCommit.events.filter((e) => e === "exec:COMMIT")).toHaveLength(1);
    expect(hCommit.events.filter((e) => e === "exec:ROLLBACK")).toHaveLength(1);
    await insert(oCommit, "B", 2);
    expect(await rows(oCommit)).toEqual([{ key: "B", value: 2 }]);
    await oCommit.close();

    // Retirement rejects queued BEGIN while admitted callback settles before close
    const hRet = new SQLiteHarness(), oRet = createConnectionOwner(hRet.raw);
    const entered = deferred<void>(), release = deferred<void>();
    const active = oRet.reserveTransaction(async (scope) => {
      await scope.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    const queuedTx = oRet.reserveTransaction(async () => { throw new Error("must not run"); });
    oRet.retire();
    const newTx = oRet.reserveTransaction(async () => { throw new Error("must not run"); });
    const closing = oRet.close();
    release.resolve();
    await active;
    await expect(queuedTx).rejects.toThrow();
    await expect(newTx).rejects.toThrow();
    await closing;
    expect(hRet.events.indexOf("exec:COMMIT")).toBeLessThan(hRet.events.indexOf("close"));
    expect(hRet.events.filter((e) => e === "exec:BEGIN")).toHaveLength(1);
  });

  test.each(["failed before BEGIN", "BEGIN succeeded but ack failed"] as const)(
    "%s never replays or calls callback and rejects queued SQL before close",
    async (scenario) => {
      const h = new SQLiteHarness(), local = createConnectionOwner(h.raw);
      const beginGate = gate(), failure = new Error(scenario);
      h.beforeExec = async (s) => { if (s === "BEGIN") await beginGate.wait(); };
      if (scenario === "failed before BEGIN") h.failExec = (s) => (s === "BEGIN" ? failure : null);
      else h.rejectAfterExec = (s) => (s === "BEGIN" ? failure : null);
      let calls = 0;
      const tx = local.database.withTransactionAsync(async () => { calls += 1; });
      await beginGate.entered;
      const queued = local.database.getFirstAsync("SELECT 1");
      beginGate.release();
      await expect(tx).rejects.toBe(failure);
      await expect(queued).rejects.toThrow();
      expect(calls).toBe(0);
      expect(h.events.filter((e) => e === "exec:BEGIN")).toHaveLength(1);
      await local.close();
      expect(h.events.indexOf("close")).toBeGreaterThan(h.events.indexOf("exec:BEGIN"));
    },
  );
});

// ─── 3. Database bridge connection ──────────────────────────────────────────

describe("database bridge connection", () => {
  const flush = () => flushMicrotasks(80);
  function fixture() {
    const h = new SQLiteHarness();
    const owner = createConnectionOwner(h.raw);
    const releases: (() => void)[] = [];
    const responses: DbResponseMessage[] = [];
    const sent: DbMessage[] = [];
    const clients: ReturnType<typeof createDatabaseBridgeClient>[] = [];
    const disconnected: Error[] = [];
    let serial = 0, deliverReplies = true, failRenew = false;
    const host = createDatabaseBridgeHost(owner, {
      hostId: "host-gen", isActive: () => true, uniqueId: () => "token-" + ++serial,
      postMessage(message) {
        if (message.type !== "response") throw new Error("Unexpected host message");
        responses.push(message);
        if (deliverReplies) for (const c of clients) c.handleResponse(message);
        return true;
      },
    });
    const pending = new Set<Promise<void>>();
    const receive = (value: unknown) => {
      const msg = decodeDbMessage(value);
      if (msg?.type !== "request") return;
      const work = host.handleRequest(msg);
      pending.add(work);
      void work.finally(() => pending.delete(work));
    };
    const client = (tabId: string) => {
      const c = createDatabaseBridgeClient({
        tabId, hostId: "host-gen", isActive: () => true, uniqueId: () => "req-" + ++serial,
        onDisconnect: (e) => disconnected.push(e),
        postMessage(message) {
          sent.push(message);
          if (message.type === "request" && message.operation === "renew" && failRenew) {
            c.handleResponse({ type: "response", version: DB_BRIDGE_VERSION, requestId: message.requestId, fromTabId: "host-gen", targetTabId: tabId, ok: false, error: "renew rejected" });
          } else receive(message);
          return true;
        },
      });
      clients.push(c);
      return c;
    };
    const submit = (data: Record<string, unknown>) => {
      const req = { type: "request", version: DB_BRIDGE_VERSION, requestId: "manual-" + ++serial, fromTabId: "manual-client", targetTabId: "host-gen", ...data };
      receive(req);
      return req.requestId;
    };
    const reply = (id: string) => responses.find((r) => r.requestId === id);
    const begin = async (nonce = "nonce") => {
      const id = submit({ operation: "begin", nonce });
      await flush();
      expect(reply(id)?.ok).toBe(true);
      return { nonce, token: (reply(id)?.result as { token: string }).token };
    };
    const gateOp = (kind: "execute" | "exec", sql: string) => {
      const g = gate();
      releases.push(g.release);
      if (kind === "execute") h.beforeExecute = async (s) => { if (s === sql) await g.wait(); };
      else h.beforeExec = async (s) => { if (s === sql) await g.wait(); };
      return g;
    };
    return {
      h, sqlite: h.sqlite, owner, host, client, responses, sent, disconnected, submit, reply, begin,
      gateExecute: (sql: string) => gateOp("execute", sql),
      gateExec: (sql: string) => gateOp("exec", sql),
      set failExec(fn: (sql: string) => unknown) { h.failExec = fn; },
      set deliverReplies(v: boolean) { deliverReplies = v; },
      set failRenew(v: boolean) { failRenew = v; },
      events: h.events,
      hold() { const d = deferred<void>(); releases.push(d.resolve); return d; },
      rows: () => owner.database.getAllAsync<{ key: string; value: number }>("SELECT key, value FROM records ORDER BY key"),
      async close() {
        releases.forEach((r) => r());
        clients.forEach((c) => c.retire());
        host.retire(new Error("test cleanup"));
        await Promise.allSettled([...pending]);
        await owner.close();
      },
    };
  }

  let cur: ReturnType<typeof fixture>;
  beforeEach(() => { cur = fixture(); });
  afterEach(async () => { await cur.close(); jest.restoreAllMocks(); jest.useRealTimers(); });

  test("isolates concurrent clients, drains virtual prepared commands, and blocks legacy/wrong-version SQL", async () => {
    const a = cur.client("A"), b = cur.client("B");
    const entered = deferred<void>(), release = cur.hold();
    const work = a.database.withTransactionAsync(async (tx) => {
      await tx.runAsync("INSERT INTO records VALUES (?, ?)", "A", 1);
      entered.resolve();
      await release.promise;
      throw new Error("cancel A");
    });
    const rejected = expect(work).rejects.toThrow("cancel A");
    await entered.promise;
    const outside = b.database.runAsync("INSERT INTO records VALUES (?, ?)", "B", 2);
    await flush();
    expect(cur.sqlite.prepare("SELECT count(*) AS count FROM records").get()).toEqual({ count: 1 });
    release.resolve();
    await rejected;
    await outside;
    expect(await cur.rows()).toEqual([{ key: "B", value: 2 }]);

    let retained: TransactionDatabase | undefined;
    await a.database.withTransactionAsync(async (tx) => {
      retained = tx;
      const cmd = await tx.prepareAsync("INSERT INTO records VALUES (?, ?)");
      const writing = cmd.executeAsync(["prepared", 3]);
      await cmd.finalizeAsync();
      await expect(cmd.executeAsync("too-late", 4)).rejects.toThrow();
      await writing;
    });
    await expect(retained?.execAsync("DELETE FROM records")).rejects.toThrow();
    expect(await cur.rows()).toEqual([{ key: "B", value: 2 }, { key: "prepared", value: 3 }]);

    const eventsBefore = cur.events.length;
    const base = { type: "request", version: DB_BRIDGE_VERSION, requestId: "legacy", fromTabId: "old", targetTabId: "host-gen", operation: "exec", source: "BEGIN", params: [] };
    expect(decodeDbMessage({ ...base, version: undefined })).toBeNull();
    expect(decodeDbMessage({ ...base, version: DB_BRIDGE_VERSION + 1 })).toBeNull();
    cur.submit({ ...base, version: undefined });
    cur.submit({ ...base, version: 2 });
    await flush();
    expect(cur.events.length).toBe(eventsBefore);
  });

  test("keeps owner SQL failure authoritative after commit admission and enforces nonce cancellation & token ownership", async () => {
    const tx = await cur.begin();
    cur.sqlite.exec("INSERT INTO records VALUES ('existing', 1)");
    const g = cur.gateExecute("INSERT INTO records VALUES (?, ?)");
    const write = cur.submit({ operation: "run", source: "INSERT INTO records VALUES (?, ?)", params: ["existing", 2], transaction: tx });
    await g.entered;
    const commit = cur.submit({ operation: "commit", ...tx });
    await flush();
    expect(cur.reply(commit)).toBeUndefined();
    g.release();
    await flush();
    expect([cur.reply(write)?.ok, cur.reply(commit)?.ok]).toEqual([false, false]);
    expect(cur.events).toContain("exec:ROLLBACK");
    expect(cur.events).not.toContain("exec:COMMIT");
    expect(await cur.rows()).toEqual([]);

    // Nonce cancellation prevents queued BEGIN
    cur.h.beforeExecute = null;
    const entered = deferred<void>(), rel = cur.hold();
    const local = cur.owner.database.withTransactionAsync(async () => { entered.resolve(); await rel.promise; });
    await entered.promise;
    const beginReq = cur.submit({ operation: "begin", nonce: "waiting" });
    cur.submit({ operation: "cancel", nonce: "waiting" });
    await flush();
    rel.resolve();
    await local;
    await flush();
    expect(cur.reply(beginReq)?.ok).toBe(false);
    expect(cur.events.filter((e) => e === "exec:BEGIN")).toHaveLength(2);

    // Client identity & token isolation
    const tx2 = await cur.begin("own");
    for (const data of [{ operation: "commit", ...tx2, fromTabId: "intruder" }, { operation: "renew", ...tx2, token: "old-token" }]) {
      const id = cur.submit(data);
      await flush();
      expect(cur.reply(id)?.ok).toBe(false);
    }
    const okCommit = cur.submit({ operation: "commit", ...tx2 });
    await flush();
    expect(cur.reply(okCommit)?.ok).toBe(true);
  });

  test.each(["renew", "commit", "sql"] as const)("expired %s cannot revive lease before timer runs", async (op) => {
    jest.useFakeTimers();
    const tx = await cur.begin();
    jest.setSystemTime(Date.now() + 60_001);
    const id = op === "sql"
      ? cur.submit({ operation: "run", source: "INSERT INTO records VALUES ('late', 1)", params: [], transaction: tx })
      : cur.submit({ operation: op, ...tx });
    await flush();
    expect(cur.reply(id)?.ok).toBe(false);
    expect(cur.events).toContain("exec:ROLLBACK");
    expect(cur.events).not.toContain("exec:COMMIT");
  });

  test("handles lease renewal, queued BEGIN expiry, cleanup receipts, and expired admitted SQL", async () => {
    jest.useFakeTimers();
    const timers = jest.spyOn(globalThis, "setTimeout");
    const tx = await cur.begin("r1");
    const staleTimer = timers.mock.calls[0][0];
    await jest.advanceTimersByTimeAsync(45_000);
    const renewed = cur.submit({ operation: "renew", ...tx });
    await flush();
    expect(cur.reply(renewed)?.ok).toBe(true);
    await jest.advanceTimersByTimeAsync(15_001);
    if (typeof staleTimer === "function") staleTimer();
    await flush();
    expect(cur.events).not.toContain("exec:ROLLBACK");
    await jest.advanceTimersByTimeAsync(45_000);
    await flush();
    expect(cur.events).toContain("exec:ROLLBACK");

    // Queued BEGIN expires from receipt time
    const entered = deferred<void>(), rel = cur.hold();
    const beginsBefore = cur.events.filter((e) => e === "exec:BEGIN").length;
    const local = cur.owner.database.withTransactionAsync(async () => { entered.resolve(); await rel.promise; });
    await entered.promise;
    const qId = cur.submit({ operation: "begin", nonce: "queued-expired" });
    jest.setSystemTime(Date.now() + 60_001);
    rel.resolve();
    await local;
    await flush();
    expect(cur.reply(qId)?.ok).toBe(false);
    expect(cur.events.filter((e) => e === "exec:BEGIN")).toHaveLength(beginsBefore + 1);

    // Cleanup outcome stays ok when expired admitted SQL fails
    cur.sqlite.exec("INSERT INTO records VALUES ('existing', 1)");
    const txExp = await cur.begin("exp-sql");
    const g = cur.gateExecute("INSERT INTO records VALUES (?, ?)");
    const write = cur.submit({ operation: "run", source: "INSERT INTO records VALUES (?, ?)", params: ["existing", 2], transaction: txExp });
    await g.entered;
    jest.setSystemTime(Date.now() + 60_001);
    const ren = cur.submit({ operation: "renew", ...txExp });
    await flush();
    expect(cur.reply(ren)?.ok).toBe(false);
    g.release();
    await flush();
    expect(cur.reply(write)?.ok).toBe(false);
    const cl = cur.submit({ operation: "rollback", ...txExp });
    await flush();
    expect(cur.reply(cl)?.ok).toBe(true);
    cur.h.beforeExecute = null;

    // Evicted & expired cleanup receipts return unknown
    const first = await cur.begin("receipt-0");
    cur.submit({ operation: "cancel", nonce: first.nonce });
    await flush();
    let last = first;
    for (let i = 1; i <= 64; i++) {
      last = await cur.begin("receipt-" + i);
      cur.submit({ operation: "cancel", nonce: last.nonce });
      await flush();
    }
    const forgotten = cur.submit({ operation: "rollback", ...first });
    const known = cur.submit({ operation: "rollback", ...last });
    await flush();
    expect(cur.reply(forgotten)).toMatchObject({ ok: false, error: expect.stringContaining("no longer known") });
    expect(cur.reply(known)?.ok).toBe(true);

    jest.setSystemTime(Date.now() + 60_001);
    const expired = cur.submit({ operation: "rollback", ...last });
    await flush();
    expect(cur.reply(expired)).toMatchObject({ ok: false, error: expect.stringContaining("no longer known") });
  });

  test("handles host retirement, held commit join, rollback failure quarantine, and remote SQL rollback", async () => {
    // Retirement aborts active reservation & releases FIFO
    const tx = await cur.begin();
    cur.submit({ operation: "run", source: "INSERT INTO records VALUES ('A', 1)", params: [], transaction: tx });
    await flush();
    cur.host.retire(new Error("page hidden"));
    await flush();
    expect(cur.events).toContain("exec:ROLLBACK");
    await cur.owner.database.runAsync("INSERT INTO records VALUES ('B', 2)");
    expect(await cur.rows()).toEqual([{ key: "B", value: 2 }]);

    // Retirement after commit admission joins real commit without concurrent rollback
    const f2 = fixture();
    try {
      const tx2 = await f2.begin();
      const g = f2.gateExec("COMMIT");
      f2.submit({ operation: "commit", ...tx2 });
      await g.entered;
      f2.host.retire(new Error("page hidden"));
      f2.owner.retire();
      const close = f2.owner.close();
      await flush();
      expect(f2.events).not.toContain("exec:ROLLBACK");
      expect(f2.events).not.toContain("close");
      g.release();
      await close;
      expect(f2.events).not.toContain("exec:ROLLBACK");
      expect(f2.events.at(-1)).toBe("close");
    } finally { await f2.close().catch(() => {}); }

    // Cleanup during held commit waits without concurrent rollback
    const f3 = fixture();
    try {
      const tx3 = await f3.begin();
      const g = f3.gateExec("COMMIT");
      const commit = f3.submit({ operation: "commit", ...tx3 });
      await g.entered;
      const cleanup = f3.submit({ operation: "rollback", ...tx3 });
      await flush();
      expect(f3.reply(cleanup)).toBeUndefined();
      expect(f3.events).not.toContain("exec:ROLLBACK");
      g.release();
      await flush();
      expect(f3.reply(commit)?.ok).toBe(true);
      expect(f3.reply(cleanup)).toMatchObject({ ok: false, error: "Database transaction did not roll back" });
      expect(f3.events.filter((e) => e === "exec:COMMIT")).toHaveLength(1);
    } finally { await f3.close(); }

    // Actual rollback failure quarantines owner
    const f4 = fixture();
    try {
      const tx4 = await f4.begin();
      f4.failExec = (s) => (s === "ROLLBACK" ? new Error("raw rollback failed") : null);
      const cl = f4.submit({ operation: "rollback", ...tx4 });
      await flush();
      expect(f4.reply(cl)).toMatchObject({ ok: false, error: expect.stringContaining("additional database cleanup failed") });
      await expect(f4.owner.database.runAsync("INSERT INTO records VALUES ('forbidden', 1)")).rejects.toThrow();
      expect(f4.events).not.toContain("prepare:INSERT INTO records VALUES ('forbidden', 1)");
    } finally { await f4.close(); }
  });

  test("handles heartbeats during drain, heartbeat failure cancellation, lost commit ack, and remote caught/unawaited rollback", async () => {
    // Heartbeats during drain
    jest.useFakeTimers();
    const c1 = cur.client("A");
    const gExec = cur.gateExecute("INSERT INTO records VALUES ('A', 1)");
    const w1 = c1.database.withTransactionAsync(async (tx) => { void tx.runAsync("INSERT INTO records VALUES ('A', 1)"); });
    await gExec.entered;
    await jest.advanceTimersByTimeAsync(45_000);
    expect(cur.sent.filter((m) => m.type === "request" && m.operation === "renew")).toHaveLength(3);
    expect(cur.events).not.toContain("exec:ROLLBACK");
    gExec.release();
    await w1;
    expect(await cur.rows()).toEqual([{ key: "A", value: 1 }]);
    cur.h.beforeExecute = null;

    // Heartbeat failure rejects held callback & cancels nonce
    cur.failRenew = true;
    const entered = deferred<void>();
    const w2 = c1.database.withTransactionAsync(async (tx) => {
      await tx.runAsync("INSERT INTO records VALUES ('B', 2)");
      entered.resolve();
      await new Promise(() => {});
    });
    const rej2 = expect(w2).rejects.toThrow("renew rejected");
    await entered.promise;
    await jest.advanceTimersByTimeAsync(15_000);
    await rej2;
    await flush();
    expect(cur.sent.some((m) => m.type === "request" && m.operation === "cancel")).toBe(true);
    expect(cur.events).toContain("exec:ROLLBACK");
    expect(await cur.rows()).toEqual([{ key: "A", value: 1 }]);
    cur.failRenew = false;

    // Lost commit ack times out with 1 commit and no replay
    const fLost = fixture();
    try {
      const cLost = fLost.client("A");
      const ent = deferred<void>(), rel = fLost.hold();
      const wLost = cLost.database.withTransactionAsync(async (tx) => {
        await tx.runAsync("INSERT INTO records VALUES ('A', 1)");
        ent.resolve();
        await rel.promise;
      });
      const rejLost = expect(wLost).rejects.toThrow("Database request timed out");
      await ent.promise;
      fLost.deliverReplies = false;
      rel.resolve();
      await flush();
      expect(fLost.events.filter((e) => e === "exec:COMMIT")).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(60_000);
      await rejLost;
      expect(fLost.disconnected).toHaveLength(1);
      expect(fLost.events.filter((e) => e === "exec:BEGIN")).toHaveLength(1);
      expect(await fLost.rows()).toEqual([{ key: "A", value: 1 }]);
    } finally { await fLost.close(); }

    jest.useRealTimers();
    for (const mode of ["caught", "unawaited"] as const) {
      const fMode = fixture();
      try {
        const cMode = fMode.client("A");
        const gRb = fMode.gateExec("ROLLBACK");
        let observed: unknown, settled = false;
        const w = cMode.database.withTransactionAsync(async (tx) => {
          await tx.runAsync("INSERT INTO records VALUES ('A', 1)");
          const inv = tx.runAsync("INSERT INTO missing VALUES (1)");
          if (mode === "caught") await inv.catch(() => {});
        }).catch((e: unknown) => { observed = e; }).finally(() => { settled = true; });
        await gRb.entered;
        await flush();
        expect(settled).toBe(false);
        gRb.release();
        await w;
        expect(String(observed)).toContain("no such table: missing");
        expect(observed).not.toHaveProperty("additionalErrors");
        expect(await fMode.rows()).toEqual([]);
      } finally { await fMode.close(); }
    }
  });
});

// ─── 4. Expo SQLite web worker lifecycle ────────────────────────────────────

describe("installed Expo SQLite web worker lifecycle", () => {
  const workerPath = path.join(process.cwd(), "node_modules/expo-sqlite/web/worker.ts");
  const workerJavaScript = ts.transpileModule(fs.readFileSync(workerPath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;

  type WorkerReply = { id: number; error: Error | null; result: unknown };
  type FetchedAsset = { ok: boolean; statusText: string; body: ReadableStream<Uint8Array> | null };
  const sameBytes = (a: Uint8Array | undefined, b: Uint8Array) => a !== undefined && Buffer.from(a).equals(Buffer.from(b));

  function sqliteImage(pages: number, pageSize = 4096): Uint8Array {
    const image = new Uint8Array(pages * pageSize);
    for (let i = 0; i < image.length; i++) image[i] = (i * 31 + 7) & 255;
    image.set(new TextEncoder().encode("SQLite format 3\u0000"));
    const view = new DataView(image.buffer);
    view.setUint16(16, pageSize);
    view.setUint32(24, 5);
    view.setUint32(28, pages);
    view.setUint32(92, 5);
    return image;
  }

  const asset = (bytes: Uint8Array, chunkBytes = 70_001): FetchedAsset => {
    let offset = 0;
    return {
      ok: true, statusText: "OK",
      body: new ReadableStream({
        pull(c) {
          if (offset >= bytes.length) return c.close();
          c.enqueue(bytes.subarray(offset, (offset += chunkBytes)));
        },
      }),
    };
  };

  function createFileStore(events: string[], writeResult = 0) {
    const files = new Map<string, Uint8Array>(), open = new Map<number, string>();
    return {
      files,
      jAccess: (p: string, _f: number, out: DataView) => out.setInt32(0, files.has(p) ? 1 : 0, true),
      jOpen: (p: string, id: number) => { events.push(`file.open:${p}`); if (!files.has(p)) files.set(p, new Uint8Array(0)); open.set(id, p); return 0; },
      jTruncate: (id: number, size: number) => { events.push(`file.truncate:${size}`); files.set(open.get(id)!, files.get(open.get(id)!)!.slice(0, size)); return 0; },
      jWrite: (id: number, data: Uint8Array, offset: number) => {
        events.push(`file.write:${offset}:${data.byteLength}`);
        if (writeResult !== 0) return writeResult;
        const p = open.get(id)!;
        const next = new Uint8Array(Math.max(files.get(p)!.length, offset + data.byteLength));
        next.set(files.get(p)!);
        next.set(data, offset);
        files.set(p, next);
        return 0;
      },
      jSync: () => { events.push("file.sync"); return 0; },
      jClose: (id: number) => { events.push("file.close"); open.delete(id); return 0; },
      jDelete: (p: string) => { events.push(`file.delete:${p}`); files.delete(p); return 0; },
    };
  }

  function createHarness(opts: {
    persistentCreate?: (...args: unknown[]) => Promise<{ close: () => unknown; jAccess?: (...a: unknown[]) => unknown }>;
    memoryCreate?: (...args: unknown[]) => Promise<{ close: () => unknown }>;
    fetchImpl?: (url: string) => Promise<FetchedAsset>;
    decompression?: boolean;
    writeResult?: number;
  } = {}) {
    const events: string[] = [], fetched: string[] = [], replies: WorkerReply[] = [], openCalls: { args: unknown[]; pointer: number }[] = [];
    const store = createFileStore(events, opts.writeResult);
    let nextPointer = 10, factoryCalls = 0;
    const sqlite3 = {
      vfs_register: (vfs: unknown) => events.push(vfs === null ? "vfs.register.null" : "vfs.register"),
      open_v2: async (...args: unknown[]) => { const pointer = nextPointer++; openCalls.push({ args, pointer }); events.push(`sqlite.open:${pointer}`); return pointer; },
      close: async (p: number) => { events.push(`sqlite.close:${p}`); return 0; },
      next_stmt: (_db: number, prev: number | null) => (prev == null ? 71 : 0),
      finalize: async (p: number) => { events.push(`sqlite.finalize:${p}`); return 0; },
      exec: async (p: number, sql: string) => events.push(`sqlite.exec:${p}:${sql}`),
      deserialize: async () => {},
      backup: async () => {},
      statements: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ value: 71 }), return: async () => ({ done: true }) }) }),
      update_hook: () => {},
    };
    const imports: Record<string, unknown> = {
      "./SQLAction": { createSQLAction: (v: unknown) => v },
      "./SQLiteOptions": {
        SQLiteOptions: class {
          enableChangeListener: boolean; useNewConnection: boolean; finalizeUnusedStatementsBeforeClosing: boolean;
          constructor(o: { enableChangeListener?: boolean; useNewConnection?: boolean; finalizeUnusedStatementsBeforeClosing?: boolean } = {}) {
            this.enableChangeListener = o.enableChangeListener ?? false;
            this.useNewConnection = o.useNewConnection ?? false;
            this.finalizeUnusedStatementsBeforeClosing = o.finalizeUnusedStatementsBeforeClosing ?? true;
          }
          equals(o: { enableChangeListener?: boolean; useNewConnection?: boolean; finalizeUnusedStatementsBeforeClosing?: boolean }) {
            return this.enableChangeListener === o.enableChangeListener && this.useNewConnection === o.useNewConnection && this.finalizeUnusedStatementsBeforeClosing === o.finalizeUnusedStatementsBeforeClosing;
          }
        },
      },
      "./WorkerChannel": { sendWorkerResult: (r: WorkerReply) => { replies.push(r); events.push(`reply:${r.id}`); } },
      "./wa-sqlite/AccessHandlePoolVFS": {
        AccessHandlePoolVFS: { create: async (...a: unknown[]) => { events.push("persistent.create"); return opts.persistentCreate ? opts.persistentCreate(...a) : { ...store, close: async () => events.push("persistent.close") }; } },
      },
      "./wa-sqlite/MemoryVFS": {
        MemoryVFS: { create: async (...a: unknown[]) => { events.push("memory.create"); return opts.memoryCreate ? opts.memoryCreate(...a) : { close: async () => events.push("memory.close") }; } },
      },
      "./wa-sqlite/sqlite-api": { Factory: (m: { sqlite3: unknown }) => m.sqlite3 },
      "./wa-sqlite/sqlite-constants": { SQLITE_ROW: 100, SQLITE_DONE: 101, SQLITE_OK: 0, SQLITE_OPEN_READWRITE: 2, SQLITE_OPEN_CREATE: 4, SQLITE_OPEN_MAIN_DB: 256, SQLITE_INTEGER: 1, SQLITE_FLOAT: 2, SQLITE_TEXT: 3, SQLITE_BLOB: 4, SQLITE_NULL: 5 },
      "./wa-sqlite/wa-sqlite": async () => { factoryCalls += 1; events.push("wasm.init"); return { sqlite3 }; },
      "./wa-sqlite/wa-sqlite.wasm": { default: {} },
    };
    const self: { onmessage: ((event: unknown) => Promise<void>) | null } = { onmessage: null };
    const module = { exports: {} };
    vm.runInNewContext(workerJavaScript, {
      exports: module.exports, module, require: (s: string) => { if (!(s in imports)) throw new Error(`Unexpected import: ${s}`); return imports[s]; },
      self, fetch: async (u: string) => { fetched.push(u); return opts.fetchImpl ? opts.fetchImpl(u) : asset(sqliteImage(2)); },
      ...(opts.decompression ? { DecompressionStream } : {}),
      DataView, ArrayBuffer, Uint8Array, BigInt, Number, Map, Set, Promise, Error, console,
    }, { filename: workerPath });
    return {
      events, replies, openCalls, sqlite3, files: store.files, fetched,
      get factoryCalls() { return factoryCalls; },
      dispatch: (type: string, data: Record<string, unknown>, id = replies.length + 1) => self.onmessage!({ data: { id, type, data } }),
      reply: (id: number) => replies.find((r) => r.id === id),
    };
  }

  const open = (id: number, databasePath = `db-${id}.sqlite`) => ({ nativeDatabaseId: id, databasePath, options: {} });
  const importAsset = (assetDatabasePath = "/assets/quran.db", forceOverwrite = true) => ({ databasePath: "synthetic.sqlite", assetDatabasePath, forceOverwrite });

  test("WASM constraint fixture leaves handle usable for retry", () => {
    execFileSync(process.execPath, [path.join(process.cwd(), "tests/fixtures/sqlite-constraint.mjs")]);
  });

  test("serializes concurrent first opens, retries VFS init failure, and respects finalize/close/reopen ordering", async () => {
    // Concurrent opens share 1 WASM/VFS init
    const g = deferred<void>(), started = deferred<void>();
    let poolCount = 0;
    const h1 = createHarness({ persistentCreate: async () => { poolCount++; started.resolve(); await g.promise; return { close: async () => {}, jAccess: async () => {} }; } });
    const f = h1.dispatch("open", open(1), 1), s = h1.dispatch("open", open(2), 2);
    await started.promise;
    expect([h1.factoryCalls, poolCount, h1.openCalls.length]).toEqual([1, 1, 0]);
    g.resolve();
    await Promise.all([f, s]);
    expect(h1.replies.map((r) => r.id)).toEqual([1, 2]);
    expect(h1.openCalls).toHaveLength(2);
    expect(h1.events.filter((e) => e === "memory.create")).toHaveLength(1);

    // Retry after VFS creation failure
    let attempts = 0;
    const h2 = createHarness({ persistentCreate: async () => { if (++attempts === 1) throw new Error("first VFS failed"); return { close: async () => {}, jAccess: async () => {} }; } });
    await h2.dispatch("open", open(1), 1);
    expect(h2.reply(1)?.error?.message).toContain("first VFS failed");
    await h2.dispatch("open", open(2), 2);
    expect(h2.reply(2)?.error).toBeFalsy();
    expect([attempts, h2.openCalls.length]).toEqual([2, 1]);

    // Finalize -> SQL close -> persistent close -> memory close -> reply; keeps VFS alive while another DB open
    const h3 = createHarness();
    await h3.dispatch("open", open(1), 1);
    await h3.dispatch("open", open(2), 2);
    h3.events.length = 0;
    await h3.dispatch("close", { nativeDatabaseId: 1 }, 3);
    expect(h3.events).not.toContain("persistent.close");
    await h3.dispatch("close", { nativeDatabaseId: 2 }, 4);
    expect(h3.events.slice(-5)).toEqual(["sqlite.finalize:71", "sqlite.close:11", "persistent.close", "memory.close", "reply:4"]);
    await h3.dispatch("open", open(3), 5);
    expect([h3.reply(5)?.error, h3.factoryCalls]).toEqual([null, 2]);

    // Preserves finalizeUnusedStatementsBeforeClosing: false
    const h4 = createHarness();
    await h4.dispatch("open", { ...open(1), options: { finalizeUnusedStatementsBeforeClosing: false } }, 1);
    await h4.dispatch("close", { nativeDatabaseId: 1 }, 2);
    expect(h4.events).not.toContain("sqlite.finalize:71");
    expect(h4.events).toContain("sqlite.close:10");
  });

  test("holds close reply and queued reopen during VFS retirement, held finalize/SQL close, and import cleanup", async () => {
    // Held persistent.close blocks reply and reopen
    const g = deferred<void>(), closeStarted = deferred<void>();
    let closeCount = 0;
    const h1 = createHarness({
      persistentCreate: async () => ({
        close: async () => { if (++closeCount === 1) { closeStarted.resolve(); await g.promise; } h1.events.push("persistent.close"); },
        jAccess: async () => {},
      }),
    });
    await h1.dispatch("open", open(1), 1);
    const closeW = h1.dispatch("close", { nativeDatabaseId: 1 }, 2);
    await closeStarted.promise;
    expect(h1.reply(2)).toBeUndefined();
    const reopenW = h1.dispatch("open", open(2), 3);
    expect(h1.openCalls).toHaveLength(1);
    g.resolve();
    await Promise.all([closeW, reopenW]);
    expect([h1.reply(2)?.error, h1.reply(3)?.error, h1.openCalls.length, h1.factoryCalls]).toEqual([null, null, 2, 2]);

    // Held finalize & SQL close
    const h2 = createHarness();
    await h2.dispatch("open", open(1), 1);
    const fStart = deferred<void>(), fEnd = deferred<void>(), cStart = deferred<void>(), cEnd = deferred<void>();
    h2.sqlite3.finalize = async () => { fStart.resolve(); await fEnd.promise; return 0; };
    h2.sqlite3.close = async () => { cStart.resolve(); await cEnd.promise; return 0; };
    const cw = h2.dispatch("close", { nativeDatabaseId: 1 }, 2);
    await fStart.promise;
    expect(h2.events).not.toContain("persistent.close");
    fEnd.resolve();
    await cStart.promise;
    expect(h2.reply(2)).toBeUndefined();
    cEnd.resolve();
    await cw;
    expect(h2.events).toContain("persistent.close");

    // Import + idle cleanup completes before queued open
    const iStart = deferred<void>(), iDone = deferred<void>();
    const h3 = createHarness({ fetchImpl: async () => { iStart.resolve(); await iDone.promise; return asset(sqliteImage(2)); } });
    const imp = h3.dispatch("importAssetDatabase", importAsset("synthetic://asset"), 1);
    await iStart.promise;
    const op = h3.dispatch("open", open(2), 2);
    expect([h3.openCalls.length, h3.reply(1)]).toEqual([0, undefined]);
    iDone.resolve();
    await Promise.all([imp, op]);
    expect(h3.events.indexOf("persistent.close")).toBeLessThan(h3.events.indexOf("reply:1"));
    expect(h3.events.lastIndexOf("wasm.init")).toBeGreaterThan(h3.events.indexOf("reply:1"));
  });

  test.each(["SQL close", "statement finalize", "persistent VFS close", "memory VFS sync close"] as const)(
    "quarantines worker on %s failure",
    async (kind) => {
      const h = createHarness({
        persistentCreate: kind === "persistent VFS close" ? async () => ({ close: async () => { throw new Error("pool close failed"); }, jAccess: async () => {} }) : undefined,
        memoryCreate: kind === "memory VFS sync close" ? async () => ({ close: () => { throw new Error("memory close failed"); } }) : undefined,
      });
      if (kind === "memory VFS sync close") {
        await h.dispatch("importAssetDatabase", importAsset("synthetic://asset"), 1);
        expect(h.reply(1)?.error?.message).toContain("SQLite worker cleanup failed:");
        await h.dispatch("open", open(2), 2);
        expect(h.reply(2)?.error?.message).toContain("memory close failed");
        expect(h.factoryCalls).toBe(1);
        return;
      }
      await h.dispatch("open", open(1), 1);
      if (kind === "SQL close") h.sqlite3.close = async () => { throw new Error("SQL close failed"); };
      if (kind === "statement finalize") h.sqlite3.finalize = async () => { throw new Error("stmt finalize failed"); };
      await h.dispatch("close", { nativeDatabaseId: 1 }, 2);
      expect(h.reply(2)?.error?.message).toContain("SQLite worker cleanup failed:");
      await h.dispatch("exec", { nativeDatabaseId: 1, source: "SELECT 1" }, 3);
      expect(h.reply(3)?.error?.message).toContain("SQLite worker cleanup failed:");
      await h.dispatch("open", open(2), 4);
      expect(h.reply(4)?.error?.message).toContain("SQLite worker cleanup failed:");
      expect(h.factoryCalls).toBe(1);
    },
  );

  test("imports database in 1MB chunks header-last, validates completeness, handles gzip fallback, and guards existing/open DBs", async () => {
    const img = sqliteImage(600);
    const h = createHarness({ fetchImpl: async () => asset(img) });
    await h.dispatch("importAssetDatabase", importAsset(), 1);
    expect(h.reply(1)?.error).toBeFalsy();
    expect(sameBytes(h.files.get("synthetic.sqlite"), img)).toBe(true);
    expect(h.events.filter((e) => e.startsWith("file."))).toEqual([
      "file.delete:synthetic.sqlite-journal", "file.delete:synthetic.sqlite-wal", "file.open:synthetic.sqlite",
      "file.truncate:0", "file.write:0:1048576", "file.write:1048576:1048576", "file.write:2097152:360448",
      "file.sync", "file.write:0:4096", "file.sync", "file.close",
    ]);
    expect(h.events.indexOf("memory.close")).toBeLessThan(h.events.indexOf("reply:1"));

    // Header unreadable until other pages stored
    const small = sqliteImage(3);
    let headerDuringCopy: Uint8Array | undefined;
    const h2 = createHarness({ fetchImpl: async () => asset(small, 1000) });
    const origPush = h2.events.push.bind(h2.events);
    h2.events.push = (...entries: string[]) => {
      if (entries[0] === "file.sync" && !headerDuringCopy) headerDuringCopy = h2.files.get("synthetic.sqlite")!.slice(0, 4096);
      return origPush(...entries);
    };
    await h2.dispatch("importAssetDatabase", importAsset(), 1);
    expect(sameBytes(headerDuringCopy, new Uint8Array(4096))).toBe(true);
    expect(sameBytes(h2.files.get("synthetic.sqlite"), small)).toBe(true);

    // Invalid images, write error, HTTP error
    for (const [bytes, msg] of [
      [sqliteImage(4).slice(0, 3 * 4096 + 100), "not a complete SQLite database"],
      [sqliteImage(4).slice(0, 3 * 4096), "not a complete SQLite database"],
      [new TextEncoder().encode("<!doctype html>".padEnd(8192)), "not a complete"],
      [new Uint8Array(0), "not a complete SQLite database"],
    ] as const) {
      const hb = createHarness({ fetchImpl: async () => asset(bytes) });
      await hb.dispatch("importAssetDatabase", importAsset(), 1);
      expect(hb.reply(1)?.error?.message).toContain(msg);
      expect(hb.files.has("synthetic.sqlite")).toBe(false);
      expect(hb.events.indexOf("file.delete:synthetic.sqlite")).toBeGreaterThan(hb.events.indexOf("file.close"));
      await hb.dispatch("open", open(2), 2);
      expect(hb.reply(2)?.error).toBeFalsy();
    }
    const hw = createHarness({ writeResult: 10 });
    await hw.dispatch("importAssetDatabase", importAsset(), 1);
    expect(hw.reply(1)?.error?.message).toContain("Failed to write the database");
    expect(hw.files.has("synthetic.sqlite")).toBe(false);

    const hf = createHarness({ fetchImpl: async () => ({ ok: false, statusText: "Not Found", body: null }) });
    await hf.dispatch("importAssetDatabase", importAsset(), 1);
    expect(hf.reply(1)?.error?.message).toContain("Failed to fetch asset database: Not Found");
    expect(hf.events).not.toContain("file.open:synthetic.sqlite");

    // Gzip download + fallbacks + query URL / no decompression
    const gImg = sqliteImage(300);
    const hg = createHarness({ decompression: true, fetchImpl: async () => asset(zlib.gzipSync(gImg), 9000) });
    await hg.dispatch("importAssetDatabase", importAsset(), 1);
    expect([hg.reply(1)?.error, hg.fetched, sameBytes(hg.files.get("synthetic.sqlite"), gImg)]).toEqual([null, ["/assets/quran.db.gz"], true]);

    for (const badGz of [
      async () => asset(new TextEncoder().encode("<!doctype html>")),
      async () => ({ ok: false, statusText: "Not Found", body: null }),
      async () => asset(zlib.gzipSync(gImg).slice(0, 5000)),
    ]) {
      const hfb = createHarness({ decompression: true, fetchImpl: async (u) => (u.endsWith(".gz") ? badGz() : asset(gImg)) });
      await hfb.dispatch("importAssetDatabase", importAsset(), 1);
      expect([hfb.reply(1)?.error, hfb.fetched, sameBytes(hfb.files.get("synthetic.sqlite"), gImg)]).toEqual([
        null, ["/assets/quran.db.gz", "/assets/quran.db"], true,
      ]);
    }
    const devUrl = "/assets/?unstable_path=.%2Fassets%2Fdata%2Fquran.db&hash=1";
    const hq = createHarness({ decompression: true });
    await hq.dispatch("importAssetDatabase", importAsset(devUrl), 1);
    expect(hq.fetched).toEqual([devUrl]);

    // Existing DB skipped when !forceOverwrite; open DB refused
    const he = createHarness();
    await he.dispatch("importAssetDatabase", importAsset(), 1);
    await he.dispatch("importAssetDatabase", importAsset("/assets/quran.db", false), 2);
    expect([he.reply(2)?.error, he.fetched.length]).toEqual([null, 1]);
    await he.dispatch("open", open(1, "synthetic.sqlite"), 3);
    await he.dispatch("importAssetDatabase", importAsset(), 4);
    expect(he.reply(4)?.error?.message).toContain("is open and cannot be replaced");
  });

  test.each([false, true])("actual OPFS pool settles late acquisitions and runs cleanup, closeFailure=%s", async (closeFailure) => {
    const started = deferred<void>(), late = deferred<void>();
    const firstClose = jest.fn(() => { if (closeFailure) throw new Error("first handle close failed"); });
    const lateClose = jest.fn();
    const handle = (close: () => void) => ({ read: () => 0, write: () => 0, truncate: () => {}, flush: () => {}, close });
    const directory = {
      getDirectoryHandle: async () => directory,
      async *[Symbol.asyncIterator]() {
        yield ["blocked", { kind: "file", createSyncAccessHandle: async () => { throw new Error("synthetic OPFS lock held"); } }];
        yield ["first", { kind: "file", createSyncAccessHandle: async () => handle(firstClose) }];
        yield ["late", { kind: "file", createSyncAccessHandle: async () => { started.resolve(); await late.promise; return handle(lateClose); } }];
      },
    };
    const mod = { exports: {} };
    const poolPath = path.join(process.cwd(), "node_modules/expo-sqlite/web/wa-sqlite/AccessHandlePoolVFS.js");
    const code = ts.transpileModule(fs.readFileSync(poolPath, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, allowJs: true },
    }).outputText;
    vm.runInNewContext(code, {
      exports: mod.exports, module: mod,
      require: (name: string) =>
        name === "./FacadeVFS.js" ? { FacadeVFS: class {} }
        : name === "./VFS.js" ? { SQLITE_OPEN_MAIN_DB: 256, SQLITE_OPEN_MAIN_JOURNAL: 2048, SQLITE_OPEN_SUPER_JOURNAL: 16384, SQLITE_OPEN_WAL: 524288 }
        : (() => { throw new Error("Unexpected pool import " + name); })(),
      navigator: { storage: { getDirectory: async () => directory } }, TextEncoder, TextDecoder, console: { warn: jest.fn() },
    }, { filename: poolPath });
    const Pool = (mod.exports as { AccessHandlePoolVFS: { create: (n: string, m: object) => Promise<unknown> } }).AccessHandlePoolVFS;
    let settled = false;
    const creating = Pool.create("synthetic-opfs", {}).then(() => ((settled = true), null), (e: unknown) => ((settled = true), e));
    await started.promise;
    await flushMicrotasks(2);
    expect(settled).toBe(false);
    expect(firstClose).not.toHaveBeenCalled();
    late.resolve();
    expect(String(await creating)).toContain(closeFailure ? "SQLite worker cleanup failed: Error: first handle close failed" : "synthetic OPFS lock held");
    expect([firstClose.mock.calls.length, lateClose.mock.calls.length]).toEqual([1, 1]);
  });

  test("private same-file opens bypass worker cache and close only their own pointer", async () => {
    const cached = createHarness();
    await cached.dispatch("open", open(1, "same.sqlite"), 1);
    await cached.dispatch("open", open(2, "same.sqlite"), 2);
    expect(cached.openCalls).toHaveLength(1);

    const priv = createHarness();
    const pOpen = (id: number) => ({ ...open(id, "same.sqlite"), options: { useNewConnection: true } });
    await priv.dispatch("open", pOpen(1), 1);
    await priv.dispatch("open", pOpen(2), 2);
    expect(priv.openCalls.map((c) => c.pointer)).toEqual([10, 11]);
    priv.events.length = 0;
    await priv.dispatch("close", { nativeDatabaseId: 1 }, 3);
    expect(priv.events).toContain("sqlite.close:10");
    expect(priv.events).not.toContain("sqlite.close:11");
    expect(priv.events).not.toContain("persistent.close");
    await priv.dispatch("exec", { nativeDatabaseId: 2, source: "SELECT 161" }, 4);
    expect(priv.events).toContain("sqlite.exec:11:SELECT 161");
    await priv.dispatch("close", { nativeDatabaseId: 2 }, 5);
    expect(priv.events).toContain("sqlite.close:11");
    expect(priv.events).toContain("persistent.close");
  });
});
