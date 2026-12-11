/**
 * Web registers page fonts directly via the native FontFace API with `display: "swap"` so
 * expo-font (9.6 KB), fontfaceobserver (4.4 KB), and expo-asset (7.9 KB) stay out of web bundles.
 */
export async function registerFont(name: string, asset: string | number): Promise<void> {
  if (typeof document === "undefined") return;
  if (typeof asset !== "string") {
    throw new Error("Expected a web font URL string");
  }
  if (/[\u0000-\u001F\u007F]/.test(asset)) {
    throw new Error("Invalid font asset URI");
  }
  const fontFace = new FontFace(name, `url(${JSON.stringify(asset)})`, { display: "swap" });
  (document.fonts as unknown as { add(font: FontFace): void }).add(fontFace);
  await fontFace.load();
}
