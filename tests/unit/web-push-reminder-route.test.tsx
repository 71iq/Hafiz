/**
 * GR1-05 (3.15): a tapped web push wird reminder opens /reminder, which resolves today's step on the
 * device through the shared reminder-route helper and replaces itself with it. An open tab is asked
 * to open the step through the same tap rules as a phone's notification or widget tap (REMIND-05,
 * openEntryRoute): onboarding, plan setup and a session under way keep their screen, and from a
 * pushed screen the step opens over the tabs so Back lands on Home.
 */
import React from "react";
import { Platform } from "react-native";
import { act, render, renderHook, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import ReminderRoute from "@/app/reminder";
import { resetEntryRouteForTests } from "@/lib/navigation/entry-route";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";
import { resetWebPushOpenForTests, useWebPushOpenRequests } from "@/lib/notifications/use-web-push";
import { webPushPlatform } from "@/lib/notifications/web-push-platform";

const mockReplace = jest.fn();
let mockPathname = "/home";
let mockRootState: unknown;
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  router: { push: jest.fn(), navigate: jest.fn(), dismissTo: jest.fn(), replace: jest.fn() },
  usePathname: () => mockPathname,
  useRootNavigationState: () => ({ key: "root-nav" }),
  useNavigationContainerRef: () => ({ getRootState: () => mockRootState }),
}));
const mockDb = {};
let mockReady = true;
jest.mock("@/lib/database/provider", () => ({
  useDatabaseStatus: () => ({ db: mockDb, isReady: mockReady, progress: null, error: null }),
}));
jest.mock("@/components/LoadingScreen", () => ({ LoadingScreen: () => null }));
jest.mock("@/lib/notifications/reminder-route", () => ({ resolveReminderHref: jest.fn() }));
jest.mock("@/lib/notifications/web-push-platform", () => ({
  webPushPlatform: { onOpenRequest: jest.fn() },
}));

const REVIEW = { pathname: "/hifz/review" } as const;
const tabs = { key: "tabs-1", name: "(tabs)" };
/** The navigation container as Expo Router builds it: the app's root Stack inside its "__root" route. */
const rootWith = (...routes: { key: string; name: string; params?: object }[]) => ({
  index: 0,
  routes: [{ key: "expo-root", name: "__root", state: { key: "root", index: routes.length - 1, routes } }],
});

beforeEach(() => {
  jest.clearAllMocks();
  resetEntryRouteForTests();
  resetWebPushOpenForTests();
  mockReady = true;
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.mocked(resolveReminderHref).mockResolvedValue(REVIEW as never);
});

describe("the /reminder route (GR1-05)", () => {
  it("replaces itself with the step the resolver gives for the wird route", async () => {
    render(<ReminderRoute />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith(REVIEW));
    expect(resolveReminderHref).toHaveBeenCalledWith(mockDb, "wird");
  });

  it("opens Home when the step cannot be read", async () => {
    jest.mocked(resolveReminderHref).mockRejectedValue(new Error("synthetic read failure"));
    render(<ReminderRoute />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home"));
  });
});

describe("a wird reminder tapped with a tab open (REMIND-05)", () => {
  /** Mounts the hook at `pathname` over `root` and delivers the service worker's open request. */
  async function tap(pathname: string, root: unknown, path = "/reminder") {
    jest.replaceProperty(Platform, "OS", "web");
    mockPathname = pathname;
    mockRootState = root;
    let open: (path: string) => void = () => {};
    jest.mocked(webPushPlatform.onOpenRequest).mockImplementation((handler) => {
      open = handler;
      return () => {};
    });
    renderHook(() => useWebPushOpenRequests());
    await act(async () => {
      open(path);
    });
  }

  it("opens the step from the tabs", async () => {
    await tap("/home", rootWith(tabs));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REVIEW));
    expect(router.push).not.toHaveBeenCalledWith("/reminder");
  });

  it.each(["/onboarding", "/hifz/setup"])("leaves %s where it is", async (pathname) => {
    await tap(pathname, rootWith(tabs, { key: "flow-1", name: pathname.slice(1) }));
    await act(async () => {});
    expect(resolveReminderHref).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
  });

  it("returns to the tabs from the reader first, so Back from the step lands on Home", async () => {
    await tap("/surah/67", rootWith(tabs, { key: "reader-1", name: "surah/[id]" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REVIEW));
    expect(router.dismissTo).toHaveBeenCalledWith("/(tabs)/home");
  });

  it("opens other links directly", async () => {
    await tap("/hifz/review", rootWith(tabs), "/open?surah=18&ayah=1");
    expect(router.push).toHaveBeenCalledWith("/open?surah=18&ayah=1");
    expect(resolveReminderHref).not.toHaveBeenCalled();
  });

  it("keeps a tap made while the app starts through a remount, opens it once ready, then acknowledges it (GR2-03)", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    mockPathname = "/home";
    mockRootState = rootWith(tabs);
    mockReady = false;
    let open: (path: string, done?: () => void) => void = () => {};
    jest.mocked(webPushPlatform.onOpenRequest).mockImplementation((handler) => {
      open = handler;
      return () => {};
    });
    const done = jest.fn();
    const first = renderHook(() => useWebPushOpenRequests());
    await act(async () => open("/reminder", done));
    expect(resolveReminderHref).not.toHaveBeenCalled();
    // The providers remount the hook once the database exists; the request is not lost with it.
    first.unmount();
    const second = renderHook(() => useWebPushOpenRequests());
    expect(done).not.toHaveBeenCalled();
    mockReady = true;
    second.rerender({});
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REVIEW));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    second.rerender({});
    await act(async () => {});
    expect(router.push).toHaveBeenCalledTimes(1);
  });
});
