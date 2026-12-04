import type { DatabaseExecutor } from "@/lib/database/types";
import { atLocalTime, localDateOf, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { buildDailyPlan } from "@/lib/hifz/daily-plan";
import { loadPageCards, readMinutesPerPage, readTodayPlanPageNumbers, toPlanPage } from "@/lib/hifz/pages";
import { isStudyDay, readHifzPlan } from "@/lib/hifz/plan";
import { tierFor } from "@/lib/hifz/tiers";

/**
 * GR1-05, the engagement-side fallback for LR-2 and LR-5: the first page a date's review starts
 * with, its surah and how many pages the date's review holds. Read-only over the review schedule
 * (page cards, their grades, the plan and today's stored list); lib/study/resolve.ts and the stored
 * list are left alone, and nothing is written.
 *
 * - Today reads the list loadTodayWird fixed for the day, minus the pages already reviewed and those
 *   whose card is no longer live. Before that list exists, today is built the same way as a later
 *   date.
 * - A later date runs the daily plan (lib/hifz/daily-plan.ts) for that date from the current
 *   history, as if nothing more is reviewed before it. A review in between changes the answer; the
 *   reminders and the widget are planned again after every session, so they read it again then.
 * - An ayah plan has no page list, so it has no due page (null), as do dates before today.
 */
export type DuePage = Readonly<{
  /** The surah of the page's first ayah, the one its top line belongs to. */
  surah: number;
  page: number;
  /** The pages in that date's review, this page included. */
  pages: number;
}>;

export async function readDuePages(
  db: DatabaseExecutor,
  dates: readonly LocalDate[],
  { now = new Date(), today = localDateOf(now) }: { now?: Date; today?: LocalDate } = {},
): Promise<Map<LocalDate, DuePage>> {
  const wanted = [...new Set(dates)].filter((date) => date >= today).sort();
  const result = new Map<LocalDate, DuePage>();
  if (wanted.length === 0) return result;
  const plan = await readHifzPlan(db);
  if (!plan || plan.unit === "ayah") return result;
  const [cards, minutes, listed] = await Promise.all([
    loadPageCards(db, { today, plan }),
    readMinutesPerPage(db),
    readTodayPlanPageNumbers(db, today),
  ]);
  if (cards.length === 0) return result;
  const lists = new Map<LocalDate, number[]>();
  for (const date of wanted) {
    // The tier and the recall belong to the date: a recent page can turn long-term by then.
    const at = date === today ? now : atLocalTime(date, 0);
    const pages = cards.map((card) =>
      toPlanPage(date === today ? card : { ...card, tier: tierFor(card.history, date, plan) }, date, at),
    );
    let list: number[];
    if (date === today && listed.length > 0) {
      // As in loadTodayWird: a listed page whose card is no longer live (suspended, or deleted on
      // another device) leaves the list, and so does a page already reviewed today.
      const open = new Set(pages.filter((page) => !page.reviewedToday).map((page) => page.page));
      list = listed.filter((page) => open.has(page));
    } else {
      const daily = buildDailyPlan({
        pages,
        plan,
        today: date,
        studyDay: isStudyDay(plan, weekdayOf(date)),
        minutesPerNewPage: minutes.newPage,
        minutesPerReviewPage: minutes.reviewPage,
      });
      list = daily.review.filter((page) => !page.reviewedToday).map((page) => page.page);
    }
    if (list.length > 0) lists.set(date, list);
  }
  const firstPages = [...new Set([...lists.values()].map((list) => list[0]))];
  if (firstPages.length === 0) return result;
  const rows = await db.getAllAsync<{ page: number; surah: number }>(
    `SELECT v2_page AS page, surah FROM quran_text WHERE v2_page IN (${firstPages.map(() => "?").join(", ")})
     ORDER BY surah, ayah`,
    firstPages,
  );
  const surahOf = new Map<number, number>();
  for (const row of rows) if (!surahOf.has(row.page)) surahOf.set(row.page, row.surah);
  for (const [date, list] of lists) {
    const surah = surahOf.get(list[0]);
    if (surah !== undefined) result.set(date, { surah, page: list[0], pages: list.length });
  }
  return result;
}

/** LR-5's firstDuePage for one date: the page, its surah and the date's page count, or null. */
export async function firstDuePageOn(
  db: DatabaseExecutor,
  date: LocalDate,
  options: { now?: Date; today?: LocalDate } = {},
): Promise<DuePage | null> {
  return (await readDuePages(db, [date], options)).get(date) ?? null;
}
