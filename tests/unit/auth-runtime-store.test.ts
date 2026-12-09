import type {
  Session,
  SignInWithPasswordCredentials,
  SignUpWithPasswordCredentials,
  User,
} from "@supabase/supabase-js";
import { authCommands } from "@/lib/auth/commands";
import type { AuthOwner } from "@/lib/auth/coordinator";
import { startAppOAuth } from "@/lib/auth/oauth";
import { createRootAuthRuntime } from "@/lib/auth/root-runtime";
import { finishPasswordRecovery, preparePasswordRecovery, useAuthStore } from "@/lib/auth/store";
import * as qfUser from "@/lib/quran-foundation/user";
import { QF_OAUTH_PROVIDER } from "@/lib/quran-foundation/user-types";
import { deferred, type Deferred } from "../jest/async";
import { makeProfile, makeSession, sameSessionRefresh } from "../jest/auth";

let mockRuntime: ReturnType<typeof createRootAuthRuntime>;
let mockLastPasswordError: unknown;
let mockLastRecoveryError: unknown;
let mockLastReadError: unknown;
let mockQfSyncEnabled = false;
let mockAfterEmail: (() => Promise<void>) | undefined;
const mockSdkErrors: unknown[] = [];
const mockProfileReads: string[] = [];
const mockProfileWaits = new Map<string, Promise<void>>();
const mockProfile = (id: string) => makeProfile(id);
const profileReleases = new Set<() => void>();

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  readOwnedSession: async (owner: AuthOwner, session: Session | null, isActive: () => boolean) => {
    const result = await mockRuntime.readSession(owner, session, isActive);
    mockLastReadError = result.error;
    return result;
  },
  restoreOwnedSession: async (
    owner: AuthOwner,
    session: Session | null,
    tokens: { access_token: string; refresh_token: string },
    isActive: () => boolean,
    expectedUserId?: string,
  ) => {
    const result = await mockRuntime.restoreSession(owner, session, tokens, isActive, expectedUserId);
    mockLastRecoveryError = result.error;
    return result;
  },
  prepareOwnedLink: (...args: Parameters<typeof mockRuntime.prepareLink>) => mockRuntime.prepareLink(...args),
  updateOwnedPassword: async (owner: AuthOwner, session: Session | null, password: string) => {
    const result = await mockRuntime.updatePassword(owner, session, password);
    mockLastPasswordError = result.error;
    return result;
  },
  signOutOwnedSession: (owner: AuthOwner, session: Session | null) => mockRuntime.signOut(owner, session),
  signInOwnedPassword: async (owner: AuthOwner, session: Session | null, creds: SignInWithPasswordCredentials) => {
    const res = await mockRuntime.signInWithPassword(owner, session, creds);
    if (res.error) mockSdkErrors.push(res.error);
    await mockAfterEmail?.();
    return res;
  },
  signUpOwnedPassword: async (owner: AuthOwner, session: Session | null, creds: SignUpWithPasswordCredentials) => {
    const res = await mockRuntime.signUp(owner, session, creds);
    if (res.error) mockSdkErrors.push(res.error);
    await mockAfterEmail?.();
    return res;
  },
  supabase: {
    get auth() {
      return mockRuntime.auth;
    },
    get functions() {
      return mockRuntime.client.functions;
    },
    from: () => {
      let id = "";
      const query = {
        select: () => query,
        eq: (_name: string, value: string) => ((id = value), query),
        maybeSingle: async () => {
          mockProfileReads.push(id);
          const wait = mockProfileWaits.get(id);
          if (wait) await wait;
          return { data: mockProfile(id), error: null };
        },
      };
      return query;
    },
  },
}));

type BrowserResult = { type: "success"; url: string } | { type: "cancel" };
const mockBrowser = jest.fn<Promise<BrowserResult>, [string, string | undefined]>();
jest.mock("expo-web-browser", () => ({
  openAuthSessionAsync: (url: string, redirect: string | undefined) => mockBrowser(url, redirect),
}));
jest.mock("expo-linking", () => ({ createURL: (path: string) => "hafiz://" + path }));
jest.mock("@/lib/quran-foundation/config", () => ({
  isQfSyncEnabled: () => mockQfSyncEnabled,
  isQfLoginEnabled: () => true,
}));

type Runtime = ReturnType<typeof createRootAuthRuntime>;
type Auth = Runtime["auth"];
type Subscription = ReturnType<Auth["onAuthStateChange"]>["data"]["subscription"];
type SetupMode =
  | "normal"
  | "put"
  | "logout"
  | "refresh"
  | "error"
  | "recovery"
  | "refresh-error"
  | "held-refresh-error"
  | "bounded-refresh-loop";

function trackSubscriptions(auth: Auth) {
  const subscriptions = new Set<Subscription>();
  const retiredCallbacks = new Set<Parameters<Auth["onAuthStateChange"]>[0]>();
  const trackedAuth = new Proxy(auth, {
    get(target, property, receiver) {
      if (property !== "onAuthStateChange") return Reflect.get(target, property, receiver);
      return (callback: Parameters<Auth["onAuthStateChange"]>[0]) => {
        const result = target.onAuthStateChange(callback);
        const original = result.data.subscription;
        const tracked: Subscription = {
          ...original,
          unsubscribe: () => {
            if (subscriptions.delete(tracked)) {
              retiredCallbacks.add(callback);
              original.unsubscribe();
            }
          },
        };
        subscriptions.add(tracked);
        return { ...result, data: { ...result.data, subscription: tracked } };
      };
    },
  });
  return { auth: trackedAuth, subscriptions, retiredCallbacks };
}

let sequence = 0;
async function setup(
  mode: SetupMode = "normal",
  initializeStore = true,
  initialSession = makeSession(1),
  qfSyncEnabled = false,
) {
  mockQfSyncEnabled = qfSyncEnabled;
  mockAfterEmail = undefined;
  mockSdkErrors.length = 0;
  mockBrowser.mockReset().mockResolvedValue({ type: "cancel" });
  const key = `rf125-store-runtime-${++sequence}`;
  const initial = initialSession,
    refreshed = sameSessionRefresh(initial);
  let refreshResponse = refreshed,
    callbackUser = initial.user,
    refreshCount = 0;
  const values = new Map([[key, JSON.stringify(initial)]]);
  type HeldRead = { started: Deferred<void>; release: Deferred<void>; skip: number };
  let nextRead: HeldRead | undefined;
  const heldReads = new Set<HeldRead>();
  function holdNextSessionRead(skip = 0) {
    if (nextRead) throw new Error("A session read is already armed");
    const held: HeldRead = { started: deferred(), release: deferred(), skip };
    nextRead = held;
    heldReads.add(held);
    return {
      started: held.started.promise,
      release: held.release.resolve,
      cancel: () => {
        if (nextRead === held) nextRead = undefined;
        held.release.resolve();
        heldReads.delete(held);
      },
    };
  }
  let nextWrite: ReturnType<typeof holdNextSessionWrite> | undefined;
  function holdNextSessionWrite() {
    if (nextWrite) throw new Error("A session write is already armed");
    const s = deferred(),
      r = deferred();
    const held = { started: s.promise, committed: s.resolve, release: r.resolve, wait: r.promise };
    nextWrite = held;
    return held;
  }
  const storage = {
    getItem: async (name: string) => {
      const snapshot = values.get(name) ?? null;
      if (name !== key || !nextRead) return snapshot;
      if (nextRead.skip > 0) {
        nextRead.skip -= 1;
        return snapshot;
      }
      const held = nextRead;
      nextRead = undefined;
      held.started.resolve();
      try {
        await held.release.promise;
        return snapshot;
      } finally {
        heldReads.delete(held);
      }
    },
    setItem: async (name: string, value: string) => {
      values.set(name, value);
      if (name === key && nextWrite) {
        const held = nextWrite;
        nextWrite = undefined;
        held.committed();
        await held.wait;
      }
    },
    removeItem: (name: string) => void values.delete(name),
  };
  const started = deferred(),
    release = deferred();
  const events: { event: string; session: Session | null }[] = [];
  const requests: string[] = [];
  const requestHeaders: { method: string; url: string; apikey: string | null; authorization: string | null }[] = [];
  const qfRequests: {
    action: string;
    providerAccessToken?: string;
    providerRefreshToken?: string;
    authorization: string | null;
  }[] = [];
  const replacements: Session[] = [];
  useAuthStore.setState({
    session: null,
    user: null,
    profile: null,
    isLoading: false,
    isInitialized: false,
    sessionEnded: false,
    error: null,
  });
  mockLastPasswordError = null;
  mockLastRecoveryError = null;
  mockLastReadError = null;
  mockProfileReads.length = 0;
  const runtime = createRootAuthRuntime({
    url: "https://synthetic.example.invalid/",
    anonKey: "public-synthetic-key",
    storageKey: key,
    isWeb: false,
    nativeStorage: storage,
    fetch: async (input, init) => {
      const url = String(input),
        path = new URL(url).pathname,
        method = init?.method ?? "GET";
      requests.push(`${method} ${url}`);
      const headers = new Headers(init?.headers);
      requestHeaders.push({ method, url, apikey: headers.get("apikey"), authorization: headers.get("Authorization") });
      let body: unknown,
        status = 200;
      if (path.endsWith("/qf-user") && method === "POST") {
        const action = JSON.parse(String(init?.body ?? "{}"));
        qfRequests.push({
          action: action.action,
          providerAccessToken: action.providerAccessToken,
          providerRefreshToken: action.providerRefreshToken,
          authorization: headers.get("Authorization"),
        });
        body = { ok: true, status: "connected" };
      } else if (path.endsWith("/user/identities/authorize")) {
        body = { url: "https://synthetic.authorization.invalid/authorize" };
      } else if (path.endsWith("/user") && method === "PUT") {
        started.resolve();
        if (mode === "put") await release.promise;
        if (mode === "error") {
          status = 400;
          body = { msg: "Synthetic password rejected", error_code: "synthetic_password_rejected" };
        } else body = { user: { ...initial.user, user_metadata: { updated: true } } };
      } else if (path.endsWith("/user")) {
        if (mode === "recovery") {
          started.resolve();
          await release.promise;
        }
        body = { user: callbackUser };
      } else if (path.endsWith("/logout")) {
        started.resolve();
        if (mode === "logout") await release.promise;
        body = {};
      } else if (url.includes("grant_type=refresh_token")) {
        started.resolve();
        if (mode === "refresh" || mode === "held-refresh-error") await release.promise;
        if (
          mode === "refresh-error" ||
          mode === "held-refresh-error" ||
          (mode === "bounded-refresh-loop" && ++refreshCount < 4)
        ) {
          status = 400;
          body = { msg: "Synthetic recovery token rejected", error_code: "synthetic_recovery_rejected" };
        } else body = refreshResponse;
      } else if (url.includes("grant_type=password")) {
        body = replacements.shift();
        if (!body) throw new Error("Missing synthetic replacement");
      } else throw new Error(`Unexpected synthetic request ${method} ${url}`);
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    },
  });
  const tracked = trackSubscriptions(runtime.auth);
  runtime.auth = tracked.auth;
  mockRuntime = runtime;
  await runtime.auth.initialize();
  await runtime.auth.stopAutoRefresh();
  runtime.auth.onAuthStateChange((event, session) => events.push({ event, session }));
  if (initializeStore) await useAuthStore.getState().initialize();
  async function settleAuth() {
    await new Promise<void>((resolve) => {
      const barrier = runtime.auth.onAuthStateChange((event) => {
        if (event === "INITIAL_SESSION") {
          barrier.data.subscription.unsubscribe();
          resolve();
        }
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await settleAuth();
  if (initializeStore) expect(useAuthStore.getState().user?.id).toBe(initial.user.id);
  return {
    runtime,
    setCallbackUser: (next: User) => void (callbackUser = next),
    setRefreshResponse: (next: Session) => void (refreshResponse = next),
    holdNextSessionRead,
    holdNextSessionWrite,
    settleAuth,
    subscriptionCount: () => tracked.subscriptions.size,
    retiredCallbacks: tracked.retiredCallbacks,
    initial,
    refreshed,
    values,
    key,
    events,
    requests,
    requestHeaders,
    qfRequests,
    started,
    release,
    setNearExpiry: async () => {
      const near = makeSession(1, 0, 60);
      expect(
        (await runtime.auth.setSession({ access_token: near.access_token, refresh_token: near.refresh_token })).error,
      ).toBeNull();
      return near;
    },
    external: async (next: Session) => {
      replacements.push(next);
      const res = await runtime.auth.signInWithPassword({ email: "external@example.invalid", password: "synthetic" });
      expect(res.error).toBeNull();
      return res;
    },
    persisted: () => JSON.parse(values.get(key) ?? "null") as Session | null,
    close: async () => {
      release.resolve();
      nextRead = undefined;
      nextWrite?.release();
      nextWrite = undefined;
      for (const held of heldReads) held.release.resolve();
      for (const sub of [...tracked.subscriptions]) sub.unsubscribe();
      await runtime.auth.stopAutoRefresh();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(tracked.subscriptions.size).toBe(0);
    },
  };
}

function trackQfConnections() {
  const calls: { session: Session | null; promise: Promise<unknown> }[] = [];
  const original = qfUser.connectQfFromSession;
  const spy = jest.spyOn(qfUser, "connectQfFromSession").mockImplementation((...args) => {
    const promise = original(...args);
    calls.push({ session: args[0], promise });
    return promise;
  });
  return { calls, settle: () => Promise.allSettled(calls.map((c) => c.promise)), restore: () => spy.mockRestore() };
}

function gateNextSdkSessionRead(runtime: Runtime) {
  const entered = deferred(),
    release = deferred(),
    auth = runtime.client.auth,
    original = auth.getSession.bind(auth);
  let armed = true;
  Object.defineProperty(auth, "getSession", {
    configurable: true,
    value: async (...args: Parameters<typeof auth.getSession>) => {
      await original(...args);
      if (armed) {
        armed = false;
        entered.resolve();
        await release.promise;
      }
      return original(...args);
    },
  });
  return {
    entered: entered.promise,
    release: release.resolve,
    restore: () => void delete (auth as unknown as Record<string, unknown>).getSession,
  };
}

const beginNativeOAuth = (provider: Parameters<typeof startAppOAuth>[0], mode: "sign-in" | "link" = "sign-in") =>
  startAppOAuth(provider, mode, useAuthStore.getState).result;

function holdNativeBrowser() {
  const started = deferred(),
    done = deferred<BrowserResult>();
  mockBrowser.mockImplementation(async () => {
    started.resolve();
    return done.promise;
  });
  return {
    started: started.promise,
    release: (s: Session | null, extra = "") => {
      const params = new URLSearchParams();
      if (s) {
        params.set("access_token", s.access_token);
        params.set("refresh_token", s.refresh_token);
      }
      if (extra) new URLSearchParams(extra).forEach((v, k) => params.set(k, v));
      done.resolve({ type: "success", url: "hafiz://auth/callback#" + params.toString() });
    },
    cancel: () => done.resolve({ type: "cancel" }),
  };
}

describe("QF provider auto-connect lifecycle", () => {
  it.each(["switch-B", "same-user-new-session", "signout", "closed-ABA"] as const)(
    "retires detached A provider credentials after %s",
    async (transition) => {
      const connections = trackQfConnections();
      const f = await setup("normal", true, makeSession(1), true);
      const gate = gateNextSdkSessionRead(f.runtime);
      const a = makeSession(1, 0, 3600, { accessToken: "provider-token-A", refreshToken: "provider-refresh-A" });
      const signingInA = f.external(a);
      try {
        await gate.entered;
        await signingInA;
        if (transition === "switch-B") {
          const b = makeSession(2);
          await f.external(b);
          expect(useAuthStore.getState().session?.access_token).toBe(b.access_token);
        } else if (transition === "signout") {
          expect((await f.runtime.auth.signOut()).error).toBeNull();
        } else if (transition === "closed-ABA") {
          await f.external(makeSession(2));
          await f.external(makeSession(1));
        } else {
          await f.external(makeSession(1, 1));
        }
        gate.release();
        await connections.settle();
        expect(f.qfRequests).toEqual([]);
      } finally {
        gate.release();
        await Promise.allSettled([signingInA, ...connections.calls.map((c) => c.promise)]);
        gate.restore();
        connections.restore();
        await f.close();
      }
    },
  );

  it("keeps A provider credentials across matching refresh, auto-connects on startup/event, and stays quiet when disabled or missing", async () => {
    const c1 = trackQfConnections(),
      f1 = await setup("normal", true, makeSession(1), true),
      gate = gateNextSdkSessionRead(f1.runtime);
    const a = makeSession(1, 0, 3600, { accessToken: "provider-token-A", refreshToken: "provider-refresh-A" });
    const signingInA = f1.external(a);
    try {
      await gate.entered;
      await signingInA;
      const refreshed = sameSessionRefresh(a);
      expect((await f1.runtime.auth.setSession({ access_token: refreshed.access_token, refresh_token: refreshed.refresh_token })).error).toBeNull();
      expect(useAuthStore.getState().session?.access_token).toBe(refreshed.access_token);
      gate.release();
      await c1.settle();
      expect(f1.qfRequests).toEqual([
        expect.objectContaining({
          action: "connect",
          providerAccessToken: "provider-token-A",
          providerRefreshToken: "provider-refresh-A",
          authorization: `Bearer ${refreshed.access_token}`,
        }),
      ]);
    } finally {
      gate.release();
      await Promise.allSettled([signingInA, ...c1.calls.map((c) => c.promise)]);
      gate.restore();
      c1.restore();
      await f1.close();
    }

    const c2 = trackQfConnections(),
      startup = makeSession(1, 0, 3600, { accessToken: "startup-provider-A", refreshToken: "startup-refresh-A" }),
      f2 = await setup("normal", true, startup, true);
    try {
      await c2.settle();
      expect(c2.calls).toHaveLength(1);
      expect(c2.calls[0]?.session?.access_token).toBe(startup.access_token);
      expect(f2.qfRequests).toEqual([
        expect.objectContaining({
          action: "connect",
          providerAccessToken: "startup-provider-A",
          providerRefreshToken: "startup-refresh-A",
          authorization: `Bearer ${startup.access_token}`,
        }),
      ]);
    } finally {
      await c2.settle();
      c2.restore();
      await f2.close();
    }

    const f3 = await setup("normal", true, makeSession(1), true),
      c3 = trackQfConnections(),
      b = makeSession(2, 0, 3600, { accessToken: "event-provider-B", refreshToken: "event-refresh-B" });
    try {
      await f3.external(b);
      await c3.settle();
      expect(c3.calls).toHaveLength(1);
      expect(c3.calls[0]?.session?.access_token).toBe(b.access_token);
      expect(f3.qfRequests).toEqual([
        expect.objectContaining({
          action: "connect",
          providerAccessToken: "event-provider-B",
          providerRefreshToken: "event-refresh-B",
          authorization: `Bearer ${b.access_token}`,
        }),
      ]);
      await f3.external(makeSession(3));
      await c3.settle();
      expect(c3.calls).toHaveLength(1);
    } finally {
      await c3.settle();
      c3.restore();
      await f3.close();
    }

    const c4 = trackQfConnections(),
      f4 = await setup("normal", true, makeSession(1, 0, 3600, { accessToken: "disabled-provider" }), false);
    try {
      await c4.settle();
      expect(c4.calls).toHaveLength(0);
      expect(f4.qfRequests).toEqual([]);
    } finally {
      c4.restore();
      await f4.close();
    }
  });
});

describe("password, recovery, logout, and startup ownership", () => {
  it("preserves normal password callbacks, terminal signout, current SDK error identity, and pre-dispatch cancel", async () => {
    const f1 = await setup();
    try {
      expect((await useAuthStore.getState().updatePassword("synthetic-password")).status).toBe("completed");
      expect(f1.requestHeaders.find((r) => r.method === "PUT")).toMatchObject({
        apikey: "public-synthetic-key",
        authorization: `Bearer ${f1.initial.access_token}`,
      });
      expect(useAuthStore.getState().user?.user_metadata.updated).toBe(true);
      expect(f1.persisted()?.user.user_metadata.updated).toBe(true);
      expect(f1.events.some((r) => r.event === "USER_UPDATED")).toBe(true);

      const owner = authCommands.captureOwner();
      owner.cancel();
      const before = f1.requests.length;
      useAuthStore.setState({ error: "untouched", isLoading: true });
      expect(await useAuthStore.getState().updatePassword("synthetic-password", owner)).toEqual({ status: "superseded" });
      expect(f1.requests).toHaveLength(before);
      expect(useAuthStore.getState()).toMatchObject({ error: "untouched", isLoading: true });

      expect((await finishPasswordRecovery(authCommands.captureOwner())).status).toBe("completed");
      expect(f1.persisted()).toBeNull();
      expect(useAuthStore.getState().session).toBeNull();
      expect((await f1.runtime.auth.getSession()).data.session).toBeNull();
    } finally {
      await f1.close();
    }

    const f2 = await setup("error");
    try {
      const caught = await useAuthStore.getState().updatePassword("synthetic-password").catch((e) => e);
      expect(caught).toBe(mockLastPasswordError);
      expect(caught).toMatchObject({ message: "Synthetic password rejected", code: "synthetic_password_rejected" });
      expect(useAuthStore.getState().error).toBe("Synthetic password rejected");
      expect(f2.persisted()?.user.user_metadata.updated).toBeUndefined();
    } finally {
      await f2.close();
    }
  });

  it.each([false, true])("refuses old password overwrite for same-user replacement=%s", async (sameUser) => {
    const f = await setup("put"),
      pending = useAuthStore.getState().updatePassword("synthetic-password");
    try {
      await f.started.promise;
      const replacement = makeSession(sameUser ? 1 : 2, 1);
      await f.external(replacement);
      useAuthStore.setState({ error: "B pending", isLoading: true });
      const before = f.events.length;
      f.release.resolve();
      expect(await pending).toEqual({ status: "superseded" });
      expect(f.persisted()?.access_token).toBe(replacement.access_token);
      expect(useAuthStore.getState()).toMatchObject({
        session: { access_token: replacement.access_token },
        error: "B pending",
        isLoading: true,
      });
      expect(f.events.slice(before).some((r) => r.event === "USER_UPDATED")).toBe(false);
    } finally {
      f.release.resolve();
      await pending;
      await f.close();
    }
  });

  it("permits B+C during PUT, never clears B on old logout, and retains issued same-session PUT/logout after cancel", async () => {
    const f1 = await setup("put"),
      p1 = useAuthStore.getState().updatePassword("synthetic-password");
    try {
      await f1.started.promise;
      await f1.external(makeSession(2));
      const c = makeSession(3);
      await f1.external(c);
      f1.release.resolve();
      expect(await p1).toEqual({ status: "superseded" });
      expect(f1.persisted()?.user.id).toBe(c.user.id);
      expect(useAuthStore.getState().user?.id).toBe(c.user.id);
    } finally {
      f1.release.resolve();
      await p1;
      await f1.close();
    }

    const f2 = await setup("logout"),
      p2 = finishPasswordRecovery(authCommands.captureOwner());
    try {
      await f2.started.promise;
      const b = makeSession(2);
      await f2.external(b);
      useAuthStore.setState({ error: "B pending", isLoading: true });
      f2.release.resolve();
      expect(await p2).toEqual({ status: "superseded" });
      expect(f2.persisted()?.access_token).toBe(b.access_token);
      expect(useAuthStore.getState()).toMatchObject({
        session: { access_token: b.access_token },
        error: "B pending",
        isLoading: true,
      });
    } finally {
      f2.release.resolve();
      await p2;
      await f2.close();
    }

    for (const kind of ["put", "logout"] as const) {
      const f = await setup(kind),
        owner = authCommands.captureOwner();
      const p =
        kind === "put"
          ? useAuthStore.getState().updatePassword("synthetic-password", owner)
          : finishPasswordRecovery(owner);
      try {
        await f.started.promise;
        owner.cancel();
        useAuthStore.setState({ error: "new screen", isLoading: true });
        f.release.resolve();
        expect(await p).toEqual({ status: "superseded" });
        expect(useAuthStore.getState()).toMatchObject({ error: "new screen", isLoading: true });
        if (kind === "put") {
          expect(f.persisted()?.user.user_metadata.updated).toBe(true);
          expect(useAuthStore.getState().user?.user_metadata.updated).toBe(true);
        } else {
          expect(f.persisted()).toBeNull();
          expect(useAuthStore.getState().session).toBeNull();
          expect(f.events.some((r) => r.event === "SIGNED_OUT")).toBe(true);
        }
      } finally {
        f.release.resolve();
        await p;
        await f.close();
      }
    }
  });

  it("handles near-expiry 60s refresh: retains after cancel, completes when current, guards against B+C, and cancels before/after read", async () => {
    const f1 = await setup("refresh");
    let p1: Promise<unknown> | undefined;
    try {
      await f1.setNearExpiry();
      const owner = authCommands.captureOwner();
      p1 = useAuthStore.getState().updatePassword("synthetic-password", owner);
      await f1.started.promise;
      owner.cancel();
      f1.release.resolve();
      expect(await p1).toEqual({ status: "superseded" });
      expect(f1.persisted()?.refresh_token).toBe(f1.refreshed.refresh_token);
      expect(useAuthStore.getState().session?.refresh_token).toBe(f1.refreshed.refresh_token);
      expect(f1.events.some((r) => r.event === "TOKEN_REFRESHED")).toBe(true);
      expect(f1.requests.some((r) => r.startsWith("PUT "))).toBe(false);
    } finally {
      f1.release.resolve();
      await p1;
      await f1.close();
    }

    const f2 = await setup("refresh");
    try {
      await f2.setNearExpiry();
      f2.release.resolve();
      expect((await useAuthStore.getState().updatePassword("synthetic-password")).status).toBe("completed");
      expect(f2.persisted()?.refresh_token).toBe(f2.refreshed.refresh_token);
      expect(useAuthStore.getState().user?.user_metadata.updated).toBe(true);
    } finally {
      await f2.close();
    }

    const f3 = await setup("refresh");
    let p3: Promise<unknown> | undefined;
    try {
      await f3.setNearExpiry();
      p3 = useAuthStore.getState().updatePassword("synthetic-password");
      await f3.started.promise;
      await f3.external(makeSession(2));
      const c = makeSession(3);
      await f3.external(c);
      f3.release.resolve();
      expect(await p3).toEqual({ status: "superseded" });
      expect(f3.persisted()?.access_token).toBe(c.access_token);
      expect(useAuthStore.getState().session?.access_token).toBe(c.access_token);
      expect(f3.requests.some((r) => r.startsWith("PUT "))).toBe(false);
    } finally {
      f3.release.resolve();
      await p3;
      await f3.close();
    }

    for (const afterValidation of [false, true]) {
      const f = await setup("refresh");
      let p: Promise<unknown> | undefined,
        read: ReturnType<typeof f.holdNextSessionRead> | undefined;
      try {
        await f.setNearExpiry();
        const before = f.persisted();
        f.values.set(f.key + "-user", "synthetic prior user");
        f.values.set(f.key + "-code-verifier", "synthetic prior verifier");
        const keys = [...f.values],
          reqCount = f.requests.length,
          evtCount = f.events.length;
        const owner = authCommands.captureOwner();
        let armed = false,
          cancelledAfterValidation = false;
        const isCurrent = owner.isCurrent;
        const spy = afterValidation
          ? jest.spyOn(owner, "isCurrent").mockImplementation(() => {
              const cur = isCurrent();
              if (armed && cur) {
                armed = false;
                queueMicrotask(() => {
                  owner.cancel();
                  cancelledAfterValidation = true;
                });
              }
              return cur;
            })
          : null;
        read = f.holdNextSessionRead();
        p = useAuthStore.getState().updatePassword("synthetic-password", owner);
        await read.started;
        if (afterValidation) armed = true;
        else owner.cancel();
        read.release();
        f.release.resolve();
        expect(await p).toEqual({ status: "superseded" });
        if (afterValidation) expect(cancelledAfterValidation).toBe(true);
        expect(f.requests.slice(reqCount)).toEqual([]);
        expect([...f.values]).toEqual(keys);
        expect(f.persisted()).toEqual(before);
        expect(useAuthStore.getState().session).toEqual(before);
        expect(f.events.slice(evtCount)).toEqual([]);
        spy?.mockRestore();
      } finally {
        f.release.resolve();
        read?.cancel();
        await p;
        jest.restoreAllMocks();
        await f.close();
      }
    }
  });

  it("preserves cleanup and sessionEnded for an issued refresh failure", async () => {
    const f = await setup("refresh-error");
    try {
      const late = jest.fn();
      const listener = f.runtime.auth.onAuthStateChange((e) => {
        if (e === "SIGNED_OUT") late();
      }).data.subscription;
      await f.settleAuth();
      await f.setNearExpiry();
      f.values.set(f.key + "-user", "synthetic prior user");
      f.values.set(f.key + "-code-verifier", "synthetic prior verifier");
      expect(await useAuthStore.getState().updatePassword("synthetic-password")).toEqual({ status: "superseded" });
      expect(f.requests.filter((r) => r.includes("grant_type=refresh_token"))).toHaveLength(1);
      expect(f.persisted()).toBeNull();
      expect(f.values.has(f.key + "-user")).toBe(false);
      expect(f.values.has(f.key + "-code-verifier")).toBe(false);
      expect(useAuthStore.getState()).toMatchObject({ session: null, sessionEnded: true });
      expect(late).toHaveBeenCalledTimes(1);
      await useAuthStore.getState().signOut();
      expect(useAuthStore.getState().sessionEnded).toBe(false);
      listener.unsubscribe();
    } finally {
      await f.close();
    }
  });

  it("handles password recovery transitions, anonymous reads, cancellations, errors, and bounded refresh loop", async () => {
    for (const anonymous of [false, true]) {
      const f = await setup("recovery");
      let p: ReturnType<typeof preparePasswordRecovery> | undefined;
      try {
        if (anonymous) {
          expect((await f.runtime.auth.signOut()).error).toBeNull();
          expect(useAuthStore.getState().session).toBeNull();
        }
        const target = makeSession(1, 4);
        p = preparePasswordRecovery({ access_token: target.access_token, refresh_token: target.refresh_token });
        await f.started.promise;
        f.release.resolve();
        const res = await p;
        expect(res.status).toBe("completed");
        if (res.status === "completed") {
          expect(res.value).toBe(true);
          expect(res.owner.isCurrent()).toBe(true);
        }
        expect(f.persisted()?.access_token).toBe(target.access_token);
        expect(useAuthStore.getState().session?.access_token).toBe(target.access_token);
      } finally {
        f.release.resolve();
        await p;
        await f.close();
      }
    }

    for (const sameUser of [false, true]) {
      const f = await setup("recovery");
      let p: ReturnType<typeof preparePasswordRecovery> | undefined;
      try {
        const target = makeSession(1, 4);
        p = preparePasswordRecovery({ access_token: target.access_token, refresh_token: target.refresh_token });
        await f.started.promise;
        const b = makeSession(sameUser ? 1 : 2, 5);
        await f.external(b);
        const before = f.events.length;
        f.release.resolve();
        expect(await p).toEqual({ status: "superseded" });
        expect(f.persisted()?.access_token).toBe(b.access_token);
        expect(useAuthStore.getState().session?.access_token).toBe(b.access_token);
        expect(f.events.slice(before).some((r) => r.event === "SIGNED_IN")).toBe(false);
      } finally {
        f.release.resolve();
        await p;
        await f.close();
      }
    }

    const fCancel = await setup("recovery");
    let pCancel: ReturnType<typeof preparePasswordRecovery> | undefined;
    try {
      let active = true;
      const target = makeSession(1, 4);
      pCancel = preparePasswordRecovery({ access_token: target.access_token, refresh_token: target.refresh_token }, () => active);
      await fCancel.started.promise;
      active = false;
      const before = fCancel.events.length;
      fCancel.release.resolve();
      expect(await pCancel).toEqual({ status: "superseded" });
      expect(fCancel.persisted()?.access_token).toBe(fCancel.initial.access_token);
      expect(useAuthStore.getState().session?.access_token).toBe(fCancel.initial.access_token);
      expect(fCancel.events.slice(before).some((r) => r.event === "SIGNED_IN")).toBe(false);
    } finally {
      fCancel.release.resolve();
      await pCancel;
      await fCancel.close();
    }

    const fNative = await setup();
    try {
      const res1 = await preparePasswordRecovery();
      expect(res1.status).toBe("completed");
      if (res1.status === "completed") {
        expect(res1.value).toBe(true);
        expect(res1.owner.isCurrent()).toBe(true);
      }
      const reqsBefore = fNative.requests.length;
      expect(
        await preparePasswordRecovery(
          { access_token: fNative.initial.access_token, refresh_token: fNative.initial.refresh_token },
          () => false,
        ),
      ).toEqual({ status: "superseded" });
      expect(fNative.requests).toHaveLength(reqsBefore);

      expect((await fNative.runtime.auth.signOut()).error).toBeNull();
      const res2 = await preparePasswordRecovery();
      expect(res2.status).toBe("completed");
      if (res2.status === "completed") expect(res2.value).toBe(false);
      expect(fNative.persisted()).toBeNull();
      expect(useAuthStore.getState().session).toBeNull();
    } finally {
      await fNative.close();
    }

    for (const reason of ["external", "cancel"] as const) {
      const f = await setup("refresh");
      let p: ReturnType<typeof preparePasswordRecovery> | undefined;
      try {
        await f.setNearExpiry();
        const before = f.persisted();
        let active = true;
        p = preparePasswordRecovery(undefined, () => active);
        await f.started.promise;
        const events = f.events.length;
        const b = makeSession(2);
        if (reason === "external") await f.external(b);
        else active = false;
        f.release.resolve();
        expect(await p).toEqual({ status: "superseded" });
        const expected = reason === "external" ? b : before;
        expect(f.persisted()?.access_token).toBe(expected?.access_token);
        expect(useAuthStore.getState().session?.access_token).toBe(expected?.access_token);
        if (reason === "cancel") expect(f.events.slice(events)).toEqual([]);
      } finally {
        f.release.resolve();
        await p;
        await f.close();
      }
    }

    for (const mode of ["refresh-error", "bounded-refresh-loop"] as const) {
      const f = await setup(mode);
      try {
        const expected = mode === "bounded-refresh-loop" ? await f.setNearExpiry() : f.initial;
        const target = makeSession(mode === "bounded-refresh-loop" ? 2 : 1, 4, -60);
        const caught = await preparePasswordRecovery({
          access_token: target.access_token,
          refresh_token: target.refresh_token,
        }).catch((e) => e);
        expect(caught).toBe(mockLastRecoveryError);
        expect(caught).toMatchObject({ message: "Synthetic recovery token rejected", code: "synthetic_recovery_rejected" });
        expect(f.persisted()?.access_token).toBe(expected.access_token);
        expect(useAuthStore.getState().session?.access_token).toBe(expected.access_token);
        expect(f.events.some((r) => r.event === "SIGNED_OUT")).toBe(false);
        if (mode === "bounded-refresh-loop")
          expect(f.requests.filter((r) => r.includes("grant_type=refresh_token"))).toHaveLength(1);
      } finally {
        await f.close();
      }
    }
  });

  it.each([true, false])(
    "repeated/concurrent initialization retains one listener and retires old callbacks, init=%s",
    async (initialized) => {
      const f = await setup("normal", initialized);
      try {
        await Promise.all([
          useAuthStore.getState().initialize(),
          useAuthStore.getState().initialize(),
          useAuthStore.getState().initialize(),
        ]);
        await f.settleAuth();
        const before = mockProfileReads.length,
          b = makeSession(2);
        await f.external(b);
        expect({ subscriptions: f.subscriptionCount(), profileReads: mockProfileReads.slice(before) }).toEqual({
          subscriptions: 2,
          profileReads: [b.user.id],
        });
        if (initialized) {
          useAuthStore.setState({ isInitialized: false });
          await useAuthStore.getState().initialize();
          await f.settleAuth();
          const c = makeSession(3);
          await f.external(c);
          const owner = authCommands.captureOwner(),
            cur = useAuthStore.getState(),
            reads = mockProfileReads.length;
          for (const cb of f.retiredCallbacks) await cb("SIGNED_IN", f.initial);
          expect(f.subscriptionCount()).toBe(2);
          expect(useAuthStore.getState().session).toBe(cur.session);
          expect(useAuthStore.getState().profile).toBe(cur.profile);
          expect(mockProfileReads).toHaveLength(reads);
          expect(owner.isCurrent()).toBe(true);
        }
      } finally {
        await f.close();
      }
    },
  );

  it.each([
    { first: true, sameUser: false, force: false },
    { first: true, sameUser: true, force: false },
    { first: false, sameUser: false, force: false },
    { first: false, sameUser: false, force: true },
    { first: false, sameUser: true, force: false },
    { first: false, sameUser: true, force: true },
  ])("startup cannot replace B or revoke its owner (first=$first sameUser=$sameUser force=$force)", async ({ first, sameUser, force }) => {
    const f = await setup("normal", !first);
    if (force) useAuthStore.setState({ isInitialized: false });
    const held = f.holdNextSessionRead(),
      b = makeSession(sameUser ? 1 : 2, 1);
    let notified = !first,
      owner: AuthOwner | undefined;
    const tokens: (string | null)[] = [];
    const obs = f.runtime.auth.onAuthStateChange((_e, cur) => {
      if (cur?.access_token === b.access_token) notified = true;
    }).data.subscription;
    const detach = useAuthStore.subscribe((s, prev) => {
      if (s.session === prev.session || !notified) return;
      const tok = s.session?.access_token ?? null;
      if (tok === b.access_token && !owner) owner = authCommands.captureOwner();
      if (owner) tokens.push(tok);
    });
    const startup = useAuthStore.getState().initialize();
    let ext: ReturnType<typeof f.external> | undefined,
      overlap: ReturnType<typeof f.runtime.auth.getSession> | undefined;
    try {
      const path = await Promise.race([held.started.then(() => "read" as const), startup.then(() => "done" as const)]);
      if (path === "read") {
        ext = f.external(b);
        overlap = f.runtime.auth.getSession();
        held.release();
      } else {
        held.cancel();
        ext = f.external(b);
      }
      await Promise.all([startup, ext, overlap]);
      await f.settleAuth();
      expect(notified).toBe(true);
      expect(tokens.length).toBeGreaterThan(0);
      expect(tokens.every((t) => t === b.access_token)).toBe(true);
      expect(owner?.isCurrent()).toBe(true);
      expect(useAuthStore.getState().session?.access_token).toBe(b.access_token);
      expect(f.persisted()?.access_token).toBe(b.access_token);
      obs.unsubscribe();
      if (!first) expect(f.subscriptionCount()).toBe(2);
    } finally {
      held.cancel();
      await Promise.allSettled([startup, ext, overlap]);
      obs.unsubscribe();
      detach();
      await f.close();
    }
  });

  it.each(["refresh", "metadata", "same-session-signin"] as const)(
    "startup never restores an old snapshot after actual same-session %s notice",
    async (kind) => {
      const f = await setup();
      useAuthStore.setState({ isInitialized: false });
      const held = f.holdNextSessionRead(1);
      const fp = (v: Session | null) =>
        JSON.stringify(v ? { access: v.access_token, refresh: v.refresh_token, metadata: v.user.user_metadata } : null);
      let newerObserved = false,
        owner: AuthOwner | undefined;
      const pubs: string[] = [];
      const newer = fp(
        kind === "metadata"
          ? { ...f.initial, user: { ...f.initial.user, user_metadata: { updated: true } } }
          : f.refreshed,
      );
      const detach = useAuthStore.subscribe((s, prev) => {
        if (s.session === prev.session) return;
        const cur = fp(s.session);
        if (cur === newer && !newerObserved) {
          newerObserved = true;
          owner = authCommands.captureOwner();
        }
        if (newerObserved) pubs.push(cur);
      });
      const startup = useAuthStore.getState().initialize();
      let op: Promise<unknown> | undefined,
        overlap: ReturnType<typeof f.runtime.auth.getSession> | undefined;
      try {
        await held.started;
        op =
          kind === "refresh"
            ? f.runtime.auth.refreshSession()
            : kind === "metadata"
              ? f.runtime.auth.updateUser({ data: { updated: true } })
              : f.external(f.refreshed);
        overlap = f.runtime.auth.getSession();
        held.release();
        await Promise.all([startup, op, overlap]);
        await f.settleAuth();
        expect(newerObserved).toBe(true);
        expect(pubs.length).toBeGreaterThan(0);
        expect(pubs.every((v) => v === newer)).toBe(true);
        expect(fp(useAuthStore.getState().session)).toBe(newer);
        expect(fp(f.persisted())).toBe(newer);
        expect(owner?.isCurrent()).toBe(true);
      } finally {
        held.cancel();
        await Promise.allSettled([startup, op, overlap]);
        detach();
        await f.close();
      }
    },
  );

  it.each([0, 1])("startup cannot restore old A snapshot after SDK A-B-A, offset=%s", async (offset) => {
    const f = await setup();
    useAuthStore.setState({ isInitialized: false });
    const held = f.holdNextSessionRead(offset);
    const returned = { ...f.refreshed, user: { ...f.refreshed.user, user_metadata: { returned: true } } };
    let observedB = false,
      returnedObserved = false,
      owner: AuthOwner | undefined;
    const originalOwner = authCommands.captureOwner(),
      pubs: Session[] = [];
    const detach = useAuthStore.subscribe((s, prev) => {
      if (s.session === prev.session || !s.session) return;
      if (s.session.user.id === makeSession(2).user.id) observedB = true;
      if (s.session.access_token === returned.access_token && s.session.user.user_metadata.returned && !returnedObserved && observedB) {
        returnedObserved = true;
        owner = authCommands.captureOwner();
      }
      if (returnedObserved) pubs.push(s.session);
    });
    const startup = useAuthStore.getState().initialize();
    let away: ReturnType<typeof f.external> | undefined,
      back: ReturnType<typeof f.external> | undefined,
      overlap: ReturnType<typeof f.runtime.auth.getSession> | undefined;
    try {
      await held.started;
      away = f.external(makeSession(2));
      back = f.external(returned);
      overlap = f.runtime.auth.getSession();
      held.release();
      await Promise.all([startup, away, back, overlap]);
      await f.settleAuth();
      expect(observedB).toBe(true);
      expect(originalOwner.isCurrent()).toBe(false);
      expect(returnedObserved).toBe(true);
      expect(pubs.length).toBeGreaterThan(0);
      expect(pubs.every((v) => v.access_token === returned.access_token && v.user.user_metadata.returned === true)).toBe(true);
      expect(owner?.isCurrent()).toBe(true);
      expect(useAuthStore.getState().session?.access_token).toBe(returned.access_token);
      expect(f.persisted()?.access_token).toBe(returned.access_token);
    } finally {
      held.cancel();
      await Promise.allSettled([startup, away, back, overlap]);
      detach();
      await f.close();
    }
  });

  it.each(
    (["put", "refresh", "logout"] as const).flatMap((mode) =>
      (["intent", "ABA"] as const).map((retirement) => ({ mode, retirement })),
    ),
  )("rejects retired $retirement $mode settlement", async ({ mode, retirement }) => {
    const f = await setup(mode);
    let pending: Promise<unknown> | undefined,
      replacement: Promise<unknown> | undefined;
    try {
      if (mode === "refresh") await f.setNearExpiry();
      const before = f.persisted();
      if (!before) throw new Error("Missing starting session");
      pending =
        mode === "logout"
          ? finishPasswordRecovery(authCommands.captureOwner())
          : useAuthStore.getState().updatePassword("synthetic-password");
      await f.started.promise;
      if (retirement === "ABA") {
        await f.external(makeSession(2));
        await f.external(before);
      } else {
        replacement = authCommands.transition(async () => undefined);
        useAuthStore.setState({ error: "new intent", isLoading: true });
      }
      const events = f.events.length;
      f.release.resolve();
      expect(await pending).toEqual({ status: "superseded" });
      await replacement;
      expect(f.persisted()).toEqual(before);
      expect(useAuthStore.getState().session).toEqual(before);
      expect(f.events.slice(events)).toEqual([]);
      if (retirement === "intent") expect(useAuthStore.getState()).toMatchObject({ error: "new intent", isLoading: true });
      if (mode === "refresh") expect(f.requests.some((r) => r.startsWith("PUT "))).toBe(false);
    } finally {
      f.release.resolve();
      await Promise.allSettled([pending, replacement]);
      await f.close();
    }
  });

  it.each(["put", "recovery"] as const)(
    "keeps authorized %s commit across storage barrier while refusing retired notification",
    async (mode) => {
      const f = await setup(mode),
        write = f.holdNextSessionWrite();
      let pending: Promise<unknown> | undefined,
        replacement: Promise<unknown> | undefined;
      try {
        const target = makeSession(1, 4);
        pending =
          mode === "put"
            ? useAuthStore.getState().updatePassword("synthetic-password")
            : preparePasswordRecovery({ access_token: target.access_token, refresh_token: target.refresh_token });
        await f.started.promise;
        f.release.resolve();
        await write.started;
        const committed = f.persisted();
        if (mode === "put") expect(committed?.user.user_metadata.updated).toBe(true);
        else expect(committed?.access_token).toBe(target.access_token);
        const events = f.events.length,
          realtime = jest.spyOn(f.runtime.client.realtime, "setAuth");
        replacement = authCommands.transition(async () => undefined);
        write.release();
        expect(await pending).toEqual({ status: "superseded" });
        await replacement;
        expect(f.persisted()).toEqual(committed);
        expect(f.events.slice(events)).toEqual([]);
        expect(useAuthStore.getState().session?.access_token).toBe(f.initial.access_token);
        expect(useAuthStore.getState().user?.user_metadata.updated).toBeUndefined();
        expect(realtime).not.toHaveBeenCalled();
        realtime.mockRestore();
      } finally {
        f.release.resolve();
        write.release();
        await Promise.allSettled([pending, replacement]);
        await f.close();
      }
    },
  );

  it("publishes current commit through storage barrier and stops remaining callbacks when a listener starts a newer intent", async () => {
    const f1 = await setup("put"),
      w1 = f1.holdNextSessionWrite(),
      p1 = useAuthStore.getState().updatePassword("synthetic-password");
    try {
      await f1.started.promise;
      f1.release.resolve();
      await w1.started;
      w1.release();
      expect((await p1).status).toBe("completed");
      expect(useAuthStore.getState().user?.user_metadata.updated).toBe(true);
      expect(f1.events.some((r) => r.event === "USER_UPDATED")).toBe(true);
    } finally {
      f1.release.resolve();
      w1.release();
      await p1;
      await f1.close();
    }

    const f2 = await setup("put", false);
    let replacement: Promise<unknown> | undefined;
    const retiring = f2.runtime.auth.onAuthStateChange((e) => {
      if (e === "USER_UPDATED") replacement = authCommands.transition(async () => undefined);
    }).data.subscription;
    await useAuthStore.getState().initialize();
    const late = jest.fn();
    const obs = f2.runtime.auth.onAuthStateChange((e) => {
      if (e === "USER_UPDATED") late();
    }).data.subscription;
    const p2 = useAuthStore.getState().updatePassword("synthetic-password");
    try {
      await f2.started.promise;
      f2.release.resolve();
      expect(await p2).toEqual({ status: "superseded" });
      await replacement;
      expect(f2.persisted()?.user.user_metadata.updated).toBe(true);
      expect(useAuthStore.getState().user?.user_metadata.updated).toBeUndefined();
      expect(late).not.toHaveBeenCalled();
    } finally {
      f2.release.resolve();
      await Promise.allSettled([p2, replacement]);
      retiring.unsubscribe();
      obs.unsubscribe();
      await f2.close();
    }
  });
});

describe("native OAuth and QF OAuth store runtime", () => {
  it.each(["external", "same-user", "ABA", "intent"] as const)(
    "native OAuth browser callback cannot replace its retired %s account lifetime",
    async (retirement) => {
      const f = await setup(),
        browser = holdNativeBrowser(),
        pending = beginNativeOAuth("google");
      let newer: Promise<unknown> | undefined;
      try {
        await browser.started;
        if (retirement === "external") await f.external(makeSession(2));
        else if (retirement === "same-user") await f.external(makeSession(1, 3));
        else if (retirement === "ABA") {
          await f.external(makeSession(2));
          await f.external(f.initial);
        } else newer = authCommands.transition(async () => undefined);
        const before = f.persisted(),
          events = f.events.length;
        browser.release(makeSession(1, 4));
        await pending;
        await newer;
        expect(f.persisted()).toEqual(before);
        expect(useAuthStore.getState().session).toEqual(before);
        expect(f.events.slice(events).some((r) => r.event === "SIGNED_IN")).toBe(false);
      } finally {
        browser.cancel();
        await Promise.allSettled([pending, newer]);
        await f.close();
      }
    },
  );

  it.each(["sign-in", "link"] as const)("accepts current native %s and retains its accepted owner", async (mode) => {
    const f = await setup(),
      browser = holdNativeBrowser(),
      chosen = mode === "sign-in" ? makeSession(2) : makeSession(1, 4);
    f.setCallbackUser(chosen.user);
    const flow = startAppOAuth("google", mode, useAuthStore.getState);
    try {
      expect(flow.isCurrent()).toBe(true);
      await browser.started;
      browser.release(chosen);
      const res = await flow.result;
      expect(res.status).toBe("completed");
      if (res.status !== "completed") throw new Error("Current OAuth was superseded");
      expect(res.value.session?.access_token).toBe(chosen.access_token);
      expect(res.owner.isCurrent()).toBe(true);
      expect(flow.isCurrent()).toBe(true);
      expect(f.persisted()?.access_token).toBe(chosen.access_token);
      expect(useAuthStore.getState().session?.access_token).toBe(chosen.access_token);
      expect(f.qfRequests).toEqual([]);
    } finally {
      browser.cancel();
      await flow.result;
      await f.close();
    }
  });

  it("handles native OAuth edge cases: tokenless QF, wrong-user link, near-expiry link prep, incomplete credentials, and expired same-user link", async () => {
    const f1 = await setup(),
      b1 = holdNativeBrowser(),
      p1 = beginNativeOAuth(QF_OAUTH_PROVIDER);
    try {
      await b1.started;
      await f1.external(makeSession(2));
      b1.release(null, "provider_token=synthetic-provider-A&provider_refresh_token=synthetic-provider-refresh-A");
      await p1;
      expect(f1.qfRequests).toEqual([]);
      expect(f1.persisted()?.user.id).toBe(makeSession(2).user.id);
    } finally {
      b1.cancel();
      await p1;
      await f1.close();
    }

    const f2 = await setup();
    f2.setRefreshResponse(makeSession(2));
    const b2 = holdNativeBrowser(),
      flow2 = startAppOAuth("google", "link", useAuthStore.getState),
      res2 = flow2.result.catch((e) => e);
    try {
      await b2.started;
      f2.values.set(f2.key + "-user", "prior user");
      f2.values.set(f2.key + "-code-verifier", "prior verifier");
      const before = [...f2.values];
      b2.release(makeSession(1, 4, -60));
      const err = await res2;
      expect(err).toBe(mockLastRecoveryError);
      expect(err).toMatchObject({ code: "oauth_link_user_mismatch", status: 400 });
      expect(flow2.isCurrent()).toBe(true);
      expect([...f2.values]).toEqual(before);
      expect(useAuthStore.getState().session).toEqual(f2.persisted());
    } finally {
      b2.cancel();
      await res2;
      await f2.close();
    }

    const f3 = await setup("refresh");
    let p3: Promise<unknown> | undefined;
    try {
      await f3.setNearExpiry();
      p3 = beginNativeOAuth("google", "link");
      await f3.started.promise;
      const b = makeSession(2);
      await f3.external(b);
      f3.release.resolve();
      await p3;
      expect(f3.persisted()?.access_token).toBe(b.access_token);
      expect(useAuthStore.getState().session?.access_token).toBe(b.access_token);
      expect(mockBrowser).not.toHaveBeenCalled();
    } finally {
      f3.release.resolve();
      await p3;
      await f3.close();
    }

    for (const kind of ["cancel", "tokenless"] as const) {
      const f = await setup(),
        b = holdNativeBrowser(),
        flow = startAppOAuth(QF_OAUTH_PROVIDER, "sign-in", useAuthStore.getState);
      try {
        await b.started;
        const before = [...f.values];
        if (kind === "cancel") b.cancel();
        else b.release(null, "provider_token=synthetic-provider");
        expect(await flow.result).toMatchObject({ status: "completed", value: { session: null, qfConnected: false, qfOwner: null } });
        expect([...f.values]).toEqual(before);
        expect(f.qfRequests).toEqual([]);
        expect(flow.isCurrent()).toBe(true);
      } finally {
        b.cancel();
        await flow.result;
        await f.close();
      }
    }

    const f4 = await setup(),
      b4 = holdNativeBrowser(),
      flow4 = startAppOAuth(QF_OAUTH_PROVIDER, "link", useAuthStore.getState);
    try {
      await b4.started;
      b4.release(null, "provider_token=synthetic-provider&provider_refresh_token=synthetic-refresh");
      const r4 = await flow4.result;
      expect(r4).toMatchObject({ status: "completed", value: { qfConnected: true } });
      if (r4.status !== "completed") throw new Error("Current link was superseded");
      expect(r4.value.qfOwner?.isCurrent()).toBe(true);
      expect(r4.value.session?.access_token).toBe(f4.initial.access_token);
      expect(f4.qfRequests).toEqual([
        {
          action: "connect",
          providerAccessToken: "synthetic-provider",
          providerRefreshToken: "synthetic-refresh",
          authorization: "Bearer " + f4.initial.access_token,
        },
      ]);
    } finally {
      b4.cancel();
      await flow4.result;
      await f4.close();
    }

    const f5 = await setup(),
      b5 = holdNativeBrowser(),
      flow5 = startAppOAuth("google", "sign-in", useAuthStore.getState),
      res5 = flow5.result.catch((e) => e);
    try {
      await b5.started;
      const before = [...f5.values];
      b5.release(null, "access_token=synthetic-incomplete");
      expect(await res5).toMatchObject({ code: "oauth_callback_invalid" });
      expect(flow5.isCurrent()).toBe(true);
      expect([...f5.values]).toEqual(before);
    } finally {
      b5.cancel();
      await res5;
      await f5.close();
    }

    const f6 = await setup(),
      b6 = holdNativeBrowser(),
      flow6 = startAppOAuth("google", "link", useAuthStore.getState);
    try {
      await b6.started;
      b6.release(makeSession(1, 4, -60));
      expect(await flow6.result).toMatchObject({ status: "completed", value: { session: { access_token: f6.refreshed.access_token } } });
      expect(f6.persisted()?.access_token).toBe(f6.refreshed.access_token);
      expect(flow6.isCurrent()).toBe(true);
    } finally {
      b6.cancel();
      await flow6.result;
      await f6.close();
    }
  });

  it.each(["external", "ABA"] as const)("reserves native OAuth origin before queueing across %s", async (retirement) => {
    const f = await setup(),
      gate = deferred(),
      blocking = authCommands.bootstrap(() => gate.promise),
      flow = startAppOAuth("google", "sign-in", useAuthStore.getState);
    try {
      await f.external(makeSession(2));
      if (retirement === "ABA") await f.external(f.initial);
      gate.resolve();
      await blocking;
      expect(await flow.result).toEqual({ status: "superseded" });
      expect(mockBrowser).not.toHaveBeenCalled();
      expect(f.requests.some((r) => r.includes("/authorize"))).toBe(false);
    } finally {
      gate.resolve();
      await blocking;
      await flow.result;
      await f.close();
    }
  });

  it.each([false, true])("QF failure after own session adoption retains current error unless retired=%s", async (retire) => {
    const f = await setup(),
      browser = holdNativeBrowser(),
      entered = deferred(),
      release = deferred(),
      failure = new Error("synthetic provider failure");
    const spy = jest.spyOn(qfUser, "connectQfProviderTokens").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw failure;
    });
    const chosen = makeSession(2);
    f.setCallbackUser(chosen.user);
    const flow = startAppOAuth(QF_OAUTH_PROVIDER, "sign-in", useAuthStore.getState),
      result = flow.result.catch((e) => e);
    try {
      await browser.started;
      browser.release(chosen, "provider_token=synthetic-provider");
      await entered.promise;
      expect(flow.isCurrent()).toBe(true);
      if (retire) await f.external(makeSession(3));
      release.resolve();
      expect(await result).toEqual(retire ? { status: "superseded" } : failure);
      expect(flow.isCurrent()).toBe(!retire);
      expect(f.persisted()?.user.id).toBe(makeSession(retire ? 3 : 2).user.id);
    } finally {
      browser.cancel();
      release.resolve();
      await result;
      spy.mockRestore();
      await f.close();
    }
  });

  it("handles QF credential renewal, retired store busy isolation, and store QF sign-in/link provider failure", async () => {
    const f1 = await setup(),
      b1 = holdNativeBrowser(),
      e1 = deferred(),
      r1 = deferred();
    const s1 = jest.spyOn(qfUser, "connectQfProviderTokens").mockImplementation(async () => {
      e1.resolve();
      await r1.promise;
      return { ok: true, status: "connected" };
    });
    const chosen = makeSession(2);
    f1.setCallbackUser(chosen.user);
    const p1 = useAuthStore.getState().signInWithQuranFoundation();
    try {
      await b1.started;
      b1.release(chosen, "provider_token=synthetic-provider");
      await e1.promise;
      const fresh = sameSessionRefresh(chosen);
      await f1.external(fresh);
      r1.resolve();
      await p1;
      expect(useAuthStore.getState().session?.access_token).toBe(fresh.access_token);
      expect(f1.persisted()?.access_token).toBe(fresh.access_token);
      expect(useAuthStore.getState().isLoading).toBe(false);
    } finally {
      b1.cancel();
      r1.resolve();
      await p1;
      s1.mockRestore();
      await f1.close();
    }

    const f2 = await setup(),
      b2 = holdNativeBrowser(),
      e2 = deferred(),
      r2 = deferred();
    const s2 = jest.spyOn(f2.runtime.client.auth, "resetPasswordForEmail").mockImplementation(async () => {
      e2.resolve();
      await r2.promise;
      return { data: {}, error: null };
    });
    const oauth = useAuthStore.getState().signInWithQuranFoundation();
    let reset: Promise<void> | undefined;
    try {
      await b2.started;
      reset = useAuthStore.getState().sendPasswordReset("synthetic@example.invalid");
      await e2.promise;
      await f2.external(makeSession(2));
      b2.cancel();
      await oauth;
      expect(useAuthStore.getState()).toMatchObject({ isLoading: true, error: null });
      r2.resolve();
      await reset;
      expect(useAuthStore.getState().isLoading).toBe(false);
    } finally {
      b2.cancel();
      r2.resolve();
      await Promise.allSettled([oauth, reset]);
      s2.mockRestore();
      await f2.close();
    }

    const f3 = await setup(),
      b3 = holdNativeBrowser(),
      p3 = useAuthStore.getState().signInWithQuranFoundation();
    try {
      await b3.started;
      await f3.external(makeSession(2));
      b3.cancel();
      await p3;
      expect(useAuthStore.getState()).toMatchObject({ isLoading: false, error: null, user: { id: makeSession(2).user.id } });
    } finally {
      b3.cancel();
      await p3;
      await f3.close();
    }

    for (const mode of ["sign-in", "link"] as const) {
      const f = await setup(),
        b = holdNativeBrowser(),
        ent = deferred(),
        rel = deferred(),
        err = new Error("current provider failure");
      const sp = jest.spyOn(qfUser, "connectQfProviderTokens").mockImplementation(async () => {
        ent.resolve();
        await rel.promise;
        throw err;
      });
      const c = mode === "sign-in" ? makeSession(2) : makeSession(1, 4);
      f.setCallbackUser(c.user);
      const work = mode === "sign-in" ? useAuthStore.getState().signInWithQuranFoundation() : useAuthStore.getState().linkQuranFoundation();
      const pending = work.catch((x) => x);
      try {
        await b.started;
        b.release(c, "provider_token=synthetic-provider");
        await ent.promise;
        rel.resolve();
        expect(await pending).toBe(err);
        expect(useAuthStore.getState()).toMatchObject({ isLoading: false, error: err.message, user: { id: c.user.id } });
        expect(useAuthStore.getState().session?.access_token).toBe(c.access_token);
      } finally {
        b.cancel();
        rel.resolve();
        await pending;
        sp.mockRestore();
        await f.close();
      }
    }
  });

  it.each(["prepare", "tokenless-read"] as const)(
    "current native link %s preserves SDK refresh error after attributed logout",
    async (phase) => {
      const f = await setup("refresh-error"),
        browser = holdNativeBrowser(),
        near = makeSession(1, 0, 60);
      if (phase === "prepare") f.values.set(f.key, JSON.stringify(near));
      const flow = startAppOAuth("google", "link", useAuthStore.getState),
        pending = flow.result.catch((e) => e);
      try {
        if (phase === "tokenless-read") {
          await browser.started;
          f.values.set(f.key, JSON.stringify(near));
          browser.release(null);
        }
        expect(await pending).toMatchObject({ code: "synthetic_recovery_rejected", status: 400 });
        expect(flow.isCurrent()).toBe(true);
        expect(useAuthStore.getState().session).toBeNull();
        if (phase === "prepare") expect(mockBrowser).not.toHaveBeenCalled();
      } finally {
        browser.cancel();
        await pending;
        await f.close();
      }
    },
  );

  it("handles QF credential-read failure/renewal and retirement across external/ABA", async () => {
    for (const caller of ["handle", "store"] as const) {
      const f = await setup("refresh-error"),
        b = holdNativeBrowser(),
        chosen = makeSession(2, 0, 60);
      f.setCallbackUser(chosen.user);
      const flow = caller === "handle" ? startAppOAuth(QF_OAUTH_PROVIDER, "sign-in", useAuthStore.getState) : null;
      const pending = (flow ? flow.result : useAuthStore.getState().signInWithQuranFoundation()).catch((e) => e);
      try {
        await b.started;
        b.release(chosen, "provider_token=synthetic-provider");
        const err = await pending;
        expect(err).toBe(mockLastReadError);
        expect(err).toMatchObject({ code: "synthetic_recovery_rejected", status: 400 });
        expect(f.persisted()).toBeNull();
        expect(useAuthStore.getState()).toMatchObject({ session: null, user: null, profile: null, isLoading: false });
        expect(f.events.some((r) => r.event === "SIGNED_OUT")).toBe(true);
        expect(f.qfRequests).toEqual([]);
        if (flow) expect(flow.isCurrent()).toBe(true);
        else expect(useAuthStore.getState().error).toBe(err.message);
      } finally {
        b.cancel();
        await pending;
        await f.close();
      }
    }

    const fOk = await setup(),
      bOk = holdNativeBrowser(),
      chosenOk = makeSession(2, 0, 60),
      fresh = sameSessionRefresh(chosenOk);
    fOk.setCallbackUser(chosenOk.user);
    fOk.setRefreshResponse(fresh);
    const pOk = useAuthStore.getState().signInWithQuranFoundation();
    try {
      await bOk.started;
      bOk.release(chosenOk, "provider_token=synthetic-provider");
      await pOk;
      expect(fOk.qfRequests).toEqual([
        { action: "connect", providerAccessToken: "synthetic-provider", authorization: "Bearer " + fresh.access_token },
      ]);
      expect(fOk.persisted()?.access_token).toBe(fresh.access_token);
      expect(useAuthStore.getState()).toMatchObject({
        session: { access_token: fresh.access_token },
        user: { id: chosenOk.user.id },
        error: null,
        isLoading: false,
      });
    } finally {
      bOk.cancel();
      await pOk;
      await fOk.close();
    }

    for (const kind of ["external", "ABA"] as const) {
      const f = await setup("held-refresh-error"),
        b = holdNativeBrowser(),
        chosen = makeSession(1, 4, 60);
      const flow = startAppOAuth(QF_OAUTH_PROVIDER, "sign-in", useAuthStore.getState);
      try {
        await b.started;
        b.release(chosen, "provider_token=synthetic-provider");
        await f.started.promise;
        await f.external(makeSession(2));
        if (kind === "ABA") await f.external(chosen);
        const before = f.persisted(),
          events = f.events.length;
        f.release.resolve();
        expect(await flow.result).toEqual({ status: "superseded" });
        expect(f.persisted()).toEqual(before);
        expect(useAuthStore.getState().session).toEqual(before);
        expect(f.events.slice(events).some((r) => r.event === "SIGNED_OUT")).toBe(false);
        expect(f.qfRequests).toEqual([]);
      } finally {
        b.cancel();
        f.release.resolve();
        await flow.result;
        await f.close();
      }
    }
  });

  it.each(["link", "recovery"] as const)(
    "OAuth-produced QF reader yields to newer %s command without overlapping storage guards",
    async (command) => {
      const f = await setup("refresh"),
        browser = holdNativeBrowser();
      const flow = startAppOAuth(QF_OAUTH_PROVIDER, "link", useAuthStore.getState);
      let read: Promise<unknown> | undefined,
        newer: Promise<unknown> | undefined,
        secondBrowser: ReturnType<typeof holdNativeBrowser> | undefined;
      try {
        await browser.started;
        browser.release(null, "provider_token=synthetic-provider");
        const accepted = await flow.result;
        if (accepted.status !== "completed" || !accepted.value.qfOwner) throw new Error("Missing accepted QF owner");
        await f.setNearExpiry();
        read = accepted.value.qfOwner.getAccessToken().catch((e) => e);
        await f.started.promise;
        let settled = false;
        const target = makeSession(1, 4);
        secondBrowser = holdNativeBrowser();
        newer = (
          command === "link"
            ? startAppOAuth("google", "link", useAuthStore.getState).result
            : preparePasswordRecovery({ access_token: target.access_token, refresh_token: target.refresh_token })
        )
          .catch((e) => e)
          .finally(() => void (settled = true));
        await new Promise((r) => setTimeout(r, 0));
        expect(settled).toBe(false);
        f.release.resolve();
        secondBrowser.cancel();
        expect(await newer).toMatchObject({ status: "completed" });
        expect(await read).toBeInstanceOf(Error);
        expect(accepted.value.qfOwner.isCurrent()).toBe(false);
        expect(f.events.some((r) => r.event === "SIGNED_OUT")).toBe(false);
        const expected = command === "link" ? f.refreshed : target;
        expect(f.persisted()?.access_token).toBe(expected.access_token);
        expect(useAuthStore.getState().session?.access_token).toBe(expected.access_token);
        if (command === "link") expect(f.requests.some((r) => r.includes("/user/identities/authorize"))).toBe(true);
      } finally {
        browser.cancel();
        secondBrowser?.cancel();
        f.release.resolve();
        await Promise.allSettled([flow.result, read, newer]);
        await f.close();
      }
    },
  );

  it.each(["current", "cancel", "external", "ABA"] as const)(
    "private SDK queue revalidates a %s caller and drains after rejection",
    async (retirement) => {
      const f = await setup("refresh"),
        browser = holdNativeBrowser();
      const flow = startAppOAuth(QF_OAUTH_PROVIDER, "link", useAuthStore.getState);
      let read: Promise<unknown> | undefined,
        update: Promise<unknown> | undefined;
      try {
        await browser.started;
        browser.release(null, "provider_token=synthetic-provider");
        const accepted = await flow.result;
        if (accepted.status !== "completed" || !accepted.value.qfOwner) throw new Error("Missing accepted QF owner");
        const near = await f.setNearExpiry();
        read = accepted.value.qfOwner.getAccessToken().catch((e) => e);
        await f.started.promise;
        const queuedOwner = authCommands.captureOwner();
        let settled = false;
        update = f.runtime
          .updatePassword(queuedOwner, near, "synthetic-password")
          .catch((e) => e)
          .finally(() => void (settled = true));
        await new Promise((r) => setTimeout(r, 0));
        expect(settled).toBe(false);
        if (retirement === "cancel") queuedOwner.cancel();
        else if (retirement !== "current") {
          await f.external(makeSession(2));
          if (retirement === "ABA") await f.external(near);
        }
        const before = f.persisted();
        f.release.resolve();
        const result = await update;
        if (retirement === "current") {
          expect(result).toMatchObject({ error: null });
          expect(await read).toBe(f.refreshed.access_token);
          expect(f.requests.filter((r) => r.startsWith("PUT "))).toHaveLength(1);
        } else {
          expect(result).toMatchObject({ code: "operation_superseded", status: 409 });
          expect(f.requests.filter((r) => r.startsWith("PUT "))).toHaveLength(0);
          if (retirement === "cancel") expect(await read).toBe(f.refreshed.access_token);
          else {
            expect(await read).toBeInstanceOf(Error);
            expect(f.persisted()).toEqual(before);
          }
        }
        const next = await f.runtime.readSession(authCommands.captureOwner(), useAuthStore.getState().session, () => true);
        expect(next.error).toBeNull();
        expect(next.data.session?.access_token).toBe(f.persisted()?.access_token);
        expect(f.events.some((r) => r.event === "SIGNED_OUT")).toBe(false);
      } finally {
        browser.cancel();
        f.release.resolve();
        await Promise.allSettled([flow.result, read, update]);
        await f.close();
      }
    },
  );
});

describe("email signIn/signUp runtime ownership", () => {
  type Mode = "signIn" | "signUp";
  const actions = new Set<Promise<unknown>>();
  const fixtures = new Set<Awaited<ReturnType<typeof setupEmail>>>();

  function begin(mode: Mode, email: string) {
    const state = useAuthStore.getState();
    const handle =
      mode === "signIn"
        ? state.signIn(email, "  synthetic-password  ")
        : state.signUp(email, "  synthetic-password  ", " synthetic_user ", " Synthetic Name ");
    actions.add(handle.result);
    void handle.result.catch(() => undefined);
    return handle;
  }

  async function setupEmail(
    options: {
      noSession?: boolean;
      heldError?: boolean;
      registered?: boolean;
      invalidReply?: boolean;
      holdCommit?: boolean;
      noInitialize?: boolean;
      isWeb?: boolean;
    } = {},
  ) {
    mockQfSyncEnabled = false;
    useAuthStore.setState({ session: null, user: null, profile: null, isInitialized: false, isLoading: false, error: null });
    const initial = makeSession(1),
      key = `rf154-email-${++sequence}`,
      values = new Map([[key, JSON.stringify(initial)]]);
    mockAfterEmail = undefined;
    mockSdkErrors.length = 0;
    const entered = deferred(),
      release = deferred(),
      committed = deferred(),
      releaseCommit = deferred();
    let holdCommit = options.holdCommit;
    const requests: { path: string; body: Record<string, unknown> }[] = [],
      notices: (string | null)[] = [];
    const runtime = createRootAuthRuntime({
      url: "https://synthetic.example.invalid",
      anonKey: "public-synthetic-key",
      storageKey: key,
      isWeb: options.isWeb ?? false,
      nativeStorage: {
        getItem: (name) => values.get(name) ?? null,
        setItem: async (name, value) => {
          values.set(name, value);
          if (name === key && holdCommit && JSON.parse(value).user.id === makeSession(2).user.id) {
            holdCommit = false;
            committed.resolve();
            await releaseCommit.promise;
          }
        },
        removeItem: (name) => void values.delete(name),
      },
      fetch: async (input, init) => {
        const url = new URL(String(input)),
          body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        requests.push({ path: url.pathname + url.search, body });
        if (url.pathname.endsWith("/logout")) return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
        if (url.search.includes("grant_type=refresh_token")) {
          const renewed = { ...makeSession(2), refresh_token: "synthetic-renewed", user: { ...makeSession(2).user, user_metadata: { renewed: true } } };
          return new Response(JSON.stringify(renewed), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (!url.pathname.endsWith("/signup") && !url.search.includes("grant_type=password"))
          throw new Error("Unexpected synthetic auth request " + url.pathname);
        const held = body.email === "held@example.invalid";
        if (held) {
          entered.resolve();
          await release.promise;
        }
        const response =
          options.heldError && held
            ? { msg: "synthetic original error", error_code: "invalid_credentials" }
            : options.noSession && url.pathname.endsWith("/signup")
              ? { user: { ...makeSession(2).user, identities: options.registered ? [] : [{ id: "synthetic" }] } }
              : options.invalidReply
                ? { ...makeSession(2), access_token: "invalid-synthetic-jwt" }
                : body.email === "same@example.invalid"
                  ? makeSession(1, 3)
                  : body.email === "original@example.invalid"
                    ? initial
                    : makeSession(body.email === "latest@example.invalid" ? 3 : 2);
        return new Response(JSON.stringify(response), {
          status: options.heldError && held ? 400 : 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const tracked = trackSubscriptions(runtime.auth);
    runtime.auth = tracked.auth;
    mockRuntime = runtime;
    const observer = runtime.auth.onAuthStateChange((e, v) => {
      if (e === "SIGNED_IN" || e === "SIGNED_OUT") notices.push(v?.user.id ?? null);
    }).data.subscription;
    if (!options.noInitialize) await useAuthStore.getState().initialize();
    else await runtime.auth.initialize();
    mockProfileReads.length = 0;
    notices.length = 0;
    const f = {
      runtime,
      initial,
      key,
      values,
      requests,
      notices,
      entered,
      release,
      committed,
      releaseCommit,
      close: async () => {
        release.resolve();
        releaseCommit.resolve();
        for (const sub of [...tracked.subscriptions]) sub.unsubscribe();
        observer.unsubscribe();
        await runtime.client.auth.stopAutoRefresh();
      },
    };
    fixtures.add(f);
    return f;
  }

  afterEach(async () => {
    for (const f of fixtures) {
      f.release.resolve();
      f.releaseCommit.resolve();
    }
    for (const r of profileReleases) r();
    profileReleases.clear();
    mockProfileWaits.clear();
    mockAfterEmail = undefined;
    await Promise.allSettled(actions);
    actions.clear();
    for (const f of fixtures) await f.close();
    fixtures.clear();
    useAuthStore.setState({ session: null, user: null, profile: null, isInitialized: false, isLoading: false, error: null });
  });

  it.each<Mode>(["signIn", "signUp"])("%s blocks held success after newer intent or external replacement", async (mode) => {
    const f1 = await setupEmail(),
      old1 = begin(mode, "held@example.invalid");
    await f1.entered.promise;
    const latest = begin("signIn", "latest@example.invalid");
    f1.release.resolve();
    await latest.result;
    expect(f1.notices).not.toContain(makeSession(2).user.id);
    expect(mockProfileReads).not.toContain(makeSession(2).user.id);
    await expect(old1.result).resolves.toMatchObject({ status: "superseded" });
    expect(useAuthStore.getState().user?.id).toBe(makeSession(3).user.id);
    expect(JSON.parse(f1.values.get(f1.key)!).user.id).toBe(makeSession(3).user.id);

    const f2 = await setupEmail(),
      old2 = begin(mode, "held@example.invalid");
    await f2.entered.promise;
    await f2.runtime.auth.signInWithPassword({ email: "latest@example.invalid", password: "synthetic" });
    f2.release.resolve();
    await expect(old2.result).resolves.toMatchObject({ status: "superseded" });
    expect(useAuthStore.getState().user?.id).toBe(makeSession(3).user.id);
    expect(JSON.parse(f2.values.get(f2.key)!).user.id).toBe(makeSession(3).user.id);
  });

  it.each<Mode>(["signIn", "signUp"])(
    "%s preserves current success, error/retry, queued skip, unnotified commit replacement, renewal, invalid reply, pending profile, and web fallback",
    async (mode) => {
      const f1 = await setupEmail(),
        h1 = begin(mode, " QA@Example.Invalid "),
        r1 = await h1.result;
      expect(r1.status).toBe("completed");
      expect(h1.isCurrent()).toBe(true);
      expect(r1.status === "completed" && r1.owner.isCurrent()).toBe(true);
      expect(f1.requests[0].body).toMatchObject({ email: "qa@example.invalid", password: "  synthetic-password  " });
      if (mode === "signUp") {
        expect(r1.status === "completed" && r1.value).toEqual({ status: "signedIn" });
        expect(f1.requests[0].body.data).toEqual({ username: "synthetic_user", display_name: "Synthetic Name" });
      }
      expect(useAuthStore.getState()).toMatchObject({
        user: { id: makeSession(2).user.id },
        profile: { id: makeSession(2).user.id },
        isLoading: false,
        error: null,
      });
      expect(JSON.parse(f1.values.get(f1.key)!).refresh_token).toBe(makeSession(2).refresh_token);
      expect(f1.notices).toEqual([makeSession(2).user.id]);

      const f2 = await setupEmail({ heldError: true }),
        before2 = f2.values.get(f2.key),
        old2 = begin(mode, "held@example.invalid");
      await f2.entered.promise;
      f2.release.resolve();
      expect(await old2.result.catch((e) => e)).toBe(mockSdkErrors[0]);
      expect(useAuthStore.getState()).toMatchObject({ error: "synthetic original error", isLoading: false });
      expect(f2.values.get(f2.key)).toBe(before2);
      expect(f2.notices).toEqual([]);
      expect((await begin(mode, "qa@example.invalid").result).status).toBe("completed");

      const f3 = await setupEmail(),
        old3 = begin(mode, "held@example.invalid"),
        lat3 = begin(mode, "latest@example.invalid");
      await expect(old3.result).resolves.toMatchObject({ status: "superseded" });
      await expect(lat3.result).resolves.toMatchObject({ status: "completed" });
      expect(f3.requests).toHaveLength(1);
      expect(f3.requests[0].body.email).toBe("latest@example.invalid");
      expect(useAuthStore.getState().isLoading).toBe(false);

      const f4 = await setupEmail({ holdCommit: true }),
        old4 = begin(mode, "qa@example.invalid");
      await f4.committed.promise;
      expect(JSON.parse(f4.values.get(f4.key)!).user.id).toBe(makeSession(2).user.id);
      expect(useAuthStore.getState().user?.id).toBe(f4.initial.user.id);
      const lat4 = begin("signIn", "latest@example.invalid");
      f4.releaseCommit.resolve();
      await expect(old4.result).resolves.toMatchObject({ status: "superseded" });
      await expect(lat4.result).resolves.toMatchObject({ status: "completed" });
      expect(f4.notices).toEqual([makeSession(3).user.id]);
      expect(useAuthStore.getState()).toMatchObject({ user: { id: makeSession(3).user.id }, isLoading: false });

      const f5 = await setupEmail();
      mockAfterEmail = async () => {
        mockAfterEmail = undefined;
        expect((await f5.runtime.auth.refreshSession()).error).toBeNull();
      };
      await expect(begin(mode, "qa@example.invalid").result).resolves.toMatchObject({ status: "completed" });
      expect(useAuthStore.getState().session).toMatchObject({
        refresh_token: "synthetic-renewed",
        user: { user_metadata: { renewed: true } },
      });
      expect(JSON.parse(f5.values.get(f5.key)!)).toMatchObject({
        refresh_token: "synthetic-renewed",
        user: { user_metadata: { renewed: true } },
      });

      const f6 = await setupEmail({ invalidReply: true }),
        before6 = f6.values.get(f6.key);
      await expect(begin(mode, "qa@example.invalid").result).rejects.toMatchObject({ code: "auth_session_invalid" });
      expect(useAuthStore.getState()).toMatchObject({
        user: { id: f6.initial.user.id },
        error: "Auth response has an invalid session identity",
        isLoading: false,
      });
      expect(f6.values.get(f6.key)).toBe(before6);
      expect(f6.notices).toEqual([]);

      const f7 = await setupEmail(),
        pGate = deferred();
      mockProfileWaits.set(makeSession(2).user.id, pGate.promise);
      profileReleases.add(pGate.resolve);
      const old7 = begin(mode, "qa@example.invalid");
      for (let i = 0; i < 200 && !mockProfileReads.includes(makeSession(2).user.id); i++) await Promise.resolve();
      expect(mockProfileReads).toContain(makeSession(2).user.id);
      await f7.runtime.auth.signInWithPassword({ email: "latest@example.invalid", password: "synthetic" });
      pGate.resolve();
      await expect(old7.result).resolves.toMatchObject({ status: "superseded" });
      expect(useAuthStore.getState()).toMatchObject({ user: { id: makeSession(3).user.id }, profile: { id: makeSession(3).user.id } });

      const f8 = await setupEmail({ isWeb: true });
      expect(f8.runtime.supportsOwnedCommands).toBe(false);
      await expect(begin(mode, "qa@example.invalid").result).resolves.toMatchObject({ status: "completed" });
      expect(useAuthStore.getState().user?.id).toBe(makeSession(2).user.id);
      expect((await f8.runtime.auth.getSession()).data.session?.user.id).toBe(makeSession(2).user.id);
      expect(f8.values.get(f8.key)).toBe(JSON.stringify(f8.initial));
      expect(() => f8.runtime.updatePassword({ isCurrent: () => true, cancel: () => {} }, makeSession(2), "s")).toThrow(
        "Auth storage ownership is unavailable",
      );

      const f9 = await setupEmail({ holdCommit: true }),
        old9 = begin(mode, "qa@example.invalid");
      await f9.committed.promise;
      const newer9 = JSON.stringify(makeSession(3));
      f9.values.set(f9.key, newer9);
      f9.releaseCommit.resolve();
      await expect(old9.result).resolves.toMatchObject({ status: "superseded" });
      expect(f9.values.get(f9.key)).toBe(newer9);
      expect(f9.notices).toEqual([]);
      expect(useAuthStore.getState().user?.id).toBe(f9.initial.user.id);
    },
  );

  it("handles obsolete email errors, no-session signup, external retirements, opaque/unnotified storage, and pre-init publication", async () => {
    const f1 = await setupEmail({ heldError: true }),
      o1 = begin("signIn", "held@example.invalid");
    await f1.entered.promise;
    const l1 = begin("signIn", "latest@example.invalid");
    f1.release.resolve();
    await expect(o1.result).resolves.toMatchObject({ status: "superseded" });
    await l1.result;
    expect(useAuthStore.getState()).toMatchObject({ user: { id: makeSession(3).user.id }, error: null, isLoading: false });

    const f2 = await setupEmail({ noSession: true }),
      o2 = begin("signUp", "held@example.invalid");
    await f2.entered.promise;
    await f2.runtime.auth.signInWithPassword({ email: "latest@example.invalid", password: "synthetic" });
    f2.release.resolve();
    await expect(o2.result).resolves.toMatchObject({ status: "superseded" });
    expect(useAuthStore.getState().user?.id).toBe(makeSession(3).user.id);

    for (const registered of [false, true]) {
      const f = await setupEmail({ noSession: true, registered }),
        before = useAuthStore.getState(),
        raw = f.values.get(f.key);
      expect(await begin("signUp", "qa@example.invalid").result).toMatchObject({
        status: "completed",
        value: { status: registered ? "alreadyRegistered" : "needsEmailConfirmation" },
      });
      expect(useAuthStore.getState().session).toBe(before.session);
      expect(useAuthStore.getState().profile).toBe(before.profile);
      expect(f.values.get(f.key)).toBe(raw);
      expect(f.notices).toEqual([]);
      expect(mockProfileReads).toEqual([]);
    }

    for (const variant of ["same", "ABA", "logout"] as const) {
      const f = await setupEmail(),
        old = begin("signIn", "held@example.invalid");
      await f.entered.promise;
      if (variant === "logout") {
        f.values.delete(f.key);
        useAuthStore.setState({ session: null, user: null, profile: null });
      } else {
        await f.runtime.auth.signInWithPassword({
          email: variant === "same" ? "same@example.invalid" : "latest@example.invalid",
          password: "synthetic",
        });
        if (variant === "ABA") await f.runtime.auth.signInWithPassword({ email: "original@example.invalid", password: "synthetic" });
      }
      const before = f.values.get(f.key),
        cur = useAuthStore.getState().session;
      f.release.resolve();
      await expect(old.result).resolves.toMatchObject({ status: "superseded" });
      expect(f.values.get(f.key)).toBe(before);
      expect(useAuthStore.getState().session).toBe(cur);
      expect(f.notices).not.toContain(makeSession(2).user.id);
    }

    for (const changed of [false, true]) {
      const f = await setupEmail();
      f.values.set(f.key, "opaque-prior-session");
      const old = begin("signIn", "held@example.invalid");
      await f.entered.promise;
      if (changed) f.values.set(f.key, "opaque-new-session");
      f.release.resolve();
      const res = await old.result;
      if (changed) {
        expect(res.status).toBe("superseded");
        expect(f.values.get(f.key)).toBe("opaque-new-session");
        expect(useAuthStore.getState().user?.id).toBe(f.initial.user.id);
        expect(f.notices).toEqual([]);
      } else {
        expect(res.status).toBe("completed");
        expect(JSON.parse(f.values.get(f.key)!).user.id).toBe(makeSession(2).user.id);
      }
    }

    const fUn = await setupEmail(),
      oUn = begin("signIn", "held@example.invalid");
    await fUn.entered.promise;
    const newer = JSON.stringify(makeSession(3));
    fUn.values.set(fUn.key, newer);
    fUn.release.resolve();
    await expect(oUn.result).resolves.toMatchObject({ status: "superseded" });
    expect(fUn.values.get(fUn.key)).toBe(newer);
    expect(fUn.notices).toEqual([]);

    const fPre = await setupEmail({ noInitialize: true });
    await expect(begin("signIn", "qa@example.invalid").result).resolves.toMatchObject({ status: "completed" });
    expect(useAuthStore.getState()).toMatchObject({ user: { id: makeSession(2).user.id }, profile: { id: makeSession(2).user.id } });
    expect(JSON.parse(fPre.values.get(fPre.key)!).user.id).toBe(makeSession(2).user.id);
  });

  it.each<Mode>(["signIn", "signUp"])(
    "%s preserves persistent web fallback and compares changes without a channel",
    async (mode) => {
      const names = ["window", "document", "navigator", "localStorage", "BroadcastChannel"] as const;
      const originals = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
      const key = `rf154-web-fallback-${++sequence}`,
        values = new Map([[key, JSON.stringify(makeSession(1))]]);
      const storage = {
        getItem: (n: string) => values.get(n) ?? null,
        setItem: (n: string, v: string) => void values.set(n, v),
        removeItem: (n: string) => void values.delete(n),
      };
      const entered = deferred(),
        release = deferred();
      let runtime: Runtime | undefined,
        current = true;
      const owner: AuthOwner = { isCurrent: () => current, cancel: () => void (current = false) };
      try {
        const globals: Record<(typeof names)[number], unknown> = {
          window: { location: { href: "https://synthetic.example.invalid/auth/login", pathname: "/auth/login" } },
          document: {},
          navigator: {},
          localStorage: storage,
          BroadcastChannel: undefined,
        };
        for (const n of names) Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: globals[n] });
        runtime = createRootAuthRuntime({
          url: "https://synthetic.example.invalid",
          anonKey: "public-synthetic-key",
          storageKey: key,
          isWeb: true,
          nativeStorage: storage,
          fetch: async (_input, init) => {
            if (JSON.parse(String(init?.body ?? "{}")).email === "held@example.invalid") {
              entered.resolve();
              await release.promise;
            }
            return new Response(JSON.stringify(makeSession(2)), { status: 200, headers: { "Content-Type": "application/json" } });
          },
        });
        await runtime.auth.initialize();
        expect(runtime.supportsOwnedCommands).toBe(false);
        const accepted = await (mode === "signIn"
          ? runtime.signInWithPassword(owner, makeSession(1), { email: "qa@example.invalid", password: "synthetic" })
          : runtime.signUp(owner, makeSession(1), { email: "qa@example.invalid", password: "synthetic" }));
        expect(accepted.error).toBeNull();
        expect(JSON.parse(values.get(key)!).user.id).toBe(makeSession(2).user.id);
        const held = runtime.signInWithPassword(owner, makeSession(2), { email: "held@example.invalid", password: "synthetic" });
        await entered.promise;
        const replacement = JSON.stringify(makeSession(3));
        values.set(key, replacement);
        release.resolve();
        expect((await held).error).toMatchObject({ code: "operation_superseded" });
        expect(values.get(key)).toBe(replacement);
        expect(current).toBe(false);
      } finally {
        release.resolve();
        await runtime?.auth.stopAutoRefresh();
        for (let i = 0; i < names.length; i++) {
          if (originals[i]) Object.defineProperty(globalThis, names[i], originals[i]!);
          else Reflect.deleteProperty(globalThis, names[i]);
        }
      }
    },
  );
});
