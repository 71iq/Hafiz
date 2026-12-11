// Web loads UI fonts via FontFace in ui-fonts.web.ts without bundling expo-font.
export function loadNativeFonts(_fonts: Record<string, unknown>): Promise<void> {
  return Promise.resolve();
}
