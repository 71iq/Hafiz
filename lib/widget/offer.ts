import { widgetPlatform } from "@/lib/widget/platform";

/**
 * 4.9: whether this device can take the session-end widget offer at all: Android where the launcher
 * can show the add dialog, with no widget placed. The ladder (lib/widget/settings.ts
 * widgetOfferRung) and the D-55 queue decide when it shows.
 */
export async function widgetPinAvailable(): Promise<boolean> {
  if (!widgetPlatform.supported) return false;
  if (!(await widgetPlatform.canRequestPin())) return false;
  const placement = await widgetPlatform.getPlacement();
  return placement.small === 0 && placement.medium === 0;
}
