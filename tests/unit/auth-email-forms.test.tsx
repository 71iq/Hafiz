import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import type { Session } from "@supabase/supabase-js";
import type { Control } from "react-hook-form";
import OAuthCallbackScreen from "@/app/auth/callback";
import ForgotPasswordScreen from "@/app/auth/forgot-password";
import LoginScreen from "@/app/auth/login";
import SignupScreen from "@/app/auth/signup";
import { formatSeconds } from "@/components/auth/auth-messages";
import type { AuthCommandResult, AuthOwner } from "@/lib/auth/coordinator";
import { clearAuthHandoff } from "@/lib/auth/form-handoff";
import { captureAuthReturn, resetAuthReturnForTests } from "@/lib/auth/return-origin";
import type { AuthActionHandle, SignUpResult } from "@/lib/auth/types";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { makeSession } from "../jest/auth";

let mockLocale: "en" | "ar" = "en";
let mockConfigured = true;
let mockEmailEnabled = true;
let mockLoading = false;
let mockIsInitialized = false;
let mockSession: Session | null = null;
let mockParams: Record<string, string> = {};
let mockRouteName = "auth/login";

const mockRouter = {
  replace: jest.fn(),
  back: jest.fn(),
  push: jest.fn(),
  dismissTo: jest.fn(),
  navigate: jest.fn(),
  canGoBack: () => true,
};
const mockNavigation = {
  getState: () => ({ index: 0, routes: [{ name: mockRouteName }] }),
  canGoBack: () => false,
  goBack: jest.fn(),
  addListener: jest.fn(() => () => {}),
};
const mockSignIn = jest.fn<AuthActionHandle<void>, [string, string]>();
const mockSignUp = jest.fn<AuthActionHandle<SignUpResult>, [string, string, string, string]>();
const mockResend = jest.fn<Promise<void>, [string]>();
const mockSendReset = jest.fn<Promise<void>, [string]>();

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useNavigation: () => mockNavigation,
  useGlobalSearchParams: () => mockParams,
  useFocusEffect: () => {},
  get router() {
    return mockRouter;
  },
  Redirect: () => null,
}));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (select?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      signIn: mockSignIn,
      signUp: mockSignUp,
      resendSignupConfirmation: mockResend,
      sendPasswordReset: mockSendReset,
      isLoading: mockLoading,
      isInitialized: mockIsInitialized,
      session: mockSession,
      sessionEnded: false,
      error: null,
    };
    return select ? select(state) : state;
  },
}));
jest.mock("@/lib/auth/config", () => ({
  isEmailAuthFlowsEnabled: () => mockEmailEnabled,
  getEnabledSocialProviders: () => [],
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => mockConfigured }));
jest.mock("@/lib/i18n/startup-language", () => ({ getStartupLanguage: () => mockLocale }));
jest.mock("@/components/auth/OAuthButtons", () => ({ OAuthButtons: () => null }));
jest.mock("lucide-react-native", () => ({
  Eye: () => null,
  EyeOff: () => null,
  Lock: () => null,
  Mail: () => null,
  User: () => null,
  UserRound: () => null,
}));
jest.mock("@/components/auth/AuthScreenShell", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View, Text, Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    useAuthDarkMode: () => false,
    AuthScreenShell: ({
      title,
      children,
      footer,
      unavailableContent,
    }: {
      title?: string;
      children: ReactNode;
      footer?: ReactNode;
      unavailableContent?: ReactNode;
    }) => (
      <View>
        {title ? <Text>{title}</Text> : null}
        {children}
        {footer}
        {unavailableContent}
      </View>
    ),
    AuthFormNotice: ({ message }: { message: string | null }) => <Text testID="notice">{message}</Text>,
    AuthRouteLink: ({ onPress, action }: { onPress: () => void; action: string }) => (
      <Pressable onPress={onPress}>
        <Text>{action}</Text>
      </Pressable>
    ),
    AuthUnavailableState: () => <Text>Unconfigured fixture</Text>,
    AuthTextLink: ({ onPress, label }: { onPress: () => void; label: string }) => (
      <Pressable onPress={onPress}>
        <Text>{label}</Text>
      </Pressable>
    ),
    useAuthIconColors: () => ({ muted: "#52525b", accent: "#0d9488", error: "#dc2626", theme: "white" }),
    useRevealOnFocus: () => () => {},
  };
});
jest.mock("@/components/ui/Button", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Button: ({ children, onPress, disabled }: { children: ReactNode; onPress: () => void; disabled: boolean }) => (
      <Pressable testID="email-submit" disabled={disabled} onPress={onPress}>
        {children}
      </Pressable>
    ),
  };
});
jest.mock("@/components/ui/FormTextField", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Controller } = jest.requireActual<typeof import("react-hook-form")>("react-hook-form");
  const { Text, TextInput } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    FormTextField: ({
      control,
      name,
      label,
      error,
      inputProps,
    }: {
      control: Control<{ email: string; password: string; username: string; displayName: string }>;
      name: "email" | "password" | "username" | "displayName";
      label: string;
      error?: string;
      inputProps: React.ComponentProps<typeof TextInput>;
    }) => (
      <>
        <Controller
          control={control}
          name={name}
          render={({ field }) => (
            <TextInput
              {...inputProps}
              accessibilityLabel={label}
              value={field.value}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
            />
          )}
        />
        {error ? <Text testID={`${name}-error`}>{error}</Text> : null}
      </>
    ),
  };
});

function pending<T>() {
  let current = true,
    resolve!: (value: AuthCommandResult<T>) => void,
    reject!: (error: Error) => void;
  const result = new Promise<AuthCommandResult<T>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  void result.catch(() => undefined);
  const owner: AuthOwner = { isCurrent: () => current, cancel: () => void (current = false) };
  return {
    handle: { isCurrent: owner.isCurrent, result },
    owner,
    resolve,
    reject,
    retire: owner.cancel,
    complete: (value: T) => resolve({ status: "completed", value, owner }),
  };
}
type Mode = "login" | "signup";
function form(mode: Mode, strict = false) {
  const screen = mode === "login" ? <LoginScreen /> : <SignupScreen />;
  const view = render(strict ? <React.StrictMode>{screen}</React.StrictMode> : screen);
  const s = strings[mockLocale];
  fireEvent.changeText(view.getByLabelText(s.authEmail), " QA@Example.Invalid ");
  fireEvent.changeText(view.getByLabelText(s.authPassword), "valid-password-42");
  if (mode === "signup") {
    fireEvent.changeText(view.getByLabelText(s.authUsername), " synthetic_user ");
    fireEvent.changeText(view.getByLabelText(s.authDisplayNameOptional), " Synthetic Name ");
  }
  return view;
}
const signupNotice = (locale: "en" | "ar", resent = false) =>
  interpolate(resent ? strings[locale].authSignupConfirmationResent : strings[locale].authSignupConfirmEmail, {
    email: "qa@example.invalid",
  });
function submitCallback(view: ReturnType<typeof render>): () => void {
  let node = view.getByTestId("email-submit");
  while (typeof node.props.onPress !== "function" && node.parent) node = node.parent;
  if (typeof node.props.onPress !== "function") throw new Error("No submit ancestor");
  return node.props.onPress;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  clearAuthHandoff();
  resetAuthReturnForTests();
  mockSignIn.mockReset();
  mockSignUp.mockReset();
  mockLocale = "en";
  mockConfigured = true;
  mockEmailEnabled = true;
  mockLoading = false;
  mockIsInitialized = false;
  mockSession = null;
  mockParams = {};
  mockRouteName = "auth/login";
  mockResend.mockResolvedValue();
});
afterEach(cleanup);

describe.each(["en", "ar"] as const)("email forms in %s", (locale) => {
  beforeEach(() => void (mockLocale = locale));

  it.each<Mode>(["login", "signup"])(
    "%s admits one Enter/button submit, ignores superseded/retired/unmounted outcomes, and blocks retained unmount callbacks",
    async (mode) => {
      const l1 = pending<void>(),
        s1 = pending<SignUpResult>();
      mockSignIn.mockReturnValue(l1.handle);
      mockSignUp.mockReturnValue(s1.handle);
      const v1 = form(mode);
      act(() => {
        fireEvent(v1.getByLabelText(strings[locale].authPassword), "submitEditing");
        fireEvent.press(v1.getByTestId("email-submit"));
      });
      await flush();
      expect(mode === "login" ? mockSignIn : mockSignUp).toHaveBeenCalledTimes(1);
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockRouter.back).not.toHaveBeenCalled();
      if (mode === "login") {
        expect(mockSignIn).toHaveBeenCalledWith("qa@example.invalid", "valid-password-42");
        l1.complete();
      } else {
        expect(mockSignUp).toHaveBeenCalledWith("qa@example.invalid", "valid-password-42", "synthetic_user", " Synthetic Name ");
        s1.complete({ status: "signedIn" });
      }
      await flush();
      expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/home");
      expect(mockRouter.back).not.toHaveBeenCalled();
      v1.unmount();

      jest.clearAllMocks();
      const l2 = pending<void>(),
        s2 = pending<SignUpResult>();
      mockSignIn.mockReturnValue(l2.handle);
      mockSignUp.mockReturnValue(s2.handle);
      const v2 = form(mode);
      fireEvent.press(v2.getByTestId("email-submit"));
      await flush();
      if (mode === "login") {
        l2.retire();
        l2.reject(new Error("retired login failure"));
      } else {
        s2.retire();
        s2.resolve({ status: "superseded" });
      }
      await flush();
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(v2.queryByText("retired login failure")).toBeNull();
      expect(v2.queryByText(signupNotice(locale))).toBeNull();
      v2.unmount();

      jest.clearAllMocks();
      const v3 = form(mode),
        submit = submitCallback(v3);
      v3.unmount();
      await act(async () => submit());
      await flush();
      expect(mockSignIn).not.toHaveBeenCalled();
      expect(mockSignUp).not.toHaveBeenCalled();

      for (const settleKind of ["complete", "reject"] as const) {
        jest.clearAllMocks();
        const lx = pending<void>(),
          sx = pending<SignUpResult>();
        mockSignIn.mockReturnValue(lx.handle);
        mockSignUp.mockReturnValue(sx.handle);
        const vx = form(mode);
        fireEvent.press(vx.getByTestId("email-submit"));
        await flush();
        vx.unmount();
        if (mode === "login") {
          if (settleKind === "complete") lx.complete();
          else lx.reject(new Error("late login failure"));
        } else {
          if (settleKind === "complete") sx.complete({ status: "needsEmailConfirmation" });
          else sx.reject(new Error("late signup failure"));
        }
        await flush();
        expect(mockRouter.replace).not.toHaveBeenCalled();
        expect(mockRouter.back).not.toHaveBeenCalled();
      }
    },
  );

  it("handles login error/retry, retired continuation, signup statuses, invalid email, unconfigured, and loading disabled", async () => {
    const failed = pending<void>(),
      retried = pending<void>();
    mockSignIn.mockReturnValueOnce(failed.handle).mockReturnValueOnce(retried.handle);
    const v1 = form("login");
    fireEvent.press(v1.getByTestId("email-submit"));
    await flush();
    failed.reject(new Error("Invalid login credentials"));
    await flush();
    expect(v1.getByText(strings[locale].authInvalidCredentials)).toBeTruthy();
    fireEvent.press(v1.getByTestId("email-submit"));
    await flush();
    expect(mockSignIn).toHaveBeenCalledTimes(2);
    retried.complete();
    await flush();
    expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/home");
    v1.unmount();

    jest.clearAllMocks();
    const retired = pending<void>();
    mockSignIn.mockReturnValue(retired.handle);
    const v2 = form("login");
    fireEvent.press(v2.getByTestId("email-submit"));
    await flush();
    retired.complete();
    retired.retire();
    await flush();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    v2.unmount();

    for (const [status, message, leavesAuth] of [
      ["alreadyRegistered", signupNotice(locale), false],
      ["needsEmailConfirmation", signupNotice(locale), false],
      ["signedIn", null, true],
    ] as const) {
      jest.clearAllMocks();
      const s = pending<SignUpResult>();
      mockSignUp.mockReturnValue(s.handle);
      const v = form("signup");
      fireEvent.press(v.getByTestId("email-submit"));
      await flush();
      s.complete({ status });
      await flush();
      if (message) expect(v.getByText(message)).toBeTruthy();
      expect(mockRouter.replace).toHaveBeenCalledTimes(leavesAuth ? 1 : 0);
      v.unmount();
    }

    mockSignUp.mockClear();
    const invalid = form("signup");
    fireEvent.changeText(invalid.getByLabelText(strings[locale].authEmail), "bad-email");
    fireEvent.press(invalid.getByTestId("email-submit"));
    await flush();
    expect(mockSignUp).not.toHaveBeenCalled();
    expect(invalid.getByTestId("email-error").props.children).toBe(strings[locale].authValidationInvalidEmail);
    expect(invalid.getAllByText(strings[locale].authValidationInvalidEmail)).toHaveLength(1);
    invalid.unmount();

    mockConfigured = false;
    const unavail = render(<LoginScreen />);
    expect(unavail.queryByTestId("email-submit")).toBeNull();
    expect(unavail.getByText("Unconfigured fixture")).toBeTruthy();
    unavail.unmount();

    mockConfigured = true;
    mockLoading = true;
    mockSignIn.mockClear();
    const loading = form("login");
    expect(loading.getByTestId("email-submit").props.accessibilityState.disabled).toBe(true);
    fireEvent.press(loading.getByTestId("email-submit"));
    await flush();
    expect(mockSignIn).not.toHaveBeenCalled();
  });

  it.each(["alreadyRegistered", "needsEmailConfirmation"] as const)(
    "after signup %s offers cooling resend, Forgot password, different email, and Log in with carried email",
    async (status) => {
      jest.useFakeTimers();
      try {
        const s = strings[locale],
          signup = pending<SignUpResult>();
        mockSignUp.mockReturnValue(signup.handle);
        const view = form("signup");
        fireEvent.press(view.getByTestId("email-submit"));
        await flush();
        signup.complete({ status });
        await flush();

        expect(view.getByText(signupNotice(locale))).toBeTruthy();
        expect(s.authSignupConfirmEmail).toContain("Google");
        expect(view.queryByLabelText(s.authEmail)).toBeNull();

        const coolingLabel = interpolate(s.authResendIn, { seconds: formatSeconds(60, locale) });
        fireEvent.press(view.getByText(coolingLabel));
        await flush();
        expect(mockResend).not.toHaveBeenCalled();

        act(() => jest.advanceTimersByTime(60_000));
        fireEvent.press(view.getByText(s.authResendConfirmation));
        await flush();
        expect(mockResend).toHaveBeenCalledWith("qa@example.invalid");
        expect(view.getByText(signupNotice(locale, true))).toBeTruthy();
        expect(s.authSignupConfirmationResent).toContain("Google");
        expect(view.getByText(coolingLabel)).toBeTruthy();

        fireEvent.press(view.getByText(s.authForgotPassword));
        expect(mockRouter.push).toHaveBeenCalledWith("/auth/forgot-password");
        view.unmount();
        const forgot = render(<ForgotPasswordScreen />);
        expect(forgot.getByLabelText(s.authEmail).props.value).toBe("qa@example.invalid");
        forgot.unmount();
        clearAuthHandoff();

        const again = form("signup"),
          next = pending<SignUpResult>();
        mockSignUp.mockReturnValue(next.handle);
        fireEvent.press(again.getByTestId("email-submit"));
        await flush();
        next.complete({ status });
        await flush();
        fireEvent.press(again.getByText(s.authUseDifferentEmail));
        expect(again.getByLabelText(s.authEmail)).toBeTruthy();
        expect(again.queryByText(signupNotice(locale))).toBeNull();
        fireEvent.press(again.getByTestId("email-submit"));
        await flush();
        next.complete({ status });
        await flush();
        fireEvent.press(again.getAllByText(s.authLogin)[0]);
        expect(mockRouter.replace).toHaveBeenCalledWith("/auth/login");
        again.unmount();
        const login = render(<LoginScreen />);
        expect(login.getByLabelText(s.authEmail).props.value).toBe("qa@example.invalid");
        for (const call of [...mockRouter.push.mock.calls, ...mockRouter.replace.mock.calls])
          expect(JSON.stringify(call)).not.toContain("@");
      } finally {
        jest.useRealTimers();
      }
    },
  );
});

it.each<Mode>(["login", "signup"])(
  "old %s completion cannot release a StrictMode remount's pending submit",
  async (mode) => {
    const oldL = pending<void>(),
      newL = pending<void>(),
      oldS = pending<SignUpResult>(),
      newS = pending<SignUpResult>();
    mockSignIn.mockReturnValueOnce(oldL.handle).mockReturnValueOnce(newL.handle);
    mockSignUp.mockReturnValueOnce(oldS.handle).mockReturnValueOnce(newS.handle);
    const old = form(mode, true);
    fireEvent.press(old.getByTestId("email-submit"));
    await flush();
    old.unmount();
    const current = form(mode, true);
    fireEvent.press(current.getByTestId("email-submit"));
    await flush();
    if (mode === "login") oldL.complete();
    else oldS.complete({ status: "signedIn" });
    await flush();
    fireEvent.press(current.getByTestId("email-submit"));
    await flush();
    expect(mode === "login" ? mockSignIn : mockSignUp).toHaveBeenCalledTimes(2);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    if (mode === "login") newL.complete();
    else newS.complete({ status: "signedIn" });
    await flush();
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
  },
);

describe("login validation, carried email, localized errors, and forgot password", () => {
  it("accepts short login passwords, requires non-empty password, carries email in memory only, and localizes errors", async () => {
    mockSignIn.mockReturnValue(pending<void>().handle);
    const v1 = form("login");
    fireEvent.changeText(v1.getByLabelText(strings.en.authPassword), "abc");
    fireEvent.press(v1.getByTestId("email-submit"));
    await flush();
    expect(mockSignIn).toHaveBeenCalledWith("qa@example.invalid", "abc");
    v1.unmount();

    mockSignIn.mockClear();
    const v2 = form("login");
    fireEvent.changeText(v2.getByLabelText(strings.en.authPassword), "");
    fireEvent.press(v2.getByTestId("email-submit"));
    await flush();
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(v2.getByTestId("password-error").props.children).toBe(strings.en.authValidationPasswordRequired);
    v2.unmount();

    const login = form("login");
    fireEvent.press(login.getByText(strings.en.authForgotPassword));
    expect(mockRouter.push).toHaveBeenCalledWith("/auth/forgot-password");
    login.unmount();
    const login2 = render(<LoginScreen />);
    expect(login2.getByLabelText(strings.en.authEmail).props.value).toBe("QA@Example.Invalid");
    fireEvent.press(login2.getByText(strings.en.authSignup));
    expect(mockRouter.replace).toHaveBeenCalledWith("/auth/signup");
    login2.unmount();
    const signup = render(<SignupScreen />);
    expect(signup.getByLabelText(strings.en.authEmail).props.value).toBe("QA@Example.Invalid");
    for (const call of [...mockRouter.push.mock.calls, ...mockRouter.replace.mock.calls, ...mockRouter.dismissTo.mock.calls]) {
      const s = JSON.stringify(call);
      expect(s).not.toContain("@");
      expect(s.toLowerCase()).not.toContain("example");
    }
    signup.unmount();

    for (const [err, expected, raw] of [
      [Object.assign(new Error("Email not confirmed"), { code: "email_not_confirmed" }), strings.en.authErrorEmailNotConfirmed, "Email not confirmed"],
      [new Error("relation profiles does not exist"), strings.en.authErrorGeneric, "relation profiles does not exist"],
    ] as const) {
      const failed = pending<void>();
      mockSignIn.mockReturnValue(failed.handle);
      const v = form("login");
      fireEvent.press(v.getByTestId("email-submit"));
      await flush();
      failed.reject(err);
      await flush();
      expect(v.getByText(expected)).toBeTruthy();
      expect(v.queryByText(raw)).toBeNull();
      v.unmount();
    }
  });

  it("forgot password shows neutral sent panel and cools down for 60s", async () => {
    jest.useFakeTimers();
    try {
      mockSendReset.mockResolvedValue();
      const view = render(<ForgotPasswordScreen />);
      fireEvent.changeText(view.getByLabelText(strings.en.authEmail), "qa@example.invalid");
      await act(async () => fireEvent.press(view.getByTestId("email-submit")));
      await flush();
      expect(mockSendReset).toHaveBeenCalledWith("qa@example.invalid");
      expect(view.getByText(new RegExp("^If qa@example\\.invalid has a Hafiz account"))).toBeTruthy();
      fireEvent.press(view.getByText("Send again in 60 s"));
      expect(mockSendReset).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(60_000));
      fireEvent.press(view.getByText(strings.en.authSendAgain));
      await flush();
      expect(mockSendReset).toHaveBeenCalledTimes(2);
      expect(mockRouter.push).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("OAuth callback screen", () => {
  beforeEach(() => {
    mockRouteName = "auth/callback";
    mockIsInitialized = true;
  });

  it("waits for verified session, returns to captured context once verified, and shows immediate provider error", () => {
    mockParams = { access_token: "not-verified", refresh_token: "not-verified" };
    const v1 = render(<OAuthCallbackScreen />);
    expect(v1.getAllByText(strings.en.authCallbackSigningIn).length).toBeGreaterThan(0);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    v1.unmount();

    mockParams = {};
    captureAuthReturn({ route: "progress" });
    mockSession = makeSession(1);
    const v2 = render(<OAuthCallbackScreen />);
    expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/progress");
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    v2.unmount();

    mockRouter.replace.mockClear();
    mockSession = null;
    mockParams = { error: "access_denied" };
    const v3 = render(<OAuthCallbackScreen />);
    expect(v3.getByText(strings.en.authCallbackFailed)).toBeTruthy();
    expect(v3.queryByText("access_denied")).toBeNull();
  });

  it("explains a missing session after timeout and links back to Login", () => {
    jest.useFakeTimers();
    try {
      const view = render(<OAuthCallbackScreen />);
      act(() => jest.advanceTimersByTime(10_000));
      expect(view.getByText(strings.en.authCallbackFailed)).toBeTruthy();
      fireEvent.press(view.getByText(strings.en.authBackToLogin));
      expect(mockRouter.replace).toHaveBeenCalledWith("/auth/login");
      view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});
