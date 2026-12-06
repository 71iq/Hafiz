import type { RefObject } from "react";
import type { View } from "react-native";
import * as Sharing from "expo-sharing";

/**
 * 6.9 share card on Android and iOS: the rendered card as a PNG through the system share sheet.
 * Returns false when the image cannot be made here (a build without react-native-view-shot's native
 * module, or no share target), so the caller shares the same card as text instead.
 */
export async function shareCardImage(view: RefObject<View | null>, dialogTitle: string): Promise<boolean> {
  if (!view.current) return false;
  let uri: string;
  try {
    const { captureRef } = await import("react-native-view-shot");
    uri = await captureRef(view, { format: "png", quality: 1, result: "tmpfile" });
  } catch (error) {
    console.warn("[Share] The card image could not be made; sharing text instead:", error);
    return false;
  }
  if (!(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(uri, { mimeType: "image/png", dialogTitle, UTI: "public.png" });
  return true;
}
