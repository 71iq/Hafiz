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

/** GR2-03: the later dates' lists from the last read, under a compact fingerprint of the inputs that made them. */
let laterLists: { key: string; lists: Map<LocalDate, number[]> } | null = null;

/**
 * Compact 128-bit streaming fingerprint over JSON-serializable values so we never allocate or
 * retain a ~300 KB JSON.stringify string for all 604 page cards across replans.
 */
function fingerprintDuePages(
  zone: string,
  plan: unknown,
  minutes: unknown,
  today: LocalDate,
  cards: readonly { row: unknown; history: unknown }[],
): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b1;
  let h4 = 0x85ebca77;
  let len = 0;

  const mix = (code: number) => {
    len += 1;
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + 0x9e3779b9), 0x85ebca6b) >>> 0;
    h3 = Math.imul((h3 + code) ^ (h3 >>> 13), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((code << 5) | (code >>> 27)), 0x27d4eb2d) >>> 0;
  };
  const feedStr = (s: string) => {
    mix(0x73);
    mix(s.length);
    for (let i = 0; i < s.length; i += 1) mix(s.charCodeAt(i));
  };
  const feed = (v: unknown): void => {
    if (v === null) {
      mix(0x6e);
      return;
    }
    if (v === undefined) {
      mix(0x75);
      return;
    }
    const t = typeof v;
    if (t === "string") {
      feedStr(v as string);
    } else if (t === "number") {
      mix(0x64);
      feedStr(String(v));
    } else if (t === "boolean") {
      mix(v ? 0x74 : 0x66);
    } else if (Array.isArray(v)) {
      mix(0x5b);
      mix(v.length);
      for (let i = 0; i < v.length; i += 1) feed(v[i]);
      mix(0x5d);
    } else if (t === "object") {
      mix(0x7b);
      const obj = v as Record<string, unknown>;
      for (const k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k)) {
          feedStr(k);
          feed(obj[k]);
        }
      }
      mix(0x7d);
    }
  };
  feedStr(zone);
  feed(plan);
  feed(minutes);
  feedStr(today);
  mix(cards.length);
  for (let i = 0; i < cards.length; i += 1) {
    feed(cards[i].row);
    feed(cards[i].history);
  }
  return `${len}:${h1.toString(36)}-${h2.toString(36)}-${h3.toString(36)}-${h4.toString(36)}`;
}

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
  // Feed cards directly to avoid allocating 604 temporary [row, history] wrapper arrays.
  const key = fingerprintDuePages(deviceZoneKey(), plan, minutes, today, cards);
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
      const open = new Set<number>();
      for (let i = 0; i < pages.length; i += 1) {
        if (!pages[i].reviewedToday) open.add(pages[i].page);
      }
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
      list = [];
      for (let i = 0; i < daily.review.length; i += 1) {
        if (!daily.review[i].reviewedToday) list.push(daily.review[i].page);
      }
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
