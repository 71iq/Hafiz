import React, { type ComponentProps } from "react";
import { Dimensions } from "react-native";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import MushafScreen from "@/app/(tabs)/mushaf";
import type { PageMushaf } from "@/components/mushaf/PageMushaf";
import { strings } from "@/lib/i18n/strings";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";

type PageProps = ComponentProps<typeof PageMushaf>;
let mockPageProps: PageProps | undefined;
const mockVisibilityRenders: NonNullable<PageProps["hifzVisibility"]>[] = [];
let mockSettings: MockSettings = makeSettings();
let mockWordCounts = [3, 2];
const mockGoToPage = jest.fn<void, [number]>();
const mockForbidden = jest.fn<never, unknown[]>(() => {
  throw new Error("Unexpected fixture side effect");
});
const mockWord = { navigateToAyah: null, detailWord: null, setNavigateToAyah: jest.fn(), closeDetail: jest.fn() };
const mockSelection = { selection: null };
const mockChrome = { visible: true, setVisible: jest.fn(), setImmersive: jest.fn() };
const pageSQL = "SELECT surah, ayah, text_qcf2 FROM quran_text WHERE v2_page = ? ORDER BY surah, ayah";
const mockDatabase = {
  getAllAsync: jest.fn(async (sql: string) => {
    if (sql !== pageSQL) return mockForbidden(sql);
    return mockWordCounts.map((count, i) => ({
      surah: 1,
      ayah: i + 1,
      text_qcf2: [...Array.from({ length: count }, () => "WORD"), "MARKER"].join(" "),
    }));
  }),
  getFirstAsync: jest.fn(async (sql: string) => {
    if (sql !== "SELECT value FROM user_settings WHERE key = 'last_mushaf_position'") return mockForbidden(sql);
    return null;
  }),
  withTransactionAsync: async (action: (tx: unknown) => Promise<void>) => action(mockDatabase),
  runAsync: mockForbidden,
};
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("expo-router", () => ({ useFocusEffect: () => undefined, router: { push: (...a: unknown[]) => mockForbidden(...a) } }));
jest.mock("@react-navigation/native", () => ({ ...jest.requireActual("@react-navigation/native"), useIsFocused: () => true }));
jest.mock("react-native-reanimated", () => {
  const ReactMod = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (v: number) => ReactMod.useRef({ value: v }).current,
    useAnimatedStyle: (style: () => object) => style(),
    withTiming: (v: number) => v,
  };
});
jest.mock("@shopify/flash-list", () => ({ FlashList: () => null }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/database/user-settings", () => ({ putUserSetting: jest.fn(async () => undefined) }));
jest.mock("@/lib/hifz/use-weak-spots", () => ({ useWeakSpotsLoader: () => undefined, useWeakSpotMarker: () => () => false }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});
jest.mock("@/lib/word/context", () => ({ WordInteractionProvider: ({ children }: React.PropsWithChildren) => children, useWordInteraction: () => mockWord }));
jest.mock("@/lib/selection/context", () => ({ SelectionProvider: ({ children }: React.PropsWithChildren) => children, useSelection: () => mockSelection }));
jest.mock("@/lib/ui/chrome", () => ({ useChrome: () => mockChrome, useChromeActions: () => mockChrome }));
jest.mock("@/lib/deep-link", () => ({ consumePendingDeepLink: () => null, peekPendingDeepLink: () => null, subscribePendingDeepLink: () => () => undefined }));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: Object.assign((select: (state: { user: null }) => unknown) => select({ user: null }), { getState: () => ({ user: null }) }) }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfContentEnabled: () => false, isRecitationEnabled: () => false }));
jest.mock("@/lib/audio/ayah-audio", () => ({
  useAyahAudio: () => ({
    rangeState: { active: false, playing: false, paused: false, loading: false, currentAyah: null, currentIndex: 0, totalAyahs: 0 },
    stop: jest.fn(),
    togglePause: jest.fn(),
    getAyahState: () => ({ active: false, playing: false, loading: false }),
    toggleAyah: jest.fn(),
    playRange: jest.fn(),
  }),
}));
jest.mock("@/lib/fonts/loader", () => ({ loadQuranPageFont: (...a: unknown[]) => mockForbidden(...a) }));
jest.mock("@/lib/mushaf/position", () => ({
  ...jest.requireActual<typeof import("@/lib/mushaf/position")>("@/lib/mushaf/position"),
  loadMushafIndex: async () => ({ juzRows: [], hizbRows: [], surahByNumber: new Map(), pageByNumber: new Map() }),
}));
jest.mock("@/components/mushaf/PageMushaf", () => {
  const ReactMod = jest.requireActual<typeof import("react")>("react");
  return {
    prepareReaderPages: jest.fn(async () => undefined),
    PageMushaf: (props: PageProps) => {
      mockPageProps = props;
      if (props.hifzVisibility) mockVisibilityRenders.push(props.hifzVisibility);
      const { goToPageRef, onPageChange } = props;
      ReactMod.useEffect(() => {
        if (!goToPageRef || !onPageChange) throw new Error("Missing reader navigation contract");
        goToPageRef.current = (page: number) => {
          mockGoToPage(page);
          onPageChange(page);
        };
        return () => {
          goToPageRef.current = null;
        };
      }, [goToPageRef, onPageChange]);
      return null;
    },
  };
});
jest.mock("@/components/mushaf/SurahHeader", () => ({ SurahHeader: () => null }));
jest.mock("@/components/mushaf/AyahBlock", () => ({ AyahBlock: () => null }));
jest.mock("@/components/mushaf/GoToNavigator", () => ({ GoToNavigator: () => null }));
jest.mock("@/components/mushaf/MushafIndicator", () => ({ MushafIndicator: () => null }));
jest.mock("@/components/mushaf/MushafSlider", () => ({ MushafSlider: () => null }));
jest.mock("@/components/mushaf/FocusModeControls", () => ({ FocusModeControls: () => null }));
jest.mock("@/components/mushaf/WordDetailSheet", () => ({ WordDetailSheet: () => null }));
jest.mock("@/components/mushaf/RecitationRangeSheet", () => ({ RecitationRangeSheet: () => null }));
jest.mock("@/components/mushaf/ReadingSettingsSheet", () => ({ ReadingSettingsSheet: () => null }));
jest.mock("@/components/mushaf/PageViewNavigationSheet", () => ({ PageLayoutMenu: () => null, pageLayoutMenuItems: () => [] }));
jest.mock("@/components/mushaf/WordTooltip", () => ({ FloatingWordTooltip: () => null }));
jest.mock("@/components/mushaf/SelectionActionBar", () => ({ SelectionActionBar: () => null }));
jest.mock("@/components/mushaf/WebSelectionMenu", () => ({ WebSelectionMenu: () => null }));
jest.mock("@/components/mushaf/BookmarksSheet", () => ({ BookmarksSheet: () => null }));
jest.mock("@/components/SearchCommand", () => ({ SearchCommand: () => null }));
jest.mock("@/components/ui/Toast", () => ({ Toast: () => null }));

const page = () => {
  if (!mockPageProps?.goToPageRef || !mockPageProps.onPageChange) throw new Error("Missing page fixture contract");
  return { ...mockPageProps, goToPageRef: mockPageProps.goToPageRef, onPageChange: mockPageProps.onPageChange };
};
const progress = () => {
  const v = page().hifzVisibility;
  if (!v) throw new Error("Hifz is not enabled");
  return { revealedAyahCount: v.revealedAyahCount, activeAyahKey: v.activeAyahKey, activeVisibleWordCount: v.activeVisibleWordCount };
};
const hidden = { revealedAyahCount: 0, activeAyahKey: null, activeVisibleWordCount: 0 };

function Wrapper({ children }: React.PropsWithChildren) {
  const w = Dimensions.get("window");
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: w.width, height: w.height }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      {children}
    </SafeAreaProvider>
  );
}

describe.each([
  { language: "ar" as const, width: 390 },
  { language: "en" as const, width: 1280 },
])("Hifz owner $language/$width", ({ language, width }) => {
  let errors: jest.SpyInstance;
  let warnings: jest.SpyInstance;
  const s = strings[language];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockPageProps = undefined;
    mockVisibilityRenders.length = 0;
    mockWordCounts = [3, 2];
    mockSettings = makeSettings({
      uiLanguage: language,
      isRTL: language === "ar",
      isDark: false,
      isLoaded: true,
      viewMode: "page",
      pageScroll: "horizontal",
      hifzAutoDelayMs: 1000,
      hifzAutoAdvancePage: false,
    });
    Dimensions.set({ window: { width, height: 850, scale: 1, fontScale: 1 }, screen: { width, height: 850, scale: 1, fontScale: 1 } });
    errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    warnings = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    expect(mockForbidden).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
    errors.mockRestore();
    warnings.mockRestore();
    jest.useRealTimers();
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  });

  const hideToggle = (view: ReturnType<typeof render>) =>
    view.queryByLabelText(s.readerHideAyahText) ?? view.queryByLabelText(s.readerShowAyahText) ?? view.getByLabelText(s.revealPageMode);
  const press = (view: ReturnType<typeof render>, name: string) => fireEvent.press(view.getByRole("button", { name }));
  const tick = async (ms = 1000) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  };
  async function open(enable = true) {
    const view = render(<MushafScreen />, { wrapper: Wrapper });
    await act(async () => {});
    if (enable) fireEvent.press(hideToggle(view));
    return view;
  }

  it("enables blank, steps manual next/previous, pauses on manual next, and retains partial progress on pause/resume", async () => {
    const view = await open(false);
    expect(page().hifzVisibility).toBeNull();
    fireEvent.press(hideToggle(view));
    expect(progress()).toEqual(hidden);
    expect(view.getByRole("button", { name: s.hifzHidePreviousAyah })).toBeDisabled();
    expect(view.getByRole("button", { name: s.hifzRevealNextAyah })).toBeEnabled();

    // Play reveals first word at once; pause/resume retains partial progress.
    press(view, s.hifzContinueAutoReveal);
    expect(progress()).toEqual({ ...hidden, activeAyahKey: "1:1", activeVisibleWordCount: 1 });
    await tick(999);
    expect(progress()).toEqual({ ...hidden, activeAyahKey: "1:1", activeVisibleWordCount: 1 });
    press(view, s.hifzPauseAutoReveal);
    await tick(2000);
    expect(progress().activeVisibleWordCount).toBe(1);
    press(view, s.hifzContinueAutoReveal);
    expect(progress().activeVisibleWordCount).toBe(2);

    // Manual next completes active ayah and pauses auto-reveal.
    press(view, s.hifzRevealNextAyah);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1 });
    await tick(4000);
    expect(progress().revealedAyahCount).toBe(1);
    expect(view.getByRole("button", { name: s.hifzContinueAutoReveal })).toBeOnTheScreen();

    // Previous clears partial ayah before decrementing revealed count.
    press(view, s.hifzContinueAutoReveal);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1, activeAyahKey: "1:2", activeVisibleWordCount: 1 });
    press(view, s.hifzHidePreviousAyah);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1 });
    press(view, s.hifzHidePreviousAyah);
    expect(progress()).toEqual(hidden);
    expect(view.getByRole("button", { name: s.hifzHidePreviousAyah })).toBeDisabled();

    // Manual next clamps at final ayah.
    press(view, s.hifzRevealNextAyah);
    press(view, s.hifzRevealNextAyah);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 2 });
    expect(view.getByRole("button", { name: s.hifzRevealNextAyah })).toBeDisabled();
    press(view, s.hifzRevealNextAyah);
    expect(progress().revealedAyahCount).toBe(2);
  });

  it("skips zero-word ayahs during auto-reveal", async () => {
    mockWordCounts = [0, 2];
    const v1 = await open();
    press(v1, s.hifzContinueAutoReveal);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1 });
    await tick();
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1, activeAyahKey: "1:2", activeVisibleWordCount: 1 });
    await tick();
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 2 });
    expect(v1.getByText(s.revealPageDone)).toBeOnTheScreen();
  });

  it("stays idle on empty pages without advancing", async () => {
    mockWordCounts = [];
    const v2 = await open();
    press(v2, s.hifzContinueAutoReveal);
    await tick(3000);
    expect(progress()).toEqual(hidden);
    expect(mockGoToPage).not.toHaveBeenCalled();
    expect(v2.getByRole("button", { name: s.hifzPauseAutoReveal })).toBeOnTheScreen();
  });

  it("does not auto-advance after manual next-word completion", async () => {
    mockSettings.hifzAutoAdvancePage = true;
    mockWordCounts = [2];
    const v3 = await open();
    press(v3, s.revealNextWord);
    expect(progress()).toEqual({ ...hidden, activeAyahKey: "1:1", activeVisibleWordCount: 1 });
    press(v3, s.revealNextWord);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1 });
    await tick(3000);
    expect(mockGoToPage).not.toHaveBeenCalled();
    expect(v3.getByText(s.revealPageDone)).toBeOnTheScreen();
  });

  it("handles manual page completion repeat and next", async () => {
    mockWordCounts = [1];
    const v1 = await open();
    press(v1, s.hifzContinueAutoReveal);
    expect(progress()).toEqual({ ...hidden, revealedAyahCount: 1 });
    expect(v1.queryByRole("button", { name: s.hifzContinueAutoReveal })).toBeNull();
    expect(v1.getByText(s.revealPageDone)).toBeOnTheScreen();
    expect(v1.getByRole("button", { name: s.revealNextPage })).toBeOnTheScreen();
    await tick(3000);
    expect(mockGoToPage).not.toHaveBeenCalled();
    press(v1, s.revealRepeatPage);
    expect(progress()).toEqual(hidden);
    expect(v1.getByRole("button", { name: s.hifzContinueAutoReveal })).toBeOnTheScreen();
    press(v1, s.hifzRevealNextAyah);
    press(v1, s.revealNextPage);
    await act(async () => {});
    expect(mockGoToPage).toHaveBeenCalledWith(2);
    expect(progress()).toEqual(hidden);
  });

  it("handles auto-advance page completion and page 604 cap", async () => {
    mockWordCounts = [1];
    mockSettings.hifzAutoAdvancePage = true;
    const v2 = await open();
    press(v2, s.hifzContinueAutoReveal);
    expect([page().currentPage, progress().revealedAyahCount]).toEqual([1, 1]);
    expect(mockGoToPage).not.toHaveBeenCalled();
    expect(v2.getByRole("button", { name: s.hifzPauseAutoReveal })).toBeOnTheScreen();
    await tick();
    expect(mockGoToPage).toHaveBeenCalledTimes(1);
    expect(mockGoToPage).toHaveBeenCalledWith(2);
    expect(page().currentPage).toBe(2);
    expect(progress()).toEqual(hidden);
    expect(v2.getByRole("button", { name: s.hifzPauseAutoReveal })).toBeOnTheScreen();

    // Page 604 stops instead of advancing to 605.
    mockGoToPage.mockClear();
    await act(async () => page().onPageChange(604));
    press(v2, s.hifzContinueAutoReveal);
    expect([progress().revealedAyahCount, page().currentPage]).toEqual([1, 604]);
    expect(v2.getByRole("button", { name: s.revealRepeatPage })).toBeOnTheScreen();
    expect(v2.queryByRole("button", { name: s.revealNextPage })).toBeNull();
    await tick(3000);
    expect(mockGoToPage).not.toHaveBeenCalled();
  });

  it("resets on manual page change, clears on disable, and clears pending timers on unmount", async () => {
    const view = await open();
    press(view, s.hifzRevealNextAyah);
    press(view, s.hifzContinueAutoReveal);
    expect(progress()).toEqual({ revealedAyahCount: 1, activeAyahKey: "1:2", activeVisibleWordCount: 1 });
    await act(async () => page().onPageChange(3));
    const nextRenders = mockVisibilityRenders.filter((v) => v.page === 3);
    expect(nextRenders.length).toBeGreaterThan(0);
    for (const v of nextRenders) expect(v).toMatchObject(hidden);
    expect(progress()).toEqual(hidden);
    expect(view.getByRole("button", { name: s.hifzContinueAutoReveal })).toBeOnTheScreen();
    await tick(2000);
    expect(progress()).toEqual(hidden);

    // Disable clears progress & timers before re-enabling.
    press(view, s.hifzContinueAutoReveal);
    await tick();
    fireEvent.press(hideToggle(view));
    expect(page().hifzVisibility).toBeNull();
    await tick(2000);
    fireEvent.press(hideToggle(view));
    expect(progress()).toEqual(hidden);
    expect(view.getByRole("button", { name: s.hifzContinueAutoReveal })).toBeOnTheScreen();

    // Unmount clears pending timers.
    press(view, s.hifzContinueAutoReveal);
    await tick();
    view.unmount();
    jest.runAllTicks();
    expect(jest.getTimerCount()).toBe(0);
  });
});
