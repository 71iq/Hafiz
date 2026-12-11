import React from "react";
import { Dimensions, I18nManager, Platform } from "react-native";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { SQLiteDatabase } from "expo-sqlite";
import * as WebBrowser from "expo-web-browser";
import SettingsScreen from "@/app/(tabs)/settings";
import QfAppCallbackScreen from "@/app/auth/qf-app-callback";
import QfCallbackScreen from "@/app/auth/qf-callback";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { strings } from "@/lib/i18n/strings";
import { getQfConnectionStatus, getQfLinkedIdentityState } from "@/lib/quran-foundation/user";
import type { QfSyncResult } from "@/lib/quran-foundation/user-sync";
import { type useSettings } from "@/lib/settings/context";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred } from "../jest/async";

const mockDatabase = {
  getFirstAsync: jest.fn(async () => null),
  getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(() => {
    throw new Error("Database write forbidden in QF settings fixture");
  }),
};
const mockUnexpected = jest.fn((...args: unknown[]) => {
  throw new Error(`Unexpected remote, auth, OAuth, or navigation call: ${args.map(String).join(", ")}`);
});
const mockPush = jest.fn((...args: unknown[]): unknown => mockUnexpected(...args));
const mockBeginQfOAuthConnection = jest.fn(async (...args: unknown[]): Promise<unknown> => mockUnexpected(...args));
const mockCompleteQfOAuthConnection = jest.fn();
const mockDisconnectQfUser = jest.fn(async (...args: unknown[]): Promise<unknown> => mockUnexpected(...args));
const mockUser = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "synthetic@example.invalid",
  aud: "authenticated",
  created_at: "2026-01-01T00:00:00.000Z",
  app_metadata: {},
  user_metadata: {},
};
const mockOtherUser = { ...mockUser, id: "00000000-0000-4000-8000-000000000002" };
let mockCurrentUser: typeof mockUser = mockUser;
const mockManualResult: QfSyncResult = { status: "synced", pushed: 1, pulled: 2 };
const mockCallbackResult: QfSyncResult = { status: "synced", pushed: 1, pulled: 2 };
const mockFullQfUserSync = jest.fn(async (_db: SQLiteDatabase): Promise<QfSyncResult> => mockManualResult);
const mockRunInitialQfUserSync = jest.fn(async (_db: SQLiteDatabase): Promise<QfSyncResult> => mockCallbackResult);
type RouteParams = Record<string, string | undefined>;
let mockParams: RouteParams = { category: "account" };
const mockSetParams = jest.fn((patch: RouteParams) => void (mockParams = { ...mockParams, ...patch }));
const mockReplace = jest.fn(({ pathname, params }: { pathname: string; params: RouteParams }) => {
  if (pathname !== "/settings") return mockUnexpected(pathname);
  mockParams = params;
});
const mockRouter = { push: mockPush, setParams: mockSetParams, replace: mockReplace };
const mockSettings: Partial<ReturnType<typeof useSettings>> = {};
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("@/components/habit/PracticeSettingsGate", () => ({
  PracticeSettingsGate: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/engagement/links-load", () => ({ linksEnabled: async () => false }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => ({ ...actual.useSettings(), ...mockSettings }) };
});
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn() }));
jest.mock("@/lib/auth/config", () => ({ isEmailAuthFlowsEnabled: () => false }));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: Object.assign(
    () => ({ user: mockCurrentUser, profile: null, isLoading: false, signOut: mockUnexpected }),
    { getState: () => ({ user: mockCurrentUser }) },
  ),
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabase: new Proxy({}, { get: () => mockUnexpected }),
}));
jest.mock("@/lib/quran-foundation/config", () => {
  const actual = jest.requireActual<typeof import("@/lib/quran-foundation/config")>("@/lib/quran-foundation/config");
  return { ...actual, isQfContentEnabled: () => false, isQfSyncEnabled: () => true };
});
jest.mock("@/lib/quran-foundation/user", () => ({
  beginQfOAuthConnection: (...args: unknown[]) => mockBeginQfOAuthConnection(...args),
  completeQfOAuthConnection: (...args: unknown[]) => mockCompleteQfOAuthConnection(...args),
  disconnectQfUser: (...args: unknown[]) => mockDisconnectQfUser(...args),
  getQfConnectionStatus: jest.fn(),
  getQfLinkedIdentityState: jest.fn((...args: unknown[]) => mockUnexpected(...args)),
}));
jest.mock("@/lib/quran-foundation/user-sync", () => ({
  fullQfUserSync: (...args: unknown[]) => mockFullQfUserSync(...(args as [SQLiteDatabase])),
  runInitialQfUserSync: (...args: unknown[]) => mockRunInitialQfUserSync(...(args as [SQLiteDatabase])),
}));
jest.mock("@/components/profile/ProfileIdentity", () => ({ ProfileIdentity: () => null }));
jest.mock("@/components/settings/TafsirSourcePicker", () => ({ TafsirSourcePicker: () => null }));
jest.mock("@/components/settings/TranslationLanguagePicker", () => ({ TranslationLanguagePicker: () => null }));
jest.mock("@/components/settings/ReciterPicker", () => ({ ReciterPicker: () => null }));
jest.mock("@/components/settings/AccountSyncCard", () => ({ AccountSyncCard: () => null, lastSyncedLabel: () => "" }));
jest.mock("@/lib/fonts/loader", () => ({
  isQuranPageFontLoaded: () => true,
  loadQuranPageFont: (...args: unknown[]) => mockUnexpected(...args),
  quranPageFontName: () => "SyntheticFont",
  quranPageFontPaletteStyle: () => ({}),
  quranPageMarkerFontPaletteStyle: () => ({}),
}));

function Wrapper({ children }: React.PropsWithChildren) {
  const win = Dimensions.get("window");
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: win.width, height: win.height }, insets: { top: 0, left: 0, bottom: 0, right: 0 } }}>
      <OperationNoticeProvider ready={true}>
        <DirectionProvider dir={mockSettings.isRTL ? "rtl" : "ltr"}>{children}</DirectionProvider>
      </OperationNoticeProvider>
    </SafeAreaProvider>
  );
}
function configure(language: "en" | "ar", qf?: "connected") {
  Object.assign(mockSettings, { uiLanguage: language, isRTL: language === "ar", isDark: false });
  mockParams = qf ? { category: "account", qf } : { category: "account" };
  const screen = { width: 390, height: 844, scale: 1, fontScale: 1 };
  Dimensions.set({ window: screen, screen });
  jest.replaceProperty(I18nManager, "isRTL", language === "ar");
}
async function openSettings() {
  const view = render(<SettingsScreen />, { wrapper: Wrapper });
  await act(async () => {});
  return view;
}

type Outcome = "failed" | "needs_reauth" | "synced";
function expectMessageOutcome(view: Awaited<ReturnType<typeof openSettings>>, language: "en" | "ar", status: Outcome) {
  const l = strings[language];
  expect(view.getByText(status === "failed" ? l.qfSyncFailed : status === "needs_reauth" ? l.qfNeedsReauth : l.qfSyncComplete)).toBeTruthy();
  expect(view.queryByText(status === "synced" ? l.qfSyncFailed : l.qfSyncComplete)).toBeNull();
  expect(view.queryByText(l.qfFinishConnection)).toBeNull();
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = mockUser;
  mockParams = { category: "account" };
  mockManualResult.status = "synced";
  mockCallbackResult.status = "synced";
  jest.mocked(getQfConnectionStatus).mockReset().mockResolvedValue({ ok: true, status: "connected" });
  mockDatabase.getFirstAsync.mockResolvedValue(null);
  mockDatabase.getAllAsync.mockResolvedValue([]);
  mockDatabase.runAsync.mockImplementation(() => {
    throw new Error("Database write forbidden in QF settings fixture");
  });
  if (typeof globalThis.fetch === "function")
    jest.spyOn(globalThis, "fetch").mockImplementation(() => mockUnexpected("fetch") as never);
});
afterEach(() => {
  try {
    cleanup();
    expect(mockUnexpected).not.toHaveBeenCalled();
    expect(mockDatabase.runAsync).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  }
});

describe("QF sync & connection settings", () => {
  it.each(
    (["en", "ar"] as const).flatMap((language) =>
      (["failed", "needs_reauth", "synced"] as const).map((status) => ({ language, status })),
    ),
  )("manual QF sync $language/$status shows localized outcome and calls manual sync only", async ({ language, status }) => {
    configure(language);
    mockManualResult.status = status;
    const view = await openSettings();
    const btn = await view.findByRole("button", { name: strings[language].qfManualSync });
    await act(async () => fireEvent.press(btn));
    expect(mockFullQfUserSync).toHaveBeenCalledTimes(1);
    expect(mockFullQfUserSync).toHaveBeenCalledWith(mockDatabase);
    expect(mockRunInitialQfUserSync).not.toHaveBeenCalled();
    expectMessageOutcome(view, language, status);
  });

  it.each(
    (["en", "ar"] as const).flatMap((language) =>
      (["failed", "needs_reauth"] as const).map((status) => ({ language, status })),
    ),
  )("QF callback sync $language/$status shows localized outcome and calls initial sync only", async ({ language, status }) => {
    configure(language, "connected");
    mockCallbackResult.status = status;
    const view = await openSettings();
    await waitFor(() => expect(mockRunInitialQfUserSync).toHaveBeenCalledTimes(1));
    expect(mockRunInitialQfUserSync).toHaveBeenCalledWith(mockDatabase);
    expect(mockFullQfUserSync).not.toHaveBeenCalled();
    await waitFor(() => expectMessageOutcome(view, language, status));
  });

  it("disables sync/disconnect while manual sync runs, consumes callback error once, and completes initial sync after param clear", async () => {
    configure("en");
    const syncGate = deferred<QfSyncResult>();
    mockFullQfUserSync.mockImplementationOnce(() => syncGate.promise);
    const v1 = await openSettings(),
      syncBtn = v1.getByRole("button", { name: strings.en.qfManualSync });
    fireEvent.press(syncBtn);
    expect(syncBtn).toBeDisabled();
    expect(v1.getByRole("button", { name: strings.en.qfDisconnect })).toBeDisabled();
    fireEvent.press(syncBtn);
    expect(mockFullQfUserSync).toHaveBeenCalledTimes(1);
    await act(async () => syncGate.resolve(mockManualResult));
    expect(syncBtn).toBeEnabled();
    expect(v1.getByRole("button", { name: strings.en.qfDisconnect })).toBeEnabled();
    v1.unmount();

    mockReplace.mockClear();
    configure("en");
    mockParams = { qf_error: "Synthetic denial" };
    const v2 = await openSettings();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockParams).toStrictEqual({ category: "account" });
    v2.rerender(<SettingsScreen />);
    expect(v2.getByText("Synthetic denial")).toBeTruthy();
    fireEvent.press(v2.getByText(strings.en.settingsCategoryGeneral));
    v2.rerender(<SettingsScreen />);
    fireEvent.press(v2.getByText(strings.en.settingsCategoryAccount));
    v2.unmount();
    const v2Refreshed = await openSettings();
    expect(v2Refreshed.queryByText("Synthetic denial")).toBeNull();
    expect(mockRunInitialQfUserSync).not.toHaveBeenCalled();
    v2Refreshed.unmount();

    mockReplace.mockClear();
    configure("en", "connected");
    const initGate = deferred<QfSyncResult>();
    mockRunInitialQfUserSync.mockImplementationOnce(() => initGate.promise);
    const v3 = await openSettings();
    expect(mockParams).toStrictEqual({ category: "account" });
    v3.rerender(<SettingsScreen />);
    await act(async () => initGate.resolve(mockCallbackResult));
    expect(v3.getByText(strings.en.qfSyncComplete)).toBeTruthy();
    expect(mockRunInitialQfUserSync).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  describe.each(["en", "ar"] as const)("disconnect, account switches, and native connect in %s", (language) => {
    it.each(["needs_reauth", "offline"] as const)("reconciles disconnect refusal when status reports %s", async (status) => {
      configure(language);
      const l = strings[language],
        gate = deferred<unknown>();
      mockDisconnectQfUser.mockImplementationOnce(() => gate.promise);
      const view = await openSettings();
      fireEvent.press(await view.findByLabelText(l.qfDisconnect));
      expect(view.getAllByText(l.qfDisconnected).length).toBeGreaterThan(0);
      expect(view.queryByText(l.qfManualSync)).toBeNull();
      jest
        .mocked(getQfConnectionStatus)
        .mockResolvedValueOnce(
          status === "offline" ? { ok: false, code: "upstream", message: "Synthetic offline" } : { ok: true, status },
        );
      await act(async () => gate.resolve({ ok: false, code: "forbidden", message: "Synthetic refusal" }));
      expect(getQfConnectionStatus).toHaveBeenCalledTimes(2);
      expect(view.getByText(l.qfDisconnectFailed)).toBeTruthy();
      expect(view.getByText(status === "offline" ? l.qfConnected : l.qfNeedsReauth)).toBeTruthy();
      expect(view.getByRole("button", { name: status === "offline" ? l.qfManualSync : l.qfReconnect })).toBeEnabled();
    });

    it("ignores stale disconnect/connection status and clears sync messages & OAuth return on account switch", async () => {
      const l = strings[language];
      type Status = Awaited<ReturnType<typeof getQfConnectionStatus>>;

      configure(language);
      const v1 = await openSettings(),
        refusalGate = deferred<Status>();
      mockDisconnectQfUser.mockResolvedValueOnce({ ok: false, code: "forbidden", message: "Synthetic refusal" });
      jest.mocked(getQfConnectionStatus).mockImplementationOnce(() => refusalGate.promise);
      await act(async () => {
        fireEvent.press(v1.getByLabelText(l.qfDisconnect));
      });
      mockCurrentUser = mockOtherUser;
      jest.mocked(getQfConnectionStatus).mockResolvedValueOnce({ ok: true, status: "disconnected" });
      jest.mocked(getQfLinkedIdentityState).mockResolvedValueOnce({ linked: false });
      v1.rerender(<SettingsScreen />);
      await act(async () => refusalGate.resolve({ ok: true, status: "needs_reauth" }));
      expect(v1.getByText(l.qfConnect)).toBeTruthy();
      expect(v1.queryByText(l.qfDisconnectFailed)).toBeNull();
      expect(v1.queryByText(l.qfReconnect)).toBeNull();
      v1.unmount();

      mockCurrentUser = mockUser;
      configure(language);
      const oldStatus = deferred<Status>();
      jest.mocked(getQfConnectionStatus).mockReset().mockImplementationOnce(() => oldStatus.promise);
      jest.mocked(getQfConnectionStatus).mockResolvedValueOnce({ ok: true, status: "disconnected" });
      jest.mocked(getQfLinkedIdentityState).mockResolvedValueOnce({ linked: false } as never);
      const v2 = await openSettings();
      mockCurrentUser = mockOtherUser;
      v2.rerender(<SettingsScreen />);
      await waitFor(() => expect(v2.getByText(l.qfConnect)).toBeTruthy());
      await act(async () => oldStatus.resolve({ ok: true, status: "connected" }));
      expect(v2.queryByText(l.qfManualSync)).toBeNull();
      expect(v2.queryByText(l.qfConnected)).toBeNull();
      expect(v2.getByText(l.qfConnect)).toBeTruthy();
      v2.unmount();

      mockCurrentUser = mockUser;
      jest.mocked(getQfConnectionStatus).mockReset().mockResolvedValue({ ok: true, status: "connected" });
      configure(language);
      const v3 = await openSettings();
      await act(async () => fireEvent.press(await v3.findByText(l.qfManualSync)));
      expect(v3.getByText(l.qfSyncComplete)).toBeTruthy();
      mockCurrentUser = mockOtherUser;
      await act(async () => v3.rerender(<SettingsScreen />));
      expect(v3.queryByText(l.qfSyncComplete)).toBeNull();
      v3.unmount();

      mockCurrentUser = mockUser;
      mockRunInitialQfUserSync.mockClear();
      configure(language, "connected");
      mockCallbackResult.status = "failed";
      const v4 = await openSettings();
      await waitFor(() => expect(mockRunInitialQfUserSync).toHaveBeenCalledTimes(1));
      mockCurrentUser = mockOtherUser;
      await act(async () => v4.rerender(<SettingsScreen />));
      expect(mockRunInitialQfUserSync).toHaveBeenCalledTimes(1);
      expect(v4.queryByText(l.qfSyncFailed)).toBeNull();
      expect(v4.queryByText(l.qfFinishConnection)).toBeNull();
    });

    it("routes native App Link success to callback route and clears pending state on cancel", async () => {
      const redirectUri = "https://hafizquran.app/auth/qf-app-callback",
        authUrl = "https://oauth.example.invalid/authorize?client=synthetic",
        l = strings[language];
      const runConnect = async (result: WebBrowser.WebBrowserAuthSessionResult) => {
        configure(language);
        jest.mocked(getQfConnectionStatus).mockResolvedValueOnce({ ok: true, status: "disconnected" });
        jest.mocked(getQfLinkedIdentityState).mockResolvedValueOnce({ linked: false } as never);
        mockBeginQfOAuthConnection.mockResolvedValueOnce({ ok: true, authorizationUrl: authUrl, expiresAt: "2026-01-01T00:10:00.000Z" });
        jest.mocked(WebBrowser.openAuthSessionAsync).mockResolvedValueOnce(result);
        const view = await openSettings();
        await act(async () => fireEvent.press(await view.findByRole("button", { name: l.qfConnect })));
        expect(mockBeginQfOAuthConnection).toHaveBeenCalledWith(redirectUri, "/settings");
        expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalledWith(authUrl, redirectUri);
        return view;
      };

      mockPush.mockImplementationOnce(() => undefined);
      const vOk = await runConnect({ type: "success", url: `${redirectUri}?code=synthetic-code&state=synthetic%3Dstate` });
      expect(mockPush).toHaveBeenCalledWith({ pathname: "/auth/qf-callback", params: { code: "synthetic-code", state: "synthetic=state" } });
      vOk.unmount();

      mockPush.mockClear();
      const vCancel = await runConnect({ type: "cancel" as WebBrowser.WebBrowserResultType });
      expect(mockPush).not.toHaveBeenCalled();
      expect(vCancel.queryByText(l.qfConnectionStarted)).toBeNull();
      expect(vCancel.queryByText(l.qfConnectionFailed)).toBeNull();
      expect(vCancel.getByText(l.qfConnect)).toBeTruthy();
    });
  });
});

describe("Quran Foundation callback routes", () => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  beforeEach(() => {
    configure("en");
    jest.replaceProperty(Platform, "OS", "web");
    Object.defineProperty(globalThis, "location", { value: { origin: "https://hafizquran.app" }, configurable: true });
    Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => null }, configurable: true });
    mockParams = { code: "synthetic-code", state: "synthetic-state" };
    mockReplace.mockReset();
    mockCompleteQfOAuthConnection.mockReset().mockResolvedValue({ ok: true });
  });
  afterEach(() => {
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
    if (originalLocalStorage) Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });

  it.each([
    ["website", QfCallbackScreen, "https://hafizquran.app/auth/qf-callback"],
    ["app", QfAppCallbackScreen, "https://hafizquran.app/auth/qf-app-callback"],
  ] as const)("completes %s callback with its own redirect URI", async (_name, Screen, redirectUri) => {
    render(<Screen />, { wrapper: Wrapper });
    await act(async () => {});
    expect(mockCompleteQfOAuthConnection).toHaveBeenCalledWith("synthetic-code", "synthetic-state", redirectUri);
    expect(mockReplace).toHaveBeenCalledWith({ pathname: "/settings", params: { category: "account", qf: "connected" } });
  });

  it.each([
    ["missing parameters", {}, "Quran Foundation connection failed"],
    ["provider denial", { error: "access_denied", error_description: "Synthetic denial" }, "Synthetic denial"],
    ["control-char and oversized denial", { error: "access_denied", error_description: `Bad\r\n${"x".repeat(250)}` }, `Bad  ${"x".repeat(195)}`],
    ["failed completion", { code: "invalid", state: "synthetic" }, "Synthetic completion failure"],
  ] as const)("returns %s to Account category", async (_name, params, expected) => {
    mockParams = { ...params };
    mockCompleteQfOAuthConnection.mockResolvedValue({ ok: false, message: "Synthetic completion failure" });
    render(<QfCallbackScreen />, { wrapper: Wrapper });
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith({ pathname: "/settings", params: { category: "account", qf_error: expected } });
  });
});
