import { parseJsonRecord } from "@/lib/serialization/json-record";
import { localDateOf } from "@/lib/habit/dates";
import { readHabitDays } from "@/lib/habit/queries";
import { readHabitSettings } from "@/lib/habit/settings";
import { longestStreak, toDayMap } from "@/lib/habit/streak";
import { loadJuzMap, loadSurahAyahCounts } from "@/lib/database/quran-metadata";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { enqueueSync } from "@/lib/database/sync-queue";
import { ACHIEVEMENTS, getAchievementDefinition, type AchievementDefinition } from "./catalog";
import type { AchievementEvent, AchievementProgress, AchievementUnlock } from "./types";

type UnlockRow = {
  achievement_id: string;
  unlocked_at: string;
  seen_at: string | null;
  local_payload: string;
  public_payload: string;
};

type ProgressRow = {
  achievement_id: string;
  current_value: number;
  target_value: number;
  payload: string;
};

/**
 * One transaction's executor with the progress rows and unlock ids as that transaction sees them.
 * A backfill recomputes every achievement, and most are unchanged. Comparing against these avoids
 * a write per achievement on each start and each graded review. It lives only for the transaction,
 * so a rollback discards it with the writes it describes.
 */
type AchievementScope = DatabaseExecutor & { progress: Map<string, ProgressRow>; unlocked: Set<string> };

async function achievementScope(db: DatabaseExecutor): Promise<AchievementScope> {
  const [progress, unlocked] = await Promise.all([
    db.getAllAsync<ProgressRow>(
      "SELECT achievement_id, current_value, target_value, payload FROM achievement_progress",
    ),
    db.getAllAsync<{ achievement_id: string }>("SELECT achievement_id FROM achievement_unlocks"),
  ]);
  return {
    execAsync: db.execAsync.bind(db),
    runAsync: db.runAsync.bind(db) as DatabaseExecutor["runAsync"],
    getFirstAsync: db.getFirstAsync.bind(db) as DatabaseExecutor["getFirstAsync"],
    getAllAsync: db.getAllAsync.bind(db) as DatabaseExecutor["getAllAsync"],
    progress: new Map(progress.map((row) => [row.achievement_id, row])),
    unlocked: new Set(unlocked.map((row) => row.achievement_id)),
  };
}

export type AchievementDashboardItem = AchievementDefinition & {
  unlockedAt: string | null;
  seenAt: string | null;
  localPayload: Record<string, unknown>;
  publicPayload: Record<string, unknown>;
  progress: AchievementProgress | null;
};

export type AchievementDashboard = {
  items: AchievementDashboardItem[];
  unlockedCount: number;
  totalCount: number;
  recentUnlocks: AchievementUnlock[];
};

type AchievementUnlockListener = (unlock: AchievementUnlock) => void;

const listeners = new Set<AchievementUnlockListener>();

export function subscribeAchievementUnlocks(listener: AchievementUnlockListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Unlocks committed by one transaction, published to listeners only after it commits. */
type UnlockSink = AchievementUnlock[] | null;

function publishUnlocks(unlocks: AchievementUnlock[]): void {
  for (const unlock of unlocks) {
    for (const listener of listeners) listener(unlock);
  }
}

/**
 * Record an event's progress and unlocks. Each unlock and its queued upload commit together, and
 * listeners hear about unlocks only after the transaction commits.
 */
export async function recordAchievementEvent(db: AppDatabase, event: AchievementEvent): Promise<void> {
  const unlocks: AchievementUnlock[] = [];
  await db.withTransactionAsync(async (tx) => applyAchievementEvent(await achievementScope(tx), event, unlocks));
  publishUnlocks(unlocks);
}

async function applyAchievementEvent(db: AchievementScope, event: AchievementEvent, notify: UnlockSink): Promise<void> {
  switch (event.type) {
    case "review_logged":
      await backfillReviewAchievements(db, notify);
      await backfillStreakAchievements(db, notify);
      await backfillCompletionAchievements(db, notify);
      break;
    case "deck_created":
      await upsertProgress(db, "first_deck_created", 1, 1, { deckId: event.deckId });
      await unlockAchievement(db, "first_deck_created", event.createdAt, { deckId: event.deckId }, { deckId: event.deckId }, notify);
      break;
    case "private_note_created":
      await backfillPrivateNoteAchievements(db, notify);
      break;
    case "public_reflection_created":
      await incrementProgress(db, "public_reflections_10", 1, 10, { reflectionId: event.reflectionId });
      await incrementProgress(db, "first_public_reflection", 1, 1, { reflectionId: event.reflectionId });
      await unlockAchievement(
        db,
        "first_public_reflection",
        event.createdAt,
        { reflectionId: event.reflectionId, surah: event.surah, ayahStart: event.ayahStart, ayahEnd: event.ayahEnd },
        { surah: event.surah, ayahStart: event.ayahStart, ayahEnd: event.ayahEnd },
        notify
      );
      await unlockIfProgressReached(db, "public_reflections_10", event.createdAt, notify);
      break;
    case "vocab_saved":
      // SPEC 3.6: only a word the user saves unlocks this, never a generated daily-study card.
      await upsertProgress(db, "first_vocab_saved", 1, 1, { cardId: event.cardId });
      await unlockAchievement(db, "first_vocab_saved", event.createdAt, { cardId: event.cardId }, { cardId: event.cardId }, notify);
      break;
    case "mutashabih_pair_reviewed":
      await upsertProgress(db, "first_mutashabih_pair", 1, 1, { pairId: event.pairId });
      await unlockAchievement(db, "first_mutashabih_pair", event.reviewedAt, { pairId: event.pairId }, { pairId: event.pairId }, notify);
      break;
  }
}

const ACHIEVEMENTS_FINGERPRINT_KEY = "device_achievements_fingerprint_v1";
const ACHIEVEMENTS_CATALOG_VERSION = `v1:${ACHIEVEMENTS.filter((a) => a.active).length}`;

type BackfillFingerprintRow = {
  stored_fp: string | null;
  quran_count: number;
  log_count: number;
  log_max_id: number;
  mastered_ids: string | null;
  habit_state: string | null;
  notes_count: number;
  deck_count: number;
  habit_settings: string | null;
  unlock_count: number;
  progress_count: number;
  progress_sum: number;
};

const BACKFILL_FINGERPRINT_SQL = `
  SELECT
    (SELECT value FROM user_settings WHERE key = ?) AS stored_fp,
    (SELECT COUNT(*) FROM quran_text) AS quran_count,
    (SELECT COUNT(*) FROM study_log) AS log_count,
    (SELECT COALESCE(MAX(id), 0) FROM study_log) AS log_max_id,
    (SELECT GROUP_CONCAT(id, ',') FROM study_cards WHERE state = 2 AND deleted_at IS NULL AND id >= '0' AND id < ':') AS mastered_ids,
    (SELECT GROUP_CONCAT(local_date || ':' || COALESCE(status, '') || ':' || COALESCE(earned_status, ''), '|') FROM habit_days) AS habit_state,
    (SELECT COUNT(*) FROM private_notes WHERE deleted_at IS NULL) AS notes_count,
    (SELECT COUNT(*) FROM user_settings WHERE key LIKE 'deck_%' AND key != 'deck_meanings') AS deck_count,
    (SELECT GROUP_CONCAT(key || '=' || value, '|') FROM user_settings WHERE (key LIKE 'habit_%' OR key LIKE 'hifz_%') AND deleted_at IS NULL) AS habit_settings,
    (SELECT COUNT(*) FROM achievement_unlocks) AS unlock_count,
    (SELECT COUNT(*) FROM achievement_progress) AS progress_count,
    (SELECT COALESCE(SUM(current_value), 0) FROM achievement_progress) AS progress_sum
`;

function computeBackfillFingerprint(row: BackfillFingerprintRow, today: string): string {
  return [
    ACHIEVEMENTS_CATALOG_VERSION,
    today,
    row.log_count,
    row.log_max_id,
    row.mastered_ids ?? "",
    row.habit_state ?? "",
    row.notes_count,
    row.deck_count,
    row.habit_settings ?? "",
    row.unlock_count,
    row.progress_count,
    row.progress_sum,
  ].join("\u001f");
}

/** Derive unlocks from local data in one transaction; optionally publish new unlocks after commit. */
export async function backfillAchievements(
  db: AppDatabase,
  options: { notify?: boolean } = {}
): Promise<void> {
  const today = localDateOf(new Date());
  let fullQuranFingerprint: string | null = null;
  if (!options.notify) {
    try {
      const probe = await db.getFirstAsync<BackfillFingerprintRow>(BACKFILL_FINGERPRINT_SQL, [
        ACHIEVEMENTS_FINGERPRINT_KEY,
      ]);
      if (probe && probe.quran_count === FULL_QURAN_AYAH_COUNT) {
        fullQuranFingerprint = computeBackfillFingerprint(probe, today);
        if (probe.stored_fp === fullQuranFingerprint) {
          return;
        }
      }
    } catch {
      // Partial/mock DB without all tables — proceed with standard backfill.
    }
  }
  const unlocks: UnlockSink = options.notify ? [] : null;
  await db.withTransactionAsync(async (tx) => {
    const scope = await achievementScope(tx);
    await backfillAllAchievements(scope, unlocks);
    if (fullQuranFingerprint !== null) {
      const afterProbe = await tx.getFirstAsync<BackfillFingerprintRow>(BACKFILL_FINGERPRINT_SQL, [
        ACHIEVEMENTS_FINGERPRINT_KEY,
      ]);
      if (afterProbe && afterProbe.quran_count === FULL_QURAN_AYAH_COUNT) {
        await tx.runAsync("INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)", [
          ACHIEVEMENTS_FINGERPRINT_KEY,
          computeBackfillFingerprint(afterProbe, today),
        ]);
      }
    }
  });
  if (unlocks) publishUnlocks(unlocks);
}

async function backfillAllAchievements(db: AchievementScope, notify: UnlockSink): Promise<void> {
  await backfillReviewAchievements(db, notify);
  await backfillStreakAchievements(db, notify);
  await backfillDeckAchievements(db, notify);
  await backfillCompletionAchievements(db, notify);
  await backfillPrivateNoteAchievements(db, notify);
  await backfillReflectionAchievements(db, notify);
  await backfillVocabAchievements(db);
}

export async function getAchievementDashboard(db: AppDatabase): Promise<AchievementDashboard> {
  await backfillAchievements(db, { notify: false });

  const [unlockRows, progressRows, recentUnlocks] = await Promise.all([
    db.getAllAsync<UnlockRow>("SELECT * FROM achievement_unlocks"),
    db.getAllAsync<ProgressRow>("SELECT * FROM achievement_progress"),
    getRecentUnlocks(db, 5),
  ]);
  const unlockMap = new Map(unlockRows.map((row) => [row.achievement_id, row]));
  const progressMap = new Map(progressRows.map((row) => [row.achievement_id, row]));
  const activeAchievements = ACHIEVEMENTS.filter((achievement) => achievement.active);

  const items = activeAchievements.map((definition) => {
    const unlock = unlockMap.get(definition.id);
    const progress = progressMap.get(definition.id);
    return {
      ...definition,
      unlockedAt: unlock?.unlocked_at ?? null,
      seenAt: unlock?.seen_at ?? null,
      localPayload: parseJsonRecord(unlock?.local_payload),
      publicPayload: parseJsonRecord(unlock?.public_payload),
      progress: progress
        ? {
            achievementId: progress.achievement_id,
            currentValue: progress.current_value,
            targetValue: progress.target_value,
          }
        : null,
    };
  });

  return {
    items,
    unlockedCount: items.filter((item) => item.unlockedAt).length,
    totalCount: items.length,
    recentUnlocks,
  };
}

export async function getRecentUnlocks(
  db: DatabaseExecutor,
  limit: number
): Promise<AchievementUnlock[]> {
  const activeIds = new Set(ACHIEVEMENTS.filter((achievement) => achievement.active).map((achievement) => achievement.id));
  const rows = await db.getAllAsync<UnlockRow>(
    "SELECT * FROM achievement_unlocks ORDER BY unlocked_at DESC LIMIT ?",
    [Math.max(limit * 2, limit)]
  );
  return rows
    .filter((row) => activeIds.has(row.achievement_id))
    .slice(0, limit)
    .map(rowToUnlock);
}

/** Whether an achievement is unlocked on this device, locally or from a synced unlock. */
export async function isAchievementUnlocked(db: DatabaseExecutor, achievementId: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM achievement_unlocks WHERE achievement_id = ?", [achievementId]);
  return (row?.n ?? 0) > 0;
}

/**
 * Unseen unlocks of active achievements, newest first, for Home's notice queue. With
 * the streak hidden (D-17), streak badges leave the queue.
 */
export async function getUnseenUnlocks(db: DatabaseExecutor): Promise<AchievementUnlock[]> {
  const activeIds = new Set(ACHIEVEMENTS.filter((achievement) => achievement.active).map((achievement) => achievement.id));
  const [rows, settings] = await Promise.all([
    db.getAllAsync<UnlockRow>("SELECT * FROM achievement_unlocks WHERE seen_at IS NULL ORDER BY unlocked_at DESC"),
    readHabitSettings(db),
  ]);
  return rows
    .filter((candidate) => activeIds.has(candidate.achievement_id))
    .filter((candidate) => settings.showStreak || !STREAK_ACHIEVEMENT.test(candidate.achievement_id))
    .map(rowToUnlock);
}

/** A single local write acknowledges exactly the badges represented by this notice. */
export async function markAchievementsSeen(db: DatabaseExecutor, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await db.runAsync(
    `UPDATE achievement_unlocks SET seen_at = ? WHERE seen_at IS NULL AND achievement_id IN (${ids.map(() => "?").join(",")})`,
    [new Date().toISOString(), ...ids]
  );
}

export async function insertRemoteAchievementUnlock(
  db: DatabaseExecutor,
  row: { achievement_id: string; unlocked_at: string; public_payload?: unknown }
): Promise<void> {
  const publicPayload = parseJsonRecord(row.public_payload);
  await db.runAsync(
    `INSERT OR IGNORE INTO achievement_unlocks
      (achievement_id, unlocked_at, seen_at, local_payload, public_payload, sync_status)
     VALUES (?, ?, ?, '{}', ?, 'synced')`,
    [row.achievement_id, row.unlocked_at, row.unlocked_at, JSON.stringify(publicPayload)]
  );
}

async function backfillReviewAchievements(db: AchievementScope, notify: UnlockSink): Promise<void> {
  const totalRow = await db.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM study_log");
  const total = totalRow?.count ?? 0;
  await upsertProgress(db, "first_review", Math.min(total, 1), 1);
  for (const target of [100, 500, 1000, 5000]) {
    await upsertProgress(db, `reviews_${target}`, total, target);
  }
  if (total > 0 && !db.unlocked.has("first_review")) {
    const first = await db.getFirstAsync<{ reviewed_at: string }>(
      "SELECT reviewed_at FROM study_log ORDER BY reviewed_at ASC LIMIT 1"
    );
    await unlockAchievement(db, "first_review", first?.reviewed_at ?? new Date().toISOString(), { reviews: total }, { reviews: total }, notify);
  }
  for (const target of [100, 500, 1000, 5000]) {
    const id = `reviews_${target}`;
    if (total >= target && !db.unlocked.has(id)) {
      const row = await db.getFirstAsync<{ reviewed_at: string }>(
        "SELECT reviewed_at FROM study_log ORDER BY reviewed_at ASC LIMIT 1 OFFSET ?",
        [target - 1]
      );
      await unlockAchievement(db, id, row?.reviewed_at ?? new Date().toISOString(), { reviews: total }, { reviews: target }, notify);
    }
  }

  if (!db.unlocked.has("first_ayah_reviewed") || db.progress.get("first_ayah_reviewed")?.current_value !== 1) {
    if (total === 0) {
      await upsertProgress(db, "first_ayah_reviewed", 0, 1);
    } else {
      const firstAyah = await db.getFirstAsync<{ card_id: string; reviewed_at: string }>(
        `SELECT card_id, reviewed_at FROM study_log
          WHERE card_id NOT LIKE 'word:%'
            AND card_id NOT LIKE 'mutashabihat:%'
            AND card_id NOT LIKE 'similar-tail:%'
            AND card_id NOT LIKE 'qiraat:%'
            AND card_id NOT LIKE 'asbab:%'
          ORDER BY reviewed_at ASC LIMIT 1`
      );
      if (firstAyah) {
        await upsertProgress(db, "first_ayah_reviewed", 1, 1, { cardId: firstAyah.card_id });
        await unlockAchievement(db, "first_ayah_reviewed", firstAyah.reviewed_at, { cardId: firstAyah.card_id }, { cardId: firstAyah.card_id }, notify);
      } else {
        await upsertProgress(db, "first_ayah_reviewed", 0, 1);
      }
    }
  }

  if (!db.unlocked.has("longest_ayah_reviewed") || db.progress.get("longest_ayah_reviewed")?.current_value !== 1) {
    const longestAyah = await longestAyahInQuran(db);
    if (longestAyah) {
      const reviewed =
        total === 0
          ? null
          : await db.getFirstAsync<{ reviewed_at: string }>(
              "SELECT reviewed_at FROM study_log WHERE card_id = ? ORDER BY reviewed_at ASC LIMIT 1",
              [`${longestAyah.surah}:${longestAyah.ayah}`]
            );
      await upsertProgress(db, "longest_ayah_reviewed", reviewed ? 1 : 0, 1, longestAyah);
      if (reviewed) {
        await unlockAchievement(db, "longest_ayah_reviewed", reviewed.reviewed_at, longestAyah, longestAyah, notify);
      }
    }
  }
}

const STREAK_ACHIEVEMENT_TARGETS = ACHIEVEMENTS.filter((badge) => badge.category === "streaks").map((badge) => badge.target);

const STREAK_ACHIEVEMENT = /^streak_\d+$/;

/**
 * D-44: the streak badges count wird days in a row the way the streak does: the longest run in
 * habit_days through today, with each run's D-02 rules (lib/habit `longestStreak`). Days with a review
 * but no wird no longer count. A badge already unlocked, here or on another device, stays unlocked.
 * With the streak hidden (D-17) a new streak badge is recorded as seen, so it never joins Home's
 * notice queue, now or after the streak is shown again.
 */
async function backfillStreakAchievements(db: AchievementScope, notify: UnlockSink, now = new Date()): Promise<void> {
  const [days, settings] = await Promise.all([readHabitDays(db), readHabitSettings(db)]);
  const longest = longestStreak(toDayMap(days), localDateOf(now), settings.rules);
  const at = now.toISOString();
  for (const target of STREAK_ACHIEVEMENT_TARGETS) {
    await upsertProgress(db, `streak_${target}`, longest, target);
    if (longest >= target) {
      await unlockAchievement(db, `streak_${target}`, at, { streak: longest }, { streak: target }, notify, {
        announce: settings.showStreak,
      });
    }
  }
}

type LongestAyah = { surah: number; ayah: number; word_count: number };

/**
 * The ayah with the most words. It is a property of the bundled text, and counting it reads all
 * 50,000 word rows, so the answer saved in this achievement's progress row is used once it exists.
 */
async function longestAyahInQuran(db: AchievementScope): Promise<LongestAyah | null> {
  const saved = parseJsonRecord(db.progress.get("longest_ayah_reviewed")?.payload);
  if (typeof saved.surah === "number" && typeof saved.ayah === "number" && typeof saved.word_count === "number") {
    return { surah: saved.surah, ayah: saved.ayah, word_count: saved.word_count };
  }
  return db.getFirstAsync<LongestAyah>(
    `SELECT surah, ayah, COUNT(*) as word_count
     FROM word_roots
     GROUP BY surah, ayah
     ORDER BY word_count DESC, surah ASC, ayah ASC
     LIMIT 1`
  );
}

async function backfillDeckAchievements(db: AchievementScope, notify: UnlockSink): Promise<void> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM user_settings WHERE key LIKE 'deck_%' AND key != 'deck_meanings'"
  );
  await upsertProgress(db, "first_deck_created", rows.length > 0 ? 1 : 0, 1);
  if (rows.length === 0) return;
  const decks = rows
    .map((row) => parseJsonRecord(row.value))
    .filter((deck) => typeof deck.id === "string")
    .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  const first = decks[0];
  await unlockAchievement(
    db,
    "first_deck_created",
    String(first?.createdAt ?? new Date().toISOString()),
    { deckId: first?.id },
    { deckId: first?.id },
    notify
  );
}

const FULL_QURAN_AYAH_COUNT = 6236;

function parseNumericAyahCardId(id: string): { surah: number; ayah: number } | null {
  const colon = id.indexOf(":");
  if (colon <= 0 || id.indexOf(":", colon + 1) >= 0) return null;
  const surah = Number(id.slice(0, colon));
  const ayah = Number(id.slice(colon + 1));
  if (!Number.isInteger(surah) || !Number.isInteger(ayah) || surah < 1 || ayah < 1) return null;
  if (`${surah}:${ayah}` !== id) return null;
  return { surah, ayah };
}

async function backfillCompletionAchievements(db: AchievementScope, notify: UnlockSink): Promise<void> {
  // Read only mastered ayah card ids via partial covering index idx_study_cards_state_active,
  // avoiding two 6,236-row string-concat LEFT JOINs on every review.
  const [masteredRows, surahCounts, juzMapRows] = await Promise.all([
    db.getAllAsync<{ id: string }>(
      "SELECT id FROM study_cards WHERE state = 2 AND deleted_at IS NULL AND id >= '0' AND id < ':'",
    ),
    loadSurahAyahCounts(db),
    loadJuzMap(db),
  ]);
  const surahTotals = surahCounts.map((row) => ({ surah: row.surah, total: row.ayahs }));

  const totalAyahsInDb = surahTotals.reduce((sum, row) => sum + row.total, 0);
  const isCompleteQuranText = totalAyahsInDb === FULL_QURAN_AYAH_COUNT;

  const masteredAyahsBySurah = new Map<number, Set<number>>();
  for (const row of masteredRows) {
    const parsed = parseNumericAyahCardId(row.id);
    if (!parsed) continue;
    let set = masteredAyahsBySurah.get(parsed.surah);
    if (!set) {
      set = new Set();
      masteredAyahsBySurah.set(parsed.surah, set);
    }
    set.add(parsed.ayah);
  }

  let surahRows: Array<{ surah: number; total: number; mastered: number }>;
  let juzRows: Array<{ juz: number; total: number; mastered: number }>;

  if (isCompleteQuranText) {
    // Every surah's ayahs are 1..total with no gaps in the complete Quran text.
    surahRows = surahTotals.map((row) => {
      const masteredSet = masteredAyahsBySurah.get(row.surah);
      let mastered = 0;
      if (masteredSet) {
        for (const ayah of masteredSet) {
          if (ayah <= row.total) mastered += 1;
        }
      }
      return { surah: row.surah, total: row.total, mastered };
    });

    const juzMap = new Map<number, { juz: number; total: number; mastered: number }>();
    for (const seg of juzMapRows) {
      let entry = juzMap.get(seg.juz);
      if (!entry) {
        entry = { juz: seg.juz, total: 0, mastered: 0 };
        juzMap.set(seg.juz, entry);
      }
      entry.total += seg.ayah_end - seg.ayah_start + 1;
      const masteredSet = masteredAyahsBySurah.get(seg.surah);
      if (masteredSet) {
        for (const ayah of masteredSet) {
          if (ayah >= seg.ayah_start && ayah <= seg.ayah_end) entry.mastered += 1;
        }
      }
    }
    juzRows = [...juzMap.values()].sort((a, b) => a.juz - b.juz);
  } else {
    // Partial/synthetic test DB: read actual quran_text (surah, ayah) pairs to match JOIN semantics exactly.
    const qtRows = await db.getAllAsync<{ surah: number; ayah: number }>(
      "SELECT surah, ayah FROM quran_text ORDER BY surah, ayah",
    );
    const ayahsBySurah = new Map<number, number[]>();
    for (const row of qtRows) {
      let list = ayahsBySurah.get(row.surah);
      if (!list) {
        list = [];
        ayahsBySurah.set(row.surah, list);
      }
      list.push(row.ayah);
    }
    surahRows = surahTotals.map((row) => {
      const ayahs = ayahsBySurah.get(row.surah) ?? [];
      const masteredSet = masteredAyahsBySurah.get(row.surah);
      let mastered = 0;
      if (masteredSet) {
        for (const ayah of ayahs) if (masteredSet.has(ayah)) mastered += 1;
      }
      return { surah: row.surah, total: row.total, mastered };
    });
    const juzMap = new Map<number, { juz: number; total: number; mastered: number }>();
    for (const seg of juzMapRows) {
      const ayahs = ayahsBySurah.get(seg.surah);
      if (!ayahs) continue;
      const masteredSet = masteredAyahsBySurah.get(seg.surah);
      let segTotal = 0;
      let segMastered = 0;
      for (const ayah of ayahs) {
        if (ayah >= seg.ayah_start && ayah <= seg.ayah_end) {
          segTotal += 1;
          if (masteredSet?.has(ayah)) segMastered += 1;
        }
      }
      if (segTotal === 0) continue;
      let entry = juzMap.get(seg.juz);
      if (!entry) {
        entry = { juz: seg.juz, total: 0, mastered: 0 };
        juzMap.set(seg.juz, entry);
      }
      entry.total += segTotal;
      entry.mastered += segMastered;
    }
    juzRows = [...juzMap.values()].sort((a, b) => a.juz - b.juz);
  }

  const completedSurahs = surahRows.filter((row) => row.total > 0 && row.mastered >= row.total);
  const maxSurahPct = surahRows.reduce((max, row) => {
    if (row.total <= 0) return max;
    return Math.max(max, Math.round((row.mastered / row.total) * 100));
  }, 0);
  await upsertProgress(db, "first_surah_completed", completedSurahs.length > 0 ? 1 : 0, 1, { bestPercent: maxSurahPct });
  if (completedSurahs.length > 0) {
    const first = completedSurahs[0];
    await unlockAchievement(db, "first_surah_completed", new Date().toISOString(), { surah: first.surah }, { surah: first.surah }, notify);
  }

  const completedJuz = juzRows.filter((row) => row.total > 0 && row.mastered >= row.total);
  await upsertProgress(db, "first_juz_completed", completedJuz.length > 0 ? 1 : 0, 1);
  if (completedJuz.length > 0) {
    await unlockAchievement(db, "first_juz_completed", new Date().toISOString(), { juz: completedJuz[0].juz }, { juz: completedJuz[0].juz }, notify);
  }

  const completedJuzSet = new Set(completedJuz.map((row) => row.juz));
  for (const row of juzRows) {
    const id = `juz_${String(row.juz).padStart(2, "0")}_completed`;
    const done = completedJuzSet.has(row.juz);
    await upsertProgress(db, id, done ? 1 : 0, 1, { juz: row.juz, mastered: row.mastered, total: row.total });
    if (done) {
      await unlockAchievement(db, id, new Date().toISOString(), { juz: row.juz }, { juz: row.juz }, notify);
    }
  }

  for (const { id, target, category } of ACHIEVEMENTS) {
    if (category !== "completion" || target <= 1) continue;
    await upsertProgress(db, id, completedJuz.length, target);
    if (completedJuz.length >= target) {
      await unlockAchievement(db, id, new Date().toISOString(), { completedJuz: completedJuz.length }, { completedJuz: target }, notify);
    }
  }
}

async function backfillPrivateNoteAchievements(db: AchievementScope, notify: UnlockSink): Promise<void> {
  const countRow = await db.getFirstAsync<{ count: number }>(
    "SELECT COUNT(*) as count FROM private_notes WHERE deleted_at IS NULL"
  );
  const count = countRow?.count ?? 0;
  await upsertProgress(db, "first_private_note", Math.min(count, 1), 1);
  await upsertProgress(db, "private_notes_10", count, 10);
  if (count > 0 && !db.unlocked.has("first_private_note")) {
    const first = await db.getFirstAsync<{ id: string; created_at: string; surah: number; ayah_start: number; ayah_end: number }>(
      "SELECT id, created_at, surah, ayah_start, ayah_end FROM private_notes WHERE deleted_at IS NULL ORDER BY created_at ASC LIMIT 1"
    );
    await unlockAchievement(
      db,
      "first_private_note",
      first?.created_at ?? new Date().toISOString(),
      { noteId: first?.id, surah: first?.surah, ayahStart: first?.ayah_start, ayahEnd: first?.ayah_end },
      {},
      notify
    );
  }
  if (count >= 10 && !db.unlocked.has("private_notes_10")) {
    const tenth = await db.getFirstAsync<{ created_at: string }>(
      "SELECT created_at FROM private_notes WHERE deleted_at IS NULL ORDER BY created_at ASC LIMIT 1 OFFSET 9"
    );
    await unlockAchievement(db, "private_notes_10", tenth?.created_at ?? new Date().toISOString(), { count }, {}, notify);
  }
}

async function backfillReflectionAchievements(db: AchievementScope, notify: UnlockSink): Promise<void> {
  // Read both before writing: these are counted by events, and the backfill only resets their payload.
  const first = db.progress.get("first_public_reflection");
  const count = db.progress.get("public_reflections_10");
  await upsertProgress(db, "first_public_reflection", first?.current_value ?? 0, 1);
  await upsertProgress(db, "public_reflections_10", count?.current_value ?? 0, 10);
  if ((first?.current_value ?? 0) >= 1) {
    await unlockAchievement(db, "first_public_reflection", new Date().toISOString(), parseJsonRecord(first?.payload), parseJsonRecord(first?.payload), notify);
  }
  if ((count?.current_value ?? 0) >= 10) {
    await unlockAchievement(db, "public_reflections_10", new Date().toISOString(), parseJsonRecord(count?.payload), { reflections: 10 }, notify);
  }
}

/**
 * SPEC 3.6: daily study now creates word cards too, so word rows no longer show a saved word. The
 * badge comes only from the vocab_saved event, which writes the progress and the unlock together.
 * The backfill unlocks nothing: it sets the progress from the unlocks on this device, local or
 * synced. Progress rows survive an account restore, so unlocking from them would hand the previous
 * person's badge to the account just restored.
 */
async function backfillVocabAchievements(db: AchievementScope): Promise<void> {
  await upsertProgress(db, "first_vocab_saved", db.unlocked.has("first_vocab_saved") ? 1 : 0, 1);
}

async function upsertProgress(
  db: AchievementScope,
  achievementId: string,
  currentValue: number,
  targetValue: number,
  payload: Record<string, unknown> = {}
): Promise<void> {
  const row: ProgressRow = {
    achievement_id: achievementId,
    current_value: Math.max(0, Math.floor(currentValue)),
    target_value: targetValue,
    payload: JSON.stringify(payload),
  };
  const stored = db.progress.get(achievementId);
  if (
    stored &&
    stored.current_value === row.current_value &&
    stored.target_value === row.target_value &&
    stored.payload === row.payload
  ) {
    return;
  }
  await db.runAsync(
    `INSERT OR REPLACE INTO achievement_progress
      (achievement_id, current_value, target_value, updated_at, payload)
     VALUES (?, ?, ?, ?, ?)`,
    [row.achievement_id, row.current_value, row.target_value, new Date().toISOString(), row.payload]
  );
  db.progress.set(achievementId, row);
}

async function incrementProgress(
  db: AchievementScope,
  achievementId: string,
  delta: number,
  targetValue: number,
  payload: Record<string, unknown>
): Promise<void> {
  const row = db.progress.get(achievementId);
  await upsertProgress(db, achievementId, (row?.current_value ?? 0) + delta, targetValue, payload);
}

async function unlockIfProgressReached(
  db: AchievementScope,
  achievementId: string,
  unlockedAt: string,
  notify: UnlockSink
): Promise<void> {
  const row = db.progress.get(achievementId);
  if (!row || row.current_value < row.target_value) return;
  await unlockAchievement(db, achievementId, unlockedAt, parseJsonRecord(row.payload), { count: row.target_value }, notify);
}

async function unlockAchievement(
  db: AchievementScope,
  achievementId: string,
  unlockedAt: string,
  localPayload: Record<string, unknown> = {},
  publicPayload: Record<string, unknown> = {},
  notify: UnlockSink,
  { announce = true }: { announce?: boolean } = {}
): Promise<void> {
  const definition = getAchievementDefinition(achievementId);
  if (!definition || db.unlocked.has(achievementId)) return;

  const storedPublicPayload = definition.payloadPolicy.public === "none" ? {} : publicPayload;
  const result = await db.runAsync(
    `INSERT OR IGNORE INTO achievement_unlocks
      (achievement_id, unlocked_at, seen_at, local_payload, public_payload, sync_status)
     VALUES (?, ?, ?, ?, ?, 'pending')`,
    [achievementId, unlockedAt, announce ? null : unlockedAt, JSON.stringify(localPayload), JSON.stringify(storedPublicPayload)]
  );
  db.unlocked.add(achievementId);
  if ((result.changes ?? 0) <= 0) return;

  await enqueueSync(db, "achievement_unlocks", "INSERT", achievementId, {
    achievement_id: achievementId,
    unlocked_at: unlockedAt,
    public_payload: storedPublicPayload,
  });

  if (!announce) return;
  notify?.push({
    achievementId,
    unlockedAt,
    seenAt: null,
    localPayload,
    publicPayload: storedPublicPayload,
  });
}

function rowToUnlock(row: UnlockRow): AchievementUnlock {
  return {
    achievementId: row.achievement_id,
    unlockedAt: row.unlocked_at,
    seenAt: row.seen_at,
    localPayload: parseJsonRecord(row.local_payload),
    publicPayload: parseJsonRecord(row.public_payload),
  };
}
