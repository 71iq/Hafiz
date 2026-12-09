import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import IndexRedirect from "@/app/(tabs)/index";
import OnboardingScreen from "@/app/onboarding";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { strings } from "@/lib/i18n/strings";
import { resolveStudy } from "@/lib/study/resolve";
import { emitSyncCompleted } from "@/lib/sync/events";
import { deferred } from "@/tests/jest/async";

const s = strings.en;
const mockReplace = jest.fn();
const mockSetUiLanguage = jest.fn();
const mockSetupDone = jest.fn();
const mockSetupStep = jest.fn();
let mockShowZayt = true;
const mockDb = { getFirstAsync: jest.fn<Promise<{ value: string } | null>, [string]>() };

jest.mock("@/lib/zayt/presentation", () => ({ useZaytSettings: () => ({ showZayt: mockShowZayt, zaytTalks: true, clientMin: "1.0.22" }) }));
jest.mock("@/components/habit/ZaytAnimation", () => ({
  ZaytAnimation: ({ animation }: { animation: string }) => {
    const { View } = jest.requireActual<typeof import("react-native")>("react-native");
    return <View testID={`welcome-${animation}`} />;
  },
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  Redirect: ({ href }: { href: string }) => {
    const { useEffect } = jest.requireActual<typeof React>("react");
    useEffect(() => mockReplace(href), [href]);
    return null;
  },
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDb,
  useDatabaseStatus: () => ({ isReady: true, progress: null, error: null }),
}));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => jest.requireActual<typeof import("@/tests/jest/settings")>("@/tests/jest/settings").makeSettings({ isDark: false, isLoaded: true, isRTL: false, uiLanguage: "en", setUiLanguage: mockSetUiLanguage }),
}));
jest.mock("@/lib/engagement/onboarding", () => ({ completeOnboarding: jest.fn() }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn() }));
jest.mock("@/lib/study/resolve", () => ({
  ...jest.requireActual<typeof import("@/lib/study/resolve")>("@/lib/study/resolve"),
  resolveStudy: jest.fn(),
}));
jest.mock("@/components/hifz/HifzSetupFlow", () => {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const { DEFAULT_HIFZ_PLAN: plan } = jest.requireActual<typeof import("@/lib/hifz/plan")>("@/lib/hifz/plan");
  return {
    HifzSetupFlow: ({ onDone }: { onDone: (saved: unknown) => void }) => (
      <Pressable onPress={() => { mockSetupDone(); onDone({ plan: { ...plan, unit: "page" }, declaredPages: 20 }); }}>
        <Text>save plan</Text>
      </Pressable>
    ),
  };
});
jest.mock("@/components/habit/OnboardingSetupStep", () => {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    OnboardingSetupStep: (props: { onStart: () => void; profile: string; plan: unknown }) => {
      mockSetupStep(props);
      return (
        <Pressable onPress={props.onStart}>
          <Text>start session</Text>
        </Pressable>
      );
    },
  };
});

const pressAsync = async (node: Parameters<typeof fireEvent.press>[0]) => {
  await act(async () => {
    fireEvent.press(node);
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockShowZayt = true;
  mockDb.getFirstAsync.mockReset().mockResolvedValue(null);
  jest.mocked(resolveStudy).mockResolvedValue({ kind: "review", href: "/hifz/review" });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

describe("onboarding completion", () => {
  it.each([
    [null, "/onboarding"],
    [{ value: "true" }, "/(tabs)/home"],
  ] as const)("routes root from saved completion state %j", async (row, destination) => {
    mockDb.getFirstAsync.mockResolvedValue(row);
    render(<IndexRedirect />);
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith(destination);
  });

  it("redirects completed or failed lookups to Home while keeping Welcome hidden, and ignores stale lookups after restore", async () => {
    mockDb.getFirstAsync.mockRejectedValueOnce(new Error("synthetic read failure"));
    const failed = render(<OnboardingScreen />);
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    failed.unmount();

    mockReplace.mockClear();
    mockDb.getFirstAsync.mockResolvedValueOnce({ value: "true" });
    const completed = render(<OnboardingScreen />);
    expect(completed.queryByLabelText(s.onboardingGetStarted)).toBeNull();
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    expect(completed.queryByLabelText(s.onboardingGetStarted)).toBeNull();
    expect(completeOnboarding).not.toHaveBeenCalled();
    completed.unmount();

    mockReplace.mockClear();
    const pending = deferred<{ value: string } | null>();
    mockDb.getFirstAsync.mockReturnValueOnce(pending.promise);
    const restored = render(<OnboardingScreen />);
    mockDb.getFirstAsync.mockResolvedValue({ value: "true" });
    await act(async () => { emitSyncCompleted({ pushed: 0, pulled: 1, accountRestored: true }); });
    await act(async () => { pending.resolve(null); });
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    expect(restored.queryByLabelText(s.onboardingGetStarted)).toBeNull();
  });

  it("retries only completion after plan save, then enters the setup step and opens the first step once", async () => {
    jest.mocked(completeOnboarding).mockRejectedValueOnce(new Error("synthetic write failure")).mockResolvedValue();
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByLabelText(s.onboardingGetStarted));
    await pressAsync(view.getByText("save plan"));
    expect(view.getByText(s.onboardingSaveFailed)).toBeTruthy();
    expect(view.queryByText("save plan")).toBeNull();
    expect(view.queryByText("start session")).toBeNull();
    await pressAsync(view.getByText(s.setupRetry));
    expect(mockSetupDone).toHaveBeenCalledTimes(1);
    expect(completeOnboarding).toHaveBeenCalledTimes(2);
    expect(mockReplace).not.toHaveBeenCalled();
    await pressAsync(view.getByText("start session"));
    expect(completeOnboarding).toHaveBeenCalledTimes(2);
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/hifz/review");
    expect(resolveStudy).toHaveBeenCalledTimes(1);
  });

  it("reopening on the setup step routes straight to Home without re-saving (GR1-05)", async () => {
    let completed = false;
    jest.mocked(completeOnboarding).mockImplementation(async () => { completed = true; });
    mockDb.getFirstAsync.mockImplementation(async () => (completed ? { value: "true" } : null));
    const first = render(<OnboardingScreen />);
    fireEvent.press(await first.findByLabelText(s.onboardingGetStarted));
    await pressAsync(first.getByText("save plan"));
    expect(first.getByText("start session")).toBeTruthy();
    first.unmount();

    const reopened = render(<OnboardingScreen />);
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    expect(reopened.queryByLabelText(s.onboardingGetStarted)).toBeNull();
    expect(reopened.queryByText("save plan")).toBeNull();
    expect(mockSetupDone).toHaveBeenCalledTimes(1);
  });

  it("hides saved setup while resolving the first step, even after a failed Skip", async () => {
    jest.mocked(completeOnboarding).mockRejectedValueOnce(new Error("synthetic skip failure")).mockResolvedValue();
    const pending = deferred<Awaited<ReturnType<typeof resolveStudy>>>();
    jest.mocked(resolveStudy).mockImplementation(() => pending.promise);
    const view = render(<OnboardingScreen />);
    await pressAsync(await view.findByText(s.onboardingSkipForNow));
    expect(view.getByText(s.onboardingSaveFailed)).toBeTruthy();
    fireEvent.press(await view.findByLabelText(s.onboardingGetStarted));
    await pressAsync(view.getByText("save plan"));
    await pressAsync(view.getByText("start session"));
    expect(view.queryByText("save plan")).toBeNull();
    await act(async () => { pending.resolve({ kind: "review", href: "/hifz/review" }); });
    expect(mockSetupDone).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/hifz/review");
  });

  it.each([
    [s.onboardingGetStarted, "self", { kind: "home" as const, reason: "failed" as const }, "/(tabs)/home"],
    [s["ob.child"], "child", { kind: "review" as const, href: "/hifz/review" as const }, "/hifz/review"],
  ])("saves profile %s -> %s on plan save, passes props to setup step, and resolves to %s (GR1-05)", async (label, profile, step, dest) => {
    jest.mocked(completeOnboarding).mockResolvedValue();
    jest.mocked(resolveStudy).mockResolvedValue(step);
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByLabelText(label));
    expect(completeOnboarding).not.toHaveBeenCalled();
    await pressAsync(view.getByText("save plan"));
    expect(completeOnboarding).toHaveBeenCalledWith(mockDb, profile, null);
    expect(view.getByText("start session")).toBeTruthy();
    expect(mockSetupStep).toHaveBeenLastCalledWith(expect.objectContaining({ profile, plan: expect.objectContaining({ unit: "page" }) }));
    expect(resolveStudy).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    await pressAsync(view.getByText("start session"));
    expect(resolveStudy).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith(dest);
  });

  it.each([true, false])("follows Show Zayt (%s) and offers language switch on Welcome", async (show) => {
    mockShowZayt = show;
    const view = render(<OnboardingScreen />);
    expect(await view.findByText(s[show ? "ob.hello" : "ob.hello.plain"])).toBeTruthy();
    expect(Boolean(view.queryByTestId("welcome-A04"))).toBe(show);
    if (show) {
      fireEvent.press(view.getByRole("button", { name: "العربية" }));
      expect(mockSetUiLanguage).toHaveBeenCalledWith("ar");
      expect(view.getByText(s.onboardingSubtitle)).toBeTruthy();
    }
  });
});
