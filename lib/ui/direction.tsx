import React, { createContext, useContext } from "react";
import { I18nManager, Platform, type TextStyle, type ViewStyle } from "react-native";

export type Direction = "ltr" | "rtl";

const DirectionContext = createContext<Direction>(I18nManager.isRTL ? "rtl" : "ltr");

export function DirectionProvider({
  dir,
  children,
}: {
  dir: Direction;
  children: React.ReactNode;
}) {
  return <DirectionContext.Provider value={dir}>{children}</DirectionContext.Provider>;
}

export function useUIDirection(explicitDir?: Direction): Direction {
  const contextDir = useContext(DirectionContext);
  return explicitDir ?? contextDir;
}

export function textAlignForDirection(dir: Direction, align: "start" | "center" | "end" = "start") {
  if (align === "center") return "center";
  if (align === "end") return dir === "rtl" ? "left" : "right";
  return dir === "rtl" ? "right" : "left";
}

type DirectionInput = Direction | boolean | undefined;

function isRtl(dir: DirectionInput): boolean {
  return dir === true || dir === "rtl";
}

/**
 * Text style that aligns to the reading start. React Native's native text layout treats textAlign
 * "left"/"right" as start/end once a text's layout direction is RTL, while web keeps them physical,
 * so the web-style `isRTL ? "right" : "left"` drew Arabic labels on the left on Android whenever
 * an ancestor set `direction: "rtl"`. Native pins the text's own direction and aligns to its start;
 * web keeps the physical side.
 */
export function textStartStyle(dir: DirectionInput): TextStyle {
  const rtl = isRtl(dir);
  if (Platform.OS === "web") return { textAlign: rtl ? "right" : "left" };
  return { direction: rtl ? "rtl" : "ltr", textAlign: "left" };
}

/**
 * Start alignment for a TextInput. Unlike Text, a native TextInput maps textAlign "left"/"right" to
 * physical sides whatever its direction, so the textStartStyle form left Arabic placeholders and
 * typing on the left. Inputs use the physical side on every platform.
 */
export function inputTextStartStyle(dir: DirectionInput): TextStyle {
  const rtl = isRtl(dir);
  return { textAlign: rtl ? "right" : "left", writingDirection: rtl ? "rtl" : "ltr" };
}

/** Text style that aligns to the reading end; see textStartStyle. */
export function textEndStyle(dir: DirectionInput): TextStyle {
  const rtl = isRtl(dir);
  if (Platform.OS === "web") return { textAlign: rtl ? "left" : "right" };
  return { direction: rtl ? "rtl" : "ltr", textAlign: "right" };
}

/** Start, center or end alignment as a style; see textStartStyle for why native pins direction. */
export function textAlignStyle(dir: DirectionInput, align: "start" | "center" | "end" = "start"): TextStyle {
  if (align === "center") return { textAlign: "center" };
  return align === "end" ? textEndStyle(dir) : textStartStyle(dir);
}

const MANROPE_FONT = {
  regular: "Manrope_400Regular",
  medium: "Manrope_500Medium",
  semibold: "Manrope_600SemiBold",
  bold: "Manrope_700Bold",
} as const;

export type ManropeWeight = keyof typeof MANROPE_FONT;

/** Manrope typography style, with optional reading-direction alignment, line height, and color. */
export function manropeStyle(
  fontSize: number,
  weight: ManropeWeight = "regular",
  options?: {
    dir?: DirectionInput;
    align?: "start" | "center" | "end" | "none";
    lineHeight?: number;
    color?: string;
    input?: boolean;
  },
): TextStyle {
  const style: TextStyle = { fontFamily: MANROPE_FONT[weight], fontSize };
  if (options?.lineHeight !== undefined) style.lineHeight = options.lineHeight;
  if (options?.color !== undefined) style.color = options.color;
  if (options?.dir !== undefined) {
    const rtl = isRtl(options.dir);
    if (options.align !== "none") {
      Object.assign(style, options.input ? inputTextStartStyle(rtl) : textAlignStyle(rtl, options.align ?? "start"));
    }
    style.writingDirection = rtl ? "rtl" : "ltr";
  } else if (options?.align === "center") {
    style.textAlign = "center";
  }
  return style;
}

/** Reading-start text alignment paired with writingDirection for React Native Text elements. */
export function rtlTextStyle(dir: DirectionInput): TextStyle {
  const rtl = isRtl(dir);
  return { ...textStartStyle(rtl), writingDirection: rtl ? "rtl" : "ltr" };
}

/** Physical LTR container with RTL row mirroring so rows never double-flip under an RTL ancestor. */
export function mirroredRowStyle(dir: DirectionInput): ViewStyle {
  return { direction: "ltr", flexDirection: isRtl(dir) ? "row-reverse" : "row" };
}
