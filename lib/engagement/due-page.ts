import type { DatabaseExecutor } from "@/lib/database/types";
import { atLocalTime, deviceZoneKey, localDateOf, weekdayOf, type LocalDate } from "@/lib/habit/dates";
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
 *
 * GR2-03: a later date's list is a pure function of the page cards, the plan, the page minutes and
 * the date, and building it is the costly part (a daily plan over every page for each date). The
 * last answer is kept with a key made of exactly those inputs, so the widget timeline that follows a
 * replan, and every replan before the next grade, sync or plan change, reuse it instead of building
 * the same plans again. Today is always built fresh, since it depends on the clock and today's list.
 */
export type DuePage = Readonly<{
  /** The surah of the page's first ayah, the one its top line belongs to. */
  surah: number;
  page: number;
  /** The pages in that date's review, this page included. */
  pages: number;
}>;

/** GR2-03: the later dates' lists from the last read, under the key of the inputs that made them. */
let laterLists: { key: string; lists: Map<LocalDate, number[]> } | null = null;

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
  // The time zone sets each date's midnight, the instant its recall is read at.
  const key = JSON.stringify([deviceZoneKey(), plan, minutes, today, cards.map((card) => [card.row, card.history])]);
  if (laterLists?.key !== key) laterLists = { key, lists: new Map() };
  const kept = laterLists.lists;
  for (const date of wanted) {
    const known = date === today ? undefined : kept.get(date);
    if (known) {
      if (known.length > 0) lists.set(date, known);
      continue;
    }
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
    if (date !== today) kept.set(date, list);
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
