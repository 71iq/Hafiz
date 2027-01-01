import { Platform } from "react-native";

export type QuranFontStyle = "qcf2" | "v4" | "v4-tajweed";
export type QuranPageFontStyle = QuranFontStyle | "v4-dark" | "v4-tajweed-dark";

export function resolvePageFontStyle(style: QuranFontStyle, isDark: boolean): QuranPageFontStyle {
  if (!isDark || style === "qcf2") return style;
  if (Platform.OS === "android") return style === "v4" ? "v4-dark" : "v4-tajweed-dark";
  return Platform.OS === "ios" ? "qcf2" : style;
}

/** Android registers each V4 palette separately. Only these pairs have identical page glyphs and Tajweed settings. */
export function alternatePagePalette(style: QuranPageFontStyle): QuranPageFontStyle | null {
  if (Platform.OS !== "android") return null;
  switch (style) {
    case "v4":
      return "v4-dark";
    case "v4-dark":
      return "v4";
    case "v4-tajweed":
      return "v4-tajweed-dark";
    case "v4-tajweed-dark":
      return "v4-tajweed";
    case "qcf2":
      return null;
  }
}
