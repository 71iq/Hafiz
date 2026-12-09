import React from "react";
import * as ReactNative from "react-native";
import { I18nManager, Image, Platform } from "react-native";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { SQLiteDatabase } from "expo-sqlite";
import { useAuthDarkMode } from "@/components/auth/AuthScreenShell";
import { OAuthButtons } from "@/components/auth/OAuthButtons";
import { getEnabledSocialProviders } from "@/lib/auth/config";
import type { AuthCommandResult, AuthOwner } from "@/lib/auth/coordinator";
import { startAppOAuth, type AppOAuthOutcome } from "@/lib/auth/oauth";
import { useAuthStore } from "@/lib/auth/store";
import { strings } from "@/lib/i18n/strings";
import { isQfLoginEnabled } from "@/lib/quran-foundation/config";
import type { QfSessionOwner } from "@/lib/quran-foundation/request-owner";
import { runInitialQfUserSync } from "@/lib/quran-foundation/user-sync";
import { QF_OAUTH_PROVIDER } from "@/lib/quran-foundation/user-types";
import { isSupabaseConfigured } from "@/lib/supabase";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred } from "../jest/async";
import { flattenStyle } from "../rtl/rtl-test-utils";

let mockColorScheme: "light" | "dark" = "light";
const databaseOne = {} as SQLiteDatabase;
const databaseTwo = {} as SQLiteDatabase;
let mockDatabase: SQLiteDatabase | null = databaseOne;

jest.mock("nativewind", () => ({
  useColorScheme: () => ({ colorScheme: mockColorScheme, setColorScheme: jest.fn() }),
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: jest.fn() }));
jest.mock("@/lib/auth/config", () => ({ getEnabledSocialProviders: jest.fn() }));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: { getState: jest.fn() } }));
jest.mock("@/lib/database/provider", () => ({ useDatabaseStatus: () => ({ db: mockDatabase }) }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfLoginEnabled: jest.fn() }));
jest.mock("@/lib/quran-foundation/user-sync", () => ({ runInitialQfUserSync: jest.fn() }));

const phoneDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
const resolvePressableStyle = (style: unknown) => flattenStyle(typeof style === "function" ? style({ pressed: false }) : style);
const makeAuthOwner = (): AuthOwner => ({ isCurrent: jest.fn(() => true), cancel: jest.fn() });
const makeQfOwner = (): QfSessionOwner => ({
  isCurrent: jest.fn(() => true),
  requireCurrent: jest.fn(),
  getAccessToken: jest.fn(async () => "synthetic-token"),
});
const completedQfResult = (qfOwner: QfSessionOwner, owner = makeAuthOwner()): AuthCommandResult<AppOAuthOutcome> => ({
  status: "completed",
  value: { session: null, qfConnected: true, qfOwner },
  owner,
});
function makeFlow() {
  const pending = deferred<AuthCommandResult<AppOAuthOutcome>>();
  const handle = { isCurrent: jest.fn(() => true), result: pending.promise };
  jest.mocked(startAppOAuth).mockReturnValueOnce(handle);
  return { ...pending, handle };
}
function renderButtons(locale: "en" | "ar", onError = jest.fn()) {
  const screenStrings = strings[locale];
  const rendered = render(<OAuthButtons strings={screenStrings} onError={onError} />, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: phoneDimensions.width, height: phoneDimensions.height },
          insets: { top: 0, left: 0, bottom: 0, right: 0 },
        }}
      >
        <DirectionProvider dir={locale === "ar" ? "rtl" : "ltr"}>{children}</DirectionProvider>
      </SafeAreaProvider>
    ),
  });
  return { ...rendered, onError, screenStrings };
}
const qfButton = (v: ReturnType<typeof renderButtons>) => v.getByText(v.screenStrings.authContinueWithQuranFoundation);
const googleDisabled = (v: ReturnType<typeof renderButtons>) =>
  Boolean(v.getByLabelText(v.screenStrings.authContinueWithGoogle).props.accessibilityState?.disabled);

beforeEach(() => {
  jest.clearAllMocks();
  mockColorScheme = "light";
  mockDatabase = databaseOne;
  jest.spyOn(ReactNative, "useWindowDimensions").mockReturnValue(phoneDimensions);
  jest.replaceProperty(I18nManager, "isRTL", false);
  jest.mocked(isSupabaseConfigured).mockReturnValue(true);
  jest.mocked(getEnabledSocialProviders).mockReturnValue(["google", "apple", "facebook"]);
  jest.mocked(isQfLoginEnabled).mockReturnValue(false);
  jest.mocked(useAuthStore.getState).mockReturnValue({ user: null, session: null } as ReturnType<typeof useAuthStore.getState>);
  jest.mocked(runInitialQfUserSync).mockResolvedValue({ status: "synced", pushed: 0, pulled: 0 });
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe("OAuth social button contracts", () => {
  const s = {
    authOrContinueWith: "Or continue with",
    authContinueWithQuranFoundation: "Continue with Quran Foundation",
    authContinueWithGoogle: "Continue with Google",
    authContinueWithApple: "Continue with Apple",
    authContinueWithFacebook: "Continue with Facebook",
  };

  beforeEach(() => {
    jest.spyOn(ReactNative, "useWindowDimensions").mockReturnValue({ width: 1024, height: 768, scale: 1, fontScale: 1 });
  });

  it("hides disabled providers, shows single Google or QF-only with divider, and sizes full-width 44px targets", () => {
    jest.mocked(getEnabledSocialProviders).mockReturnValue([]);
    const hidden = render(<OAuthButtons strings={s} />);
    for (const label of [s.authContinueWithGoogle, s.authContinueWithApple, s.authContinueWithFacebook])
      expect(hidden.queryByLabelText(label)).toBeNull();
    expect(hidden.queryByText(s.authOrContinueWith)).toBeNull();
    hidden.unmount();

    jest.mocked(getEnabledSocialProviders).mockReturnValue(["google"]);
    const googleOnly = render(<OAuthButtons strings={s} isDark={false} />);
    expect(googleOnly.getByLabelText(s.authContinueWithGoogle)).toBeTruthy();
    expect(googleOnly.queryByLabelText(s.authContinueWithApple)).toBeNull();
    expect(googleOnly.queryByLabelText(s.authContinueWithFacebook)).toBeNull();
    expect(googleOnly.queryByText(s.authContinueWithQuranFoundation)).toBeNull();
    expect(googleOnly.UNSAFE_getAllByType(Image)).toHaveLength(1);
    expect(googleOnly.getByText(s.authOrContinueWith)).toBeTruthy();
    googleOnly.unmount();

    jest.mocked(getEnabledSocialProviders).mockReturnValue([]);
    jest.mocked(isQfLoginEnabled).mockReturnValue(true);
    const qfOnly = render(<OAuthButtons strings={s} isDark={false} />);
    expect(qfOnly.getByText(s.authContinueWithQuranFoundation)).toBeTruthy();
    expect(qfOnly.getByText(s.authOrContinueWith)).toBeTruthy();
    expect(qfOnly.queryByLabelText(s.authContinueWithGoogle)).toBeNull();
    qfOnly.unmount();

    jest.mocked(getEnabledSocialProviders).mockReturnValue(["google", "apple", "facebook"]);
    jest.mocked(isQfLoginEnabled).mockReturnValue(false);
    const all = render(
      <DirectionProvider dir="ltr">
        <OAuthButtons strings={s} isDark={false} />
      </DirectionProvider>,
    );
    for (const label of [s.authContinueWithGoogle, s.authContinueWithApple, s.authContinueWithFacebook]) {
      const style = resolvePressableStyle(all.getByLabelText(label).props.style);
      expect(style.width).toBe("100%");
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
      expect(all.getByText(label)).toBeTruthy();
    }
    expect(all.UNSAFE_getAllByType(Image)).toHaveLength(3);
    expect(all.getByText(s.authOrContinueWith)).toBeTruthy();
  });

  it("keeps the tapped provider at full opacity and names it while hand-off runs", async () => {
    jest.mocked(startAppOAuth).mockReturnValue({ isCurrent: () => true, result: new Promise(() => {}) });
    const view = render(
      <DirectionProvider dir="ltr">
        <OAuthButtons strings={s} isDark={false} />
      </DirectionProvider>,
    );
    await act(async () => {
      fireEvent.press(view.getByLabelText(s.authContinueWithGoogle));
    });
    expect(view.getByText("Opening Google...")).toBeTruthy();
    expect(resolvePressableStyle(view.getByLabelText(s.authContinueWithGoogle).props.style).opacity).toBe(1);
    expect(resolvePressableStyle(view.getByLabelText(s.authContinueWithApple).props.style).opacity).toBe(0.55);
    expect(resolvePressableStyle(view.getByLabelText(s.authContinueWithFacebook).props.style).opacity).toBe(0.55);
  });
});

describe("OAuth button ownership", () => {
  beforeEach(() => {
    jest.mocked(isQfLoginEnabled).mockReturnValue(true);
  });

  describe.each(["en", "ar"] as const)("on a %s phone", (locale) => {
    beforeEach(() => jest.replaceProperty(I18nManager, "isRTL", locale === "ar"));

    it("admits one same-tick press, localizes current error, suppresses retired error with retry, and forwards exact QF owner", async () => {
      const f1 = makeFlow(),
        v1 = renderButtons(locale);
      await act(async () => {
        fireEvent.press(qfButton(v1));
        fireEvent.press(qfButton(v1));
      });
      expect(startAppOAuth).toHaveBeenCalledTimes(1);
      expect(startAppOAuth).toHaveBeenCalledWith(QF_OAUTH_PROVIDER, "sign-in", useAuthStore.getState);
      expect(googleDisabled(v1)).toBe(true);
      await act(async () => f1.resolve({ status: "superseded" }));
      v1.unmount();

      const f2 = makeFlow(),
        v2 = renderButtons(locale);
      await act(async () => { fireEvent.press(qfButton(v2)); });
      await act(async () => f2.reject(new Error("current OAuth failure")));
      const failure = v2.screenStrings.authProviderFailed.replace("{{provider}}", "Quran Foundation");
      expect(v2.onError).toHaveBeenCalledWith(failure);
      expect(v2.getByText(failure)).toBeTruthy();
      expect(v2.queryByText("current OAuth failure")).toBeNull();
      expect(googleDisabled(v2)).toBe(false);
      v2.unmount();

      const retired = makeFlow(),
        retry = makeFlow(),
        v3 = renderButtons(locale);
      await act(async () => { fireEvent.press(qfButton(v3)); });
      jest.mocked(retired.handle.isCurrent).mockReturnValue(false);
      await act(async () => retired.reject(new Error("retired OAuth failure")));
      expect(v3.onError).not.toHaveBeenCalled();
      expect(googleDisabled(v3)).toBe(false);
      await act(async () => { fireEvent.press(qfButton(v3)); });
      expect(startAppOAuth).toHaveBeenCalledTimes(4);
      await act(async () => retry.resolve({ status: "superseded" }));
      v3.unmount();

      const f4 = makeFlow(),
        qfOwner = makeQfOwner(),
        v4 = renderButtons(locale);
      await act(async () => { fireEvent.press(qfButton(v4)); });
      await act(async () => f4.resolve(completedQfResult(qfOwner)));
      expect(runInitialQfUserSync).toHaveBeenCalledTimes(1);
      expect(runInitialQfUserSync).toHaveBeenCalledWith(databaseOne, qfOwner);
      expect(v4.onError).not.toHaveBeenCalled();
    });
  });

  it.each(["superseded", "stale-auth", "stale-qf", "unmounted", "db-ABA"] as const)(
    "skips QF follow-up when %s",
    async (kind) => {
      const flow = makeFlow(),
        qfOwner = makeQfOwner(),
        authOwner = makeAuthOwner();
      if (kind === "stale-auth") jest.mocked(authOwner.isCurrent).mockReturnValue(false);
      if (kind === "stale-qf") jest.mocked(qfOwner.isCurrent).mockReturnValue(false);
      const view = renderButtons(kind === "stale-auth" || kind === "unmounted" ? "ar" : "en");
      await act(async () => { fireEvent.press(qfButton(view)); });
      if (kind === "unmounted") view.unmount();
      if (kind === "db-ABA") {
        mockDatabase = databaseTwo;
        await act(async () => view.rerender(<OAuthButtons strings={strings.en} onError={view.onError} />));
        mockDatabase = databaseOne;
        await act(async () => view.rerender(<OAuthButtons strings={strings.en} onError={view.onError} />));
      }
      await act(async () =>
        flow.resolve(kind === "superseded" ? { status: "superseded" } : completedQfResult(qfOwner, authOwner)),
      );
      expect(runInitialQfUserSync).not.toHaveBeenCalled();
    },
  );

  it("navigates after social sign-in only when a current owner restores a session", async () => {
    const session = { access_token: "synthetic" } as NonNullable<AppOAuthOutcome["session"]>;
    const onSignedIn = jest.fn();
    const view = render(<OAuthButtons strings={strings.en} onSignedIn={onSignedIn} />, {
      wrapper: ({ children }) => <DirectionProvider dir="ltr">{children}</DirectionProvider>,
    });
    const pressGoogle = async (result: AuthCommandResult<AppOAuthOutcome>) => {
      const flow = makeFlow();
      await act(async () => { fireEvent.press(view.getByLabelText(strings.en.authContinueWithGoogle)); });
      await act(async () => flow.resolve(result));
    };
    await pressGoogle({ status: "completed", value: { session, qfConnected: false, qfOwner: null }, owner: makeAuthOwner() });
    expect(onSignedIn).toHaveBeenCalledTimes(1);

    onSignedIn.mockClear();
    const stale = makeAuthOwner();
    jest.mocked(stale.isCurrent).mockReturnValue(false);
    await pressGoogle({ status: "completed", value: { session: null, qfConnected: false, qfOwner: null }, owner: makeAuthOwner() });
    await pressGoogle({ status: "superseded" });
    await pressGoogle({ status: "completed", value: { session, qfConnected: false, qfOwner: null }, owner: stale });
    expect(startAppOAuth).toHaveBeenCalledTimes(4);
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});

describe("auth startup theme resolution", () => {
  type TestWindow = {
    localStorage: { getItem: (key: string) => string | null };
    matchMedia?: (query: string) => { matches: boolean };
    getComputedStyle?: (element: unknown) => { backgroundColor: string };
  };
  const GOOGLE_DARK_BORDER = "#8E918F";
  const GOOGLE_LIGHT_BORDER = "#747775";
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const getItem = jest.fn<string | null, [string]>();

  const installWindow = (w: TestWindow) => Object.defineProperty(globalThis, "window", { configurable: true, value: w });
  const installDocument = () => {
    const documentElement = {};
    Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement } });
    return documentElement;
  };
  const restoreGlobal = (key: "window" | "document", desc: PropertyDescriptor | undefined) => {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  };
  const renderGoogleBorder = (isDark?: boolean) => {
    const view = render(
      <DirectionProvider dir="ltr">
        <OAuthButtons strings={strings.en} isDark={isDark} />
      </DirectionProvider>,
    );
    const border = resolvePressableStyle(view.getByLabelText(strings.en.authContinueWithGoogle).props.style).borderColor;
    view.unmount();
    return border;
  };
  const expectBoth = (isDark: boolean, border: string) => {
    const { result, unmount } = renderHook(() => useAuthDarkMode());
    expect(result.current).toBe(isDark);
    unmount();
    expect(renderGoogleBorder()).toBe(border);
  };

  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "web");
    getItem.mockReset().mockReturnValue(null);
  });
  afterEach(() => {
    restoreGlobal("window", originalWindow);
    restoreGlobal("document", originalDocument);
  });

  it.each([
    ["dark", "light", true],
    ["amoled", "light", true],
    ["dark", "dark", true],
    ["amoled", "dark", true],
    ["beige", "light", false],
    ["beige", "dark", false],
    ["white", "light", false],
    ["white", "dark", false],
  ] as const)("resolves cached %s against NativeWind %s as dark=%s", (cached, nativeScheme, isDark) => {
    mockColorScheme = nativeScheme;
    getItem.mockReturnValue(cached);
    installWindow({ localStorage: { getItem } });
    expectBoth(isDark, isDark ? GOOGLE_DARK_BORDER : GOOGLE_LIGHT_BORDER);
    expect(getItem).toHaveBeenCalledWith("hafiz_theme");
  });

  it.each([false, true])("uses system media query matches=%s and falls back without matchMedia", (matches) => {
    mockColorScheme = matches ? "light" : "dark";
    const matchMedia = jest.fn((q: string) => (expect(q).toBe("(prefers-color-scheme: dark)"), { matches }));
    getItem.mockReturnValue("system");
    installWindow({ localStorage: { getItem }, matchMedia });
    expectBoth(matches, matches ? GOOGLE_DARK_BORDER : GOOGLE_LIGHT_BORDER);
    expect(matchMedia).toHaveBeenCalledTimes(2);

    const scheme = matches ? "dark" : "light";
    mockColorScheme = scheme;
    const getComputedStyle = jest.fn(() => ({ backgroundColor: "rgb(10, 10, 10)" }));
    installDocument();
    installWindow({ localStorage: { getItem }, getComputedStyle });
    expectBoth(matches, matches ? GOOGLE_DARK_BORDER : GOOGLE_LIGHT_BORDER);
    expect(getComputedStyle).not.toHaveBeenCalled();
  });

  it.each([
    [null, "rgb(10, 10, 10)"],
    [null, "rgb(38, 38, 38)"],
    ["", "rgb(10, 10, 10)"],
    ["", "rgb(38, 38, 38)"],
    ["unknown", "rgb(10, 10, 10)"],
    ["unknown", "rgb(38, 38, 38)"],
    ["light", "rgb(10, 10, 10)"],
    ["light", "rgb(38, 38, 38)"],
  ] as const)("uses dark document fallback for cache %s / %s while AuthScreenShell follows NativeWind", (cached, bg) => {
    mockColorScheme = "light";
    getItem.mockReturnValue(cached);
    const getComputedStyle = jest.fn(() => ({ backgroundColor: bg }));
    const documentElement = installDocument();
    installWindow({ localStorage: { getItem }, getComputedStyle });
    expectBoth(false, GOOGLE_DARK_BORDER);
    expect(getComputedStyle).toHaveBeenCalledWith(documentElement);
  });

  it("handles unrecognized background, missing document/window, native platforms, explicit isDark, and storage errors", () => {
    for (const scheme of ["light", "dark"] as const) {
      const dark = scheme === "dark",
        border = dark ? GOOGLE_DARK_BORDER : GOOGLE_LIGHT_BORDER;
      mockColorScheme = scheme;
      getItem.mockReturnValue("unknown");
      const getComputedStyle = jest.fn(() => ({ backgroundColor: "rgb(255, 255, 255)" }));
      const docEl = installDocument();
      installWindow({ localStorage: { getItem }, getComputedStyle });
      expectBoth(dark, border);
      expect(getComputedStyle).toHaveBeenCalledWith(docEl);

      Reflect.deleteProperty(globalThis, "document");
      expectBoth(dark, border);

      getItem.mockClear().mockReturnValue("dark");
      Reflect.deleteProperty(globalThis, "window");
      expectBoth(dark, border);
      expect(getItem).not.toHaveBeenCalled();

      for (const platform of ["android", "ios"] as const) {
        jest.replaceProperty(Platform, "OS", platform);
        installWindow({ localStorage: { getItem } });
        expectBoth(dark, border);
        expect(getItem).not.toHaveBeenCalled();
      }
      jest.replaceProperty(Platform, "OS", "web");
    }

    for (const isDark of [true, false]) {
      mockColorScheme = isDark ? "light" : "dark";
      const getComputedStyle = jest.fn(() => ({ backgroundColor: "rgb(10, 10, 10)" }));
      getItem.mockClear().mockReturnValue(isDark ? "beige" : "dark");
      installWindow({ localStorage: { getItem }, getComputedStyle });
      expect(renderGoogleBorder(isDark)).toBe(isDark ? GOOGLE_DARK_BORDER : GOOGLE_LIGHT_BORDER);
      expect(getItem).not.toHaveBeenCalled();
      expect(getComputedStyle).not.toHaveBeenCalled();
    }

    const accessErr = new Error("Storage access denied");
    installWindow({
      get localStorage(): TestWindow["localStorage"] {
        throw accessErr;
      },
    });
    expect(() => renderHook(() => useAuthDarkMode())).toThrow(accessErr);
    expect(() => renderGoogleBorder()).toThrow(accessErr);

    const readErr = new Error("Storage read failed");
    getItem.mockImplementation(() => {
      throw readErr;
    });
    installWindow({ localStorage: { getItem } });
    expect(() => renderHook(() => useAuthDarkMode())).toThrow(readErr);
    expect(() => renderGoogleBorder()).toThrow(readErr);
  });
});
