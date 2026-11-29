/** Public inputs of the bundled Zayt artboard. The authoring script reads this same contract. */
export const ZAYT_MACHINE = "Zayt";
export const REQUEST_FRAME = "requestFrame";
export const FRAME_READY = "frameReady";
export const POSTURES = { rest: 0, warm: 1, wave: 2, eager: 3, sit: 4, shimmer: 5, milestone: 6 } as const;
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
export const TRICK_MS = 1080;
/** 5.9: tiers with their own trick and scene prop; later tiers keep tier 8's and add sparkle colors. */
export const ZAYT_GROWTH_TIERS = TRICKS.length;
export const FIDGETS = ["blink", "lookLeft", "lookRight", "leafRustle"] as const;

function level(value: number | undefined, fallback: number, max: number) {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(fallback, Math.min(max, Math.floor(value)))
    : fallback;
}

/** Engagement owns selection and lifetime progress. Only the chosen moment is presented here. */
export function zaytMoment(animation: ZaytMoment, firstWeekDay?: number, lifetimeTier?: number) {
  const { ms, pose } = MOMENTS[animation];
  const tier = level(lifetimeTier, 0, Number.MAX_SAFE_INTEGER);
  const trick = animation === "A07" || animation === "A15" ? TRICKS[Math.min(tier, TRICKS.length) - 1] : undefined;
  const trigger =
    animation === "A20" ? `A20_${level(firstWeekDay, 1, 6)}` : trick ? `${animation}_${trick}` : animation;
  // Walk the continuous warm-light palette by a golden-ratio step for every tier after eight.
  const sparkle = tier > 8 ? 1 + (((tier - 9) * 0.61803398875) % 1) * 4 : 0;
  return { trigger, pose, ms: ms + (trick ? TRICK_MS : 0), sparkle };
}
