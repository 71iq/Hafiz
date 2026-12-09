import type { LockFunc, Session } from "@supabase/supabase-js";
import { createOwnedAuthClient } from "@/lib/auth/client-adapter";
import { createAuthCoordinator } from "@/lib/auth/coordinator";
import { createRootAuthRuntime } from "@/lib/auth/root-runtime";
import { safeProcessLock } from "@/lib/auth/safe-lock";
import type { SessionChannel, SessionNotice } from "@/lib/auth/session-channel";
import { getAuthSessionIdentity } from "@/lib/auth/session-identity";
import { deferred } from "../jest/async";
import { makeSession } from "../jest/auth";

let sequence = 0;

function mapStorage(memory: Map<string, string>) {
  return {
    getItem: (name: string) => memory.get(name) ?? null,
    setItem: (name: string, value: string) => void memory.set(name, value),
    removeItem: (name: string) => void memory.delete(name),
  };
}

describe("owned auth client adapter", () => {
  async function setup(
    mode: "normal" | "put" | "logout" | "refresh" = "normal",
    custom?: { channel: SessionChannel; lock: LockFunc },
  ) {
    const key = `rf125-adapter-${++sequence}`;
    const initial = makeSession(1),
      replacement = makeSession(2),
      refreshed = { ...makeSession(1), refresh_token: "synthetic-new-refresh" };
    const memory = new Map([[key, JSON.stringify(initial)]]);
    const put = deferred(),
      putRelease = deferred(),
      logout = deferred(),
      logoutRelease = deferred(),
      refresh = deferred(),
      refreshRelease = deferred(),
      first = deferred();
    const events: string[] = [],
      requests: string[] = [];
    let current: Session | null = null,
      signInCount = 0;
    const coordinator = createAuthCoordinator(null);
    const adapter = createOwnedAuthClient({
      url: "https://synthetic.example.invalid",
      anonKey: "public-synthetic-key",
      storageKey: key,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      lock: custom?.lock ?? safeProcessLock,
      channel: custom?.channel,
      storage: mapStorage(memory),
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname,
          method = init?.method ?? "GET";
        requests.push(`${method} ${String(input)}`);
        let body: unknown;
        if (path.endsWith("/user") && method === "PUT") {
          put.resolve();
          if (mode === "put") await putRelease.promise;
          body = { user: { ...initial.user, user_metadata: { password_update: true } } };
        } else if (path.endsWith("/user")) body = { user: initial.user };
        else if (path.endsWith("/logout")) {
          logout.resolve();
          if (mode === "logout") await logoutRelease.promise;
          body = {};
        } else if (String(input).includes("grant_type=refresh_token")) {
          refresh.resolve();
          await refreshRelease.promise;
          body = refreshed;
        } else if (String(input).includes("grant_type=password")) body = makeSession(++signInCount + 1);
        else throw new Error(`Unexpected synthetic request ${method} ${String(input)}`);
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    const subscription = adapter.auth.onAuthStateChange((event, value) => {
      events.push(event);
      current = value;
      const id = getAuthSessionIdentity(value);
      coordinator.observeIdentity(id.kind === "identified" ? JSON.stringify(id) : null);
      if (event === "INITIAL_SESSION") first.resolve();
    }).data.subscription;
    await first.promise;
    const password = (owner = coordinator.captureOwner()) => {
      const captured = current;
      return coordinator.owned(owner, async () => {
        const { data, error } = await adapter.updatePassword(owner, captured, "synthetic-password");
        if (error) throw error;
        return data.user;
      });
    };
    const finish = () => {
      const owner = coordinator.captureOwner(),
        captured = current;
      return coordinator.owned(
        owner,
        async () => {
          const { error } = await adapter.signOut(owner, captured);
          if (error) throw error;
        },
        true,
      );
    };
    return {
      adapter,
      key,
      memory,
      initial,
      replacement,
      refreshed,
      events,
      requests,
      coordinator,
      password,
      finish,
      current: () => current,
      put,
      putRelease,
      logout,
      logoutRelease,
      refresh,
      refreshRelease,
      close: async () => {
        subscription.unsubscribe();
        await adapter.client.auth.stopAutoRefresh();
      },
    };
  }

  it("preserves normal password update, persisted user, and terminal signout", async () => {
    const f = await setup();
    try {
      expect((await f.password()).status).toBe("completed");
      expect(f.events).toContain("USER_UPDATED");
      expect((await f.adapter.auth.getSession()).data.session?.user.user_metadata).toEqual({ password_update: true });
      expect(f.current()?.user.user_metadata).toEqual({ password_update: true });
      expect((await f.finish()).status).toBe("completed");
      expect(f.current()).toBeNull();
      expect((await f.adapter.auth.getSession()).data.session).toBeNull();
    } finally {
      await f.close();
    }
  });

  it("refuses old password persistence over two external sign-ins and never clears B on old remote logout", async () => {
    const f1 = await setup("put"),
      p1 = f1.password();
    try {
      await f1.put.promise;
      expect((await f1.adapter.auth.signInWithPassword({ email: "b@example.invalid", password: "s" })).error).toBeNull();
      expect((await f1.adapter.auth.signInWithPassword({ email: "c@example.invalid", password: "s" })).error).toBeNull();
      f1.putRelease.resolve();
      expect((await p1).status).toBe("superseded");
      expect(f1.current()?.user.id).toBe(makeSession(3).user.id);
      expect((await f1.adapter.auth.getSession()).data.session?.user.id).toBe(makeSession(3).user.id);
    } finally {
      f1.putRelease.resolve();
      await p1;
      await f1.close();
    }

    const f2 = await setup("logout"),
      p2 = f2.finish();
    try {
      await f2.logout.promise;
      await f2.adapter.auth.signInWithPassword({ email: "b@example.invalid", password: "s" });
      f2.logoutRelease.resolve();
      expect((await p2).status).toBe("superseded");
      expect(f2.current()?.user.id).toBe(f2.replacement.user.id);
      expect((await f2.adapter.auth.getSession()).data.session?.user.id).toBe(f2.replacement.user.id);
    } finally {
      f2.logoutRelease.resolve();
      await p2;
      await f2.close();
    }
  });

  it("retains issued refresh after cancellation, bridges first-command refresh, and guards against replacement sign-ins", async () => {
    const f1 = await setup("refresh"),
      near = makeSession(1, 0, 60);
    await f1.adapter.auth.setSession({ access_token: near.access_token, refresh_token: near.refresh_token });
    const owner = f1.coordinator.captureOwner(),
      p1 = f1.password(owner);
    try {
      await f1.refresh.promise;
      owner.cancel();
      f1.refreshRelease.resolve();
      expect((await p1).status).toBe("superseded");
      expect(JSON.parse(f1.memory.get(f1.key) ?? "null")?.refresh_token).toBe("synthetic-new-refresh");
      expect(f1.requests.some((x) => x.startsWith("PUT"))).toBe(false);
    } finally {
      f1.refreshRelease.resolve();
      await p1;
      await f1.close();
    }

    const f2 = await setup("refresh");
    try {
      expect((await f2.adapter.auth.setSession({ access_token: near.access_token, refresh_token: near.refresh_token })).error).toBeNull();
      const before = f2.events.length;
      f2.refreshRelease.resolve();
      expect((await f2.password()).status).toBe("completed");
      expect(JSON.parse(f2.memory.get(f2.key) ?? "null")?.access_token).toBe(f2.refreshed.access_token);
      expect(f2.adapter.client.realtime.accessTokenValue).toBe(f2.refreshed.access_token);
      expect(f2.events.slice(before)).toContain("TOKEN_REFRESHED");
    } finally {
      f2.refreshRelease.resolve();
      await f2.close();
    }

    const f3 = await setup("refresh");
    let p3: ReturnType<typeof f3.password> | undefined;
    try {
      expect((await f3.adapter.auth.setSession({ access_token: near.access_token, refresh_token: near.refresh_token })).error).toBeNull();
      p3 = f3.password();
      await f3.refresh.promise;
      expect((await f3.adapter.auth.signInWithPassword({ email: "b@example.invalid", password: "s" })).error).toBeNull();
      expect((await f3.adapter.auth.signInWithPassword({ email: "c@example.invalid", password: "s" })).error).toBeNull();
      const current = f3.current(),
        before = f3.events.length;
      f3.refreshRelease.resolve();
      expect(await p3).toEqual({ status: "superseded" });
      expect(JSON.parse(f3.memory.get(f3.key) ?? "null")?.user.id).toBe(current?.user.id);
      expect(f3.current()?.user.id).toBe(current?.user.id);
      expect(f3.events.slice(before)).not.toContain("TOKEN_REFRESHED");
      expect(f3.requests.some((r) => r.startsWith("PUT "))).toBe(false);
    } finally {
      f3.refreshRelease.resolve();
      await p3;
      await f3.close();
    }
  });

  it("rejects stale reconciled realtime credentials after another factory replaces storage", async () => {
    const started = deferred(),
      release = deferred();
    let reads = 0;
    let receive: (notice: SessionNotice) => void = () => {
      throw new Error("missing subscription");
    };
    const channel: SessionChannel = {
      publish: () => {},
      subscribe: (cb) => ((receive = cb), () => {}),
    };
    const lock: LockFunc = async (name, timeout, work) => {
      if (name.startsWith("hafiz:auth-storage:") && reads > 0 && --reads === 0) {
        started.resolve();
        await release.promise;
      }
      return safeProcessLock(name, timeout, work);
    };
    const f = await setup("normal", { channel, lock });
    const sender = createOwnedAuthClient({
      url: "https://synthetic.example.invalid",
      anonKey: "public-synthetic-key",
      storageKey: f.key,
      storage: mapStorage(f.memory),
      lock: safeProcessLock,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      fetch: async () => new Response(JSON.stringify(f.replacement), { status: 200, headers: { "Content-Type": "application/json" } }),
    });
    try {
      await sender.auth.getSession();
      await new Promise((r) => setTimeout(r, 0));
      const spy = jest.spyOn(f.adapter.client.realtime, "setAuth");
      reads = 2;
      receive({ event: "TOKEN_REFRESHED", identity: JSON.stringify(getAuthSessionIdentity(f.initial)) });
      await started.promise;
      expect((await sender.auth.signInWithPassword({ email: "b@example.invalid", password: "s" })).error).toBeNull();
      expect(JSON.parse(f.memory.get(f.key) ?? "null")?.user.id).toBe(f.replacement.user.id);
      await f.adapter.client.realtime.setAuth(f.replacement.access_token);
      spy.mockClear();
      release.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(spy).not.toHaveBeenCalledWith(f.initial.access_token);
      spy.mockRestore();
    } finally {
      release.resolve();
      await sender.client.auth.stopAutoRefresh();
      await f.close();
    }
  });

  it("rejects anonymous logout notice for unidentified session and retains replacement realtime credentials", async () => {
    let receive: (notice: SessionNotice) => void = () => {
      throw new Error("missing subscription");
    };
    const f1 = await setup("normal", {
      channel: { publish: () => {}, subscribe: (cb) => ((receive = cb), () => {}) },
      lock: safeProcessLock,
    });
    try {
      const parts = f1.initial.access_token.split(".");
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString());
      delete payload.session_id;
      parts[1] = Buffer.from(JSON.stringify(payload)).toString("base64url");
      expect((await f1.adapter.auth.setSession({ access_token: parts.join("."), refresh_token: f1.initial.refresh_token })).error).toBeNull();
      const before = f1.events.length;
      receive({ event: "SIGNED_OUT", identity: null });
      await new Promise((r) => setTimeout(r, 0));
      expect(f1.events.slice(before)).not.toContain("SIGNED_OUT");
      expect(f1.current()).not.toBeNull();
    } finally {
      await f1.close();
    }

    const started = deferred(),
      release = deferred();
    let armed = false,
      lookupRequested = false;
    const lock: LockFunc = async (name, timeout, work) => {
      const result = await safeProcessLock(name, timeout, work);
      if (armed && name.startsWith("lock:")) {
        if ((result as { data?: { session?: Session | null } })?.data?.session === null) {
          armed = false;
          started.resolve();
          await release.promise;
        }
      }
      return result;
    };
    const f2 = await setup("normal", { channel: { publish: () => {}, subscribe: () => () => {} }, lock });
    const original = f2.adapter.client.realtime.setAuth.bind(f2.adapter.client.realtime);
    const spy = jest.spyOn(f2.adapter.client.realtime, "setAuth").mockImplementation((token) => {
      if (token == null) {
        armed = true;
        lookupRequested = true;
      }
      return original(token);
    });
    try {
      expect((await f2.finish()).status).toBe("completed");
      if (lookupRequested) await started.promise;
      expect((await f2.adapter.auth.signInWithPassword({ email: "b@example.invalid", password: "s" })).error).toBeNull();
      expect(f2.adapter.client.realtime.accessTokenValue).toBe(f2.replacement.access_token);
      release.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(f2.adapter.client.realtime.accessTokenValue).toBe(f2.replacement.access_token);
    } finally {
      release.resolve();
      spy.mockRestore();
      await f2.close();
    }
  });
});

describe("root auth runtime", () => {
  function fixture() {
    const values = new Map<string, string>(),
      session = makeSession(1),
      requests: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      requests.push(`${init?.method ?? "GET"} ${path}`);
      const body = path.endsWith("/logout")
        ? {}
        : path.endsWith("/user")
          ? { user: { ...session.user, user_metadata: init?.method === "PUT" ? { updated: true } : {} } }
          : session;
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    return { values, storage: mapStorage(values), user: session.user, session, fetch, requests };
  }

  it.each([
    ["https://synthetic.example.invalid/subpath/", "/subpath/auth/v1/user"],
    ["  https://synthetic.example.invalid/subpath//  ", "/subpath//auth/v1/user"],
  ])("root native runtime preserves SDK auth endpoint %s", async (url, expectedPath) => {
    const f = fixture();
    const runtime = createRootAuthRuntime({
      url,
      anonKey: "public-synthetic-key",
      isWeb: false,
      nativeStorage: f.storage,
      fetch: f.fetch,
    });
    const coordinator = createAuthCoordinator(null);
    let current: Session | null = null;
    const events: string[] = [];
    const subscription = runtime.auth.onAuthStateChange((event, session) => {
      events.push(event);
      current = session;
      const identity = getAuthSessionIdentity(session);
      coordinator.observeIdentity(identity.kind === "identified" ? JSON.stringify(identity) : null);
    }).data.subscription;
    try {
      await runtime.auth.initialize();
      expect(runtime.storageKey).toBe("sb-synthetic-auth-token");
      expect((await runtime.auth.signInWithPassword({ email: "a@example.invalid", password: "s" })).error).toBeNull();
      expect(JSON.parse(f.values.get(runtime.storageKey) ?? "null")?.user.id).toBe(f.user.id);
      expect(runtime.supportsOwnedCommands).toBe(true);
      const updated = await runtime.updatePassword(coordinator.captureOwner(), current, "synthetic-password");
      expect(updated.error).toBeNull();
      expect(f.requests).toContain(`PUT ${expectedPath}`);
      expect(updated.data.user?.user_metadata.updated).toBe(true);
      expect(events).toContain("USER_UPDATED");
      const logoutOwner = coordinator.captureOwner();
      expect(
        (
          await coordinator.owned(
            logoutOwner,
            async () => {
              const res = await runtime.signOut(logoutOwner, current);
              if (res.error) throw res.error;
            },
            true,
          )
        ).status,
      ).toBe("completed");
      expect(f.values.has(runtime.storageKey)).toBe(false);
      expect(events).toContain("SIGNED_OUT");
    } finally {
      subscription.unsubscribe();
      await runtime.auth.stopAutoRefresh();
    }
  });

  it("keeps custom storage keys on native and refuses unsafe owned dispatch in SSR-style web fallback", async () => {
    const f1 = fixture();
    const native = createRootAuthRuntime({
      url: "https://synthetic.example.invalid/",
      anonKey: "public-synthetic-key",
      isWeb: false,
      nativeStorage: f1.storage,
      storageKey: "retained-key",
      fetch: f1.fetch,
    });
    try {
      await native.auth.initialize();
      expect((await native.auth.signInWithPassword({ email: "a@example.invalid", password: "s" })).error).toBeNull();
      expect([...f1.values.keys()]).toEqual(["retained-key"]);
    } finally {
      await native.auth.stopAutoRefresh();
    }

    const f2 = fixture();
    const web = createRootAuthRuntime({
      url: "https://synthetic.example.invalid/",
      anonKey: "public-synthetic-key",
      isWeb: true,
      nativeStorage: f2.storage,
      fetch: f2.fetch,
    });
    try {
      await web.auth.initialize();
      expect((await web.auth.signInWithPassword({ email: "a@example.invalid", password: "s" })).error).toBeNull();
      expect((await web.auth.getSession()).data.session?.user.id).toBe(f2.user.id);
      expect(f2.values.size).toBe(0);
      expect(web.supportsOwnedCommands).toBe(false);
      const owner = { isCurrent: () => true, cancel: () => {} },
        count = f2.requests.length;
      expect(() => web.updatePassword(owner, f2.session, "synthetic-password")).toThrow("Auth storage ownership is unavailable");
      expect(() => web.signOut(owner, f2.session)).toThrow("Auth storage ownership is unavailable");
      expect(f2.requests).toHaveLength(count);
    } finally {
      await web.auth.stopAutoRefresh();
    }
  });

  it.each([
    { configured: false, url: "YOUR_PROJECT_URL", key: "YOUR_ANON_KEY" },
    { configured: true, url: "https://synthetic.example.invalid/", key: "public-synthetic-key" },
  ])("root supabase module lazy-constructs runtime only when configured=$configured", async ({ configured, url, key }) => {
    const oldUrl = process.env.EXPO_PUBLIC_SUPABASE_URL,
      oldKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
    const from = jest.fn(),
      auth = { marker: "wrapped-auth" },
      create = jest.fn(() => ({ client: { from }, auth }));
    jest.resetModules();
    jest.doMock("@react-native-async-storage/async-storage", () => ({ __esModule: true, default: fixture().storage }));
    jest.doMock("@/lib/auth/root-runtime", () => ({ createRootAuthRuntime: create }));
    jest.doMock("expo-constants", () => ({ expoConfig: { extra: {} } }));
    process.env.EXPO_PUBLIC_SUPABASE_URL = url;
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = key;
    try {
      const mod = jest.requireActual<typeof import("@/lib/supabase")>("@/lib/supabase");
      expect(create).not.toHaveBeenCalled();
      if (!configured) {
        expect(mod.isSupabaseConfigured()).toBe(false);
        expect((await mod.supabase.auth.getSession()).data.session).toBeNull();
        expect((await mod.supabase.auth.signOut()).error).toBeNull();
        expect(create).not.toHaveBeenCalled();
        expect(() => mod.updateOwnedPassword({ isCurrent: () => true, cancel: () => {} }, null, "synthetic")).toThrow(
          "Supabase not configured",
        );
        expect(create).not.toHaveBeenCalled();
      } else {
        expect(mod.supabase.auth).toBe(auth);
        expect(mod.supabase.from).toBe(from);
        expect(mod.supabase.auth).toBe(auth);
        expect(create).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledWith(expect.objectContaining({ url, anonKey: key }));
      }
    } finally {
      if (oldUrl === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
      else process.env.EXPO_PUBLIC_SUPABASE_URL = oldUrl;
      if (oldKey === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = oldKey;
      jest.dontMock("@/lib/auth/root-runtime");
      jest.dontMock("expo-constants");
      jest.dontMock("@react-native-async-storage/async-storage");
    }
  });
});
