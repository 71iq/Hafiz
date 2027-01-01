import React from "react";
import { ScrollView } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import ProgressScreen from "@/app/(tabs)/progress";
import { AchievementGrid } from "@/components/achievements/AchievementGrid";
import { AchievementNotice } from "@/components/achievements/AchievementNotice";
import { LongTermRows } from "@/components/progress/LongTermRows";
import { SurahProgressBrowser } from "@/components/progress/SurahProgressList";
import { getAchievementDashboard, type AchievementDashboardItem } from "@/lib/achievements/queries";
import { peekAuthReturn } from "@/lib/auth/return-origin";
import { getMemorizedAyahCardCount, getReviewStats, getTotalAyahCardCount } from "@/lib/fsrs/queries";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { parseHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay } from "@/lib/habit/types";
import { loadHifzProgress } from "@/lib/hifz/progress";
import { strings } from "@/lib/i18n/strings";
import { getDefaultDeckProgress, getLocalSurahProgress } from "@/lib/profile/progress";
import { getReflectionJourneySummary } from "@/lib/reflection-journey/queries";
import { isSupabaseConfigured } from "@/lib/supabase";
import { textStartStyle } from "@/lib/ui/direction";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";
import { findAncestorByClassName, flattenStyle, type RtlTestNode } from "../rtl/rtl-test-utils";

function habitFixture(showStreak: boolean): HabitOverview {
  const today = "2026-11-13";
  const days = [8, 7, 6, 5, 4, 2, 1, 0].map(
    (back): HabitDay => ({ localDate: addDays(today, -back), status: "done", fullMet: false }),
  );
  const snapshot = buildHabitSnapshot({
    days,
    today,
    now: new Date(2026, 10, 13, 15),
    makeUpCutoff: makeUpCutoffFor(addDays(today, -1)),
    pause: null,
    goal: null,
  });
  return { ...snapshot, settings: { ...parseHabitSettings(new Map()), showStreak }, days, minimumProgressToday: 1 };
}

const mockDatabase = {
  name: "isolated-progress-fixture",
  getAllAsync: jest.fn(async () => []),
  getFirstAsync: jest.fn(async () => null),
};
const mockDismissAccountPromo = jest.fn();
const mockRouterPush = jest.fn();
const mockOpenMushaf = jest.fn();
let mockReviewListener: (() => void) | null = null;
let mockHabitOverview: HabitOverview | null = null;
let mockSettings: MockSettings = makeSettings({
  uiLanguage: "ar",
  effectiveTheme: "white",
  dismissAccountPromo: () => mockDismissAccountPromo(),
});
const mockAuthState: { user: { id: string } | null; isLoading: boolean; isInitialized: boolean } = {
  user: null,
  isLoading: false,
  isInitialized: true,
};

jest.mock("@react-navigation/native", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockRouterPush(...args), setParams: jest.fn() },
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: (...args: unknown[]) => mockRouterPush(...args) }),
  useNavigation: () => ({ navigate: jest.fn() }),
}));
jest.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: mockSettings.isDark ? "dark" : "light" }) }));
jest.mock("@/lib/navigation/open-mushaf", () => ({ useOpenMushaf: () => mockOpenMushaf }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (sel: (s: typeof mockAuthState) => unknown) => sel(mockAuthState),
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: jest.fn() }));
jest.mock("@/lib/study/resolve", () => ({
  ...jest.requireActual("@/lib/study/resolve"),
  resolveStudy: jest.fn(async () => ({
    kind: "cards",
    href: { pathname: "/flashcards/session", params: { scope: "daily" } },
  })),
}));
jest.mock("@/lib/fsrs/review-events", () => ({
  subscribeReviewActivity: (listener: () => void) => {
    mockReviewListener = listener;
    return () => {};
  },
}));
jest.mock("@/lib/sync/events", () => ({ subscribeSyncCompleted: () => () => {} }));
jest.mock("@/lib/fsrs/queries", () => ({
  getMemorizedAyahCardCount: jest.fn(),
  getReviewStats: jest.fn(),
  getTotalAyahCardCount: jest.fn(),
}));
jest.mock("@/lib/habit/use-habit-overview", () => ({
  useHabitOverview: () => ({ overview: mockHabitOverview, failed: false, refresh: async () => {} }),
}));
jest.mock("@/lib/achievements/queries", () => ({ getAchievementDashboard: jest.fn() }));
jest.mock("@/lib/profile/progress", () => ({ getDefaultDeckProgress: jest.fn(), getLocalSurahProgress: jest.fn() }));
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
const resolvePressableStyle = (style: unknown) =>
  flattenStyle(typeof style === "function" ? style({ pressed: false }) : style);
const renderProgress = () =>
  render(
    <SafeAreaProvider initialMetrics={safeAreaMetrics}>
      <ProgressScreen />
    </SafeAreaProvider>,
  );
const getRecentAchievementScroll = (view: ReturnType<typeof render>): RtlTestNode => {
  const scroll = view.UNSAFE_getAllByType(ScrollView).find((c) => c.props.horizontal === true);
  if (!scroll) throw new Error("ProgressScreen did not render a horizontal recent-achievement ScrollView");
  return scroll;
};

describe("ProgressScreen RTL behavior", () => {
  beforeEach(() => {
    mockSettings = makeSettings({
      uiLanguage: "ar",
      effectiveTheme: "white",
      accountPromoDismissed: false,
      dismissAccountPromo: () => mockDismissAccountPromo(),
    });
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
    mockAuthState.user = null;
    mockAuthState.isLoading = false;
    mockAuthState.isInitialized = true;
    jest.mocked(isSupabaseConfigured).mockReturnValue(false);
    mockRouterPush.mockReset();
    jest.restoreAllMocks();
  });

  it("shows the configured signed-out prompt with localized LTR and RTL presentation", async () => {
    jest.mocked(isSupabaseConfigured).mockReturnValue(true);
    const arabic = renderProgress();
    await waitFor(() => expect(arabic.getByText(strings.ar.progressSignInPrompt)).toBeTruthy());
    await waitFor(() => expect(arabic.getByText("الإنجازات")).toBeTruthy());

    const arabicLabel = arabic.getByText(strings.ar.progressSignInPrompt);
    const arabicButton = arabic.getByRole("button", { name: "تسجيل الدخول" });
    const arabicButtonText = arabic.getByText("تسجيل الدخول");
    const arabicButtonRow = findAncestorByClassName(arabicButtonText, "flex-row items-center gap-2");
    const arabicCard = findAncestorByClassName(arabicLabel, "mb-6");

    expect(flattenStyle(findAncestorByClassName(arabicLabel, "items-start gap-3").props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row-reverse",
    });
    expect(flattenStyle(arabicLabel.props.style)).toMatchObject({ ...textStartStyle(true), writingDirection: "rtl" });
    expect(arabicLabel.props.className).toContain("text-charcoal dark:text-neutral-100");
    expect(flattenStyle(arabicButtonRow.props.style)).toMatchObject({ direction: "ltr", flexDirection: "row-reverse" });
    const arabicChildren = React.Children.toArray(arabicButtonRow.props.children);
    expect(arabicChildren).toHaveLength(2);
    expect(arabicChildren[1]).toEqual(
      expect.objectContaining({ props: expect.objectContaining({ children: "تسجيل الدخول" }) }),
    );
    expect(arabicCard.props.className).toContain("px-5 py-4");
    expect(arabicCard.props.className).toContain("rounded-4xl overflow-hidden");
    expect(arabicCard.props.className).toContain("bg-primary-accent/10");
    expect(resolvePressableStyle(arabicButton.props.style)).toMatchObject({
      backgroundColor: "transparent",
      borderColor: "#0f766e",
      minHeight: 44,
    });
    expect(flattenStyle(arabicButtonText.props.style)).toMatchObject({ color: "#0f766e" });
    expect(arabic.getByRole("button", { name: "إغلاق" }).props.className).toContain("h-11 w-11");

    await fireEvent.press(arabicButton);
    expect(mockRouterPush).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenCalledWith("/auth/login");
    expect(peekAuthReturn()).toEqual({ route: "progress" });

    arabic.unmount();
    mockSettings = makeSettings({
      uiLanguage: "en",
      effectiveTheme: "dark",
      dismissAccountPromo: () => mockDismissAccountPromo(),
    });
    mockRouterPush.mockReset();
    const english = renderProgress();
    await waitFor(() => expect(english.getByText(strings.en.progressSignInPrompt)).toBeTruthy());
    await waitFor(() => expect(english.getByText("Achievements")).toBeTruthy());

    const englishLabel = english.getByText(strings.en.progressSignInPrompt);
    const englishButton = english.getByRole("button", { name: "Log In" });
    const englishButtonText = english.getByText("Log In");
    const englishButtonRow = findAncestorByClassName(englishButtonText, "flex-row items-center gap-2");
    const englishCard = findAncestorByClassName(englishLabel, "mb-6");

    expect(flattenStyle(findAncestorByClassName(englishLabel, "items-start gap-3").props.style)).toMatchObject({
      direction: "ltr",
      flexDirection: "row",
    });
    expect(flattenStyle(englishLabel.props.style)).toMatchObject({ ...textStartStyle(false), writingDirection: "ltr" });
    expect(englishLabel.props.className).toContain("text-charcoal dark:text-neutral-100");
    expect(flattenStyle(englishButtonRow.props.style)).toMatchObject({ direction: "ltr", flexDirection: "row" });
    const englishChildren = React.Children.toArray(englishButtonRow.props.children);
    expect(englishChildren).toHaveLength(2);
    expect(englishChildren[1]).toEqual(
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
    expect(peekAuthReturn()).toEqual({ route: "progress" });
  });

  it.each([
    ["the shared dismissal is active", { dismissed: true, reviews: 2 }],
    ["no review has been completed", { dismissed: false, reviews: 0 }],
  ])("hides the prompt when %s", async (_case, state) => {
    jest.mocked(isSupabaseConfigured).mockReturnValue(true);
    mockSettings.accountPromoDismissed = state.dismissed;
    jest
      .mocked(getReviewStats)
      .mockImplementation(async () => ({ activity: [], activeDays: 0, totalReviews: state.reviews }));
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

  it("writes tile numbers in the interface's digits and expands More stats with figure explanations", async () => {
    const arabic = renderProgress();
    await waitFor(() => expect(arabic.getByText("٤٠٪")).toBeTruthy());
    expect(arabic.getByText("⁦٢ / ٢⁩")).toBeTruthy();
    expect(arabic.getAllByText("٢").length).toBeGreaterThan(0);
    expect(arabic.queryByText("40%")).toBeNull();
    expect(arabic.getByText("٢ / ٥ مكتملة")).toBeTruthy();
    expect(arabic.getByText(strings.ar.reflectionJourneyTitle)).toBeTruthy();

    arabic.unmount();
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
    const english = renderProgress();
    await waitFor(() => expect(english.getByText("40%")).toBeTruthy());
    expect(english.getByText("⁦2 / 2⁩")).toBeTruthy();
    for (const label of ["Memorized share", "Total memorized", "Current streak", "Total reviews"]) {
      expect(english.getByText(label)).toBeTruthy();
    }
    expect(english.queryByText("Average reviews per active day")).toBeNull();
    fireEvent.press(english.getByText("More stats"));
    for (const label of ["Longest consistency", "Average reviews per active day", "Full weeks", "Active days"]) {
      expect(english.getByText(label)).toBeTruthy();
    }
    fireEvent.press(english.getByLabelText("Memorized share: 40%"));
    expect(english.getByText(`Memorized share: ${strings.en.progressHelpMemorizedShare}`)).toBeTruthy();
  });

  it("hides streak figures when Show my streak is off, and counts full wird days only for a hafiz", async () => {
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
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
    expect(hidden.getByText(strings.en["pr.fullWeeks"])).toBeTruthy();
  });

  it("counts full wird days, including earlier plans, only for a hafiz (WP-25)", async () => {
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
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

  it("keeps last figures with a refresh warning when a later load fails, then retries", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const view = renderProgress();
    await waitFor(() => expect(view.getByText("٤٠٪")).toBeTruthy());
    jest.mocked(getTotalAyahCardCount).mockRejectedValueOnce(new Error("synthetic failure"));
    await act(async () => {
      mockReviewListener?.();
    });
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
    await act(async () => {
      fireEvent.press(view.getByText(strings.ar.progressStartReviewing));
      fireEvent.press(view.getByText(strings.ar.progressStartReviewing));
    });
    expect(mockRouterPush.mock.calls).toEqual([[{ pathname: "/flashcards/session", params: { scope: "daily" } }]]);
  });

  it("offers setup for empty surah progress only after confirming there is no plan", async () => {
    jest.mocked(loadHifzProgress).mockResolvedValueOnce({
      memorizedPages: 0,
      bands: { steady: 0, fair: 0, needsReview: 0 },
      juzComplete: [],
    });
    const view = renderProgress();
    expect(view.queryByText(strings.ar.surahSetUpPlan)).toBeNull();
    await view.findByText(strings.ar.achievementsTitle);
    expect(view.getByText(strings.ar.surahProgressEmpty)).toBeTruthy();
    expect(view.queryByText(strings.ar.surahSetUpPlan)).toBeNull();
    await act(async () => {
      mockReviewListener?.();
    });
    fireEvent.press(await view.findByText(strings.ar.surahSetUpPlan));
    expect(mockRouterPush).toHaveBeenCalledWith("/hifz/setup");
  });

  it("renders RTL achievement rows with explicit LTR layout direction, mirrored order, and horizontal recent content", async () => {
    const rtl = renderProgress();
    await waitFor(() => expect(rtl.getByText("أول مراجعة")).toBeTruthy());
    expect(
      flattenStyle(findAncestorByClassName(rtl.getByText("الإنجازات"), "items-center gap-3").props.style),
    ).toMatchObject({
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
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
    const ltr = renderProgress();
    await waitFor(() => expect(ltr.getByText("First Review")).toBeTruthy());
    expect(
      flattenStyle(findAncestorByClassName(ltr.getByText("Achievements"), "items-center gap-3").props.style),
    ).toMatchObject({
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

describe("Surah progress browser, achievement grid, and long-term rows", () => {
  beforeEach(() => {
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
    mockOpenMushaf.mockClear();
  });

  it("searches surah progress by English/Arabic/number and sorts by memorized share", () => {
    const surahs = [
      { surah: 1, nameEnglish: "Al-Fatihah", nameArabic: "الفاتحة", totalCards: 7, memorized: 7 },
      { surah: 2, nameEnglish: "Al-Baqarah", nameArabic: "البقرة", totalCards: 286, memorized: 20 },
      { surah: 112, nameEnglish: "Al-Ikhlas", nameArabic: "الإخلاص", totalCards: 4, memorized: 1 },
    ];
    const view = render(<SurahProgressBrowser data={surahs} isDark={false} s={strings.en} />);
    const names = () => view.getAllByText(/^Al-/).map((n) => n.props.children);
    expect(names()).toEqual(["Al-Fatihah", "Al-Baqarah", "Al-Ikhlas"]);

    fireEvent.press(view.getByText(strings.en.surahSortLeast));
    expect(names()).toEqual(["Al-Baqarah", "Al-Ikhlas", "Al-Fatihah"]);
    fireEvent.press(view.getByText(strings.en.surahSortMost));
    expect(names()).toEqual(["Al-Fatihah", "Al-Ikhlas", "Al-Baqarah"]);

    const search = view.getByLabelText(strings.en.surahSearchPlaceholder);
    fireEvent.changeText(search, "baq");
    expect(names()).toEqual(["Al-Baqarah"]);
    fireEvent.press(view.getByRole("button", { name: /Al-Baqarah/ }));
    expect(mockOpenMushaf).toHaveBeenCalledWith({ surah: 2, ayah: 1 });
    fireEvent.changeText(search, "الإخلاص");
    expect(names()).toEqual(["Al-Ikhlas"]);
    fireEvent.changeText(search, "١١٢");
    expect(names()).toEqual(["Al-Ikhlas"]);
    fireEvent.changeText(search, "zzz");
    expect(view.getByText(strings.en.surahNoMatches)).toBeTruthy();
  });

  it("collapses juz completion badges into one expandable row with no rarity chip (GR1-01)", () => {
    const badge = (
      id: string,
      unlocked: boolean,
      overrides: Partial<AchievementDashboardItem> = {},
    ): AchievementDashboardItem =>
      ({
        id,
        category: "completion",
        titleKey: "achievement.juzCompleted.title",
        descriptionKey: "achievement.juzCompleted.description",
        icon: "book",
        rarity: "rare",
        target: 1,
        unlockedAt: unlocked ? "2026-11-01T00:00:00.000Z" : null,
        seenAt: null,
        localPayload: {},
        publicPayload: {},
        progress: null,
        ...overrides,
      }) as AchievementDashboardItem;

    const items = [
      badge("first_review", true, { category: "reviews", titleKey: "achievement.firstReview.title" }),
      ...Array.from({ length: 30 }, (_, i) => badge(`juz_${String(i + 1).padStart(2, "0")}_completed`, i < 3)),
    ];
    const view = render(<AchievementGrid items={items} />);
    const group = view.getByRole("button", { name: "Juz completions ⁦3/30⁩" });
    expect(group.props.accessibilityState?.expanded).toBe(false);
    expect(view.queryByText(/^(Common|Uncommon|Rare|Epic|Legendary)$/)).toBeNull();
    fireEvent.press(group);
    expect(group.props.accessibilityState?.expanded).toBe(true);
    expect(view.queryByText(/^(Common|Uncommon|Rare|Epic|Legendary)$/)).toBeNull();
  });

  it("renders juz roadmap, pace, prayer-ready surahs, Arabic revision cycle, and hides when empty", () => {
    const pages = Array.from({ length: 23 }, (_, i) => ({
      page: 582 + i,
      state: i >= 18 ? ("done" as const) : i === 17 ? ("now" as const) : ("ahead" as const),
    }));
    const progress = {
      roadmap: { juz: 30, pages, done: 5, total: 23, weeks: 19 },
      cycle: null,
      prayerReady: ["Al-Ikhlas", "Al-Falaq"],
    };
    const view = render(<LongTermRows progress={progress} language="en" />);
    expect(view.getByText("Juz 30: 5 of 23 pages")).toBeTruthy();
    expect(view.getByText(strings.en["pr.roadmap.now"])).toBeTruthy();
    expect(view.getByText("At this pace, Juz 30 in about 19 weeks.")).toBeTruthy();
    expect(view.getByText("Ready to recite in prayer: Al-Ikhlas and Al-Falaq")).toBeTruthy();
    expect(view.queryByText(/Revision cycle/)).toBeNull();

    view.rerender(
      <LongTermRows
        progress={{ roadmap: null, cycle: { kind: "cycle", n: 3, covered: 120, total: 604 }, prayerReady: [] }}
        language="ar"
      />,
    );
    expect(view.getByText("دورة المراجعة ٣: ١٢٠ من ٦٠٤ صفحات")).toBeTruthy();

    view.rerender(<LongTermRows progress={{ roadmap: null, cycle: null, prayerReady: [] }} language="en" />);
    expect(view.toJSON()).toBeNull();
  });

  it("announces a grouped RTL toast and opens the list, acknowledging it once", () => {
    mockSettings = makeSettings({ uiLanguage: "ar", effectiveTheme: "white" });
    const onDismiss = jest.fn();
    const onOpen = jest.fn();
    const view = render(
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <AchievementNotice id="first_review" moreCount={2} onDismiss={onDismiss} onOpen={onOpen} />
      </SafeAreaProvider>,
    );
    const title = view.getByText("أول مراجعة +٢ آخر");
    expect(flattenStyle(title.props.style).writingDirection).toBe("rtl");
    fireEvent.press(view.getByText(strings.ar.achievementsViewAll));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("holds a small notice for four seconds but waits for Continue on a milestone", () => {
    jest.useFakeTimers();
    try {
      mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "dark" });
      const onDismiss = jest.fn();
      const toast = render(
        <SafeAreaProvider initialMetrics={safeAreaMetrics}>
          <AchievementNotice id="first_review" moreCount={0} onDismiss={onDismiss} onOpen={jest.fn()} />
        </SafeAreaProvider>,
      );
      act(() => jest.advanceTimersByTime(3999));
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(201));
      expect(onDismiss).toHaveBeenCalledTimes(1);
      toast.unmount();
      const screen = render(
        <SafeAreaProvider initialMetrics={safeAreaMetrics}>
          <AchievementNotice id="fifteen_juz_completed" moreCount={0} onDismiss={onDismiss} onOpen={jest.fn()} />
        </SafeAreaProvider>,
      );
      act(() => jest.advanceTimersByTime(10000));
      expect(screen.getByText("Half the Quran")).toBeTruthy();
      expect(onDismiss).toHaveBeenCalledTimes(1);
      fireEvent.press(screen.getByText("Continue"));
      expect(onDismiss).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
