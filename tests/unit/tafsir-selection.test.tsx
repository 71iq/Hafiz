import React, { type ComponentProps } from "react";
import { Dimensions, I18nManager, Platform, Text } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import SettingsScreen from "@/app/(tabs)/settings";
import { AyahDetailModal } from "@/components/mushaf/AyahDetailModal";
import { ReadingSettingsSheet } from "@/components/mushaf/ReadingSettingsSheet";
import { TafsirSourcePicker } from "@/components/settings/TafsirSourcePicker";
import { DisclosureRow } from "@/components/ui/MirroredRow";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { ensureTafsirSourceImported } from "@/lib/database/init";
import { strings, type UIStrings } from "@/lib/i18n/strings";
import { interpolate, stringByKey } from "@/lib/i18n/useStrings";
import type { useSettings } from "@/lib/settings/context";
import { AVAILABLE_TAFSIR_SOURCES, type TafsirSourceId } from "@/lib/tafsir/sources";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred, type Deferred } from "@/tests/jest/async";

type PickerProps = ComponentProps<typeof TafsirSourcePicker>;
let mockPickerProps: PickerProps | undefined;
let mockNetInfo: { isConnected: boolean | null; isInternetReachable: boolean | null } = {
  isConnected: true,
  isInternetReachable: true,
};
let mockRows: { source: TafsirSourceId; text: string }[] = [];
let mockTafsirFailure: Error | null = null;
let mockQiraat: { text: string; ayah_group: string | null } | null = null;
let mockSupabaseConfigured = false;
let mockQfContentEnabled = false;

const mockForbidden = jest.fn<never, unknown[]>(() => {
  throw new Error("Unexpected fixture side effect");
});
const mockSetSource = jest.fn<void, [TafsirSourceId]>();
const mockToast = jest.fn<void, [string]>();
const mockNavigateToAyah = jest.fn();
const mockRouterNavigate = jest.fn();
const mockRouter = { push: mockForbidden, setParams: mockForbidden };
const mockTafsirRead = jest.fn(async () => {
  if (mockTafsirFailure) throw mockTafsirFailure;
  return mockRows.map((row) => ({ ...row }));
});
const mockDatabase = {
  getFirstAsync: jest.fn(),
  getAllAsync: jest.fn(),
  runAsync: jest.fn(() => mockForbidden("runAsync")),
};
const mockSettings: Partial<ReturnType<typeof useSettings>> = {
  setTafseerSource: mockSetSource,
  tafseerSource: "muyassar",
  translationLanguage: "en",
  uiLanguage: "en",
  isRTL: false,
};
const mockSelection = { isBookmarked: () => false, showToast: mockToast, refreshBookmarks: mockForbidden };
const mockAudio = { getAyahState: () => ({ active: false, playing: false, loading: false }), toggleAyah: mockForbidden };
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("@react-native-community/netinfo", () => ({
  useNetInfo: () => mockNetInfo,
  fetch: async () => mockNetInfo,
  addEventListener: () => () => undefined,
}));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/database/init", () => ({ ensureTafsirSourceImported: jest.fn() }));
jest.mock("@/lib/app-update/build-info", () => ({
  ...jest.requireActual("@/lib/app-update/build-info"),
  useWebRevision: () => null,
}));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => ({ ...actual.useSettings(), ...mockSettings }) };
});
jest.mock("@/components/settings/TafsirSourcePicker", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const actual = jest.requireActual<typeof import("@/components/settings/TafsirSourcePicker")>(
    "@/components/settings/TafsirSourcePicker",
  );
  return {
    ...actual,
    TafsirSourcePicker: (props: PickerProps) => {
      mockPickerProps = props;
      return R.createElement(actual.TafsirSourcePicker, props);
    },
  };
});
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ category: "content" }),
  router: { navigate: (...args: unknown[]) => mockRouterNavigate(...args) },
}));
jest.mock("@/lib/auth/config", () => ({ isEmailAuthFlowsEnabled: () => false }));
jest.mock("@/lib/auth/store", () => {
  const state = {
    user: null,
    profile: null,
    isLoading: false,
    signOut: (...args: unknown[]) => mockForbidden(...args),
  };
  const useAuthStore = Object.assign((sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state), {
    getState: () => state,
  });
  return { useAuthStore };
});
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockSupabaseConfigured,
  supabase: new Proxy({}, { get: () => mockForbidden }),
}));
jest.mock("@/lib/quran-foundation/config", () => ({
  ...jest.requireActual("@/lib/quran-foundation/config"),
  isQfContentEnabled: () => mockQfContentEnabled,
  isQfSyncEnabled: () => false,
  isRecitationEnabled: () => false,
}));
jest.mock("@/lib/quran-foundation/user", () => ({
  beginQfOAuthConnection: (...a: unknown[]) => mockForbidden(...a),
  disconnectQfUser: (...a: unknown[]) => mockForbidden(...a),
  getQfConnectionStatus: (...a: unknown[]) => mockForbidden(...a),
  getQfLinkedIdentityState: (...a: unknown[]) => mockForbidden(...a),
}));
jest.mock("@/lib/quran-foundation/user-sync", () => ({
  fullQfUserSync: (...a: unknown[]) => mockForbidden(...a),
  runInitialQfUserSync: (...a: unknown[]) => mockForbidden(...a),
}));
jest.mock("@/components/profile/ProfileIdentity", () => ({ ProfileIdentity: () => null }));
jest.mock("@/components/settings/TranslationLanguagePicker", () => ({ TranslationLanguagePicker: () => null }));
jest.mock("@/components/settings/ReciterPicker", () => ({ ReciterPicker: () => null }));
jest.mock("@/lib/selection/context", () => ({ useSelection: () => mockSelection }));
jest.mock("@/lib/audio/ayah-audio", () => ({ useAyahAudio: () => mockAudio }));
jest.mock("@/components/reflections/ReflectionsSection", () => ({ ReflectionsSection: () => null }));
jest.mock("@/components/notes/PrivateNotesSection", () => ({ PrivateNotesSection: () => null }));
jest.mock("@/components/mushaf/word-tabs/QiraatTab", () => ({ QiraatTab: () => null }));
jest.mock("@/lib/selection/queries", () => ({
  addBookmark: (...a: unknown[]) => mockForbidden(...a),
  removeBookmark: (...a: unknown[]) => mockForbidden(...a),
  fetchSurahName: (...a: unknown[]) => mockForbidden(...a),
}));
jest.mock("@/lib/fonts/loader", () => ({
  isQuranPageFontLoaded: () => true,
  loadQuranPageFont: (...a: unknown[]) => mockForbidden(...a),
  quranPageFontName: () => "SyntheticFont",
  quranPageFontPaletteStyle: () => ({}),
  quranPageMarkerFontPaletteStyle: () => ({}),
}));

const picker = () => {
  if (!mockPickerProps) throw new Error("Missing actual picker props");
  return mockPickerProps;
};
const sourceLabel = (s: UIStrings, id: TafsirSourceId) => {
  const source = AVAILABLE_TAFSIR_SOURCES.find((item) => item.id === id);
  if (!source) throw new Error(`Missing source fixture ${id}`);
  return stringByKey(s, source.labelKey, id);
};
const findRow = (view: ReturnType<typeof render>, s: UIStrings, id: TafsirSourceId) => {
  const found = view
    .UNSAFE_getAllByType(DisclosureRow)
    .find((item) => String(item.props.accessibilityLabel).startsWith(sourceLabel(s, id)));
  if (!found) throw new Error(`Missing row for ${id}`);
  return found;
};

function Wrapper({ children, ready = true }: React.PropsWithChildren<{ ready?: boolean }>) {
  const win = Dimensions.get("window");
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: win.width, height: win.height }, insets: { top: 0, left: 0, bottom: 0, right: 0 } }}>
      <OperationNoticeProvider ready={ready}>
        <DirectionProvider dir={mockSettings.isRTL ? "rtl" : "ltr"}>{children}</DirectionProvider>
      </OperationNoticeProvider>
    </SafeAreaProvider>
  );
}

describe.each([
  { owner: "settings", language: "ar", width: 390, fullMatrix: true },
  { owner: "settings", language: "en", width: 1280, fullMatrix: false },
  { owner: "reading", language: "ar", width: 390, fullMatrix: false },
  { owner: "reading", language: "en", width: 1280, fullMatrix: true },
] satisfies { owner: "settings" | "reading"; language: "ar" | "en"; width: number; fullMatrix: boolean }[])(
  "$owner $language/$width tafsir selection",
  ({ owner, language, width, fullMatrix }) => {
    const s = strings[language];
    const prefix = owner === "settings" ? "[Settings]" : "[ReadingSettingsSheet]";
    const download: TafsirSourceId = "razi";
    const installed: TafsirSourceId = "qurtubi";
    let pending: Deferred<void>;
    let warn: jest.SpyInstance;
    let errors: jest.SpyInstance;
    let expectedWarnings: number;

    const tree = (ready: boolean) => (
      <Wrapper ready={ready}>
        {ready && (owner === "settings" ? <SettingsScreen /> : <ReadingSettingsSheet visible onClose={() => undefined} />)}
      </Wrapper>
    );
    const open = async () => {
      const view = render(tree(true));
      await act(async () => {});
      fireEvent.press(view.getByText(s.tafseerSourceLabel));
      await act(async () => {});
      expect(picker().visible).toBe(true);
      return view;
    };

    beforeEach(() => {
      jest.clearAllMocks();
      mockPickerProps = undefined;
      mockNetInfo = { isConnected: true, isInternetReachable: true };
      mockSupabaseConfigured = false;
      mockQfContentEnabled = false;
      expectedWarnings = 0;
      mockDatabase.getFirstAsync.mockReset().mockResolvedValue(null);
      mockDatabase.getAllAsync.mockReset().mockResolvedValue([{ source: "qurtubi", count: 6234 }]);
      Object.assign(mockSettings, { uiLanguage: language, isRTL: language === "ar", tafseerSource: "muyassar" });
      mockSetSource.mockReset().mockImplementation((source) => {
        mockSettings.tafseerSource = source;
      });
      pending = deferred();
      jest.mocked(ensureTafsirSourceImported).mockReset().mockReturnValue(pending.promise);
      const dim = { width, height: 844, scale: 1, fontScale: 1 };
      act(() => {
        Dimensions.set({ window: dim, screen: dim });
      });
      jest.replaceProperty(I18nManager, "isRTL", language === "ar");
      if (typeof globalThis.fetch === "function") jest.spyOn(globalThis, "fetch").mockImplementation(() => mockForbidden("fetch"));
      warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(async () => {
      try {
        await act(async () => {
          pending.resolve();
        });
        expect(mockForbidden).not.toHaveBeenCalled();
        expect(mockDatabase.runAsync).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(expectedWarnings);
        expect(errors).not.toHaveBeenCalled();
      } finally {
        jest.restoreAllMocks();
        act(() => {
          Dimensions.set({ window: originalWindow, screen: originalScreen });
        });
      }
    });

    it("splits installed and downloadable sources and offers a plain Download", async () => {
      const view = await open();
      expect(view.getByText(s.tafsirPickerOnDevice)).toBeTruthy();
      expect(view.getByText(s.tafsirPickerAvailable)).toBeTruthy();
      expect(view.getByText(s.tafseerDownloadHint)).toBeTruthy();
      expect(findRow(view, s, download).props.accessibilityLabel).toBe(`${sourceLabel(s, download)}, ${s.tafseerDownloadAction}`);
      expect(findRow(view, s, installed).props.accessibilityLabel).toBe(`${sourceLabel(s, installed)}, ${s.tafseerDownloaded}`);
      expect(view.queryByText(/MB/)).toBeNull();
    });

    if (!fullMatrix) return;

    it("downloads before selecting, keeps installed rows usable, and closes after success", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      expect(ensureTafsirSourceImported).toHaveBeenCalledWith(mockDatabase, download);
      expect(mockSetSource).not.toHaveBeenCalled();
      expect(findRow(view, s, download).props.disabled).toBe(true);
      expect(findRow(view, s, installed).props.disabled).toBe(false);
      expect(findRow(view, s, "tahrir-tanwir").props.disabled).toBe(true);
      await act(async () => {
        pending.resolve();
      });
      expect(mockSetSource).toHaveBeenCalledWith(download);
      expect(picker().visible).toBe(false);
    });

    it("shows a failed download inline with Retry and keeps the sheet open", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      expectedWarnings = 1;
      const error = new Error("Synthetic import failure");
      await act(async () => {
        pending.reject(error);
      });
      expect(warn).toHaveBeenCalledWith(`${prefix} Failed to import tafsir source:`, error);
      expect(mockSetSource).not.toHaveBeenCalled();
      expect(picker().visible).toBe(true);
      expect(view.getByText(s.tafsirDownloadFailed)).toBeTruthy();
      pending = deferred();
      jest.mocked(ensureTafsirSourceImported).mockReturnValue(pending.promise);
      fireEvent.press(view.getByText(s.detailRetry));
      expect(ensureTafsirSourceImported).toHaveBeenCalledTimes(2);
      await act(async () => {
        pending.resolve();
      });
      expect(mockSetSource).toHaveBeenCalledWith(download);
      expect(picker().visible).toBe(false);
    });

    it("explains an offline failure truthfully", async () => {
      mockNetInfo = { isConnected: false, isInternetReachable: false };
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      expectedWarnings = 1;
      await act(async () => {
        pending.reject(new Error("Synthetic offline failure"));
      });
      expect(view.getByText(s.tafsirDownloadOffline)).toBeTruthy();
      expect(view.queryByText(s.tafsirDownloadFailed)).toBeNull();
    });

    it("retains the failure notice when database recovery removes the inline retry", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      expectedWarnings = 1;
      await act(async () => {
        pending.reject(new Error("Synthetic database failure"));
      });
      expect(view.getByText(s.detailRetry)).toBeTruthy();
      view.rerender(tree(false));
      view.rerender(tree(true));
      await act(async () => {});
      expect(view.getByText(s.tafseerSourceImportFailed)).toBeTruthy();
      expect(mockSetSource).not.toHaveBeenCalled();
    });

    it("does not select a download that finishes after closing, winning installed choice, or unmount", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      act(() => {
        picker().onClose();
      });
      expect(picker().visible).toBe(false);
      await act(async () => {
        pending.resolve();
      });
      expect(mockSetSource).not.toHaveBeenCalled();
      expect(view.queryByText(s.tafsirDownloadFailed)).toBeNull();
    });

    it("lets a newer installed choice win over a late download", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      fireEvent.press(findRow(view, s, installed));
      await act(async () => {});
      expect(mockSetSource).toHaveBeenCalledWith(installed);
      expect(picker().visible).toBe(false);
      await act(async () => {
        pending.resolve();
      });
      expect(mockSetSource).toHaveBeenCalledTimes(1);
    });

    it("does not select after the owner unmounts mid-download", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, download));
      view.unmount();
      await act(async () => {
        pending.resolve();
      });
      expect(mockSetSource).not.toHaveBeenCalled();
    });

    it("reports a synchronous settings failure on the row without closing", async () => {
      const view = await open();
      const error = new Error("Synthetic settings callback failure");
      expectedWarnings = 1;
      mockSetSource.mockImplementationOnce(() => {
        throw error;
      });
      fireEvent.press(findRow(view, s, installed));
      await act(async () => {});
      expect(warn).toHaveBeenCalledWith(`${prefix} Failed to import tafsir source:`, error);
      expect(picker().visible).toBe(true);
      expect(view.getByText(s.tafseerSourceImportFailed)).toBeTruthy();
      fireEvent.press(view.getByText(s.detailRetry));
      await act(async () => {});
      expect(mockSetSource).toHaveBeenCalledTimes(2);
      expect(picker().visible).toBe(false);
    });

    it("closes the already selected included source without another import", async () => {
      const view = await open();
      fireEvent.press(findRow(view, s, "muyassar"));
      expect(picker().visible).toBe(false);
      expect(ensureTafsirSourceImported).not.toHaveBeenCalled();
      expect(mockSetSource).not.toHaveBeenCalled();
    });
  },
);

describe.each([
  { language: "ar", width: 390 },
  { language: "en", width: 1280 },
] satisfies { language: "ar" | "en"; width: number }[])("ayah detail $language/$width", ({ language, width }) => {
  const s = strings[language];
  const target = { surah: 1, ayah: 1 };
  const download: TafsirSourceId = "qurtubi";
  let pending: Deferred<void>;
  let warn: jest.SpyInstance;
  let expectedWarnings: number;

  const tabLabels = (view: ReturnType<typeof render>) =>
    view.getAllByRole("tab").map((tab) => String(tab.findByType(Text).props.children));
  const renderModal = async (props: Partial<ComponentProps<typeof AyahDetailModal>> = {}) => {
    const view = render(<AyahDetailModal target={target} onClose={() => undefined} {...props} />, { wrapper: Wrapper });
    await act(async () => {});
    return view;
  };
  const openPicker = async () => {
    const view = await renderModal();
    fireEvent.press(view.getByRole("button", { name: s.tafseerManageSources }));
    await act(async () => {});
    expect(picker().visible).toBe(true);
    return view;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPickerProps = undefined;
    mockNetInfo = { isConnected: true, isInternetReachable: true };
    mockTafsirFailure = null;
    mockQiraat = null;
    mockSupabaseConfigured = false;
    mockQfContentEnabled = false;
    expectedWarnings = 0;
    mockRows = [{ source: "muyassar", text: "Synthetic initial tafsir body" }];
    mockDatabase.getFirstAsync.mockReset().mockImplementation(async (sql: string, params?: number[]) => {
      if (!sql.trimStart().startsWith("SELECT")) return mockForbidden(sql);
      if (sql.includes("FROM translations")) return { text_en: "Synthetic translation body" };
      if (sql.includes("JOIN surahs")) {
        return { text_uthmani: "نص", text_qcf2: "a b", v2_page: 1, surah_name_arabic: "الفاتحة", surah_name_english: "Al-Fatihah" };
      }
      if (sql.includes("surah > ?")) return params?.[2] === 1 ? { surah: 1, ayah: 2 } : null;
      if (sql.includes("qiraat_encyclopedia")) return mockQiraat;
      return null;
    });
    mockDatabase.getAllAsync.mockReset().mockImplementation(async (sql: string) => {
      if (sql === "SELECT source, text FROM tafseer WHERE surah = ? AND ayah = ?") return mockTafsirRead();
      if (sql === "SELECT source, COUNT(*) as count FROM tafseer GROUP BY source") return [];
      return mockForbidden(sql);
    });
    Object.assign(mockSettings, { uiLanguage: language, isRTL: language === "ar", tafseerSource: "muyassar", translationLanguage: "en" });
    mockSetSource.mockReset();
    pending = deferred();
    jest.mocked(ensureTafsirSourceImported).mockReset().mockReturnValue(pending.promise);
    const dim = { width, height: 844, scale: 1, fontScale: 1 };
    act(() => {
      Dimensions.set({ window: dim, screen: dim });
    });
    jest.replaceProperty(I18nManager, "isRTL", language === "ar");
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    try {
      await act(async () => {
        pending.resolve();
      });
      expect(mockForbidden).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(expectedWarnings);
    } finally {
      jest.restoreAllMocks();
      act(() => {
        Dimensions.set({ window: originalWindow, screen: originalScreen });
      });
    }
  });

  it.each(language === "ar" ? (["android", "web"] as const) : (["ios", "web"] as const))("exposes the Unicode verse once on %s while drawing glyphs", async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const prevAdd = (globalThis as { addEventListener?: unknown }).addEventListener;
    const prevRemove = (globalThis as { removeEventListener?: unknown }).removeEventListener;
    if (platform === "web" && typeof prevAdd !== "function") {
      Object.assign(globalThis, { addEventListener: jest.fn(), removeEventListener: jest.fn() });
    }
    try {
      const view = await renderModal();
      if (platform === "web") {
        expect(view.UNSAFE_root.findByType("span").props).toMatchObject({ lang: "ar", children: "نص" });
        expect(view.queryByLabelText("نص")).toBeNull();
      } else {
        expect(view.getByLabelText("نص").props).toMatchObject({ accessible: true, accessibilityLanguage: "ar" });
      }
      for (const glyph of ["a", "b"]) {
        expect(view.queryByText(glyph)).toBeNull();
        expect(view.getByText(glyph, { includeHiddenElements: true })).toBeTruthy();
      }
      view.unmount();
    } finally {
      if (platform === "web" && typeof prevAdd !== "function") {
        if (prevAdd === undefined) delete (globalThis as { addEventListener?: unknown }).addEventListener;
        else (globalThis as { addEventListener?: unknown }).addEventListener = prevAdd;
        if (prevRemove === undefined) delete (globalThis as { removeEventListener?: unknown }).removeEventListener;
        else (globalThis as { removeEventListener?: unknown }).removeEventListener = prevRemove;
      }
    }
  });

  it("orders text tabs and gates Qira'at and Reflections on availability/config", async () => {
    const view = await renderModal();
    const translationLabel = interpolate(s.ayahDetailTranslationTab, { language: "English" });
    expect(tabLabels(view)).toEqual([translationLabel, s.tafseer, s.privateNotes]);
  });

  it("offers Qira'at with data, Reflections when configured, and maps stale Hadith key to Tafsir", async () => {
    mockQiraat = { text: "قرئ: نص", ayah_group: null };
    mockSupabaseConfigured = true;
    mockQfContentEnabled = true;
    const view = await renderModal({ initialTab: "hadith" as ComponentProps<typeof AyahDetailModal>["initialTab"] });
    const translationLabel = interpolate(s.ayahDetailTranslationTab, { language: "English" });
    expect(tabLabels(view)).toEqual([translationLabel, s.tafseer, s.privateNotes, s.wordTabQiraat, s.reflections]);
    expect(tabLabels(view).slice(-3)).toEqual([s.privateNotes, s.wordTabQiraat, s.reflections]);
    expect(view.getByRole("tab", { selected: true, name: s.tafseer })).toBeTruthy();
    expect(view.getByText("Synthetic initial tafsir body")).toBeTruthy();
  });

  const arOnly = language === "ar" ? it : null;
  const enOnly = language === "en" ? it : null;

  arOnly?.("downloads from the picker, saves the source, and returns showing it", async () => {
    const view = await openPicker();
    const reads = mockTafsirRead.mock.calls.length;
    fireEvent.press(findRow(view, s, download));
    expect(ensureTafsirSourceImported).toHaveBeenCalledWith(mockDatabase, download);
    expect(mockSetSource).not.toHaveBeenCalled();
    mockRows.push({ source: download, text: "Synthetic imported tafsir body" });
    mockSettings.tafseerSource = download;
    await act(async () => {
      pending.resolve();
    });
    expect(mockSetSource).toHaveBeenCalledWith(download);
    expect(picker().visible).toBe(false);
    expect(mockTafsirRead).toHaveBeenCalledTimes(reads + 1);
    expect(view.getByText("Synthetic imported tafsir body")).toBeTruthy();
  });

  enOnly?.("keeps a failed download inline in the picker with Retry and no toast", async () => {
    const view = await openPicker();
    fireEvent.press(findRow(view, s, download));
    expectedWarnings = 1;
    await act(async () => {
      pending.reject(new Error("Synthetic import failure"));
    });
    expect(mockSetSource).not.toHaveBeenCalled();
    expect(picker().visible).toBe(true);
    expect(view.getByText(s.tafsirDownloadFailed)).toBeTruthy();
    expect(view.getByText(s.detailRetry)).toBeTruthy();
    expect(mockToast).not.toHaveBeenCalled();
  });

  arOnly?.("does not save or reload when the picker closes before the download finishes", async () => {
    const view = await openPicker();
    const reads = mockTafsirRead.mock.calls.length;
    fireEvent.press(findRow(view, s, download));
    act(() => {
      picker().onClose();
    });
    await act(async () => {
      pending.resolve();
    });
    expect(mockSetSource).not.toHaveBeenCalled();
    expect(mockTafsirRead).toHaveBeenCalledTimes(reads);
  });

  enOnly?.("keeps an available source chip local without importing, saving, or reloading", async () => {
    mockRows.push({ source: "zilal", text: "Synthetic alternate tafsir body" });
    const view = await renderModal();
    const reads = mockTafsirRead.mock.calls.length;
    fireEvent.press(view.getByText(sourceLabel(s, "zilal")));
    expect(view.getByText("Synthetic alternate tafsir body")).toBeTruthy();
    expect(picker().selectedSource).toBe("zilal");
    expect(mockSetSource).not.toHaveBeenCalled();
    expect(ensureTafsirSourceImported).not.toHaveBeenCalled();
    expect(mockTafsirRead).toHaveBeenCalledTimes(reads);
  });

  it("names a missing preferred source and the one shown instead", async () => {
    mockSettings.tafseerSource = "zilal";
    const view = await renderModal();
    const notice = `${interpolate(s.tafsirSourceMissing, { name: sourceLabel(s, "zilal") })} ${interpolate(
      s.tafsirShowingSource,
      { name: sourceLabel(s, "muyassar") },
    )}`;
    expect(view.getByText(notice)).toBeTruthy();
    expect(view.getByText("Synthetic initial tafsir body")).toBeTruthy();
  });

  arOnly?.("offers another tafsir when no source has text for the ayah", async () => {
    mockRows = [];
    const view = await renderModal();
    expect(view.getByText(s.noTafseerData)).toBeTruthy();
    fireEvent.press(view.getByText(s.tafsirGetAnother));
    await act(async () => {});
    expect(picker().visible).toBe(true);
  });

  enOnly?.("shows a failed tafsir read as an error with Retry", async () => {
    mockTafsirFailure = new Error("Synthetic read failure");
    expectedWarnings = 1;
    const view = await renderModal();
    expect(view.getByText(s.tafsirLoadFailed)).toBeTruthy();
    expect(view.queryByText(s.noTafseerData)).toBeNull();
    mockTafsirFailure = null;
    fireEvent.press(view.getByText(s.detailRetry));
    await act(async () => {});
    expect(view.getByText("Synthetic initial tafsir body")).toBeTruthy();
  });

  it("steps ayahs without moving the reader, then offers Go to this ayah", async () => {
    const onClose = jest.fn();
    const view = await renderModal({ onClose });
    expect(view.queryByText(s.ayahDetailGoToAyah)).toBeNull();
    fireEvent.press(view.getByRole("button", { name: s.nextAyah }));
    await act(async () => {});
    expect(mockNavigateToAyah).not.toHaveBeenCalled();
    expect(mockRouterNavigate).not.toHaveBeenCalled();
    fireEvent.press(view.getByText(s.ayahDetailGoToAyah));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith("/(tabs)/mushaf");
  });
});
