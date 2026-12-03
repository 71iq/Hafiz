/**
 * Engagement spec v4, 6.6: the long-term rows on Progress, from plan data only.
 *
 * - Roadmap: the juz new memorization is in now, as a row of pages, memorized, in progress or
 *   ahead. The current page is the one memorization opens next (lib/hifz/memorize.ts newPageOrder:
 *   the first page in the plan's order without a page card), so the row and the session agree.
 * - Pace (pr.pace): new lines of the last 28 days against the lines left in that juz. Shown only while
 *   the pace is above zero and the juz is under 104 weeks away; never "behind".
 * - Revision cycle (pr.cycle, hafiz): the long-term cycle MST-04 already keeps (hifz_manzil_cycle_start
 *   and the completed-cycle marks on habit_days), read here as LR-4 asks; pages reviewed this week is
 *   the fallback while no cycle has started.
 * - Ready for prayer (pr.prayerReady): surahs whose every page is memorized and was last graded Good
 *   or better within 30 days with recall still at the steady band (MST-02, 0.90). Plain wording, no
 *   strength claim beyond that.
 */
import type { DatabaseExecutor } from "@/lib/database/types";
import { addDays, localDateOf, startOfWeek, type LocalDate } from "@/lib/habit/dates";
import { newPageOrder } from "@/lib/hifz/memorize";
import { isMemorized, loadPageCards, toPlanPage, type PageCard } from "@/lib/hifz/pages";
import type { HifzPlan } from "@/lib/hifz/plan";
import { LONG_TERM_CYCLE_START_KEY } from "@/lib/hifz/pages";
import { isLongTerm } from "@/lib/hifz/tiers";
import { HIFZ_NEW_LINES_DECK_ID, LINES_PER_PAGE, juzOfPage, pagesOfJuz, parsePageUnit } from "@/lib/hifz/units";

/** 6.6: the pace line looks at the last 28 days of new lines. */
export const PACE_WINDOW_DAYS = 28;
/** 6.6: no pace line for a juz 104 weeks or more away. */
export const PACE_MAX_WEEKS = 104;
/** 6.6 Surah ready for prayer: reviewed within the last 30 days. */
export const PRAYER_READY_DAYS = 30;
/** MST-02's steady band. */
const STEADY_RECALL = 0.9;
/** The list names at most this many surahs, the shortest first, so it stays one readable line. */
export const PRAYER_READY_MAX = 5;

export type RoadmapPage = Readonly<{ page: number; state: "done" | "now" | "ahead" }>;

export type Roadmap = Readonly<{
  juz: number;
  /** The juz's pages in mushaf order. */
  pages: readonly RoadmapPage[];
  done: number;
  total: number;
  /** Weeks to the end of the juz at the last 28 days' pace, or null when the line is not shown. */
  weeks: number | null;
}>;

/**
 * The roadmap for a standard plan with new memorization (6.6 "plan data only"). Review-only plans
 * memorize nothing new, the Ottoman method takes one page from every juz in turn, so no single juz is
 * "current", and ayah plans keep no page cards for new pages; none of them gets a roadmap.
 */
export function roadmapOf(
  input: Readonly<{
    plan: Pick<HifzPlan, "method" | "direction" | "unit" | "newPerDay">;
    /** Pages with a live page card. */
    memorized: ReadonlySet<number>;
    /** Lines already passed on pages without a page card, by page. */
    partialLines: ReadonlyMap<number, number>;
    /** New lines in the last 28 days (review_sessions.new_lines). */
    recentNewLines: number;
  }>,
): Roadmap | null {
  const { plan } = input;
  if (plan.method !== "standard" || plan.unit === "ayah" || plan.newPerDay <= 0) return null;
  const current = newPageOrder(plan).find((page) => !input.memorized.has(page));
  if (current === undefined) return null;
  const juz = juzOfPage(current);
  const pages = pagesOfJuz(juz).map((page): RoadmapPage => {
    if (input.memorized.has(page)) return { page, state: "done" };
    if (page === current || (input.partialLines.get(page) ?? 0) > 0) return { page, state: "now" };
    return { page, state: "ahead" };
  });
  const done = pages.filter((page) => page.state === "done").length;
  let linesLeft = 0;
  for (const page of pages) {
    if (page.state === "done") continue;
    linesLeft += Math.max(0, LINES_PER_PAGE - (input.partialLines.get(page.page) ?? 0));
  }
  const perWeek = (input.recentNewLines / PACE_WINDOW_DAYS) * 7;
  const rawWeeks = perWeek > 0 ? linesLeft / perWeek : null;
  const weeks = rawWeeks !== null && rawWeeks < PACE_MAX_WEEKS ? Math.max(1, Math.round(rawWeeks)) : null;
  return { juz, pages, done, total: pages.length, weeks };
}

export type RevisionCycle = Readonly<
  { kind: "cycle"; n: number; covered: number; total: number } | { kind: "week"; pages: number }
>;

/**
 * LR-4 for a hafiz: cycle n (completed cycles + 1), long-term pages reviewed since the cycle start,
 * of all long-term pages. Before any cycle has a start, pages reviewed this week.
 */
export function revisionCycleOf(
  input: Readonly<{
    cards: readonly PageCard[];
    cycleStart: LocalDate | null;
    completedCycles: number;
    today: LocalDate;
    pagesThisWeek: number;
  }>,
): RevisionCycle {
  const longTerm = input.cards.filter((card) => isLongTerm(card.tier));
  if (!input.cycleStart || input.cycleStart > input.today || longTerm.length === 0) {
    return { kind: "week", pages: input.pagesThisWeek };
  }
  const start = input.cycleStart;
  const covered = longTerm.filter((card) => card.history.grades.some((grade) => grade.date >= start)).length;
  return { kind: "cycle", n: input.completedCycles + 1, covered, total: longTerm.length };
}

export type SurahSpan = Readonly<{ surah: number; first: number; last: number; ayahs: number }>;

/** The surahs ready for prayer, shortest first, at most PRAYER_READY_MAX, listed in mushaf order. */
export function prayerReadySurahs(
  input: Readonly<{ cards: readonly PageCard[]; spans: readonly SurahSpan[]; today: LocalDate; now: Date }>,
): number[] {
  const since = addDays(input.today, -(PRAYER_READY_DAYS - 1));
  const strong = new Set<number>();
  for (const card of input.cards) {
    if (!isMemorized(card)) continue;
    const last = card.history.grades[card.history.grades.length - 1];
    if (!last || last.date < since || last.rating < 3) continue;
    const recall = toPlanPage(card, input.today, input.now).retrievability ?? 0;
    if (recall >= STEADY_RECALL) strong.add(card.page);
  }
  const ready = input.spans.filter((span) => {
    for (let page = span.first; page <= span.last; page += 1) if (!strong.has(page)) return false;
    return true;
  });
  return ready
    .sort((a, b) => a.last - a.first - (b.last - b.first) || a.ayahs - b.ayahs || b.surah - a.surah)
    .slice(0, PRAYER_READY_MAX)
    .map((span) => span.surah)
    .sort((a, b) => a - b);
}

export type LongTermProgress = Readonly<{
  roadmap: Roadmap | null;
  cycle: RevisionCycle | null;
  /** Surah names in the interface language, in mushaf order. */
  prayerReady: readonly string[];
}>;

async function partialLinesByPage(db: DatabaseExecutor, memorized: ReadonlySet<number>): Promise<Map<number, number>> {
  // A chunk counts while its latest grade passed (SBQ-02); a later failed check leaves it as new lines.
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM study_cards AS c
      WHERE c.deck_id = ? AND c.id LIKE 'chunk:%' AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM study_log AS l WHERE l.card_id = c.id AND l.rating >= 3)
        AND NOT EXISTS (
          SELECT 1 FROM study_log AS f
          WHERE f.card_id = c.id AND f.rating < 3
            AND julianday(f.reviewed_at) > (SELECT MAX(julianday(p.reviewed_at)) FROM study_log AS p WHERE p.card_id = c.id AND p.rating >= 3)
        )`,
    [HIFZ_NEW_LINES_DECK_ID],
  );
  const lines = new Map<number, Set<number>>();
  for (const row of rows) {
    const unit = parsePageUnit(row.id);
    if (unit?.kind !== "chunk" || memorized.has(unit.page)) continue;
    const set = lines.get(unit.page) ?? new Set<number>();
    for (let line = unit.fromLine; line <= unit.toLine; line += 1) set.add(line);
    lines.set(unit.page, set);
  }
  return new Map([...lines].map(([page, set]) => [page, Math.min(LINES_PER_PAGE, set.size)]));
}

async function readSurahSpans(db: DatabaseExecutor): Promise<SurahSpan[]> {
  return db.getAllAsync<SurahSpan>(
    "SELECT surah, MIN(v2_page) AS first, MAX(v2_page) AS last, COUNT(*) AS ayahs FROM quran_text GROUP BY surah ORDER BY surah",
  );
}

async function readSurahNames(
  db: DatabaseExecutor,
  surahs: readonly number[],
  language: "en" | "ar",
): Promise<string[]> {
  if (surahs.length === 0) return [];
  const rows = await db.getAllAsync<{ number: number; name_arabic: string; name_english: string }>(
    `SELECT number, name_arabic, name_english FROM surahs WHERE number IN (${surahs.map(() => "?").join(", ")})`,
    [...surahs],
  );
  const byNumber = new Map(rows.map((row) => [row.number, language === "ar" ? row.name_arabic : row.name_english]));
  return surahs.flatMap((surah) => {
    const name = byNumber.get(surah);
    return name ? [name] : [];
  });
}

/** Everything Progress's long-term rows read. Null without a plan. */
export async function loadLongTermProgress(
  db: DatabaseExecutor,
  input: Readonly<{ plan: HifzPlan | null; hafiz: boolean; weekStart: number; language: "en" | "ar"; now?: Date }>,
): Promise<LongTermProgress | null> {
  const plan = input.plan;
  if (!plan) return null;
  const now = input.now ?? new Date();
  const today = localDateOf(now);
  const cards = await loadPageCards(db, { today, plan });
  const memorized = new Set(cards.map((card) => card.page));
  const [partial, recent, spans] = await Promise.all([
    partialLinesByPage(db, memorized),
    db.getFirstAsync<{ lines: number | null }>(
      "SELECT SUM(new_lines) AS lines FROM review_sessions WHERE deleted_at IS NULL AND local_date >= ? AND local_date <= ?",
      [addDays(today, -(PACE_WINDOW_DAYS - 1)), today],
    ),
    readSurahSpans(db),
  ]);
  const roadmap = roadmapOf({ plan, memorized, partialLines: partial, recentNewLines: recent?.lines ?? 0 });
  let cycle: RevisionCycle | null = null;
  if (input.hafiz) {
    const [start, completed, week] = await Promise.all([
      db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL", [
        LONG_TERM_CYCLE_START_KEY,
      ]),
      db.getFirstAsync<{ count: number }>("SELECT COUNT(*) AS count FROM habit_days WHERE manzil_cycle_completed = 1"),
      db.getFirstAsync<{ pages: number | null }>(
        "SELECT SUM(pages_reviewed) AS pages FROM review_sessions WHERE deleted_at IS NULL AND local_date >= ? AND local_date <= ?",
        [startOfWeek(today, input.weekStart), today],
      ),
    ]);
    cycle = revisionCycleOf({
      cards,
      cycleStart: start?.value ?? null,
      completedCycles: completed?.count ?? 0,
      today,
      pagesThisWeek: week?.pages ?? 0,
    });
  }
  const ready = prayerReadySurahs({ cards, spans, today, now });
  return { roadmap, cycle, prayerReady: await readSurahNames(db, ready, input.language) };
}
