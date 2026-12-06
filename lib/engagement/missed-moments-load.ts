/**
 * GR2-02: what the owed moments read from the device: the recorded celebration keys and whether a
 * khatm is still owed. Home and the session end both read the khatm through completedQuranDuring.
 */
import type { DatabaseExecutor } from "@/lib/database/types";
import { KHATM_KEY, MISSED_MOMENT_DAYS } from "@/lib/engagement/missed-moments";
import { readCelebrated } from "@/lib/habit/settings";
import { DECLARED_WHOLE_QURAN_KEY, isFullHafiz } from "@/lib/hifz/memorized-ayahs";
import { HIFZ_PAGES_DECK_ID, pageCardId } from "@/lib/hifz/units";

const DAY_MS = 24 * 60 * 60_000;

/**
 * 6.5 khatm (GR1-06): whether the whole Quran was completed since `startedAt` (the session's start, or
 * GR2-02's week back). The
 * memorize grade adds a hifz-pages page card when a page's last lines are memorized (lib/hifz/memorize.ts
 * addPageIfComplete), so a live page card created since the session started is the page that made
 * isFullHafiz hold, unless quran_complete was already unlocked before. quran_complete unlocked since
 * the start counts too. review_sessions.new_lines is not read: no grade writes it (LR-3).
 */
const PAGE_CARD_PATTERN = `${pageCardId(1).slice(0, -1)}%`;

export async function completedQuranDuring(db: DatabaseExecutor, startedAt: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ page_added: number; awarded_now: number; awarded_before: number }>(
    `SELECT
       EXISTS(SELECT 1 FROM study_cards
               WHERE deck_id = ? AND id LIKE ? AND deleted_at IS NULL
                 AND (suspended_at IS NULL OR suspended_at = '' OR julianday(suspended_at) = julianday('1970-01-01T00:00:00.000Z'))
                 AND julianday(created_at) >= julianday(?)) AS page_added,
       EXISTS(SELECT 1 FROM achievement_unlocks
               WHERE achievement_id = 'quran_complete' AND julianday(unlocked_at) >= julianday(?)) AS awarded_now,
       EXISTS(SELECT 1 FROM achievement_unlocks
               WHERE achievement_id = 'quran_complete' AND julianday(unlocked_at) < julianday(?)) AS awarded_before`,
    [HIFZ_PAGES_DECK_ID, PAGE_CARD_PATTERN, startedAt, startedAt, startedAt],
  );
  if (!row) return false;
  return row.awarded_now === 1 || (row.page_added === 1 && row.awarded_before !== 1);
}

export type OwedMomentRead = Readonly<{
  celebrated: ReadonlySet<string>;
  /** The keys were read; false when the read failed, so nothing is owed. */
  read: boolean;
  /** isFullHafiz first held in the past 7 days on an undeclared plan, and no surface showed it. */
  khatm: boolean;
}>;

/**
 * Home's read (GR2-02): the celebration keys and the owed khatm. isFullHafiz runs only when a page card
 * or quran_complete is new in the past week and the khatm is unrecorded, so Home pays for it rarely.
 */
export async function readOwedMoments(db: DatabaseExecutor, now: Date = new Date()): Promise<OwedMomentRead> {
  let celebrated: ReadonlySet<string>;
  try {
    celebrated = await readCelebrated(db);
  } catch (error) {
    console.warn("[Habit] Home could not read the celebrations:", error);
    return { celebrated: new Set(), read: false, khatm: false };
  }
  if (celebrated.has(KHATM_KEY)) return { celebrated, read: true, khatm: false };
  const since = new Date(now.getTime() - MISSED_MOMENT_DAYS * DAY_MS).toISOString();
  const khatm = await (async () => {
    if (!(await completedQuranDuring(db, since))) return false;
    const declared = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
      [DECLARED_WHOLE_QURAN_KEY],
    );
    if (declared?.value === "true") return false;
    return isFullHafiz(db);
  })().catch((error: unknown) => {
    console.warn("[Habit] Home could not read the khatm:", error);
    return false;
  });
  return { celebrated, read: true, khatm };
}
