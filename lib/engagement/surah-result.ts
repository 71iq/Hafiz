import type { DatabaseExecutor } from "@/lib/database/types";
import { pageCardId, parsePageUnit } from "@/lib/hifz/units";

/**
 * GR1-05, the engagement-side fallback for LR-3's surahNowSteady (8.6 se.result.surah): the surah
 * this session's own page grades lifted from weak to steady, read only from study_log.
 *
 * - A page is weak when its last grade was below Good (Again or Hard), steady when Good or better,
 *   the same line MST-01 draws for a memorized page.
 * - A surah was weak before the session when one of its pages was weak before the session's first
 *   grade, and is steady now when every page it spans has a live page card whose last grade is Good
 *   or better. At least one of its pages must have been graded in this session.
 * - Several surahs qualify only rarely; the first in mushaf order is named, so the line names one.
 *
 * Null when nothing qualifies, on an ayah plan (no page cards), and for a session that graded no page.
 */
export async function readSurahNowSteady(db: DatabaseExecutor, sessionId: string | null): Promise<number | null> {
  if (!sessionId) return null;
  const graded = await db.getAllAsync<{ card_id: string; reviewed_at: string }>(
    "SELECT card_id, reviewed_at FROM study_log WHERE session_id = ? AND card_id LIKE 'page:%' ORDER BY reviewed_at",
    [sessionId],
  );
  const touched = new Set<number>();
  for (const row of graded) {
    const unit = parsePageUnit(row.card_id);
    if (unit?.kind === "page") touched.add(unit.page);
  }
  if (touched.size === 0) return null;
  const sessionStart = graded[0].reviewed_at;
  const pages = [...touched];
  const spans = await db.getAllAsync<{ surah: number; first: number; last: number }>(
    `SELECT surah, MIN(v2_page) AS first, MAX(v2_page) AS last FROM quran_text
     WHERE surah IN (SELECT DISTINCT surah FROM quran_text WHERE v2_page IN (${pages.map(() => "?").join(", ")}))
     GROUP BY surah ORDER BY surah`,
    pages,
  );
  if (spans.length === 0) return null;
  const allPages = new Set<number>();
  for (const span of spans) for (let page = span.first; page <= span.last; page += 1) allPages.add(page);
  const ids = [...allPages].map(pageCardId);
  const placeholders = ids.map(() => "?").join(", ");
  const [cards, logs] = await Promise.all([
    db.getAllAsync<{ id: string }>(
      `SELECT id FROM study_cards WHERE id IN (${placeholders}) AND deleted_at IS NULL AND suspended_at IS NULL`,
      ids,
    ),
    db.getAllAsync<{ card_id: string; rating: number; reviewed_at: string; session_id: string | null }>(
      `SELECT card_id, rating, reviewed_at, session_id FROM study_log WHERE card_id IN (${placeholders})
       ORDER BY reviewed_at, id`,
      ids,
    ),
  ]);
  const live = new Set(cards.map((card) => card.id));
  const lastNow = new Map<string, number>();
  const lastBefore = new Map<string, number>();
  for (const log of logs) {
    lastNow.set(log.card_id, log.rating);
    if (log.reviewed_at < sessionStart && log.session_id !== sessionId) lastBefore.set(log.card_id, log.rating);
  }
  for (const span of spans) {
    let steadyNow = true;
    let weakBefore = false;
    let gradedHere = false;
    for (let page = span.first; page <= span.last; page += 1) {
      const id = pageCardId(page);
      const now = lastNow.get(id);
      if (!live.has(id) || now === undefined || now < 3) {
        steadyNow = false;
        break;
      }
      const before = lastBefore.get(id);
      if (before !== undefined && before < 3) weakBefore = true;
      if (touched.has(page)) gradedHere = true;
    }
    if (steadyNow && weakBefore && gradedHere) return span.surah;
  }
  return null;
}
