import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import type { HifzPlan } from "@/lib/hifz/plan";
import { isLongTerm, type Tier } from "@/lib/hifz/tiers";
import { LINES_PER_PAGE } from "@/lib/hifz/units";

/** A memorized page as the daily plan sees it. */
export type PlanPage = Readonly<{
  cardId: string;
  page: number;
  tier: Tier;
  /** Local date of the last graded review before today, or null if never reviewed before today. */
  lastReviewDate: LocalDate | null;
  /** Reviewed today already. Done pages stay in today's plan and count as progress. */
  reviewedToday: boolean;
  /** The FSRS due date, as a local date. */
  dueDate: LocalDate;
  /** Recall probability now, or null for a page never reviewed. */
  retrievability: number | null;
}>;

export type DailyPlan = Readonly<{
  /** Pages already reviewed today. */
  done: readonly PlanPage[];
  /** Recent pages due today, after any page sent back to the new tier for relearning. */
  recent: readonly PlanPage[];
  /** Long-term pages kept within the cycle today (SCH-03, SCH-04). */
  floor: readonly PlanPage[];
  /** Long-term pages FSRS wants sooner than the cycle, or that need work (SCH-05). */
  extra: readonly PlanPage[];
  /** Today's review in order: recent, then long-term floor, then extras (PLN-04), after trimming. */
  review: readonly PlanPage[];
  /** Pages deferred to a later day by the budget (PLN-01). */
  deferred: readonly PlanPage[];
  reviewMinutes: number;
  /** New memorization today, in lines. 0 when skipped. */
  newLines: number;
  newMinutes: number;
  /** PLN-02: overdue long-term above max(5, 10%) pauses new memorization. */
  backlog: boolean;
  overdueCount: number;
}>;

export type DailyPlanInput = Readonly<{
  pages: readonly PlanPage[];
  plan: Pick<HifzPlan, "newPerDay" | "cycleDays" | "dailyBudgetMin" | "recentEvery" | "retention">;
  today: LocalDate;
  /** New memorization is scheduled today (study day, standard or Ottoman method). */
  studyDay: boolean;
  /** Minutes per new page and per review page (PLN-05). */
  minutesPerNewPage: number;
  minutesPerReviewPage: number;
}>;

/** Overdue floor pages older than this are never deferred (PLN-01). */
const NEVER_DEFER_AFTER_DAYS = 3;
/** PLN-03: new memorization below this many lines is skipped for the day. */
const MIN_NEW_LINES = 3;

/**
 * The new lines a study day holds when the review leaves the budget room for the whole portion, as
 * buildDailyPlan words it: whole lines of newPerDay pages, none below MIN_NEW_LINES. A later date's
 * reminder names this (engagement D-43 forecastStep), since its review is not known yet.
 */
export function plannedNewLines(newPerDay: number): number {
  const lines = Math.floor(newPerDay * LINES_PER_PAGE);
  return lines >= MIN_NEW_LINES ? Math.min(lines, Math.round(newPerDay * LINES_PER_PAGE)) : 0;
}

/** The day a long-term page must be reviewed by (SCH-03): its last review + the cycle, or its due date if never reviewed. */
function floorDate(page: PlanPage, cycleDays: number): LocalDate {
  return page.lastReviewDate ? addDays(page.lastReviewDate, cycleDays) : page.dueDate;
}

function byOldestReview(a: PlanPage, b: PlanPage): number {
  if (a.lastReviewDate === b.lastReviewDate) return a.page - b.page;
  if (a.lastReviewDate === null) return -1;
  if (b.lastReviewDate === null) return 1;
  return a.lastReviewDate < b.lastReviewDate ? -1 : 1;
}

/**
 * The structured wird for today (4.3.1): recent first, then ceil(O / C) long-term pages with the oldest
 * last review plus every page past its floor date, then extras FSRS wants sooner, lowest recall
 * first. Within the floor, pages never reviewed come first, in the order chosen, then the rest by
 * lowest recall (SCH-05). The budget trims extras first, then the last floor pages, the strongest,
 * that are not more than 3 days overdue. New memorization fits in what is left and pauses while
 * long-term is far behind.
 */
export function buildDailyPlan(input: DailyPlanInput): DailyPlan {
  const { plan, today } = input;
  const done: PlanPage[] = [];
  const relearn: PlanPage[] = [];
  const recentOpen: PlanPage[] = [];
  const longTerm: PlanPage[] = [];
  let doneLongTermCount = 0;

  for (let i = 0; i < input.pages.length; i += 1) {
    const page = input.pages[i];
    if (page.reviewedToday) {
      done.push(page);
      if (isLongTerm(page.tier)) doneLongTermCount += 1;
      continue;
    }
    if (page.tier === "new") {
      relearn.push(page);
    } else if (page.tier === "recent") {
      // A page completed as new lines has no page review yet, and its card is first due the next day
      // (SBQ-02), so it waits for that date like any due card. Later it comes every recent_every days.
      const due = page.lastReviewDate ? diffDays(page.lastReviewDate, today) >= plan.recentEvery : page.dueDate <= today;
      if (due) recentOpen.push(page);
    } else if (isLongTerm(page.tier)) {
      longTerm.push(page);
    }
  }

  relearn.sort((a, b) => a.page - b.page);
  recentOpen.sort((a, b) => a.page - b.page);
  const recent = relearn.length > 0 ? [...relearn, ...recentOpen] : recentOpen;

  const longTermTotal = longTerm.length + doneLongTermCount;
  // Precompute floor date once per long-term page instead of recomputing addDays inside sorts & trims.
  const floorByCardId = new Map<string, LocalDate>();
  const overdue: PlanPage[] = [];
  for (let i = 0; i < longTerm.length; i += 1) {
    const page = longTerm[i];
    const fd = floorDate(page, plan.cycleDays);
    floorByCardId.set(page.cardId, fd);
    if (fd < today) overdue.push(page);
  }
  overdue.sort((a, b) => {
    const fa = floorByCardId.get(a.cardId)!;
    const fb = floorByCardId.get(b.cardId)!;
    return fa < fb ? -1 : fa > fb ? 1 : a.page - b.page;
  });

  // Pages already reviewed today count toward today's share of the cycle.
  const floorCount = Math.max(0, Math.ceil(longTermTotal / plan.cycleDays) - doneLongTermCount);
  const floorIds = new Set<string>();
  const floor: PlanPage[] = new Array(overdue.length);
  for (let i = 0; i < overdue.length; i += 1) {
    floor[i] = overdue[i];
    floorIds.add(overdue[i].cardId);
  }
  if (floorCount > 0) {
    const byOldest = longTerm.slice().sort(byOldestReview);
    const limit = Math.min(floorCount, byOldest.length);
    for (let i = 0; i < limit; i += 1) {
      const page = byOldest[i];
      if (floorIds.has(page.cardId)) continue;
      floor.push(page);
      floorIds.add(page.cardId);
    }
  }
  // SCH-05: priority, not permission. The floor decides which pages; the order is lowest recall
  // first, after the never-reviewed, whose first check keeps its place (a stable sort).
  floor.sort((a, b) => {
    const aNew = a.lastReviewDate === null;
    const bNew = b.lastReviewDate === null;
    if (aNew || bNew) return aNew === bNew ? 0 : aNew ? -1 : 1;
    return (a.retrievability ?? 0) - (b.retrievability ?? 0) || a.page - b.page;
  });

  const extra: PlanPage[] = [];
  for (let i = 0; i < longTerm.length; i += 1) {
    const page = longTerm[i];
    if (floorIds.has(page.cardId)) continue;
    if (
      page.tier === "long_term.needs_work" ||
      page.dueDate <= today ||
      (page.retrievability !== null && page.retrievability < plan.retention)
    ) {
      extra.push(page);
    }
  }
  extra.sort((a, b) => {
    if ((a.tier === "long_term.needs_work") !== (b.tier === "long_term.needs_work")) {
      return a.tier === "long_term.needs_work" ? -1 : 1;
    }
    return (a.retrievability ?? 0) - (b.retrievability ?? 0);
  });

  // O(N) budget trimming: `review` is ordered `[...recent, ...floor, ...extra]`.
  // Trim deferrable `extra` from the back first, then deferrable `floor` from the back.
  const minutesFor = (count: number) => (count + done.length) * input.minutesPerReviewPage;
  let keptCount = recent.length + floor.length + extra.length;
  const deferred: PlanPage[] = [];
  const droppedExtra = new Uint8Array(extra.length);
  const droppedFloor = new Uint8Array(floor.length);
  let trimmed = false;

  if (minutesFor(keptCount) > plan.dailyBudgetMin) {
    for (let i = extra.length - 1; i >= 0 && minutesFor(keptCount) > plan.dailyBudgetMin; i -= 1) {
      if (extra[i].tier !== "long_term.needs_work") {
        droppedExtra[i] = 1;
        deferred.push(extra[i]);
        keptCount -= 1;
        trimmed = true;
      }
    }
    for (let i = floor.length - 1; i >= 0 && minutesFor(keptCount) > plan.dailyBudgetMin; i -= 1) {
      const page = floor[i];
      if (diffDays(floorByCardId.get(page.cardId)!, today) <= NEVER_DEFER_AFTER_DAYS) {
        droppedFloor[i] = 1;
        deferred.push(page);
        keptCount -= 1;
        trimmed = true;
      }
    }
  }

  const review: PlanPage[] = new Array(keptCount);
  let out = 0;
  for (let i = 0; i < recent.length; i += 1) review[out++] = recent[i];
  for (let i = 0; i < floor.length; i += 1) if (!droppedFloor[i]) review[out++] = floor[i];
  for (let i = 0; i < extra.length; i += 1) if (!droppedExtra[i]) review[out++] = extra[i];

  const reviewMinutes = minutesFor(review.length);
  const backlog = overdue.length > Math.max(5, 0.1 * longTermTotal);
  let newLines = 0;
  if (input.studyDay && !backlog && !trimmed && plan.newPerDay > 0) {
    const remainingMinutes = Math.max(0, plan.dailyBudgetMin - reviewMinutes);
    const fittingPages = Math.min(plan.newPerDay, remainingMinutes / input.minutesPerNewPage);
    const lines = Math.floor(fittingPages * LINES_PER_PAGE);
    newLines = lines >= MIN_NEW_LINES ? Math.min(lines, Math.round(plan.newPerDay * LINES_PER_PAGE)) : 0;
  }

  return {
    done,
    recent,
    floor,
    extra,
    review,
    deferred,
    reviewMinutes,
    newLines,
    newMinutes: (newLines / LINES_PER_PAGE) * input.minutesPerNewPage,
    backlog,
    overdueCount: overdue.length,
  };
}
