/**
 * Engagement spec v4, 2.8 and D-43: the one next step as an amount every surface words the same
 * way, for today from the resolver's answer and for later dates from the plan. The destination is
 * always study.step through openEntryRoute, resolved at tap time; nothing here routes.
 *
 * Amounts are values, not strings, so the notification, widget and Home render one step in each
 * locale from the same value (2.9.1). formatStep words them.
 */
import { weekdayOf, type LocalDate } from "@/lib/habit/dates";
import {
  PAGE_UNITS,
  WIRD_MINIMUM_MINUTE_OPTIONS,
  WIRD_MINIMUM_PAGE_OPTIONS,
  type WirdMinimum,
  type WirdTally,
} from "@/lib/habit/minimum";
import { plannedNewLines } from "@/lib/hifz/daily-plan";
import type { HifzPlan } from "@/lib/hifz/plan";
import { formatAyahs, formatMinutes, formatNewLines, formatPages, type GrammaticalCase } from "@/lib/i18n/count";
import type { StudyStep } from "@/lib/study/resolve";

type Language = "en" | "ar";

export type StepAmount =
  | Readonly<{ unit: "pages"; pages: number }>
  | Readonly<{ unit: "ayahs"; ayahs: number }>
  | Readonly<{ unit: "lessThanPage" }>
  | Readonly<{ unit: "minutes"; minutes: number }>
  | Readonly<{ unit: "newLines"; lines: number }>
  | Readonly<{ unit: "fewCards" }>;

/** The line key prefix (2.8): the step's kind, or why there is none. */
type StepKey = "welcome_back" | "review" | "memorize" | "cards" | "done" | "no_plan" | "failed";

export type StepText = Readonly<{
  key: StepKey;
  /** {{step}}: what keeps the day, or null when nothing is needed (done, no plan, minimum met). */
  step: StepAmount | null;
  /** {{fullStep}}: the full portion left, when known. */
  fullStep: StepAmount | null;
  /** {{lighterStep}}: the lighter start in the plan's unit (2.8). */
  lighterStep: StepAmount | null;
  /** The first due surah for the S predicate, or null. */
  surah: number | null;
}>;

/** The plan's unit decides the step's unit: minutes for a plan that reviews by ayah, else pages. */
export type PlanUnit = HifzPlan["unit"] | null;

function usesMinutes(unit: PlanUnit): boolean {
  return unit === "ayah";
}

const STEP_WORDS: Readonly<Record<Language, Readonly<{ halfPage: string; lessThanPage: string; fewCards: string }>>> = {
  en: { halfPage: "half a page", lessThanPage: "less than a page", fewCards: "a few cards" },
  ar: { halfPage: "نصف صفحة", lessThanPage: "أقل من صفحة", fewCards: "بطاقات قليلة" },
};

/**
 * {{step}} and its relatives, in the case the line asks for ({{makeUpStep:gen}}, 8.0). Halves are
 * worded here ("half a page"), not by formatPages, which writes "½ page" (2.8). Without vowel marks
 * only one and two change with the case (صفحتين، صفحةٍ واحدة).
 */
export function formatStep(amount: StepAmount, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  const words = STEP_WORDS[language];
  switch (amount.unit) {
    case "ayahs": return formatAyahs(amount.ayahs, language, grammaticalCase);
    case "pages":
      return amount.pages === 0.5 ? words.halfPage : formatPages(amount.pages, language, grammaticalCase);
    case "lessThanPage":
      return words.lessThanPage;
    case "minutes":
      return formatMinutes(amount.minutes, language, grammaticalCase);
    case "newLines":
      return formatNewLines(amount.lines, language, grammaticalCase);
    case "fewCards":
      return words.fewCards;
  }
}

/**
 * Pages left, never understated: exactly half a page is "half a page", any other part of a page is
 * "less than a page", and more than a page rounds up to whole pages, so doing the stated amount
 * always meets the minimum.
 */
function pagesAmount(units: number): StepAmount | null {
  if (units <= 0) return null;
  if (units === PAGE_UNITS / 2) return { unit: "pages", pages: 0.5 };
  if (units < PAGE_UNITS) return { unit: "lessThanPage" };
  return { unit: "pages", pages: Math.ceil(units / PAGE_UNITS) };
}

/**
 * Whole minutes from a duration, to the nearest minute, the way the session summary's Duration
 * rounds (app/flashcards/session.tsx). Used for session totals, never for the minutes left.
 */
export function wholeMinutes(ms: number): number {
  return Math.round(ms / 60_000);
}

/**
 * The minutes path of an unmet minimum. The minutes left round up, so doing the stated amount always
 * meets the minimum, the same rule pagesAmount follows; at least one minute is left while it is not
 * met. Done is the rest, so done and left add up to the minimum and done is never overstated.
 */
export function minuteSplit(minimumMinutes: number, countedMs: number): Readonly<{ done: number; left: number }> {
  const left = Math.max(1, Math.ceil((minimumMinutes * 60_000 - countedMs) / 60_000));
  return { done: Math.max(0, minimumMinutes - left), left };
}

/** The minimum left from a tally, in the plan's unit, or null once it is met. */
export function minimumLeft(minimum: WirdMinimum, tally: WirdTally, unit: PlanUnit): StepAmount | null {
  if (tally.memorizeStep) return null;
  const pagesLeft = Math.round(minimum.pages * PAGE_UNITS) - tally.pageUnits;
  const msLeft = minimum.minutes * 60_000 - tally.countedMs;
  // Either path meets the minimum: once one is done nothing is left.
  if (pagesLeft <= 0 || msLeft <= 0) return null;
  return usesMinutes(unit)
    ? { unit: "minutes", minutes: minuteSplit(minimum.minutes, tally.countedMs).left }
    : pagesAmount(pagesLeft);
}

/** The whole minimum in the plan's unit. */
export function fullMinimum(minimum: WirdMinimum, unit: PlanUnit): StepAmount {
  return usesMinutes(unit)
    ? { unit: "minutes", minutes: minimum.minutes }
    : (pagesAmount(Math.round(minimum.pages * PAGE_UNITS)) ?? { unit: "pages", pages: minimum.pages });
}

/**
 * {{lighterStep}} (2.8): half the minimum, down to the unit's nearest option, never below the
 * smallest option: half a page for 1 page, 3 minutes for 5 minutes.
 */
export function lighterStep(minimum: WirdMinimum, unit: PlanUnit): StepAmount {
  if (usesMinutes(unit)) {
    const half = minimum.minutes / 2;
    const options = WIRD_MINIMUM_MINUTE_OPTIONS.filter((option) => option <= half);
    return { unit: "minutes", minutes: options.at(-1) ?? WIRD_MINIMUM_MINUTE_OPTIONS[0] };
  }
  const half = minimum.pages / 2;
  const options = WIRD_MINIMUM_PAGE_OPTIONS.filter((option) => option <= half);
  return { unit: "pages", pages: options.at(-1) ?? WIRD_MINIMUM_PAGE_OPTIONS[0] };
}

/**
 * {{makeUpStep}} (D-34): what keeping today costs if it waits until tomorrow. A make-up credits the
 * missed day when the reviews graded toward it meet the minimum on their own (makeUpTallySql reads
 * only those reviews, so today's partial progress does not carry over), and tomorrow then needs its
 * own minimum. The cost is the missed day's minimum plus tomorrow's, in the minimum's unit, all done
 * before tomorrow's C, the first sessions going to the missed day: "2 pages" for a 1-page minimum,
 * "10 minutes" for 5. Each day weighs its own minimum (minimumOn), so on a lighter week's last day
 * the cost is the lighter minimum plus the saved one.
 */
export function makeUpStep(missed: WirdMinimum, next: WirdMinimum, unit: PlanUnit): StepAmount {
  if (usesMinutes(unit)) return { unit: "minutes", minutes: missed.minutes + next.minutes };
  return pagesAmount(Math.round(missed.pages * PAGE_UNITS) + Math.round(next.pages * PAGE_UNITS))!;
}

/**
 * LR-6 fallback: the welcome back's lighter week writes `habit_lighter`, and the minimum that keeps a
 * date honors it (lib/habit/minimum.ts minimumOn), so the minimum callers pass here is already the
 * lighter one on those dates. The `light` predicate (7.4) holds.
 */
export const LIGHTER_START_LANDED = true;

export type StepInput = Readonly<{
  study: Readonly<{ step: StudyStep }>;
  minimum: WirdMinimum;
  /** The target day's merged tally: today's, or the make-up tally while yesterday is the target. */
  tally: WirdTally;
  planUnit: PlanUnit;
  /** New lines in today's portion, for a memorize step. */
  newLines?: number | null;
  /** The daily cards left can meet the minimum on their own under the merged rules. */
  cardsMeetMinimum?: boolean;
  /** The full portion left today, in pages. */
  portionPages?: number | null;
  /** The first due surah today (schedule.ts readDueSurahs). */
  surah?: number | null;
}>;

/** describeStep (2.8): today's step from the resolver's answer and the merged tally. */
export function describeStep(input: StepInput): StepText {
  const { study, minimum, tally, planUnit } = input;
  const left = minimumLeft(minimum, tally, planUnit);
  const lighter = lighterStep(minimum, planUnit);
  const fullStep =
    input.portionPages && input.portionPages > 0 ? pagesAmount(Math.round(input.portionPages * PAGE_UNITS)) : null;
  const surah = input.surah ?? null;
  const step = study.step;
  switch (step.kind) {
    case "welcome_back":
      return {
        key: "welcome_back",
        step: left ?? fullMinimum(minimum, planUnit),
        fullStep,
        lighterStep: lighter,
        surah,
      };
    case "review":
      return { key: "review", step: left, fullStep, lighterStep: lighter, surah };
    case "memorize": {
      const lines = input.newLines ?? 0;
      return {
        key: "memorize",
        step: lines > 0 ? { unit: "newLines", lines } : left,
        fullStep,
        lighterStep: lighter,
        surah: null,
      };
    }
    case "cards": {
      const minutesLeft = minimumLeft(minimum, tally, "ayah");
      return {
        key: "cards",
        step: left === null ? null : input.cardsMeetMinimum ? { unit: "fewCards" } : minutesLeft,
        fullStep: null,
        lighterStep: lighter,
        // 2.8: the cards line names no page or surah.
        surah: null,
      };
    }
    case "home":
      return { key: step.reason, step: null, fullStep: null, lighterStep: null, surah: null };
  }
}

export type ForecastPlan = Readonly<Pick<HifzPlan, "method" | "unit" | "newPerDay">> &
  Readonly<{ studyDays: readonly number[] }>;

/** Values the copy can mention for a date. The hifz plan can fill pages, minutes, range and long-term later. */
export type ReminderFactValues = Readonly<{
  surah?: number;
  /** GR1-05: the page the date's review starts on, in `surah`; `pages` is the date's page count. */
  page?: number;
  pages?: number;
  minutes?: number;
  range?: string;
  longTerm?: number;
}>;

export type ForecastInput = Readonly<{
  date: LocalDate;
  today: LocalDate;
  /** describeStep's answer for today. */
  todayStep: StepText;
  plan: ForecastPlan | null;
  minimum: WirdMinimum;
  /** The planner's facts for the date (schedule.ts), whose surah comes from readDueSurahs. */
  facts: ReminderFactValues;
  /** Pages are memorized, so a later date has review. */
  hasMemorized: boolean;
}>;

/**
 * forecastStep (D-43): today's answer for today; for a later date the full minimum in the plan's
 * unit, review or memorize from the plan, and the first due surah from readDueSurahs, which drops
 * similar-verse cards whose pair is not memorized. Pages and new ranges (P and N) are today-only.
 * GR2-01: a memorize date names the plan's new lines, as describeStep names them on Home that day
 * (plannedNewLines, the portion buildDailyPlan gives a study day with room in the budget).
 */
export type StepOnInput = Omit<ForecastInput, "todayStep" | "plan"> &
  Readonly<{
    /** describeStep's answer for today, or null when it could not be read. */
    todayStep: StepText | null;
    plan: ForecastPlan | null;
    /** The plan's unit, for the minimum a step with no amount falls back to. */
    unit: PlanUnit;
  }>;

/**
 * GR2-01, GR3: the one {{step}} amount for a date, which the reminders and the widget both fill in.
 * Today's is describeStep's (Home's), later dates' forecastStep's; a step with no amount (nothing
 * due, a failed read) falls back to the minimum, as Home's card does.
 */
export function stepAmountOn(input: StepOnInput): StepAmount {
  const { todayStep, minimum, unit } = input;
  if (!todayStep) return fullMinimum(minimum, unit);
  return forecastStep({ ...input, todayStep }).step ?? fullMinimum(minimum, unit);
}

/**
 * GR3: a step that is not an amount of the minimum itself (new lines, a few cards). Home then words
 * the minimum as the other way to keep the day ("Or any 1 page or 5 minutes"), so the card names
 * one minimum, not two.
 */
export function stepIsOtherPath(step: StepAmount | null): boolean {
  return step?.unit === "newLines" || step?.unit === "fewCards";
}

export function forecastStep(input: ForecastInput): StepText {
  const { date, plan, minimum } = input;
  if (date <= input.today) return input.todayStep;
  if (!plan) return { key: "no_plan", step: null, fullStep: null, lighterStep: null, surah: null };
  const studyDay = plan.method !== "review_only" && plan.newPerDay > 0 && plan.studyDays.includes(weekdayOf(date));
  const key: StepKey = !input.hasMemorized && studyDay ? "memorize" : "review";
  const lines = key === "memorize" ? plannedNewLines(plan.newPerDay) : 0;
  return {
    key,
    step: lines > 0 ? { unit: "newLines", lines } : fullMinimum(minimum, plan.unit),
    fullStep: null,
    lighterStep: lighterStep(minimum, plan.unit),
    surah: key === "review" ? (input.facts.surah ?? null) : null,
  };
}
