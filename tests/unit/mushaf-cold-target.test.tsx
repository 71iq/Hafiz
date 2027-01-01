import React, { type ComponentProps } from "react";
import { Dimensions } from "react-native";
import { act, render } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { emitSyncCompleted } from "@/lib/sync/events";
import { putUserSetting } from "@/lib/database/user-settings";
import MushafScreen from "@/app/(tabs)/mushaf";
import type { PageMushaf } from "@/components/mushaf/PageMushaf";
import type { useSettings } from "@/lib/settings/context";

type PageProps = ComponentProps<typeof PageMushaf>;
const mockPageHistory: (number | undefined)[] = [];
let mockPageProps: PageProps | undefined;
let mockPagesLoaded = false;
let mockFocused = true;
let mockReciting = false;
let mockSavedPage = 300;
let mockOwner: string | null = "first";
let mockInitialized = true;
let mockSetPagesLoaded: ((loaded: boolean) => void) | null = null;
const mockSettings: Partial<ReturnType<typeof useSettings>> = {};
const mockGoToPage = jest.fn<void, [number]>();
const mockForbidden = jest.fn<never, unknown[]>(() => {
  throw new Error("Unexpected fixture side effect");
});
const mockWord = { navigateToAyah: null, detailWord: null, setNavigateToAyah: jest.fn(), closeDetail: jest.fn() };
const mockSelection = { selection: null };
const mockChrome = { visible: true, setVisible: jest.fn(), setImmersive: jest.fn() };
const pageSQL = "SELECT surah, ayah, text_qcf2 FROM quran_text WHERE v2_page = ? ORDER BY surah, ayah";
const targetPageSQL = "SELECT v2_page FROM quran_text WHERE surah = ? AND ayah = ?";
const mockDatabase = {
  getAllAsync: jest.fn(async (sql: string) => (sql === pageSQL ? [] : mockForbidden(sql))),
  getFirstAsync: jest.fn(async (sql: string, params?: unknown[]) => {
    if (sql === targetPageSQL && params?.[0] === 18 && params?.[1] === 84) return { v2_page: 303 };
    if (sql !== "SELECT value FROM user_settings WHERE key = 'last_mushaf_position'") return mockForbidden(sql);
    return { value: JSON.stringify({ mode: "page", page: mockSavedPage }) };
  }),
  withTransactionAsync: async (action: (tx: unknown) => Promise<void>) => action(mockDatabase),
  runAsync: mockForbidden,
};
let mockPendingTarget: { surah: number; ayah: number } | null = null;
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual<typeof import("react")>("react").useEffect(effect, [effect]),
  router: { push: (...a: unknown[]) => mockForbidden(...a) },
}));
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useIsFocused: () => mockFocused,
}));
jest.mock("react-native-reanimated", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (v: number) => R.useRef({ value: v }).current,
    useAnimatedStyle: (s: () => object) => s(),
    withTiming: (v: number) => v,
  };
});
jest.mock("@shopify/flash-list", () => ({ FlashList: () => null }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/database/user-settings", () => ({ putUserSetting: jest.fn(async () => undefined) }));
jest.mock("@/lib/hifz/use-weak-spots", () => ({
  useWeakSpotsLoader: () => undefined,
  useWeakSpotMarker: () => () => false,
}));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => ({ ...actual.useSettings(), ...mockSettings }) };
});
jest.mock("@/lib/word/context", () => ({
  WordInteractionProvider: ({ children }: React.PropsWithChildren) => children,
  useWordInteraction: () => mockWord,
}));
jest.mock("@/lib/selection/context", () => ({
  SelectionProvider: ({ children }: React.PropsWithChildren) => children,
  useSelection: () => mockSelection,
}));
jest.mock("@/lib/ui/chrome", () => ({ useChrome: () => mockChrome, useChromeActions: () => mockChrome }));
jest.mock("@/lib/deep-link", () => ({
  consumePendingDeepLink: () => {
    const t = mockPendingTarget;
    mockPendingTarget = null;
    return t;
  },
  peekPendingDeepLink: () => mockPendingTarget,
  subscribePendingDeepLink: () => () => undefined,
}));
jest.mock("@/lib/auth/store", () => {
  const getState = () => ({ user: mockOwner ? { id: mockOwner } : null, isInitialized: mockInitialized });
  return {
    useAuthStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), {
      getState,
    }),
  };
});
jest.mock("@/lib/quran-foundation/config", () => ({ isQfContentEnabled: () => false, isRecitationEnabled: () => false }));
jest.mock("@/lib/audio/ayah-audio", () => ({
  useAyahAudio: () => ({
    rangeState: {
      active: mockReciting,
      playing: mockReciting,
      paused: false,
      loading: false,
      currentAyah: mockReciting ? { surah: 18, ayah: 84 } : null,
      currentIndex: 0,
      totalAyahs: 0,
    },
    stop: jest.fn(),
    togglePause: jest.fn(),
    getAyahState: () => ({ active: false, playing: false, loading: false }),
    toggleAyah: jest.fn(),
    playRange: jest.fn(),
  }),
}));
jest.mock("@/lib/fonts/loader", () => ({ loadQuranPageFont: async () => undefined }));
jest.mock("@/lib/mushaf/position", () => {
  const actual = jest.requireActual<typeof import("@/lib/mushaf/position")>("@/lib/mushaf/position");
  return {
    ...actual,
    loadMushafIndex: async () => ({ juzRows: [], hizbRows: [], surahByNumber: new Map(), pageByNumber: new Map() }),
  };
});
jest.mock("@/components/mushaf/PageMushaf", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    prepareReaderPages: jest.fn(async () => undefined),
    PageMushaf: (props: PageProps) => {
      mockPageHistory.push(props.currentPage);
      mockPageProps = props;
      const { goToPageRef, onPageChange, currentPage } = props;
      const [loaded, setLoaded] = R.useState(mockPagesLoaded);
      mockSetPagesLoaded = setLoaded;
      const shownPage = R.useRef(1);
      R.useEffect(() => {
        if (!goToPageRef || !onPageChange) throw new Error("Missing reader navigation contract");
        goToPageRef.current = (page: number) => {
          mockGoToPage(page);
          if (!loaded) return;
          shownPage.current = page;
          onPageChange(page);
        };
        return () => {
          goToPageRef.current = null;
        };
      }, [goToPageRef, loaded, onPageChange]);
      R.useEffect(() => {
        if (!loaded || currentPage === undefined || currentPage === shownPage.current) return;
        shownPage.current = currentPage;
        onPageChange?.(currentPage);
      }, [currentPage, loaded, onPageChange]);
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

function Wrapper({ children }: React.PropsWithChildren) {
  const w = Dimensions.get("window");
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: w.width, height: w.height }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      {children}
    </SafeAreaProvider>
  );
}

describe.each([
  { language: "ar", width: 390 },
  { language: "en", width: 1280 },
] satisfies { language: "ar" | "en"; width: number }[])("Cold page-view target $language/$width", ({ language, width }) => {
  let errors: jest.SpyInstance;
  let warnings: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockFocused = true;
    mockReciting = false;
    mockOwner = "first";
    mockInitialized = true;
    mockSavedPage = 300;
    mockPageProps = undefined;
    mockPagesLoaded = false;
    mockSetPagesLoaded = null;
    Object.assign(mockSettings, { uiLanguage: language, isRTL: language === "ar", isDark: false, isLoaded: true, viewMode: "page", pageScroll: "vertical" });
    const dim = { width, height: 850, scale: 1, fontScale: 1 };
    act(() => {
      Dimensions.set({ window: dim, screen: dim });
    });
    errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    warnings = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    expect(mockForbidden).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
    errors.mockRestore();
    warnings.mockRestore();
    jest.useRealTimers();
    act(() => {
      Dimensions.set({ window: originalWindow, screen: originalScreen });
    });
  });

    it("mounts the list at the saved page without rendering Al-Fatiha first", async () => {
      mockPageHistory.length = 0;
      render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      expect(mockPageHistory[0]).toBe(300);
      expect(mockPageHistory).not.toContain(1);
      jest.mocked(putUserSetting).mockClear();
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(putUserSetting).not.toHaveBeenCalled();
      await act(async () => {
        mockPageProps?.onPageChange?.(301);
      });
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(putUserSetting).toHaveBeenCalledWith(
        mockDatabase,
        "last_mushaf_position",
        JSON.stringify({ mode: "page", page: 301 }),
      );
    });

    it("does not replace a saved position with the fallback after a read error", async () => {
      jest.mocked(putUserSetting).mockClear();
      mockDatabase.getFirstAsync.mockRejectedValueOnce(new Error("offline read failed"));
      render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      expect(warnings).toHaveBeenCalledWith("[Mushaf] reading the saved position failed:", expect.any(Error));
      warnings.mockClear();
      expect(mockPageProps?.currentPage).toBe(1);
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(putUserSetting).not.toHaveBeenCalled();
    });

    it("ignores audio and page events while preloaded, then reads the restored account", async () => {
      mockFocused = false;
      mockReciting = true;
      const view = render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      expect(mockPageProps?.highlightedAyahKey).toBeNull();
      mockReciting = false;
      mockFocused = true;
      view.rerender(<MushafScreen />);
      expect(mockPageProps?.currentPage).toBe(300);
      await act(async () => {
        mockPageProps?.onPageChange?.(301);
      });
      mockFocused = false;
      mockOwner = "second";
      view.rerender(<MushafScreen />);
      await act(async () => {});
      mockSavedPage = 121;
      await act(async () => {
        emitSyncCompleted({ localDataReplaced: true, pushed: 0, pulled: 1 });
      });
      mockFocused = true;
      view.rerender(<MushafScreen />);
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(mockPageProps?.currentPage).toBe(121);
      expect(putUserSetting).not.toHaveBeenCalled();
    });

    it("keeps an active link through startup authentication and same-owner restore", async () => {
      mockInitialized = false;
      mockOwner = null;
      mockPendingTarget = { surah: 18, ayah: 84 };
      const view = render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      expect(mockPageProps?.currentPage).toBe(303);
      mockOwner = "first";
      mockInitialized = true;
      view.rerender(<MushafScreen />);
      await act(async () => {});
      expect(mockPageProps?.currentPage).toBe(303);
      mockSavedPage = 121;
      await act(async () => {
        emitSyncCompleted({ accountRestored: true, pushed: 0, pulled: 1 });
      });
      expect(mockPageProps?.currentPage).toBe(303);
    });

    it("does not overwrite a replacement committed before sync completion", async () => {
      render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      await act(async () => {
        mockPageProps?.onPageChange?.(301);
      });
      mockSavedPage = 121;
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(putUserSetting).not.toHaveBeenCalled();
    });

    it("saves deliberate movement after a pull even when the stored page changed", async () => {
      render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      mockSavedPage = 121;
      await act(async () => {
        emitSyncCompleted({ pushed: 0, pulled: 1 });
      });
      await act(async () => {
        mockPageProps?.onPageChange?.(301);
      });
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(putUserSetting).toHaveBeenCalledWith(
        mockDatabase,
        "last_mushaf_position",
        JSON.stringify({ mode: "page", page: 301 }),
      );
    });

    it("protects a second pull that arrives during the debounce after an earlier pull", async () => {
      render(<MushafScreen />, { wrapper: Wrapper });
      await act(async () => {});
      mockSavedPage = 121;
      await act(async () => {
        emitSyncCompleted({ pushed: 0, pulled: 1 });
      });
      await act(async () => {
        mockPageProps?.onPageChange?.(301);
      });
      mockSavedPage = 200;
      await act(async () => {
        emitSyncCompleted({ pushed: 0, pulled: 1 });
      });
      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      expect(putUserSetting).not.toHaveBeenCalled();
    });

  it("opens the target ayah's page when the target arrives before the pages have loaded", async () => {
    mockPageHistory.length = 0;
    mockPendingTarget = { surah: 18, ayah: 84 };
    render(<MushafScreen />, { wrapper: Wrapper });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(10);
      });
    }
    expect(mockPageHistory[0]).toBe(303);
    expect(mockDatabase.getFirstAsync).toHaveBeenCalledWith(targetPageSQL, [18, 84]);
    expect(mockPageProps?.currentPage).toBe(303);

    await act(async () => {
      mockSetPagesLoaded?.(true);
    });
    expect(mockPageProps?.currentPage).toBe(303);
  });
});
