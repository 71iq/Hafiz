import fs from "node:fs";
import path from "node:path";
import React from "react";
import { I18nManager, Linking, Platform, Text } from "react-native";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react-native";
import { NavigationContainer, NavigationIndependentTree, NavigationRouteContext } from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { router, type Href } from "expo-router";
import LegacyVocabularyRedirect from "@/app/flashcards/vocab";
import { DATABASE_SLOW_HINT_MS, LoadingScreen, importStageLabelKey } from "@/components/LoadingScreen";
import { AppNavigation } from "@/components/ui/AppNavigation";
import { ErrorBoundary, SUPPORT_CONTACT_URL } from "@/components/ui/ErrorBoundary";
import type { AppDatabase } from "@/lib/database/types";
import { subscribeSessionSettled } from "@/lib/engagement/session-end-hold";
import { MEANINGS_DECK_ID } from "@/lib/fsrs/queries";
import { strings } from "@/lib/i18n/strings";
import { useAppLanguage } from "@/lib/i18n/useStrings";
import { documentTitleFor } from "@/lib/navigation/document-title";
import {
  openEntryRoute,
  opensFocusedScreen,
  resetEntryRouteForTests,
  rootStackOf,
  useSessionLeaveState,
  type SessionLeaveState,
} from "@/lib/navigation/entry-route";
import {
  consumeSearchRequest,
  isSearchShortcut,
  requestSearch,
  usePendingSearchRequest,
} from "@/lib/navigation/search-launcher";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";
import { resetUiBootstrapForTests } from "@/lib/settings/ui-bootstrap";
import { deferred } from "../jest/async";
import { makeSettings, type MockSettings } from "../jest/settings";
import { expectSource, readSource } from "../jest/source-contract";

let mockSettings: MockSettings;
const mockRedirects: unknown[] = [];
const mockDatabaseAccess = jest.fn(() => {
  throw new Error("The legacy vocabulary route must redirect before touching the database");
});

jest.mock("react-native-reanimated", () => {
  const RN = require("react-native");
  const { ReduceMotion } = jest.requireActual("react-native-reanimated/src/commonTypes");
  return {
    __esModule: true,
    default: { View: RN.View, createAnimatedComponent: (component: unknown) => component },
    ReduceMotion,
    useSharedValue: (initial: number) => require("react").useRef({ value: initial }).current,
    useAnimatedStyle: (read: () => object) => read(),
    withTiming: (value: number) => value,
    withSpring: (value: number) => value,
  };
});
jest.mock("expo-router", () => ({
  router: { push: jest.fn(), navigate: jest.fn(), dismissTo: jest.fn(), replace: jest.fn() },
  Redirect: ({ href }: { href: unknown }) => {
    mockRedirects.push(href);
    return null;
  },
}));
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: () => ({ user: null, profile: null }) }));
jest.mock("@/lib/notifications/reminder-route", () => ({ resolveReminderHref: jest.fn() }));
jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDatabaseAccess(),
  useDatabaseStatus: () => mockDatabaseAccess(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockRedirects.length = 0;
  mockSettings = makeSettings();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  resetUiBootstrapForTests();
});

describe("navigation shell, titles, search launcher, loading, and scoped errors", () => {
  it("shows Home, Mushaf, Progress and Settings in order on phones (<768px) and formats browser titles", () => {
    const Tabs = createBottomTabNavigator();
    const names = ["home", "mushaf", "leaderboard", "progress", "settings", "reflection-feed"];
    const Screen = () => <Text>screen</Text>;
    jest.spyOn(require("react-native"), "useWindowDimensions").mockReturnValue({ width: 320, height: 700, scale: 1, fontScale: 1 });
    const view = render(
      <NavigationIndependentTree>
        <NavigationContainer>
          <Tabs.Navigator screenOptions={{ headerShown: false }} tabBar={(props) => <AppNavigation {...props} />}>
            {names.map((name) => <Tabs.Screen key={name} name={name} component={Screen} options={{ title: `T-${name}` }} />)}
          </Tabs.Navigator>
        </NavigationContainer>
      </NavigationIndependentTree>,
    );
    expect(view.getAllByText(/^T-/).map((n) => n.props.children as string)).toEqual(["T-home", "T-mushaf", "T-progress", "T-settings"]);
    expect(view.getAllByRole("button")).toHaveLength(4);

    expect(documentTitleFor("/mushaf", strings.en)).toBe("Mushaf | Hafiz");
    expect(documentTitleFor("/progress", strings.en)).toBe("Progress | Hafiz");
    expect(documentTitleFor("/mushaf", strings.ar)).toBe(`${strings.ar.tabMushaf} | ${strings.ar.appName}`);
    expect(documentTitleFor("/", strings.ar)).toBe(strings.ar.appName);
    expect(documentTitleFor("/unknown", strings.en)).toBe("Hafiz");
    expect(documentTitleFor("/halaqa", strings.en)).toBe("Hafiz");
  });

  it("delivers pending search requests once, notifies subscribers, and matches shortcuts outside editing", () => {
    const first = requestSearch("  الرحمن ");
    const second = requestSearch("2:255");
    expect(consumeSearchRequest(first.id)).toBeNull();
    expect(consumeSearchRequest(second.id)).toEqual({ id: second.id, query: "2:255" });
    expect(consumeSearchRequest(second.id)).toBeNull();

    const seen: (string | null)[] = [];
    function Probe() {
      seen.push(usePendingSearchRequest()?.query ?? null);
      return null;
    }
    render(<Probe />);
    act(() => { requestSearch("light"); });
    expect(seen.at(-1)).toBe("light");
    const pending = requestSearch("x");
    act(() => { consumeSearchRequest(pending.id); });
    expect(seen.at(-1)).toBeNull();

    const key = (overrides: Record<string, unknown>) =>
      ({ key: "k", ctrlKey: false, metaKey: false, altKey: false, isComposing: false, defaultPrevented: false, target: { tagName: "DIV" }, ...overrides }) as unknown as KeyboardEvent;
    expect(isSearchShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSearchShortcut(key({ metaKey: true, key: "K" }))).toBe(true);
    expect(isSearchShortcut(key({ key: "/" }))).toBe(true);
    expect(isSearchShortcut(key({ key: "/", ctrlKey: true }))).toBe(false);
    expect(isSearchShortcut(key({ key: "k" }))).toBe(false);
    expect(isSearchShortcut(key({ ctrlKey: true, target: { tagName: "INPUT" } }))).toBe(false);
    expect(isSearchShortcut(key({ key: "/", target: { tagName: "DIV", isContentEditable: true } }))).toBe(false);
    expect(isSearchShortcut(key({ ctrlKey: true, isComposing: true }))).toBe(false);
    expect(isSearchShortcut(key({ ctrlKey: true, defaultPrevented: true }))).toBe(false);
  });

  it("labels startup import stages, shows slow hint after 10s, and hides progress during onboarding lookup", () => {
    expect(importStageLabelKey(null)).toBe("databaseStageSchema");
    expect(importStageLabelKey({ step: "Surahs", current: 1, total: 22 })).toBe("databaseStageText");
    expect(importStageLabelKey({ step: "Tafsir", current: 5, total: 22 })).toBe("databaseStageTafsir");
    expect(importStageLabelKey({ step: "Page Map", current: 9, total: 22 })).toBe("databaseStageWords");
    expect(importStageLabelKey({ step: "Complete", current: 22, total: 22 })).toBe("databaseStageFinish");

    resetUiBootstrapForTests({ version: 1, language: "en", theme: "system" });
    jest.useFakeTimers();
    const view = render(<LoadingScreen progress={{ step: "Surahs", current: 1, total: 22 }} />);
    expect(view.getByText(strings.en.appName)).toBeTruthy();
    expect(view.getByText(strings.en.databaseStageText)).toBeTruthy();
    act(() => jest.advanceTimersByTime(DATABASE_SLOW_HINT_MS - 1));
    expect(view.queryByText(strings.en.databaseSlowHint)).toBeNull();
    act(() => jest.advanceTimersByTime(1));
    expect(view.getByText(strings.en.databaseSlowHint)).toBeTruthy();
    view.unmount();

    const onboarding = render(<LoadingScreen progress={null} showProgress={false} />);
    act(() => jest.advanceTimersByTime(DATABASE_SLOW_HINT_MS));
    expect(onboarding.queryByText(strings.en.databaseStageSchema)).toBeNull();
    expect(onboarding.queryByText(strings.en.databaseSlowHint)).toBeNull();
    expect(onboarding.getByText(strings.en.appName)).toBeTruthy();
  });

  it("offers Retry, Go Home, and support link on full fallback and compact card without Home for sections", () => {
    let shouldThrow = true;
    function Broken() {
      if (shouldThrow) throw new Error("isolated crash");
      return <Text>recovered</Text>;
    }
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);

    const full = render(<ErrorBoundary section="test"><Broken /></ErrorBoundary>);
    fireEvent.press(full.getByText(strings.en.errorReportProblem));
    expect(open).toHaveBeenCalledWith(SUPPORT_CONTACT_URL);
    shouldThrow = false;
    fireEvent.press(full.getByText(strings.en.errorGoHome));
    expect(router.replace).toHaveBeenCalledWith("/");
    expect(full.getByText("recovered")).toBeTruthy();
    full.unmount();

    shouldThrow = true;
    const section = render(<ErrorBoundary section="sheet" variant="section" showHome={false}><Broken /></ErrorBoundary>);
    expect(section.getByText(strings.en.errorSectionTitle)).toBeTruthy();
    expect(section.queryByText(strings.en.errorGoHome)).toBeNull();
    shouldThrow = false;
    fireEvent.press(section.getByText(strings.en.errorTryAgain));
    expect(section.getByText("recovered")).toBeTruthy();
  });
});

describe("entry route rules (SPEC 3.9)", () => {
  const db = {} as AppDatabase;
  const DAILY = { pathname: "/flashcards/session", params: { scope: "daily" } } as const;
  const tabs = { key: "tabs-1", name: "(tabs)" };
  const daily = { key: "session-1", name: "flashcards/session", params: { scope: "daily" } };
  const review = { key: "review-1", name: "hifz/review", params: {} };
  const stack = (...routes: { key: string; name: string; params?: object }[]) => ({ key: "root", index: routes.length - 1, routes });
  const container = (state: ReturnType<typeof stack>) => () => ({ index: 0, routes: [{ key: "expo-root", name: "__root", state }] });

  function publish(route: { key: string; name: string }, state: SessionLeaveState) {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <NavigationRouteContext.Provider value={route as never}>{children}</NavigationRouteContext.Provider>
    );
    return renderHook(({ value }: { value: SessionLeaveState }) => useSessionLeaveState(value), {
      wrapper,
      initialProps: { value: state },
    });
  }

  beforeEach(() => {
    resetEntryRouteForTests();
    jest.mocked(resolveReminderHref).mockResolvedValue(DAILY);
  });

  it("opens steps from tabs, navigates for Home, never interrupts setup/onboarding, and dismisses other pushed screens", async () => {
    await openEntryRoute(db, "wird", { pathname: "/home", getRootState: container(stack(tabs)) });
    expect(router.push).toHaveBeenCalledWith(DAILY);
    jest.mocked(resolveReminderHref).mockResolvedValue("/(tabs)/home");
    await openEntryRoute(db, "home", { pathname: "/progress", getRootState: container(stack(tabs)) });
    expect(router.navigate).toHaveBeenCalledWith("/(tabs)/home");
    expect(router.push).toHaveBeenCalledTimes(1);

    for (const pathname of ["/onboarding", "/hifz/setup"]) {
      jest.mocked(resolveReminderHref).mockClear();
      await openEntryRoute(db, "wird", { pathname, getRootState: container(stack(tabs, { key: "x", name: pathname.slice(1) })) });
      expect(resolveReminderHref).not.toHaveBeenCalled();
    }

    const profile = { key: "profile-1", name: "profile/[id]" };
    jest.clearAllMocks();
    jest.mocked(resolveReminderHref).mockResolvedValue(DAILY);
    await openEntryRoute(db, "wird", { pathname: "/profile/1", getRootState: container(stack(tabs, profile)) });
    expect(router.dismissTo).toHaveBeenCalledWith("/(tabs)/home");
    expect(router.push).toHaveBeenCalledWith(DAILY);

    jest.clearAllMocks();
    jest.mocked(resolveReminderHref).mockResolvedValue("/(tabs)/home");
    await openEntryRoute(db, "home", { pathname: "/profile/1", getRootState: container(stack(tabs, profile)) });
    expect(router.dismissTo).toHaveBeenCalledWith("/(tabs)/home");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("protects working sessions, stays on matching fresh sessions, replaces ended/different sessions, and clears on unmount", async () => {
    const working = publish(daily, "working");
    await openEntryRoute(db, "wird", { pathname: "/flashcards/session", getRootState: container(stack(tabs, daily)) });
    expect(resolveReminderHref).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();

    working.rerender({ value: "fresh" });
    await openEntryRoute(db, "wird", { pathname: "/flashcards/session", getRootState: container(stack(tabs, daily)) });
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();

    jest.mocked(resolveReminderHref).mockResolvedValue("/hifz/review");
    await openEntryRoute(db, "wird", { pathname: "/flashcards/session", getRootState: container(stack(tabs, daily)) });
    expect(router.dismissTo).toHaveBeenCalledWith("/(tabs)/home");
    expect(router.push).toHaveBeenCalledWith("/hifz/review");

    jest.clearAllMocks();
    jest.mocked(resolveReminderHref).mockResolvedValue(DAILY);
    working.rerender({ value: "ended" });
    await openEntryRoute(db, "wird", { pathname: "/flashcards/session", getRootState: container(stack(tabs, daily)) });
    expect(router.dismissTo).toHaveBeenCalledWith("/(tabs)/home");
    expect(router.push).toHaveBeenCalledWith(DAILY);
    working.unmount();

    jest.clearAllMocks();
    const unmounted = publish(review, "working");
    unmounted.unmount();
    jest.mocked(resolveReminderHref).mockResolvedValue("/hifz/review");
    await openEntryRoute(db, "wird", { pathname: "/hifz/review", getRootState: container(stack(tabs, review)) });
    expect(router.push).toHaveBeenCalledWith("/hifz/review");
  });

  it("ignores overlapping taps, rechecks leave-state after async resolve, inspects stack/targets, and emits session settled (B3-FIX H1)", async () => {
    const firstHref = deferred<Href>();
    jest.mocked(resolveReminderHref).mockReturnValueOnce(firstHref.promise);
    const first = openEntryRoute(db, "wird", { pathname: "/home", getRootState: container(stack(tabs)) });
    await openEntryRoute(db, "wird", { pathname: "/home", getRootState: container(stack(tabs)) });
    firstHref.resolve(DAILY);
    await first;
    expect(resolveReminderHref).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledTimes(1);

    jest.clearAllMocks();
    const screen = publish(daily, "fresh");
    const nextHref = deferred<Href>();
    jest.mocked(resolveReminderHref).mockReturnValueOnce(nextHref.promise);
    const tap = openEntryRoute(db, "wird", { pathname: "/flashcards/session", getRootState: container(stack(tabs, daily)) });
    screen.rerender({ value: "working" });
    nextHref.resolve("/hifz/review");
    await tap;
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    screen.unmount();

    const appStack = stack(tabs, daily);
    expect(rootStackOf(container(appStack)())).toBe(appStack);
    expect(rootStackOf(appStack)).toBe(appStack);
    expect(rootStackOf(undefined)).toBeUndefined();

    expect(opensFocusedScreen(DAILY, daily)).toBe(true);
    expect(opensFocusedScreen(DAILY, { key: "s", name: "flashcards/session", params: {} })).toBe(true);
    expect(opensFocusedScreen(DAILY, { key: "s", name: "flashcards/session", params: { deckId: "meanings" } })).toBe(false);
    expect(opensFocusedScreen("/hifz/review", review)).toBe(true);
    expect(opensFocusedScreen({ pathname: "/hifz/review", params: { mode: "welcome_back" } }, review)).toBe(false);
    expect(opensFocusedScreen("/hifz/memorize", review)).toBe(false);

    const settled = jest.fn();
    const stop = subscribeSessionSettled(settled);
    const view = publish(review, "working");
    expect(settled).not.toHaveBeenCalled();
    view.rerender({ value: "ended" });
    expect(settled).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("/flashcards/vocab legacy route", () => {
  it("redirects immediately to meanings deck without touching the database or retired legacy queries", () => {
    render(<LegacyVocabularyRedirect />);
    expect(mockRedirects).toEqual([{ pathname: "/flashcards/session", params: { deckId: MEANINGS_DECK_ID } }]);
    expect(MEANINGS_DECK_ID).toBe("meanings");
    expect(mockDatabaseAccess).not.toHaveBeenCalled();
    expectSource(readSource("app/flashcards/vocab.tsx"), {
      notContain: [/vocab_cards\s*(SET|WHERE)|useDatabase|loadReviewQueue|DELETE FROM/],
    });
    expect(fs.existsSync(path.join(process.cwd(), "lib/vocab/queries.ts"))).toBe(false);
  });
});

describe("useAppLanguage on native", () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
  });

  it.each([
    { app: "ar", deviceRTL: false },
    { app: "en", deviceRTL: true },
  ] as const)("follows the $app app language on a phone with isRTL=$deviceRTL", ({ app, deviceRTL }) => {
    jest.replaceProperty(I18nManager, "isRTL", deviceRTL);
    mockSettings = makeSettings({ uiLanguage: app, isLoaded: true });
    expect(renderHook(() => useAppLanguage()).result.current).toBe(app);
  });

  it.each([
    { locale: "ar-SA", expected: "ar" },
    { locale: "en-US", expected: "en" },
  ] as const)("uses the device language $locale until settings load", ({ locale, expected }) => {
    const RealDateTimeFormat = Intl.DateTimeFormat;
    jest.spyOn(Intl, "DateTimeFormat").mockImplementation(((...args: ConstructorParameters<typeof Intl.DateTimeFormat>) => {
      const formatter = new RealDateTimeFormat(...args);
      const resolved = formatter.resolvedOptions();
      return { ...formatter, resolvedOptions: () => ({ ...resolved, locale }) } as Intl.DateTimeFormat;
    }) as unknown as typeof Intl.DateTimeFormat);
    mockSettings = makeSettings({ uiLanguage: "en", isLoaded: false });
    expect(renderHook(() => useAppLanguage()).result.current).toBe(expected);
  });
});
