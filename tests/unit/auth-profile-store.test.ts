import type { AuthChangeEvent, Session, User } from "@supabase/supabase-js";
import { authCommands } from "@/lib/auth/commands";
import { useAuthStore } from "@/lib/auth/store";
import type { Profile } from "@/lib/auth/types";
import { emitSyncCompleted, emitSyncQueued } from "@/lib/sync/events";
import { deferred, flushMicrotasks } from "../jest/async";
import { makeProfile, makeSession } from "../jest/auth";

type ProfileResponse = { data: Profile | null; error: Error | null };
type ProfileChain = {
  select: () => ProfileChain;
  eq: (...args: unknown[]) => ProfileChain;
  insert: (value: unknown) => ProfileChain;
  update: (value: unknown) => ProfileChain;
  single: () => Promise<ProfileResponse>;
  maybeSingle: () => Promise<ProfileResponse>;
};
type Action = "fetchProfile" | "ensureProfile";
type Transition = "switch" | "signout" | "same-id-login" | "away-and-back";
type Route = "restore" | "notification" | "password" | "oauth" | "link" | "signup";

const mockReads: Promise<ProfileResponse>[] = [];
const mockInserts: Promise<ProfileResponse>[] = [];
const mockUpdates: Promise<ProfileResponse>[] = [];
const mockInsert = jest.fn();
const mockUpdate = jest.fn();
const mockEq = jest.fn();
const mockProfileReadSpy = jest.fn();
let mockDefaultRead: (() => Promise<ProfileResponse>) | null = null;
let mockListener: ((event: AuthChangeEvent, session: Session | null) => void) | undefined;
let mockAuthSession: Session | null = null;
let mockAuthError: Error | null = null;
const mockGetSession = jest.fn(async (): Promise<{ data: { session: Session | null }; error: Error | null }> => ({
  data: { session: mockAuthSession },
  error: mockAuthError,
}));
const mockSignIn = jest.fn(async () => ({
  data: { session: mockAuthSession, user: mockAuthSession?.user ?? simpleUser("a") },
  error: mockAuthError,
}));
const mockOAuth = jest.fn(async () => {
  if (mockAuthError) throw mockAuthError;
  return { session: mockAuthSession };
});
const mockSignOut = jest.fn(async () => ({ error: null }));
const mockFrom = jest.fn((table: string) => {
  if (table !== "profiles") throw new Error(`Unexpected table ${table}`);
  let inserted = false,
    updating = false;
  const terminal = () => {
    const queue = updating ? mockUpdates : inserted ? mockInserts : mockReads;
    if (!updating && !inserted) mockProfileReadSpy();
    if (queue.length > 0) return queue.shift()!;
    if (!updating && !inserted && mockDefaultRead) return mockDefaultRead();
    throw new Error("Unexpected profile request");
  };
  const chain: ProfileChain = {
    select: jest.fn(() => chain),
    eq: jest.fn((...args: unknown[]) => (mockEq(...args), chain)),
    insert: jest.fn((value: unknown) => ((inserted = true), mockInsert(value), chain)),
    update: (value) => ((updating = true), mockUpdate(value), chain),
    single: terminal,
    maybeSingle: terminal,
  };
  return chain;
});

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  signInOwnedPassword: () => mockSignIn(),
  signUpOwnedPassword: () => mockSignIn(),
  supabase: {
    from: (table: string) => mockFrom(table),
    auth: {
      getSession: () => mockGetSession(),
      signInWithPassword: () => mockSignIn(),
      signUp: () => mockSignIn(),
      signOut: () => mockSignOut(),
      onAuthStateChange: (listener: (event: AuthChangeEvent, session: Session | null) => void) => {
        mockListener = listener;
        return { data: { subscription: { unsubscribe: jest.fn() } } };
      },
    },
  },
}));
jest.mock("@/lib/auth/oauth", () => ({
  startAppOAuth: () => {
    const owner = { isCurrent: () => true, cancel: () => undefined };
    return { isCurrent: owner.isCurrent, result: mockOAuth().then((value) => ({ status: "completed", value, owner })) };
  },
}));
jest.mock("@/lib/auth/config", () => ({ isEmailAuthFlowsEnabled: () => true }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => false, isQfLoginEnabled: () => true }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));

const simpleUser = (id: string): User => ({
  id,
  aud: "authenticated",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-01-01",
  email: `${id}@example.invalid`,
});
const simpleSession = (id: string): Session => ({
  access_token: `synthetic-${id}`,
  refresh_token: `synthetic-refresh-${id}`,
  token_type: "bearer",
  expires_in: 3600,
  user: simpleUser(id),
});
const profile = (id: string, name = id): Profile => makeProfile(id, { username: name, display_name: name }) as Profile;
const fallbackProfile = (id: string): Profile => makeProfile(id, { username: "", is_fallback: true }) as Profile;
const uid = (id: string) => (id === "a" ? makeSession(1).user.id : makeSession(2).user.id);
let jwtRevision = 0;
const jwtSession = (id: string): Session => {
  const s = makeSession(id === "a" ? 1 : 2, ++jwtRevision);
  s.user.email = `${id}@example.invalid`;
  return s;
};
const activate = (value: Session | null, current: Profile | null) =>
  useAuthStore.setState({ user: value?.user ?? null, session: value, profile: current });
const finish = (pending: ReturnType<typeof deferred<ProfileResponse>>, outcome: string, id = "a") => {
  if (outcome === "rejection") pending.reject(new Error("old rejection"));
  else
    pending.resolve({
      data: outcome === "success" ? profile(id, "old-a") : null,
      error: outcome === "error" ? new Error("old error") : null,
    });
};

const transitions: Transition[] = ["switch", "signout", "same-id-login", "away-and-back"];
const actions: Action[] = ["fetchProfile", "ensureProfile"];

function resetAuthFixture() {
  activate(null, null);
  mockReads.length = 0;
  mockInserts.length = 0;
  mockUpdates.length = 0;
  mockDefaultRead = null;
  mockListener = undefined;
  mockAuthSession = null;
  mockAuthError = null;
  jest.clearAllMocks();
  useAuthStore.setState({ isLoading: false, isInitialized: false, error: null });
}

beforeEach(() => {
  resetAuthFixture();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  activate(null, null);
  jest.restoreAllMocks();
});

describe("profile read & ensure ownership", () => {
  async function moveOwner(kind: Transition, original: Session): Promise<Profile | null> {
    if (kind === "signout") {
      await useAuthStore.getState().signOut();
      return null;
    }
    if (kind === "switch") {
      const current = profile("b", "current-b");
      activate(simpleSession("b"), current);
      return current;
    }
    activate(kind === "same-id-login" ? null : simpleSession("b"), null);
    const current = profile("a", "new-login-a");
    activate(original, current);
    return current;
  }

  it("does not request fetchProfile or ensureProfile without a user", async () => {
    for (const action of actions) {
      resetAuthFixture();
      await useAuthStore.getState()[action]();
      expect(mockFrom).not.toHaveBeenCalled();
    }
  });

  it("ignores late fetchProfile/ensureProfile outcomes across all owner transitions", async () => {
    for (const action of actions) {
      for (const kind of transitions) {
        for (const outcome of ["success", "error", "rejection"]) {
          resetAuthFixture();
          const original = simpleSession("a"),
            pending = deferred<ProfileResponse>();
          activate(original, profile("a"));
          mockReads.push(pending.promise);
          const work = useAuthStore.getState()[action]();
          const expected = await moveOwner(kind, original);
          finish(pending, outcome);
          expect(await work).toBe(action === "ensureProfile" ? null : undefined);
          expect(useAuthStore.getState().profile).toBe(expected);
          expect(console.warn).not.toHaveBeenCalled();
          expect(mockInsert).not.toHaveBeenCalled();
        }
      }
    }
  });

  it("does not insert after stale missing lookup and ignores already-issued insert outcomes across transitions", async () => {
    for (const kind of transitions) {
      resetAuthFixture();
      const original = simpleSession("a"),
        pending = deferred<ProfileResponse>();
      activate(original, profile("a"));
      mockReads.push(pending.promise);
      const work = useAuthStore.getState().ensureProfile();
      const expected = await moveOwner(kind, original);
      pending.resolve({ data: null, error: null });
      expect(await work).toBeNull();
      expect(mockInsert).not.toHaveBeenCalled();
      expect(useAuthStore.getState().profile).toBe(expected);
    }

    for (const kind of transitions) {
      for (const outcome of ["success", "error", "rejection"]) {
        resetAuthFixture();
        const original = simpleSession("a"),
          pending = deferred<ProfileResponse>();
        activate(original, profile("a"));
        mockReads.push(Promise.resolve({ data: null, error: null }));
        mockInserts.push(pending.promise);
        const work = useAuthStore.getState().ensureProfile();
        await Promise.resolve();
        expect(mockInsert).toHaveBeenCalledTimes(1);
        const expected = await moveOwner(kind, original);
        finish(pending, outcome);
        expect(await work).toBeNull();
        expect(useAuthStore.getState().profile).toBe(expected);
        expect(console.warn).not.toHaveBeenCalled();
      }
    }
  });

  it("publishes current-owner reads, rejects wrong-owner reads, and retains fallback behavior on read/insert outcomes", async () => {
    for (const action of actions) {
      resetAuthFixture();
      activate(simpleSession("a"), null);
      const current = profile("a", "loaded-a");
      mockReads.push(Promise.resolve({ data: current, error: null }));
      expect(await useAuthStore.getState()[action]()).toBe(action === "ensureProfile" ? current : undefined);
      expect(useAuthStore.getState().profile).toBe(current);
      expect(mockEq).toHaveBeenCalledWith("id", "a");
      expect(mockInsert).not.toHaveBeenCalled();

      activate(simpleSession("a"), null);
      const wrong = profile("b", "wrong-b"),
        observed: Array<Profile | null> = [];
      const unsubscribe = useAuthStore.subscribe((s) => observed.push(s.profile));
      mockReads.push(Promise.resolve({ data: wrong, error: null }));
      const res = await useAuthStore.getState()[action]();
      unsubscribe();
      expect(res).toBe(action === "ensureProfile" ? useAuthStore.getState().profile : undefined);
      expect(useAuthStore.getState().profile?.id).toBe("a");
      expect(observed).not.toContain(wrong);
      expect(mockInsert).not.toHaveBeenCalled();

      for (const outcome of ["error", "rejection"]) {
        resetAuthFixture();
        activate(simpleSession("a"), null);
        const pending = deferred<ProfileResponse>();
        mockReads.push(pending.promise);
        const work = useAuthStore.getState()[action]();
        finish(pending, outcome);
        const result = await work;
        expect(useAuthStore.getState().profile).toEqual(fallbackProfile("a"));
        expect(result).toBe(action === "ensureProfile" ? useAuthStore.getState().profile : undefined);
        expect(console.warn).toHaveBeenCalledTimes(1);
      }
    }

    for (const outcome of ["success", "empty", "error", "rejection"]) {
      resetAuthFixture();
      activate(simpleSession("a"), null);
      mockReads.push(Promise.resolve({ data: null, error: null }));
      const pending = deferred<ProfileResponse>();
      mockInserts.push(pending.promise);
      const work = useAuthStore.getState().ensureProfile();
      await Promise.resolve();
      finish(pending, outcome);
      const result = await work;
      expect(result).toEqual(outcome === "success" ? profile("a", "old-a") : fallbackProfile("a"));
      expect(useAuthStore.getState().profile).toBe(result);
      expect(mockInsert).toHaveBeenCalledWith({ id: "a", username: "user_a", display_name: null });
    }
  });

  it("handles empty fetch, wrong-owner insert, and out-of-order auth notifications", async () => {
    activate(simpleSession("a"), profile("a"));
    mockReads.push(Promise.resolve({ data: null, error: null }));
    await useAuthStore.getState().fetchProfile();
    expect(useAuthStore.getState().profile).toBeNull();

    activate(simpleSession("a"), null);
    const wrong = profile("b", "wrong-b"),
      observed: Array<Profile | null> = [];
    const unsub = useAuthStore.subscribe((s) => observed.push(s.profile));
    mockReads.push(Promise.resolve({ data: null, error: null }));
    mockInserts.push(Promise.resolve({ data: wrong, error: null }));
    const res = await useAuthStore.getState().ensureProfile();
    unsub();
    expect(res).toBe(useAuthStore.getState().profile);
    expect(useAuthStore.getState().profile?.id).toBe("a");
    expect(observed).not.toContain(wrong);
    expect(mockInsert).toHaveBeenCalledTimes(1);

    await useAuthStore.getState().initialize();
    const a = deferred<ProfileResponse>(),
      b = deferred<ProfileResponse>();
    mockReads.push(a.promise, b.promise);
    mockListener!("SIGNED_IN", simpleSession("a"));
    mockListener!("SIGNED_IN", simpleSession("b"));
    const curB = profile("b", "current-b");
    b.resolve({ data: curB, error: null });
    await Promise.resolve();
    a.resolve({ data: profile("a", "old-a"), error: null });
    await Promise.resolve();
    expect(useAuthStore.getState().user?.id).toBe("b");
    expect(useAuthStore.getState().profile).toBe(curB);

    useAuthStore.setState({ isInitialized: false });
    const a2 = deferred<ProfileResponse>();
    mockReads.push(a2.promise);
    mockAuthSession = simpleSession("a");
    await useAuthStore.getState().initialize();
    mockListener!("SIGNED_OUT", null);
    a2.resolve({ data: profile("a", "old-a"), error: null });
    await Promise.resolve();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().profile).toBeNull();
  });

  it.each(actions)("handles same-ID metadata updates and replacement sessions during %s", async (action) => {
    const orig1 = simpleSession("a"),
      p1 = deferred<ProfileResponse>(),
      interim = profile("a", "interim");
    activate(orig1, null);
    mockReads.push(p1.promise);
    const w1 = useAuthStore.getState()[action]();
    useAuthStore.setState({ user: { ...orig1.user, user_metadata: { display_name: "new" } }, profile: interim });
    p1.resolve({ data: profile("a", "loaded"), error: null });
    expect(await w1).toBe(action === "ensureProfile" ? interim : undefined);
    expect(useAuthStore.getState().profile).toBe(interim);

    const orig2 = simpleSession("a"),
      p2 = deferred<ProfileResponse>(),
      loaded = profile("a", "loaded");
    activate(orig2, null);
    mockReads.push(p2.promise);
    const w2 = useAuthStore.getState()[action]();
    useAuthStore.setState({ user: { ...orig2.user, user_metadata: { display_name: "new" } } });
    p2.resolve({ data: loaded, error: null });
    expect(await w2).toBe(action === "ensureProfile" ? loaded : undefined);
    expect(useAuthStore.getState().profile).toBe(loaded);

    const p3 = deferred<ProfileResponse>(),
      refreshed = profile("a", "refreshed");
    activate(simpleSession("a"), null);
    mockReads.push(p3.promise);
    const w3 = useAuthStore.getState()[action]();
    activate(simpleSession("a"), refreshed);
    p3.resolve({ data: profile("a", "old"), error: null });
    expect(await w3).toBe(action === "ensureProfile" ? null : undefined);
    expect(useAuthStore.getState().profile).toBe(refreshed);
  });

  it("retains newer same-owner profile through read and already-issued insert outcomes", async () => {
    for (const action of actions) {
      for (const outcome of ["success", "empty", "error", "rejection"]) {
        resetAuthFixture();
        activate(simpleSession("a"), profile("a"));
        const pending = deferred<ProfileResponse>();
        mockReads.push(pending.promise);
        if (action === "ensureProfile" && outcome === "empty")
          mockInserts.push(Promise.resolve({ data: profile("a", "inserted"), error: null }));
        const work = useAuthStore.getState()[action]();
        const newer = { ...profile("a", "newer"), country: "JO", bio: null };
        useAuthStore.setState({ profile: newer });
        finish(pending, outcome);
        const result = await work;
        expect(useAuthStore.getState().profile).toBe(newer);
        expect(result).toBe(action === "ensureProfile" ? newer : undefined);
        expect(console.warn).toHaveBeenCalledTimes(outcome === "error" || outcome === "rejection" ? 1 : 0);
        expect(mockInsert).toHaveBeenCalledTimes(action === "ensureProfile" && outcome === "empty" ? 1 : 0);
      }
    }

    for (const outcome of ["success", "empty", "error", "rejection"]) {
      resetAuthFixture();
      activate(simpleSession("a"), null);
      mockReads.push(Promise.resolve({ data: null, error: null }));
      const pending = deferred<ProfileResponse>();
      mockInserts.push(pending.promise);
      const work = useAuthStore.getState().ensureProfile();
      await Promise.resolve();
      expect(mockInsert).toHaveBeenCalledTimes(1);
      const newer = { ...profile("a", "newer"), country: "JO" };
      useAuthStore.setState({ profile: newer });
      finish(pending, outcome);
      expect(await work).toBe(newer);
      expect(useAuthStore.getState().profile).toBe(newer);
    }
  });

  it.each([
    ["completed", () => emitSyncCompleted({ pushed: 1, pulled: 0 })],
    ["queued", () => emitSyncQueued()],
  ] as const)("replaces fallback profile on %s sync once and skips real profiles", async (_name, sync) => {
    activate(simpleSession("a"), fallbackProfile("a"));
    const real = profile("a", "real-a");
    mockReads.push(Promise.resolve({ data: real, error: null }));
    sync();
    sync();
    await flushMicrotasks(10);
    expect(useAuthStore.getState().profile).toEqual(real);
    expect(mockFrom).toHaveBeenCalledTimes(1);

    mockFrom.mockClear();
    emitSyncCompleted({ pushed: 1, pulled: 0 });
    await Promise.resolve();
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

describe("atomic profile ownership across auth transitions", () => {
  const routes: Route[] = ["restore", "notification", "password", "oauth", "link", "signup"];
  const cases = ["switch", "same-user", "mismatched-profile", "no-profile", "anonymous-stale"] as const;
  let pendingProfile: ReturnType<typeof deferred<ProfileResponse>>;

  beforeEach(() => {
    pendingProfile = deferred<ProfileResponse>();
    mockDefaultRead = () => pendingProfile.promise;
  });
  afterEach(async () => {
    pendingProfile.resolve({ data: profile("cleanup"), error: null });
    await flushMicrotasks(2);
  });

  async function trigger(route: Route) {
    const store = useAuthStore.getState();
    if (route === "restore") return store.initialize();
    if (route === "notification") return void mockListener!("SIGNED_IN", mockAuthSession);
    if (route === "password")
      return store
        .signIn("qa@example.invalid", "synthetic-password")
        .result.then((r) => (r.status === "completed" ? r.value : undefined));
    if (route === "oauth") return store.signInWithQuranFoundation();
    if (route === "link") return store.linkQuranFoundation();
    return store
      .signUp("qa@example.invalid", "synthetic-password", "qa", "QA")
      .result.then((r) => (r.status === "completed" ? r.value : undefined));
  }

  it.each(routes)("publishes atomic profile ownership through %s across all transition cases", async (route) => {
    for (const kind of cases) {
      resetAuthFixture();
      pendingProfile = deferred<ProfileResponse>();
      mockDefaultRead = () => pendingProfile.promise;
      if (route === "notification") await useAuthStore.getState().initialize();
      const previous = kind === "no-profile" ? null : Object.freeze(profile(kind === "mismatched-profile" ? "z" : "a"));
      activate(kind === "anonymous-stale" ? null : simpleSession("a"), previous);
      mockAuthSession = simpleSession(kind === "switch" ? "b" : "a");
      const snapshots: { user: string | null; profile: string | null }[] = [];
      const unsub = useAuthStore.subscribe((s) => snapshots.push({ user: s.user?.id ?? null, profile: s.profile?.id ?? null }));
      try {
        const work = trigger(route);
        await flushMicrotasks(2);
        expect(mockProfileReadSpy).toHaveBeenCalledTimes(1);
        expect(useAuthStore.getState().user?.id).toBe(mockAuthSession.user.id);
        expect(useAuthStore.getState().session).toBe(mockAuthSession);
        expect(useAuthStore.getState().profile).toBe(kind === "same-user" ? previous : null);
        if (kind === "switch" || kind === "anonymous-stale") {
          const newOwner = snapshots.filter((s) => s.user === mockAuthSession?.user.id);
          expect(newOwner.length).toBeGreaterThan(0);
          expect(newOwner.every((s) => s.profile === null)).toBe(true);
        }
        const loaded = profile(mockAuthSession.user.id);
        pendingProfile.resolve({ data: loaded, error: null });
        await work;
        await flushMicrotasks(2);
        expect(useAuthStore.getState().profile).toBe(loaded);
      } finally {
        unsub();
      }
    }
  });

  it("handles atomic signed-out notification, queued signout ordering, and immediate local signout", async () => {
    await useAuthStore.getState().initialize();
    activate(simpleSession("a"), profile("a"));
    const snapshots: { user: string | null; profile: string | null }[] = [];
    const unsub = useAuthStore.subscribe((s) => snapshots.push({ user: s.user?.id ?? null, profile: s.profile?.id ?? null }));
    mockListener!("SIGNED_OUT", null);
    unsub();
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.every((s) => s.user === null && s.profile === null)).toBe(true);
    expect(mockProfileReadSpy).not.toHaveBeenCalled();

    activate(simpleSession("a"), profile("a"));
    await useAuthStore.getState().signOut();
    expect(useAuthStore.getState()).toMatchObject({ user: null, session: null, profile: null, isLoading: false });

    mockSignOut.mockClear();
    activate(simpleSession("a"), profile("a"));
    const gate = deferred<void>();
    const earlier = authCommands.transition(() => gate.promise);
    const ended = useAuthStore.getState().signOut();
    await flushMicrotasks(2);
    expect(useAuthStore.getState().user?.id).toBe("a");
    expect(mockSignOut).not.toHaveBeenCalled();
    gate.resolve();
    await earlier;
    await flushMicrotasks(2);
    expect(useAuthStore.getState().user).toBeNull();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    await ended;

    mockSignOut.mockClear();
    activate(simpleSession("a"), profile("a"));
    const signOutGate = deferred<{ error: null }>();
    mockSignOut.mockImplementationOnce(() => signOutGate.promise);
    const ended2 = useAuthStore.getState().signOut();
    await flushMicrotasks(2);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState()).toMatchObject({ user: null, session: null, profile: null, isLoading: false });
    mockListener!("TOKEN_REFRESHED", simpleSession("a"));
    expect(useAuthStore.getState().user).toBeNull();
    mockListener!("SIGNED_OUT", null);
    signOutGate.resolve({ error: null });
    await ended2;
    expect(useAuthStore.getState()).toMatchObject({ user: null, session: null, sessionEnded: false });
    mockListener!("SIGNED_IN", simpleSession("b"));
    expect(useAuthStore.getState().user?.id).toBe("b");
  });

  it("preserves current profile on failed/sessionless auth routes and no-session signup", async () => {
    const current = profile("a");
    for (const route of ["password", "restore"] as const) {
      activate(simpleSession("a"), current);
      mockAuthError = new Error("remote failure");
      if (route === "restore") await trigger(route);
      else await expect(trigger(route)).rejects.toBe(mockAuthError);
      expect(useAuthStore.getState().profile).toBe(current);
      expect(useAuthStore.getState().user?.id).toBe("a");
      expect(mockProfileReadSpy).not.toHaveBeenCalled();
    }
    mockAuthError = null;
    for (const route of ["oauth", "link", "restore"] as const) {
      activate(simpleSession("a"), current);
      await trigger(route);
      expect(useAuthStore.getState().profile).toBe(current);
      expect(useAuthStore.getState().user?.id).toBe("a");
      expect(mockProfileReadSpy).not.toHaveBeenCalled();
    }
    for (const registered of [false, true]) {
      activate(simpleSession("a"), current);
      const existing = simpleUser("a");
      existing.identities = registered ? [] : undefined;
      mockSignIn.mockResolvedValueOnce({ data: { session: null, user: existing }, error: null });
      await expect(trigger("signup")).resolves.toEqual({
        status: registered ? "alreadyRegistered" : "needsEmailConfirmation",
      });
      expect(useAuthStore.getState().profile).toBe(current);
      expect(mockProfileReadSpy).not.toHaveBeenCalled();
    }
  });
});

describe("profile update ownership", () => {
  const flush = () => flushMicrotasks(12);
  function moveOwner(kind: Transition, original: Session): Profile | null {
    if (kind === "signout") {
      activate(null, null);
      return null;
    }
    if (kind === "switch") {
      const current = profile(uid("b"), "current-b");
      activate(jwtSession("b"), current);
      return current;
    }
    activate(kind === "same-id-login" ? null : jwtSession("b"), null);
    const current = profile(uid("a"), "new-login-a");
    activate(original, current);
    return current;
  }

  it("ignores issued profile update outcomes and skips dispatch after stale ensure across transitions", async () => {
    for (const kind of transitions) {
      for (const outcome of ["success", "error", "rejection"]) {
        resetAuthFixture();
        const original = jwtSession("a"),
          pending = deferred<ProfileResponse>();
        activate(original, profile(uid("a")));
        mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
        mockUpdates.push(pending.promise);
        const work = useAuthStore.getState().updateProfile({ displayName: "changed-a" });
        await flush();
        expect(mockUpdate).toHaveBeenCalledTimes(1);
        const expected = moveOwner(kind, original);
        useAuthStore.setState({ isLoading: true, error: "current-owner-status" });
        finish(pending, outcome, uid("a"));
        expect(await work).toEqual({ status: "superseded" });
        expect(useAuthStore.getState()).toMatchObject({ profile: expected, isLoading: true, error: "current-owner-status" });
      }
    }

    for (const kind of transitions) {
      resetAuthFixture();
      const original = jwtSession("a"),
        pending = deferred<ProfileResponse>();
      activate(original, profile(uid("a")));
      mockReads.push(pending.promise);
      const work = useAuthStore.getState().updateProfile({ displayName: "changed-a" });
      await flush();
      expect(mockFrom).toHaveBeenCalledTimes(1);
      moveOwner(kind, original);
      finish(pending, "success", uid("a"));
      expect(await work).toEqual({ status: "superseded" });
      expect(mockUpdate).not.toHaveBeenCalled();
    }
  });

  it.each(["ensure", "update"] as const)(
    "cancelled current-session %s does not publish or leave auth loading",
    async (phase) => {
      activate(jwtSession("a"), profile(uid("a"), "initial"));
      const pending = deferred<ProfileResponse>();
      if (phase === "ensure") mockReads.push(pending.promise);
      else {
        mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
        mockUpdates.push(pending.promise);
      }
      const owner = authCommands.captureOwner();
      const work = useAuthStore.getState().updateProfile({ displayName: "changed" }, owner);
      await flush();
      const before = useAuthStore.getState().profile;
      owner.cancel();
      useAuthStore.setState({ error: "current-status" });
      finish(pending, "success", uid("a"));
      expect(await work).toEqual({ status: "superseded" });
      expect(useAuthStore.getState()).toMatchObject({ profile: before, isLoading: false, error: "current-status" });
      if (phase === "ensure") expect(mockUpdate).not.toHaveBeenCalled();
    },
  );

  it("handles exact patch semantics, global loading preservation, error identity, and missing/wrong-owner responses", async () => {
    activate(jwtSession("a"), profile(uid("a")));
    const updated = profile(uid("a"), "updated");
    mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
    mockUpdates.push(Promise.resolve({ data: updated, error: null }));
    const res = await useAuthStore
      .getState()
      .updateProfile({ displayName: null, avatarUrl: "synthetic-avatar", bio: undefined, country: null });
    expect(res.status).toBe("completed");
    if (res.status === "completed") {
      expect(res.value).toBe(updated);
      expect(res.owner.isCurrent()).toBe(true);
    }
    expect(mockUpdate).toHaveBeenCalledWith({ display_name: null, avatar_url: "synthetic-avatar", country: null });
    expect(mockEq).toHaveBeenLastCalledWith("id", uid("a"));
    expect(useAuthStore.getState().profile).toBe(updated);

    for (const isLoading of [false, true]) {
      activate(jwtSession("a"), profile(uid("a")));
      useAuthStore.setState({ isLoading });
      mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
      mockUpdates.push(Promise.resolve({ data: profile(uid("a")), error: null }));
      await useAuthStore.getState().updateProfile({ bio: "value" });
      expect(useAuthStore.getState().isLoading).toBe(isLoading);
    }

    useAuthStore.setState({ isLoading: false });
    for (const outcome of ["packet", "rejection"] as const) {
      activate(jwtSession("a"), profile(uid("a")));
      const error = new Error("original-save-error");
      mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
      mockUpdates.push(outcome === "packet" ? Promise.resolve({ data: null, error }) : Promise.reject(error));
      await expect(useAuthStore.getState().updateProfile({ bio: "value" })).rejects.toBe(error);
      expect(useAuthStore.getState()).toMatchObject({ error: error.message, isLoading: false });
    }

    for (const outcome of ["wrong-owner", "missing"] as const) {
      const initial = profile(uid("a"), "initial"),
        pending = deferred<ProfileResponse>();
      activate(jwtSession("a"), initial);
      mockReads.push(Promise.resolve({ data: initial, error: null }));
      mockUpdates.push(pending.promise);
      const work = useAuthStore.getState().updateProfile({ displayName: "changed" });
      await flush();
      const newer = { ...initial, display_name: "newer", country: "JO", bio: "newer bio" };
      const wrong = profile(uid("b"), "wrong-b"),
        observed: Array<Profile | null> = [];
      useAuthStore.setState({ profile: newer });
      const unsub = useAuthStore.subscribe((s) => observed.push(s.profile));
      pending.resolve({ data: outcome === "wrong-owner" ? wrong : null, error: null });
      await expect(work).rejects.toThrow("Profile save returned no matching profile");
      unsub();
      expect(useAuthStore.getState().profile).toBe(newer);
      expect(observed).not.toContain(wrong);
      expect(useAuthStore.getState().error).toBe("Profile save returned no matching profile");
    }
  });

  it.each(["metadata", "token-refresh"] as const)(
    "keeps current profile completion through same-session %s",
    async (kind) => {
      const original = jwtSession("a"),
        pending = deferred<ProfileResponse>();
      activate(original, profile(uid("a")));
      mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
      mockUpdates.push(pending.promise);
      const work = useAuthStore.getState().updateProfile({ bio: "value" });
      await flush();
      const interim = profile(uid("a"), "interim");
      if (kind === "metadata")
        useAuthStore.setState({ user: { ...original.user, user_metadata: { name: "changed" } }, profile: interim });
      else activate({ ...original, access_token: original.access_token.replace(/[^.]+$/, "c2lnMg") }, interim);
      pending.resolve({ data: { ...profile(uid("a")), bio: "value" }, error: null });
      const result = await work;
      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.owner.isCurrent()).toBe(true);
        expect(result.value).toBe(useAuthStore.getState().profile);
        expect(result.value).toMatchObject({ display_name: "interim", bio: "value" });
      }
      expect(mockUpdate).toHaveBeenCalledWith({ bio: "value" });
    },
  );

  it("serializes current saves, merges nullable edits, rejects same-user new session, and fails closed on bad ownership", async () => {
    const a = jwtSession("a"),
      p1 = deferred<ProfileResponse>();
    activate(a, profile(uid("a")));
    mockReads.push(Promise.resolve({ data: profile(uid("a")), error: null }));
    mockUpdates.push(p1.promise);
    const w1 = useAuthStore.getState().updateProfile({ bio: "value" });
    await flush();
    const curNew = profile(uid("a"), "new-session");
    activate(jwtSession("a"), curNew);
    finish(p1, "success", uid("a"));
    expect(await w1).toEqual({ status: "superseded" });
    expect(useAuthStore.getState().profile).toBe(curNew);

    mockUpdate.mockClear();
    activate(jwtSession("a"), profile(uid("a")));
    const p2 = deferred<ProfileResponse>();
    mockReads.push(
      Promise.resolve({ data: profile(uid("a")), error: null }),
      Promise.resolve({ data: profile(uid("a")), error: null }),
    );
    mockUpdates.push(p2.promise, Promise.resolve({ data: profile(uid("a"), "second"), error: null }));
    const first = useAuthStore.getState().updateProfile({ bio: "first" });
    const second = useAuthStore.getState().updateProfile({ bio: "second" });
    await flush();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    finish(p2, "success", uid("a"));
    expect((await first).status).toBe("completed");
    expect((await second).status).toBe("completed");
    expect(mockUpdate.mock.calls).toEqual([[{ bio: "first" }], [{ bio: "second" }]]);
    expect(useAuthStore.getState().profile?.display_name).toBe("second");

    mockFrom.mockClear();
    activate(jwtSession("a"), profile(uid("a")));
    const owner = authCommands.captureOwner();
    activate(jwtSession("b"), profile(uid("b")));
    expect(await useAuthStore.getState().updateProfile({ bio: "old-a" }, owner)).toEqual({ status: "superseded" });
    expect(mockFrom).not.toHaveBeenCalled();

    for (const kind of ["missing", "unidentified", "mismatched"] as const) {
      mockFrom.mockClear();
      const s = jwtSession("a");
      activate(kind === "missing" ? null : kind === "unidentified" ? { ...s, access_token: "invalid" } : s, profile(uid("a")));
      useAuthStore.setState({ user: makeSession(kind === "mismatched" ? 2 : 1).user, error: "existing", isLoading: true });
      expect(await useAuthStore.getState().updateProfile({ bio: "value" })).toEqual({ status: "superseded" });
      expect(mockFrom).not.toHaveBeenCalled();
      expect(useAuthStore.getState()).toMatchObject({ error: "existing", isLoading: true });
    }

    mockFrom.mockClear();
    activate(null, null);
    await expect(useAuthStore.getState().updateProfile({ bio: "value" })).rejects.toThrow("Not signed in");
    expect(mockFrom).not.toHaveBeenCalled();

    mockUpdate.mockClear();
    const initial = { ...profile(uid("a")), display_name: "old", avatar_url: "old-avatar", bio: "retained bio", country: "old country" };
    const p3 = deferred<ProfileResponse>();
    activate(jwtSession("a"), initial);
    mockReads.push(Promise.resolve({ data: initial, error: null }));
    mockUpdates.push(p3.promise);
    const w3 = useAuthStore.getState().updateProfile({ displayName: null, avatarUrl: null, bio: undefined, country: null });
    await flush();
    useAuthStore.setState({ profile: { ...initial, bio: "newer unrequested bio" } });
    p3.resolve({ data: { ...initial, display_name: null, avatar_url: null, country: null }, error: null });
    const merged = await w3;
    expect(merged.status).toBe("completed");
    if (merged.status === "completed") {
      expect(merged.value).toBe(useAuthStore.getState().profile);
      expect(merged.value).toMatchObject({ display_name: null, avatar_url: null, country: null, bio: "newer unrequested bio" });
    }
    expect(mockUpdate).toHaveBeenCalledWith({ display_name: null, avatar_url: null, country: null });
  });
});
