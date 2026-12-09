import React from "react";
import { Pressable, Text } from "react-native";
import { Stack, Tabs, router, useNavigation } from "expo-router";
import { act, cleanup, fireEvent, renderRouter, screen } from "expo-router/testing-library";
import OpenDeepLink from "@/app/open";
import { consumePendingDeepLink } from "@/lib/deep-link";
import { strings } from "@/lib/i18n/strings";
import { resetEntryRouteForTests, useSessionLeaveState, type SessionLeaveState } from "@/lib/navigation/entry-route";
import { useOpenMushaf } from "@/lib/navigation/open-mushaf";
import { returnToTabs } from "@/lib/navigation/return-to-tabs";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";
import { redirectWidgetTapPath, resetWidgetTapsForTests, useWidgetTaps } from "@/lib/widget/tap";

jest.mock("@/lib/database/provider", () => ({
  useDatabaseStatus: () => ({ db: { name: "router-fixture" }, isReady: true }),
}));
jest.mock("@/lib/notifications/reminder-route", () => ({ resolveReminderHref: jest.fn() }));
jest.mock("@/lib/widget/platform", () => ({ widgetPlatform: { supported: false } }));

type RouteState = { name: string; state?: RouteState; routes?: RouteState[] };
const rootRouteNames = (app: ReturnType<typeof renderRouter>) =>
  (((app.getRouterState() as unknown as RouteState).routes?.[0]?.state?.routes) ?? []).map((route) => route.name);

afterEach(() => {
  cleanup();
  consumePendingDeepLink();
});

describe("widget taps against the real router (SPEC 3.9)", () => {
  const DAILY = { pathname: "/flashcards/session", params: { scope: "daily" } } as const;
  let mockSessionState: SessionLeaveState = "fresh";

  function SessionScreen() {
    useSessionLeaveState(mockSessionState);
    return <Text>Session screen</Text>;
  }
  function TapListener() {
    useWidgetTaps();
    return null;
  }
  const renderApp = () =>
    renderRouter(
      {
        _layout: () => (
          <>
            <Stack screenOptions={{ headerShown: false }} />
            <TapListener />
          </>
        ),
        "(tabs)/_layout": () => <Tabs />,
        "(tabs)/home": () => <Text>Home screen</Text>,
        "flashcards/session": SessionScreen,
        "hifz/review": () => <Text>Review screen</Text>,
        profile: () => <Text>Profile screen</Text>,
      },
      { initialUrl: "/home" },
    );
  async function openSession(state: SessionLeaveState) {
    mockSessionState = state;
    act(() => router.push(DAILY));
    await act(async () => {});
  }
  async function tapWidget() {
    await act(async () => { redirectWidgetTapPath("hafiz://widget?to=wird", false); });
    await act(async () => {});
  }

  beforeEach(() => {
    jest.clearAllMocks();
    resetEntryRouteForTests();
    resetWidgetTapsForTests();
    jest.mocked(resolveReminderHref).mockResolvedValue("/hifz/review");
  });

  it("keeps a working session without resolving or stacking", async () => {
    const app = renderApp();
    await openSession("working");
    await tapWidget();
    expect(resolveReminderHref).not.toHaveBeenCalled();
    expect(rootRouteNames(app)).toEqual(["(tabs)", "flashcards/session"]);
    expect(screen.getByText("Session screen")).toBeTruthy();
  });

  it("stays on a matching fresh session", async () => {
    jest.mocked(resolveReminderHref).mockResolvedValue(DAILY);
    const app = renderApp();
    await openSession("fresh");
    await tapWidget();
    expect(resolveReminderHref).toHaveBeenCalledTimes(1);
    expect(rootRouteNames(app)).toEqual(["(tabs)", "flashcards/session"]);
  });

  it("replaces a finished session with the next step over the single tab tree", async () => {
    const app = renderApp();
    await openSession("ended");
    await tapWidget();
    expect(rootRouteNames(app)).toEqual(["(tabs)", "hifz/review"]);
    expect(screen.getByText("Review screen")).toBeTruthy();
  });

  it("replaces another pushed screen without stacking a second tab tree", async () => {
    const app = renderApp();
    act(() => router.push("/profile"));
    await act(async () => {});
    await tapWidget();
    expect(rootRouteNames(app)).toEqual(["(tabs)", "hifz/review"]);
  });

  it("opens the step over tabs and stays on Home when nothing is left", async () => {
    const app = renderApp();
    await tapWidget();
    expect(rootRouteNames(app)).toEqual(["(tabs)", "hifz/review"]);
    act(() => router.back());
    await act(async () => {});
    jest.mocked(resolveReminderHref).mockResolvedValue("/(tabs)/home");
    await tapWidget();
    expect(rootRouteNames(app)).toEqual(["(tabs)"]);
    expect(screen.getByText("Home screen")).toBeTruthy();
  });
});

describe("warm deep links, reader opening, session return, and strict link validation (RF-196 / C06)", () => {
  function OpenAyahButton({ label }: { label: string }) {
    const openMushaf = useOpenMushaf();
    return <Pressable onPress={() => openMushaf({ surah: 2, ayah: 255 })}><Text>{label}</Text></Pressable>;
  }
  function ReturnSessionScreen() {
    const navigation = useNavigation();
    return (
      <Pressable onPress={() => returnToTabs(navigation.getState(), "/(tabs)/home")}>
        <Text>Session screen</Text>
      </Pressable>
    );
  }
  const renderApp = (initialUrl: string) =>
    renderRouter(
      {
        _layout: () => <Stack screenOptions={{ headerShown: false }} />,
        "(tabs)/_layout": () => <Tabs />,
        "(tabs)/home": () => (<><Text>Home screen</Text><OpenAyahButton label="Open from home" /></>),
        "(tabs)/mushaf": () => <Text>Mushaf screen</Text>,
        "(tabs)/search": () => <Text>Search screen</Text>,
        open: OpenDeepLink,
        profile: () => <OpenAyahButton label="Open from profile" />,
        "flashcards/session": ReturnSessionScreen,
      },
      { initialUrl },
    );

  it("reuses the existing tab tree for repeated warm deep links from Home", async () => {
    const app = renderApp("/home");
    expect(rootRouteNames(app)).toEqual(["(tabs)"]);
    for (const [surah, ayah] of [[2, 255], [18, 10], [36, 1]]) {
      act(() => router.push(`/open?surah=${surah}&ayah=${ayah}`));
      await act(async () => {});
      expect(screen.getByText("Mushaf screen")).toBeTruthy();
      expect(rootRouteNames(app)).toEqual(["(tabs)"]);
      expect(consumePendingDeepLink()).toEqual({ surah, ayah });
    }
  });

  it("returns to the reader when already focused on mushaf", async () => {
    const app = renderApp("/mushaf");
    act(() => router.push("/open?surah=18&ayah=10"));
    await act(async () => {});
    expect(screen.getByText("Mushaf screen")).toBeTruthy();
    expect(rootRouteNames(app)).toEqual(["(tabs)"]);
    expect(consumePendingDeepLink()).toEqual({ surah: 18, ayah: 10 });
  });

  it("keeps a pushed review session underneath a warm deep link", async () => {
    const app = renderApp("/home");
    act(() => router.push("/flashcards/session"));
    await act(async () => {});
    act(() => router.push("/open?surah=2&ayah=255"));
    await act(async () => {});
    expect(screen.getByText("Mushaf screen")).toBeTruthy();
    expect(rootRouteNames(app)).toEqual(["(tabs)", "flashcards/session", "(tabs)"]);
    expect(consumePendingDeepLink()).toEqual({ surah: 2, ayah: 255 });
  });

  it.each([
    ["/open?surah=2&ayah=255", { surah: 2, ayah: 255 }],
    ["/open?surah=%D9%A2&ayah=%D9%A2%D9%A5%D9%A5", { surah: 2, ayah: 255 }],
    ["/open?surah=18&ayah=10", { surah: 18, ayah: 10 }],
  ])("opens %s cold and consumes the target once", async (url, expected) => {
    const app = renderApp(url);
    await act(async () => {});
    expect(screen.getByText("Mushaf screen")).toBeTruthy();
    expect(rootRouteNames(app)).toEqual(["(tabs)"]);
    expect(consumePendingDeepLink()).toEqual(expected);
    expect(consumePendingDeepLink()).toBeNull();
  });

  it("dismisses a screen above tabs when opening the reader from profile", async () => {
    const app = renderApp("/home");
    act(() => router.push("/profile"));
    await act(async () => {});
    expect(rootRouteNames(app)).toEqual(["(tabs)", "profile"]);
    fireEvent.press(screen.getByText("Open from profile"));
    await act(async () => {});
    expect(screen.getByText("Mushaf screen")).toBeTruthy();
    expect(rootRouteNames(app)).toEqual(["(tabs)"]);
    expect(consumePendingDeepLink()).toEqual({ surah: 2, ayah: 255 });
  });

  it("switches tab from home without stacking another tab tree", async () => {
    const app = renderApp("/home");
    fireEvent.press(screen.getByText("Open from home"));
    await act(async () => {});
    expect(screen.getByText("Mushaf screen")).toBeTruthy();
    expect(rootRouteNames(app)).toEqual(["(tabs)"]);
    expect(consumePendingDeepLink()).toEqual({ surah: 2, ayah: 255 });
  });

  it("returns cleanly from a pushed session to Home", async () => {
    const pushed = renderApp("/home");
    act(() => router.push("/flashcards/session"));
    await act(async () => {});
    fireEvent.press(screen.getByText("Session screen"));
    await act(async () => {});
    expect(screen.getByText("Home screen")).toBeTruthy();
    expect(rootRouteNames(pushed)).toEqual(["(tabs)"]);
    expect(router.canGoBack()).toBe(false);
  });

  it("returns cleanly from a cold session to Home", async () => {
    const cold = renderApp("/flashcards/session");
    await act(async () => {});
    fireEvent.press(screen.getByText("Session screen"));
    await act(async () => {});
    expect(screen.getByText("Home screen")).toBeTruthy();
    expect(rootRouteNames(cold)).toEqual(["(tabs)"]);
  });

  it("rejects 2:999 without clamping and offers Home recovery from invalid links", async () => {
    const app = renderApp("/home");
    act(() => router.push("/open?surah=2&ayah=999"));
    await act(async () => {});
    expect(screen.getByText(strings.en.openLinkInvalidTitle)).toBeTruthy();
    expect(screen.queryByText("Mushaf screen")).toBeNull();
    expect(consumePendingDeepLink()).toBeNull();
    expect(rootRouteNames(app)).toEqual(["(tabs)", "open"]);
    fireEvent.press(screen.getByText(strings.en.tabHome));
    await act(async () => {});
    expect(screen.getByText("Home screen")).toBeTruthy();
  });

  it.each([
    "/open?surah=0&ayah=1",
    "/open?surah=2",
    "/open?surah=115&ayah=1",
    "/open?surah=2&ayah=2.5",
    "/open?surah=-2&ayah=1",
    "/open?surah=2&ayah=255abc",
  ])("shows the invalid-link state for %s", async (url) => {
    renderApp(url);
    await act(async () => {});
    expect(screen.getByText(strings.en.openLinkInvalidTitle)).toBeTruthy();
    expect(consumePendingDeepLink()).toBeNull();
  });
});
