import type { DatabaseExecutor } from "@/lib/database/types";
import type { SyncRows, SyncTable } from "@/lib/database/sync-payloads";
import { compareSyncTimestamps } from "@/lib/database/sync-timestamps";

export type SyncOwner = Readonly<{ userId: string; requireCurrent: () => void }>;
export type RemoteAccountRows = { [K in SyncTable]: SyncRows[K][] };

const INITIAL_BACKFILL_VERSION = "20260525_sync_v1";
const USER_SETTINGS_BACKFILL_VERSION = "20260528_user_settings_v1";
const HABIT_BACKFILL_VERSION = "20261113_habit_v1";
export const REMOTE_FETCH_CONCURRENCY = 6;
export const PULL_EPOCH = "1970-01-01T00:00:00Z";

export const initialBackfillKey = (userId: string) => `sync_initial_backfill_${userId}_${INITIAL_BACKFILL_VERSION}`;
export const habitPullKey = (userId: string) => `sync_habit_pull_${userId}_${HABIT_BACKFILL_VERSION}`;
export const habitBackfillKey = (userId: string) => `sync_habit_backfill_${userId}_${HABIT_BACKFILL_VERSION}`;
export const userSettingsBackfillKey = (userId: string) =>
  `sync_user_settings_backfill_${userId}_${USER_SETTINGS_BACKFILL_VERSION}`;

export const SYNC_SELECT_COLUMNS: Record<SyncTable, string> = {
  user_settings: "user_id, key, value, created_at, updated_at, deleted_at, synced_at",
  user_word_meanings: "user_id, surah, ayah, word_pos, word, meaning, created_at, updated_at, deleted_at, synced_at",
  study_cards:
    "user_id, id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, suspended_at, buried_until, marked_at, created_at, updated_at, deleted_at, synced_at, tier, tier_changed_at",
  study_log:
    "user_id, id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, synced_at, session_id, duration_ms, support_level, proposed_rating, grader, local_date, tz, error_count, makeup_for",
  bookmarks:
    "user_id, surah, ayah, created_at, updated_at, deleted_at, qf_bookmark_id, qf_synced_at, qf_sync_error, qf_is_in_default_collection, qf_collections_count, synced_at",
  highlights: "user_id, id, sync_id, surah, ayah, word_start, word_end, color, created_at, updated_at, deleted_at, synced_at",
  private_notes:
    "user_id, id, surah, ayah_start, ayah_end, content, created_at, updated_at, deleted_at, qf_note_id, qf_synced_at, qf_sync_error, qf_ranges_json, synced_at",
  reflection_journey_entries: "user_id, level_id, status, response_text, created_at, updated_at, completed_at, synced_at",
  achievement_unlocks: "user_id, achievement_id, unlocked_at, public_payload, synced_at",
  habit_days:
    "user_id, local_date, status, earned_status, reason, excuse_updated_at, minimum_met, full_met, manzil_cycle_completed, source_session_id, credited_through, tz, created_at, updated_at, synced_at",
  review_sessions:
    "user_id, id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed, pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at, synced_at",
  recitation_errors:
    "user_id, id, card_id, session_id, surah, ayah, word, type, severity, corrected, sibling_ref, local_date, clean_count, last_clean_date, resolved_at, created_at, updated_at, deleted_at, synced_at",
};

/** Runs async work across items with bounded concurrency, stopping launches on the first error. */
export async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown = null;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed) {
        const index = nextIndex;
        if (index >= items.length) return;
        nextIndex += 1;
        try {
          await worker(items[index]!);
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
          return;
        }
      }
    }),
  );
  if (failed) throw firstError;
}

export function highlightSyncId(row: {
  surah?: unknown;
  ayah?: unknown;
  word_start?: unknown;
  word_end?: unknown;
  color?: unknown;
}): string {
  return `highlight:${row.surah}:${row.ayah}:${row.word_start ?? "ayah"}:${row.word_end ?? "ayah"}:${row.color}`;
}

/** Whether `remote` is a later review than `local`; a review beats none. */
export function reviewedLater(remote: string | null, local: string | null): boolean {
  if (!remote) return false;
  if (!local) return true;
  return compareSyncTimestamps(remote, local) > 0;
}

export async function markBackfillComplete(
  db: DatabaseExecutor,
  key: string,
  now = new Date().toISOString(),
): Promise<void> {
  await db.runAsync(
    "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, 'true', ?, NULL)",
    [key, now],
  );
}
