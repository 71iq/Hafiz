import { z } from "zod";
import { diffDays, type LocalDate } from "@/lib/habit/dates";
import type { StudyState } from "@/lib/engagement/experiments";
import { reportVersion, type ReportProfile } from "@/lib/engagement/report";

/**
 * Engagement spec v4, 9.4 (GR2-04): the in-app questionnaires for study participants. Three waves,
 * on study days 0, 42 and 84 (day 84 is the day after the 12 weeks), each open for 14 days:
 *
 * - SRBAI, the four-item Self-Report Behavioural Automaticity Index (Gardner et al. 2012), 1 to 7.
 *   Its mean is M-16, automaticity.
 * - A six-item relative-autonomy scale adapted from the Self-Regulation Questionnaire (three
 *   autonomous, three controlled reasons), 1 to 7. Autonomous mean minus controlled mean is the
 *   relative autonomy index behind M-11.
 * - State guilt, three items adapted from the guilt subscale of the State Shame and Guilt Scale,
 *   1 to 5.
 * - Rule comprehension (M-15): the three questions of the rules sheet's quick check, scored right or
 *   wrong here.
 * - At day 84 only, unprompted mascot recall: "Do you remember a character in Hafiz? What was its
 *   name?" The typed answer is coded on this device to whether it names Zayt and is never stored
 *   or sent.
 *
 * Every item can be left out, and the whole form can be skipped. Item wording is a draft until the
 * licence and translation questions in the licences backlog are settled.
 */

export const QUESTIONNAIRE_WAVES = [0, 42, 84] as const;
export type QuestionnaireWave = (typeof QUESTIONNAIRE_WAVES)[number];
/** Each wave's form stays open this many days from its study day. */
export const QUESTIONNAIRE_OPEN_DAYS = 14;
/** The answers' schema version, sent with each form. */
export const QUESTIONNAIRE_VERSION = 1;

export const SRBAI_ITEMS = ["study.q.srbai1", "study.q.srbai2", "study.q.srbai3", "study.q.srbai4"] as const;
export const AUTONOMY_ITEMS = [
  "study.q.auto1",
  "study.q.auto2",
  "study.q.auto3",
  "study.q.ctrl1",
  "study.q.ctrl2",
  "study.q.ctrl3",
] as const;
export const GUILT_ITEMS = ["study.q.guilt1", "study.q.guilt2", "study.q.guilt3"] as const;
/** The rules sheet's quick check: each question with its right answer and the wrong one. */
export const RULE_ITEMS = [
  { question: "rules.quiz.q1", right: "rules.quiz.q1a", wrong: "rules.quiz.q1b" },
  { question: "rules.quiz.q2", right: "rules.quiz.q2a", wrong: "rules.quiz.q2b" },
  { question: "rules.quiz.q3", right: "rules.quiz.q3a", wrong: "rules.quiz.q3b" },
] as const;

export const LIKERT_7 = [1, 2, 3, 4, 5, 6, 7] as const;
export const LIKERT_5 = [1, 2, 3, 4, 5] as const;

/** One answer per item, or null for an item left out. */
export type QuestionnaireAnswers = Readonly<{
  srbai: readonly (number | null)[];
  autonomy: readonly (number | null)[];
  guilt: readonly (number | null)[];
  /** True for the right answer, false for the wrong one, null when left out. */
  rules: readonly (boolean | null)[];
  /** Day 84 only: whether the unprompted answer named Zayt; null when not asked or left empty. */
  recall: boolean | null;
}>;

export function emptyAnswers(): QuestionnaireAnswers {
  return {
    srbai: SRBAI_ITEMS.map(() => null),
    autonomy: AUTONOMY_ITEMS.map(() => null),
    guilt: GUILT_ITEMS.map(() => null),
    rules: RULE_ITEMS.map(() => null),
    recall: null,
  };
}

export function asksRecall(wave: QuestionnaireWave): boolean {
  return wave === 84;
}

/**
 * The wave whose form is open on `today`, or null. A form is open from its study day for 14 days;
 * leaving the study, or a form already answered or skipped, closes it.
 */
export function openWave(
  state: StudyState | null,
  today: LocalDate,
  done: Readonly<Partial<Record<string, unknown>>>,
): QuestionnaireWave | null {
  if (!state || state.leaving) return null;
  const day = diffDays(state.enrolledOn, today);
  for (const wave of QUESTIONNAIRE_WAVES) {
    if (day >= wave && day < wave + QUESTIONNAIRE_OPEN_DAYS && done[String(wave)] === undefined) return wave;
  }
  return null;
}

const ARABIC_MARKS = /[ً-ٰٟـ]/g;

/** Anything that is not an Arabic letter separates words. */
const NOT_ARABIC_LETTER = /[^\u0621-\u064A\u0671-\u06D3]+/;
/** Words before زيت that make it a description of oil, not the name: "a drop of oil", "a jar of oil". */
const OIL_BEFORE: ReadonlySet<string> = new Set([
  "قطرة",
  "قطره",
  "نقطة",
  "نقطه",
  "حبة",
  "حبه",
  "زجاجة",
  "زجاجه",
  "قارورة",
  "قاروره",
  "جرة",
  "جره",
]);
/** Words after زيت that make it "olive oil". */
const OIL_AFTER: ReadonlySet<string> = new Set(["زيتون", "الزيتون", "زيتونة", "زيتونه", "زيتوني"]);

/**
 * Unprompted recall, coded on the device: true when the answer names the mascot, as "Zayt" (with
 * the spellings people use for it: zait, zeyt, zayit) or "زيت". Only this boolean leaves the device.
 *
 * زيت is also the Arabic word for oil and the stem of زيتون (olive), and the question invites a
 * description. So it counts only as a whole word, without ال, and not in "a drop of oil" or "olive
 * oil". That codes an Arabic description of the character the same as an English one: false.
 */
export function codeRecall(text: string): boolean | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const latin = trimmed
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  if (/(^|[^a-z])(zayt|zait|zeyt|zayit|zeit)([^a-z]|$)/.test(latin)) return true;
  const words = trimmed
    .replace(ARABIC_MARKS, "")
    .replace(/\u06CC/g, "\u064A")
    .split(NOT_ARABIC_LETTER)
    .filter((word) => word !== "");
  return words.some(
    (word, index) =>
      word === "زيت" && !OIL_BEFORE.has(words[index - 1] ?? "") && !OIL_AFTER.has(words[index + 1] ?? ""),
  );
}

function mean(values: readonly (number | null)[]): number | null {
  const answered = values.filter((value): value is number => value !== null);
  return answered.length === 0 ? null : answered.reduce((sum, value) => sum + value, 0) / answered.length;
}

export type QuestionnaireScores = Readonly<{
  /** M-16: the SRBAI mean, 1 to 7. */
  srbai: number | null;
  autonomous: number | null;
  controlled: number | null;
  /** M-11: autonomous minus controlled, −6 to 6; null unless both halves have an answer. */
  rai: number | null;
  /** State guilt mean, 1 to 5. */
  guilt: number | null;
  /** M-15: right answers out of answered questions. */
  rulesRight: number;
  rulesOf: number;
}>;

export function scoreAnswers(answers: QuestionnaireAnswers): QuestionnaireScores {
  const autonomous = mean(answers.autonomy.slice(0, 3));
  const controlled = mean(answers.autonomy.slice(3));
  const rules = answers.rules.filter((value): value is boolean => value !== null);
  return {
    srbai: mean(answers.srbai),
    autonomous,
    controlled,
    rai: autonomous !== null && controlled !== null ? autonomous - controlled : null,
    guilt: mean(answers.guilt),
    rulesRight: rules.filter(Boolean).length,
    rulesOf: rules.length,
  };
}

export type QuestionnaireRecord = Readonly<{
  v: typeof QUESTIONNAIRE_VERSION;
  wave: QuestionnaireWave;
  /**
   * The study day the form was answered on, so a late answer can be told from an on-time one. It is
   * kept inside the wave's 14 days, which the study function requires.
   */
  study_day: number;
  app: string;
  locale: "en" | "ar";
  profile: ReportProfile;
  skipped: boolean;
  srbai: readonly (number | null)[];
  autonomy: readonly (number | null)[];
  guilt: readonly (number | null)[];
  rules: readonly (boolean | null)[];
  recall: boolean | null;
}>;

/** What the study-daily function receives for one wave: item answers only, no text. */
export function questionnaireRecord(
  input: Readonly<{
    wave: QuestionnaireWave;
    studyDay: number;
    version: string | null;
    locale: "en" | "ar";
    profile: ReportProfile;
    answers: QuestionnaireAnswers | null;
  }>,
): QuestionnaireRecord {
  const answers = input.answers ?? emptyAnswers();
  return {
    v: QUESTIONNAIRE_VERSION,
    wave: input.wave,
    // The card judged the wave open on the date it showed. An answer sent after midnight on the
    // last open day, or after a time zone change, would otherwise fall outside the window, and the
    // function would refuse it for good.
    study_day: Math.min(Math.max(input.studyDay, input.wave), input.wave + QUESTIONNAIRE_OPEN_DAYS - 1),
    app: reportVersion(input.version),
    locale: input.locale,
    profile: input.profile,
    skipped: input.answers === null,
    srbai: [...answers.srbai],
    autonomy: [...answers.autonomy],
    guilt: [...answers.guilt],
    rules: [...answers.rules],
    recall: asksRecall(input.wave) ? answers.recall : null,
  };
}

// ─── Device storage ────────────────────────────────────────────

export { STUDY_FORMS_KEY } from "@/lib/engagement/experiments";

const likert = (max: number) => z.number().int().min(1).max(max).nullable();
const recordSchema = z.object({
  v: z.literal(QUESTIONNAIRE_VERSION),
  wave: z.union([z.literal(0), z.literal(42), z.literal(84)]),
  study_day: z.number().int().min(0).max(120),
  app: z.string(),
  locale: z.enum(["en", "ar"]),
  profile: z.enum(["self", "child", "hafiz"]),
  skipped: z.boolean(),
  srbai: z.array(likert(7)).length(SRBAI_ITEMS.length),
  autonomy: z.array(likert(7)).length(AUTONOMY_ITEMS.length),
  guilt: z.array(likert(5)).length(GUILT_ITEMS.length),
  rules: z.array(z.boolean().nullable()).length(RULE_ITEMS.length),
  recall: z.boolean().nullable(),
});
const formsSchema = z.partialRecord(
  z.enum(["0", "42", "84"]),
  z.union([
    z.object({ sent: z.literal(true) }),
    z.object({ sent: z.literal(false), record: recordSchema }),
    z.object({ sent: z.literal(false), refused: z.literal(true) }),
  ]),
);

/**
 * Each wave's record on this device: sent, waiting to be sent, or refused by the study function (a
 * final answer, so it is not sent again and does not hold back later waves). Every entry closes
 * its wave.
 */
export type StoredForm = { sent: true } | { sent: false; record: QuestionnaireRecord } | { sent: false; refused: true };
export type StoredForms = Readonly<Partial<Record<"0" | "42" | "84", StoredForm>>>;

export function parseStoredForms(raw: string | null | undefined): StoredForms {
  if (!raw) return {};
  try {
    const parsed = formsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as StoredForms) : {};
  } catch {
    return {};
  }
}
