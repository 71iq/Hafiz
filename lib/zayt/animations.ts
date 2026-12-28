import type { PlatformOSType } from "react-native";
import type { ThemePalette } from "@/lib/settings/context";
import { GROWTH, POSTERS, STILLS } from "./stills";
import { firstWeekPose, MOMENTS, type ZaytMoment, type ZaytPose } from "./machine";

export type ZaytTier = keyof typeof STILLS;
/** The moments the in-app Rive surface plays (lib/zayt/machine.ts). */
export type ZaytSmallAnimation = ZaytMoment;
export type ZaytGrowthTier = keyof typeof GROWTH;
export type ZaytTheme = ThemePalette | "light";
type Lighting = "light" | "beige" | "dark" | "amoled";
type Asset = Readonly<{ shared: number }> | Readonly<Record<Lighting, number>>;

/**
 * What a ZaytAnimation shows: a moment the Rive surface plays once (an event), or a pose it holds with
 * idle fidgets. The engagement model owns the choice, the first-week level and the lifetime tier.
 */
export type ZaytRequest = Readonly<{
  tier: "S" | "M";
  animation: ZaytMoment | ZaytPose;
  firstWeekDay?: number;
  lifetimeTier?: number;
}>;

export function assetFor(asset: Asset, theme: ZaytTheme | boolean): number {
  if ("shared" in asset) return asset.shared;
  if (typeof theme === "boolean") return theme ? asset.dark : asset.light;
  return asset[theme === "white" ? "light" : theme];
}

export function zaytRestPose(tier: ZaytTier): number {
  return STILLS[tier].rest.shared;
}

export function isZaytPose(name: ZaytRequest["animation"]): name is ZaytPose {
  return !(name in MOMENTS);
}

/** Keep the pose recognizable when motion is disabled or a clip has already played. */
export function zaytPoseStill(tier: "S" | "M", pose: ZaytPose, theme: ZaytTheme | boolean): number {
  // Home-only expressions share their small render in a larger preview.
  const available: Partial<Record<ZaytPose, Asset>> = STILLS[tier];
  return assetFor(available[pose] ?? STILLS.S[pose], theme);
}

const firstWeekPosters: Partial<Record<number, number>> = {
  1: require("../../assets/zayt/S/first_week_1.webp") as number,
  4: require("../../assets/zayt/S/first_week_4.webp") as number,
  5: require("../../assets/zayt/S/first_week_5.webp") as number,
  6: require("../../assets/zayt/S/first_week_6.webp") as number,
};

/**
 * The poster for a request: a pose's still, or a moment's poster, which conveys the event where
 * the surface cannot play it (reduced motion, iOS, a missing player, a moment already shown).
 */
export function zaytPoster(
  tier: "S" | "M",
  animation: ZaytRequest["animation"],
  theme: ZaytTheme | boolean,
  firstWeekDay?: number,
): number {
  if (isZaytPose(animation)) return zaytPoseStill(tier, animation, theme);
  const gesture = animation === "A20" && firstWeekDay ? firstWeekPosters[firstWeekDay] : undefined;
  if (gesture !== undefined) return gesture;
  const first = firstWeekPose(animation, firstWeekDay);
  if (first) return zaytPoseStill(tier, first, theme);
  const posters: Partial<Record<ZaytMoment, Asset>> = POSTERS[tier];
  const poster = posters[animation];
  return poster ? assetFor(poster, theme) : zaytPoseStill(tier, MOMENTS[animation].pose, theme);
}

export function zaytGrowth(tier: ZaytGrowthTier, theme: ZaytTheme) {
  const { trick, prop } = GROWTH[tier];
  return { animation: trick, prop: assetFor(prop, theme) };
}

export function zaytWidth(_tier: ZaytTier, height: number): number {
  return Math.round(height * 0.8);
}

/** The smallest touch target for a Zayt control, matching the 44 pt controls beside it. */
const ZAYT_MIN_TOUCH = 44;

/**
 * How far a Zayt control reaches past the art on each side so the target is at least 44 x 44 pt.
 * Insets rather than hitSlop, because the web ignores hitSlop. Home's 40 pt Zayt is only 32 pt wide.
 */
export function zaytTouchOutset(width: number, height: number): { x: number; y: number } {
  return { x: Math.max(0, (ZAYT_MIN_TOUCH - width) / 2), y: Math.max(0, (ZAYT_MIN_TOUCH - height) / 2) };
}

/** The shared native player also builds for iOS. Spec 5.8 requires a device pass before enabling it there. */
export function zaytMotionAllowed(os: PlatformOSType): boolean {
  return os === "web" || os === "android";
}
