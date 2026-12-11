import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { AppState, Dimensions, I18nManager, Platform, StyleSheet, View, type AppStateStatus } from "react-native";
import type { ReactTestInstance } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, renderHook } from "@testing-library/react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { Minus, Plus } from "lucide-react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import SettingsScreen from "@/app/(tabs)/settings";
import { ReadingSettingsSheet } from "@/components/mushaf/ReadingSettingsSheet";
import { useFocusKeepAwake as useNativeLease } from "@/components/mushaf/focus-keep-awake";
import { useFocusKeepAwake as useWebLease } from "@/components/mushaf/focus-keep-awake.web";
import { ReadingStepper } from "@/components/settings/ReadingStepper";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { toArabicNumber } from "@/lib/arabic";
import type { AyahAudioTarget } from "@/lib/audio/ayah-audio";
import {
  RECITER_CATALOG_REFRESH_MS,
  buildReciterList,
  filterReciters,
  isReciterCatalogStale,
  parseReciterCatalog,
  readReciterCatalog,
  reciterCatalogKey,
  refreshReciterCatalog,
} from "@/lib/audio/reciter-catalog";
import { useFollowRecitation } from "@/lib/audio/use-follow-recitation";
import { fetchQfReciters } from "@/lib/quran-foundation/content";
import { RECITERS } from "@/lib/quran-foundation/recitations";
import { FONT_SIZE_STEPS, type useSettings } from "@/lib/settings/context";
import { DirectionProvider } from "@/lib/ui/direction";
import { flushMicrotasks } from "@/tests/jest/async";

const mockCalls: string[] = [];
const mockRemoteAccess = jest.fn<never, unknown[]>(() => {
  throw new Error("Remote access forbidden in stepper fixture");
});
const mockDatabase = {
  getFirstAsync: jest.fn(async () => null),
  getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(() => {
    throw new Error("Database write forbidden in stepper fixture");
  }),
};
const mockSetFont = jest.fn((index: number) => {
  mockCalls.push(`set:${index}`);
});
const mockStart = jest.fn(() => {
  mockCalls.push("start");
});
const mockSettings: Partial<ReturnType<typeof useSettings>> = { setFontSizeIndex: mockSetFont, fontSizeIndex: 4 };
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: jest.fn(async () => undefined),
  deactivateKeepAwake: jest.fn(async () => undefined),
}));
jest.mock("@/lib/quran-foundation/content", () => ({ fetchQfReciters: jest.fn() }));
jest.mock("@/components/habit/PracticeSettingsGate", () => ({
  PracticeSettingsGate: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/database/init", () => ({ ensureTafsirSourceImported: (...a: unknown[]) => mockRemoteAccess(...a) }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => ({ ...actual.useSettings(), ...mockSettings }) };
});
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockRemoteAccess, setParams: mockRemoteAccess }),
  useLocalSearchParams: () => ({ category: "general" }),
}));
jest.mock("@/lib/auth/config", () => ({ isEmailAuthFlowsEnabled: () => false }));
jest.mock("@/lib/auth/store", () => {
  const get = () => ({ user: null, profile: null, isLoading: false, signOut: mockRemoteAccess });
  return { useAuthStore: Object.assign(() => get(), { getState: get }) };
});
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => false,
  supabase: new Proxy({}, { get: () => mockRemoteAccess }),
}));
jest.mock("@/lib/quran-foundation/config", () => ({
  ...jest.requireActual("@/lib/quran-foundation/config"),
  isQfContentEnabled: () => false,
  isQfSyncEnabled: () => false,
}));
jest.mock("@/lib/quran-foundation/user", () => ({
  beginQfOAuthConnection: (...a: unknown[]) => mockRemoteAccess(...a),
  disconnectQfUser: (...a: unknown[]) => mockRemoteAccess(...a),
  getQfConnectionStatus: (...a: unknown[]) => mockRemoteAccess(...a),
  getQfLinkedIdentityState: (...a: unknown[]) => mockRemoteAccess(...a),
}));
jest.mock("@/lib/quran-foundation/user-sync", () => ({
  fullQfUserSync: (...a: unknown[]) => mockRemoteAccess(...a),
  runInitialQfUserSync: (...a: unknown[]) => mockRemoteAccess(...a),
}));
jest.mock("@/components/profile/ProfileIdentity", () => ({ ProfileIdentity: () => null }));
jest.mock("@/components/settings/TranslationLanguagePicker", () => ({ TranslationLanguagePicker: () => null }));
jest.mock("@/components/settings/ReciterPicker", () => ({ ReciterPicker: () => null }));
jest.mock("@/lib/fonts/loader", () => ({
  isQuranPageFontLoaded: () => true,
  loadQuranPageFont: (...a: unknown[]) => mockRemoteAccess(...a),
  quranPageFontName: () => "SyntheticFont",
  quranPageFontPaletteStyle: () => ({}),
  quranPageMarkerFontPaletteStyle: () => ({}),
}));

describe("Reciter catalog cache", () => {
  const fetchReciters = fetchQfReciters as jest.Mock;
  const NOW = Date.parse("2026-11-15T12:00:00.000Z");
  const entry = { id: 6, nameEn: "Husary", nameAr: "الحصري", styleEn: "Murattal", styleAr: "مرتل" };

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it("caches per UI language, validates payloads, and enforces weekly staleness", () => {
    expect(reciterCatalogKey("en")).toBe("hafiz_reciters_v1_en");
    expect(reciterCatalogKey("ar")).toBe("hafiz_reciters_v1_ar");

    const good = JSON.stringify({ version: 1, fetchedAt: NOW, reciters: [entry] });
    expect(parseReciterCatalog(good, NOW)).toEqual({ fetchedAt: NOW, reciters: [entry] });
    for (const raw of [
      null,
      "not json",
      JSON.stringify({ version: 2, fetchedAt: NOW, reciters: [entry] }),
      JSON.stringify({ version: 1, fetchedAt: NOW + 3_600_000, reciters: [entry] }),
      JSON.stringify({ version: 1, fetchedAt: NOW, reciters: [] }),
      JSON.stringify({ version: 1, fetchedAt: NOW, reciters: [entry, entry] }),
      JSON.stringify({ version: 1, fetchedAt: NOW, reciters: [{ ...entry, id: 0 }] }),
      JSON.stringify({ version: 1, fetchedAt: NOW, reciters: [{ ...entry, id: 1.5 }] }),
      JSON.stringify({ version: 1, fetchedAt: NOW, reciters: [{ ...entry, nameAr: " " }] }),
    ]) {
      expect(parseReciterCatalog(raw, NOW)).toBeNull();
    }

    expect(isReciterCatalogStale(null, NOW)).toBe(true);
    expect(isReciterCatalogStale({ fetchedAt: NOW - RECITER_CATALOG_REFRESH_MS + 1000, reciters: [entry] }, NOW)).toBe(false);
    expect(isReciterCatalogStale({ fetchedAt: NOW - RECITER_CATALOG_REFRESH_MS, reciters: [entry] }, NOW)).toBe(true);
  });

  it("stores valid remote catalogs, preserves cached copies on error, sorts, and filters", async () => {
    fetchReciters.mockResolvedValueOnce({
      ok: true,
      language: "en",
      fetchedAt: "",
      reciters: [{ id: 6, reciterName: "Mahmoud Khalil Al-Husary", style: "Murattal" }],
    });
    const fresh = await refreshReciterCatalog("en", NOW);
    expect(fresh?.reciters[0]).toMatchObject({ id: 6, nameEn: "Mahmoud Khalil Al-Husary", styleEn: "Murattal" });
    expect(await readReciterCatalog("en", NOW)).toEqual(fresh);

    fetchReciters.mockResolvedValueOnce({ ok: false, code: "not_configured", message: "" });
    expect(await refreshReciterCatalog("en", NOW + 1)).toBeNull();
    fetchReciters.mockResolvedValueOnce({ ok: true, language: "en", fetchedAt: "", reciters: [{ id: -3, reciterName: "x", style: "y" }] });
    expect(await refreshReciterCatalog("en", NOW + 2)).toBeNull();
    expect(await readReciterCatalog("en", NOW)).toEqual(fresh);
    expect(await readReciterCatalog("ar", NOW)).toBeNull();

    const english = buildReciterList(null, 6, "en");
    expect(english).toHaveLength(RECITERS.length);
    const names = english.map((r) => r.nameEn);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
    const arabic = buildReciterList(null, 6, "ar").map((r) => r.nameAr);
    expect(arabic).toEqual([...arabic].sort((a, b) => a.localeCompare(b, "ar")));
    expect(buildReciterList(null, 99, "en").some((r) => r.id === 99)).toBe(true);

    expect(filterReciters(english, "husary").map((r) => r.id).sort()).toEqual([12, 6]);
    expect(filterReciters(english, "الحُصري").length).toBe(2);
    expect(filterReciters(english, "MUALLIM").map((r) => r.id)).toEqual([12]);
    expect(filterReciters(english, "   ")).toBe(english);
  });
});

describe("Follow recitation hook", () => {
  type Props = { followEnabled: boolean; rangeActive: boolean; recitingAyah: AyahAudioTarget | null };
  const setup = (initial: Props) => {
    const follow = jest.fn();
    const view = renderHook((props: Props) => useFollowRecitation({ ...props, follow }), { initialProps: initial });
    return { follow, view };
  };

  it("follows each new range ayah, suspends on manual scroll, recenters, and deduplicates same ayah", () => {
    const { follow, view } = setup({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 2, ayah: 1 } });
    expect(follow).toHaveBeenLastCalledWith({ surah: 2, ayah: 1 });
    view.rerender({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 2, ayah: 1 } });
    expect(follow).toHaveBeenCalledTimes(1);

    view.rerender({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 2, ayah: 2 } });
    expect(follow).toHaveBeenCalledTimes(2);

    act(() => {
      view.result.current.suspend();
    });
    expect(view.result.current.suspended).toBe(true);
    view.rerender({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 2, ayah: 3 } });
    expect(follow).toHaveBeenCalledTimes(2);

    act(() => {
      view.result.current.backToAyah();
    });
    expect(view.result.current.suspended).toBe(false);
    expect(follow).toHaveBeenLastCalledWith({ surah: 2, ayah: 3 });
    view.rerender({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 2, ayah: 4 } });
    expect(follow).toHaveBeenLastCalledWith({ surah: 2, ayah: 4 });
  });

  it("resets suspension when recitation stops and respects disabled/inactive states", () => {
    const { follow, view } = setup({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 1, ayah: 1 } });
    act(() => {
      view.result.current.suspend();
    });
    view.rerender({ followEnabled: true, rangeActive: false, recitingAyah: null });
    expect(view.result.current.suspended).toBe(false);
    act(() => {
      view.result.current.suspend();
    });
    expect(view.result.current.suspended).toBe(false);
    view.rerender({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 3, ayah: 1 } });
    expect(follow).toHaveBeenLastCalledWith({ surah: 3, ayah: 1 });
  });

  it("keeps the saved preference separate: off never follows or suspends, on recenters", () => {
    const { follow, view } = setup({ followEnabled: false, rangeActive: true, recitingAyah: { surah: 1, ayah: 1 } });
    expect(follow).not.toHaveBeenCalled();
    act(() => {
      view.result.current.suspend();
    });
    expect(view.result.current.suspended).toBe(false);
    view.rerender({ followEnabled: true, rangeActive: true, recitingAyah: { surah: 1, ayah: 2 } });
    expect(follow).toHaveBeenLastCalledWith({ surah: 1, ayah: 2 });
  });
});

describe("Focus keep-awake leases (native and web Wake Lock)", () => {
  const activate = activateKeepAwakeAsync as jest.Mock;
  const deactivate = deactivateKeepAwake as jest.Mock;
  const flush = async () => {
    await act(async () => {
      await flushMicrotasks(2);
    });
  };

  describe("native", () => {
    let appStateListener: ((state: AppStateStatus) => void) | null = null;
    beforeEach(() => {
      jest.clearAllMocks();
      jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
        appStateListener = listener as (state: AppStateStatus) => void;
        return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
      });
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("holds one lease while playing, releases on pause, and re-acquires after background only if playing", async () => {
      const view = renderHook(({ playing }: { playing: boolean }) => useNativeLease(playing), { initialProps: { playing: false } });
      await flush();
      expect(activate).not.toHaveBeenCalled();

      view.rerender({ playing: true });
      await flush();
      expect(activate).toHaveBeenCalledTimes(1);
      view.rerender({ playing: true });
      await flush();
      expect(activate).toHaveBeenCalledTimes(1);

      act(() => {
        appStateListener?.("background");
      });
      await flush();
      expect(deactivate).toHaveBeenCalledTimes(1);

      act(() => {
        appStateListener?.("active");
      });
      await flush();
      expect(activate).toHaveBeenCalledTimes(2);

      view.rerender({ playing: false });
      await flush();
      expect(deactivate).toHaveBeenCalledTimes(2);
      act(() => {
        appStateListener?.("background");
      });
      act(() => {
        appStateListener?.("active");
      });
      await flush();
      expect(activate).toHaveBeenCalledTimes(2);
    });

    it("releases on unmount and handles a refused lease without throwing", async () => {
      const view = renderHook(() => useNativeLease(true));
      await flush();
      view.unmount();
      await flush();
      expect(deactivate).toHaveBeenCalledTimes(1);

      activate.mockRejectedValueOnce(new Error("denied"));
      const refused = renderHook(() => useNativeLease(true));
      await flush();
      refused.unmount();
      await flush();
      expect(deactivate).toHaveBeenCalledTimes(1);
    });
  });

  describe("web Wake Lock", () => {
    const nav = globalThis.navigator as Navigator & { wakeLock?: unknown };
    const originalWakeLock = nav.wakeLock;
    afterEach(() => {
      Object.defineProperty(nav, "wakeLock", { value: originalWakeLock, configurable: true });
    });

    it("is a no-op when missing, tolerates denial, and requests/releases with playback", async () => {
      Object.defineProperty(nav, "wakeLock", { value: undefined, configurable: true });
      const missing = renderHook(({ playing }: { playing: boolean }) => useWebLease(playing), { initialProps: { playing: true } });
      await flush();
      missing.rerender({ playing: false });
      missing.unmount();

      const denied = jest.fn(() => Promise.reject(new Error("NotAllowedError")));
      Object.defineProperty(nav, "wakeLock", { value: { request: denied }, configurable: true });
      const deniedView = renderHook(() => useWebLease(true));
      await flush();
      expect(denied).toHaveBeenCalledWith("screen");
      deniedView.unmount();

      const release = jest.fn(async () => undefined);
      const request = jest.fn(async () => ({ release }));
      Object.defineProperty(nav, "wakeLock", { value: { request }, configurable: true });
      const view = renderHook(({ playing }: { playing: boolean }) => useWebLease(playing), { initialProps: { playing: false } });
      await flush();
      expect(request).not.toHaveBeenCalled();
      view.rerender({ playing: true });
      await flush();
      expect(request).toHaveBeenCalledTimes(1);
      view.rerender({ playing: false });
      await flush();
      expect(release).toHaveBeenCalledTimes(1);
    });
  });
});

describe("ReadingStepper integration and presentation", () => {
  const labels = {
    en: { decrease: "Decrease Arabic font size", increase: "Increase Arabic font size" },
    ar: { decrease: "تصغير الخط العربي", increase: "تكبير الخط العربي" },
  };
  function Wrapper({ children }: React.PropsWithChildren) {
    const win = Dimensions.get("window");
    return (
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: win.width, height: win.height }, insets: { top: 0, left: 0, bottom: 0, right: 0 } }}>
        <OperationNoticeProvider ready>
          <DirectionProvider dir={mockSettings.isRTL ? "rtl" : "ltr"}>{children}</DirectionProvider>
        </OperationNoticeProvider>
      </SafeAreaProvider>
    );
  }
  const ownerCases = [
    { owner: "settings", language: "en", width: 390 },
    { owner: "settings", language: "ar", width: 1280 },
    { owner: "reading", language: "ar", width: 390 },
    { owner: "reading", language: "en", width: 1280 },
  ] satisfies { owner: "settings" | "reading"; language: "en" | "ar"; width: number }[];

  const configure = (language: "en" | "ar", width: number) => {
    Object.assign(mockSettings, { uiLanguage: language, isRTL: language === "ar", isDark: false, fontSizeIndex: 4, viewMode: "verse", pageScroll: "vertical" });
    const dim = { width, height: 844, scale: 1, fontScale: 1 };
    act(() => {
      Dimensions.set({ window: dim, screen: dim });
    });
    jest.replaceProperty(I18nManager, "isRTL", language === "ar");
  };

  describe("in Settings and ReadingSettingsSheet", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockCalls.length = 0;
      if (typeof globalThis.fetch === "function") jest.spyOn(globalThis, "fetch").mockImplementation(() => mockRemoteAccess("fetch"));
    });
    afterEach(() => {
      try {
        expect(mockRemoteAccess).not.toHaveBeenCalled();
        expect(mockDatabase.runAsync).not.toHaveBeenCalled();
      } finally {
        jest.restoreAllMocks();
        act(() => {
          Dimensions.set({ window: originalWindow, screen: originalScreen });
        });
      }
    });

    describe.each(ownerCases)("$owner $language/$width", ({ owner, language, width }) => {
      beforeEach(() => configure(language, width));
      const element = (locked = false) =>
        owner === "settings" ? (
          <SettingsScreen />
        ) : (
          <ReadingSettingsSheet visible fontSizeLocked={locked} onClose={() => undefined} onFontSizeChangeStart={mockStart} />
        );
      const open = async () => {
        const view = render(element(), { wrapper: Wrapper });
        await act(async () => {});
        return view;
      };

      it("keeps level labels, boundary disabled states, owner-specific spacing, and button callbacks", async () => {
        const view = await open();
        expect(FONT_SIZE_STEPS).toHaveLength(10);
        // Check all 10 labels in both English/settings and Arabic/reading, and min/mid/max on the remaining pairings.
        const indices =
          (owner === "settings" && language === "en") || (owner === "reading" && language === "ar")
            ? Array.from({ length: FONT_SIZE_STEPS.length }, (_, i) => i)
            : [0, 4, FONT_SIZE_STEPS.length - 1];
        for (const i of indices) {
          mockSettings.fontSizeIndex = i;
          view.rerender(element());
          const num = (n: number) => (language === "ar" ? toArabicNumber(n) : String(n));
          expect(view.getByText([num(i + 1), num(FONT_SIZE_STEPS.length)].join(owner === "settings" ? "/" : " / "))).toBeTruthy();
        }
        mockSettings.fontSizeIndex = 4;
        view.rerender(element());
        const decrease = view.getByRole("button", { name: labels[language].decrease });
        const increase = view.getByRole("button", { name: labels[language].increase });
        expect(decrease.props.accessibilityState?.disabled).toBe(false);
        expect(increase.props.accessibilityState?.disabled).toBe(false);
        fireEvent.press(decrease);
        expect(mockCalls).toEqual(owner === "reading" ? ["start", "set:3"] : ["set:3"]);
        mockCalls.length = 0;
        fireEvent.press(increase);
        expect(mockCalls).toEqual(owner === "reading" ? ["start", "set:5"] : ["set:5"]);

        for (const index of [0, FONT_SIZE_STEPS.length - 1]) {
          mockSetFont.mockClear();
          mockStart.mockClear();
          mockSettings.fontSizeIndex = index;
          view.rerender(element());
          const dec = view.getByRole("button", { name: labels[language].decrease });
          const inc = view.getByRole("button", { name: labels[language].increase });
          expect(dec.props.accessibilityState?.disabled).toBe(index === 0);
          expect(inc.props.accessibilityState?.disabled).toBe(index === FONT_SIZE_STEPS.length - 1);
          fireEvent.press(index === 0 ? dec : inc);
          expect(mockSetFont).not.toHaveBeenCalled();
          expect(mockStart).not.toHaveBeenCalled();
          fireEvent.press(index === 0 ? inc : dec);
          expect(mockSetFont).toHaveBeenCalledWith(index === 0 ? 1 : index - 1);
        }

        if (owner === "reading") {
          mockSetFont.mockClear();
          mockStart.mockClear();
          mockSettings.fontSizeIndex = 4;
          view.rerender(element(true));
          for (const name of [labels[language].decrease, labels[language].increase]) {
            const button = view.getByRole("button", { name });
            expect(button.props.accessibilityState?.disabled).toBe(true);
            fireEvent.press(button);
          }
          expect(mockSetFont).not.toHaveBeenCalled();
          expect(mockStart).not.toHaveBeenCalled();
        }
      });
    });
  });

  describe("ReadingStepper presentation matrix", () => {
    const presentationCases = (["pill", "sheet"] as const).flatMap((variant) =>
      [false, true].flatMap((compact) =>
        [false, true].flatMap((isRTL) => [false, true].map((isDark) => ({ variant, compact, isRTL, isDark }))),
      ),
    );
    const controlStyle = (node: ReactTestInstance, pressed: boolean) => {
      let current: ReactTestInstance | null = node;
      while (current) {
        if (typeof current.props.style === "function") return StyleSheet.flatten(current.props.style({ pressed }));
        current = current.parent;
      }
      throw new Error("Missing original Pressable style callback");
    };
    const expectedStyle = (
      input: (typeof presentationCases)[number],
      disabled: boolean,
      pressed: boolean,
    ) => {
      const feedback = { opacity: disabled ? 0.35 : pressed ? 0.68 : 1, transform: [{ scale: pressed && !disabled ? 0.96 : 1 }] };
      return input.variant === "pill"
        ? { height: input.compact ? 30 : 36, ...feedback, width: input.compact ? 30 : 36 }
        : { ...feedback, cursor: Platform.OS === "web" ? (disabled ? "auto" : "pointer") : undefined };
    };

    it("preserves presentation, direction, icon colors, pressed feedback, and independent disabled states across all 16 combinations", () => {
      for (const input of presentationCases) {
        const value = input.isRTL ? "٥ / ١٠" : "supplied value";
        const onDecrement = jest.fn();
        const onIncrement = jest.fn();
        const view = render(
          <ReadingStepper
            {...input}
            value={value}
            decrementLabel="decrease"
            incrementLabel="increase"
            onDecrement={onDecrement}
            onIncrement={onIncrement}
            decrementDisabled={false}
            incrementDisabled={false}
          />,
        );
        const root = view.UNSAFE_getAllByType(View)[0];
        expect(StyleSheet.flatten(root.props.style)).toEqual({ direction: "ltr", flexDirection: input.isRTL ? "row-reverse" : "row" });
        expect(root.props.className).toBe(
          input.variant === "pill"
            ? "self-start rounded-full bg-surface-high dark:bg-surface-dark-high p-1"
            : "rounded-lg border border-warm-200/40 bg-surface-low/60 p-0.5 dark:border-neutral-800 dark:bg-surface-dark-high/70",
        );
        expect(view.getByText(value).props.style).toEqual(
          input.variant === "pill"
            ? { fontFamily: "Manrope_700Bold", fontSize: input.compact ? 13 : 14 }
            : { fontFamily: "Manrope_600SemiBold", fontSize: 12.5 },
        );
        for (const icon of [Minus, Plus]) {
          expect(view.UNSAFE_getByType(icon).props.size).toBe(input.variant === "pill" && !input.compact ? 17 : 15);
          expect(view.UNSAFE_getByType(icon).props.color).toBe(
            input.isDark ? "#d4d4d4" : input.variant === "pill" ? "#6e5a47" : "#6E6258",
          );
        }
        for (const label of ["decrease", "increase"]) {
          const control = view.getByRole("button", { name: label });
          expect(control.props.accessibilityState).toEqual({ disabled: false });
          expect(controlStyle(control, false)).toEqual(expectedStyle(input, false, false));
          expect(controlStyle(control, true)).toEqual(expectedStyle(input, false, true));
        }
        const capture = process.env.RF036_CAPTURE_DIR;
        if (capture) {
          mkdirSync(capture, { recursive: true });
          writeFileSync(
            join(capture, `${[input.variant, input.compact, input.isRTL, input.isDark].join("-")}.json`),
            JSON.stringify(view.toJSON(), null, 2),
          );
        }
        for (const disabled of [false, true]) {
          onDecrement.mockClear();
          onIncrement.mockClear();
          view.rerender(
            <ReadingStepper
              {...input}
              value={value}
              decrementLabel="decrease"
              incrementLabel="increase"
              onDecrement={onDecrement}
              onIncrement={onIncrement}
              decrementDisabled={disabled}
              incrementDisabled={!disabled}
            />,
          );
          for (const [label, isDisabled] of [["decrease", disabled], ["increase", !disabled]] as const) {
            const control = view.getByRole("button", { name: label });
            expect(control.props.accessibilityState).toEqual({ disabled: isDisabled });
            expect(controlStyle(control, false)).toEqual(expectedStyle(input, isDisabled, false));
            expect(controlStyle(control, true)).toEqual(expectedStyle(input, isDisabled, true));
            fireEvent.press(control);
          }
          expect(onDecrement).toHaveBeenCalledTimes(disabled ? 0 : 1);
          expect(onIncrement).toHaveBeenCalledTimes(disabled ? 1 : 0);
        }
        view.unmount();
      }
    });
  });
});
