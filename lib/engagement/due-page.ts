import { loadV2PageFirstSurahMap } from "@/lib/database/quran-metadata";
import type { DatabaseExecutor } from "@/lib/database/types";
import { atLocalTime, deviceZoneKey, localDateOf, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { buildDailyPlan, type PlanPage } from "@/lib/hifz/daily-plan";
import {
  loadPageCards,
  readMinutesPerPage,
  readTodayPlanPageNumbers,
  retrievabilityFromFields,
  toPlanPage,
  type PageCard,
} from "@/lib/hifz/pages";
import { isStudyDay, readHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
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

export type PreloadedDuePageInputs = Readonly<{
  plan: HifzPlan;
  cards: readonly PageCard[];
  minutes: Readonly<{ newPage: number; reviewPage: number }>;
  listed?: readonly number[];
}>;

/** GR2-03: the later dates' lists from the last read, under a compact fingerprint of the inputs that made them. */
let laterLists: { key: string; lists: Map<LocalDate, number[]> } | null = null;

/**
 * Direct field-by-field 128-bit streaming fingerprint over the exact inputs that determine later-date
 * review lists (zone, plan, minutes, today, cards & grade histories), avoiding generic object-key
 * reflection and stringification allocations.
 */
function fingerprintDuePages(
  zone: string,
  plan: HifzPlan,
  minutes: Readonly<{ newPage: number; reviewPage: number }>,
  today: LocalDate,
  cards: readonly PageCard[],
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
  const feedStr = (s: string | null | undefined) => {
    if (s == null) {
      mix(0x6e);
      return;
    }
    mix(0x73);
    mix(s.length);
    for (let i = 0; i < s.length; i += 1) mix(s.charCodeAt(i));
  };
  const feedInt = (n: number) => {
    mix(n | 0);
  };
  const feedNum = (n: number) => {
    // Mix integer + scaled fractional bits without allocating String(n).
    mix(Math.trunc(n) | 0);
    mix(Math.round((n - Math.trunc(n)) * 1e6) | 0);
  };

  feedStr(zone);
  feedStr(today);
  feedStr(plan.unit);
  feedStr(plan.method);
  feedNum(plan.newPerDay);
  feedInt(plan.cycleDays);
  feedInt(plan.dailyBudgetMin);
  feedInt(plan.recentDays);
  feedInt(plan.recentEvery);
  feedNum(plan.retention);
  for (let i = 0; i < plan.studyDays.length; i += 1) feedInt(plan.studyDays[i]);
  feedNum(minutes.newPage);
  feedNum(minutes.reviewPage);
  feedInt(cards.length);

  for (let i = 0; i < cards.length; i += 1) {
    const { row, history } = cards[i];
    feedStr(row.id);
    feedStr(row.due);
    feedNum(row.stability);
    feedInt(row.state);
    feedStr(row.last_review);
    feedStr(row.created_at);
    feedInt(history.declared ? 1 : 0);
    feedInt(history.fromAyahReviews ? 1 : 0);
    feedStr(history.firstFluentDate);
    const grades = history.grades;
    feedInt(grades.length);
    for (let j = 0; j < grades.length; j += 1) {
      feedStr(grades[j].date);
      feedInt(grades[j].rating);
    }
  }
  return `${len}:${h1.toString(36)}-${h2.toString(36)}-${h3.toString(36)}-${h4.toString(36)}`;
}

/** Per-card date-invariant projection fields, computed once across all uncached dates. */
type CardProjectionBase = Readonly<{
  card: PageCard;
  dueDate: LocalDate;
  lastReviewMs: number;
  hasLastReview: boolean;
  ayahReviewed: LocalDate | null;
  maxGradeDate: LocalDate | null;
  canGraduate: boolean;
}>;

function prepareCardBases(cards: readonly PageCard[]): CardProjectionBase[] {
  const bases: CardProjectionBase[] = new Array(cards.length);
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i];
    const grades = card.history.grades;
    const lastGrade = grades.length > 0 ? grades[grades.length - 1] : null;
    const hasLastReview = Boolean(card.row.last_review);
    const lastReviewMs = hasLastReview ? Date.parse(card.row.last_review!) : Number.NaN;
    bases[i] = {
      card,
      dueDate: localDateOf(new Date(card.row.due)),
      lastReviewMs,
      hasLastReview,
      ayahReviewed:
        card.history.fromAyahReviews && hasLastReview && Number.isFinite(lastReviewMs)
          ? localDateOf(new Date(lastReviewMs))
          : null,
      maxGradeDate: lastGrade ? lastGrade.date : null,
      // Only a page currently in "recent" can graduate to "long_term" as future dates advance.
      canGraduate: card.tier === "recent",
    };
  }
  return bases;
}

function projectPlanPageForDate(
  base: CardProjectionBase,
  date: LocalDate,
  atMs: number,
  plan: HifzPlan,
): PlanPage {
  const { card } = base;
  const tier = base.canGraduate ? tierFor(card.history, date, plan) : card.tier;
  const grades = card.history.grades;
  let lastBefore: LocalDate | null = null;
  let reviewedOnDate = false;
  if (base.maxGradeDate !== null) {
    if (base.maxGradeDate < date) {
      // Fast path for all future dates after the card's latest grade.
      lastBefore = base.maxGradeDate;
    } else {
      for (let i = grades.length - 1; i >= 0; i -= 1) {
        const d = grades[i].date;
        if (d === date) reviewedOnDate = true;
        else if (d < date) {
          lastBefore = d;
          break;
        }
      }
    }
  }
  return {
    cardId: card.row.id,
    page: card.page,
    tier,
    lastReviewDate:
      lastBefore !== null
        ? lastBefore
        : base.ayahReviewed && base.ayahReviewed <= date
          ? base.ayahReviewed
          : null,
    reviewedToday: reviewedOnDate,
    dueDate: base.dueDate,
    retrievability: base.hasLastReview
      ? retrievabilityFromFields(card.row.state, card.row.stability, base.lastReviewMs, atMs)
      : null,
  };
}

export async function readDuePages(
  db: DatabaseExecutor,
  dates: readonly LocalDate[],
  {
    now = new Date(),
    today = localDateOf(now),
    preloaded,
  }: { now?: Date; today?: LocalDate; preloaded?: PreloadedDuePageInputs } = {},
): Promise<Map<LocalDate, DuePage>> {
  const wanted = [...new Set(dates)].filter((date) => date >= today).sort();
  const result = new Map<LocalDate, DuePage>();
  if (wanted.length === 0) return result;
  const plan = preloaded ? preloaded.plan : await readHifzPlan(db);
  if (!plan || plan.unit === "ayah") return result;
  const wantsToday = wanted[0] === today;
  const [cards, minutes, listed] = preloaded
    ? [
        preloaded.cards,
        preloaded.minutes,
        wantsToday ? (preloaded.listed ?? (await readTodayPlanPageNumbers(db, today))) : [],
      ]
    : await Promise.all([
        loadPageCards(db, { today, plan }),
        readMinutesPerPage(db),
        wantsToday ? readTodayPlanPageNumbers(db, today) : Promise.resolve<number[]>([]),
      ]);
  if (cards.length === 0) return result;
  const lists = new Map<LocalDate, number[]>();
  const key = fingerprintDuePages(deviceZoneKey(), plan, minutes, today, cards);
  if (laterLists?.key !== key) laterLists = { key, lists: new Map() };
  const kept = laterLists.lists;

  let bases: CardProjectionBase[] | null = null;
  for (const date of wanted) {
    const known = date === today ? undefined : kept.get(date);
    if (known) {
      if (known.length > 0) lists.set(date, known);
      continue;
    }
    let list: number[];
    if (date === today && listed.length > 0) {
      // As in loadTodayWird: a listed page whose card is no longer live (suspended, or deleted on
      // another device) leaves the list, and so does a page already reviewed today.
      const open = new Set<number>();
      for (let i = 0; i < cards.length; i += 1) {
        const card = cards[i];
        const grades = card.history.grades;
        let reviewed = false;
        for (let j = grades.length - 1; j >= 0; j -= 1) {
          if (grades[j].date === today) {
            reviewed = true;
            break;
          }
          if (grades[j].date < today) break;
        }
        if (!reviewed) open.add(card.page);
      }
      list = listed.filter((page) => open.has(page));
    } else {
      if (date === today) {
        const pages = cards.map((card) => toPlanPage(card, today, now));
        const daily = buildDailyPlan({
          pages,
          plan,
          today,
          studyDay: isStudyDay(plan, weekdayOf(today)),
          minutesPerNewPage: minutes.newPage,
          minutesPerReviewPage: minutes.reviewPage,
        });
        list = [];
        for (let i = 0; i < daily.review.length; i += 1) {
          if (!daily.review[i].reviewedToday) list.push(daily.review[i].page);
        }
      } else {
        if (!bases) bases = prepareCardBases(cards);
        const atMs = atLocalTime(date, 0).getTime();
        const pages: PlanPage[] = new Array(bases.length);
        for (let i = 0; i < bases.length; i += 1) {
          pages[i] = projectPlanPageForDate(bases[i], date, atMs, plan);
        }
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
    }
    if (date !== today) kept.set(date, list);
    if (list.length > 0) lists.set(date, list);
  }
  const firstPages = [...new Set([...lists.values()].map((list) => list[0]))];
  if (firstPages.length === 0) return result;
  let surahOf: ReadonlyMap<number, number>;
  try {
    surahOf = await loadV2PageFirstSurahMap(db);
  } catch {
    const rows = await db.getAllAsync<{ page: number; surah: number }>(
      `SELECT v2_page AS page, surah FROM quran_text WHERE v2_page IN (${firstPages.map(() => "?").join(", ")})
       ORDER BY surah, ayah`,
      firstPages,
    );
    const fallback = new Map<number, number>();
    for (const row of rows) if (!fallback.has(row.page)) fallback.set(row.page, row.surah);
    surahOf = fallback;
  }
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
