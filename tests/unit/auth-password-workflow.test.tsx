import React, { type ReactNode } from "react";
import { Platform } from "react-native";
import { act, fireEvent, render as renderTree, waitFor } from "@testing-library/react-native";
import type { Session, User } from "@supabase/supabase-js";
import type { Control } from "react-hook-form";
import ResetPasswordScreen from "@/app/auth/reset-password";
import { authCommands } from "@/lib/auth/commands";
import type { AuthOwner } from "@/lib/auth/coordinator";
import { PasswordRecoveryProvider, usePasswordRecovery } from "@/lib/auth/password-recovery";
import { useAuthStore } from "@/lib/auth/store";
import { strings } from "@/lib/i18n/strings";
import { deferred } from "../jest/async";
import { makeSession } from "../jest/auth";

type Response = { data: { user: User }; error: Error | null };
type SessionResponse = { data: { session: Session | null }; error: Error | null };

const mockGetSession = jest.fn(async () => ({
  data: { session: useAuthStore.getState().session ?? session("a") },
  error: null,
}));
const mockSetSession = jest.fn<Promise<SessionResponse>, [{ access_token: string; refresh_token: string }]>();
const mockUpdateUser = jest.fn<Promise<Response>, [{ password: string }]>();
const mockReplace = jest.fn();
const mockSetParams = jest.fn();
const mockRouter = { replace: mockReplace, setParams: mockSetParams, back: jest.fn() };
let mockPathname = "/auth/reset-password";
let mockParams: Record<string, string> = {};
const mockBeforeRemove = new Set<() => void>();
const mockNavigation = {
  getState: () => ({ index: 0, routes: [{ name: "auth/reset-password" }] }),
  canGoBack: () => false,
  goBack: jest.fn(),
  addListener: jest.fn((_name: string, cb: () => void) => (mockBeforeRemove.add(cb), () => void mockBeforeRemove.delete(cb))),
};
let mockLocale: "en" | "ar" = "en";
let mockSignOutPromise: Promise<{ error: Error | null }> | null = null;
let mockSignOutChangesOwner = true;
const mockSignOut = jest.fn(async () => {
  if (mockSignOutChangesOwner) useAuthStore.setState({ user: null, session: null, profile: null });
  return mockSignOutPromise ?? { error: null };
});

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  readOwnedSession: () => mockGetSession(),
  restoreOwnedSession: (_o: unknown, _s: unknown, tokens: { access_token: string; refresh_token: string }) =>
    mockSetSession(tokens),
  updateOwnedPassword: (_o: unknown, _s: unknown, password: string) => mockUpdateUser({ password }),
  signOutOwnedSession: (owner: AuthOwner) => {
    if (mockSignOutChangesOwner) owner.adoptOwnSignOut?.();
    return mockSignOut();
  },
  supabase: {
    auth: {
      getSession: () => mockGetSession(),
      setSession: (tokens: { access_token: string; refresh_token: string }) => mockSetSession(tokens),
      updateUser: (value: { password: string }) => mockUpdateUser(value),
      signOut: () => mockSignOut(),
    },
  },
}));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/auth/config", () => ({ isEmailAuthFlowsEnabled: () => true }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => false, isQfLoginEnabled: () => false }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));
jest.mock("expo-router", () => ({
  Redirect: () => null,
  useRouter: () => mockRouter,
  usePathname: () => mockPathname,
  useGlobalSearchParams: () => mockParams,
  useNavigation: () => mockNavigation,
}));
jest.mock("@/lib/i18n/startup-language", () => ({ getStartupLanguage: () => mockLocale }));
jest.mock("lucide-react-native", () => ({ Eye: () => null, EyeOff: () => null, Lock: () => null }));
jest.mock("@/components/auth/AuthScreenShell", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    AuthScreenShell: ({ children }: { children: ReactNode }) => <View>{children}</View>,
    AuthFormNotice: ({ message }: { message: string | null }) => <Text testID="notice">{message}</Text>,
    AuthUnavailableState: () => null,
    useAuthIconColors: () => ({ muted: "#52525b", accent: "#0d9488", error: "#dc2626", theme: "white" }),
    useRevealOnFocus: () => () => {},
  };
});
jest.mock("@/components/ui/Button", () => {
  const { Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Button: ({ children, onPress, disabled }: { children: ReactNode; onPress: () => void; disabled: boolean }) => (
      <Pressable testID="submit" disabled={disabled} onPress={onPress}>
        {children}
      </Pressable>
    ),
  };
});
jest.mock("@/components/ui/FormTextField", () => {
  const { Controller } = jest.requireActual<typeof import("react-hook-form")>("react-hook-form");
  const { TextInput } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    FormTextField: ({
      control,
      name,
      label,
    }: {
      control: Control<{ password: string; confirmPassword: string }>;
      name: "password" | "confirmPassword";
      label: string;
    }) => (
      <Controller
        control={control}
        name={name}
        render={({ field }) => <TextInput accessibilityLabel={label} value={field.value} onChangeText={field.onChange} />}
      />
    ),
  };
});

let sessionSeq = 0;
const session = (id: "a" | "b"): Session => makeSession(id === "a" ? 1 : 2, ++sessionSeq);
const user = (id: "a" | "b"): User => makeSession(id === "a" ? 1 : 2).user;
const userId = (id: "a" | "b") => user(id).id;
const activate = (value: Session | null) => useAuthStore.setState({ user: value?.user ?? null, session: value, profile: null });
const transitions = ["switch", "signout", "same-id-login", "away-and-back", "same-id-session"] as const;
function changeOwner(kind: (typeof transitions)[number], original: Session) {
  if (kind === "switch") activate(session("b"));
  else if (kind === "signout") activate(null);
  else if (kind === "same-id-session") activate(session("a"));
  else {
    activate(kind === "same-id-login" ? null : session("b"));
    activate(original);
  }
}
const render = (element: React.ReactElement) => renderTree(<PasswordRecoveryProvider>{element}</PasswordRecoveryProvider>);
const submitDisabled = (screen: ReturnType<typeof render>) => screen.getByTestId("submit").props.accessibilityState.disabled;
async function submit() {
  const screen = render(<ResetPasswordScreen />);
  fireEvent.changeText(screen.getByLabelText(strings.en.authNewPassword), "synthetic-password");
  fireEvent.changeText(screen.getByLabelText(strings.en.authConfirmPassword), "synthetic-password");
  await waitFor(() => expect(submitDisabled(screen)).toBe(false));
  fireEvent.press(screen.getByTestId("submit"));
  await waitFor(() => expect(mockUpdateUser).toHaveBeenCalledTimes(1));
  return screen;
}
function webHash(hash: string) {
  mockParams = { "#": hash.slice(1) };
  jest.replaceProperty(Platform, "OS", "web");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      location: { hash, pathname: "/auth/reset-password", search: "?source=synthetic" },
      history: {
        state: { synthetic: "state" },
        replaceState: jest.fn(() => void (window.location.hash = "")),
      },
    },
  });
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
beforeEach(() => {
  mockPathname = "/auth/reset-password";
  mockBeforeRemove.clear();
  mockParams = {};
  mockSetParams.mockClear();
  mockLocale = "en";
  activate(null);
  useAuthStore.setState({ isLoading: false, isInitialized: true, error: null });
  mockGetSession.mockClear();
  mockUpdateUser.mockReset();
  mockSetSession.mockReset();
  mockSignOut.mockClear();
  mockReplace.mockClear();
  mockSignOutPromise = null;
  mockSignOutChangesOwner = true;
  jest.replaceProperty(Platform, "OS", "android");
});
afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  activate(null);
  jest.restoreAllMocks();
});

describe("low-level password update ownership", () => {
  it.each(transitions.flatMap((kind) => (["success", "error", "rejection"] as const).map((outcome) => ({ kind, outcome }))))(
    "ignores obsolete password $outcome after $kind",
    async ({ kind, outcome }) => {
      const original = session("a"),
        pending = deferred<Response>();
      activate(original);
      mockUpdateUser.mockReturnValue(pending.promise);
      const work = useAuthStore.getState().updatePassword("synthetic-password");
      await waitFor(() => expect(mockUpdateUser).toHaveBeenCalledTimes(1));
      changeOwner(kind, original);
      const expectedUser = useAuthStore.getState().user;
      useAuthStore.setState({ isLoading: true, error: "current-owner-status" });
      if (outcome === "rejection") pending.reject(new Error("old-rejection"));
      else pending.resolve({ data: { user: user("a") }, error: outcome === "error" ? new Error("old-error") : null });
      expect(await work).toEqual({ status: "superseded" });
      expect(useAuthStore.getState()).toMatchObject({ user: expectedUser, isLoading: true, error: "current-owner-status" });
    },
  );

  it("handles current success, anonymous wait, active errors, and bootstrap command queue semantics", async () => {
    expect(await useAuthStore.getState().updatePassword("synthetic-password")).toEqual({ status: "superseded" });
    expect(mockUpdateUser).not.toHaveBeenCalled();

    activate(session("a"));
    mockUpdateUser.mockResolvedValue({ data: { user: user("a") }, error: null });
    const res = await useAuthStore.getState().updatePassword("synthetic-password");
    expect(res.status).toBe("completed");
    if (res.status === "completed") {
      expect(res.owner.isCurrent()).toBe(true);
      activate(session("b"));
      expect(res.owner.isCurrent()).toBe(false);
    }
    expect(mockUpdateUser).toHaveBeenCalledWith({ password: "synthetic-password" });

    for (const outcome of ["error", "rejection"] as const) {
      activate(session("a"));
      const pending = deferred<Response>(),
        err = new Error("active-error");
      mockUpdateUser.mockReturnValue(pending.promise);
      const work = useAuthStore.getState().updatePassword("synthetic-password");
      if (outcome === "error") pending.resolve({ data: { user: user("a") }, error: err });
      else pending.reject(err);
      await expect(work).rejects.toBe(err);
      expect(useAuthStore.getState()).toMatchObject({ user: user("a"), isLoading: false, error: "active-error" });
    }

    const currentIntent = authCommands.captureIntent(),
      bootErr = new Error("original-bootstrap-error");
    await expect(
      authCommands.bootstrap(async () => {
        throw bootErr;
      }),
    ).rejects.toBe(bootErr);
    expect(currentIntent()).toBe(true);
    await authCommands.transition(async () => undefined);
    expect(currentIntent()).toBe(false);

    activate(session("a"));
    const owner = authCommands.captureOwner(),
      gate = deferred<void>();
    const startup = authCommands.bootstrap(() => gate.promise);
    let ran = false;
    const work = authCommands.owned(owner, async () => void (ran = true));
    await Promise.resolve();
    expect(ran).toBe(false);
    gate.resolve();
    await startup;
    expect((await work).status).toBe("completed");
    expect(ran).toBe(true);
  });
});

describe("reset password route lifecycle", () => {
  it.each(transitions)("does not sign out or navigate after %s during password update", async (kind) => {
    const original = session("a"),
      pending = deferred<Response>();
    activate(original);
    mockUpdateUser.mockReturnValue(pending.promise);
    const screen = await submit();
    await act(async () => {
      changeOwner(kind, original);
      pending.resolve({ data: { user: user("a") }, error: null });
    });
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByText(strings.en.authPasswordUpdated)).toBeNull();
  });

  it.each([false, true])("completes current recovery (anonymous=%s) and handles signout-without-callback", async (anonymous) => {
    if (!anonymous) activate(session("a"));
    const pending = deferred<Response>();
    mockUpdateUser.mockReturnValue(pending.promise);
    const screen = await submit();
    await act(async () => pending.resolve({ data: { user: user("a") }, error: null }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/auth/login"));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(screen.getByText(strings.en.authPasswordUpdated)).toBeTruthy();
    screen.unmount();

    if (!anonymous) {
      mockReplace.mockClear();
      mockSignOut.mockClear();
      mockUpdateUser.mockReset();
      activate(session("a"));
      mockSignOutChangesOwner = false;
      const p2 = deferred<Response>();
      mockUpdateUser.mockReturnValue(p2.promise);
      await submit();
      await act(async () => p2.resolve({ data: { user: user("a") }, error: null }));
      expect(mockReplace).toHaveBeenCalledWith("/auth/login");
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["b", "a"] as const)("does not navigate for newly signed-in %s after issued signout", async (id) => {
    activate(session("a"));
    const password = deferred<Response>(),
      signout = deferred<{ error: null }>();
    mockUpdateUser.mockReturnValue(password.promise);
    mockSignOutPromise = signout.promise;
    await submit();
    await act(async () => password.resolve({ data: { user: user("a") }, error: null }));
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
    await act(async () => {
      activate(session(id));
      signout.resolve({ error: null });
    });
    expect(mockReplace).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.id).toBe(userId(id));
  });

  it("handles active/obsolete errors, store-commit race, signout errors, unmount, beforeRemove, and duplicate submits", async () => {
    activate(session("a"));
    const p1 = deferred<Response>();
    mockUpdateUser.mockReturnValue(p1.promise);
    const s1 = await submit();
    await act(async () => {
      activate(session("b"));
      p1.reject(new Error("old-route-error"));
    });
    expect(s1.queryByText("old-route-error")).toBeNull();
    expect(s1.queryByText(strings.en.authErrorGeneric)).toBeNull();
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    s1.unmount();

    mockUpdateUser.mockReset();
    activate(session("a"));
    const p2 = deferred<Response>();
    mockUpdateUser.mockReturnValue(p2.promise);
    const s2 = await submit();
    await act(async () => p2.reject(new Error("active-route-error")));
    expect(s2.getByText(strings.en.authErrorGeneric)).toBeTruthy();
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    s2.unmount();

    mockUpdateUser.mockReset();
    activate(session("a"));
    const p3 = deferred<Response>(),
      returned = user("a");
    mockUpdateUser.mockReturnValue(p3.promise);
    const s3 = await submit();
    let scheduled = false;
    const unsub = useAuthStore.subscribe((st) => {
      if (st.user === returned && !scheduled) {
        scheduled = true;
        Promise.resolve().then(() => activate(session("b")));
      }
    });
    try {
      await act(async () => p3.resolve({ data: { user: returned }, error: null }));
      expect(scheduled).toBe(true);
      expect(useAuthStore.getState().user?.id).toBe(userId("b"));
      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
    } finally {
      unsub();
    }
    s3.unmount();

    for (const signOutMode of ["reject", "packet"] as const) {
      mockUpdateUser.mockReset();
      mockSignOut.mockClear();
      mockReplace.mockClear();
      activate(session("a"));
      mockSignOutChangesOwner = false;
      const pw = deferred<Response>(),
        so = deferred<{ error: Error | null }>();
      mockUpdateUser.mockReturnValue(pw.promise);
      mockSignOutPromise = so.promise;
      const sc = await submit();
      await act(async () => pw.resolve({ data: { user: user("a") }, error: null }));
      await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
      await act(async () => {
        if (signOutMode === "reject") so.reject(new Error("active-signout-error"));
        else so.resolve({ error: new Error("current-signout-packet-error") });
      });
      await waitFor(() => expect(sc.getByText(strings.en.authErrorGeneric)).toBeTruthy());
      expect(mockReplace).not.toHaveBeenCalled();
      expect(useAuthStore.getState().user?.id).toBe(userId("a"));
      sc.unmount();
    }

    mockSignOutChangesOwner = true;
    mockSignOutPromise = null;
    for (const trigger of ["unmount-success", "unmount-reject", "beforeRemove"] as const) {
      mockUpdateUser.mockReset();
      mockSignOut.mockClear();
      mockReplace.mockClear();
      const original = session("a"),
        pending = deferred<Response>();
      activate(original);
      mockUpdateUser.mockReturnValue(pending.promise);
      const sc = await submit();
      if (trigger === "beforeRemove") act(() => mockBeforeRemove.forEach((cb) => cb()));
      else sc.unmount();
      await act(async () => {
        if (trigger === "unmount-reject") pending.reject(new Error("unmounted-password-error"));
        else pending.resolve({ data: { user: user("a") }, error: null });
      });
      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
      if (trigger !== "beforeRemove") {
        expect(useAuthStore.getState().user).toBe(original.user);
        expect(useAuthStore.getState().error).toBeNull();
      } else sc.unmount();
    }

    mockUpdateUser.mockReset();
    mockSignOut.mockClear();
    mockReplace.mockClear();
    activate(session("a"));
    const dup = deferred<Response>();
    mockUpdateUser.mockReturnValue(dup.promise);
    const scDup = render(<ResetPasswordScreen />);
    fireEvent.changeText(scDup.getByLabelText(strings.en.authNewPassword), "synthetic-password");
    fireEvent.changeText(scDup.getByLabelText(strings.en.authConfirmPassword), "synthetic-password");
    await waitFor(() => expect(submitDisabled(scDup)).toBe(false));
    await act(async () => {
      fireEvent.press(scDup.getByTestId("submit"));
      fireEvent.press(scDup.getByTestId("submit"));
    });
    await waitFor(() => expect(mockUpdateUser).toHaveBeenCalledTimes(1));
    await act(async () => dup.resolve({ data: { user: user("a") }, error: null }));
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  it("handles internal child replacement, captured old submit/leave callbacks, and obsolete draft clearing", async () => {
    activate(session("a"));
    const pending = deferred<Response>();
    mockUpdateUser.mockReturnValue(pending.promise);
    const s1 = renderTree(
      <PasswordRecoveryProvider>
        <ResetPasswordScreen key="before" />
      </PasswordRecoveryProvider>,
    );
    await waitFor(() => expect(submitDisabled(s1)).toBe(false));
    fireEvent.changeText(s1.getByLabelText(strings.en.authNewPassword), "synthetic-password");
    fireEvent.changeText(s1.getByLabelText(strings.en.authConfirmPassword), "synthetic-password");
    fireEvent.press(s1.getByTestId("submit"));
    await waitFor(() => expect(mockUpdateUser).toHaveBeenCalledTimes(1));
    s1.rerender(
      <PasswordRecoveryProvider>
        <ResetPasswordScreen key="after" />
      </PasswordRecoveryProvider>,
    );
    expect(submitDisabled(s1)).toBe(true);
    fireEvent.press(s1.getByTestId("submit"));
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ data: { user: user("a") }, error: null }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/auth/login"));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    s1.unmount();

    mockUpdateUser.mockReset();
    mockSignOut.mockClear();
    mockReplace.mockClear();
    type Captured = {
      user: string | undefined;
      submit: ReturnType<typeof usePasswordRecovery>["submit"];
      leave: ReturnType<typeof usePasswordRecovery>["leave"];
    };
    const captures: Captured[] = [];
    function Capture() {
      const recovery = usePasswordRecovery();
      if (recovery.state.kind === "ready")
        captures.push({ user: useAuthStore.getState().user?.id, submit: recovery.submit, leave: recovery.leave });
      return null;
    }
    activate(session("a"));
    const s2 = renderTree(
      <PasswordRecoveryProvider>
        <Capture />
      </PasswordRecoveryProvider>,
    );
    await waitFor(() => expect(captures.some((v) => v.user === userId("a"))).toBe(true));
    const old = captures.find((v) => v.user === userId("a"))!;
    mockPathname = "/auth/login";
    s2.rerender(
      <PasswordRecoveryProvider>
        <Capture />
      </PasswordRecoveryProvider>,
    );
    activate(session("b"));
    mockPathname = "/auth/reset-password";
    s2.rerender(
      <PasswordRecoveryProvider>
        <Capture />
      </PasswordRecoveryProvider>,
    );
    await waitFor(() => expect(captures.some((v) => v.user === userId("b"))).toBe(true));
    const current = captures.find((v) => v.user === userId("b"))!;
    await act(async () => void (await old.submit("old-form-password")));
    expect(mockUpdateUser).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.id).toBe(userId("b"));
    act(() => old.leave());
    mockUpdateUser.mockResolvedValue({ data: { user: user("b") }, error: null });
    await act(async () => void (await current.submit("current-password")));
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);
    expect(mockUpdateUser).toHaveBeenCalledWith({ password: "current-password" });
    expect(mockReplace).toHaveBeenCalledWith("/auth/login");
    s2.unmount();

    mockUpdateUser.mockReset();
    activate(session("a"));
    const s3 = render(<ResetPasswordScreen />);
    await waitFor(() => expect(submitDisabled(s3)).toBe(false));
    fireEvent.changeText(s3.getByLabelText(strings.en.authNewPassword), "previous-owner-password");
    act(() => {
      activate(session("b"));
      useAuthStore.setState({ error: "later-owner-status" });
    });
    expect(s3.queryByText("later-owner-status")).toBeNull();
    expect(s3.getByLabelText(strings.en.authNewPassword).props.value).toBe("");
    expect(useAuthStore.getState().error).toBe("later-owner-status");
    expect(mockUpdateUser).not.toHaveBeenCalled();
  });
});

describe("web recovery hash lifecycle", () => {
  it.each([
    "",
    "#access_token=synthetic-access",
    "#refresh_token=synthetic-refresh",
    "#access_token=synthetic-access&refresh_token=",
    "#access_token=&refresh_token=synthetic-refresh",
  ])("invalid/missing web recovery hash %j stays disabled and clears URL state without SDK calls", (hash) => {
    webHash(hash);
    const screen = render(<ResetPasswordScreen />);
    expect(screen.getByText(strings.en.authResetLinkInvalid)).toBeTruthy();
    expect(submitDisabled(screen)).toBe(true);
    if (hash) {
      expect(window.history.replaceState).toHaveBeenCalledWith(
        { synthetic: "state" },
        "",
        "/auth/reset-password?source=synthetic",
      );
      expect(window.location.hash).toBe("");
      expect(mockSetParams).toHaveBeenCalledWith({ "#": "" });
      expect(window.location.search).toBe("?source=synthetic");
    }
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(mockSetSession).not.toHaveBeenCalled();
    expect(mockUpdateUser).not.toHaveBeenCalled();
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each(["en", "ar"] as const)("unsupported web recovery uses the %s message and stays disabled", async (locale) => {
    mockLocale = locale;
    webHash("#access_token=synthetic-access&refresh_token=synthetic-refresh");
    mockSetSession.mockRejectedValue(
      Object.assign(new Error("Auth storage ownership is unavailable"), { code: "auth_storage_lock_unavailable" }),
    );
    const screen = render(<ResetPasswordScreen />);
    await waitFor(() => expect(screen.getByText(strings[locale].authResetBrowserUnsupported)).toBeTruthy());
    expect(submitDisabled(screen)).toBe(true);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("handles web SDK failures, full reset, URL cleanup before command, child remount, and switching recovery links", async () => {
    for (const outcome of ["packet", "rejection"] as const) {
      mockSetSession.mockReset();
      webHash("#access_token=synthetic-access&refresh_token=synthetic-refresh");
      const err = new Error("current-recovery-error");
      if (outcome === "packet") mockSetSession.mockResolvedValue({ data: { session: null }, error: err });
      else mockSetSession.mockRejectedValue(err);
      const sc = render(<ResetPasswordScreen />);
      await waitFor(() => expect(sc.getByText(strings.en.authErrorGeneric)).toBeTruthy());
      expect(submitDisabled(sc)).toBe(true);
      expect(mockUpdateUser).not.toHaveBeenCalled();
      sc.unmount();
    }

    const a = session("a");
    webHash(`#access_token=${a.access_token}&refresh_token=${a.refresh_token}`);
    mockSetSession.mockResolvedValue({ data: { session: a }, error: null });
    mockUpdateUser.mockResolvedValue({ data: { user: user("a") }, error: null });
    const scOk = await submit();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/auth/login"));
    expect(mockSetSession).toHaveBeenCalledWith({ access_token: a.access_token, refresh_token: a.refresh_token });
    expect(scOk.getByText(strings.en.authPasswordUpdated)).toBeTruthy();
    scOk.unmount();

    mockSetSession.mockReset();
    mockUpdateUser.mockReset();
    mockSetParams.mockClear();
    const pClean = deferred<SessionResponse>();
    webHash(`#access_token=${a.access_token}&refresh_token=${a.refresh_token}`);
    mockSetSession.mockReturnValue(pClean.promise);
    const scChild = renderTree(
      <PasswordRecoveryProvider>
        <ResetPasswordScreen key="before" />
      </PasswordRecoveryProvider>,
    );
    await waitFor(() => expect(mockSetSession).toHaveBeenCalledTimes(1));
    expect(window.history.replaceState).toHaveBeenCalledWith(
      { synthetic: "state" },
      "",
      "/auth/reset-password?source=synthetic",
    );
    expect(window.location.hash).toBe("");
    expect(mockSetParams).toHaveBeenCalledWith({ "#": "" });
    scChild.rerender(
      <PasswordRecoveryProvider>
        <ResetPasswordScreen key="after" />
      </PasswordRecoveryProvider>,
    );
    await act(async () => pClean.resolve({ data: { session: a }, error: null }));
    await waitFor(() => expect(submitDisabled(scChild)).toBe(false));
    expect(mockSetSession).toHaveBeenCalledTimes(1);
    fireEvent.changeText(scChild.getByLabelText(strings.en.authNewPassword), "previous-owner-password");
    fireEvent.changeText(scChild.getByLabelText(strings.en.authConfirmPassword), "previous-owner-password");
    const b = session("b");
    webHash(`#access_token=${b.access_token}&refresh_token=${b.refresh_token}`);
    mockSetSession.mockResolvedValue({ data: { session: b }, error: null });
    scChild.rerender(
      <PasswordRecoveryProvider>
        <ResetPasswordScreen key="after" />
      </PasswordRecoveryProvider>,
    );
    await waitFor(() => expect(mockSetSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(submitDisabled(scChild)).toBe(false));
    expect(scChild.getByLabelText(strings.en.authNewPassword).props.value).toBe("");
    expect(scChild.getByLabelText(strings.en.authConfirmPassword).props.value).toBe("");
    expect(mockUpdateUser).not.toHaveBeenCalled();
  });

  it("suppresses web recovery across unmount, queued unmount, pathname exit, external replacement, and newer intent, while preserving across init/bootstrap", async () => {
    const a = session("a");
    for (const outcome of ["success", "rejection"] as const) {
      mockSetSession.mockReset();
      const pending = deferred<SessionResponse>();
      webHash(`#access_token=${a.access_token}&refresh_token=${a.refresh_token}`);
      mockSetSession.mockReturnValue(pending.promise);
      const sc = render(<ResetPasswordScreen />);
      await waitFor(() => expect(mockSetSession).toHaveBeenCalledTimes(1));
      sc.unmount();
      await act(async () => {
        if (outcome === "rejection") pending.reject(new Error("unmounted-recovery-error"));
        else pending.resolve({ data: { session: a }, error: null });
      });
      expect(mockUpdateUser).not.toHaveBeenCalled();
      expect(mockSignOut).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
    }

    for (const interruption of ["intent", "external", "pathname"] as const) {
      mockSetSession.mockReset();
      mockPathname = "/auth/reset-password";
      if (interruption === "external") activate(a);
      else activate(null);
      const pending = deferred<SessionResponse>();
      webHash(`#access_token=${a.access_token}&refresh_token=${a.refresh_token}`);
      mockSetSession.mockReturnValue(pending.promise);
      const sc = render(<ResetPasswordScreen />);
      await waitFor(() => expect(mockSetSession).toHaveBeenCalledTimes(1));
      let later: Promise<unknown> | undefined;
      if (interruption === "intent") later = authCommands.transition(async () => undefined);
      else if (interruption === "pathname") {
        mockPathname = "/auth/login";
        sc.rerender(
          <PasswordRecoveryProvider>
            <ResetPasswordScreen />
          </PasswordRecoveryProvider>,
        );
      }
      const b = session("b");
      await act(async () => {
        if (interruption === "external") activate(b);
        pending.resolve({ data: { session: a }, error: null });
        await later;
      });
      expect(submitDisabled(sc)).toBe(true);
      expect(mockUpdateUser).not.toHaveBeenCalled();
      if (interruption === "external") expect(useAuthStore.getState().session?.access_token).toBe(b.access_token);
      sc.unmount();
    }

    mockPathname = "/auth/reset-password";
    mockSetSession.mockReset();
    const held = deferred<void>(),
      blocker = authCommands.transition(() => held.promise);
    webHash(`#access_token=${a.access_token}&refresh_token=${a.refresh_token}`);
    mockSetSession.mockResolvedValue({ data: { session: a }, error: null });
    const scQ = render(<ResetPasswordScreen />);
    scQ.unmount();
    await act(async () => {
      held.resolve();
      await blocker;
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(mockSetSession).not.toHaveBeenCalled();

    for (const initMode of ["plain", "bootstrap", "explicit-intent"] as const) {
      mockSetSession.mockReset();
      activate(null);
      useAuthStore.setState({ isInitialized: false });
      webHash(`#access_token=${a.access_token}&refresh_token=${a.refresh_token}`);
      mockSetSession.mockResolvedValue({ data: { session: a }, error: null });
      const sc = render(<ResetPasswordScreen />);
      expect(window.location.hash).toBe("");
      expect(mockSetSession).not.toHaveBeenCalled();
      if (initMode === "plain") {
        await act(async () => useAuthStore.setState({ isInitialized: true }));
        await waitFor(() => expect(submitDisabled(sc)).toBe(false));
        expect(mockSetSession).toHaveBeenCalledWith({ access_token: a.access_token, refresh_token: a.refresh_token });
      } else if (initMode === "bootstrap") {
        await act(async () => {
          await authCommands.bootstrap(async () => {
            activate(session("b"));
            useAuthStore.setState({ isInitialized: true });
          });
        });
        await waitFor(() => expect(submitDisabled(sc)).toBe(false));
        expect(mockSetSession).toHaveBeenCalledTimes(1);
        expect(useAuthStore.getState().user?.id).toBe(userId("a"));
      } else {
        await act(async () => {
          await authCommands.transition(async () => activate(session("b")));
        });
        await act(async () => useAuthStore.setState({ isInitialized: true }));
        expect(mockSetSession).not.toHaveBeenCalled();
        expect(useAuthStore.getState().user?.id).toBe(userId("b"));
        expect(submitDisabled(sc)).toBe(true);
      }
      sc.unmount();
    }
  });
});
