export type ThemePalette = "beige" | "dark" | "white" | "amoled";
export type ThemeMode = ThemePalette | "system";
export type ThemeColors = {
  surface: string;
  surfaceLow: string;
  surfaceMid: string;
  surfaceHigh: string;
  surfaceDim: string;
  surfaceBright: string;
};

export const THEME_COLORS: Record<ThemePalette, ThemeColors> = {
  beige: {
    surface: "#FFF8F1",
    surfaceLow: "#F9F3EB",
    surfaceMid: "#F0EBE3",
    surfaceHigh: "#E8E1DA",
    surfaceDim: "#DFD9D1",
    surfaceBright: "#FFFFFF",
  },
  white: {
    surface: "#FFFFFF",
    surfaceLow: "#F8FAFC",
    surfaceMid: "#F4F4F5",
    surfaceHigh: "#E5E7EB",
    surfaceDim: "#D1D5DB",
    surfaceBright: "#FFFFFF",
  },
  dark: {
    surface: "#0A0A0A",
    surfaceLow: "#141414",
    surfaceMid: "#1A1A1A",
    surfaceHigh: "#262626",
    surfaceDim: "#0F0F0F",
    surfaceBright: "#2D2D2D",
  },
  amoled: {
    surface: "#000000",
    surfaceLow: "#030303",
    surfaceMid: "#080808",
    surfaceHigh: "#0F0F0F",
    surfaceDim: "#000000",
    surfaceBright: "#181818",
  },
};

function hexToRgbTriplet(hex: string): string {
  const clean = hex.replace("#", "");
  return `${parseInt(clean.slice(0, 2), 16)} ${parseInt(clean.slice(2, 4), 16)} ${parseInt(clean.slice(4, 6), 16)}`;
}

type WarmScale = readonly [
  w300: string,
  w400: string,
  w500: string,
  w600: string,
  w700: string,
  w800: string,
  w900: string,
];

function buildThemePalette(
  colors: ThemeColors,
  warm: WarmScale,
): { surface: string; variables: Record<`--${string}`, string> } {
  const surface = hexToRgbTriplet(colors.surface);
  const low = hexToRgbTriplet(colors.surfaceLow);
  const mid = hexToRgbTriplet(colors.surfaceMid);
  const high = hexToRgbTriplet(colors.surfaceHigh);
  const dim = hexToRgbTriplet(colors.surfaceDim);
  const bright = hexToRgbTriplet(colors.surfaceBright);
  return {
    surface: colors.surface,
    variables: {
      "--color-surface": surface,
      "--color-surface-low": low,
      "--color-surface-mid": mid,
      "--color-surface-high": high,
      "--color-surface-dim": dim,
      "--color-surface-bright": bright,
      "--color-surface-dark": surface,
      "--color-surface-dark-low": low,
      "--color-surface-dark-mid": mid,
      "--color-surface-dark-high": high,
      "--color-surface-dark-dim": dim,
      "--color-surface-dark-bright": bright,
      "--color-warm-50": surface,
      "--color-warm-100": low,
      "--color-warm-200": high,
      "--color-warm-300": warm[0],
      "--color-warm-400": warm[1],
      "--color-warm-500": warm[2],
      "--color-warm-600": warm[3],
      "--color-warm-700": warm[4],
      "--color-warm-800": warm[5],
      "--color-warm-900": warm[6],
    },
  };
}

// Beige secondary text (warm-400..900) stays at 4.6:1+ contrast on beige surfaces.
export const THEME_PALETTES: Record<ThemePalette, { surface: string; variables: Record<`--${string}`, string> }> = {
  beige: buildThemePalette(THEME_COLORS.beige, [
    "223 217 209",
    "133 105 79",
    "122 99 77",
    "110 90 71",
    "110 90 71",
    "90 74 60",
    "74 62 51",
  ]),
  white: buildThemePalette(THEME_COLORS.white, [
    "209 213 219",
    "113 113 122",
    "82 82 91",
    "63 63 70",
    "39 39 42",
    "24 24 27",
    "9 9 11",
  ]),
  dark: buildThemePalette(THEME_COLORS.dark, [
    "64 64 64",
    "115 115 115",
    "163 163 163",
    "212 212 212",
    "229 229 229",
    "245 245 245",
    "250 250 250",
  ]),
  amoled: buildThemePalette(THEME_COLORS.amoled, [
    "38 38 38",
    "115 115 115",
    "163 163 163",
    "212 212 212",
    "229 229 229",
    "245 245 245",
    "250 250 250",
  ]),
};

function isThemePalette(value: string | null | undefined): value is ThemePalette {
  return value === "beige" || value === "dark" || value === "white" || value === "amoled";
}

export function normalizeThemeMode(value: string | null | undefined): ThemeMode | null {
  if (value === "light") return "beige";
  if (isThemePalette(value) || value === "system") return value;
  return null;
}
