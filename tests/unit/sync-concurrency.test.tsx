import React, { Suspense } from "react";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import NetInfo from "@react-native-community/netinfo";
import type { Session } from "@supabase/supabase-js";
import { RestoreConsentDialog } from "@/components/sync/RestoreConsent";
import { observeAuthSession } from "@/lib/auth/commands";
import { strings } from "@/lib/i18n/strings";
import { emitSyncCompleted, emitSyncPulled } from "@/lib/sync/events";
import { getRestoreConsentView, useRestoreConsent, useSyncRestorePause } from "@/lib/sync/restore-consent";
import { RECONNECT_SYNC_DEBOUNCE_MS, useSync } from "@/lib/sync/useSync";
import { deferred } from "@/tests/jest/async";
import { makeSession, sameSessionRefresh } from "@/tests/jest/auth";

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));

type Summary = import("@/lib/database/sync").SyncResult;
type QfResult = import("@/lib/quran-foundation/user-sync").QfSyncResult;
type NetState = Awaited<ReturnType<typeof NetInfo.fetch>>;

const QF_HEALTHY: QfResult = { status: "synced", pushed: 0, pulled: 0 };
const HEALTHY: Summary = { status: "synced", pushed: 1, pulled: 0, accountRestored: false, localDataReplaced: false };
const OLD_RESULT: Summary = { status: "synced", pushed: 0, pulled: 99, accountRestored: true, localDataReplaced: true };
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";

let mockDb: object = {};
let mockQfEnabled = true;
let mockSession: Session | null = null;
let mockSettings = { isLoaded: true, isTranslationLoading: false };
const mockFullSync = jest.fn(async (..._args: unknown[]): Promise<Summary> => HEALTHY);
const mockStats = jest.fn(async (..._args: unknown[]) => {});
const mockQfSync = jest.fn(async (..._args: unknown[]): Promise<QfResult> => QF_HEALTHY);
const mockCount = jest.fn(async (..._args: unknown[]) => 0);
const mockQfCount = jest.fn(async (..._args: unknown[]) => 0);
const mockPause = jest.fn(async (..._args: unknown[]): Promise<"pending_consent" | "cancelled" | null> => null);
const mockAccept = jest.fn(async (..._args: unknown[]): Promise<Summary> => HEALTHY);
const mockCancel = jest.fn(async (..._args: unknown[]) => true);
const mockRefreshConsent = jest.fn<ReturnType<typeof import("@/lib/database/sync").refreshRestoreConsent>, unknown[]>();
const mockClearConsent = jest.fn();
const mockQueuedListeners = new Set<() => void>();

jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ ...mockSettings, uiLanguage: "en" }) }));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: Object.assign(
    (selector: (state: { user: Session["user"] | null; session: Session | null }) => unknown) =>
      selector({ user: mockSession?.user ?? null, session: mockSession }),
    { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) },
  ),
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true }));
jest.mock("@/lib/database/sync", () => ({
  fullSync: (...args: unknown[]) => mockFullSync(...args),
  readRestorePause: (...args: unknown[]) => mockPause(...args),
  acceptRestoreConsent: (...args: unknown[]) => mockAccept(...args),
  cancelRestoreConsent: (...args: unknown[]) => mockCancel(...args),
  refreshRestoreConsent: (...args: unknown[]) => mockRefreshConsent(...args),
  clearRestoreConsentRequests: () => mockClearConsent(),
  hasCompletedAccountRestore: async () => false,
}));
jest.mock("@/lib/database/sync-queue", () => ({ getPendingSyncCount: (...args: unknown[]) => mockCount(...args) }));
jest.mock("@/lib/fsrs/leaderboard-sync", () => ({ updateProfileStats: (...args: unknown[]) => mockStats(...args) }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => mockQfEnabled }));
jest.mock("@/lib/quran-foundation/user-sync", () => ({
  fullQfUserSync: (...args: unknown[]) => mockQfSync(...args),
  getPendingQfSyncCount: (...args: unknown[]) => mockQfCount(...args),
}));
jest.mock("@/lib/sync/events", () => ({
  emitSyncCompleted: jest.fn(),
  emitSyncPulled: jest.fn(),
  subscribeSyncQueued: (listener: () => void) => {
    mockQueuedListeners.add(listener);
    return () => mockQueuedListeners.delete(listener);
  },
}));
jest.mock("@react-native-community/netinfo", () => ({ fetch: jest.fn(), addEventListener: jest.fn(() => () => {}) }));

let rev = 0;
const session = (index: 1 | 2 = 1) => makeSession(index, ++rev);
const activate = (value: Session | null) => { mockSession = value; observeAuthSession(value); };
const network = (isConnected: boolean | null) => ({ isConnected }) as NetState;
const latestNetListener = () => {
  const calls = jest.mocked(NetInfo.addEventListener).mock.calls;
  const listener = calls[calls.length - 1]?.[0];
  if (!listener) throw new Error("Connectivity listener was not installed");
  return listener;
};
const spyAppState = () => {
  const { AppState } = jest.requireActual<typeof import("react-native")>("react-native");
  let listener: ((state: string) => void) | undefined;
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, cb: (state: string) => void) => {
    listener = cb;
    return { remove: () => {} };
  }) as never);
  return { AppState, emit: (state: string) => listener?.(state) };
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(emitSyncCompleted).mockReset();
  activate(null);
  activate(session(1));
  mockDb = {};
  mockQfEnabled = true;
  mockSettings = { isLoaded: true, isTranslationLoading: false };
  mockFullSync.mockReset().mockResolvedValue(HEALTHY);
  mockPause.mockReset().mockResolvedValue(null);
  mockAccept.mockReset().mockResolvedValue(HEALTHY);
  mockCancel.mockReset().mockResolvedValue(true);
  mockStats.mockReset().mockResolvedValue();
  mockQfSync.mockReset().mockResolvedValue(QF_HEALTHY);
  mockCount.mockReset().mockResolvedValue(0);
  mockQfCount.mockReset().mockResolvedValue(0);
  jest.mocked(NetInfo.fetch).mockReset().mockResolvedValue(network(true));
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  activate(null);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("deduplicates triggers during connectivity check, waits for settings/translations, and releases guard after offline", async () => {
  const response = deferred<NetState>();
  jest.mocked(NetInfo.fetch).mockReturnValueOnce(response.promise);
  const { result } = renderHook(() => useSync());
  await act(async () => { await Promise.all([result.current.triggerSync(), result.current.triggerSync()]); });
  expect(NetInfo.fetch).toHaveBeenCalledTimes(1);
  expect(mockFullSync).not.toHaveBeenCalled();
  await act(async () => response.resolve(network(true)));
  await waitFor(() => expect(result.current.status).toBe("synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(1);

  jest.mocked(NetInfo.fetch).mockResolvedValueOnce(network(false));
  await act(async () => { await result.current.triggerSync(); });
  expect(result.current.status).toBe("offline");
  await act(async () => { await result.current.triggerSync(); });
  expect(mockFullSync).toHaveBeenCalledTimes(2);
  expect(result.current.status).toBe("synced");
});

it("waits for initial settings and translation import before syncing, and skips unidentified sessions", async () => {
  activate({ ...mockSession!, access_token: "unidentified" });
  const unid = renderHook(() => useSync());
  expect(NetInfo.fetch).not.toHaveBeenCalled();
  expect(mockFullSync).not.toHaveBeenCalled();
  expect(mockCount).not.toHaveBeenCalled();
  unid.unmount();

  activate(session(1));
  mockSettings = { isLoaded: false, isTranslationLoading: true };
  const { result, rerender } = renderHook(() => useSync());
  expect(NetInfo.fetch).not.toHaveBeenCalled();
  mockSettings = { isLoaded: true, isTranslationLoading: true };
  rerender({});
  expect(NetInfo.fetch).not.toHaveBeenCalled();
  mockSettings = { isLoaded: true, isTranslationLoading: false };
  rerender({});
  await waitFor(() => expect(result.current.status).toBe("synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(1);
});

it("retires deferred connectivity result on account switch and keeps same-session token refresh current", async () => {
  const res1 = deferred<NetState>();
  jest.mocked(NetInfo.fetch).mockReturnValueOnce(res1.promise);
  const first = renderHook(() => useSync());
  await waitFor(() => expect(NetInfo.fetch).toHaveBeenCalledTimes(1));
  await act(async () => { activate(session(2)); first.rerender({}); });
  expect(NetInfo.fetch).toHaveBeenCalledTimes(1);
  await act(async () => res1.resolve(network(false)));
  await waitFor(() => expect(first.result.current.status).toBe("synced"));
  expect(NetInfo.fetch).toHaveBeenCalledTimes(2);
  expect(mockFullSync).toHaveBeenCalledTimes(1);
  expect(mockStats).toHaveBeenCalledTimes(1);
  first.unmount();

  jest.mocked(NetInfo.fetch).mockClear();
  mockFullSync.mockClear();
  const res2 = deferred<NetState>();
  jest.mocked(NetInfo.fetch).mockReturnValueOnce(res2.promise);
  const second = renderHook(() => useSync());
  await act(async () => { activate(sameSessionRefresh(mockSession!)); second.rerender({}); });
  await act(async () => res2.resolve(network(true)));
  await waitFor(() => expect(second.result.current.status).toBe("synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(1);
  expect(NetInfo.fetch).toHaveBeenCalledTimes(1);
});

it.each(["switch", "signout", "same-ID login", "closed A-B-A"])("retires %s while fullSync is pending", async (transition) => {
  const original = mockSession;
  const response = deferred<Summary>();
  mockFullSync.mockReturnValueOnce(response.promise);
  const { result, rerender } = renderHook(() => useSync());
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  await act(async () => {
    if (transition === "signout") activate(null);
    else if (transition === "same-ID login") activate(session(1));
    else { activate(session(2)); if (transition === "closed A-B-A") activate(original); }
    rerender({});
  });
  expect(mockFullSync).toHaveBeenCalledTimes(1);
  await act(async () => response.resolve(OLD_RESULT));
  await waitFor(() => expect(result.current.status).toBe(transition === "signout" ? "idle" : "synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(transition === "signout" ? 1 : 2);
  expect(mockStats).toHaveBeenCalledTimes(transition === "signout" ? 0 : 1);
  expect(mockQfSync).toHaveBeenCalledTimes(transition === "signout" ? 0 : 1);
  expect(jest.mocked(emitSyncCompleted).mock.calls.every(([s]) => s.pulled !== 99)).toBe(true);
});

it("ignores obsolete failure and stops old continuation after deferred stats or QF work", async () => {
  const failRes = deferred<Summary>();
  mockFullSync.mockReturnValueOnce(failRes.promise);
  const v1 = renderHook(() => useSync());
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  await act(async () => { activate(session(2)); v1.rerender({}); });
  await act(async () => failRes.reject(new Error("obsolete failure")));
  await waitFor(() => expect(v1.result.current.status).toBe("synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(2);
  expect(console.warn).not.toHaveBeenCalled();
  v1.unmount();

  for (const stage of ["stats", "QF"] as const) {
    mockFullSync.mockClear();
    mockQfSync.mockClear();
    mockStats.mockClear();
    activate(session(1));
    const sRes = deferred<void>(), qRes = deferred<QfResult>();
    if (stage === "stats") mockStats.mockReturnValueOnce(sRes.promise);
    else mockQfSync.mockReturnValueOnce(qRes.promise);
    mockFullSync.mockResolvedValueOnce(OLD_RESULT);
    const v = renderHook(() => useSync());
    await waitFor(() => expect(stage === "stats" ? mockStats : mockQfSync).toHaveBeenCalledTimes(1));
    await act(async () => { activate(session(2)); v.rerender({}); });
    jest.mocked(emitSyncCompleted).mockClear();
    await act(async () => (stage === "stats" ? sRes.resolve() : qRes.resolve(QF_HEALTHY)));
    await waitFor(() => expect(v.result.current.status).toBe("synced"));
    expect(mockFullSync).toHaveBeenCalledTimes(2);
    expect(mockQfSync).toHaveBeenCalledTimes(stage === "stats" ? 1 : 2);
    expect(jest.mocked(emitSyncCompleted).mock.calls.every(([s]) => s.pulled !== 99)).toBe(true);
    v.unmount();
  }
});

it("prevents stale pending-count effects and stale idle timers from overwriting newer state", async () => {
  mockSettings = { isLoaded: false, isTranslationLoading: false };
  const oldCount = deferred<number>();
  mockCount.mockImplementation(async () => (mockSession?.user.id === A ? oldCount.promise : 3));
  const v1 = renderHook(() => useSync());
  await act(async () => { activate(session(2)); v1.rerender({}); });
  await waitFor(() => expect(v1.result.current.pendingCount).toBe(3));
  await act(async () => oldCount.resolve(99));
  expect(v1.result.current.pendingCount).toBe(3);
  v1.unmount();

  mockSettings = { isLoaded: true, isTranslationLoading: false };
  mockCount.mockResolvedValue(0);
  activate(session(1));
  const { result, rerender } = renderHook(() => useSync());
  await waitFor(() => expect(result.current.status).toBe("synced"));
  await act(async () => { jest.advanceTimersByTime(1000); });
  await act(async () => { activate(session(2)); rerender({}); });
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.status).toBe("synced"));
  await act(async () => { jest.advanceTimersByTime(2100); });
  expect(result.current.status).toBe("synced");
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(result.current.status).toBe("idle");

  for (const status of ["error", "offline"] as const) {
    await act(async () => { await result.current.triggerSync(); });
    await waitFor(() => expect(result.current.status).toBe("synced"));
    if (status === "error") mockFullSync.mockRejectedValueOnce(new Error("current failure"));
    else jest.mocked(NetInfo.fetch).mockResolvedValueOnce(network(false));
    await act(async () => { await result.current.triggerSync(); });
    expect(result.current.status).toBe(status);
    await act(async () => { jest.advanceTimersByTime(3100); });
    expect(result.current.status).toBe(status);
  }
});

it("retires old database runs, announces restore/pull completion, and stays silent after unmount", async () => {
  const res1 = deferred<Summary>();
  mockFullSync.mockReturnValueOnce(res1.promise);
  const oldDb = mockDb;
  const v = renderHook(() => useSync());
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  mockDb = { synthetic: "replacement" };
  v.rerender({});
  await act(async () => res1.resolve(OLD_RESULT));
  await waitFor(() => expect(v.result.current.status).toBe("synced"));
  expect(mockFullSync.mock.calls.map(([db]) => db)).toEqual([oldDb, mockDb]);
  expect(mockStats).toHaveBeenCalledTimes(1);
  v.unmount();

  for (const [summary, expectsCompleted] of [
    [{ status: "synced", pushed: 0, pulled: 0, accountRestored: false, localDataReplaced: false, restoreCompleted: true }, true],
    [{ status: "synced", pushed: 0, pulled: 0, accountRestored: true, localDataReplaced: false }, true],
    [{ status: "synced", pushed: 0, pulled: 0, accountRestored: false, localDataReplaced: false }, false],
  ] as const) {
    jest.mocked(emitSyncCompleted).mockClear();
    jest.mocked(emitSyncPulled).mockClear();
    mockFullSync.mockResolvedValueOnce(summary as Summary);
    const h = renderHook(() => useSync());
    await waitFor(() => expect(emitSyncPulled).toHaveBeenCalledTimes(1));
    if (expectsCompleted) expect(emitSyncCompleted).toHaveBeenCalledWith(expect.objectContaining(summary));
    else expect(emitSyncCompleted).not.toHaveBeenCalled();
    h.unmount();
  }

  mockFullSync.mockClear();
  jest.mocked(emitSyncCompleted).mockClear();
  jest.mocked(emitSyncPulled).mockClear();
  mockStats.mockClear();
  mockQfSync.mockClear();
  const res2 = deferred<Summary>();
  mockFullSync.mockReturnValueOnce(res2.promise);
  const u = renderHook(() => useSync());
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  u.unmount();
  await act(async () => res2.resolve(OLD_RESULT));
  expect(mockStats).not.toHaveBeenCalled();
  expect(mockQfSync).not.toHaveBeenCalled();
  expect(emitSyncCompleted).not.toHaveBeenCalled();
  expect(emitSyncPulled).not.toHaveBeenCalled();
});

it("rechecks ownership after sync-completed listener switches accounts and admits reconnect after idle A-B-A", async () => {
  const res = deferred<Summary>();
  mockFullSync.mockReturnValueOnce(res.promise);
  const v = renderHook(() => useSync());
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  jest.mocked(emitSyncCompleted).mockImplementationOnce(() => activate(session(2)));
  await act(async () => res.resolve(HEALTHY));
  expect(mockQfSync).not.toHaveBeenCalled();
  await act(async () => v.rerender({}));
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(v.result.current.status).toBe("synced"));
  expect(mockQfSync).toHaveBeenCalledTimes(1);

  const original = mockSession;
  const listener = latestNetListener();
  await act(async () => { activate(session(1)); activate(original); listener(network(true)); });
  expect(mockFullSync).toHaveBeenCalledTimes(2);
  await act(async () => { jest.advanceTimersByTime(RECONNECT_SYNC_DEBOUNCE_MS); });
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(3));
});

it.each(["same account", "new account", "new database"])(
  "keeps physical background runs serial across overlay unmount and remount: %s",
  async (replacementKind) => {
    const response = deferred<Summary>();
    mockFullSync.mockReturnValueOnce(response.promise);
    const previous = renderHook(() => useSync());
    await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
    previous.unmount();
    if (replacementKind === "new account") activate(session(2));
    if (replacementKind === "new database") mockDb = { synthetic: "replacement" };
    const replacement = renderHook(() => useSync());
    try {
      await act(async () => {});
      expect(mockFullSync).toHaveBeenCalledTimes(1);
      expect(mockStats).not.toHaveBeenCalled();
    } finally {
      await act(async () => response.resolve(OLD_RESULT));
    }
    await waitFor(() => expect(replacement.result.current.status).toBe("synced"));
    expect(mockFullSync).toHaveBeenCalledTimes(2);
    expect(mockStats).toHaveBeenCalledTimes(1);
    expect(mockQfSync).toHaveBeenCalledTimes(1);
    expect(jest.mocked(emitSyncCompleted).mock.calls.some(([s]) => s.pulled === 99)).toBe(replacementKind === "same account");
  },
);

it("does not restart unmounted transient replacement or admit speculative database from suspended transition", async () => {
  const res1 = deferred<Summary>();
  mockFullSync.mockReturnValueOnce(res1.promise);
  const prev = renderHook(() => useSync());
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  prev.unmount();
  renderHook(() => useSync()).unmount();
  await act(async () => res1.resolve(OLD_RESULT));
  expect(mockFullSync).toHaveBeenCalledTimes(1);
  expect(mockQfSync).not.toHaveBeenCalled();
  const latest = renderHook(() => useSync());
  await waitFor(() => expect(latest.result.current.status).toBe("synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(2);
  latest.unmount();

  mockFullSync.mockClear();
  const first = deferred<Summary>(), blocked = deferred<void>();
  let suspended = false;
  const attempted = jest.fn();
  mockFullSync.mockReturnValueOnce(first.promise);
  const committedDb = mockDb;
  const view = renderHook(
    () => {
      const sync = useSync();
      if (suspended) { attempted(); throw blocked.promise; }
      return sync;
    },
    { wrapper: ({ children }: { children: React.ReactNode }) => <Suspense fallback={null}>{children}</Suspense> },
  );
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
  mockDb = { synthetic: "speculative" };
  await act(async () => { suspended = true; React.startTransition(() => view.rerender({})); });
  expect(attempted).toHaveBeenCalled();
  try {
    await act(async () => first.resolve(HEALTHY));
    expect(mockFullSync.mock.calls.map(([db]) => db)).toEqual([committedDb]);
  } finally {
    await act(async () => { suspended = false; blocked.resolve(); view.rerender({}); });
  }
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(2));
  expect(mockFullSync.mock.calls.map(([db]) => db)).toEqual([committedDb, mockDb]);
});

it.each(["partial", "failed"] as const)("keeps %s visible without success timer and recovers on retry", async (status) => {
  const summary: Summary = { ...HEALTHY, status, pushed: 0, pulled: status === "partial" ? 3 : 0 };
  mockFullSync.mockResolvedValueOnce(summary);
  mockCount.mockResolvedValue(2);
  const { result } = renderHook(() => useSync());
  await waitFor(() => expect(result.current.status).toBe("error"));
  expect(result.current.pendingCount).toBe(2);
  expect(mockStats).toHaveBeenCalledTimes(1);
  if (status === "partial") expect(emitSyncCompleted).toHaveBeenCalledWith(summary);
  else expect(emitSyncCompleted).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(5000); });
  expect(result.current.status).toBe("error");
  mockCount.mockResolvedValue(0);
  await act(async () => { await result.current.triggerSync(); });
  expect(result.current.status).toBe("synced");
  await act(async () => { jest.advanceTimersByTime(3000); });
  expect(result.current.status).toBe("idle");
});

it.each(["failed", "needs_reauth", "not_connected", "synced"] as const)("evaluates enabled QF %s result", async (status) => {
  mockQfSync.mockResolvedValue({ status, pushed: 0, pulled: 0 });
  mockQfCount.mockResolvedValue(status === "not_connected" ? 4 : status === "failed" ? 2 : 0);
  const { result } = renderHook(() => useSync());
  const expected = status === "failed" || status === "needs_reauth" ? "error" : "synced";
  await waitFor(() => expect(result.current.status).toBe(expected));
  expect(mockQfSync).toHaveBeenCalledTimes(1);
  expect(result.current.pendingCount).toBe(status === "not_connected" ? 4 : status === "failed" ? 2 : 0);
  if (expected === "error") {
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(result.current.status).toBe("error");
  }
});

it.each(["synced", "failed"] as const)("ignores disabled QF gate while keeping ordinary %s status", async (status) => {
  mockQfEnabled = false;
  mockQfCount.mockResolvedValue(7);
  mockFullSync.mockResolvedValue({ ...HEALTHY, status });
  const { result } = renderHook(() => useSync());
  await waitFor(() => expect(result.current.status).toBe(status === "synced" ? "synced" : "error"));
  expect(result.current.pendingCount).toBe(0);
  expect(mockQfCount).not.toHaveBeenCalled();
  expect(mockQfSync).not.toHaveBeenCalled();
});

it("waits for final pending counts, detects late queued rows, refreshes counts on error, and drops retired error counts", async () => {
  const countDef = deferred<number>();
  mockCount.mockReturnValue(countDef.promise);
  const v1 = renderHook(() => useSync());
  await waitFor(() => expect(mockQfSync).toHaveBeenCalledTimes(1));
  expect(v1.result.current.status).toBe("syncing");
  await act(async () => countDef.resolve(0));
  await waitFor(() => expect(v1.result.current.status).toBe("synced"));
  v1.unmount();

  mockCount.mockReset().mockResolvedValue(1);
  const v2 = renderHook(() => useSync());
  await waitFor(() => expect(v2.result.current.status).toBe("error"));
  expect(v2.result.current.pendingCount).toBe(1);
  v2.unmount();

  mockFullSync.mockRejectedValueOnce(new Error("Synthetic connection lost"));
  mockCount.mockResolvedValue(3);
  mockQfCount.mockResolvedValue(2);
  mockStats.mockClear();
  mockQfSync.mockClear();
  const v3 = renderHook(() => useSync());
  await waitFor(() => expect(v3.result.current.status).toBe("error"));
  await waitFor(() => expect(v3.result.current.pendingCount).toBe(5));
  expect(mockStats).not.toHaveBeenCalled();
  expect(mockQfSync).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith("[Sync] Error:", "Synthetic connection lost");
  await act(async () => { jest.advanceTimersByTime(5000); });
  expect(v3.result.current.status).toBe("error");
  v3.unmount();

  mockFullSync.mockClear();
  mockQfCount.mockResolvedValue(0);
  const oldCount = deferred<number>(), entered = deferred<void>();
  mockFullSync.mockRejectedValueOnce(new Error("Synthetic old-owner failure"));
  mockCount.mockImplementation(async () => {
    if (mockSession?.user.id === A && mockFullSync.mock.calls.length === 1) { entered.resolve(); return oldCount.promise; }
    return 0;
  });
  const v4 = renderHook(() => useSync());
  await act(async () => { await entered.promise; });
  await act(async () => { activate(session(2)); v4.rerender({}); });
  expect(v4.result.current.pendingCount).toBe(0);
  await act(async () => oldCount.resolve(77));
  await waitFor(() => expect(v4.result.current.status).toBe("synced"));
  expect(v4.result.current.pendingCount).toBe(0);
  expect(mockFullSync).toHaveBeenCalledTimes(2);
});

it("pushes queued changes after ~20s debounce and syncs on app background", async () => {
  const appState = spyAppState();
  const { result } = renderHook(() => useSync());
  await waitFor(() => expect(result.current.status).toBe("synced"));
  expect(mockFullSync).toHaveBeenCalledTimes(1);

  act(() => {
    for (const l of mockQueuedListeners) l();
    for (const l of mockQueuedListeners) l();
  });
  await act(async () => { jest.advanceTimersByTime(19_000); });
  expect(mockFullSync).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(1_500); });
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(2));

  await act(async () => appState.emit("background"));
  await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(3));
});

describe("W07 restore pause and consent", () => {
  type ConsentSummary = Extract<Summary, { status: "needs_restore_consent" }>;
  const consent = (token = "token-1"): ConsentSummary => ({
    status: "needs_restore_consent", pushed: 0, pulled: 0, accountRestored: false, localDataReplaced: false,
    request: {
      token, userId: A, accountEmail: null,
      summary: { categories: [{ key: "bookmarks", count: 1 }], pendingChanges: 0 },
      preparedAt: Date.now(), expiresAt: Date.now() + 5 * 60_000,
    },
  });

  it("shows stored pause offline and stops all automatic triggers while paused", async () => {
    mockPause.mockResolvedValue("pending_consent");
    jest.mocked(NetInfo.fetch).mockResolvedValue(network(false));
    const v1 = renderHook(() => useSync());
    await waitFor(() => expect(getRestoreConsentView()).toMatchObject({ userId: A, pause: "pending_consent" }));
    expect(mockFullSync).not.toHaveBeenCalled();
    v1.unmount();

    mockPause.mockClear().mockResolvedValue("cancelled");
    jest.mocked(NetInfo.fetch).mockResolvedValue(network(true));
    const appState = spyAppState();
    Object.defineProperty(appState.AppState, "currentState", { value: "active", configurable: true });
    renderHook(() => useSync());
    await waitFor(() => expect(mockPause).toHaveBeenCalledTimes(1));
    expect(getRestoreConsentView()).toMatchObject({ userId: A, pause: "cancelled", request: null });

    const netListener = latestNetListener();
    await act(async () => { appState.emit("active"); appState.emit("background"); });
    await act(async () => { for (const l of mockQueuedListeners) l(); jest.advanceTimersByTime(20_000); });
    await act(async () => { netListener(network(true)); jest.advanceTimersByTime(RECONNECT_SYNC_DEBOUNCE_MS); });
    await act(async () => { jest.advanceTimersByTime(5 * 60_000); });
    expect(mockPause.mock.calls.length).toBeGreaterThan(4);
    expect(mockFullSync).not.toHaveBeenCalled();
    expect(mockStats).not.toHaveBeenCalled();
    expect(mockQfSync).not.toHaveBeenCalled();
    expect(emitSyncCompleted).not.toHaveBeenCalled();
  });

  it("opens consent without follow-up work, accepts with token, cancels/resumes, and drops on account switch", async () => {
    mockFullSync.mockResolvedValueOnce(consent());
    const { result, rerender } = renderHook(() => useSync());
    await waitFor(() => expect(getRestoreConsentView().request?.token).toBe("token-1"));
    expect(getRestoreConsentView().pause).toBe("pending_consent");
    expect(mockStats).not.toHaveBeenCalled();
    expect(mockQfSync).not.toHaveBeenCalled();
    expect(emitSyncCompleted).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");

    mockAccept.mockResolvedValueOnce({ ...HEALTHY, accountRestored: true, localDataReplaced: true, restoreCompleted: true });
    const consentHook = renderHook(() => useRestoreConsent(A));
    await act(async () => { consentHook.result.current.accept(); });
    await waitFor(() => expect(result.current.status).toBe("synced"));
    expect(mockAccept).toHaveBeenCalledWith(mockDb, "token-1");
    expect(getRestoreConsentView()).toMatchObject({ request: null, pause: null, busy: null });
    expect(mockStats).toHaveBeenCalledTimes(1);
    expect(emitSyncCompleted).toHaveBeenCalledTimes(1);

    // Cancel -> stored pause -> Resume sync
    mockFullSync.mockResolvedValueOnce(consent("token-2"));
    await act(async () => { await result.current.triggerSync(); });
    await waitFor(() => expect(getRestoreConsentView().request?.token).toBe("token-2"));
    await act(async () => { consentHook.result.current.cancel(); });
    await waitFor(() => expect(getRestoreConsentView()).toMatchObject({ request: null, pause: "cancelled" }));
    expect(mockCancel).toHaveBeenCalledTimes(1);

    const pauseHook = renderHook(() => useSyncRestorePause(A));
    expect(pauseHook.result.current.paused).toBe(true);
    mockFullSync.mockResolvedValueOnce(consent("resumed"));
    await act(async () => { pauseHook.result.current.resume(); });
    await waitFor(() => expect(getRestoreConsentView().request?.token).toBe("resumed"));
    expect(mockFullSync).toHaveBeenLastCalledWith(mockDb, { resume: true });

    // Drops prepared request on account transition
    mockClearConsent.mockClear();
    await act(async () => { activate(session(2)); rerender({}); });
    expect(mockClearConsent).toHaveBeenCalled();
    expect(getRestoreConsentView()).toMatchObject({ userId: B, request: null, pause: null });
  });

  it.each(["stale", "expired", "failed"])("requires preparation and separate confirmation after %s consent", async (issue) => {
    mockFullSync.mockResolvedValueOnce(consent("old"));
    renderHook(() => useSync());
    await waitFor(() => expect(getRestoreConsentView().request?.token).toBe("old"));
    if (issue === "failed") mockAccept.mockRejectedValueOnce(new Error("restore rolled back"));
    else mockAccept.mockResolvedValueOnce({ ...HEALTHY, status: issue === "stale" ? "restore_consent_stale" : "restore_consent_invalid" });
    mockRefreshConsent.mockResolvedValueOnce({
      request: { ...consent("fresh").request, summary: { categories: [{ key: "bookmarks", count: 3 }], pendingChanges: 2 } },
      pause: "pending_consent",
    });
    const dialog = render(<RestoreConsentDialog />);
    const useAccount = strings.en.syncRestoreUseAccount;
    await act(async () => fireEvent.press(dialog.getByText(useAccount)));
    expect(getRestoreConsentView().issue).toBe(issue);
    expect(mockRefreshConsent).not.toHaveBeenCalled();
    expect(dialog.queryByText(useAccount)).toBeNull();
    expect(dialog.queryByText(strings.en.sharedTryAgain)).toBeNull();

    await act(async () => fireEvent.press(dialog.getByText(strings.en.syncRestorePrepareAgain)));
    expect(dialog.getByText(/Bookmarks: 3/)).toBeTruthy();
    expect(dialog.getByText(/Pending sync changes: 2/)).toBeTruthy();
    expect(getRestoreConsentView().issue).toBeNull();
    expect(mockAccept).toHaveBeenCalledTimes(1);
    expect(mockFullSync).toHaveBeenCalledTimes(1);
    expect(mockStats).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(dialog.getByText(useAccount)));
    expect(mockAccept).toHaveBeenLastCalledWith(mockDb, "fresh");
  });

  it("debounces reconnect, cancels on offline transition, and ignores unknown connectivity", async () => {
    const { result } = renderHook(() => useSync());
    await waitFor(() => expect(result.current.status).toBe("synced"));
    const listener = latestNetListener();
    await act(async () => {
      listener(network(true));
      jest.advanceTimersByTime(1_000);
      listener(network(false));
      jest.advanceTimersByTime(RECONNECT_SYNC_DEBOUNCE_MS);
    });
    expect(mockFullSync).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("offline");
    await act(async () => listener(network(null)));
    expect(result.current.status).toBe("offline");
    await act(async () => { listener(network(true)); listener(network(true)); jest.advanceTimersByTime(RECONNECT_SYNC_DEBOUNCE_MS); });
    await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(2));
  });
});

describe("W14 account status details and view-replacement restore announcements", () => {
  it("records lastSyncedAt, classifies failed/partial/offline, respects pause, and queues syncNow behind active run", async () => {
    const { result } = renderHook(() => useSync());
    await waitFor(() => expect(result.current.status).toBe("synced"));
    expect(result.current.failure).toBeNull();
    expect(Date.parse(result.current.lastSyncedAt ?? "")).not.toBeNaN();
    const lastSuccess = result.current.lastSyncedAt;

    mockFullSync.mockResolvedValueOnce({ ...HEALTHY, status: "failed" });
    await act(async () => { await result.current.syncNow(); });
    expect(result.current.status).toBe("error");
    expect(result.current.failure).toBe("failed");
    expect(result.current.lastSyncedAt).toBe(lastSuccess);

    mockFullSync.mockResolvedValueOnce({ ...HEALTHY, status: "partial" });
    await act(async () => { await result.current.syncNow(); });
    expect(result.current.failure).toBe("partial");

    jest.mocked(NetInfo.fetch).mockResolvedValueOnce(network(false));
    await act(async () => { await result.current.syncNow(); });
    expect(result.current.failure).toBe("offline");

    // Queues syncNow behind in-progress run
    const first = deferred<Summary>();
    mockFullSync.mockClear().mockReturnValueOnce(first.promise);
    act(() => { void result.current.triggerSync(); });
    await waitFor(() => expect(mockFullSync).toHaveBeenCalledTimes(1));
    let manual: Promise<void> | undefined;
    act(() => { manual = result.current.syncNow(); });
    await act(async () => { first.resolve(HEALTHY); await manual; });
    expect(mockFullSync).toHaveBeenCalledTimes(2);
  });

  it("keeps Sync now behind a stored restore pause", async () => {
    mockPause.mockResolvedValue("cancelled");
    const { result } = renderHook(() => useSync());
    await waitFor(() => expect(mockPause).toHaveBeenCalled());
    await act(async () => { await result.current.syncNow(); });
    expect(mockFullSync).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
  });

  it.each(["during fullSync", "during profile stats"] as const)(
    "announces restored rows when the view is replaced %s for the same session",
    async (when) => {
      const restored: Summary = { status: "synced", pushed: 0, pulled: 71, accountRestored: true, localDataReplaced: false, restoreCompleted: true };
      const syncDef = deferred<Summary>(), statsDef = deferred<void>();
      if (when === "during fullSync") mockFullSync.mockReturnValueOnce(syncDef.promise);
      else { mockFullSync.mockResolvedValueOnce(restored); mockStats.mockReturnValueOnce(statsDef.promise); }

      const first = renderHook(() => useSync());
      await waitFor(() => expect(when === "during fullSync" ? mockFullSync : mockStats).toHaveBeenCalledTimes(1));
      if (when === "during profile stats") first.unmount();
      const second = renderHook(() => useSync());
      await act(async () => (when === "during fullSync" ? syncDef.resolve(restored) : statsDef.resolve()));
      await waitFor(() => expect(second.result.current.status).toBe("synced"));
      expect(jest.mocked(emitSyncCompleted).mock.calls.some(([s]) => s.pulled === 71)).toBe(true);
    },
  );
});
