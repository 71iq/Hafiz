import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
  useLayoutEffect,
} from "react";
import { Appearance, Platform, useWindowDimensions, View } from "react-native";
import { useColorScheme as useNativeWindColorScheme, vars } from "nativewind";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { useDatabaseStatus } from "@/lib/database/provider";
import { writeUserSetting } from "@/lib/database/user-settings";
import { DEFAULT_LANGUAGE, DEFAULT_TRANSLATION_LANGUAGE } from "@/lib/translations/languages";
import { importTranslation, TranslationImportCancelled } from "@/lib/translations/import";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { DEFAULT_RECITATION_ID, normalizeRecitationId } from "@/lib/quran-foundation/recitations";
import { DirectionProvider } from "@/lib/ui/direction";
import { classicInstalled, downloadClassic } from "@/lib/fonts/classic-download";
import type { ClassicDownloadState } from "./quran-font-choice";
import { resolvePageFontStyle, type QuranFontStyle, type QuranPageFontStyle } from "@/lib/fonts/page-style";
import type { QuranMarkerStyle as QuranMarkerStylePreference } from "@/lib/fonts/loader";
import { DEFAULT_TAFSIR_SOURCE, isAvailableTafsirSourceId, type TafsirSourceId } from "@/lib/tafsir/sources";
import { getStartupLanguage } from "@/lib/i18n/startup-language";
import { setHapticsEnabled } from "@/lib/haptics";
import { getResolvedUiBootstrap, writeUiBootstrap } from "@/lib/settings/ui-bootstrap";
import { emitSettingSaveFailed } from "@/lib/settings/save-feedback";
import { useSystemColorScheme } from "./use-system-color-scheme";
import {
  THEME_COLORS,
  THEME_PALETTES,
  normalizeThemeMode,
  type ThemeColors,
  type ThemeMode,
  type ThemePalette,
} from "./theme-palettes";

export { THEME_COLORS, type ThemeColors, type ThemeMode, type ThemePalette } from "./theme-palettes";

// Desktop / large-viewport scale. Also the canonical length (10 levels) used
// by UI controls like the font size picker.
export const FONT_SIZE_STEPS = [22, 26, 30, 34, 38, 42, 46, 50, 54, 58] as const;
export const FONT_SIZE_LINE_HEIGHTS = [48, 56, 64, 72, 80, 88, 96, 104, 112, 120] as const;

// Mobile scale — roughly 65–70% of desktop at each step. Ten levels aligned
// 1-to-1 with FONT_SIZE_STEPS so the saved fontSizeIndex is portable.
export const FONT_SIZE_STEPS_MOBILE = [14, 17, 20, 23, 26, 29, 32, 35, 38, 41] as const;
export const FONT_SIZE_LINE_HEIGHTS_MOBILE = [32, 38, 44, 50, 56, 62, 68, 74, 80, 86] as const;

export const DEFAULT_FONT_SIZE_INDEX = 2; // desktop 30px / mobile 20px (verse view)
export const DEFAULT_DAILY_REVIEW_LIMIT = 20;
export const MIN_DAILY_REVIEW_LIMIT = 10;
export const MAX_DAILY_REVIEW_LIMIT = 30;
export const DAILY_REVIEW_LIMIT_STEP = 10;
export const FOCUS_SCROLL_SPEED_MIN = 0.2;
export const FOCUS_SCROLL_SPEED_MAX = 1.5;
export const FOCUS_SCROLL_SPEED_DEFAULT = 1;
export const DEFAULT_HIFZ_AUTO_DELAY_MS = 500;
export const MIN_HIFZ_AUTO_DELAY_MS = 250;
export const MAX_HIFZ_AUTO_DELAY_MS = 5000;
export const HIFZ_AUTO_DELAY_STEP_MS = 250;

// Device-only preferences (C05). These names stay outside every syncable key and prefix.
export const DEVICE_SETTING_KEYS = {
  accountPromoDismissedAt: "device_account_promo_dismissed_at",
  bookmarksOrder: "device_bookmarks_order",
  audioFollow: "device_audio_follow",
  audioRepeatRange: "device_audio_repeat_range",
  audioRepeatEach: "device_audio_repeat_each",
  audioDelaySeconds: "device_audio_delay_seconds",
  hapticsEnabled: "device_haptics_enabled",
  autoDownloadUpdates: "device_auto_download_updates",
} as const;
export const AUDIO_REPEAT_MIN = 1;
export const AUDIO_REPEAT_MAX = 99;
export const AUDIO_DELAY_MIN_SECONDS = 0;
export const AUDIO_DELAY_MAX_SECONDS = 30;
const DEFAULT_AUDIO_REPEAT = 1;
const DEFAULT_AUDIO_DELAY_SECONDS = 1;
export const ACCOUNT_PROMO_DISMISS_MS = 14 * 24 * 60 * 60 * 1000;
export type BookmarksOrder = "recent" | "quran";
export type ViewMode = "verse" | "page";
export type PageScroll = "vertical" | "horizontal";
export type { QuranFontStyle } from "@/lib/fonts/page-style";
const DEFAULT_QURAN_FONT: QuranFontStyle = Platform.OS === "android" ? "v4" : "qcf2";
export type QuranMarkerStyle = QuranMarkerStylePreference;
export type UILanguage = "en" | "ar";
export type TafseerSource = TafsirSourceId;
const UI_LANGUAGE_CACHE_KEY = "hafiz_ui_language";
const THEME_CACHE_KEY = "hafiz_theme";

/** Strict integer decode: rejects signs, fractions, blanks and out-of-range values. */
function decodeBoundedInt(raw: string | null | undefined, min: number, max: number): number | null {
  if (raw == null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

const decodeBoolean = (raw: string | null | undefined): boolean | null =>
  raw === "true" ? true : raw === "false" ? false : null;

const decodeEnum =
  <T extends string>(allowed: readonly T[]) =>
  (raw: string | null | undefined): T | null =>
    raw != null && (allowed as readonly string[]).includes(raw) ? (raw as T) : null;

/**
 * The account promotion stays hidden for 14 days after a dismissal. Invalid or future timestamps do
 * not hide it indefinitely.
 */
export function isAccountPromoDismissed(raw: string | null | undefined, now = Date.now()): boolean {
  if (!raw) return false;
  const dismissedAt = Date.parse(raw);
  if (!Number.isFinite(dismissedAt) || dismissedAt > now) return false;
  return now - dismissedAt < ACCOUNT_PROMO_DISMISS_MS;
}

const THEME_CHOICE_FOREGROUNDS: Record<ThemePalette, string> = {
  beige: "#6E5A47",
  white: "#27272A",
  dark: "#F5F5F5",
  amoled: "#FFFFFF",
};

const THEME_CHOICE_BORDERS: Record<ThemePalette, string> = {
  beige: "#E8E1DA",
  white: "#D1D5DB",
  dark: "#3F3F46",
  amoled: "#27272A",
};

export function getThemeChoiceVisual(theme: ThemeMode, systemTheme: "dark" | "white", isActive: boolean) {
  const palette = theme === "system" ? systemTheme : theme;
  const isDarkPalette = palette === "dark" || palette === "amoled";

  return {
    backgroundColor: THEME_COLORS[palette].surface,
    borderColor: isActive ? (isDarkPalette ? "#2DD4BF" : "#0D9488") : THEME_CHOICE_BORDERS[palette],
    textColor: THEME_CHOICE_FOREGROUNDS[palette],
  };
}

export function withThemeOpacity(color: string, opacity: number): string {
  const hex = color.replace("#", "");
  const normalized =
    hex.length === 3
      ? hex
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : hex;
  if (normalized.length !== 6) return color;

  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);
  const alpha = Math.max(0, Math.min(1, opacity));
  return `rgba(${red},${green},${blue},${alpha})`;
}

type SettingsValues = {
  fontSizeIndex: number;
  theme: ThemeMode;
  viewMode: ViewMode;
  preferredQuranFont: QuranFontStyle;
  quranMarkerStyle: QuranMarkerStyle;
  showAyahMarkers: boolean;
  markSimilarVerses: boolean;
  pageScroll: PageScroll;
  showTranslation: boolean;
  showTafseer: boolean;
  translationLanguage: string;
  tafseerSource: TafseerSource;
  recitationId: number;
  uiLanguage: UILanguage;
  dailyReviewLimit: number;
  focusScrollSpeed: number;
  hifzAutoDelayMs: number;
  hifzAutoAdvancePage: boolean;
  accountPromoDismissedAt: string | null;
  bookmarksOrder: BookmarksOrder;
  audioFollow: boolean;
  audioRepeatRange: number;
  audioRepeatEach: number;
  audioDelaySeconds: number;
  hapticsEnabled: boolean;
  autoDownloadUpdates: boolean;
};

type SettingsContextType = {
  fontSizeIndex: number;
  fontSize: number;
  lineHeight: number;
  setFontSizeIndex: (index: number) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  effectiveTheme: ThemePalette;
  systemTheme: "dark" | "white";
  themeSurface: string;
  themeColors: ThemeColors;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  quranFontStyle: QuranFontStyle;
  /** Includes the palette registered with the native font manager. */
  quranRenderFontStyle: QuranPageFontStyle;
  classicDownloadState: ClassicDownloadState;
  setQuranFontStyle: (style: QuranFontStyle) => void;
  quranMarkerStyle: QuranMarkerStyle;
  setQuranMarkerStyle: (style: QuranMarkerStyle) => void;
  showAyahMarkers: boolean;
  setShowAyahMarkers: (show: boolean) => void;
  /** MUT-02: mark ayat whose similar verse is memorized. On by default. */
  markSimilarVerses: boolean;
  setMarkSimilarVerses: (mark: boolean) => void;
  pageScroll: PageScroll;
  setPageScroll: (scroll: PageScroll) => void;
  showTranslation: boolean;
  setShowTranslation: (show: boolean) => void;
  showTafseer: boolean;
  setShowTafseer: (show: boolean) => void;
  translationLanguage: string;
  /**
   * Select a translation. Built-in English applies at once; another language is imported first. The
   * previous choice stays selected if the import fails. `isCurrent` lets the picker cancel before the
   * import replaces the active rows; a newer selection always wins over an older import.
   */
  setTranslationLanguage: (code: string, options?: { isCurrent?: () => boolean }) => Promise<void>;
  isTranslationLoading: boolean;
  tafseerSource: TafseerSource;
  setTafseerSource: (source: TafseerSource) => void;
  recitationId: number;
  setRecitationId: (id: number) => void;
  uiLanguage: UILanguage;
  setUiLanguage: (lang: UILanguage) => void;
  dailyReviewLimit: number;
  setDailyReviewLimit: (limit: number) => void;
  focusScrollSpeed: number;
  setFocusScrollSpeed: (speed: number) => void;
  hifzAutoDelayMs: number;
  setHifzAutoDelayMs: (delayMs: number) => void;
  hifzAutoAdvancePage: boolean;
  setHifzAutoAdvancePage: (enabled: boolean) => void;
  /** Device-only: Home and Progress share one account-promotion dismissal (C05). */
  accountPromoDismissed: boolean;
  dismissAccountPromo: () => void;
  bookmarksOrder: BookmarksOrder;
  setBookmarksOrder: (order: BookmarksOrder) => void;
  /** Device-only Follow recitation preference. Temporary suspension is the audio owner's state. */
  audioFollow: boolean;
  setAudioFollow: (follow: boolean) => void;
  audioRepeatRange: number;
  setAudioRepeatRange: (count: number) => void;
  audioRepeatEach: number;
  setAudioRepeatEach: (count: number) => void;
  audioDelaySeconds: number;
  setAudioDelaySeconds: (seconds: number) => void;
  hapticsEnabled: boolean;
  setHapticsEnabled: (enabled: boolean) => void;
  /** Android: download a newer release while Hafiz runs on unmetered Wi-Fi. Device-only, default on. */
  autoDownloadUpdates: boolean;
  setAutoDownloadUpdates: (enabled: boolean) => void;
  isRTL: boolean;
  isDark: boolean;
  isLoaded: boolean;
};

const noop = () => {};
const SettingsContext = createContext<SettingsContextType>({
  fontSizeIndex: DEFAULT_FONT_SIZE_INDEX,
  fontSize: FONT_SIZE_STEPS[DEFAULT_FONT_SIZE_INDEX],
  lineHeight: FONT_SIZE_LINE_HEIGHTS[DEFAULT_FONT_SIZE_INDEX],
  setFontSizeIndex: noop,
  theme: "system",
  setTheme: noop,
  effectiveTheme: "white",
  systemTheme: "white",
  themeSurface: "#FFFFFF",
  themeColors: THEME_COLORS.white,
  viewMode: "verse",
  setViewMode: noop,
  quranFontStyle: DEFAULT_QURAN_FONT,
  quranRenderFontStyle: DEFAULT_QURAN_FONT,
  classicDownloadState: Platform.OS === "android" ? "available" : "ready",
  setQuranFontStyle: noop,
  quranMarkerStyle: "auto",
  setQuranMarkerStyle: noop,
  showAyahMarkers: true,
  setShowAyahMarkers: noop,
  markSimilarVerses: true,
  setMarkSimilarVerses: noop,
  pageScroll: "vertical",
  setPageScroll: noop,
  showTranslation: false,
  setShowTranslation: noop,
  showTafseer: false,
  setShowTafseer: noop,
  translationLanguage: DEFAULT_TRANSLATION_LANGUAGE,
  setTranslationLanguage: async () => {},
  isTranslationLoading: false,
  tafseerSource: DEFAULT_TAFSIR_SOURCE,
  setTafseerSource: noop,
  recitationId: DEFAULT_RECITATION_ID,
  setRecitationId: noop,
  uiLanguage: "en",
  setUiLanguage: noop,
  dailyReviewLimit: DEFAULT_DAILY_REVIEW_LIMIT,
  setDailyReviewLimit: noop,
  focusScrollSpeed: FOCUS_SCROLL_SPEED_DEFAULT,
  setFocusScrollSpeed: noop,
  hifzAutoDelayMs: DEFAULT_HIFZ_AUTO_DELAY_MS,
  setHifzAutoDelayMs: noop,
  hifzAutoAdvancePage: false,
  setHifzAutoAdvancePage: noop,
  accountPromoDismissed: false,
  dismissAccountPromo: noop,
  bookmarksOrder: "recent",
  setBookmarksOrder: noop,
  audioFollow: true,
  setAudioFollow: noop,
  audioRepeatRange: DEFAULT_AUDIO_REPEAT,
  setAudioRepeatRange: noop,
  audioRepeatEach: DEFAULT_AUDIO_REPEAT,
  setAudioRepeatEach: noop,
  audioDelaySeconds: DEFAULT_AUDIO_DELAY_SECONDS,
  setAudioDelaySeconds: noop,
  hapticsEnabled: true,
  setHapticsEnabled: noop,
  autoDownloadUpdates: true,
  setAutoDownloadUpdates: noop,
  isRTL: false,
  isDark: false,
  isLoaded: false,
});

function readCachedUiLanguage(): UILanguage {
  try {
    return getStartupLanguage();
  } catch {
    return "en";
  }
}

function cacheWebValue(key: string, value: string) {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Safari Private Mode, full storage, or disabled storage must not crash settings updates.
    }
  }
}

function readCachedThemeMode(): ThemeMode {
  if (Platform.OS !== "web") return getResolvedUiBootstrap()?.theme ?? "system";
  if (typeof window === "undefined") return "system";
  try {
    return normalizeThemeMode(window.localStorage.getItem(THEME_CACHE_KEY)) ?? "system";
  } catch {
    return "system";
  }
}

function warnInvalidSetting(key: string) {
  // Log only the key: saved values can be personal.
  if (typeof __DEV__ !== "undefined" && __DEV__) console.warn(`[Settings] Ignoring invalid saved value for ${key}`);
}

function applyWebThemePalette(effectiveTheme: ThemePalette) {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  const palette = THEME_PALETTES[effectiveTheme];
  const root = document.documentElement;
  for (const [name, value] of Object.entries(palette.variables)) {
    root.style.setProperty(name, value);
  }
  root.style.backgroundColor = palette.surface;
  document.body.style.backgroundColor = palette.surface;

  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = palette.surface;

  const statusBarMeta = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (statusBarMeta) {
    statusBarMeta.content = effectiveTheme === "dark" || effectiveTheme === "amoled" ? "black-translucent" : "default";
  }
}

export function useSettings() {
  return useContext(SettingsContext);
}

async function readSettings(db: DatabaseExecutor, keys: string[]): Promise<Record<string, string | null>> {
  if (keys.length === 0) return {};
  const placeholders = keys.map(() => "?").join(", ");
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM user_settings WHERE key IN (${placeholders})`,
    keys,
  );
  const values = Object.fromEntries(keys.map((key) => [key, null])) as Record<string, string | null>;
  for (const row of rows) values[row.key] = row.value;
  return values;
}

async function writeSetting(db: AppDatabase | null, key: string, value: string): Promise<void> {
  if (!db) throw new Error("Database not initialized");
  await writeUserSetting(db, key, value);
}

const LOADED_SETTING_KEYS: string[] = [
  "font_size_index",
  "theme",
  "view_mode",
  "quran_font_style",
  "quran_marker_style",
  "show_ayah_markers",
  "mark_similar_verses",
  "page_scroll",
  "show_translation",
  "show_tafseer",
  "tafseer_source",
  "recitation_id",
  "ui_language",
  "daily_review_limit",
  "focus_scroll_speed",
  "hifz_auto_delay_ms",
  "hifz_auto_advance_page",
  "translation_language",
  "translation_active_lang",
  ...Object.values(DEVICE_SETTING_KEYS),
];

type SettingDecoder<K extends keyof SettingsValues = keyof SettingsValues> = {
  key: string;
  field: K;
  decode: (raw: string | null | undefined) => SettingsValues[K] | null;
  warnInvalid?: boolean;
  /** When true, only apply decoded `true` (default-off toggles). */
  onlyTrue?: boolean;
};

type AnySettingDecoder = { [K in keyof SettingsValues]: SettingDecoder<K> }[keyof SettingsValues];

const SETTING_DECODERS: readonly AnySettingDecoder[] = [
  {
    key: "font_size_index",
    field: "fontSizeIndex",
    decode: (r) => decodeBoundedInt(r, 0, FONT_SIZE_STEPS.length - 1),
    warnInvalid: true,
  },
  { key: "view_mode", field: "viewMode", decode: decodeEnum<ViewMode>(["verse", "page"]), warnInvalid: true },
  {
    key: "quran_font_style",
    field: "preferredQuranFont",
    decode: decodeEnum<QuranFontStyle>(["qcf2", "v4", "v4-tajweed"]),
    warnInvalid: true,
  },
  {
    key: "quran_marker_style",
    field: "quranMarkerStyle",
    decode: decodeEnum<QuranMarkerStyle>(["auto", "light", "dark", "sepia"]),
    warnInvalid: true,
  },
  { key: "show_ayah_markers", field: "showAyahMarkers", decode: decodeBoolean, warnInvalid: true },
  { key: "mark_similar_verses", field: "markSimilarVerses", decode: decodeBoolean, warnInvalid: true },
  {
    key: "page_scroll",
    field: "pageScroll",
    decode: decodeEnum<PageScroll>(["vertical", "horizontal"]),
    warnInvalid: true,
  },
  { key: "show_translation", field: "showTranslation", decode: decodeBoolean, warnInvalid: true, onlyTrue: true },
  { key: "show_tafseer", field: "showTafseer", decode: decodeBoolean, warnInvalid: true, onlyTrue: true },
  {
    key: "tafseer_source",
    field: "tafseerSource",
    decode: (r) => (isAvailableTafsirSourceId(r) ? r : null),
    warnInvalid: true,
  },
  { key: "recitation_id", field: "recitationId", decode: (r) => (r != null ? normalizeRecitationId(r) : null) },
  {
    key: DEVICE_SETTING_KEYS.bookmarksOrder,
    field: "bookmarksOrder",
    decode: decodeEnum<BookmarksOrder>(["recent", "quran"]),
    warnInvalid: true,
  },
  { key: DEVICE_SETTING_KEYS.audioFollow, field: "audioFollow", decode: decodeBoolean, warnInvalid: true },
  {
    key: DEVICE_SETTING_KEYS.audioRepeatRange,
    field: "audioRepeatRange",
    decode: (r) => decodeBoundedInt(r, AUDIO_REPEAT_MIN, AUDIO_REPEAT_MAX),
    warnInvalid: true,
  },
  {
    key: DEVICE_SETTING_KEYS.audioRepeatEach,
    field: "audioRepeatEach",
    decode: (r) => decodeBoundedInt(r, AUDIO_REPEAT_MIN, AUDIO_REPEAT_MAX),
    warnInvalid: true,
  },
  {
    key: DEVICE_SETTING_KEYS.audioDelaySeconds,
    field: "audioDelaySeconds",
    decode: (r) => decodeBoundedInt(r, AUDIO_DELAY_MIN_SECONDS, AUDIO_DELAY_MAX_SECONDS),
    warnInvalid: true,
  },
  { key: DEVICE_SETTING_KEYS.hapticsEnabled, field: "hapticsEnabled", decode: decodeBoolean, warnInvalid: true },
  {
    key: DEVICE_SETTING_KEYS.autoDownloadUpdates,
    field: "autoDownloadUpdates",
    decode: decodeBoolean,
    warnInvalid: true,
  },
  {
    key: "daily_review_limit",
    field: "dailyReviewLimit",
    decode: (r) => {
      if (r == null) return null;
      const n = parseInt(r, 10);
      return n >= MIN_DAILY_REVIEW_LIMIT && n <= MAX_DAILY_REVIEW_LIMIT ? n : null;
    },
  },
  {
    key: "focus_scroll_speed",
    field: "focusScrollSpeed",
    decode: (r) => {
      if (r == null) return null;
      const n = Number(r);
      return Number.isFinite(n) ? Math.max(FOCUS_SCROLL_SPEED_MIN, Math.min(FOCUS_SCROLL_SPEED_MAX, n)) : null;
    },
  },
  {
    key: "hifz_auto_delay_ms",
    field: "hifzAutoDelayMs",
    decode: (r) => {
      if (r == null) return null;
      const n = parseInt(r, 10);
      return n >= MIN_HIFZ_AUTO_DELAY_MS && n <= MAX_HIFZ_AUTO_DELAY_MS ? n : null;
    },
  },
  { key: "hifz_auto_advance_page", field: "hifzAutoAdvancePage", decode: decodeBoolean, onlyTrue: true },
];

function createInitialSettings(): SettingsValues {
  return {
    fontSizeIndex: DEFAULT_FONT_SIZE_INDEX,
    theme: readCachedThemeMode(),
    viewMode: "verse",
    preferredQuranFont: DEFAULT_QURAN_FONT,
    quranMarkerStyle: "auto",
    showAyahMarkers: true,
    markSimilarVerses: true,
    pageScroll: "vertical",
    showTranslation: false,
    showTafseer: false,
    translationLanguage: DEFAULT_TRANSLATION_LANGUAGE,
    tafseerSource: DEFAULT_TAFSIR_SOURCE,
    recitationId: DEFAULT_RECITATION_ID,
    uiLanguage: readCachedUiLanguage(),
    dailyReviewLimit: DEFAULT_DAILY_REVIEW_LIMIT,
    focusScrollSpeed: FOCUS_SCROLL_SPEED_DEFAULT,
    hifzAutoDelayMs: DEFAULT_HIFZ_AUTO_DELAY_MS,
    hifzAutoAdvancePage: false,
    accountPromoDismissedAt: null,
    bookmarksOrder: "recent",
    audioFollow: true,
    audioRepeatRange: DEFAULT_AUDIO_REPEAT,
    audioRepeatEach: DEFAULT_AUDIO_REPEAT,
    audioDelaySeconds: DEFAULT_AUDIO_DELAY_SECONDS,
    hapticsEnabled: true,
    autoDownloadUpdates: true,
  };
}

// The root layout owns the only provider. It mounts before the database is ready so routes never
// remount it, and it keeps the last loaded values while a database connection is replaced, so the
// language, direction and theme do not reset to defaults when a route opens or the connection
// restarts. isLoaded is true only once the current connection's settings have been read.
export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const { db: connectedDb, isReady } = useDatabaseStatus();
  const db = isReady ? connectedDb : null;
  const { setColorScheme } = useNativeWindColorScheme();
  const systemScheme = useSystemColorScheme();
  const { width } = useWindowDimensions();
  const isCompact = width < SIDEBAR_BREAKPOINT;
  const activeSteps = isCompact ? FONT_SIZE_STEPS_MOBILE : FONT_SIZE_STEPS;
  const activeLineHeights = isCompact ? FONT_SIZE_LINE_HEIGHTS_MOBILE : FONT_SIZE_LINE_HEIGHTS;

  const [values, setValues] = useState<SettingsValues>(createInitialSettings);
  const [classicDownloadState, setClassicDownloadState] = useState<ClassicDownloadState>(() =>
    classicInstalled() ? "ready" : "available",
  );
  const [isTranslationLoading, setIsTranslationLoading] = useState(false);
  const [loadedDb, setLoadedDb] = useState<AppDatabase | null>(null);

  // On upgrade an old Classic preference may predate the downloadable pack.
  // Keep reading offline in V4 until the user explicitly installs it.
  const quranFontStyle =
    values.preferredQuranFont === "qcf2" && classicDownloadState !== "ready" ? "v4" : values.preferredQuranFont;
  const asyncCounters = useRef({ fontIntent: 0, translationRequest: 0 });
  const classicDownload = useRef<Promise<void> | null>(null);
  const translationLoadingRef = useRef(false);
  const mountedRef = useRef(true);
  const dbRef = useRef(db);
  dbRef.current = db;
  useEffect(() => {
    const counters = asyncCounters.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      counters.fontIntent++;
      counters.translationRequest++;
    };
  }, []);

  // Per-key write generations: a failed write reverts only if no newer choice was made since (C03).
  const writeGenerations = useRef(new Map<string, number>());
  const writesInFlight = useRef(new Map<string, number>());
  // How to show each key's last committed value again; set when a write starts with none in flight
  // and replaced by every successful write.
  const committedRestore = useRef(new Map<string, () => void>());
  const committedLanguage = useRef<UILanguage>(values.uiLanguage);
  const committedTheme = useRef<ThemeMode>(values.theme);
  const latestValues = useRef({ ...values, quranFontStyle });
  useLayoutEffect(() => {
    latestValues.current = { ...values, quranFontStyle };
  });
  const isLoaded = db !== null && loadedDb === db;

  const patchValues = useCallback((patch: Partial<SettingsValues>) => {
    setValues((prev) => {
      for (const key of Object.keys(patch) as (keyof SettingsValues)[]) {
        if (!Object.is(prev[key], patch[key])) return { ...prev, ...patch };
      }
      return prev;
    });
  }, []);

  // Load settings from SQLite once each database connection is ready
  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    async function load(db: AppDatabase) {
      try {
        const saved = await readSettings(db, LOADED_SETTING_KEYS);
        if (cancelled) return;
        const patch: Partial<SettingsValues> = {
          accountPromoDismissedAt: saved[DEVICE_SETTING_KEYS.accountPromoDismissedAt],
        };
        for (const spec of SETTING_DECODERS) {
          const raw = saved[spec.key];
          const decoded = spec.decode(raw);
          if (spec.warnInvalid && decoded === null && raw != null) warnInvalidSetting(spec.key);
          if (decoded !== null && (!spec.onlyTrue || decoded === true)) {
            (patch as Record<string, unknown>)[spec.field] = decoded;
          }
        }

        const normalizedTheme = normalizeThemeMode(saved.theme);
        if (normalizedTheme === null && saved.theme != null) warnInvalidSetting("theme");
        if (normalizedTheme) {
          patch.theme = normalizedTheme;
          cacheWebValue(THEME_CACHE_KEY, normalizedTheme);
          committedTheme.current = normalizedTheme;
        }

        const savedUiLang = saved.ui_language;
        if (savedUiLang !== "en" && savedUiLang !== "ar" && savedUiLang != null) warnInvalidSetting("ui_language");
        if (savedUiLang === "en" || savedUiLang === "ar") {
          patch.uiLanguage = savedUiLang;
          cacheWebValue(UI_LANGUAGE_CACHE_KEY, savedUiLang);
          committedLanguage.current = savedUiLang;
          // Reconcile the native startup mirror with SQLite, which stays authoritative.
          const mirror = getResolvedUiBootstrap();
          const nextTheme = normalizedTheme ?? committedTheme.current;
          if (Platform.OS !== "web" && (mirror?.language !== savedUiLang || mirror?.theme !== nextTheme)) {
            void writeUiBootstrap(savedUiLang, nextTheme);
          }
        }

        const savedLang = saved.translation_language;
        const nextTranslationLanguage = savedLang ?? DEFAULT_TRANSLATION_LANGUAGE;
        patch.translationLanguage = nextTranslationLanguage;
        patchValues(patch);

        if (!savedLang) {
          await writeSetting(db, "translation_language", nextTranslationLanguage);
        }
        if (nextTranslationLanguage !== DEFAULT_LANGUAGE && saved.translation_active_lang !== nextTranslationLanguage) {
          const request = ++asyncCounters.current.translationRequest;
          const isLatest = () =>
            !cancelled && mountedRef.current && asyncCounters.current.translationRequest === request;
          translationLoadingRef.current = true;
          setIsTranslationLoading(true);
          try {
            await importTranslation(db, nextTranslationLanguage, { shouldContinue: isLatest });
          } catch (e) {
            if (!(e instanceof TranslationImportCancelled)) {
              console.warn("[Settings] Failed to re-import translation:", e);
            }
          } finally {
            if (isLatest()) {
              translationLoadingRef.current = false;
              setIsTranslationLoading(false);
            }
          }
        }
      } catch (err) {
        console.warn("[Settings] Failed to load settings:", err);
      } finally {
        if (!cancelled) setLoadedDb(db);
      }
    }
    load(db);
    return () => {
      cancelled = true;
    };
  }, [db, patchValues]);

  const systemTheme = systemScheme === "dark" ? "dark" : "white";
  const effectiveTheme: ThemePalette = values.theme === "system" ? systemTheme : values.theme;
  const isDark = effectiveTheme === "dark" || effectiveTheme === "amoled";
  const themeColors = THEME_COLORS[effectiveTheme];
  const themeSurface = themeColors.surface;
  const isRTL = values.uiLanguage === "ar";
  const direction = isRTL ? "rtl" : "ltr";
  const themeVars = useMemo(
    () =>
      Platform.OS === "web" && typeof window === "undefined"
        ? undefined
        : vars(THEME_PALETTES[effectiveTheme].variables),
    [effectiveTheme],
  );
  const nativeWindScheme = Platform.OS !== "web" && values.theme === "system" ? "system" : isDark ? "dark" : "light";

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // RN 0.83 uses "unspecified" to follow the device. NativeWind's system setter
      // passes null, and writing the resolved palette pins Android to that mode.
      if (nativeWindScheme === "system") Appearance.setColorScheme("unspecified");
      else setColorScheme(nativeWindScheme);
    });
    return () => cancelAnimationFrame(frame);
  }, [nativeWindScheme, setColorScheme]);

  useEffect(() => {
    applyWebThemePalette(effectiveTheme);
  }, [effectiveTheme]);

  useLayoutEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    document.documentElement.lang = values.uiLanguage;
    document.documentElement.dir = direction;
  }, [direction, values.uiLanguage]);

  useEffect(() => {
    setHapticsEnabled(values.hapticsEnabled);
  }, [values.hapticsEnabled]);

  /**
   * Saves one setting. The caller has already applied the optimistic value; if the write fails and
   * no newer write for the same key has started, onFailure restores the last committed value.
   */
  const persist = useCallback(
    (
      key: string,
      value: string,
      onFailure?: () => void,
      onSuccess?: () => void,
      restore?: () => void,
      onCommitted?: () => void,
    ) => {
      const generation = (writeGenerations.current.get(key) ?? 0) + 1;
      writeGenerations.current.set(key, generation);
      // Before the database is ready (public pages, startup) keep the in-memory choice and web cache
      // instead of reverting a deliberate change.
      if (!db) return;
      // C03: a failure reverts to the last committed value. With no write in flight, the value shown
      // before this one is the committed one; a later successful write becomes the new baseline.
      const inFlight = writesInFlight.current.get(key) ?? 0;
      if (inFlight === 0 && onFailure) committedRestore.current.set(key, onFailure);
      writesInFlight.current.set(key, inFlight + 1);
      const settle = () => writesInFlight.current.set(key, Math.max(0, (writesInFlight.current.get(key) ?? 1) - 1));
      writeSetting(db, key, value).then(
        () => {
          settle();
          if (!mountedRef.current || dbRef.current !== db) return;
          if (restore) committedRestore.current.set(key, restore);
          onCommitted?.();
          if (writeGenerations.current.get(key) === generation) onSuccess?.();
        },
        () => {
          settle();
          console.warn(`[Settings] Failed to save ${key}`);
          if (!mountedRef.current || dbRef.current !== db) return;
          if (writeGenerations.current.get(key) !== generation) return;
          (committedRestore.current.get(key) ?? onFailure)?.();
          emitSettingSaveFailed(key);
        },
      );
    },
    [db],
  );

  const commitField = useCallback(
    <K extends keyof SettingsValues>(field: K, key: string, next: SettingsValues[K], previous?: SettingsValues[K]) => {
      const prev = previous !== undefined ? previous : latestValues.current[field];
      patchValues({ [field]: next } as Partial<SettingsValues>);
      persist(
        key,
        String(next),
        () => patchValues({ [field]: prev } as Partial<SettingsValues>),
        undefined,
        () => patchValues({ [field]: next } as Partial<SettingsValues>),
      );
    },
    [patchValues, persist],
  );

  const writeField = useCallback(
    <K extends keyof SettingsValues>(field: K, key: string, next: SettingsValues[K]) => {
      commitField(field, key, next);
    },
    [commitField],
  );

  const setFontSizeIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= FONT_SIZE_STEPS.length) return;
      commitField("fontSizeIndex", "font_size_index", index);
    },
    [commitField],
  );

  const setTheme = useCallback(
    (newTheme: ThemeMode) => {
      const applyTheme = (next: ThemeMode) => {
        patchValues({ theme: next });
        cacheWebValue(THEME_CACHE_KEY, next);
      };
      applyTheme(newTheme);
      persist(
        "theme",
        newTheme,
        () => applyTheme(committedTheme.current),
        () => void writeUiBootstrap(committedLanguage.current, newTheme),
        () => applyTheme(newTheme),
        () => {
          committedTheme.current = newTheme;
        },
      );
    },
    [patchValues, persist],
  );

  const setViewMode = useCallback((mode: ViewMode) => commitField("viewMode", "view_mode", mode), [commitField]);

  const setQuranFontStyle = useCallback(
    async (style: QuranFontStyle) => {
      const intent = ++asyncCounters.current.fontIntent;
      if (style === "qcf2" && !classicInstalled()) {
        if (!classicDownload.current) {
          setClassicDownloadState(0);
          classicDownload.current = downloadClassic((progress) => {
            if (mountedRef.current) setClassicDownloadState(progress);
          })
            .then(() => {
              if (mountedRef.current) setClassicDownloadState("ready");
            })
            .catch((error: unknown) => {
              if (mountedRef.current) setClassicDownloadState("failed");
              throw error;
            })
            .finally(() => {
              classicDownload.current = null;
            });
        }
        try {
          await classicDownload.current;
        } catch {
          return;
        }
        if (intent !== asyncCounters.current.fontIntent) return;
      }
      commitField("preferredQuranFont", "quran_font_style", style, latestValues.current.quranFontStyle);
    },
    [commitField],
  );

  const setQuranMarkerStyle = useCallback(
    (style: QuranMarkerStyle) => commitField("quranMarkerStyle", "quran_marker_style", style),
    [commitField],
  );

  const setShowAyahMarkers = useCallback(
    (show: boolean) => writeField("showAyahMarkers", "show_ayah_markers", show),
    [writeField],
  );

  const setMarkSimilarVerses = useCallback(
    (mark: boolean) => commitField("markSimilarVerses", "mark_similar_verses", mark),
    [commitField],
  );

  const setPageScroll = useCallback(
    (scroll: PageScroll) => commitField("pageScroll", "page_scroll", scroll),
    [commitField],
  );

  const setShowTranslation = useCallback(
    (show: boolean) => writeField("showTranslation", "show_translation", show),
    [writeField],
  );

  const setShowTafseer = useCallback((show: boolean) => writeField("showTafseer", "show_tafseer", show), [writeField]);

  const setTranslationLanguage = useCallback(
    async (code: string, options: { isCurrent?: () => boolean } = {}) => {
      // Re-selecting the current language while another import is still running cancels that import.
      if (
        code === DEFAULT_LANGUAGE &&
        code === latestValues.current.translationLanguage &&
        !translationLoadingRef.current
      )
        return;
      if (!db) throw new Error("Database not initialized");
      const request = ++asyncCounters.current.translationRequest;
      const isLatest = () => mountedRef.current && asyncCounters.current.translationRequest === request;
      if (code === DEFAULT_LANGUAGE) {
        // English reads its own bundled table, so it never waits for an import in progress.
        translationLoadingRef.current = false;
        setIsTranslationLoading(false);
        if (code !== latestValues.current.translationLanguage) {
          patchValues({ translationLanguage: code });
          await writeSetting(db, "translation_language", code);
        }
        return;
      }
      translationLoadingRef.current = true;
      setIsTranslationLoading(true);
      try {
        await importTranslation(db, code, {
          shouldContinue: () => isLatest() && (options.isCurrent?.() ?? true),
        });
        if (!isLatest()) return;
        patchValues({ translationLanguage: code });
        await writeSetting(db, "translation_language", code);
      } catch (e) {
        // The previous translation stays selected. A failed or cancelled import rolled back or never
        // started its transaction, so the active rows still belong to the previous choice.
        if (!(e instanceof TranslationImportCancelled)) console.warn("[Settings] Failed to import translation:", e);
        throw e;
      } finally {
        if (isLatest()) {
          translationLoadingRef.current = false;
          setIsTranslationLoading(false);
        }
      }
    },
    [db, patchValues],
  );

  const setTafseerSource = useCallback(
    (source: TafseerSource) => commitField("tafseerSource", "tafseer_source", source),
    [commitField],
  );

  const setRecitationId = useCallback(
    (id: number) => commitField("recitationId", "recitation_id", normalizeRecitationId(id)),
    [commitField],
  );

  const setDailyReviewLimit = useCallback(
    (limit: number) =>
      writeField(
        "dailyReviewLimit",
        "daily_review_limit",
        Math.max(MIN_DAILY_REVIEW_LIMIT, Math.min(MAX_DAILY_REVIEW_LIMIT, limit)),
      ),
    [writeField],
  );

  const setFocusScrollSpeed = useCallback(
    (speed: number) => {
      const value = Number.isFinite(speed) ? speed : FOCUS_SCROLL_SPEED_DEFAULT;
      const clamped = Math.max(FOCUS_SCROLL_SPEED_MIN, Math.min(FOCUS_SCROLL_SPEED_MAX, value));
      writeField("focusScrollSpeed", "focus_scroll_speed", Math.round(clamped * 100) / 100);
    },
    [writeField],
  );

  const setHifzAutoDelayMs = useCallback(
    (delayMs: number) =>
      writeField(
        "hifzAutoDelayMs",
        "hifz_auto_delay_ms",
        Math.max(MIN_HIFZ_AUTO_DELAY_MS, Math.min(MAX_HIFZ_AUTO_DELAY_MS, delayMs)),
      ),
    [writeField],
  );

  const setHifzAutoAdvancePage = useCallback(
    (enabled: boolean) => writeField("hifzAutoAdvancePage", "hifz_auto_advance_page", enabled),
    [writeField],
  );

  const setUiLanguage = useCallback(
    (lang: UILanguage) => {
      const applyLang = (next: UILanguage) => {
        patchValues({ uiLanguage: next });
        cacheWebValue(UI_LANGUAGE_CACHE_KEY, next);
      };
      applyLang(lang);
      persist(
        "ui_language",
        lang,
        () => applyLang(committedLanguage.current),
        () => void writeUiBootstrap(lang, committedTheme.current),
        () => applyLang(lang),
        () => {
          committedLanguage.current = lang;
        },
      );
    },
    [patchValues, persist],
  );

  const dismissAccountPromo = useCallback(
    () => commitField("accountPromoDismissedAt", DEVICE_SETTING_KEYS.accountPromoDismissedAt, new Date().toISOString()),
    [commitField],
  );

  const setBookmarksOrder = useCallback(
    (order: BookmarksOrder) => commitField("bookmarksOrder", DEVICE_SETTING_KEYS.bookmarksOrder, order),
    [commitField],
  );

  const setAudioFollow = useCallback(
    (follow: boolean) => commitField("audioFollow", DEVICE_SETTING_KEYS.audioFollow, follow),
    [commitField],
  );

  const setAudioRepeatRange = useCallback(
    (count: number) => {
      if (!Number.isInteger(count) || count < AUDIO_REPEAT_MIN || count > AUDIO_REPEAT_MAX) return;
      commitField("audioRepeatRange", DEVICE_SETTING_KEYS.audioRepeatRange, count);
    },
    [commitField],
  );

  const setAudioRepeatEach = useCallback(
    (count: number) => {
      if (!Number.isInteger(count) || count < AUDIO_REPEAT_MIN || count > AUDIO_REPEAT_MAX) return;
      commitField("audioRepeatEach", DEVICE_SETTING_KEYS.audioRepeatEach, count);
    },
    [commitField],
  );

  const setAudioDelaySeconds = useCallback(
    (seconds: number) => {
      if (!Number.isInteger(seconds) || seconds < AUDIO_DELAY_MIN_SECONDS || seconds > AUDIO_DELAY_MAX_SECONDS) return;
      commitField("audioDelaySeconds", DEVICE_SETTING_KEYS.audioDelaySeconds, seconds);
    },
    [commitField],
  );

  const setHapticsPreference = useCallback(
    (enabled: boolean) => commitField("hapticsEnabled", DEVICE_SETTING_KEYS.hapticsEnabled, enabled),
    [commitField],
  );

  const setAutoDownloadUpdates = useCallback(
    (enabled: boolean) => commitField("autoDownloadUpdates", DEVICE_SETTING_KEYS.autoDownloadUpdates, enabled),
    [commitField],
  );

  const accountPromoDismissed = isAccountPromoDismissed(values.accountPromoDismissedAt);
  const quranRenderFontStyle = resolvePageFontStyle(quranFontStyle, isDark);

  return (
    <SettingsContext.Provider
      value={{
        fontSizeIndex: values.fontSizeIndex,
        fontSize: activeSteps[values.fontSizeIndex],
        lineHeight: activeLineHeights[values.fontSizeIndex],
        setFontSizeIndex,
        theme: values.theme,
        setTheme,
        effectiveTheme,
        systemTheme,
        themeSurface,
        themeColors,
        viewMode: values.viewMode,
        setViewMode,
        quranFontStyle,
        quranRenderFontStyle,
        classicDownloadState,
        setQuranFontStyle,
        quranMarkerStyle: values.quranMarkerStyle,
        setQuranMarkerStyle,
        showAyahMarkers: values.showAyahMarkers,
        setShowAyahMarkers,
        markSimilarVerses: values.markSimilarVerses,
        setMarkSimilarVerses,
        pageScroll: values.pageScroll,
        setPageScroll,
        showTranslation: values.showTranslation,
        setShowTranslation,
        showTafseer: values.showTafseer,
        setShowTafseer,
        translationLanguage: values.translationLanguage,
        setTranslationLanguage,
        isTranslationLoading,
        tafseerSource: values.tafseerSource,
        setTafseerSource,
        recitationId: values.recitationId,
        setRecitationId,
        uiLanguage: values.uiLanguage,
        setUiLanguage,
        dailyReviewLimit: values.dailyReviewLimit,
        setDailyReviewLimit,
        focusScrollSpeed: values.focusScrollSpeed,
        setFocusScrollSpeed,
        hifzAutoDelayMs: values.hifzAutoDelayMs,
        setHifzAutoDelayMs,
        hifzAutoAdvancePage: values.hifzAutoAdvancePage,
        setHifzAutoAdvancePage,
        accountPromoDismissed,
        dismissAccountPromo,
        bookmarksOrder: values.bookmarksOrder,
        setBookmarksOrder,
        audioFollow: values.audioFollow,
        setAudioFollow,
        audioRepeatRange: values.audioRepeatRange,
        setAudioRepeatRange,
        audioRepeatEach: values.audioRepeatEach,
        setAudioRepeatEach,
        audioDelaySeconds: values.audioDelaySeconds,
        setAudioDelaySeconds,
        hapticsEnabled: values.hapticsEnabled,
        setHapticsEnabled: setHapticsPreference,
        autoDownloadUpdates: values.autoDownloadUpdates,
        setAutoDownloadUpdates,
        isRTL,
        isDark,
        isLoaded,
      }}
    >
      <View className="flex-1" style={themeVars}>
        <DirectionProvider dir={direction}>{children}</DirectionProvider>
      </View>
    </SettingsContext.Provider>
  );
}
