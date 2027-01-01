import React, { memo, useLayoutEffect } from "react";
import { Appearance, Dimensions, I18nManager, Platform, Text } from "react-native";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react-native";
import { MushafPage, type PageLineLayout } from "@/components/mushaf/MushafPage";
import { SurahHeader } from "@/components/mushaf/SurahHeader";
import { isSyncableUserSetting, userSettingToSyncData } from "@/lib/database/user-settings";
import {
  DAILY_REVIEW_LIMIT_STEP,
  DEFAULT_DAILY_REVIEW_LIMIT,
  DEFAULT_FONT_SIZE_INDEX,
  DEFAULT_HIFZ_AUTO_DELAY_MS,
  DEVICE_SETTING_KEYS,
  FOCUS_SCROLL_SPEED_DEFAULT,
  FOCUS_SCROLL_SPEED_MAX,
  FOCUS_SCROLL_SPEED_MIN,
  FONT_SIZE_LINE_HEIGHTS,
  FONT_SIZE_LINE_HEIGHTS_MOBILE,
  FONT_SIZE_STEPS,
  FONT_SIZE_STEPS_MOBILE,
  HIFZ_AUTO_DELAY_STEP_MS,
  MAX_DAILY_REVIEW_LIMIT,
  MAX_HIFZ_AUTO_DELAY_MS,
  MIN_DAILY_REVIEW_LIMIT,
  MIN_HIFZ_AUTO_DELAY_MS,
  SettingsProvider,
  THEME_COLORS,
  getThemeChoiceVisual,
  useSettings,
  withThemeOpacity,
} from "@/lib/settings/context";
import { subscribeSettingSaveFailed } from "@/lib/settings/save-feedback";
import { resetUiBootstrapForTests } from "@/lib/settings/ui-bootstrap";
import { DEFAULT_TRANSLATION_LANGUAGE } from "@/lib/translations/languages";
import { deferred, flushMicrotasks } from "../jest/async";

type Settings = ReturnType<typeof useSettings>;
type SettingRow = { key: string; value: string };
type RunResult = { changes: number; lastInsertRowId: number };
type SettingsFixture = {
  settings: Map<string, string>;
  getAllAsync: jest.Mock<Promise<SettingRow[]>, [string, readonly unknown[] | undefined]>;
  runAsync: jest.Mock<Promise<RunResult>, [string, readonly unknown[] | undefined]>;
  withTransactionAsync: (task: (transaction: unknown) => Promise<void>) => Promise<void>;
};

type Counter = "font" | "theme" | "actions" | "header" | "page" | "control";
const mockCounts: Record<Counter, number> = { font: 0, theme: 0, actions: 0, header: 0, page: 0, control: 0 };
const changedCounts = { font: 1, theme: 1, actions: 1, header: 2, page: 1, control: 0 };
const noCounts = { font: 0, theme: 0, actions: 0, header: 0, page: 0, control: 0 };
const mockMeasurementContext = React.createContext<Counter | null>(null);

const mockClassicInstalled = jest.fn(() => true);
const mockDownloadClassic = jest.fn<Promise<void>, [(pages: number) => void]>();
const mockSetColorScheme = jest.fn<void, [string]>();
const mockImportTranslation = jest.fn<Promise<void>, [unknown, string, unknown?]>(() => Promise.resolve());
const mockEnqueueSync = jest.fn<Promise<void>, [unknown, ...unknown[]]>(() => Promise.resolve());
const mockLoadFont = jest.fn<Promise<void>, unknown[]>(async () => {
  throw new Error("Font loading forbidden in this cached-font fixture");
});
const mockUseDatabase = jest.fn<SettingsFixture, []>();
let mockIsReady = true;
const mockSelection = {
  getHighlightColor: () => undefined,
  getWordHighlightColor: () => undefined,
  selectAyah: jest.fn(),
};

// Preserves the real context value; counts committed useSettings call effects only inside measure().
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  const runtime = jest.requireActual<typeof import("react")>("react");
  function useMeasuredSettings() {
    const settings = actual.useSettings();
    const id = runtime.useContext(mockMeasurementContext);
    runtime.useLayoutEffect(() => {
      if (id) mockCounts[id]++;
    });
    return settings;
  }
  return { ...actual, useSettings: useMeasuredSettings };
});
jest.mock("@/lib/fonts/classic-download", () => ({
  classicInstalled: () => mockClassicInstalled(),
  downloadClassic: (progress: (pages: number) => void) => mockDownloadClassic(progress),
}));
jest.mock("nativewind", () => ({
  useColorScheme: () => ({ setColorScheme: mockSetColorScheme }),
  vars: (variables: Record<string, string>) => variables,
}));
jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockUseDatabase(),
  useDatabaseStatus: () => ({ db: mockUseDatabase(), isReady: mockIsReady, progress: null, error: null }),
}));
jest.mock("@/lib/translations/import", () => ({
  TranslationImportCancelled: class TranslationImportCancelled extends Error {},
  importTranslation: (...args: Parameters<typeof mockImportTranslation>) => mockImportTranslation(...args),
}));
jest.mock("@/lib/database/sync-queue", () => ({
  enqueueSync: (...args: Parameters<typeof mockEnqueueSync>) => mockEnqueueSync(...args),
}));
jest.mock("@/lib/selection/context", () => ({ useSelection: () => mockSelection }));
jest.mock("@/components/mushaf/SurahInfoModal", () => ({ SurahInfoModal: () => null }));
jest.mock("@/components/mushaf/WordToken", () => ({ WordToken: () => null }));
jest.mock("@/lib/fonts/loader", () => ({
  isSurahNameFontLoaded: () => true,
  loadSurahNameFont: (...args: unknown[]) => mockLoadFont(...args),
  surahNameGlyph: () => undefined,
  surahNameBismillahGlyphs: () => "Fixture-Bismillah",
  surahNameFontName: () => "Fixture-Surah-Font",
  isQuranPageFontLoaded: () => true,
  loadQuranPageFont: (...args: unknown[]) => mockLoadFont(...args),
  quranPageFontName: () => "Fixture-Page-Font",
  quranPageFontPaletteStyle: () => ({}),
  quranPageMarkerFontPaletteStyle: () => ({}),
}));

function createFixture(entries: Record<string, string> = {}, strict = false): SettingsFixture {
  const settings = new Map<string, string>([
    ["translation_language", DEFAULT_TRANSLATION_LANGUAGE],
    ["translation_active_lang", DEFAULT_TRANSLATION_LANGUAGE],
    ...Object.entries(entries),
  ]);
  const getAllAsync = jest.fn<Promise<SettingRow[]>, [string, readonly unknown[] | undefined]>(async (query, boundKeys = []) => {
    if (strict && !query.includes("FROM user_settings")) throw new Error("Unexpected settings read");
    return boundKeys.flatMap((key) => {
      if (typeof key !== "string") {
        if (strict) throw new Error("Unexpected settings key");
        return [];
      }
      const value = settings.get(key);
      return value === undefined ? [] : [{ key, value }];
    });
  });
  const runAsync = jest.fn<Promise<RunResult>, [string, readonly unknown[] | undefined]>(async (query, params = []) => {
    if (query.startsWith("INSERT OR REPLACE INTO user_settings")) {
      const [key, value] = params;
      if (typeof key !== "string" || typeof value !== "string") throw new Error("Unexpected user setting write parameters");
      settings.set(key, value);
    } else if (strict) {
      throw new Error("Unexpected settings write");
    }
    return { changes: 1, lastInsertRowId: 0 };
  });
  const fixture: SettingsFixture = {
    settings,
    getAllAsync,
    runAsync,
    withTransactionAsync: async (task) => task(fixture),
  };
  return fixture;
}

const SettingsWrapper = ({ children }: { children: React.ReactNode }) => <SettingsProvider>{children}</SettingsProvider>;
async function renderLoadedSettings(fixture: SettingsFixture) {
  mockUseDatabase.mockReturnValue(fixture);
  const rendered = renderHook(() => useSettings(), { wrapper: SettingsWrapper });
  await waitFor(() => expect(rendered.result.current.isLoaded).toBe(true));
  return rendered;
}

afterEach(() => {
  cleanup();
  resetUiBootstrapForTests();
  jest.restoreAllMocks();
});

describe("settings contracts", () => {
  it("releases the native override when returning to System from an explicit theme", async () => {
    const appearance = jest.spyOn(Appearance, "setColorScheme").mockImplementation(() => {});
    const { result } = await renderLoadedSettings(createFixture({ theme: "dark" }));
    await waitFor(() => expect(mockSetColorScheme).toHaveBeenCalledWith("dark"));
    appearance.mockClear();
    await act(async () => {
      await result.current.setTheme("system");
    });
    await waitFor(() => expect(appearance).toHaveBeenCalledWith("unspecified"));
  });

  it("validates font scales, daily/timing bounds, theme palettes/visuals, rgba clamping, and sync classification", () => {
    expect(FONT_SIZE_STEPS).toHaveLength(10);
    expect(FONT_SIZE_LINE_HEIGHTS).toHaveLength(FONT_SIZE_STEPS.length);
    expect(FONT_SIZE_STEPS_MOBILE).toHaveLength(FONT_SIZE_STEPS.length);
    expect(FONT_SIZE_LINE_HEIGHTS_MOBILE).toHaveLength(FONT_SIZE_STEPS.length);
    expect(DEFAULT_FONT_SIZE_INDEX).toBeGreaterThanOrEqual(0);
    expect(DEFAULT_FONT_SIZE_INDEX).toBeLessThan(FONT_SIZE_STEPS.length);
    for (const values of [FONT_SIZE_STEPS, FONT_SIZE_LINE_HEIGHTS, FONT_SIZE_STEPS_MOBILE, FONT_SIZE_LINE_HEIGHTS_MOBILE]) {
      for (let i = 1; i < values.length; i += 1) expect(values[i]).toBeGreaterThan(values[i - 1]);
    }

    expect(MIN_DAILY_REVIEW_LIMIT).toBe(10);
    expect(MAX_DAILY_REVIEW_LIMIT).toBe(30);
    expect(DEFAULT_DAILY_REVIEW_LIMIT).toBe(20);
    expect(DEFAULT_DAILY_REVIEW_LIMIT).toBeGreaterThanOrEqual(MIN_DAILY_REVIEW_LIMIT);
    expect(DEFAULT_DAILY_REVIEW_LIMIT).toBeLessThanOrEqual(MAX_DAILY_REVIEW_LIMIT);
    expect((MAX_DAILY_REVIEW_LIMIT - MIN_DAILY_REVIEW_LIMIT) % DAILY_REVIEW_LIMIT_STEP).toBe(0);

    expect(FOCUS_SCROLL_SPEED_DEFAULT).toBeGreaterThanOrEqual(FOCUS_SCROLL_SPEED_MIN);
    expect(FOCUS_SCROLL_SPEED_DEFAULT).toBeLessThanOrEqual(FOCUS_SCROLL_SPEED_MAX);
    expect(DEFAULT_HIFZ_AUTO_DELAY_MS).toBeGreaterThanOrEqual(MIN_HIFZ_AUTO_DELAY_MS);
    expect(DEFAULT_HIFZ_AUTO_DELAY_MS).toBeLessThanOrEqual(MAX_HIFZ_AUTO_DELAY_MS);
    expect((MAX_HIFZ_AUTO_DELAY_MS - MIN_HIFZ_AUTO_DELAY_MS) % HIFZ_AUTO_DELAY_STEP_MS).toBe(0);

    expect(Object.keys(THEME_COLORS).sort()).toEqual(["amoled", "beige", "dark", "white"]);
    for (const palette of Object.values(THEME_COLORS)) {
      expect(Object.keys(palette).sort()).toEqual(["surface", "surfaceBright", "surfaceDim", "surfaceHigh", "surfaceLow", "surfaceMid"]);
      for (const color of Object.values(palette)) expect(color).toMatch(/^#[0-9A-F]{6}$/i);
    }

    expect(getThemeChoiceVisual("dark", "white", false)).toMatchObject({ backgroundColor: THEME_COLORS.dark.surface, textColor: "#F5F5F5" });
    expect(getThemeChoiceVisual("amoled", "white", false)).toMatchObject({ backgroundColor: THEME_COLORS.amoled.surface, textColor: "#FFFFFF" });
    expect(getThemeChoiceVisual("system", "dark", true)).toMatchObject({ backgroundColor: THEME_COLORS.dark.surface, textColor: "#F5F5F5" });
    expect(getThemeChoiceVisual("system", "white", true)).toMatchObject({ backgroundColor: THEME_COLORS.white.surface, textColor: "#27272A" });

    expect(withThemeOpacity("#fff", 0.25)).toBe("rgba(255,255,255,0.25)");
    expect(withThemeOpacity("#000000", -1)).toBe("rgba(0,0,0,0)");
    expect(withThemeOpacity("#0A141E", 2)).toBe("rgba(10,20,30,1)");
    expect(withThemeOpacity(THEME_COLORS.white.surface, 0.95)).toBe("rgba(255,255,255,0.95)");
    expect(withThemeOpacity("transparent", 0.5)).toBe("transparent");

    for (const key of [
      "daily_review_limit", "last_mushaf_position", "deck_default", "review_settings_default",
      "smart_deck_filter_retention", "card_answer_2:255", "onboarding_completed", "hifz_plan",
      "hifz_minimum_wird", "habit_streak_goal", "fsrs_weights_hifz-pages",
    ]) expect(isSyncableUserSetting(key)).toBe(true);

    for (const key of [
      "theme", "ui_language", "quran_font_style", "translation_language",
      "hifz_auto_delay_ms", "hifz_auto_advance_page", "device_habit_grace_note_seen",
      "notif_prayer_location", ...Object.values(DEVICE_SETTING_KEYS), "device_sync_restore_pause_user-1",
    ]) expect(isSyncableUserSetting(key)).toBe(false);

    expect(userSettingToSyncData({
      key: "daily_review_limit", value: "30",
      updated_at: "2026-05-28T00:00:00.000Z", deleted_at: "2026-05-28T01:00:00.000Z",
    })).toEqual({
      key: "daily_review_limit", value: "30",
      updated_at: "2026-05-28T00:00:00.000Z", deleted_at: "2026-05-28T01:00:00.000Z",
    });

    const normalized = userSettingToSyncData({ key: "deck_default", value: "{}", updated_at: null });
    expect(normalized).toMatchObject({ key: "deck_default", value: "{}", deleted_at: null });
    expect(typeof normalized.updated_at).toBe("string");
    expect(Number.isNaN(Date.parse(normalized.updated_at as string))).toBe(false);
  });
});

describe("settings hydration, readiness, device-only prefs, and rollback", () => {
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const windowGetItem = jest.fn<string | null, [string]>();

  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.clearAllMocks();
    mockIsReady = true;
    mockClassicInstalled.mockReturnValue(true);
    mockImportTranslation.mockReset().mockResolvedValue();
    jest.replaceProperty(Platform, "OS", "android");
  });
  afterEach(() => {
    if (originalWindowDescriptor) Object.defineProperty(globalThis, "window", originalWindowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
  });

  it("reads offline in V4 after upgrading a Classic preference, and retries a failed font download", async () => {
    mockClassicInstalled.mockReturnValue(false);
    const fixture = createFixture({ quran_font_style: "qcf2", theme: "amoled" });
    const { result } = await renderLoadedSettings(fixture);
    expect(result.current.quranRenderFontStyle).toBe("v4-dark");
    expect(mockDownloadClassic).not.toHaveBeenCalled();

    mockDownloadClassic.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await result.current.setQuranFontStyle("qcf2"); });
    expect(result.current.classicDownloadState).toBe("failed");
    expect(result.current.quranRenderFontStyle).toBe("v4-dark");

    const dl = deferred<void>();
    mockDownloadClassic.mockImplementationOnce((progress) => {
      progress(42);
      return dl.promise;
    });
    act(() => { void result.current.setQuranFontStyle("qcf2"); });
    expect(result.current.classicDownloadState).toBe(42);
    act(() => { void result.current.setQuranFontStyle("v4-tajweed"); });
    mockClassicInstalled.mockReturnValue(true);
    await act(async () => { dl.resolve(); });
    expect(result.current.classicDownloadState).toBe("ready");
    expect(result.current.quranRenderFontStyle).toBe("v4-tajweed-dark");
    await act(async () => { await result.current.setQuranFontStyle("qcf2"); });
    expect(result.current.quranRenderFontStyle).toBe("qcf2");
    expect(mockDownloadClassic).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["web", undefined, true], ["android", undefined, true],
    ["web", "true", true], ["android", "true", true],
    ["web", "false", false], ["android", "false", false],
    ["web", "", true], ["web", "TRUE", true], ["web", "0", true], ["web", "yes", true],
  ] as const)("hydrates show_ayah_markers on %s saved=%j -> %s", async (platform, savedValue, expected) => {
    jest.replaceProperty(Platform, "OS", platform);
    if (platform === "web") {
      windowGetItem.mockReturnValue(null);
      Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: windowGetItem } } });
    }
    const fixture = createFixture(savedValue !== undefined ? { show_ayah_markers: savedValue } : {});
    const { result } = await renderLoadedSettings(fixture);
    expect(result.current.showAyahMarkers).toBe(expected);
    if (savedValue === undefined) expect(fixture.getAllAsync.mock.calls[0]?.[1]).toContain("show_ayah_markers");
    expect(mockImportTranslation).not.toHaveBeenCalled();
  });

  it("writes literal false for showAyahMarkers without syncing and hydrates it on remount", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    windowGetItem.mockReturnValue(null);
    Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: windowGetItem } } });
    const fixture = createFixture();
    const first = await renderLoadedSettings(fixture);
    await act(async () => {
      first.result.current.setShowAyahMarkers(false);
      await flushMicrotasks();
    });
    expect(first.result.current.showAyahMarkers).toBe(false);
    expect(fixture.runAsync).toHaveBeenCalledWith(
      expect.stringContaining("INSERT OR REPLACE INTO user_settings"),
      expect.arrayContaining(["show_ayah_markers", "false"]),
    );
    expect(mockEnqueueSync).not.toHaveBeenCalled();
    first.unmount();
    expect((await renderLoadedSettings(fixture)).result.current.showAyahMarkers).toBe(false);
  });

  it("waits for DB readiness, preserves language across restarts, and drops stale mid-load reads", async () => {
    const waiting = createFixture();
    mockIsReady = false;
    mockUseDatabase.mockReturnValue(waiting);
    const unready = renderHook(() => useSettings(), { wrapper: SettingsWrapper });
    expect(unready.result.current.isLoaded).toBe(false);
    expect(unready.result.current.uiLanguage).toBe("en");
    expect(waiting.getAllAsync).not.toHaveBeenCalled();
    unready.unmount();

    mockIsReady = true;
    const first = createFixture({ ui_language: "ar" });
    const rendered = await renderLoadedSettings(first);
    expect(rendered.result.current.uiLanguage).toBe("ar");
    expect(rendered.result.current.isRTL).toBe(true);
    mockIsReady = false;
    rendered.rerender({});
    expect(rendered.result.current.isLoaded).toBe(false);
    expect(rendered.result.current.uiLanguage).toBe("ar");
    const second = createFixture({ ui_language: "en" });
    mockUseDatabase.mockReturnValue(second);
    mockIsReady = true;
    rendered.rerender({});
    await waitFor(() => expect(rendered.result.current.isLoaded).toBe(true));
    expect(rendered.result.current.uiLanguage).toBe("en");
    expect(first.getAllAsync).toHaveBeenCalledTimes(1);
    rendered.unmount();

    // Stale read from replaced DB connection is ignored.
    const gate = deferred<SettingRow[]>();
    const stale = createFixture({ ui_language: "ar" });
    const staleRead = stale.getAllAsync.getMockImplementation()!;
    stale.getAllAsync.mockImplementationOnce((q, k) => gate.promise.then(() => staleRead(q, k)));
    mockUseDatabase.mockReturnValue(stale);
    const raced = renderHook(() => useSettings(), { wrapper: SettingsWrapper });
    const current = createFixture({ ui_language: "en" });
    mockUseDatabase.mockReturnValue(current);
    raced.rerender({});
    await waitFor(() => expect(raced.result.current.isLoaded).toBe(true));
    await act(async () => {
      gate.resolve([]);
      await flushMicrotasks(2);
    });
    expect(raced.result.current.uiLanguage).toBe("en");
    expect(raced.result.current.isLoaded).toBe(true);
  });

  it("hydrates device-only defaults, valid values, malformed values, and account promo dismissal windows (C05)", async () => {
    const defaults = await renderLoadedSettings(createFixture());
    expect(defaults.result.current).toMatchObject({
      bookmarksOrder: "recent", audioFollow: true, audioRepeatRange: 1,
      audioRepeatEach: 1, audioDelaySeconds: 1, hapticsEnabled: true, accountPromoDismissed: false,
    });
    defaults.unmount();

    const valid = await renderLoadedSettings(
      createFixture({
        device_bookmarks_order: "quran",
        device_audio_follow: "false",
        device_audio_repeat_range: "99",
        device_audio_repeat_each: "3",
        device_audio_delay_seconds: "0",
        device_haptics_enabled: "false",
        device_account_promo_dismissed_at: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    expect(valid.result.current).toMatchObject({
      bookmarksOrder: "quran", audioFollow: false, audioRepeatRange: 99,
      audioRepeatEach: 3, audioDelaySeconds: 0, hapticsEnabled: false, accountPromoDismissed: true,
    });
    valid.unmount();

    for (const value of [
      new Date(Date.now() + 86_400_000).toISOString(),
      new Date(Date.now() - 15 * 86_400_000).toISOString(),
      "not-a-date",
    ]) {
      const view = await renderLoadedSettings(createFixture({ device_account_promo_dismissed_at: value }));
      expect(view.result.current.accountPromoDismissed).toBe(false);
      view.unmount();
    }
  });

  it.each([
    ["device_bookmarks_order", "Quran"],
    ["device_audio_follow", "1"],
    ["device_audio_repeat_range", "100"],
    ["device_audio_repeat_each", "-1"],
    ["device_audio_delay_seconds", "1.5"],
    ["device_audio_delay_seconds", "31"],
    ["device_haptics_enabled", "TRUE"],
  ])("falls back to default for malformed %s=%j", async (key, value) => {
    const { result } = await renderLoadedSettings(createFixture({ [key]: value }));
    expect(result.current).toMatchObject({
      bookmarksOrder: "recent", audioFollow: true, audioRepeatRange: 1,
      audioRepeatEach: 1, audioDelaySeconds: 1, hapticsEnabled: true,
    });
  });

  it("handles write rollbacks, save-failure feedback, overlapping writes, and translation import races (C03 / W14)", async () => {
    // Reverts failed write only when no newer choice was made.
    const f1 = createFixture();
    const r1 = await renderLoadedSettings(f1);
    const firstWrite = deferred<RunResult>();
    f1.runAsync.mockImplementationOnce(() => firstWrite.promise);
    act(() => r1.result.current.setTheme("dark"));
    act(() => r1.result.current.setTheme("amoled"));
    await act(async () => {
      firstWrite.reject(new Error("disk full"));
      await flushMicrotasks();
    });
    expect(r1.result.current.theme).toBe("amoled");
    f1.runAsync.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => {
      r1.result.current.setTheme("beige");
      await flushMicrotasks(2);
    });
    expect(r1.result.current.theme).toBe("amoled");
    r1.unmount();

    // Announces only the failed key and preserves setter identity.
    const failures: string[] = [];
    const unsubscribe = subscribeSettingSaveFailed((key: string) => failures.push(key));
    const f2 = createFixture();
    const r2 = await renderLoadedSettings(f2);
    const setter = r2.result.current.setPageScroll;
    f2.runAsync.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => {
      r2.result.current.setPageScroll("horizontal");
      await flushMicrotasks(2);
    });
    expect(r2.result.current.pageScroll).toBe("vertical");
    expect(failures).toEqual(["page_scroll"]);
    expect(r2.result.current.setPageScroll).toBe(setter);
    unsubscribe();
    r2.unmount();

    // Failed translation import keeps previous language; built-in English supersedes in-flight import.
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const f3 = createFixture();
    const r3 = await renderLoadedSettings(f3);
    const previous = r3.result.current.translationLanguage;
    mockImportTranslation.mockRejectedValueOnce(new Error("synthetic import failure"));
    await act(async () => { await expect(r3.result.current.setTranslationLanguage("fr")).rejects.toThrow("synthetic import failure"); });
    expect(r3.result.current.translationLanguage).toBe(previous);
    expect(f3.settings.get("translation_language")).toBe(previous);
    expect(r3.result.current.isTranslationLoading).toBe(false);

    const imp = deferred<void>();
    mockImportTranslation.mockImplementationOnce(async (_, language) => {
      await imp.promise;
      f3.settings.set("translation_active_lang", language);
    });
    let importing: Promise<void> | undefined;
    act(() => { importing = r3.result.current.setTranslationLanguage("fr"); });
    expect(r3.result.current.isTranslationLoading).toBe(true);
    await act(async () => { await r3.result.current.setTranslationLanguage("en"); });
    expect(r3.result.current.translationLanguage).toBe("en");
    expect(r3.result.current.isTranslationLoading).toBe(false);
    await act(async () => {
      imp.resolve();
      await importing;
    });
    expect(r3.result.current.translationLanguage).toBe("en");
    expect(f3.settings.get("translation_language")).toBe("en");
    expect(f3.settings.get("translation_active_lang")).toBe("fr");
    r3.unmount();

    // Overlapping writes restore saved value when all fail, or last succeeded value when newest fails.
    const deferWrites = (fixture: SettingsFixture) => {
      const pending: ReturnType<typeof deferred<RunResult>>[] = [];
      fixture.runAsync.mockImplementation(() => {
        const d = deferred<RunResult>();
        pending.push(d);
        return d.promise;
      });
      return pending;
    };

    const f4 = createFixture();
    const r4 = await renderLoadedSettings(f4);
    const p4 = deferWrites(f4);
    act(() => r4.result.current.setAudioRepeatRange(2));
    act(() => r4.result.current.setAudioRepeatRange(3));
    await act(async () => {
      p4[0].reject(new Error("disk"));
      p4[1].reject(new Error("disk"));
      await flushMicrotasks();
    });
    expect(r4.result.current.audioRepeatRange).toBe(1);
    r4.unmount();

    const f5 = createFixture();
    const r5 = await renderLoadedSettings(f5);
    const p5 = deferWrites(f5);
    act(() => r5.result.current.setAudioRepeatRange(2));
    act(() => r5.result.current.setAudioRepeatRange(3));
    await act(async () => {
      p5[0].resolve({ changes: 1, lastInsertRowId: 0 });
      await flushMicrotasks();
      p5[1].reject(new Error("disk"));
      await flushMicrotasks();
    });
    expect(r5.result.current.audioRepeatRange).toBe(2);
    r5.unmount();

    // Starting from "en", re-selecting "en" while importing "fr" cancels the in-flight "fr" import.
    const f6 = createFixture({ translation_language: "en", translation_active_lang: "en" });
    const imp6 = deferred<void>();
    let shouldContinueFn: (() => boolean) | undefined;
    mockImportTranslation.mockImplementationOnce(async (_db, _code, opts) => {
      shouldContinueFn = (opts as { shouldContinue?: () => boolean } | undefined)?.shouldContinue;
      await imp6.promise;
    });
    const r6 = await renderLoadedSettings(f6);
    let importing6!: Promise<void>;
    act(() => {
      importing6 = r6.result.current.setTranslationLanguage("fr");
    });
    expect(r6.result.current.isTranslationLoading).toBe(true);
    expect(shouldContinueFn?.()).toBe(true);
    await act(async () => {
      await r6.result.current.setTranslationLanguage("en");
    });
    expect(r6.result.current.isTranslationLoading).toBe(false);
    expect(shouldContinueFn?.()).toBe(false);
    await act(async () => {
      imp6.resolve();
      await importing6;
    });
    expect(r6.result.current.translationLanguage).toBe("en");
    r6.unmount();

    // Daily review limit (previously writeField) rolls back cleanly on write failure.
    const f7 = createFixture({ daily_review_limit: "20" });
    const r7 = await renderLoadedSettings(f7);
    const p7 = deferWrites(f7);
    act(() => r7.result.current.setDailyReviewLimit(30));
    expect(r7.result.current.dailyReviewLimit).toBe(30);
    await act(async () => {
      p7[0].reject(new Error("disk"));
      await flushMicrotasks();
    });
    expect(r7.result.current.dailyReviewLimit).toBe(20);
    r7.unmount();
  });
});

describe("post-hydration committed settings-hook render subscriptions", () => {
  const originalWindow = Dimensions.get("window");
  const originalScreen = Dimensions.get("screen");
  let latest: Settings | undefined;
  let frames: FrameRequestCallback[];
  let dbFixture: SettingsFixture;

  const FontProbe = memo(function FontProbe() { return <Text testID="font-index">{useSettings().fontSizeIndex}</Text>; });
  const ThemeProbe = memo(function ThemeProbe() { return <Text testID="theme">{useSettings().theme}</Text>; });
  const ActionsProbe = memo(function ActionsProbe() { return <Text>{typeof useSettings().setFontSizeIndex}</Text>; });
  const Control = memo(function Control({ label }: { label: string }) {
    useLayoutEffect(() => { mockCounts.control++; });
    return <Text>{label}</Text>;
  });
  function CaptureSettings() {
    const value = useSettings();
    useLayoutEffect(() => { latest = value; });
    return null;
  }
  const current = () => {
    if (!latest) throw new Error("Settings were not captured");
    return latest;
  };
  const measure = (id: Counter, children: React.ReactNode) => (
    <mockMeasurementContext.Provider value={id}>{children}</mockMeasurementContext.Provider>
  );
  const resetCounts = () => Object.assign(mockCounts, noCounts);
  const pageSurahs: React.ComponentProps<typeof MushafPage>["surahMap"] = new Map();
  const layout: PageLineLayout[] = [
    { line_number: 1, line_type: "basmallah", is_centered: 1, first_word_id: null, last_word_id: null, surah_number: 2 },
  ];
  const subject = (controlLabel = "Unsubscribed control") => (
    <SettingsProvider>
      <CaptureSettings />
      {measure("font", <FontProbe />)}
      {measure("theme", <ThemeProbe />)}
      {measure("actions", <ActionsProbe />)}
      {measure("header", <SurahHeader surahNumber={2} nameArabic="اسم تجريبي" nameEnglish="Fixture name" ayahCount={3} revelationType="Makkiyah" hideBismillah compact />)}
      {measure("page", <MushafPage pageNumber={1} ayahs={[]} surahMap={pageSurahs} fontSize={22} lineHeight={40} width={390} lineLayout={layout} usePageWords={false} />)}
      {measure("control", <Control label={controlLabel} />)}
    </SettingsProvider>
  );
  async function settle() {
    await act(async () => {
      for (let step = 0; frames.length && step < 10; step++) {
        frames.splice(0).forEach((cb) => cb(0));
        await Promise.resolve();
      }
    });
    expect(frames).toHaveLength(0);
  }
  async function open() {
    const view = render(subject());
    await waitFor(() => expect(current().isLoaded).toBe(true));
    await settle();
    const stable = { ...mockCounts };
    await settle();
    expect(mockCounts).toEqual(stable);
    for (const count of Object.values(mockCounts)) expect(count).toBeGreaterThan(0);
    resetCounts();
    dbFixture.runAsync.mockClear();
    mockEnqueueSync.mockClear();
    return view;
  }

  type Action = { name: string; key: string; apply: (s: Settings) => void; value: (s: Settings) => unknown; expected: string | number };
  const actions = (language: "en" | "ar"): Action[] => [
    { name: "font size", key: "font_size_index", apply: (s) => s.setFontSizeIndex(3), value: (s) => s.fontSizeIndex, expected: 3 },
    { name: "theme", key: "theme", apply: (s) => s.setTheme("dark"), value: (s) => s.theme, expected: "dark" },
    { name: "UI language", key: "ui_language", apply: (s) => s.setUiLanguage(language === "en" ? "ar" : "en"), value: (s) => s.uiLanguage, expected: language === "en" ? "ar" : "en" },
    { name: "daily review limit", key: "daily_review_limit", apply: (s) => s.setDailyReviewLimit(30), value: (s) => s.dailyReviewLimit, expected: 30 },
    { name: "focus speed", key: "focus_scroll_speed", apply: (s) => s.setFocusScrollSpeed(1.25), value: (s) => s.focusScrollSpeed, expected: 1.25 },
  ];

  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.clearAllMocks();
    mockIsReady = true;
    mockClassicInstalled.mockReturnValue(true);
    mockImportTranslation.mockImplementation(async () => { throw new Error("Translation imports forbidden in this fixture"); });
    latest = undefined;
    frames = [];
    jest.replaceProperty(Platform, "OS", "android");
    const screenDims = { width: 390, height: 844, scale: 1, fontScale: 1 };
    Dimensions.set({ window: screenDims, screen: screenDims });
    jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    if (typeof globalThis.fetch === "function") {
      jest.spyOn(globalThis, "fetch").mockImplementation(() => { throw new Error("Remote calls forbidden in render fixture"); });
    }
  });
  afterEach(() => {
    cleanup();
    expect(mockLoadFont).not.toHaveBeenCalled();
    expect(mockImportTranslation).not.toHaveBeenCalled();
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  });

  describe.each(["en", "ar"] satisfies ("en" | "ar")[])("from %s", (language) => {
    beforeEach(() => {
      dbFixture = createFixture(
        {
          ui_language: language,
          theme: "white",
          font_size_index: "2",
          translation_language: "en",
          translation_active_lang: "en",
          daily_review_limit: "20",
          focus_scroll_speed: "1",
        },
        true,
      );
      mockUseDatabase.mockReturnValue(dbFixture);
      jest.replaceProperty(I18nManager, "isRTL", language === "ar");
    });

    it.each(actions(language))("measures changed $name hook effects and a repeated same-value update", async (action) => {
      const view = await open();
      const initialSetter = current().setFontSizeIndex;
      expect(current().uiLanguage).toBe(language);
      await act(async () => action.apply(current()));
      await settle();
      expect(action.value(current())).toBe(action.expected);
      expect(current().setFontSizeIndex).toBe(initialSetter);
      expect(mockCounts).toEqual(changedCounts);
      expect(dbFixture.settings.get(action.key)).toBe(String(action.expected));
      expect(dbFixture.runAsync).toHaveBeenCalledTimes(1);
      expect(mockEnqueueSync).toHaveBeenCalledTimes(action.key === "daily_review_limit" ? 1 : 0);
      expect(view.getByText(current().uiLanguage === "ar" ? "اسم تجريبي" : "Fixture name")).toBeTruthy();
      expect(view.getByText("Fixture-Bismillah")).toBeTruthy();

      resetCounts();
      await act(async () => action.apply(current()));
      await settle();
      expect(mockCounts).toEqual(noCounts);
      expect(action.value(current())).toBe(action.expected);
      expect(dbFixture.runAsync).toHaveBeenCalledTimes(2);
      expect(mockEnqueueSync).toHaveBeenCalledTimes(action.key === "daily_review_limit" ? 2 : 0);
    });

    it("calibrates changed control props and blocks invalid font-size updates", async () => {
      const view = await open();
      const previous = current();
      view.rerender(subject("Changed control"));
      await settle();
      expect(mockCounts).toEqual({ ...changedCounts, control: 1 });
      expect(current()).not.toBe(previous);
      expect(current().setFontSizeIndex).toBe(previous.setFontSizeIndex);
      expect(current().fontSizeIndex).toBe(previous.fontSizeIndex);
      expect(current().theme).toBe(previous.theme);
      expect(current().uiLanguage).toBe(previous.uiLanguage);
      expect(dbFixture.runAsync).not.toHaveBeenCalled();
      expect(mockEnqueueSync).not.toHaveBeenCalled();
      expect(view.getByText("Changed control")).toBeTruthy();

      resetCounts();
      await act(async () => {
        current().setFontSizeIndex(-1);
        current().setFontSizeIndex(10);
      });
      await settle();
      expect(current().fontSizeIndex).toBe(2);
      expect(mockCounts).toEqual(noCounts);
      expect(dbFixture.runAsync).not.toHaveBeenCalled();
      expect(mockEnqueueSync).not.toHaveBeenCalled();
    });
  });
});
