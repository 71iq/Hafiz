import { z } from "zod";
import { parseJsonRecord as parsePayload } from "@/lib/serialization/json-record";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import type { AchievementUnlock } from "@/lib/achievements/types";

// Remote profile rows. Nulls keep their existing fallbacks, but a wrong type is rejected so the screen
// shows its error state instead of undefined or NaN.
const count = z
  .number()
  .finite()
  .nullish()
  .transform((value) => value ?? 0);
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

const publicProfileRow = z.object({
  id: z.string(),
  username: z.string(),
  display_name: optionalText,
  avatar_url: optionalText,
  bio: optionalText,
  country: optionalText,
});
const surahProgressRow = z.object({ surah: z.number().int(), total_cards: count, memorized_cards: count });
const achievementUnlockRow = z.object({
  achievement_id: z.string(),
  unlocked_at: z.string(),
  public_payload: z.unknown(),
});

const rowList = <T extends z.core.$ZodType>(row: T) =>
  z
    .array(row)
    .nullish()
    .transform((rows) => rows ?? []);

const parsePublicProfileRow = (input: unknown) => publicProfileRow.nullish().parse(input) ?? null;
const parseSurahProgressRows = (input: unknown) => rowList(surahProgressRow).parse(input);
const parseAchievementUnlockRows = (input: unknown) => rowList(achievementUnlockRow).parse(input);

/**
 * Profile reads for other people. Since the learning-and-consistency migration only identity is
 * public; streak and juz completions come from get_profile_summary (lib/profile/privacy.ts) when the
 * person shared them. Totals, scores and the public leaderboards were retired (spec 5.6, SOC-01).
 */
export type PublicProfile = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  country: string | null;
};

export type PublicSurahProgressRow = {
  surah: number;
  totalCards: number;
  memorized: number;
};

const PROFILE_COLUMNS = "id, username, display_name, avatar_url, bio, country";
const inFlightProfiles = new Map<string, Promise<PublicProfile | null>>();
const inFlightAchievements = new Map<string, Promise<AchievementUnlock[]>>();
const inFlightSurahProgress = new Map<string, Promise<PublicSurahProgressRow[]>>();

function coalesceByUserId<T>(
  map: Map<string, Promise<T>>,
  userId: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = map.get(userId);
  if (existing) return existing;
  const promise = run().finally(() => {
    if (map.get(userId) === promise) map.delete(userId);
  });
  map.set(userId, promise);
  return promise;
}

/** Public identity for a profile page. */
export async function fetchPublicProfile(userId: string): Promise<PublicProfile | null> {
  if (!isSupabaseConfigured()) return null;

  return coalesceByUserId(inFlightProfiles, userId, async () => {
    const { data, error } = await supabase.from("profiles").select(PROFILE_COLUMNS).eq("id", userId).maybeSingle();

    if (error && isMissingOptionalProfileColumnError(error)) {
      const fallback = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url")
        .eq("id", userId)
        .maybeSingle();
      if (fallback.error) throw fallback.error;
      const row = parsePublicProfileRow(fallback.data);
      return row ? { ...row, bio: null, country: null } : null;
    }

    if (error) throw error;
    return parsePublicProfileRow(data);
  });
}

/** Badges this viewer may read: the owner's own, or what row-level security allows of another person's. */
export async function fetchPublicAchievementUnlocks(userId: string): Promise<AchievementUnlock[]> {
  if (!isSupabaseConfigured() || !userId) return [];

  return coalesceByUserId(inFlightAchievements, userId, async () => {
    const { data, error } = await supabase
      .from("achievement_unlocks")
      .select("achievement_id, unlocked_at, public_payload")
      .eq("user_id", userId)
      .order("unlocked_at", { ascending: false });

    if (error) throw error;
    return parseAchievementUnlockRows(data).map((row) => ({
      achievementId: row.achievement_id,
      unlockedAt: row.unlocked_at,
      seenAt: row.unlocked_at,
      localPayload: {},
      publicPayload: parsePayload(row.public_payload),
    }));
  });
}

/** The signed-in owner's server copy of their surah progress. Nobody else can read it. */
export async function fetchPublicSurahProgress(userId: string): Promise<PublicSurahProgressRow[]> {
  if (!isSupabaseConfigured() || !userId) return [];

  return coalesceByUserId(inFlightSurahProgress, userId, async () => {
    const { data, error } = await supabase
      .from("public_surah_progress")
      .select("surah, total_cards, memorized_cards")
      .eq("user_id", userId)
      .order("surah", { ascending: true });

    if (error) throw error;
    return parseSurahProgressRows(data).map((row) => ({
      surah: row.surah,
      totalCards: row.total_cards,
      memorized: row.memorized_cards,
    }));
  });
}

function isMissingOptionalProfileColumnError(
  error: { code?: string; message?: string; details?: string } | null,
): boolean {
  const message = `${error?.code ?? ""} ${error?.message ?? ""} ${error?.details ?? ""}`.toLowerCase();
  const referencesOptionalColumn = message.includes("bio") || message.includes("country");
  return (
    referencesOptionalColumn &&
    (message.includes("column") || message.includes("schema") || message.includes("pgrst204"))
  );
}
