import type { RefObject } from "react";
import type { View } from "react-native";

/**
 * 6.9 share card on web: no image. The card is shared as text (Web Share, else the clipboard), so
 * the web bundle carries no capture library.
 */
export async function shareCardImage(_view: RefObject<View | null>, _dialogTitle: string): Promise<boolean> {
  return false;
}
