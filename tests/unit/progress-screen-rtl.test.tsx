import { textStartStyle } from "@/lib/ui/direction";
import { peekAuthReturn } from "@/lib/auth/return-origin";
import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ScrollView } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import ProgressScreen from "@/app/(tabs)/progress";
import { isSupabaseConfigured } from "@/lib/supabase";
import { getMemorizedAyahCardCount, getReviewStats, getTotalAyahCardCount } from "@/lib/fsrs/queries";
import { getAchievementDashboard } from "@/lib/achievements/queries";
import { getDefaultDeckProgress, getLocalSurahProgress } from "@/lib/profile/progress";
import { loadHifzProgress } from "@/lib/hifz/progress";
import { getReflectionJourneySummary } from "@/lib/reflection-journey/queries";
import { strings } from "@/lib/i18n/strings";
import { findAncestorByClassName, flattenStyle, type RtlTestNode } from "../rtl/rtl-test-utils";
import type { HabitOverview } from "@/lib/habit/queries";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import { parseHabitSettings } from "@/lib/habit/settings";
import { addDays } from "@/lib/habit/dates";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import type { HabitDay } from "@/lib/habit/types";

/** Days 1 to 5 done, a miss, then the last 3 done: streak 3, longest 5, 8 wird days. */
function habitFixture(showStreak: boolean): HabitOverview {
  const today = "2026-11-13";
  const done = (back: number): HabitDay => ({ localDate: addDays(today, -back), status: "done", fullMet: false });
  const days = [8, 7, 6, 5, 4, 2, 1, 0].map(done);
  const snapshot = buildHabitSnapshot({
    days,
    today,
    now: new Date(2026, 10, 13, 15),
    makeUpCutoff: makeUpCutoffFor(addDays(today, -1)),
    pause: null,
    goal: null,
  });
  return {
    ...snapshot,
    settings: { ...parseHabitSettings(new Map()), showStreak },
    days,
    minimumProgressToday: 1,
  };
}

const mockDatabase = { name: "isolated-progress-fixture" };
const mockDismissAccountPromo = jest.fn();
const mockSettings: {
  isDark: boolean;
  isRTL: boolean;
  uiLanguage: "ar" | "en";
  effectiveTheme: "white";
  accountPromoDismissed: boolean;
  dismissAccountPromo: () => void;
  themeColors: Record<string, string>;
} = {
  isDark: false,
  isRTL: true,
  uiLanguage: "ar",
  effectiveTheme: "white",
  accountPromoDismissed: false,
  dismissAccountPromo: () => mockDismissAccountPromo(),
  themeColors: {
    surface: "#FFF8F1",
    surfaceLow: "#F9F3EB",
    surfaceMid: "#F0EBE3",
    surfaceHigh: "#E8E1DA",
    surfaceDim: "#DFD9D1",
    surfaceBright: "#FFFFFF",
  },
};
const mockAuthState: {
  user: { id: string } | null;
  isLoading: boolean;
  isInitialized: boolean;
} = {
  user: null,
  isLoading: false,
  isInitialized: true,
};

const mockRouterPush = jest.fn();

jest.mock("@react-navigation/native", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});

jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockRouterPush(...args), setParams: jest.fn() },
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: (...args: unknown[]) => mockRouterPush(...args) }),
  useNavigation: () => ({ navigate: jest.fn() }),
}));

jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDatabase,
}));

jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return {
    ...actual,
    useSettings: () => mockSettings,
  };
});

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector: (state: typeof mockAuthState) => unknown) => selector(mockAuthState),
}));

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: jest.fn(),
}));

let mockReviewListener: (() => void) | null = null;
jest.mock("@/lib/study/resolve", () => ({
  ...jest.requireActual<typeof import("@/lib/study/resolve")>("@/lib/study/resolve"),
  resolveStudy: jest.fn(async () => ({ kind: "cards", href: { pathname: "/flashcards/session", params: { scope: "daily" } } })),
}));
jest.mock("@/lib/fsrs/review-events", () => ({
  subscribeReviewActivity: (listener: () => void) => {
    mockReviewListener = listener;
    return () => {};
  },
}));

jest.mock("@/lib/sync/events", () => ({
  subscribeSyncCompleted: () => () => {},
}));

jest.mock("@/lib/fsrs/queries", () => ({
  getMemorizedAyahCardCount: jest.fn(),
  getReviewStats: jest.fn(),
  getTotalAyahCardCount: jest.fn(),
}));

// The wird streak comes from the habit overview, tested in habit-ui and habit-core.
let mockHabitOverview: HabitOverview | null = null;
jest.mock("@/lib/habit/use-habit-overview", () => ({
  useHabitOverview: () => ({ overview: mockHabitOverview, failed: false, refresh: async () => {} }),
}));

jest.mock("@/lib/achievements/queries", () => ({
  getAchievementDashboard: jest.fn(),
}));

jest.mock("@/lib/profile/progress", () => ({
  getDefaultDeckProgress: jest.fn(),
  getLocalSurahProgress: jest.fn(),
}));

jest.mock("@/lib/hifz/progress", () => ({ loadHifzProgress: jest.fn(async () => null) }));

jest.mock("@/lib/reflection-journey/queries", () => ({ getReflectionJourneySummary: jest.fn() }));

jest.mock("@/components/flashcards/DeckCardsSheet", () => ({ DeckCardsSheet: () => null }));

const achievementDashboardFixture = {
  items: [],
  unlockedCount: 2,
  totalCount: 2,
  recentUnlocks: [
    {
      achievementId: "first_review",
      unlockedAt: "2026-10-15T10:00:00.000Z",
      seenAt: null,
      localPayload: {},
      publicPayload: {},
    },
    {
      achievementId: "first_deck_created",
      unlockedAt: "2026-10-14T10:00:00.000Z",
      seenAt: null,
      localPayload: {},
      publicPayload: {},
    },
  ],
};

const safeAreaMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function resolvePressableStyle(style: unknown) {
  return flattenStyle(typeof style === "function" ? style({ pressed: false }) : style);
}

function renderProgress() {
  return render(
    <SafeAreaProvider initialMetrics={safeAreaMetrics}>
      <ProgressScreen />
    </SafeAreaProvider>,
  );
}

function getRecentAchievementScroll(view: ReturnType<typeof render>): RtlTestNode {
  const scroll = view.UNSAFE_getAllByType(ScrollView).find((candidate) => candidate.props.horizontal === true);
  if (!scroll) throw new Error("ProgressScreen did not render a horizontal recent-achievement ScrollView");
  return scroll;
}

function getAchievementTitleIconRow(view: ReturnType<typeof render>, title: string) {
  return findAncestorByClassName(view.getByText(title), "items-center gap-3");
}

describe("ProgressScreen RTL behavior", () => {
  beforeEach(() => {
    mockSettings.isRTL = true;
    mockSettings.uiLanguage = "ar";
    mockSettings.isDark = false;
    mockSettings.accountPromoDismissed = false;
    mockAuthState.user = null;
    mockAuthState.isLoading = false;
    mockAuthState.isInitialized = true;
    jest.mocked(isSupabaseConfigured).mockReturnValue(false);
    jest.clearAllMocks();
    jest.mocked(getTotalAyahCardCount).mockResolvedValue(10);
    jest.mocked(getMemorizedAyahCardCount).mockResolvedValue(4);
    jest.mocked(getReviewStats).mockImplementation(async () => ({
      activity: [{ date: "2026-10-15", count: 2 }],
      activeDays: 1,
      totalReviews: 2,
    }));
    jest.mocked(getReflectionJourneySummary).mockResolvedValue({
      totalLevels: 5,
      completedLevels: 2,
      currentLevelId: "level-3",
      currentLevelTitle: { en: "Level 3", ar: "المستوى ٣" },
    });
    jest.mocked(getAchievementDashboard).mockResolvedValue(achievementDashboardFixture);
    jest.mocked(getDefaultDeckProgress).mockResolvedValue([]);
    jest.mocked(getLocalSurahProgress).mockResolvedValue([]);
  });

  afterEach(() => {
    mockHabitOverview = null;
    mockSettings.isRTL = true;
    mockSettings.uiLanguage = "ar";
    mockSettings.isDark = false;
    mockAuthState.user = null;
    mockAuthState.isLoading = false;
    mockAuthState.isInitialized = true;
    jest.mocked(isSupabaseConfigured).mockReturnValue(false);
    mockRouterPush.mockReset();
  });

  it("shows the configured signed-out prompt with localized LTR and RTL presentation", async () => {
    jest.mocked(isSupabaseConfigured).mockReturnValue(true);
    const arabic = renderProgress();

    await waitFor(() => expect(arabic.getByText(strings.ar.progressSignInPrompt)).toBeTruthy());
    await waitFor(() => expect(arabic.getByText("الإنجازات")).toBeTruthy());

    const arabicLabel = arabic.getByText(strings.ar.progressSignInPrompt);
    const arabicRow = findAncestorByClassName(arabicLabel, "items-start gap-3");
    const arabicButton = arabic.getByRole("button", { name: "تسجيل الدخول" });
    const arabicButtonText = arabic.getByText("تسجيل الدخول");
    const arabicButtonRow = findAncestorByClassName(arabicButtonText, "flex-row items-center gap-2");
    const arabicCard = findAncestorByClassName(arabicLabel, "mb-6");

    expect(flattenStyle(arabicRow.props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row-reverse",
    });
    expect(flattenStyle(arabicLabel.props.style)).toMatchObject({
      ...textStartStyle(true),
      writingDirection: "rtl",
    });
    expect(arabicLabel.props.className).toContain("text-charcoal dark:text-neutral-100");
    expect(flattenStyle(arabicButtonRow.props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row-reverse",
    });
    const arabicButtonChildren = React.Children.toArray(arabicButtonRow.props.children);
    expect(arabicButtonChildren).toHaveLength(2);
    expect(arabicButtonChildren[1]).toEqual(
      expect.objectContaining({ props: expect.objectContaining({ children: "تسجيل الدخول" }) }),
    );
    // The shared promotion keeps Progress's light teal card and outline Log In button.
    expect(arabicCard.props.className).toContain("px-5 py-4");
    expect(arabicCard.props.className).toContain("rounded-4xl overflow-hidden");
    expect(arabicCard.props.className).toContain("bg-primary-accent/10");
    expect(resolvePressableStyle(arabicButton.props.style)).toMatchObject({
      backgroundColor: "transparent",
      borderColor: "#0f766e",
      minHeight: 44,
    });
    expect(flattenStyle(arabicButtonText.props.style)).toMatchObject({ color: "#0f766e" });
    // The close control is labeled and keeps its own 44 px target.
    const arabicDismiss = arabic.getByRole("button", { name: "إغلاق" });
    expect(arabicDismiss.props.className).toContain("h-11 w-11");

    await fireEvent.press(arabicButton);
    expect(mockRouterPush).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenCalledWith("/auth/login");
    // The return to Progress is captured through the allowlisted origin, not a URL parameter.
    expect(peekAuthReturn()).toEqual({ route: "progress" });

    arabic.unmount();
    mockSettings.isRTL = false;
    mockSettings.uiLanguage = "en";
    mockSettings.isDark = true;
    mockRouterPush.mockReset();
    const english = renderProgress();

    await waitFor(() => expect(english.getByText(strings.en.progressSignInPrompt)).toBeTruthy());
    await waitFor(() => expect(english.getByText("Achievements")).toBeTruthy());

    const englishLabel = english.getByText(strings.en.progressSignInPrompt);
    const englishRow = findAncestorByClassName(englishLabel, "items-start gap-3");
    const englishButton = english.getByRole("button", { name: "Log In" });
    const englishButtonText = english.getByText("Log In");
    const englishButtonRow = findAncestorByClassName(englishButtonText, "flex-row items-center gap-2");
    const englishCard = findAncestorByClassName(englishLabel, "mb-6");

    expect(flattenStyle(englishRow.props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row",
    });
    expect(flattenStyle(englishLabel.props.style)).toMatchObject({
      ...textStartStyle(false),
      writingDirection: "ltr",
    });
    expect(englishLabel.props.className).toContain("text-charcoal dark:text-neutral-100");
    expect(flattenStyle(englishButtonRow.props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row",
    });
    const englishButtonChildren = React.Children.toArray(englishButtonRow.props.children);
    expect(englishButtonChildren).toHaveLength(2);
    expect(englishButtonChildren[1]).toEqual(
      expect.objectContaining({ props: expect.objectContaining({ children: "Log In" }) }),
    );
    expect(englishCard.props.className).toContain("px-5 py-4");
    expect(englishCard.props.className).toContain("rounded-4xl overflow-hidden");
    expect(englishCard.props.className).toContain("bg-primary-accent/10");
    expect(resolvePressableStyle(englishButton.props.style)).toMatchObject({
      backgroundColor: "transparent",
      borderColor: "#2dd4bf",
      minHeight: 44,
    });
    expect(flattenStyle(englishButtonText.props.style)).toMatchObject({ color: "#2dd4bf" });

    await fireEvent.press(english.getByRole("button", { name: "Dismiss" }));
    expect(mockDismissAccountPromo).toHaveBeenCalledTimes(1);
    await fireEvent.press(englishButton);
    expect(mockRouterPush).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenCalledWith("/auth/login");
    // The return to Progress is captured through the allowlisted origin, not a URL parameter.
    expect(peekAuthReturn()).toEqual({ route: "progress" });
  });

  it.each([
    ["the shared dismissal is active", { dismissed: true, reviews: 2 }],
    ["no review has been completed", { dismissed: false, reviews: 0 }],
  ])("hides the prompt when %s", async (_case, state) => {
    jest.mocked(isSupabaseConfigured).mockReturnValue(true);
    mockSettings.accountPromoDismissed = state.dismissed;
    jest.mocked(getReviewStats).mockImplementation(async () => ({
      activity: [],
      activeDays: 0,
      totalReviews: state.reviews,
      averageDailyReviews: 0,
      longestStreak: 0,
    }));
    const view = renderProgress();
    await waitFor(() => expect(view.getByText("الإنجازات")).toBeTruthy());
    expect(view.queryByText(strings.ar.progressSignInPrompt)).toBeNull();
  });

  it.each([
    ["configuration", { configured: false, initialized: true, loading: false, user: null }],
    ["auth initialization", { configured: true, initialized: false, loading: false, user: null }],
    ["auth loading", { configured: true, initialized: true, loading: true, user: null }],
    ["signed-in state", { configured: true, initialized: true, loading: false, user: { id: "user-1" } }],
  ] as const)("hides the prompt when the %s predicate is false", async (_case, state) => {
    jest.mocked(isSupabaseConfigured).mockReturnValue(state.configured);
    mockAuthState.isInitialized = state.initialized;
    mockAuthState.isLoading = state.loading;
    mockAuthState.user = state.user;
    const view = renderProgress();

    await waitFor(() => expect(view.getByText("الإنجازات")).toBeTruthy());

    expect(view.queryByRole("button", { name: "Log In" })).toBeNull();
    expect(view.queryByRole("button", { name: "تسجيل الدخول" })).toBeNull();
  });

  it("writes tile numbers in the interface's digits whatever the device locale", async () => {
    // 4 of 10 cards memorized, 2 reviews on 1 day, 2 of 2 achievements.
    const arabic = renderProgress();

    await waitFor(() => expect(arabic.getByText("٤٠٪")).toBeTruthy());
    expect(arabic.getByText("⁦٢ / ٢⁩")).toBeTruthy();
    expect(arabic.getAllByText("٢").length).toBeGreaterThan(0);
    expect(arabic.queryByText("40%")).toBeNull();

    arabic.unmount();
    mockSettings.isRTL = false;
    mockSettings.uiLanguage = "en";
    const english = renderProgress();

    await waitFor(() => expect(english.getByText("40%")).toBeTruthy());
    expect(english.getByText("⁦2 / 2⁩")).toBeTruthy();
    for (const label of ["Memorized share", "Total memorized", "Current streak", "Total reviews"]) {
      expect(english.getByText(label)).toBeTruthy();
    }
    expect(english.queryByText("Average reviews per active day")).toBeNull();
    fireEvent.press(english.getByText("More stats"));
    for (const label of ["Longest consistency", "Average reviews per active day", "Steady weeks", "Active days"]) {
      expect(english.getByText(label)).toBeTruthy();
    }
    // Pressing a figure explains what it counts.
    fireEvent.press(english.getByLabelText("Memorized share: 40%"));
    expect(english.getByText(`Memorized share: ${strings.en.progressHelpMemorizedShare}`)).toBeTruthy();
  });

  it("with Show my streak off shows wird days and no streak figure, under More stats too (6.10)", async () => {
    mockSettings.isRTL = false;
    mockSettings.uiLanguage = "en";
    mockHabitOverview = habitFixture(true);
    const shown = renderProgress();
    await waitFor(() => expect(shown.getByText("40%")).toBeTruthy());
    fireEvent.press(shown.getByText("More stats"));
    expect(shown.getByLabelText(`${strings.en.progressCurrentConsistency}: 3`)).toBeTruthy();
    expect(shown.getByLabelText(`${strings.en.progressLongestStreak}: 5`)).toBeTruthy();
    shown.unmount();

    mockHabitOverview = habitFixture(false);
    const hidden = renderProgress();
    await waitFor(() => expect(hidden.getByText("40%")).toBeTruthy());
    fireEvent.press(hidden.getByText("More stats"));
    expect(hidden.getByLabelText(`${strings.en["pr.lifetime"]}: 8`)).toBeTruthy();
    expect(hidden.queryByText(strings.en.progressCurrentConsistency)).toBeNull();
    expect(hidden.queryByText(strings.en.progressLongestStreak)).toBeNull();
    expect(hidden.getByText(strings.en.habitSteadyWeeksLabel)).toBeTruthy();
  });

  it("counts full wird days, including earlier plans, only for a hafiz (WP-25)", async () => {
    mockSettings.isRTL = false;
    mockSettings.uiLanguage = "en";
    const base = habitFixture(true);
    const days = base.days.map((day, i) => ({ ...day, fullMet: i % 2 === 0 }));
    mockHabitOverview = { ...base, days, settings: { ...base.settings, hafiz: true } };
    const hafiz = renderProgress();
    await waitFor(() => expect(hafiz.getByText("40%")).toBeTruthy());
    expect(hafiz.getByLabelText(`${strings.en["pr.fullDays"]}: 4`)).toBeTruthy();
    hafiz.unmount();

    mockHabitOverview = { ...base, days };
    const learner = renderProgress();
    await waitFor(() => expect(learner.getByText("40%")).toBeTruthy());
    expect(learner.queryByText(strings.en["pr.fullDays"])).toBeNull();
  });

  it("keeps the last figures with a refresh warning when a later load fails", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const view = renderProgress();
    await waitFor(() => expect(view.getByText("٤٠٪")).toBeTruthy());

    jest.mocked(getTotalAyahCardCount).mockRejectedValueOnce(new Error("synthetic failure"));
    await act(async () => mockReviewListener?.());
    await waitFor(() => expect(view.getByText(strings.ar.progressRefreshFailed)).toBeTruthy());
    expect(view.getByText("٤٠٪")).toBeTruthy();
    expect(view.queryByText("٠٪")).toBeNull();

    await act(async () => {
      fireEvent.press(view.getByText(strings.ar.progressRetry));
    });
    await waitFor(() => expect(view.queryByText(strings.ar.progressRefreshFailed)).toBeNull());
  });

  it("shows a load failure with Retry instead of zero figures, then recovers", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(getReviewStats).mockRejectedValueOnce(new Error("synthetic failure"));
    const view = renderProgress();
    await waitFor(() => expect(view.getByText(strings.ar.progressLoadFailed)).toBeTruthy());
    expect(view.queryByText("٠٪")).toBeNull();
    await act(async () => {
      fireEvent.press(view.getByText(strings.ar.progressRetry));
    });
    await waitFor(() => expect(view.getByText("٤٠٪")).toBeTruthy());
    expect(view.queryByText(strings.ar.progressLoadFailed)).toBeNull();
  });

  it("guides a first review instead of showing zero tiles when there is no history", async () => {
    jest.mocked(getMemorizedAyahCardCount).mockResolvedValue(0);
    jest.mocked(getReviewStats).mockImplementation(async () => ({ activity: [], activeDays: 0, totalReviews: 0 }));
    const view = renderProgress();
    await waitFor(() => expect(view.getByText(strings.ar.progressEmptyTitle)).toBeTruthy());
    expect(view.queryByText(strings.ar.progressRetention)).toBeNull();
    // The start asks the study resolver (SPEC 3.1); a second press while it resolves opens nothing more.
    await act(async () => {
      fireEvent.press(view.getByText(strings.ar.progressStartReviewing));
      fireEvent.press(view.getByText(strings.ar.progressStartReviewing));
    });
    expect(mockRouterPush.mock.calls).toEqual([[{ pathname: "/flashcards/session", params: { scope: "daily" } }]]);
  });

  it("offers setup for empty surah progress only after confirming there is no plan", async () => {
    jest.mocked(loadHifzProgress).mockResolvedValueOnce({
      memorizedPages: 0, bands: { steady: 0, fair: 0, needsReview: 0 }, juzComplete: [],
    });
    const view = renderProgress();
    expect(view.queryByText(strings.ar.surahSetUpPlan)).toBeNull();
    await view.findByText(strings.ar.achievementsTitle);
    expect(view.getByText(strings.ar.surahProgressEmpty)).toBeTruthy();
    expect(view.queryByText(strings.ar.surahSetUpPlan)).toBeNull();
    await act(async () => mockReviewListener?.());
    fireEvent.press(await view.findByText(strings.ar.surahSetUpPlan));
    expect(mockRouterPush).toHaveBeenCalledWith("/hifz/setup");
  });

  it("shows the Journey row with its completed count under Achievements", async () => {
    const view = renderProgress();
    await waitFor(() => expect(view.getByText("٢ / ٥ مكتملة")).toBeTruthy());
    expect(view.getByText(strings.ar.reflectionJourneyTitle)).toBeTruthy();
  });

  it("renders RTL achievement rows with explicit LTR layout direction, mirrored order, and horizontal recent content", async () => {
    const rtl = renderProgress();

    await waitFor(() => expect(rtl.getByText("أول مراجعة")).toBeTruthy());

    const rtlTitleIconRow = getAchievementTitleIconRow(rtl, "الإنجازات");
    expect(flattenStyle(rtlTitleIconRow.props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row-reverse",
    });

    const rtlScroll = getRecentAchievementScroll(rtl);
    expect(rtlScroll.props.horizontal).toBe(true);
    expect(flattenStyle(rtlScroll.props.contentContainerStyle)).toMatchObject({
      direction: "ltr",
      flexDirection: "row-reverse",
    });
    expect(rtl.getByText("أول مراجعة")).toBeTruthy();
    expect(rtl.getByText("أول مجموعة")).toBeTruthy();

    rtl.unmount();
    mockSettings.isRTL = false;
    mockSettings.uiLanguage = "en";
    const ltr = renderProgress();

    await waitFor(() => expect(ltr.getByText("First Review")).toBeTruthy());

    const ltrTitleIconRow = getAchievementTitleIconRow(ltr, "Achievements");
    expect(flattenStyle(ltrTitleIconRow.props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row",
    });

    const ltrScroll = getRecentAchievementScroll(ltr);
    expect(ltrScroll.props.horizontal).toBe(true);
    expect(flattenStyle(ltrScroll.props.contentContainerStyle)).toMatchObject({
      direction: "ltr",
      flexDirection: "row",
    });
    expect(ltr.getByText("First Review")).toBeTruthy();
    expect(ltr.getByText("First Deck")).toBeTruthy();
  });
});
