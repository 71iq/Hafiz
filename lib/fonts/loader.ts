import { Platform, type TextStyle } from "react-native";
import { coalesceInFlight } from "@/lib/bounded-cache";
import { webTextStyle } from "@/lib/ui/web-style";
import type { QuranPageFontStyle } from "./page-style";
import { registerFont } from "./register-font";
import { registerPageFont } from "./register-page-font";

const loadedFonts = new Set<string>();
const inFlight = new Map<string, Promise<void>>();
const paletteCss = new Set<string>();
const SURAH_NAME_FONT_FAMILY = "v4-surah-name";
const SURAH_NAME_FONT = require("../../assets/fonts/surah-names/surah_names_v4.ttf");
const QURAN_COMMON_FONT_FAMILY = "QuranCommon";
const QURAN_COMMON_FONT = require("../../assets/fonts/quran-common/quran-common.ttf");
export type { QuranPageFontStyle } from "./page-style";
export type QuranMarkerStyle = "auto" | "light" | "dark" | "sepia";
const SURAH_NAME_BISMILLAH_GLYPHS = "\uFC9A \uFC9B \uFC9E \uFCA4";
const SURAH_NAME_GLYPHS: Record<number, string> = {
  1: "\uFC45",
  2: "\uFC46",
  3: "\uFC47",
  4: "\uFC4A",
  5: "\uFC4B",
  6: "\uFC4E",
  7: "\uFC4F",
  8: "\uFC51",
  9: "\uFC52",
  10: "\uFC53",
  11: "\uFC55",
  12: "\uFC56",
  13: "\uFC58",
  14: "\uFC5A",
  15: "\uFC5B",
  16: "\uFC5C",
  17: "\uFC5D",
  18: "\uFC5E",
  19: "\uFC61",
  20: "\uFC62",
  21: "\uFC64",
  22: "\uFB51",
  23: "\uFB52",
  24: "\uFB54",
  25: "\uFB55",
  26: "\uFB57",
  27: "\uFB58",
  28: "\uFB5A",
  29: "\uFB5B",
  30: "\uFB5D",
  31: "\uFB5E",
  32: "\uFB60",
  33: "\uFB61",
  34: "\uFB63",
  35: "\uFB64",
  36: "\uFB66",
  37: "\uFB67",
  38: "\uFB69",
  39: "\uFB6A",
  40: "\uFB6C",
  41: "\uFB6D",
  42: "\uFB6F",
  43: "\uFB70",
  44: "\uFB72",
  45: "\uFB73",
  46: "\uFB75",
  47: "\uFB76",
  48: "\uFB78",
  49: "\uFB79",
  50: "\uFB7B",
  51: "\uFB7C",
  52: "\uFB7E",
  53: "\uFB7F",
  54: "\uFB81",
  55: "\uFB82",
  56: "\uFB84",
  57: "\uFB85",
  58: "\uFB87",
  59: "\uFB88",
  60: "\uFB8A",
  61: "\uFB8B",
  62: "\uFB8D",
  63: "\uFB8E",
  64: "\uFB90",
  65: "\uFB91",
  66: "\uFB93",
  67: "\uFB94",
  68: "\uFB96",
  69: "\uFB97",
  70: "\uFB99",
  71: "\uFB9A",
  72: "\uFB9C",
  73: "\uFB9D",
  74: "\uFB9F",
  75: "\uFBA0",
  76: "\uFBA2",
  77: "\uFBA3",
  78: "\uFBA5",
  79: "\uFBA6",
  80: "\uFBA8",
  81: "\uFBA9",
  82: "\uFBAB",
  83: "\uFBAC",
  84: "\uFBAE",
  85: "\uFBAF",
  86: "\uFBB1",
  87: "\uFBB2",
  88: "\uFBB4",
  89: "\uFBB5",
  90: "\uFBB7",
  91: "\uFBB8",
  92: "\uFBBA",
  93: "\uFBBB",
  94: "\uFBBD",
  95: "\uFBBE",
  96: "\uFBC0",
  97: "\uFBC1",
  98: "\uFBD3",
  99: "\uFBD4",
  100: "\uFBD6",
  101: "\uFBD7",
  102: "\uFBD9",
  103: "\uFBDA",
  104: "\uFBDC",
  105: "\uFBDD",
  106: "\uFBDF",
  107: "\uFBE0",
  108: "\uFBE2",
  109: "\uFBE3",
  110: "\uFBE5",
  111: "\uFBE6",
  112: "\uFBE8",
  113: "\uFBE9",
  114: "\uFBEB",
};

/** Returns the font family name for a QPC V2 page font, e.g. "QCF2_001" */
function qpcFontName(page: number): string {
  return `QCF2_${String(page).padStart(3, "0")}`;
}

function qpcV4TajweedFontName(page: number): string {
  return `p${page}-v4-tajweed`;
}

function isQpcV4Style(style: QuranPageFontStyle): boolean {
  return style !== "qcf2";
}

export function quranPageFontName(style: QuranPageFontStyle, page: number): string {
  if (!isQpcV4Style(style)) return qpcFontName(page);
  if (Platform.OS === "android") return `p${page}-${style}`;
  return qpcV4TajweedFontName(page);
}

export function surahNameFontName(): string {
  return SURAH_NAME_FONT_FAMILY;
}

export function surahNameGlyph(surah: number): string | undefined {
  return SURAH_NAME_GLYPHS[surah];
}

export function surahNameBismillahGlyphs(): string {
  return SURAH_NAME_BISMILLAH_GLYPHS;
}

export function quranCommonFontName(): string {
  return QURAN_COMMON_FONT_FAMILY;
}

function formatJuzLigature(prefix: string, juz: number): string | undefined {
  if (!Number.isInteger(juz) || juz < 1 || juz > 30) return undefined;
  return `${prefix}${String(juz).padStart(3, "0")}`;
}

export function juzNameGlyph(juz: number): string | undefined {
  return formatJuzLigature("j", juz);
}

export function juzNumberGlyph(juz: number): string | undefined {
  return formatJuzLigature("juz", juz);
}

const QPC_V4_TAJWEED_PALETTES = {
  light: {
    base: 0,
    colors: [
      "#000000ff",
      "#A5A5A5ff",
      "#A5A5A5ff",
      "#B50000ff",
      "#FF7B00ff",
      "#CE9E00ff",
      "#09B000ff",
      "#3F48E6ff",
      "#2FADFFff",
      "#F40000ff",
      "#2CA4ABff",
      "#FF0080ff",
      "#D8E9D8ff",
      "#000000ff",
      "#000000ff",
      "#A5A5A5ff",
      "#CC9E00ff",
      "#00B000ff",
    ],
  },
  dark: {
    base: 5,
    colors: [
      "#E8E8E8ff",
      "#B0B0B0ff",
      "#B0B0B0ff",
      "#FF6B6Bff",
      "#FFA94Dff",
      "#FFD93Dff",
      "#6BCB77ff",
      "#4D96FFff",
      "#00D9FFff",
      "#FF4D6Dff",
      "#26C6DAff",
      "#FF80ABff",
      "#343A40ff",
      "#E8E8E8ff",
      "#E8E8E8ff",
      "#B0B0B0ff",
      "#FFD700ff",
      "#69F0AEff",
    ],
  },
  sepia: {
    base: 2,
    colors: [
      "#3D2914ff",
      "#5C4033ff",
      "#5C4033ff",
      "#B84000ff",
      "#C65D00ff",
      "#8B6914ff",
      "#1E7B1Eff",
      "#2E4A8Fff",
      "#0077A3ff",
      "#C41E3Aff",
      "#A32952ff",
      "#2D6A4Fff",
      "#FFF7EAff",
      "#8B0000ff",
      "#3D2914ff",
      "#5C4033ff",
      "#8B6508ff",
      "#1A6B1Aff",
    ],
  },
} as const;

const QPC_V4_PLAIN_TEXT_COLORS = {
  light: "#2D2D2Dff",
  dark: "#F5F5F5ff",
  sepia: "#2D2D2Dff",
} as const;

const QPC_V4_MARKER_BASE_PALETTES = {
  light: 3,
  dark: 4,
  sepia: 5,
} as const;

function qpcV4PaletteKey(theme: string): keyof typeof QPC_V4_TAJWEED_PALETTES {
  if (theme === "dark" || theme === "amoled") return "dark";
  if (theme === "beige") return "sepia";
  return "light";
}

export function qpcV4TajweedPaletteColor(theme: string, colorIndex: number): string {
  const palette = QPC_V4_TAJWEED_PALETTES[qpcV4PaletteKey(theme)];
  return palette.colors[colorIndex] ?? palette.colors[0];
}

function qpcV4TajweedPaletteName(page: number, theme: string): string {
  return `--hafiz-qpc-v4-${qpcV4PaletteKey(theme)}-p${page}`;
}

function qpcV4PlainPaletteName(page: number, theme: string): string {
  return `--hafiz-qpc-v4-plain-${qpcV4PaletteKey(theme)}-p${page}`;
}

function qpcV4MarkerPaletteKey(theme: string, markerStyle: QuranMarkerStyle): keyof typeof QPC_V4_MARKER_BASE_PALETTES {
  return markerStyle === "auto" ? qpcV4PaletteKey(theme) : markerStyle;
}

function qpcV4MarkerPaletteName(page: number, theme: string, markerStyle: QuranMarkerStyle): string {
  return `--hafiz-qpc-v4-marker-${qpcV4MarkerPaletteKey(theme, markerStyle)}-p${page}`;
}

function plainPaletteColors(themeKey: keyof typeof QPC_V4_TAJWEED_PALETTES): string[] {
  return Array(QPC_V4_TAJWEED_PALETTES[themeKey].colors.length).fill(QPC_V4_PLAIN_TEXT_COLORS[themeKey]);
}

const PALETTE_STYLE_ELEMENT_ID = "hafiz-qpc-v4-palettes";
const PRECOMPUTED_TEXT_PALETTES = Object.entries(QPC_V4_TAJWEED_PALETTES).map(([key, palette]) => ({
  key,
  base: palette.base,
  colors: palette.colors.map((color, index) => `${index} ${color}`).join(","),
  plainColors: plainPaletteColors(key as keyof typeof QPC_V4_TAJWEED_PALETTES)
    .map((color, index) => `${index} ${color}`)
    .join(","),
}));
const PRECOMPUTED_MARKER_PALETTES = Object.entries(QPC_V4_MARKER_BASE_PALETTES);

function ensureQpcV4PaletteCss(page: number, fontName: string) {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  if (!Number.isInteger(page) || page < 1 || page > 604 || !/^[A-Za-z0-9_-]+$/.test(fontName)) return;
  const cssKey = `qpc-v4-${page}`;
  if (paletteCss.has(cssKey)) return;

  const rules: string[] = [];
  for (let i = 0; i < PRECOMPUTED_TEXT_PALETTES.length; i++) {
    const p = PRECOMPUTED_TEXT_PALETTES[i];
    rules.push(
      `@font-palette-values --hafiz-qpc-v4-${p.key}-p${page}{font-family:'${fontName}';base-palette:${p.base};override-colors:${p.colors};}`,
      `@font-palette-values --hafiz-qpc-v4-plain-${p.key}-p${page}{font-family:'${fontName}';base-palette:${p.base};override-colors:${p.plainColors};}`,
    );
  }
  for (let i = 0; i < PRECOMPUTED_MARKER_PALETTES.length; i++) {
    const [key, basePalette] = PRECOMPUTED_MARKER_PALETTES[i];
    rules.push(
      `@font-palette-values --hafiz-qpc-v4-marker-${key}-p${page}{font-family:'${fontName}';base-palette:${basePalette};}`,
    );
  }

  let style = document.getElementById?.(PALETTE_STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = PALETTE_STYLE_ELEMENT_ID;
    document.head.appendChild(style);
  }
  const sheet = style.sheet as CSSStyleSheet | null | undefined;
  if (sheet && typeof sheet.insertRule === "function") {
    for (let i = 0; i < rules.length; i++) {
      try {
        sheet.insertRule(rules[i], sheet.cssRules.length);
      } catch {
        // Fallback below if browser rejects an @font-palette-values rule via insertRule.
        style.appendChild(document.createTextNode(rules[i] + "\n"));
      }
    }
  } else {
    const chunk = rules.join("\n") + "\n";
    if (typeof document.createTextNode === "function" && typeof style.appendChild === "function") {
      style.appendChild(document.createTextNode(chunk));
    } else {
      style.textContent = (style.textContent ?? "") + chunk;
    }
  }
  paletteCss.add(cssKey);
}

type QuranFontPaletteStyle = TextStyle & { fontPalette?: string };

export function quranPageFontPaletteStyle(
  style: QuranPageFontStyle,
  page: number,
  theme: string,
): QuranFontPaletteStyle | null {
  if (!isQpcV4Style(style)) return null;
  return webTextStyle({
    fontPalette: style === "v4" ? qpcV4PlainPaletteName(page, theme) : qpcV4TajweedPaletteName(page, theme),
  }) as QuranFontPaletteStyle | null;
}

export function quranPageMarkerFontPaletteStyle(
  style: QuranPageFontStyle,
  page: number,
  theme: string,
  markerStyle: QuranMarkerStyle,
): QuranFontPaletteStyle | null {
  if (!isQpcV4Style(style)) return null;
  if (style === "v4-tajweed" && markerStyle === "auto") {
    return quranPageFontPaletteStyle(style, page, theme);
  }
  return webTextStyle({
    fontPalette: qpcV4MarkerPaletteName(page, theme, markerStyle),
  }) as QuranFontPaletteStyle | null;
}

export function loadQuranPageFont(style: QuranPageFontStyle, page: number): Promise<void> {
  if (!Number.isInteger(page) || page < 1 || page > 604) return Promise.reject(new Error("Invalid Mushaf page"));
  const name = quranPageFontName(style, page);
  if (loadedFonts.has(name)) return Promise.resolve();
  return coalesceInFlight(inFlight, name, () =>
    registerPageFont(name, style, page).then(() => {
      if (isQpcV4Style(style)) ensureQpcV4PaletteCss(page, name);
      loadedFonts.add(name);
    }),
  );
}

export function isQuranPageFontLoaded(style: QuranPageFontStyle, page: number): boolean {
  return loadedFonts.has(quranPageFontName(style, page));
}

export async function loadSurahNameFont(): Promise<void> {
  if (loadedFonts.has(SURAH_NAME_FONT_FAMILY)) return;
  return coalesceInFlight(inFlight, SURAH_NAME_FONT_FAMILY, async () => {
    await registerFont(SURAH_NAME_FONT_FAMILY, SURAH_NAME_FONT);
    loadedFonts.add(SURAH_NAME_FONT_FAMILY);
  });
}

export function isSurahNameFontLoaded(): boolean {
  return loadedFonts.has(SURAH_NAME_FONT_FAMILY);
}

export async function loadQuranCommonFont(): Promise<void> {
  if (loadedFonts.has(QURAN_COMMON_FONT_FAMILY)) return;
  return coalesceInFlight(inFlight, QURAN_COMMON_FONT_FAMILY, async () => {
    await registerFont(QURAN_COMMON_FONT_FAMILY, QURAN_COMMON_FONT);
    loadedFonts.add(QURAN_COMMON_FONT_FAMILY);
  });
}

export function isQuranCommonFontLoaded(): boolean {
  return loadedFonts.has(QURAN_COMMON_FONT_FAMILY);
}
