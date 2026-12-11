import * as Font from "expo-font";

export function loadNativeFonts(fonts: Record<string, Font.FontSource>): Promise<void> {
  return Font.loadAsync(fonts);
}
