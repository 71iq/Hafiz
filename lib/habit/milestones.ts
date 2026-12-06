/** STR-23: quiet milestones. Day 40 is included for its cultural weight; 250 and 300 fill the long gap before 365 (engagement 2.4). */
const FIXED_MILESTONES = [3, 7, 14, 30, 40, 50, 100, 200, 250, 300, 365] as const;

export function isStreakMilestone(length: number): boolean {
  if ((FIXED_MILESTONES as readonly number[]).includes(length)) return true;
  return length > 365 && length % 100 === 0;
}

export function nextStreakMilestone(length: number): number {
  const fixed = FIXED_MILESTONES.find((milestone) => milestone > length);
  if (fixed !== undefined) return fixed;
  return (Math.floor(length / 100) + 1) * 100;
}

/** STR-24: the streak icon changes at these lengths. Tier 0 is below the first threshold. */
const STREAK_TIER_THRESHOLDS = [7, 14, 30, 50, 100, 365] as const;

export function streakTier(length: number): number {
  return STREAK_TIER_THRESHOLDS.filter((threshold) => length >= threshold).length;
}

/** The eve of a new tier: tomorrow's wird reaches the next threshold. */
export function isEveOfStreakTier(length: number): boolean {
  return (STREAK_TIER_THRESHOLDS as readonly number[]).includes(length + 1);
}

/** STR-19: Duolingo's streak goal options. */
export const STREAK_GOAL_OPTIONS = [7, 14, 30, 50] as const;

