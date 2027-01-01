import { getAchievementDefinition } from "./catalog";
import type { AchievementUnlock } from "./types";

export type CelebrationTier = "toast" | "milestone" | "special";

export function celebrationTier(id: string): CelebrationTier {
  const badge = getAchievementDefinition(id);
  if (!badge) return "toast";
  switch (badge.category) {
    case "completion":
      return badge.target >= 5 ? "special" : "milestone";
    case "streaks":
      return badge.target >= 365 ? "special" : badge.target >= 30 ? "milestone" : "toast";
    case "reviews":
      return badge.target >= 1000 ? "milestone" : "toast";
    default:
      return "toast";
  }
}

export const JUZ_UNLOCK = /^juz_\d{2}_completed$/;

/** One headline for overlapping badges. Keep unrelated milestones for their own turn. */
export function nextCelebration(queue: readonly AchievementUnlock[]) {
  const first = queue.find((entry) => celebrationTier(entry.achievementId) !== "toast") ?? queue[0];
  if (!first) return null;
  const tier = celebrationTier(first.achievementId);
  const category = getAchievementDefinition(first.achievementId)?.category;
  const group = queue.filter(({ achievementId: id }) => {
    if (tier === "toast") return celebrationTier(id) === "toast";
    if (category === "reviews") return id.startsWith("reviews_");
    return getAchievementDefinition(id)?.category === category;
  });
  // A numbered juz takes precedence over "first juz" and "first surah". The cumulative
  // award takes precedence over all three, even when a backfill inserted many rows at once.
  const rank = ({ achievementId: id }: AchievementUnlock) =>
    JUZ_UNLOCK.test(id) ? 3 : id === "first_juz_completed" ? 2 : (getAchievementDefinition(id)?.target ?? 1);
  const unlock = tier === "toast" ? first : group.reduce((best, entry) => (rank(entry) > rank(best) ? entry : best));
  return {
    unlock,
    ids: group.map((entry) => entry.achievementId),
    juz: group.find((entry) => JUZ_UNLOCK.test(entry.achievementId)),
    moreCount: tier === "toast" ? group.length - 1 : 0,
  };
}
