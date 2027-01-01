export type AchievementCategory =
  | "reviews"
  | "streaks"
  | "completion"
  | "notes"
  | "reflections"
  | "vocab"
  | "mutashabih";

type AchievementRarity = "common" | "uncommon" | "rare" | "epic" | "legendary";

type AchievementPayloadPolicy = {
  public: "none" | "summary";
  private: "none" | "summary";
};

export type AchievementDefinition = {
  id: string;
  titleKey: string;
  descriptionKey: string;
  category: AchievementCategory;
  icon: "book" | "calendar" | "check" | "flame" | "layers" | "message" | "note" | "sparkle" | "star" | "trophy";
  rarity: AchievementRarity;
  target: number;
  active: boolean;
  payloadPolicy: AchievementPayloadPolicy;
};

const publicSummary: AchievementPayloadPolicy = { public: "summary", private: "summary" };
const privateSummary: AchievementPayloadPolicy = { public: "none", private: "summary" };

type AchievementIcon = AchievementDefinition["icon"];

function achievement(
  id: string,
  category: AchievementCategory,
  icon: AchievementIcon,
  rarity: AchievementRarity,
  target = 1,
  opts?: { keyId?: string; payloadPolicy?: AchievementPayloadPolicy },
): AchievementDefinition {
  const keyId = opts?.keyId ?? id;
  return {
    id,
    titleKey: `achievement.${keyId}.title`,
    descriptionKey: `achievement.${keyId}.description`,
    category,
    icon,
    rarity,
    target,
    active: true,
    payloadPolicy: opts?.payloadPolicy ?? publicSummary,
  };
}

const juzAchievements: AchievementDefinition[] = Array.from({ length: 30 }, (_, i) => {
  const juz = i + 1;
  return achievement(
    `juz_${String(juz).padStart(2, "0")}_completed`,
    "completion",
    "layers",
    juz <= 3 ? "rare" : "epic",
    1,
    { keyId: "juz_completed" },
  );
});

const TIERED_RARITIES: readonly AchievementRarity[] = ["uncommon", "rare", "epic", "legendary"];

export const ACHIEVEMENTS: AchievementDefinition[] = [
  achievement("first_review", "reviews", "check", "common"),
  achievement("first_ayah_reviewed", "reviews", "book", "common"),
  achievement("first_deck_created", "reviews", "layers", "common"),
  ...[100, 500, 1000, 5000].map((target, i) => achievement(`reviews_${target}`, "reviews", "star", TIERED_RARITIES[i], target)),
  ...[3, 7, 30, 100].map((target, i) => achievement(`streak_${target}`, "streaks", "flame", TIERED_RARITIES[i], target)),
  achievement("streak_365", "streaks", "flame", "legendary", 365),
  achievement("first_surah_completed", "completion", "book", "rare"),
  achievement("first_juz_completed", "completion", "layers", "rare"),
  ...juzAchievements,
  achievement("five_juz_completed", "completion", "trophy", "epic", 5),
  achievement("ten_juz_completed", "completion", "trophy", "epic", 10),
  achievement("fifteen_juz_completed", "completion", "trophy", "legendary", 15),
  achievement("quran_complete", "completion", "sparkle", "legendary", 30),
  achievement("longest_ayah_reviewed", "reviews", "book", "rare"),
  achievement("first_private_note", "notes", "note", "common", 1, { payloadPolicy: privateSummary }),
  achievement("private_notes_10", "notes", "note", "uncommon", 10, { payloadPolicy: privateSummary }),
  achievement("first_public_reflection", "reflections", "message", "common"),
  achievement("public_reflections_10", "reflections", "message", "uncommon", 10),
  achievement("first_vocab_saved", "vocab", "star", "common"),
  achievement("first_mutashabih_pair", "mutashabih", "sparkle", "rare"),
];

const ACHIEVEMENT_BY_ID = new Map(ACHIEVEMENTS.map((achievement) => [achievement.id, achievement]));

export function getAchievementDefinition(id: string): AchievementDefinition | undefined {
  return ACHIEVEMENT_BY_ID.get(id);
}

/** The streak length a streak badge (streak_3 to streak_365) stands for, or null for any other badge. */
export function streakAchievementTarget(achievementId: string): number | null {
  const match = /^streak_(\d+)$/.exec(achievementId);
  return match ? Number(match[1]) : null;
}
