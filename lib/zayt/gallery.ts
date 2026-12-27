// Studio WebPs are for the offline review gallery. Only the stills and Rive files ship in Hafiz.
import { CLIPS, FIRST_WEEK } from "./assets";
import { assetFor, type ZaytTheme } from "./animations";

// The v5 movies start and end on their own original A01, independent of the app rig.
const galleryRest = {
  S: require("../../zayt/animations/S/A01_rest_pose.webp") as number,
  M: require("../../zayt/animations/M/A01_rest_pose.webp") as number,
  L: require("../../zayt/animations/L/A01_rest_pose.webp") as number,
};

type ZaytWeekLevel = keyof typeof FIRST_WEEK;
type ZaytClip = Readonly<{ animated: number; poster: number; start: number }>;
/** A prerendered v5 clip from the render catalog (gallery and review tools). */
type ZaytClipRequest =
  | Readonly<{ tier: "S"; animation: keyof typeof CLIPS.S; level?: ZaytWeekLevel }>
  | Readonly<{ tier: "M"; animation: keyof typeof CLIPS.M }>
  | Readonly<{ tier: "L"; animation: keyof typeof CLIPS.L }>;

/** Every clip starts and finishes on A01. The still conveys the event under reduced motion. */
export function zaytClip(request: ZaytClipRequest, theme: ZaytTheme | boolean): ZaytClip {
  const clip =
    request.tier === "S"
      ? CLIPS.S[request.animation]
      : request.tier === "M"
        ? CLIPS.M[request.animation]
        : CLIPS.L[request.animation];
  const motion = request.tier === "S" && request.animation === "A20" ? FIRST_WEEK[request.level ?? 1] : clip.motion;
  return { animated: assetFor(motion, theme), poster: assetFor(clip.poster, theme), start: galleryRest[request.tier] };
}
