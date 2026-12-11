import React, { useEffect } from "react";
import { act, render, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { DB_BRIDGE_VERSION, decodeDbMessage } from "@/lib/database/bridge-messages";
import { DatabaseProvider, useDatabaseStatus } from "@/lib/database/provider";
import type { AppDatabase } from "@/lib/database/types";
import { deferred, flushMicrotasks } from "@/tests/jest/async";

const mockInitializeDatabase = jest.fn();
const mockBackfillAchievements = jest.fn();
const mockOpenDatabaseAsync = jest.fn();
const mockImportDatabaseFromAssetAsync = jest.fn();

jest.mock("expo-sqlite", () => ({
  __esModule: true,
  importDatabaseFromAssetAsync: (...args: unknown[]) => mockImportDatabaseFromAssetAsync(...args),
  openDatabaseAsync: (...args: unknown[]) => mockOpenDatabaseAsync(...args),
}));
jest.mock("@/lib/database/init", () => ({ __esModule: true, initializeDatabase: (...args: unknown[]) => mockInitializeDatabase(...args) }));
jest.mock("@/lib/achievements/queries", () => ({ __esModule: true, backfillAchievements: (...args: unknown[]) => mockBackfillAchievements(...args) }));

type MessageListener = (event: MessageEvent<unknown>) => void;
type Status = ReturnType<typeof useDatabaseStatus>;

class FakeBroadcastChannel {
  static channels = new Set<FakeBroadcastChannel>();
  static messages: unknown[] = [];
  private readonly listeners = new Set<MessageListener>();
  private closed = false;
  constructor(readonly name: string) { FakeBroadcastChannel.channels.add(this); }
  postMessage(message: unknown) {
    if (this.closed) throw new Error("BroadcastChannel is closed");
    FakeBroadcastChannel.messages.push(message);
    for (const ch of FakeBroadcastChannel.channels) {
      if (ch === this || ch.name !== this.name) continue;
      queueMicrotask(() => { for (const l of ch.listeners) l({ data: message } as MessageEvent<unknown>); });
    }
  }
  addEventListener(_type: "message", listener: MessageListener) { this.listeners.add(listener); }
  removeEventListener(_type: "message", listener: MessageListener) { this.listeners.delete(listener); }
  close() { this.closed = true; this.listeners.clear(); FakeBroadcastChannel.channels.delete(this); }
  static reset() { for (const ch of FakeBroadcastChannel.channels) ch.close(); FakeBroadcastChannel.messages = []; }
}

class FakeLockManager {
  static held = false;
  async request(_name: string, _opts: { mode: "exclusive"; ifAvailable: true }, cb: (lock: unknown) => Promise<void> | void) {
    if (FakeLockManager.held) { await cb(null); return; }
    FakeLockManager.held = true;
    try { await cb({}); } finally { FakeLockManager.held = false; }
  }
}

function StatusProbe({ onStatus }: { onStatus: (status: Status) => void }) {
  const status = useDatabaseStatus();
  useEffect(() => { onStatus(status); }, [onStatus, status]);
  return null;
}

function makeDatabase() {
  const runAsync = jest.fn().mockResolvedValue({ lastInsertRowId: 1, changes: 1 });
  const getFirstAsync = jest.fn().mockResolvedValue(null);
  const getAllAsync = jest.fn().mockResolvedValue([]);
  const finalizeAsync = jest.fn().mockResolvedValue(undefined);
  return {
    closeAsync: jest.fn().mockResolvedValue(undefined),
    execAsync: jest.fn().mockResolvedValue(undefined),
    runAsync, getFirstAsync, getAllAsync, finalizeAsync,
    prepareAsync: jest.fn(async (source: string) => ({
      executeAsync: jest.fn(async (...params: unknown[]) => {
        const result = /^\s*(SELECT|PRAGMA)\b/i.test(source) ? { lastInsertRowId: 0, changes: 0 } : await runAsync(source, ...params);
        return { ...(result ?? { lastInsertRowId: 0, changes: 0 }), getFirstAsync: () => getFirstAsync(source, ...params), getAllAsync: () => getAllAsync(source, ...params) };
      }),
      finalizeAsync: () => finalizeAsync(source),
    })),
  };
}

const objectMessage = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const flushMessages = () => act(async () => { await flushMicrotasks(2); });
const settleHost = () => act(async () => { await jest.advanceTimersByTimeAsync(250); });
const dispatchWindow = (type: string) => act(async () => { window.dispatchEvent(new Event(type)); });
const mountProvider = () => {
  const statuses: Status[] = [];
  const view = render(<DatabaseProvider><StatusProbe onStatus={(s) => statuses.push(s)} /></DatabaseProvider>);
  return { view, statuses, latest: () => statuses.at(-1) };
};

describe("database bridge message boundary", () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let hostDb: ReturnType<typeof makeDatabase>;

  const restoreGlobals = (includeWindow: boolean) => {
    if (originalBroadcastChannel) Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: originalBroadcastChannel });
    else delete (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
    if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
    else Reflect.deleteProperty(navigator, "locks");
    if (includeWindow) {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else delete (globalThis as { window?: unknown }).window;
    }
  };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["queueMicrotask"] });
    jest.clearAllMocks();
    mockOpenDatabaseAsync.mockReset();
    mockInitializeDatabase.mockReset();
    mockBackfillAchievements.mockReset();
    mockImportDatabaseFromAssetAsync.mockReset();
    jest.replaceProperty(Platform, "OS", "web");
    Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: FakeBroadcastChannel });
    Object.defineProperty(navigator, "locks", { configurable: true, value: new FakeLockManager() });
    Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
    FakeBroadcastChannel.reset();
    FakeLockManager.held = false;
    hostDb = makeDatabase();
    mockInitializeDatabase.mockResolvedValue(undefined);
    mockBackfillAchievements.mockResolvedValue(undefined);
    mockImportDatabaseFromAssetAsync.mockResolvedValue(undefined);
    mockOpenDatabaseAsync.mockResolvedValue(hostDb);
  });

  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); FakeBroadcastChannel.reset(); jest.restoreAllMocks(); restoreGlobals(false); });
  afterAll(() => restoreGlobals(true));

  async function remoteFixture() {
    FakeLockManager.held = true;
    const external = new FakeBroadcastChannel("hafiz-db-bridge");
    const wire = { hostId: "first-host", requests: [] as Record<string, unknown>[] };
    external.addEventListener("message", (event) => {
      const msg = objectMessage(event.data);
      if (msg?.type === "host-probe") external.postMessage({ type: "host-ready", version: DB_BRIDGE_VERSION, tabId: wire.hostId });
      if (msg?.type === "request") wire.requests.push(msg);
    });
    const m = mountProvider();
    await waitFor(() => expect(m.latest()?.isReady).toBe(true));
    return { external, wire, ...m, db: m.latest()!.db! };
  }

  async function hostedTransactionFixture() {
    const m = mountProvider();
    const external = new FakeBroadcastChannel("hafiz-db-bridge");
    await waitFor(() => expect(m.latest()?.isReady).toBe(true));
    const host = FakeBroadcastChannel.messages.map(objectMessage).find((msg) => msg?.type === "host-ready")!.tabId;
    const nonce = "provider-tx-" + Math.random();
    let serial = 0;
    const send = (operation: string, data: Record<string, unknown> = {}) => {
      const requestId = `${nonce}-${++serial}`;
      external.postMessage({ type: "request", version: DB_BRIDGE_VERSION, requestId, fromTabId: "provider-peer", targetTabId: host, operation, ...data });
      return requestId;
    };
    const response = (id: string) =>
      FakeBroadcastChannel.messages.map(objectMessage).find((msg) => msg?.type === "response" && msg.requestId === id);
    const begin = send("begin", { nonce });
    await waitFor(() => expect(response(begin)?.ok).toBe(true));
    return { ...m, external, send, response, identity: { nonce, token: (response(begin)!.result as { token: string }).token } };
  }

  it("shares preparation across overlapping Android roots and waits for last close before reopening; seeds iOS from bundle", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const finish = deferred<void>(), finishClose = deferred<void>();
    mockInitializeDatabase.mockReturnValueOnce(finish.promise);
    const first = mountProvider();
    await waitFor(() => expect(mockInitializeDatabase).toHaveBeenCalledTimes(1));
    const second = mountProvider();
    await first.view.unmountAsync();
    await act(async () => finish.resolve());
    await waitFor(() => expect(second.latest()?.isReady).toBe(true));
    expect([mockInitializeDatabase.mock.calls.length, hostDb.closeAsync.mock.calls.length]).toEqual([1, 0]);

    hostDb.closeAsync.mockReturnValueOnce(finishClose.promise);
    await second.view.unmountAsync();
    await waitFor(() => expect(hostDb.closeAsync).toHaveBeenCalledTimes(1));
    const third = mountProvider();
    await flushMessages();
    expect(mockInitializeDatabase).toHaveBeenCalledTimes(1);
    await act(async () => finishClose.resolve());
    await waitFor(() => expect(mockInitializeDatabase).toHaveBeenCalledTimes(2));
    await third.view.unmountAsync();

    // iOS bundled seed + unmount close
    jest.replaceProperty(Platform, "OS", "ios");
    mockImportDatabaseFromAssetAsync.mockClear();
    mockOpenDatabaseAsync.mockClear();
    mockInitializeDatabase.mockClear();
    mockBackfillAchievements.mockClear();
    hostDb.closeAsync.mockClear();
    const ios = mountProvider();
    await waitFor(() => expect(ios.latest()?.isReady).toBe(true));
    expect(mockImportDatabaseFromAssetAsync).toHaveBeenCalledWith("hafiz.db", { assetId: expect.anything() });
    expect(mockOpenDatabaseAsync).toHaveBeenCalledWith("hafiz.db", { useNewConnection: true });
    expect(ios.latest()?.db).not.toHaveProperty("closeAsync");
    expect(ios.latest()?.db).not.toHaveProperty("prepareAsync");
    expect(mockInitializeDatabase).toHaveBeenCalledWith(ios.latest()?.db, expect.any(Function));
    expect(mockBackfillAchievements).toHaveBeenCalledWith(ios.latest()?.db, { notify: false });
    await ios.view.unmountAsync();
    await flushMessages();
    expect(hostDb.closeAsync).toHaveBeenCalledTimes(1);
  });

  it("validates wire messages, rejects invalid bindings, and decodes valid binding forms verbatim", () => {
    const reqBase = { type: "request", version: DB_BRIDGE_VERSION, requestId: "r1", fromTabId: "client", targetTabId: "host", operation: "run", source: "SELECT 1" };
    for (const bad of [
      null, true, 3, "response", [], {}, { type: "unknown" },
      { type: "host-ready", version: DB_BRIDGE_VERSION, tabId: "" },
      { ...reqBase, operation: "unknown", params: [] },
      { ...reqBase, params: [undefined] },
      { ...reqBase, params: [[1, undefined]] },
      { type: "response", version: DB_BRIDGE_VERSION, requestId: "r1", fromTabId: "host", targetTabId: "client", ok: "true" },
    ]) {
      expect(decodeDbMessage(bad)).toBeNull();
    }
    for (const params of [[undefined], [1n], [new Date()], [[undefined]], [new Array(1)], [[1], [2]], [{ $value: 1 }, 2], [{ $value: { nested: true } }]]) {
      expect(decodeDbMessage({ ...reqBase, params })).toBeNull();
    }
    const blob = new Uint8Array([1, 2]);
    const values = ["text", 1, Number.NaN, Number.POSITIVE_INFINITY, true, null, blob];
    expect(decodeDbMessage({ ...reqBase, source: "INSERT VALUES (?)", params: values, extra: "ignored" })).toEqual({
      ...reqBase, source: "INSERT VALUES (?)", params: values,
    });
    expect(decodeDbMessage({ ...reqBase, params: [["array", 1]] })).not.toBeNull();
    expect(decodeDbMessage({ ...reqBase, params: [{ $value: "named", $blob: blob }] })).not.toBeNull();
  });

  it("retries failed preparation without resetting user data and ignores retry while ready", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      mockInitializeDatabase.mockRejectedValueOnce(new Error("isolated import failure"));
      const m = mountProvider();
      await waitFor(() => expect(m.latest()?.error).toBe("isolated import failure"));
      expect(mockInitializeDatabase).toHaveBeenCalledTimes(1);
      await act(async () => m.latest()?.retry());
      await waitFor(() => expect(m.latest()?.isReady).toBe(true));
      expect([m.latest()?.error, mockInitializeDatabase.mock.calls.length]).toEqual([null, 2]);
      expect(hostDb.execAsync.mock.calls.filter(([s]: [string]) => /DROP|DELETE FROM user_/i.test(s))).toEqual([]);
      await act(async () => m.latest()?.retry());
      expect(mockInitializeDatabase).toHaveBeenCalledTimes(2);
      await m.view.unmountAsync();
    } finally {
      errorSpy.mockRestore();
    }
    await settleHost();
  });

  it("dispatches valid host operations, ignores spoofed replies, and waits for valid host-ready", async () => {
    const host = mountProvider();
    await waitFor(() => expect(host.latest()?.isReady).toBe(true));
    const proxy = mountProvider();
    await waitFor(() => expect(proxy.latest()?.isReady).toBe(true));
    const db = proxy.latest()!.db!;

    const blob = new Uint8Array([7]);
    await db.execAsync("SELECT 1");
    await db.runAsync("INSERT binding VALUES (?)", "value", 2, true, null, blob);
    await db.runAsync("INSERT binding VALUES (?)", ["array", 3]);
    await db.runAsync("INSERT binding VALUES ($value)", { $value: "named" });
    await expect(db.getFirstAsync("SELECT NULL")).resolves.toBeNull();
    await expect(db.getAllAsync("SELECT 1")).resolves.toEqual([]);
    expect(hostDb.execAsync).toHaveBeenCalledWith("SELECT 1");
    expect(hostDb.runAsync).toHaveBeenNthCalledWith(1, "INSERT binding VALUES (?)", "value", 2, true, null, blob);
    expect(hostDb.runAsync).toHaveBeenNthCalledWith(2, "INSERT binding VALUES (?)", ["array", 3]);
    expect(hostDb.runAsync).toHaveBeenNthCalledWith(3, "INSERT binding VALUES ($value)", { $value: "named" });

    const external = new FakeBroadcastChannel("hafiz-db-bridge");
    const hostId = FakeBroadcastChannel.messages.map(objectMessage).find((m) => m?.type === "host-ready")!.tabId;
    const beforeCalls = hostDb.runAsync.mock.calls.length;
    external.postMessage(42);
    external.postMessage({ type: "request", version: DB_BRIDGE_VERSION, requestId: "bad", fromTabId: "ext", targetTabId: hostId, operation: "run", source: "SELECT invalid", params: [new Date()] });
    await flushMessages();
    expect(hostDb.runAsync).toHaveBeenCalledTimes(beforeCalls);

    hostDb.runAsync.mockRejectedValueOnce(new Error("synthetic failure"));
    await expect(db.runAsync("INSERT error")).rejects.toThrow("synthetic failure");

    // Spoofed replies ignored on both success and failure paths
    for (const fails of [false, true]) {
      const def = deferred<{ legitimate: boolean }>();
      hostDb.getFirstAsync.mockReturnValueOnce(def.promise);
      let settled = false;
      const sql = fails ? "SELECT delayed failure" : "SELECT delayed";
      const reqP = db.getFirstAsync(sql).finally(() => { settled = true; });
      const expectFail = fails ? expect(reqP).rejects.toThrow("deferred SQL failure") : null;
      await waitFor(() => expect(hostDb.getFirstAsync).toHaveBeenLastCalledWith(sql));
      const req = FakeBroadcastChannel.messages.map(objectMessage).find((m) => m?.type === "request" && m.source === sql)!;
      const base = { type: "response", version: DB_BRIDGE_VERSION, requestId: req.requestId, fromTabId: req.targetTabId, targetTabId: req.fromTabId, ok: true, result: { wrong: true } };
      for (const spoof of [{ ...base, fromTabId: "wrong-host" }, { ...base, targetTabId: "wrong-client" }, { ...base, requestId: "unknown" }, { ...base, ok: "false" }, { ...base, ok: false, error: 42 }]) {
        external.postMessage(spoof);
        await flushMessages();
        expect(settled).toBe(false);
      }
      await act(async () => (fails ? def.reject(new Error("deferred SQL failure")) : def.resolve({ legitimate: true })));
      if (expectFail) await expectFail;
      else await expect(reqP).resolves.toEqual({ legitimate: true });
    }

    external.close();
    await proxy.view.unmountAsync();
    await host.view.unmountAsync();
    await settleHost();

    // Waits for valid host-ready before connecting
    FakeBroadcastChannel.reset();
    FakeLockManager.held = true;
    mockOpenDatabaseAsync.mockClear();
    const ext2 = new FakeBroadcastChannel("hafiz-db-bridge");
    const waiting = mountProvider();
    await waitFor(() => expect(FakeBroadcastChannel.messages.some((v) => objectMessage(v)?.type === "host-probe")).toBe(true));
    for (const inv of [42, { type: "host-ready", version: DB_BRIDGE_VERSION, tabId: 123 }, { type: "host-ready", version: DB_BRIDGE_VERSION, tabId: "" }]) {
      ext2.postMessage(inv);
      await flushMessages();
      expect(waiting.latest()?.isReady).toBe(false);
    }
    ext2.postMessage({ type: "host-ready", version: DB_BRIDGE_VERSION, tabId: "synthetic-host" });
    await waitFor(() => expect(waiting.latest()?.isReady).toBe(true));
    expect(mockOpenDatabaseAsync).not.toHaveBeenCalled();
    await waiting.view.unmountAsync();
    ext2.close();
  });

  it("RF030 recovers silently lost host after timeout without replay, and drains/rolls back timed-out tx", async () => {
    // 1. Lost host recovery
    const f = await remoteFixture();
    try {
      f.external.close();
      FakeLockManager.held = false;
      jest.useFakeTimers({ doNotFake: ["queueMicrotask"] });
      const rej = expect(f.db.runAsync("INSERT INTO synthetic_probe VALUES (1)")).rejects.toThrow("Database request timed out");
      await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
      await rej;
      expect([f.latest()?.isReady, f.latest()?.db]).toEqual([false, null]);
      await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
      expect(f.latest()?.isReady).toBe(true);
      expect(f.latest()?.db).not.toBe(f.db);
      expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
      expect(hostDb.runAsync).not.toHaveBeenCalled();
      await expect(f.latest()!.db!.getAllAsync("SELECT fresh")).resolves.toEqual([]);
    } finally {
      await f.view.unmountAsync();
      f.external.close();
      await settleHost();
    }

    // 2. Timed-out transaction drains & rolls back without replay through new proxy
    FakeBroadcastChannel.reset();
    FakeLockManager.held = false;
    hostDb = makeDatabase();
    mockOpenDatabaseAsync.mockReset().mockResolvedValue(hostDb);
    const held = deferred<void>();
    let completions = 0;
    hostDb.runAsync.mockImplementationOnce(async () => { await held.promise; completions++; return { lastInsertRowId: 1, changes: 1 }; });
    const host = mountProvider();
    let proxy: ReturnType<typeof mountProvider> | undefined;
    try {
      await waitFor(() => expect(host.latest()?.isReady).toBe(true));
      const mountedProxy = mountProvider();
      proxy = mountedProxy;
      await waitFor(() => expect(mountedProxy.latest()?.isReady).toBe(true));
      const old = mountedProxy.latest()!.db!;
      jest.useFakeTimers({ doNotFake: ["queueMicrotask"] });
      const txRej = expect(
        old.withTransactionAsync(async (tx) => {
          await tx.runAsync("INSERT uncertain");
        }),
      ).rejects.toThrow("Database request timed out");
      await act(async () => { await flushMicrotasks(100); });
      expect(hostDb.runAsync).toHaveBeenCalledTimes(1);
      await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
      await txRej;
      await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
      expect(proxy.latest()?.isReady).toBe(true);
      expect(proxy.latest()?.db).not.toBe(old);
      expect([hostDb.execAsync.mock.calls.map((a) => a[0]), completions]).toEqual([["BEGIN"], 0]);
      await act(async () => held.resolve());
      expect([completions, hostDb.runAsync.mock.calls.length]).toEqual([1, 1]);
      hostDb.getFirstAsync.mockResolvedValueOnce({ value: "fresh" });
      await expect(proxy.latest()!.db!.getFirstAsync("SELECT fresh")).resolves.toEqual({ value: "fresh" });
      expect(hostDb.execAsync.mock.calls.map((a) => a[0])).toEqual(["BEGIN", "ROLLBACK"]);
    } finally {
      held.resolve();
      await proxy?.view.unmountAsync();
      await host.view.unmountAsync();
      await settleHost();
    }
  });

  it.each(["unmount", "pagehide"] as const)("RF030 rejects pending & stale proxy calls on %s", async (mode) => {
    const f = await remoteFixture();
    try {
      const msg = mode === "unmount" ? "Database provider closed" : "Database page hidden";
      const pending = expect(f.db.getFirstAsync("SELECT pending")).rejects.toThrow(msg);
      await flushMessages();
      if (mode === "unmount") await f.view.unmountAsync();
      else await dispatchWindow("pagehide");
      await pending;
      const before = f.wire.requests.length;
      for (const op of [
        () => f.db.execAsync("INSERT stale"), () => f.db.runAsync("INSERT stale"),
        () => f.db.getFirstAsync("SELECT stale"), () => f.db.getAllAsync("SELECT stale"),
        () => f.db.withTransactionAsync(async () => {}),
      ]) {
        await expect(op()).rejects.toThrow(msg);
      }
      await flushMessages();
      expect(f.wire.requests).toHaveLength(before);
    } finally {
      await f.view.unmountAsync();
      f.external.close();
    }
  });

  it("RF030 keeps new proxy current through stale host-closing/replies and cancels nonce before unmount", async () => {
    const f = await remoteFixture();
    try {
      const oldRej = expect(f.db.getFirstAsync("SELECT old")).rejects.toThrow("Database host closed");
      await flushMessages();
      const oldReq = f.wire.requests.at(-1)!;
      f.wire.hostId = "second-host";
      await act(async () => { f.external.postMessage({ type: "host-closing", version: DB_BRIDGE_VERSION, tabId: "first-host" }); });
      await oldRej;
      await waitFor(() => expect(f.latest()?.isReady && f.latest()?.db !== f.db).toBe(true));
      const current = f.latest()!.db!;
      let settled = false;
      const curP = current.getFirstAsync("SELECT current").finally(() => { settled = true; });
      await flushMessages();
      const req = f.wire.requests.at(-1)!;
      f.external.postMessage({ type: "host-closing", version: DB_BRIDGE_VERSION, tabId: "first-host" });
      f.external.postMessage({ type: "response", version: DB_BRIDGE_VERSION, requestId: oldReq.requestId, fromTabId: "first-host", targetTabId: oldReq.fromTabId, ok: true, result: "obsolete" });
      f.external.postMessage({ type: "response", version: DB_BRIDGE_VERSION, requestId: req.requestId, fromTabId: "first-host", targetTabId: req.fromTabId, ok: true, result: "wrong-tenure" });
      await flushMessages();
      expect([settled, f.latest()?.isReady]).toEqual([false, true]);
      f.external.postMessage({ type: "response", version: DB_BRIDGE_VERSION, requestId: req.requestId, fromTabId: "second-host", targetTabId: req.fromTabId, ok: true, result: { current: true } });
      await expect(curP).resolves.toEqual({ current: true });
      await expect(f.db.runAsync("INSERT old")).rejects.toThrow("Database host closed");

      // Cancel proxy nonce before unmount closes transport
      f.external.addEventListener("message", (event) => {
        const msg = objectMessage(event.data);
        if (msg?.type === "request" && msg.operation === "begin") {
          f.external.postMessage({ type: "response", version: DB_BRIDGE_VERSION, requestId: msg.requestId, fromTabId: f.wire.hostId, targetTabId: msg.fromTabId, ok: true, result: { token: "unmount-tok" } });
        }
      });
      const started = deferred<void>();
      const txRej = expect(current.withTransactionAsync(async () => { started.resolve(); await new Promise(() => {}); })).rejects.toThrow("Database provider closed");
      await started.promise;
      await f.view.unmountAsync();
      await txRej;
      await flushMessages();
      const begin = f.wire.requests.find((m) => m.operation === "begin");
      const cancel = f.wire.requests.find((m) => m.operation === "cancel");
      expect(cancel?.nonce).toBe(begin?.nonce);
      expect(typeof cancel?.nonce).toBe("string");
    } finally {
      await f.view.unmountAsync();
      f.external.close();
    }
  });

  it.each(["import", "open", "initialize", "backfill"] as const)(
    "RF030 retires pending %s success and error before later phases",
    async (stage) => {
      for (const fails of [false, true]) {
        const old = makeDatabase(), fresh = makeDatabase();
        const started = deferred<void>(), held = deferred<unknown>();
        let obsoleteProgress: ((v: { phase: string; current: number; total: number }) => void) | undefined;
        mockOpenDatabaseAsync.mockReset().mockResolvedValue(fresh);
        mockImportDatabaseFromAssetAsync.mockReset().mockResolvedValue(undefined);
        mockInitializeDatabase.mockReset().mockResolvedValue(undefined);
        mockBackfillAchievements.mockReset().mockResolvedValue(undefined);
        if (stage === "import") mockImportDatabaseFromAssetAsync.mockImplementationOnce(() => (started.resolve(), held.promise));
        if (stage === "open") mockOpenDatabaseAsync.mockImplementationOnce(() => (started.resolve(), held.promise));
        if (stage === "initialize" || stage === "backfill") mockOpenDatabaseAsync.mockResolvedValueOnce(old);
        if (stage === "initialize") mockInitializeDatabase.mockImplementationOnce((_d, p) => { obsoleteProgress = p; started.resolve(); return held.promise; });
        if (stage === "backfill") mockBackfillAchievements.mockImplementationOnce(() => (started.resolve(), held.promise));
        const m = mountProvider();
        try {
          await started.promise;
          await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); });
          expect(FakeLockManager.held).toBe(true);
          await act(async () => obsoleteProgress?.({ phase: "obsolete", current: 99, total: 100 }));
          expect(m.latest()?.progress).toBeNull();
          await act(async () => (fails ? held.reject(new Error("obsolete init failure")) : held.resolve(stage === "open" ? old : undefined)));
          await waitFor(() => expect(m.latest()?.isReady).toBe(true));
          expect(m.latest()?.db).toBe(mockInitializeDatabase.mock.calls.at(-1)![0]);
          await m.latest()!.db!.execAsync("SELECT fresh");
          expect(fresh.execAsync).toHaveBeenCalledWith("SELECT fresh");
          expect(m.latest()?.error).toBeNull();
          expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(stage === "import" ? 1 : 2);
          expect(old.closeAsync).toHaveBeenCalledTimes(stage === "import" || (stage === "open" && fails) ? 0 : 1);
          if (stage === "initialize") expect(mockBackfillAchievements).toHaveBeenCalledTimes(1);
        } finally {
          held.resolve(old);
          await m.view.unmountAsync();
          await settleHost();
        }
      }
    },
  );

  it("RF030 rotates host ID on reopen, coalesces foregrounding while closing, releases late lock grants, and closes post-unmount open", async () => {
    // 1. New host identity after pagehide -> pageshow
    const m1 = mountProvider();
    try {
      await waitFor(() => expect(m1.latest()?.isReady).toBe(true));
      const oldId = FakeBroadcastChannel.messages.map(objectMessage).find((v) => v?.type === "host-ready")!.tabId;
      await dispatchWindow("pagehide");
      await act(async () => { await settleHost(); });
      await dispatchWindow("pageshow");
      await waitFor(() => expect(m1.latest()?.isReady).toBe(true));
      const curId = FakeBroadcastChannel.messages.map(objectMessage).filter((v) => v?.type === "host-ready").at(-1)!.tabId;
      expect(curId).not.toBe(oldId);
    } finally { await m1.view.unmountAsync(); await settleHost(); }

    // 2. Coalesces repeated foregrounding while closing
    const heldClose = deferred<void>(), fresh = makeDatabase();
    const old2 = makeDatabase();
    old2.closeAsync.mockReturnValueOnce(heldClose.promise);
    mockOpenDatabaseAsync.mockReset().mockResolvedValueOnce(old2).mockResolvedValue(fresh);
    const m2 = mountProvider();
    try {
      await waitFor(() => expect(m2.latest()?.isReady).toBe(true));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); });
      await waitFor(() => expect(old2.closeAsync).toHaveBeenCalledTimes(1));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); window.dispatchEvent(new Event("pageshow")); });
      expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
      await act(async () => heldClose.resolve());
      await waitFor(() => expect(m2.latest()?.isReady).toBe(true));
      await m2.latest()!.db!.execAsync("SELECT fresh");
      expect([fresh.execAsync.mock.calls[0][0], mockOpenDatabaseAsync.mock.calls.length, old2.closeAsync.mock.calls.length]).toEqual(["SELECT fresh", 2, 1]);
    } finally { heldClose.resolve(); await m2.view.unmountAsync(); await settleHost(); }

    // 3. Releases late obsolete lock grant without importing/opening under it
    const grant = deferred<void>(), mgr = new FakeLockManager();
    let lockCalls = 0;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: async (...args: Parameters<FakeLockManager["request"]>) => { if (++lockCalls === 1) await grant.promise; return mgr.request(...args); } },
    });
    mockImportDatabaseFromAssetAsync.mockClear();
    mockOpenDatabaseAsync.mockReset().mockResolvedValue(hostDb);
    const m3 = mountProvider();
    try {
      await waitFor(() => expect(lockCalls).toBe(1));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); grant.resolve(); });
      await waitFor(() => expect(m3.latest()?.isReady).toBe(true));
      expect([lockCalls, mockImportDatabaseFromAssetAsync.mock.calls.length, mockOpenDatabaseAsync.mock.calls.length]).toEqual([2, 1, 1]);
    } finally { grant.resolve(); await m3.view.unmountAsync(); await settleHost(); }

    // 4. Closes open completed after unmount without init/backfill
    Object.defineProperty(navigator, "locks", { configurable: true, value: new FakeLockManager() });
    FakeBroadcastChannel.reset();
    const openDef = deferred<ReturnType<typeof makeDatabase>>();
    hostDb = makeDatabase();
    mockOpenDatabaseAsync.mockReset().mockReturnValueOnce(openDef.promise);
    mockInitializeDatabase.mockClear();
    mockBackfillAchievements.mockClear();
    const m4 = mountProvider();
    try {
      await waitFor(() => expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1));
      await m4.view.unmountAsync();
      expect(hostDb.closeAsync).not.toHaveBeenCalled();
      await act(async () => openDef.resolve(hostDb));
      await waitFor(() => expect(hostDb.closeAsync).toHaveBeenCalledTimes(1));
      expect([mockInitializeDatabase.mock.calls.length, mockBackfillAchievements.mock.calls.length]).toEqual([0, 0]);
      expect(FakeBroadcastChannel.messages.some((v) => objectMessage(v)?.type === "host-ready")).toBe(false);
    } finally { openDef.resolve(hostDb); await m4.view.unmountAsync(); await settleHost(); }
  });

  it("RF030 drains admitted host SQL and rejected ops on pagehide/unmount without replying on closed channel", async () => {
    for (const mode of ["pagehide", "unmount"] as const) {
      FakeBroadcastChannel.reset();
      hostDb = makeDatabase();
      mockOpenDatabaseAsync.mockReset().mockResolvedValue(hostDb);
      const def = deferred<void>();
      if (mode === "pagehide") hostDb.runAsync.mockReturnValueOnce(def.promise);
      else hostDb.getAllAsync.mockReturnValueOnce(def.promise);
      const m = mountProvider();
      const ext = new FakeBroadcastChannel("hafiz-db-bridge");
      try {
        await waitFor(() => expect(m.latest()?.isReady).toBe(true));
        const hostId = FakeBroadcastChannel.messages.map(objectMessage).find((v) => v?.type === "host-ready")!.tabId;
        ext.postMessage({
          type: "request", version: DB_BRIDGE_VERSION, requestId: "req-" + mode, fromTabId: "cli", targetTabId: hostId,
          operation: mode === "pagehide" ? "run" : "getAll", source: mode === "pagehide" ? "INSERT INTO drain VALUES (1)" : "SELECT drain", params: [],
        });
        await waitFor(() => expect(mode === "pagehide" ? hostDb.runAsync : hostDb.getAllAsync).toHaveBeenCalledTimes(1));
        if (mode === "pagehide") await dispatchWindow("pagehide");
        else await m.view.unmountAsync();
        expect(hostDb.closeAsync).not.toHaveBeenCalled();
        if (mode === "pagehide") expect(FakeLockManager.held).toBe(true);
        await act(async () => (mode === "pagehide" ? def.resolve() : def.reject(new Error("retired SQL failure"))));
        await waitFor(() => expect(hostDb.closeAsync).toHaveBeenCalledTimes(1));
        expect(FakeBroadcastChannel.messages.some((v) => objectMessage(v)?.requestId === "req-" + mode && objectMessage(v)?.type === "response")).toBe(false);
      } finally {
        def.resolve();
        ext.close();
        await m.view.unmountAsync();
        await settleHost();
      }
    }
  });

  it("RF030 quarantines failed close and retains lock after worker cleanup failures", async () => {
    hostDb.closeAsync.mockRejectedValueOnce(new Error("synthetic close failure"));
    const m = mountProvider();
    try {
      await waitFor(() => expect(m.latest()?.isReady).toBe(true));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); });
      await waitFor(() => expect(m.latest()?.error).toBe("synthetic close failure"));
      expect([m.latest()?.db, m.latest()?.isReady, FakeLockManager.held]).toEqual([null, false, true]);
      await dispatchWindow("pageshow");
      expect([mockOpenDatabaseAsync.mock.calls.length, hostDb.closeAsync.mock.calls.length]).toEqual([1, 1]);
    } finally { await m.view.unmountAsync(); }
  });

  it.each(["import", "open"].flatMap((stage) => [false, true].map((retired) => ({ stage, retired }))))(
    "RF030 retains host lock after $stage worker cleanup fails, retired=$retired",
    async ({ stage, retired }) => {
      const pending = deferred<void>();
      const failure = new Error("SQLite worker cleanup failed: synthetic held OPFS handle");
      const op = stage === "import" ? mockImportDatabaseFromAssetAsync : mockOpenDatabaseAsync;
      op.mockImplementationOnce(async () => { await pending.promise; throw failure; });
      const m = mountProvider();
      try {
        await waitFor(() => expect(op).toHaveBeenCalledTimes(1));
        await act(async () => {
          if (retired) { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); }
          pending.resolve();
        });
        await waitFor(() => expect(m.latest()?.error).toBe(failure.message));
        expect([m.latest()?.db, m.latest()?.isReady, FakeLockManager.held]).toEqual([null, false, true]);
        await dispatchWindow("pageshow");
        expect([op.mock.calls.length, mockInitializeDatabase.mock.calls.length]).toEqual([1, 0]);
      } finally { pending.resolve(); await m.view.unmountAsync(); }
    },
  );

  it("RF030 retires fallback discovery after OPFS retry cannot reacquire lock", async () => {
    const mgr = new FakeLockManager();
    let acq = 0;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: async (...args: Parameters<FakeLockManager["request"]>) => { if (++acq === 2) { await args[2](null); return; } await mgr.request(...args); } },
    });
    mockImportDatabaseFromAssetAsync.mockRejectedValueOnce(new Error("NoModificationAllowedError: synthetic OPFS busy"));
    const m = mountProvider();
    try {
      await waitFor(() => expect(FakeBroadcastChannel.messages.some((v) => objectMessage(v)?.type === "host-probe")).toBe(true), { timeout: 2_000 });
      await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); });
      await waitFor(() => expect(m.latest()?.isReady).toBe(true));
      expect([m.latest()?.error, mockImportDatabaseFromAssetAsync.mock.calls.length, mockOpenDatabaseAsync.mock.calls.length, acq]).toEqual([null, 2, 1, 3]);
    } finally { await m.view.unmountAsync(); await settleHost(); }
  });

  it("handles bootstrap fatal recovery, failed bootstrap close lock retention, and stale fatal notification", async () => {
    // 1. Recovers fatal bootstrap error without self-waiting
    const old1 = hostDb, fresh1 = makeDatabase();
    old1.finalizeAsync.mockRejectedValueOnce(new Error("bootstrap finalization failed"));
    mockOpenDatabaseAsync.mockResolvedValueOnce(old1).mockResolvedValue(fresh1);
    mockInitializeDatabase.mockImplementation(async (db: AppDatabase) => { await db.runAsync("INSERT bootstrap"); });
    const m1 = mountProvider();
    try {
      await waitFor(() => expect(m1.latest()?.isReady).toBe(true));
      expect([mockOpenDatabaseAsync.mock.calls.length, old1.closeAsync.mock.calls.length, m1.latest()?.error, FakeLockManager.held]).toEqual([2, 1, null, true]);
      expect(fresh1.runAsync).toHaveBeenCalledWith("INSERT bootstrap");
    } finally { await m1.view.unmountAsync(); await settleHost(); }

    // 2. Retains lock when close after bootstrap fatal error rejects
    const old2 = makeDatabase();
    old2.finalizeAsync.mockRejectedValueOnce(new Error("bootstrap fin failed"));
    old2.closeAsync.mockRejectedValueOnce(new Error("bootstrap close failed"));
    mockOpenDatabaseAsync.mockReset().mockResolvedValueOnce(old2);
    const m2 = mountProvider();
    try {
      await waitFor(() => expect(m2.latest()?.error).toBe("bootstrap close failed"));
      expect([m2.latest()?.isReady, FakeLockManager.held]).toEqual([false, true]);
      await dispatchWindow("pageshow");
      expect([mockOpenDatabaseAsync.mock.calls.length, old2.closeAsync.mock.calls.length]).toEqual([1, 1]);
    } finally { await m2.view.unmountAsync(); }

    // 3. Ignores stale fatal notification while retiring old generation
    FakeLockManager.held = false;
    const old3 = makeDatabase(), fresh3 = makeDatabase(), finDef = deferred<void>();
    old3.finalizeAsync.mockReturnValueOnce(finDef.promise);
    mockOpenDatabaseAsync.mockReset().mockResolvedValueOnce(old3).mockResolvedValue(fresh3);
    mockInitializeDatabase.mockReset().mockResolvedValue(undefined);
    const m3 = mountProvider();
    try {
      await waitFor(() => expect(m3.latest()?.isReady).toBe(true));
      const writeRej = expect(m3.latest()!.db!.runAsync("INSERT old-gen")).rejects.toThrow("obsolete fin failed");
      await waitFor(() => expect(old3.finalizeAsync).toHaveBeenCalledTimes(1));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("pageshow")); });
      await act(async () => finDef.reject(new Error("obsolete fin failed")));
      await writeRej;
      await waitFor(() => expect(m3.latest()?.isReady).toBe(true));
      expect([m3.latest()?.error, mockOpenDatabaseAsync.mock.calls.length, old3.closeAsync.mock.calls.length]).toEqual([null, 2, 1]);
      await m3.latest()!.db!.runAsync("INSERT fresh-gen");
      expect(fresh3.runAsync).toHaveBeenCalledWith("INSERT fresh-gen");
    } finally { finDef.reject(new Error("cleanup")); await m3.view.unmountAsync(); await settleHost(); }
  });

  it("aborts hosted transaction on pagehide and joins admitted hosted commit without concurrent rollback", async () => {
    for (const kind of ["abort", "commit"] as const) {
      FakeBroadcastChannel.reset();
      hostDb = makeDatabase();
      mockOpenDatabaseAsync.mockReset().mockResolvedValue(hostDb);
      const gate = deferred<void>();
      const targetSql = kind === "abort" ? "ROLLBACK" : "COMMIT";
      hostDb.execAsync.mockImplementation(async (s: string) => { if (s === targetSql) await gate.promise; });
      const f = await hostedTransactionFixture();
      try {
        if (kind === "abort") {
          const w = f.send("run", { source: "INSERT peer", params: [], transaction: f.identity });
          await waitFor(() => expect(f.response(w)?.ok).toBe(true));
          await dispatchWindow("pagehide");
          await waitFor(() => expect(hostDb.execAsync).toHaveBeenCalledWith("ROLLBACK"));
          expect([hostDb.closeAsync.mock.calls.length, FakeLockManager.held]).toEqual([0, true]);
        } else {
          f.send("commit", f.identity);
          await waitFor(() => expect(hostDb.execAsync).toHaveBeenCalledWith("COMMIT"));
          await dispatchWindow("pagehide");
          expect(hostDb.closeAsync).not.toHaveBeenCalled();
          expect(hostDb.execAsync).not.toHaveBeenCalledWith("ROLLBACK");
        }
        await act(async () => gate.resolve());
        await waitFor(() => expect(hostDb.closeAsync).toHaveBeenCalledTimes(1));
        expect(hostDb.execAsync.mock.calls.map((a) => a[0])).toEqual(["BEGIN", targetSql]);
      } finally {
        gate.resolve();
        f.external.close();
        await f.view.unmountAsync();
        await settleHost();
      }
    }
  });
});
