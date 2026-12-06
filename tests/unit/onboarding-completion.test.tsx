import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import IndexRedirect from "@/app/(tabs)/index";
import OnboardingScreen from "@/app/onboarding";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { strings } from "@/lib/i18n/strings";
import { emitSyncCompleted } from "@/lib/sync/events";
import { resolveStudy } from "@/lib/study/resolve";

const s = strings.en;
const mockReplace = jest.fn();
const mockSetUiLanguage = jest.fn();
const mockSetupDone = jest.fn();
let mockShowZayt = true;
jest.mock("@/lib/zayt/presentation", () => ({ useZaytSettings: () => ({ showZayt: mockShowZayt, zaytTalks: true, clientMin: "1.0.22" }) }));
jest.mock("@/components/habit/ZaytAnimation", () => ({
  ZaytAnimation: ({ animation }: { animation: string }) => {
    const { View } = jest.requireActual<typeof import("react-native")>("react-native");
    return <View testID={`welcome-${animation}`} />;
  },
}));
const mockDb = { getFirstAsync: jest.fn<Promise<{ value: string } | null>, [string]>() };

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
  useSettings: () => ({
    isDark: false,
    isLoaded: true,
    isRTL: false,
    uiLanguage: "en",
    setUiLanguage: mockSetUiLanguage,
    themeColors: { surface: "#fff", surfaceBright: "#fff", surfaceLow: "#eee", surfaceHigh: "#ddd" },
  }),
}));
jest.mock("@/lib/engagement/onboarding", () => ({ completeOnboarding: jest.fn() }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn() }));
jest.mock("@/lib/study/resolve", () => ({
  ...jest.requireActual<typeof import("@/lib/study/resolve")>("@/lib/study/resolve"),
  resolveStudy: jest.fn(),
}));
// The five-step flow has its own tests; here it stands in for one committed plan save.
jest.mock("@/components/hifz/HifzSetupFlow", () => {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const { DEFAULT_HIFZ_PLAN: plan } = jest.requireActual<typeof import("@/lib/hifz/plan")>("@/lib/hifz/plan");
  return {
    HifzSetupFlow: ({ onDone }: { onDone: (saved: unknown) => void }) => (
      <Pressable
        onPress={() => {
          mockSetupDone();
          onDone({ plan: { ...plan, unit: "page" }, declaredPages: 20 });
        }}
      >
        <Text>save plan</Text>
      </Pressable>
    ),
  };
});

// GR1-05: the engagement setup step between the plan and the first session; tested on its own.
const mockSetupStep = jest.fn();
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
  ] as const)("routes root from the saved completion state %j", async (row, destination) => {
    mockDb.getFirstAsync.mockResolvedValue(row);
    render(<IndexRedirect />);
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith(destination);
  });

  it("opens Home if the completion lookup fails", async () => {
    mockDb.getFirstAsync.mockRejectedValue(new Error("synthetic read failure"));
    render(<OnboardingScreen />);
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
  });

  it("keeps Welcome hidden on direct entry while reading a completed account", async () => {
    mockDb.getFirstAsync.mockResolvedValue({ value: "true" });
    const view = render(<OnboardingScreen />);
    expect(view.queryByLabelText(s.onboardingGetStarted)).toBeNull();
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    expect(view.queryByLabelText(s.onboardingGetStarted)).toBeNull();
    expect(completeOnboarding).not.toHaveBeenCalled();
  });

  it("ignores an older lookup that finishes after account data was restored", async () => {
    let finish!: (row: null) => void;
    mockDb.getFirstAsync.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const view = render(<OnboardingScreen />);
    mockDb.getFirstAsync.mockResolvedValue({ value: "true" });
    await act(async () => emitSyncCompleted({ pushed: 0, pulled: 1, accountRestored: true }));
    await act(async () => finish(null));
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    expect(view.queryByLabelText(s.onboardingGetStarted)).toBeNull();
  });

  it("retries only the completion after the plan saved, then shows the setup step and opens the first step once", async () => {
    jest.mocked(completeOnboarding).mockRejectedValueOnce(new Error("synthetic write failure")).mockResolvedValue();
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByLabelText(s.onboardingGetStarted));
    await act(async () => fireEvent.press(view.getByText("save plan")));
    expect(view.getByText(s.onboardingSaveFailed)).toBeTruthy();
    expect(view.queryByText("save plan")).toBeNull();
    expect(view.queryByText("start session")).toBeNull();
    await act(async () => fireEvent.press(view.getByText(s.setupRetry)));
    expect(mockSetupDone).toHaveBeenCalledTimes(1);
    expect(completeOnboarding).toHaveBeenCalledTimes(2);
    expect(mockReplace).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(view.getByText("start session")));
    expect(completeOnboarding).toHaveBeenCalledTimes(2);
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/hifz/review");
    expect(resolveStudy).toHaveBeenCalledTimes(1);
  });

  it("keeps the saved plan when the app reopens on the setup step, by opening Home (GR1-05)", async () => {
    let completed = false;
    jest.mocked(completeOnboarding).mockImplementation(async () => {
      completed = true;
    });
    mockDb.getFirstAsync.mockImplementation(async () => (completed ? { value: "true" } : null));
    const first = render(<OnboardingScreen />);
    fireEvent.press(await first.findByLabelText(s.onboardingGetStarted));
    await act(async () => fireEvent.press(first.getByText("save plan")));
    expect(first.getByText("start session")).toBeTruthy();
    // A web reload or a killed process before Start: the remounted route reads the stored flag.
    first.unmount();
    const reopened = render(<OnboardingScreen />);
    await act(async () => {});
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
    expect(reopened.queryByLabelText(s.onboardingGetStarted)).toBeNull();
    expect(reopened.queryByText("save plan")).toBeNull();
    expect(mockSetupDone).toHaveBeenCalledTimes(1);
  });

  it("hides the saved setup while the first step resolves, even after an earlier failed Skip", async () => {
    jest.mocked(completeOnboarding).mockRejectedValueOnce(new Error("synthetic skip failure")).mockResolvedValue();
    let finishResolve: (step: Awaited<ReturnType<typeof resolveStudy>>) => void = () => {};
    jest.mocked(resolveStudy).mockImplementation(() => new Promise((resolve) => (finishResolve = resolve)));
    const view = render(<OnboardingScreen />);
    const skip = await view.findByText(s.onboardingSkipForNow);
    await act(async () => fireEvent.press(skip));
    expect(view.getByText(s.onboardingSaveFailed)).toBeTruthy();
    fireEvent.press(await view.findByLabelText(s.onboardingGetStarted));
    await act(async () => fireEvent.press(view.getByText("save plan")));
    await act(async () => fireEvent.press(view.getByText("start session")));
    // The setup is gone while the resolver runs, so it cannot be saved twice.
    expect(view.queryByText("save plan")).toBeNull();
    await act(async () => finishResolve({ kind: "review", href: "/hifz/review" }));
    expect(mockSetupDone).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/hifz/review");
  });

  it("completes onboarding when the plan saves, then starts the first session only from the setup step (GR1-05)", async () => {
    jest.mocked(completeOnboarding).mockResolvedValue();
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByLabelText(s["ob.child"]));
    await act(async () => fireEvent.press(view.getByText("save plan")));
    expect(view.getByText("start session")).toBeTruthy();
    expect(mockSetupStep).toHaveBeenLastCalledWith(expect.objectContaining({ profile: "child", plan: expect.objectContaining({ unit: "page" }) }));
    expect(resolveStudy).not.toHaveBeenCalled();
    expect(completeOnboarding).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(view.getByText("start session")));
    expect(resolveStudy).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/hifz/review");
  });

  it("opens Home when the resolver has no step for the new plan", async () => {
    jest.mocked(completeOnboarding).mockResolvedValue();
    jest.mocked(resolveStudy).mockResolvedValue({ kind: "home", reason: "failed" });
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByLabelText(s.onboardingGetStarted));
    await act(async () => fireEvent.press(view.getByText("save plan")));
    await act(async () => fireEvent.press(view.getByText("start session")));
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home");
  });

  it.each([
    [s.onboardingGetStarted, "self"],
    [s["ob.child"], "child"],
  ])("saves the selected profile after finishing %s", async (label, profile) => {
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByLabelText(label));
    expect(completeOnboarding).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(view.getByText("save plan")));
    expect(completeOnboarding).toHaveBeenCalledWith(mockDb, profile, null);
  });

  it.each([true, false])("follows Show Zayt on Welcome (%s)", async (show) => {
    mockShowZayt = show;
    const view = render(<OnboardingScreen />);
    expect(await view.findByText(s[show ? "ob.hello" : "ob.hello.plain"])).toBeTruthy();
    expect(Boolean(view.queryByTestId("welcome-A04"))).toBe(show);
  });

  it("offers the other interface language from the welcome step", async () => {
    const view = render(<OnboardingScreen />);
    fireEvent.press(await view.findByRole("button", { name: "العربية" }));
    expect(mockSetUiLanguage).toHaveBeenCalledWith("ar");
    expect(view.getByText(s.onboardingSubtitle)).toBeTruthy();
  });
});
