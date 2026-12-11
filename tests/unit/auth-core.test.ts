import * as fc from "fast-check";
import { Platform } from "react-native";
import type { Session } from "@supabase/supabase-js";
import { getEnabledSocialProviders, parseSocialAuthProviders } from "@/lib/auth/config";
import { createAuthCoordinator } from "@/lib/auth/coordinator";
import { classifyAuthError, readRetryAfterSeconds } from "@/lib/auth/errors";
import { isOAuthCallbackPath, isQfCallbackPath, redirectOAuthCallbackPath } from "@/lib/auth/oauth-callback";
import { createOwnedStorage, createSharedStorage } from "@/lib/auth/owned-storage";
import {
  abandonPendingAuthReturn,
  captureAuthReturn,
  completeAuthReturn,
  completeRedirectReturn,
  consumeAuthReopen,
  consumeAuthReturn,
  deriveAuthReturnFromStack,
  isAwaitingRedirectReturn,
  leaveAuthWithoutSession,
  parseAuthReturnPath,
  peekAuthReopen,
  peekAuthReturn,
  persistAuthReturnForRedirect,
  resetAuthReturnForTests,
} from "@/lib/auth/return-origin";
import { getAuthSessionIdentity } from "@/lib/auth/session-identity";
import { consumePendingDeepLink } from "@/lib/deep-link";
import { readQfCallbackParams } from "@/lib/quran-foundation/oauth-redirect";
import { deferred, flushMicrotasks } from "../jest/async";
import { makeSession } from "../jest/auth";
import { readSource } from "../jest/source-contract";

const mockRouter = { replace: jest.fn(), dismissTo: jest.fn(), navigate: jest.fn(), push: jest.fn() };
jest.mock("expo-router", () => ({
  get router() {
    return mockRouter;
  },
}));

const tick = () => flushMicrotasks(2);

describe("auth command coordinator", () => {
  it("serializes complete commands and invalidates the old result at replacement intent", async () => {
    const c = createAuthCoordinator("A"),
      a = c.captureOwner(),
      held = deferred<number>(),
      order: string[] = [];
    const first = c.owned(a, async () => {
      order.push("A-start");
      const n = await held.promise;
      order.push("A-end");
      return n;
    });
    await tick();
    const second = c.replace(async () => {
      order.push("B-start");
      c.observeIdentity("B");
      return 2;
    });
    expect(a.isCurrent()).toBe(false);
    expect(c.isLoading()).toBe(true);
    expect(order).toEqual(["A-start"]);
    held.resolve(1);
    expect(await first).toEqual({ status: "superseded" });
    expect((await second).status).toBe("completed");
    expect(order).toEqual(["A-start", "A-end", "B-start"]);
    expect(c.isLoading()).toBe(false);
  });

  it("does not recapture a queued password under a later replacement or external identity change", async () => {
    const c1 = createAuthCoordinator("A"),
      a1 = c1.captureOwner(),
      gate1 = deferred<void>();
    const replacement = c1.replace(async () => {
      await gate1.promise;
      c1.observeIdentity("B");
    });
    const req1 = jest.fn(async () => 1);
    expect(await c1.owned(a1, req1)).toEqual({ status: "superseded" });
    expect(req1).not.toHaveBeenCalled();
    gate1.resolve();
    await replacement;

    const c2 = createAuthCoordinator("A"),
      a2 = c2.captureOwner(),
      gate2 = deferred<void>();
    const first = c2.owned(a2, () => gate2.promise);
    await tick();
    const req2 = jest.fn(async () => 2);
    const queued = c2.owned(a2, req2);
    c2.observeIdentity("B");
    gate2.resolve();
    await first;
    expect(await queued).toEqual({ status: "superseded" });
    expect(req2).not.toHaveBeenCalled();
  });

  it("keeps ownership across stable observations and rejects A-B-A reuse", async () => {
    const c = createAuthCoordinator("A"),
      a = c.captureOwner();
    c.observeIdentity("A");
    c.observeIdentity("A");
    expect(a.isCurrent()).toBe(true);
    expect((await c.owned(a, async () => 1)).status).toBe("completed");

    c.observeIdentity("B");
    c.observeIdentity("A");
    expect(a.isCurrent()).toBe(false);
    expect(c.captureOwner().isCurrent()).toBe(true);
  });

  it("skips obsolete not-yet-started replacements and preserves current failures while recovering the queue", async () => {
    const c = createAuthCoordinator("A"),
      old = jest.fn(async () => 1);
    const first = c.replace(old);
    const second = c.replace(async () => {
      c.observeIdentity("C");
      return 2;
    });
    expect(await first).toEqual({ status: "superseded" });
    expect(old).not.toHaveBeenCalled();
    expect((await second).status).toBe("completed");

    const owner = c.captureOwner(),
      error = new Error("synthetic");
    const failure = c.owned(owner, async () => {
      throw error;
    });
    const next = c.owned(owner, async () => 2);
    await expect(failure).rejects.toBe(error);
    expect((await next).status).toBe("completed");
    expect(c.isLoading()).toBe(false);
  });

  it("suppresses obsolete rejections and drops inherited busy state on external replacement", async () => {
    const c1 = createAuthCoordinator("A"),
      a1 = c1.captureOwner(),
      gate = deferred<number>(),
      nextGate = deferred<number>();
    const first = c1.owned(a1, () => gate.promise);
    await tick();
    const second = c1.replace(async () => {
      c1.observeIdentity("B");
      return nextGate.promise;
    });
    gate.reject(new Error("obsolete"));
    expect(await first).toEqual({ status: "superseded" });
    await tick();
    expect(c1.isLoading()).toBe(true);
    nextGate.resolve(2);
    await second;
    expect(c1.isLoading()).toBe(false);

    const c2 = createAuthCoordinator("A"),
      busyGate = deferred<void>();
    const work = c2.owned(c2.captureOwner(), () => busyGate.promise);
    await tick();
    expect(c2.isLoading()).toBe(true);
    c2.observeIdentity("B");
    expect(c2.isLoading()).toBe(false);
    busyGate.resolve();
    await work;
  });

  it("revokes an unmounted caller before dispatch without rolling back an already-issued request", async () => {
    const c = createAuthCoordinator("A"),
      unmounted = c.captureOwner(),
      skipped = jest.fn(async () => 1);
    const p1 = c.owned(unmounted, skipped);
    unmounted.cancel();
    expect(await p1).toEqual({ status: "superseded" });
    expect(skipped).not.toHaveBeenCalled();

    const owner = c.captureOwner(),
      gate = deferred<number>(),
      issued = jest.fn(() => gate.promise);
    const p2 = c.owned(owner, issued);
    await tick();
    owner.cancel();
    gate.resolve(1);
    expect(await p2).toEqual({ status: "superseded" });
    expect(issued).toHaveBeenCalledTimes(1);
  });

  it("handles owned signout adoption, callback-free signout, unrelated null, and external replacement", async () => {
    const c1 = createAuthCoordinator("A"),
      o1 = c1.captureOwner();
    const res1 = await c1.owned(
      o1,
      async () => {
        expect(o1.adoptOwnSignOut?.()).toBe(true);
        c1.observeIdentity(null);
        return "out";
      },
      true,
    );
    expect(res1.status).toBe("completed");
    expect(o1.isCurrent()).toBe(true);

    const c2 = createAuthCoordinator("A"),
      o2 = c2.captureOwner();
    expect((await c2.owned(o2, async () => "out", true)).status).toBe("completed");
    c2.observeIdentity("B");
    expect(o2.isCurrent()).toBe(false);

    const c3 = createAuthCoordinator("A"),
      o3 = c3.captureOwner(),
      g3 = deferred<void>();
    const p3 = c3.owned(
      o3,
      async () => {
        await g3.promise;
        c3.observeIdentity(null);
      },
      true,
    );
    await tick();
    c3.observeIdentity("B");
    g3.resolve();
    expect(await p3).toEqual({ status: "superseded" });
    expect(o3.isCurrent()).toBe(false);

    const c4 = createAuthCoordinator("A"),
      o4 = c4.captureOwner(),
      g4 = deferred<void>();
    const p4 = c4.owned(o4, () => g4.promise, true);
    await tick();
    c4.observeIdentity(null);
    expect(o4.isCurrent()).toBe(false);
    expect(o4.adoptOwnSignOut?.()).toBe(false);
    g4.resolve();
    expect(await p4).toEqual({ status: "superseded" });

    const c5 = createAuthCoordinator("A"),
      o5 = c5.captureOwner();
    const res5 = await c5.owned(
      o5,
      async () => {
        o5.cancel();
        expect(o5.adoptOwnSignOut?.()).toBe(true);
        c5.observeIdentity(null);
        expect(o5.isCurrent()).toBe(false);
        expect(o5.canSettleSameLifetime?.()).toBe(true);
      },
      true,
    );
    expect(res5).toEqual({ status: "superseded" });
  });

  it("requires recovery to establish an owner before an account-bound command", async () => {
    const c = createAuthCoordinator(null),
      write = jest.fn(async () => 1);
    expect(await c.owned(c.captureOwner(), write)).toEqual({ status: "superseded" });
    expect(write).not.toHaveBeenCalled();
    const restore = await c.replace(async () => {
      c.observeIdentity("A");
    });
    if (restore.status !== "completed") throw new Error("Unexpected cancellation");
    expect((await c.owned(restore.owner, write)).status).toBe("completed");
  });

  it("handles legacy transitions: FIFO order, rejection recovery, immediate invalidation, and future-session guard", async () => {
    const c1 = createAuthCoordinator("A"),
      order: number[] = [];
    const t1 = c1.transition(async () => {
      order.push(1);
      c1.observeIdentity("B");
      return "B";
    });
    const t2 = c1.transition(async () => {
      order.push(2);
      c1.observeIdentity("C");
      return "C";
    });
    expect([await t1, await t2]).toEqual(["B", "C"]);
    expect(order).toEqual([1, 2]);

    const err = new Error("legacy error");
    const fail = c1.transition(async () => {
      throw err;
    });
    const after = c1.transition(async () => "next");
    await expect(fail).rejects.toBe(err);
    expect(await after).toBe("next");

    const c2 = createAuthCoordinator("A"),
      owner = c2.captureOwner(),
      g1 = deferred<number>();
    const active = c2.owned(owner, () => g1.promise);
    await tick();
    const trans = c2.transition(async () => {
      c2.observeIdentity("B");
      return "B";
    });
    expect(owner.isCurrent()).toBe(false);
    g1.resolve(1);
    expect(await active).toEqual({ status: "superseded" });
    expect(await trans).toBe("B");

    const c3 = createAuthCoordinator("A"),
      g2 = deferred<void>(),
      work = jest.fn(async () => 1);
    const change = c3.transition(async () => {
      await g2.promise;
      c3.observeIdentity("B");
    });
    expect(await c3.owned(c3.captureOwner(), work)).toEqual({ status: "superseded" });
    expect(work).not.toHaveBeenCalled();
    g2.resolve();
    await change;
  });

  it("checks settlement authority against cancel, closed ABA, and new intent", async () => {
    const c = createAuthCoordinator("A"),
      owner = c.captureOwner();
    owner.cancel();
    expect(owner.isCurrent()).toBe(false);
    expect(owner.canSettleSameLifetime?.()).toBe(true);
    c.observeIdentity("B");
    c.observeIdentity("A");
    expect(owner.canSettleSameLifetime?.()).toBe(false);
    const next = c.captureOwner();
    const transition = c.transition(async () => undefined);
    expect(next.canSettleSameLifetime?.()).toBe(false);
    await transition;
  });

  it.each(["external", "ABA"] as const)(
    "reserved replacement retains synchronous origin across queued %s",
    async (kind) => {
      const c = createAuthCoordinator("A"),
        held = deferred<void>(),
        first = c.bootstrap(() => held.promise),
        work = jest.fn(async () => 1);
      const reservation = c.reserveReplacement(work);
      expect(reservation.owner.isCurrent()).toBe(true);
      c.observeIdentity("B");
      if (kind === "ABA") c.observeIdentity("A");
      held.resolve();
      await first;
      expect(await reservation.result).toEqual({ status: "superseded" });
      expect(work).not.toHaveBeenCalled();
    },
  );

  it("reserved replacement retains same-origin completion and immediate intent invalidation", async () => {
    const c = createAuthCoordinator("A"),
      previous = c.captureOwner();
    const work = jest.fn(async (_current: () => boolean, owner: ReturnType<typeof c.captureOwner>) => {
      expect(owner.isCurrent()).toBe(true);
      return 7;
    });
    const reservation = c.reserveReplacement(work);
    expect(previous.isCurrent()).toBe(false);
    expect(await reservation.result).toMatchObject({ status: "completed", value: 7 });
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe("auth owned storage", () => {
  function fixture() {
    const session = makeSession(1),
      key = "synthetic-auth",
      serialized = JSON.stringify(session);
    const identity = JSON.stringify(getAuthSessionIdentity(session));
    const values = new Map([
      [key, serialized],
      [key + "-user", "user"],
      [key + "-code-verifier", "verifier"],
    ]);
    const raw = {
      getItem: (name: string) => values.get(name) ?? null,
      setItem: jest.fn((name: string, value: string) => {
        values.set(name, value);
      }),
      removeItem: jest.fn((name: string) => {
        values.delete(name);
      }),
    };
    return { key, session, serialized, identity, values, raw, owned: createOwnedStorage(createSharedStorage(raw), key), c: createAuthCoordinator(identity) };
  }

  it.each(["intent", "ABA"] as const)(
    "refuses retired %s mutation and post-removal reads",
    async (retirement) => {
      for (const op of ["session", "user", "verifier", "remove", "read"] as const) {
        const f = fixture(),
          owner = f.c.captureOwner();
        await f.owned.run(owner, f.session, async () => {
          if (op === "read") await f.owned.storage.removeItem(f.key);
          const before = [...f.values];
          const replacement = retirement === "intent" ? f.c.transition(async () => undefined) : undefined;
          if (retirement === "ABA") {
            f.c.observeIdentity("B");
            f.c.observeIdentity(f.identity);
          }
          const req =
            op === "session"
              ? f.owned.storage.setItem(f.key, f.serialized)
              : op === "user"
                ? f.owned.storage.setItem(f.key + "-user", "new")
                : op === "verifier"
                  ? f.owned.storage.removeItem(f.key + "-code-verifier")
                  : op === "remove"
                    ? f.owned.storage.removeItem(f.key)
                    : f.owned.storage.getItem(f.key);
          await expect(req).rejects.toMatchObject({ code: "operation_superseded" });
          expect([...f.values]).toEqual(before);
          await replacement;
        });
      }
    },
  );

  it("uses strict fallback without settlement capabilities and blocks failed recovery receipts", async () => {
    const f1 = fixture();
    let current = true;
    const owner = { isCurrent: () => current, cancel: () => void (current = false) };
    await f1.owned.run(owner, f1.session, async () => {
      current = false;
      await expect(f1.owned.storage.setItem(f1.key, f1.serialized)).rejects.toMatchObject({ code: "operation_superseded" });
      expect(f1.values.get(f1.key)).toBe(f1.serialized);
    });

    const f2 = fixture(),
      failure = new Error("synthetic write failure");
    f2.raw.setItem.mockImplementationOnce(() => {
      throw failure;
    });
    await f2.owned.restore(f2.c.captureOwner(), f2.session, async () => {
      const publish = f2.owned.capturePublication(f2.session);
      expect(publish()).toBe(false);
      await expect(f2.owned.storage.setItem(f2.key, f2.serialized)).rejects.toBe(failure);
      expect(publish()).toBe(false);
      expect(f2.values.get(f2.key)).toBe(f2.serialized);
    });
  });

  it.each(["intent", "ABA", "cancel"] as const)("recovery receipt cannot outlive %s", async (retirement) => {
    const f = fixture(),
      owner = f.c.captureOwner();
    await f.owned.restore(owner, f.session, async () => {
      await f.owned.storage.setItem(f.key, f.serialized);
      const publish = f.owned.capturePublication(f.session);
      expect(publish()).toBe(true);
      const replacement = retirement === "intent" ? f.c.transition(async () => undefined) : undefined;
      if (retirement === "ABA") {
        f.c.observeIdentity("B");
        f.c.observeIdentity(f.identity);
      } else if (retirement === "cancel") owner.cancel();
      expect(publish()).toBe(false);
      await expect(f.owned.storage.setItem(f.key, f.serialized)).rejects.toMatchObject({ code: "operation_superseded" });
      expect(f.values.get(f.key)).toBe(f.serialized);
      await replacement;
    });
  });

  it("preserves prior keys on rejected recovery and revokes cleanup on denied private dispatch", async () => {
    const f1 = fixture(),
      before1 = [...f1.values];
    await f1.owned.restore(f1.c.captureOwner(), f1.session, async () => {
      for (const key of f1.values.keys()) await f1.owned.storage.removeItem(key);
      expect([...f1.values]).toEqual(before1);
      expect(f1.owned.capturePublication(null)()).toBe(false);
    });

    const f2 = fixture(),
      owner = f2.c.captureOwner(),
      before2 = [...f2.values];
    await f2.owned.run(owner, f2.session, async () => {
      owner.cancel();
      expect(owner.canSettleSameLifetime?.()).toBe(true);
      expect(f2.owned.canDispatch()).toBe(false);
      for (const key of [f2.key, f2.key + "-user", f2.key + "-code-verifier"]) {
        await expect(f2.owned.storage.removeItem(key)).rejects.toMatchObject({ code: "operation_superseded" });
      }
      expect([...f2.values]).toEqual(before2);
      expect(f2.owned.capturePublication(f2.session)()).toBe(false);
      expect(f2.owned.capturePublication(null)()).toBe(false);
    });
  });

  it("expected-user restore rejects a foreign candidate and allows a same-account uppercase match", async () => {
    const f1 = fixture(),
      o1 = f1.c.captureOwner(),
      foreign = makeSession(2, 1),
      before1 = [...f1.values];
    await f1.owned.restore(
      o1,
      f1.session,
      async () => {
        await expect(f1.owned.storage.setItem(f1.key, JSON.stringify(foreign))).rejects.toMatchObject({
          code: "oauth_link_user_mismatch",
          status: 400,
        });
        expect(f1.owned.capturePublication(foreign)()).toBe(false);
        for (const key of f1.values.keys()) await f1.owned.storage.removeItem(key);
      },
      f1.session.user.id,
    );
    expect(o1.isCurrent()).toBe(true);
    expect([...f1.values]).toEqual(before1);

    const f2 = fixture(),
      o2 = f2.c.captureOwner(),
      next: Session = makeSession(1, 1);
    await f2.owned.restore(
      o2,
      f2.session,
      async () => {
        await f2.owned.storage.setItem(f2.key, JSON.stringify(next));
        f2.c.observeIdentity(JSON.stringify(getAuthSessionIdentity(next)));
        expect(f2.owned.capturePublication(next)()).toBe(true);
      },
      f2.session.user.id.toUpperCase(),
    );
    expect(f2.values.get(f2.key)).toBe(JSON.stringify(next));
  });
});

describe("auth session identity", () => {
  const USER = "00000000-0000-4000-8000-000000000001";
  const OWNER = "10000000-0000-4000-8000-000000000001";
  const token = (payload: unknown) =>
    [JSON.stringify({ alg: "HS256", typ: "JWT" }), JSON.stringify(payload), "synthetic-signature"]
      .map((v) => Buffer.from(v).toString("base64url"))
      .join(".");
  const read = (payload: unknown) => getAuthSessionIdentity({ user: { id: USER }, access_token: token(payload) });

  it("distinguishes anonymous, valid, Unicode, and case-insensitive UUID session generations", () => {
    expect(getAuthSessionIdentity(null)).toEqual({ kind: "anonymous" });
    expect(getAuthSessionIdentity({ user: { id: USER }, access_token: "invalid" })).toEqual({ kind: "unidentified" });
    expect(read({ sub: USER, session_id: OWNER })).toEqual({ kind: "identified", userId: USER, sessionId: OWNER });
    expect(read({ sub: USER, session_id: OWNER, user_metadata: { name: "اختبار 🌙 é" } })).toEqual({
      kind: "identified",
      userId: USER,
      sessionId: OWNER,
    });
    const other = "abcdefab-cdef-4abc-8abc-abcdefabcdef";
    expect(read({ sub: USER, session_id: other.toUpperCase() })).toEqual({
      kind: "identified",
      userId: USER,
      sessionId: other,
    });
    expect(read({ sub: USER, session_id: OWNER })).not.toEqual(read({ sub: USER, session_id: other }));
  });

  it("rejects invalid claims and malformed JWT tokens", () => {
    for (const payload of [
      null,
      [],
      true,
      1,
      "text",
      {},
      { sub: USER },
      { session_id: OWNER },
      { sub: USER, session_id: null },
      { sub: USER, session_id: 2 },
      { sub: USER, session_id: "not-a-uuid" },
      { sub: "00000000-0000-4000-8000-000000000002", session_id: OWNER },
      { sub: "someone-else", session_id: OWNER },
      { sub: { id: USER }, session_id: OWNER },
    ]) {
      expect(read(payload)).toEqual({ kind: "unidentified" });
    }

    for (const access_token of ["", "a", "a.b", "a.b.c.d", "a..c", ".e30.c", "a.e30.", "a.e30=.c", "a.*.c", "a.A.c", "a.AB.c", "a._w.c", "a.ew.c"]) {
      expect(getAuthSessionIdentity({ user: { id: USER }, access_token })).toEqual({ kind: "unidentified" });
    }
  });

  it("round-trips arbitrary metadata without changing the owner", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (metadata) => {
        expect(read({ sub: USER, session_id: OWNER, user_metadata: metadata })).toEqual({
          kind: "identified",
          userId: USER,
          sessionId: OWNER,
        });
      }),
      { seed: 1252026, numRuns: 1000 },
    );
  });

  it("rejects invalid UTF8 and noncanonical base64url bits, and runs without decoder globals", () => {
    const badUtf8 = Buffer.concat([
      Buffer.from(JSON.stringify({ sub: USER, session_id: OWNER }).slice(0, -1) + ',"metadata":"'),
      Buffer.from([255]),
      Buffer.from('"}'),
    ]).toString("base64url");
    expect(getAuthSessionIdentity({ user: { id: USER }, access_token: `header.${badUtf8}.signature` })).toEqual({
      kind: "unidentified",
    });

    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let raw = JSON.stringify({ sub: USER, session_id: OWNER });
    while (Buffer.byteLength(raw) % 3 === 0) raw += " ";
    const b64 = Buffer.from(raw).toString("base64url");
    const noncanonical = b64.slice(0, -1) + alphabet[alphabet.indexOf(b64.at(-1) ?? "") + 1];
    expect(getAuthSessionIdentity({ user: { id: USER }, access_token: `header.${noncanonical}.signature` })).toEqual({
      kind: "unidentified",
    });

    const session = { user: { id: USER }, access_token: token({ sub: USER, session_id: OWNER }) };
    const names = ["Buffer", "atob", "TextDecoder"] as const;
    const descriptors = new Map(names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
    let result;
    try {
      for (const n of names) Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: undefined });
      result = getAuthSessionIdentity(session);
    } finally {
      for (const n of names) {
        const old = descriptors.get(n);
        if (old) Object.defineProperty(globalThis, n, old);
        else Reflect.deleteProperty(globalThis, n);
      }
    }
    expect(result).toEqual({ kind: "identified", userId: USER, sessionId: OWNER });
  });
});

describe("auth return origin, errors, social providers, and OAuth callbacks", () => {
  const USER_ID = "3f2b8c1e-0a4d-4c6b-9e7f-112233445566";
  const REFLECTION_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  const coldAuthStack = { index: 0, routes: [{ name: "auth/login" }] };
  const tabsBelowAuth = { index: 1, routes: [{ name: "(tabs)" }, { name: "auth/login" }] };

  beforeEach(() => {
    jest.clearAllMocks();
    resetAuthReturnForTests();
    consumePendingDeepLink();
  });

  it("rejects untrusted paths and routes with Home fallback, and accepts trusted internal paths", () => {
    for (const path of [
      "https://evil.example/home",
      "http://evil.example",
      "//evil.example/progress",
      "///evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "data:text/html,hi",
      "hafiz://open?surah=1&ayah=1",
      " /progress",
      "/progress\n//evil.example",
      "/%2F%2Fevil.example",
      "/auth/login",
      "/auth/signup",
      "/auth/reset-password",
      "/auth/callback",
      "/auth/forgot-password",
      "/admin",
      "/settings",
      "/settings?category=general",
      "/open?surah=2&ayah=300",
      "/open?surah=115&ayah=1",
      "/open?surah=2&ayah=1.5",
      "/profile/not-a-uuid",
      "/profile/../auth/login",
      "",
    ]) {
      jest.clearAllMocks();
      resetAuthReturnForTests();
      expect(parseAuthReturnPath(path)).toBeNull();
      captureAuthReturn({ route: "progress" });
      expect(captureAuthReturn(parseAuthReturnPath(path) ?? { route: path })).toBeNull();
      completeAuthReturn(coldAuthStack);
      expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/home");
      expect(mockRouter.push).not.toHaveBeenCalled();
    }

    for (const input of [
      { route: "https://evil.example" },
      { route: "auth/login" },
      { route: "reset-password" },
      { route: "callback" },
      { route: "__proto__" },
      { route: "ayah", params: { surah: 2, ayah: 0 } },
      { route: "ayah", params: { surah: "2", ayah: "-1" } },
      { route: "public-profile", params: { userId: "../auth/login" } },
      { route: "comments", params: { reflectionId: "javascript:alert(1)" } },
      { route: "reflection-editor", params: { surah: 2, ayahStart: 10, ayahEnd: 5 } },
    ]) {
      resetAuthReturnForTests();
      expect(captureAuthReturn(input)).toBeNull();
      expect(consumeAuthReturn()).toEqual({ route: "home" });
    }

    for (const [path, target] of [
      ["/", { route: "home" }],
      ["/(tabs)/home", { route: "home" }],
      ["/progress", { route: "progress" }],
      ["/settings?category=account", { route: "settings-account" }],
      ["/reflection-feed", { route: "feed" }],
      ["/profile", { route: "profile" }],
      [`/profile/${USER_ID}`, { route: "public-profile", userId: USER_ID }],
      ["/open?surah=2&ayah=255", { route: "ayah", surah: 2, ayah: 255 }],
    ] as const) {
      expect(parseAuthReturnPath(path)).toEqual(target);
    }
  });

  it("derives initiating stack routes, completes returns once, opens ayah/profile, and manages reopens & expiry", () => {
    const tabs = (name: string, params?: Record<string, unknown>) => ({
      index: 1,
      routes: [{ name: "(tabs)", state: { index: 0, routes: [{ name, params }] } }, { name: "auth/login" }],
    });
    expect(deriveAuthReturnFromStack(tabs("progress"))).toEqual({ route: "progress" });
    expect(deriveAuthReturnFromStack(tabs("settings", { category: "account" }))).toEqual({ route: "settings-account" });
    expect(deriveAuthReturnFromStack(tabs("settings", { category: "general" }))).toBeNull();
    expect(deriveAuthReturnFromStack(tabs("unknown-tab"))).toBeNull();
    expect(
      deriveAuthReturnFromStack({
        index: 2,
        routes: [{ name: "(tabs)" }, { name: "profile/[userId]", params: { userId: USER_ID } }, { name: "auth/signup" }],
      }),
    ).toEqual({ route: "public-profile", userId: USER_ID });
    expect(deriveAuthReturnFromStack(coldAuthStack)).toBeNull();

    captureAuthReturn({ route: "progress" });
    expect(completeAuthReturn(tabsBelowAuth)).toEqual({ route: "progress" });
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)/progress");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    completeAuthReturn(coldAuthStack);
    expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/home");

    captureAuthReturn({ route: "ayah", params: { surah: "2", ayah: "255" } });
    completeAuthReturn(tabsBelowAuth);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)/mushaf");
    expect(consumePendingDeepLink()).toEqual({ surah: 2, ayah: 255 });

    captureAuthReturn({ route: "public-profile", params: { userId: USER_ID } });
    completeAuthReturn(tabsBelowAuth);
    expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/profile/[userId]", params: { userId: USER_ID } });

    const accepted = captureAuthReturn({
      route: "reflection-editor",
      params: { surah: 2, ayahStart: 255, ayahEnd: 256, content: "guest draft", action: "publish", visibility: "public" },
    });
    expect(accepted).toEqual({ route: "reflection-editor", surah: 2, ayahStart: 255, ayahEnd: 256 });
    completeAuthReturn(tabsBelowAuth);
    expect(peekAuthReopen()).toEqual({ kind: "reflection-editor", surah: 2, ayahStart: 255, ayahEnd: 256 });
    expect(consumeAuthReopen("comments")).toBeNull();
    expect(Object.keys(consumeAuthReopen("reflection-editor") ?? {}).sort()).toEqual([
      "ayahEnd",
      "ayahStart",
      "kind",
      "surah",
    ]);
    expect(consumeAuthReopen("reflection-editor")).toBeNull();

    captureAuthReturn({ route: "comments", params: { reflectionId: REFLECTION_ID, surah: 2, ayah: 255 } });
    completeAuthReturn(tabsBelowAuth);
    expect(peekAuthReopen()).toEqual({ kind: "comments", reflectionId: REFLECTION_ID, surface: "mushaf" });
    consumeAuthReopen("comments");
    captureAuthReturn({ route: "comments", params: { reflectionId: REFLECTION_ID } });
    completeAuthReturn(tabsBelowAuth);
    expect(peekAuthReopen()).toEqual({ kind: "comments", reflectionId: REFLECTION_ID, surface: "feed" });
    consumeAuthReopen("comments");

    captureAuthReturn({ route: "reflection-editor", params: { surah: 2, ayahStart: 255, ayahEnd: 255 } });
    abandonPendingAuthReturn();
    expect(peekAuthReturn()).toBeNull();
    captureAuthReturn({ route: "reflection-editor", params: { surah: 2, ayahStart: 255, ayahEnd: 255 } });
    completeAuthReturn(tabsBelowAuth);
    abandonPendingAuthReturn();
    expect(peekAuthReopen()).toEqual({ kind: "reflection-editor", surah: 2, ayahStart: 255, ayahEnd: 255 });
    consumeAuthReopen("reflection-editor");

    captureAuthReturn({ route: "comments", params: { reflectionId: REFLECTION_ID } });
    leaveAuthWithoutSession(coldAuthStack);
    expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/reflection-feed");
    expect(peekAuthReopen()).toBeNull();

    const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
    captureAuthReturn({ route: "progress" });
    now.mockReturnValue(1_000_000 + 16 * 60 * 1000);
    expect(peekAuthReturn()).toBeNull();
    now.mockRestore();
  });

  describe("web provider redirect return", () => {
    const store = new Map<string, string>();
    const sessionStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

    beforeEach(() => {
      store.clear();
      jest.replaceProperty(Platform, "OS", "web");
      Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage } });
    });
    afterEach(() => {
      jest.restoreAllMocks();
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    });

    it("persists only the validated target, rejects tampered storage, and cancels cleanly", () => {
      captureAuthReturn({ route: "ayah", params: { surah: 18, ayah: 10, draft: "private text" } });
      persistAuthReturnForRedirect();
      const saved = [...store.values()].join("");
      expect(saved).not.toContain("private text");
      expect(saved).not.toContain("@");
      resetAuthReturnForTests();
      expect(isAwaitingRedirectReturn()).toBe(true);
      expect(store.size).toBe(0);
      completeRedirectReturn();
      expect(mockRouter.navigate).toHaveBeenCalledWith("/(tabs)/mushaf");
      expect(consumePendingDeepLink()).toEqual({ surah: 18, ayah: 10 });
      expect(isAwaitingRedirectReturn()).toBe(false);

      store.set(
        "hafiz_auth_return_v1",
        JSON.stringify({ target: { route: "public-profile", userId: "//evil.example" }, capturedAt: Date.now() }),
      );
      resetAuthReturnForTests();
      expect(isAwaitingRedirectReturn()).toBe(false);
      expect(consumeAuthReturn()).toEqual({ route: "home" });

      captureAuthReturn({ route: "progress" });
      const cancel = persistAuthReturnForRedirect();
      expect(store.size).toBe(1);
      cancel();
      expect(store.size).toBe(0);
    });
  });

  it("classifies auth errors and reads retry-after headers and messages", () => {
    expect(classifyAuthError({ code: "invalid_credentials", message: "Invalid login credentials" }).kind).toBe(
      "invalid-credentials",
    );
    expect(classifyAuthError({ code: "email_not_confirmed", message: "Email not confirmed" }).kind).toBe(
      "email-not-confirmed",
    );
    expect(classifyAuthError({ name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" }).kind).toBe(
      "offline",
    );
    expect(classifyAuthError(new Error("database exploded at row 12")).kind).toBe("unknown");
    expect(classifyAuthError({ status: 429, headers: new Headers({ "Retry-After": "42" }) })).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 42,
    });
    expect(
      classifyAuthError({
        code: "over_email_send_rate_limit",
        message: "For security purposes, you can only request this after 37 seconds.",
      }),
    ).toEqual({ kind: "rate-limited", retryAfterSeconds: 37 });
    expect(classifyAuthError({ code: "over_request_rate_limit" })).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: null,
    });
    const now = Date.parse("2026-11-15T10:00:00Z");
    expect(readRetryAfterSeconds({ headers: { "retry-after": "Sun, 15 Nov 2026 10:01:00 GMT" } }, now)).toBe(60);
  });

  describe("social sign-in provider list", () => {
    const original = process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS;
    afterEach(() => {
      if (original === undefined) delete process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS;
      else process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS = original;
    });

    it("parses configured social auth providers across blank, mixed-case, duplicate, and unknown values", () => {
      for (const [value, expected] of [
        [undefined, ["google", "apple", "facebook"]],
        ["", []],
        ["none", []],
        [" NONE ", []],
        ["google", ["google"]],
        [" Google , FACEBOOK ", ["google", "facebook"]],
        ["facebook,apple,google", ["google", "apple", "facebook"]],
        ["google,twitter,,google", ["google"]],
        ["twitter", []],
      ] as [string | undefined, string[]][]) {
        expect(parseSocialAuthProviders(value)).toEqual(expected);
      }
    });

    it("reads build env variable and keeps release builds explicitly configured", () => {
      process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS = "google";
      expect(getEnabledSocialProviders()).toEqual(["google"]);
      delete process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS;
      expect(getEnabledSocialProviders()).toEqual(["google", "apple", "facebook"]);
      expect(readSource(".github/workflows/hetzner-deploy.yml")).toContain(
        "EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS: ${{ vars.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS || 'none' }}",
      );
      expect(readSource("scripts/release-android.sh")).toContain('test -n "${EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS+x}" ||');
    });
  });

  describe("OAuth callback deep links and Quran Foundation callback params", () => {
    it("recognizes OAuth callbacks and leaves non-OAuth and non-QF-app paths unchanged", () => {
      for (const path of [
        "hafiz://auth/callback",
        "hafiz://auth/callback#access_token=a&refresh_token=b",
        "hafiz:///auth/callback?code=x",
        "exp://192.168.1.2:8081/--/auth/callback#access_token=a",
        "/auth/callback",
      ]) {
        expect(isOAuthCallbackPath(path)).toBe(true);
      }
      for (const path of ["hafiz://open?surah=2&ayah=255", "/auth/login", "hafiz://auth/callbacks", "/profile/auth/callback"]) {
        expect(isOAuthCallbackPath(path)).toBe(false);
        expect(redirectOAuthCallbackPath(path, false)).toBe(path);
      }
      for (const path of [
        "https://hafizquran.app/auth/qf-callback?code=c1&state=s1",
        "/auth/qf-callback?code=c1",
        "https://hafizquran.app/auth/qf-app-callbacks",
        "https://example.invalid/auth/qf-app-callback?code=c1",
        "https://hafizquran.app/profile/auth/qf-app-callback",
      ]) {
        expect(isQfCallbackPath(path)).toBe(false);
        expect(redirectOAuthCallbackPath(path, false)).toBe(path);
      }
    });

    it("handles warm/cold callback redirects and decodes QF callback params", () => {
      expect(redirectOAuthCallbackPath("hafiz://auth/callback#access_token=a", false)).toBeNull();
      expect(redirectOAuthCallbackPath("hafiz://auth/callback#access_token=a", true)).toBe("/(tabs)/home");

      const link = "https://hafizquran.app/auth/qf-app-callback?code=c1&state=s1";
      expect(isQfCallbackPath(link)).toBe(true);
      expect(isQfCallbackPath("/auth/qf-app-callback?code=c1")).toBe(true);
      expect(redirectOAuthCallbackPath(link, false)).toBeNull();
      expect(redirectOAuthCallbackPath(link, true)).toBe(link);

      expect(
        readQfCallbackParams(
          "https://hafizquran.app/auth/qf-callback?code=a%2Bb&state=s%3D%3D&extra=x&code=second#fragment=y",
        ),
      ).toEqual({ code: "a+b", state: "s==" });
      expect(
        readQfCallbackParams("https://hafizquran.app/auth/qf-callback?error=access_denied&error_description=No+thanks"),
      ).toEqual({ error: "access_denied", error_description: "No thanks" });
      expect(readQfCallbackParams("https://hafizquran.app/auth/qf-callback")).toEqual({});
    });
  });
});
