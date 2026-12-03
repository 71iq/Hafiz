/**
 * Engagement spec v4, 8.0: one renderer for every line in the copy bank. A line names its values
 * ({{days}}, {{makeUpStep:gen}}); the renderer words each in the interface language and the case the
 * line asks for, joins Arabic بـ, لـ and كـ to the value, isolates names the user typed, and picks
 * the Arabic form addressed to a woman (`key__f`) when the device's address form is `f`.
 *
 * Values are raw: counts as numbers, steps as StepAmount, names and times as strings already in the
 * interface language. A line with a value the caller does not have renders as null, so no surface
 * shows a placeholder or a claim it cannot fill.
 */
import type { AddressForm } from "@/lib/engagement/address";
import { copyPackTemplate } from "@/lib/engagement/copy-pack-registry";
import { formatStep, type StepAmount } from "@/lib/engagement/step";
import {
  formatDays,
  formatHijriMonth,
  formatLines,
  formatList,
  formatMinutes,
  formatNumber,
  formatOrdinalDay,
  formatPages,
  formatWeeks,
  formatWirdDays,
  joinArabicPrefix,
  type GrammaticalCase,
} from "@/lib/i18n/count";
import { strings } from "@/lib/i18n/strings";

export type CopyLanguage = "en" | "ar";
export type CopyValue = number | string | StepAmount | readonly string[];
export type CopyValues = Readonly<Record<string, CopyValue | null | undefined>>;
export type CopyOptions = Readonly<{ language: CopyLanguage; address?: AddressForm }>;

/** 8.0 alias table: each variable and the base name its value is stored under. */
export const COPY_ALIASES: Readonly<Record<string, string>> = {
  n: "days",
  milestone: "milestoneDays",
  need: "needDays",
  k: "kDays",
  lifetimeMilestoneN: "lifetimeMilestone",
  lifetimeN: "lifetime",
};

/** The base name of a placeholder, after its case suffix and the alias table. */
export function baseVariable(placeholder: string): string {
  const name = placeholder.split(":")[0];
  return COPY_ALIASES[name] ?? name;
}

const DAY_COUNTS = new Set(["days", "nextDays", "longestDays", "milestoneDays", "nextMilestoneDays", "kDays"]);
const STEPS = new Set(["step", "makeUpStep", "lighterStep", "fullStep", "minimum"]);
const PAGE_AMOUNTS = new Set(["pages", "left", "done", "strengthened", "total"]);
/**
 * Text the user typed, kept apart from the line's direction. 8.0 cuts names to 20 characters; the
 * reason is the user's own sentence, kept whole up to the reason card's 80 characters.
 */
const USER_TEXT_MAX: ReadonlyMap<string, number> = new Map([
  ["buddy", 20],
  ["listener", 20],
  ["reason", 80],
]);
const NAME_MAX = 20;

const PLACEHOLDER = /\{\{([^}]+)\}\}/g;

export type Placeholder = Readonly<{ raw: string; name: string; grammaticalCase: GrammaticalCase }>;

export function placeholdersOf(template: string): Placeholder[] {
  return [...template.matchAll(PLACEHOLDER)].map((match) => {
    const [name, suffix] = match[1].split(":");
    const grammaticalCase: GrammaticalCase = suffix === "acc" || suffix === "gen" ? suffix : "nom";
    return { raw: match[1], name, grammaticalCase };
  });
}

function isStep(value: CopyValue): value is StepAmount {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "unit" in value;
}

/** First strong isolate and pop directional isolate around a name, so a Latin name reads right in Arabic. */
export function isolate(text: string, max: number = NAME_MAX): string {
  const cut = [...text.trim()].slice(0, max).join("");
  return `⁨${cut}⁩`;
}

/** One value, worded for `name` in `language` and `grammaticalCase`, or null when its type does not fit. */
export function formatCopyValue(
  name: string,
  value: CopyValue,
  language: CopyLanguage,
  grammaticalCase: GrammaticalCase = "nom",
): string | null {
  if (STEPS.has(name)) return isStep(value) ? formatStep(value, language, grammaticalCase) : null;
  if (PAGE_AMOUNTS.has(name)) {
    if (isStep(value)) return formatStep(value, language, grammaticalCase);
    return typeof value === "number" ? formatPages(value, language, grammaticalCase) : null;
  }
  if (name === "surahList") return Array.isArray(value) ? formatList(value, language) : null;
  if (Array.isArray(value) || isStep(value)) return null;
  const userTextMax = USER_TEXT_MAX.get(name);
  if (userTextMax !== undefined) return typeof value === "string" && value.trim() ? isolate(value, userTextMax) : null;
  if (typeof value === "string") return value;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (DAY_COUNTS.has(name)) return formatDays(value, language, grammaticalCase);
  if (name === "lifetime" || name === "lifetimeMilestone") {
    return language === "en" ? formatWirdDays(value, language) : formatNumber(value, language);
  }
  if (name === "needDays") return formatWirdDays(value, language, grammaticalCase);
  if (name === "dayOrd") return formatOrdinalDay(value, language);
  if (name === "minutes") return formatMinutes(value, language, grammaticalCase);
  if (name === "weeks") return formatWeeks(value, language, grammaticalCase);
  if (name === "lines") return formatLines(value, language, grammaticalCase);
  if (name === "month") return formatHijriMonth(value, language, grammaticalCase);
  // A year is a name, not a quantity: no group separator ("1448", not "1,448").
  if (name === "year") return language === "ar" ? String(value).replace(/[0-9]/g, (digit) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)]) : String(value);
  return formatNumber(value, language);
}

function valueFor(values: CopyValues, name: string): CopyValue | null {
  const own = values[name];
  if (own !== undefined && own !== null) return own;
  const base = COPY_ALIASES[name] ?? name;
  for (const [variable, stored] of Object.entries(values)) {
    if (stored === undefined || stored === null) continue;
    if (variable === base || COPY_ALIASES[variable] === base) return stored;
  }
  return null;
}

/**
 * Fills a template, or returns null when any placeholder has no value. In Arabic a بـ, لـ or كـ just
 * before a value drops its tatweel before an Arabic letter and keeps it before a digit (8.0).
 */
export function fillTemplate(template: string, values: CopyValues, language: CopyLanguage): string | null {
  let out = "";
  let last = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    const index = match.index ?? 0;
    out += template.slice(last, index);
    last = index + match[0].length;
    const [name, suffix] = match[1].split(":");
    const grammaticalCase: GrammaticalCase = suffix === "acc" || suffix === "gen" ? suffix : "nom";
    const value = valueFor(values, name);
    if (value === null) return null;
    const text = formatCopyValue(name, value, language, grammaticalCase);
    if (text === null) return null;
    out = language === "ar" ? joinArabicPrefix(out, text) : out + text;
  }
  return out + template.slice(last);
}

/**
 * The template for `key` in `language`: the `__f` form in Arabic when it exists and the address is
 * `f`. A key outside the bundled bank is looked up among the active copy-pack lines (D-38).
 */
export function copyTemplate(key: string, options: CopyOptions): string | null {
  const map = strings[options.language] as Readonly<Record<string, string>>;
  if (options.language === "ar" && options.address === "f") {
    const feminine = map[`${key}__f`];
    if (feminine !== undefined) return feminine;
  }
  return map[key] ?? copyPackTemplate(key, options.language, options.address);
}

/** 8.0 `t(key, vars)`: the line for `key` with its values, or null when the key or a value is missing. */
export function renderCopy(key: string, values: CopyValues, options: CopyOptions): string | null {
  const template = copyTemplate(key, options);
  return template === null ? null : fillTemplate(template, values, options.language);
}

export { renderCopy as t };
