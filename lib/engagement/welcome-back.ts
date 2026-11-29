/**
 * Engagement spec v4, 7.4 and 8.4: the welcome back on Home after a gap of 7 or more days, for every
 * plan type. Pure functions over the habit days and the resolver's answer; the card renders the
 * model and the tap opens `study.step` (2.8), never a route of its own.
 *
 * Until LR-8 lands, WelcomeBackCard (components/hifz, learning-owned) stays as it is for the page
 * plans the resolver welcomes back, and engagement's own card carries the tier copy everywhere else
 * (1.3 LR-8 fallback). Until LR-6 lands, no lighter start is offered (`light`), and until LR-1 the
 * "something you know well" line shows only when the resolver returns welcome_back (`wb`).
 */
import type { AddressForm } from "@/lib/engagement/address";
import { renderCopy, type CopyLanguage, type CopyValues } from "@/lib/engagement/copy";
import { gapOn, lastWirdDay, lifetimeThrough } from "@/lib/engagement/facts";
import { describeStep, fullMinimum, LIGHTER_START_LANDED, type PlanUnit, type StepAmount } from "@/lib/engagement/step";
import type { LocalDate } from "@/lib/habit/dates";
import type { WirdMinimum } from "@/lib/habit/minimum";
import type { HabitHeadline } from "@/lib/habit/snapshot";
import type { HabitDay } from "@/lib/habit/types";
import type { StudyStep } from "@/lib/study/resolve";

/** 7.4: the welcome back starts at a gap of 7 days. */
export const WELCOME_BACK_GAP = 7;

export type WelcomeBackTier = 7 | 14 | 30;

/** 7.4 tiers: 7 to 13, 14 to 29, 30 and over (LS-10 included, "welcome-back card if opened"). */
export function welcomeBackTier(gap: number | null): WelcomeBackTier | null {
  if (gap === null || gap < WELCOME_BACK_GAP) return null;
  if (gap >= 30) return 30;
  if (gap >= 14) return 14;
  return 7;
}

/** The gap and wird days the card reads, from the settled days through today. */
export function welcomeBackFacts(
  days: readonly HabitDay[],
  today: LocalDate,
  restDays?: (date: LocalDate) => boolean,
): Readonly<{ gap: number | null; lifetime: number; lastWirdDay: LocalDate | null }> {
  const map = new Map(days.map((day) => [day.localDate, day]));
  return {
    gap: gapOn(map, today, restDays),
    lifetime: lifetimeThrough(map, today),
    lastWirdDay: lastWirdDay(map, today),
  };
}

/**
 * Which welcome back Home shows: the deployed WelcomeBackCard while its own condition holds (a page
 * plan with pages due, 7 or more days since the last wird day, today open), engagement's card on a
 * fresh start after a gap of 7 or more for any other plan with a step to open, or none. One card a
 * day, never both. While the wird is kept elsewhere (LS-E), Home is normal Home (2.6): no
 * engagement card, so the Study button, the monthly check and the juz notice's Zayt stay.
 */
export type WelcomeBackPlacement = "deployed" | "engagement" | null;

export function welcomeBackPlacement(
  input: Readonly<{
    /** The deployed card's condition, computed as Home always has (6.4). */
    deployedReturning: boolean;
    headline: HabitHeadline["kind"];
    gap: number | null;
    hasPlan: boolean;
    /** The resolver's step, or null while it loads. */
    step: StudyStep | null;
    /** LS-E: the user keeps the wird elsewhere (habit_elsewhere is set). */
    elsewhere: boolean;
  }>,
): WelcomeBackPlacement {
  if (input.deployedReturning) return "deployed";
  if (input.elsewhere) return null;
  if (input.headline !== "fresh_start" || welcomeBackTier(input.gap) === null) return null;
  // No plan, or nothing to open (a read failed, or nothing is due): Home's own cards lead instead.
  if (!input.hasPlan || input.step === null || input.step.kind === "home") return null;
  return "engagement";
}

/**
 * {{step}} on the engagement card (2.8): what the tap opens, worded as describeStep words it on a
 * fresh start, with nothing counted toward today yet. New lines for a memorize step, the minimum's
 * minutes for a cards step, and the minimum in the plan's unit for a review. Home does not know
 * whether the daily cards alone meet the minimum, so a cards step never says "a few cards".
 */
export function welcomeBackStep(
  input: Readonly<{ step: StudyStep; minimum: WirdMinimum; unit: PlanUnit; newLinesLeft: number }>,
): StepAmount {
  const text = describeStep({
    study: { step: input.step },
    minimum: input.minimum,
    tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
    planUnit: input.unit,
    newLines: input.newLinesLeft,
  });
  return text.step ?? fullMinimum(input.minimum, input.unit);
}

/** 7.4: what the options do. Each opens `study.step` except `reminders`, which turns them back on. */
export type WbOptionKind = "start" | "lighter" | "lighterWeek" | "usual" | "reminders";
export type WbOption = Readonly<{ kind: WbOptionKind; key: string; label: string }>;

/** 7.4: the "what got in the way" answers, in the spec's order. */
export const WB_ANSWERS = ["travel", "illness", "family", "work", "elsewhere", "none"] as const;
export type WbAnswer = (typeof WB_ANSWERS)[number];

const ANSWER_KEYS: Readonly<Record<WbAnswer, string>> = {
  travel: "wb.ask.travel",
  illness: "wb.ask.illness",
  family: "wb.ask.family",
  work: "wb.ask.work",
  elsewhere: "wb.ask.elsewhere",
  none: "wb.ask.none",
};

/**
 * What follows an answer: travel or illness offers the excuse sheet for days ahead, work the
 * reminder time, elsewhere the "keep it elsewhere" choice. The other answers close the question.
 */
export type WbFollowUp = "excuse" | "move" | "elsewhere" | null;

export function wbFollowUp(answer: WbAnswer): WbFollowUp {
  switch (answer) {
    case "travel":
    case "illness":
      return "excuse";
    case "work":
      return "move";
    case "elsewhere":
      return "elsewhere";
    case "family":
    case "none":
      return null;
  }
}

export type WelcomeBackModel = Readonly<{
  tier: WelcomeBackTier;
  title: string;
  body: string;
  /** wb.z, with Show Zayt on. */
  zaytLine: string | null;
  options: readonly WbOption[];
  skip: string;
  /** The question, once per return episode; null once answered. */
  ask: Readonly<{ question: string; answers: readonly Readonly<{ answer: WbAnswer; label: string }>[] }> | null;
  /** Every key the model renders, for the copy checks. */
  keys: readonly string[];
}>;

export type WelcomeBackInput = Readonly<{
  gap: number | null;
  lifetime: number;
  /** 8.0 `wb`: the resolver returned welcome_back, so the review opens with the strongest pages. */
  wbMode: boolean;
  /** {{step}}: what keeps today. */
  step: StepAmount;
  /** {{lighterStep}} (2.8), shown only once LR-6 lands. */
  lighterStep: StepAmount;
  /** Reminders are off, the wird reminder is off, or the user keeps the wird elsewhere (LS-E). */
  remindersStopped: boolean;
  /** The question was answered in this return episode. */
  answered: boolean;
  showZayt: boolean;
  language: CopyLanguage;
  address?: AddressForm;
}>;

/** The 7.4 card for one tier, or null below a gap of 7. */
export function welcomeBackModel(input: WelcomeBackInput): WelcomeBackModel | null {
  const tier = welcomeBackTier(input.gap);
  if (tier === null) return null;
  const options = { language: input.language, address: input.address };
  const keys: string[] = [];
  const line = (key: string, values: CopyValues = {}): string => {
    keys.push(key);
    return renderCopy(key, values, options) ?? "";
  };
  const light = LIGHTER_START_LANDED;
  const option = (kind: WbOptionKind, key: string): WbOption => ({
    kind,
    key,
    label: line(key, { step: input.step, lighterStep: input.lighterStep }),
  });

  let body: string;
  const choices: WbOption[] = [];
  switch (tier) {
    case 7:
      body = line(input.wbMode ? "wb.body7" : "wb.body7.plain", { lifetime: input.lifetime });
      choices.push(option("start", "wb.start"));
      if (light) choices.push(option("lighter", "wb.lighter"));
      break;
    case 14:
      // wb.body14 promises a light start; until LR-6 offers one, the plain 7-day body stands in.
      body = light ? line("wb.body14") : line("wb.body7.plain", { lifetime: input.lifetime });
      if (light) choices.push(option("lighter", "wb.lighter"));
      choices.push(option("start", "wb.start"));
      break;
    case 30:
      // wb.body30 names a lighter week; until LR-6 offers one, the plain 7-day body stands in.
      body = light ? line("wb.body30") : line("wb.body7.plain", { lifetime: input.lifetime });
      if (light) choices.push(option("lighterWeek", "wb.lighterWeek"));
      choices.push(option("usual", "wb.usual"));
      if (input.remindersStopped) choices.push(option("reminders", "wb.reminders"));
      break;
  }

  return {
    tier,
    title: line("wb.title"),
    body,
    zaytLine: input.showZayt ? line("wb.z") : null,
    options: choices,
    skip: line("wb.skip"),
    ask: input.answered
      ? null
      : {
          question: line("wb.ask"),
          answers: WB_ANSWERS.map((answer) => ({ answer, label: line(ANSWER_KEYS[answer]) })),
        },
    keys,
  };
}

/**
 * 2.6 LS-E exit: a wird day in Hafiz after the day the user chose "I keep my wird elsewhere now"
 * shows home.elsewhere.back, until it is answered or closed on this device for that choice.
 */
export function elsewhereBackShows(
  input: Readonly<{ elsewhere: LocalDate | null; today: LocalDate; doneToday: boolean; closedFor: string | null }>,
): boolean {
  return input.elsewhere !== null && input.today > input.elsewhere && input.doneToday && input.closedFor !== input.elsewhere;
}
