/** The default timeline and state machine of a bundled v5 performance. */
export const ZAYT_MACHINE = "Zayt";
export const POSTURES = {
  rest: 0,
  warm: 1,
  wave: 2,
  eager: 3,
  sit: 4,
  shimmer: 5,
  milestone: 6,
  attentive: 7,
  focused: 8,
  sleepy: 9,
  content: 10,
  worried: 11,
  anxious: 12,
  panicked: 13,
  hopeful: 14,
  curious: 15,
  bashful: 16,
  balance: 17,
  proud: 18,
  cherish: 19,
  wistful: 20,
  startled: 21,
  flustered: 22,
  playful: 23,
  droopy: 24,
  peeking: 25,
  uneasy: 26,
  hourglass: 27,
  braced: 28,
  jolted: 29,
  dashing: 30,
  frazzled: 31,
} as const;
export type ZaytPose = keyof typeof POSTURES;

export const MOMENTS = {
  A04: { ms: 2000, pose: "warm" },
  A06: { ms: 1600, pose: "shimmer" },
  A06b: { ms: 1650, pose: "shimmer" },
  A06c: { ms: 1850, pose: "shimmer" },
  A07: { ms: 3000, pose: "milestone" },
  A08: { ms: 2000, pose: "warm" },
  A08s: { ms: 2200, pose: "warm" },
  A10: { ms: 2000, pose: "warm" },
  A11: { ms: 2200, pose: "sit" },
  A15: { ms: 4000, pose: "milestone" },
  A17: { ms: 1000, pose: "warm" },
  A20: { ms: 1750, pose: "shimmer" },
  A21: { ms: 2600, pose: "warm" },
} as const satisfies Record<string, { ms: number; pose: ZaytPose }>;
export type ZaytMoment = keyof typeof MOMENTS;
export const TRICKS = [
  "hop",
  "spin",
  "doubleFlick",
  "twigTwirl",
  "cartwheel",
  "float",
  "leafSalute",
  "splashCrown",
] as const;
const TRICK_MS = 1080;
/** 5.9: tiers with their own trick and scene prop; later tiers keep tier 8's and add sparkle colors. */
export const ZAYT_GROWTH_TIERS = TRICKS.length;

function level(value: number | undefined, fallback: number, max: number) {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(fallback, Math.min(max, Math.floor(value)))
    : fallback;
}

/** The hold and the reduced-motion poster must tell the same part of the story. */
export function firstWeekPose(animation: ZaytMoment, day?: number): ZaytPose | null {
  if (animation === "A20" && day === 2) return "balance";
  if (animation === "A07" && day === 7) return "cherish";
  return null;
}

/** Engagement owns selection and lifetime progress. Only the chosen moment is presented here. */
export function zaytMoment(animation: ZaytMoment, firstWeekDay?: number, lifetimeTier?: number) {
  const { ms } = MOMENTS[animation];
  const pose = firstWeekPose(animation, firstWeekDay) ?? MOMENTS[animation].pose;
  const tier = level(lifetimeTier, 0, Number.MAX_SAFE_INTEGER);
  const trick = animation === "A07" || animation === "A15" ? TRICKS[Math.min(tier, TRICKS.length) - 1] : undefined;
  const clip =
    animation === "A07" && firstWeekDay === 7
      ? "A07week"
      : animation === "A20"
        ? `A20_${level(firstWeekDay, 1, 6)}`
        : animation;
  const trigger = trick ? `${clip}_${trick}` : clip;
  const growthClip = trick ? `G0${Math.min(tier, TRICKS.length)}` : null;
  // Walk the continuous warm-light palette by a golden-ratio step for every tier after eight.
  const sparkle = tier > 8 ? 1 + (((tier - 9) * 0.61803398875) % 1) * 4 : 0;
  return { clip, growthClip, trigger, pose, ms: ms + (trick ? TRICK_MS : 0), sparkle };
}
