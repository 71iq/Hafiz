import { Platform, type TextStyle, type ViewStyle } from "react-native";

/**
 * Typed RN-Web CSS properties that React Native's core ViewStyle/TextStyle omit.
 * Centralizing the web cast here removes scattered `as any` and `@ts-ignore`
 * suppressions across components while keeping compile-time checking of values.
 */
export type WebViewCssProperties = Readonly<{
  position?: ViewStyle["position"] | "fixed" | "sticky";
  backdropFilter?: string;
  WebkitBackdropFilter?: string;
  cursor?: "auto" | "default" | "pointer" | "grab" | "grabbing" | "text" | "not-allowed";
  userSelect?: "none" | "text" | "auto" | "all";
  touchAction?: "none" | "auto" | "pan-x" | "pan-y" | "manipulation";
  outlineStyle?: "none" | "solid" | "auto";
  direction?: "ltr" | "rtl";
  pointerEvents?: "auto" | "none" | "box-none" | "box-only";
  whiteSpace?: "normal" | "nowrap" | "pre" | "pre-wrap";
}>;

export type WebTextCssProperties = Readonly<{
  userSelect?: "none" | "text" | "auto" | "all";
  whiteSpace?: "normal" | "nowrap" | "pre" | "pre-wrap";
  fontPalette?: string;
  cursor?: "auto" | "default" | "pointer" | "text";
  outlineStyle?: "none" | "solid" | "auto";
}>;

export type WebElementProps = Readonly<{
  dataSet?: Record<string, string>;
  selectable?: boolean;
  onContextMenu?: (event: { preventDefault?: () => void }) => void;
  onMouseDown?: (event: { preventDefault?: () => void }) => void;
  onPointerDown?: (event: { stopPropagation?: () => void }) => void;
  onPointerMove?: (event: { stopPropagation?: () => void }) => void;
  onPointerUp?: (event: { stopPropagation?: () => void }) => void;
  onTouchStart?: (event: { stopPropagation?: () => void }) => void;
  onTouchMove?: (event: { stopPropagation?: () => void }) => void;
  onTouchEnd?: (event: { stopPropagation?: () => void; preventDefault?: () => void }) => void;
}>;

/** `fixed` on web so floating bars track the viewport; `absolute` on native. */
export const WEB_FIXED_POSITION: ViewStyle["position"] =
  Platform.OS === "web" ? ("fixed" as unknown as ViewStyle["position"]) : "absolute";

/** Returns typed web-only ViewStyle properties on web, or `null` on native. */
export function webViewStyle(styles: WebViewCssProperties): ViewStyle | null {
  return Platform.OS === "web" ? (styles as unknown as ViewStyle) : null;
}

/** Returns typed web-only TextStyle properties on web, or `null` on native. */
export function webTextStyle(styles: WebTextCssProperties): TextStyle | null {
  return Platform.OS === "web" ? (styles as unknown as TextStyle) : null;
}

/** Standard frosted-glass backdrop blur on web, or `null` on native. */
export function webBackdropBlur(px: number, extra?: WebViewCssProperties): ViewStyle | null {
  if (Platform.OS !== "web") return null;
  const blur = `blur(${px}px)`;
  return {
    backdropFilter: blur,
    WebkitBackdropFilter: blur,
    ...extra,
  } as unknown as ViewStyle;
}

/** Returns RN-Web DOM/dataset/event props on web, or an empty object on native. */
export function webProps(props: WebElementProps): Record<string, unknown> {
  return Platform.OS === "web" ? (props as Record<string, unknown>) : {};
}
