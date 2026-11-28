import type { PlatformOSType } from "react-native";
import { type ZaytMoment, type ZaytPose } from "./machine";

export type ZaytSmallAnimation = ZaytMoment;
export type ZaytMediumAnimation = ZaytMoment;
export type ZaytTier = "S" | "M";
export type ZaytClipRequest = Readonly<{
  tier: ZaytTier;
  animation: ZaytMoment | ZaytPose;
  firstWeekDay?: number;
  lifetimeTier?: number;
}>;

const REST = {
  S: require("../../assets/zayt/S/A01_rest_pose.webp"),
  M: require("../../assets/zayt/M/A01_rest_pose.webp"),
};
const WARM = {
  S: require("../../assets/zayt/S/warm_smile_poster.webp"),
  M: require("../../assets/zayt/M/warm_smile_poster.webp"),
};
const GLOW = {
  S: require("../../assets/zayt/S/A07_milestone_glow_poster.webp"),
  M: require("../../assets/zayt/M/A15_juz_light_poster.webp"),
};

export function zaytRestPose(tier: ZaytTier): number {
  return REST[tier];
}
export function zaytPoster(tier: ZaytTier, pose: ZaytPose): number {
  switch (pose) {
    case "rest":
      return REST[tier];
    case "wave":
      return require("../../assets/zayt/wave.png");
    case "eager":
      return require("../../assets/zayt/eager.png");
    case "sit":
      return require("../../assets/zayt/S/A11_rest_sit_poster.webp");
    case "milestone":
      return GLOW[tier];
    case "warm":
    case "shimmer":
      return WARM[tier];
  }
}
export function zaytWidth(tier: ZaytTier, height: number): number {
  return Math.round(tier === "S" ? (height * 172) / 216 : (height * 308) / 384);
}

/** The shared native player also builds for iOS. Spec 5.8 requires a device pass before enabling it there. */
export function zaytMotionAllowed(os: PlatformOSType): boolean {
  return os === "web" || os === "android";
}
