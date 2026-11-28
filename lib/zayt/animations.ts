import type { PlatformOSType } from "react-native";
import type { ThemePalette } from "@/lib/settings/context";
import { CLIPS, FIRST_WEEK, GROWTH, STILLS } from "./assets";

export { TRANSITIONS as ZAYT_TRANSITIONS } from "./assets";
export type ZaytTier = keyof typeof CLIPS;
export type ZaytSmallAnimation = keyof typeof CLIPS.S;
export type ZaytMediumAnimation = keyof typeof CLIPS.M;
export type ZaytWeekLevel = keyof typeof FIRST_WEEK;
export type ZaytGrowthTier = keyof typeof GROWTH;
export type ZaytStillName = keyof typeof STILLS.S;
export type ZaytTheme = ThemePalette | "light";
type Lighting = "light" | "beige" | "dark" | "amoled";
type Asset = Readonly<{ shared: number }> | Readonly<Record<Lighting, number>>;

export type ZaytClip = Readonly<{ animated: number; poster: number; start: number }>;
export type ZaytClipRequest =
  | Readonly<{ tier: "S"; animation: ZaytSmallAnimation; level?: ZaytWeekLevel }>
  | Readonly<{ tier: "M"; animation: ZaytMediumAnimation }>
  | Readonly<{ tier: "L"; animation: keyof typeof CLIPS.L }>;

function assetFor(asset: Asset, theme: ZaytTheme | boolean): number {
  if ("shared" in asset) return asset.shared;
  if (typeof theme === "boolean") return theme ? asset.dark : asset.light;
  return asset[theme === "white" ? "light" : theme];
}

/** Every clip starts and finishes on A01. The still conveys the event under reduced motion. */
export function zaytClip(request: ZaytClipRequest, theme: ZaytTheme | boolean): ZaytClip {
  const clip =
    request.tier === "S"
      ? CLIPS.S[request.animation]
      : request.tier === "M"
        ? CLIPS.M[request.animation]
        : CLIPS.L[request.animation];
  const motion = request.tier === "S" && request.animation === "A20" ? FIRST_WEEK[request.level ?? 1] : clip.motion;
  return { animated: assetFor(motion, theme), poster: assetFor(clip.poster, theme), start: zaytRestPose(request.tier) };
}

export function zaytRestPose(tier: ZaytTier): number {
  return STILLS[tier].rest.shared;
}

export function zaytStillPose(name: ZaytStillName, theme: ZaytTheme): number {
  return assetFor(STILLS.S[name], theme);
}

export function zaytGrowth(tier: ZaytGrowthTier, theme: ZaytTheme) {
  const { trick, prop } = GROWTH[tier];
  return { animation: trick, prop: assetFor(prop, theme) };
}

export function zaytWidth(_tier: ZaytTier, height: number): number {
  return Math.round(height * 0.8);
}

/** Preserve the app's established playback gate. iOS uses the static event artwork. */
export function zaytMotionAllowed(os: PlatformOSType): boolean {
  return os === "web" || os === "android";
}
