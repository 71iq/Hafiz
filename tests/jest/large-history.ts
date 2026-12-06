/**
 * GR2-03: a large sanitized history for the session-end and replan cost checks. All 604 pages are
 * page cards, with a year of daily reviews (20 pages a day), a year of habit days and review
 * sessions, and today's session graded. Quran rows are synthetic: 604 pages over 114 surahs with
 * empty text, enough for the page and surah lookups. No real Quran text or user data.
 */
import { addDays, atLocalTime, type LocalDate } from "@/lib/habit/dates";
import { writeHifzPlan, DEFAULT_HIFZ_PLAN, type HifzPlan } from "@/lib/hifz/plan";
import { declareMemorizedPages } from "@/lib/hifz/pages";
import { pageCardId } from "@/lib/hifz/units";
import type { OutboxDatabase } from "@/tests/jest/outbox-sqlite";

export const LARGE_PAGES_PER_DAY = 20;
export const LARGE_HISTORY_DAYS = 365;
export const LARGE_SESSION_ID = "session-today";

export async function seedLargeHistory(
  store: OutboxDatabase,
  {
    today,
    now,
    plan = { ...DEFAULT_HIFZ_PLAN, method: "review_only", newPerDay: 0, cycleDays: 30 },
  }: { today: LocalDate; now: Date; plan?: HifzPlan },
): Promise<void> {
  const { sql } = store;
  const pagePrefix = pageCardId(1).slice(0, -1);
  // Synthetic Quran structure: 10 ayahs a page, a new surah every 5 or 6 pages (114 surahs).
  sql.exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 6039)
    INSERT OR IGNORE INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page)
    SELECT (i / 10) * 114 / 604 + 1, i + 1, '', '', i / 10 + 1 FROM n`);
  sql.exec(`WITH RECURSIVE n(s) AS (SELECT 1 UNION ALL SELECT s + 1 FROM n WHERE s < 114)
    INSERT OR IGNORE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type)
    SELECT s, 'سورة س' || s, 'Surah ' || s, 50, 'meccan' FROM n`);

  await writeHifzPlan(store.db, plan);
  const start = addDays(today, -LARGE_HISTORY_DAYS);
  await declareMemorizedPages(store.db, {
    pages: Array.from({ length: 604 }, (_, index) => index + 1),
    cycleDays: plan.cycleDays,
    now: atLocalTime(addDays(start, -30), 8 * 60),
  });

  const insertDay = sql.prepare(
    `INSERT INTO habit_days (local_date, status, minimum_met, full_met, source_session_id, tz, created_at, updated_at)
     VALUES (?, 'done', 1, 1, ?, 'UTC', ?, ?)`,
  );
  const insertSession = sql.prepare(
    `INSERT INTO review_sessions (id, kind, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed, pages_reviewed, minimum_met, full_met, created_at, updated_at)
     VALUES (?, 'review', ?, ?, 1200000, ?, 'UTC', ?, ?, 1, 1, ?, ?)`,
  );
  const insertLog = sql.prepare(
    `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, session_id, local_date, tz)
     VALUES (?, 3, 2, ?, 30, 5, 30, 30, ?, ?, ?, 'UTC')`,
  );
  sql.exec("BEGIN");
  for (let offset = -LARGE_HISTORY_DAYS; offset <= 0; offset += 1) {
    const date = addDays(today, offset);
    const id = offset === 0 ? LARGE_SESSION_ID : `session-${date}`;
    const startedAt = offset === 0 ? new Date(now.getTime() - 20 * 60_000) : atLocalTime(date, 7 * 60);
    const endedAt = offset === 0 ? new Date(now.getTime() - 60_000) : atLocalTime(date, 7 * 60 + 20);
    const stamp = endedAt.toISOString();
    insertDay.run(date, id, stamp, stamp);
    insertSession.run(id, startedAt.toISOString(), stamp, date, LARGE_PAGES_PER_DAY, LARGE_PAGES_PER_DAY, stamp, stamp);
    const dayIndex = offset + LARGE_HISTORY_DAYS;
    for (let k = 0; k < LARGE_PAGES_PER_DAY; k += 1) {
      const page = ((dayIndex * LARGE_PAGES_PER_DAY + k) % 604) + 1;
      const at = new Date(startedAt.getTime() + k * 60_000).toISOString();
      insertLog.run(`${pagePrefix}${page}`, addDays(date, 30), at, id, date);
    }
  }
  sql.exec("COMMIT");
  // Each card's schedule follows its latest review.
  sql.exec(`UPDATE study_cards SET
      last_review = (SELECT MAX(reviewed_at) FROM study_log WHERE card_id = study_cards.id),
      due = COALESCE((SELECT MAX(due) FROM study_log WHERE card_id = study_cards.id), due),
      reps = (SELECT COUNT(*) FROM study_log WHERE card_id = study_cards.id), state = 2, stability = 30
    WHERE id LIKE '${pagePrefix}%'`);
}
