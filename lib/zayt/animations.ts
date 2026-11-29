import type { PlatformOSType } from "react-native";
import type { ThemePalette } from "@/lib/settings/context";
import { CLIPS, FIRST_WEEK, GROWTH, STILLS } from "./assets";
import { MOMENTS, type ZaytMoment, type ZaytPose } from "./machine";

export { TRANSITIONS as ZAYT_TRANSITIONS } from "./assets";
export type ZaytTier = keyof typeof CLIPS;
/** The moments the in-app Rive surface plays (lib/zayt/machine.ts). */
export type ZaytSmallAnimation = ZaytMoment;
export type ZaytMediumAnimation = ZaytMoment;
export type ZaytWeekLevel = keyof typeof FIRST_WEEK;
export type ZaytGrowthTier = keyof typeof GROWTH;
export type ZaytStillName = keyof typeof STILLS.S;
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

export type ZaytClip = Readonly<{ animated: number; poster: number; start: number }>;
/** A prerendered v5 clip from the render catalog (gallery and review tools). */
export type ZaytClipRequest =
  | Readonly<{ tier: "S"; animation: keyof typeof CLIPS.S; level?: ZaytWeekLevel }>
  | Readonly<{ tier: "M"; animation: keyof typeof CLIPS.M }>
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

export function isZaytPose(name: ZaytRequest["animation"]): name is ZaytPose {
  return !(name in MOMENTS);
}

/** The medium renders hold fewer poses; each missing one takes the nearest medium still. */
export const MEDIUM_POSE: Readonly<Record<ZaytPose, keyof typeof STILLS.M>> = {
  rest: "rest",
  warm: "warm",
  wave: "wave",
  eager: "warm",
  sit: "rest",
  shimmer: "shimmer",
  milestone: "glow",
};

/** The v5 still for a Rive posture at a tier, in the theme's light. */
export function zaytPoseStill(tier: "S" | "M", pose: ZaytPose, theme: ZaytTheme | boolean): number {
  return tier === "M" ? assetFor(STILLS.M[MEDIUM_POSE[pose]], theme) : assetFor(STILLS.S[pose], theme);
}

/**
 * The poster for a request: a pose's still, or a moment's v5 poster, which conveys the event where
 * the surface cannot play it (reduced motion, iOS, a missing player, a moment already shown).
 */
export function zaytPoster(tier: "S" | "M", animation: ZaytRequest["animation"], theme: ZaytTheme | boolean): number {
  if (isZaytPose(animation)) return zaytPoseStill(tier, animation, theme);
  const clips: Readonly<Record<string, { poster: Asset }>> = CLIPS[tier];
  const clip = clips[animation];
  return clip ? assetFor(clip.poster, theme) : zaytPoseStill(tier, MOMENTS[animation].pose, theme);
}

export function zaytGrowth(tier: ZaytGrowthTier, theme: ZaytTheme) {
  const { trick, prop } = GROWTH[tier];
  return { animation: trick, prop: assetFor(prop, theme) };
}

export function zaytWidth(_tier: ZaytTier, height: number): number {
  return Math.round(height * 0.8);
}

/** The smallest touch target for a Zayt control, matching the 44 pt controls beside it. */
export const ZAYT_MIN_TOUCH = 44;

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
