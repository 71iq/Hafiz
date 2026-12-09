import React, { StrictMode, useEffect } from "react";
import { act, render, waitFor } from "@testing-library/react-native";
import {
  isCancelledError,
  onlineManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  useQueryClient,
} from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import RootLayout from "@/app/_layout";
import { authCommands } from "@/lib/auth/commands";
import { useAuthStore } from "@/lib/auth/store";
import { bindAuthQueryCache } from "@/lib/query/auth-cache-lifecycle";
import { deferred } from "../jest/async";
import { makeSession } from "../jest/auth";

let mockRootClient: QueryClient | null = null;
let mockObserveViewer = false;
const mockViewerRead = jest.fn<Promise<string>, []>();
const mockViewerKey = ["currentUserPublicAchievementUnlocks", "00000000-0000-4000-8000-000000000001"];
const mockLoadFonts = jest.fn<Promise<void>, []>(async () => undefined);

jest.mock("@/global.css", () => ({}));
jest.mock("expo-font", () => ({ loadAsync: () => mockLoadFonts() }));
jest.mock("expo-splash-screen", () => ({ preventAutoHideAsync: jest.fn(), hideAsync: jest.fn(async () => undefined) }));
jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const ViewerProbe = () => {
    const { useQuery } = jest.requireActual<typeof import("@tanstack/react-query")>("@tanstack/react-query");
    const result = useQuery({ queryKey: mockViewerKey, queryFn: () => mockViewerRead(), staleTime: Infinity });
    return React.createElement(Text, { testID: "viewer-result" }, result.data ?? "empty viewer result");
  };
  const Stack = ({ children }: { children: React.ReactNode }) => {
    const { useQueryClient } = jest.requireActual<typeof import("@tanstack/react-query")>("@tanstack/react-query");
    mockRootClient = useQueryClient();
    return React.createElement(View, { testID: "root-stack" }, children, mockObserveViewer ? React.createElement(ViewerProbe) : null);
  };
  Stack.Screen = () => null;
  return {
    Stack,
    usePathname: () => "/profile",
    useRootNavigationState: () => undefined,
    useNavigationContainerRef: () => ({ current: null }),
  };
});
jest.mock("@rn-primitives/portal", () => ({ PortalHost: () => null }));
jest.mock("@/lib/auth/password-recovery", () => ({ PasswordRecoveryProvider: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/lib/database/provider", () => ({
  DatabaseProvider: ({ children }: { children: React.ReactNode }) => children,
  useDatabaseStatus: () => ({ db: null }),
}));
jest.mock("@/lib/audio/ayah-audio", () => ({ AyahAudioProvider: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/lib/settings/context", () => ({
  SettingsProvider: ({ children }: { children: React.ReactNode }) => children,
  useSettings: () => ({ isDark: false, themeSurface: "#FFFFFF" }),
}));
jest.mock("@/lib/fonts/ui-fonts", () => ({ UI_FONTS: {}, loadUiFontsWeb: async () => undefined }));
jest.mock("@/lib/widget/use-widget-publishing", () => ({ useWidgetPublishing: () => undefined }));
jest.mock("@/lib/widget/tap", () => ({ useWidgetTaps: () => undefined }));
jest.mock("@/lib/notifications/use-reminder-scheduling", () => ({
  useReminderScheduling: () => undefined,
  useReminderResponses: () => undefined,
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => false,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  },
  updateOwnedPassword: jest.fn(),
  signOutOwnedSession: jest.fn(),
  restoreOwnedSession: jest.fn(),
  readOwnedSession: jest.fn(),
}));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => false, isQfLoginEnabled: () => false }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));

const scopedRoots = [
  "reflectionFeed",
  "reflections",
  "reflectionComments",
  "reflectionCount",
  "currentUserPublicAchievementUnlocks",
] as const;
const publicKeys = [
  ["leaderboard", "daily"],
  ["publicProfile", "synthetic-user"],
  ["publicAchievementUnlocks", "synthetic-user"],
  ["publicReviewActivity", "synthetic-user"],
  ["publicSurahProgress", "synthetic-user"],
  ["reflectionFeedOptions", "en"],
] as const;
const userA = makeSession(1).user.id;
const userB = makeSession(2).user.id;
let serial = 0;
const sessionFor = (index: 1 | 2 | 3): Session => makeSession(index, ++serial);
const setIdentity = (session: Session | null) => act(() => useAuthStore.setState({ session, user: session?.user ?? null }));
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const seed = (qc: QueryClient) => {
  scopedRoots.forEach((root) => qc.setQueryData([root, "seed"], root));
  publicKeys.forEach((key) => qc.setQueryData([...key], key.join("/")));
};
const scopedData = (qc: QueryClient) => scopedRoots.map((root) => qc.getQueryData([root, "seed"]));
const expectScopedCleared = (qc: QueryClient) => expect(scopedData(qc)).toEqual(scopedRoots.map(() => undefined));
const expectScopedPresent = (qc: QueryClient) => expect(scopedData(qc)).toEqual([...scopedRoots]);
const expectPublicPresent = (qc: QueryClient) =>
  publicKeys.forEach((key) => expect(qc.getQueryData([...key])).toBe(key.join("/")));

beforeEach(() => {
  mockRootClient = null;
  mockObserveViewer = false;
  mockViewerRead.mockReset().mockResolvedValue("current viewer result");
  mockLoadFonts.mockReset().mockResolvedValue(undefined);
  useAuthStore.setState({ session: null, user: null, profile: null, isLoading: false, isInitialized: true, error: null });
});
afterEach(() => {
  mockRootClient?.clear();
  onlineManager.setOnline(true);
  jest.restoreAllMocks();
  useAuthStore.setState({ session: null, user: null, profile: null, isLoading: false, isInitialized: true, error: null });
});

describe("auth-scoped query cache lifecycle", () => {
  it("evicts scoped roots on initial bind, account switches, sign-out, same-user new session, A-B-A, and explicit intent while preserving public roots and empty cache", async () => {
    const qc = client();
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    const stopEmpty = bindAuthQueryCache(qc);
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    expect(qc.getQueryData(["leaderboard", "daily", 0])).toBeUndefined();
    stopEmpty();

    const qc1 = client();
    seed(qc1);
    const stop1 = bindAuthQueryCache(qc1);
    expectScopedCleared(qc1);
    expectPublicPresent(qc1);
    stop1();

    const qc2 = client(),
      origA = sessionFor(1);
    setIdentity(origA);
    seed(qc2);
    const stop2 = bindAuthQueryCache(qc2);
    expectScopedCleared(qc2);

    seed(qc2);
    setIdentity(sessionFor(2));
    expectScopedCleared(qc2);
    expectPublicPresent(qc2);

    seed(qc2);
    setIdentity(sessionFor(2));
    expectScopedCleared(qc2);

    seed(qc2);
    setIdentity(null);
    expectScopedCleared(qc2);

    setIdentity(origA);
    const owner = authCommands.captureOwner();
    seed(qc2);
    act(() => {
      const b = sessionFor(2);
      useAuthStore.setState({ session: b, user: b.user });
      expectScopedCleared(qc2);
      seed(qc2);
      useAuthStore.setState({ session: origA, user: origA.user });
    });
    expect(owner.isCurrent()).toBe(false);
    expectScopedCleared(qc2);
    expectPublicPresent(qc2);

    seed(qc2);
    await authCommands.transition(async () => useAuthStore.setState({ isLoading: true }));
    expectScopedCleared(qc2);
    expectPublicPresent(qc2);

    seed(qc2);
    const cur = useAuthStore.getState().session!;
    setIdentity({
      ...cur,
      access_token: cur.access_token.replace(/[^.]+$/, "cmVmcmVzaGVk"),
      user: { ...cur.user, user_metadata: { name: "new metadata" } },
    });
    expectScopedPresent(qc2);
    expectPublicPresent(qc2);

    stop2();
    qc.clear();
    qc1.clear();
    qc2.clear();
  });

  it("handles unbind/rebind, StrictMode remount, detached intent detection, and independent clients", async () => {
    const first = client(),
      second = client();
    setIdentity(sessionFor(1));
    seed(first);
    seed(second);
    const stopFirst = bindAuthQueryCache(first);
    expectScopedCleared(first);
    expectScopedPresent(second);
    const stopSecond = bindAuthQueryCache(second);
    expectScopedCleared(second);
    seed(first);
    seed(second);

    stopFirst();
    const sameRebind = bindAuthQueryCache(first);
    expectScopedPresent(first);
    sameRebind();

    function Binding() {
      const current = useQueryClient();
      useEffect(() => bindAuthQueryCache(current), [current]);
      return null;
    }
    const view = render(
      <StrictMode>
        <QueryClientProvider client={first}>
          <Binding />
        </QueryClientProvider>
      </StrictMode>,
    );
    expectScopedPresent(first);
    view.unmount();
    expectScopedPresent(first);

    setIdentity(sessionFor(2));
    expectScopedPresent(first);
    expectScopedCleared(second);
    const rebindFirst = bindAuthQueryCache(first);
    expectScopedCleared(first);
    seed(first);
    rebindFirst();

    await authCommands.transition(async () => undefined);
    expectScopedPresent(first);
    const rebindAfterIntent = bindAuthQueryCache(first);
    expectScopedCleared(first);
    expectPublicPresent(first);
    rebindAfterIntent();
    stopSecond();
    first.clear();
    second.clear();
  });

  it("aborts scoped pending observer queries without cancelling public queries or invoking old-viewer queryFn", async () => {
    const qc = client();
    setIdentity(sessionFor(1));
    const stop = bindAuthQueryCache(qc);
    const priv = deferred<string>(),
      pub = deferred<string>();
    let privSig: AbortSignal | undefined,
      pubSig: AbortSignal | undefined;
    const privObs = new QueryObserver(qc, {
      queryKey: ["reflectionFeed", "pending"],
      queryFn: ({ signal }) => ((privSig = signal), priv.promise),
    });
    const pubObs = new QueryObserver(qc, {
      queryKey: ["publicProfile", "pending"],
      queryFn: ({ signal }) => ((pubSig = signal), pub.promise),
    });
    const resolvedKey = ["reflectionComments", "resolved-observer"];
    qc.setQueryData(resolvedKey, "A result");
    const oldRead = jest.fn(async () => "old-viewer transport");
    const resObs = new QueryObserver(qc, { queryKey: resolvedKey, queryFn: oldRead, staleTime: Infinity });
    const u1 = privObs.subscribe(() => undefined),
      u2 = pubObs.subscribe(() => undefined),
      u3 = resObs.subscribe(() => undefined);
    try {
      await waitFor(() => expect(privSig && pubSig).toBeTruthy());
      expect(resObs.getCurrentResult().data).toBe("A result");
      setIdentity(sessionFor(2));
      expect(privSig?.aborted).toBe(true);
      expect(pubSig?.aborted).toBe(false);
      expect(resObs.getCurrentResult().data).toBeUndefined();
      expect(qc.getQueryData(resolvedKey)).toBeUndefined();
      expect(oldRead).not.toHaveBeenCalled();
      await act(async () => {
        priv.resolve("late private");
        pub.resolve("public result");
        await Promise.resolve();
      });
      expect(qc.getQueryData(["reflectionFeed", "pending"])).toBeUndefined();
      await waitFor(() => expect(qc.getQueryData(["publicProfile", "pending"])).toBe("public result"));
    } finally {
      u1();
      u2();
      u3();
      privObs.destroy();
      pubObs.destroy();
      resObs.destroy();
      stop();
      qc.clear();
    }
  });
});

describe("query cancellation boundaries and reentrant races", () => {
  it.each(scopedRoots)("ignores late rejected %s transport after cancellation", async (root) => {
    const qc = client();
    setIdentity(sessionFor(1));
    const stop = bindAuthQueryCache(qc),
      transport = deferred<string>(),
      key = [root, "held-rejection"];
    let signal: AbortSignal | undefined;
    const result = qc
      .fetchQuery({ queryKey: key, queryFn: (ctx) => ((signal = ctx.signal), transport.promise) })
      .catch((e: unknown) => e);
    expect(signal?.aborted).toBe(false);
    setIdentity(sessionFor(2));
    expect(signal?.aborted).toBe(true);
    expect(isCancelledError(await result)).toBe(true);
    await act(async () => {
      transport.reject(new Error("late transport failure"));
      await Promise.resolve();
    });
    expect(qc.getQueryState(key)).toBeUndefined();
    stop();
    qc.clear();
  });

  it("isolates non-cooperative A-B-A transports and preserves pending public errors", async () => {
    const qc = client(),
      original = sessionFor(1);
    setIdentity(original);
    const stop = bindAuthQueryCache(qc),
      tPriv = deferred<string>(),
      tPub = deferred<string>();
    const privKey = ["currentUserPublicAchievementUnlocks", userA],
      pubKey = ["publicSurahProgress", "public-target"];
    const old = qc.fetchQuery({ queryKey: privKey, queryFn: () => tPriv.promise }).catch((e: unknown) => e);
    const pub = qc.fetchQuery({ queryKey: pubKey, queryFn: () => tPub.promise }).catch((e: unknown) => e);
    const pubErr = new Error("public request failed");
    setIdentity(sessionFor(2));
    setIdentity(original);
    expect(isCancelledError(await old)).toBe(true);
    qc.setQueryData(privKey, "fresh A result");
    tPub.reject(pubErr);
    expect(await pub).toBe(pubErr);
    expect(qc.getQueryState(pubKey)?.error).toBe(pubErr);
    await act(async () => {
      tPriv.resolve("obsolete A result");
      await Promise.resolve();
    });
    expect(qc.getQueryData(privKey)).toBe("fresh A result");
    stop();
    qc.clear();
  });

  it("handles reentrant replacement owner, detach-during-cancel, snapshot retirement on unbind, and same-owner notification non-restart", async () => {
    const qc1 = client();
    setIdentity(sessionFor(1));
    const stop1 = bindAuthQueryCache(qc1),
      k1 = ["reflectionFeed", "reentrant"],
      t1 = deferred<string>(),
      c = sessionFor(3);
    qc1.setQueryData(k1, "A data");
    const p1 = qc1.fetchQuery({ queryKey: k1, queryFn: () => t1.promise }).catch((e: unknown) => e);
    let replaced = false;
    const u1 = qc1.getQueryCache().subscribe((e) => {
      if (!replaced && e.type === "updated" && e.query.queryKey[0] === "reflectionFeed" && useAuthStore.getState().user?.id === userB) {
        replaced = true;
        useAuthStore.setState({ session: c, user: c.user });
        qc1.setQueryData(k1, "fresh C data");
      }
    });
    setIdentity(sessionFor(2));
    expect(replaced).toBe(true);
    await p1;
    expect(useAuthStore.getState().user?.id).toBe(c.user.id);
    expect(qc1.getQueryData(k1)).toBe("fresh C data");
    await act(async () => {
      t1.resolve("late A");
      await Promise.resolve();
    });
    expect(qc1.getQueryData(k1)).toBe("fresh C data");
    u1();
    stop1();
    qc1.clear();

    const qc2 = client();
    setIdentity(sessionFor(1));
    const stop2 = bindAuthQueryCache(qc2),
      k2 = ["reflections", "stop-first"],
      k2b = ["reflectionComments", "untouched"],
      t2 = deferred<string>();
    qc2.setQueryData(k2, "A first");
    qc2.setQueryData(k2b, "A remaining");
    const p2 = qc2.fetchQuery({ queryKey: k2, queryFn: () => t2.promise }).catch((e: unknown) => e);
    let detached = false;
    const u2 = qc2.getQueryCache().subscribe((e) => {
      if (!detached && e.type === "updated" && e.query.queryKey[0] === "reflections" && useAuthStore.getState().user?.id === userB) {
        detached = true;
        stop2();
        qc2.setQueryData(k2, "fresh B after detached");
        qc2.setQueryData(k2b, "fresh B");
      }
    });
    setIdentity(sessionFor(2));
    expect(detached).toBe(true);
    await p2;
    expect(qc2.getQueryData(k2)).toBe("fresh B after detached");
    expect(qc2.getQueryData(k2b)).toBe("fresh B");
    t2.resolve("late A");
    await Promise.resolve();
    expect(qc2.getQueryData(k2)).toBe("fresh B after detached");
    const rebound = bindAuthQueryCache(qc2);
    expect(qc2.getQueryData(k2b)).toBe("fresh B");
    u2();
    rebound();
    qc2.clear();

    const qc3 = client();
    setIdentity(sessionFor(1));
    const stop3 = bindAuthQueryCache(qc3),
      k3 = ["reflections", "same-owner-notification"];
    qc3.setQueryData(k3, "A data");
    let resets = 0;
    const u3 = qc3.getQueryCache().subscribe((e) => {
      if (e.type === "updated" && e.query.queryKey[1] === "same-owner-notification" && e.query.state.data === undefined && useAuthStore.getState().user?.id === userB) {
        resets += 1;
        if (resets < 3) useAuthStore.setState({ isLoading: !useAuthStore.getState().isLoading });
      }
    });
    setIdentity(sessionFor(2));
    expect(resets).toBe(1);
    expect(qc3.getQueryData(k3)).toBeUndefined();
    u3();
    stop3();
    qc3.clear();
  });

  it.each(["fresh B data", null, [], "with-store-notify"] as const)(
    "retains fresh same-owner data published synchronously during reset (%p)",
    (variant) => {
      const qc = client(),
        key = ["reflections", "reset-pub"],
        fresh = variant === "with-store-notify" ? "fresh B data" : variant;
      setIdentity(sessionFor(1));
      const stop = bindAuthQueryCache(qc);
      qc.setQueryData(key, "A data");
      let replaced = false;
      const unsub = qc.getQueryCache().subscribe((e) => {
        if (!replaced && e.type === "updated" && e.query.queryKey[1] === "reset-pub" && e.query.state.data === undefined && useAuthStore.getState().user?.id === userB) {
          replaced = true;
          qc.setQueryData(key, fresh);
          if (variant === "with-store-notify") useAuthStore.setState({ isLoading: true });
        }
      });
      setIdentity(sessionFor(2));
      expect(replaced).toBe(true);
      expect(qc.getQueryData(key)).toBe(fresh);
      unsub();
      stop();
      qc.clear();
    },
  );

  it.each(["resolve", "reject", "paused"] as const)(
    "preserves fresh work admitted by reset (%s) without aborting it",
    async (kind) => {
      const qc = client();
      if (kind === "paused") qc.mount();
      setIdentity(sessionFor(1));
      const stop = bindAuthQueryCache(qc),
        key = ["reflectionFeed", "reset-admitted"],
        transport = deferred<string>(),
        read = jest.fn(async () => "fresh B data"),
        c = sessionFor(3);
      qc.setQueryData(key, "A data");
      let pending: Promise<unknown> | undefined,
        started = false,
        aborted = false;
      const unsub = qc.getQueryCache().subscribe((e) => {
        if (!started && e.type === "updated" && e.query.queryKey[1] === "reset-admitted" && e.query.state.data === undefined && useAuthStore.getState().user?.id === userB) {
          started = true;
          pending = qc
            .fetchQuery({
              queryKey: key,
              networkMode: kind === "paused" ? "online" : "always",
              queryFn:
                kind === "paused"
                  ? read
                  : ({ signal }) => {
                      signal.addEventListener("abort", () => {
                        aborted = true;
                        useAuthStore.setState({ session: c, user: c.user });
                        qc.setQueryData(key, "fresh C data");
                      });
                      return transport.promise;
                    },
            })
            .catch((err: unknown) => err);
        }
      });
      try {
        if (kind === "paused") onlineManager.setOnline(false);
        setIdentity(sessionFor(2));
        expect(started).toBe(true);
        if (kind === "paused") {
          expect(qc.getQueryState(key)?.fetchStatus).toBe("paused");
          expect(read).not.toHaveBeenCalled();
          onlineManager.setOnline(true);
          expect(await pending).toBe("fresh B data");
          expect(qc.getQueryData(key)).toBe("fresh B data");
        } else {
          expect(aborted).toBe(false);
          if (kind === "resolve") {
            transport.resolve("fresh B data");
            await pending;
            expect(qc.getQueryData(key)).toBe("fresh B data");
          } else {
            const err = new Error("current B failure");
            transport.reject(err);
            expect(await pending).toBe(err);
            expect(qc.getQueryState(key)?.error).toBe(err);
          }
        }
      } finally {
        unsub();
        stop();
        onlineManager.setOnline(true);
        transport.resolve("cleanup");
        await pending;
        if (kind === "paused") qc.unmount();
        qc.clear();
      }
    },
  );

  it.each(
    ([false, true] as const).flatMap((crossKey) =>
      (["fresh B data", null, []] as const).map((fresh) => ({ crossKey, fresh })),
    ),
  )("retains cancellation publication crossKey=$crossKey value=$fresh", async ({ crossKey, fresh }) => {
    const qc = client(),
      first = ["reflectionFeed", "cancel-pub-1"],
      target = crossKey ? ["reflections", "cancel-pub-2"] : first,
      a = deferred<string>();
    setIdentity(sessionFor(1));
    const stop = bindAuthQueryCache(qc);
    qc.setQueryData(first, "old A 1");
    if (crossKey) qc.setQueryData(target, "old A 2");
    const prevTarget = qc.getQueryCache().find({ queryKey: target, exact: true });
    let published = false;
    const pending = qc
      .fetchQuery({
        queryKey: first,
        queryFn: ({ signal }) => {
          signal.addEventListener("abort", () => {
            if (useAuthStore.getState().user?.id === userB) {
              published = true;
              qc.setQueryData(target, fresh);
            }
          });
          return a.promise;
        },
      })
      .catch((e: unknown) => e);
    try {
      setIdentity(sessionFor(2));
      expect(published).toBe(true);
      expect(qc.getQueryData(target)).toBe(fresh);
      if (crossKey) expect(qc.getQueryCache().find({ queryKey: target, exact: true })).not.toBe(prevTarget);
      a.resolve("late A");
      await pending;
      expect(qc.getQueryData(target)).toBe(fresh);
    } finally {
      stop();
      a.resolve("cleanup");
      await pending;
      qc.clear();
    }
  });

  it.each(
    ([false, true] as const).flatMap((crossKey) =>
      (["resolve", "reject", "cancel"] as const).flatMap((outcome) =>
        ([false, true] as const).map((paused) => ({ crossKey, outcome, paused })),
      ),
    ),
  )("isolates abort-admitted replacement work crossKey=$crossKey outcome=$outcome paused=$paused", async ({ crossKey, outcome, paused }) => {
    const qc = client();
    qc.mount();
    setIdentity(sessionFor(1));
    const stop = bindAuthQueryCache(qc),
      first = ["reflectionFeed", "abort-1"],
      target = crossKey ? ["reflectionComments", "abort-2"] : first,
      a = deferred<string>(),
      b = deferred<string>();
    qc.setQueryData(first, "private A 1");
    if (crossKey) qc.setQueryData(target, "private A 2");
    const prevTarget = qc.getQueryCache().find({ queryKey: target, exact: true });
    let current: Promise<unknown> | undefined,
      signal: AbortSignal | undefined,
      started = false;
    const old = qc
      .fetchQuery({
        queryKey: first,
        queryFn: ({ signal: oldSignal }) => {
          oldSignal.addEventListener("abort", () => {
            if (started) return;
            started = true;
            current = qc
              .fetchQuery({ queryKey: target, queryFn: (ctx) => ((signal = ctx.signal), b.promise) })
              .catch((e: unknown) => e);
          });
          return a.promise;
        },
      })
      .catch((e: unknown) => e);
    try {
      if (paused) onlineManager.setOnline(false);
      setIdentity(sessionFor(2));
      expect(started).toBe(true);
      expect(qc.getQueryCache().find({ queryKey: target, exact: true })).not.toBe(prevTarget);
      expect(qc.getQueryData(target)).toBeUndefined();
      expect(qc.getQueryState(target)?.fetchStatus).toBe(paused ? "paused" : "fetching");
      if (outcome === "cancel") {
        await qc.cancelQueries({ queryKey: target, exact: true });
        expect(isCancelledError(await current)).toBe(true);
        expect(qc.getQueryData(target)).toBeUndefined();
        expect(qc.getQueryState(target)?.error).toBeNull();
      } else {
        onlineManager.setOnline(true);
        await waitFor(() => expect(signal).toBeDefined());
        expect(signal?.aborted).toBe(false);
        if (outcome === "resolve") {
          b.resolve("fresh B");
          expect(await current).toBe("fresh B");
          expect(qc.getQueryData(target)).toBe("fresh B");
        } else {
          const err = new Error("current B failure");
          b.reject(err);
          expect(await current).toBe(err);
          expect(qc.getQueryState(target)?.error).toBe(err);
        }
      }
      a.resolve("late A");
      await old;
      expect(qc.getQueryData(target)).not.toBe("private A 1");
      expect(qc.getQueryData(target)).not.toBe("private A 2");
      expect(qc.getQueryData(target)).not.toBe("late A");
    } finally {
      stop();
      onlineManager.setOnline(true);
      await qc.cancelQueries({ queryKey: target, exact: true });
      a.resolve("cleanup");
      b.resolve("cleanup");
      await Promise.all([old, current]);
      qc.unmount();
      qc.clear();
    }
  });

  it("handles bulk-cancellation replacement isolation, listener/reset error propagation, and in-progress same-owner rebind", async () => {
    const qc1 = client();
    setIdentity(sessionFor(1));
    const stop1 = bindAuthQueryCache(qc1),
      k1 = ["reflectionFeed", "cancel-first"],
      k2 = ["reflections", "cancel-second"],
      a1 = deferred<string>(),
      a2 = deferred<string>(),
      fresh = deferred<string>(),
      c = sessionFor(3);
    qc1.setQueryData(k1, "A1");
    qc1.setQueryData(k2, "A2");
    const p1 = qc1.fetchQuery({ queryKey: k1, queryFn: () => a1.promise }).catch((e: unknown) => e);
    const p2 = qc1.fetchQuery({ queryKey: k2, queryFn: () => a2.promise }).catch((e: unknown) => e);
    let replaced = false,
      started = false,
      sig: AbortSignal | undefined,
      curPending: Promise<unknown> | undefined;
    const u1 = qc1.getQueryCache().subscribe((e) => {
      if (e.type !== "updated") return;
      if (!replaced && e.query.queryKey[1] === "cancel-first" && useAuthStore.getState().user?.id === userB) {
        replaced = true;
        useAuthStore.setState({ session: c, user: c.user });
      }
      if (!started && e.query.queryKey[1] === "cancel-second" && e.query.state.data === undefined && useAuthStore.getState().user?.id === c.user.id) {
        started = true;
        curPending = qc1.fetchQuery({ queryKey: k2, queryFn: (ctx) => ((sig = ctx.signal), fresh.promise) }).catch((er: unknown) => er);
      }
    });
    setIdentity(sessionFor(2));
    expect([replaced, started, sig?.aborted]).toEqual([true, true, false]);
    fresh.resolve("fresh C");
    expect(await curPending).toBe("fresh C");
    a1.resolve("old");
    a2.resolve("old");
    await Promise.all([p1, p2]);
    expect(qc1.getQueryData(k2)).toBe("fresh C");
    u1();
    stop1();
    qc1.clear();

    const qc2 = client(),
      cache2 = qc2.getQueryCache();
    setIdentity(sessionFor(1));
    const stop2 = bindAuthQueryCache(qc2);
    qc2.setQueryData(["reflections", "err-1"], "A1");
    qc2.setQueryData(["reflectionComments", "err-2"], "A2");
    const old2 = [cache2.find({ queryKey: ["reflections", "err-1"], exact: true })!, cache2.find({ queryKey: ["reflectionComments", "err-2"], exact: true })!];
    const lErr = new Error("sentinel removed listener");
    let thrown = false;
    const u2 = cache2.subscribe((e) => {
      if (e.type === "removed" && e.query === old2[0] && !thrown) {
        thrown = true;
        qc2.setQueryData(["reflectionComments", "err-2"], "fresh B");
        throw lErr;
      }
    });
    expect(() => setIdentity(sessionFor(2))).toThrow(lErr);
    expect(old2.map((q) => q.state.data)).toEqual([undefined, undefined]);
    expect(qc2.getQueryData(["reflectionComments", "err-2"])).toBe("fresh B");
    useAuthStore.setState({ isLoading: true });
    expect(qc2.getQueryData(["reflectionComments", "err-2"])).toBeUndefined();
    u2();
    stop2();
    qc2.clear();

    const qc3 = client(),
      cache3 = qc3.getQueryCache();
    setIdentity(sessionFor(1));
    const stop3 = bindAuthQueryCache(qc3);
    qc3.setQueryData(["reflections", "r1"], "A1");
    qc3.setQueryData(["reflectionComments", "r2"], "A2");
    const q3 = cache3.getAll(),
      rErr = new Error("sentinel reset"),
      spy = jest.spyOn(q3[0], "reset").mockImplementation(() => {
        throw rErr;
      });
    expect(() => setIdentity(sessionFor(2))).toThrow(rErr);
    expect(q3[1].state.data).toBeUndefined();
    expect(cache3.getAll()).toEqual([]);
    spy.mockRestore();
    stop3();
    qc3.clear();

    const qc4 = client(),
      cache4 = qc4.getQueryCache();
    setIdentity(sessionFor(1));
    const stop4 = bindAuthQueryCache(qc4);
    qc4.setQueryData(["reflections", "rb1"], "A1");
    qc4.setQueryData(["reflectionComments", "rb2"], "A2");
    const old4 = cache4.find({ queryKey: ["reflections", "rb1"], exact: true })!;
    let rebound4: (() => void) | undefined;
    const u4 = cache4.subscribe((e) => {
      if (e.type === "removed" && e.query === old4) {
        stop4();
        qc4.setQueryData(["reflectionComments", "rb2"], "fresh B");
        rebound4 = bindAuthQueryCache(qc4);
        useAuthStore.setState({ isLoading: true });
      }
    });
    setIdentity(sessionFor(2));
    expect(rebound4).toBeDefined();
    expect(qc4.getQueryData(["reflectionComments", "rb2"])).toBe("fresh B");
    useAuthStore.setState({ isLoading: false });
    expect(qc4.getQueryData(["reflectionComments", "rb2"])).toBe("fresh B");
    u4();
    rebound4?.();
    stop4();
    qc4.clear();
  });
});

describe("actual root cache binding", () => {
  it.each([false, true])("removes viewer cache on account switch through RootLayout, strict=%s", async (strict) => {
    setIdentity(sessionFor(1));
    const screen = render(strict ? <StrictMode><RootLayout /></StrictMode> : <RootLayout />);
    await waitFor(() => expect(screen.getByTestId("root-stack")).toBeTruthy());
    const current = mockRootClient!;
    seed(current);
    setIdentity(sessionFor(2));
    expectScopedCleared(current);
    expectPublicPresent(current);
    screen.unmount();
    seed(current);
    setIdentity(null);
    expectScopedPresent(current);
    current.clear();
  });

  it("binds while native font gate is pending", async () => {
    setIdentity(sessionFor(1));
    const fonts = deferred<void>(),
      spy = jest.spyOn(QueryClient.prototype, "getQueryCache");
    mockLoadFonts.mockReturnValue(fonts.promise);
    const screen = render(<RootLayout />);
    await waitFor(() => expect(mockLoadFonts).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("root-stack")).toBeNull();
    const current = spy.mock.contexts.find((v) => v instanceof QueryClient)!;
    seed(current);
    setIdentity(sessionFor(2));
    expectScopedCleared(current);
    expectPublicPresent(current);
    await act(async () => {
      fonts.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("root-stack")).toBeTruthy());
    expect(mockRootClient).toBe(current);
    screen.unmount();
    current.clear();
  });

  it.each(["same-user-new-session", "batched-original-session-a-b-a"] as const)(
    "clears mounted resolved viewer result and permits fresh read after %s",
    async (kind) => {
      const original = sessionFor(1);
      setIdentity(original);
      const screen = render(<RootLayout />);
      await waitFor(() => expect(screen.getByTestId("root-stack")).toBeTruthy());
      const current = mockRootClient!;
      current.setQueryData(mockViewerKey, "old owner local result");
      const originalQuery = current.getQueryCache().find({ queryKey: mockViewerKey, exact: true });
      const transport = deferred<string>();
      mockViewerRead.mockReturnValue(transport.promise);
      try {
        mockObserveViewer = true;
        screen.rerender(<RootLayout />);
        expect(screen.getByTestId("viewer-result").props.children).toBe("old owner local result");
        expect(mockViewerRead).not.toHaveBeenCalled();
        act(() => {
          if (kind === "batched-original-session-a-b-a") {
            const b = sessionFor(2);
            useAuthStore.setState({ session: b, user: b.user });
            useAuthStore.setState({ session: original, user: original.user });
          } else {
            useAuthStore.setState({ session: { ...sessionFor(1), user: original.user }, user: original.user });
          }
        });
        await waitFor(() => expect(screen.getByTestId("viewer-result").props.children).toBe("empty viewer result"));
        await waitFor(() => expect(mockViewerRead).toHaveBeenCalled());
        await act(async () => {
          transport.resolve("fresh owner local result");
          await Promise.resolve();
        });
        await waitFor(() => expect(screen.getByTestId("viewer-result").props.children).toBe("fresh owner local result"));
        expect(current.getQueryData(mockViewerKey)).toBe("fresh owner local result");
      } finally {
        transport.resolve("cleanup");
        screen.unmount();
        originalQuery?.destroy();
        current.clear();
      }
    },
  );
});
