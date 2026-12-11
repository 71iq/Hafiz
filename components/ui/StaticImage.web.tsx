import { Image as RNImage, type ImageSourcePropType, type ImageStyle, type StyleProp } from "react-native";

export type StaticImageProps = {
  source: ImageSourcePropType;
  style?: StyleProp<ImageStyle>;
  contentFit?: "contain" | "cover" | "fill" | "none" | "scale-down";
  placeholder?: unknown;
  placeholderContentFit?: string;
  transition?: unknown;
  alt?: string;
  testID?: string;
  accessible?: boolean;
  accessibilityElementsHidden?: boolean;
  importantForAccessibility?: "auto" | "yes" | "no" | "no-hide-descendants";
  "aria-hidden"?: boolean;
  onDisplay?: () => void;
  onLoad?: () => void;
  onError?: () => void;
};

/**
 * Web renders static PNG/WebP posters and props with React Native Web's built-in <img> so
 * expo-image (33 KB) stays out of the shared web bundle while native keeps expo-image placeholders.
 */
export function StaticImage({
  source,
  style,
  contentFit = "contain",
  alt,
  testID,
  accessible,
  accessibilityElementsHidden,
  importantForAccessibility,
  "aria-hidden": ariaHidden,
  onLoad,
  onError,
}: StaticImageProps) {
  const resizeMode =
    contentFit === "cover" ? "cover" : contentFit === "fill" ? "stretch" : contentFit === "none" ? "center" : "contain";
  return (
    <RNImage
      source={source}
      style={style}
      resizeMode={resizeMode}
      alt={alt}
      testID={testID}
      accessible={accessible}
      accessibilityElementsHidden={accessibilityElementsHidden}
      importantForAccessibility={importantForAccessibility}
      aria-hidden={ariaHidden}
      onLoad={onLoad}
      onError={onError}
    />
  );
}
