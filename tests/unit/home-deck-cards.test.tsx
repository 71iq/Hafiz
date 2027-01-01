import React from "react";
import { I18nManager, StyleSheet, useWindowDimensions } from "react-native";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { Languages, Layers } from "lucide-react-native";
import { nextCelebration, celebrationTier } from "@/lib/achievements/celebration";
import { KHATM_KEY } from "@/lib/engagement/missed-moments";
import HomeScreen, { mergeUnlockQueue, unlocksBesideMoment } from "@/app/(tabs)/home";
import type { DeckCardsSheet } from "@/components/flashcards/DeckCardsSheet";
import type { DeckReviewSettingsSheet } from "@/components/flashcards/DeckReviewSettingsSheet";
import type { SmartDeckFilterSheet } from "@/components/flashcards/SmartDeckFilterSheet";
import { HijriCheckCard } from "@/components/habit/HijriCheckCard";
import { TimingOfferCard } from "@/components/habit/TimingOfferCard";
import { ElsewhereBackCard, WelcomeBackHomeCard } from "@/components/habit/WelcomeBackHomeCard";
import { Card } from "@/components/ui/Card";
import { getUnseenUnlocks } from "@/lib/achievements/queries";
import type { AchievementUnlock } from "@/lib/achievements/types";
import { toArabicNumber } from "@/lib/arabic";
import { clearAuthReturn, peekAuthReturn } from "@/lib/auth/return-origin";
import { consumePendingDeepLink } from "@/lib/deep-link";
import { useHomeCard } from "@/lib/engagement/use-home-card";
import { welcomeBackPlacement } from "@/lib/engagement/welcome-back";
import { getDeckTodayStats, MEANINGS_DECK_ID, readDeckReviewSettings } from "@/lib/fsrs/queries";
import { type BuiltInDeckFilter, readSmartDeckFilter, SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { type HabitOverview, markFullWirdIfComplete } from "@/lib/habit/queries";
import { celebratedKey, parseHabitSettings } from "@/lib/habit/settings";
import type { TodayWird } from "@/lib/hifz/pages";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { getReflectionJourneySummary } from "@/lib/reflection-journey/queries";
import { readDailyDeckIds } from "@/lib/study/daily-decks";
import { addStudyMore, type DailyQueue, type DailyQueueItem } from "@/lib/study/daily-queue";
import { DAILY_SESSION_HREF, loadStudyState, resolveStudy, type StudyState } from "@/lib/study/resolve";
import { textStartStyle } from "@/lib/ui/direction";
import { VIEWPORT_BREAKPOINTS } from "@/lib/ui/viewport";
import { deferred } from "@/tests/jest/async";
import { makeSettings } from "@/tests/jest/settings";

type CardsProps = React.ComponentProps<typeof DeckCardsSheet>;
type ReviewProps = React.ComponentProps<typeof DeckReviewSettingsSheet>;
type FilterProps = React.ComponentProps<typeof SmartDeckFilterSheet>;
type Stats = Awaited<ReturnType<typeof getDeckTodayStats>>;

const mockDismissAccountPromo = jest.fn();
const mockSettings = makeSettings({
  effectiveTheme: "white",
  dismissAccountPromo: () => mockDismissAccountPromo(),
  themeColors: { surface: "#ffffff", surfaceLow: "#eeeeee", surfaceMid: "#dddddd", surfaceHigh: "#cccccc", surfaceDim: "#123456", surfaceBright: "#ffffff" },
});
const mockDatabase = {
  getAllAsync: jest.fn(async () => [{ number: 7, name_arabic: "اسم تجريبي", name_english: "Fixture chapter" }]),
  getFirstAsync: jest.fn(async (_sql: string): Promise<unknown> => null),
  runAsync: jest.fn(() => { throw new Error("Database writes forbidden in home fixture"); }),
};
const mockRouterPush = jest.fn();
const mockPrefetch = jest.fn();
let mockCards: CardsProps | undefined;
let mockReview: ReviewProps | undefined;
let mockFilter: FilterProps | undefined;
let mockParams: { section?: string } = {};
let mockSyncConfigured = false;
let mockHabit: HabitOverview | null = null;
let mockWird: TodayWird | null | undefined = undefined;
let mockInbox = 0;
let mockLooksDue = 0;
const mockAuthState: { user: { id: string } | null; isLoading: boolean; isInitialized: boolean } = {
  user: { id: "isolated-home-user" }, isLoading: false, isInitialized: true,
};

const ZERO: Stats = { total: 0, newCount: 0, dueCount: 0, learningCount: 0, reviewCount: 0, heldBack: 0 };
const smartStats: Stats = { ...ZERO, total: 17 };
const vocabStats: Stats = { total: 29, newCount: 7, dueCount: 11, learningCount: 3, reviewCount: 8, heldBack: 0 };

jest.mock("@react-navigation/native", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useIsFocused: () => true, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockRouterPush, prefetch: mockPrefetch, setParams: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ getState: () => ({ type: "tab" }) }),
  router: { navigate: jest.fn() },
}));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector?: (s: typeof mockAuthState) => unknown) => (selector ? selector(mockAuthState) : mockAuthState),
}));
jest.mock("@/lib/supabase", () => ({ ...jest.requireActual("@/lib/supabase"), isSupabaseConfigured: () => mockSyncConfigured }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => mockSettings }));
jest.mock("@/lib/fsrs/queries", () => ({
  ...jest.requireActual<typeof import("@/lib/fsrs/queries")>("@/lib/fsrs/queries"),
  getDeckTodayStats: jest.fn(), readDeckReviewSettings: jest.fn(), getMemorizedAyahCardCount: jest.fn(async () => 0),
}));
jest.mock("@/lib/fsrs/smart-decks", () => ({
  ...jest.requireActual<typeof import("@/lib/fsrs/smart-decks")>("@/lib/fsrs/smart-decks"),
  migrateLegacyRetentionDecks: jest.fn(async () => undefined), readSmartDeckFilter: jest.fn(),
}));
jest.mock("@/lib/fsrs/review-events", () => ({ subscribeReviewActivity: () => () => {} }));
jest.mock("@/lib/sync/events", () => ({ subscribeSyncCompleted: () => () => {} }));
jest.mock("@/lib/achievements/queries", () => ({
  getUnseenUnlocks: jest.fn(async () => []), markAchievementsSeen: jest.fn(async () => {}), subscribeAchievementUnlocks: () => () => {},
}));
jest.mock("@/lib/reflection-journey/queries", () => ({
  getReflectionJourneySummary: jest.fn(async () => ({ totalLevels: 0, completedLevels: 0, currentLevelId: null, currentLevelTitle: null })),
}));
jest.mock("@/components/ui/ScreenContent", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Screen: ({ children }: { children: React.ReactNode }) => <View>{children}</View>, ScreenScrollView: ({ children }: { children: React.ReactNode }) => <View testID="home-scroll">{children}</View>, TAB_SCREEN_BOTTOM_INSET: 0 };
});
jest.mock("@/components/flashcards/DeckCardsSheet", () => ({ DeckCardsSheet: (p: CardsProps) => { mockCards = p; return null; } }));
jest.mock("@/components/flashcards/DeckReviewSettingsSheet", () => ({ DeckReviewSettingsSheet: (p: ReviewProps) => { mockReview = p; return null; } }));
jest.mock("@/components/flashcards/SmartDeckFilterSheet", () => ({ SmartDeckFilterSheet: (p: FilterProps) => { mockFilter = p; return null; } }));
jest.mock("@/components/SearchCommand", () => ({ SearchCommand: () => null }));
jest.mock("@/lib/habit/use-habit-overview", () => ({
  useHabitOverview: () => ({ overview: mockHabit, failed: false, refresh: async () => {} }), subscribeHabitChanged: () => () => {},
}));
jest.mock("@/components/habit/HabitBreakSheet", () => ({ HabitBreakSheet: () => null }));
jest.mock("@/components/habit/LinksSheet", () => ({ LinksSheet: () => null }));
jest.mock("@/components/habit/WirdStreakCard", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { WirdStreakCard: () => <View testID="home-streak-card" /> };
});
jest.mock("@/lib/engagement/use-home-card", () => {
  const actual = jest.requireActual<typeof import("@/lib/engagement/use-home-card")>("@/lib/engagement/use-home-card");
  return { ...actual, useHomeCard: jest.fn(actual.useHomeCard) };
});
jest.mock("@/lib/hifz/use-today-wird", () => ({
  useTodayWird: () => ({ wird: mockWird, inboxCount: mockInbox, remediationDue: 0, monthlyCheckDue: false, secondLooksDue: mockLooksDue, nextLookAt: null, refresh: async () => {} }),
}));
jest.mock("@/lib/habit/queries", () => ({
  ...jest.requireActual<typeof import("@/lib/habit/queries")>("@/lib/habit/queries"), markFullWirdIfComplete: jest.fn(async () => undefined),
}));
jest.mock("@/lib/study/resolve", () => ({
  ...jest.requireActual<typeof import("@/lib/study/resolve")>("@/lib/study/resolve"), loadStudyState: jest.fn(), resolveStudy: jest.fn(),
}));
jest.mock("@/lib/study/daily-decks", () => ({
  ...jest.requireActual<typeof import("@/lib/study/daily-decks")>("@/lib/study/daily-decks"), readDailyDeckIds: jest.fn(), settleAutomaticDecks: jest.fn(async () => undefined),
}));
jest.mock("@/lib/meanings/candidates", () => ({
  getMeaningsTodayStats: (db: unknown, settings: unknown) =>
    jest.requireMock<typeof import("@/lib/fsrs/queries")>("@/lib/fsrs/queries").getDeckTodayStats(db as never, "meanings", settings as never),
}));
jest.mock("@/lib/study/daily-queue", () => ({
  ...jest.requireActual<typeof import("@/lib/study/daily-queue")>("@/lib/study/daily-queue"), addStudyMore: jest.fn(async () => undefined),
}));
jest.mock("@/components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("@/components/habit/TimingOfferCard", () => ({ TimingOfferCard: jest.fn(() => null) }));
jest.mock("@/components/habit/HijriCheckCard", () => ({ HijriCheckCard: jest.fn(() => null) }));
jest.mock("@/components/habit/WelcomeBackHomeCard", () => ({ ElsewhereBackCard: jest.fn(() => null), WelcomeBackHomeCard: jest.fn(() => null) }));
jest.mock("@/lib/engagement/welcome-back", () => {
  const actual = jest.requireActual<typeof import("@/lib/engagement/welcome-back")>("@/lib/engagement/welcome-back");
  return { ...actual, welcomeBackPlacement: jest.fn(actual.welcomeBackPlacement) };
});
jest.mock("@/components/achievements/AchievementNotice", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { AchievementNotice: () => <View testID="home-unlock-toast" /> };
});
jest.mock("@/components/notifications/WirdReminderBanner", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { WirdReminderBanner: () => <View testID="home-reminder-banner" /> };
});

const cards = () => { if (!mockCards) throw new Error("Cards sheet not rendered"); return mockCards; };
const review = () => { if (!mockReview) throw new Error("Review sheet not rendered"); return mockReview; };
const filter = () => { if (!mockFilter) throw new Error("Filter sheet not rendered"); return mockFilter; };
function card(view: ReturnType<typeof render>, title: string) {
  let node = view.getByText(title).parent;
  while (node && node.type !== Card) node = node.parent;
  if (!node) throw new Error("Missing real deck card");
  return node;
}
const startTarget = (view: ReturnType<typeof render>, title: string) => within(card(view, title)).getByLabelText(title);
const width = (value: number) => jest.mocked(useWindowDimensions).mockReturnValue({ width: value, height: 900, scale: 1, fontScale: 1 });

async function home({ openDecks = true }: { openDecks?: boolean } = {}) {
  const view = render(<HomeScreen />);
  await waitFor(() => expect(jest.mocked(loadStudyState)).toHaveBeenCalled());
  await act(async () => {});
  if (openDecks) {
    fireEvent.press(view.getByText(strings[mockSettings.uiLanguage].studyAllDecks));
    await waitFor(() => expect(jest.mocked(getDeckTodayStats)).toHaveBeenCalledTimes(6));
    await act(async () => {});
  }
  return view;
}

const pagePlanWird = (): TodayWird => ({
  plan: { unit: "page" }, daily: { backlog: false }, todo: [], done: [], total: 0, newLines: 0,
  memorizeLinesToday: 0, memorizeDoneToday: false, remainingMinutes: 0, memorizedPages: 3,
} as unknown as TodayWird);

const queueOf = (list: { state: number; virtual?: boolean }[], overrides: Partial<DailyQueue> = {}): DailyQueue => {
  const items = list.map(({ state, virtual = false }, i): DailyQueueItem =>
    ({ card: { id: `card-${i}`, deck_id: SMART_DECK_IDS.mutashabihat, state }, settings: {}, virtual }) as unknown as DailyQueueItem,
  );
  return {
    planCards: [], cards: items, heldBack: 0, streakCards: 10, baseBudget: 20, budget: 20, studiedToday: 0,
    deckIds: [SMART_DECK_IDS.mutashabihat, SMART_DECK_IDS.similarTails, MEANINGS_DECK_ID],
    perDeck: items.length > 0 ? { [SMART_DECK_IDS.mutashabihat]: items.length } : {}, studiedPerDeck: {}, leftAtBase: items.length, ...overrides,
  };
};

const habitOverview = (doneToday: boolean, minimumProgressToday: number): HabitOverview => ({
  streak: { doneToday, makeUpPending: false },
  headline: doneToday ? { kind: "done_today", length: 1 } : { kind: "at_risk", length: 1 },
  minimumProgressToday, days: [], today: "2026-11-25", settings: { showZayt: false, elsewhere: null, restWeekdays: null },
} as unknown as HabitOverview);

const makeState = (step: StudyState["step"], queue: DailyQueue | null, extra: Partial<StudyState> = {}): StudyState => ({
  step, queue, remediationDue: 0, memorizeOpen: false, secondLooksDue: 0, planLeft: 0, ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(welcomeBackPlacement).mockImplementation(jest.requireActual<typeof import("@/lib/engagement/welcome-back")>("@/lib/engagement/welcome-back").welcomeBackPlacement);
  mockParams = {};
  mockHabit = null;
  mockWird = undefined;
  mockInbox = 0;
  mockLooksDue = 0;
  jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "no_plan" }, null));
  jest.mocked(resolveStudy).mockResolvedValue({ kind: "home", reason: "no_plan" });
  jest.mocked(readDailyDeckIds).mockResolvedValue([SMART_DECK_IDS.mutashabihat, SMART_DECK_IDS.similarTails, MEANINGS_DECK_ID]);
  mockCards = mockReview = mockFilter = undefined;
  Object.assign(mockSettings, { isDark: false, isRTL: false, uiLanguage: "en", accountPromoDismissed: false });
  jest.spyOn(jest.requireActual<typeof import("react-native")>("react-native"), "useWindowDimensions");
  width(390);
  jest.replaceProperty(I18nManager, "isRTL", false);
  jest.mocked(getDeckTodayStats).mockImplementation(async (_db, id) => ({ ...(id === MEANINGS_DECK_ID ? vocabStats : smartStats) }));
  jest.mocked(readSmartDeckFilter).mockResolvedValue({ type: "all" });
  jest.mocked(readDeckReviewSettings).mockImplementation(jest.requireActual<typeof import("@/lib/fsrs/queries")>("@/lib/fsrs/queries").readDeckReviewSettings);
  mockDatabase.getFirstAsync.mockResolvedValue(null);
  mockAuthState.user = { id: "isolated-home-user" };
  mockSyncConfigured = false;
  consumePendingDeepLink();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  if (typeof globalThis.fetch === "function") jest.spyOn(globalThis, "fetch").mockImplementation(() => { throw new Error("Remote access forbidden in home fixture"); });
});

afterEach(() => {
  cleanup();
  expect(
    mockDatabase.runAsync.mock.calls.filter(
      ([sql, params]: unknown[]) =>
        !String(sql).startsWith("INSERT INTO engagement_log") &&
        !(Array.isArray(params) && params[0] === "device_home_header_digits") &&
        !(Array.isArray(params) && params[0] === "habit_month_calendar" && params[2] === "1970-01-01T00:00:00.000Z"),
    ),
  ).toEqual([]);
  jest.restoreAllMocks();
});

describe.each(["en", "ar"] satisfies ("en" | "ar")[])("Home screen in %s", (language) => {
  const num = (v: number | string) => (language === "ar" ? toArabicNumber(Number(v)) : String(v));
  const s = strings[language];

  beforeEach(() => {
    Object.assign(mockSettings, { uiLanguage: language, isRTL: language === "ar" });
    jest.replaceProperty(I18nManager, "isRTL", language === "ar");
  });

  it.each(
    language === "en"
      ? [{ compact: true, dark: false }, { compact: false, dark: true }]
      : [{ compact: true, dark: true }, { compact: false, dark: false }],
  )("preserves compact=$compact dark=$dark deck card presentation and separate actions", async ({ compact, dark }) => {
    mockSettings.isDark = dark;
    width(compact ? 390 : 1280);
    const view = await home();
    for (const [title, subtitle, stats, Icon] of [
      [s.smartDeckRetentionTitle, `${s.smartDeckRetentionSubtitle} · ${s.smartDeckFilterAll}`, smartStats, Layers],
      [s.vocabDeckTitle, s.vocabDeckSubtitle, vocabStats, Languages],
    ] as const) {
      const node = card(view, title);
      const scope = within(node);
      const heading = scope.getByText(title);
      const sub = scope.getByText(subtitle);
      expect(heading.props.numberOfLines).toBe(compact ? undefined : 1);
      expect(sub.props.numberOfLines).toBe(compact ? undefined : 1);
      expect(StyleSheet.flatten(heading.props.style)).toMatchObject({ fontSize: 14, ...textStartStyle(language === "ar"), writingDirection: language === "ar" ? "rtl" : "ltr" });
      expect(StyleSheet.flatten(sub.props.style)).toMatchObject({ fontSize: 11, lineHeight: 16, ...textStartStyle(language === "ar") });
      expect(scope.UNSAFE_getByType(Icon).props).toMatchObject({ size: 18, color: dark ? "#2dd4bf" : "#0d9488" });
      expect(node.props).toMatchObject({ elevation: "low", className: "px-4 py-3 rounded-3xl", style: { opacity: 1 } });
      const layout = React.Children.toArray(node.props.children)[1] as React.ReactElement<any>;
      expect(layout.props.className).toBe(compact ? "gap-3" : "items-center gap-3");
      expect(React.Children.count(layout.props.children)).toBe(compact ? 2 : 4);
      const row = (compact ? React.Children.toArray(layout.props.children)[0] : layout) as React.ReactElement<any>;
      expect(StyleSheet.flatten(row.props.style)).toMatchObject({ direction: "ltr", flexDirection: language === "ar" ? "row-reverse" : "row" });
      expect(scope.queryByText(num(stats.total))).toBeNull();
      for (const label of [s.deckCardsFilterNew, s.deckCardsFilterLearning, s.deckCardsFilterReview]) expect(scope.getByText(label)).toBeTruthy();
      for (const [val, light, darkC] of [[stats.newCount, "#16a34a", "#4ade80"], [stats.learningCount, "#d97706", "#fbbf24"], [stats.reviewCount, "#dc2626", "#f87171"]] as const) {
        expect(scope.getAllByText(num(val)).some((n) => StyleSheet.flatten(n.props.style).color === (dark ? darkC : light))).toBe(val > 0);
      }
      const nothingDue = scope.queryByText(s.homeDeckNothingDue, { includeHiddenElements: true });
      expect(nothingDue !== null).toBe(stats.newCount + stats.dueCount === 0);
      expect(scope.getByLabelText([
        `${stats.newCount} ${s.deckCardsFilterNew}`, `${stats.learningCount} ${s.deckCardsFilterLearning}`,
        `${stats.reviewCount} ${s.deckCardsFilterReview}`, ...(nothingDue ? [s.homeDeckNothingDue] : []),
      ].join(", "))).toBeTruthy();
      const start = startTarget(view, title);
      expect(start.props.accessibilityRole).toBe("button");
      expect(StyleSheet.flatten(start.props.style)).toMatchObject({ position: "absolute", backgroundColor: "transparent" });
      let parent = scope.getByRole("button", { name: interpolate(s.progressOpenDeckCards, { deck: title }) }).parent;
      while (parent && parent !== node) { expect(parent).not.toBe(start); parent = parent.parent; }
    }

    const smartCardsBtn = view.getByRole("button", { name: interpolate(s.progressOpenDeckCards, { deck: s.smartDeckRetentionTitle }) });
    const vocabCardsBtn = view.getByRole("button", { name: interpolate(s.progressOpenDeckCards, { deck: s.vocabDeckTitle }) });
    const smartCtrl = view.getByRole("button", { name: interpolate(s.homeDeckFilterSettings, { deck: s.smartDeckRetentionTitle }) });
    const vocabCtrl = view.getByRole("button", { name: interpolate(s.homeDeckSettingsFor, { deck: s.vocabDeckTitle }) });
    const stop = jest.fn();
    for (const [btn, sheet, deckId] of [
      [smartCardsBtn, cards, SMART_DECK_IDS.retention],
      [smartCtrl, filter, SMART_DECK_IDS.retention],
      [vocabCardsBtn, cards, MEANINGS_DECK_ID],
      [vocabCtrl, review, MEANINGS_DECK_ID],
    ] as const) {
      fireEvent.press(btn, { stopPropagation: stop });
      expect(sheet()).toMatchObject({ visible: true, deckId });
      act(() => sheet().onClose());
      expect(sheet().visible).toBe(false);
      fireEvent.press(btn, {});
      expect(sheet().deckId).toBe(deckId);
      act(() => sheet().onClose());
    }
    expect(stop).toHaveBeenCalledTimes(4);
    expect(mockRouterPush).not.toHaveBeenCalled();

    fireEvent.press(startTarget(view, s.smartDeckRetentionTitle));
    expect(cards()).toMatchObject({ visible: true, deckId: SMART_DECK_IDS.retention });
    act(() => cards().onClose());
    fireEvent.press(startTarget(view, s.vocabDeckTitle));
    expect(mockRouterPush.mock.calls).toEqual([[{ pathname: "/flashcards/session", params: { deckId: MEANINGS_DECK_ID } }]]);
  });

  it("handles empty smart deck, heldBack caption, inclusive phoneLarge breakpoint resize, and deck order/Off link", async () => {
    // Empty smart deck disabled + empty vocab omitted
    jest.mocked(getDeckTodayStats).mockResolvedValue({ ...ZERO, newCount: 37, dueCount: 31, reviewCount: 31 });
    const v1 = await home();
    expect(card(v1, s.smartDeckRetentionTitle).props.style).toEqual({ opacity: 0.55 });
    const start = startTarget(v1, s.smartDeckRetentionTitle);
    expect(start.props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(start);
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(v1.queryByText(s.vocabDeckTitle)).toBeNull();
    const stop = jest.fn();
    fireEvent.press(v1.getByRole("button", { name: interpolate(s.progressOpenDeckCards, { deck: s.smartDeckRetentionTitle }) }), { stopPropagation: stop });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(cards()).toMatchObject({ visible: true, deckId: SMART_DECK_IDS.retention });
    v1.unmount();

    // heldBack caption + a11y
    jest.mocked(getDeckTodayStats).mockReset().mockImplementation(async (_db, id) =>
      id === SMART_DECK_IDS.retention ? { total: 995, newCount: 5, dueCount: 12, learningCount: 2, reviewCount: 10, heldBack: 30 }
        : id === MEANINGS_DECK_ID ? { ...vocabStats } : { ...ZERO },
    );
    const v2 = await home();
    const retention = within(card(v2, s.smartDeckRetentionTitle));
    const heldBack = interpolate(s.deckHeldBackToday, { n: num(30) });
    expect(retention.getByText(heldBack, { includeHiddenElements: true })).toBeTruthy();
    expect(retention.queryByText(num(995))).toBeNull();
    expect(retention.getByLabelText(`5 ${s.deckCardsFilterNew}, 2 ${s.deckCardsFilterLearning}, 10 ${s.deckCardsFilterReview}, ${heldBack}`)).toBeTruthy();
    const vocab = within(card(v2, s.vocabDeckTitle));
    expect(vocab.queryByText(s.homeDeckNothingDue, { includeHiddenElements: true })).toBeNull();
    expect(vocab.queryByText(interpolate(s.deckHeldBackToday, { n: num(0) }), { includeHiddenElements: true })).toBeNull();
    v2.unmount();

    // Breakpoint resize
    jest.mocked(getDeckTodayStats).mockReset().mockImplementation(async (_db, id) => ({ ...(id === MEANINGS_DECK_ID ? vocabStats : smartStats) }));
    width(VIEWPORT_BREAKPOINTS.phoneLarge);
    const v3 = await home();
    expect(v3.getByText(s.smartDeckRetentionTitle).props.numberOfLines).toBeUndefined();
    width(VIEWPORT_BREAKPOINTS.phoneLarge + 1);
    v3.rerender(<HomeScreen />);
    expect(v3.getByText(s.smartDeckRetentionTitle).props.numberOfLines).toBe(1);
    expect(v3.getByText(s.vocabDeckTitle).props.numberOfLines).toBe(1);
    expect(jest.mocked(getDeckTodayStats)).toHaveBeenCalledTimes(6);

    // Order, Off deck settings link, and mistakes drill
    const order = [s.smartDeckMutashabihatTitle, s.smartDeckSimilarTailsTitle, s.vocabDeckTitle, s.smartDeckRetentionTitle, s.smartDeckQiraatTitle, s.smartDeckReasonsTitle];
    expect(v3.getAllByText(/.+/).map((n) => n.props.children).filter((t) => order.includes(t))).toEqual(order);
    for (const deck of order) {
      const settingsLabel = deck === s.vocabDeckTitle ? s.homeDeckSettingsFor : s.homeDeckFilterSettings;
      expect(v3.getByRole("button", { name: interpolate(s.progressOpenDeckCards, { deck }) })).toBeTruthy();
      expect(v3.getByRole("button", { name: interpolate(settingsLabel, { deck }) })).toBeTruthy();
    }
    expect(within(card(v3, s.vocabDeckTitle)).queryByText(s.studyDeckOff)).toBeNull();
    const qiraat = within(card(v3, s.smartDeckQiraatTitle));
    expect(qiraat.queryByText(s.deckCardsFilterNew)).toBeNull();
    expect(within(card(v3, s.smartDeckRetentionTitle)).getByText(s.deckCardsFilterNew)).toBeTruthy();
    fireEvent.press(qiraat.getByLabelText(`${s.smartDeckQiraatTitle}. ${s.studyDeckOff}. ${s.studyDeckOffHint}`), { stopPropagation: jest.fn() });
    expect(mockRouterPush).toHaveBeenCalledWith({ pathname: "/(tabs)/settings", params: { category: "general", section: "daily-study" } });
    v3.unmount();

    mockWird = pagePlanWird();
    mockInbox = 3;
    jest.mocked(getDeckTodayStats).mockClear();
    const v4 = await home();
    fireEvent.press(v4.getByText(interpolate(s.hifzInboxCount, { n: num(3) })));
    expect(mockRouterPush).toHaveBeenCalledWith({ pathname: "/hifz/review", params: { mode: "mistakes" } });
  });

  it("formats all smart deck filter variants only on smart cards", async () => {
    const cases: { name: string; value: BuiltInDeckFilter; tail: () => string }[] = [
      { name: "all", value: { type: "all" }, tail: () => s.smartDeckFilterAll },
      { name: "surah range", value: { type: "surah", surahs: [7], ranges: [{ surah: 7, ayahStart: 3, ayahEnd: 5 }] }, tail: () => `${language === "ar" ? "اسم تجريبي" : "Al-Araf"} ${num(3)}-${num(5)}` },
      { name: "multiple ranges", value: { type: "surah", surahs: [7, 8], ranges: [{ surah: 7, ayahStart: 3, ayahEnd: 5 }, { surah: 8, ayahStart: 1, ayahEnd: 2 }] }, tail: () => (language === "ar" ? "سورتان" : "2 surahs") },
      { name: "unknown single surah", value: { type: "surah", surahs: [99] }, tail: () => num(99) },
      { name: "multiple surahs", value: { type: "surah", surahs: [7, 8] }, tail: () => (language === "ar" ? "سورتان" : "2 surahs") },
      { name: "juz", value: { type: "juz", juzNumbers: [2, 5] }, tail: () => (language === "ar" ? `الجزء ${num(2)}، ${num(5)}` : "Juz 2, 5") },
    ];
    jest.mocked(readSmartDeckFilter).mockResolvedValue(cases[0].value);
    const view = await home();
    for (const [index, entry] of cases.entries()) {
      if (index > 0) {
        jest.mocked(readSmartDeckFilter).mockResolvedValue(entry.value);
        await act(async () => { filter().onSaved("saved"); });
        await waitFor(() =>
          expect(within(card(view, s.smartDeckRetentionTitle)).getByText(`${s.smartDeckRetentionSubtitle} · ${entry.tail()}`)).toBeTruthy(),
        );
      } else {
        expect(within(card(view, s.smartDeckRetentionTitle)).getByText(`${s.smartDeckRetentionSubtitle} · ${entry.tail()}`)).toBeTruthy();
      }
      expect(within(card(view, s.vocabDeckTitle)).getByText(s.vocabDeckSubtitle)).toBeTruthy();
    }
  });

  it("drives daily study header states, resolver isolation, Study more, shortfall, All decks toggle, and full-wird check", async () => {
    mockWird = pagePlanWird();
    // Budget count + single Study tap
    mockHabit = habitOverview(false, 0);
    const twelve = [...Array.from({ length: 7 }, () => ({ state: 2 })), ...Array.from({ length: 5 }, () => ({ state: 0, virtual: true }))];
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "cards", href: DAILY_SESSION_HREF }, queueOf(twelve)));
    const v1 = await home({ openDecks: false });
    expect(v1.getByText(num(12))).toBeTruthy();
    expect(v1.getByText(interpolate(s.homeDueNew, { due: num(7), new: num(5) }))).toBeTruthy();
    fireEvent.press(v1.getByText(s.studyStart));
    fireEvent.press(v1.getByText(s.studyStart));
    expect(resolveStudy).not.toHaveBeenCalled();
    expect(mockRouterPush.mock.calls).toEqual([[DAILY_SESSION_HREF]]);
    v1.unmount();

    // Unrelated dashboard failure still delivers step to useHomeCard
    jest.mocked(getReflectionJourneySummary).mockRejectedValueOnce(new Error("corrupt journey row"));
    const v2 = await home({ openDecks: false });
    expect(v2.getByText(s.homeLoadFailed)).toBeTruthy();
    await waitFor(() => expect(jest.mocked(useHomeCard).mock.calls.at(-1)?.[2].step).toEqual({ kind: "cards", href: DAILY_SESSION_HREF }));
    v2.unmount();

    // Continue once graded, All done when minimum met
    mockHabit = habitOverview(false, 0.4);
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "review", href: "/hifz/review" }, queueOf([])));
    const v3 = await home({ openDecks: false });
    expect(v3.getByText(s.studyContinue)).toBeTruthy();
    expect(v3.queryByText(s.studyStart)).toBeNull();
    v3.unmount();

    mockHabit = habitOverview(true, 1);
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([])));
    const v4 = await home({ openDecks: false });
    expect(v4.getByText(s.studyAllDone)).toBeTruthy();
    expect(v4.queryByText(s.studyStart)).toBeNull();
    expect(v4.queryByText(s.studyContinue)).toBeNull();
    v4.unmount();

    // Shortfall + Study more
    mockRouterPush.mockClear();
    mockHabit = habitOverview(false, 0.5);
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([], { heldBack: 30 })));
    const v5 = await home({ openDecks: false });
    expect(v5.queryByText(s.studyAllDone)).toBeNull();
    expect(v5.getByText(interpolate(s.studyShortfall, { cards: language === "ar" ? "٥ بطاقات" : "5 cards" }))).toBeTruthy();
    expect(v5.getByText(interpolate(s.studyMoreAdds, { cards: language === "ar" ? "٢٠ بطاقة" : "20 cards" }))).toBeTruthy();
    await act(async () => { fireEvent.press(v5.getByText(s.studyMore)); });
    expect(addStudyMore).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenCalledWith(DAILY_SESSION_HREF);
    v5.unmount();

    // Shortfall without heldBack offers All decks, which loads stats on demand
    jest.mocked(getDeckTodayStats).mockClear();
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([])));
    mockHabit = { ...mockHabit, settings: { ...mockHabit.settings, showStreak: false } };
    const v6 = await home({ openDecks: false });
    expect(v6.getByText(interpolate(s.studyShortfallPlain, { cards: language === "ar" ? "٥ بطاقات" : "5 cards" }))).toBeTruthy();
    expect(v6.queryByText(/streak|سلسل/)).toBeNull();
    expect(v6.queryByText(s.studyMore)).toBeNull();
    expect(getDeckTodayStats).not.toHaveBeenCalled();
    fireEvent.press(v6.getAllByText(s.studyAllDecks)[0]);
    expect(await v6.findByText(s.smartDeckRetentionTitle)).toBeTruthy();
    expect(getDeckTodayStats).toHaveBeenCalledTimes(6);
    v6.unmount();

    // No plan -> Set up your plan; legacy section=decks opens All decks
    mockWird = null;
    mockRouterPush.mockClear();
    const v7 = await home({ openDecks: false });
    expect(v7.queryByText(s.flashcardsDueToday)).toBeNull();
    fireEvent.press(v7.getByText(s.studySetUpPlan));
    expect(mockRouterPush).toHaveBeenCalledWith("/hifz/setup");
    v7.unmount();

    mockWird = pagePlanWird();
    mockParams = { section: "decks" };
    const v8 = await home({ openDecks: false });
    expect(await v8.findByText(s.smartDeckRetentionTitle)).toBeTruthy();
    v8.unmount();
    mockParams = {};

    // Full wird check respects resolver: open new lines with no pages don't hold it, due second look does
    mockHabit = habitOverview(true, 1);
    mockWird = { ...pagePlanWird(), newLines: 5, total: 2, done: [{}, {}] } as unknown as TodayWird;
    jest.mocked(markFullWirdIfComplete).mockClear();
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([])));
    const v9 = await home({ openDecks: false });
    expect(markFullWirdIfComplete).toHaveBeenCalledTimes(1);
    expect(v9.queryByText(s.studyPartNewLines)).toBeNull();
    v9.unmount();

    jest.mocked(markFullWirdIfComplete).mockClear();
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "memorize", href: "/hifz/memorize" }, queueOf([]), { secondLooksDue: 1, planLeft: 1 }));
    const v10 = await home({ openDecks: false });
    expect(markFullWirdIfComplete).not.toHaveBeenCalled();
    v10.unmount();

    // welcome_back step still shows Home's Study button when no welcome-back card replaces it (e.g. elsewhere mode).
    mockWird = pagePlanWird();
    mockHabit = habitOverview(false, 0);
    mockRouterPush.mockClear();
    jest.mocked(welcomeBackPlacement).mockReturnValue(null);
    const wbStep = { kind: "welcome_back" as const, href: { pathname: "/hifz/review", params: { mode: "welcome_back" } } };
    jest.mocked(loadStudyState).mockResolvedValue(makeState(wbStep, queueOf([])));
    const v11 = await home({ openDecks: false });
    fireEvent.press(v11.getByText(s.studyStart));
    expect(mockRouterPush).toHaveBeenCalledWith(wbStep.href);
    v11.unmount();
  });

  it("uses minutes for a cards-only return on a page plan and keeps the wave tied to practice", async () => {
    mockWird = pagePlanWird();
    mockHabit = {
      ...habitOverview(false, 0),
      headline: { kind: "fresh_start", longest: 1 },
      days: [
        { localDate: "2026-11-05", status: "done", fullMet: false },
        { localDate: "2026-11-06", status: "grace", fullMet: false },
      ],
      settings: { ...parseHabitSettings(new Map()), showZayt: true, zaytTalks: false },
    };
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "cards", href: DAILY_SESSION_HREF }, queueOf([])));
    await home({ openDecks: false });
    expect(jest.mocked(WelcomeBackHomeCard).mock.calls.at(-1)?.[0]).toMatchObject({
      step: { unit: "minutes", minutes: 5 },
      lighterStep: { unit: "minutes", minutes: 3 },
      zaytEventId: "return:2026-11-05",
    });
  });

  it("reserves header layout and notice order (H2, B3-FIX C) and respects settingsLocked (WP-25)", async () => {
    mockWird = pagePlanWird();
    const header = (v: ReturnType<typeof render>) => v.getByTestId("home-header");
    const layout = (v: ReturnType<typeof render>, size: { width: number; height: number }) =>
      fireEvent(header(v), "layout", { nativeEvent: { layout: { x: 0, y: 0, ...size } } });
    const minHeight = (v: ReturnType<typeof render>) => StyleSheet.flatten(header(v).props.style)?.minHeight;
    const headerWrites = () =>
      (mockDatabase.runAsync.mock.calls as unknown[][]).map((c) => c[1]).filter((p): p is unknown[] => Array.isArray(p) && p[0] === "device_home_header_digits");

    // Reserved header lines
    const d1 = deferred<StudyState>();
    jest.mocked(loadStudyState).mockReturnValueOnce(d1.promise);
    const vRes = render(<HomeScreen />);
    await waitFor(() => expect(loadStudyState).toHaveBeenCalled());
    await act(async () => {});
    const reserved = vRes.getAllByTestId("home-header-reserved", { includeHiddenElements: true });
    expect(reserved).toHaveLength(3);
    const hiddenDue = interpolate(s.homeDueNew, { due: num(0), new: num(0) });
    expect(within(reserved[1]).getByText(hiddenDue, { includeHiddenElements: true })).toBeTruthy();
    expect(vRes.queryByText(hiddenDue)).toBeNull();
    await act(async () => d1.resolve(makeState({ kind: "cards", href: DAILY_SESSION_HREF }, queueOf(Array.from({ length: 4 }, () => ({ state: 2 }))))));
    expect(vRes.queryAllByTestId("home-header-reserved", { includeHiddenElements: true })).toHaveLength(0);
    expect(vRes.getByText(interpolate(s.homeDueNew, { due: num(4), new: num(0) }))).toBeTruthy();
    vRes.unmount();

    // An achievement floats outside the scrolling dashboard
    mockHabit = habitOverview(true, 1);
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([])));
    jest.mocked(getUnseenUnlocks).mockResolvedValue([{ achievementId: "first_review", unlockedAt: "2026-11-25T08:00:00.000Z" } as AchievementUnlock]);
    const vOrder = await home({ openDecks: false });
    await waitFor(() => expect(vOrder.getByTestId("home-unlock-toast")).toBeTruthy());
    const dashboard = within(vOrder.getByTestId("home-scroll"));
    expect(dashboard.getByTestId("home-reminder-banner")).toBeTruthy();
    expect(dashboard.queryByTestId("home-unlock-toast")).toBeNull();
    vOrder.unmount();
    mockHabit = null;
    jest.mocked(getUnseenUnlocks).mockResolvedValue([]);

    // Holds height when wird resolves to no plan
    mockWird = undefined;
    const dNoPlan = deferred<StudyState>();
    jest.mocked(loadStudyState).mockReturnValueOnce(dNoPlan.promise);
    const vNoPlan = await home({ openDecks: false });
    layout(vNoPlan, { width: 380, height: 120 });
    expect(minHeight(vNoPlan)).toBe(120);
    mockWird = null;
    vNoPlan.rerender(<HomeScreen />);
    await act(async () => dNoPlan.resolve(makeState({ kind: "home", reason: "no_plan" }, null)));
    expect(vNoPlan.getByText(s.studySetUpPlan)).toBeTruthy();
    layout(vNoPlan, { width: 380, height: 64 });
    expect(minHeight(vNoPlan)).toBe(120);
    vNoPlan.unmount();

    // Stacked Study row held on welcome-back and scaled text hold
    mockWird = pagePlanWird();
    width(300);
    mockHabit = habitOverview(false, 0);
    jest.mocked(welcomeBackPlacement).mockReturnValue("engagement");
    const dWB = deferred<StudyState>();
    jest.mocked(loadStudyState).mockReturnValueOnce(dWB.promise);
    const vWB = await home({ openDecks: false });
    layout(vWB, { width: 300, height: 200 });
    expect(header(vWB).props.className).toBe("gap-3");
    await act(async () => dWB.resolve(makeState({ kind: "review", href: "/hifz/review" }, queueOf([]))));
    expect(vWB.queryByText(s.studyStart)).toBeNull();
    layout(vWB, { width: 300, height: 144 });
    expect(minHeight(vWB)).toBe(200);
    vWB.unmount();

    jest.mocked(welcomeBackPlacement).mockImplementation(jest.requireActual<typeof import("@/lib/engagement/welcome-back")>("@/lib/engagement/welcome-back").welcomeBackPlacement);
    const dScale = deferred<StudyState>();
    jest.mocked(loadStudyState).mockReturnValueOnce(dScale.promise);
    const vScale = await home({ openDecks: false });
    layout(vScale, { width: 300, height: 200 });
    expect(vScale.getAllByTestId("home-header-reserved", { includeHiddenElements: true }).find((n) => within(n).queryByText(s.studyStart, { includeHiddenElements: true }))).toBeDefined();
    expect(vScale.queryByText(s.studyStart)).toBeNull();
    await act(async () => dScale.resolve(makeState({ kind: "cards", href: DAILY_SESSION_HREF }, queueOf([{ state: 2 }]))));
    expect(vScale.getByText(s.studyStart)).toBeTruthy();
    vScale.unmount();

    // Narrow header stores and reuses digit width
    width(390);
    mockDatabase.getFirstAsync.mockImplementation(async (sql: string, params?: unknown) =>
      sql.includes("user_settings") && Array.isArray(params) && params[0] === "device_home_header_digits" ? { value: "1" } : null,
    );
    const dN1 = deferred<StudyState>();
    jest.mocked(loadStudyState).mockReturnValueOnce(dN1.promise);
    const vN1 = await home({ openDecks: false });
    layout(vN1, { width: 350, height: 160 });
    expect(header(vN1).props.className).toBe("gap-3");
    const bigCards = Array.from({ length: 150 }, () => ({ state: 2 }));
    await act(async () => dN1.resolve(makeState({ kind: "cards", href: DAILY_SESSION_HREF }, queueOf(bigCards))));
    expect(header(vN1).props.className).toBe("gap-3");
    expect(headerWrites()).toEqual([]);
    vN1.unmount();

    mockDatabase.getFirstAsync.mockResolvedValue(null);
    const dN2 = deferred<StudyState>();
    jest.mocked(loadStudyState).mockReturnValueOnce(dN2.promise);
    const vN2 = await home({ openDecks: false });
    layout(vN2, { width: 350, height: 100 });
    expect(header(vN2).props.className).not.toBe("gap-3");
    await act(async () => dN2.resolve(makeState({ kind: "cards", href: DAILY_SESSION_HREF }, queueOf(bigCards))));
    expect(headerWrites().map((p) => p.slice(0, 2))).toEqual([["device_home_header_digits", "1"]]);
    vN2.unmount();

    // WP-25 settingsLocked suppresses offers
    jest.mocked(welcomeBackPlacement).mockReturnValue("engagement");
    const lockedOv = (settingsLocked: boolean) => ({
      ...habitOverview(true, 1),
      days: [{ localDate: "2026-11-20", status: "done", fullMet: false }],
      settings: { ...parseHabitSettings(new Map()), ...habitOverview(true, 1).settings, elsewhere: "2026-11-21", settingsLocked },
    } as unknown as HabitOverview);
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([])));
    jest.mocked(TimingOfferCard).mockClear();
    jest.mocked(HijriCheckCard).mockClear();
    jest.mocked(ElsewhereBackCard).mockClear();
    mockHabit = lockedOv(true);
    (await home({ openDecks: false })).unmount();
    expect(TimingOfferCard).not.toHaveBeenCalled();
    expect(HijriCheckCard).not.toHaveBeenCalled();
    expect(ElsewhereBackCard).not.toHaveBeenCalled();
    expect(jest.mocked(WelcomeBackHomeCard).mock.calls.at(-1)?.[0]).toMatchObject({ reminderChangesAllowed: false, elsewhereAvailable: false });

    jest.clearAllMocks();
    jest.mocked(welcomeBackPlacement).mockReturnValue("engagement");
    jest.mocked(loadStudyState).mockResolvedValue(makeState({ kind: "home", reason: "done" }, queueOf([])));
    mockHabit = lockedOv(false);
    await home({ openDecks: false });
    expect(TimingOfferCard).toHaveBeenCalled();
    expect(HijriCheckCard).toHaveBeenCalled();
    expect(ElsewhereBackCard).toHaveBeenCalled();
    expect(jest.mocked(WelcomeBackHomeCard).mock.calls.at(-1)?.[0]).toMatchObject({ reminderChangesAllowed: true, elsewhereAvailable: true });
  });

  it("recovers from dashboard load failure and ignores stale overlapping loads (fails/succeeds)", async () => {
    const view = await home();
    expect(view.queryByText(s.homeLoadFailed)).toBeNull();
    const changed = { ...smartStats, dueCount: 23, reviewCount: 23 };
    jest.mocked(getDeckTodayStats).mockImplementation(async (_db, id) => {
      if (id === MEANINGS_DECK_ID) throw new Error("synthetic dashboard failure");
      return { ...changed };
    });
    await act(async () => { review().onSaved("saved"); });
    await waitFor(() => expect(view.getByText(s.homeLoadFailed)).toBeTruthy());
    expect(within(card(view, s.smartDeckRetentionTitle)).getByText(s.homeDeckNothingDue, { includeHiddenElements: true })).toBeTruthy();
    expect(within(card(view, s.vocabDeckTitle)).getByText(num(vocabStats.reviewCount))).toBeTruthy();

    jest.mocked(getDeckTodayStats).mockImplementation(async (_db, id) => ({ ...(id === MEANINGS_DECK_ID ? vocabStats : changed) }));
    await act(async () => { fireEvent.press(view.getByText(s.homeLoadRetry)); });
    await waitFor(() => expect(view.queryByText(s.homeLoadFailed)).toBeNull());
    expect(within(card(view, s.smartDeckRetentionTitle)).getByText(num(changed.reviewCount))).toBeTruthy();

    for (const outcome of ["fails", "succeeds"] as const) {
      const older = deferred<Stats>();
      const olderSmart = { ...smartStats, dueCount: 99, reviewCount: 99 };
      const newerSmart = { ...smartStats, dueCount: 23, reviewCount: 23 };
      jest.mocked(getDeckTodayStats).mockImplementation(async (_db, id) => (id === MEANINGS_DECK_ID ? older.promise : { ...olderSmart }));
      await act(async () => { review().onSaved("saved"); });
      jest.mocked(getDeckTodayStats).mockImplementation(async (_db, id) => ({ ...(id === MEANINGS_DECK_ID ? vocabStats : newerSmart) }));
      await act(async () => { review().onSaved("saved"); });
      await waitFor(() => expect(within(card(view, s.smartDeckRetentionTitle)).getByText(num(newerSmart.reviewCount))).toBeTruthy());
      await act(async () => {
        if (outcome === "fails") older.reject(new Error("synthetic older failure"));
        else older.resolve({ ...vocabStats });
      });
      expect(view.queryByText(s.homeLoadFailed)).toBeNull();
      expect(within(card(view, s.smartDeckRetentionTitle)).getByText(num(newerSmart.reviewCount))).toBeTruthy();
    }
  });

  it("prepares the saved reader tab after Home settles without navigating", async () => {
    const previous = mockSettings.viewMode;
    mockSettings.viewMode = "page";
    mockPrefetch.mockClear();
    mockDatabase.getFirstAsync.mockImplementation(async (sql: string) =>
      sql.includes("last_mushaf_position")
        ? { value: JSON.stringify({ mode: "page", page: 300 }) }
        : sql.includes("WHERE v2_page = ?")
          ? { surah: 18, ayah: 54 }
          : null,
    );
    try {
      const view = await home({ openDecks: false });
      await waitFor(() => expect(mockPrefetch).toHaveBeenCalledWith("/(tabs)/mushaf"));
      expect(mockRouterPush).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      mockSettings.viewMode = previous;
    }
  });

  it("orders empty decks under More decks, handles reading entry points, and gates guest auth promo", async () => {
    jest.mocked(getDeckTodayStats).mockImplementation(async (_db, id) =>
      id === SMART_DECK_IDS.mutashabihat ? { ...ZERO, total: 5, newCount: 1 } : { ...ZERO },
    );
    const v1 = await home();
    expect(v1.getAllByText(/.+/).map((n) => n.props.children).filter((t) => [s.smartDeckMutashabihatTitle, s.homeMoreDecks, s.smartDeckRetentionTitle].includes(t))).toEqual([
      s.smartDeckMutashabihatTitle, s.homeMoreDecks, s.smartDeckRetentionTitle,
    ]);
    expect(within(card(v1, s.smartDeckRetentionTitle)).getByText(s.homeDeckNoCards, { includeHiddenElements: true })).toBeTruthy();
    fireEvent.press(v1.getByText(s.homeStartReading));
    expect(consumePendingDeepLink()).toEqual({ surah: 1, ayah: 1 });
    expect(consumePendingDeepLink()).toBeNull();
    v1.unmount();

    mockDatabase.getFirstAsync.mockImplementation(async (sql: string) =>
      sql.includes("last_mushaf_position") ? { value: JSON.stringify({ mode: "verse", surah: 7, ayah: 12 }) }
        : sql.includes("v2_page") ? { v2_page: 153 } : null,
    );
    jest.mocked(getDeckTodayStats).mockClear();
    const v2 = await home();
    fireEvent.press(v2.getByText(s.continueReading));
    expect(consumePendingDeepLink()).toEqual({ surah: 7, ayah: 12 });
    v2.unmount();

    mockDatabase.getFirstAsync.mockImplementation(async (sql: string) =>
      sql.includes("last_mushaf_position")
        ? { value: JSON.stringify({ mode: "page", page: 121 }) }
        : sql.includes("FROM page_map")
          ? { surah_start: 5, ayah_start: 77 }
          : sql.includes("WHERE v2_page = ?")
            ? { surah: 5, ayah: 78 }
            : null,
    );
    const saved = await home({ openDecks: false });
    fireEvent.press(saved.getByText(s.continueReading));
    expect(consumePendingDeepLink()).toEqual({ surah: 5, ayah: 78 });
    saved.unmount();

    mockAuthState.user = null;
    mockSyncConfigured = false;
    jest.mocked(getDeckTodayStats).mockClear();
    const vUnconf = await home();
    expect(vUnconf.queryByText(s.homeAuthCardSubtitle)).toBeNull();
    vUnconf.unmount();

    mockSyncConfigured = true;
    jest.mocked(getDeckTodayStats).mockClear();
    const vPromo = await home();
    expect(vPromo.getByText(s.homeAuthCardSubtitle)).toBeTruthy();
    fireEvent.press(vPromo.getByRole("button", { name: s.homeAuthCardSignIn }));
    expect(mockRouterPush).toHaveBeenCalledWith("/auth/login");
    expect(peekAuthReturn()).toEqual({ route: "home" });
    clearAuthReturn();
    fireEvent.press(vPromo.getByText(s.homeAuthCardSignUp));
    expect(mockRouterPush).toHaveBeenCalledWith("/auth/signup");
    expect(peekAuthReturn()).toEqual({ route: "home" });
    clearAuthReturn();
    fireEvent.press(vPromo.getByRole("button", { name: s.homeDismiss }));
    expect(mockDismissAccountPromo).toHaveBeenCalledTimes(1);
    vPromo.unmount();

    mockSettings.accountPromoDismissed = true;
    jest.mocked(getDeckTodayStats).mockClear();
    const vDismissed = await home();
    expect(vDismissed.queryByText(s.homeAuthCardSubtitle)).toBeNull();
  });
});

describe("achievement notice queue", () => {
  const unlock = (achievementId: string): AchievementUnlock => ({
    achievementId, unlockedAt: "2026-11-01T00:00:00.000Z", seenAt: null, localPayload: {}, publicPayload: {},
  });

  it("groups small awards and shows the strongest overlapping achievement once", () => {
    const small = ["first_review", "first_ayah_reviewed"];
    expect(nextCelebration(small.map(unlock))).toMatchObject({ ids: small, moreCount: 1 });
    for (const ids of [
      ["juz_22_completed", "first_juz_completed", "first_surah_completed"],
      ["five_juz_completed", "juz_02_completed"],
      ["ten_juz_completed", "juz_01_completed"],
      ["fifteen_juz_completed", "juz_27_completed"],
      ["quran_complete", "juz_18_completed", "fifteen_juz_completed"],
      ["streak_365", "streak_30", "streak_100"],
    ]) {
      const result = nextCelebration([...ids].reverse().map(unlock));
      expect(result?.unlock.achievementId).toBe(ids[0]);
      expect(result?.ids).toHaveLength(ids.length);
    }
    expect(nextCelebration(["first_private_note", "reviews_1000", "streak_30"].map(unlock))?.ids).toEqual(["reviews_1000"]);
    for (const id of ["streak_30", "streak_100", "reviews_1000", "reviews_5000", "first_surah_completed", "juz_01_completed"]) {
      expect(celebrationTier(id)).toBe("milestone");
    }
    for (const id of ["streak_365", "five_juz_completed", "ten_juz_completed", "fifteen_juz_completed", "quran_complete"]) {
      expect(celebrationTier(id)).toBe("special");
    }
    for (const id of ["streak_7", "reviews_500", "first_review", "longest_ayah_reviewed"]) expect(celebrationTier(id)).toBe("toast");
  });
  it("does not repeat a khatm or a session streak, but a lifetime count is distinct", () => {
    const recorded = new Set([KHATM_KEY, celebratedKey("2026-01-01", 30), celebratedKey("life", 100)]);
    const queue = ["quran_complete", "juz_15_completed", "streak_30", "streak_100"].map(unlock);
    expect(unlocksBesideMoment(queue, null, recorded).shown).toEqual([unlock("streak_100")]);
    expect(unlocksBesideMoment(queue, null, undefined, true).covered).toEqual(["quran_complete", "juz_15_completed"]);
  });
  it("gives a fresh 365-day badge its screen without replaying a recorded streak", () => {
    const badges = ["streak_365", "streak_100", "streak_7"].map(unlock);
    expect(unlocksBesideMoment(badges, 365).shown).toEqual([unlock("streak_365")]);
    expect(unlocksBesideMoment([badges[0]!], null, new Set([celebratedKey("2026-01-02", 365)])).shown).toEqual([]);
    expect(unlocksBesideMoment([unlock("streak_7")], 7).shown).toEqual([]);
  });
  it("preserves visible notice order, promotes newest unseen, and defers milestone streak badges (GR3)", () => {
    expect(mergeUnlockQueue([unlock("first_review")], [unlock("newer"), unlock("first_review")]).map((e) => e.achievementId)).toEqual(["first_review", "newer"]);
    expect(mergeUnlockQueue([], [unlock("b"), unlock("a")]).map((e) => e.achievementId)).toEqual(["b", "a"]);

    const queue = [unlock("streak_30"), unlock("streak_7"), unlock("first_review"), unlock("streak_100")];
    const beside = unlocksBesideMoment(queue, 40);
    expect(beside.shown.map((e) => e.achievementId)).toEqual(["first_review", "streak_100"]);
    expect(beside.covered).toEqual(["streak_30", "streak_7"]);
    expect(unlocksBesideMoment(queue, null)).toEqual({ shown: queue, covered: [] });
  });
});
